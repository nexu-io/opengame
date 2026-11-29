// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';
import type { NextStepSuggestion } from './nextStepGraph';
import { NextStepSuggestionsBar } from './NextStepSuggestionsBar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeSuggestions(count = 4): NextStepSuggestion[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `next-step:node_${idx}`,
    nodeId: idx === 0 ? 'game_cloud_enable' : 'game_polish_gameplay',
    label: idx === 0 ? 'Turn on online data & cloud' : `Follow-up action ${idx}`,
    query: `Execute step ${idx} for this project`,
    icon: idx === 0 ? 'database-2-line' : 'sparkling-2-line',
    primary: idx === 0,
    tone: idx === 0 ? 'accent' : 'neutral',
    stageReason: idx === 0 ? 'upstream_prerequisite' : 'from:game_playable_mvp',
  }));
}

describe('NextStepSuggestionsBar', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class ResizeObserverMock {
      observe() {}
      disconnect() {}
    });
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
    }
    container?.remove();
    root = null;
    container = null;
    vi.unstubAllGlobals();
  });

  it('renders nothing when there are no suggestions', async () => {
    await act(async () => {
      root!.render(
        <I18nProvider initialLocale="en">
          <NextStepSuggestionsBar suggestions={[]} onSelectQuery={vi.fn()} />
        </I18nProvider>,
      );
    });
    expect(container!.firstChild).toBeNull();
  });

  it('renders ordered suggestions and sends the mapped query when clicked', async () => {
    const suggestions = makeSuggestions(3);
    const onSelectQuery = vi.fn();

    await act(async () => {
      root!.render(
        <I18nProvider initialLocale="en">
          <NextStepSuggestionsBar suggestions={suggestions} onSelectQuery={onSelectQuery} />
        </I18nProvider>,
      );
    });

    const region = container!.querySelector('[role="region"][aria-label="Next step suggestions"]');
    expect(region).not.toBeNull();
    const buttons = region!.querySelectorAll<HTMLButtonElement>('.om-sa-next-steps-pill');
    expect(buttons).toHaveLength(3);
    expect(buttons[0]?.getAttribute('data-primary')).toBe('true');
    expect(buttons[1]?.getAttribute('data-primary')).toBeNull();

    await act(async () => {
      buttons[0]?.click();
    });
    expect(onSelectQuery).toHaveBeenCalledTimes(1);
    expect(onSelectQuery).toHaveBeenCalledWith('Execute step 0 for this project', suggestions[0]);
  });

  it('disables pills while composer submission is busy', async () => {
    const onSelectQuery = vi.fn();
    await act(async () => {
      root!.render(
        <I18nProvider initialLocale="en">
          <NextStepSuggestionsBar suggestions={makeSuggestions(2)} disabled onSelectQuery={onSelectQuery} />
        </I18nProvider>,
      );
    });

    const buttons = container!.querySelectorAll<HTMLButtonElement>('button');
    expect(buttons.length).toBe(2);
    for (const button of buttons) {
      expect(button.disabled).toBe(true);
      await act(async () => {
        button.click();
      });
    }
    expect(onSelectQuery).not.toHaveBeenCalled();
  });

  it('updates horizontal fade flags, reveals scroll arrows on overflow, and converts vertical wheel scroll', async () => {
    const suggestions = makeSuggestions(5);
    await act(async () => {
      root!.render(
        <I18nProvider initialLocale="en">
          <NextStepSuggestionsBar suggestions={suggestions} onSelectQuery={vi.fn()} />
        </I18nProvider>,
      );
    });

    const region = container!.querySelector('[role="region"][aria-label="Next step suggestions"]') as HTMLDivElement;
    const track = region.querySelector('.om-sa-next-steps-track') as HTMLDivElement;

    let scrollLeft = 0;
    Object.defineProperty(track, 'clientWidth', { configurable: true, value: 260 });
    Object.defineProperty(track, 'scrollWidth', { configurable: true, value: 640 });
    Object.defineProperty(track, 'scrollLeft', {
      configurable: true,
      get: () => scrollLeft,
      set: (value: number) => {
        scrollLeft = value;
      },
    });
    const scrollBySpy = vi.fn((opts?: ScrollToOptions) => {
      scrollLeft += opts?.left ?? 0;
    });
    track.scrollBy = scrollBySpy as typeof track.scrollBy;

    await act(async () => {
      track.dispatchEvent(new Event('scroll'));
    });
    expect(region.getAttribute('data-fade-right')).toBe('true');
    expect(region.getAttribute('data-fade-left')).toBeNull();

    const rightArrow = container!.querySelector('button[aria-label="Scroll suggestions right"]') as HTMLButtonElement | null;
    expect(rightArrow).not.toBeNull();
    await act(async () => {
      rightArrow!.click();
    });
    expect(scrollBySpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      track.dispatchEvent(new Event('scroll'));
    });
    expect(region.getAttribute('data-fade-left')).toBe('true');

    await act(async () => {
      track.dispatchEvent(new WheelEvent('wheel', { deltaY: 64, deltaX: 0, cancelable: true, bubbles: true }));
    });
    expect(scrollLeft).toBeGreaterThan(0);

    const leftArrow = container!.querySelector('button[aria-label="Scroll suggestions left"]') as HTMLButtonElement | null;
    expect(leftArrow).not.toBeNull();
  });
});
