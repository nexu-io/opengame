import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { GameBackendSummary } from '../../../shared/game-contract';
import type { SuperAgentArtifact, SuperAgentChat } from '../../../shared/super-agent';
import {
  WORKFLOW_GRAPH,
  extractWorkflowContext,
  resolveNextStepWorkflow,
  type WorkflowNodeId,
} from './nextStepGraph';

const identityT = (key: string) => key;

function makeChat(overrides: Partial<SuperAgentChat> = {}): SuperAgentChat {
  return {
    id: 'chat-1',
    title: 'Neon Star Collector',
    intent: 'game',
    state: 'idle',
    createdAt: 1000,
    updatedAt: 2000,
    engine: { kind: 'codex', agentId: 'codex' },
    permissionMode: 'workspace',
    messages: [],
    artifacts: [],
    approvals: [],
    queuedMessages: [],
    ...overrides,
  };
}

function makeGameArtifact(overrides: Partial<SuperAgentArtifact> = {}): SuperAgentArtifact {
  return {
    id: 'game-neon',
    kind: 'game-project',
    title: 'Neon Star Collector',
    subtitle: 'Casual · Arcade',
    projectId: 'neon-star-collector',
    createdAt: 1500,
    ...overrides,
  };
}

function makeBackend(overrides: Partial<GameBackendSummary> = {}): GameBackendSummary {
  return {
    provider: 'none',
    authProviders: [],
    capabilities: {
      auth: false,
      database: false,
      functions: false,
      leaderboard: false,
      storage: false,
      ai: false,
    },
    antiCheat: {
      minRunDurationMs: 1000,
      maxScorePerSecond: 100,
      maxScore: 100000,
    },
    rlsEnabled: false,
    tables: [],
    functions: [],
    counts: { players: 0, saves: 0, leaderboard: 0, runs: 0 },
    secretsCount: 0,
    ...overrides,
  };
}

