/**
 * Deterministic tests for Odi agent strategy alignment (Mason's L1–L6 strategy)
 * and Looper Review P2 fixes (#2 11-locale briefs/digest, #3 mutation locale
 * preservation, #4 /use attachment passthrough).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { AuthContext } from '../src/contracts/auth.ts';
import type {
  ManagedSessionDetail,
  ManagedSessionSummary,
  PersonalAgentStateSnapshot,
} from '../shared/personal-agent.ts';
import { normalizeChannelConfig } from '../shared/channels.ts';
import {
  BUSINESS_INSTRUCTIONS_BODY,
  buildBusinessInstructions,
} from '../shared/super-agent-business-instructions.ts';
import {
  buildOdiContextBlock,
  buildOdiSystemInstructions,
} from '../src/personal-agent/brain.ts';
import { generateProactiveBriefs } from '../src/personal-agent/briefs.ts';
import { buildMemoryDigest } from '../src/personal-agent/memory-digest.ts';
import { extractMemoriesFromMessage } from '../src/personal-agent/memory-extractor.ts';
import { createHttpLlmBrainPort } from '../src/personal-agent/llm-client.ts';
import { createMemoryPersonalAgentStore } from '../src/personal-agent/memory-store.ts';
import { createPersonalAgentRoutes } from '../src/personal-agent/routes.ts';
import { createPersonalAgentRuntime } from '../src/personal-agent/runtime.ts';
import type {
  ChannelUploadedAttachment,
  PersonalAgentBrainPort,
  PersonalAgentOwner,
  PersonalAgentSessionsPort,
} from '../src/personal-agent/types.ts';

const OWNER: PersonalAgentOwner = { workspaceId: 'ws-strategy', ownerId: 'user-strategy' };

function createFakeSessions() {
  const details = new Map<string, ManagedSessionDetail>([
    ['chat-game-1', {
      chatId: 'chat-game-1',
      title: 'Neon City Runner',
      state: 'idle',
      updatedAt: '2026-12-10T10:00:00.000Z',
      messageCount: 3,
      artifactCount: 1,
      pendingApprovalCount: 0,
      latestProjectKind: 'game',
      latestProjectId: 'proj-game-1',
      previewText: 'First playable build ready.',
      digest: 'Latest build has parallax buildings and double jump.',
      artifacts: [{
        id: 'art-game-1',
        kind: 'game-project',
        title: 'Neon City Runner',
        projectId: 'proj-game-1',
      }],
      approvals: [],
    }],
  ]);

  const sendCalls: Array<{
    chatId: string;
    text: string;
    attachments?: ChannelUploadedAttachment[];
    hiddenInstructions?: string;
  }> = [];

  const startAsyncCalls: Array<{
    chatId?: string;
    title: string;
    text: string;
    attachments?: ChannelUploadedAttachment[];
    paidGenerationPolicy?: string;
  }> = [];

  const pendingSettlers: Array<() => Promise<void>> = [];

  const port: PersonalAgentSessionsPort = {
    async listSessions() {
      return [...details.values()].map<ManagedSessionSummary>((d) => ({
        chatId: d.chatId,
        title: d.title,
        state: d.state,
        updatedAt: d.updatedAt,
        messageCount: d.messageCount,
        artifactCount: d.artifactCount,
        pendingApprovalCount: d.pendingApprovalCount,
        latestProjectKind: d.latestProjectKind,
        latestProjectId: d.latestProjectId,
        previewText: d.previewText,
      }));
    },
    async inspectSession(_owner, chatId) {
      return details.get(chatId) ?? null;
    },
    async searchSessions(_owner, query) {
      const q = query.trim().toLowerCase();
      return (await this.listSessions(OWNER)).filter((s) =>
        s.title.toLowerCase().includes(q) || (s.previewText ?? '').toLowerCase().includes(q),
      );
    },
    async createAndRunSession(_owner, input) {
      const chatId = `chat-sync-${details.size + 1}`;
      details.set(chatId, {
        chatId,
        title: input.title,
        state: 'idle',
        updatedAt: new Date().toISOString(),
        messageCount: 2,
        artifactCount: 0,
        pendingApprovalCount: 0,
        previewText: input.text,
        digest: `Completed: ${input.text}`,
        artifacts: [],
        approvals: [],
      });
      return {
        chatId,
        state: 'idle',
        assistantText: `Finished: ${input.text}`,
        artifacts: [],
        approvals: [],
      };
    },
    async startAsyncSession(_owner, input, onSettled) {
      const chatId = input.chatId ?? `chat-async-${startAsyncCalls.length + 1}`;
      startAsyncCalls.push({
        chatId,
        title: input.title,
        text: input.text,
        attachments: input.attachments,
        paidGenerationPolicy: input.paidGenerationPolicy,
      });
      const existing = details.get(chatId);
      details.set(chatId, {
        ...(existing ?? {
          chatId,
          title: input.title,
          messageCount: 1,
          artifactCount: 0,
          pendingApprovalCount: 0,
          digest: '',
          artifacts: [],
          approvals: [],
        }),
        state: 'running',
        updatedAt: new Date().toISOString(),
        previewText: input.text,
      });
      pendingSettlers.push(async () => {
        const d = details.get(chatId)!;
        d.state = 'idle';
        d.artifactCount = 1;
        await onSettled({
          chatId,
          state: 'idle',
          assistantText: `Rendered asset for: ${input.text}`,
          artifacts: [{
            id: `art-${chatId}`,
            kind: 'asset-image',
            title: 'Result Poster',
            assetId: 'asset-str-1',
            versionId: 'ver-str-1',
            mimeType: 'image/png',
          }],
          approvals: [],
        });
      });
      return { chatId, state: 'running' };
    },
    async sendToSession(_owner, input) {
      sendCalls.push({
        chatId: input.chatId,
        text: input.text,
        attachments: input.attachments,
        hiddenInstructions: input.hiddenInstructions,
      });
      return {
        chatId: input.chatId,
        state: 'idle',
        assistantText: `Continued ${input.chatId}: ${input.text}`,
        artifacts: [{
          id: 'art-use-1',
          kind: 'asset-image',
          title: 'Updated Frame',
          assetId: 'asset-use-1',
          versionId: 'ver-use-1',
          mimeType: 'image/png',
        }],
        approvals: [],
      };
    },
    async stopSession() {},
    async answerSessionApproval(_owner, chatId, approvalId, accepted) {
      return {
        chatId,
        state: 'idle',
        assistantText: `Approval ${approvalId} -> ${accepted ? 'approved' : 'rejected'}`,
        artifacts: [],
        approvals: [],
      };
    },
    async renameSession(_owner, chatId, title) {
      const d = details.get(chatId);
      if (!d) return false;
      d.title = title;
      return true;
    },
  };

  return { port, details, sendCalls, startAsyncCalls, pendingSettlers };
}

test('L1: shared business instructions module exports canonical non-empty contract', () => {
  assert.ok(BUSINESS_INSTRUCTIONS_BODY.length > 50);
  const full = buildBusinessInstructions();
  assert.ok(full.includes('<business_instructions>'));
  assert.ok(full.includes(BUSINESS_INSTRUCTIONS_BODY.slice(0, 40)));
});

test('L2: createHttpLlmBrainPort passes preferredModel through across OpenAI, Anthropic, and Google', async () => {
  const seenOpenAi: any[] = [];
  const openAiPort = createHttpLlmBrainPort(
    () => ({
      provider: 'openai',
      protocol: 'openai',
      baseUrl: 'https://llm.example.com/v1',
      apiKey: 'k-openai',
      model: 'gpt-default',
    }),
    (async (_url, init) => {
      seenOpenAi.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'ok-openai' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch,
  );
  const rOpenAi = await openAiPort.runTurn({
    owner: OWNER,
    instructions: 'You are Odi.',
    contextBlock: 'ctx',
    history: [],
    userText: 'hi',
    preferredModel: 'gpt-5-mini-override',
    tools: [],
    async executeTool() { return { ok: true, output: {} }; },
  });
  assert.equal(rOpenAi?.model, 'gpt-5-mini-override');
  assert.equal(seenOpenAi[0]?.model, 'gpt-5-mini-override');

  const seenAnthropic: any[] = [];
  const anthropicPort = createHttpLlmBrainPort(
    () => ({
      provider: 'anthropic',
      protocol: 'anthropic',
      baseUrl: 'https://anthropic.example.com/v1',
      apiKey: 'k-anth',
      model: 'claude-default',
    }),
    (async (_url, init) => {
      seenAnthropic.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(JSON.stringify({
        content: [{ type: 'text', text: 'ok-anthropic' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch,
  );
  const rAnthropic = await anthropicPort.runTurn({
    owner: OWNER,
    instructions: 'You are Odi.',
    contextBlock: 'ctx',
    history: [],
    userText: 'hi',
    preferredModel: 'claude-opus-override',
    tools: [],
    async executeTool() { return { ok: true, output: {} }; },
  });
  assert.equal(rAnthropic?.model, 'claude-opus-override');
  assert.equal(seenAnthropic[0]?.model, 'claude-opus-override');

  const seenGoogleUrls: string[] = [];
  const googlePort = createHttpLlmBrainPort(
    () => ({
      provider: 'google',
      protocol: 'google',
      baseUrl: 'https://gemini.example.com/v1beta',
      apiKey: 'k-gem',
      model: 'gemini-default',
    }),
    (async (url) => {
      seenGoogleUrls.push(String(url));
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'ok-google' }] } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch,
  );
  const rGoogle = await googlePort.runTurn({
    owner: OWNER,
    instructions: 'You are Odi.',
    contextBlock: 'ctx',
    history: [],
    userText: 'hi',
    preferredModel: 'gemini-2.5-pro-override',
    tools: [],
    async executeTool() { return { ok: true, output: {} }; },
  });
  assert.equal(rGoogle?.model, 'gemini-2.5-pro-override');
  assert.ok(seenGoogleUrls[0]?.includes('/models/gemini-2.5-pro-override:generateContent'));
});

test('L3: no-LLM fallback handles brainstorming, clarification, active-session follow-up, localized zh briefs/digest, clean system prompt, and channel auto policy', async () => {
  const store = createMemoryPersonalAgentStore();
  const fake = createFakeSessions();
  const runtime = createPersonalAgentRuntime({
    store,
    sessions: fake.port,
    publicOrigin: 'https://studio.example.com',
  });

  // 1. Brainstorming request does not spawn a worker
  const brainstorm = await runtime.handleTurn(OWNER, { text: '先聊聊灵感，不用动手，给我三个治愈系海报方向' });
  assert.equal(fake.startAsyncCalls.length, 0);
  assert.ok(brainstorm.assistantMessage.text.includes('方向') || brainstorm.assistantMessage.text.includes('先不动手'));

  // 2. Underspecified creation request asks clarifying questions before spawning,
  //    then dispatches cleanly on reply without overriding workspace paidGenerationPolicy
  const clarify = await runtime.handleTurn(OWNER, { text: '帮我做一个游戏' });
  assert.equal(fake.startAsyncCalls.length, 0);
  assert.ok(clarify.assistantMessage.text.includes('1.'));

  const clarified = await runtime.handleTurn(OWNER, { text: '按默认街机闯关，横屏像素风' });
  assert.equal(fake.startAsyncCalls.length, 1);
  assert.equal(fake.startAsyncCalls[0]?.paidGenerationPolicy, undefined);
  assert.ok(clarified.assistantMessage.activeWorkerChatId);

  // 3. Active-session follow-up without "继续" prefix routes to the focused session
  await store.updateProfile(OWNER, { activeWorkerChatId: 'chat-game-1' });
  const followUp = await runtime.handleTurn(OWNER, { text: '把刚才的关卡改暗一点，加上雨天效果' });
  assert.equal(followUp.assistantMessage.activeWorkerChatId, 'chat-game-1');
  assert.ok(
    fake.startAsyncCalls.some((c) => c.chatId === 'chat-game-1')
    || fake.sendCalls.some((c) => c.chatId === 'chat-game-1'),
  );

  // 4. Localized zh-CN briefs & digest
  const profile = await store.getProfile(OWNER);
  await store.upsertMemory(OWNER, { scope: 'user_profile', key: 'style', content: '赛博霓虹风格' });
  const sessionsList = await fake.port.listSessions(OWNER);
  const digestZh = buildMemoryDigest(await store.listMemories(OWNER), sessionsList, profile, { locale: 'zh-CN' });
  assert.ok(digestZh.includes('偏好'));
  const briefsZh = generateProactiveBriefs({
    memories: await store.listMemories(OWNER),
    sessions: sessionsList,
    schedules: [],
    dismissedIds: [],
    feedbackMap: {},
    locale: 'zh-CN',
  });
  assert.ok(briefsZh.length > 0);
  assert.ok(/[\u4e00-\u9fff]/.test(briefsZh[0]!.title));

  // 5. System prompt uses clean OpenDesign identity without competitor phrasing
  const prompt = buildOdiSystemInstructions(profile, {
    allowWebDeploy: true,
    paidGenerationPolicy: 'auto',
    publicOrigin: 'https://studio.example.com',
  });
  assert.ok(prompt.includes('OpenDesign'));
  assert.ok(!/OpenClaw|Cursor|Claude Code/i.test(prompt));

  // 6. Channel config defaults paidGenerationPolicy to auto
  const norm = normalizeChannelConfig({});
  assert.equal(norm.paidGenerationPolicy, 'auto');
});

test('L4: owner DM attachment flows through channelPort into startAsyncSession and delivers artifacts without blocking /sessions', async () => {
  const store = createMemoryPersonalAgentStore();
  const fake = createFakeSessions();
  const brain: PersonalAgentBrainPort = {
    async runTurn(req) {
      const dispatched = await req.executeTool('sessions_dispatch', {
        mode: 'new',
        title: 'Styled Ref Poster',
        prompt: 'Turn this reference photo into an editorial poster',
      });
      assert.equal(dispatched.ok, true);
      return { text: '已收到你的参考图并在后台开始制作！', provider: 'mock' };
    },
  };
  const runtime = createPersonalAgentRuntime({
    store,
    sessions: fake.port,
    publicOrigin: 'https://studio.example.com',
    brain,
  });

  const attachment: ChannelUploadedAttachment = {
    id: 'att-ref-1',
    kind: 'image',
    title: 'cat-ref.png',
    mimeType: 'image/png',
    sizeBytes: 1024,
    assetId: 'asset-ref-1',
    versionId: 'ver-ref-1',
  };

  const pushed: Array<{ text: string; artifacts?: unknown[]; links: Array<{ url: string }> }> = [];
  const turn = await runtime.channelPort.handleChannelTurn(OWNER, {
    channelId: 'ch-feishu-dm',
    channelName: 'Feishu DM',
    platform: 'feishu',
    senderId: 'owner-1',
    text: '把这张图做成霓虹海报',
    attachments: [attachment],
    paidGenerationPolicy: 'auto',
    allowWebDeploy: true,
    requireDeployApproval: false,
    waitForResult: false,
    async onAsyncResult(res) {
      pushed.push(res);
    },
  });

  assert.equal(turn.dispatchedBackground, true);
  assert.equal(fake.startAsyncCalls.length, 1);
  assert.equal(fake.startAsyncCalls[0]!.attachments?.length, 1);
  assert.equal(fake.startAsyncCalls[0]!.attachments?.[0]?.title, 'cat-ref.png');

  // Parallel /sessions works immediately while background session is still running
  const sessionsTurn = await runtime.handleTurn(OWNER, { text: '/sessions' });
  assert.ok(sessionsTurn.assistantMessage.toolCalls?.some((c) => c.name === 'sessions_list'));
  assert.equal(pushed.length, 0);

  // Settling async worker pushes result & artifact download link back to channel
  await fake.pendingSettlers[0]!();
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0]!.artifacts?.length, 1);
  assert.ok(pushed[0]!.links.some((l) => l.url.includes('asset-str-1') && l.url.includes('ver-str-1')));
});

test('L5: auto-memory filters single-turn modifiers, separates preference keys, and brain surfaces attachments once', async () => {
  // Single-turn "尽量..." modifier must NOT be stored as long-term memory
  const transient = extractMemoriesFromMessage('这次尽量做成赛博朋克风格，画一张猫');
  assert.equal(transient.length, 0);

  // Explicit durable preferences split cleanly between style_preference and communication_preference
  const durableStyle = extractMemoriesFromMessage('以后我喜欢复古胶片和暖橙色调');
  assert.ok(durableStyle.some((c) => c.key === 'style_preference'));

  const durableComm = extractMemoriesFromMessage('以后请用简洁中文回复我');
  assert.ok(durableComm.some((c) => c.key === 'communication_preference'));

  const durableFocus = extractMemoriesFromMessage('这周重点是做一个太空探索小游戏');
  assert.ok(durableFocus.some((c) => c.key === 'current_focus'));

  // Context block surfaces attached file metadata once
  const store = createMemoryPersonalAgentStore();
  const profile = await store.getProfile(OWNER);
  const ctx = buildOdiContextBlock({
    source: { kind: 'web' },
    profile,
    memories: [],
    sessions: [],
    schedules: [],
    autoSavedMemories: [],
    attachments: [{
      id: 'att-once',
      kind: 'image',
      title: 'moodboard.png',
      mimeType: 'image/png',
      sizeBytes: 2048,
      assetId: 'asset-mb-1',
    }],
  });
  const occurrences = ctx.split('moodboard.png').length - 1;
  assert.equal(occurrences, 1);
});

test('L6: Prompt Cache keeps static system + history prefix stable while placing dynamic <odi_context> in turn suffix across all 3 protocols', async () => {
  const history = [
    { role: 'user' as const, text: 'Let us design a summer tea poster.' },
    { role: 'assistant' as const, text: 'Sure! What vibe are you aiming for?' },
  ];
  const staticInstructions = 'You are Odi, static system prompt.';

  // OpenAI protocol
  const openAiBodies: any[] = [];
  const openAi = createHttpLlmBrainPort(
    () => ({
      provider: 'openai',
      protocol: 'openai',
      baseUrl: 'https://llm.example.com/v1',
      apiKey: 'k-1',
      model: 'gpt-4.1-mini',
    }),
    (async (_u, init) => {
      openAiBodies.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'ok' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch,
  );
  await openAi.runTurn({
    owner: OWNER,
    instructions: staticInstructions,
    contextBlock: 'DYNAMIC_CTX_1',
    history,
    userText: 'Go pastel',
    tools: [],
    async executeTool() { return { ok: true, output: {} }; },
  });
  await openAi.runTurn({
    owner: OWNER,
    instructions: staticInstructions,
    contextBlock: 'DYNAMIC_CTX_2',
    history,
    userText: 'Add mint leaves',
    tools: [],
    async executeTool() { return { ok: true, output: {} }; },
  });
  assert.equal(openAiBodies[0].messages[0].content, staticInstructions);
  assert.equal(openAiBodies[1].messages[0].content, staticInstructions);
  assert.deepEqual(openAiBodies[0].messages.slice(0, 3), openAiBodies[1].messages.slice(0, 3));
  assert.ok(openAiBodies[0].messages[3].content.includes('<odi_context>\nDYNAMIC_CTX_1\n</odi_context>'));
  assert.ok(openAiBodies[1].messages[3].content.includes('<odi_context>\nDYNAMIC_CTX_2\n</odi_context>'));

  // Anthropic protocol (includes ephemeral cache_control on system)
  const anthBodies: any[] = [];
  const anthropic = createHttpLlmBrainPort(
    () => ({
      provider: 'anthropic',
      protocol: 'anthropic',
      baseUrl: 'https://anth.example.com/v1',
      apiKey: 'k-2',
      model: 'claude-sonnet-4-20250514',
    }),
    (async (_u, init) => {
      anthBodies.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(JSON.stringify({
        content: [{ type: 'text', text: 'ok' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch,
  );
  await anthropic.runTurn({
    owner: OWNER,
    instructions: staticInstructions,
    contextBlock: 'ANTH_CTX_1',
    history,
    userText: 'Go pastel',
    tools: [],
    async executeTool() { return { ok: true, output: {} }; },
  });
  assert.equal(anthBodies[0].system, staticInstructions);
  assert.equal(anthBodies[0].messages[0].content, history[0]!.text);
  assert.equal(anthBodies[0].messages[1].content, history[1]!.text);
  assert.ok(anthBodies[0].messages[2].content.includes('<odi_context>\nANTH_CTX_1\n</odi_context>'));

  // Google Gemini protocol
  const googleBodies: any[] = [];
  const google = createHttpLlmBrainPort(
    () => ({
      provider: 'google',
      protocol: 'google',
      baseUrl: 'https://gem.example.com/v1beta',
      apiKey: 'k-3',
      model: 'gemini-2.5-flash',
    }),
    (async (_u, init) => {
      googleBodies.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'ok' }] } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch,
  );
  await google.runTurn({
    owner: OWNER,
    instructions: staticInstructions,
    contextBlock: 'GEM_CTX_1',
    history,
    userText: 'Go pastel',
    tools: [],
    async executeTool() { return { ok: true, output: {} }; },
  });
  assert.equal(googleBodies[0].systemInstruction.parts[0].text, staticInstructions);
  assert.ok(googleBodies[0].contents[2].parts[0].text.includes('<odi_context>\nGEM_CTX_1\n</odi_context>'));
});

test('Looper P2 #2: buildMemoryDigest and all 5 generateProactiveBriefs kinds localize across all 11 supported locales', async () => {
  const store = createMemoryPersonalAgentStore();
  const profile = await store.getProfile(OWNER);
  const mem = await store.upsertMemory(OWNER, {
    scope: 'user_profile',
    key: 'preferred_style',
    content: 'Warm watercolor',
  });
  const memories = [mem];
  const sessions: ManagedSessionSummary[] = [
    {
      chatId: 's-approval',
      title: 'Approval Project',
      state: 'waiting',
      updatedAt: '2026-12-10T10:00:00.000Z',
      messageCount: 2,
      artifactCount: 0,
      pendingApprovalCount: 1,
      previewText: 'Needs approval',
    },
    {
      chatId: 's-ready',
      title: 'Ready Project',
      state: 'idle',
      updatedAt: '2026-12-10T09:00:00.000Z',
      messageCount: 4,
      artifactCount: 2,
      pendingApprovalCount: 0,
      latestProjectKind: 'game',
      latestProjectId: 'proj-ready-1',
      previewText: 'Artifacts ready',
    },
    {
      chatId: 's-draft',
      title: 'Draft Project',
      state: 'idle',
      updatedAt: '2026-12-09T09:00:00.000Z',
      messageCount: 1,
      artifactCount: 0,
      pendingApprovalCount: 0,
      previewText: 'Draft concept',
    },
  ];

  const locales = ['en', 'zh', 'ja', 'ko', 'de', 'fr', 'ru', 'es', 'pt', 'it', 'tr'] as const;
  const enDigest = buildMemoryDigest(memories, sessions, profile, { locale: 'en' });
  const enBriefs = generateProactiveBriefs({
    memories,
    sessions,
    schedules: [],
    dismissedIds: [],
    feedbackMap: {},
    locale: 'en',
  });
  assert.equal(enBriefs.length, 5);

  for (const loc of locales) {
    const digest = buildMemoryDigest(memories, sessions, profile, { locale: loc });
    assert.ok(digest.length > 0, `empty digest for ${loc}`);

    const briefs = generateProactiveBriefs({
      memories,
      sessions,
      schedules: [],
      dismissedIds: [],
      feedbackMap: {},
      locale: loc,
    });
    const approval = briefs.find((b) => b.kind === 'approval');
    const publish = briefs.find((b) => b.kind === 'publish_ready');
    const draft = briefs.find((b) => b.kind === 'draft_followup');
    const spark = briefs.find((b) => b.id === 'brief-spark-default');
    const schedule = briefs.find((b) => b.id === 'brief-schedule-intro');

    assert.ok(approval, `missing approval brief for ${loc}`);
    assert.ok(publish, `missing publish_ready brief for ${loc}`);
    assert.ok(draft, `missing draft_followup brief for ${loc}`);
    assert.ok(spark, `missing creative_spark brief for ${loc}`);
    assert.ok(schedule, `missing schedule intro brief for ${loc}`);

    if (loc !== 'en') {
      assert.notEqual(digest, enDigest, `digest did not localize for ${loc}`);
      const enApproval = enBriefs.find((b) => b.kind === 'approval')!;
      const enPublish = enBriefs.find((b) => b.kind === 'publish_ready')!;
      const enDraft = enBriefs.find((b) => b.kind === 'draft_followup')!;
      const enSpark = enBriefs.find((b) => b.id === 'brief-spark-default')!;
      const enSched = enBriefs.find((b) => b.id === 'brief-schedule-intro')!;

      assert.notEqual(approval!.badge, enApproval.badge, `approval badge not localized for ${loc}`);
      assert.notEqual(approval!.actionLabel, enApproval.actionLabel, `approval actionLabel not localized for ${loc}`);
      assert.notEqual(publish!.badge, enPublish.badge, `publish badge not localized for ${loc}`);
      assert.notEqual(publish!.actionLabel, enPublish.actionLabel, `publish actionLabel not localized for ${loc}`);
      assert.notEqual(draft!.badge, enDraft.badge, `draft badge not localized for ${loc}`);
      assert.notEqual(spark!.title, enSpark.title, `spark title not localized for ${loc}`);
      assert.notEqual(spark!.badge, enSpark.badge, `spark badge not localized for ${loc}`);
      assert.notEqual(schedule!.title, enSched.title, `schedule title not localized for ${loc}`);
      assert.notEqual(schedule!.actionLabel, enSched.actionLabel, `schedule actionLabel not localized for ${loc}`);
    }
  }
});

test('Looper P2 #3: state-rebuilding HTTP mutations (profile, memory, schedule, session-action, feedback) preserve request locale', async () => {
  const store = createMemoryPersonalAgentStore();
  const fake = createFakeSessions();
  const runtime = createPersonalAgentRuntime({
    store,
    sessions: fake.port,
    publicOrigin: 'https://studio.example.com',
  });

  const app = createPersonalAgentRoutes({
    runtime,
    auth: async (c, next) => {
      const auth: AuthContext = {
        workspaceId: OWNER.workspaceId,
        userId: OWNER.ownerId,
        role: 'owner',
        scopes: ['projects:read', 'projects:write'],
        authMode: 'dev',
        authMethod: 'dev_bypass',
        entry: 'web',
        effectiveWriteAccess: 'writable',
      };
      c.set('auth', auth);
      await next();
    },
  });

  const sessionsList = await fake.port.listSessions(OWNER);
  const expectedJaProfileDigest = buildMemoryDigest([], sessionsList, { name: 'Odi-JA' }, { locale: 'ja' });

  // 1. PATCH /profile with locale=ja
  const profRes = await app.request('/profile?locale=ja', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Odi-JA' }),
  });
  assert.equal(profRes.status, 200);
  const profState = await profRes.json() as PersonalAgentStateSnapshot;
  assert.equal(profState.memoryDigest, expectedJaProfileDigest);

  // 2. PUT /memories with body locale='de'
  const memRes = await app.request('/memories', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope: 'user_profile', key: 'style', content: 'Bauhaus', locale: 'de' }),
  });
  assert.equal(memRes.status, 200);
  const memState = await memRes.json() as PersonalAgentStateSnapshot;
  const expectedDeDigest = buildMemoryDigest(memState.memories, sessionsList, { name: 'Odi-JA' }, { locale: 'de' });
  assert.equal(memState.memoryDigest, expectedDeDigest);

  // 3. POST /schedules with locale=de
  const schedRes = await app.request('/schedules?locale=de', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Morgenimpuls', prompt: 'Idee vorschlagen', kind: 'briefing', cadence: 'daily' }),
  });
  assert.equal(schedRes.status, 201);
  const schedState = await schedRes.json() as PersonalAgentStateSnapshot;
  assert.equal(schedState.memoryDigest, expectedDeDigest);

  // 4. POST /sessions/:chatId/action with locale=de
  const sessRes = await app.request('/sessions/chat-game-1/action?locale=de', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'focus' }),
  });
  assert.equal(sessRes.status, 200);
  const sessState = await sessRes.json() as PersonalAgentStateSnapshot;
  assert.equal(sessState.memoryDigest, expectedDeDigest);

  // 5. POST /briefs/:id/feedback with body locale='de'
  const briefId = sessState.briefs[0]?.id ?? 'brief-missing';
  const fbRes = await app.request(`/briefs/${encodeURIComponent(briefId)}/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ feedback: 'dismiss', locale: 'de' }),
  });
  assert.equal(fbRes.status, 200);
  const fbState = await fbRes.json() as PersonalAgentStateSnapshot;
  assert.equal(fbState.memoryDigest, expectedDeDigest);
});

test('Looper P2 #4: /use continuation branch forwards attachments and persona to toolSessionsSend and preserves artifacts', async () => {
  const store = createMemoryPersonalAgentStore();
  await store.updateProfile(OWNER, { persona: 'Direct editorial art director.' });
  const fake = createFakeSessions();
  const runtime = createPersonalAgentRuntime({
    store,
    sessions: fake.port,
    publicOrigin: 'https://studio.example.com',
  });

  const att: ChannelUploadedAttachment = {
    id: 'att-use-99',
    kind: 'image',
    title: 'palette-ref.png',
    mimeType: 'image/png',
    sizeBytes: 512,
    assetId: 'asset-palette-99',
  };

  const turn = await runtime.handleTurn(
    OWNER,
    { text: '/use #1 Match this sunset palette' },
    { kind: 'web' },
    { attachments: [att] },
  );

  assert.equal(turn.command, 'use');
  assert.equal(fake.sendCalls.length, 1);
  assert.equal(fake.sendCalls[0]!.chatId, 'chat-game-1');
  assert.equal(fake.sendCalls[0]!.text, 'Match this sunset palette');
  assert.ok(fake.sendCalls[0]!.hiddenInstructions?.includes('Direct editorial art director.'));
  assert.equal(fake.sendCalls[0]!.attachments?.length, 1);
  assert.equal(fake.sendCalls[0]!.attachments?.[0]?.title, 'palette-ref.png');
  assert.ok(turn.assistantMessage.artifacts && turn.assistantMessage.artifacts.length === 1);
  assert.equal(turn.assistantMessage.artifacts?.[0]?.assetId, 'asset-use-1');
});
