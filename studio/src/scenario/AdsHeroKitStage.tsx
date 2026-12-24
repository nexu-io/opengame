import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { useI18n } from '../i18n/I18n';

type SlotMeta = {
  labelKey: string;
  ratio: string;
};

type KitCase = {
  id: string;
  labelKey: string;
  sourceLabelKey?: string;
  srcImg: string;
  video?: string;
  videoPoster?: string;
  reelImg?: string;
  pdpImg?: string;
  pdpVideo?: string;
  pdpPoster?: string;
  bannerImg: string;
  feedImg: string;
  shelfImg: string;
  infoImg: string;
  slotMeta?: readonly [SlotMeta, SlotMeta, SlotMeta, SlotMeta, SlotMeta, SlotMeta];
};

const AUTO_CYCLE_MS = 4500;

export const KIT_CASES: readonly KitCase[] = [
  {
    id: 'white-musk',
    labelKey: 'White Musk Lotion',
    srcImg: 'https://r.open-design.ai/files/24d364cc5f8445cd5e211a92c1dcdbef49d6773dfb7498fe13141b39598d6f7c',
    video: 'https://r.open-design.ai/files/7591d439da0258f4d9efefc4fb1b11fa3366cede8e9d4e4a9162d0e6c9c8d603',
    videoPoster: 'https://r.open-design.ai/files/689995a547bc0eb8ae3e134e675c4920735d3480f064d7026a99d64458c2ba42',
    pdpImg: 'https://r.open-design.ai/files/3c401da72619df1081eb991c0e9753f8dedb69fe482405724cd9320e5cfdf722',
    bannerImg: 'https://r.open-design.ai/files/9b257b55f0392fbb0596dfa7d70563a023c280eb3e0ae2cf1307c001802edec8',
    feedImg: 'https://r.open-design.ai/files/b7a0eed9149125e703abd0758a655997819f0d6bd7e26481f38ced135cb878fd',
    shelfImg: 'https://r.open-design.ai/files/0aa62ef1cb3f89485264bd8c7c9574edb4722c6b52928af951075d19ecf85639',
    infoImg: 'https://r.open-design.ai/files/8b28a232a048c77092b2619f82637191ada7e25a4e11d46c93f690e520662fcb',
  },
  {
    id: 'bo-h100',
    labelKey: 'Beoplay H100',
    srcImg: 'https://r.open-design.ai/files/7a8909c4e724a4f45c263690a299c9885aecadd12cf9e0ff54562c83b7c5c242',
    reelImg: 'https://r.open-design.ai/files/ce53c34b21bbb3431434cae9fee5112b4cd6eda888ea083c2a0da293d464fde2',
    pdpVideo: 'https://r.open-design.ai/files/57624a59b2daf9108c0b78150d3659007b17ae9905f60d7a4fa295227a1d82f0',
    pdpPoster: 'https://r.open-design.ai/files/e45532b0fa29770f9cf07c7ca45020824514072855f6b4aaf5ee26ade570bd1d',
    bannerImg: 'https://r.open-design.ai/files/1e20a51eeac831a8251e3aa4c58b934023fe0b069f23ee4b2f7c28e99a219ebb',
    feedImg: 'https://r.open-design.ai/files/adf41e7fe273cfa0a4725fffb46b620ae33c777a693ad667ca53535d87e0ef49',
    shelfImg: 'https://r.open-design.ai/files/12f3bdba5291ea9a07d3f146c7acac7f0da88fbeba3d50d004f748b70dec77bf',
    infoImg: 'https://r.open-design.ai/files/87c47c5a01f1e0789b850b567aefa95587c69bda518e891f871eb5f38f770062',
  },
  {
    id: 'atelier-nom-jacket',
    labelKey: 'Chore 04 Jacket',
    srcImg: 'https://r.open-design.ai/files/7f066243e00caa49ee5a61c6208d67f54595fe0ced91c5748ecfcdebc84826ce',
    video: 'https://r.open-design.ai/files/19a66f44842c12095318dc506b81bb8a2d596f693551712040d44704b58f7577',
    videoPoster: 'https://r.open-design.ai/files/a9dc7ced843bff9a2f8cd6eae0774381d80164fcaeede1fbe7cd9b023682d414',
    pdpImg: 'https://r.open-design.ai/files/82b9e0369925249c0965bd67e20c892d02e9ec896396ff4e83f2acefb2531a9f',
    bannerImg: 'https://r.open-design.ai/files/5c7171ab9176cdda17c0f2d88bc8538a6e4a7e91cb201f886740ceff4d06fe96',
    feedImg: 'https://r.open-design.ai/files/c2bbf1b2fa764afe7642952163bcc0437d8085214b0573ff14af306b8cbd092d',
    shelfImg: 'https://r.open-design.ai/files/fa6614398d07851c26ec8511507c21145bac136ad5806e19c5ceb5b4ef2f6470',
    infoImg: 'https://r.open-design.ai/files/2ddc764b2dae44c07c4eac88d31b52d09856341595ed32bdb4a13aadd51a0d95',
  },
];

