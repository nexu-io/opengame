// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameCard } from '../../../../shared/game-contract';
import { validProperties } from '../../../../tracking/core.ts';
import { studioEvents } from '../../../../tracking/events.ts';
import { I18nProvider } from '../../i18n/I18n';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sent: { event: string; properties: Record<string, unknown> }[] = [];
vi.mock('../tracking', () => ({ trackMotion: vi.fn(async (event: string, properties: Record<string, unknown>) => { sent.push({ event, properties }); return 'queued'; }) }));
// The comment service is not deployed yet: every endpoint answers 404, so the drawer runs in local mode.
const mocks = vi.hoisted(() => ({ motionApi: vi.fn() }));
vi.mock('../useWorkspace', () => ({ motionApi: mocks.motionApi }));
const notFound = async () => { throw Object.assign(new Error('Not found'), { status: 404 }); };

const { GameCommentsPanel } = await import('./GameCommentsPanel');
await (await import('../reporting')).loadReportingTransport();

const game = {
  id: 'neon-drifter', title: 'Secret Title', description: '', genre: 'casual', style: null, setting: null, multiplayer: false,
  maxPlayers: 1, status: 'published', cover: null, playUrl: '/motion-api/games/neon-drifter/play', plays: 0, likes: 0, dislikes: 0,
  reaction: 0, favorite: false, source: 'template', remixOf: null, controls: '', createdAt: '2026-11-20T00:00:00.000Z', updatedAt: '2026-11-20T00:00:00.000Z',
} as GameCard;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  sent.length = 0;
  localStorage.clear();
  mocks.motionApi.mockReset();
  mocks.motionApi.mockImplementation(notFound);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render(playedMs: number, onCountChange = vi.fn(), signedIn = false) {
  await act(async () => {
    root.render(
      <I18nProvider initialLocale="en">
        <GameCommentsPanel game={game} open getPlayedMs={() => playedMs} isSignedIn={signedIn} onClose={() => undefined} onCountChange={onCountChange} />
      </I18nProvider>,
    );
  });
  await act(async () => { await Promise.resolve(); });
  return onCountChange;
}

const buttonByText = (text: string) => [...container.querySelectorAll('button')].find(b => b.textContent?.includes(text));
const results = () => sent.filter(row => row.event === 'game_comment_result').map(row => row.properties);

describe('GameCommentsPanel', () => {
  it('says the service is not live, shows no fabricated comments and keeps the play gate', async () => {
    const onCount = await render(15_000);
    expect(container.textContent).toContain('The comment service is not live yet.');
    expect(container.textContent).toContain('No comments yet.');
    expect(container.querySelector('.om-gc-item')).toBeNull();
    expect(container.textContent).toContain('Play a little before commenting');
    expect(container.querySelector('textarea')).toBeNull();
    expect(onCount).toHaveBeenLastCalledWith(0);

    await act(async () => { buttonByText('Too hard')!.click(); });
    expect(buttonByText('Too hard')!.getAttribute('aria-pressed')).toBe('true');
    expect(results()).toEqual([expect.objectContaining({ action: 'quick_reaction', outcome: 'local_only', comments_source: 'local', quick_reaction: 'too_hard' })]);
  });

  it('posts a typed comment locally after the gate opens and reports counts only', async () => {
    const onCount = await render(61_000);
    await act(async () => { buttonByText('Suggest a fix')!.click(); });
    const textarea = container.querySelector('textarea')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(textarea, 'Move the jump button');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { (container.querySelector('[aria-label="Post comment"]') as HTMLButtonElement).click(); });

    const item = container.querySelector('.om-gc-item')!;
    expect(item.textContent).toContain('Move the jump button');
    expect(item.textContent).toContain('Only visible to you');
    expect(item.textContent).toContain('Suggest a fix');
    expect(onCount).toHaveBeenLastCalledWith(1);

    const submit = results().find(row => row.action === 'submit');
    expect(submit).toMatchObject({ outcome: 'local_only', comment_kind: 'suggest', text_length: 20, play_seconds: 61, comments_source: 'local' });
    for (const row of sent) expect(validProperties(studioEvents, row.event, row.properties), `${row.event} ${JSON.stringify(row.properties)}`).toBe(true);
    expect(JSON.stringify(sent)).not.toMatch(/Move the jump button|Secret Title/);
  });

  it('in server mode keeps the draft on a failed post, rolls back a failed reaction and filters on the server', async () => {
    const serverComment = {
      id: 's1', gameId: 'neon-drifter', user: { id: 'u', name: 'Player', avatar: null, role: 'user' }, type: 'help', text: 'How do I jump?',
      remix: null, likes: 1, liked: false, replyCount: 0, authorReply: null, pinned: false, adopted: false, playSeconds: 120, createdAt: '2026-11-30T00:00:00.000Z',
    };
    mocks.motionApi.mockImplementation(async (path: string, init?: RequestInit) => {
      if (!init) return { items: [serverComment], nextCursor: null, total: 1, typeCounts: { help: 1 }, reactions: {} };
      throw Object.assign(new Error('Service down'), { status: 503 });
    });
    await render(90_000, vi.fn(), true);
    expect(container.textContent).not.toContain('The comment service is not live yet.');
    expect(container.textContent).toContain('How do I jump?');

    await act(async () => { buttonByText('Fun')!.click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(buttonByText('Fun')!.getAttribute('aria-pressed')).toBe('false');

    const textarea = container.querySelector('textarea')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(textarea, 'Keep me');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { (container.querySelector('[aria-label="Post comment"]') as HTMLButtonElement).click(); });
    await act(async () => { await Promise.resolve(); });
    expect((container.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Keep me');
    expect(localStorage.getItem('om.game-comments.local.v1')).toBeNull();
    expect(results().find(row => row.action === 'submit')).toMatchObject({ outcome: 'failure', comments_source: 'server' });

    await act(async () => { buttonByText('Ask for help')!.click(); });
    await act(async () => { await Promise.resolve(); });
    const listCalls = mocks.motionApi.mock.calls.filter(([, init]) => !init).map(([path]) => String(path));
    expect(listCalls.at(-1)).toContain('type=help');
  });
});
