// @vitest-environment happy-dom
// OPEND-6277: a cloud guest has no runnable Agent, so the send button signs them in instead of sitting
// disabled with no explanation, and the prompt comes back after the sign-in page round trip.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NearScreenIntersectionObserver } from '../hooks/intersectionObserverTestUtils';
import { I18nProvider } from '../i18n/I18n';
import type { AgentRuntimeInfo } from '../../../shared/agent-runtimes';
import { PILOT_AGENT_ID, PILOT_RUNTIME_ID } from '../../../shared/agent-runtimes';
import type { GameCard } from '../../../shared/game-contract';
import { ConversationStream, type AgentSelection } from './ConversationStream';
import { subscribeEntitlementModal, type EntitlementModalRequest } from '../motion/entitlementModalBus';

const cloudState = vi.hoisted(() => ({ guest: true }));
vi.mock('../utils/cloudRuntime', async importOriginal => ({
  ...(await importOriginal<typeof import('../utils/cloudRuntime')>()),
  useIsKnownCloudGuest: () => cloudState.guest,
}));

const startAccountLogin = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../motion/accountLogin', () => ({ startAccountLogin }));

vi.mock('../motion/tracking', () => ({ trackMotion: vi.fn(async () => 'queued') }));
const trackV2ElementClicked = vi.hoisted(() => vi.fn(() => 'queued'));
vi.mock('../motion/trackingV2', async importOriginal => ({
  ...(await importOriginal<typeof import('../motion/trackingV2')>()),
  trackV2ElementClicked,
}));

const DRAFT_KEY = 'om:sa-guest-send-draft';
let container: HTMLDivElement | null = null;
let root: Root | null = null;
let seedId = 1;

const flush = async () => {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
};

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('IntersectionObserver', NearScreenIntersectionObserver);
  cloudState.guest = true;
  startAccountLogin.mockClear();
  trackV2ElementClicked.mockClear();
  sessionStorage.clear();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(() => {
  if (root) act(() => { root!.unmount(); });
  root = null;
  container?.remove();
  container = null;
  vi.unstubAllGlobals();
});

const template = (id: string, title: string): GameCard => ({
  id, title, description: title, genre: 'platformer', style: 'pixel', setting: null, multiplayer: false, maxPlayers: 1,
  orientation: 'landscape', status: 'published', cover: null, playUrl: `/api/games/${id}/play/index.html`, plays: 1,
  likes: 0, dislikes: 0, reaction: 0, favorite: false, source: 'template', remixOf: null, controls: 'Arrow keys',
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
});

function render(
  promptText?: string,
  gameTemplate?: GameCard,
  overrides?: {
    runtimes?: AgentRuntimeInfo[];
    selection?: AgentSelection;
    key?: number;
    mode?: 'game' | 'image' | 'motion' | 'design' | null;
    chat?: React.ComponentProps<typeof ConversationStream>['chat'];
    onStop?: () => void;
  },
) {
  const id = seedId++;
  const onSend = vi.fn(async () => true);
  const onStop = overrides?.onStop ?? vi.fn();
  act(() => {
    root!.render(
      <I18nProvider initialLocale="en">
        <ConversationStream
          key={overrides?.key ?? id}
          active
          chat={overrides?.chat ?? null}
          requestedMode={overrides?.mode === undefined ? 'game' : overrides.mode}
          requestedDesignModule={null}
          loading={false}
          loadFailed={false}
          sending={false}
          sidebarOpen={false}
          viewerOpen={false}
          counts={null}
          attachments={[]}
          {...(promptText !== undefined ? { draftSeed: { id, text: promptText } } : {})}
          {...(gameTemplate ? { gameTemplateSeed: { id, game: gameTemplate } } : {})}
          agents={[]}
          {...(overrides?.runtimes ? { runtimes: overrides.runtimes } : {})}
          selection={overrides?.selection ?? { engine: 'codex', model: 'default', reasoning: 'default' }}
          permissionMode="auto"
          onRetryLoad={vi.fn()}
          onOpenSidebar={vi.fn()}
          onToggleViewer={vi.fn()}
          onRenameChat={vi.fn()}
          onChangeSelection={vi.fn()}
          onChangePermissionMode={vi.fn()}
          onSend={onSend}
          onStop={onStop}
          onApprove={vi.fn()}
          onAttachmentsChange={vi.fn()}
          onOpenArtifactId={vi.fn()}
          onOpenFilePath={vi.fn()}
          onOpenWebUrl={vi.fn()}
          onCopyText={vi.fn()}
          onOpenAgentSettings={vi.fn()}
          onOpenMcp={vi.fn()}
          onError={vi.fn()}
        />
      </I18nProvider>,
    );
  });
  return { onSend, onStop };
}

