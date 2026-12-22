import assert from 'node:assert/strict';
import test from 'node:test';
import type { StreamUpdate } from '@powerformer-internal/pilot-sdk';
import { createPilotEventTranslator } from '../../gateway/cloud/pilot/events.ts';
import { hasTvCanvasProject, isTvPilotConversation } from '../../gateway/cloud/pilot/input.ts';
import {
  formatTvGuardNotice,
  isDirectStandaloneAudioOnlyMediaCall,
  isDirectStandaloneVisualMediaCall,
  isTvWriteToolCall,
} from '../../gateway/cloud/pilot/tv-policy.ts';
import type { TvInternalBindNodeAssetRequest } from '../../packages/opentv-contracts/index.ts';
import { dispatchPilotTvTool, type PilotTvPort } from '../../src/mcp/pilot-tv-kernel.ts';
import type { AuthContext } from '../../src/contracts/auth.ts';

const WRITE_AUTH: AuthContext = {
  workspaceId: 'ws_1',
  userId: 'usr_1',
  role: 'editor',
  authMode: 'oidc',
  authMethod: 'pilot_turn',
  effectiveWriteAccess: 'writable',
  scopes: ['projects:read', 'projects:write', 'mcp:tools'],
  pilotTurn: { chatId: 'chat_1', turnId: 'turn_1' },
};

function makeStubPort(overrides: Partial<PilotTvPort> = {}): PilotTvPort {
  return {
    listProjects: async () => ({ projects: [] }),
    getCanvas: async (_actor, input) => ({
      projectId: input.projectId,
      canvasId: input.canvasId ?? 'canvas_main',
      name: 'Short Drama',
      revision: '7',
      graph: { nodes: [], edges: [] },
      embedPath: `/opentv-app/projects/${input.projectId}/canvas/canvas_main?cloud=1&embed=studio`,
    }),
    createProject: async () => { throw new Error('unused'); },
    authorCanvas: async () => { throw new Error('unused'); },
    previewQuote: async () => { throw new Error('unused'); },
    getQuoteStatus: async () => null,
    executeStageProduce: async () => { throw new Error('unused'); },
    bindNodeAsset: async (_actor, input) => ({
      projectId: input.projectId,
      canvasId: input.canvasId,
      nodeId: input.nodeId,
      revision: '8',
      assetId: input.assetId ?? 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      kind: input.kind ?? 'image',
      activeTakeIndex: 0,
      embedPath: `/opentv-app/projects/${input.projectId}/canvas/${input.canvasId}?cloud=1&embed=studio`,
    }),
    ...overrides,
  };
}

