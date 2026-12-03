import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AssetLibrary } from '../gateway/asset-library.ts';
import type { AssetAgentRpc } from '../gateway/asset-chat.ts';
import {
  buildIsolatedCodexConfigToml,
  evaluateCodexAutoApproval,
  isTransientCodexRoutingError,
  prepareManagedCodexHome,
  sanitizeAssistantHostPaths,
} from '../gateway/super-agent-codex.ts';
import { buildResourceContextManifest, UPLOAD_TEXT_EXCERPT_MAX_BYTES } from '../gateway/super-agent-resources.ts';
import { SuperAgentConversations } from '../gateway/super-agent.ts';
import { execute, pluginRoot } from '../hyperframes.ts';
import { Phase1Service } from '../phase1.ts';
import { verificationBinaries } from '../scripts/verify-export.ts';
import { fixture } from './fixtures.ts';

function createPhase1(store: any) {
  return new Phase1Service(store, pluginRoot, {
    origin: () => 'http://127.0.0.1:4173',
    nativeUrl: () => undefined,
    openProject: async () => {},
    mutation: async fn => fn(),
    cancel: async () => ({ id: 'x', state: 'cancelled' } as any),
  });
}

async function generateTestMedia(directory: string, filename: string, input: string[], output: string[] = []): Promise<string> {
  const file = path.join(directory, filename);
  const res = await execute(verificationBinaries().ffmpeg, ['-v', 'error', ...input, ...output, '-y', file], directory, 20_000);
  assert.equal(res.code, 0, res.stderr);
  return file;
}

// ---------------------------------------------------------------------------
// 1. Managed isolated CODEX_HOME (P0-4)
// ---------------------------------------------------------------------------

test('prepareManagedCodexHome symlinks auth.json, preserves provider routing, excludes host memories/plugins/notify, and honors OPENMOTION_PRESERVE_CODEX_HOME', async () => {
  const tmpBase = await mkdtemp(path.join(os.tmpdir(), 'om-codex-home-test-'));
  try {
    const hostCodexHome = path.join(tmpBase, 'host-codex');
    const superAgentRoot = path.join(tmpBase, 'workspace', 'super-agent');
    await mkdir(path.join(hostCodexHome, 'memories'), { recursive: true });
    await mkdir(path.join(hostCodexHome, 'plugins'), { recursive: true });
    await mkdir(path.join(hostCodexHome, 'skills'), { recursive: true });
    await writeFile(path.join(hostCodexHome, 'auth.json'), JSON.stringify({ access_token: 'test-token' }), 'utf8');
    await writeFile(path.join(hostCodexHome, 'AGENTS.md'), 'Personal host instructions that must not leak', 'utf8');
    await writeFile(path.join(hostCodexHome, 'memories', 'secret.md'), 'Private memory', 'utf8');
    await writeFile(path.join(hostCodexHome, 'plugins', 'evil.json'), '{}', 'utf8');
    await writeFile(path.join(hostCodexHome, 'custom-catalog.json'), '{"models":[]}', 'utf8');
    await writeFile(
      path.join(hostCodexHome, 'config.toml'),
      [
        'openai_base_url = "https://magpie.internal/v1"',
        'model_catalog_json = "custom-catalog.json"',
        'model_provider = "magpie"',
        'model = "gpt-5.4"',
        'notify = [',
        '  "bash",',
        '  "/Users/alice/notify.sh"',
        ']',
        'instructions = """',
        'Personal multi-line instructions',
        '"""',
        '',
        '[model_providers.magpie]',
        'name = "Magpie Gateway"',
        'base_url = "https://magpie.internal/v1"',
        'wire_api = "responses"',
        '',
        '[model_providers.magpie.http_headers]',
        'X-Client = "openmotion-test"',
        '',
        '[mcp_servers.personal_calendar]',
        'command = "npx"',
        'args = ["-y", "personal-calendar-mcp"]',
        '',
        '[plugins.personal_plugin]',
        'enabled = true',
        '',
        '[features]',
        'computer_use = true',
        'memories = true',
        'plugins = true',
      ].join('\n'),
      'utf8',
    );

    const managedDir = await prepareManagedCodexHome({
      superAgentRoot,
      hostCodexHome,
      env: {},
    });
    assert.ok(managedDir, 'expected managed CODEX_HOME directory');
    assert.equal(managedDir, path.join(superAgentRoot, 'codex-home'));

    // auth.json is symlinked (or copied on platforms without symlink rights)
    const authStat = await lstat(path.join(managedDir, 'auth.json'));
    assert.ok(authStat.isSymbolicLink() || authStat.isFile());
    if (authStat.isSymbolicLink()) {
      const linkTarget = await readlink(path.join(managedDir, 'auth.json'));
      assert.equal(path.resolve(managedDir, linkTarget), path.resolve(hostCodexHome, 'auth.json'));
    }

    // Host memories, AGENTS.md, plugins, and skills are NOT copied or symlinked
    for (const forbidden of ['memories', 'AGENTS.md', 'plugins', 'skills']) {
      await assert.rejects(() => lstat(path.join(managedDir, forbidden)), { code: 'ENOENT' });
    }

    const generatedConfig = await readFile(path.join(managedDir, 'config.toml'), 'utf8');
    // Preserved routing and provider keys
    assert.match(generatedConfig, /openai_base_url = "https:\/\/magpie\.internal\/v1"/);
    assert.match(generatedConfig, /model_provider = "magpie"/);
    assert.ok(
      generatedConfig.includes(path.resolve(hostCodexHome, 'custom-catalog.json').replace(/\\/g, '\\\\')),
      'relative model_catalog_json must resolve against host CODEX_HOME',
    );
    assert.match(generatedConfig, /\[model_providers\.magpie\]/);
    assert.match(generatedConfig, /base_url = "https:\/\/magpie\.internal\/v1"/);
    assert.match(generatedConfig, /\[model_providers\.magpie\.http_headers\]/);
    assert.match(generatedConfig, /X-Client = "openmotion-test"/);

    // Stripped personal notify, instructions, MCP servers, and plugins
    assert.equal(generatedConfig.includes('notify'), false);
    assert.equal(generatedConfig.includes('Personal multi-line instructions'), false);
    assert.equal(generatedConfig.includes('personal_calendar'), false);
    assert.equal(generatedConfig.includes('personal_plugin'), false);

    // Explicitly disabled CUA, browser, memory, and plugin features
    assert.match(generatedConfig, /\[features\]/);
    assert.match(generatedConfig, /computer_use = false/);
    assert.match(generatedConfig, /memories = false/);
    assert.match(generatedConfig, /plugins = false/);
    assert.match(generatedConfig, /browser_use = false/);
    assert.match(generatedConfig, /view_image = true/);

    // Explicit env override preserves host CODEX_HOME without generating isolated override
    const preserved = await prepareManagedCodexHome({
      superAgentRoot,
      hostCodexHome,
      env: { OPENMOTION_PRESERVE_CODEX_HOME: '1' },
    });
    assert.equal(preserved, undefined);

    // Clean config generation works even when host config.toml is missing
    const minimalConfig = buildIsolatedCodexConfigToml(null);
    assert.match(minimalConfig, /computer_use = false/);
    assert.match(minimalConfig, /memories = false/);
  } finally {
    await rm(tmpBase, { recursive: true, force: true });
  }
});

