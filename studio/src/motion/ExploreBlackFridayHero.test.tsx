// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';
import { WorkspaceChromeContext, type WorkspaceChrome } from './WorkspaceChromeContext';
import { BLACK_FRIDAY_HERO_ENDS_AT, BLACK_FRIDAY_HERO_STARTS_AT, useExploreCampaign } from './campaignAttribution';

vi.mock('./tracking', () => ({ trackMotion: vi.fn(async () => 'queued') }));
vi.mock('./useMediaCatalog', () => ({
  useMediaCatalog: () => ({ catalog: { models: [], status: { providers: [] } }, failed: false, retry: () => {} }),
}));
vi.mock('./ExploreTemplates', () => ({
  ExploreActionLabel: () => null,
  ExploreTemplateCard: () => null,
  TemplatePromptAction: () => null,
  useExploreTemplates: () => ({ pages: [], loading: false, error: null, retry: () => {} }),
  useExploreTemplateShelf: () => ({ items: [], categories: [], industries: [], collection: null, loading: false, error: null, retry: () => {} }),
}));
vi.mock('../design/scenes/ExploreDesignSection', () => ({ ExploreDesignSection: () => null }));

import { ExploreBlackFridaySpotlight } from './ExploreBlackFridaySpotlight';
import { ExploreStudios } from './ExploreStudios';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const chrome: WorkspaceChrome = {
  openModelSettings: vi.fn(),
  openProviderSettings: vi.fn(),
  openAccountSettings: vi.fn(),
  openSubscriptionSettings: vi.fn(),
  openLibrary: vi.fn(),
  openSkills: vi.fn(),
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  // Home's shelves and news load catalogs; keep them offline (they fall back to their bundled data).
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function renderExplore(
  onModelHub = vi.fn(),
  onBuildGameInSuperAgent = vi.fn(),
  onOpenGameStudio = vi.fn(),
) {
  function ExploreTestPage() {
    const filters = { community: null, medium: null };
    const campaign = useExploreCampaign(filters);
    return <I18nProvider initialLocale="zh-CN">
      <WorkspaceChromeContext.Provider value={chrome}>
        <ExploreStudios
          active
          campaign={campaign}
          filters={filters}
          onNavigate={vi.fn()}
          onChooseStudio={vi.fn()}
          onSelectDesignScene={vi.fn()}
          onOpenDesignProject={vi.fn()}
          onOpenMotionEditor={vi.fn()}
          motionEditorDisabled={false}
          onSkill={vi.fn()}
          onOpenBlackFriday={vi.fn()}
          onModel={vi.fn()}
          onModelHub={onModelHub}
          onCreators={vi.fn()}
          onMcp={vi.fn()}
          onStartScenario={vi.fn()}
          onOpenGameStudio={onOpenGameStudio}
          onBuildGameInSuperAgent={onBuildGameInSuperAgent}
        />
      </WorkspaceChromeContext.Provider>
    </I18nProvider>;
  }
  act(() => root.render(<ExploreTestPage />));
  return { onModelHub, onBuildGameInSuperAgent, onOpenGameStudio };
}

/** Home lazy-loads its landing; wait for it (real timeouts, only Date and intervals are faked). */
async function waitForHome() {
  for (let attempt = 0; attempt < 200 && !container.querySelector('.om-home-landing'); attempt++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  expect(container.querySelector('.om-home-landing')).not.toBeNull();
}
const heroRow = () => container.querySelector<HTMLElement>('.om-home-row-hero');

it('keeps home without the campaign hero before 2026-11-25 20:00 +08:00', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(BLACK_FRIDAY_HERO_STARTS_AT - 1000);
  renderExplore();
  await waitForHome();

  expect(container.querySelector('[data-bf-hero]')).toBeNull();
  expect(container.querySelector('[data-bf-spotlight]')).toBeNull();
  // The Agent card has the first row to itself.
  expect(heroRow()?.hasAttribute('data-campaign')).toBe(false);
  expect([...(heroRow()?.children ?? [])].map(node => node.className)).toEqual([expect.stringContaining('om-home-agent')]);
});

it('shows the full-bleed Year-End arcade hero and Hot Games Bento rail during the campaign window while preserving Home model hub cards', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(BLACK_FRIDAY_HERO_STARTS_AT);
  const { onModelHub } = renderExplore();
  await waitForHome();

  // Full-bleed Year-End arcade hero + Hot Games Bento rail take the top slot without a duplicate Agent card row.
  const hero = container.querySelector<HTMLElement>('[data-bf-hero]');
  expect(hero).not.toBeNull();
  expect(hero?.getAttribute('data-arcade-hero')).toBe('yearend-purple');
  expect(container.querySelector('[data-bf-spotlight]')).not.toBeNull();
  expect(heroRow()).toBeNull();

  const seedanceCard = container.querySelector<HTMLButtonElement>('.om-home-model[data-hub="seedance-2-5"]')!;
  const gptImageCard = container.querySelector<HTMLButtonElement>('.om-home-model[data-hub="gpt-image-2-6"]')!;
  expect(seedanceCard).not.toBeNull();
  expect(gptImageCard).not.toBeNull();
  const { findModelHub } = await import('./modelHubs');
  expect(gptImageCard.textContent).toContain(findModelHub('gpt-image-2-6')!.title);

  act(() => seedanceCard.click());
  act(() => gptImageCard.click());
  expect(onModelHub).toHaveBeenNthCalledWith(1, 'seedance-2-5');
  expect(onModelHub).toHaveBeenNthCalledWith(2, 'gpt-image-2-6');
});

