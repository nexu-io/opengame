import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { gameHttp } from '../game-projects.ts';
import { resolveCreatorProfilePublishTarget } from '../gateway/creator-profile-publish.ts';
import { closeWebPublishFor, webPublishFor } from '../gateway/web-publish.ts';
import { GAME_ACTION_HISTORY_LIMIT, GAME_CREDIT_REWARD_USD } from '../shared/game-persona-contract.ts';

beforeEach(t => {
  const remote = process.env.OPENGAME_COMMUNITY_FEED_URL;
  const account = process.env.MOTION_ACCOUNT_DIR;
  delete process.env.OPENGAME_COMMUNITY_FEED_URL;
  delete process.env.MOTION_ACCOUNT_DIR;
  t.after(() => {
    if (remote === undefined) delete process.env.OPENGAME_COMMUNITY_FEED_URL;
    else process.env.OPENGAME_COMMUNITY_FEED_URL = remote;
    if (account === undefined) delete process.env.MOTION_ACCOUNT_DIR;
    else process.env.MOTION_ACCOUNT_DIR = account;
  });
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Network disabled in persona tests');
  });
});

async function fixture(run: (workspace: string) => Promise<void>) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'openmotion-persona-'));
  try {
    await run(workspace);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

async function route(workspace: string, method: string, endpoint: string, body?: unknown) {
  const request = Readable.from([JSON.stringify(body ?? {})]) as IncomingMessage;
  request.method = method;
  let status = 0;
  let result: any;
  const headers: Record<string, string> = {};
  const response = {
    setHeader(name: string, value: string) { headers[name] = value; },
    writeHead(code: number, values: Record<string, string>) { status = code; Object.assign(headers, values); },
    end(value: string) { result = JSON.parse(value); },
  } as unknown as ServerResponse;
  const handled = await gameHttp(request, response, new URL(endpoint, 'http://localhost'), workspace, async (req, maxBytes) => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > maxBytes!) throw new Error('Payload too large');
      chunks.push(bytes);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  });
  assert.equal(handled, true);
  return { status, body: result, headers };
}

