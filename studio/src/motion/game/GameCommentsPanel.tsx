import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import type { GameCard } from '../../../../shared/game-contract';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import {
  addLocalComment,
  addLocalReaction,
  COMMENT_MAX_LENGTH,
  COMMENT_MIN_PLAY_MS,
  gameCommentsApi,
  GAME_QUICK_REACTIONS,
  loadGameComments,
  orderComments,
  toggleLocalLike,
  toSubmitError,
  WRITABLE_COMMENT_KINDS,
  type GameComment,
  type GameCommentFilter,
  type GameCommentKind,
  type GameCommentRole,
  type GameCommentSort,
  type GameCommentsState,
  type GameQuickReaction,
} from './gameComments';
import { reportGameCommentClick, reportGameCommentResult, reportGameCommentsShown } from './gameTracking';
import './gameComments.css';

export const COMMENT_KIND_LABELS: Record<GameCommentKind, string> = {
  praise: 'Praise',
  suggest: 'Suggest a fix',
  remix: 'Remix showcase',
  guide: 'Share a guide',
  help: 'Ask for help',
};

const KIND_PLACEHOLDERS: Record<GameCommentKind, string> = {
  praise: 'Which moment hooked you?',
  suggest: 'Which level or button felt off? How would you change it?',
  remix: 'What did you turn it into?',
  guide: 'How do players get past the hard part? What is your best score?',
  help: 'Where are you stuck?',
};

const REACTION_LABELS: Record<GameQuickReaction, string> = {
  fun: 'Fun',
  too_hard: 'Too hard',
  want_update: 'Want an update',
};

const ROLE_LABELS: Partial<Record<GameCommentRole, string>> = {
  official: 'Official',
  author: 'Creator',
  member: 'Team member',
};

const FILTERS: readonly GameCommentFilter[] = ['all', 'suggest', 'remix', 'guide', 'help', 'praise'];

export type GameCommentsPanelProps = {
  game: GameCard;
  open: boolean;
  /** Active play time on this game so far (pauses while hidden or switched away). Writing unlocks at 60 s. */
  getPlayedMs: () => number;
  isSignedIn: boolean;
  onClose: () => void;
  onSignIn?: () => void;
  onCountChange?: (count: number | null) => void;
  /** Start a Remix of this game with the suggestion in hand. */
  onRemixWithSuggestion?: (comment: GameComment) => void | Promise<void>;
  onNotify?: (message: string, tone: 'info' | 'error') => void;
};

function formatAgo(iso: string, locale: string, now: number) {
  const diffMin = Math.round((Date.parse(iso) - now) / 60_000);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  if (Math.abs(diffMin) < 60) return rtf.format(Math.min(0, diffMin), 'minute');
  const diffHour = Math.round(diffMin / 60);
  if (Math.abs(diffHour) < 24) return rtf.format(diffHour, 'hour');
  return rtf.format(Math.round(diffHour / 24), 'day');
}

