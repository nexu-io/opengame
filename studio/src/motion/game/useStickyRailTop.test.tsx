// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useRef } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { useStickyRailTop } from './useStickyRailTop';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Harness({ railHeight, containerHeight }: { railHeight: number; containerHeight: number }) {
  const railRef = useRef<HTMLElement>(null);
  useStickyRailTop(railRef, { topOffset: 64, bottomGap: 24 });
  return (
    <div
      data-scroll-box
      style={{ overflowY: 'auto', height: `${containerHeight}px` }}
    >
      <aside ref={railRef} data-rail style={{ height: `${railHeight}px` }} />
    </div>
  );
}

describe('useStickyRailTop', () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(async () => {
    if (root) {
      await act(async () => { root?.unmount(); });
      root = null;
    }
    host?.remove();
    host = null;
  });

  async function mount(railHeight: number, containerHeight: number) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<Harness railHeight={railHeight} containerHeight={containerHeight} />);
    });
    const box = host!.querySelector<HTMLElement>('[data-scroll-box]')!;
    const rail = host!.querySelector<HTMLElement>('[data-rail]')!;
    Object.defineProperty(box, 'clientHeight', { configurable: true, value: containerHeight });
    Object.defineProperty(rail, 'offsetHeight', { configurable: true, value: railHeight });
    return { box, rail };
  }

  it('keeps a rail shorter than the viewport pinned at topOffset', async () => {
    const { box, rail } = await mount(400, 800);
    box.scrollTop = 300;
    box.dispatchEvent(new Event('scroll'));
    expect(rail.style.getPropertyValue('--community-rail-top')).toBe('64px');
  });

  it('glides a tall rail down to reveal its bottom and glides back up when scrolling up', async () => {
    const { box, rail } = await mount(1200, 700);
    // minTop = 700 - 1200 - 24 = -524
    box.scrollTop = 300;
    box.dispatchEvent(new Event('scroll'));
    expect(rail.style.getPropertyValue('--community-rail-top')).toBe('-236px');

    box.scrollTop = 900;
    box.dispatchEvent(new Event('scroll'));
    expect(rail.style.getPropertyValue('--community-rail-top')).toBe('-524px');

    // Scrolling back up by 200px glides the rail down 1:1 to reveal its top again.
    box.scrollTop = 700;
    box.dispatchEvent(new Event('scroll'));
    expect(rail.style.getPropertyValue('--community-rail-top')).toBe('-324px');

    // Scrolling further up clamps back at topOffset (64px).
    box.scrollTop = 0;
    box.dispatchEvent(new Event('scroll'));
    expect(rail.style.getPropertyValue('--community-rail-top')).toBe('64px');
  });

  it('ignores bottom overscroll rebound so the rail does not jitter when paginating near the bottom', async () => {
    const { box, rail } = await mount(1200, 700);
    Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 2400 });
    // maxScroll = 2400 - 700 = 1700; minTop = 700 - 1200 - 24 = -524
    box.scrollTop = 1700;
    box.dispatchEvent(new Event('scroll'));
    expect(rail.style.getPropertyValue('--community-rail-top')).toBe('-524px');

    // Rubber-band overscroll past maxScroll and rebound back to maxScroll must keep the rail pinned.
    box.scrollTop = 1740;
    box.dispatchEvent(new Event('scroll'));
    box.scrollTop = 1700;
    box.dispatchEvent(new Event('scroll'));
    expect(rail.style.getPropertyValue('--community-rail-top')).toBe('-524px');
  });
});
