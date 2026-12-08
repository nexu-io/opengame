// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TRACKING_RUNTIME_CONFIG_ELEMENT_ID,
  buildBrowserTrackingRuntimeConfig,
} from '../../../shared/tracking-runtime-config.ts';
import {
  appendV2AuthHandoffParams,
  buildV2ShareReturnUrl,
  captureV2AttributionFromLocation,
  configureTrackingV2,
  flushTrackingV2,
  getOrCreateV2DeviceId,
  getV2VisitId,
  isTrackingV2Protocol,
  onTrackingV2Activated,
  readV2FirstTouch,
  readV2LastTouch,
  resetTrackingV2ForTests,
  trackV2ElementClicked,
  trackV2ElementViewed,
  trackV2PageViewed,
  trackV2SearchFinished,
  trackV2WorkLoadFinished,
  trackingV2PendingCount,
} from './trackingV2';
import { buildMagi2ConsolePlanUrl } from './magi2LaunchModalConfig';
import { reportSearchResult } from './templateLibraryTracking';
import { trackStudioFeedback } from '../telemetry/events';
import {
  flushMotionTracking,
  initializeTracking,
  resetMotionTrackingForTests,
  setMotionTrackingEnabled,
  trackMotion,
} from './tracking';
import { getBrowserTrackingDeviceId } from './trackingDeviceId';
import { resetMotionTrackingIdentity, syncMotionTrackingIdentity } from './trackingIdentity';
import { resolveV2PageArrival } from '../router/routeRegistry';
import { readWorkspacePage } from './workspacePageRouting';
import { EntitlementModalHost, preloadEntitlementPromoModal } from './EntitlementModalHost';
import { openEntitlementModal } from './entitlementModalBus';
import { StudioFreeGateCard } from './monetization/StudioFreeGateCard';
import { ExploreBlackFridayHero } from './ExploreBlackFridayHero';
import {
  reportGameClick,
  reportGameRemixClick,
  reportLeaderboardClick,
  reportLeaderboardRemix,
} from './game/gameTracking';
import { finishAgentEdit, resetGameSkinsForTest, startAgentEdit } from './game/gameSkins';
import { GameRemixPanel, GameSkinStrip } from '../super-agent/GameRemixPanel';
import { GameRemixChatNote } from '../super-agent/GameRemixChatNote';
import { GameShareGuide, resetShareGuideMemoryForTests } from '../super-agent/GameShareGuide';
import type { GameCard } from '../../../shared/game-contract';
import type { GameSkinTemplate } from './game/gameSkins';

