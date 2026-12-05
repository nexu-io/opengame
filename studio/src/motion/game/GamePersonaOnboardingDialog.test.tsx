// @vitest-environment happy-dom
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameCard } from '../../../../shared/game-contract';
import { defaultGamePersona } from '../../../../shared/game-persona-contract';
import { I18nProvider } from '../../i18n/I18n';
import { GamePersonaAutoPrompt } from './GamePersonaAutoPrompt';
import { GamePersonaOnboardingDialog } from './GamePersonaOnboardingDialog';
import { GlobalGamePersonaModal } from './GlobalGamePersonaModal';
import {
  closeGamePersonaModal,
  resetGamePersonaModalForTests,
  useGamePersonaModalState,
} from './gamePersonaModalBus';
import {
  clearPersonaAutoPrompted,
  GAME_PERSONA_STORAGE_KEY,
  hasPersonaAutoPrompted,
  loadGamePersonaFromServer,
  markPersonaAutoPrompted,
  personaAccountScopeKey,
  resetGamePersonaForTests,
  saveGamePersona,
  useGamePersona,
} from './gamePersonaStore';

const sampleGames: GameCard[] = [
  {
    id: 'tpl-casual-1',
    title: 'Bubble Stack',
    description: 'Cozy puzzle game',
    genre: 'casual',
    style: 'minimal',
    setting: 'modern',
    multiplayer: false,
    maxPlayers: 1,
    orientation: 'portrait',
    playableAd: true,
    status: 'published',
    cover: '/cover.webp',
    playUrl: '/play',
    plays: 320,
    likes: 18,
    dislikes: 0,
    reaction: 0,
    favorite: false,
    source: 'template',
    remixOf: null,
    controls: 'Tap',
    createdAt: '2026-11-28T00:00:00Z',
    updatedAt: '2026-11-28T00:00:00Z',
  },
];

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  localStorage.clear();
  clearPersonaAutoPrompted();
  resetGamePersonaModalForTests();
  resetGamePersonaForTests();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL) => {
    const rawUrl = String(url);
    if (rawUrl.includes('/motion-api/games/persona/username-check')) {
      const parsed = new URL(rawUrl, 'http://localhost');
      const requested = (parsed.searchParams.get('username') ?? '').trim().toLowerCase();
      const valid = /^[a-z0-9][a-z0-9_-]{2,29}$/.test(requested);
      return new Response(JSON.stringify({
        valid,
        available: valid && requested !== 'taken-name',
        normalized: valid ? requested : null,
        reason: !valid ? 'invalid' : requested === 'taken-name' ? 'taken' : undefined,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (rawUrl.includes('/motion-api/games/persona/complete')) {
      return new Response(JSON.stringify({
        persona: { ...defaultGamePersona('PixelPro'), creditRewardClaimedAt: '2026-12-02T00:00:00Z', creditRewardUsd: 0.1 },
        rewardGrantedNow: true,
        creditRewardUsd: 0.1,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }));
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
});

const button = (text: string) =>
  [...document.querySelectorAll('button')].find(el => el.textContent?.includes(text))!;

describe('GamePersonaOnboardingDialog', () => {
  it('walks through all 5 linear steps: identity, genres, regions/audience, $0.10 credit + Max upgrade, and launchpad actions', async () => {
    const onClose = vi.fn();
    const onFillPrompt = vi.fn();
    const onExploreForYou = vi.fn();
    const onUpgradeMax = vi.fn();

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GamePersonaOnboardingDialog
            open
            mode="onboarding"
            persona={defaultGamePersona()}
            account={{ state: 'signed-in', plan: 'free', user: { name: 'AliceDev' }, consoleUrl: 'https://open-design.ai' }}
            games={sampleGames}
            getGameTitle={g => g.title}
            onClose={onClose}
            onRemixGame={vi.fn()}
            onFillPrompt={onFillPrompt}
            onPlayGame={vi.fn()}
            onExploreForYou={onExploreForYou}
            onUpgradeMax={onUpgradeMax}
          />
        </I18nProvider>,
      );
    });

    // Step 1: Account name pre-filled, click Next
    const input = document.querySelector<HTMLInputElement>('.om-persona-name-input')!;
    expect(input.value).toBe('AliceDev');
    await act(async () => { button('Next').click(); });

    // Step 2: Select Casual genre, click Next
    await act(async () => { button('Casual').click(); });
    await act(async () => { button('Next').click(); });

    // Step 3: Select region + audience, click Finish & claim $0.10
    await act(async () => { button('Global web & portals').click(); });
    await act(async () => { button('Quick casual players').click(); });
    await act(async () => { button('Finish & claim $0.10').click(); });

    // Step 4: Confetti celebration + $0.10 credit + Max upgrade CTA
    expect(document.querySelector('[data-testid="persona-credit-reward"]')?.textContent).toContain('$0.10');
    expect(button('Upgrade to Max')).toBeTruthy();

    await act(async () => { button('Continue with $0.10 credit').click(); });

    // Step 5: Launchpad shows matched template, AI prompt fill, play, and Explore "For you"
    expect(document.body.textContent).toContain('Bubble Stack');
    await act(async () => { button('Fill into Agent').click(); });
    expect(onFillPrompt).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('stays on Step 4 when live store updates persona prop upon onboarding completion', async () => {
    function ReactiveHarness() {
      const { persona } = useGamePersona();
      return (
        <GamePersonaOnboardingDialog
          open
          mode="onboarding"
          persona={persona}
          account={{ state: 'signed-in', plan: 'free', user: { name: 'LiveDev' }, consoleUrl: 'https://open-design.ai' }}
          games={sampleGames}
          getGameTitle={g => g.title}
          onClose={vi.fn()}
          onRemixGame={vi.fn()}
          onFillPrompt={vi.fn()}
          onPlayGame={vi.fn()}
          onExploreForYou={vi.fn()}
          onUpgradeMax={vi.fn()}
        />
      );
    }

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <ReactiveHarness />
        </I18nProvider>,
      );
    });

    await act(async () => { button('Next').click(); });
    await act(async () => { button('Casual').click(); });
    await act(async () => { button('Next').click(); });
    await act(async () => { button('Finish & claim $0.10').click(); });

    // Wait for async fetch resolution from /motion-api/games/persona/complete
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(document.body.textContent).toContain('Step 4 of 5');
    expect(document.querySelector('[data-testid="persona-credit-reward"]')?.textContent).toContain('$0.10');

    await act(async () => { button('Continue with $0.10 credit').click(); });
    expect(document.body.textContent).toContain('Step 5 of 5');
  });

  it('supports fullscreen global presentation mode with data-fullscreen attributes', async () => {
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GamePersonaOnboardingDialog
            open
            fullscreen
            mode="onboarding"
            persona={defaultGamePersona()}
            games={sampleGames}
            getGameTitle={g => g.title}
            onClose={vi.fn()}
            onRemixGame={vi.fn()}
            onFillPrompt={vi.fn()}
            onPlayGame={vi.fn()}
            onExploreForYou={vi.fn()}
            onUpgradeMax={vi.fn()}
          />
        </I18nProvider>,
      );
    });

    expect(document.querySelector('.om-game-modal-backdrop')?.getAttribute('data-fullscreen')).toBe('true');
    expect(document.querySelector('.om-game-modal')?.getAttribute('data-fullscreen')).toBe('true');
  });

  it('auto-generates @username from display name and sends customized handle on onboarding completion', async () => {
    const completePayloads: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = String(url);
      if (rawUrl.includes('/motion-api/games/persona/username-check')) {
        const parsed = new URL(rawUrl, 'http://localhost');
        const requested = (parsed.searchParams.get('username') ?? '').trim().toLowerCase();
        const valid = /^[a-z0-9][a-z0-9_-]{2,29}$/.test(requested);
        return new Response(JSON.stringify({
          valid,
          available: valid && requested !== 'taken-name',
          normalized: valid ? requested : null,
          reason: !valid ? 'invalid' : requested === 'taken-name' ? 'taken' : undefined,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (rawUrl.includes('/motion-api/games/persona/complete')) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        completePayloads.push(body);
        return new Response(JSON.stringify({
          persona: { ...defaultGamePersona('AliceDev'), username: body?.persona?.username ?? 'alicedev', creditRewardClaimedAt: '2026-12-03T00:00:00Z', creditRewardUsd: 0.1 },
          rewardGrantedNow: true,
          creditRewardUsd: 0.1,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GamePersonaOnboardingDialog
            open
            mode="onboarding"
            persona={defaultGamePersona()}
            account={{ state: 'signed-in', plan: 'free', user: { name: 'AliceDev' }, consoleUrl: 'https://open-design.ai' }}
            games={sampleGames}
            getGameTitle={g => g.title}
            onClose={vi.fn()}
            onRemixGame={vi.fn()}
            onFillPrompt={vi.fn()}
            onPlayGame={vi.fn()}
            onExploreForYou={vi.fn()}
            onUpgradeMax={vi.fn()}
          />
        </I18nProvider>,
      );
    });

    const handleInput = document.querySelector<HTMLInputElement>('.om-persona-username-input')!;
    expect(handleInput).toBeTruthy();
    expect(handleInput.value).toBe('alicedev');

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(handleInput, 'alice-arcade');
      handleInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(handleInput.value).toBe('alice-arcade');

    await act(async () => { button('Next').click(); });
    await act(async () => { button('Casual').click(); });
    await act(async () => { button('Next').click(); });
    await act(async () => { button('Finish & claim $0.10').click(); });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(completePayloads.length).toBeGreaterThan(0);
    expect((completePayloads[0] as any).persona?.username).toBe('alice-arcade');
  });

  it('skips confetti canvas and extra account/catalog fetches when opened in edit mode', async () => {
    const requestedUrls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL) => {
      const rawUrl = String(url);
      requestedUrls.push(rawUrl);
      if (rawUrl.includes('/motion-api/games/persona/username-check')) {
        return new Response(JSON.stringify({ available: true, normalized: 'pixelpro' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));

    await saveGamePersona({
      username: 'pixelpro',
      displayName: 'PixelPro',
      genres: ['casual'],
      regions: ['us'],
      audiences: ['casual'],
      onboardingCompletedAt: '2026-12-03T00:00:00Z',
    });
    requestedUrls.length = 0;

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GlobalGamePersonaModal
            mode="edit"
            onClose={vi.fn()}
            onNavigateGameForYou={vi.fn()}
            onPlayGame={vi.fn()}
            onFillPrompt={vi.fn()}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    expect(document.querySelector('.om-game-modal-confetti')).toBeNull();
    expect(requestedUrls.some(url => url.includes('/motion-api/games/catalog') || url.endsWith('/motion-api/games'))).toBe(false);
    expect(requestedUrls.some(url => url.includes('/motion-api/settings/account'))).toBe(false);
  });

  it('tailors onboarding pills, plan callouts, and completion cards for free, paid, top-tier, and unknown plans without pushing $0.10 to non-free tiers', async () => {
    const completeRequests: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = String(url);
      if (rawUrl.includes('/motion-api/games/persona/username-check')) {
        return new Response(JSON.stringify({ valid: true, available: true, normalized: 'planuser' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (rawUrl.includes('/motion-api/games/persona/complete')) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        completeRequests.push(body);
        const claim = body.claimCreditReward !== false;
        return new Response(JSON.stringify({
          persona: {
            ...defaultGamePersona('PlanUser'),
            onboardingCompletedAt: '2026-12-03T00:00:00Z',
            creditRewardClaimedAt: claim ? '2026-12-03T00:00:00Z' : null,
            creditRewardUsd: claim ? 0.1 : 0,
          },
          rewardGrantedNow: claim,
          creditRewardUsd: claim ? 0.1 : 0,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));

    const renderForAccount = async (account: { state: 'signed-in'; plan?: string; billingUnavailable?: boolean; user: { name: string; email: string }; consoleUrl: string }) => {
      await act(async () => {
        root.render(
          <I18nProvider initialLocale="en">
            <GamePersonaOnboardingDialog
              open
              mode="onboarding"
              persona={defaultGamePersona()}
              account={account}
              games={sampleGames}
              getGameTitle={g => g.title}
              onClose={vi.fn()}
              onRemixGame={vi.fn()}
              onFillPrompt={vi.fn()}
              onPlayGame={vi.fn()}
              onExploreForYou={vi.fn()}
              onUpgradeMax={vi.fn()}
            />
          </I18nProvider>,
        );
      });
    };

    // Confirmed Free plan — eligible for $0.10 starter credit
    await renderForAccount({ state: 'signed-in', plan: 'free', user: { name: 'PlanUser', email: 'free@example.com' }, consoleUrl: 'https://open-design.ai' });
    expect(document.querySelector('[data-testid="persona-plan-pill"]')?.getAttribute('data-tier')).toBe('free');
    expect(document.querySelector('[data-testid="persona-plan-pill"]')?.textContent).toContain('Free plan');
    expect(document.querySelector('[data-testid="persona-plan-banner"]')?.textContent).toContain('$0.10 starter credit');

    // Paid non-Max plan (Plus) — ZERO $0.10 offer, sends claimCreditReward: false
    await act(async () => { root.unmount(); });
    resetGamePersonaForTests();
    root = createRoot(container);
    await renderForAccount({ state: 'signed-in', plan: 'plus', user: { name: 'PlanUser', email: 'plus@example.com' }, consoleUrl: 'https://open-design.ai' });
    expect(document.querySelector('[data-testid="persona-plan-pill"]')?.getAttribute('data-tier')).toBe('paid');
    expect(document.querySelector('[data-testid="persona-plan-pill"]')?.textContent).toContain('Plus plan active');
    expect(document.body.textContent).not.toContain('$0.10');
    await act(async () => { button('Next').click(); });
    await act(async () => { button('Next').click(); });
    expect(button('Finish setup')).toBeTruthy();
    expect(button('Finish & claim $0.10')).toBeUndefined();
    await act(async () => { button('Finish setup').click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(completeRequests.at(-1)?.claimCreditReward).toBe(false);
    expect(document.querySelector('[data-testid="persona-credit-reward"]')?.textContent).toContain('Plus plan active');
    expect(document.body.textContent).not.toContain('$0.10');
    expect(document.body.textContent).toContain('Step up to Max for higher creative limits');
    expect(button('Continue to launchpad')).toBeTruthy();

    // Paid Go plan (no media included) — ZERO $0.10 offer, offers Plus / Max media upgrade
    await act(async () => { root.unmount(); });
    resetGamePersonaForTests();
    root = createRoot(container);
    await renderForAccount({ state: 'signed-in', plan: 'go', user: { name: 'PlanUser', email: 'go@example.com' }, consoleUrl: 'https://open-design.ai' });
    expect(document.querySelector('[data-testid="persona-plan-pill"]')?.getAttribute('data-tier')).toBe('paid');
    expect(document.querySelector('[data-testid="persona-plan-pill"]')?.textContent).toContain('Go plan active');
    expect(document.body.textContent).not.toContain('$0.10');
    await act(async () => { button('Next').click(); });
    await act(async () => { button('Next').click(); });
    await act(async () => { button('Finish setup').click(); });
    expect(document.querySelector('[data-testid="persona-credit-reward"]')?.textContent).toContain('Go plan active');
    expect(document.body.textContent).toContain('Unlock advanced game creation with Max');
    expect(document.body.textContent).not.toContain('$0.10');

    // Max & Ultra plans — zero $0.10 offer and zero upsell clutter
    for (const topPlan of ['max', 'ultra']) {
      await act(async () => { root.unmount(); });
      resetGamePersonaForTests();
      root = createRoot(container);
      await renderForAccount({ state: 'signed-in', plan: topPlan, user: { name: 'PlanUser', email: `${topPlan}@example.com` }, consoleUrl: 'https://open-design.ai' });
      expect(document.querySelector('[data-testid="persona-plan-pill"]')?.getAttribute('data-tier')).toBe('max');
      expect(document.body.textContent).not.toContain('$0.10');
      await act(async () => { button('Next').click(); });
      await act(async () => { button('Next').click(); });
      expect(button('Finish setup')).toBeTruthy();
      await act(async () => { button('Finish setup').click(); });
      expect(button('Upgrade to Max')).toBeUndefined();
      expect(button('Pick your first move')).toBeTruthy();
      expect(document.body.textContent).not.toContain('$0.10');
    }

    // Unknown / loading billing state — fails closed and never flashes Free/$0.10
    await act(async () => { root.unmount(); });
    resetGamePersonaForTests();
    root = createRoot(container);
    await renderForAccount({ state: 'signed-in', user: { name: 'PlanUser', email: 'loading@example.com' }, consoleUrl: 'https://open-design.ai' });
    expect(document.querySelector('[data-testid="persona-plan-pill"]')).toBeNull();
    expect(document.querySelector('[data-testid="persona-plan-banner"]')).toBeNull();
    expect(document.body.textContent).not.toContain('$0.10');
    await act(async () => { button('Next').click(); });
    await act(async () => { button('Next').click(); });
    expect(button('Finish setup')).toBeTruthy();
    await act(async () => { button('Finish setup').click(); });
    expect(document.querySelector('[data-testid="persona-credit-reward"]')?.textContent).toContain('Game persona ready');
    expect(document.body.textContent).not.toContain('$0.10');
  });

  it('calls onDismissOnboarding and records dismissal when user skips before completing', async () => {
    const onClose = vi.fn();
    const onDismissOnboarding = vi.fn();
    const account = {
      state: 'signed-in' as const,
      plan: 'free',
      user: { name: 'SkipUser', email: 'skip@example.com' },
      consoleUrl: 'https://open-design.ai',
    };

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GamePersonaOnboardingDialog
            open
            mode="onboarding"
            persona={defaultGamePersona()}
            account={account}
            games={sampleGames}
            getGameTitle={g => g.title}
            onClose={onClose}
            onDismissOnboarding={onDismissOnboarding}
            onRemixGame={vi.fn()}
            onFillPrompt={vi.fn()}
            onPlayGame={vi.fn()}
            onExploreForYou={vi.fn()}
            onUpgradeMax={vi.fn()}
          />
        </I18nProvider>,
      );
    });

    await act(async () => { button('Skip for now').click(); });
    expect(onDismissOnboarding).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(hasPersonaAutoPrompted(personaAccountScopeKey(null, account))).toBe(true);
  });

  it('auto-prompts an unconfigured signed-in free user once after competing dialogs close and scopes by account', async () => {
    vi.useFakeTimers();
    try {
      let currentAccount = {
        state: 'signed-in' as const,
        plan: 'free',
        user: { name: 'FreeUserA', email: 'free-a@example.com' },
        consoleUrl: 'https://open-design.ai',
      };
      let currentViewerId = 'account-user-a';

      vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL) => {
        const rawUrl = String(url);
        if (rawUrl.includes('/motion-api/settings/account')) {
          return new Response(JSON.stringify(currentAccount), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (rawUrl.includes('/motion-api/games/persona')) {
          return new Response(JSON.stringify({
            viewerId: currentViewerId,
            persona: defaultGamePersona(currentAccount.user.name),
            persisted: false,
            actions: [],
          }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }));

      // Simulate a competing modal (such as Black Friday promo) open on initial render.
      const blockingDialog = document.createElement('div');
      blockingDialog.setAttribute('role', 'dialog');
      blockingDialog.setAttribute('aria-modal', 'true');
      document.body.appendChild(blockingDialog);

      function AutoPromptProbe() {
        const modal = useGamePersonaModalState();
        return (
          <>
            <GamePersonaAutoPrompt />
            <div data-testid="modal-state">{`${modal.open}:${modal.mode}:${modal.source}`}</div>
          </>
        );
      }

      await act(async () => {
        root.render(<AutoPromptProbe />);
        await vi.advanceTimersByTimeAsync(250);
      });
      // Still blocked while competing dialog is open.
      expect(document.querySelector('[data-testid="modal-state"]')?.textContent).toBe('false:auto:manual');

      // Closing the competing dialog lets persona onboarding open once cleanly.
      await act(async () => {
        blockingDialog.remove();
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(document.querySelector('[data-testid="modal-state"]')?.textContent).toBe('true:onboarding:auto');

      // Closing and remounting for the same user must NOT auto-open a second time.
      await act(async () => {
        closeGamePersonaModal();
        root.unmount();
      });
      root = createRoot(container);
      await act(async () => {
        root.render(<AutoPromptProbe />);
        await vi.advanceTimersByTimeAsync(400);
      });
      expect(document.querySelector('[data-testid="modal-state"]')?.textContent).toBe('false:onboarding:auto');

      // Signing into a different unconfigured account (User B) MUST still trigger once for User B.
      markPersonaAutoPrompted('account-user-a');
      currentAccount = {
        state: 'signed-in',
        plan: 'free',
        user: { name: 'FreeUserB', email: 'free-b@example.com' },
        consoleUrl: 'https://open-design.ai',
      };
      currentViewerId = 'account-user-b';

      await act(async () => {
        window.dispatchEvent(new Event('motion:account-changed'));
        await Promise.resolve();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(document.querySelector('[data-testid="modal-state"]')?.textContent).toBe('true:onboarding:auto');
    } finally {
      vi.useRealTimers();
    }
  });

  it('auto-prompts under React StrictMode even when billing refresh resolves before persona load finishes and an inline workspace gallery is mounted', async () => {
    vi.useFakeTimers();
    try {
      let resolvePersona!: (response: Response) => void;
      const personaRequests: Promise<Response>[] = [];

      vi.stubGlobal('fetch', vi.fn((url: RequestInfo | URL) => {
        const rawUrl = String(url);
        if (rawUrl.includes('/motion-api/settings/account?refresh=true')) {
          return Promise.resolve(new Response(JSON.stringify({
            state: 'signed-in',
            plan: 'free',
            user: { name: 'Tom Fresh', email: 'tom-fresh@example.com' },
            consoleUrl: 'https://open-design.ai',
          }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }
        if (rawUrl.includes('/motion-api/settings/account')) {
          // Cold settings/account returns signed-in without cached plan yet, matching real backend startup/login.
          return Promise.resolve(new Response(JSON.stringify({
            state: 'signed-in',
            user: { name: 'Tom Fresh', email: 'tom-fresh@example.com' },
            consoleUrl: 'https://open-design.ai',
          }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }
        if (rawUrl.includes('/motion-api/games/persona')) {
          // First request resolves slowly AFTER billing refresh has already updated account.plan; subsequent requests resolve immediately.
          if (personaRequests.length === 0) {
            const deferred = new Promise<Response>(resolve => { resolvePersona = resolve; });
            personaRequests.push(deferred);
            return deferred;
          }
          const immediate = Promise.resolve(new Response(JSON.stringify({
            viewerId: 'account-tom-fresh',
            persona: defaultGamePersona('Tom Fresh'),
            persisted: false,
            actions: [],
          }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
          personaRequests.push(immediate);
          return immediate;
        }
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }));

      // Inline workspace gallery uses <dialog open role="region" data-workspace-gallery> and must NOT block onboarding.
      const inlineGallery = document.createElement('dialog');
      inlineGallery.setAttribute('open', '');
      inlineGallery.setAttribute('role', 'region');
      inlineGallery.setAttribute('data-workspace-gallery', 'true');
      document.body.appendChild(inlineGallery);

      function AutoPromptProbe() {
        const modal = useGamePersonaModalState();
        return (
          <>
            <GamePersonaAutoPrompt />
            <div data-testid="modal-state">{`${modal.open}:${modal.mode}:${modal.source}`}</div>
          </>
        );
      }

      try {
        await act(async () => {
          root.render(
            <StrictMode>
              <AutoPromptProbe />
            </StrictMode>,
          );
          // Let cold account read + ?refresh=true settle while initial persona fetch is still pending.
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
        });

        expect(document.querySelector('[data-testid="modal-state"]')?.textContent).toBe('false:auto:manual');

        // Now resolve the delayed initial persona request and let React commit state before advancing timers.
        await act(async () => {
          resolvePersona(new Response(JSON.stringify({
            viewerId: 'account-tom-fresh',
            persona: defaultGamePersona('Tom Fresh'),
            persisted: false,
            actions: [],
          }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(300);
        });

        expect(document.querySelector('[data-testid="modal-state"]')?.textContent).toBe('true:onboarding:auto');
      } finally {
        inlineGallery.remove();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not leak legacy or anonymous localStorage onboarding completion onto a newly signed-in account', async () => {
    const putBodies: unknown[] = [];
    localStorage.setItem(
      GAME_PERSONA_STORAGE_KEY,
      JSON.stringify({
        viewerId: null,
        persona: {
          ...defaultGamePersona('OldLocal'),
          genres: ['shooter'],
          onboardingCompletedAt: '2026-12-01T00:00:00Z',
          creditRewardClaimedAt: '2026-12-01T00:00:00Z',
          creditRewardUsd: 0.1,
        },
      }),
    );
    resetGamePersonaForTests();

    vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = String(url);
      if (rawUrl.includes('/motion-api/games/persona')) {
        if ((init?.method ?? 'GET').toUpperCase() === 'PUT') {
          putBodies.push(init?.body ? JSON.parse(String(init.body)) : null);
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response(JSON.stringify({
          viewerId: 'account-brand-new',
          persona: defaultGamePersona('BrandNewUser'),
          persisted: false,
          actions: [],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));

    await loadGamePersonaFromServer({ force: true });

    let capturedConfigured = true;
    let capturedCompletedAt: string | null = 'unexpected';
    function Reader() {
      const state = useGamePersona();
      capturedConfigured = state.configured;
      capturedCompletedAt = state.persona.onboardingCompletedAt;
      return null;
    }
    await act(async () => {
      root.render(<Reader />);
    });

    expect(capturedConfigured).toBe(false);
    expect(capturedCompletedAt).toBeNull();
    expect(putBodies).toHaveLength(0);
  });
});
