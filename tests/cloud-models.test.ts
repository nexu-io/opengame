import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  CloudTurnError,
  cloudModelAcceptsImages,
  createCloudModelReader,
  listPublicCloudModels,
  normalizeModelList,
  resetCloudModelCacheForTest,
  resolveCloudTurnModel,
  splitModelValue,
  type CloudModel,
} from '../gateway/cloud/pilot/models.ts';
import { pilotPreviewModels } from '../gateway/cloud/pilot/preview-models.ts';
import { AgentRuntimeRegistry, cloudRuntimeDirectory } from '../gateway/agent-runtimes.ts';
import type { PilotAccess } from '../gateway/cloud/pilot/authorization.ts';
import { PILOT_AGENT_ID, PILOT_RUNTIME_ID } from '../shared/agent-runtimes.ts';

const HAIKU = { provider: 'vela', id: 'claude-haiku-5.5', label: 'Claude Haiku 5.5', default: true };
const SONNET = { provider: 'vela', id: 'claude-sonnet-5.5', label: 'Claude Sonnet 5.5', default: false };
const MODELS = normalizeModelList([HAIKU, SONNET]);
const quiet = <T>(run: () => Promise<T>) => {
  const warn = console.warn;
  console.warn = () => {};
  return run().finally(() => { console.warn = warn; });
};

describe('cloud model list', () => {
  it('builds one option per model and keeps a single default', () => {
    const models = normalizeModelList([SONNET, HAIKU, { ...SONNET, default: true }]);
    assert.deepEqual(models.map(model => [model.value, model.label, model.isDefault]), [
      ['vela/claude-sonnet-5.5', 'Claude Sonnet 5.5', false],
      ['vela/claude-haiku-5.5', 'Claude Haiku 5.5', true],
    ]);
  });

  it('defaults to the first model when Pilot marks none, and skips malformed entries', () => {
    const models = normalizeModelList([
      { provider: 'bad/provider', id: 'x', label: 'x' },
      { provider: 'vela', id: '', label: 'empty' },
      { provider: 'vela', id: 'a'.repeat(301) },
      null,
      { provider: 'vela', id: 'plain' },
      { ...SONNET, default: false },
    ]);
    assert.deepEqual(models.map(model => [model.value, model.label, model.isDefault]), [
      ['vela/plain', 'plain', true],
      ['vela/claude-sonnet-5.5', 'Claude Sonnet 5.5', false],
    ]);
  });

  it('splits stored values at the first slash only', () => {
    assert.deepEqual(splitModelValue('vela/org/model'), { provider: 'vela', id: 'org/model' });
    assert.equal(splitModelValue('no-slash'), null);
    assert.equal(splitModelValue('/model'), null);
    assert.equal(splitModelValue('vela/'), null);
  });

  it('asks Pilot on every read', async () => {
    let calls = 0;
    const read = createCloudModelReader(async () => { calls += 1; return { models: [HAIKU] }; });
    await read();
    await read();
    assert.equal(calls, 2);
  });

  it('keeps only the last successful result and uses it when Pilot cannot answer', async () => {
    const answers: Array<unknown[] | Error> = [[HAIKU], [SONNET], new Error('down')];
    const read = createCloudModelReader(async () => {
      const next = answers.shift()!;
      if (next instanceof Error) throw next;
      return { models: next };
    });
    assert.deepEqual((await read())?.map(model => model.id), ['claude-haiku-5.5']);
    assert.deepEqual((await read())?.map(model => model.id), ['claude-sonnet-5.5']);
    assert.deepEqual((await quiet(read))?.map(model => model.id), ['claude-sonnet-5.5']);
  });

  it('reports no list when Pilot fails before any success, including a slow answer', async () => {
    assert.equal(await quiet(createCloudModelReader(async () => { throw new Error('down'); })), null);
    const slow = (signal: AbortSignal) => new Promise<{ models: unknown }>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    });
    const started = Date.now();
    assert.equal(await quiet(createCloudModelReader(slow, 30)), null);
    assert.ok(Date.now() - started < 1_000);
  });
});