const sendButton = () => container!.querySelector<HTMLButtonElement>('.om-sa-send-btn');

it('lets a cloud guest press send to sign in, keeping the prompt for the return trip', async () => {
  const { onSend } = render('Make a game like Turbo Kart');
  await flush();
  const button = sendButton()!;
  expect(button.disabled).toBe(false);
  expect(button.getAttribute('aria-label')).toBe('Sign in to send');
  expect(button.title).toBe('Sign in to send');

  await act(async () => { button.click(); });
  await flush();

  expect(startAccountLogin).toHaveBeenCalledTimes(1);
  expect(startAccountLogin).toHaveBeenCalledWith(expect.objectContaining({ hookId: 'studio_generate', studioId: 'game' }));
  const loginArgs = startAccountLogin.mock.calls[0]?.[0] as { entryId?: string } | undefined;
  expect(trackV2ElementClicked).toHaveBeenCalledWith(
    {
      page: 'studio',
      area: 'composer',
      element: 'sign_in',
      hook_id: 'onboarding_signin',
      entry_id: loginArgs?.entryId,
    },
    { studio: 'game', workType: 'game' },
  );
  expect(onSend).not.toHaveBeenCalled();
  expect(JSON.parse(sessionStorage.getItem(DRAFT_KEY)!)).toMatchObject({ text: 'Make a game like Turbo Kart', example: false });
});

it('restores the racing example on Create after sign-in without opening Game Studio or sending', async () => {
  render(undefined, undefined, { mode: null });
  await flush();
  const card = container!.querySelector<HTMLButtonElement>('.om-sa-home .om-sa-prompt-starter-card')!;
  await act(async () => { card.click(); });
  await flush();
  const text = container!.querySelector('.om-sa-composer-editor')?.textContent;
  expect(text).toContain('3D drift racer');
  await act(async () => { sendButton()!.click(); });
  await flush();
  expect(JSON.parse(sessionStorage.getItem(DRAFT_KEY)!)).toMatchObject({
    modeId: null, gameTemplate: { id: 'apex-drift-3d' }, text,
  });
  cloudState.guest = false;
  const { onSend } = render(undefined, undefined, { mode: null });
  await flush();
  expect(container!.querySelector('.om-sa-home')).toBeTruthy();
  expect(container!.querySelector('.om-sa-game-remix-chip')?.textContent).toBe('Apex Drift 3D game');
  expect(container!.querySelector('.om-sa-composer-editor')?.textContent).toBe(text);
  expect(onSend).not.toHaveBeenCalled();
});

it.each([
  ['Product launch film', 'default-featured-launch-film', 'Aesthetics'],
  ['Interactive brand site', 'default-featured-ai-site', 'Velar'],
])('restores %s on Create after sign-in without starting a task', async (label, starterId, name) => {
  render(undefined, undefined, { mode: null });
  await flush();
  const card = [...container!.querySelectorAll<HTMLButtonElement>('.om-sa-home .om-sa-prompt-starter-card')]
    .find(item => item.textContent?.includes(label))!;
  await act(async () => { card.click(); });
  await flush();
  await act(async () => { sendButton()!.click(); });
  await flush();
  expect(JSON.parse(sessionStorage.getItem(DRAFT_KEY)!)).toMatchObject({
    modeId: null, projectStarterId: starterId, gameTemplate: null,
  });
  cloudState.guest = false;
  const { onSend } = render(undefined, undefined, { mode: null });
  await flush();
  expect(container!.querySelector('.om-sa-home .om-sa-template-chip')?.textContent).toBe(label);
  expect(container!.querySelector('.om-sa-composer-editor')?.textContent).toContain(name);
  expect(onSend).not.toHaveBeenCalled();
});