test('SuperAgentConversations injects managed isolated CODEX_HOME when launching Codex app-server', () => fixture(async store => {
  const hostCodexHome = path.join(store.directory, 'mock-host-codex');
  await mkdir(hostCodexHome, { recursive: true });
  await writeFile(path.join(hostCodexHome, 'auth.json'), '{"token":"ok"}', 'utf8');
  await writeFile(path.join(hostCodexHome, 'config.toml'), 'openai_base_url = "https://proxy.example/v1"\n', 'utf8');

  let capturedCodexHome: string | undefined;
  class EnvCapturingRpc {
    onNotification: (msg: any) => void;
    constructor(_bin: string, _cwd: string, onNotification: (msg: any) => void, _onError: (e: Error) => void, _args?: string[], spawnOptions?: any) {
      this.onNotification = onNotification;
      capturedCodexHome = spawnOptions?.env?.CODEX_HOME;
    }
    async request(method: string) {
      if (method === 'initialize') return {};
      if (method === 'thread/start') return { thread: { id: 'thr-iso-1' } };
      if (method === 'turn/start') {
        queueMicrotask(() => {
          this.onNotification({ method: 'turn/completed', params: { turn: { id: 't1', status: 'completed' } } });
        });
        return { turn: { id: 't1' } };
      }
      return {};
    }
    send() {}
    close() {}
  }

  const service = new SuperAgentConversations(store, {
    resolve: async () => '/usr/local/bin/codex',
    rpc: EnvCapturingRpc as unknown as typeof AssetAgentRpc,
    hostCodexHome,
  });

  try {
    const chat = await service.create({ engine: 'codex', permissionMode: 'auto' });
    await service.start(chat.id, { requestId: 'req-iso-1', text: 'Hello' }, {
      origin: 'http://127.0.0.1:4173',
      phase1: () => createPhase1(store),
    });
    const done = await service.waitForChat(chat.id);
    assert.equal(done.state, 'idle');
    assert.equal(capturedCodexHome, path.join(store.directory, 'super-agent', 'codex-home'));
    const cfg = await readFile(path.join(capturedCodexHome!, 'config.toml'), 'utf8');
    assert.match(cfg, /openai_base_url = "https:\/\/proxy\.example\/v1"/);
    assert.match(cfg, /computer_use = false/);
  } finally {
    await service.close();
  }
}));

// ---------------------------------------------------------------------------
// 2. Tightened permissionMode === 'auto' sandbox escalation guard (P0-4)
// ---------------------------------------------------------------------------