describe('cloud runtime directory', () => {
  it('offers only Pilot, with every model as an option of one Agent', () => {
    const directory = cloudRuntimeDirectory(MODELS, 'https://app.example.test');
    assert.equal(directory.deploymentMode, 'cloud');
    assert.equal(directory.localDirectAvailable, false);
    assert.equal(directory.defaultRuntimeId, PILOT_RUNTIME_ID);
    assert.equal(directory.runtimes.length, 1);
    const [pilot] = directory.runtimes;
    assert.equal(pilot!.status, 'online');
    assert.deepEqual(pilot!.runnableAgentIds, [PILOT_AGENT_ID]);
    assert.deepEqual(pilot!.agents[0]!.models.map(model => [model.id, model.label, model.default ?? false]), [
      ['vela/claude-haiku-5.5', 'Claude Haiku 5.5', true],
      ['vela/claude-sonnet-5.5', 'Claude Sonnet 5.5', false],
    ]);
  });

  it('reports Pilot offline when the list is unavailable or empty', () => {
    for (const models of [null, []]) {
      const [pilot] = cloudRuntimeDirectory(models, 'https://app.example.test').runtimes;
      assert.equal(pilot!.status, 'offline');
      assert.deepEqual(pilot!.runnableAgentIds, []);
    }
  });
});