const prewarmedImageUrls = new Set<string>();

function getIdlePrewarmUrls(): string[] {
  const urls: string[] = [];
  for (const item of KIT_CASES.slice(1)) {
    for (const url of [
      item.reelImg,
      item.videoPoster,
      item.pdpImg,
      item.pdpPoster,
      item.bannerImg,
      item.feedImg,
      item.shelfImg,
      item.infoImg,
    ]) {
      if (url) urls.push(url);
    }
  }
  return urls;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

const DEFAULT_SLOT_META: readonly [SlotMeta, SlotMeta, SlotMeta, SlotMeta, SlotMeta, SlotMeta] = [
  { labelKey: 'TikTok Reel', ratio: '9:16' },
  { labelKey: 'Storefront PDP', ratio: '16:9' },
  { labelKey: 'X / Email Banner', ratio: '1.91:1' },
  { labelKey: 'IG / Meta Feed', ratio: '4:5' },
  { labelKey: 'Shelf Main Shot', ratio: '1:1' },
  { labelKey: 'Feature Callout', ratio: '1:1' },
];

const APPAREL_SLOT_META: readonly [SlotMeta, SlotMeta, SlotMeta, SlotMeta, SlotMeta, SlotMeta] = [
  { labelKey: 'UGC Try-On Reel', ratio: '9:16' },
  { labelKey: 'Storefront PDP', ratio: '16:9' },
  { labelKey: 'Campaign Banner', ratio: '21:9' },
  { labelKey: 'IG Lookbook', ratio: '4:5' },
  { labelKey: 'Studio Flat-Lay', ratio: '1:1' },
  { labelKey: 'Craft Detail', ratio: '1:1' },
];

const TECH_SLOT_META: readonly [SlotMeta, SlotMeta, SlotMeta, SlotMeta, SlotMeta, SlotMeta] = [
  { labelKey: 'Mobile Page', ratio: '9:16' },
  { labelKey: 'Launch Film', ratio: '16:9' },
  { labelKey: 'Editorial Banner', ratio: '21:9' },
  { labelKey: 'IG Feed · Ad', ratio: '4:5' },
  { labelKey: 'Product Ad', ratio: '1:1' },
  { labelKey: 'Acoustic Specs', ratio: '1:1' },
];

export function AdsHeroKitStage({
  active = true,
  onActiveCaseChange,
}: {
  active?: boolean;
  onActiveCaseChange?: (caseId: string) => void;
}) {
  const { t } = useI18n();

  const [caseIdx, setCaseIdx] = useState(0);
  const [introExpanded, setIntroExpanded] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [dockHovered, setDockHovered] = useState(false);
  const [fading, setFading] = useState(false);
  const stageBlockRef = useRef<HTMLDivElement | null>(null);
  const activeProgRef = useRef<HTMLElement | null>(null);
  const activeVideoRef = useRef<HTMLVideoElement | null>(null);
  const fadeTimerRef = useRef<number | null>(null);

  const expanded = introExpanded || hovered || pinned;
  const activeCase = KIT_CASES[caseIdx] ?? KIT_CASES[0];
  const reducedMotion = prefersReducedMotion();
  const shouldAutoPlayVideo = active && !reducedMotion;
  const heroFetchPriority = active ? 'high' : 'low';

  useEffect(() => {
    onActiveCaseChange?.(activeCase.id);
  }, [activeCase.id, onActiveCaseChange]);

  // Auto-unfold smoothly whenever entering / switching into Ads Studio
  useEffect(() => {
    if (!active) {
      setIntroExpanded(false);
      setHovered(false);
      setPinned(false);
      return;
    }
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timer = window.setTimeout(
      () => {
        setIntroExpanded(true);
      },
      reducedMotion ? 0 : 220,
    );
    return () => window.clearTimeout(timer);
  }, [active]);

  // Once the user takes an active action (pointer outside stage, scroll, typing), hand control back to hover
  useEffect(() => {
    if (!introExpanded) return;
    const releaseIntro = () => setIntroExpanded(false);
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && stageBlockRef.current?.contains(target)) return;
      releaseIntro();
    };
    const onKeyDown = () => releaseIntro();
    const onScroll = () => releaseIntro();

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('wheel', onScroll, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true, capture: true });
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('wheel', onScroll);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [introExpanded]);

  const slotMeta =
    activeCase.slotMeta ??
    (activeCase.id === 'atelier-nom-jacket'
      ? APPAREL_SLOT_META
      : activeCase.id === 'bo-h100'
        ? TECH_SLOT_META
        : DEFAULT_SLOT_META);

  useEffect(() => {
    if (!pinned) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPinned(false);
        setHovered(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pinned]);

  const transitionToCase = useCallback((nextIdx: number) => {
    const safeIdx = (nextIdx + KIT_CASES.length) % KIT_CASES.length;
    if (fadeTimerRef.current !== null) {
      window.clearTimeout(fadeTimerRef.current);
    }
    setFading(true);
    fadeTimerRef.current = window.setTimeout(() => {
      setCaseIdx(safeIdx);
      setFading(false);
      fadeTimerRef.current = null;
    }, 115);
  }, []);

  useEffect(() => {
    return () => {
      if (fadeTimerRef.current !== null) {
        window.clearTimeout(fadeTimerRef.current);
      }
    };
  }, []);

  // Pause/resume hero showcase video across route activation and tab visibility changes
  useEffect(() => {
    const syncPlayback = () => {
      const videoEl = activeVideoRef.current;
      if (!videoEl) return;
      if (!shouldAutoPlayVideo || document.hidden) {
        videoEl.pause();
      } else {
        const playAttempt = videoEl.play();
        if (playAttempt && typeof playAttempt.catch === 'function') {
          playAttempt.catch(() => {
            // fail-open: browser autoplay policy or background-tab suspension may reject decorative hero video playback
          });
        }
      }
    };

    syncPlayback();
    document.addEventListener('visibilitychange', syncPlayback);
    return () => {
      document.removeEventListener('visibilitychange', syncPlayback);
    };
  }, [shouldAutoPlayVideo, activeCase.video, activeCase.pdpVideo]);

  // Gently pre-warm Case 2/3 WebP images and posters during browser idle time (never videos)
  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (connection?.saveData) return;

    let idleHandle: number | null = null;
    const warmStaticImages = () => {
      for (const url of getIdlePrewarmUrls()) {
        if (prewarmedImageUrls.has(url)) continue;
        prewarmedImageUrls.add(url);
        const img = new Image();
        img.decoding = 'async';
        img.src = url;
      }
    };

    const delayTimer = window.setTimeout(() => {
      if (typeof window.requestIdleCallback === 'function') {
        idleHandle = window.requestIdleCallback(warmStaticImages, { timeout: 2500 });
      } else {
        warmStaticImages();
      }
    }, 1500);

    return () => {
      window.clearTimeout(delayTimer);
      if (idleHandle !== null && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleHandle);
      }
    };
  }, [active]);

  // Quiet auto-cycle while stacked; pauses immediately when inactive, expanded, or hovering thumbnails
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (prefersReducedMotion()) return;

    if (!active || expanded || dockHovered) {
      if (activeProgRef.current) activeProgRef.current.style.width = '0%';
      return;
    }

    let rafId = 0;
    let startTime = performance.now();

    const tick = (now: number) => {
      if (document.hidden) {
        startTime = now;
        rafId = window.requestAnimationFrame(tick);
        return;
      }
      const pct = Math.min(100, ((now - startTime) / AUTO_CYCLE_MS) * 100);
      if (activeProgRef.current) {
        activeProgRef.current.style.width = `${pct}%`;
      }
      if (pct >= 100) {
        transitionToCase(caseIdx + 1);
        return;
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [active, caseIdx, expanded, dockHovered, transitionToCase]);

  const handleEnter = () => {
    setIntroExpanded(false);
    setHovered(true);
  };
  const handleLeave = () => {
    setIntroExpanded(false);
    setHovered(false);
  };
  const handlePinFromMaterial = () => {
    setIntroExpanded(false);
    setPinned(true);
  };
  const handleCollapsePinned = () => {
    setIntroExpanded(false);
    setPinned(false);
    setHovered(false);
  };

  return (
    <div ref={stageBlockRef} className="om-kit-stage-block">
      <div className="om-kit-stage-scaler">
        <div
          className="om-kit-stage"
          data-phase={expanded ? 'expanded' : 'stacked'}
          data-pinned={pinned ? 'true' : undefined}
          role="region"
          aria-label={t('6-piece full-channel marketing kit showcase')}
          onMouseEnter={handleEnter}
          onMouseLeave={handleLeave}
        >
          <div className={`om-kit-inner${fading ? ' is-fading' : ''}`}>
            <div className="om-kit-source-mini" onClick={handlePinFromMaterial}>
              <div className="om-kit-source-chip">
                <div className="om-kit-source-thumb">
                  <img
                    src={activeCase.srcImg}
                    alt=""
                    decoding="async"
                    fetchPriority={heroFetchPriority}
                    draggable={false}
                  />
                </div>
                <span className="om-kit-source-lbl">
                  {t(activeCase.sourceLabelKey ?? 'Source photo')}
                </span>
              </div>
              <div className="om-kit-mini-arrow" aria-hidden="true">→</div>
            </div>

            <div className="om-kit-deck">
              <div className="om-kit-piece" data-slot="0" onClick={handlePinFromMaterial}>
                <div className="om-kit-media-box">
                  {activeCase.video ? (
                    <video
                      ref={activeVideoRef}
                      key={activeCase.video}
                      src={activeCase.video}
                      poster={activeCase.videoPoster}
                      autoPlay={shouldAutoPlayVideo}
                      loop
                      muted
                      playsInline
                      preload={active ? 'metadata' : 'none'}
                    />
                  ) : (
                    <img
                      src={activeCase.reelImg}
                      alt=""
                      decoding="async"
                      fetchPriority={heroFetchPriority}
                      draggable={false}
                    />
                  )}
                </div>
                <div className="om-kit-piece-meta">
                  <span className="om-kit-ch">{t(slotMeta[0].labelKey)}</span>
                  <span className="om-kit-ratio">{slotMeta[0].ratio}</span>
                </div>
              </div>

              <div className="om-kit-piece" data-slot="1" onClick={handlePinFromMaterial}>
                <div className="om-kit-media-box">
                  {activeCase.pdpVideo ? (
                    <video
                      ref={activeVideoRef}
                      key={activeCase.pdpVideo}
                      src={activeCase.pdpVideo}
                      poster={activeCase.pdpPoster}
                      autoPlay={shouldAutoPlayVideo}
                      loop
                      muted
                      playsInline
                      preload={active ? 'metadata' : 'none'}
                    />
                  ) : (
                    <img
                      src={activeCase.pdpImg}
                      alt=""
                      decoding="async"
                      fetchPriority={heroFetchPriority}
                      draggable={false}
                    />
                  )}
                </div>
                <div className="om-kit-piece-meta">
                  <span className="om-kit-ch">{t(slotMeta[1].labelKey)}</span>
                  <span className="om-kit-ratio">{slotMeta[1].ratio}</span>
                </div>
              </div>

              <div className="om-kit-piece" data-slot="2" onClick={handlePinFromMaterial}>
                <div className="om-kit-media-box">
                  <img
                    src={activeCase.bannerImg}
                    alt=""
                    decoding="async"
                    fetchPriority={heroFetchPriority}
                    draggable={false}
                  />
                </div>
                <div className="om-kit-piece-meta">
                  <span className="om-kit-ch">{t(slotMeta[2].labelKey)}</span>
                  <span className="om-kit-ratio">{slotMeta[2].ratio}</span>
                </div>
              </div>

              <div className="om-kit-piece" data-slot="3" onClick={handlePinFromMaterial}>
                <div className="om-kit-media-box">
                  <img
                    src={activeCase.feedImg}
                    alt=""
                    decoding="async"
                    fetchPriority={heroFetchPriority}
                    draggable={false}
                  />
                </div>
                <div className="om-kit-piece-meta">
                  <span className="om-kit-ch">{t(slotMeta[3].labelKey)}</span>
                  <span className="om-kit-ratio">{slotMeta[3].ratio}</span>
                </div>
              </div>

              <div className="om-kit-piece" data-slot="4" onClick={handlePinFromMaterial}>
                <div className="om-kit-media-box">
                  <img
                    src={activeCase.shelfImg}
                    alt=""
                    decoding="async"
                    fetchPriority={heroFetchPriority}
                    draggable={false}
                  />
                </div>
                <div className="om-kit-piece-meta">
                  <span className="om-kit-ch">{t(slotMeta[4].labelKey)}</span>
                  <span className="om-kit-ratio">{slotMeta[4].ratio}</span>
                </div>
              </div>

              <div className="om-kit-piece" data-slot="5" onClick={handlePinFromMaterial}>
                <div className="om-kit-media-box">
                  <img
                    src={activeCase.infoImg}
                    alt=""
                    decoding="async"
                    fetchPriority={heroFetchPriority}
                    draggable={false}
                  />
                </div>
                <div className="om-kit-piece-meta">
                  <span className="om-kit-ch">{t(slotMeta[5].labelKey)}</span>
                  <span className="om-kit-ratio">{slotMeta[5].ratio}</span>
                </div>
              </div>
            </div>
          </div>

          <div className="om-kit-stack-hint" aria-hidden="true">
            {t('Hover to unfold')}
          </div>

          {pinned && (
            <Button
              variant="plain"
              type="button"
              className="om-kit-collapse-btn"
              onClick={event => {
                event.stopPropagation();
                handleCollapsePinned();
              }}
            >
              {t('Collapse')}
            </Button>
          )}
        </div>
      </div>

      {/* Micro Product Thumbnail Dock + Quiet Auto-Cycle Progress */}
      <div
        className="om-kit-thumb-dock"
        role="tablist"
        aria-label={t('Switch sample kit')}
        onMouseEnter={() => setDockHovered(true)}
        onMouseLeave={() => setDockHovered(false)}
      >
        {KIT_CASES.map((item, idx) => {
          const isActive = idx === caseIdx;
          const label = t(item.labelKey);
          return (
            <Button
              variant="plain"
              key={item.id}
              type="button"
              role="tab"
              className="om-kit-thumb-btn"
              aria-selected={isActive}
              aria-label={label}
              data-active={isActive ? 'true' : 'false'}
              onClick={() => {
                if (idx !== caseIdx) transitionToCase(idx);
              }}
            >
              <span className="om-kit-thumb-img">
                <img
                  src={item.srcImg}
                  alt=""
                  decoding="async"
                  fetchPriority={isActive && active ? 'high' : 'low'}
                  draggable={false}
                />
              </span>
              <span className="om-kit-thumb-tip" aria-hidden="true">{label}</span>
              <span className="om-kit-thumb-prog" aria-hidden="true">
                <i ref={isActive ? activeProgRef : undefined} />
              </span>
            </Button>
          );
        })}
      </div>
    </div>
  );
}
