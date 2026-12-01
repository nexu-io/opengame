// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { validProperties } from '../../../tracking/core.ts';
import { studioEvents } from '../../../tracking/events.ts';
import { I18nProvider } from '../i18n/I18n';
import * as tracking from '../motion/tracking';
import { readWorkspacePage } from '../motion/workspacePageRouting';
import { resolveRouteArrival, routeArrivalTarget } from '../router/routeRegistry';
import { AdsTemplateRecreateDialog } from './AdsTemplateRecreateDialog';
import {
  reportAdsClick,
  reportAdsRecreateModalShown,
  reportAdsReferenceUpload,
} from './adsTracking';
import type { CuratedAdTemplate } from './curatedAdTemplates';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SAMPLE_TEMPLATE: CuratedAdTemplate = {
  id: 'curated-ambre-perfume',
  titleZh: '琥珀香水光影主图',
  titleEn: 'Amber Perfume Hero',
  subZh: '冰块折射高级感主视觉',
  subEn: 'Luxury refracted studio still',
  brand: 'AMBRE',
  poster: '/ad-templates/ambre.webp',
  aspect: '3:4',
  promptZh: '商业广告拍摄提示词',
  promptEn: 'Commercial hero shot prompt',
  scenarioId: 'black-friday',
  createModality: 'image',
};

let root: Root | undefined;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  container.remove();
  vi.restoreAllMocks();
});

it('resolves /studios/ads route arrival for WorkspaceFrame page_view and validates every Ads Studio event schema', () => {
  const adsPage = readWorkspacePage('', '', '/studios/ads');
  const arrival = resolveRouteArrival(adsPage, false);
  expect(arrival).toBe('ads');
  expect(routeArrivalTarget(arrival!, adsPage)).toEqual({ studio: 'ads', landing: true });

  const validClicks = [
    { page_name: 'creative_studio', area: 'ads_hero', element: 'start_use', studio_id: 'ads', scene_id: 'black-friday' },
    { page_name: 'creative_studio', area: 'ads_hero', element: 'try_prompt', studio_id: 'ads', scene_id: 'black-friday', prompt_edited: true },
    { page_name: 'creative_studio', area: 'ads_kits', element: 'open_scene', studio_id: 'ads', scene_id: 'ai-influencer', position: 1 },
    { page_name: 'creative_studio', area: 'ads_templates', element: 'open_template', studio_id: 'ads', template_id: 'curated-ambre-perfume', position: 0, modality: 'image' },
    { page_name: 'creative_studio', area: 'ads_recreate', element: 'start_use', studio_id: 'ads', template_id: 'curated-ambre-perfume', template_action: 'recreate_submit', modality: 'image', prompt_edited: false },
    { page_name: 'creative_studio', area: 'ads_workbench', element: 'select_chapter', studio_id: 'ads', scene_id: 'black-friday', chapter_index: 2 },
  ] as const;

  for (const props of validClicks) {
    expect(validProperties(studioEvents, 'ui_click', props)).toBe(true);
  }

  const modalView = {
    page_name: 'creative_studio',
    area: 'ads_recreate',
    element: 'modal',
    studio_id: 'ads',
    template_id: 'curated-ambre-perfume',
  } as const;
  expect(validProperties(studioEvents, 'surface_view', modalView)).toBe(true);

  // Private/free-text fields must be rejected by the closed schema.
  expect(
    validProperties(studioEvents, 'ui_click', {
      ...validClicks[0],
      prompt: 'secret product copy',
    }),
  ).toBe(false);
  expect(
    validProperties(studioEvents, 'ui_click', {
      ...validClicks[0],
      url: 'https://private.shop/item',
    }),
  ).toBe(false);
});

it('reports Ads Studio clicks, modal impressions and upload outcomes without leaking free text', async () => {
  const spy = vi.spyOn(tracking, 'trackMotion').mockResolvedValue('queued');
  const { loadReportingTransport } = await import('../motion/reporting');
  await loadReportingTransport();

  reportAdsRecreateModalShown('curated-ambre-perfume');
  reportAdsClick('ads_templates', 'category_select', { filter: 'acquire' });
  reportAdsReferenceUpload(2, 1);
  reportAdsReferenceUpload(1, 0);
  reportAdsReferenceUpload(0, 0);

  expect(spy).toHaveBeenCalledTimes(4);
  expect(spy).toHaveBeenNthCalledWith(
    1,
    'surface_view',
    expect.objectContaining({ page_name: 'creative_studio', studio_id: 'ads', area: 'ads_recreate', element: 'modal', template_id: 'curated-ambre-perfume' }),
  );
  expect(spy).toHaveBeenNthCalledWith(
    2,
    'ui_click',
    expect.objectContaining({ page_name: 'creative_studio', studio_id: 'ads', area: 'ads_templates', element: 'category_select', filter_value: 'acquire' }),
  );
  expect(spy).toHaveBeenNthCalledWith(
    3,
    'studio_asset_import_result',
    expect.objectContaining({ entry_point: 'template_reference', outcome: 'partial', requested_count: 2, added_count: 1, failed_count: 1 }),
  );
  expect(spy).toHaveBeenNthCalledWith(
    4,
    'studio_asset_import_result',
    expect.objectContaining({ entry_point: 'template_reference', outcome: 'failure', requested_count: 1, added_count: 0, failed_count: 1 }),
  );
});

it('deduplicates recreate modal surface_view across rerenders and tracks CTA clicks without leaking input values', async () => {
  const spy = vi.spyOn(tracking, 'trackMotion').mockResolvedValue('queued');
  const { loadReportingTransport } = await import('../motion/reporting');
  await loadReportingTransport();

  const onCreateSingle = vi.fn();
  const onUpgradeToKit = vi.fn();
  const renderDialog = () => (
    <I18nProvider initialLocale="en">
      <AdsTemplateRecreateDialog
        template={SAMPLE_TEMPLATE}
        onClose={vi.fn()}
        onCreateSingle={onCreateSingle}
        onUpgradeToKit={onUpgradeToKit}
      />
    </I18nProvider>
  );

  await act(async () => root!.render(renderDialog()));
  await act(async () => root!.render(renderDialog()));

  const surfaceCalls = spy.mock.calls.filter(([event]) => event === 'surface_view');
  expect(surfaceCalls).toHaveLength(1);
  expect(surfaceCalls[0][1]).toEqual(
    expect.objectContaining({
      page_name: 'creative_studio',
      studio_id: 'ads',
      area: 'ads_recreate',
      element: 'modal',
      template_id: 'curated-ambre-perfume',
    }),
  );

  const primaryBtn = document.querySelector<HTMLButtonElement>('.om-ads-recreate-primary')!;
  await act(async () => primaryBtn.click());
  expect(onCreateSingle).toHaveBeenCalledOnce();

  const upsellBtn = document.querySelector<HTMLButtonElement>('.om-ads-recreate-upsell')!;
  await act(async () => upsellBtn.click());
  expect(onUpgradeToKit).toHaveBeenCalledOnce();

  const serialized = JSON.stringify(spy.mock.calls);
  expect(serialized).not.toContain('AMBRE');
  expect(serialized).not.toContain('Commercial hero shot prompt');
});