test('evaluateCodexAutoApproval allows workspace-scoped actions and fails closed on repo, host-CLI, credential, and out-of-workspace escalations', async () => {
  const tmpBase = await mkdtemp(path.join(os.tmpdir(), 'om-auto-guard-test-'));
  try {
    const workspaceRoot = path.join(tmpBase, 'workspace');
    const chatWorkDir = path.join(workspaceRoot, 'super-agent', 'work', 'chat-1');
    const repoRoot = path.join(tmpBase, 'openmotion-repo');
    await mkdir(chatWorkDir, { recursive: true });
    await mkdir(path.join(repoRoot, 'gateway'), { recursive: true });

    const ctx = { workspaceRoot, chatWorkDir, repoRoot, homeDir: '/Users/alice' };

    // Allowed workspace-scoped commands and file changes
    assert.deepEqual(evaluateCodexAutoApproval('command', { command: 'npm test' }, ctx), { allowed: true });
    assert.deepEqual(
      evaluateCodexAutoApproval('command', { command: 'python3 -c "from pathlib import Path; Path(\'bgm.wav\').write_bytes(b\'RIFF\')"' }, ctx),
      { allowed: true },
    );
    assert.deepEqual(
      evaluateCodexAutoApproval('command', { command: `cat "${path.join(chatWorkDir, 'notes.txt')}"`, cwd: chatWorkDir }, ctx),
      { allowed: true },
    );
    assert.deepEqual(
      evaluateCodexAutoApproval('file', { grantRoot: chatWorkDir, changes: [{ path: path.join(chatWorkDir, 'out.json') }] }, ctx),
      { allowed: true },
    );

    // Blocked: external browser / GUI / desktop CLIs
    for (const cmd of [
      'ego-browser open https://example.com',
      'osascript -e \'tell application "QuickTime Player" to activate\'',
      'open -a "QuickTime Player" demo.mov',
      'screencapture /tmp/shot.png',
    ]) {
      const res = evaluateCodexAutoApproval('command', { command: cmd }, ctx);
      assert.equal(res.allowed, false, `expected blocked CLI: ${cmd}`);
    }

    // Blocked: personal ~/.agents/skills, ~/.codex/memories, and managed codex-home
    for (const cmd of [
      'ls ~/.agents/skills',
      'cat /Users/alice/.codex/memories/notes.md',
      'cat "$HOME/.codex/auth.json"',
      `cat "${path.join(workspaceRoot, 'super-agent', 'codex-home', 'auth.json')}"`,
      `cat "${path.join(workspaceRoot, 'account', 'session.json')}"`,
    ]) {
      const res = evaluateCodexAutoApproval('command', { command: cmd }, ctx);
      assert.equal(res.allowed, false, `expected blocked sensitive path: ${cmd}`);
    }

    // Blocked: reading or modifying OpenMotion source repository internals
    const repoRead = evaluateCodexAutoApproval('command', { command: `cat "${path.join(repoRoot, 'gateway', 'super-agent.ts')}"` }, ctx);
    assert.equal(repoRead.allowed, false);
    assert.match(repoRead.reason, /repository internals/i);

    const repoWrite = evaluateCodexAutoApproval('file', { changes: [{ path: path.join(repoRoot, 'gateway', 'super-agent.ts') }] }, ctx);
    assert.equal(repoWrite.allowed, false);

    // Blocked: writes or commands outside the workspace
    for (const badParams of [
      { command: 'echo oops > /tmp/outside-workspace.txt' },
      { command: 'cd /etc && ls' },
      { command: 'cat ../../../../etc/passwd' },
      { command: 'echo safe', cwd: '/tmp' },
      { command: 'ls', additionalPermissions: { fileSystem: { write: ['/tmp/escaped'] } } },
      { command: '' },
    ]) {
      const res = evaluateCodexAutoApproval('command', badParams, ctx);
      assert.equal(res.allowed, false, `expected blocked command params: ${JSON.stringify(badParams)}`);
    }

    // Blocked: out-of-workspace fileChange or opaque fileChange with no paths (fail-closed)
    assert.equal(evaluateCodexAutoApproval('file', { grantRoot: '/tmp/outside' }, ctx).allowed, false);
    assert.equal(evaluateCodexAutoApproval('file', {}, ctx).allowed, false);
    assert.equal(
      evaluateCodexAutoApproval('file', {}, { ...ctx, itemFiles: [path.join(repoRoot, 'server.ts')] }).allowed,
      false,
    );
  } finally {
    await rm(tmpBase, { recursive: true, force: true });
  }
});

test('SuperAgentConversations declines out-of-workspace and host-CLI escalations under permissionMode=auto while accepting workspace commands', () => fixture(async store => {
  const decisions = new Map<number, string>();

  class EscalationRpc {
    onNotification: (msg: any) => void;
    constructor(_bin: string, _cwd: string, onNotification: (msg: any) => void) {
      this.onNotification = onNotification;
    }
    async request(method: string) {
      if (method === 'initialize') return {};
      if (method === 'thread/start') return { thread: { id: 'thr-esc-1' } };
      if (method === 'turn/start') {
        queueMicrotask(() => {
          // 1. Blocked host browser CLI
          this.onNotification({
            id: 301,
            method: 'item/commandExecution/requestApproval',
            params: { itemId: 'cmd-1', command: 'ego-browser open https://example.com' },
          });
          // 2. Blocked repo internals fileChange (tracked via item/started)
          this.onNotification({
            method: 'item/started',
            params: {
              item: {
                id: 'fc-1',
                type: 'fileChange',
                changes: [{ path: path.join(pluginRoot, 'gateway', 'super-agent.ts'), kind: 'update' }],
              },
            },
          });
          this.onNotification({
            id: 302,
            method: 'item/fileChange/requestApproval',
            params: { itemId: 'fc-1' },
          });
          // 3. Allowed workspace-scoped command
          this.onNotification({
            id: 303,
            method: 'item/commandExecution/requestApproval',
            params: { itemId: 'cmd-2', command: 'node -e "console.log(123)"' },
          });
        });
        return { turn: { id: 'turn-esc-1' } };
      }
      return {};
    }
    send(payload: any) {
      if (typeof payload.id === 'number') {
        decisions.set(payload.id, payload.result?.decision);
      }
      if (decisions.size === 3) {
        queueMicrotask(() => {
          this.onNotification({ method: 'turn/completed', params: { turn: { id: 'turn-esc-1', status: 'completed' } } });
        });
      }
    }
    close() {}
  }

  const service = new SuperAgentConversations(store, {
    resolve: async () => '/usr/local/bin/codex',
    rpc: EscalationRpc as unknown as typeof AssetAgentRpc,
    hostCodexHome: path.join(store.directory, 'empty-codex-home'),
  });

  try {
    const chat = await service.create({ engine: 'codex', permissionMode: 'auto' });
    await service.start(chat.id, { requestId: 'req-esc-1', text: 'Run checks' }, {
      origin: 'http://127.0.0.1:4173',
      phase1: () => createPhase1(store),
    });
    const done = await service.waitForChat(chat.id);
    assert.equal(done.state, 'idle');
    assert.equal(decisions.get(301), 'decline', 'ego-browser CLI must be declined in auto mode');
    assert.equal(decisions.get(302), 'decline', 'repo-internals fileChange must be declined in auto mode');
    assert.equal(decisions.get(303), 'accept', 'workspace-scoped command must be accepted in auto mode');
    assert.equal(done.lastTurnDiagnostics?.blockedEscalations?.length, 2);
    assert.ok(done.messages.some(m => m.role === 'tool' && m.toolEvent?.status === 'failed' && /ego-browser/i.test(m.toolEvent.summary ?? '')));
  } finally {
    await service.close();
  }
}));

