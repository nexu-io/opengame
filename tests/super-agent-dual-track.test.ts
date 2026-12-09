import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLAUDE_SUPER_AGENT_INSTRUCTIONS,
  SUPER_AGENT_INSTRUCTIONS,
  SuperAgentConversations,
} from '../gateway/super-agent.ts';
import {
  extractSuperAgentChoiceCardFromText,
  hasReferenceUrl,
  hasStreamingChoiceCardFence,
  isClearClassicGenrePrompt,
  resolveSuperAgentTurnTrack,
  sanitizeSuperAgentChoiceCard,
  stripStreamingChoiceCardFence,
} from '../shared/super-agent.ts';
import { Phase1Service } from '../phase1.ts';
import { fixture } from './fixtures.ts';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));

test('dual-track resolver locks eval/failFast/template/remix/follow-up/handoff/URL/classic genres to direct', () => {
  const blankGameBase = {
    requestedTrack: 'creative-align' as const,
    requestedSupportsChoiceCard: true,
    isFollowUpTurn: false,
    hasExternalHandoff: false,
    isTemplateOrRemix: false,
    hasAttachments: false,
    hasExistingArtifacts: false,
    isCoding: false,
    resolvedIntent: 'game',
    mode: 'game',
    promptText: 'Build an atmospheric subterranean mech roguelike adventure',
  };

  // Interactive Studio blank 0->1 Game and Design qualify for creative-align.
  assert.deepEqual(resolveSuperAgentTurnTrack(blankGameBase), {
    interactionTrack: 'creative-align',
    supportsChoiceCard: true,
  });
  assert.deepEqual(resolveSuperAgentTurnTrack({
    ...blankGameBase,
    resolvedIntent: 'design',
    mode: 'design',
    promptText: 'Design a personal portfolio website for an indie filmmaker',
  }), {
    interactionTrack: 'creative-align',
    supportsChoiceCard: true,
  });

  // failFastOnApproval ALWAYS locks to direct even if creative-align + supportsChoiceCard were requested.
  assert.equal(resolveSuperAgentTurnTrack({ ...blankGameBase, failFastOnApproval: true }).interactionTrack, 'direct');
  assert.equal(resolveSuperAgentTurnTrack({ ...blankGameBase, failFastOnApproval: true }).supportsChoiceCard, false);

  // Non-interactive / eval callers without supportsChoiceCard: true lock to direct.
  assert.equal(resolveSuperAgentTurnTrack({ ...blankGameBase, requestedSupportsChoiceCard: false }).interactionTrack, 'direct');
  assert.equal(resolveSuperAgentTurnTrack({ ...blankGameBase, requestedSupportsChoiceCard: undefined }).interactionTrack, 'direct');

  // Template, remix, existing artifact, attachments, follow-up, external handoff, URLs, coding, media all lock direct.
  assert.equal(resolveSuperAgentTurnTrack({ ...blankGameBase, isTemplateOrRemix: true }).interactionTrack, 'direct');
  assert.equal(resolveSuperAgentTurnTrack({ ...blankGameBase, hasExistingArtifacts: true }).interactionTrack, 'direct');
  assert.equal(resolveSuperAgentTurnTrack({ ...blankGameBase, hasAttachments: true }).interactionTrack, 'direct');
  assert.equal(resolveSuperAgentTurnTrack({ ...blankGameBase, isFollowUpTurn: true }).interactionTrack, 'direct');
  assert.equal(resolveSuperAgentTurnTrack({ ...blankGameBase, hasExternalHandoff: true }).interactionTrack, 'direct');
  assert.equal(resolveSuperAgentTurnTrack({ ...blankGameBase, promptText: 'Make a game like https://example.com/demo' }).interactionTrack, 'direct');
  assert.equal(resolveSuperAgentTurnTrack({ ...blankGameBase, isCoding: true, mode: 'coding' }).interactionTrack, 'direct');
  assert.equal(resolveSuperAgentTurnTrack({ ...blankGameBase, mode: 'audio', resolvedIntent: 'audio' }).interactionTrack, 'direct');
  assert.deepEqual(resolveSuperAgentTurnTrack({ ...blankGameBase, mode: 'motion', resolvedIntent: 'video' }), {
    interactionTrack: 'creative-align',
    supportsChoiceCard: true,
  });

  // Clear classic genres lock direct (both EN and ZH), while open-ended genres remain creative-align.
  for (const classic of [
    'Build Tetris in HTML5 Canvas',
    'Make a Snake game',
    'Create 2048',
    'Build Minesweeper',
    '做一个俄罗斯方块小游戏',
    '帮我做一个贪吃蛇',
    '写一个扫雷游戏',
  ]) {
    assert.equal(isClearClassicGenrePrompt(classic), true, `Expected classic genre: ${classic}`);
    const resolved = resolveSuperAgentTurnTrack({ ...blankGameBase, promptText: classic });
    assert.equal(resolved.interactionTrack, 'direct');
    assert.equal(resolved.supportsChoiceCard, false);
  }
  assert.equal(isClearClassicGenrePrompt('Build a cozy cat cafe auto-chess game'), false);
  assert.equal(isClearClassicGenrePrompt('做一个太空猫猫经营冒险游戏'), false);
  assert.equal(hasReferenceUrl('Clone https://linear.app layout'), true);
});

