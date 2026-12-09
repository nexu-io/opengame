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

  // 1. action('preview') with ad units persists publish/ads-config.json to Shelf and injects units into bridge.
  await service.action(writeActor, {
    id: 'game-wx',
    action: 'preview',
    rewardedUnitId: 'adunit-wx-default',
    adUnits: { revive: 'adunit-wx-revive' },
  });
  assert.equal(observedBridges.length, 1);
  assert.ok(observedBridges[0].includes('adunit-wx-default'));
  assert.ok(observedBridges[0].includes('adunit-wx-revive'));
  const persisted = JSON.parse(data.get(MINIGAME_ADS_CONFIG_FILE) ?? '{}');
  assert.equal(persisted.defaults?.rewarded, 'adunit-wx-default');
  assert.equal(persisted.placements?.revive?.adUnitId, 'adunit-wx-revive');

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

  // 4. action('status') reflects persisted defaults and declaredPlacements from game.json.
  const st = await service.action(writeActor, { id: 'game-wx', action: 'status' }) as any;
  assert.equal(st.adsConfig?.rewardedUnitId, 'adunit-wx-legacy');
  assert.deepEqual(
    st.adsConfig?.declaredPlacements.map((p: any) => `${p.id}:${p.kind}`),
    ['revive:rewarded'],
  );

  // 5. Explicit empty string clears saved default rewardedUnitId while preserving explicit placement override.
  const clearedStatus = await service.action(writeActor, {
    id: 'game-wx',
    action: 'preview',
    rewardedUnitId: '',
  }) as any;
  assert.equal(clearedStatus.adsConfig?.rewardedUnitId, '');
  const clearedCfg = JSON.parse(data.get(MINIGAME_ADS_CONFIG_FILE) ?? '{}');
  assert.equal(clearedCfg.defaults?.rewarded, undefined);
  assert.equal(clearedCfg.placements?.revive?.adUnitId, 'adunit-wx-revive');

  // 6. Whitespace in adUnitId is rejected with INVALID_REQUEST.
  await assert.rejects(
    () => service.action(writeActor, { id: 'game-wx', action: 'preview', rewardedUnitId: 'bad id' }),
    (err: any) => err?.code === 'INVALID_REQUEST',
  );
});

test('WechatCloudPublishService reads declaredPlacements from GameProjectRecord.ads when Shelf has no game.json', async () => {
  const { ShelfGameSource } = await import('../../src/services/shelf-game-source.ts');
  const data = new Map<string, string>([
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
  const games = {
    forOwner: () => ({
      ids: async () => ['game-meta-ads'],
      read: async (id: string) => id === 'game-meta-ads'
        ? {
          id: 'game-meta-ads',
          title: 'Star Catch',
          description: 'Meta ads test',
          source: 'mine',
          shelfProjectId: 'shelf-meta-ads',
          ads: { placements: [{ id: 'revive', kind: 'rewarded', label: 'Revive after defeat' }] },
          updatedAt: '2026-12-09T00:00:00Z',
        }
        : null,
    }),
  };
  const projects = new ShelfGameSource({
    games: games as any,
    shelf: shelf as unknown as ShelfClient,
    files,
    getShelfBinding: async () => 'shelf-meta-ads',
  });
  const writeActor: AuthContext = {
    ...actor,
    userId: '11111111-1111-4111-8111-111111111111',
    workspaceId: '22222222-2222-4222-8222-222222222222',
    scopes: ['projects:read', 'projects:write'],
  };
  const record = await projects.getProject(writeActor, 'game-meta-ads');
  assert.deepEqual(record?.ads?.placements.map(p => `${p.id}:${p.kind}`), ['revive:rewarded']);

  const cipher = new WechatCredentialCipher(config);
  const appid = 'wxabcdef1234567890';
  const sealed = { appid, ...cipher.seal(writeActor, appid, '-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----'), updatedAt: new Date() };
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
  const observedBridges: string[] = [];
  const ci = new DefaultWechatCiRunner(async job => {
    observedBridges.push(await readFile(path.join(job.projectPath, MINIGAME_BRIDGE_SCRIPT_FILE), 'utf8'));
    if (job.qrcodeOutputDest) await writeFile(job.qrcodeOutputDest, 'png-bytes');
  });
  const service = new WechatCloudPublishService({ store: store as any, files, projects, cipher, runner: ci });

  const st = await service.action(writeActor, { id: 'game-meta-ads', action: 'status' }) as any;
  assert.deepEqual(
    st.adsConfig?.declaredPlacements.map((p: any) => `${p.id}:${p.kind}`),
    ['revive:rewarded'],
  );

  // Saving default rewardedUnitId binds `revive` even without Shelf game.json, and clearing removes the inherited unit.
  await service.action(writeActor, { id: 'game-meta-ads', action: 'preview', rewardedUnitId: 'adunit-wx-cloud-1' });
  assert.ok(observedBridges[0].includes('adunit-wx-cloud-1'));
  const savedCfg = JSON.parse(data.get(MINIGAME_ADS_CONFIG_FILE) ?? '{}');
  assert.equal(savedCfg.placements?.revive?.adUnitId, 'adunit-wx-cloud-1');

  await service.action(writeActor, { id: 'game-meta-ads', action: 'preview', rewardedUnitId: '' });
  const clearedCfg = JSON.parse(data.get(MINIGAME_ADS_CONFIG_FILE) ?? '{}');
  assert.equal(clearedCfg.defaults?.rewarded, undefined);
  assert.equal(clearedCfg.placements?.revive?.adUnitId, '');
});