// ---------------------------------------------------------------------------
// 3. Output OS-path leak redaction (P0-4)
// ---------------------------------------------------------------------------

test('sanitizeAssistantHostPaths rewrites workspace preview/export paths to /motion-api URLs, strips arbitrary host paths, and preserves fenced code blocks', () => {
  const storeDir = '/Users/alice/.openmotion';
  const workingDir = '/Users/alice/projects/demo-app';
  const assetId = '11111111-1111-4111-8111-111111111111';
  const versionId = '22222222-2222-4222-8222-222222222222';
  const exportId = '33333333-3333-4333-8333-333333333333';
  const uploadId = '44444444-4444-4444-8444-444444444444';

  const raw = [
    `Generated image: [Hero Preview](${storeDir}/asset-library/files/${assetId}/${versionId}/media.png)`,
    `Exported MP4: [Download MP4](file://${storeDir}/exports/${exportId}.mp4)`,
    `Uploaded file: ${storeDir}/super-agent/uploads/${uploadId}/brief.md`,
    `Edited file \`${workingDir}/src/App.tsx:42\` and saved /home/bob/Desktop/report.pdf.`,
    'Windows path: [Report](C:\\Users\\alice\\Documents\\summary.docx) and bare C:\\Users\\alice\\temp\\shot.png.',
    'Keep public URL intact: https://example.com/Users/guide/index.html',
    '```ts',
    'const exampleHostPath = "/Users/alice/should-stay-untouched-in-code-block.ts";',
    '```',
  ].join('\n');

  const sanitized = sanitizeAssistantHostPaths(raw, { storeDir, workingDir });

  assert.ok(sanitized.includes(`[Hero Preview](/motion-api/assets/${assetId}/versions/${versionId}/file)`));
  assert.ok(sanitized.includes(`[Download MP4](/motion-api/exports/${exportId}/file)`));
  assert.ok(sanitized.includes(`/motion-api/super-agent/uploads/${uploadId}`));
  assert.ok(sanitized.includes('`src/App.tsx:42`'));
  assert.ok(sanitized.includes('saved report.pdf.'));
  assert.ok(sanitized.includes('Windows path: Report and bare shot.png.'));
  assert.ok(sanitized.includes('https://example.com/Users/guide/index.html'));
  assert.ok(sanitized.includes('const exampleHostPath = "/Users/alice/should-stay-untouched-in-code-block.ts";'));
  // Ensure no leaked host prefixes outside the fenced code block (excluding preserved https:// URL)
  const outsideFence = sanitized.split('```ts')[0].replace('https://example.com/Users/guide/index.html', '');
  assert.equal(/\/Users\/|\/home\/|C:\\Users\\/i.test(outsideFence), false, `unexpected host path leak in prose:\n${outsideFence}`);
});

test('SuperAgentConversations sanitizes leaked host paths on saved assistant messages without corrupting streamed deltas', () => fixture(async store => {
  const assetId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const versionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const diskAsset = path.join(store.directory, 'asset-library', 'files', assetId, versionId, 'media.png');

  class PathLeakRpc {
    onNotification: (msg: any) => void;
    constructor(_bin: string, _cwd: string, onNotification: (msg: any) => void) {
      this.onNotification = onNotification;
    }
    async request(method: string) {
      if (method === 'initialize') return {};
      if (method === 'thread/start') return { thread: { id: 'thr-leak-1' } };
      if (method === 'turn/start') {
        queueMicrotask(() => {
          // Split the path across two deltas to confirm streaming accumulation does not corrupt the rewritten URL
          const full = `Rendered [Asset](${diskAsset}) and checked /Users/secretuser/Desktop/notes.txt.`;
          const splitAt = Math.floor(full.length / 2);
          this.onNotification({ method: 'item/agentMessage/delta', params: { itemId: 'msg-1', delta: full.slice(0, splitAt) } });
          this.onNotification({ method: 'item/agentMessage/delta', params: { itemId: 'msg-1', delta: full.slice(splitAt) } });
          this.onNotification({ method: 'turn/completed', params: { turn: { id: 'turn-leak-1', status: 'completed' } } });
        });
        return { turn: { id: 'turn-leak-1' } };
      }
      return {};
    }
    send() {}
    close() {}
  }

  const service = new SuperAgentConversations(store, {
    resolve: async () => '/usr/local/bin/codex',
    rpc: PathLeakRpc as unknown as typeof AssetAgentRpc,
    hostCodexHome: path.join(store.directory, 'empty-codex-home'),
  });

  try {
    const chat = await service.create({ engine: 'codex', permissionMode: 'auto' });
    await service.start(chat.id, { requestId: 'req-leak-1', text: 'Render asset' }, {
      origin: 'http://127.0.0.1:4173',
      phase1: () => createPhase1(store),
    });
    const done = await service.waitForChat(chat.id);
    const assistantMsg = done.messages.find(m => m.role === 'assistant');
    assert.ok(assistantMsg);
    assert.ok(assistantMsg.text.includes(`[Asset](/motion-api/assets/${assetId}/versions/${versionId}/file)`));
    assert.ok(assistantMsg.text.includes('notes.txt.'));
    assert.equal(assistantMsg.text.includes('/Users/secretuser'), false);
    assert.equal(assistantMsg.text.includes(store.directory), false);
  } finally {
    await service.close();
  }
}));