it('keeps the picked template and its replaceable example prompt across the sign-in', async () => {
  render(undefined, template('turbo-kart', 'Turbo Kart'));
  await flush();
  expect(container!.textContent).toContain('Make a game based on Turbo Kart.');
  await act(async () => { sendButton()!.click(); });
  await flush();
  const saved = JSON.parse(sessionStorage.getItem(DRAFT_KEY)!);
  expect(saved).toMatchObject({ example: true, gameTemplate: { id: 'turbo-kart' } });

  act(() => { root!.unmount(); });
  root = createRoot(container!);
  cloudState.guest = false;
  render();
  await flush();
  expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
  expect(container!.textContent).toContain('Turbo Kart');
  expect(container!.textContent).toContain('Make a game based on Turbo Kart.');

  // The restored example is still the prefilled one: picking another template replaces it.
  render(undefined, template('lantern-hop', 'Lantern Hop'));
  await flush();
  expect(container!.textContent).toContain('Make a game based on Lantern Hop.');
  expect(container!.textContent).not.toContain('Make a game based on Turbo Kart.');
});

it('puts the saved prompt back once and forgets it', async () => {
  sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ text: 'Make a game like Turbo Kart', example: false, gameTemplate: null }));
  cloudState.guest = false;
  render();
  await flush();
  expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
  expect(container!.textContent).toContain('Make a game like Turbo Kart');
});

it('keeps the plain disabled send for a signed-in visitor without a runnable Agent', async () => {
  cloudState.guest = false;
  render('Make a game like Turbo Kart');
  await flush();
  const button = sendButton()!;
  expect(button.disabled).toBe(true);
  expect(button.getAttribute('aria-label')).toBe('Send');
  expect(button.title).toBe('');
  expect(startAccountLogin).not.toHaveBeenCalled();
});

it('shows cloud models to a cloud guest while still triggering sign-in on send button click', async () => {
  const cloudRuntime: AgentRuntimeInfo = {
    id: PILOT_RUNTIME_ID,
    kind: 'remote-service',
    name: 'Cloud',
    status: 'online',
    agents: [{
      id: PILOT_AGENT_ID,
      label: 'Cloud',
      bin: PILOT_AGENT_ID,
      icon: 'cloud',
      website: '',
      installed: true,
      auth: 'signed-in',
      models: [{ id: 'vela/claude-haiku-5.5', label: 'Claude Haiku 5.5', source: 'cli', default: true }],
    }],
    runnableAgentIds: [PILOT_AGENT_ID],
  };
  const { onSend } = render('Build a space shooter', undefined, {
    runtimes: [cloudRuntime],
    selection: { runtimeId: PILOT_RUNTIME_ID, engine: PILOT_AGENT_ID, model: 'vela/claude-haiku-5.5', reasoning: 'default' },
  });
  await flush();

  expect(container!.textContent).toContain('Claude Haiku 5.5');
  expect(container!.textContent).not.toContain('antigravity');

  const button = sendButton()!;
  expect(button.disabled).toBe(false);
  expect(button.getAttribute('aria-label')).toBe('Sign in to send');

  await act(async () => { button.click(); });
  await flush();

  expect(startAccountLogin).toHaveBeenCalledTimes(1);
  expect(onSend).not.toHaveBeenCalled();
});

