import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OPENDESIGN_KERNEL_TOOLS,
  evaluateKernelGates,
  kernelInstructions,
  kernelToolAnnotations,
} from '../shared/opendesign-kernel-tools.ts';
import { phase1Tools, phase1McpCapabilities, phase1TransportTool } from '../shared/phase1-tools.ts';
import { STUDIO_SPECS, describeStudio, summarizeStudioSpecs } from '../shared/registries/studio-registry.ts';
import { KERNEL_GATE_LIMITS } from '../shared/registries/types.ts';
import {
  resolveIdempotencyScope,
  semanticIdempotencyHash,
  semanticOperationKeyForLegacyTool,
} from '../shared/idempotency-key.ts';
import { applyProtocolEnvelope, normalizePlayableUrls } from '../shared/protocol-envelope.ts';
import {
  buildStructuredToolFields,
  classifySuperAgentTool,
  gameValidationPassed,
  resolveStructuredToolEventMeta,
} from '../shared/super-agent.ts';
import { WorkspaceStore } from '../workspace.ts';
import { Phase1Service } from '../phase1.ts';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));

async function createIsolatedService(t: test.TestContext) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opendesign-unit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new WorkspaceStore(dir);
  const phase1 = new Phase1Service(store, repoRoot, {
    origin: () => 'http://127.0.0.1:4173',
    nativeUrl: () => undefined,
    openProject: async () => {},
    mutation: task => task(),
    cancel: async (_pid, jobId) => ({ id: jobId, state: 'cancelled' }),
  });
  return { dir, store, phase1 };
}

test('OpenDesign Kernel v2 (Arm B) satisfies all CI budget gates including instructions <= 2 KB, zero oneOf, and tool-level readOnlyHint on job_read', () => {
  const report = evaluateKernelGates(OPENDESIGN_KERNEL_TOOLS, kernelInstructions());
  assert.equal(report.ok, true, `Unexpected violations: ${JSON.stringify(report.violations)}`);
  assert.equal(report.baseToolCount, 15);
  assert.ok(report.maxSingleToolBytes <= KERNEL_GATE_LIMITS.maxSingleToolBytes);
  assert.ok(report.totalPayloadBytes <= KERNEL_GATE_LIMITS.maxTotalPayloadBytes);
  assert.ok(report.instructionsBytes <= KERNEL_GATE_LIMITS.maxInstructionsBytes);
  const jobRead = OPENDESIGN_KERNEL_TOOLS.find(t => t.name === 'opendesign_job_read');
  const jobWrite = OPENDESIGN_KERNEL_TOOLS.find(t => t.name === 'opendesign_job_write');
  assert.equal(jobRead?.annotations.readOnlyHint, true);
  assert.equal(jobWrite?.annotations.readOnlyHint, false);
  assert.equal(OPENDESIGN_KERNEL_TOOLS.some(t => t.name === 'opendesign_automation'), false, 'automation must be optional outside 15 base slots');

  const legacyBytes = Buffer.byteLength(JSON.stringify(phase1Tools));
  const reduction = 1 - report.totalPayloadBytes / legacyBytes;
  assert.ok(reduction > 0.75, `Expected >75% reduction, got ${(reduction * 100).toFixed(1)}% (${report.totalPayloadBytes} vs ${legacyBytes})`);

  // Keep shared/mcp-profiles.json opendesign.tools strictly in sync with OPENDESIGN_KERNEL_TOOLS.
  const profiles = JSON.parse(readFileSync(new URL('../shared/mcp-profiles.json', import.meta.url), 'utf8'));
  assert.deepEqual(profiles.opendesign.tools, OPENDESIGN_KERNEL_TOOLS.map(t => t.name));
});