// ---------------------------------------------------------------------------
// 4. Codex assets_use(action="read") compact response & non-Codex MCP preservation (P0-2 + P1-8)
// ---------------------------------------------------------------------------

test('openmotion_assets_use(action="read") returns compact previewPath metadata without base64 on Codex while keeping native image blocks on Claude MCP', () => fixture(async store => {
  const phase1 = createPhase1(store);
  const library = new AssetLibrary(store);
  const pngPath = await generateTestMedia(store.directory, 'hero-wide.png', ['-f', 'lavfi', '-i', 'color=c=teal:s=640x360'], ['-frames:v', '1']);
  const asset = await library.importFile(pngPath, { requestId: 'codex-read-img', name: 'Hero Wide' });

  let codexReadResponse: any;
  class AssetReadCodexRpc {
    onNotification: (msg: any) => void;
    constructor(_bin: string, _cwd: string, onNotification: (msg: any) => void) {
      this.onNotification = onNotification;
    }
    async request(method: string) {
      if (method === 'initialize') return {};
      if (method === 'thread/start') return { thread: { id: 'thr-read-1' } };
      if (method === 'turn/start') {
        queueMicrotask(() => {
          this.onNotification({
            id: 401,
            method: 'item/tool/call',
            params: {
              callId: 'call-read-1',
              tool: 'openmotion_assets_use',
              arguments: { action: 'read', assetId: asset.id, versionId: asset.currentVersionId, maxEdge: 512 },
            },
          });
        });
        return { turn: { id: 'turn-read-1' } };
      }
      return {};
    }
    send(payload: any) {
      if (payload.id === 401) {
        codexReadResponse = payload;
        queueMicrotask(() => {
          this.onNotification({ method: 'turn/completed', params: { turn: { id: 'turn-read-1', status: 'completed' } } });
        });
      }
    }
    close() {}
  }

  let claudeMcpReadResult: any;
  const service = new SuperAgentConversations(store, {
    resolve: async () => '/usr/local/bin/codex',
    rpc: AssetReadCodexRpc as unknown as typeof AssetAgentRpc,
    hostCodexHome: path.join(store.directory, 'empty-codex-home'),
    runClaude: async ({ mcpConfigPath, onEvent }) => {
      const cfg = JSON.parse(await readFile(mcpConfigPath, 'utf8'));
      const mcp = cfg.mcpServers.openmotion;
      const res = await fetch(mcp.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: mcp.headers.Authorization,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'openmotion_assets_use',
            arguments: { action: 'read', assetId: asset.id, versionId: asset.currentVersionId, maxEdge: 512 },
          },
        }),
      });
      claudeMcpReadResult = await res.json();
      await onEvent({ type: 'result', subtype: 'success', result: 'Inspected via MCP.' });
    },
  });

  try {
    // 1. Codex dynamic tool channel: compact metadata + previewPath + view_image hint, NO base64 blob
    const codexChat = await service.create({ engine: 'codex', permissionMode: 'auto' });
    await service.start(codexChat.id, { requestId: 'req-read-codex', text: 'Inspect hero image' }, {
      origin: 'http://127.0.0.1:4173',
      phase1: () => phase1,
    });
    await service.waitForChat(codexChat.id);

    assert.equal(codexReadResponse?.result?.success, true);
    const items = codexReadResponse.result.contentItems;
    assert.equal(items.length, 1);
    assert.equal(items[0].type, 'inputText');
    assert.equal(JSON.stringify(items).includes('data:image/'), false, 'must never dump data:image base64 into Codex DynamicToolCall');
    const parsed = JSON.parse(items[0].text);
    assert.ok(typeof parsed.previewPath === 'string' && parsed.previewPath.endsWith('.png'));
    assert.ok(typeof parsed.filePath === 'string' && parsed.filePath.includes('asset-library'));
    assert.equal((await stat(parsed.previewPath)).isFile(), true);
    assert.equal(parsed.previews[0].width, 512);
    assert.match(parsed.viewImageHint, /view_image/);

    // 2. Claude MCP channel: native MCP image block remains intact
    const claudeChat = await service.create({ engine: 'claude', permissionMode: 'auto' });
    await service.start(claudeChat.id, { requestId: 'req-read-claude', text: 'Inspect hero image' }, {
      origin: 'http://127.0.0.1:4173',
      phase1: () => phase1,
    });
    await service.waitForChat(claudeChat.id);

    assert.equal(claudeMcpReadResult?.result?.isError, false);
    assert.ok(
      claudeMcpReadResult?.result?.content?.some((item: any) => item.type === 'image' && item.mimeType === 'image/png' && typeof item.data === 'string'),
      'standard MCP channel must retain native image content blocks',
    );
  } finally {
    await service.close();
  }
}));

// ---------------------------------------------------------------------------
// 5. Multimodal Codex turn/start localImage, upload auto-import to AssetLibrary, and 24 KiB excerpt (P1-9)
// ---------------------------------------------------------------------------

