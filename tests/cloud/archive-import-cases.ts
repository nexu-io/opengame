import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { ArchiveQueue, ArchiveUploads } from '../../src/services/archive-uploads.ts';
import { it } from 'node:test';
import type { NodeLensClient, NodeSpanHandle } from '@powerformer/lens/node';
import { Context } from 'hono';
import type { CloudTrackingHandle } from '../../src/cloud-tracking.ts';
import type { WorkUsableMilestoneService } from '../../src/services/work-usable-milestones.ts';
import { CloudError, isCloudError } from '../../src/contracts/errors.ts';
import { PROJECT_ARCHIVE_LIMITS } from '../../shared/project-archive.ts';
import { readProjectZip } from '../../shared/project-zip.ts';
import { apiUrl } from '../../shared/api-paths.ts';
import { ARCHIVE_MANIFEST_NAME, buildProjectZip } from '../../src/services/project-archive-service.ts';
import { sha256Hex } from '../../src/studio/etag.ts';
import { createArchivesRouter } from '../../src/routes/archives.ts';
import { archiveImportTiming } from '../../src/routes/archive-import-timing.ts';
import { createLogger } from '../../src/infra/logger.ts';
import { InMemoryVirtualProject } from '../../src/studio/virtual-project-store.ts';
import type { createHarness as createFixture } from './version-optimistic-lock.test.ts';

function uploadRegistry() {
  const values = new Map<string, string>();
  const scores = new Map<string, number>();
  return {
    get: async (key: string) => values.get(key),
    set: async (key: string, value: string, _ex: string, _ttl: number, nx?: string) => {
      if (nx && values.has(key)) return null;
      values.set(key, value);
      return 'OK';
    },
    eval: async (_script: string, _count: number, key: string, token: string) =>
      values.get(key) === token && values.delete(key),
    del: async (key: string) => values.delete(key),
    zadd: async (_set: string, ...args: Array<number | string>) =>
      scores.set(String(args.at(-1)), Number(args.at(-2))),
    zrangebyscore: async (_set: string, _min: number, max: number) =>
      [...scores].filter(([, score]) => score <= max).map(([key]) => key),
    zrem: async (_set: string, key: string) => scores.delete(key),
    zcard: async () => scores.size,
  } as unknown as Redis;
}

