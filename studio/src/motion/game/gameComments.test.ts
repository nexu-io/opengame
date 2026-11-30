// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addLocalComment,
  buildSampleComments,
  loadCommentDrafts,
  commentsDemoEnabled,
  gameCommentsApi,
  isCommentServiceMissing,
  loadGameComments,
  orderComments,
  toSubmitError,
  type GameComment,
} from './gameComments';

const game = { id: 'g-1', title: 'Neon Drifter' };

function comment(overrides: Partial<GameComment>): GameComment {
  return {
    id: 'c', gameId: 'g-1', user: { id: 'u', name: 'U', avatar: null, role: 'user' }, type: 'praise', text: 'x',
    remix: null, likes: 0, liked: false, replyCount: 0, authorReply: null, pinned: false, adopted: false,
    playSeconds: 120, createdAt: '2026-11-30T00:00:00.000Z', ...overrides,
  };
}

function apiWith(list: typeof gameCommentsApi.list): typeof gameCommentsApi {
  return { ...gameCommentsApi, list };
}

beforeEach(() => localStorage.clear());

describe('game comments data layer', () => {
  it('orders pinned, then official, then by likes (hot) or recency (new)', () => {
    const items = [
      comment({ id: 'old-popular', likes: 9, createdAt: '2026-11-29T00:00:00.000Z' }),
      comment({ id: 'new', likes: 1, createdAt: '2026-11-30T10:00:00.000Z' }),
      comment({ id: 'official', user: { id: 'o', name: 'O', avatar: null, role: 'official' } }),
      comment({ id: 'pinned', pinned: true }),
    ];
    expect(orderComments(items, 'hot').map(c => c.id)).toEqual(['pinned', 'official', 'old-popular', 'new']);
    expect(orderComments(items, 'new').map(c => c.id)).toEqual(['pinned', 'official', 'new', 'old-popular']);
  });

  it('uses the server page when the comment service answers', async () => {
    const list = vi.fn(async () => ({ items: [comment({ id: 'server' })], nextCursor: null, total: 37, typeCounts: { praise: 37 }, reactions: {} }));
    const state = await loadGameComments(game, 'hot', { demo: false, api: apiWith(list) });
    expect(list).toHaveBeenCalledWith('g-1', { sort: 'hot' });
    expect(state.source).toBe('server');
    expect(state.total).toBe(37);
  });

  it('falls back to local-only comments when the endpoint is missing, without inventing any', async () => {
    const missing = Object.assign(new Error('Not found'), { status: 404 });
    const api = apiWith(vi.fn(async () => { throw missing; }));
    const empty = await loadGameComments(game, 'hot', { demo: false, api });
    expect(empty).toMatchObject({ source: 'local', total: 0, items: [], reactions: {} });

    addLocalComment('g-1', { type: 'suggest', text: 'Move the button', playSeconds: 75 });
    addLocalComment('other-game', { type: 'praise', text: 'Elsewhere', playSeconds: 90 });
    const withMine = await loadGameComments(game, 'new', { demo: false, api });
    expect(withMine.total).toBe(1);
    expect(withMine.items[0]).toMatchObject({ text: 'Move the button', local: true, type: 'suggest' });
    expect(withMine.items.some(c => c.sample)).toBe(false);
  });

  it('keeps local comments written while the list request was still pending', async () => {
    let fail!: (error: unknown) => void;
    const api = apiWith(vi.fn(() => new Promise<never>((_, reject) => { fail = reject; })));
    const pending = loadGameComments(game, 'hot', { demo: false, api });
    addLocalComment('g-1', { type: 'help', text: 'Written mid-request', playSeconds: 80 });
    fail(Object.assign(new Error('Not found'), { status: 404 }));
    const state = await pending;
    expect(state.items.map(c => c.text)).toEqual(['Written mid-request']);
  });

  it('propagates real server errors instead of hiding them behind the local fallback', async () => {
    const failure = Object.assign(new Error('boom'), { status: 500 });
    await expect(loadGameComments(game, 'hot', { demo: false, api: apiWith(vi.fn(async () => { throw failure; })) })).rejects.toBe(failure);
  });

  it('only shows labelled samples in demo mode', async () => {
    const list = vi.fn();
    const state = await loadGameComments(game, 'hot', { demo: true, api: apiWith(list) });
    expect(list).not.toHaveBeenCalled();
    expect(state.source).toBe('demo');
    expect(state.items.length).toBeGreaterThan(0);
    expect(state.items.every(c => c.sample)).toBe(true);
    expect(state.items[0].pinned).toBe(true);
  });

  it('shows game-specific official drafts in demo mode as labelled samples without likes', async () => {
    const drafts = await loadCommentDrafts({ id: 'catch-goose-3d' }, 'zh-CN', m => m);
    expect(drafts?.length).toBe(1);
    expect(drafts?.every(c => c.sample && c.user.role === 'official' && c.likes === 0)).toBe(true);
    expect(await loadCommentDrafts({ id: 'catch-goose-3d' }, 'en', m => m)).toBeNull();
    const state = await loadGameComments({ id: 'catch-goose-3d', title: 'x' }, 'hot', { demo: true, locale: 'zh-CN' });
    expect(state.items.map(c => c.id)).toContain('draft-catch-goose-3d-0');
    expect(state.reactions).toEqual({});
  });

  it('fills the editorial sample from the game title through the translator', () => {
    const samples = buildSampleComments(game, (message, values) => message.replace('{title}', String(values?.title ?? '')));
    expect(samples.find(c => c.user.role === 'official')?.text).toContain('Neon Drifter');
  });

  it('reads the demo flag from the search or hash query only when set to 1', () => {
    expect(commentsDemoEnabled({ search: '?commentsDemo=1', hash: '' })).toBe(true);
    expect(commentsDemoEnabled({ search: '', hash: '#/games?commentsDemo=1' })).toBe(true);
    expect(commentsDemoEnabled({ search: '?commentsDemo=0', hash: '' })).toBe(false);
  });

  it('maps service errors to submit outcomes', () => {
    expect(isCommentServiceMissing(new Error('offline'))).toBe(true);
    expect(isCommentServiceMissing(Object.assign(new Error(''), { status: 500 }))).toBe(false);
    expect(toSubmitError(Object.assign(new Error(''), { status: 403, code: 'PLAY_TOO_SHORT' }))).toBe('play_too_short');
    expect(toSubmitError(Object.assign(new Error(''), { status: 429 }))).toBe('rate_limited');
    expect(toSubmitError(Object.assign(new Error(''), { status: 422 }))).toBe('rejected');
    expect(toSubmitError(Object.assign(new Error(''), { status: 401 }))).toBe('signin_required');
  });
});