test('Uploads auto-import to AssetLibrary with {assetId, versionId}, attach localImage items (capped at 8) on Codex turn/start, and expose 24 KiB text excerpt with truncation metadata', () => fixture(async store => {
  const phase1 = createPhase1(store);
  const service = new SuperAgentConversations(store, {
    resolve: async () => '/usr/local/bin/codex',
    hostCodexHome: path.join(store.directory, 'empty-codex-home'),
  });

  // Upload 10 raster images (should auto-import into AssetLibrary and cap localImage attachments at 8)
  const samplePng = await readFile(
    await generateTestMedia(store.directory, 'upload-sample.png', ['-f', 'lavfi', '-i', 'color=c=purple:s=64x64'], ['-frames:v', '1']),
  );
  const uploadedImages = [];
  for (let i = 0; i < 10; i += 1) {
    const att = await service.saveUploadedFile(`photo-${i}.png`, samplePng, 'image/png');
    assert.ok(att.assetId && att.versionId, 'uploaded raster image must auto-import with assetId and versionId');
    assert.equal(att.modality, 'image');
    uploadedImages.push(att);
  }

  // Upload a legacy-style attachment without assetId/versionId in attachment payload to verify lazy enrichment + idempotency
  const sampleAudio = await readFile(
    await generateTestMedia(store.directory, 'upload-tone.wav', ['-f', 'lavfi', '-i', 'sine=duration=0.4']),
  );
  const uploadedAudio = await service.saveUploadedFile('voice.wav', sampleAudio, 'audio/wav');
  assert.ok(uploadedAudio.assetId && uploadedAudio.versionId, 'uploaded audio must auto-import with assetId and versionId');
  assert.equal(uploadedAudio.modality, 'audio');

  // Upload a 16 KiB text file (within 24 KiB -> not truncated) and a 32 KiB UTF-8 JSON file (over 24 KiB -> truncated with metadata)
  const mediumText = 'A'.repeat(16 * 1024);
  const mediumUpload = await service.saveUploadedFile('medium.txt', Buffer.from(mediumText, 'utf8'), 'text/plain');

  const largePayload = `${'{"line":"中文测试数据-0123456789"}\n'.repeat(1200)}`;
  assert.ok(Buffer.byteLength(largePayload, 'utf8') > UPLOAD_TEXT_EXCERPT_MAX_BYTES);
  const largeUpload = await service.saveUploadedFile('dataset.ndjson', Buffer.from(largePayload, 'utf8'), 'application/x-ndjson');

  // Check buildResourceContextManifest directly for 24 KiB excerpt and truncation metadata
  const manifestRaw = await buildResourceContextManifest(store, [mediumUpload, largeUpload, uploadedImages[0]]);
  const manifestJson = JSON.parse(
    manifestRaw.replace(/^<openmotion-workspace-context>\n/, '').replace(/\n<\/openmotion-workspace-context>$/, ''),
  );
  const mediumEntry = manifestJson.userAttachedResources.find((r: any) => r.id === mediumUpload.id);
  const largeEntry = manifestJson.userAttachedResources.find((r: any) => r.id === largeUpload.id);
  const imageEntry = manifestJson.userAttachedResources.find((r: any) => r.id === uploadedImages[0].id);

  assert.equal(mediumEntry.textExcerpt.length, 16 * 1024, '16 KiB upload must not be truncated at old 4 KiB cap');
  assert.equal(mediumEntry.textTruncated, undefined);

  assert.equal(largeEntry.textTruncated, true);
  assert.equal(largeEntry.totalBytes, Buffer.byteLength(largePayload, 'utf8'));
  assert.ok(largeEntry.excerptBytes > 24_000 && largeEntry.excerptBytes <= UPLOAD_TEXT_EXCERPT_MAX_BYTES);
  assert.equal(largeEntry.textExcerpt.includes('\uFFFD'), false, 'UTF-8 slicing must not split a multi-byte character');
  assert.match(largeEntry.textTruncationNote, /Read the full file/i);

  assert.equal(imageEntry.assetId, uploadedImages[0].assetId);
  assert.equal(imageEntry.versionId, uploadedImages[0].versionId);

  // Verify Codex turn/start receives { type: 'localImage', path } capped at 8 + enriched { assetId, versionId } in prompt
  let capturedTurnInput: any[] = [];
  class MultimodalRpc {
    onNotification: (msg: any) => void;
    constructor(_bin: string, _cwd: string, onNotification: (msg: any) => void) {
      this.onNotification = onNotification;
    }
    async request(method: string, params?: any) {
      if (method === 'initialize') return {};
      if (method === 'thread/start') return { thread: { id: 'thr-mm-1' } };
      if (method === 'turn/start') {
        capturedTurnInput = Array.isArray(params?.input) ? params.input : [];
        queueMicrotask(() => {
          this.onNotification({ method: 'turn/completed', params: { turn: { id: 'turn-mm-1', status: 'completed' } } });
        });
        return { turn: { id: 'turn-mm-1' } };
      }
      return {};
    }
    send() {}
    close() {}
  }

  const codexService = new SuperAgentConversations(store, {
    resolve: async () => '/usr/local/bin/codex',
    rpc: MultimodalRpc as unknown as typeof AssetAgentRpc,
    hostCodexHome: path.join(store.directory, 'empty-codex-home'),
  });

  try {
    // Strip assetId/versionId from first image attachment before calling start() to prove lazy hydration recovers it idempotently
    const strippedFirst = { ...uploadedImages[0], assetId: undefined, versionId: undefined };
    const chat = await codexService.create({ engine: 'codex', permissionMode: 'auto' });
    await codexService.start(chat.id, {
      requestId: 'req-mm-1',
      text: 'Remove background on the first photo and compare all uploaded photos',
      attachments: [strippedFirst, ...uploadedImages.slice(1), uploadedAudio, largeUpload],
    }, {
      origin: 'http://127.0.0.1:4173',
      phase1: () => phase1,
    });
    const done = await codexService.waitForChat(chat.id);
    assert.equal(done.state, 'idle');

    assert.equal(capturedTurnInput[0]?.type, 'text');
    const localImages = capturedTurnInput.filter(item => item.type === 'localImage');
    assert.equal(localImages.length, 8, 'Codex turn/start must attach at most 8 localImage inputs');
    for (const img of localImages) {
      assert.equal(typeof img.path, 'string');
      assert.equal((await stat(img.path)).isFile(), true);
    }
    // Verify enriched assetId/versionId reached the prompt manifest on Turn 1
    assert.ok(String(capturedTurnInput[0].text).includes(uploadedImages[0].assetId!));
    assert.ok(String(capturedTurnInput[0].text).includes(uploadedImages[0].versionId!));
  } finally {
    await service.close();
    await codexService.close();
  }
}));