vi.mock('../i18n/I18n', () => ({ useI18n: () => ({ t: (text: string) => text, locale: 'en' }) }));
vi.mock('./gatewayClient', () => ({ gatewayRequest: vi.fn(async () => ({})) }));
vi.mock('./useProviderDirectory', () => ({ notifyProvidersChanged: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function clearAllCookies() {
  for (const raw of document.cookie.split(';')) {
    const name = raw.split('=')[0]?.trim();
    if (name) {
      document.cookie = `${name}=; Path=/; Max-Age=0`;
    }
  }
}

function v2RuntimeConfig(overrides: Partial<Parameters<typeof buildBrowserTrackingRuntimeConfig>[0]> = {}) {
  return buildBrowserTrackingRuntimeConfig({
    posthogEnabled: true,
    allowlistEnabled: true,
    protocol: 'v2',
    env: 'test',
    surface: 'cloud_web',
    appVersion: '2.0.0',
    appCommit: '1234567',
    testRunId: '55555555-5555-4555-8555-555555555555',
    ...overrides,
  });
}

describe('OpenDesign Tracking v2 — Frontend SDK, Cookies, Direct Replacement & Anti-Duplication', () => {
  beforeEach(() => {
    resetMotionTrackingForTests();
    resetTrackingV2ForTests();
    clearAllCookies();
    localStorage.clear();
    sessionStorage.clear();
    document.head.querySelector(`#${TRACKING_RUNTIME_CONFIG_ELEMENT_ID}`)?.remove();
    Object.defineProperty(navigator, 'doNotTrack', { value: '0', configurable: true });
  });

  afterEach(() => {
    resetMotionTrackingForTests();
    resetTrackingV2ForTests();
    clearAllCookies();
    localStorage.clear();
    sessionStorage.clear();
    document.head.querySelector(`#${TRACKING_RUNTIME_CONFIG_ELEMENT_ID}`)?.remove();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('direct-replaces legacy v1 tracking in cloud v2 mode (zero legacy events queued, od_device_id never rotates on sign-out)', async () => {
    const fetchSpy = vi.fn(async () => Response.json({ ok: true, acceptedCount: 1 }));
    vi.stubGlobal('fetch', fetchSpy);

    const script = document.createElement('script');
    script.id = TRACKING_RUNTIME_CONFIG_ELEMENT_ID;
    script.type = 'application/json';
    script.textContent = JSON.stringify(v2RuntimeConfig());
    document.head.appendChild(script);

    await initializeTracking();
    expect(isTrackingV2Protocol()).toBe(true);

    // Legacy trackMotion() MUST be a strict no-op in cloud v2 mode (no dual-run).
    const legacyStatus = await trackMotion('page_view', {
      page_name: 'explore',
      view_id: crypto.randomUUID(),
      embedded: false,
      has_project: false,
    });
    expect(legacyStatus).toBe('disabled');
    expect(trackingV2PendingCount()).toBe(0);

    // od_device_id persists across sign-in, account switch, and sign-out (NEVER rotates).
    const initialDeviceId = getBrowserTrackingDeviceId();
    expect(getOrCreateV2DeviceId()).toBe(initialDeviceId);
    syncMotionTrackingIdentity({ signedIn: true, userId: 'acct_A' });
    syncMotionTrackingIdentity({ signedIn: true, userId: 'acct_B' });
    syncMotionTrackingIdentity({ signedIn: false });
    resetMotionTrackingIdentity();
    expect(getBrowserTrackingDeviceId()).toBe(initialDeviceId);
    expect(getOrCreateV2DeviceId()).toBe(initialDeviceId);
  });

  it('maintains write-once od_first_touch, share-refreshed od_last_touch, and 30m/day visit_id rollover', () => {
    configureTrackingV2(v2RuntimeConfig());

    const t1 = new Date('2026-12-08T10:00:00.000Z');
    const first = captureV2AttributionFromLocation(
      '?utm_source=twitter&utm_campaign=launch&ref=INVITE1&od_ref_share=share_1&od_ref_work=work_1',
      'https://x.com/opendesign',
      t1,
    );
    expect(first.referrerKind).toBe('x');
    expect(readV2FirstTouch()?.utm_source).toBe('twitter');
    expect(readV2FirstTouch()?.ref_share_id).toBe('share_1');
    expect(readV2LastTouch()?.ref_share_id).toBe('share_1');

    // Second landing with different UTM and new share: first_touch stays immutable, last_touch updates!
    const t2 = new Date('2026-12-08T10:15:00.000Z');
    captureV2AttributionFromLocation(
      '?utm_source=google&od_ref_share=share_2&od_ref_work=work_2',
      'https://www.google.com/',
      t2,
    );
    expect(readV2FirstTouch()?.utm_source).toBe('twitter');
    expect(readV2FirstTouch()?.ref_share_id).toBe('share_1');
    expect(readV2LastTouch()?.ref_share_id).toBe('share_2');
    expect(readV2LastTouch()?.ref_work_id).toBe('work_2');

    // visit_id stays stable within 30 minutes, rotates after >= 30m or calendar day rollover
    const v1 = getV2VisitId(new Date(2026, 11, 8, 10, 0, 0));
    const v2 = getV2VisitId(new Date(2026, 11, 8, 10, 20, 0));
    expect(v2).toBe(v1);
    const v3 = getV2VisitId(new Date(2026, 11, 8, 10, 55, 0));
    expect(v3).not.toBe(v1);
    const v4 = getV2VisitId(new Date(2026, 11, 9, 0, 5, 0));
    expect(v4).not.toBe(v3);

    // Cross-repo auth handoff & share return URL helpers
    const params = new URLSearchParams();
    appendV2AuthHandoffParams(params, { hookId: 'header_signin', entryId: 'entry_99', studio: 'game' });
    expect(params.get('surface')).toBe('cloud_web');
    expect(params.get('device_id')).toBe(first.deviceId);
    expect(params.get('hook_id')).toBe('header_signin');
    expect(params.get('entry_id')).toBe('entry_99');
    expect(params.get('od_ref_share')).toBe('share_2');
    expect(params.get('od_ref_work')).toBe('work_2');
    expect(params.get('utm_source')).toBe('twitter');
    expect(params.get('test_run_id')).toBe('55555555-5555-4555-8555-555555555555');

    expect(buildV2ShareReturnUrl('https://app.open-design.ai', { shareId: 'sh_1', workId: 'wk_1' })).toBe(
      'https://app.open-design.ai/?od_ref_share=sh_1&od_ref_work=wk_1',
    );
  });

  it('queues and flushes all 5 v2 client events with per-visit element_viewed dedup, route dedup, and DNT/opt-out suppression', async () => {
    const batches: Array<{ device_id: string; events: Array<Record<string, unknown>> }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        batches.push(JSON.parse(String(init?.body ?? '{}')));
        return Response.json({ ok: true });
      }),
    );

    configureTrackingV2(v2RuntimeConfig());

    // 1. Route arrival dedup
    expect(trackV2PageViewed({ page: 'explore', scene: 'gallery' }, { arrivalKey: 'explore' })).toBe('queued');
    expect(trackV2PageViewed({ page: 'explore', scene: 'gallery' }, { arrivalKey: 'explore' })).toBe('duplicate');

    // 2. Per-visit element_viewed dedup
    expect(
      trackV2ElementViewed({
        page: 'explore',
        area: 'onetap_prompt',
        element: 'prompt',
        hook_id: 'onetap_prompt',
        entry_id: 'ent_1',
      }),
    ).toBe('queued');
    expect(
      trackV2ElementViewed({
        page: 'explore',
        area: 'onetap_prompt',
        element: 'prompt',
        hook_id: 'onetap_prompt',
        entry_id: 'ent_1',
      }),
    ).toBe('duplicate');

    // 3. Direct click
    expect(
      trackV2ElementClicked({
        page: 'explore',
        area: 'onetap_prompt',
        element: 'dismiss',
        option_value: 'close_button',
        hook_id: 'onetap_prompt',
        entry_id: 'ent_1',
      }),
    ).toBe('queued');

    // 4. Search with PII redaction
    expect(
      trackV2SearchFinished({
        search_id: crypto.randomUUID(),
        search_scope: 'work',
        query_text: 'puzzle by test@mail.com',
        result_count: 3,
        duration_ms: 45,
      }),
    ).toBe('queued');

    // 5. Work load rejects 'lost' and accepts valid 'success'
    expect(
      trackV2WorkLoadFinished({
        load_id: crypto.randomUUID(),
        work_id: 'wk_1',
        load_scene: 'gallery',
        is_owner_view: false,
        outcome: 'lost' as never,
        duration_ms: 100,
      }),
    ).toBe('invalid');
    expect(
      trackV2WorkLoadFinished({
        load_id: crypto.randomUUID(),
        work_id: 'wk_1',
        load_scene: 'gallery',
        is_owner_view: false,
        outcome: 'success',
        duration_ms: 620,
      }),
    ).toBe('queued');

    expect(await flushTrackingV2()).toBe('accepted');
    expect(batches).toHaveLength(1);
    expect(batches[0]!.events).toHaveLength(5);
    const searchEvt = batches[0]!.events.find((e) => e.event_name === 'search_finished')!;
    expect((searchEvt.properties as { query_text: string }).query_text).not.toContain('test@mail.com');

    // DNT blocks all new events & network requests
    Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true });
    expect(trackV2ElementClicked({ page: 'explore', area: 'header', element: 'pricing_entry' })).toBe('disabled');
    expect(await flushMotionTracking()).toBe('disabled');
    expect(batches).toHaveLength(1);

    // Explicit opt-out also suppresses all events
    Object.defineProperty(navigator, 'doNotTrack', { value: '0', configurable: true });
    setMotionTrackingEnabled(false);
    expect(trackV2ElementClicked({ page: 'explore', area: 'header', element: 'pricing_entry' })).toBe('disabled');
    expect(trackingV2PendingCount()).toBe(0);
  });

  it('enforces Section 7.1 anti-duplication: stable arrivalKey across in-page filters/tabs & single outer-host modal exposure', async () => {
    // Rule 2: Explore filter changes keep arrivalKey identical; settings sub-tab changes keep arrivalKey identical
    const exploreAll = resolveV2PageArrival(readWorkspacePage('?explore=1', '', '/explore'), {
      templatesPage: false,
      standaloneMcp: false,
    });
    const exploreFiltered = resolveV2PageArrival(
      readWorkspacePage('?explore=1&medium=game&community=official', '', '/explore'),
      { templatesPage: false, standaloneMcp: false },
    );
    expect(exploreAll?.arrivalKey).toBe('explore');
    expect(exploreFiltered?.arrivalKey).toBe(exploreAll?.arrivalKey);

    // The Community page shares the Explore route but is its own arrival, with scene community.
    const community = resolveV2PageArrival(readWorkspacePage('', '', '/explore/community'), {
      templatesPage: false,
      standaloneMcp: false,
      communityPage: true,
    });
    expect(community).toMatchObject({ arrivalKey: 'explore:community', page: 'explore', scene: 'community', studio: 'none', workType: 'none' });

    const settingsGeneral = resolveV2PageArrival(readWorkspacePage('?settings=general', '', '/settings'), {
      templatesPage: false,
      standaloneMcp: false,
    });
    const settingsModels = resolveV2PageArrival(readWorkspacePage('?settings=models', '', '/settings'), {
      templatesPage: false,
      standaloneMcp: false,
    });
    expect(settingsGeneral?.arrivalKey).toBe('settings');
    expect(settingsModels?.arrivalKey).toBe(settingsGeneral?.arrivalKey);

    // Rule 3: EntitlementModalHost emits element_viewed ONCE; inner EntitlementPromoModal only emits direct button clicks
    const sent: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { events?: Array<Record<string, unknown>> };
        sent.push(...(parsed.events ?? []));
        return Response.json({ ok: true });
      }),
    );
    configureTrackingV2(v2RuntimeConfig());
    await preloadEntitlementPromoModal();

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root: Root = createRoot(host);
    try {
      act(() => root.render(createElement(EntitlementModalHost)));
      act(() => {
        openEntitlementModal({ mode: 'guest', hookId: 'assets_empty' });
      });
      act(() => {
        document.querySelector<HTMLButtonElement>('.om-epm-close')?.click();
      });
      await flushTrackingV2();

      const views = sent.filter((e) => e.event_name === 'element_viewed');
      const clicks = sent.filter((e) => e.event_name === 'element_clicked');
      expect(views).toHaveLength(1);
      expect(clicks).toHaveLength(1);
      expect((views[0]!.properties as Record<string, unknown>).entry_id).toBe(
        (clicks[0]!.properties as Record<string, unknown>).entry_id,
      );
      expect((clicks[0]!.properties as Record<string, unknown>).element).toBe('dismiss');
      expect((clicks[0]!.properties as Record<string, unknown>).option_value).toBe('close_button');
    } finally {
      act(() => root.unmount());
    }
  });

  it('fixes cross-subdomain referrer classification, DNT cookie suppression, async config activation, work_load trace_id, template search, MAGI-2 checkout params, and studio feedback scenes', async () => {
    const batches: Array<{ events: Array<Record<string, unknown>> }> = [];
    const feedbackPayloads: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        if (String(url).includes('/motion-api/feedback')) {
          feedbackPayloads.push(body);
          return Response.json({ ok: true }, { status: 201 });
        }
        batches.push(body as { events: Array<Record<string, unknown>> });
        return Response.json({ ok: true });
      }),
    );

    // 1. DNT=1 MUST NOT write od_device_id / od_first_touch / od_last_touch cookies
    Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true });
    const dntAttr = captureV2AttributionFromLocation('?utm_source=x&od_ref_share=sh_dnt', 'https://open-design.ai/');
    expect(dntAttr.deviceId).toBe('');
    expect(dntAttr.referrerKind).toBe('internal'); // open-design.ai -> current host is internal!
    expect(document.cookie).not.toMatch(/od_device_id=[0-9a-f-]{36}/);
    expect(localStorage.getItem('openmotion:tracking:device_id')).toBeNull();
    expect(readV2FirstTouch()).toBeUndefined();
    expect(readV2LastTouch()).toBeUndefined();

    // 2. Async config activation notifies subscribers once when transitioning to active
    Object.defineProperty(navigator, 'doNotTrack', { value: '0', configurable: true });
    let activatedCount = 0;
    const unsub = onTrackingV2Activated(() => {
      activatedCount += 1;
    });
    configureTrackingV2(v2RuntimeConfig());
    expect(activatedCount).toBe(1);
    unsub();

    // 3. work_load_finished auto-stamps trace_id = load_id when ctx.traceId omitted
    const loadId = crypto.randomUUID();
    expect(
      trackV2WorkLoadFinished({
        load_id: loadId,
        work_id: 'wk_trace_1',
        load_scene: 'random_trial',
        is_owner_view: false,
        outcome: 'success',
        duration_ms: 210,
      }),
    ).toBe('queued');

    // 4. Template library search emits v2 search_finished(search_scope: 'template')
    reportSearchResult(crypto.randomUUID(), 'kinetic title', 4, { sort: 'recommended', filterCount: 0 });

    // 5. MAGI-2 console plan URL carries v2 checkout handoff params in v2 mode
    const magiUrl = new URL(buildMagi2ConsolePlanUrl('ent_magi_1', { locationHref: 'https://app.open-design.ai/explore' }));
    expect(magiUrl.searchParams.get('surface')).toBe('cloud_web');
    expect(magiUrl.searchParams.get('hook_id')).toBe('campaign_cta');
    expect(magiUrl.searchParams.get('entry_id')).toBe('ent_magi_1');
    expect(magiUrl.searchParams.get('studio')).toBe('game');

    // 6. StudioFeedbackCard: render_complete (with rating + render_id) -> export scene; render_failed (no rating) -> work scene
    trackStudioFeedback({
      reason: 'render_complete',
      render_id: 'exp_123',
      rating: 9,
      question: 'borrow',
      answer_kind: 'preset',
      comment: 'great',
    });
    trackStudioFeedback({
      reason: 'render_failed',
      question: 'failure',
      answer_kind: 'typed',
      comment: 'crashed mid-render',
    });

    await flushTrackingV2();
    const events = batches.flatMap((b) => b.events);
    const loadEvt = events.find((e) => e.event_name === 'work_load_finished')!;
    expect(loadEvt.trace_id).toBe(loadId);
    const tplSearchEvt = events.find((e) => e.event_name === 'search_finished')!;
    expect((tplSearchEvt.properties as Record<string, unknown>).search_scope).toBe('template');
    expect((tplSearchEvt.properties as Record<string, unknown>).result_count).toBe(4);

    expect(feedbackPayloads).toHaveLength(2);
    expect(feedbackPayloads[0]).toMatchObject({ feedbackScene: 'export', score: 9, exportId: 'exp_123', rating: 'positive' });
    expect(feedbackPayloads[1]).toMatchObject({
      feedbackScene: 'work',
      rating: 'negative',
      reasonTags: ['technical_error'],
    });
  });

  it('prevents duplicate v2 events across StudioFreeGateCard, remix/win share, gallery 1-click skin strip, and Explore hero CTA', async () => {
    const sent: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { events?: Array<Record<string, unknown>> };
        sent.push(...(parsed.events ?? []));
        return Response.json({ ok: true });
      }),
    );
    configureTrackingV2(v2RuntimeConfig());

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);

    const sampleGame = {
      id: 'gold-miner',
      title: 'Gold Miner',
      description: 'Arcade classic',
      genre: 'arcade',
      style: 'pixel',
      setting: 'mine',
      multiplayer: false,
      maxPlayers: 1,
      status: 'published',
      cover: null,
      playUrl: '/play/gold-miner',
      plays: 10,
      likes: 2,
      dislikes: 0,
      reaction: 0,
      favorite: false,
      source: 'template',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    } as GameCard;

    const sampleTemplate: GameSkinTemplate = {
      id: 'gold-miner',
      orientation: 'landscape',
      skins: [
        { id: 'classic', name: 'Classic', thumb: 'classic.png', files: {} },
        { id: 'neon', name: 'Neon', thumb: 'neon.png', files: {} },
      ],
      params: [],
    };

    try {
      // 1a. StudioFreeGateCard with default view tracking: 1 element_viewed + 1 element_clicked with paired entry_id
      act(() => {
        root.render(
          createElement(StudioFreeGateCard, {
            pageName: 'creative_studio',
            studioId: 'game',
            modality: 'all',
            cloudCheckout: { modality: 'all', userPlan: 'free' },
            onManageSubscription: vi.fn(),
          }),
        );
      });
      const upgradeLink = container.querySelector<HTMLAnchorElement>('a.om-button')!;
      expect(upgradeLink).toBeTruthy();
      act(() => {
        upgradeLink.addEventListener('click', (e) => e.preventDefault(), { once: true });
        upgradeLink.click();
      });
      await flushTrackingV2();

      const gateViews1 = sent.filter((e) => e.event_name === 'element_viewed');
      const gateClicks1 = sent.filter((e) => e.event_name === 'element_clicked');
      expect(gateViews1).toHaveLength(1);
      expect(gateClicks1).toHaveLength(1);
      expect((gateViews1[0]!.properties as Record<string, unknown>).hook_id).toBe('free_limit_gate');
      expect((gateClicks1[0]!.properties as Record<string, unknown>).entry_id).toBe(
        (gateViews1[0]!.properties as Record<string, unknown>).entry_id,
      );

      // 1b. StudioFreeGateCard with suppressViewTracking=true (hosted inside an outer gate wrapper): 0 views + 1 click
      sent.length = 0;
      resetTrackingV2ForTests();
      configureTrackingV2(v2RuntimeConfig());
      act(() => {
        root.render(
          createElement(StudioFreeGateCard, {
            key: 'suppressed',
            pageName: 'creative_studio',
            studioId: 'design',
            modality: 'image',
            suppressViewTracking: true,
            cloudCheckout: { modality: 'image', userPlan: 'free' },
            onManageSubscription: vi.fn(),
          }),
        );
      });
      const upgradeLink2 = container.querySelector<HTMLAnchorElement>('a.om-button')!;
      act(() => {
        upgradeLink2.addEventListener('click', (e) => e.preventDefault(), { once: true });
        upgradeLink2.click();
      });
      await flushTrackingV2();
      expect(sent.filter((e) => e.event_name === 'element_viewed')).toHaveLength(0);
      expect(sent.filter((e) => e.event_name === 'element_clicked')).toHaveLength(1);

      // 2. GameRemixPanel cleared (win) card, panel Share, and GameRemixChatNote Share chained to
      // .om-sa-share-trigger inside an ACTIVE GameShareGuide (which invokes reportGameClick('game_share_guide', 'share_from_guide'))
      sent.length = 0;
      resetShareGuideMemoryForTests();
      resetGameSkinsForTest();
      startAgentEdit('copy-1', 'Make coins sparkle', 'custom', 'chat-1');
      finishAgentEdit('copy-1');
      const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 10,
        y: 10,
        top: 10,
        left: 10,
        right: 110,
        bottom: 42,
        width: 100,
        height: 32,
        toJSON: () => ({}),
      } as DOMRect);
      const shareTriggerClicked = vi.fn();
      const renderShareChain = (guideGameId: string) => {
        act(() => {
          root.render(
            createElement(
              'div',
              null,
              createElement(
                GameShareGuide,
                { gameId: guideGameId, eligible: true },
                createElement(
                  'button',
                  {
                    type: 'button',
                    className: 'om-sa-share-trigger',
                    onClick: shareTriggerClicked,
                  },
                  'Share',
                ),
              ),
              createElement(GameRemixPanel, {
                mode: 'copy',
                game: sampleGame,
                gameId: 'copy-1',
                title: 'My Gold Miner',
                template: sampleTemplate,
                selection: { skinId: 'neon', params: {} },
                cleared: { level: 1, score: 500, goal: 300 },
                onChangeSelection: vi.fn(),
                onShare: () => container.querySelector<HTMLButtonElement>('.om-sa-share-trigger')?.click(),
              }),
              createElement(GameRemixChatNote, {
                gameId: 'copy-1',
                chatId: 'chat-1',
                busy: false,
                onSend: vi.fn(),
                onShare: () => container.querySelector<HTMLButtonElement>('.om-sa-share-trigger')?.click(),
              }),
            ),
          );
        });
      };
      try {
        // 2a. Cleared win card Share with active GameShareGuide
        renderShareChain('copy-guide-1');
        expect(document.body.querySelector('.om-sa-share-guide-bubble')).toBeTruthy();
        const clearedShareBtn = container.querySelector<HTMLButtonElement>('[data-testid="remix-cleared"] button')!;
        expect(clearedShareBtn).toBeTruthy();
        act(() => clearedShareBtn.click());
        await flushTrackingV2();
        expect(shareTriggerClicked).toHaveBeenCalledTimes(1);
        expect(document.body.querySelector('.om-sa-share-guide-bubble')).toBeNull();
        const clearedClicks = sent.filter((e) => e.event_name === 'element_clicked');
        expect(clearedClicks).toHaveLength(1);
        expect((clearedClicks[0]!.properties as Record<string, unknown>).element).toBe('share');

        // 2b. Panel Share with active GameShareGuide
        sent.length = 0;
        renderShareChain('copy-guide-2');
        expect(document.body.querySelector('.om-sa-share-guide-bubble')).toBeTruthy();
        const panelShareBtn = container.querySelector<HTMLButtonElement>('[data-testid="remix-share"]')!;
        expect(panelShareBtn).toBeTruthy();
        act(() => panelShareBtn.click());
        await flushTrackingV2();
        expect(shareTriggerClicked).toHaveBeenCalledTimes(2);
        const panelClicks = sent.filter((e) => e.event_name === 'element_clicked');
        expect(panelClicks).toHaveLength(1);
        expect((panelClicks[0]!.properties as Record<string, unknown>).element).toBe('share');

        // 2c. GameRemixChatNote "Send to a friend" Share with active GameShareGuide
        sent.length = 0;
        renderShareChain('copy-guide-3');
        expect(document.body.querySelector('.om-sa-share-guide-bubble')).toBeTruthy();
        const chatNoteShareBtn = Array.from(
          container.querySelectorAll<HTMLButtonElement>('[data-testid="remix-agent-done"] button'),
        ).find((b) => b.textContent?.includes('Send to a friend'))!;
        expect(chatNoteShareBtn).toBeTruthy();
        act(() => chatNoteShareBtn.click());
        await flushTrackingV2();
        expect(shareTriggerClicked).toHaveBeenCalledTimes(3);
        const chatNoteClicks = sent.filter((e) => e.event_name === 'element_clicked');
        expect(chatNoteClicks).toHaveLength(1);
        expect((chatNoteClicks[0]!.properties as Record<string, unknown>).element).toBe('share');
      } finally {
        rectSpy.mockRestore();
        resetGameSkinsForTest();
        resetShareGuideMemoryForTests();
      }

      // 3. Gallery card one-click skin strip stops propagation to parent card cover click and emits exactly 1 v2 element_clicked (element: 'play')
      sent.length = 0;
      const parentTileClicked = vi.fn(() => {
        reportGameClick('game_market', 'open_game', sampleGame);
      });
      act(() => {
        root.render(
          createElement(
            'div',
            { onClick: parentTileClicked },
            createElement(GameSkinStrip, {
              template: sampleTemplate,
              onOpen: () => {
                reportGameRemixClick('skin_option', sampleGame, 'open');
                reportGameClick('game_market', 'open_game', sampleGame);
              },
            }),
          ),
        );
      });
      const stripBtn = container.querySelector<HTMLButtonElement>('[data-testid="remix-strip-open"]')!;
      expect(stripBtn).toBeTruthy();
      act(() => stripBtn.click());
      await flushTrackingV2();
      expect(parentTileClicked).not.toHaveBeenCalled();
      const skinClicks = sent.filter((e) => e.event_name === 'element_clicked');
      expect(skinClicks).toHaveLength(1);
      expect((skinClicks[0]!.properties as Record<string, unknown>)).toMatchObject({
        page: 'studio',
        area: 'game_gallery',
        element: 'play',
        work_id: 'gold-miner',
      });

      // 4. Leaderboard chained handlers: open skips duplicate reportGameClick ({ fromLeaderboard: true }) and remix emits 1 click
      sent.length = 0;
      const board = { id: 'market_trends', data: 'live' as const };
      const playShowcaseGame = (game: GameCard, options?: { fromLeaderboard?: boolean }) => {
        if (!options?.fromLeaderboard) reportGameClick('game_market', 'open_game', game);
      };
      reportLeaderboardClick(board, 1, sampleGame);
      playShowcaseGame(sampleGame, { fromLeaderboard: true });
      reportLeaderboardRemix(board, 2, sampleGame);
      await flushTrackingV2();
      const leaderboardClicks = sent.filter((e) => e.event_name === 'element_clicked');
      expect(leaderboardClicks).toHaveLength(2);
      expect(leaderboardClicks[0]!.properties).toMatchObject({
        page: 'studio',
        area: 'game_gallery',
        element: 'play',
        position: 1,
        work_id: 'gold-miner',
      });
      expect(leaderboardClicks[1]!.properties).toMatchObject({
        page: 'studio',
        area: 'game_gallery',
        element: 'remix',
        position: 2,
        work_id: 'gold-miner',
      });

      // 5. ExploreBlackFridayHero emits 1 element_viewed on mount, 1 element_clicked on CTA click, and pairs href handoff params
      sent.length = 0;
      resetTrackingV2ForTests();
      configureTrackingV2(v2RuntimeConfig());
      act(() => {
        root.render(createElement(ExploreBlackFridayHero, { active: true }));
      });
      const heroCta = container.querySelector<HTMLAnchorElement>('[data-bf-hero] a[href]')!;
      expect(heroCta).toBeTruthy();
      act(() => {
        heroCta.addEventListener('click', (e) => e.preventDefault(), { once: true });
        heroCta.click();
      });
      await flushTrackingV2();
      const heroViews = sent.filter((e) => e.event_name === 'element_viewed');
      const heroClicks = sent.filter((e) => e.event_name === 'element_clicked');
      expect(heroViews).toHaveLength(1);
      expect(heroClicks).toHaveLength(1);
      const heroEntryId = String((heroViews[0]!.properties as Record<string, unknown>).entry_id);
      const heroUrl = new URL(heroCta.getAttribute('href')!, 'https://app.open-design.ai');
      expect(heroUrl.searchParams.get('hook_id')).toBe('campaign_cta');
      expect(heroUrl.searchParams.get('entry_id')).toBe(heroEntryId);
      expect((heroViews[0]!.properties as Record<string, unknown>)).toMatchObject({
        page: 'explore',
        area: 'hero',
        element: 'banner',
        hook_id: 'campaign_cta',
      });
      expect((heroClicks[0]!.properties as Record<string, unknown>)).toMatchObject({
        page: 'explore',
        area: 'hero',
        element: 'cta_primary',
        hook_id: 'campaign_cta',
        entry_id: heroEntryId,
      });
    } finally {
      act(() => root.unmount());
    }
  });
});
