import { useEffect, useRef, useState, type RefObject } from 'react';

const NO_CLIPS: ReadonlyMap<string, number> = new Map();
const PRIORITY_ORDER: Record<string, number> = { high: 0, auto: 1, low: 2 };
const WAVE_DELAY_MS: Record<'high' | 'auto' | 'low', number> = {
  high: 300,
  auto: 550,
  low: 820,
};

function staggerDelayMs(rank: number, tier: 'high' | 'auto' | 'low'): number {
  if (rank <= 0) return 0;
  return WAVE_DELAY_MS[tier];
}

function sameSlotKeys(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const key of a.keys()) {
    if (!b.has(key)) return false;
  }
  return true;
}

export function usePromoPlayback(dialog: RefObject<HTMLDialogElement | null>, open: boolean) {
  const [playable, setPlayable] = useState<ReadonlyMap<string, number>>(NO_CLIPS);

  useEffect(() => {
    if (!open || !dialog.current || typeof IntersectionObserver === 'undefined') {
      setPlayable(NO_CLIPS);
      return;
    }
    const visible = new Map<string, { src: string; rank: number }>();
    let activeBySrc = new Map<string, string>();
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const connection = (navigator as Navigator & { connection?: EventTarget & { saveData?: boolean } }).connection;
    const update = () => {
      if (document.hidden || motion.matches || connection?.saveData) {
        activeBySrc = new Map();
        setPlayable(prev => (prev.size === 0 ? prev : NO_CLIPS));
        return;
      }
      // During a rail loop, two copies of the same clip can be visible at once.
      // Preserve whichever slot is already playing a source so scrolling rails do not tear down and re-fetch active clips.
      const slotBySource = new Map<string, { slot: string; rank: number }>();
      for (const [src, prevSlot] of activeBySrc) {
        const entry = visible.get(prevSlot);
        if (entry && entry.src === src) {
          slotBySource.set(src, { slot: prevSlot, rank: entry.rank });
        }
      }
      for (const [slot, entry] of visible) {
        if (!slotBySource.has(entry.src)) {
          slotBySource.set(entry.src, { slot, rank: entry.rank });
        }
      }
      const nextActiveBySrc = new Map<string, string>();
      const ordered = [...slotBySource.entries()]
        .sort((a, b) => a[1].rank - b[1].rank);
      const next = new Map<string, number>();
      ordered.forEach(([src, info], index) => {
        nextActiveBySrc.set(src, info.slot);
        next.set(info.slot, index);
      });
      activeBySrc = nextActiveBySrc;
      setPlayable(prev => (sameSlotKeys(prev, next) ? prev : next));
    };
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const dataset = (entry.target as HTMLElement).dataset;
        const slot = dataset.promoSlot;
        const src = dataset.promoSrc;
        if (!slot || !src) continue;
        if (entry.isIntersecting && entry.intersectionRatio >= 0.1) {
          const rank = PRIORITY_ORDER[dataset.promoTier ?? 'auto'] ?? 1;
          visible.set(slot, { src, rank });
        } else {
          visible.delete(slot);
        }
      }
      update();
    }, { threshold: 0.1 });
    dialog.current.querySelectorAll('[data-promo-slot]').forEach(slot => observer.observe(slot));
    document.addEventListener('visibilitychange', update);
    motion.addEventListener('change', update);
    connection?.addEventListener('change', update);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', update);
      motion.removeEventListener('change', update);
      connection?.removeEventListener('change', update);
    };
  }, [dialog, open]);

  return playable;
}

function attachPromoVideo(video: HTMLVideoElement | null) {
  if (!video) return;
  video.src = video.dataset.src!;
  return () => {
    video.pause();
    video.removeAttribute('src');
    video.load();
  };
}

export function PromoClip({ src, slot, playable, priority = 'auto', tier, staggerRank = 0 }: {
  src: string;
  slot: string;
  playable: boolean;
  priority?: 'high' | 'auto' | 'low';
  tier?: 'high' | 'auto' | 'low';
  staggerRank?: number;
}) {
  const poster = src.replace(/\.(mp4|webm)$/, '-poster.webp');
  const image = useRef<HTMLImageElement>(null);
  const [painted, setPainted] = useState(false);
  const [failed, setFailed] = useState(false);
  const effectiveTier = tier ?? priority;
  const staggerRankRef = useRef(staggerRank);
  staggerRankRef.current = staggerRank;

  useEffect(() => {
    if (!playable || painted || !image.current) return;
    const preview = image.current;
    let cancelled = false;
    let frame = 0;
    let timer = 0;
    // Leave at least two paints before attaching the leading clip, and schedule secondary clips via timers
    // (not per-clip rAF loops) so opening avoids both a simultaneous decoder burst and idle rAF spin.
    const afterDecode = () => {
      if (cancelled) return;
      const delayMs = staggerDelayMs(staggerRankRef.current, effectiveTier);
      if (delayMs <= 0) {
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => {
            if (!cancelled) setPainted(true);
          });
        });
        return;
      }
      timer = window.setTimeout(() => {
        if (!cancelled) setPainted(true);
      }, delayMs);
    };
    const decode = () => { void preview.decode().then(afterDecode, afterDecode); };
    if (preview.complete) decode();
    else {
      preview.addEventListener('load', decode, { once: true });
      preview.addEventListener('error', afterDecode, { once: true });
    }
    return () => {
      cancelled = true;
      preview.removeEventListener('load', decode);
      preview.removeEventListener('error', afterDecode);
      cancelAnimationFrame(frame);
      if (timer) window.clearTimeout(timer);
    };
  }, [effectiveTier, playable, painted]);

  return (
    <div className="om-epm-clip" data-promo-slot={slot} data-promo-src={src} data-promo-tier={tier ?? priority}>
      {playable && painted && !failed ? (
        <video
          ref={attachPromoVideo}
          data-src={src}
          poster={poster}
          preload="none"
          muted
          loop
          playsInline
          autoPlay
          disablePictureInPicture
          disableRemotePlayback
          onError={() => setFailed(true)}
        />
      ) : (
        <img
          ref={image}
          src={poster}
          alt=""
          decoding="async"
          fetchPriority={priority}
          loading={priority === 'low' ? 'lazy' : 'eager'}
        />
      )}
    </div>
  );
}