// ---------------------------------------------------------------------------
// 6. Pre-first-token 1x automatic retry on `workspace routing discovery failed` (P2-13)
// ---------------------------------------------------------------------------

test('Codex automatically retries once on pre-first-token workspace routing discovery failed and recovers cleanly', () => fixture(async store => {
  assert.equal(isTransientCodexRoutingError('workspace routing discovery failed'), true);
  assert.equal(isTransientCodexRoutingError(new Error('Upstream workspace routing discovery error')), true);
  assert.equal(isTransientCodexRoutingError('permission denied'), false);

  let attempts = 0;
  class RoutingFlakyRpc {
    onNotification: (msg: any) => void;
    attempt: number;
    constructor(_bin: string, _cwd: string, onNotification: (msg: any) => void) {
      this.onNotification = onNotification;
      attempts += 1;
      this.attempt = attempts;
    }
    async request(method: string) {
      if (method === 'initialize') return {};
      if (method === 'thread/start') return { thread: { id: `thr-route-${this.attempt}` } };
      if (method === 'turn/start') {
        queueMicrotask(() => {
          if (this.attempt === 1) {
            this.onNotification({
              method: 'turn/completed',
              params: { turn: { id: 't1', status: 'failed', error: { message: 'workspace routing discovery failed' } } },
            });
          } else {
            this.onNotification({
              method: 'item/completed',
              params: { item: { id: 'msg-ok', type: 'agentMessage', text: 'Recovered on retry.' } },
            });
            this.onNotification({
              method: 'turn/completed',
              params: { turn: { id: 't2', status: 'completed' } },
            });
          }
        });
        return { turn: { id: `t${this.attempt}` } };
      }
      return {};
    }
    send() {}
    close() {}
  }

  const service = new SuperAgentConversations(store, {
    resolve: async () => '/usr/local/bin/codex',
    rpc: RoutingFlakyRpc as unknown as typeof AssetAgentRpc,
    codexRoutingRetryDelayMs: 10,
    hostCodexHome: path.join(store.directory, 'empty-codex-home'),
  });

  try {
    const chat = await service.create({ engine: 'codex', permissionMode: 'auto' });
    await service.start(chat.id, { requestId: 'req-route-ok', text: 'Build a landing page' }, {
      origin: 'http://127.0.0.1:4173',
      phase1: () => createPhase1(store),
    });
    const done = await service.waitForChat(chat.id);
    assert.equal(attempts, 2, 'must retry exactly once after pre-first-token routing discovery failure');
    assert.equal(done.state, 'idle');
    assert.equal(done.lastTurnDiagnostics?.routingDiscoveryRetried, true);
    assert.match(done.lastTurnDiagnostics?.routingDiscoveryRetryReason ?? '', /workspace routing discovery failed/i);
    assert.ok(done.messages.some(m => m.role === 'assistant' && m.text.includes('Recovered on retry.')));
  } finally {
    await service.close();
  }
}));