describe('cloud turn model', () => {
  const load = (models: CloudModel[] | null) => async () => models;
  const rejects = (promise: Promise<unknown>, status: number, code: string) =>
    assert.rejects(promise, (error: unknown) => error instanceof CloudTurnError && error.status === status && error.code === code);

  it('records the concrete default model instead of "default"', async () => {
    assert.equal(await resolveCloudTurnModel({}, { model: 'default' }, PILOT_RUNTIME_ID, load(MODELS)), 'vela/claude-haiku-5.5');
    assert.equal(await resolveCloudTurnModel({}, {}, PILOT_RUNTIME_ID, load(MODELS)), 'vela/claude-haiku-5.5');
  });

  it('resolves a retired automatic choice on an unstarted chat while honoring explicit requests', async () => {
    const chat = { model: 'deepseek/deepseek-v4-flash' };
    const current = normalizeModelList([{ provider: 'deepseek', id: 'deepseek-v4.1-flash', default: true }]);
    assert.equal(await resolveCloudTurnModel(chat, { model: 'default' }, PILOT_RUNTIME_ID, load(current)), current[0]!.value);
    await rejects(resolveCloudTurnModel(chat, { model: chat.model }, PILOT_RUNTIME_ID, load(current)), 400, 'MODEL_UNAVAILABLE');
    assert.equal(await resolveCloudTurnModel({ ...chat, threadId: 'started' }, { model: 'default' }, PILOT_RUNTIME_ID, load(current)), chat.model);
  });

  it('accepts a listed model and moves a request for this computer to Pilot', async () => {
    assert.equal(
      await resolveCloudTurnModel({}, { runtimeId: 'local', model: 'vela/claude-sonnet-5.5' }, PILOT_RUNTIME_ID, load(MODELS)),
      'vela/claude-sonnet-5.5',
    );
  });

  it('refuses bridge machines and other services', async () => {
    await rejects(resolveCloudTurnModel({}, { runtimeId: 'bridge:abc' }, PILOT_RUNTIME_ID, load(MODELS)), 403, 'RUNTIME_NOT_AVAILABLE');
    await rejects(resolveCloudTurnModel({}, { runtimeId: 'service:custom' }, PILOT_RUNTIME_ID, load(MODELS)), 403, 'RUNTIME_NOT_AVAILABLE');
  });

  it('refuses a model that is not in the list', async () => {
    await rejects(resolveCloudTurnModel({}, { model: 'vela/retired' }, PILOT_RUNTIME_ID, load(MODELS)), 400, 'MODEL_UNAVAILABLE');
  });

  it('reports cloud models unavailable when the list cannot be read or is empty', async () => {
    await rejects(resolveCloudTurnModel({}, {}, PILOT_RUNTIME_ID, load(null)), 503, 'CLOUD_MODELS_UNAVAILABLE');
    await rejects(resolveCloudTurnModel({}, {}, PILOT_RUNTIME_ID, load([])), 503, 'CLOUD_MODELS_UNAVAILABLE');
  });

  it('allows switching to another listed model once the conversation has a Pilot session without MODEL_LOCKED', async () => {
    const chat = { runtimeId: PILOT_RUNTIME_ID, model: 'vela/claude-haiku-5.5', threadId: 'session-1' };
    let calls = 0;
    const loader = async () => { calls += 1; return MODELS; };
    assert.equal(await resolveCloudTurnModel(chat, { model: 'default' }, PILOT_RUNTIME_ID, loader), 'vela/claude-haiku-5.5');
    assert.equal(await resolveCloudTurnModel(chat, { model: 'vela/claude-haiku-5.5' }, PILOT_RUNTIME_ID, loader), 'vela/claude-haiku-5.5');
    assert.equal(calls, 0);
    assert.equal(await resolveCloudTurnModel(chat, { model: 'vela/claude-sonnet-5.5' }, PILOT_RUNTIME_ID, loader), 'vela/claude-sonnet-5.5');
    assert.equal(calls, 1);
    await rejects(resolveCloudTurnModel(chat, { model: 'vela/retired' }, PILOT_RUNTIME_ID, loader), 400, 'MODEL_UNAVAILABLE');
    assert.equal(calls, 2);

    // An idle model switch updates `chat.model` before the session record changes: opening the next turn
    // still checks the caller's model list even when `input.model` is omitted or `'default'`.
    const idleSwitched = {
      runtimeId: PILOT_RUNTIME_ID,
      model: 'vela/claude-sonnet-5.5',
      threadId: 'session-1',
      remote: { session: { modelProvider: 'vela', modelId: 'claude-haiku-5.5' } },
    };
    assert.equal(await resolveCloudTurnModel(idleSwitched, { model: 'default' }, PILOT_RUNTIME_ID, loader), 'vela/claude-sonnet-5.5');
    assert.equal(calls, 3);
    await rejects(
      resolveCloudTurnModel(idleSwitched, {}, PILOT_RUNTIME_ID, load(normalizeModelList([HAIKU]))),
      400,
      'MODEL_UNAVAILABLE',
    );
  });

  it('lets the user pick again when no session was created yet', async () => {
    const chat = { runtimeId: PILOT_RUNTIME_ID, model: 'vela/claude-haiku-5.5' };
    assert.equal(await resolveCloudTurnModel(chat, { model: 'vela/claude-sonnet-5.5' }, PILOT_RUNTIME_ID, load(MODELS)), 'vela/claude-sonnet-5.5');
  });
});

describe('cloud model image input', () => {
  it('reads whether a model takes images from Pilot\'s input modalities; a model without them takes text only', async () => {
    const client = {
      async listModels() {
        return { models: [{ ...HAIKU, inputModalities: ['text' as const, 'image' as const] }, SONNET] };
      },
    };
    assert.equal(await cloudModelAcceptsImages(client, 'vela/claude-haiku-5.5'), true);
    assert.equal(await cloudModelAcceptsImages(client, 'vela/claude-sonnet-5.5'), false);
    assert.equal(await cloudModelAcceptsImages(client, 'vela/missing'), false);
    assert.equal(await cloudModelAcceptsImages(client, 'not-a-model-value'), false);
  });
});

