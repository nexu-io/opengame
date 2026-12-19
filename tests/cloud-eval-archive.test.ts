import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { GameProjects, forgetGameProjects, gameHttp } from '../game-projects.ts';
import { createCloudBridge } from '../gateway/cloud-bridge.ts';
import { installCloudTrackingBridgeHooks, runWithCloudTrackingActor } from '../gateway/cloud-tracking-context.ts';
import type { CloudBridgeWorkCreatedEvent } from '../shared/cloud-tracking-bridge.ts';
import {
  CLOUD_PILOT_ENABLED_STUDIOS,
  configuredPilotSkills,
  createPilotSessions,
  DEFAULT_PILOT_SKILLS_RESOURCE_ID,
  effectivePilotSkills,
  isEvalSkillOverrideAllowed,
  isGameArchiveImportEnabled,
} from '../gateway/cloud/pilot/sessions.ts';
import { superAgentConversations } from '../gateway/super-agent.ts';
import { zip } from '../scripts/zip.mjs';
import { readProjectZip } from '../shared/project-zip.ts';
import { RuntimeEnv } from '../shared/runtime-env.ts';
import type { SuperAgentChat } from '../shared/super-agent.ts';
import { WorkspaceStore } from '../workspace.ts';

const PUBLIC_ORIGIN = 'https://app.example.test';
const WORKSPACE_A = '00000000-0000-4000-8000-00000000000a';
const USER_1 = '00000000-0000-4000-8000-000000000001';