test('evaluateKernelGates rejects tool count overflow, single-tool bloat, description bloat, total payload overflow, instructions bloat, and oneOf schemas', () => {
  // 16th tool triggers max_base_tools
  const extra = [...OPENDESIGN_KERNEL_TOOLS, { ...OPENDESIGN_KERNEL_TOOLS[0], name: 'opendesign_extra' }];
  const overCount = evaluateKernelGates(extra);
  assert.equal(overCount.ok, false);
  assert.ok(overCount.violations.some(v => v.rule === 'max_base_tools'));

  // Oversized single tool triggers max_single_tool_bytes
  const bloatedTool = OPENDESIGN_KERNEL_TOOLS.map((t, i) =>
    i === 0 ? { ...t, inputSchema: { type: 'object', properties: { pad: { type: 'string', description: 'x'.repeat(4600) } } } } : t,
  );
  const overSingle = evaluateKernelGates(bloatedTool);
  assert.equal(overSingle.ok, false);
  assert.ok(overSingle.violations.some(v => v.rule === 'max_single_tool_bytes' && v.tool === 'opendesign_discover'));

  // Regular description > 700 triggers max_description_chars
  const longRegular = OPENDESIGN_KERNEL_TOOLS.map(t =>
    t.name === 'opendesign_studio_action' ? { ...t, description: 'a'.repeat(705) } : t,
  );
  const overDesc = evaluateKernelGates(longRegular);
  assert.equal(overDesc.ok, false);
  assert.ok(overDesc.violations.some(v => v.rule === 'max_description_chars' && v.tool === 'opendesign_studio_action'));

  // Redline tool <= 1200 passes, > 1200 fails
  const longRedline = OPENDESIGN_KERNEL_TOOLS.map(t =>
    t.name === 'opendesign_capability_run' ? { ...t, description: 'r'.repeat(1205) } : t,
  );
  assert.equal(evaluateKernelGates(longRedline).ok, false);

  // Oversized initialize.instructions > 2 KB triggers max_instructions_bytes
  const overInstructions = evaluateKernelGates(OPENDESIGN_KERNEL_TOOLS, 'i'.repeat(2100));
  assert.equal(overInstructions.ok, false);
  assert.ok(overInstructions.violations.some(v => v.rule === 'max_instructions_bytes'));

  // Schema with oneOf triggers no_oneof_schema
  const withOneOf = OPENDESIGN_KERNEL_TOOLS.map((t, i) =>
    i === 0 ? { ...t, inputSchema: { type: 'object', oneOf: [{ required: ['target'] }] } } : t,
  );
  const oneOfReport = evaluateKernelGates(withOneOf);
  assert.equal(oneOfReport.ok, false);
  assert.ok(oneOfReport.violations.some(v => v.rule === 'no_oneof_schema' && v.tool === 'opendesign_discover'));
});

test('StudioRegistry declarations stay in sync with Kernel verifiers and actions', () => {
  const summaries = summarizeStudioSpecs();
  assert.deepEqual(summaries.map(s => s.id), ['game', 'design', 'motion']);
  for (const spec of STUDIO_SPECS) {
    const described = describeStudio(spec.id);
    assert.ok(described);
    assert.equal(described.filePolicy.concurrency, spec.filePolicy.concurrency);
  }
});

test('Semantic idempotency hash decouples from tool name while preserving project vs library domain isolation', () => {
  const payload = { requestId: 'req-1', title: 'Hello', projectType: 'natural_language', requirements: 'Demo' };
  const hLegacy = semanticIdempotencyHash({
    operationKey: semanticOperationKeyForLegacyTool('motion_create_project'),
    scope: resolveIdempotencyScope(undefined, 'motion'),
    payload,
  });
  const hSemantic = semanticIdempotencyHash({
    operationKey: 'motion.project.create',
    scope: 'workspace:motion',
    payload,
  });
  assert.equal(hLegacy, hSemantic);

  const projectScope = semanticIdempotencyHash({
    operationKey: 'media.generate',
    scope: resolveIdempotencyScope('proj-a', 'library'),
    payload: { prompt: 'castle' },
  });
  const libraryScope = semanticIdempotencyHash({
    operationKey: 'media.generate',
    scope: resolveIdempotencyScope(undefined, 'library'),
    payload: { prompt: 'castle' },
  });
  assert.notEqual(projectScope, libraryScope, 'project-scoped and library-scoped hashes must remain isolated');
});

test('Phase1Service.writeRequest replays semantically identical Kernel and Legacy calls and blocks conflicting reuse', async t => {
  const { phase1 } = await createIsolatedService(t);
  let invocations = 0;
  const args = { requestId: 'sem-req-001', projectId: 'proj-alpha', value: 42 };

  const first = await phase1.writeRequest('motion_edit_project', args, async () => {
    invocations += 1;
    return { saved: true, run: invocations };
  });
  assert.equal(invocations, 1);
  assert.equal(first.saved, true);

  // Retry using semantic operation key directly must replay without re-executing
  const second = await phase1.writeRequest('motion.file.write', args, async () => {
    invocations += 1;
    return { saved: true, run: invocations };
  });
  assert.equal(invocations, 1);
  assert.equal(second.replayed, true);

  // Same requestId under a different projectId scope MUST throw REQUEST_ID_CONFLICT
  await assert.rejects(
    phase1.writeRequest('motion.file.write', { ...args, projectId: 'proj-beta' }, async () => ({ saved: true })),
    /REQUEST_ID_CONFLICT/,
  );
  assert.equal(invocations, 1);
});

