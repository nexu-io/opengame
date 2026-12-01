import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fixture } from './fixtures.ts';
import { pluginRoot } from '../hyperframes.ts';
import { handler } from '../server.ts';
import { mcpHttpFor } from '../gateway/mcp-http.ts';
import { withCallerSurfaceEnv } from '../gateway/agent-discovery.ts';
import { AssetAgentRpc } from '../gateway/asset-chat.ts';
import { validProperties } from '../tracking/core.ts';
import { omEvents as eventRegistry } from '../tracking/events.ts';
import { mcpCallerSurfaces, normalizeMcpCallerSurface } from '../tracking/tool-fields.ts';

test('caller_surface schema allows closed enum values and rejects arbitrary strings', () => {
  assert.deepEqual([...mcpCallerSurfaces], ['external_mcp', 'studio_super_agent', 'studio_asset_chat']);
  assert.equal(normalizeMcpCallerSurface('external_mcp'), 'external_mcp');
  assert.equal(normalizeMcpCallerSurface('  STUDIO_SUPER_AGENT '), 'studio_super_agent');
  assert.equal(normalizeMcpCallerSurface('studio_asset_chat'), 'studio_asset_chat');
  assert.equal(normalizeMcpCallerSurface('arbitrary_surface'), undefined);
  assert.equal(normalizeMcpCallerSurface(''), undefined);
  assert.equal(normalizeMcpCallerSurface(123), undefined);

  const base = {
    tool_name: 'motion_list_templates',
    call_id: crypto.randomUUID(),
    accepted: true,
    outcome: 'success',
    duration_ms: 12,
  };
  for (const surface of mcpCallerSurfaces) {
    assert.equal(validProperties(eventRegistry, 'mcp_tool_started', { tool_name: base.tool_name, call_id: base.call_id, accepted: true, caller_surface: surface }), true);
    assert.equal(validProperties(eventRegistry, 'mcp_tool_finished', { ...base, caller_surface: surface }), true);
  }
  assert.equal(validProperties(eventRegistry, 'mcp_tool_finished', { ...base, caller_surface: 'untrusted_free_text' }), false);
});