test('choice card parsing strips fenced JSON, caps 3 groups, normalizes defaults, and enforces opt-in conceptArtOption', () => {
  const rawPayload = {
    id: 'align-game-1',
    title: 'Choose your game direction',
    subtitle: 'Defaults are ready — tweak or start immediately.',
    groups: [
      {
        id: 'loop',
        label: 'Core loop',
        selectionMode: 'single',
        options: [
          { id: 'wave', label: 'Arena waves', description: 'Short escalating waves' },
          { id: 'explore', label: 'Dungeon crawl' },
        ],
        defaultOptionIds: ['missing-id'],
      },
      {
        id: 'style',
        label: 'Visual style',
        selectionMode: 'multi',
        options: [
          { id: 'pixel', label: 'Pixel art' },
          { id: 'neon', label: 'Neon synth' },
          { id: 'ink', label: 'Ink wash' },
        ],
        defaultOptionIds: ['pixel', 'neon'],
      },
      {
        id: 'pace',
        label: 'Session pace',
        selectionMode: 'single',
        options: [
          { id: 'fast', label: 'Quick 2-min runs' },
          { id: 'deep', label: 'Longer progression' },
        ],
        defaultOptionIds: ['fast', 'deep'],
      },
      {
        id: 'overflow-group',
        label: 'Should be dropped (>3 groups)',
        selectionMode: 'single',
        options: [
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B' },
        ],
        defaultOptionIds: ['a'],
      },
    ],
    conceptArtOption: {
      enabled: true,
      // Even if the model tries to pre-check it, sanitizer MUST force defaultChecked: false.
      defaultChecked: true,
      label: 'Generate 1 concept art style anchor first',
    },
    defaultActionLabel: 'Start with defaults',
  };

  const assistantMarkdown = [
    'Before I build this, pick the direction you prefer:',
    '',
    '```opendesign-choice-card',
    JSON.stringify(rawPayload, null, 2),
    '```',
  ].join('\n');

  // When allowed + concept art available: extracts card, strips fence, caps at 3 groups, forces defaultChecked=false.
  const allowed = extractSuperAgentChoiceCardFromText(assistantMarkdown, {
    allowChoiceCard: true,
    allowConceptArt: true,
  });
  assert.equal(allowed.text, 'Before I build this, pick the direction you prefer:');
  assert.ok(allowed.choiceCard);
  assert.equal(allowed.choiceCard.groups.length, 3);
  assert.deepEqual(allowed.choiceCard.groups[0].defaultOptionIds, ['wave']);
  assert.deepEqual(allowed.choiceCard.groups[1].defaultOptionIds, ['pixel', 'neon']);
  assert.deepEqual(allowed.choiceCard.groups[2].defaultOptionIds, ['fast']);
  assert.deepEqual(allowed.choiceCard.conceptArtOption, {
    enabled: true,
    defaultChecked: false,
    label: 'Generate 1 concept art style anchor first',
  });

  // When concept art is forbidden or unavailable: omits conceptArtOption completely.
  const noConcept = extractSuperAgentChoiceCardFromText(assistantMarkdown, {
    allowChoiceCard: true,
    allowConceptArt: false,
  });
  assert.ok(noConcept.choiceCard);
  assert.equal(noConcept.choiceCard.conceptArtOption, undefined);

  // When Choice Card is disallowed (direct track): strips stray fence and attaches no card.
  const direct = extractSuperAgentChoiceCardFromText(assistantMarkdown, {
    allowChoiceCard: false,
    allowConceptArt: true,
  });
  assert.equal(direct.text, 'Before I build this, pick the direction you prefer:');
  assert.equal(direct.choiceCard, undefined);

  // Streaming fence helper hides partial opening fence prefixes and in-progress JSON
  // without breaking normal closed Markdown code blocks or inline code.
  for (const streamingSample of [
    'Picking a few quick options:\n\n`',
    'Picking a few quick options:\n\n``',
    'Picking a few quick options:\n\n```',
    'Picking a few quick options:\n\n```open',
    'Picking a few quick options:\n\n```opendesign-choice',
    'Picking a few quick options:\n\n```choice-',
    'Picking a few quick options:\n\n```opendesign-choice-card\n{"title":"Partial',
  ]) {
    assert.equal(stripStreamingChoiceCardFence(streamingSample), 'Picking a few quick options:');
  }
  const normalCodeBlock = 'Here is sample code:\n\n```js\nconst score = 1;\n```';
  assert.equal(stripStreamingChoiceCardFence(normalCodeBlock), normalCodeBlock);
  assert.equal(stripStreamingChoiceCardFence('Here is sample code:\n\n```js'), 'Here is sample code:\n\n```js');
  assert.equal(stripStreamingChoiceCardFence('Run `npm run check` now'), 'Run `npm run check` now');
  assert.equal(
    stripStreamingChoiceCardFence(`${normalCodeBlock}\n\n\`\`\`opendesign-choice`),
    normalCodeBlock,
  );

  // Truncated / unclosed choice-card fences are stripped cleanly during finalization.
  const truncatedJson = extractSuperAgentChoiceCardFromText(
    'Before I build:\n\n```opendesign-choice-card\n{"id":"c1","title":"Truncated","groups":[',
    { allowChoiceCard: true, allowConceptArt: true },
  );
  assert.equal(truncatedJson.text, 'Before I build:');
  assert.equal(truncatedJson.choiceCard, undefined);

  const truncatedTag = extractSuperAgentChoiceCardFromText(
    'Before I build:\n\n```opendesign-choice',
    { allowChoiceCard: true, allowConceptArt: true },
  );
  assert.equal(truncatedTag.text, 'Before I build:');
  assert.equal(truncatedTag.choiceCard, undefined);

  assert.deepEqual(
    extractSuperAgentChoiceCardFromText(normalCodeBlock, { allowChoiceCard: true, allowConceptArt: true }),
    { text: normalCodeBlock },
  );

  // Malformed JSON is stripped safely without throwing.
  const malformed = extractSuperAgentChoiceCardFromText(
    'Intro text\n\n```opendesign-choice-card\n{not valid json\n```',
    { allowChoiceCard: true, allowConceptArt: true },
  );
  assert.equal(malformed.text, 'Intro text');
  assert.equal(malformed.choiceCard, undefined);

  // Groups with < 2 options are rejected cleanly.
  assert.equal(
    sanitizeSuperAgentChoiceCard(
      { title: 'Invalid', groups: [{ id: 'g', label: 'One', options: [{ id: 'a', label: 'Only one' }] }] },
      { allowConceptArt: true },
    ),
    undefined,
  );

  // Duplicate option IDs and group IDs (including pre-existing suffix collisions and 60-char IDs) stay unique.
  const longId = 'x'.repeat(60);
  const deduped = sanitizeSuperAgentChoiceCard(
    {
      title: 'Dedup test',
      groups: [
        {
          id: 'g',
          label: 'Group 1',
          options: [
            { id: 'a', label: 'First A' },
            { id: 'a-3', label: 'Explicit A-3' },
            { id: 'a', label: 'Second A' },
            { id: longId, label: 'Long 1' },
            { id: longId, label: 'Long 2' },
          ],
        },
        {
          id: 'g-3',
          label: 'Group 2',
          options: [
            { id: 'b', label: 'B1' },
            { id: 'c', label: 'C1' },
          ],
        },
        {
          id: 'g',
          label: 'Group 3',
          options: [
            { id: 'd', label: 'D1' },
            { id: 'e', label: 'E1' },
          ],
        },
      ],
    },
    { allowConceptArt: false },
  );
  assert.ok(deduped);
  assert.deepEqual(deduped.groups.map(g => g.id), ['g', 'g-3', 'g-4']);
  const group1OptionIds = deduped.groups[0].options.map(o => o.id);
  assert.equal(new Set(group1OptionIds).size, group1OptionIds.length);
  assert.deepEqual(group1OptionIds.slice(0, 3), ['a', 'a-3', 'a-4']);
  assert.ok(group1OptionIds.every(id => id.length <= 60));
});