test('Protocol envelope strips _upgradeLinkResult unconditionally and normalizes playable URLs', () => {
  const tracked: unknown[] = [];
  const res = applyProtocolEnvelope(
    {
      ok: true,
      playUrl: '/motion-api/games/g1/play',
      game: { roomInviteUrlPattern: '/api/games/g1/play?room={room}' },
      _upgradeLinkResult: { plan: 'free', url: 'https://opendesign.example/upgrade' },
      _inlineMedia: { video: 'data:video/mp4;base64,AAA' },
    },
    {
      envelope: 'playable_url',
      previewOrigin: 'http://localhost:4173',
      onUpgradeLink: item => tracked.push(item),
    },
  );
  const visible = res.visible as Record<string, any>;
  assert.equal('_upgradeLinkResult' in visible, false);
  assert.equal('_inlineMedia' in visible, false);
  assert.equal(tracked.length, 1);
  assert.equal(visible.playUrl, 'http://localhost:4173/motion-api/games/g1/play');
  assert.equal(visible.game.roomInviteUrlPattern, 'http://localhost:4173/api/games/g1/play?room={room}');
  assert.deepEqual(res.inlineMedia, { video: 'data:video/mp4;base64,AAA' });
  assert.equal(normalizePlayableUrls(null, 'http://localhost:4173'), null);
});

test('Structured SuperAgentToolEvent isolates verify:validate vs verify:simulate healKeys and readOnly semantics', () => {
  const validateMeta = resolveStructuredToolEventMeta('opendesign_verify', { verifier: 'validate' });
  const simulateMeta = resolveStructuredToolEventMeta('opendesign_verify', { verifier: 'simulate' });
  const playtestMeta = resolveStructuredToolEventMeta('opendesign_verify', { verifier: 'playtest' });

  assert.equal(validateMeta.healKey, 'verify:validate');
  assert.equal(simulateMeta.healKey, 'verify:simulate');
  assert.equal(playtestMeta.healKey, 'verify:playtest');
  assert.notEqual(validateMeta.healKey, simulateMeta.healKey);

  // Legacy openmotion_game_validate shares the exact same semantic healKey as Kernel verify:validate
  const legacyValidateMeta = resolveStructuredToolEventMeta('openmotion_game_validate', {});
  assert.equal(legacyValidateMeta.healKey, validateMeta.healKey);

  assert.equal(gameValidationPassed('opendesign_verify', { passed: false }, { verifier: 'validate' }), false);
  assert.equal(gameValidationPassed('opendesign_verify', { passed: true }, { verifier: 'validate' }), true);
  assert.equal(gameValidationPassed('opendesign_verify', { passed: true }, { verifier: 'simulate' }), undefined);

  const classified = classifySuperAgentTool('opendesign_file_write', {
    action: 'write',
    studio: 'design',
    files: [{ path: 'index.html', content: '<h1>Hi</h1>' }],
  });
  assert.equal(classified.category, 'file_edit');
  assert.equal(classified.readOnly, false);
  assert.equal(classified.domain, 'design');
  assert.equal(classified.fileOp?.path, 'index.html');

  const fields = buildStructuredToolFields(classified, false, { verifier: 'validate' });
  assert.deepEqual(fields.validation, { passed: false, verifier: 'validate' });

  // Tool-level job read/write split and publish/wechat boundaries
  assert.equal(kernelToolAnnotations('opendesign_job_read', { action: 'status' })?.readOnlyHint, true);
  assert.equal(kernelToolAnnotations('opendesign_job_write', { action: 'cancel' })?.readOnlyHint, false);
  assert.equal(kernelToolAnnotations('opendesign_publish', { target: 'wechat_minigame', action: 'status' })?.readOnlyHint, true);
  assert.equal(kernelToolAnnotations('opendesign_publish', { target: 'wechat_minigame', action: 'upload' })?.readOnlyHint, false);
});

