// @vitest-environment happy-dom
// OPEND-6281: a hosted build without the published highlight clips must still show each Viral game cover,
// not an empty grey frame.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NearScreenIntersectionObserver } from '../hooks/intersectionObserverTestUtils';

const clips = vi.hoisted(() => ({ available: false }));
vi.mock('../motion/game/gamePreviewUrl', () => ({
  gamePreviewUrl: (id: string) => (clips.available ? `/clips/${id}.mp4` : undefined),
  resolveGamePreviewUrl: (id: string) => (clips.available ? `/clips/${id}.mp4` : undefined),
}));

const { EpicGameCoverStage } = await import('./ModeResourceShowcase');

let container: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('IntersectionObserver', NearScreenIntersectionObserver);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  vi.unstubAllGlobals();
});

it('shows still art on every card when the build has no highlight clips', async () => {
  clips.available = false;
  await act(async () => root!.render(<EpicGameCoverStage />));
  const figures = container!.querySelectorAll('.om-sa-game-cover-stage figure');
  expect(figures).toHaveLength(7);
  for (const figure of figures) {
    expect(figure.querySelector('img')?.getAttribute('src')).toBeTruthy();
    expect(figure.querySelector('video')).toBeNull();
  }
});

it('plays clips without a still underneath when they are published', async () => {
  clips.available = true;
  await act(async () => root!.render(<EpicGameCoverStage />));
  await act(async () => { await Promise.resolve(); });
  expect(container!.querySelector('.om-sa-game-cover-stage img')).toBeNull();
  expect(container!.querySelectorAll('.om-sa-game-cover-stage video')).toHaveLength(7);
});
