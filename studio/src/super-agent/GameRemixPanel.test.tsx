// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';
import { claimAgentEdit, getRemixState, remixTemplateFor, resetGameSkinsForTest, setPendingMakeMine, startAgentEdit } from '../motion/game/gameSkins';
import { reportGameRemixClick } from '../motion/game/gameTracking';

vi.mock('../motion/game/gameTracking', () => ({ reportGameRemixClick: vi.fn(), reportGameRemixShown: vi.fn(), reportGameRemixResult: vi.fn() }));
const { GameRemixPanel, GameSkinStrip } = await import('./GameRemixPanel');
const { GameRemixChatNote } = await import('./GameRemixChatNote');
type Props = import('./GameRemixPanel').GameRemixPanelProps;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const goldMiner = remixTemplateFor('gold-miner')!;
const base: Props = {
  game: null, gameId: 'gold-miner', template: goldMiner,
  selection: { skinId: 'original', params: {} }, onChangeSelection: () => {},
};
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const show = (props: Partial<Props>) => act(() => root.render(<I18nProvider initialLocale="en"><GameRemixPanel {...base} {...props} /></I18nProvider>));
// The AI popovers render in a portal, so look in the whole document.
const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const all = (testId: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)];
const click = (el: Element | null) => act(() => { el!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

describe('GameRemixPanel', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ available: false })));
    sessionStorage.clear(); localStorage.clear(); resetGameSkinsForTest();
    container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

  it('switches the look on one click and keeps a single make-it-mine button', () => {
    const onChangeSelection = vi.fn();
    const onMakeMine = vi.fn();
    show({ onChangeSelection, onMakeMine });
    click(container.querySelector('.om-remix-skin[data-skin="sea"]'));
    expect(onChangeSelection).toHaveBeenCalledWith({ skinId: 'sea', params: {} });
    expect(container.querySelector<HTMLImageElement>('.om-remix-skin[data-skin="sea"] img')!.getAttribute('src')).toBe('/motion-api/games/gold-miner/play/themes/sea.webp');
    click(q('remix-make-mine'));
    expect(onMakeMine).toHaveBeenCalledTimes(1);
  });

  it('shows one design-system slider per declared number and puts the defaults back in one click', () => {
    const onChangeSelection = vi.fn();
    show({ selection: { skinId: 'original', params: { time: 90 } }, onChangeSelection });
    expect(container.querySelectorAll('.om-remix-param [data-odui-component="slider"]')).toHaveLength(6);
    expect(container.querySelector('[data-param="time"] output')!.textContent).toBe('90 s');
    expect(container.querySelector('[data-param="time"]')!.hasAttribute('data-changed')).toBe(true);
    expect(container.querySelector('[data-param="goal"] output')!.textContent).toBe('×1.0');
    click(q('remix-reset-params'));
    expect(onChangeSelection).toHaveBeenLastCalledWith({ skinId: 'original', params: {} });
  });

  it('names the hero section after what the game lets the player replace', () => {
    show({});
    expect(q('remix-hero')!.querySelector('header')!.textContent).toBe('Put your own hero in');
    show({ template: { ...goldMiner, heroNoun: 'block' } });
    expect(q('remix-hero')!.querySelector('header')!.textContent).toBe('Put your own block in');
    expect(q('remix-hero')!.querySelector('.om-remix-hint')!.textContent).toContain('Tap a block');
  });

  it('swaps in a ready-made hero at once and keeps the rest of the pick', () => {
    const onChangeSelection = vi.fn();
    show({ selection: { skinId: 'sea', params: { time: 90 } }, onChangeSelection });
    const heroes = [...container.querySelectorAll<HTMLElement>('.om-remix-hero[data-kind]')].map(el => el.dataset.hero);
    expect(heroes).toEqual(['default', 'h2', 'h3']);
    click(container.querySelector('.om-remix-hero[data-hero="h2"]'));
    expect(onChangeSelection).toHaveBeenCalledWith({ skinId: 'sea', params: { time: 90 }, hero: 'heroes/h2.png' });
    show({ selection: { skinId: 'sea', params: { time: 90 }, hero: 'heroes/h2.png' }, onChangeSelection });
    click(container.querySelector('.om-remix-hero[data-hero="default"]'));
    expect(onChangeSelection).toHaveBeenLastCalledWith({ skinId: 'sea', params: { time: 90 } });
  });

  const openPopover = (testId: string) => act(async () => { q(testId)!.dispatchEvent(new MouseEvent('click', { bubbles: true })); await Promise.resolve(); });

  it('hands "Draw a theme with AI" to the Agent with the description, without drawing in the panel', async () => {
    const onAgentDraw = vi.fn();
    show({ onAgentDraw });
    await openPopover('remix-theme-ai');
    expect(all('remix-theme-example')).toHaveLength(4);
    expect(q('remix-theme-agent-hint')!.textContent).toContain('new conversation');
    click(all('remix-theme-example')[0]);
    click(q('remix-theme-generate'));
    expect(onAgentDraw).toHaveBeenCalledWith({ kind: 'theme', description: 'Cyberpunk night market' });
    expect(reportGameRemixClick).toHaveBeenCalledWith('theme_ai_generate', null, 'agent_described');
    // The popover closes and nothing is drawn in the panel.
    expect(q('remix-theme-ai')!.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  it('lets the Agent pick the theme when the description is left empty', async () => {
    const onAgentDraw = vi.fn();
    show({ onAgentDraw });
    await openPopover('remix-theme-ai');
    expect((q('remix-theme-generate') as HTMLButtonElement).disabled).toBe(false);
    click(q('remix-theme-generate'));
    expect(onAgentDraw).toHaveBeenCalledWith({ kind: 'theme', description: '' });
    expect(reportGameRemixClick).toHaveBeenCalledWith('theme_ai_generate', null, 'agent');
  });

  it('hands "Draw with AI" in the hero row to the Agent and keeps ready-made and uploaded heroes instant', async () => {
    const onAgentDraw = vi.fn();
    const onChangeSelection = vi.fn();
    show({ onAgentDraw, onChangeSelection });
    await openPopover('remix-hero-ai');
    click(all('remix-hero-example')[1]);
    click(q('remix-hero-generate'));
    expect(onAgentDraw).toHaveBeenCalledWith({ kind: 'hero', description: 'A robot miner with a glowing helmet' });
    expect(reportGameRemixClick).toHaveBeenCalledWith('hero_ai_generate', null, 'agent_described');
    expect(onChangeSelection).not.toHaveBeenCalled();
    expect(q('remix-hero-ai')!.getAttribute('aria-expanded')).toBe('false');
  });

  it('says the Agent starts drawing after sign-in when "Draw with AI" is waiting for it', () => {
    setPendingMakeMine('gold-miner', { kind: 'hero', description: 'a corgi' });
    show({ makeMineState: 'needs-sign-in' });
    expect(q('remix-sign-in-gate')!.dataset.draw).toBe('hero');
    expect(q('remix-sign-in-gate')!.textContent).toContain('the Super Agent starts drawing the hero');
  });

  it('keeps one make-it-mine label whether or not anything was changed', () => {
    show({});
    expect(q('remix-make-mine')!.textContent).toBe('Make this my game');
    show({ selection: { skinId: 'sea', params: { time: 90 } } });
    expect(q('remix-make-mine')!.textContent).toBe('Make this my game');
  });

  it('celebrates a cleared level beside the game', () => {
    show({ cleared: { event: 'level_clear', level: 2, score: 900, goal: 650 } });
    expect(q('remix-cleared')!.textContent).toContain('Level 2 cleared!');
    expect(q('remix-cleared')!.textContent).toContain('$900');
  });

  it('omits the money sentence for score-less level_clear events', () => {
    show({ cleared: { event: 'level_clear', level: 1, mode: 'play' } });
    expect(q('remix-cleared')!.textContent).toContain('Level 1 cleared!');
    expect(q('remix-cleared')!.textContent).not.toContain('$0');
    expect(q('remix-cleared')!.querySelector('p')).toBeNull();
  });

  it('holds the pick behind sign-in and shows what was kept', () => {
    const onSignIn = vi.fn();
    show({ selection: { skinId: 'sea', params: {} }, makeMineState: 'needs-sign-in', onSignIn });
    expect(q('remix-sign-in-gate')!.textContent).toContain('Deep-sea treasure theme');
    expect(q('remix-make-mine')).toBeNull();
    click(q('remix-sign-in-gate')!.querySelector('button'));
    expect(onSignIn).toHaveBeenCalled();
  });

  it('tells progress and the result inside the conversation, with ready-made next requests', () => {
    startAgentEdit('copy-1', { prompt: 'Add a boss', kind: 'gameplay' });
    const onSend = vi.fn();
    const note = (busy: boolean) => act(() => root.render(<I18nProvider initialLocale="en"><GameRemixChatNote gameId="copy-1" busy={busy} onSend={onSend} /></I18nProvider>));
    note(true);
    expect(q('remix-agent-running')!.textContent).toContain('usually about 7 minutes');
    note(false);
    note(false);
    expect(q('remix-agent-done')!.textContent).toContain('Add a boss');
    click(all('remix-again')[0]);
    expect(onSend).toHaveBeenCalledWith('Add a 60-second countdown and a best-score board');
    expect(getRemixState().agentEdits['copy-1'].finishedAt).toBeUndefined();
  });

  it('clears a hand-off whose queued request was removed, as soon as it leaves the queue', () => {
    startAgentEdit('copy-q', { prompt: 'Add a boss', kind: 'gameplay' });
    claimAgentEdit('copy-q', 'chat-a');
    const render = (busy: boolean, queued: boolean) => act(() => root.render(
      <I18nProvider initialLocale="en"><GameRemixChatNote gameId="copy-q" chatId="chat-a" busy={busy} wasSent={() => false} wasQueued={() => queued} onSend={() => {}} /></I18nProvider>,
    ));
    render(true, true);
    render(true, false);
    render(false, false);
    expect(getRemixState().agentEdits['copy-q']).toBeUndefined();
  });

  it('settles a hand-off it never saw running from the turn outcome, after a short grace period', () => {
    vi.useFakeTimers();
    try {
      const render = (gameId: string, props: { failed?: boolean; sent?: boolean }) => act(() => root.render(
        <I18nProvider initialLocale="en"><GameRemixChatNote gameId={gameId} busy={false} failed={props.failed} wasSent={() => props.sent ?? true} onSend={() => {}} /></I18nProvider>,
      ));
      // Restored after a reload: the turn had failed, so nothing changed and the panel comes back.
      startAgentEdit('copy-f', { prompt: 'Add a boss', kind: 'gameplay' });
      render('copy-f', { failed: true });
      expect(q('remix-agent-running')).not.toBeNull();
      act(() => { vi.advanceTimersByTime(3100); });
      expect(getRemixState().agentEdits['copy-f']).toBeUndefined();
      // A queued request that was removed never ran.
      startAgentEdit('copy-r', { prompt: 'Add a boss', kind: 'gameplay' });
      render('copy-r', { sent: false });
      act(() => { vi.advanceTimersByTime(3100); });
      expect(getRemixState().agentEdits['copy-r']).toBeUndefined();
      // A sent turn that ended before it ever showed as busy is finished, not left running.
      startAgentEdit('copy-s', { prompt: 'Add a boss', kind: 'gameplay' });
      render('copy-s', {});
      act(() => { vi.advanceTimersByTime(3100); });
      expect(getRemixState().agentEdits['copy-s'].finishedAt).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves a hand-off alone in a conversation that does not hold its request', () => {
    vi.useFakeTimers();
    try {
      startAgentEdit('copy-x', { prompt: 'Add a boss', kind: 'gameplay' });
      // The send binds the hand-off to the conversation it went to.
      claimAgentEdit('copy-x', 'chat-a');
      const render = (chatId: string, sent: boolean, busy = false) => act(() => root.render(
        <I18nProvider initialLocale="en"><GameRemixChatNote gameId="copy-x" chatId={chatId} busy={busy} wasSent={() => sent} onSend={() => {}} /></I18nProvider>,
      ));
      render('chat-a', true, true);
      // Conversation B shows the same copy (it even sent the same words once) and runs a turn of its own: nothing settles.
      render('chat-b', true, true);
      render('chat-b', true, false);
      act(() => { vi.advanceTimersByTime(3100); });
      expect(getRemixState().agentEdits['copy-x']).toMatchObject({ chatId: 'chat-a' });
      expect(getRemixState().agentEdits['copy-x'].finishedAt).toBeUndefined();
      // Back in A, the turn ends: the result shows there.
      render('chat-a', true, true);
      render('chat-a', true, false);
      expect(getRemixState().agentEdits['copy-x'].finishedAt).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says nothing in the conversation for a game that was not handed to the Agent', () => {
    act(() => root.render(<I18nProvider initialLocale="en"><GameRemixChatNote gameId="copy-9" busy={false} onSend={() => {}} /></I18nProvider>));
    expect(container.textContent).toBe('');
  });

  it('renders a direct icon-free "1-click reskin" pill matching Remix styling and opens detail on click', () => {
    const onOpen = vi.fn();
    act(() => root.render(<I18nProvider initialLocale="en"><GameSkinStrip template={goldMiner} onOpen={onOpen} /></I18nProvider>));
    const btn = q('remix-strip-open')!;
    expect(btn).not.toBeNull();
    expect(btn.textContent?.trim()).toBe('1-click reskin');
    expect(btn.classList.contains('om-sa-game-tile-remix')).toBe(true);
    expect(btn.querySelector('svg')).toBeNull();
    expect(container.querySelectorAll('.om-remix-strip img')).toHaveLength(0);
    click(btn);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll('.om-remix-strip img')).toHaveLength(0);
    expect(q('remix-strip-close')).toBeNull();
  });

  it('shows no strip for a single look', () => {
    act(() => root.render(<I18nProvider initialLocale="en"><GameSkinStrip template={{ ...goldMiner, skins: goldMiner.skins.slice(0, 1) }} onOpen={() => {}} /></I18nProvider>));
    expect(container.querySelector('.om-remix-strip')).toBeNull();
  });
});


describe('GameRemixPanel replay guard', () => {
  const template = remixTemplateFor('gate-legion')!;
  const safeDefaults = { speed: 1, army: 12, foe: 1 };
  const chill = { speed: .8, army: 20, foe: .75 };
  const hardcore = { speed: 1.5, army: 8, foe: 1.1 };
  const preset = (label: string, parameters: typeof safeDefaults) => ({ label, labelZh: label, description: label, descriptionZh: label, parameters });
  const metadata = {
    available: true, mechanicId: 'gate-legion', coreLoop: 'Pick a gate and carry survivors forward.',
    safeDefaults, presets: {
      chill: preset('Chill', chill), standard: preset('Standard', safeDefaults), hardcore: preset('Hardcore', hardcore),
    },
  };
  const response = vi.fn(async (_url: string, init?: RequestInit) => {
    if (!init?.method) return Response.json(metadata);
    const { params, simulateBroken } = JSON.parse(String(init.body));
    const ok = params.army >= 8 && !simulateBroken;
    return Response.json({
      ...metadata, ok, total: 1, passed: Number(ok), failed: Number(!ok),
      checks: [{
        id: simulateBroken ? 'simulated-regression' : 'solvable-route',
        label: simulateBroken ? 'Simulated settlement regression' : 'A route can beat the camp',
        detail: simulateBroken ? 'The simulated rule edit broke settlement.' : 'The enemy camp is too strong.',
        expected: '> 443', actual: ok ? '616' : '488', pass: ok,
      }],
    });
  });

  beforeEach(() => {
    response.mockClear();
    vi.stubGlobal('fetch', response);
    sessionStorage.clear(); localStorage.clear(); resetGameSkinsForTest();
    container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

  const trial = { gameId: 'gate-legion', template };
  const runVerification = () => act(async () => {
    await new Promise(resolve => setTimeout(resolve, 225));
  });
  const load = async (props: Partial<Props> = {}) => {
    await act(async () => { show({ ...trial, ...props }); });
    await runVerification();
  };
  const button = (name: string) => [...container.querySelectorAll('button')].find(item => item.textContent === name) ?? null;

  it('highlights matching difficulty presets and verifies preset changes live', async () => {
    const onChangeSelection = vi.fn();
    await load({ onChangeSelection });
    expect(q('remix-params')?.textContent).toContain(metadata.coreLoop);
    expect(button('Standard')?.getAttribute('aria-pressed')).toBe('true');
    expect(q('remix-replay-guard')?.textContent).toContain('Gameplay checks passed · 1/1');
    expect(q('remix-replay-guard')?.querySelector('details')?.textContent).toContain('Expected > 443 · Got 616');
    click(button('Chill'));
    expect(onChangeSelection).toHaveBeenCalledWith({ skinId: 'original', params: chill });
    show({ ...trial, selection: { skinId: 'original', params: chill }, onChangeSelection });
    await runVerification();
    expect(button('Chill')?.getAttribute('aria-pressed')).toBe('true');
    expect(JSON.parse(String(response.mock.lastCall?.[1]?.body)).params).toEqual(chill);
  });

  it('blocks the make-it-mine CTA on a red report and restores safe settings', async () => {
    const onChangeSelection = vi.fn();
    const gameId = 'gate-legion';
    const cta = 'remix-make-mine';
    const props = { gameId, onChangeSelection, selection: { skinId: 'original', params: { army: 4, foe: 1.5 } } };
    await load(props);
    expect(response.mock.calls[0]?.[0]).toBe(`/motion-api/games/${gameId}/mechanic`);
    expect(q('remix-replay-guard')?.querySelector('[role="alert"]')?.textContent).toContain('The enemy camp is too strong.');
    expect((q(cta) as HTMLButtonElement).disabled).toBe(true);
    expect(q(cta)?.previousElementSibling?.textContent).toContain('Restore safe defaults before continuing.');
    click(button('Restore safe defaults'));
    expect(onChangeSelection).toHaveBeenCalledWith({ skinId: 'original', params: safeDefaults });
    show({ ...trial, ...props, selection: onChangeSelection.mock.lastCall?.[0] });
    expect((q(cta) as HTMLButtonElement).disabled).toBe(true);
    await runVerification();
    expect((q(cta) as HTMLButtonElement).disabled).toBe(false);
  });

  it('restoring safe defaults clears the simulated regression', async () => {
    const onChangeSelection = vi.fn();
    await load({ onChangeSelection });
    click(button('Simulate broken rule'));
    await runVerification();
    expect(q('remix-replay-guard')?.textContent).toContain('The simulated rule edit broke settlement.');
    expect((q('remix-make-mine') as HTMLButtonElement).disabled).toBe(true);
    click(button('Restore safe defaults'));
    await runVerification();
    expect(JSON.parse(String(response.mock.lastCall?.[1]?.body)).simulateBroken).toBe(false);
    expect((q('remix-make-mine') as HTMLButtonElement).disabled).toBe(false);
  });

  it('keeps the legacy panel free of presets and guard UI', async () => {
    response.mockImplementationOnce(async () => Response.json({ available: false }));
    await act(async () => { show({}); });
    await runVerification();
    expect(q('remix-replay-guard')).toBeNull();
    expect(container.querySelector('[aria-label="Difficulty presets"]')).toBeNull();
    expect((q('remix-make-mine') as HTMLButtonElement).disabled).toBe(false);
    expect(response).toHaveBeenCalledTimes(1);
  });
});