test('Kernel 1-hop schema recovery, explicit studio enforcement, flat create params, and declarative filePolicy locks work cleanly', async t => {
  const { phase1 } = await createIsolatedService(t);

  // Missing required create field returns expectedSchema
  await assert.rejects(
    phase1.callKernel('opendesign_project_write', { action: 'create', studio: 'game' }),
    (err: any) => err.code === 'INVALID_CREATE_PARAMS' && Boolean(err.expectedSchema?.properties?.prompt),
  );

  // Design create with flat fields (no nested params required)
  const designCreated: any = await phase1.callKernel('opendesign_project_write', {
    action: 'create',
    studio: 'design',
    requestId: 'd-create-1',
    scenario: 'prototype',
    title: 'Lock Test',
  });
  const designId = designCreated.project?.id ?? designCreated.id;

  // Missing explicit studio on file_write MUST fail at validation boundary (no cross-store scan)
  await assert.rejects(
    phase1.callKernel('opendesign_file_write', {
      action: 'write',
      projectId: designId,
      files: [{ path: 'index.html', content: '<html></html>' }],
    }),
    /studio/i,
  );

  // Design write with explicit studio but without expectedRevision declares requiredLockFields
  await assert.rejects(
    phase1.callKernel('opendesign_file_write', {
      action: 'write',
      studio: 'design',
      projectId: designId,
      files: [{ path: 'index.html', content: '<html></html>' }],
    }),
    (err: any) => err.code === 'VERSION_CONFLICT' && Array.isArray(err.requiredLockFields) && err.requiredLockFields.includes('expectedRevision'),
  );

  // Motion create with flat fields (no nested params required) & write without expectedVersionId
  const motionCreated: any = await phase1.callKernel('opendesign_project_write', {
    action: 'create',
    studio: 'motion',
    requestId: 'm-create-1',
    projectType: 'natural_language',
    title: 'Lock Motion',
    requirements: 'Short opener',
  });
  await assert.rejects(
    phase1.callKernel('opendesign_file_write', {
      action: 'write',
      studio: 'motion',
      projectId: motionCreated.projectId,
      requestId: 'm-write-1',
      expectedRevision: motionCreated.revision,
      files: [{ path: 'index.html', content: '<html></html>' }],
    }),
    (err: any) =>
      err.code === 'VERSION_CONFLICT'
      && Array.isArray(err.requiredLockFields)
      && err.requiredLockFields.includes('expectedRevision')
      && err.requiredLockFields.includes('expectedVersionId'),
  );

  // Invalid design comments payload returns expectedSchema for 1-hop recovery
  await assert.rejects(
    phase1.callKernel('opendesign_studio_action', {
      studio: 'design',
      projectId: designId,
      action: 'comments',
      params: { subAction: 'create', text: 'Missing anchor payload' },
    }),
    (err: any) => err.code === 'INVALID_COMMENT_PARAMS' && Boolean(err.expectedSchema?.properties?.anchor),
  );

  // WeChat action is rejected on opendesign_studio_action (must use opendesign_publish)
  await assert.rejects(
    phase1.callKernel('opendesign_studio_action', {
      studio: 'game',
      projectId: 'demo-1',
      action: 'wechat',
      params: { subAction: 'status' },
    }),
    /action|wechat/i,
  );
});

test('phase1TransportTool preserves protocol 1 downgrade safety against older backends lacking kernelTools', () => {
  // Modern backend advertising kernelTools negotiates opendesign_* cleanly
  assert.equal(
    phase1TransportTool({ mcp: phase1McpCapabilities }, 'opendesign_discover'),
    'opendesign_discover',
  );
  // Older backend advertising only protocol 1 + legacy tools returns undefined for opendesign_*
  const oldBackendHealth = { mcp: { protocol: 1, tools: phase1Tools.map(t => t.name) } };
  assert.equal(phase1TransportTool(oldBackendHealth, 'opendesign_discover'), undefined);
  assert.equal(phase1TransportTool(oldBackendHealth, 'openmotion_get_project'), 'openmotion_get_project');
});

