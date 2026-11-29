import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { dispatchGameTool, gameHttp, gameProjectsFor } from '../game-projects.ts';
import { buildPublishBundle } from '../gateway/web-publish-bundle.ts';
import {
  enableGameCloud,
  listProjectSecrets,
  readGameCloudOsStatus,
  readGameCloudUsage,
  setSupabaseCliExecutorForTests,
} from '../packages/game-cloud/index.ts';
import { runGameCloudCli } from '../packages/game-cloud/cli.ts';
import { handler } from '../server.ts';
import { gameTools } from '../shared/game-tools.ts';
import { phase1Tools } from '../shared/phase1-tools.ts';

async function readJsonBody(req: IncomingMessage, maxBytes = 8 * 1024 * 1024): Promise<any> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new Error('Payload too large');
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text ? JSON.parse(text) : {};
}

async function withServer(
  run: (ctx: { origin: string; workspace: string; service: ReturnType<typeof gameProjectsFor> }) => Promise<void>,
) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'openmotion-cloud-cli-mcp-'));
  const service = gameProjectsFor(workspace);
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    void gameHttp(req, res, url, workspace, readJsonBody).then(handled => {
      if (!handled) {
        res.writeHead(404);
        res.end('Not found');
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const origin = `http://127.0.0.1:${addr.port}`;
  try {
    await run({ origin, workspace, service });
  } finally {
    setSupabaseCliExecutorForTests(null);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(workspace, { recursive: true, force: true });
  }
}

async function apiJson(url: string, init: RequestInit = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : {} };
}

test('Cloud storage, secrets vault, AI metering, OS status, CLI, and project-bound MCP work end-to-end without altering tool counts', () => withServer(async ({ origin, workspace, service }) => {
  assert.equal(phase1Tools.length, 39);
  assert.equal(gameTools.length, 13);

  setSupabaseCliExecutorForTests({
    runSupabase: async () => ({ code: 127, stdout: '', stderr: 'not installed' }),
    checkDocker: async () => false,
  });

  const created = await dispatchGameTool(
    'openmotion_game_create',
    { prompt: 'Cloud Platform Binding Game', fullstack: false, targetPlatform: 'web' },
    workspace,
  );
  const gameId = created.game.id as string;
  const { dir: gameDir } = await service.locate(gameId, true);

  // Active enable wizard initialization with AI + initial secret
  const enabled = await enableGameCloud(gameDir, gameId, workspace, {
    provider: 'supabase-local',
    capabilities: { auth: true, database: true, functions: true, leaderboard: true, storage: true, ai: true },
    ai: { enabled: true, provider: 'openmotion-managed', allowedModels: ['gemini-2.5-flash'] },
    initialSecrets: { OPENAI_API_KEY: 'sk-test-project-secret-9999' },
  });
  assert.equal(enabled.provider, 'supabase-local');
  assert.equal(enabled.secretsCount, 1);
  assert.equal(enabled.binding?.gameId, gameId);

  // Secret must NEVER be stored inside gameDir or returned in raw form on list
  const listedSecrets = await listProjectSecrets(workspace, gameId);
  assert.equal(listedSecrets.length, 1);
  assert.equal(listedSecrets[0]?.name, 'OPENAI_API_KEY');
  assert.equal(listedSecrets[0]?.maskedValue, '••••9999');
  const manifestText = await readFile(path.join(gameDir, 'backend', 'cloud.manifest.json'), 'utf8');
  assert.equal(manifestText.includes('sk-test-project-secret-9999'), false);

  // Storage buckets & object lifecycle + traversal rejection + publish ZIP exclusion
  const createBucket = await apiJson(`${origin}/motion-api/games/${encodeURIComponent(gameId)}/backend/storage/buckets`, {
    method: 'POST',
    body: JSON.stringify({ name: 'avatars', public: true }),
  });
  assert.equal(createBucket.status, 201);
  assert.equal(createBucket.body.name, 'avatars');

  const traversalRes = await apiJson(`${origin}/motion-api/games/${encodeURIComponent(gameId)}/backend/storage/objects`, {
    method: 'POST',
    body: JSON.stringify({ bucket: 'avatars', path: '../escape.txt', contentText: 'nope' }),
  });
  assert.equal(traversalRes.status, 400);

  const uploadRes = await apiJson(`${origin}/motion-api/games/${encodeURIComponent(gameId)}/backend/storage/objects`, {
    method: 'POST',
    body: JSON.stringify({ bucket: 'avatars', path: 'hero/profile.json', contentText: '{"hp":100}' }),
  });
  assert.equal(uploadRes.status, 201);
  assert.equal(uploadRes.body.path, 'hero/profile.json');

  const downloadRes = await fetch(`${origin}/motion-api/games/${encodeURIComponent(gameId)}/backend/storage/object?bucket=avatars&path=${encodeURIComponent('hero/profile.json')}`);
  assert.equal(downloadRes.status, 200);
  assert.equal(await downloadRes.text(), '{"hp":100}');

  const bundle = await buildPublishBundle({
    dataDirectory: workspace,
    kind: 'game',
    targetId: gameId,
    sourcePath: gameDir,
    entryPath: 'index.html',
  });
  assert.equal(bundle.files.some(f => f.file.startsWith('backend')), false);
  const zipArchive = await service.exportZip(gameId);
  assert.equal(zipArchive.data.toString('utf8').includes('avatars'), false);
  assert.equal(zipArchive.data.toString('utf8').includes('sk-test-project-secret-9999'), false);

  // Scoped project API key creation & external HTTP MCP access
  const keyCreated = await apiJson(`${origin}/motion-api/games/${encodeURIComponent(gameId)}/backend/api-keys`, {
    method: 'POST',
    body: JSON.stringify({ label: 'External Commercial Agent' }),
  });
  assert.equal(keyCreated.status, 201);
  const rawKey = keyCreated.body.rawKey as string;
  assert.ok(rawKey.startsWith('om_cloud_'));

  // Cross-origin request WITHOUT Bearer key must be rejected (403)
  const crossOriginRejected = await apiJson(`${origin}/motion-api/games/${encodeURIComponent(gameId)}/backend/mcp`, {
    method: 'POST',
    headers: { Origin: 'https://evil.example.com' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(crossOriginRejected.status, 403);

  // Cross-origin request WITH valid project Bearer key succeeds
  const mcpInit = await apiJson(`${origin}/motion-api/games/${encodeURIComponent(gameId)}/backend/mcp`, {
    method: 'POST',
    headers: {
      Origin: 'https://app.partner.example',
      Authorization: `Bearer ${rawKey}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  });
  assert.equal(mcpInit.status, 200);
  assert.equal(mcpInit.body.result.protocolVersion, '2025-03-26');

  const mcpAiCall = await apiJson(`${origin}/motion-api/games/${encodeURIComponent(gameId)}/backend/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${rawKey}` },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'cloud_ai_invoke', arguments: { prompt: 'Generate dungeon hint', runName: 'mcp-test' } },
    }),
  });
  assert.equal(mcpAiCall.status, 200);
  // Without a configured custom AI gateway, live AI invocation must fail explicitly rather than fabricating metered success.
  assert.ok(mcpAiCall.body.error?.message?.includes('not configured'));

  // An os-scoped API key cannot mint new keys or escalate to secrets/mcp scopes.
  const osOnlyKey = await apiJson(`${origin}/motion-api/games/${encodeURIComponent(gameId)}/backend/api-keys`, {
    method: 'POST',
    body: JSON.stringify({ label: 'OS Reader', scopes: ['os'] }),
  });
  assert.equal(osOnlyKey.status, 201);
  const escalateRes = await apiJson(`${origin}/motion-api/games/${encodeURIComponent(gameId)}/backend/api-keys`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${osOnlyKey.body.rawKey}` },
    body: JSON.stringify({ label: 'Escalated', scopes: ['secrets', 'mcp'] }),
  });
  assert.equal(escalateRes.status, 403);

  // Revoke key -> subsequent Bearer call fails with 401
  const keyId = keyCreated.body.key.id as string;
  await apiJson(`${origin}/motion-api/games/${encodeURIComponent(gameId)}/backend/api-keys/${encodeURIComponent(keyId)}`, {
    method: 'DELETE',
  });
  const revokedRes = await apiJson(`${origin}/motion-api/games/${encodeURIComponent(gameId)}/backend/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${rawKey}` },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'cloud_status', arguments: {} },
    }),
  });
  assert.equal(revokedRes.status, 200);
  assert.ok(revokedRes.body.error?.message?.includes('Invalid or revoked'));

  // OS status & usage summary
  const [osStatus, usage] = await Promise.all([
    readGameCloudOsStatus(gameDir, gameId, workspace),
    readGameCloudUsage(gameDir, gameId, '24h'),
  ]);
  assert.equal(osStatus.gameId, gameId);
  assert.ok(osStatus.mcpHttpPath.includes('/backend/mcp'));
  assert.equal(usage.aiRequests, 0);
  assert.ok(usage.mcpCalls >= 1);

  // Project-bound CLI (in-process)
  let cliOut = '';
  await runGameCloudCli(['storage', 'ls', 'avatars', '--game', gameId, '--workspace', workspace], {
    write: s => { cliOut += s; },
  });
  const parsedLs = JSON.parse(cliOut);
  assert.equal(parsedLs.bucket, 'avatars');
  assert.ok(existsSync(path.join(gameDir, 'backend', 'storage', 'avatars', 'hero', 'profile.json')));

  const sampleUpload = path.join(workspace, 'upload.txt');
  await writeFile(sampleUpload, 'hello-cli', 'utf8');
  await runGameCloudCli(['storage', 'put', 'avatars', 'cli-note.txt', sampleUpload, '--game', gameId, '--workspace', workspace], {
    write: () => {},
  });
  assert.equal(await readFile(path.join(gameDir, 'backend', 'storage', 'avatars', 'cli-note.txt'), 'utf8'), 'hello-cli');

  // Game file search endpoint for Code Editor content search
  const searchRes = await apiJson(`${origin}/motion-api/games/${encodeURIComponent(gameId)}/search?q=canvas`);
  assert.equal(searchRes.status, 200);
  assert.ok(Array.isArray(searchRes.body.results));

  // RLS policies inspection over HTTP + CLI, and SQL validation over HTTP
  const policiesRes = await apiJson(`${origin}/motion-api/games/${encodeURIComponent(gameId)}/backend/policies`);
  assert.equal(policiesRes.status, 200);
  assert.ok(Array.isArray(policiesRes.body.policies));
  assert.ok(policiesRes.body.policies.length > 0);
  assert.equal(policiesRes.body.source, 'migration');

  const emptySqlRes = await apiJson(`${origin}/motion-api/games/${encodeURIComponent(gameId)}/backend/sql`, {
    method: 'POST',
    body: JSON.stringify({ query: '   ' }),
  });
  assert.equal(emptySqlRes.status, 400);

  let cliPoliciesOut = '';
  await runGameCloudCli(['db', 'policies', '--game', gameId, '--workspace', workspace], {
    write: s => { cliPoliciesOut += s; },
  });
  const parsedPolicies = JSON.parse(cliPoliciesOut);
  assert.ok(Array.isArray(parsedPolicies.policies));
  assert.ok(parsedPolicies.policies.length > 0);

  // Verify full server.ts handler allows Bearer om_cloud_* POST without same-origin header
  const fullServer = createServer((req, res) => void handler(req, res));
  await new Promise<void>(resolve => fullServer.listen(0, '127.0.0.1', resolve));
  const fullAddr = fullServer.address();
  assert.ok(fullAddr && typeof fullAddr !== 'string');
  try {
    const res = await fetch(`http://127.0.0.1:${fullAddr.port}/motion-api/games/${encodeURIComponent(gameId)}/backend/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://external-agent.example',
        Authorization: 'Bearer om_cloud_dummy_token',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    // Server origin guard allows route through to project handler (200 JSON-RPC or project check), not 403 CSRF block
    assert.notEqual(res.status, 403);
  } finally {
    fullServer.closeAllConnections();
    await new Promise<void>(resolve => fullServer.close(() => resolve()));
  }

  // Stdio MCP smoke via subprocess (piping stdin and closing EOF explicitly)
  const stdioOut = await new Promise<string>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--experimental-strip-types', 'packages/game-cloud/mcp.ts', '--game', gameId, '--workspace', workspace],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`stdio MCP timed out. stderr=${err}`));
    }, 10_000);
    child.stdout.on('data', chunk => { out += String(chunk); });
    child.stderr.on('data', chunk => { err += String(chunk); });
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`stdio MCP exited ${code}: ${err}`));
    });
    child.stdin.end(`${JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/list' })}\n`);
  });
  const stdioReply = JSON.parse(stdioOut.trim().split('\n')[0]!);
  assert.equal(stdioReply.id, 11);
  assert.equal(stdioReply.result.tools.length, 16);
  const toolNames = new Set((stdioReply.result.tools as Array<{ name: string }>).map(t => t.name));
  assert.ok(toolNames.has('cloud_db_sql'));
  assert.ok(toolNames.has('cloud_db_policies'));
  assert.ok(toolNames.has('cloud_config_update'));
  assert.ok(toolNames.has('cloud_push'));
}));
