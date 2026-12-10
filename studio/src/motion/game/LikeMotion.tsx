import { useEffect, useState } from 'react';
import { RemixIcon } from '../../icons/RemixIcons';
import './likeMotion.css';

/**
 * Shared motion for every Like control in Game Studio (community cards, the community post page and the game feed).
 * Press: the control dips to `--motion-scale-press` and springs back. Icon: the outline and filled thumbs crossfade, and a
 * like added by this reader pops to `--motion-scale-pop`. Count: the old number rolls out and the new one rolls in, up
 * for a like and down for an undo, in tabular figures so the control keeps its width. Reduced motion keeps only the
 * instant state change.
 */

/** Class for the Like button itself: a short press-in that springs back on release. */
export const LIKE_PRESS_CLASS = 'om-like-press';

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function readReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

/** Whether the reader asked for reduced motion, following changes to the setting. */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(readReducedMotion);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(REDUCED_MOTION_QUERY);
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);
  return reduced;
}

/**
 * The thumbs-up glyph of a Like control. `pop` counts the likes this reader has just added: each new positive value
 * plays the pop once, alternating two identical keyframes so it restarts without remounting the icon (which would skip
 * the fill crossfade). Zero means no pop.
 */
export function LikeIcon({ liked, size, pop = 0, className }: { liked: boolean; size: number; pop?: number; className?: string }) {
  const reduced = usePrefersReducedMotion();
  const popPhase = !reduced && pop > 0 ? (pop % 2 === 1 ? 'a' : 'b') : undefined;
  return (
    <span
      className={className ? `om-like-icon ${className}` : 'om-like-icon'}
      data-liked={liked || undefined}
      data-pop={popPhase}
      aria-hidden="true"
    >
      <RemixIcon name="thumb-up-line" size={size} className="om-like-icon-line" />
      <RemixIcon name="thumb-up-fill" size={size} className="om-like-icon-fill" />
    </span>
  );
}

type RollState = {
  value: number;
  text: string;
  liked: boolean;
  identity: string | undefined;
  previous: string | null;
  direction: 'up' | 'down';
  sequence: number;
};

/**
 * A like count that rolls to its new value. It rolls only when the count changes together with `liked`, i.e. the
 * reader liked or took back a like; a count that changes for another reason (a server refresh) or with a new
 * `identity` (the feed moving to another game) is swapped in place. The outgoing number is drawn from `data-prev` by
 * CSS, so the element's text is always just the current count, and the roll state is cleared when the animation ends
 * so the outgoing number leaves the accessibility tree. Reduced motion never starts a roll.
 */
export function RollingCount({ value, text, liked, identity, className, title }: {
  value: number; text: string; liked: boolean; identity?: string; className?: string; title?: string;
}) {
  const reduced = usePrefersReducedMotion();
  const [roll, setRoll] = useState<RollState>(() => ({ value, text, liked, identity, previous: null, direction: 'up', sequence: 0 }));
  if (roll.text !== text || roll.liked !== liked || roll.identity !== identity) {
    const rolls = !reduced && roll.identity === identity && roll.liked !== liked && roll.text !== text;
    setRoll({
      value,
      text,
      liked,
      identity,
      previous: rolls ? roll.text : null,
      direction: value >= roll.value ? 'up' : 'down',
      sequence: rolls ? roll.sequence + 1 : roll.sequence,
    });
  }
  const rolling = !reduced && roll.previous !== null;
  const settle = () => setRoll(current => (current.previous === null ? current : { ...current, previous: null }));
  return (
    <span
      key={roll.sequence}
      className={className ? `om-like-count ${className}` : 'om-like-count'}
      title={title}
      data-roll={rolling ? roll.direction : undefined}
      data-prev={rolling ? roll.previous ?? undefined : undefined}
    >
      <span className="om-like-count-value" onAnimationEnd={settle}>{text}</span>
    </span>
  );
}