describe('public cloud model catalog and fallback', () => {
  it('reads Pilot /v1/models without Authorization, retries once on cold-start failure, and caches the last good list', async () => {
    resetCloudModelCacheForTest();
    let calls = 0;
    const authHeaders: Array<string | undefined> = [];
    let mode: 'fail-once' | 'ok' | 'down' = 'fail-once';
    const server = createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        calls += 1;
        authHeaders.push(req.headers.authorization);
        if (mode === 'fail-once' && calls === 1) {
          res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":"starting"}');
          return;
        }
        if (mode === 'down') {
          res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":"down"}');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ models: [HAIKU, SONNET] }));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const env = { PILOT_URLS: `http://127.0.0.1:${port}`, PILOT_TICKET: 'must-never-be-sent' };
    try {
      const initial = await quiet(() => listPublicCloudModels({ env }));
      assert.equal(calls, 2, 'cold-start transient 503 retries once');
      assert.deepEqual(initial?.map(m => m.id), ['claude-haiku-5.5', 'claude-sonnet-5.5']);
      assert.deepEqual(authHeaders, [undefined, undefined], 'public /v1/models never sends Authorization or PILOT_TICKET');

      mode = 'down';
      const fallback = await quiet(() => listPublicCloudModels({ env }));
      assert.deepEqual(fallback?.map(m => m.id), ['claude-haiku-5.5', 'claude-sonnet-5.5'], 'falls back to cached catalog');
    } finally {
      resetCloudModelCacheForTest();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('fails over to a healthy Pilot replica when an earlier PILOT_URLS address hangs until its per-address timeout', async () => {
    resetCloudModelCacheForTest();
    const hungSockets = new Set<import('node:net').Socket>();
    const hungServer = createServer((_req, res) => {
      if (res.socket) hungSockets.add(res.socket);
      // Intentionally never respond so the per-address timeout trips.
    });
    const healthyServer = createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ models: [SONNET] }));
        return;
      }
      res.writeHead(404).end();
    });
    await Promise.all([
      new Promise<void>(resolve => hungServer.listen(0, '127.0.0.1', resolve)),
      new Promise<void>(resolve => healthyServer.listen(0, '127.0.0.1', resolve)),
    ]);
    const hungPort = (hungServer.address() as AddressInfo).port;
    const healthyPort = (healthyServer.address() as AddressInfo).port;
    const env = {
      PILOT_URLS: `http://127.0.0.1:${hungPort},http://127.0.0.1:${healthyPort}`,
    };
    try {
      const models = await quiet(() => listPublicCloudModels({ env, timeoutMs: 200, retryOnColdStart: false }));
      assert.deepEqual(models?.map(m => m.id), ['claude-sonnet-5.5']);
    } finally {
      resetCloudModelCacheForTest();
      for (const socket of hungSockets) socket.destroy();
      await Promise.all([
        new Promise<void>(resolve => hungServer.close(() => resolve())),
        new Promise<void>(resolve => healthyServer.close(() => resolve())),
      ]);
    }
  });

  it('keeps signed-in model directories isolated per AMR grant, retries transient 503 once, and separates guest previews from grants', async () => {
    resetCloudModelCacheForTest();
    const saved = { ...process.env };
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'cloud-models-entitlement-'));
    const originalPreviews = pilotPreviewModels.splice(0);
    let publicReads = 0;
    let unavailable = false;
    const alternate = { ...HAIKU, provider: 'other' };
    const vision = { ...SONNET, id: 'vision', inputModalities: ['text', 'image'] };
    let malformedCatalog: unknown;
    const publicModels = [HAIKU, SONNET, alternate, vision, { ...HAIKU, id: 'unlisted' }];
    const server = createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        if (req.headers.authorization === 'Bearer malformed-ticket') {
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(malformedCatalog));
          return;
        }
        if (req.headers.authorization === 'Bearer created-ticket' || req.headers.authorization === 'Bearer partial-ticket') {
          const partial = req.headers.authorization === 'Bearer partial-ticket';
          res.writeHead(partial ? 206 : 201, { 'content-type': 'application/json' })
            .end(JSON.stringify({ models: partial ? [HAIKU] : [] }));
          return;
        }
        if (req.headers.authorization === 'Bearer empty-ticket') {
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ models: [] }));
          return;
        }
        if (req.headers.authorization === 'Bearer pro-ticket') {
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ models: [HAIKU, SONNET] }));
          return;
        }
        if (req.headers.authorization === 'Bearer free-ticket') {
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ models: [HAIKU] }));
          return;
        }
        publicReads++;
        if (unavailable) {
          res.writeHead(503).end();
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ models: publicModels }));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    process.env.APP_DEPLOYMENT_MODE = 'cloud';
    process.env.PILOT_URLS = `http://127.0.0.1:${port}`;
    delete process.env.PILOT_TICKET;
    delete process.env.PILOT_TICKET_FILE;

    const makeAccess = (
      ticket: string,
      behavior?: () => CloudTurnError | null,
    ): { access: PilotAccess; opens: () => number } => {
      let count = 0;
      const access: PilotAccess = {
        sessionKey: ticket,
        async open() {
          count += 1;
          const failure = behavior?.();
          if (failure) throw failure;
          const { createPilotClient } = await import('../gateway/cloud/pilot/client.ts');
          const client = createPilotClient(process.env, { getTicket: async () => ticket })!;
          return {
            client,
            grant: { id: `g-${count}`, token: ticket, actor: ticket, workspace: 'w', expires: '9999-01-01T00:00:00Z' },
            revoke: async () => {},
            release: () => {},
          };
        },
        adopt: async () => { throw new Error('unused'); },
        discard: async () => {},
      };
      return { access, opens: () => count };
    };

    try {
      const registry = new AgentRuntimeRegistry(tempDir);

      // Warm the public guest cache first.
      const guestModels = await listPublicCloudModels();
      assert.equal(guestModels?.length, publicModels.length);

      // Pro user gets their own entitled list ([HAIKU, SONNET]) via their grant, not the public cache.
      const pro = makeAccess('pro-ticket');
      const proDir = await registry.directory('https://app.example.test', pro.access);
      assert.equal(pro.opens(), 1);
      assert.deepEqual(
        proDir.runtimes[0]?.agents[0]?.models.map(m => m.id),
        ['vela/claude-haiku-5.5', 'vela/claude-sonnet-5.5'],
      );

      // Free user still gets only [HAIKU], proving Pro's read never polluted a shared cache.
      const free = makeAccess('free-ticket');
      const freeDir = await registry.directory('https://app.example.test', free.access);
      assert.equal(free.opens(), 1);
      assert.deepEqual(
        freeDir.runtimes[0]?.agents[0]?.models.map(m => m.id),
        ['vela/claude-haiku-5.5'],
      );

      assert.equal(publicReads, 1);
      assert.equal(freeDir.runtimes[0]?.agents[0]?.previewModels, undefined);
      const origin = 'https://app.example.test';
      const paid = { provider: SONNET.provider, id: SONNET.id, label: SONNET.label, minPlan: 'plus' } as const;
      pilotPreviewModels.push(
        { ...HAIKU, minPlan: 'go' }, paid, paid, { ...alternate, minPlan: 'pro' },
        { ...vision, minPlan: 'plus' }, { ...paid, id: 'missing' },
      );
      const guest = (await registry.directory(origin)).runtimes[0]?.agents[0];
      assert.equal(guest?.models.length, publicModels.length);
      const other = { provider: alternate.provider, id: alternate.id, label: alternate.label, minPlan: 'pro' };
      assert.deepEqual(guest?.previewModels, [
        { provider: HAIKU.provider, id: HAIKU.id, label: HAIKU.label, minPlan: 'go' }, paid, other,
      ]);
      for (const payload of [{}, { models: {} }, { models: [null, { id: 'missing-provider' }] }]) {
        malformedCatalog = payload;
        const access = makeAccess('malformed-ticket').access;
        const runtime = (await quiet(() => registry.directory(origin, access))).runtimes[0];
        assert.equal(runtime?.status, 'offline', JSON.stringify(payload));
        assert.equal(runtime?.emptyModelGrant, undefined);
        assert.equal(runtime?.agents[0]?.previewModels, undefined);
      }
      const partial = (await registry.directory(origin, makeAccess('partial-ticket').access)).runtimes[0];
      assert.deepEqual(partial?.agents[0]?.models, freeDir.runtimes[0]?.agents[0]?.models);
      const empty = (await registry.directory(origin, makeAccess('empty-ticket').access)).runtimes[0];
      const created = (await registry.directory(origin, makeAccess('created-ticket').access)).runtimes[0];
      assert.deepEqual(created, empty);
      assert.equal(empty?.status, 'online');
      assert.equal(empty?.emptyModelGrant, true);
      assert.equal(empty?.error, undefined);
      assert.deepEqual(empty?.agents[0]?.models, []);
      assert.deepEqual(empty?.runnableAgentIds, []);
      assert.deepEqual(empty?.agents[0]?.previewModels, guest?.previewModels);
      const locked = (await registry.directory(origin, free.access)).runtimes[0]?.agents[0];
      assert.deepEqual(locked?.models, freeDir.runtimes[0]?.agents[0]?.models);
      assert.deepEqual(locked?.previewModels, [paid, other]);
      const upgraded = (await registry.directory(origin, pro.access)).runtimes[0]?.agents[0];
      assert.deepEqual(upgraded?.previewModels, [other]);
      assert.deepEqual(upgraded?.models, proDir.runtimes[0]?.agents[0]?.models);

      unavailable = true;
      assert.deepEqual(await quiet(() => registry.directory(origin, free.access)), freeDir);
      const cached = await quiet(() => registry.directory(origin));
      assert.deepEqual(cached.runtimes[0]?.agents[0]?.models, guest?.models);
      assert.equal(cached.runtimes[0]?.agents[0]?.previewModels, undefined);
      unavailable = false;

      // Transient 503 on first attempt recovers automatically via single retry.
      let failOnce = true;
      const flaky = makeAccess('pro-ticket', () => {
        if (failOnce) {
          failOnce = false;
          return new CloudTurnError(503, 'PILOT_AUTH_UNAVAILABLE', 'AMR blip');
        }
        return null;
      });
      const recovered = await quiet(() => registry.directory('https://app.example.test', flaky.access));
      assert.equal(flaky.opens(), 2);
      assert.equal(recovered.runtimes[0]?.status, 'online');

      // Persistent 503 retries once (2 opens) and degrades cleanly to offline without leaking public cache.
      const down = makeAccess('pro-ticket', () => new CloudTurnError(503, 'PILOT_AUTH_UNAVAILABLE', 'AMR down'));
      const degraded503 = await quiet(() => registry.directory('https://app.example.test', down.access));
      assert.equal(down.opens(), 2);
      assert.equal(degraded503.runtimes[0]?.emptyModelGrant, undefined);
      assert.equal(degraded503.runtimes[0]?.status, 'offline');
      assert.equal(degraded503.runtimes[0]?.agents[0]?.previewModels, undefined);

      // Lost AMR identity (401) does not retry and degrades cleanly to offline.
      const unauth = makeAccess('expired', () => new CloudTurnError(401, 'AMR_SESSION_REQUIRED', 'Sign in again'));
      const degraded401 = await quiet(() => registry.directory('https://app.example.test', unauth.access));
      assert.equal(unauth.opens(), 1);
      assert.equal(degraded401.runtimes[0]?.status, 'offline');
    } finally {
      pilotPreviewModels.splice(0, pilotPreviewModels.length, ...originalPreviews);
      process.env = saved;
      resetCloudModelCacheForTest();
      await rm(tempDir, { recursive: true, force: true });
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