export function registerArchiveImportCases(createHarness: typeof createFixture) {
  it('serializes imports and removes aborted and timed-out waiters', async () => {
    const queue = new ArchiveQueue();
    const gate = Promise.withResolvers<void>();
    const signal = new AbortController().signal;
    const first = queue.run(signal, () => gate.promise);
    const order: number[] = [];
    const second = queue.run(signal, async () => order.push(2));
    const cancelled = new AbortController();
    const third = queue.run(cancelled.signal, async () => order.push(3));
    cancelled.abort();
    await assert.rejects(third, { name: 'AbortError' });
    await assert.rejects(queue.run(signal, async () => order.push(4), 5), { code: 'TIMEOUT' });
    const last = queue.run(signal, async () => order.push(5));
    assert.deepEqual(order, []);
    gate.resolve();
    await Promise.all([first, second, last]);
    assert.deepEqual(order, [2, 5]);
  });

  it('stops an active raw upload when the account lease is lost', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const h = createHarness();
    const redis = { set: async () => 'OK', eval: async () => null } as unknown as Redis;
    const uploads = new ArchiveUploads(redis, h.storage);
    const app = createArchivesRouter({
      archives: h.archives, uploads,
      resolveAuth: () => ({ ...h.authA, scopes: ['projects:write'], effectiveWriteAccess: 'writable' }),
    });
    const zip = buildProjectZip(new Map([['index.html', Buffer.from('ok')]]));
    const original = h.archives.importProjects.bind(h.archives);
    t.mock.method(h.archives, 'importProjects', async (...args: Parameters<typeof original>) => {
      t.mock.timers.tick(30_000);
      await Promise.resolve();
      return original(...args);
    });
    const response = await app.request(apiUrl('project-archives/import'), {
      method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: new Uint8Array(zip),
    });
    assert.equal(response.status, 429);
    assert.equal((await response.json()).code, 'RATE_LIMITED');
    assert.equal(h.pgClient.rows('idempotency_receipts').length, 0);
    assert.equal(h.storage.objects.size, 0);
  });

  it('preserves the operational abort reason during asynchronous unzip', async () => {
    const h = createHarness();
    const controller = new AbortController();
    const reason = new CloudError('RATE_LIMITED', 'Lease lost.', { status: 429, applied: false });
    const zipBytes = buildProjectZip(new Map([['index.html', Buffer.alloc(2_000_001)]]));
    await assert.rejects(h.archives.importProjects(h.authA, {
      requestId: randomUUID(), zipBytes, signal: controller.signal,
      onPhase(phase) {
        if (phase === 'unzip') queueMicrotask(() => controller.abort(reason));
      },
    }), (error: unknown) => error === reason);
    assert.equal(h.pgClient.rows('idempotency_receipts').length, 0);
    assert.equal(h.storage.objects.size, 0);
  });

  for (const interrupted of [false, true]) {
    it(`isolates separate team tickets sharing a request ID after ${interrupted ? 'failure' : 'success'}`, async (t) => {
      const h = createHarness();
      const uploads = new ArchiveUploads(uploadRegistry(), h.storage);
      const projects = [{ folder: 'a', title: 'A' }, { folder: 'b', title: 'B' }];
      const zip = buildProjectZip(new Map([
        [ARCHIVE_MANIFEST_NAME, Buffer.from(JSON.stringify({ projects }))],
        ['a/index.html', Buffer.from('first')], ['b/index.html', Buffer.from('second')],
      ]));
      const requestId = randomUUID();
      const ticketFor = async (userId: string) => {
        const app = createArchivesRouter({
          archives: h.archives, uploads,
          resolveAuth: () => ({
            ...h.authA, workspaceType: 'team', userId, appUserId: userId, role: 'editor',
            scopes: ['projects:write'], effectiveWriteAccess: 'writable',
          }),
        });
        const post = (route: string, body: object) => app.request(apiUrl('project-archives/' + route), {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        const { id, url } = await (await post('uploads', { bytes: zip.length, requestId })).json();
        await h.storage.putObject(new URL(url).pathname.slice(1), zip, 'application/zip');
        return () => post('complete', { id });
      };
      const first = await ticketFor(h.authA.userId);
      const second = await ticketFor(h.authB.userId);
      if (interrupted) {
        const original = h.workspace.createProject.bind(h.workspace);
        t.mock.method(h.workspace, 'createProject', async (...args: Parameters<typeof original>) => {
          if (args[1]?.title === 'B') throw new Error('Interrupted second project');
          return original(...args);
        });
      }
      assert.equal((await first()).status, interrupted ? 500 : 201);
      t.mock.restoreAll();
      const firstId = h.pgClient.rows('projects')[0].id;
      const before = structuredClone(h.pgClient.rows('idempotency_receipts')[0]);
      const created = await second();
      assert.equal(created.status, 201);
      assert.deepEqual(h.pgClient.rows('idempotency_receipts')[0], before);
      const other = await created.json();
      const retry = await first();
      assert.equal(retry.status, interrupted ? 201 : 200);
      const own = await retry.json();
      assert.equal(own.imported[0].projectId, firstId);
      assert.equal(new Set([...own.imported, ...other.imported].map(project => project.projectId)).size, 4);
      assert.deepEqual(await (await first()).json(), { ...own, replayed: true });
      assert.deepEqual(await (await second()).json(), { ...other, replayed: true });
      assert.deepEqual(h.pgClient.rows('projects').map(row => row.title).sort(), ['A', 'A', 'B', 'B']);
    });
  }

  it('resumes the same ticket after the second project fails without creating the first twice', async (t) => {
    const h = createHarness();
    const redis = uploadRegistry();
    const uploads = new ArchiveUploads(redis, h.storage);
    const projects = [{ folder: 'a', title: 'A' }, { folder: 'b', title: 'B' }];
    const zip = buildProjectZip(new Map([
      [ARCHIVE_MANIFEST_NAME, Buffer.from(JSON.stringify({ projects }))],
      ['a/index.html', Buffer.from('first')], ['b/index.html', Buffer.from('second')],
    ]));
    const ticket = await uploads.prepare(h.authA, zip.length, randomUUID());
    await h.storage.putObject(new URL(ticket.url).pathname.slice(1), zip, 'application/zip');
    const original = h.workspace.createProject.bind(h.workspace);
    const attempts: string[] = [];
    t.mock.method(h.workspace, 'createProject', async (...args: Parameters<typeof original>) => {
      attempts.push(args[1]?.title ?? '');
      if (attempts.length === 2) throw new Error('Interrupted second project');
      return original(...args);
    });
    const submit = () => new ArchiveUploads(redis, h.storage).complete(h.authA, ticket.id, new AbortController().signal,
      (zipBytes, requestId, signal) => h.archives.importProjects(h.authA, { zipBytes, requestId, signal }));
    await assert.rejects(submit(), /Interrupted second project/);
    const firstId = h.pgClient.rows('projects')[0].id;
    const result = await submit();
    assert.deepEqual(h.pgClient.rows('projects').map(row => row.title), ['A', 'B']);
    assert.deepEqual(attempts, ['A', 'B', 'B']);
    assert.equal(result.imported[0].projectId, firstId);
    assert.deepEqual(result.imported.map(project => project.title), ['A', 'B']);
    assert.deepEqual(await submit(), { ...result, replayed: true });
  });

  it('binds uploads across replicas, rejects interrupted reads, replays completed imports and sweeps expiry',
    async () => {
      const redis = uploadRegistry();
      const h = createHarness();
      const uploads = new ArchiveUploads(redis, h.storage);
      const other = new ArchiveUploads(redis, h.storage);
      const auth = { ...h.authA, scopes: ['projects:write'] as const, effectiveWriteAccess: 'writable' as const };
      const app = createArchivesRouter({ archives: h.archives, uploads, resolveAuth: () => auth });
      const post = (route: string, body: object) => app.request(apiUrl('project-archives/' + route), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const zip = buildProjectZip(new Map([['index.html', Buffer.from('ok')]]));
      const requestId = randomUUID();
      assert.equal((await post('uploads', { bytes: 200_000_001, requestId })).status, 400);
      const response = await post('uploads', { bytes: zip.length, requestId });
      assert.equal(response.status, 200);
      const { id, url } = await response.json();
      const key = new URL(url).pathname.slice(1);
      const signal = new AbortController().signal;
      const fail = async () => assert.fail('Unexpected import');
      for (const identity of [{ ...auth, appUserId: randomUUID() }, { ...auth, workspaceId: randomUUID() }]) {
        await assert.rejects(other.complete(identity, id, signal, fail), { code: 'INVALID_ARGUMENT' });
      }
      await h.storage.putObject(key, zip.subarray(1), 'application/zip');
      assert.equal((await post('complete', { id })).status, 400);
      await h.storage.putObject(key, zip, 'application/zip');
      await other.complete(auth, id, signal, async () => {
        assert.equal((await post('complete', { id })).status, 429);
      });
      const created = await post('complete', { id });
      assert.equal(created.status, 201);
      const replay = await post('complete', { id });
      assert.equal(replay.status, 200);
      assert.deepEqual((await replay.json()).imported, (await created.json()).imported);
      await uploads.sweep();
      assert.ok(await h.storage.headObject(key));
      await redis.del('archive:ticket:' + id);
      assert.equal((await post('complete', { id })).status, 400);
      await redis.zadd('archive:staging:expiry', 0, key);
      await other.sweep();
      assert.equal(await h.storage.headObject(key), null);
      assert.equal(await redis.zcard('archive:staging:expiry'), 0);
    });

  it('replays a completed shared receipt owned by the importer and keeps new results readable by older replicas', async () => {
    const h = createHarness();
    const zipBytes = buildProjectZip(new Map([['index.html', Buffer.from('ok')]]));
    const requestId = randomUUID();
    const submit = () => h.archives.importProjects(h.authA, { zipBytes, requestId });
    const original = await submit();
    const row = h.pgClient.rows('idempotency_receipts')[0];
    assert.equal(row.scope, 'archive:import');
    const payload = typeof row.response_payload === 'string' ? JSON.parse(row.response_payload) : row.response_payload;
    assert.deepEqual(payload, { ...original, ownerUserId: h.authA.userId });
    assert.deepEqual(await submit(), { ...original, replayed: true });
    assert.equal(h.pgClient.rows('projects').length, 1);
  });

  it('rechecks the importer if another editor claims the shared key during validation', async () => {
    const h = createHarness();
    const requestId = randomUUID();
    const zipBytes = buildProjectZip(new Map([['index.html', Buffer.from('ok')]]));
    const other = { ...h.authA, userId: h.authB.userId };
    const original = await h.archives.importProjects(other, { zipBytes, requestId });
    const receipts = h.pgClient.rows('idempotency_receipts');
    const saved = receipts.pop()!;
    saved.scope = 'archive:import';
    const submit = () => h.archives.importProjects(h.authA, {
      zipBytes, requestId, onPhase(phase) {
        if (phase === 'create' && !receipts.includes(saved)) receipts.push(saved);
      },
    });
    const fresh = await submit();
    assert.notEqual(fresh.imported[0].projectId, original.imported[0].projectId);
    assert.equal(receipts.length, 2);
    assert.deepEqual(await submit(), { ...fresh, replayed: true });
    assert.deepEqual(await h.archives.importProjects(other, { zipBytes, requestId }), { ...original, replayed: true });
  });

  it('waits for an active legacy writer and isolates an abandoned receipt with no importer', async () => {
    const h = createHarness();
    const requestId = randomUUID();
    const zipBytes = buildProjectZip(new Map([['index.html', Buffer.from('ok')]]));
    const submit = () => h.archives.importProjects(h.authA, { zipBytes, requestId });
    const legacy = await submit();
    const rows = h.pgClient.rows('idempotency_receipts');
    Object.assign(rows[0], { state: 'pending', response_payload: null });
    await assert.rejects(submit(), { code: 'REQUEST_ID_CONFLICT' });
    rows[0].updated_at = new Date(0).toISOString();
    const fresh = await submit();
    assert.notEqual(fresh.imported[0].projectId, legacy.imported[0].projectId);
    assert.equal(rows[0].response_payload, null);
    assert.equal(rows[1].scope, `archive:import:${h.authA.userId}`);
    rows.shift();
    assert.deepEqual(await submit(), { ...fresh, replayed: true });
  });

  for (const state of ['completed', 'failed', 'expired', 'legacy']) {
    it(`isolates team imports sharing a request ID when the receipt is ${state}`, async (t) => {
      const h = createHarness();
      const requestId = randomUUID();
      const projects = [{ folder: 'a', title: 'A' }, { folder: 'b', title: 'B' }];
      const zip = buildProjectZip(new Map([
        [ARCHIVE_MANIFEST_NAME, Buffer.from(JSON.stringify({ projects }))],
        ['a/index.html', Buffer.from('first')], ['b/index.html', Buffer.from('second')],
      ]));
      const submit = (userId: string) => createArchivesRouter({
        archives: h.archives,
        resolveAuth: () => ({
          ...h.authA, workspaceType: 'team', userId, appUserId: userId, role: 'editor',
          scopes: ['projects:write'], effectiveWriteAccess: 'writable',
        }),
      }).request(apiUrl('project-archives/import?requestId=' + requestId), {
        method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: new Uint8Array(zip),
      });
      const partial = state === 'failed' || state === 'expired';
      if (partial) {
        const original = h.workspace.createProject.bind(h.workspace);
        t.mock.method(h.workspace, 'createProject', async (...args: Parameters<typeof original>) => {
          if (args[1]?.title === 'B') throw new Error('Interrupted second project');
          return original(...args);
        });
      }
      const first = await submit(h.authA.userId);
      assert.equal(first.status, partial ? 500 : 201);
      t.mock.restoreAll();
      const firstId = h.pgClient.rows('projects')[0].id;
      const receipt = h.pgClient.rows('idempotency_receipts')[0];
      if (state === 'expired') Object.assign(receipt, { state: 'pending', updated_at: new Date(0).toISOString() });
      if (state === 'legacy') {
        receipt.scope = 'archive:import';
        receipt.response_payload = JSON.stringify(await first.json());
      }
      const before = structuredClone(receipt);
      const second = await submit(h.authB.userId);
      assert.equal(second.status, 201);
      const fresh = await second.json();
      assert.equal(fresh.replayed, false);
      assert.deepEqual(receipt, before);
      assert.ok(!JSON.stringify(fresh).includes(String(firstId)));
      const replay = await submit(h.authB.userId);
      assert.equal(replay.status, 200);
      assert.deepEqual(await replay.json(), { ...fresh, replayed: true });
      if (state === 'legacy') return;
      const resumed = await submit(h.authA.userId);
      assert.equal(resumed.status, partial ? 201 : 200);
      const own = await resumed.json();
      assert.equal(own.imported[0].projectId, firstId);
      assert.deepEqual(h.pgClient.rows('projects').map(row => row.title).sort(), ['A', 'A', 'B', 'B']);
      assert.equal(new Set([...own.imported, ...fresh.imported].map(project => project.projectId)).size, 4);
      assert.equal(h.pgClient.rows('idempotency_receipts').length, 2);
    });
  }

  for (const interruption of ['failure', 'process exit']) {
    it(`resumes raw import after a second-project ${interruption} with the original first project`, async (t) => {
      const h = createHarness();
      const projects = [{ folder: 'a', title: 'A' }, { folder: 'b', title: 'B' }];
      const zip = buildProjectZip(new Map([
        [ARCHIVE_MANIFEST_NAME, Buffer.from(JSON.stringify({ projects }))],
        ['a/index.html', Buffer.from('first')], ['b/index.html', Buffer.from('second')],
      ]));
      const requestId = randomUUID();
      const submit = (server: typeof h) => createArchivesRouter({
        archives: server.archives,
        resolveAuth: () => ({ ...server.authA, scopes: ['projects:write'], effectiveWriteAccess: 'writable' }),
      }).request(apiUrl('project-archives/import?requestId=' + requestId), {
        method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: new Uint8Array(zip),
      });
      const retry = createHarness();
      const original = h.workspace.createProject.bind(h.workspace);
      t.mock.method(h.workspace, 'createProject', async (...args: Parameters<typeof original>) => {
        if (args[1]?.title !== 'B') return original(...args);
        // A restarted process sees only committed rows, before the original catch handler runs.
        if (interruption === 'process exit') {
          for (const [name, rows] of h.pgClient.tables) retry.pgClient.tables.set(name, structuredClone(rows));
        }
        throw new Error('Interrupted second project');
      });
      assert.equal((await submit(h)).status, 500);
      const firstId = h.pgClient.rows('projects')[0].id;
      const server = interruption === 'failure' ? h : retry;
      if (interruption === 'process exit') {
        assert.equal((await submit(retry)).status, 409);
        retry.pgClient.rows('idempotency_receipts')[0].updated_at = new Date(0).toISOString();
      } else {
        t.mock.restoreAll();
      }
      const response = await submit(server);
      assert.equal(response.status, 201);
      const result = await response.json();
      assert.deepEqual(server.pgClient.rows('projects').map(row => row.title), ['A', 'B']);
      assert.equal(result.imported[0].projectId, firstId);
      assert.deepEqual(result.imported.map((project: { title: string }) => project.title), ['A', 'B']);
      const replay = await submit(server);
      assert.equal(replay.status, 200);
      assert.deepEqual(await replay.json(), { ...result, replayed: true });
    });
  }

  it('rolls back a project whose checkpoint fails and resumes after a lost completion response', async (t) => {
    const h = createHarness();
    const zipBytes = buildProjectZip(new Map([['index.html', Buffer.from('ok')]]));
    const requestId = randomUUID();
    const original = h.workspace.createProject.bind(h.workspace);
    let attempt = 0;
    t.mock.method(h.workspace, 'createProject', async (...args: Parameters<typeof original>) => {
      attempt++;
      if (attempt === 1) {
        const context = args[2]!;
        return original(args[0], args[1], { ...context, async checkpoint(tx, project) {
          await context.checkpoint(tx, project);
          throw new Error('Checkpoint transaction failed');
        } });
      }
      await original(...args);
      throw new Error('Lost project response');
    });
    const submit = () => h.archives.importProjects(h.authA, { zipBytes, requestId });
    await assert.rejects(submit(), /Checkpoint transaction failed/);
    assert.equal(h.pgClient.rows('projects').length, 0);
    await assert.rejects(submit(), /Lost project response/);
    assert.equal(h.pgClient.rows('projects').length, 1);
    await assert.rejects(h.archives.importProjects(h.authA, { requestId, zipBytes: Buffer.from('different') }),
      { code: 'REQUEST_ID_CONFLICT' });
    const result = await submit();
    assert.equal(result.imported[0].projectId, h.pgClient.rows('projects')[0].id);
    assert.equal(attempt, 2);
    assert.equal(h.pgClient.rows('idempotency_receipts').length, 1);
  });

  it('records separate archive phases and logs safe reasons for rejected uploads', async () => {
    const h = createHarness();
    const events: Array<Record<string, unknown>> = [];
    const app = createArchivesRouter({
      archives: h.archives,
      resolveAuth: () => ({ ...h.authA, scopes: ['projects:write'], effectiveWriteAccess: 'writable' }),
      logger: createLogger({ sink: (_, line) => events.push(JSON.parse(line)) }),
    });
    async function upload(bytes: Buffer, size = bytes.length) {
      const response = await app.request(apiUrl('project-archives/import?filename=private.zip'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip', 'Content-Length': String(size) },
        body: new Uint8Array(bytes),
      });
      assert.equal(events.length, 1);
      const event = events.pop()!;
      assert.equal(event.bodyBytes, size);
      assert.doesNotMatch(JSON.stringify(event), /private|Alice|index-private/);
      return { response, event };
    }
    const files = new Map([['index.html', Buffer.from('<html></html>')]]);
    const { response, event } = await upload(buildProjectZip(files));
    assert.equal(response.status, 201);
    assert.equal(event.fileCount, 1);
    assert.equal(event.expandedBytes, files.get('index.html')!.length);
    for (const key of ['receiveMs', 'hashMs', 'lookupMs', 'unzipMs', 'validateMs', 'createMs', 'storageMs']) {
      assert.ok(Number(event[key]) > 0, key);
    }
    const badPath = await upload(buildProjectZip(files.set('.index-private', Buffer.from(''))));
    assert.equal(badPath.response.status, 400);
    assert.equal(badPath.event.code, 'INVALID_PATH');
    assert.equal(badPath.event.phase, 'validate');
    assert.equal(badPath.event.message, 'Invalid project path.');
    const noEntry = await upload(buildProjectZip(new Map([
      [ARCHIVE_MANIFEST_NAME, Buffer.from(JSON.stringify({ projects: [{ folder: 'a', title: 'private project' }] }))],
    ])));
    assert.equal(noEntry.event.message, 'Missing required index.html.');
    assert.match((await noEntry.response.json()).error, /private project/);
    const badZip = await upload(Buffer.from('invalid'));
    assert.equal(badZip.event.phase, 'unzip');
    assert.equal(badZip.event.message, 'Invalid or unsupported ZIP.');
    const tooLarge = await upload(Buffer.from('x'), 500_000_001);
    assert.equal(tooLarge.response.status, 413);
    assert.equal(tooLarge.event.phase, 'receive');
    assert.equal(tooLarge.event.code, 'INVALID_ARGUMENT');
  });

  for (const fault of [
    'info', 'warn', 'setAttributes', 'setStatus', 'start', 'in-flight', 'finish', 'clock',
    'tracking', 'milestone', 'async milestone',
  ]) {
    it(`preserves import responses and writes once when ${fault} fails`, async (t) => {
      const h = createHarness();
      let failures = 0;
      const inject = (site: string) => {
        if (site === fault) {
          failures++;
          throw new Error('telemetry unavailable');
        }
      };
      const app = createArchivesRouter({
        archives: h.archives,
        resolveAuth: () => ({ ...h.authA, scopes: ['projects:write'], effectiveWriteAccess: 'writable' }),
        logger: createLogger({ sink: level => inject(level) }),
        lens: {
          startSpan(_name: string, run: (span: Partial<NodeSpanHandle>) => Promise<void>) {
            inject('start');
            const result = run({
              setAttributes: () => inject('setAttributes'),
              setStatus: () => inject('setStatus'),
            });
            inject('in-flight');
            return result.then(() => inject('finish'));
          },
        } as unknown as NodeLensClient,
        cloudTracking: { trackWorkCreated: () => inject('tracking') } as unknown as CloudTrackingHandle,
        workUsableMilestones: {
          recordWorkCreated() {
            inject('milestone');
            return Promise.resolve().then(() => inject('async milestone'));
          },
        } as unknown as WorkUsableMilestoneService,
      });
      const calls = t.mock.method(h.archives, 'importProjects');
      const uploads = t.mock.method(h.storage, 'putBlobIfAbsent');
      const valid = buildProjectZip(new Map([['index.html', Buffer.from('<main>Hello</main>')]]));
      const corrupt = Buffer.from(valid);
      corrupt[40] ^= 1;
      const post = (zip: Buffer) => app.request(apiUrl('project-archives/import'), {
        method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: new Uint8Array(zip),
      });
      if (fault === 'clock') {
        const now = performance.now.bind(performance);
        t.mock.method(performance, 'now', () => {
          inject('clock');
          return now();
        });
      }
      const imported = await post(valid);
      assert.equal(imported.status, 201);
      assert.equal((await imported.json()).imported.length, 1);
      const rejected = await post(corrupt);
      assert.equal(rejected.status, 400);
      assert.equal((await rejected.json()).code, 'INVALID_ARGUMENT');
      assert.ok(failures > 0);
      assert.equal(calls.mock.callCount(), 2);
      assert.equal(uploads.mock.callCount(), 1);
      assert.equal(h.pgClient.rows('projects').length, 1);
    });
  }

  it('propagates the original downstream rejection even when span cleanup fails', async () => {
    const timing = archiveImportTiming({
      lens: {
        startSpan(_name: string, run: () => Promise<void>) {
          return run().finally(() => { throw new Error('span cleanup failed'); });
        },
      } as unknown as NodeLensClient,
    });
    const downstream = new Error('write failed');
    let calls = 0;
    await assert.rejects(async () => timing(new Context(new Request('http://localhost/')), async () => {
      calls++;
      throw downstream;
    }), error => error === downstream);
    assert.equal(calls, 1);
  });

  it('keeps phase callbacks out of the import and storage error paths', async () => {
    const h = createHarness();
    const phases: string[] = [];
    const result = await h.archives.importProjects(h.authA, {
      requestId: randomUUID(),
      zipBytes: buildProjectZip(new Map([['index.html', Buffer.from('ok')]])),
      onPhase(phase) {
        phases.push(phase);
        throw new Error('observer failed');
      },
    });
    assert.equal(result.imported.length, 1);
    assert.deepEqual(phases, ['lookup', 'unzip', 'validate', 'create', 'storage', 'create']);
  });

  it('imports HTML without traversing the DOM or parsing mounted documents', async () => {
    const h = createHarness();
    const upload = (html: string, sub = '') => h.archives.importProjects(h.authA, {
      requestId: randomUUID(),
      zipBytes: buildProjectZip(new Map([
        ['index.html', Buffer.from(html)],
        ['compositions/scene.html', Buffer.from(sub)],
      ])),
    });
    const host = '<div data-composition-src="compositions/scene.html"></div>';
    assert.equal((await upload(host, '<!doctype html>')).imported.length, 1);
    for (const depth of [4_000, 10_000]) {
      assert.equal((await upload('<div>'.repeat(depth))).imported.length, 1);
    }
    for (const html of [
      '', '\0binary', '<main><div><', '<style>{</style><script>let =</script>',
      '<div data-composition-id="root"></div>', '<img src="%EF%FF">', host,
    ]) {
      assert.equal((await upload(html)).imported.length, 1);
    }
    assert.equal((await upload('<html></html>', '<!doctype html>')).imported.length, 1);
  });

  it('limits imports to 5,000 files and 500 MB across all expanded entries before any write', async () => {
    const h = createHarness();
    assert.deepEqual(PROJECT_ARCHIVE_LIMITS, { files: 5_000, bytes: 500_000_000, projects: 100 });
    const files = new Map([['index.html', Buffer.from('x')]]);
    for (let i = 1; i < 5_000; i++) files.set(i + '.txt', Buffer.alloc(0));
    assert.equal(readProjectZip(buildProjectZip(files)).size, 5_000);
    const tooMany = buildProjectZip(files.set('extra.txt', Buffer.alloc(0)));

    // The first byte puts the combined declared size over budget. Fail before unpacking the second entry.
    const expanded = buildProjectZip(new Map([['index.html', Buffer.from('x')], ['z.txt', Buffer.from('y')]]));
    const first = expanded.readUInt32LE(expanded.length - 6);
    const second = first + 46 + expanded.readUInt16LE(first + 28);
    expanded.writeUInt32LE(500_000_000, expanded.readUInt32LE(second + 42) + 22);
    expanded.writeUInt32LE(500_000_000, second + 24);
    for (const [zipBytes, message] of [
      [tooMany, /INVALID_PROJECT_ARCHIVE/],
      [expanded, /PROJECT_ARCHIVE_TOO_LARGE: Expanded content exceeds/],
    ] as const) {
      await assert.rejects(h.archives.importProjects(h.authA, { requestId: randomUUID(), zipBytes }),
        (e: unknown) => isCloudError(e) && e.status === 400 && message.test(e.message));
    }
    assert.equal(h.storage.objects.size, 0);
    assert.equal(h.pgClient.rows('projects').length, 0);
    assert.equal(h.pgClient.rows('idempotency_receipts').length, 0);
  });

  it('checks every archive entry and project before claiming a receipt or uploading blobs', async () => {
    const h = createHarness();
    const html = Buffer.from('<html></html>');
    const manifest = Buffer.from(JSON.stringify({ projects: [{ folder: 'a', title: 'A' }, { folder: 'b', title: 'B' }] }));
    const multi = new Map([[ARCHIVE_MANIFEST_NAME, manifest], ['a/index.html', html]]);
    const index = new Map([['index.html', html]]);
    const corrupt = buildProjectZip(index);
    corrupt[40] ^= 1;
    const oversized = buildProjectZip(index);
    oversized.writeUInt32LE(500_000_001, 22);
    oversized.writeUInt32LE(500_000_001, oversized.readUInt32LE(oversized.length - 6) + 24);
    const invalid = /INVALID_PROJECT_ARCHIVE: Invalid or unsupported ZIP/;
    for (const [zipBytes, message] of [
      [Buffer.from('bad zip'), invalid], [corrupt, invalid],
      [buildProjectZip(new Map([['a.txt', html]])), /Archive does not contain any valid project with index.html/],
      [buildProjectZip(new Map(index).set('INDEX.html', html)), invalid],
      [buildProjectZip(new Map(index).set('../escape', html)), invalid],
      [oversized, /PROJECT_ARCHIVE_TOO_LARGE: Expanded content exceeds/],
      [buildProjectZip(multi), /Project "B" is missing required index.html/],
    ] as const) {
      await assert.rejects(h.archives.importProjects(h.authA, { requestId: randomUUID(), zipBytes }),
        (e: unknown) => isCloudError(e) && e.status === 400 && e.code === 'INVALID_ARGUMENT' && message.test(e.message));
    }
    assert.equal(h.storage.objects.size, 0);
    assert.equal(h.pgClient.rows('projects').length, 0);
    assert.equal(h.pgClient.rows('idempotency_receipts').length, 0);
    const result = await h.archives.importProjects(h.authA, {
      requestId: randomUUID(), zipBytes: buildProjectZip(multi.set('b/index.html', html)),
    });
    assert.deepEqual(result.imported.map(p => p.title), ['A', 'B']);
  });

  it('imports external scripts without building a virtual lint snapshot and replays the receipt', async (t) => {
    const h = createHarness();
    const listFiles = t.mock.method(InMemoryVirtualProject.prototype, 'listFiles');
    const script = Buffer.from('console.log(42)');
    const zipBytes = buildProjectZip(new Map([
      ['index.html', Buffer.from('<script src="lib.js"></script>')], ['lib.js', script],
    ]));
    const input = { requestId: randomUUID(), zipBytes };
    const result = await h.archives.importProjects(h.authA, input);
    assert.equal(listFiles.mock.callCount(), 0);
    assert.equal(result.totalFiles, 2);
    assert.ok([...h.storage.objects.keys()].some(key => key.endsWith(sha256Hex(script))));
    assert.equal((await h.archives.importProjects(h.authA, input)).replayed, true);
  });
}