it('opens the guest onboarding modal instead of redirecting directly when the modal host is mounted (OPEND-6463)', async () => {
  const modalRequests: EntitlementModalRequest[] = [];
  const unsubscribe = subscribeEntitlementModal(req => modalRequests.push(req));
  try {
    const { onSend } = render('Build a cozy island farming game');
    await flush();
    await act(async () => { sendButton()!.click(); });
    await flush();

    expect(startAccountLogin).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    expect(modalRequests).toHaveLength(1);
    expect(modalRequests[0]).toMatchObject({
      mode: 'guest',
      hookId: 'studio_generate',
      attribution: { studioId: 'game' },
    });
    expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
    expect(modalRequests[0].preferPopup).toBeFalsy();
    expect(modalRequests[0].onAuthSuccess).toBeUndefined();
    // The confirmation persists the draft just before document navigation.
    await act(async () => { modalRequests[0].onBeforeAuthRedirect?.(); });
    expect(JSON.parse(sessionStorage.getItem(DRAFT_KEY)!)).toMatchObject({
      text: 'Build a cozy island farming game',
    });
    expect(JSON.parse(sessionStorage.getItem(DRAFT_KEY)!).autoSend).toBeUndefined();

    // Dismissing the modal clears the pending redirect draft while keeping the typed prompt in the composer.
    await act(async () => { modalRequests[0].onAuthCancel?.(); });
    expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
    expect(container!.textContent).toContain('Build a cozy island farming game');
  } finally {
    unsubscribe();
  }
});

it('restores the saved prompt and requires an explicit Send even for legacy auto-send drafts', async () => {
  sessionStorage.setItem(DRAFT_KEY, JSON.stringify({
    text: 'Make a retro arcade shooter',
    example: false,
    gameTemplate: null,
    modeId: 'game',
    autoSend: true,
    savedAt: Date.now(),
  }));
  const cloudRuntime: AgentRuntimeInfo = {
    id: PILOT_RUNTIME_ID,
    kind: 'remote-service',
    name: 'Cloud',
    status: 'online',
    agents: [{
      id: PILOT_AGENT_ID,
      label: 'Cloud',
      bin: PILOT_AGENT_ID,
      icon: 'cloud',
      website: '',
      installed: true,
      auth: 'signed-in',
      models: [{ id: 'vela/claude-haiku-5.5', label: 'Claude Haiku 5.5', source: 'cli', default: true }],
    }],
    runnableAgentIds: [PILOT_AGENT_ID],
  };
  cloudState.guest = false;
  const { onSend } = render(undefined, undefined, {
    runtimes: [cloudRuntime],
    selection: { runtimeId: PILOT_RUNTIME_ID, engine: PILOT_AGENT_ID, model: 'vela/claude-haiku-5.5', reasoning: 'default' },
  });
  await flush();

  expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
  expect(onSend).not.toHaveBeenCalled();
  expect(container!.textContent).toContain('Make a retro arcade shooter');
  expect(sendButton()!.disabled).toBe(false);
  await act(async () => sendButton()!.click());
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(onSend).toHaveBeenCalledWith(
    'Make a retro arcade shooter',
    expect.objectContaining({ mode: 'game' }),
  );
});

it('restores the prompt without auto-submitting when the guest returns after cancelling sign-in', async () => {
  sessionStorage.setItem(DRAFT_KEY, JSON.stringify({
    text: 'Make a neon rhythm runner',
    example: false,
    gameTemplate: null,
    modeId: 'game',
    autoSend: true,
    savedAt: Date.now(),
  }));
  window.history.replaceState(null, '', '/agent?auth_cancelled=1');
  try {
    const cloudRuntime: AgentRuntimeInfo = {
      id: PILOT_RUNTIME_ID,
      kind: 'remote-service',
      name: 'Cloud',
      status: 'online',
      agents: [{
        id: PILOT_AGENT_ID,
        label: 'Cloud',
        bin: PILOT_AGENT_ID,
        icon: 'cloud',
        website: '',
        installed: true,
        auth: 'signed-in',
        models: [{ id: 'vela/claude-haiku-5.5', label: 'Claude Haiku 5.5', source: 'cli', default: true }],
      }],
      runnableAgentIds: [PILOT_AGENT_ID],
    };
    cloudState.guest = false;
    const { onSend } = render(undefined, undefined, {
      runtimes: [cloudRuntime],
      selection: { runtimeId: PILOT_RUNTIME_ID, engine: PILOT_AGENT_ID, model: 'vela/claude-haiku-5.5', reasoning: 'default' },
    });
    await flush();

    expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
    expect(onSend).not.toHaveBeenCalled();
    expect(container!.textContent).toContain('Make a neon rhythm runner');
  } finally {
    window.history.replaceState(null, '', '/');
  }
});

