import assert from 'node:assert/strict';
import test from 'node:test';
import type { AttachmentRef, ModelSelection } from '@powerformer-internal/pilot-sdk';
import {
  runPilotTurn,
  type PilotInputClient,
  type PilotInputState,
  type PilotSessions,
  type PilotTurn,
  type PilotTurnDeps,
} from '../gateway/cloud/pilot/run.ts';
import {
  filterWorkspaceDefaultModels,
  setProcessWorkspaceDefaultMediaModelsResolver,
} from '../gateway/cloud/pilot/workspace-defaults.ts';
import { formatTurnContext } from '../gateway/cloud/pilot/input.ts';
import { pilotTurnIdentity } from '../gateway/cloud/pilot/turn-identity.ts';
import {
  TURN_CONTEXT_MAX_BYTES,
  withTurnContextWorkspaceDefaults,
  type WorkspaceDefaultModelEntry,
} from '../shared/agent-turn-context.ts';
import type { PilotMediaPolicy, SuperAgentChat, SuperAgentContextTag } from '../shared/super-agent.ts';

class FakeSdkError extends Error {
  readonly code: string;
  readonly uncertain = false;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

class RecordingPilot implements PilotInputClient {
  readonly sends: Array<{ sessionId: string; requestId: string; text: string }> = [];
  failFirstNotFound = false;