test('SuperAgentConversations runs stateless 2-turn Choice Card flow, enforces concept-art policy, and locks direct tracks', () => fixture(async store => {
  const capturedPrompts: string[] = [];
  const emittedCardBlock = [
    'Let us align the core direction before I start building:',
    '',
    '```opendesign-choice-card',
    JSON.stringify({
      id: 'align-cozy-cafe',
      title: 'Shape your cozy cat cafe game',
      groups: [
        {
          id: 'loop',
          label: 'Core loop',
          selectionMode: 'single',
          options: [
            { id: 'order-rush', label: 'Order rush', description: 'Fast coffee & pastry serving' },
            { id: 'idle-decor', label: 'Cozy decorating', description: 'Relaxed room expansion' },
          ],
          defaultOptionIds: ['order-rush'],
        },
      ],
      conceptArtOption: {
        enabled: true,
        defaultChecked: true,
        label: 'Generate 1 concept art anchor first',
      },
      defaultActionLabel: 'Start with defaults',
    }),
    '```',
  ].join('\n');

  let nextReply = emittedCardBlock;
  const runClaudeMock = async (opts: { prompt: string; onEvent: (ev: any) => Promise<void> }) => {
    capturedPrompts.push(opts.prompt);
    await opts.onEvent({ type: 'system', subtype: 'init', session_id: 'claude-session-dual-track' });
    await opts.onEvent({
      type: 'assistant',
      message: {
        id: `msg-${capturedPrompts.length}`,
        content: [{ type: 'text', text: nextReply }],
      },
    });
    await opts.onEvent({ type: 'result', subtype: 'success' });
  };

  const runtime = {
    origin: 'http://127.0.0.1:4173',
    phase1: () => new Phase1Service(store),
  };

  // 1) Interactive Studio blank 0->1 Game with image media available -> Turn 1 emits card cleanly (idle), Turn 2 resolves & locks direct.
  const manager = new SuperAgentConversations(store, {
    resolve: async () => '/usr/local/bin/claude',
    runClaude: runClaudeMock,
    isImageMediaAvailable: () => true,
  });

  const chat = await manager.create({
    engine: 'claude',
    intent: 'game',
    interactionTrack: 'creative-align',
    supportsChoiceCard: true,
  });
  await manager.start(chat.id, {
    requestId: 'req-turn-1',
    text: 'Make a cozy cat cafe management game',
    mode: 'game',
    contextTags: [
      { kind: 'mode', label: 'Game Studio', tone: 'game' },
      { kind: 'param', label: 'Portrait 9:16' },
    ],
    hiddenInstructions: 'Orientation preference: portrait 9:16',
    interactionTrack: 'creative-align',
    supportsChoiceCard: true,
  }, runtime);
  const afterTurn1 = await manager.waitForChat(chat.id);
  assert.equal(afterTurn1.state, 'idle');
  assert.equal(afterTurn1.interactionTrack, 'creative-align');
  assert.equal(afterTurn1.supportsChoiceCard, true);
  // Card-capable Turn 1 omits <clarification> from L4 so the Agent decides freely per L1.
  assert.doesNotMatch(capturedPrompts[0], /<clarification>/);
  assert.match(capturedPrompts[0], /<opendesign_turn_context><entry_mode>game<\/entry_mode>/);

  const turn1Assistant = afterTurn1.messages.find(m => m.role === 'assistant');
  assert.ok(turn1Assistant);
  assert.equal(turn1Assistant.text, 'Let us align the core direction before I start building:');
  assert.ok(turn1Assistant.choiceCard);
  assert.equal(turn1Assistant.choiceCard.id, 'align-cozy-cafe');
  // Concept art switch is retired from Choice Cards.
  assert.equal(turn1Assistant.choiceCard.conceptArtOption, undefined);
  assert.equal(turn1Assistant.choiceCard.submitted, undefined);

  // Turn 2 submits choiceCardResponse WITHOUT resending mode/contextTags/hiddenInstructions;
  // server-side fallback MUST preserve the originating Turn 1 Studio mode and directives and forbid further clarification in L4.
  nextReply = 'Starting build with your chosen direction.';
  await manager.start(chat.id, {
    requestId: 'req-turn-2',
    text: 'Proceed with these choices:\n- Core loop: Cozy decorating',
    interactionTrack: 'direct',
    supportsChoiceCard: false,
    choiceCardResponse: {
      cardId: 'align-cozy-cafe',
      selections: { loop: ['idle-decor'] },
      generateConceptArt: true,
      usedDefaults: false,
    },
  }, runtime);
  const afterTurn2 = await manager.waitForChat(chat.id);
  assert.equal(afterTurn2.state, 'idle');
  assert.equal(afterTurn2.interactionTrack, 'direct');
  assert.equal(afterTurn2.supportsChoiceCard, false);
  assert.match(capturedPrompts[1], /Mode\/Skill: game \| Selected parameters: Portrait 9:16/);
  assert.match(capturedPrompts[1], /Orientation preference: portrait 9:16/);
  assert.match(capturedPrompts[1], /<clarification>forbid<\/clarification>/);
  assert.doesNotMatch(capturedPrompts[1], /Turn 2 concept art style anchor opted in/);

  const persistedTurn2User = [...afterTurn2.messages].reverse().find(m => m.role === 'user');
  assert.equal(persistedTurn2User?.mode, 'game');
  assert.deepEqual(persistedTurn2User?.contextTags?.map(t => t.label), ['Game Studio', 'Portrait 9:16']);
  assert.equal(persistedTurn2User?.hiddenInstructions, 'Orientation preference: portrait 9:16');

  const persistedTurn1Assistant = afterTurn2.messages.find(m => m.id === turn1Assistant.id);
  assert.ok(persistedTurn1Assistant?.choiceCard?.submitted);
  assert.deepEqual(persistedTurn1Assistant.choiceCard.submitted.selections, { loop: ['idle-decor'] });
  assert.equal(persistedTurn1Assistant.choiceCard.submitted.generateConceptArt, false);
  assert.equal(persistedTurn1Assistant.choiceCard.submitted.usedDefaults, false);

  // 2) Non-card client on blank Turn 1 emits <clarification>no_card</clarification> and never attaches a Choice Card.
  nextReply = emittedCardBlock;
  const noCardChat = await manager.create({ engine: 'claude', intent: 'game' });
  await manager.start(noCardChat.id, {
    requestId: 'req-nocard-1',
    text: 'Make a cozy cat cafe management game',
    mode: 'game',
    supportsChoiceCard: false,
  }, runtime);
  const afterNoCard = await manager.waitForChat(noCardChat.id);
  const noCardAssistant = afterNoCard.messages.find(m => m.role === 'assistant');
  assert.ok(noCardAssistant);
  assert.equal(noCardAssistant.choiceCard, undefined);
  assert.match(capturedPrompts[2], /<clarification>no_card<\/clarification>/);

  // 3) failFastOnApproval: true (eval run) LOCKS direct, emits <clarification>forbid</clarification>, and NEVER attaches a choiceCard.
  const evalChat = await manager.create({ engine: 'claude', intent: 'game' });
  await manager.start(evalChat.id, {
    requestId: 'req-eval-1',
    text: 'Make a cozy cat cafe management game',
    mode: 'game',
    interactionTrack: 'creative-align',
    supportsChoiceCard: true,
    failFastOnApproval: true,
  }, runtime);
  const afterEval = await manager.waitForChat(evalChat.id);
  assert.equal(afterEval.interactionTrack, 'direct');
  assert.equal(afterEval.supportsChoiceCard, false);
  assert.match(capturedPrompts[3], /<clarification>forbid<\/clarification>/);
  const evalAssistant = afterEval.messages.find(m => m.role === 'assistant');
  assert.ok(evalAssistant);
  assert.equal(evalAssistant.choiceCard, undefined);
  assert.doesNotMatch(evalAssistant.text, /opendesign-choice-card/);

  // 4) Clear classic genre ("Build Tetris") LOCKS direct and emits <clarification>forbid</clarification>.
  const tetrisChat = await manager.create({ engine: 'claude', intent: 'game' });
  await manager.start(tetrisChat.id, {
    requestId: 'req-tetris-1',
    text: 'Build Tetris',
    mode: 'game',
    interactionTrack: 'creative-align',
    supportsChoiceCard: true,
  }, runtime);
  const afterTetris = await manager.waitForChat(tetrisChat.id);
  assert.equal(afterTetris.interactionTrack, 'direct');
  assert.equal(afterTetris.supportsChoiceCard, false);
  assert.match(capturedPrompts[4], /<clarification>forbid<\/clarification>/);
  assert.equal(afterTetris.messages.find(m => m.role === 'assistant')?.choiceCard, undefined);

  // 5) Blank zero-cue super-agent entry with card-capable client allows Choice Card without emitting <clarification>.
  const zeroCueChat = await manager.create({ engine: 'claude' });
  await manager.start(zeroCueChat.id, {
    requestId: 'req-zerocue-1',
    text: 'Make something about cats',
    supportsChoiceCard: true,
  }, runtime);
  const afterZeroCue = await manager.waitForChat(zeroCueChat.id);
  assert.equal(afterZeroCue.interactionTrack, 'creative-align');
  assert.equal(afterZeroCue.supportsChoiceCard, true);
  assert.doesNotMatch(capturedPrompts[5], /<clarification>/);
  assert.ok(afterZeroCue.messages.find(m => m.role === 'assistant')?.choiceCard);

  // 6) Media unavailable still emits Choice Card cleanly with no conceptArtOption.
  const offlineMediaManager = new SuperAgentConversations(store, {
    resolve: async () => '/usr/local/bin/claude',
    runClaude: runClaudeMock,
    isImageMediaAvailable: () => false,
  });
  const offlineChat = await offlineMediaManager.create({ engine: 'claude', intent: 'game' });
  await offlineMediaManager.start(offlineChat.id, {
    requestId: 'req-offline-media-1',
    text: 'Make a cozy cat cafe management game',
    mode: 'game',
    interactionTrack: 'creative-align',
    supportsChoiceCard: true,
    paidGenerationPolicy: 'auto',
  }, runtime);
  const afterOffline = await offlineMediaManager.waitForChat(offlineChat.id);
  const offlineAssistant = afterOffline.messages.find(m => m.role === 'assistant');
  assert.ok(offlineAssistant?.choiceCard);
  assert.equal(offlineAssistant.choiceCard.conceptArtOption, undefined);

  // Submitting a forged generateConceptArt=true response when conceptArtOption was omitted must NOT inject concept art directive.
  const promptCountBeforeForged = capturedPrompts.length;
  nextReply = 'Starting build without concept art.';
  await offlineMediaManager.start(offlineChat.id, {
    requestId: 'req-offline-media-2',
    text: 'Proceed with these choices:\n- Core loop: Order rush',
    mode: 'game',
    interactionTrack: 'direct',
    supportsChoiceCard: false,
    choiceCardResponse: {
      cardId: offlineAssistant.choiceCard.id,
      selections: { loop: ['order-rush'] },
      generateConceptArt: true,
      usedDefaults: false,
    },
  }, runtime);
  const afterOfflineTurn2 = await offlineMediaManager.waitForChat(offlineChat.id);
  const persistedOfflineTurn1 = afterOfflineTurn2.messages.find(m => m.id === offlineAssistant.id);
  assert.equal(persistedOfflineTurn1?.choiceCard?.submitted?.generateConceptArt, false);
  assert.doesNotMatch(capturedPrompts[promptCountBeforeForged], /Turn 2 concept art style anchor opted in/);

  await manager.close();
  await offlineMediaManager.close();
}));