it('does not auto-submit a stale saved draft older than 30 minutes', async () => {
  sessionStorage.setItem(DRAFT_KEY, JSON.stringify({
    text: 'Old prompt from yesterday',
    example: false,
    gameTemplate: null,
    modeId: 'game',
    autoSend: true,
    savedAt: Date.now() - 31 * 60_000,
  }));
  const cloudRuntime: AgentRuntimeInfo = {
    id: PILOT_RUNTIME_ID,
    kind: 'remote-service',
    name: 'Cloud',
    status: 'online',
    agents: [{
      id: PILOT_AGENT_ID,
      label: 'Cloud',
      bin: PILOT_AGENT_ID,
      icon: 'cloud',
      website: '',
      installed: true,
      auth: 'signed-in',
      models: [{ id: 'vela/claude-haiku-5.5', label: 'Claude Haiku 5.5', source: 'cli', default: true }],
    }],
    runnableAgentIds: [PILOT_AGENT_ID],
  };
  cloudState.guest = false;
  const { onSend } = render(undefined, undefined, {
    runtimes: [cloudRuntime],
    selection: { runtimeId: PILOT_RUNTIME_ID, engine: PILOT_AGENT_ID, model: 'vela/claude-haiku-5.5', reasoning: 'default' },
  });
  await flush();

  expect(onSend).not.toHaveBeenCalled();
  expect(container!.textContent).toContain('Old prompt from yesterday');
});

it('leaves a redirect draft untouched on a different route', async () => {
  sessionStorage.setItem(DRAFT_KEY, JSON.stringify({
    text: 'Route-specific prompt', example: false, gameTemplate: null,
    modeId: 'game', returnTo: '/studios/game', savedAt: Date.now(),
  }));
  history.replaceState(null, '', '/agent');
  try {
    cloudState.guest = false;
    const { onSend } = render();
    await flush();
    expect(sessionStorage.getItem(DRAFT_KEY)).not.toBeNull();
    expect(container!.textContent).not.toContain('Route-specific prompt');
    expect(onSend).not.toHaveBeenCalled();
  } finally {
    history.replaceState(null, '', '/');
  }
});


it('opens media sign-in in place and preserves the template model if sign-in redirects', async () => {
  const modalRequests: EntitlementModalRequest[] = [];
  const unsubscribe = subscribeEntitlementModal(request => modalRequests.push(request));
  try {
    const { onSend } = render(undefined, undefined, { mode: 'image' });
    await flush();
    const templateCard = container!.querySelector<HTMLButtonElement>('button[aria-label="Use this prompt: Paint an anime character"]')!;
    await act(async () => templateCard.click());
    await act(async () => sendButton()!.click());

    expect(onSend).not.toHaveBeenCalled();
    expect(startAccountLogin).not.toHaveBeenCalled();
    expect(modalRequests[0]).toMatchObject({ mode: 'guest', hookId: 'studio_generate', preferPopup: true });
    expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
    modalRequests[0].onBeforeAuthRedirect?.();
    expect(JSON.parse(sessionStorage.getItem(DRAFT_KEY)!)).toMatchObject({
      text: expect.stringContaining('a young witch'),
      modeId: 'design',
      modeOptions: { designFormat: 'image', imageModelId: 'gpt-image-2.6-flare' },
    });
  } finally {
    unsubscribe();
  }
});

it('attributes Motion and Design guest sign-in sends to their respective studio', async () => {
  render('Animate a product intro', undefined, { mode: 'motion' });
  await flush();
  await act(async () => { sendButton()!.click(); });
  await flush();
  expect(trackV2ElementClicked).toHaveBeenCalledWith(
    expect.objectContaining({ page: 'studio', area: 'composer', element: 'sign_in', hook_id: 'onboarding_signin' }),
    { studio: 'motion', workType: 'motion' },
  );

  trackV2ElementClicked.mockClear();
  render('Design a SaaS landing page', undefined, { mode: 'design' });
  await flush();
  await act(async () => { sendButton()!.click(); });
  await flush();
  expect(trackV2ElementClicked).toHaveBeenCalledWith(
    expect.objectContaining({ page: 'studio', area: 'composer', element: 'sign_in', hook_id: 'onboarding_signin' }),
    { studio: 'design', workType: 'prototype' },
  );
});

