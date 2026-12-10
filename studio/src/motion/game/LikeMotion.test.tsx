// @vitest-environment happy-dom
import { act, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CommunityLikeButton } from './GameCommunityFeed';
import { LIKE_PRESS_CLASS, LikeIcon, RollingCount } from './LikeMotion';
import type { CommunityFeedItem } from './gameCommunityFeedData';

vi.mock('../tracking', () => ({ trackMotion: vi.fn(async () => 'queued') }));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let reducedMotion = false;

const click = (node: Element) => act(() => { node.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
const render = (node: ReactNode) => act(() => { root.render(node); });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  reducedMotion = false;
  vi.spyOn(window, 'matchMedia').mockImplementation(query => ({
    matches: query.includes('prefers-reduced-motion') ? reducedMotion : false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }) as MediaQueryList);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

it('crossfades the thumb and pops only for a positive pop count, alternating so each new like restarts the pop', () => {
  render(<LikeIcon liked={false} size={14} />);
  const icon = container.querySelector('.om-like-icon')!;
  expect(icon.hasAttribute('data-liked')).toBe(false);
  expect(icon.hasAttribute('data-pop')).toBe(false);
  expect(icon.querySelectorAll('svg')).toHaveLength(2);
  render(<LikeIcon liked size={14} pop={1} />);
  // The same element is kept so the fill transition can run.
  expect(container.querySelector('.om-like-icon')).toBe(icon);
  expect(icon.hasAttribute('data-liked')).toBe(true);
  expect(icon.getAttribute('data-pop')).toBe('a');
  render(<LikeIcon liked size={14} pop={2} />);
  expect(icon.getAttribute('data-pop')).toBe('b');
});

it('rolls the count up for a like and down for an undo while its text stays the current number', () => {
  render(<RollingCount value={9} text="9" liked={false} />);
  const initial = container.querySelector('.om-like-count')!;
  expect(initial.hasAttribute('data-roll')).toBe(false);
  render(<RollingCount value={10} text="10" liked />);
  let count = container.querySelector('.om-like-count')!;
  expect(count.getAttribute('data-roll')).toBe('up');
  expect(count.getAttribute('data-prev')).toBe('9');
  expect(count.textContent).toBe('10');
  render(<RollingCount value={9} text="9" liked={false} />);
  count = container.querySelector('.om-like-count')!;
  expect(count.getAttribute('data-roll')).toBe('down');
  expect(count.getAttribute('data-prev')).toBe('10');
  expect(count.textContent).toBe('9');
});

it('clears the outgoing number once the roll ends so it leaves the accessibility tree', () => {
  render(<RollingCount value={41} text="41" liked={false} />);
  render(<RollingCount value={42} text="42" liked />);
  const count = container.querySelector('.om-like-count')!;
  expect(count.getAttribute('data-prev')).toBe('41');
  act(() => { count.querySelector('.om-like-count-value')!.dispatchEvent(new Event('animationend', { bubbles: true })); });
  const settled = container.querySelector('.om-like-count')!;
  expect(settled.hasAttribute('data-roll')).toBe(false);
  expect(settled.hasAttribute('data-prev')).toBe(false);
  expect(settled.textContent).toBe('42');
});

it('swaps the count without rolling for a new identity or a change that is not a like', () => {
  render(<RollingCount value={12} text="12" liked identity="game-a" />);
  // The feed moves to another game: a different count and like state, but no roll.
  render(<RollingCount value={300} text="300" liked={false} identity="game-b" />);
  let count = container.querySelector('.om-like-count')!;
  expect(count.textContent).toBe('300');
  expect(count.hasAttribute('data-roll')).toBe(false);
  expect(count.hasAttribute('data-prev')).toBe(false);
  // A server refresh changes the count while the reader's like stays the same: no roll either.
  render(<RollingCount value={305} text="305" liked={false} identity="game-b" />);
  count = container.querySelector('.om-like-count')!;
  expect(count.textContent).toBe('305');
  expect(count.hasAttribute('data-roll')).toBe(false);
  // The reader's own like on the new game still rolls.
  render(<RollingCount value={306} text="306" liked identity="game-b" />);
  expect(container.querySelector('.om-like-count')!.getAttribute('data-roll')).toBe('up');
});

it('keeps only the instant state change when the reader prefers reduced motion', () => {
  reducedMotion = true;
  render(<><LikeIcon liked={false} size={14} /><RollingCount value={1} text="1" liked={false} /></>);
  render(<><LikeIcon liked size={14} pop={1} /><RollingCount value={2} text="2" liked /></>);
  const icon = container.querySelector('.om-like-icon')!;
  const count = container.querySelector('.om-like-count')!;
  expect(icon.hasAttribute('data-liked')).toBe(true);
  expect(icon.hasAttribute('data-pop')).toBe(false);
  expect(count.hasAttribute('data-roll')).toBe(false);
  expect(count.hasAttribute('data-prev')).toBe(false);
  expect(count.textContent).toBe('2');
});

it('calls the Like handler once per click and animates only the reader\'s own like', () => {
  const item = { id: 'post', engagement: { likes: 41, views: null, comments: null, readAt: '2026-12-02' } } as unknown as CommunityFeedItem;
  const onToggle = vi.fn();
  function Harness({ initial }: { initial: boolean }) {
    const [liked, setLiked] = useState(initial);
    return <CommunityLikeButton item={item} liked={liked} locale="en" t={text => text} onToggle={() => { onToggle(); setLiked(value => !value); }} />;
  }
  render(<Harness initial={false} />);
  const like = container.querySelector('.om-game-community-like')!;
  expect(like.classList.contains(LIKE_PRESS_CLASS)).toBe(true);
  expect(like.querySelector('.om-game-community-like-count')!.textContent).toBe('41');
  click(like);
  expect(onToggle).toHaveBeenCalledTimes(1);
  expect(like.getAttribute('aria-pressed')).toBe('true');
  expect(like.querySelector('.om-like-icon')!.getAttribute('data-pop')).toBe('a');
  expect(like.querySelector('.om-game-community-like-count')!.textContent).toBe('42');
  expect(like.querySelector('.om-game-community-like-count')!.getAttribute('data-roll')).toBe('up');
  click(like);
  expect(onToggle).toHaveBeenCalledTimes(2);
  expect(like.getAttribute('aria-pressed')).toBe('false');
  expect(like.querySelector('.om-game-community-like-count')!.textContent).toBe('41');
  expect(like.querySelector('.om-game-community-like-count')!.getAttribute('data-roll')).toBe('down');
  // A like restored from elsewhere (not a click) fills the thumb without a pop.
  act(() => root.unmount());
  root = createRoot(container);
  render(<CommunityLikeButton item={item} liked={false} locale="en" t={text => text} onToggle={onToggle} />);
  render(<CommunityLikeButton item={item} liked locale="en" t={text => text} onToggle={onToggle} />);
  expect(container.querySelector('.om-like-icon')!.hasAttribute('data-liked')).toBe(true);
  expect(container.querySelector('.om-like-icon')!.hasAttribute('data-pop')).toBe(false);
  expect(onToggle).toHaveBeenCalledTimes(2);
});
