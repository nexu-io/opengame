import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { GameCard } from '../../../../shared/game-contract';
import { AssetHoverVideo } from '../AssetHoverVideo';
import { gamePreviewUrl } from './gamePreviewUrl';
import {
  HOVER_AUTOPLAY_DELAY_MS,
  MAX_CONCURRENT_PREVIEWS,
  VIEWPORT_AFTER_SCROLL_DELAY_MS,
  VIEWPORT_AUTOPLAY_DELAY_MS,
  VIEWPORT_PREVIEW_SCROLL_SETTLE_MS,
  VIEWPORT_STAGGER_STEP_MS,
  useGameCardPreviews,
} from './useGameCardPreviews';

export {
  HOVER_AUTOPLAY_DELAY_MS,
  MAX_CONCURRENT_PREVIEWS,
  VIEWPORT_AFTER_SCROLL_DELAY_MS,
  VIEWPORT_AUTOPLAY_DELAY_MS,
  VIEWPORT_PREVIEW_SCROLL_SETTLE_MS,
  VIEWPORT_STAGGER_STEP_MS,
};

/** Spreads portrait games through the list (one after every two landscape games) so both orientations show up together. */
export function interleavePortrait(list: GameCard[]): GameCard[] {
  const portrait = list.filter(game => game.orientation === 'portrait');
  const others = list.filter(game => game.orientation !== 'portrait');
  if (!portrait.length || !others.length) return list;
  const mixed: GameCard[] = [];
  others.forEach((game, index) => {
    mixed.push(game);
    if (index % 2 === 1 && portrait.length) mixed.push(portrait.shift()!);
  });
  return [...mixed, ...portrait];
}

function getCoverAspectRatio(game: GameCard) {
  return game.orientation === 'portrait' ? 3 / 4 : 16 / 9;
}

/** Places each cover in the shortest column using its declared game orientation. */
export function GameMasonry({
  games,
  render,
  active = true,
  minColumn = 260,
  gap = 12,
  className = 'om-game-masonry',
  columnClassName = 'om-game-masonry-column',
}: {
  games: GameCard[];
  render: (game: GameCard, coverAspectRatio: number, preview: ReactNode) => ReactNode;
  active?: boolean;
  minColumn?: number;
  gap?: number;
  className?: string;
  columnClassName?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => {
      const next = element.clientWidth;
      if (next > 0) setWidth(prev => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const next = entry?.contentRect.width ?? element.clientWidth;
      if (next > 0) setWidth(prev => (prev === next ? prev : next));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const count = Math.max(1, Math.floor(((width || minColumn * 2) + gap) / (minColumn + gap)));
  const columns = useMemo(() => {
    const column = width ? (width - gap * (count - 1)) / count : minColumn;
    const lists: GameCard[][] = Array.from({ length: count }, () => []);
    const heights = Array(count).fill(0) as number[];
    for (const game of games) {
      const shortest = heights.indexOf(Math.min(...heights));
      lists[shortest].push(game);
      heights[shortest] += column / getCoverAspectRatio(game) + gap;
    }
    return lists;
  }, [games, count, width, minColumn, gap]);

  const { activePreviewSet, pointerHandlers } = useGameCardPreviews({
    containerRef: box,
    active,
    observeKey: columns,
  });

  return (
    <div
      ref={box}
      className={className}
      {...pointerHandlers}
    >
      {columns.map((list, index) => (
        <div key={index} className={columnClassName}>
          {list.map(game => {
            const src = active && game.source !== 'mine' && activePreviewSet.has(game.id)
              ? gamePreviewUrl(game.id)
              : undefined;
            return render(game, getCoverAspectRatio(game), src && (
              <AssetHoverVideo
                src={src}
                className="pointer-events-none absolute inset-0 block h-full w-full object-cover"
              />
            ));
          })}
        </div>
      ))}
    </div>
  );
}