test('SuperAgent capabilities, pilotSkillsVersion override, and gameArchiveImport enforce fail-closed declarative switches', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'og-eval-caps-'));
  const prevSkillFlag = process.env.APP_PILOT_ALLOW_EVAL_SKILL_OVERRIDE;
  const prevImportFlag = process.env.APP_GAME_ARCHIVE_IMPORT_ENABLED;
  const prevSkillsVer = process.env.APP_PILOT_SKILLS_VERSION;
  try {
    delete process.env.APP_PILOT_ALLOW_EVAL_SKILL_OVERRIDE;
    delete process.env.APP_GAME_ARCHIVE_IMPORT_ENABLED;
    process.env.APP_PILOT_SKILLS_VERSION = '2026.12.05-stable';

    const store = new WorkspaceStore(path.join(dir, 'ws'));
    const conversations = superAgentConversations(store);
    await assert.rejects(
      conversations.create({ title: 'Fast screen', pilotSkillsVersion: '1.2.3-rc1' }),
      (err: unknown) => {
        assert.equal((err as { status?: number }).status, 403);
        assert.equal((err as { code?: string }).code, 'EVAL_SKILL_OVERRIDE_DISABLED');
        return true;
      },
    );

    const bridge = await createCloudBridge({ dataDir: path.join(dir, 'cloud'), publicOrigin: PUBLIC_ORIGIN });
    const server = createServer((req, res) => {
      bridge.handleRequest(req, res, { workspaceId: WORKSPACE_A, userId: USER_1 }).catch(err => {
        res.writeHead(500).end(String(err));
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const capsDisabledResp = await fetch(`${base}/cloud-api/super-agent/capabilities`, {
        headers: { origin: PUBLIC_ORIGIN },
      });
      assert.equal(capsDisabledResp.status, 200);
      const capsDisabled = (await capsDisabledResp.json()) as {
        deploymentMode: string;
        studios: string[];
        features: Record<string, boolean>;
        defaultSkillsVersion: string | null;
      };
      assert.equal(capsDisabled.deploymentMode, 'cloud');
      assert.deepEqual(capsDisabled.studios, ['game', 'design', 'motion']);
      assert.equal(capsDisabled.features.gameArchiveImport, false);
      assert.equal(capsDisabled.features.gameArchiveExport, true);
      assert.equal(capsDisabled.features.candidateSkillsOverride, false);
      assert.equal(capsDisabled.defaultSkillsVersion, '2026.12.05-stable');

      // POST /cloud-api/games/import rejects with 403 GAME_ARCHIVE_IMPORT_DISABLED in cloud mode by default.
      const smallZip = zip([{ name: 'index.html', data: Buffer.from('<!doctype html><title>t</title>') }]);
      const importBlockedResp = await fetch(`${base}/cloud-api/games/import`, {
        method: 'POST',
        headers: { origin: PUBLIC_ORIGIN, 'content-type': 'application/zip' },
        body: new Uint8Array(smallZip),
      });
      assert.equal(importBlockedResp.status, 403);
      assert.equal(
        ((await importBlockedResp.json()) as { code?: string }).code,
        'GAME_ARCHIVE_IMPORT_DISABLED',
      );

      // POST /cloud-api/super-agent/chats rejects pilotSkillsVersion and evalMode with 403 when override is disabled.
      const postChat = (payload: Record<string, unknown>) =>
        fetch(`${base}/cloud-api/super-agent/chats`, {
          method: 'POST',
          headers: { origin: PUBLIC_ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });

      const rejectedResp = await postChat({ title: 'Unauthorized override', pilotSkillsVersion: '2026.12.07-cand' });
      assert.equal(rejectedResp.status, 403);
      const rejectedBody = (await rejectedResp.json()) as { code?: string };
      assert.equal(rejectedBody.code, 'EVAL_SKILL_OVERRIDE_DISABLED');

      const rejectedEvalModeResp = await postChat({ title: 'Unauthorized evalMode', evalMode: true });
      assert.equal(rejectedEvalModeResp.status, 403);
      assert.equal(
        ((await rejectedEvalModeResp.json()) as { code?: string }).code,
        'EVAL_SKILL_OVERRIDE_DISABLED',
      );

      // Enable both flags and verify capabilities + validation + creation succeed.
      process.env.APP_PILOT_ALLOW_EVAL_SKILL_OVERRIDE = 'true';
      process.env.APP_GAME_ARCHIVE_IMPORT_ENABLED = 'true';
      const capsEnabledResp = await fetch(`${base}/cloud-api/super-agent/capabilities`, {
        headers: { origin: PUBLIC_ORIGIN },
      });
      const capsEnabled = (await capsEnabledResp.json()) as { features: Record<string, boolean> };
      assert.equal(capsEnabled.features.candidateSkillsOverride, true);
      assert.equal(capsEnabled.features.gameArchiveImport, true);

      const badEvalModeResp = await postChat({ title: 'Invalid evalMode', evalMode: 'yes' });
      assert.equal(badEvalModeResp.status, 400);
      assert.equal(
        ((await badEvalModeResp.json()) as { code?: string }).code,
        'INVALID_EVAL_MODE',
      );

      const okEvalModeResp = await postChat({ title: 'Lane bundled eval', evalMode: true });
      assert.equal(okEvalModeResp.status, 200);
      const okEvalModeBody = (await okEvalModeResp.json()) as { conversation: SuperAgentChat };
      assert.equal(okEvalModeBody.conversation.remote?.evalMode, true);
      assert.equal(okEvalModeBody.conversation.remote?.evalSkillsVersion, undefined);

      const badVerResp = await postChat({ title: 'Bad override', pilotSkillsVersion: '../bad ver' });
      assert.equal(badVerResp.status, 400);
      assert.equal(
        ((await badVerResp.json()) as { code?: string }).code,
        'INVALID_PILOT_SKILLS_VERSION',
      );

      const okResp = await postChat({
        title: 'Allowed override',
        model: 'vela/gpt-sol-6.2',
        pilotSkillsVersion: '2026.12.07-cand1',
      });
      assert.equal(okResp.status, 200);
      const okBody = (await okResp.json()) as { conversation: SuperAgentChat };
      assert.equal(okBody.conversation.remote?.evalSkillsVersion, '2026.12.07-cand1');

      // Verify effectivePilotSkills and createPilotSessions forward the candidate version to Pilot.createSession.
      assert.equal(isEvalSkillOverrideAllowed(new RuntimeEnv({})), false);
      assert.equal(isGameArchiveImportEnabled(new RuntimeEnv({})), false);
      assert.deepEqual(CLOUD_PILOT_ENABLED_STUDIOS, ['game', 'design', 'motion']);
      const baseSkills = configuredPilotSkills(
        new RuntimeEnv({ APP_PILOT_SKILLS_VERSION: '2026.12.05-stable' }),
      );
      assert.deepEqual(effectivePilotSkills(baseSkills, okBody.conversation, new RuntimeEnv({})), {
        resourceId: DEFAULT_PILOT_SKILLS_RESOURCE_ID,
        version: '2026.12.05-stable',
      });
      let capturedConfig: Record<string, unknown> | undefined;
      const sessions = createPilotSessions({
        workspaceDir: path.join(dir, 'pilot-ws'),
        persist: async () => {},
        skills: baseSkills,
        mcpUrl: 'https://cloud.example.test/mcp',
        client: () => ({
          createSession: cfg => {
            capturedConfig = cfg as unknown as Record<string, unknown>;
            return {
              requestId: 'req-1',
              execute: async () => ({ sessionId: 'pilot-sess-cand1' }),
            } as never;
          },
          getSession: async () => ({ sessionId: 'pilot-sess-cand1' }) as never,
          mountProject: (() => {}) as never,
          sendInput: (() => {}) as never,
          cancel: (() => {}) as never,
          getInput: (() => {}) as never,
          waitForInput: (() => {}) as never,
          events: (() => {}) as never,
          readHistory: (() => {}) as never,
        }),
      });
      const createdSession = await sessions.ensureSession({ chat: okBody.conversation });
      assert.equal(createdSession.sessionId, 'pilot-sess-cand1');
      assert.deepEqual(capturedConfig?.skills, [{
        resourceId: DEFAULT_PILOT_SKILLS_RESOURCE_ID,
        version: '2026.12.07-cand1',
      }]);
    } finally {
      await bridge.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  } finally {
    if (prevSkillFlag === undefined) delete process.env.APP_PILOT_ALLOW_EVAL_SKILL_OVERRIDE;
    else process.env.APP_PILOT_ALLOW_EVAL_SKILL_OVERRIDE = prevSkillFlag;
    if (prevImportFlag === undefined) delete process.env.APP_GAME_ARCHIVE_IMPORT_ENABLED;
    else process.env.APP_GAME_ARCHIVE_IMPORT_ENABLED = prevImportFlag;
    if (prevSkillsVer === undefined) delete process.env.APP_PILOT_SKILLS_VERSION;
    else process.env.APP_PILOT_SKILLS_VERSION = prevSkillsVer;
    await rm(dir, { recursive: true, force: true });
  }
});

test('GameProjects.importArchive and POST /cloud-api/games/import import frozen ZIPs, enforce pre-inflation 64 MB cap, reject multiplayer, and support Shelf', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'og-game-import-'));
  const prevImportFlag = process.env.APP_GAME_ARCHIVE_IMPORT_ENABLED;
  try {
    process.env.APP_GAME_ARCHIVE_IMPORT_ENABLED = 'true';
    const shelfProjects = new Map<string, { revision: string; files: Map<string, Buffer> }>();
    const games = new GameProjects(dir);
    Object.defineProperty(games, 'shelfClient', {
      configurable: true,
      value: {
        createProject: async ({
          requestId,
          files,
        }: {
          requestId: string;
          title: string;
          files: Array<{ path: string; body: Buffer }>;
        }) => {
          const projectId = `shelf-${requestId.slice(-12)}`;
          const map = new Map(files.map(f => [f.path, f.body]));
          shelfProjects.set(projectId, { revision: 'rev-1', files: map });
          return { projectId, revision: 'rev-1' };
        },
      },
    });
    Object.assign(games, {
      listShelfFiles: async (projectId: string) => {
        const p = shelfProjects.get(projectId)!;
        return {
          revision: p.revision,
          files: [...p.files.entries()].map(([pPath, buf]) => ({ path: pPath, bytes: buf.length })),
        };
      },
      readShelfFile: async (projectId: string, filePath: string) => {
        const buf = shelfProjects.get(projectId)?.files.get(filePath);
        if (!buf) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        return buf;
      },
    });

    const archiveBytes = zip([
      {
        name: 'stack-the-moon/index.html',
        data: Buffer.from(
          '<!doctype html><html><body><canvas id="game"></canvas><script src="./main.js"></script></body></html>',
        ),
      },
      {
        name: 'stack-the-moon/main.js',
        data: Buffer.from('console.log("stack the moon");'),
      },
      {
        name: 'stack-the-moon/game.json',
        data: Buffer.from(
          JSON.stringify({
            id: 'foreign-game-id',
            shelfProjectId: 'foreign-shelf-id',
            title: 'Stack the Moon',
            description: 'Stack glowing moon blocks',
            genre: 'arcade',
            orientation: 'portrait',
          }),
        ),
      },
      {
        name: 'stack-the-moon/serve.mjs',
        data: Buffer.from('// offline launcher wrapper should be stripped'),
      },
      {
        name: '__MACOSX/._index.html',
        data: Buffer.from('mac metadata'),
      },
    ]);

    const importedTrackingEvents: CloudBridgeWorkCreatedEvent[] = [];
    installCloudTrackingBridgeHooks({
      onWorkCreated(_actor, event) {
        importedTrackingEvents.push(event);
      },
      onWorkUsableReached() {},
      async onTurnStarted() {
        return { isWorkUsableBeforeTurn: false };
      },
      onTurnFinished() {},
      onFeedbackSubmitted() {},
    });
    const importActor = {
      accountId: 'acct-import-1',
      externalWorkspaceId: null,
      workspaceType: 'personal' as const,
    };
    const first = await runWithCloudTrackingActor(importActor, dir, () =>
      games.importArchive(archiveBytes, { requestId: 'eval-game-011-r1' }),
    );
    assert.notEqual(first.game.id, 'foreign-game-id');
    assert.notEqual(first.game.shelfProjectId, 'foreign-shelf-id');
    assert.ok(first.game.shelfProjectId?.startsWith('shelf-'));
    assert.equal(first.game.title, 'Stack the Moon');
    assert.equal(first.game.orientation, 'portrait');
    assert.equal(first.game.status, 'ready');

    // Idempotent replay on identical requestId + archive must not double-emit work_created.
    const replay = await runWithCloudTrackingActor(importActor, dir, () =>
      games.importArchive(archiveBytes, { requestId: 'eval-game-011-r1' }),
    );
    assert.equal(replay.game.id, first.game.id);
    assert.equal(shelfProjects.size, 1);
    assert.equal(importedTrackingEvents.length, 1);
    assert.equal(importedTrackingEvents[0]!.workId, first.game.id);
    assert.equal(importedTrackingEvents[0]!.createMode, 'import');
    assert.equal(importedTrackingEvents[0]!.workType, 'game');
    assert.equal(importedTrackingEvents[0]!.studio, 'game');
    installCloudTrackingBridgeHooks(null);

    // Exported ZIP reads from Shelf and omits foreign game.json/serve.mjs while preserving playable files.
    const exported = await games.exportZip(first.game.id);
    const exportedFiles = readProjectZip(exported.data);
    assert.ok(exportedFiles.has('index.html'));
    assert.ok(exportedFiles.has('main.js'));
    assert.equal(shelfProjects.get(first.game.shelfProjectId!)?.files.has('serve.mjs'), false);

    // Reject multiplayer archive.
    const mpZip = zip([
      { name: 'index.html', data: Buffer.from('<!doctype html><title>mp</title>') },
      { name: 'game.json', data: Buffer.from(JSON.stringify({ multiplayer: true })) },
    ]);
    await assert.rejects(games.importArchive(mpZip), (err: unknown) => {
      assert.equal((err as { status?: number }).status, 400);
      return true;
    });

    // Reject decompression bomb (> 64 MB uncompressed inside a tiny compressed ZIP) with 413 before inflation!
    const bombZip = zip([
      { name: 'index.html', data: Buffer.from('<!doctype html><title>bomb</title>') },
      { name: 'assets/huge.bin', data: Buffer.alloc(65 * 1024 * 1024, 0) },
    ], { deflate: true });
    assert.ok(bombZip.length < 256 * 1024, 'compressed bomb should be tiny (< 256 KB)');
    await assert.rejects(games.importArchive(bombZip), (err: unknown) => {
      assert.equal((err as { status?: number }).status, 413);
      assert.match((err as Error).message, /^PROJECT_ARCHIVE_TOO_LARGE/);
      return true;
    });

    // HTTP route `POST /cloud-api/games/import` accepts raw application/zip and JSON base64 payloads.
    const httpWorkspace = path.join(dir, 'http-ws');
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const handled = await gameHttp(req, res, url, httpWorkspace, async r => {
        const chunks: Buffer[] = [];
        for await (const c of r) chunks.push(Buffer.from(c));
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
      });
      if (!handled) {
        res.writeHead(404).end();
      }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const resp = await fetch(
        `http://127.0.0.1:${port}/cloud-api/games/import?requestId=http-import-1`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/zip' },
          body: new Uint8Array(archiveBytes),
        },
      );
      assert.equal(resp.status, 201);
      const body = (await resp.json()) as {
        game: { id: string; title: string };
        handoff: { gameId: string; status: string; agentInstruction: string };
      };
      assert.equal(body.game.title, 'Stack the Moon');
      assert.equal(body.handoff.gameId, body.game.id);
      assert.equal(body.handoff.status, 'ready');
      assert.ok(body.handoff.agentInstruction.length > 0);

      const jsonResp = await fetch(`http://127.0.0.1:${port}/cloud-api/games/import`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          requestId: 'http-import-json-1',
          title: 'Custom Imported Title',
          archiveBase64: archiveBytes.toString('base64'),
        }),
      });
      assert.equal(jsonResp.status, 201);
      const jsonBody = (await jsonResp.json()) as { game: { title: string } };
      assert.equal(jsonBody.game.title, 'Custom Imported Title');
    } finally {
      forgetGameProjects(httpWorkspace);
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  } finally {
    installCloudTrackingBridgeHooks(null);
    if (prevImportFlag === undefined) delete process.env.APP_GAME_ARCHIVE_IMPORT_ENABLED;
    else process.env.APP_GAME_ARCHIVE_IMPORT_ENABLED = prevImportFlag;
    forgetGameProjects(dir);
    await rm(dir, { recursive: true, force: true });
  }
});