it('removes the Year-End arcade hero and restores the Agent card row right after the campaign ends', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(BLACK_FRIDAY_HERO_ENDS_AT - 1000);
  renderExplore();
  await waitForHome();

  expect(container.querySelector('[data-bf-hero]')).not.toBeNull();
  expect(container.querySelector('[data-bf-spotlight]')).not.toBeNull();

  await act(async () => { vi.advanceTimersByTime(1000); });
  expect(container.querySelector('[data-bf-hero]')).toBeNull();
  expect(container.querySelector('[data-bf-spotlight]')).toBeNull();
  expect(heroRow()?.hasAttribute('data-campaign')).toBe(false);
  expect(heroRow()?.querySelector('.om-home-agent')).not.toBeNull();
});

it('cycles Year-End perk headlines on CRT click and hands off non-empty prompts to Game Super Agent', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(BLACK_FRIDAY_HERO_STARTS_AT);
  const { onBuildGameInSuperAgent } = renderExplore();
  await waitForHome();

  const hero = container.querySelector<HTMLElement>('[data-bf-hero]')!;
  const crtScreen = hero.querySelector<HTMLElement>('[role="button"][tabindex="0"]')!;
  expect(hero.getAttribute('data-playing')).toBe('true');
  expect(hero.textContent).toContain('YEAR END');
  expect(hero.textContent).toContain('60% OFF');

  // First click settles intro wipe if not yet wiped; then step through channels 2, 3, and 4.
  act(() => crtScreen.click());
  if (!hero.textContent?.includes('生成图片')) {
    act(() => crtScreen.click());
  }
  expect(hero.textContent).toContain('Nano Banana 3 生成图片');
  act(() => crtScreen.click());
  expect(hero.textContent).toContain('PLAY & REMIX');
  act(() => crtScreen.click());
  expect(hero.textContent).toContain('Go 低至 $7/月，Pro / Max / Ultra 低至 4 折 · 全工作室通用');

  const input = hero.querySelector<HTMLInputElement>('input[type="text"]')!;
  const form = hero.querySelector<HTMLFormElement>('form')!;
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, '像素横版闯关');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(onBuildGameInSuperAgent).toHaveBeenCalledWith('像素横版闯关');
});

