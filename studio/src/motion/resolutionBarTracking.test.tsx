// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { V2RouteContext } from '../router/V2RouteContext';
import { ResolutionBarExposure, trackResolutionBarClick } from './resolutionBarTracking';

const { getV2ActivePageContext, trackV2ElementClicked, trackV2ElementViewed } = vi.hoisted(() => ({
  getV2ActivePageContext: vi.fn(),
  trackV2ElementClicked: vi.fn(),
  trackV2ElementViewed: vi.fn(),
}));

vi.mock('./trackingV2', () => ({
  getV2ActivePageContext,
  trackV2ElementClicked,
  trackV2ElementViewed,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('resolutionBarTracking 2.0', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    getV2ActivePageContext.mockReset();
    trackV2ElementClicked.mockReset();
    trackV2ElementViewed.mockReset();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('emits paired element_viewed and element_clicked with plan_tier_gate and entry_id', () => {
    getV2ActivePageContext.mockReturnValue({ page: 'studio', scene: 'composer', studio: 'motion', workType: 'motion' });
    act(() => {
      root.render(
        <V2RouteContext.Provider value={{ arrival: { page: 'studio', scene: 'composer', studio: 'motion', workType: 'motion' }, suppressed: false }}>
          <ResolutionBarExposure entryId="ent-res-1" studio="motion" viewKey="media_step_resolution_bar" />
        </V2RouteContext.Provider>,
      );
    });

    expect(trackV2ElementViewed).toHaveBeenCalledWith(
      {
        page: 'studio',
        scene: 'composer',
        area: 'entitlement_gate',
        element: 'upgrade',
        hook_id: 'plan_tier_gate',
        entry_id: 'ent-res-1',
      },
      { studio: 'motion', viewKey: 'media_step_resolution_bar' },
    );

    trackResolutionBarClick('ent-res-1', 'motion');
    expect(trackV2ElementClicked).toHaveBeenCalledWith(
      {
        page: 'studio',
        scene: 'composer',
        area: 'entitlement_gate',
        element: 'upgrade',
        hook_id: 'plan_tier_gate',
        entry_id: 'ent-res-1',
      },
      { studio: 'motion' },
    );
  });

  it('suppresses exposure when route context is suppressed', () => {
    act(() => {
      root.render(
        <V2RouteContext.Provider value={{ arrival: { page: 'studio', studio: 'motion', workType: 'motion' }, suppressed: true }}>
          <ResolutionBarExposure entryId="ent-res-2" studio="motion" viewKey="media_step_resolution_bar" />
        </V2RouteContext.Provider>,
      );
    });
    expect(trackV2ElementViewed).not.toHaveBeenCalled();
  });
});