test('SuperAgentConversations strips streaming choice-card fences from live readChat/get snapshots and truncated turns', () => fixture(async store => {
  let releaseMidStream!: () => void;
  const midStreamGate = new Promise<void>(resolve => { releaseMidStream = resolve; });
  let onMidStreamReached!: () => void;
  const midStreamReached = new Promise<void>(resolve => { onMidStreamReached = resolve; });

  const fullCardBlock = [
    'Pick a direction before I build:',
    '',
    '```opendesign-choice-card',
    JSON.stringify({
      id: 'stream-card-1',
      title: 'Choose direction',
      groups: [
        {
          id: 'loop',
          label: 'Core loop',
          selectionMode: 'single',
          options: [
            { id: 'waves', label: 'Arena waves' },
            { id: 'explore', label: 'Exploration' },
          ],
          defaultOptionIds: ['waves'],
        },
      ],
      defaultActionLabel: 'Start with defaults',
    }),
    '```',
  ].join('\n');

  let mode: 'stream-complete' | 'truncated-error' = 'stream-complete';
  const manager = new SuperAgentConversations(store, {
    resolve: async () => '/usr/local/bin/claude',
    isImageMediaAvailable: () => false,
    runClaude: async ({ onEvent }) => {
      await onEvent({ type: 'system', subtype: 'init', session_id: `sess-${mode}` });
      if (mode === 'stream-complete') {
        await onEvent({
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            delta: {
              type: 'text_delta',
              text: 'Pick a direction before I build:\n\n```opendesign-choice-card\n{"id":"stream-card-1","title":"Cho',
            },
          },
        });
        onMidStreamReached();
        await midStreamGate;
        await onEvent({
          type: 'assistant',
          message: {
            id: 'msg-live-1',
            content: [{ type: 'text', text: fullCardBlock }],
          },
        });
        await onEvent({ type: 'result', subtype: 'success' });
      } else {
        await onEvent({
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            delta: {
              type: 'text_delta',
              text: 'Pick a direction first:\n\n```opendesign-choice-card\n{"id":"trunc","title":"Half-written',
            },
          },
        });
        throw new Error('Synthetic mid-stream disconnect');
      }
    },
  });

  const runtime = {
    origin: 'http://127.0.0.1:4173',
    phase1: () => new Phase1Service(store),
  };

  // 1) Active chat readChat()/get() must strip raw choice-card fences mid-stream without mutating live buffer.
  const chat = await manager.create({
    engine: 'claude',
    intent: 'game',
    interactionTrack: 'creative-align',
    supportsChoiceCard: true,
  });
  await manager.start(chat.id, {
    requestId: 'req-live-snapshot',
    text: 'Make a dreamy lantern glider exploration game',
    mode: 'game',
    interactionTrack: 'creative-align',
    supportsChoiceCard: true,
  }, runtime);
  await midStreamReached;

  const liveSnapshot = await manager.get(chat.id);
  const liveAssistant = liveSnapshot.messages.find(m => m.role === 'assistant');
  assert.ok(liveAssistant);
  assert.equal(liveAssistant.text, 'Pick a direction before I build:');
  assert.equal(liveAssistant.choiceCardStreaming, true);
  assert.doesNotMatch(liveAssistant.text, /opendesign-choice-card|stream-card-1/);
  assert.equal(hasStreamingChoiceCardFence('Intro\n```opendesign-choice-card\n{"id":"x"'), true);
  assert.equal(hasStreamingChoiceCardFence('Plain code:\n```ts\nconst x = 1;\n```'), false);

  releaseMidStream();
  const completed = await manager.waitForChat(chat.id);
  const finalAssistant = completed.messages.find(m => m.role === 'assistant');
  assert.equal(completed.state, 'idle');
  assert.equal(finalAssistant?.text, 'Pick a direction before I build:');
  assert.equal(finalAssistant?.choiceCard?.id, 'stream-card-1');
  assert.equal(finalAssistant?.choiceCardStreaming, undefined);

  // 2) Interrupted/truncated Turn 1 strips unclosed choice-card JSON from persisted message text.
  mode = 'truncated-error';
  const truncChat = await manager.create({
    engine: 'claude',
    intent: 'game',
    interactionTrack: 'creative-align',
    supportsChoiceCard: true,
  });
  await manager.start(truncChat.id, {
    requestId: 'req-truncated-turn',
    text: 'Make a dreamy lantern glider exploration game',
    mode: 'game',
    interactionTrack: 'creative-align',
    supportsChoiceCard: true,
  }, runtime);
  const afterTrunc = await manager.waitForChat(truncChat.id);
  const truncAssistant = afterTrunc.messages.find(m => m.role === 'assistant');
  assert.equal(afterTrunc.state, 'failed');
  assert.equal(truncAssistant?.text, 'Pick a direction first:');
  assert.equal(truncAssistant?.choiceCard, undefined);
  assert.doesNotMatch(truncAssistant?.text ?? '', /opendesign-choice-card|Half-written/);

  await manager.close();
}));

