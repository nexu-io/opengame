import assert from 'node:assert/strict';
import test from 'node:test';
import type { StreamUpdate } from '@powerformer-internal/pilot-sdk';
import { createPilotEventTranslator } from '../gateway/cloud/pilot/events.ts';
import { hasTvCanvasProject, isTvPilotConversation } from '../gateway/cloud/pilot/input.ts';
import {
  formatTvGuardNotice,
  isDirectStandaloneAudioOnlyMediaCall,
  isDirectStandaloneVisualMediaCall,
  isTvGuardStopReason,
  isTvWriteToolCall,
} from '../gateway/cloud/pilot/tv-policy.ts';

test('OPEND-8432: TV canvas anti-bypass guard blocks standalone visual fallback in ask mode, blocks all post-stage_produce fallbacks, and preserves standalone audio SFX / canvas-free TV chats', async () => {
  // Helper sanity checks
  assert.equal(isTvWriteToolCall('opendesign_studio_action', { studio: 'tv', action: 'bind_node_asset' }), true);
  assert.equal(isTvGuardStopReason('tv_canvas_bypass_guard'), true);
  assert.equal(isTvGuardStopReason('other_reason'), false);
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