export function GameCommentsPanel({
  game,
  open,
  getPlayedMs,
  isSignedIn,
  onClose,
  onSignIn,
  onCountChange,
  onRemixWithSuggestion,
  onNotify,
}: GameCommentsPanelProps) {
  const { t, locale } = useI18n();
  const [sort, setSort] = useState<GameCommentSort>('hot');
  const [filter, setFilter] = useState<GameCommentFilter>('all');
  const [state, setState] = useState<GameCommentsState | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [pageError, setPageError] = useState(false);
  const [kind, setKind] = useState<GameCommentKind>('suggest');
  const [text, setText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [, setTick] = useState(0);
  const shownRef = useRef<string | null>(null);
  const localizedTitle = game.i18n?.[locale]?.title || game.title;
  const loadSeq = useRef(0);
  const gameIdRef = useRef(game.id);
  const likeSeqRef = useRef(new Map<string, number>());
  // Last like state the server confirmed per comment; failed requests roll back to it.
  const likeConfirmedRef = useRef(new Map<string, { liked: boolean; likes: number }>());
  gameIdRef.current = game.id;

  // Server mode filters by type on the server (paged by cursor); local and demo modes filter in memory.
  const serverType = filter === 'all' ? undefined : filter;
  const load = useCallback((cursor?: string | null) => {
    const seq = ++loadSeq.current;
    setLoadError(false);
    setPageError(false);
    loadGameComments({ id: game.id, title: localizedTitle }, sort, { t, locale, type: serverType, cursor })
      .then(next => {
        if (seq !== loadSeq.current) return;
        // A later page that fell back to local data must not replace a server list.
        if (cursor && next.source !== 'server') {
          setPageError(true);
          return;
        }
        setState(prev => {
          if (!cursor || !prev) return next;
          const seen = new Set(prev.items.map(c => c.id));
          return { ...next, items: [...prev.items, ...next.items.filter(c => !seen.has(c.id))] };
        });
        onCountChange?.(next.total);
      })
      .catch(() => {
        if (seq !== loadSeq.current) return;
        if (cursor) {
          setPageError(true);
          return;
        }
        setLoadError(true);
        onCountChange?.(null);
      });
  }, [game.id, localizedTitle, locale, sort, serverType, t, onCountChange]);

  // Reload for each game (the rail shows the count even while the drawer is closed), sort and type.
  useEffect(() => {
    load();
  }, [load]);

  // Drop the previous game's comments at once so they never show (or get acted on) under the next game.
  useEffect(() => {
    setState(null);
    likeSeqRef.current.clear();
    likeConfirmedRef.current.clear();
    setFilter('all');
    setText('');
  }, [game.id]);

  useEffect(() => {
    if (!open) {
      shownRef.current = null;
      return;
    }
    if (shownRef.current !== game.id) {
      shownRef.current = game.id;
      reportGameCommentsShown(game);
    }
  }, [game, open]);

  // Re-render once a second while open: the play-gate countdown and relative times read live values.
  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => setTick(value => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [open]);
  const now = Date.now();
  const playedMs = getPlayedMs();
  const locked = playedMs < COMMENT_MIN_PLAY_MS;

  // Until the first load settles the source is unknown: nothing can be written or acted on yet.
  const ready = state !== null;
  const source = state?.source ?? 'local';
  const items = useMemo(() => {
    const list = state?.items ?? [];
    return filter === 'all' ? list : list.filter(c => c.type === filter);
  }, [filter, state]);

  const remainingSeconds = Math.max(0, Math.ceil((COMMENT_MIN_PLAY_MS - playedMs) / 1000));

  // Handlers close over the game they were created for; a late response for a previous game is dropped.
  const isCurrent = (owner: string) => gameIdRef.current === owner;
  const updateItems = (fn: (items: GameComment[]) => GameComment[], owner = game.id) => {
    setState(prev => {
      if (!prev || !isCurrent(owner)) return prev;
      const nextItems = orderComments(fn(prev.items), sort);
      const delta = nextItems.length - prev.items.length;
      const typeCounts = { ...prev.typeCounts };
      for (const c of prev.items) typeCounts[c.type] = (typeCounts[c.type] ?? 0) - 1;
      for (const c of nextItems) typeCounts[c.type] = (typeCounts[c.type] ?? 0) + 1;
      const total = Math.max(0, prev.total + delta);
      onCountChange?.(total);
      return { ...prev, items: nextItems, total, typeCounts };
    });
  };

  const handleSubmit = async () => {
    const body = text.trim();
    if (!body || submitting || !state) return;
    const owner = game.id;
    const mode = state.source;
    const playedSeconds = Math.floor(getPlayedMs() / 1000);
    const common = { action: 'submit' as const, comment_kind: kind, play_seconds: playedSeconds, text_length: body.length };
    if (playedSeconds * 1000 < COMMENT_MIN_PLAY_MS) {
      reportGameCommentResult(game, { ...common, outcome: 'play_too_short', comments_source: mode });
      return;
    }
    if (mode !== 'server') {
      const created = addLocalComment(owner, { type: kind, text: body, playSeconds: playedSeconds });
      updateItems(list => [created, ...list], owner);
      reportGameCommentResult(game, { ...common, outcome: 'local_only', comments_source: mode });
      setText('');
      onNotify?.(t('Saved in this browser only. Comments go public once the comment service launches.'), 'info');
      return;
    }
    setSubmitting(true);
    try {
      const created = await gameCommentsApi.create(owner, { type: kind, text: body, playSeconds: playedSeconds });
      reportGameCommentResult(game, { ...common, outcome: 'success', comments_source: 'server' });
      if (!isCurrent(owner)) return;
      updateItems(list => [created, ...list], owner);
      setText(current => (current.trim() === body ? '' : current));
      onNotify?.(t('Comment posted'), 'info');
    } catch (error) {
      // The list came from the server, so a failed post stays a failure: keep the draft, never park it locally.
      const reason = toSubmitError(error);
      reportGameCommentResult(game, { ...common, outcome: reason, comments_source: 'server' });
      if (!isCurrent(owner)) return;
      if (reason === 'signin_required') onSignIn?.();
      onNotify?.(t(reason === 'play_too_short' ? 'Play for at least 60 seconds before commenting.'
        : reason === 'rate_limited' ? 'You are commenting too fast. Try again later.'
          : reason === 'rejected' ? 'This comment did not pass review.'
            : reason === 'signin_required' ? 'Sign in to comment'
              : 'Could not post the comment. Try again.'), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLike = (comment: GameComment) => {
    if (!state) return;
    const owner = game.id;
    const liked = !comment.liked;
    const seq = (likeSeqRef.current.get(comment.id) ?? 0) + 1;
    likeSeqRef.current.set(comment.id, seq);
    reportGameCommentClick('like_comment', game, liked ? 'like' : 'unlike');
    updateItems(list => list.map(c => (c.id === comment.id ? { ...c, liked, likes: Math.max(0, c.likes + (liked ? 1 : -1)) } : c)), owner);
    const action = liked ? 'like' as const : 'unlike' as const;
    if (state.source !== 'server' || comment.local || comment.sample) {
      toggleLocalLike(comment.id, liked);
      reportGameCommentResult(game, { action, outcome: 'local_only', comments_source: state.source, comment_kind: comment.type });
      return;
    }
    // Only the latest like/unlike for a comment may settle its state; older responses are ignored.
    const latest = () => likeSeqRef.current.get(comment.id) === seq;
    if (!likeConfirmedRef.current.has(comment.id)) likeConfirmedRef.current.set(comment.id, { liked: comment.liked, likes: comment.likes });
    gameCommentsApi.like(comment.id, liked)
      .then(result => {
        reportGameCommentResult(game, { action, outcome: 'success', comments_source: 'server', comment_kind: comment.type });
        likeConfirmedRef.current.set(comment.id, { liked: result.liked, likes: result.likes });
        if (latest()) updateItems(list => list.map(c => (c.id === comment.id ? { ...c, liked: result.liked, likes: result.likes } : c)), owner);
      })
      .catch(() => {
        reportGameCommentResult(game, { action, outcome: 'failure', comments_source: 'server', comment_kind: comment.type });
        const confirmed = likeConfirmedRef.current.get(comment.id) ?? { liked: comment.liked, likes: comment.likes };
        if (latest()) updateItems(list => list.map(c => (c.id === comment.id ? { ...c, ...confirmed } : c)), owner);
      });
  };

  const handleReport = (comment: GameComment) => {
    if (!state) return;
    reportGameCommentClick('report_comment', game, comment.type);
    if (state.source !== 'server' || comment.local || comment.sample) {
      reportGameCommentResult(game, { action: 'report', outcome: 'local_only', comments_source: state.source, comment_kind: comment.type });
      onNotify?.(t('Reporting opens when the comment service launches.'), 'info');
      return;
    }
    gameCommentsApi.report(comment.id, 'other')
      .then(() => {
        reportGameCommentResult(game, { action: 'report', outcome: 'success', comments_source: 'server', comment_kind: comment.type });
        onNotify?.(t('Reported. We will review it.'), 'info');
      })
      .catch(() => {
        reportGameCommentResult(game, { action: 'report', outcome: 'failure', comments_source: 'server', comment_kind: comment.type });
        onNotify?.(t('Could not report the comment. Try again.'), 'error');
      });
  };

  const applyReaction = (reaction: GameQuickReaction, step: 1 | -1, owner: string) => {
    setState(prev => {
      if (!prev || !isCurrent(owner)) return prev;
      const mine = prev.myReactions ?? [];
      return {
        ...prev,
        myReactions: step > 0 ? [...mine, reaction] : mine.filter(r => r !== reaction),
        reactions: { ...prev.reactions, [reaction]: Math.max(0, (prev.reactions[reaction] ?? 0) + step) },
      };
    });
  };

  const handleReaction = (reaction: GameQuickReaction) => {
    if (!state || state.myReactions?.includes(reaction)) return;
    const owner = game.id;
    reportGameCommentClick('quick_reaction', game, reaction);
    applyReaction(reaction, 1, owner);
    if (state.source !== 'server') {
      addLocalReaction(owner, reaction);
      reportGameCommentResult(game, { action: 'quick_reaction', outcome: 'local_only', comments_source: state.source, quick_reaction: reaction });
      return;
    }
    gameCommentsApi.react(owner, reaction)
      .then(() => reportGameCommentResult(game, { action: 'quick_reaction', outcome: 'success', comments_source: 'server', quick_reaction: reaction }))
      .catch(error => {
        // Roll back so the viewer can try again once signed in or the service recovers.
        applyReaction(reaction, -1, owner);
        const reason = toSubmitError(error);
        reportGameCommentResult(game, { action: 'quick_reaction', outcome: reason, comments_source: 'server', quick_reaction: reaction });
        if (reason === 'signin_required') onSignIn?.();
      });
  };

  if (!open) return null;

  const total = state?.total ?? 0;
  const typeCounts = state?.typeCounts ?? {};
  const visibleFilters = FILTERS.filter(f => f === 'all' || (typeCounts[f] ?? 0) > 0);

  return (
    <section className="om-gc-panel" aria-label={t('Comments')} data-source={source}>
      <header className="om-gc-head">
        <div className="om-gc-title-row">
          <h3 className="om-gc-title">
            {t('Comments')} <span className="om-gc-count">{total}</span>
          </h3>
          <div className="om-gc-sort" role="group" aria-label={t('Sort comments')}>
            {(['hot', 'new'] as const).map(value => (
              <Button
                key={value}
                variant="plain"
                type="button"
                className="om-gc-chip"
                aria-pressed={sort === value}
                onClick={() => {
                  setState(prev => prev && { ...prev, nextCursor: null });
                  setSort(value);
                  reportGameCommentClick('comment_sort', game, value);
                }}
              >
                {t(value === 'hot' ? 'Hot' : 'Newest')}
              </Button>
            ))}
          </div>
          <IconButton
            variant="plain"
            className="om-gc-close"
            aria-label={t('Close')}
            onClick={onClose}
            icon={<RemixIcon name="close-line" size={14} />}
          />
        </div>

        {source !== 'server' && (
          <p className="om-gc-notice" data-tone={source === 'demo' ? 'sample' : 'local'} role="note">
            {t(source === 'demo'
              ? 'Sample data for internal review. Not real player comments.'
              : 'The comment service is not live yet. Comments you write stay in this browser and only you can see them.')}
          </p>
        )}

        {visibleFilters.length > 1 && (
          <div className="om-gc-filters" role="group" aria-label={t('Filter comments')}>
            {visibleFilters.map(value => (
              <Button
                key={value}
                variant="plain"
                type="button"
                className="om-gc-chip"
                aria-pressed={filter === value}
                onClick={() => {
                  setState(prev => prev && { ...prev, nextCursor: null });
                  setFilter(value);
                  reportGameCommentClick('comment_filter', game, value);
                }}
              >
                {value === 'all' ? t('All') : `${t(COMMENT_KIND_LABELS[value])} ${typeCounts[value] ?? 0}`}
              </Button>
            ))}
          </div>
        )}

        <div className="om-gc-reactions" role="group" aria-label={t('Quick reactions')}>
          {GAME_QUICK_REACTIONS.map(reaction => {
            const mine = Boolean(state?.myReactions?.includes(reaction));
            const count = state?.reactions[reaction] ?? 0;
            return (
              <Button
                key={reaction}
                variant="plain"
                type="button"
                className="om-gc-reaction"
                aria-pressed={mine}
                onClick={() => handleReaction(reaction)}
              >
                <span>{t(REACTION_LABELS[reaction])}</span>
                {count > 0 && <span className="om-gc-reaction-count">{count}</span>}
              </Button>
            );
          })}
        </div>
      </header>

      <div className="om-gc-list" role="list">
        {loadError ? (
          <div className="om-gc-empty">
            <p>{t('Could not load comments.')}</p>
            <Button variant="plain" type="button" className="om-gc-text-btn" onClick={() => load()}>{t('Retry')}</Button>
          </div>
        ) : !state ? (
          <div className="om-gc-skeleton" aria-hidden="true"><span /><span /><span /></div>
        ) : items.length === 0 ? (
          <p className="om-gc-empty">
            {t(filter === 'all' ? 'No comments yet. Tell the creator what to fix or how to beat it.' : 'No comments of this type yet.')}
          </p>
        ) : (
          items.map(comment => (
            <article
              key={comment.id}
              role="listitem"
              className="om-gc-item"
              data-pinned={comment.pinned || undefined}
              data-official={comment.user.role === 'official' || undefined}
            >
              <div className="om-gc-item-head">
                {comment.pinned && <span className="om-gc-badge" data-tone="pin">{t('Pinned to top')}</span>}
                <span className="om-gc-name">{comment.local ? t('You') : comment.user.name}</span>
                {ROLE_LABELS[comment.user.role] && t(ROLE_LABELS[comment.user.role]!) !== comment.user.name && (
                  <span className="om-gc-badge" data-tone={comment.user.role}>{t(ROLE_LABELS[comment.user.role]!)}</span>
                )}
                <span className="om-gc-badge" data-kind={comment.type}>{t(COMMENT_KIND_LABELS[comment.type])}</span>
                {comment.playSeconds !== null && comment.playSeconds >= 60 && (
                  <span className="om-gc-meta">{t('Played {minutes} min', { minutes: Math.floor(comment.playSeconds / 60) })}</span>
                )}
                {comment.sample && <span className="om-gc-badge" data-tone="sample">{t('Sample data')}</span>}
                {comment.local && <span className="om-gc-badge" data-tone="sample">{t('Only visible to you')}</span>}
              </div>
              <p className="om-gc-text">{comment.text}</p>
              {comment.remix && (
                <div className="om-gc-remix">
                  <RemixIcon name="sparkling-line" size={14} />
                  <span><strong>{comment.remix.title}</strong> · {t('Remixed from this game')}</span>
                </div>
              )}
              {comment.authorReply && (
                <div className="om-gc-reply">
                  <span className="om-gc-reply-label">{t('Creator reply')}</span>
                  <span>{comment.authorReply.text}</span>
                  {comment.adopted && (
                    <span className="om-gc-badge" data-tone="adopted">
                      <RemixIcon name="check-line" size={11} />
                      {t('Adopted')}
                    </span>
                  )}
                </div>
              )}
              <div className="om-gc-item-foot">
                <Button
                  variant="plain"
                  type="button"
                  className="om-gc-text-btn"
                  data-active={comment.liked || undefined}
                  aria-pressed={comment.liked}
                  aria-label={t(comment.liked ? 'Liked' : 'Like')}
                  onClick={() => handleLike(comment)}
                >
                  <RemixIcon name={comment.liked ? 'thumb-up-fill' : 'thumb-up-line'} size={13} />
                  <span>{comment.likes}</span>
                </Button>
                <span className="om-gc-meta">{formatAgo(comment.createdAt, locale, now)}</span>
                {!comment.local && (
                  <Button variant="plain" type="button" className="om-gc-text-btn" onClick={() => handleReport(comment)}>
                    {t('Report')}
                  </Button>
                )}
                {comment.type === 'suggest' && onRemixWithSuggestion && (
                  <Button
                    variant="plain"
                    type="button"
                    className="om-gc-text-btn"
                    data-accent="true"
                    onClick={() => {
                      reportGameCommentClick('suggestion_remix', game, comment.type);
                      void onRemixWithSuggestion(comment);
                    }}
                  >
                    <RemixIcon name="sparkling-line" size={13} />
                    <span>{t('Remix with this suggestion')}</span>
                  </Button>
                )}
              </div>
            </article>
          ))
        )}
        {state?.nextCursor && !loadError && (
          <Button variant="plain" type="button" className="om-gc-text-btn om-gc-more" onClick={() => load(state.nextCursor)}>
            {t(pageError ? 'Retry' : 'Load more')}
          </Button>
        )}
      </div>

      <footer className="om-gc-composer" hidden={!ready}>
        {!ready ? null : locked ? (
          <div className="om-gc-gate">
            <RemixIcon name="time-line" size={15} />
            <div>
              <strong>{t('Play a little before commenting')}</strong>
              <span>{t('You can comment after {seconds} more seconds of play. Use a quick reaction above for now.', { seconds: remainingSeconds })}</span>
            </div>
          </div>
        ) : source === 'server' && !isSignedIn ? (
          <div className="om-gc-gate">
            <RemixIcon name="lock-line" size={15} />
            <div>
              <strong>{t('Sign in to comment')}</strong>
            </div>
            {onSignIn && (
              <Button variant="plain" type="button" className="om-gc-send" onClick={onSignIn}>{t('Sign in')}</Button>
            )}
          </div>
        ) : (
          <>
            <div className="om-gc-kinds" role="radiogroup" aria-label={t('Comment type')}>
              {WRITABLE_COMMENT_KINDS.map(value => (
                <Button
                  key={value}
                  variant="plain"
                  type="button"
                  role="radio"
                  className="om-gc-chip"
                  aria-checked={kind === value}
                  aria-pressed={kind === value}
                  onClick={() => {
                    setKind(value);
                    reportGameCommentClick('comment_kind', game, value);
                  }}
                >
                  {t(COMMENT_KIND_LABELS[value])}
                </Button>
              ))}
            </div>
            <div className="om-gc-input-row">
              <textarea
                className="om-gc-input"
                aria-label={t('Comment')}
                placeholder={t(KIND_PLACEHOLDERS[kind])}
                maxLength={COMMENT_MAX_LENGTH}
                rows={2}
                value={text}
                onChange={event => setText(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    void handleSubmit();
                  }
                }}
              />
              <IconButton
                variant="plain"
                className="om-gc-send"
                aria-label={t('Post comment')}
                disabled={!text.trim() || submitting}
                onClick={() => void handleSubmit()}
                icon={<RemixIcon name="arrow-up-line" size={16} />}
              />
            </div>
            <p className="om-gc-hint">{t('Links show as plain text. Comments are reviewed before they appear in Hot.')}</p>
          </>
        )}
      </footer>
    </section>
  );
}