test('real stdio mcp.ts emits caller_surface across default, env, _meta, invalid fallback, and internalProbe suppression', () => fixture(async store => {
  const events: any[] = [];
  const context = { runtimeRoot: pluginRoot };
  const server = createServer(async (req, res) => {
    if (req.url?.startsWith('/batch')) {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      events.push(...JSON.parse(Buffer.concat(chunks).toString()).batch);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"status":1}');
    } else {
      await handler(req, res, store, context);
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  await writeFile(path.join(store.directory, 'preview.json'), JSON.stringify({ port: address.port }));

  async function runStdio(messages: unknown[], extraEnv: Record<string, string | undefined> = {}) {
    const testRunId = crypto.randomUUID();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      MOTION_DATA_DIR: store.directory,
      OPENMOTION_TELEMETRY: '1',
      DO_NOT_TRACK: '0',
      OPENMOTION_TRACKING_ENV: 'test',
      OPENMOTION_TRACKING_TEST_RUN_ID: testRunId,
      OPENMOTION_POSTHOG_HOST: `http://127.0.0.1:${address.port}`,
      OPENMOTION_POSTHOG_KEY: 'phc_test',
    };
    delete env.OPENGAME_CALLER_SURFACE;
    delete env.OPENMOTION_CALLER_SURFACE;
    for (const [k, v] of Object.entries(extraEnv)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }

    const beforeCount = events.length;
    const child = spawn(process.execPath, ['--experimental-strip-types', 'mcp.ts'], {
      cwd: pluginRoot,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let output = '', error = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { error += chunk; });
    const done = new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', code => code === 0 ? resolve() : reject(new Error(`mcp.ts exited ${code}: ${error}`)));
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
    try {
      child.stdin.end(messages.map(m => JSON.stringify(m) + '\n').join(''));
      await done;
    } finally {
      clearTimeout(timer);
    }
    const batch = events.slice(beforeCount).filter(ev => ev.properties?.test_run_id === testRunId);
    const replies = output.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    return { batch, replies, testRunId };
  }

  try {
    const listCall = (id: number, meta?: Record<string, unknown>) => ({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: {
        name: 'openmotion_list_templates',
        arguments: {},
        ...(meta ? { _meta: meta } : {}),
      },
    });

    // Case 1: Default external MCP
    const c1 = await runStdio([listCall(1)]);
    const s1 = c1.batch.filter(e => e.event === 'mcp_tool_started');
    const f1 = c1.batch.filter(e => e.event === 'mcp_tool_finished');
    assert.equal(s1.length, 1);
    assert.equal(f1.length, 1);
    assert.equal(s1[0].properties.caller_surface, 'external_mcp');
    assert.equal(f1[0].properties.caller_surface, 'external_mcp');
    assert.equal(s1[0].properties.call_id, f1[0].properties.call_id);
    assert.equal(f1[0].properties.env, 'test');

    // Case 2: Studio Super Agent via OPENGAME_CALLER_SURFACE env
    const c2 = await runStdio([listCall(2)], { OPENGAME_CALLER_SURFACE: 'studio_super_agent' });
    const s2 = c2.batch.filter(e => e.event === 'mcp_tool_started');
    const f2 = c2.batch.filter(e => e.event === 'mcp_tool_finished');
    assert.equal(s2.length, 1);
    assert.equal(f2.length, 1);
    assert.equal(s2[0].properties.caller_surface, 'studio_super_agent');
    assert.equal(f2[0].properties.caller_surface, 'studio_super_agent');

    // Case 3: Studio Asset Chat via OPENMOTION_CALLER_SURFACE fallback env
    const c3 = await runStdio([listCall(3)], { OPENMOTION_CALLER_SURFACE: 'studio_asset_chat' });
    assert.equal(c3.batch.find(e => e.event === 'mcp_tool_finished')?.properties.caller_surface, 'studio_asset_chat');

    // Case 4: Explicit _meta overrides env
    const c4 = await runStdio(
      [listCall(4, { 'opengame/callerSurface': 'studio_super_agent' })],
      { OPENGAME_CALLER_SURFACE: 'external_mcp' },
    );
    assert.equal(c4.batch.find(e => e.event === 'mcp_tool_started')?.properties.caller_surface, 'studio_super_agent');
    assert.equal(c4.batch.find(e => e.event === 'mcp_tool_finished')?.properties.caller_surface, 'studio_super_agent');

    // Case 5: Invalid env safely degrades to external_mcp without breaking tool execution
    const c5 = await runStdio([listCall(5)], { OPENGAME_CALLER_SURFACE: 'spoofed_value' });
    assert.equal(Boolean(c5.replies[0]?.result?.isError), false);
    assert.equal(c5.batch.find(e => e.event === 'mcp_tool_finished')?.properties.caller_surface, 'external_mcp');

    // Case 6: Negative control — internalProbe emits 0 MCP lifecycle events
    const c6 = await runStdio([listCall(6, { 'openmotion/internalProbe': true })], { OPENGAME_CALLER_SURFACE: 'studio_super_agent' });
    assert.equal(c6.batch.filter(e => e.event === 'mcp_tool_started' || e.event === 'mcp_tool_finished').length, 0);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}, false));

test('Streamable HTTP /mcp reads X-OpenGame-Caller-Surface header, emits exact caller_surface events, and mcp-http-relay forwards OPENGAME_CALLER_SURFACE', () => fixture(async store => {
  const receivedHeaders: Record<string, string | undefined>[] = [];
  const events: any[] = [];
  const testRunId = crypto.randomUUID();
  const prevEnv = {
    OPENMOTION_TELEMETRY: process.env.OPENMOTION_TELEMETRY,
    DO_NOT_TRACK: process.env.DO_NOT_TRACK,
    OPENMOTION_TRACKING_ENV: process.env.OPENMOTION_TRACKING_ENV,
    OPENMOTION_TRACKING_TEST_RUN_ID: process.env.OPENMOTION_TRACKING_TEST_RUN_ID,
    OPENMOTION_POSTHOG_HOST: process.env.OPENMOTION_POSTHOG_HOST,
    OPENMOTION_POSTHOG_KEY: process.env.OPENMOTION_POSTHOG_KEY,
    OPENGAME_CALLER_SURFACE: process.env.OPENGAME_CALLER_SURFACE,
    OPENMOTION_CALLER_SURFACE: process.env.OPENMOTION_CALLER_SURFACE,
  };
  const context = { runtimeRoot: pluginRoot };
  const server = createServer(async (req, res) => {
    if (req.url?.startsWith('/batch')) {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      events.push(...JSON.parse(Buffer.concat(chunks).toString()).batch);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"status":1}');
      return;
    }
    if (req.url === '/mcp' && req.method === 'POST') {
      receivedHeaders.push({
        callerSurface: typeof req.headers['x-opengame-caller-surface'] === 'string'
          ? req.headers['x-opengame-caller-surface']
          : undefined,
      });
    }
    await handler(req, res, store, context);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const origin = `http://127.0.0.1:${port}`;
  await writeFile(path.join(store.directory, 'preview.json'), JSON.stringify({ port }));

  process.env.OPENMOTION_TELEMETRY = '1';
  process.env.DO_NOT_TRACK = '0';
  process.env.OPENMOTION_TRACKING_ENV = 'test';
  process.env.OPENMOTION_TRACKING_TEST_RUN_ID = testRunId;
  process.env.OPENMOTION_POSTHOG_HOST = origin;
  process.env.OPENMOTION_POSTHOG_KEY = 'phc_test';
  delete process.env.OPENGAME_CALLER_SURFACE;
  delete process.env.OPENMOTION_CALLER_SURFACE;

  const gateway = mcpHttpFor(store);

  try {
    // CORS preflight advertises X-OpenGame-Caller-Surface
    const optRes = await fetch(`${origin}/mcp`, { method: 'OPTIONS' });
    assert.equal(optRes.status, 204);
    assert.match(optRes.headers.get('access-control-allow-headers') ?? '', /X-OpenGame-Caller-Surface/i);

    const { token } = await gateway.tokenStore.create('relay-test', 'read', `${origin}/mcp`);

    // 1. Direct HTTP tools/call without header -> external_mcp
    const rDefault = await fetch(`${origin}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'openmotion_list_templates', arguments: {} } }),
    });
    assert.equal(rDefault.status, 200);

    // 2. Direct HTTP tools/call with invalid header -> degrades safely to external_mcp
    const rInvalid = await fetch(`${origin}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-OpenGame-Caller-Surface': 'spoofed_value' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'openmotion_list_templates', arguments: {} } }),
    });
    assert.equal(rInvalid.status, 200);

    // 3. Spawn mcp-http-relay.ts with OPENGAME_CALLER_SURFACE=studio_super_agent and invoke tools/call
    const relayPath = path.join(pluginRoot, 'gateway', 'mcp-http-relay.ts');
    const child = spawn(process.execPath, ['--experimental-strip-types', relayPath], {
      cwd: pluginRoot,
      env: {
        ...process.env,
        OM_MCP_URL: `${origin}/mcp`,
        OM_MCP_TOKEN: token,
        OPENGAME_CALLER_SURFACE: 'studio_super_agent',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '', err = '';
    child.stdout.on('data', c => { out += c; });
    child.stderr.on('data', c => { err += c; });
    const done = new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', code => code === 0 ? resolve() : reject(new Error(`relay exited ${code}: ${err}`)));
    });
    child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'openmotion_list_templates', arguments: {} } }) + '\n');
    await done;

    const reply = JSON.parse(out.trim());
    assert.equal(Boolean(reply.result?.isError), false);
    assert.equal(receivedHeaders.at(-1)?.callerSurface, 'studio_super_agent');

    // Flush async batch sender (poll briefly up to 3s for batch delivery)
    for (let i = 0; i < 30; i++) {
      const doneEvs = events.filter(ev => ev.event === 'mcp_tool_finished' && ev.properties?.test_run_id === testRunId);
      if (doneEvs.length >= 3) break;
      await new Promise(r => setTimeout(r, 100));
    }
    const httpFinished = events.filter(ev => ev.event === 'mcp_tool_finished' && ev.properties?.test_run_id === testRunId);
    const httpStarted = events.filter(ev => ev.event === 'mcp_tool_started' && ev.properties?.test_run_id === testRunId);
    assert.equal(httpStarted.length, 3);
    assert.equal(httpFinished.length, 3);
    assert.deepEqual(
      httpFinished.map(ev => ev.properties.caller_surface),
      ['external_mcp', 'external_mcp', 'studio_super_agent'],
    );
    assert.deepEqual(
      httpStarted.map(ev => ev.properties.caller_surface),
      ['external_mcp', 'external_mcp', 'studio_super_agent'],
    );
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await gateway.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}, false));

test('withCallerSurfaceEnv propagates OPENGAME_CALLER_SURFACE into real spawned AssetAgentRpc child processes', async () => {
  const merged = withCallerSurfaceEnv({ windowsVerbatimArguments: true }, 'studio_super_agent', { EXISTING: '1' });
  assert.equal(merged.windowsVerbatimArguments, true);
  assert.equal(merged.env.EXISTING, '1');
  assert.equal(merged.env.OPENGAME_CALLER_SURFACE, 'studio_super_agent');

  for (const surface of ['studio_super_agent', 'studio_asset_chat'] as const) {
    let observed = '';
    const rpc = new AssetAgentRpc(
      process.execPath,
      pluginRoot,
      msg => {
        if (msg?.method === 'env/report') observed = String(msg.params?.surface || '');
      },
      () => {},
      ['-e', 'process.stdout.write(JSON.stringify({ method: "env/report", params: { surface: process.env.OPENGAME_CALLER_SURFACE || "" } }) + "\\n");'],
      withCallerSurfaceEnv(undefined, surface),
    );
    await new Promise<void>(resolve => rpc.child.once('close', () => resolve()));
    assert.equal(observed, surface);
  }
});
