import { describe, expect, it, vi } from 'vitest';
import { entitlementHookIds } from '../../../tracking/events.ts';
import { V2_AREAS, V2_ELEMENTS, V2_HOOK_IDS, V2_NAV_TARGETS, V2_PAGES } from '../../../tracking/v2/enums.ts';

// Only the transport is replaced, to read the payloads; the v2 dictionary itself is the real one.
const v2 = vi.hoisted(() => ({ viewed: vi.fn(), clicked: vi.fn() }));
vi.mock('./trackingV2', async importOriginal => ({
  ...(await importOriginal<typeof import('./trackingV2')>()),
  trackV2ElementViewed: v2.viewed,
  trackV2ElementClicked: v2.clicked,
}));

import { reportAgentGateClickV2, reportAgentGateViewV2 } from './pageTracking';
import { reportHubClick, reportHubPromoPillViewV2 } from './exploreTracking';

const ENTRY = '11111111-2222-4333-8444-555555555555';
const has = (list: readonly string[], value: unknown) => typeof value === 'string' && list.includes(value);

function expectInDictionary(props: Record<string, unknown>) {
  expect(has(V2_PAGES, props.page), `page ${String(props.page)}`).toBe(true);
  expect(has(V2_AREAS, props.area), `area ${String(props.area)}`).toBe(true);
  expect(has(V2_ELEMENTS, props.element), `element ${String(props.element)}`).toBe(true);
  expect(has(V2_HOOK_IDS, props.hook_id), `hook_id ${String(props.hook_id)}`).toBe(true);
  if (props.nav_target !== undefined) expect(has(V2_NAV_TARGETS, props.nav_target), `nav_target ${String(props.nav_target)}`).toBe(true);
}

describe('Year-End commercialization v2 payloads use registered dictionary values', () => {
  it.each(entitlementHookIds)('Agent gate card view and every click for hook %s', hookId => {
    v2.viewed.mockClear(); v2.clicked.mockClear();
    reportAgentGateViewV2(hookId, ENTRY);
    for (const element of ['start_sign_in', 'open_pricing', 'view_running_tasks', 'view_billing'] as const) reportAgentGateClickV2(element, hookId, ENTRY);
    reportAgentGateClickV2('open_pricing', hookId, ENTRY, { recharge: true });
    const payloads = [...v2.viewed.mock.calls, ...v2.clicked.mock.calls].map(([props]) => props as Record<string, unknown>);
    expect(payloads).toHaveLength(6);
    payloads.forEach(expectInDictionary);
  });

  it('model hub campaign pill view and claim click', () => {
    v2.viewed.mockClear(); v2.clicked.mockClear();
    reportHubPromoPillViewV2('seedance-2-5', ENTRY);
    reportHubClick('seedance-2-5', 'hub_header', 'claim_offer', { hookId: 'model_hub_bf_pill', entryId: ENTRY });
    expectInDictionary(v2.viewed.mock.calls[0]![0] as Record<string, unknown>);
    const click = v2.clicked.mock.calls[0]![0] as Record<string, unknown>;
    expectInDictionary(click);
    expect(click).toMatchObject({ area: 'hub_header', element: 'cta_primary', hook_id: 'campaign_cta', entry_id: ENTRY });
  });
});
