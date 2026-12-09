import assert from 'node:assert/strict';
import { access, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { GameBundleFiles } from '../../src/services/game-bundle-files.ts';
import { DefaultWechatCiRunner, inspectWechatProject } from '../../src/services/wechat-ci-runner.ts';
import { WechatCloudPublishService } from '../../src/services/wechat-cloud-publish.ts';
import { WechatCredentialCipher } from '../../src/services/wechat-credentials.ts';
import type { CloudWechatState } from '../../src/services/wechat-publish-store.ts';
import { MINIGAME_ADS_CONFIG_FILE, MINIGAME_BRIDGE_SCRIPT_FILE } from '../../shared/game-sdk/minigame-bridge.ts';
import type { AuthContext } from '../../src/contracts/auth.ts';
import type { ShelfClient } from '../../gateway/cloud/shelf/client.ts';

const actor: AuthContext = { userId: 'user', workspaceId: 'workspace', role: 'owner', scopes: [], authMode: 'dev', authMethod: 'dev_bypass' };
const config = { NODE_ENV: 'test', AUTH_MODE: 'dev', ALLOW_INSECURE_DEV_AUTH: false } as const;

test('AES-GCM authenticates the ciphertext, nonce, version and credential identity', () => {
  const cipher = new WechatCredentialCipher(config);
  const bytes = 'test private material';
  const sealed = cipher.seal(actor, 'appid', bytes);
  const open = (value: typeof sealed) => new WechatCredentialCipher(config).open(actor, 'appid', value).toString();
  assert.equal(open(sealed), bytes);
  assert.notEqual(cipher.seal(actor, 'appid', bytes).encryptedPrivateKey, sealed.encryptedPrivateKey);
  assert.throws(() => open({ ...sealed, keyVersion: 2 }));
  for (const offset of [0, 12, 28]) {
    const changed = Buffer.from(sealed.encryptedPrivateKey, 'base64');
    changed[offset] ^= 1;
    assert.throws(() => open({ ...sealed, encryptedPrivateKey: changed.toString('base64') }));
  }
  assert.throws(() => cipher.open({ ...actor, workspaceId: 'other' }, 'appid', sealed));
  assert.throws(() => cipher.open(actor, 'other', sealed));
  for (const cfg of [{ ...config, NODE_ENV: 'production', ALLOW_INSECURE_DEV_AUTH: true } as const,
    { ...config, AUTH_MODE: 'oidc' } as const]) {
    const disabled = new WechatCredentialCipher(cfg);
    assert.throws(() => disabled.seal(actor, 'appid', bytes), { code: 'WECHAT_KEY_UNCONFIGURED' });
    assert.throws(() => disabled.open(actor, 'appid', sealed), { code: 'WECHAT_KEY_UNCONFIGURED' });
  }
});

test('the worker receives only the pinned Shelf package and a private temporary key, with cleanup on failure and success', async () => {
  const data = new Map([['wechat-minigame/game.js', 'game'], ['wechat-minigame/game.json', '{}'],
    ['wechat-minigame/port-report.json', '{"smokeTest":"passed"}'], ['index.html', 'unrelated']]);
  const shelf = {
    async getRevision() { return { revision: '42' }; },
    async list(input) {
      assert.equal(input.prefix, 'wechat-minigame');
      assert.equal(input.revision, '42');
      return { revision: '42', entries: [...data].map(([path, text]) => ({ kind: 'file', path, etag: 'etag', size: text.length })) };
    },
    async read(input) {
      assert.equal(input.revision, '42');
      assert.ok(input.path.startsWith('wechat-minigame/'));
      return { status: 'ok', revision: '42', etag: 'etag', body: Buffer.from(data.get(input.path)!) };
    },
  } satisfies Pick<ShelfClient, 'getRevision' | 'list' | 'read'>;
  const files = new GameBundleFiles('/unused', shelf as unknown as ShelfClient);
  const project = await inspectWechatProject(files, { id: 'game', ownerUserId: 'user', workspaceId: 'ws', shelfProjectId: 'shelf-id' });
  assert.equal(project.status.portReady, true);
  for (const fail of [true, false]) {
    let dir = '';
    const ci = new DefaultWechatCiRunner(async job => {
      dir = path.dirname(job.privateKeyPath);
      assert.equal((await stat(job.privateKeyPath)).mode & 0o777, 0o600);
      assert.equal((await stat(dir)).mode & 0o777, 0o700);
      assert.equal(await readFile(job.privateKeyPath, 'utf8'), 'fixture key');
      assert.equal(await readFile(path.join(job.projectPath, 'game.js'), 'utf8'), 'game');
      await assert.rejects(access(path.join(job.projectPath, 'upload.key')));
      await assert.rejects(access(path.join(job.projectPath, 'index.html')));
      if (fail) throw new Error('worker interrupted');
      await writeFile(job.qrcodeOutputDest!, 'preview');
    });
    const run = ci.run({ kind: 'preview', appid: 'fixture', materialize: project.materialize, openKey: () => Buffer.from('fixture key') });
    if (fail) await assert.rejects(run, /worker interrupted/);
    else assert.equal((await run).png?.toString(), 'preview');
    await assert.rejects(access(dir), { code: 'ENOENT' });
  }
});

test('PostgreSQL persists upload intent across connections and releases the game lock after failure',
  { skip: !process.env.OPENMOTION_TEST_DATABASE_URL }, async () => {
    const { randomUUID } = await import('node:crypto');
    const { createDbHandle } = await import('../../src/db/client.ts');
    const { runMigrations } = await import('../../src/db/migrate.ts');
    const { WechatPublishStore } = await import('../../src/services/wechat-publish-store.ts');
    const connectionString = process.env.OPENMOTION_TEST_DATABASE_URL!;
    await runMigrations({ connectionString });
    const db = createDbHandle({ connectionString });
    const owner = { ...actor, workspaceId: randomUUID(), userId: randomUUID() };
    const store = new WechatPublishStore(db.db);
    try {
      await assert.rejects(store.locked(owner, 'game', async access => {
        const state = await access.read();
        state.upload = { state: 'unknown', version: '1.0.0', desc: 'Test', at: new Date().toISOString() };
        await access.write(state);
        assert.deepEqual((await store.access(owner, 'game').read()).upload, state.upload);
        await assert.rejects(store.locked(owner, 'game', async () => {}), { code: 'BUSY', status: 409 });
        throw new Error('interrupted');
      }), /interrupted/);
      assert.equal(await store.locked(owner, 'game', async access => (await access.read()).upload?.state), 'unknown');
    } finally {
      try { await db.pool.query('delete from wechat_publish_states where workspace_id = $1', [owner.workspaceId]); }
      finally { await db.close(); }
    }
  });

test('WechatCloudPublishService persists ad units to Shelf and auto-bundles opengame-minigame-bridge.js on action and legacyPublish', async () => {
  const data = new Map<string, string>([
    ['game.json', JSON.stringify({ id: 'game-wx', title: 'WX Game', ads: { placements: [{ id: 'revive', kind: 'rewarded', label: 'Revive' }] } })],
    ['wechat-minigame/game.js', "require('./opengame-minigame-bridge.js');\nconsole.log('boot');\n"],
    ['wechat-minigame/game.json', '{"deviceOrientation":"portrait"}'],
    ['wechat-minigame/port-report.json', '{"smokeTest":"passed"}'],
  ]);
  let revision = '1';
  const shelf = {
    async getRevision() { return { revision }; },
    async list(input: { prefix?: string; revision?: string }) {
      return {
        revision: input.revision ?? revision,
        entries: [...data]
          .filter(([p]) => !input.prefix || p.startsWith(input.prefix + '/'))
          .map(([p, text]) => ({ kind: 'file' as const, path: p, etag: 'etag', size: Buffer.byteLength(text) })),
      };
    },
    async read(input: { path: string; revision?: string }) {
      const value = data.get(input.path);
      if (value === undefined) return { status: 'not_found' as const, revision: input.revision ?? revision };
      return { status: 'ok' as const, revision: input.revision ?? revision, etag: 'etag', body: Buffer.from(value, 'utf8') };
    },
    async commit(input: { puts?: Array<{ path: string; body: string }> }) {
      revision = String(Number(revision) + 1);
      for (const put of input.puts ?? []) data.set(put.path, put.body);
      return { revision };
    },
  };
  const files = new GameBundleFiles('/unused', shelf as unknown as ShelfClient);
  const cipher = new WechatCredentialCipher(config);
  const appid = 'wx1234567890abcdef';
  const sealed = { appid, ...cipher.seal(actor, appid, '-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----'), updatedAt: new Date() };
  let state: CloudWechatState = { appid, confirmed: {}, updatedAt: new Date().toISOString() };
  const makeAccess = () => ({
    read: async () => structuredClone(state),
    write: async (next: CloudWechatState) => { state = structuredClone(next); },
    credential: async () => sealed,
  });
  const store = {
    async list() { return []; },
    async save() { return { appid, hasKey: true as const, savedAt: new Date().toISOString() }; },
    async remove() { return { appid, hasKey: false as const }; },
    async credential() { return sealed; },
    access: makeAccess,
    async locked<T>(_a: AuthContext, _g: string, fn: (acc: ReturnType<typeof makeAccess>) => Promise<T>) {
      return fn(makeAccess());
    },
  };
  const projects = {
    async getProject() {
      return {
        id: 'game-wx',
        title: 'WX Game',
        description: 'Test',
        ownerUserId: actor.userId,
        workspaceId: actor.workspaceId,
        shelfProjectId: 'shelf-wx',
        visibility: 'private' as const,
      };
    },
  };
  const observedBridges: string[] = [];
  const ci = new DefaultWechatCiRunner(async job => {
    const bridgeText = await readFile(path.join(job.projectPath, MINIGAME_BRIDGE_SCRIPT_FILE), 'utf8');
    observedBridges.push(bridgeText);
    if (job.qrcodeOutputDest) await writeFile(job.qrcodeOutputDest, 'png-bytes');
  });
  const writeActor: AuthContext = { ...actor, scopes: ['projects:read', 'projects:write'] };
  const service = new WechatCloudPublishService({
    store: store as any,
    files,
    projects: projects as any,
    cipher,
    runner: ci,
  });

  // 1. action('preview') with ad units persists publish/ads-config.json to Shelf, injects units into bridge, and returns adsConfig.
  const previewResult = await service.action(writeActor, {
    id: 'game-wx',
    action: 'preview',
    rewardedUnitId: 'adunit-wx-default',
    adUnits: { revive: 'adunit-wx-revive' },
  }) as { adsConfig?: { rewardedUnitId: string; interstitialUnitId: string; bannerUnitId: string; declaredPlacements: Array<{ id: string; kind: string }> } };
  assert.equal(observedBridges.length, 1);
  assert.ok(observedBridges[0].includes('adunit-wx-default'));
  assert.ok(observedBridges[0].includes('adunit-wx-revive'));
  assert.equal(previewResult.adsConfig?.rewardedUnitId, 'adunit-wx-default');
  assert.equal(previewResult.adsConfig?.declaredPlacements[0]?.id, 'revive');
  const persisted = JSON.parse(data.get(MINIGAME_ADS_CONFIG_FILE) ?? '{}');
  assert.equal(persisted.defaults?.rewarded, 'adunit-wx-default');
  assert.equal(persisted.placements?.revive?.adUnitId, 'adunit-wx-revive');

  // 1b. action('status') returns persisted adsConfig and declaredPlacements; whitespace in unit IDs is rejected.
  const statusAfterSave = await service.action(writeActor, { id: 'game-wx', action: 'status' }) as typeof previewResult;
  assert.equal(statusAfterSave.adsConfig?.rewardedUnitId, 'adunit-wx-default');
  assert.equal(statusAfterSave.adsConfig?.declaredPlacements[0]?.id, 'revive');
  await assert.rejects(
    service.action(writeActor, { id: 'game-wx', action: 'preview', rewardedUnitId: 'adunit with space' }),
    /cannot contain spaces/,
  );

  // 2. Subsequent action('upload') without adUnit args reuses persisted publish/ads-config.json from Shelf.
  await service.action(writeActor, { id: 'game-wx', action: 'upload', version: '1.0.0', desc: 'Release 1' });
  assert.equal(observedBridges.length, 2);
  assert.ok(observedBridges[1].includes('adunit-wx-revive'));

  // 3. legacyPublish forwards adUnit overrides cleanly instead of dropping them.
  await service.legacyPublish(writeActor, 'preview', {
    appid,
    gameId: 'game-wx',
    rewardedUnitId: 'adunit-wx-legacy',
  });
  assert.equal(observedBridges.length, 3);
  assert.ok(observedBridges[2].includes('adunit-wx-legacy'));

  // 4. Passing an explicit empty string clears the previously saved default ad unit ID.
  const clearedResult = await service.action(writeActor, {
    id: 'game-wx',
    action: 'preview',
    rewardedUnitId: '',
  }) as typeof previewResult;
  assert.equal(clearedResult.adsConfig?.rewardedUnitId, '');
  const clearedPersisted = JSON.parse(data.get(MINIGAME_ADS_CONFIG_FILE) ?? '{}');
  assert.equal(clearedPersisted.defaults?.rewarded, undefined);
});