it('tracks cancel_task separately from send and preserves studio intent on multi-turn chats', async () => {
  cloudState.guest = false;
  const cloudRuntime: AgentRuntimeInfo = {
    id: PILOT_RUNTIME_ID,
    name: 'Cloud',
    kind: 'hosted',
    status: 'online',
    agents: [{
      id: PILOT_AGENT_ID,
      label: 'Cloud',
      bin: 'pilot',
      icon: 'cloud',
      website: '',
      installed: true,
      auth: 'signed-in',
      models: [{ id: 'vela/claude-haiku-5.5', label: 'Claude Haiku 5.5', source: 'cli', default: true }],
    }],
    runnableAgentIds: [PILOT_AGENT_ID],
  };
  const baseChat = {
    id: 'chat-game-1',
    title: 'Drift Game',
    intent: 'game' as const,
    engine: PILOT_AGENT_ID,
    model: 'vela/claude-haiku-5.5',
    permissionMode: 'auto' as const,
    createdAt: '2026-12-16T00:00:00.000Z',
    updatedAt: '2026-12-16T00:00:00.000Z',
    messages: [{ id: 'm1', role: 'user' as const, text: 'Make a game', createdAt: '2026-12-16T00:00:00.000Z' }],
    artifacts: [],
    approvals: [],
  };

  // Running chat: Stop button emits cancel_task with option_value='running' and studio='game'.
  const onStop = vi.fn();
  render(undefined, undefined, {
    mode: null,
    chat: { ...baseChat, state: 'running' },
    runtimes: [cloudRuntime],
    selection: { runtimeId: PILOT_RUNTIME_ID, engine: PILOT_AGENT_ID, model: 'vela/claude-haiku-5.5', reasoning: 'default' },
    onStop,
  });
  await flush();
  const stopBtn = container!.querySelector<HTMLButtonElement>('.om-sa-send-btn[data-stop]')!;
  expect(stopBtn).toBeTruthy();
  await act(async () => { stopBtn.click(); });
  expect(onStop).toHaveBeenCalledTimes(1);
  expect(trackV2ElementClicked).toHaveBeenCalledWith(
    expect.objectContaining({ page: 'chat', area: 'composer', element: 'cancel_task', option_value: 'running' }),
    { studio: 'game', workType: 'game' },
  );

  // Waiting chat: Stop button emits cancel_task with option_value='waiting'.
  trackV2ElementClicked.mockClear();
  render(undefined, undefined, {
    mode: null,
    chat: { ...baseChat, state: 'waiting' },
    runtimes: [cloudRuntime],
    selection: { runtimeId: PILOT_RUNTIME_ID, engine: PILOT_AGENT_ID, model: 'vela/claude-haiku-5.5', reasoning: 'default' },
    onStop,
  });
  await flush();
  await act(async () => { container!.querySelector<HTMLButtonElement>('.om-sa-send-btn[data-stop]')!.click(); });
  expect(trackV2ElementClicked).toHaveBeenCalledWith(
    expect.objectContaining({ page: 'chat', area: 'composer', element: 'cancel_task', option_value: 'waiting' }),
    { studio: 'game', workType: 'game' },
  );

  // Idle multi-turn chat: Send carries chat.intent studio ('video' -> 'motion') rather than collapsing to super_agent.
  trackV2ElementClicked.mockClear();
  render('Speed up the intro cut', undefined, {
    mode: null,
    chat: { ...baseChat, id: 'chat-motion-1', intent: 'video', state: 'idle' },
    runtimes: [cloudRuntime],
    selection: { runtimeId: PILOT_RUNTIME_ID, engine: PILOT_AGENT_ID, model: 'vela/claude-haiku-5.5', reasoning: 'default' },
  });
  await flush();
  await act(async () => { sendButton()!.click(); });
  await flush();
  expect(trackV2ElementClicked).toHaveBeenCalledWith(
    expect.objectContaining({ page: 'chat', area: 'composer', element: 'send', option_value: 'inline' }),
    { studio: 'motion', workType: 'motion' },
  );
});