  createSession(): never { throw new Error('unused'); }
  getSession(): never { throw new Error('unused'); }
  events(): never { throw new Error('unused'); }
  async readHistory() { return { items: [], next: null }; }
  cancel(_sessionId: string, requestId = 'cancel') {
    return { requestId, execute: async () => ({ commandId: `cmd-${requestId}` }) };
  }
  sendInput(
    sessionId: string,
    text: string,
    requestId = 'req',
    _options?: {
      model?: ModelSelection;
      attachments?: readonly AttachmentRef[];
      mcpToken?: string;
      mcpRefreshToken?: string;
      mcpTokenExpiresIn?: number;
      mediaPolicy?: PilotMediaPolicy;
    },
  ) {
    return {
      requestId,
      execute: async () => {
        this.sends.push({ sessionId, requestId, text });
        if (this.failFirstNotFound && this.sends.length === 1) {
          throw new FakeSdkError('not_found');
        }
        return { commandId: `cmd-${requestId}` };
      },
    };
  }
  async getInput(_sessionId: string, requestId: string): Promise<PilotInputState> {
    return { requestId, state: 'processing', finalCursor: null, reason: null };
  }
  async waitForInput(_sessionId: string, requestId: string): Promise<PilotInputState> {
    return { requestId, state: 'completed', finalCursor: 'c-1', reason: null };
  }
}

function makeChat(
  mode: 'super-agent' | 'image' | 'design' | 'audio' | 'motion' = 'super-agent',
  contextTags?: readonly SuperAgentContextTag[],
): SuperAgentChat {
  return {
    id: 'chat-ws-defaults',
    title: 'Dog stickers',
    engine: 'pilot',
    permissionMode: 'default',
    createdAt: 0,
    updatedAt: 0,
    state: 'running',
    messages: [
      {
        id: 'm-1',
        role: 'user',
        text: 'Make 9 dog stickers',
        createdAt: 0,
        mode,
        ...(contextTags ? { contextTags: [...contextTags] } : {}),
      },
    ],
    artifacts: [],
    approvals: [],
  } as SuperAgentChat;
}

function makeDeps(options: {
  pilot: RecordingPilot;
  resolveDefaults?: PilotTurnDeps['resolveWorkspaceDefaultMediaModels'];
}): PilotTurnDeps {
  let sessionCount = 1;
  const sessions: PilotSessions = {
    async ensureSession() {
      return { sessionId: 's-1', fresh: false, projects: [] };
    },
    async rebuildSession() {
      sessionCount += 1;
      return { sessionId: `s-${sessionCount}`, fresh: true, projects: [] };
    },
    async sessionSummary() {
      return 'Earlier summary.';
    },
    createPilotClient: () => options.pilot,
    async mountAttachments() {},
    async remountProject() {},
  };
  return {
    sessions,
    readGame: async () => { throw new Error('unused'); },
    persist: async () => {},
    signal: new AbortController().signal,
    sendDeadlineMs: 100,
    resolveWorkspaceDefaultMediaModels: options.resolveDefaults,
  };
}

const DEFAULTS: readonly WorkspaceDefaultModelEntry[] = [
  { modality: 'image', modelId: 'gpt-image-2.6-sunburst', label: 'GPT Image 2.6 Sunburst' },
  { modality: 'video', modelId: 'magi-2', label: 'Magi-2' },
  { modality: 'audio', modelId: 'elevenlabs-v3', label: 'ElevenLabs V3' },
];

test('filterWorkspaceDefaultModels suppresses only explicitly overridden modalities (including explicit Auto), never default tags', () => {
  // Default (unselected) composer chip must NOT suppress workspace default
  const defaultOnly: SuperAgentContextTag[] = [
    { kind: 'param', optionKey: 'imageModelId', label: 'Seedream 5.0', source: 'default' },
  ];
  assert.deepEqual(filterWorkspaceDefaultModels(DEFAULTS, defaultOnly), DEFAULTS);

  // Explicit imageModelId (either specific model or Auto) suppresses only image
  const explicitImageAuto: SuperAgentContextTag[] = [
    { kind: 'param', optionKey: 'imageModelId', label: 'Auto', source: 'explicit' },
  ];
  assert.deepEqual(
    filterWorkspaceDefaultModels(DEFAULTS, explicitImageAuto).map(d => d.modality),
    ['video', 'audio'],
  );

  // Explicit videoModelId suppresses only video
  const explicitVideo: SuperAgentContextTag[] = [
    { kind: 'param', optionKey: 'videoModelId', label: 'Wan 2.7', source: 'explicit' },
  ];
  assert.deepEqual(
    filterWorkspaceDefaultModels(DEFAULTS, explicitVideo).map(d => d.modality),
    ['image', 'audio'],
  );

  // Explicit generic modelId suppresses all modalities
  const explicitGeneric: SuperAgentContextTag[] = [
    { kind: 'param', optionKey: 'modelId', label: 'Custom', source: 'explicit' },
  ];
  assert.deepEqual(filterWorkspaceDefaultModels(DEFAULTS, explicitGeneric), []);
});

test('runPilotTurn injects entitled <workspace_default_models> across modes and keeps default composer chips out of <default_options>', async () => {
  for (const mode of ['super-agent', 'image', 'design', 'audio', 'motion'] as const) {
    const pilot = new RecordingPilot();
    const turn: PilotTurn = {
      chat: makeChat(mode, [
        { kind: 'param', optionKey: 'imageModelId', label: 'Seedream 5.0 Pro', source: 'default' },
      ]),
      turnUserMessageId: 'm-1',
    };
    const result = await runPilotTurn(
      turn,
      {
        requestId: `req-${mode}`,
        text: 'Make 9 dog stickers',
        mediaPolicy: { version: 1, mode: 'auto' },
      },
      makeDeps({ pilot, resolveDefaults: async () => DEFAULTS }),
    );
    assert.equal(result.state, 'idle');
    const sent = pilot.sends[0].text;
    assert.match(sent, /<workspace_default_models>/);
    assert.match(sent, /<model modality="image" id="gpt-image-2\.6-sunburst">GPT Image 2\.6 Sunburst<\/model>/);
    assert.doesNotMatch(sent, /Seedream 5\.0 Pro/, `mode=${mode} must preserve OPEND-8683`);
  }
});

test('runPilotTurn omits only the modality explicitly overridden in composer (including explicit Auto)', async () => {
  const pilot = new RecordingPilot();
  const turn: PilotTurn = {
    chat: makeChat('image', [
      { kind: 'param', optionKey: 'imageModelId', label: 'Auto', source: 'explicit' },
    ]),
    turnUserMessageId: 'm-1',
  };
  await runPilotTurn(
    turn,
    {
      requestId: 'req-override',
      text: 'Generate sticker',
      mediaPolicy: { version: 1, mode: 'auto' },
    },
    makeDeps({ pilot, resolveDefaults: async () => DEFAULTS }),
  );
  const sent = pilot.sends[0].text;
  assert.doesNotMatch(sent, /modality="image"/);
  assert.match(sent, /<model modality="video" id="magi-2">Magi-2<\/model>/);
  assert.match(sent, /<option key="imageModelId">Auto<\/option>/);
});

test('runPilotTurn skips workspace defaults when mediaPolicy.mode is forbid (no paid media calls)', async () => {
  const pilot = new RecordingPilot();
  let calls = 0;
  await runPilotTurn(
    { chat: makeChat('super-agent') },
    {
      requestId: 'req-forbid',
      text: 'Pure code canvas',
      mediaPolicy: { version: 1, mode: 'forbid' },
    },
    makeDeps({
      pilot,
      resolveDefaults: async () => {
        calls += 1;
        return DEFAULTS;
      },
    }),
  );
  assert.equal(calls, 0);
  assert.doesNotMatch(pilot.sends[0].text, /<workspace_default_models>/);
});

test('runPilotTurn memoizes workspace default resolution across session_missing rebuild and fails open on resolver error', async () => {
  const pilot = new RecordingPilot();
  pilot.failFirstNotFound = true;
  let calls = 0;
  const result = await runPilotTurn(
    { chat: makeChat('super-agent') },
    {
      requestId: 'req-rebuild',
      text: 'Generate stickers',
      mediaPolicy: { version: 1, mode: 'auto' },
    },
    makeDeps({
      pilot,
      resolveDefaults: async () => {
        calls += 1;
        return [DEFAULTS[0]];
      },
    }),
  );
  assert.equal(result.state, 'idle');
  assert.equal(pilot.sends.length, 2);
  assert.equal(calls, 1, 'rebuild should reuse the per-turn memoized workspace defaults');
  assert.match(pilot.sends[1].text, /gpt-image-2\.6-sunburst/);

  const failingPilot = new RecordingPilot();
  const failedResolverResult = await runPilotTurn(
    { chat: makeChat('super-agent') },
    {
      requestId: 'req-fail-open',
      text: 'Generate stickers',
      mediaPolicy: { version: 1, mode: 'auto' },
    },
    makeDeps({
      pilot: failingPilot,
      resolveDefaults: async () => {
        throw new Error('upstream timeout');
      },
    }),
  );
  assert.equal(failedResolverResult.state, 'idle');
  assert.doesNotMatch(failingPilot.sends[0].text, /<workspace_default_models>/);
});

test('withTurnContextWorkspaceDefaults budgets within TURN_CONTEXT_MAX_BYTES even with 64 explicit options, clarification, and outputs', () => {
  const manyOptions: SuperAgentContextTag[] = Array.from({ length: 64 }, (_, i) => ({
    kind: 'param',
    optionKey: `opt_${i}`,
    label: `value-${'x'.repeat(80)}-${i}`,
    source: 'explicit',
  }));
  const xml = withTurnContextWorkspaceDefaults(DEFAULTS, () =>
    formatTurnContext(
      'super-agent',
      undefined,
      [],
      manyOptions,
      'forbid',
      { path: '/workspace/projects/_outputs/', access: 'rw' },
    ),
  );
  assert.ok(Buffer.byteLength(xml, 'utf8') <= TURN_CONTEXT_MAX_BYTES, `got ${Buffer.byteLength(xml, 'utf8')} bytes`);
  assert.match(xml, /<workspace_default_models>.*<model modality="image" id="gpt-image-2\.6-sunburst">GPT Image 2\.6 Sunburst<\/model>/);
});

test('pilotTurnIdentity isolates process workspace defaults by local store owner even when grant carries external IDs', async () => {
  const wsA = '00000000-0000-4000-8000-00000000000a';
  const u1 = '00000000-0000-4000-8000-000000000001';
  const dirA = `/data/ws/${wsA}/u/${u1}`;
  const seenOwners: Array<{ workspaceId: string; userId: string }> = [];
  setProcessWorkspaceDefaultMediaModelsResolver(async owner => {
    seenOwners.push(owner);
    return [DEFAULTS[0]];
  });
  try {
    const id = pilotTurnIdentity(dirA, '/data', { workspace: 'ext-ws', actor: 'ext-actor' } as never);
    assert.ok(id.resolveWorkspaceDefaultMediaModels);
    assert.deepEqual(await id.resolveWorkspaceDefaultMediaModels(), [DEFAULTS[0]]);
    assert.deepEqual(seenOwners, [{ workspaceId: wsA, userId: u1 }]);
  } finally {
    setProcessWorkspaceDefaultMediaModelsResolver(undefined);
  }
  assert.equal(pilotTurnIdentity(dirA, '/data').resolveWorkspaceDefaultMediaModels, undefined);
});