test('OpenDesign single top-level Skill references serve Kernel v2 workflow resources and game create accepts flat fields', async t => {
  const { readWorkflowResource } = await import('../shared/workflow.ts');
  for (const [uri, expectedDoc] of [
    ['opendesign://workflow/game/start', 'skills/opendesign/references/game/start.md'],
    ['opendesign://workflow/design/start', 'skills/opendesign/references/design/start.md'],
    ['opendesign://workflow/motion/start', 'skills/opendesign/references/motion/start.md'],
    ['opendesign://workflow/media/start', 'skills/opendesign/references/media/start.md'],
  ] as const) {
    const res = await readWorkflowResource(uri, '/unused');
    const body = JSON.parse(res.text);
    assert.equal(body.documentId, expectedDoc);
    assert.equal(body.toolSurface, 'opendesign_v2');
    assert.doesNotMatch(body.content, /\bopenmotion_[a-z_]+\b/);
  }
  // L2 guides and Motion sub-workflows under opendesign:// carry Kernel v2 toolSurface + bridge hint.
  for (const uri of ['opendesign://workflow/game/wechat', 'opendesign://workflow/game/taptap', 'opendesign://workflow/director/start']) {
    const res = await readWorkflowResource(uri, '/unused');
    const body = JSON.parse(res.text);
    assert.equal(body.toolSurface, 'opendesign_v2', uri);
    assert.match(body.readNext, /Kernel v2 session: use the 15 opendesign_\* tools/, uri);
    assert.ok(Array.isArray(body.workflows) && body.workflows.includes('motion'), uri);
  }
  // Stale deleted inline chat button prose must not exist in WeChat workflow or L1 game guide.
  const wechatDoc = JSON.parse((await readWorkflowResource('opendesign://workflow/game/wechat', '/unused')).text);
  assert.doesNotMatch(wechatDoc.content, /Choose the \.key file under your message|panel on the right only shows the steps|QR code is shown under this message/i);
  assert.match(wechatDoc.content, /opendesign_publish\(target="wechat_minigame"/);
  const legacyGame = JSON.parse((await readWorkflowResource('openmotion://workflow/game/start', '/unused')).text);
  assert.equal(legacyGame.documentId, 'skills/openmotion-game/SKILL.md');
  assert.equal(legacyGame.toolSurface, undefined);

  const dir = await mkdtemp(path.join(os.tmpdir(), 'od-game-title-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new WorkspaceStore(dir);
  const phase1 = new Phase1Service(store, process.cwd(), {
    origin: () => 'http://127.0.0.1:4310',
    nativeUrl: id => `http://127.0.0.1:4310/projects/${id}`,
    openProject: async () => {},
    mutation: async fn => fn(),
    cancel: async () => false,
  });
  // Motion workflow catalog listing includes motion/start.
  const motionCatalog: any = await phase1.callKernel('opendesign_catalog', {
    kind: 'workflows',
    action: 'list',
    studio: 'motion',
  });
  assert.ok(motionCatalog.items.some((item: any) => item.id === 'motion/start'));

  const created: any = await phase1.callKernel('opendesign_project_write', {
    action: 'create',
    studio: 'game',
    title: 'Neon Parry Test',
    prompt: 'Portrait neon parry rhythm game',
    orientation: 'portrait',
  });
  assert.equal(created.studio, 'game');
  assert.equal(created.title, 'Neon Parry Test');
  const createdGameId = created.projectId ?? created.game?.id ?? created.id;
  assert.ok(createdGameId);

  // WeChat params.step="appid" returns wire-safe expectedSchema + availableActions 1-hop recovery.
  await assert.rejects(
    phase1.callKernel('opendesign_publish', {
      target: 'wechat_minigame',
      action: 'confirm',
      studio: 'game',
      projectId: createdGameId,
      params: { step: 'appid' },
    }),
    (err: any) =>
      err.code === 'INVALID_STEP'
      && /set_appid/.test(err.message)
      && Array.isArray(err.availableActions)
      && err.availableActions.includes('set_appid')
      && Array.isArray(err.expectedSchema?.confirm?.step),
  );
  // Top-level step="appid" validation error also includes 1-hop recovery hint from schema.description.
  await assert.rejects(
    phase1.callKernel('opendesign_publish', {
      target: 'wechat_minigame',
      action: 'confirm',
      studio: 'game',
      projectId: createdGameId,
      step: 'appid',
    }),
    (err: any) => err.code === 'INVALID_ARGUMENT' && /set_appid/.test(err.message),
  );

  // Flat playableAd=false and orientation updates propagate through opendesign_project_write(update_meta).
  const adDraft = await phase1.callKernel('opendesign_project_write', {
    action: 'create',
    studio: 'game',
    prompt: 'Idle cultivation progression game',
    orientation: 'portrait',
    playableAd: true,
    requestId: 'req-ad-draft-1',
  }) as any;
  const adDraftId = adDraft?.projectId ?? adDraft?.game?.id ?? adDraft?.id;
  assert.equal(adDraft?.game?.playableAd ?? adDraft?.playableAd, true);
  const updated = await phase1.callKernel('opendesign_project_write', {
    action: 'update_meta',
    studio: 'game',
    projectId: adDraftId,
    playableAd: false,
    orientation: 'landscape',
    genre: 'story',
    requestId: 'req-ad-clear-1',
  }) as any;
  assert.equal(updated.playableAd, false);
  assert.equal(updated.orientation, 'landscape');
  assert.equal(updated.genre, 'story');
});

test('ensureEditor safely preserves busy legacy daemon (HTTP 409) when opendesign_* is called', { skip: process.platform !== 'darwin' }, async t => {
  const { createServer } = await import('node:http');
  const { randomBytes } = await import('node:crypto');
  const { mkdir, realpath, writeFile } = await import('node:fs/promises');
  const { ensureEditor } = await import('../editor-runtime.ts');
  const data = await realpath(await mkdtemp(path.join(os.tmpdir(), 'od-busy-legacy-')));
  t.after(() => rm(data, { recursive: true, force: true }));
  const runtimeDir = path.join(data, '.editor-runtime');
  await mkdir(runtimeDir, { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString('hex');
  let shutdownAttempts = 0;
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/editor-api/health') {
      res.end(JSON.stringify({
        service: 'opendesign-editor',
        protocol: 1,
        version: '0.6.4',
        build: 'legacy-build',
        instanceId: 'legacy-busy-1',
        pid: process.pid,
        dataDirectory: data,
        mcp: { protocol: 1, tools: ['openmotion_get_project'] },
      }));
      return;
    }
    if (req.url === '/editor-api/shutdown') {
      shutdownAttempts += 1;
      res.writeHead(409);
      res.end(JSON.stringify({ error: 'Editor has active work' }));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const port = (server.address() as { port: number }).port;
  await writeFile(path.join(runtimeDir, 'runtime.json'), JSON.stringify({
    service: 'opendesign-editor',
    protocol: 1,
    version: '0.6.4',
    build: 'legacy-build',
    instanceId: 'legacy-busy-1',
    pid: process.pid,
    dataDirectory: data,
    endpoint: `http://127.0.0.1:${port}/`,
    token,
  }), { mode: 0o600 });

  await assert.rejects(
    ensureEditor(data, 'opendesign_discover'),
    (err: any) => err.code === 'EDITOR_RUNTIME_INCOMPATIBLE' && /active work/i.test(err.message),
  );
  assert.equal(shutdownAttempts, 1, 'should attempt safe /editor-api/shutdown once and stop cleanly on HTTP 409');
});

test('ensureEditor waits for a delayed retired legacy daemon to remove runtime.json and starts v2 replacement', { skip: process.platform !== 'darwin' }, async t => {
  const { createServer } = await import('node:http');
  const { randomBytes } = await import('node:crypto');
  const { mkdir, realpath, writeFile } = await import('node:fs/promises');
  const { ensureEditor } = await import('../editor-runtime.ts');
  const data = await realpath(await mkdtemp(path.join(os.tmpdir(), 'od-retire-delayed-')));
  t.after(() => rm(data, { recursive: true, force: true }));
  const runtimeDir = path.join(data, '.editor-runtime');
  await mkdir(runtimeDir, { recursive: true, mode: 0o700 });
  const legacyToken = randomBytes(32).toString('hex');
  const v2Token = randomBytes(32).toString('hex');
  let shutdownAttempts = 0;
  let healthCallsAfterShutdown = 0;
  let startedCount = 0;
  let shutdownAccepted = false;

  const legacyServer = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/editor-api/health') {
      if (shutdownAccepted) healthCallsAfterShutdown += 1;
      res.end(JSON.stringify({
        service: 'opendesign-editor',
        protocol: 1,
        version: '0.6.4',
        build: 'legacy-build',
        instanceId: 'legacy-idle-1',
        pid: process.pid,
        dataDirectory: data,
        mcp: { protocol: 1, tools: ['openmotion_get_project'] },
      }));
      return;
    }
    if (req.url === '/editor-api/shutdown') {
      shutdownAttempts += 1;
      shutdownAccepted = true;
      res.end(JSON.stringify({ stopping: true }));
      // Keep answering health for 300ms (multiple 100ms ensureEditor iterations) before removing runtime.json.
      setTimeout(() => {
        void rm(path.join(runtimeDir, 'runtime.json'), { force: true }).finally(() => {
          legacyServer.closeAllConnections();
          legacyServer.close();
        });
      }, 300);
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
  await new Promise<void>(resolve => legacyServer.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    legacyServer.closeAllConnections();
    await new Promise<void>(resolve => legacyServer.close(() => resolve()));
  });

  const v2Server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/editor-api/health') {
      res.end(JSON.stringify({
        service: 'opendesign-editor',
        protocol: 1,
        version: '0.6.5',
        build: 'v2-build',
        instanceId: 'v2-fresh-1',
        pid: process.pid,
        dataDirectory: data,
        mcp: phase1McpCapabilities,
      }));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
  await new Promise<void>(resolve => v2Server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    v2Server.closeAllConnections();
    await new Promise<void>(resolve => v2Server.close(() => resolve()));
  });

  const legacyPort = (legacyServer.address() as { port: number }).port;
  const v2Port = (v2Server.address() as { port: number }).port;
  await writeFile(path.join(runtimeDir, 'runtime.json'), JSON.stringify({
    service: 'opendesign-editor',
    protocol: 1,
    version: '0.6.4',
    build: 'legacy-build',
    instanceId: 'legacy-idle-1',
    pid: process.pid,
    dataDirectory: data,
    endpoint: `http://127.0.0.1:${legacyPort}/`,
    token: legacyToken,
  }), { mode: 0o600 });

  const resolved = await ensureEditor(data, 'opendesign_discover', {
    retirementTimeoutMs: 3_000,
    startDaemon: async () => {
      startedCount += 1;
      await writeFile(path.join(runtimeDir, 'runtime.json'), JSON.stringify({
        service: 'opendesign-editor',
        protocol: 1,
        version: '0.6.5',
        build: 'v2-build',
        instanceId: 'v2-fresh-1',
        pid: process.pid,
        dataDirectory: data,
        endpoint: `http://127.0.0.1:${v2Port}/`,
        token: v2Token,
      }), { mode: 0o600 });
    },
  });

  assert.equal(resolved.instanceId, 'v2-fresh-1');
  assert.equal(shutdownAttempts, 1, 'should send /editor-api/shutdown only once');
  assert.ok(healthCallsAfterShutdown >= 1, 'must continue waiting across health polls while legacy daemon finishes exiting');
  assert.equal(startedCount, 1, 'should start the v2 replacement daemon once runtime.json disappears');
});

test('ensureEditor rejects with EDITOR_RUNTIME_INCOMPATIBLE if retired legacy daemon never exits before deadline', { skip: process.platform !== 'darwin' }, async t => {
  const { createServer } = await import('node:http');
  const { randomBytes } = await import('node:crypto');
  const { mkdir, realpath, writeFile } = await import('node:fs/promises');
  const { ensureEditor } = await import('../editor-runtime.ts');
  const data = await realpath(await mkdtemp(path.join(os.tmpdir(), 'od-retire-timeout-')));
  t.after(() => rm(data, { recursive: true, force: true }));
  const runtimeDir = path.join(data, '.editor-runtime');
  await mkdir(runtimeDir, { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString('hex');
  let shutdownAttempts = 0;

  const stuckServer = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/editor-api/health') {
      res.end(JSON.stringify({
        service: 'opendesign-editor',
        protocol: 1,
        version: '0.6.4',
        build: 'legacy-build',
        instanceId: 'legacy-stuck-1',
        pid: process.pid,
        dataDirectory: data,
        mcp: { protocol: 1, tools: ['openmotion_get_project'] },
      }));
      return;
    }
    if (req.url === '/editor-api/shutdown') {
      shutdownAttempts += 1;
      res.end(JSON.stringify({ stopping: true }));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
  await new Promise<void>(resolve => stuckServer.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    stuckServer.closeAllConnections();
    await new Promise<void>(resolve => stuckServer.close(() => resolve()));
  });

  const port = (stuckServer.address() as { port: number }).port;
  await writeFile(path.join(runtimeDir, 'runtime.json'), JSON.stringify({
    service: 'opendesign-editor',
    protocol: 1,
    version: '0.6.4',
    build: 'legacy-build',
    instanceId: 'legacy-stuck-1',
    pid: process.pid,
    dataDirectory: data,
    endpoint: `http://127.0.0.1:${port}/`,
    token,
  }), { mode: 0o600 });

  await assert.rejects(
    ensureEditor(data, 'opendesign_discover', { retirementTimeoutMs: 250 }),
    (err: any) => err?.code === 'EDITOR_RUNTIME_INCOMPATIBLE',
  );
  assert.equal(shutdownAttempts, 1);
});

test('Brand Kit read and write dispatch forward operation field cleanly', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'od-brandkit-dispatch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new WorkspaceStore(dir);
  const phase1 = new Phase1Service(store, process.cwd(), {
    origin: () => 'http://127.0.0.1:4310',
    nativeUrl: id => `http://127.0.0.1:4310/projects/${id}`,
    openProject: async () => {},
    mutation: async fn => fn(),
    cancel: async () => false,
  });

  const listed: any = await phase1.callKernel('opendesign_asset_read', { action: 'brand_kit_list' });
  assert.ok(Array.isArray(listed.kits), 'brand_kit_list should return kits array');

  await assert.rejects(
    phase1.callKernel('opendesign_asset_read', { action: 'brand_kit_get', kitId: 'missing-kit-id' }),
    (err: any) => !/Unknown Brand Kit operation/i.test(err?.message ?? ''),
    'brand_kit_get must invoke operation="get" rather than throwing Unknown Brand Kit operation',
  );

  await assert.rejects(
    phase1.callKernel('opendesign_asset_write', { action: 'brand_kit_write', requestId: 'bk-missing-op' }),
    (err: any) => err?.code === 'INVALID_ARGUMENT',
    'brand_kit_write without operation must fail with INVALID_ARGUMENT',
  );

  await assert.rejects(
    phase1.callKernel('opendesign_asset_write', {
      action: 'brand_kit_write',
      operation: 'edit',
      kitId: 'missing-kit-id',
      requestId: 'bk-edit-1',
      params: { name: 'Renamed' },
    }),
    (err: any) => !/Unknown Brand Kit operation/i.test(err?.message ?? ''),
    'brand_kit_write with top-level operation must invoke brandKitOperation with that operation',
  );
});

test('opendesign_file_write rejects deletes on game/motion and opendesign_file_read slices game files by offset/length', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'od-file-slice-deletes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new WorkspaceStore(dir);
  const phase1 = new Phase1Service(store, process.cwd(), {
    origin: () => 'http://127.0.0.1:4310',
    nativeUrl: id => `http://127.0.0.1:4310/projects/${id}`,
    openProject: async () => {},
    mutation: async fn => fn(),
    cancel: async () => false,
  });

  const createdGame: any = await phase1.callKernel('opendesign_project_write', {
    action: 'create',
    studio: 'game',
    title: 'Slice Test',
    prompt: 'Simple game for file slicing test',
  });
  const gameId = createdGame.id ?? createdGame.game?.id;

  await phase1.callKernel('opendesign_file_write', {
    action: 'write',
    studio: 'game',
    projectId: gameId,
    requestId: 'gw-1',
    files: [{ path: 'notes.txt', content: '0123456789abcdef' }],
  });

  // deletes on game must be explicitly rejected rather than silently dropped
  await assert.rejects(
    phase1.callKernel('opendesign_file_write', {
      action: 'write',
      studio: 'game',
      projectId: gameId,
      requestId: 'gw-del',
      files: [{ path: 'notes.txt', content: 'updated' }],
      deletes: ['old.js'],
    }),
    (err: any) => err?.code === 'UNSUPPORTED_FIELD',
  );

  // deletes on motion must also be explicitly rejected rather than silently dropped
  await assert.rejects(
    phase1.callKernel('opendesign_file_write', {
      action: 'write',
      studio: 'motion',
      projectId: 'm-1',
      requestId: 'mw-del',
      expectedRevision: 'a'.repeat(64),
      expectedVersionId: 'ver-1',
      files: [{ path: 'index.html', content: '<html/>' }],
      deletes: ['old.html'],
    }),
    (err: any) => err?.code === 'UNSUPPORTED_FIELD',
  );

  // offset/length on game file_read must return the requested slice
  const slice1: any = await phase1.callKernel('opendesign_file_read', {
    studio: 'game',
    projectId: gameId,
    path: 'notes.txt',
    offset: 4,
    length: 6,
  });
  assert.equal(slice1.content, '456789');
  assert.equal(slice1.offset, 4);
  assert.equal(slice1.bytes, 6);
  assert.equal(slice1.totalBytes, 16);
  assert.equal(slice1.nextOffset, 10);

  const slice2: any = await phase1.callKernel('opendesign_file_read', {
    studio: 'game',
    projectId: gameId,
    path: 'notes.txt',
    offset: 10,
    length: 100,
  });
  assert.equal(slice2.content, 'abcdef');
  assert.equal(slice2.nextOffset, null);
});