test('OPEND-8432: pilot-tv-kernel bind_node_asset auto-resolves canvasId, rejects external URLs at 0ms, and keeps canvas_author output guard intact', async () => {
  const captured: TvInternalBindNodeAssetRequest[] = [];
  const port = makeStubPort({
    bindNodeAsset: async (_actor, input) => {
      captured.push(input);
      return {
        projectId: input.projectId,
        canvasId: input.canvasId,
        nodeId: input.nodeId,
        revision: '8',
        assetId: '22222222-2222-4222-8222-222222222222',
        kind: 'image',
        activeTakeIndex: 0,
        embedPath: `/opentv-app/projects/${input.projectId}/canvas/${input.canvasId}?cloud=1&embed=studio`,
      };
    },
  });

  // 1. Valid bind_node_asset succeeds and auto-resolves canvasId
  const ok = await dispatchPilotTvTool(
    'opendesign_studio_action',
    {
      studio: 'tv',
      projectId: 'proj_1',
      action: 'bind_node_asset',
      requestId: 'req-bind-1',
      params: {
        nodeId: 'char_luli',
        assetId: '22222222-2222-4222-8222-222222222222',
        expectedRevision: '7',
        kind: 'image',
      },
    },
    WRITE_AUTH,
    port,
  );
  assert.ok(ok);
  assert.equal(ok.workId, 'proj_1');
  assert.equal(captured.length, 1);
  assert.equal(captured[0].canvasId, 'canvas_main');
  assert.equal(captured[0].nodeId, 'char_luli');
  assert.equal((ok.result as Record<string, unknown>).action, 'bind_node_asset');
  assert.equal((ok.result as Record<string, unknown>).revision, '8');

  // 2. External URL rejected at 0ms before touching port
  let portCalled = false;
  await assert.rejects(
    () =>
      dispatchPilotTvTool(
        'opendesign_studio_action',
        {
          studio: 'tv',
          projectId: 'proj_1',
          action: 'bind_node_asset',
          params: { nodeId: 'char_luli', assetId: 'https://evil.example/fake.png' },
        },
        WRITE_AUTH,
        makeStubPort({
          bindNodeAsset: async () => {
            portCalled = true;
            throw new Error('should not call port');
          },
        }),
      ),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /TV_UNVERIFIED_EXTERNAL_ASSET_FORBIDDEN/);
      return true;
    },
  );
  assert.equal(portCalled, false);

  // 3. canvas_author still strictly forbids direct outputAssets write
  await assert.rejects(
    () =>
      dispatchPilotTvTool(
        'opendesign_studio_action',
        {
          studio: 'tv',
          projectId: 'proj_1',
          action: 'canvas_author',
          requestId: 'req-author-1',
          params: {
            expectedRevision: '7',
            operations: [
              {
                op: 'update_node',
                nodeId: 'char_luli',
                data: { outputAssets: [{ id: 'fake', relativePath: 'fake.png' }] },
              },
            ],
          },
        },
        WRITE_AUTH,
        port,
      ),
    /TV_OUTPUT_SLOT_WRITE_FORBIDDEN/,
  );
});