test('persona endpoints load defaults, save edits, and idempotently claim the $0.10 credit reward', async () => {
  await fixture(async workspace => {
    const initial = await route(workspace, 'GET', '/motion-api/games/persona');
    assert.equal(initial.status, 200);
    assert.equal(initial.body.viewerId, 'local');
    assert.equal(initial.body.persisted, false);
    assert.equal(initial.body.creditReward.claimed, false);
    assert.equal(initial.body.creditReward.amountUsd, GAME_CREDIT_REWARD_USD);

    const saved = await route(workspace, 'PUT', '/motion-api/games/persona', {
      displayName: 'TurboDuckStudio',
      avatarId: 'robo-duck',
      avatarBackdrop: 'amber',
      genres: ['casual', 'shooter'],
      regions: ['cn', 'global'],
      audiences: ['casual', 'monetize'],
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.persona.displayName, 'TurboDuckStudio');
    assert.equal(saved.body.persona.avatarId, 'robo-duck');
    assert.deepEqual(saved.body.persona.genres, ['casual', 'shooter']);

    const firstComplete = await route(workspace, 'POST', '/motion-api/games/persona/complete', {
      persona: saved.body.persona,
    });
    assert.equal(firstComplete.status, 200);
    assert.equal(firstComplete.body.rewardGrantedNow, true);
    assert.equal(firstComplete.body.creditRewardUsd, GAME_CREDIT_REWARD_USD);
    assert.ok(firstComplete.body.persona.creditRewardClaimedAt);

    // Repeating completion must be idempotent and never double-grant the reward.
    const secondComplete = await route(workspace, 'POST', '/motion-api/games/persona/complete', {
      persona: { ...saved.body.persona, displayName: 'TurboDuckRenamed' },
    });
    assert.equal(secondComplete.status, 200);
    assert.equal(secondComplete.body.rewardGrantedNow, false);
    assert.equal(secondComplete.body.persona.displayName, 'TurboDuckRenamed');
    assert.equal(
      secondComplete.body.persona.creditRewardClaimedAt,
      firstComplete.body.persona.creditRewardClaimedAt,
    );
  });
});

test('persona completion skips $0.10 starter credit when claimCreditReward is false (paid/non-free plans)', async () => {
  await fixture(async workspace => {
    const complete = await route(workspace, 'POST', '/motion-api/games/persona/complete', {
      persona: {
        displayName: 'PlusCreator',
        username: 'pluscreator',
        avatarId: 'knight',
        avatarBackdrop: 'sky',
        genres: ['shooter'],
        regions: ['us'],
        audiences: ['core'],
      },
      claimCreditReward: false,
    });
    assert.equal(complete.status, 200);
    assert.equal(complete.body.rewardGrantedNow, false);
    assert.equal(complete.body.creditRewardUsd, 0);
    assert.equal(complete.body.creditReward.claimed, false);
    assert.equal(complete.body.creditReward.amountUsd, 0);
    assert.ok(complete.body.persona.onboardingCompletedAt);
    assert.equal(complete.body.persona.creditRewardClaimedAt, null);
    assert.equal(complete.body.persona.creditRewardUsd, 0);
  });
});

test('for-you action events deduplicate by id, cap history at 200, and keep legacy state files valid', async () => {
  await fixture(async workspace => {
    // Write a legacy version-1 .community-state.json without persona or actions fields.
    await writeFile(
      path.join(workspace, '.community-state.json'),
      JSON.stringify({
        version: 1,
        viewers: {
          local: {
            liked: ['item-1'],
            reactions: {},
            follows: { communities: ['wechat'], topics: [] },
            updatedAt: '2026-12-01T00:00:00.000Z',
          },
        },
      }),
    );

    const personaGet = await route(workspace, 'GET', '/motion-api/games/persona');
    assert.equal(personaGet.status, 200);
    assert.deepEqual(personaGet.body.actions, []);

    for (let batch = 0; batch < 11; batch += 1) {
      const events = Array.from({ length: 20 }, (_, i) => ({
        id: `evt-${batch}-${i}`,
        itemId: `game-${batch}-${i}`,
        kind: 'game',
        action: i === 0 ? 'not_interested' : 'play_15s',
        tags: { genres: ['shooter'] },
        ts: new Date(Date.UTC(2026, 11, 1, 0, batch, i)).toISOString(),
      }));
      const res = await route(workspace, 'POST', '/motion-api/games/for-you/events', { events });
      assert.equal(res.status, 200);
      assert.ok(res.body.count <= GAME_ACTION_HISTORY_LIMIT);
    }

    const after = await route(workspace, 'GET', '/motion-api/games/persona');
    assert.equal(after.status, 200);
    assert.equal(after.body.actions.length, GAME_ACTION_HISTORY_LIMIT);
    assert.equal(after.body.actions[0].id, 'evt-1-0');

    const stored = JSON.parse(await readFile(path.join(workspace, '.community-state.json'), 'utf8'));
    assert.deepEqual(stored.viewers.local.liked, ['item-1']);
    assert.deepEqual(stored.viewers.local.follows.communities, ['wechat']);
  });
});

test('DELETE /motion-api/games/persona resets saved persona and action history while preserving community marks', async () => {
  await fixture(async workspace => {
    await route(workspace, 'PUT', '/motion-api/games/persona', {
      displayName: 'ResettableMaker',
      avatarId: 'cat-mage',
      avatarBackdrop: 'mint',
      genres: ['action'],
      regions: ['us'],
      audiences: ['core'],
    });
    await route(workspace, 'POST', '/motion-api/games/for-you/events', {
      events: [{
        id: 'evt-reset-1',
        itemId: 'tpl-1',
        kind: 'game',
        action: 'remix',
        tags: { genres: ['action'] },
        ts: '2026-12-02T00:00:00.000Z',
      }],
    });

    const resetRes = await route(workspace, 'DELETE', '/motion-api/games/persona');
    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.body.persisted, false);
    assert.deepEqual(resetRes.body.actions, []);

    const getAfter = await route(workspace, 'GET', '/motion-api/games/persona');
    assert.equal(getAfter.status, 200);
    assert.equal(getAfter.body.persisted, false);
    assert.deepEqual(getAfter.body.actions, []);
  });
});