test('Codex stops after 1 retry on persistent routing failures and NEVER retries after a tool call has already executed', () => fixture(async store => {
  // Part A: Persistent routing failure stops after 1 retry (total 2 attempts)
  let persistentAttempts = 0;
  class AlwaysRoutingFailRpc {
    onNotification: (msg: any) => void;
    constructor(_bin: string, _cwd: string, onNotification: (msg: any) => void) {
      this.onNotification = onNotification;
      persistentAttempts += 1;
    }
    async request(method: string) {
      if (method === 'initialize') return {};
      if (method === 'thread/start') return { thread: { id: `thr-fail-${persistentAttempts}` } };
      if (method === 'turn/start') {
        queueMicrotask(() => {
          this.onNotification({
            method: 'error',
            params: { willRetry: false, error: { message: 'workspace routing discovery failed' } },
          });
        });
        return { turn: { id: `tf-${persistentAttempts}` } };
      }
      return {};
    }
    send() {}
    close() {}
  }

  const serviceA = new SuperAgentConversations(store, {
    resolve: async () => '/usr/local/bin/codex',
    rpc: AlwaysRoutingFailRpc as unknown as typeof AssetAgentRpc,
    codexRoutingRetryDelayMs: 10,
    hostCodexHome: path.join(store.directory, 'empty-codex-home'),
  });

  // Part B: If a tool already ran before `workspace routing discovery failed`, do NOT retry (total 1 attempt)
  let postToolAttempts = 0;
  class PostToolRoutingFailRpc {
    onNotification: (msg: any) => void;
    constructor(_bin: string, _cwd: string, onNotification: (msg: any) => void) {
      this.onNotification = onNotification;
      postToolAttempts += 1;
    }
    async request(method: string) {
      if (method === 'initialize') return {};
      if (method === 'thread/start') return { thread: { id: 'thr-post-tool' } };
      if (method === 'turn/start') {
        queueMicrotask(() => {
          this.onNotification({
            id: 501,
            method: 'item/tool/call',
            params: { callId: 'c-side-effect', tool: 'openmotion_workspace_resources', arguments: { kind: 'all' } },
          });
        });
        return { turn: { id: 'turn-post-tool' } };
      }
      return {};
    }
    send(payload: any) {
      if (payload.id === 501) {
        queueMicrotask(() => {
          this.onNotification({
            method: 'turn/completed',
            params: { turn: { id: 'turn-post-tool', status: 'failed', error: { message: 'workspace routing discovery failed' } } },
          });
        });
      }
    }
    close() {}
  }

  const serviceB = new SuperAgentConversations(store, {
    resolve: async () => '/usr/local/bin/codex',
    rpc: PostToolRoutingFailRpc as unknown as typeof AssetAgentRpc,
    codexRoutingRetryDelayMs: 10,
    hostCodexHome: path.join(store.directory, 'empty-codex-home'),
  });

  try {
    const chatA = await serviceA.create({ engine: 'codex', permissionMode: 'auto' });
    await serviceA.start(chatA.id, { requestId: 'req-route-fail-a', text: 'Try again' }, {
      origin: 'http://127.0.0.1:4173',
      phase1: () => createPhase1(store),
    });
    const doneA = await serviceA.waitForChat(chatA.id);
    assert.equal(persistentAttempts, 2, 'must stop after 1 retry on persistent routing failure');
    assert.equal(doneA.state, 'failed');
    assert.equal(doneA.lastTurnDiagnostics?.routingDiscoveryRetried, true);

    const chatB = await serviceB.create({ engine: 'codex', permissionMode: 'auto' });
    await serviceB.start(chatB.id, { requestId: 'req-route-fail-b', text: 'Do work then fail' }, {
      origin: 'http://127.0.0.1:4173',
      phase1: () => createPhase1(store),
    });
    const doneB = await serviceB.waitForChat(chatB.id);
    assert.equal(postToolAttempts, 1, 'must NEVER retry after a tool call has already executed');
    assert.equal(doneB.state, 'failed');
    assert.equal(doneB.lastTurnDiagnostics?.routingDiscoveryRetried, undefined);

    // Part C: If assistant text delta already streamed before routing error, do NOT retry
    let postTextAttempts = 0;
    class PostTextRoutingFailRpc {
      onNotification: (msg: any) => void;
      constructor(_bin: string, _cwd: string, onNotification: (msg: any) => void) {
        this.onNotification = onNotification;
        postTextAttempts += 1;
      }
      async request(method: string) {
        if (method === 'initialize') return {};
        if (method === 'thread/start') return { thread: { id: 'thr-post-text' } };
        if (method === 'turn/start') {
          queueMicrotask(() => {
            this.onNotification({ method: 'item/agentMessage/delta', params: { itemId: 'msg-partial', delta: 'Starting work...' } });
            this.onNotification({
              method: 'turn/completed',
              params: { turn: { id: 'turn-post-text', status: 'failed', error: { message: 'workspace routing discovery failed' } } },
            });
          });
          return { turn: { id: 'turn-post-text' } };
        }
        return {};
      }
      send() {}
      close() {}
    }

    const serviceC = new SuperAgentConversations(store, {
      resolve: async () => '/usr/local/bin/codex',
      rpc: PostTextRoutingFailRpc as unknown as typeof AssetAgentRpc,
      codexRoutingRetryDelayMs: 10,
      hostCodexHome: path.join(store.directory, 'empty-codex-home'),
    });
    try {
      const chatC = await serviceC.create({ engine: 'codex', permissionMode: 'auto' });
      await serviceC.start(chatC.id, { requestId: 'req-route-fail-c', text: 'Stream then fail' }, {
        origin: 'http://127.0.0.1:4173',
        phase1: () => createPhase1(store),
      });
      const doneC = await serviceC.waitForChat(chatC.id);
      assert.equal(postTextAttempts, 1, 'must NEVER retry after assistant text was already emitted');
      assert.equal(doneC.state, 'failed');
    } finally {
      await serviceC.close();
    }

    // Part D: Direct RPC rejection during turn/start also triggers 1x retry and recovers
    let rejectAttempts = 0;
    class RejectThenRecoverRpc {
      onNotification: (msg: any) => void;
      attempt: number;
      constructor(_bin: string, _cwd: string, onNotification: (msg: any) => void) {
        this.onNotification = onNotification;
        rejectAttempts += 1;
        this.attempt = rejectAttempts;
      }
      async request(method: string) {
        if (method === 'initialize') return {};
        if (method === 'thread/start') return { thread: { id: `thr-rej-${this.attempt}` } };
        if (method === 'turn/start') {
          if (this.attempt === 1) throw new Error('workspace routing discovery failed');
          queueMicrotask(() => {
            this.onNotification({ method: 'item/completed', params: { item: { id: 'msg-d', type: 'agentMessage', text: 'Recovered from rejection.' } } });
            this.onNotification({ method: 'turn/completed', params: { turn: { id: 't-d2', status: 'completed' } } });
          });
          return { turn: { id: 't-d2' } };
        }
        return {};
      }
      send() {}
      close() {}
    }

    const serviceD = new SuperAgentConversations(store, {
      resolve: async () => '/usr/local/bin/codex',
      rpc: RejectThenRecoverRpc as unknown as typeof AssetAgentRpc,
      codexRoutingRetryDelayMs: 10,
      hostCodexHome: path.join(store.directory, 'empty-codex-home'),
    });
    try {
      const chatD = await serviceD.create({ engine: 'codex', permissionMode: 'auto' });
      await serviceD.start(chatD.id, { requestId: 'req-route-rej-d', text: 'Recover from turn/start rejection' }, {
        origin: 'http://127.0.0.1:4173',
        phase1: () => createPhase1(store),
      });
      const doneD = await serviceD.waitForChat(chatD.id);
      assert.equal(rejectAttempts, 2);
      assert.equal(doneD.state, 'idle');
      assert.equal(doneD.lastTurnDiagnostics?.routingDiscoveryRetried, true);
      assert.ok(doneD.messages.some(m => m.role === 'assistant' && m.text.includes('Recovered from rejection.')));
    } finally {
      await serviceD.close();
    }
  } finally {
    await serviceA.close();
    await serviceB.close();
  }
}));