test('OPEND-8432: TV canvas anti-bypass guard blocks standalone visual fallback in ask mode, blocks all post-stage_produce fallbacks, and preserves standalone audio SFX / canvas-free TV chats', async () => {
  // Helper sanity checks
  assert.equal(isTvWriteToolCall('opendesign_studio_action', { studio: 'tv', action: 'bind_node_asset' }), true);
  assert.equal(isDirectStandaloneAudioOnlyMediaCall('opendesign_capability_run', { capabilityId: 'sound-effects', modality: 'audio' }), true);
  assert.equal(isDirectStandaloneVisualMediaCall('opendesign_capability_run', { capabilityId: 'sound-effects', modality: 'audio' }), false);
  assert.equal(isDirectStandaloneVisualMediaCall('opendesign_capability_run', { capabilityId: 'text-to-image', dryRun: false }), true);
  assert.equal(isDirectStandaloneVisualMediaCall('opendesign_capability_run', { capabilityId: 'text-to-image', dryRun: true }), false);
  assert.match(formatTvGuardNotice('canvas_bypass', 'zh-CN'), /stage_produce/);
  assert.match(formatTvGuardNotice('canvas_bypass', 'en'), /stage_produce/);

  // Brand-new TV-mode chat with no canvas project yet vs active TV canvas chat
  const freshTvChat = { messages: [{ role: 'user' as const, mode: 'tv' as const, text: '5s rain sfx' }] };
  assert.equal(isTvPilotConversation(freshTvChat), true);
  assert.equal(hasTvCanvasProject(freshTvChat), false);
  const activeCanvasChat = { ...freshTvChat, remote: { hasTvProject: true } };
  assert.equal(hasTvCanvasProject(activeCanvasChat), true);

  // 1. Active TV canvas session in 'ask' mode: standalone text-to-image MUST trigger onTvCanvasBypassGuard
  const bypassReasons: string[] = [];
  const askCanvasTranslator = createPilotEventTranslator(async () => {}, 'turn-ask-bypass', undefined, {
    isTvConversation: () => true,
    hasTvCanvasProject: () => true,
    activeMediaPolicyMode: 'ask',
    onTvCanvasBypassGuard: async ({ reason }) => { bypassReasons.push(reason); },
  });
  await askCanvasTranslator.apply({
    kind: 'settled',
    event: {
      cursor: 'b-1',
      type: 'assistant',
      text: 'Generating portrait outside canvas',
      calls: [
        { id: 'c1', name: 'opendesign_capability_run', arguments: { capabilityId: 'text-to-image', prompt: 'luli portrait', dryRun: false } },
      ],
      usage: { input: 5, output: 5, total: 10 },
    },
  } as unknown as StreamUpdate);
  assert.deepEqual(bypassReasons, ['standalone_visual_media_bypass_in_tv_canvas_session']);

  // 2. Active TV canvas session in 'ask' mode: standalone audio-only SFX without stage_produce is allowed (preserves tv_011)
  const audioBypassReasons: string[] = [];
  const askAudioTranslator = createPilotEventTranslator(async () => {}, 'turn-ask-audio', undefined, {
    isTvConversation: () => true,
    hasTvCanvasProject: () => true,
    activeMediaPolicyMode: 'ask',
    onTvCanvasBypassGuard: async ({ reason }) => { audioBypassReasons.push(reason); },
  });
  await askAudioTranslator.apply({
    kind: 'settled',
    event: {
      cursor: 'a-1',
      type: 'assistant',
      text: 'Generating standalone rain SFX',
      calls: [
        { id: 'a1', name: 'opendesign_capability_run', arguments: { capabilityId: 'sound-effects', modality: 'audio', prompt: 'rain alley 5s', dryRun: false } },
      ],
      usage: { input: 5, output: 5, total: 10 },
    },
  } as unknown as StreamUpdate);
  assert.deepEqual(audioBypassReasons, []);

  // 3. After stage_produce fails in 'ask' mode: ANY fallback standalone media (even audio or draft!) is blocked
  const postQuoteReasons: string[] = [];
  const postQuoteTranslator = createPilotEventTranslator(async () => {}, 'turn-post-quote', undefined, {
    isTvConversation: () => true,
    hasTvCanvasProject: () => true,
    activeMediaPolicyMode: 'ask',
    onTvCanvasBypassGuard: async ({ reason }) => { postQuoteReasons.push(reason); },
  });
  await postQuoteTranslator.apply({
    kind: 'settled',
    event: {
      cursor: 'q-1',
      type: 'assistant',
      text: 'Trying stage_produce first',
      calls: [
        { id: 'sp2', name: 'opendesign_studio_action', arguments: { studio: 'tv', action: 'stage_produce', projectId: 'p1', params: { dryRun: true } } },
      ],
      usage: { input: 5, output: 5, total: 10 },
    },
  } as unknown as StreamUpdate);
  await postQuoteTranslator.apply({
    kind: 'draft',
    text: '',
    reset: false,
    tools: [{ callId: 'fb1', name: 'mcp__open_design__opendesign_capability_run', text: 'Generating fallback media' }],
  } as unknown as StreamUpdate);
  assert.deepEqual(postQuoteReasons, ['standalone_media_fallback_after_stage_produce']);

  // 4. Brand-new TV-mode chat with NO canvas project yet: standalone reference image is allowed
  const noCanvasReasons: string[] = [];
  const noCanvasTranslator = createPilotEventTranslator(async () => {}, 'turn-no-canvas', undefined, {
    isTvConversation: () => true,
    hasTvCanvasProject: () => false,
    activeMediaPolicyMode: 'ask',
    onTvCanvasBypassGuard: async ({ reason }) => { noCanvasReasons.push(reason); },
  });
  await noCanvasTranslator.apply({
    kind: 'settled',
    event: {
      cursor: 'nc-1',
      type: 'assistant',
      text: 'Generating standalone ref image',
      calls: [
        { id: 'nc1', name: 'opendesign_capability_run', arguments: { capabilityId: 'text-to-image', prompt: 'ref board', dryRun: false } },
      ],
      usage: { input: 5, output: 5, total: 10 },
    },
  } as unknown as StreamUpdate);
  assert.deepEqual(noCanvasReasons, []);
});