describe('nextStepGraph workflow state machine', () => {
  it('references only registered RemixIcon symbols and keeps all dependency edges inside valid domains', () => {
    const svgPath = path.resolve(__dirname, '../../../packages/design-system/icons.svg');
    const svgContent = fs.readFileSync(svgPath, 'utf8');
    const symbolIds = new Set([...svgContent.matchAll(/id="ri-([^"]+)"/g)].map(match => match[1]));

    for (const node of Object.values(WORKFLOW_GRAPH)) {
      expect(symbolIds.has(node.icon), `Missing icon symbol ri-${node.icon} for ${node.id}`).toBe(true);
      expect(
        node.label,
        `Node ${node.id} label should stay product-focused without developer jargon`,
      ).not.toMatch(/\b(?:RLS|CLI|MCP|SFX|API|CTA|Supabase)\b/i);
      for (const reqId of node.requires) {
        expect(WORKFLOW_GRAPH[reqId]).toBeDefined();
        expect(WORKFLOW_GRAPH[reqId].domain).toBe(node.domain);
        expect(WORKFLOW_GRAPH[reqId].stage).toBeLessThanOrEqual(node.stage);
      }
      for (const nextId of node.next) {
        expect(WORKFLOW_GRAPH[nextId]).toBeDefined();
        expect(WORKFLOW_GRAPH[nextId].domain).toBe(node.domain);
      }
    }

    // Verify no cycles exist along the primary requires prerequisite DAG.
    const visiting = new Set<WorkflowNodeId>();
    const visited = new Set<WorkflowNodeId>();
    const visit = (id: WorkflowNodeId) => {
      if (visited.has(id)) return;
      expect(visiting.has(id), `Cycle detected at requires graph node ${id}`).toBe(false);
      visiting.add(id);
      for (const reqId of WORKFLOW_GRAPH[id].requires) {
        visit(reqId);
      }
      visiting.delete(id);
      visited.add(id);
    };
    for (const id of Object.keys(WORKFLOW_GRAPH) as WorkflowNodeId[]) {
      visit(id);
    }
  });

  it('promotes enabling Cloud as an upstream prerequisite when a downstream Cloud feature is discussed before activation', () => {
    const artifact = makeGameArtifact();
    const chat = makeChat({
      intent: 'game',
      artifacts: [artifact],
      messages: [
        {
          id: 'm1',
          role: 'user',
          text: 'Add a global leaderboard with anti-cheat verification to my game.',
          createdAt: 1000,
        },
        {
          id: 'm2',
          role: 'assistant',
          text: 'Before adding server-verified leaderboards, Cloud needs to be enabled for this workspace.',
          createdAt: 1500,
          status: 'completed',
        },
      ],
    });

    const ctx = extractWorkflowContext({
      chat,
      activeArtifacts: [artifact],
      gameBackend: makeBackend({ provider: 'none' }),
      locale: 'en',
    });

    const suggestions = resolveNextStepWorkflow(ctx, { t: identityT, locale: 'en', maxItems: 5 });
    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions[0]?.nodeId).toBe('game_cloud_enable');
    expect(suggestions[0]?.stageReason).toBe('upstream_prerequisite');
    expect(suggestions.some(s => s.nodeId === 'game_leaderboard_anticheat')).toBe(false);
  });

  it('progresses cleanly across Cloud backend milestones once Cloud, auth, saves, and leaderboard are wired', () => {
    const artifact = makeGameArtifact();
    const chat = makeChat({
      intent: 'game',
      artifacts: [artifact],
      messages: [
        {
          id: 'm1',
          role: 'user',
          text: 'Wire leaderboard scores and test everything.',
          createdAt: 1000,
        },
        {
          id: 'm2',
          role: 'assistant',
          text: 'Auth, cloud saves, and server-verified leaderboard submission are now connected.',
          createdAt: 1500,
          status: 'completed',
        },
      ],
    });

    // Stage: Cloud enabled, auth & saves active, missing leaderboard -> recommends leaderboard.
    const stageSavesDone = extractWorkflowContext({
      chat,
      activeArtifacts: [artifact],
      gameBackend: makeBackend({
        provider: 'local',
        capabilities: { auth: true, database: true, functions: true, leaderboard: false },
        rlsEnabled: true,
        counts: { players: 3, saves: 2, leaderboard: 0, runs: 0 },
      }),
      locale: 'zh-CN',
    });
    const leaderboardStep = resolveNextStepWorkflow(stageSavesDone, { t: identityT, locale: 'zh-CN', maxItems: 5 });
    expect(leaderboardStep.some(s => s.nodeId === 'game_leaderboard_anticheat')).toBe(true);
    expect(leaderboardStep[0]?.query).toContain('Neon Star Collector');

    // Stage: Leaderboard live & scores recorded, security/publish downstream -> recommends security audit / publish.
    const stageFullBackend = extractWorkflowContext({
      chat,
      activeArtifacts: [artifact],
      gameBackend: makeBackend({
        provider: 'local',
        capabilities: { auth: true, database: true, functions: true, leaderboard: true },
        rlsEnabled: false,
        counts: { players: 6, saves: 5, leaderboard: 12, runs: 14 },
        functions: ['submit-score-verify'],
      }),
      locale: 'en',
    });
    const downstream = resolveNextStepWorkflow(stageFullBackend, { t: identityT, locale: 'en', maxItems: 5 });
    const ids = downstream.map(s => s.nodeId);
    expect(ids).toContain('game_security_audit');
    expect(ids).toContain('game_publish_ship');
  });

  it('guides newly enabled local Cloud games to add user login before running security checks', () => {
    const artifact = makeGameArtifact();
    const chat = makeChat({
      intent: 'game',
      artifacts: [artifact],
      messages: [
        { id: 'm1', role: 'user', text: 'Create a dinosaur merge game.', createdAt: 1000 },
        { id: 'm2', role: 'assistant', text: 'Dino Merge Evolution is ready to play in the preview.', createdAt: 1500, status: 'completed' },
      ],
    });

    const ctx = extractWorkflowContext({
      chat,
      activeArtifacts: [artifact],
      gameBackend: makeBackend({
        provider: 'local',
        capabilities: { auth: true, database: true, functions: true, leaderboard: true },
        counts: { players: 0, saves: 0, leaderboard: 0, runs: 0 },
      }),
      locale: 'en',
    });

    const suggestions = resolveNextStepWorkflow(ctx, { t: identityT, locale: 'en', maxItems: 5 });
    const ids = suggestions.map(s => s.nodeId);
    expect(ids).toContain('game_auth_players');
    expect(ids).not.toContain('game_security_audit');
  });

  it('extracts turn-specific one-click replies during guided WeChat publishing steps', () => {
    const artifact = makeGameArtifact({ title: 'Dino Merge Evolution' });
    const chat = makeChat({
      intent: 'game',
      artifacts: [artifact],
      messages: [
        { id: 'm1', role: 'user', text: '把「Dino Merge Evolution」上架到微信小游戏', createdAt: 1000 },
        {
          id: 'm2',
          role: 'assistant',
          text: '第 1/8 步 · 注册微信小游戏账号\n已有账号或注册完成后，回复「已注册」，我会继续带你获取 AppID。',
          createdAt: 1500,
          status: 'completed',
        },
      ],
    });

    const ctx = extractWorkflowContext({
      chat,
      activeArtifacts: [artifact],
      publishState: {
        platformId: 'wechat',
        stepIndex: 0,
        view: 'step',
        statusTone: 'idle',
      },
      locale: 'zh-CN',
    });

    const suggestions = resolveNextStepWorkflow(ctx, { t: identityT, locale: 'zh-CN', maxItems: 5 });
    expect(suggestions[0]?.nodeId).toBe('turn_explicit_reply');
    expect(suggestions[0]?.label).toBe('回复「已注册」');
    expect(suggestions[0]?.query).toContain('已注册');
    expect(suggestions.some(s => s.nodeId === 'turn_publish_help')).toBe(true);
  });

  it('turns concrete assistant offers into fresh turn-specific pills and surfaces growth assets after publish', () => {
    const artifact = makeGameArtifact({ title: 'Dino Merge Evolution' });
    const offerChat = makeChat({
      intent: 'game',
      artifacts: [artifact],
      messages: [
        { id: 'm1', role: 'user', text: 'Make a dinosaur merge game', createdAt: 1000 },
        {
          id: 'm2',
          role: 'assistant',
          text: 'Dino Merge Evolution is ready to play! If you would like a twist, I can tweak the difficulty or add new dinosaur evolutions.',
          createdAt: 1500,
          status: 'completed',
        },
      ],
    });
    const offerSuggestions = resolveNextStepWorkflow(
      extractWorkflowContext({ chat: offerChat, activeArtifacts: [artifact], locale: 'en' }),
      { t: identityT, locale: 'en', maxItems: 5 },
    );
    expect(offerSuggestions[0]?.nodeId).toBe('turn_assistant_offer');
    expect(offerSuggestions[0]?.label).toBe('Tweak the difficulty');
    expect(offerSuggestions[1]?.label).toBe('Add new dinosaur evolutions');

    // After publishing, surface promo video, pitch deck slides, and promo page.
    const publishedChat = makeChat({
      intent: 'game',
      artifacts: [artifact],
      messages: [
        { id: 'm1', role: 'user', text: 'Publish this game online', createdAt: 1000 },
        { id: 'm2', role: 'assistant', text: 'Your game is live and shareable!', createdAt: 1500, status: 'completed' },
      ],
    });
    const postPublishSuggestions = resolveNextStepWorkflow(
      extractWorkflowContext({
        chat: publishedChat,
        activeArtifacts: [artifact],
        hasPublished: true,
        locale: 'zh-CN',
      }),
      { t: identityT, locale: 'zh-CN', maxItems: 5 },
    );
    const postIds = postPublishSuggestions.map(s => s.nodeId);
    expect(postIds).toContain('game_trailer');
    expect(postIds).toContain('game_pitch_deck');
  });

  it('keeps playable ads strictly offline without ever recommending Cloud, auth, or remote backend nodes', () => {
    const adArtifact = makeGameArtifact({
      id: 'ad-game-1',
      title: 'Tap Coin Ad',
      subtitle: 'Casual · Playable ad',
      playableAd: true,
    });
    const chat = makeChat({
      intent: 'game',
      artifacts: [adArtifact],
      messages: [
        {
          id: 'm1',
          role: 'user',
          text: 'Create an interactive playable ad that loads instantly.',
          createdAt: 1000,
        },
        {
          id: 'm2',
          role: 'assistant',
          text: 'Playable ad prototype is ready. Want to add a leaderboard or CTA?',
          createdAt: 1500,
          status: 'completed',
        },
      ],
    });

    const ctx = extractWorkflowContext({
      chat,
      activeArtifacts: [adArtifact],
      gameBackend: makeBackend({ provider: 'none' }),
      locale: 'en',
    });
    expect(ctx.domain).toBe('playable-ad');

    const suggestions = resolveNextStepWorkflow(ctx, { t: identityT, locale: 'en', maxItems: 6 });
    expect(suggestions.every(s => s.nodeId.startsWith('ad_'))).toBe(true);
    expect(suggestions.some(s => s.nodeId.includes('cloud'))).toBe(false);
  });

  it('prioritizes error recovery with warn tone when the latest turn ended with an error or interruption', () => {
    const artifact = makeGameArtifact();
    const chat = makeChat({
      intent: 'game',
      state: 'failed',
      error: 'Uncaught TypeError during preview bundle check',
      artifacts: [artifact],
      messages: [
        {
          id: 'm1',
          role: 'user',
          text: 'Build collision logic',
          createdAt: 1000,
        },
        {
          id: 'm2',
          role: 'assistant',
          text: 'Build check failed with uncaught TypeError.',
          createdAt: 1500,
          status: 'completed',
        },
      ],
    });

    const ctx = extractWorkflowContext({ chat, activeArtifacts: [artifact], locale: 'en' });
    const suggestions = resolveNextStepWorkflow(ctx, { t: identityT, locale: 'en', maxItems: 4 });
    expect(suggestions[0]?.nodeId).toBe('game_fix_errors');
    expect(suggestions[0]?.tone).toBe('warn');
    expect(suggestions[0]?.primary).toBe(true);
  });

  it('derives appropriate downstream steps for coding and design conversations', () => {
    const codingChat = makeChat({
      intent: 'coding',
      title: 'Auth Middleware',
      messages: [
        { id: 'c1', role: 'user', text: 'Implement JWT session middleware', createdAt: 1000 },
        {
          id: 'c1-tool',
          role: 'tool',
          text: '',
          createdAt: 1200,
          toolEvent: {
            callId: 'call-1',
            tool: 'edit_file',
            label: 'Edited server/auth.ts',
            status: 'completed',
            category: 'file_edit',
            startedAt: 1200,
            finishedAt: 1250,
            files: [{ action: 'edit', path: 'server/auth.ts', addedLines: 42, removedLines: 4 }],
          },
        },
        {
          id: 'c2',
          role: 'assistant',
          text: 'Implemented the JWT middleware and updated route guards.',
          createdAt: 1500,
          status: 'completed',
        },
      ],
    });

    const codingSuggestions = resolveNextStepWorkflow(
      extractWorkflowContext({ chat: codingChat, locale: 'en' }),
      { t: identityT, locale: 'en', maxItems: 4 },
    );
    expect(codingSuggestions.map(s => s.nodeId)).toContain('coding_add_tests');

    const designChat = makeChat({
      intent: 'design',
      title: 'Product Landing',
      artifacts: [
        {
          id: 'design-1',
          kind: 'design-project',
          title: 'Product Landing',
          createdAt: 1200,
        },
      ],
      messages: [
        { id: 'd1', role: 'user', text: 'Design a sleek SaaS landing page', createdAt: 1000 },
        { id: 'd2', role: 'assistant', text: 'Generated the responsive layout.', createdAt: 1500, status: 'done' },
      ],
    });
    const designSuggestions = resolveNextStepWorkflow(
      extractWorkflowContext({ chat: designChat, locale: 'zh-CN' }),
      { t: identityT, locale: 'zh-CN', maxItems: 4 },
    );
    expect(designSuggestions.some(s => s.nodeId.startsWith('design_'))).toBe(true);
    expect(designSuggestions[0]?.query).toContain('「Product Landing」');
  });
});