test('harmonized dual-track alignment rules remove unconditional Never-ask defaults across skills and Super Agent instructions', async () => {
  const skillPaths = [
    'skills/opendesign/references/game/start.md',
    'skills/opendesign/references/design/start.md',
    'skills/openmotion-game/SKILL.md',
    'skills/openmotion-game/references/game-portrait-minigame.md',
    'skills/openmotion-game/references/game-playable-ad.md',
  ];

  for (const rel of skillPaths) {
    const content = await readFile(path.join(repoRoot, rel), 'utf8');
    assert.doesNotMatch(content, /Never-[Aa]sk defaults/i, `${rel} still contains unconditional Never-ask defaults`);
    assert.match(content, /creative-align/, `${rel} should reference creative-align track`);
    assert.match(content, /supportsChoiceCard/, `${rel} should reference supportsChoiceCard`);
    assert.match(content, /opendesign-choice-card/, `${rel} should reference opendesign-choice-card`);
  }

  for (const instructions of [SUPER_AGENT_INSTRUCTIONS, CLAUDE_SUPER_AGENT_INSTRUCTIONS]) {
    assert.match(instructions, /Bounded clarification \(max 1 turn\)/);
    assert.match(instructions, /<clarification>/);
    assert.match(instructions, /opendesign-choice-card/);
    assert.match(instructions, /no `conceptArtOption`/);
    assert.match(instructions, /<clarification>no_card<\/clarification>/);
    assert.match(instructions, /<clarification>forbid<\/clarification>/);
  }
});