it('keeps empty or whitespace Hero submit on Explore, focuses input, and reveals lightweight starter idea chips with a Game Studio link', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(BLACK_FRIDAY_HERO_STARTS_AT);
  const { onBuildGameInSuperAgent, onOpenGameStudio } = renderExplore();
  await waitForHome();

  const input = container.querySelector<HTMLInputElement>('[data-bf-hero] input[type="text"]')!;
  const form = container.querySelector<HTMLFormElement>('[data-bf-hero] form')!;
  expect(input).not.toBeNull();
  expect(container.querySelector('[data-hero-ideas-popover="true"]')).toBeNull();

  // Empty submit stays in place, focuses input, and opens starter ideas strip
  act(() => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(onBuildGameInSuperAgent).not.toHaveBeenCalled();
  expect(onOpenGameStudio).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(input);
  expect(container.querySelector('[data-hero-ideas-popover="true"]')).not.toBeNull();

  // Pressing Escape closes the strip and preserves input focus
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(container.querySelector('[data-hero-ideas-popover="true"]')).toBeNull();
  expect(document.activeElement).toBe(input);

  // Whitespace-only submit clears input and reopens the strip
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, '   ');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(input.value).toBe('');
  expect(container.querySelector('[data-hero-ideas-popover="true"]')).not.toBeNull();

  // Clicking a starter chip closes the strip and launches Game Super Agent with that prompt
  const platformerChip = container.querySelector<HTMLButtonElement>('[data-hero-idea="pixel-platformer"]')!;
  expect(platformerChip).not.toBeNull();
  act(() => platformerChip.click());
  expect(container.querySelector('[data-hero-ideas-popover="true"]')).toBeNull();
  expect(onBuildGameInSuperAgent).toHaveBeenCalledTimes(1);
  expect(onBuildGameInSuperAgent.mock.calls[0]?.[0]).toContain('像素');

  // Reopen and click secondary Game Studio link
  act(() => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  const studioLink = container.querySelector<HTMLButtonElement>('[data-hero-ideas-studio="true"]')!;
  expect(studioLink).not.toBeNull();
  act(() => studioLink.click());
  expect(container.querySelector('[data-hero-ideas-popover="true"]')).toBeNull();
  expect(onOpenGameStudio).toHaveBeenCalledTimes(1);

  // Reopen and click Random idea chip
  act(() => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  const surpriseChip = container.querySelector<HTMLButtonElement>('[data-hero-idea="surprise"]')!;
  expect(surpriseChip).not.toBeNull();
  act(() => surpriseChip.click());
  expect(onBuildGameInSuperAgent).toHaveBeenCalledTimes(2);
  expect(typeof onBuildGameInSuperAgent.mock.calls[1]?.[0]).toBe('string');
  expect((onBuildGameInSuperAgent.mock.calls[1]?.[0] as string).length).toBeGreaterThan(5);
});

it('renders the Hot Games Bento rail without idle animation loops and opens Game Studio on card click', () => {
  const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
  const onOpenGame = vi.fn();
  try {
    act(() => root.render(
      <I18nProvider initialLocale="en">
        <ExploreBlackFridaySpotlight
          active
          onNavigate={vi.fn()}
          onOpenMotionEditor={vi.fn()}
          motionEditorDisabled={false}
          onOpenBlackFriday={vi.fn()}
          onModelHub={vi.fn()}
          onOpenGame={onOpenGame}
        />
      </I18nProvider>,
    ));

    expect(rafSpy).not.toHaveBeenCalled();
    const firstCard = container.querySelector<HTMLButtonElement>('[data-bf-spotlight] [data-scene="plants-vs-zombies"]')!;
    expect(firstCard).not.toBeNull();
    act(() => firstCard.click());
    expect(onOpenGame).toHaveBeenCalledWith('plants-vs-zombies');
  } finally {
    rafSpy.mockRestore();
  }
});