test('unique creator usernames slugify, reject invalid or duplicate handles, resolve profiles, and build public HTML bundles', async () => {
  await fixture(async workspace => {
    // Seed an existing creator owning @taken-handle in workspace community state.
    await writeFile(
      path.join(workspace, '.community-state.json'),
      JSON.stringify({
        version: 1,
        viewers: {
          'other-viewer': {
            liked: [],
            reactions: {},
            follows: { communities: [], topics: [] },
            persona: {
              username: 'taken-handle',
              displayName: 'Existing Creator',
              avatarId: 'cat-mage',
              avatarBackdrop: 'mint',
              genres: ['shooter'],
              regions: ['global'],
              audiences: ['core'],
              creditRewardUsd: 0.1,
              updatedAt: '2026-12-02T00:00:00.000Z',
            },
            actions: [],
            updatedAt: '2026-12-02T00:00:00.000Z',
          },
        },
      }),
    );

    const checkTaken = await route(workspace, 'GET', '/motion-api/games/persona/username-check?username=taken-handle');
    assert.equal(checkTaken.status, 200);
    assert.equal(checkTaken.body.normalized, 'taken-handle');
    assert.equal(checkTaken.body.available, false);
    assert.equal(checkTaken.body.reason, 'taken');

    const checkInvalid = await route(workspace, 'GET', '/motion-api/games/persona/username-check?username=a!');
    assert.equal(checkInvalid.status, 200);
    assert.equal(checkInvalid.body.normalized, null);
    assert.equal(checkInvalid.body.available, false);
    assert.equal(checkInvalid.body.reason, 'invalid');

    const checkAvailable = await route(workspace, 'GET', '/motion-api/games/persona/username-check?username=PocketFox_99');
    assert.equal(checkAvailable.status, 200);
    assert.equal(checkAvailable.body.available, true);
    assert.equal(checkAvailable.body.normalized, 'pocketfox_99');

    const badSave = await route(workspace, 'PUT', '/motion-api/games/persona', {
      username: 'taken-handle',
      displayName: 'PocketFox',
    });
    assert.equal(badSave.status, 409);
    assert.equal(badSave.body.code, 'USERNAME_TAKEN');

    const invalidSave = await route(workspace, 'PUT', '/motion-api/games/persona', {
      username: 'xx',
      displayName: 'PocketFox',
    });
    assert.equal(invalidSave.status, 400);
    assert.equal(invalidSave.body.code, 'INVALID_USERNAME');

    const saved = await route(workspace, 'PUT', '/motion-api/games/persona', {
      username: 'pocketfox-studio',
      displayName: 'PocketFox Studio',
      avatarId: 'wizard',
      avatarBackdrop: 'slate',
      genres: ['shooter', 'casual'],
      regions: ['us'],
      audiences: ['quick-casual'],
      bio: 'Handmade neon arcade prototypes.',
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.persona.username, 'pocketfox-studio');

    const lookup = await route(workspace, 'GET', '/motion-api/games/creators/pocketfox-studio');
    assert.equal(lookup.status, 200);
    assert.equal(lookup.body.persona.displayName, 'PocketFox Studio');
    assert.equal(lookup.body.persona.username, 'pocketfox-studio');
    assert.equal(lookup.body.isOwner, true);

    const notFound = await route(workspace, 'GET', '/motion-api/games/creators/no-such-user-999');
    assert.equal(notFound.status, 404);

    // Resolve standalone public Creator Profile HTML bundle in readOnly & writable modes.
    const publishService = webPublishFor(workspace);
    try {
      const virtualTarget = await resolveCreatorProfilePublishTarget(
        workspace,
        'creator-profile-pocketfox-studio',
        true,
        publishService,
      );
      assert.equal(virtualTarget.kind, 'html');
      assert.ok(virtualTarget.virtualEntryHtml?.includes('@pocketfox-studio'));
      assert.ok(virtualTarget.virtualEntryHtml?.includes('PocketFox Studio'));
      assert.ok(virtualTarget.virtualEntryHtml?.includes('<svg'));
      assert.equal(virtualTarget.virtualEntryHtml?.includes('127.0.0.1'), false);

      const diskTarget = await resolveCreatorProfilePublishTarget(
        workspace,
        'creator-profile-pocketfox-studio',
        false,
        publishService,
      );
      const writtenHtml = await readFile(path.join(diskTarget.sourcePath, 'index.html'), 'utf8');
      assert.ok(writtenHtml.includes('@pocketfox-studio'));
      assert.ok(writtenHtml.includes('Handmade neon arcade prototypes.'));
    } finally {
      closeWebPublishFor(workspace);
    }
  });
});
