// @vitest-environment happy-dom
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';
import { resetBlackFridayImpression } from './BlackFridayTopBanner';
import { PromoBannerSlot } from './PromoBannerSlot';
import { resetPromoBannerCollapsedForTests, setPromoBannerCollapsed } from './promoBannerCollapseStore';

vi.mock('./tracking', () => ({ trackMotion: vi.fn(async () => 'queued') }));

function ShellHarness({
  visible,
  onShellRender,
  onClose,
}: {
  visible: boolean;
  onShellRender: () => void;
  onClose: () => void;
}) {
  onShellRender();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const stageBodyRef = useRef<HTMLDivElement | null>(null);
  return (
    <div ref={stageRef} className="om-app-stage">
      <PromoBannerSlot
        visible={visible}
        stageRef={stageRef}
        stageBodyRef={stageBodyRef}
        trackingPage="creative_studio"
        onClose={onClose}
        onExpire={onClose}
      />
      <div ref={stageBodyRef} className="om-app-stage-body">
        <span>body</span>
      </div>
    </div>
  );
}

describe('PromoBannerSlot & promoBannerCollapseStore', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    resetPromoBannerCollapsedForTests();
    resetBlackFridayImpression();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => { root.unmount(); });
    container.remove();
    vi.restoreAllMocks();
    resetPromoBannerCollapsedForTests();
  });

  it('toggles banner collapse and stage offset without re-rendering the parent shell or unmounting the banner under reduced motion', () => {
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
    const onShellRender = vi.fn();
    const onClose = vi.fn();
    act(() => {
      root.render(
        <I18nProvider initialLocale="en">
          <ShellHarness visible onShellRender={onShellRender} onClose={onClose} />
        </I18nProvider>,
      );
    });

    const stage = container.querySelector<HTMLElement>('.om-app-stage')!;
    const spacer = container.querySelector<HTMLElement>('.om-bf-banner-spacer')!;
    const slot = container.querySelector<HTMLElement>('.om-bf-banner-collapse')!;
    const aside = container.querySelector<HTMLElement>('aside[aria-label="Black Friday campaign banner"]')!;
    expect(onShellRender).toHaveBeenCalledTimes(1);
    expect(stage.dataset.bannerOffset).toBeUndefined();
    expect(spacer.dataset.bannerOffset).toBe('true');
    expect(spacer.style.height).toBe('44px');
    expect(slot.dataset.collapsed).toBeUndefined();

    act(() => { setPromoBannerCollapsed(true); });
    expect(onShellRender).toHaveBeenCalledTimes(1);
    expect(stage.dataset.bannerOffset).toBeUndefined();
    expect(spacer.dataset.bannerOffset).toBeUndefined();
    expect(spacer.style.height).toBe('0px');
    expect(slot.dataset.collapsed).toBe('true');
    expect(container.querySelector('aside[aria-label="Black Friday campaign banner"]')).toBe(aside);

    act(() => { setPromoBannerCollapsed(false); });
    expect(onShellRender).toHaveBeenCalledTimes(1);
    expect(stage.dataset.bannerOffset).toBeUndefined();
    expect(spacer.dataset.bannerOffset).toBe('true');
    expect(spacer.style.height).toBe('44px');
    expect(slot.dataset.collapsed).toBeUndefined();
    expect(container.querySelector('aside[aria-label="Black Friday campaign banner"]')).toBe(aside);

    // Hiding the banner unmounts both spacer and aside cleanly
    act(() => {
      root.render(
        <I18nProvider initialLocale="en">
          <ShellHarness visible={false} onShellRender={onShellRender} onClose={onClose} />
        </I18nProvider>,
      );
    });
    expect(container.querySelector('.om-bf-banner-spacer')).toBeNull();
    expect(container.querySelector('aside[aria-label="Black Friday campaign banner"]')).toBeNull();
  });

  it('defers leaf spacer height commit until GPU WAAPI expand finishes and ignores cancelled reversal callbacks', () => {
    const pendingAnims: { onfinish: (() => void) | null; cancel: ReturnType<typeof vi.fn>; finished: Promise<void> }[] = [];
    const animateSpy = vi.fn(() => {
      const anim = {
        onfinish: null as (() => void) | null,
        cancel: vi.fn(),
        finished: Promise.resolve(),
      };
      pendingAnims.push(anim);
      return anim as unknown as Animation;
    });

    const onClose = vi.fn();
    act(() => {
      root.render(
        <I18nProvider initialLocale="en">
          <ShellHarness visible onShellRender={() => {}} onClose={onClose} />
        </I18nProvider>,
      );
    });

    const spacer = container.querySelector<HTMLElement>('.om-bf-banner-spacer')!;
    const slot = container.querySelector<HTMLElement>('.om-bf-banner-collapse')!;
    const body = container.querySelector<HTMLElement>('.om-app-stage-body')!;
    slot.animate = animateSpy as unknown as typeof slot.animate;
    body.animate = animateSpy as unknown as typeof body.animate;

    // Collapse first
    act(() => { setPromoBannerCollapsed(true); });
    expect(spacer.dataset.bannerOffset).toBeUndefined();
    expect(spacer.style.height).toBe('0px');
    expect(slot.dataset.collapsed).toBeUndefined();
    const collapseBodyAnim = pendingAnims[pendingAnims.length - 1];
    act(() => { collapseBodyAnim.onfinish?.(); });
    expect(slot.dataset.collapsed).toBe('true');

    // Expand (scrolling up): spacer height MUST remain 0 during glide (zero layout reflow at t=0)
    act(() => { setPromoBannerCollapsed(false); });
    expect(spacer.dataset.bannerOffset).toBeUndefined();
    expect(spacer.style.height).toBe('0px');
    expect(slot.dataset.collapsed).toBeUndefined();
    const staleExpandBodyAnim = pendingAnims[pendingAnims.length - 1];

    // Rapidly reverse back to collapsed before expand completes
    act(() => { setPromoBannerCollapsed(true); });
    expect(staleExpandBodyAnim.cancel).toHaveBeenCalled();
    // Stale callback cannot re-apply bannerOffset
    staleExpandBodyAnim.onfinish?.();
    expect(spacer.dataset.bannerOffset).toBeUndefined();

    // Complete latest collapse, then complete a clean expand
    const secondCollapseBodyAnim = pendingAnims[pendingAnims.length - 1];
    act(() => { secondCollapseBodyAnim.onfinish?.(); });
    expect(slot.dataset.collapsed).toBe('true');

    act(() => { setPromoBannerCollapsed(false); });
    const finalExpandBodyAnim = pendingAnims[pendingAnims.length - 1];
    act(() => { finalExpandBodyAnim.onfinish?.(); });
    expect(spacer.dataset.bannerOffset).toBe('true');
    expect(spacer.style.height).toBe('44px');
    expect(finalExpandBodyAnim.cancel).toHaveBeenCalled();
  });
});
