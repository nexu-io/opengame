import { Dialog, Textarea } from '../shims/components';
import { Button } from 'open-design-ui-tabs/button';
import { CloudToolbarButton } from '../components/cloud/CloudToolbarButton';
import { RiArrowGoBackLine, RiArrowUpLine, RiCheckboxCircleLine, RiFocus3Line, RiCloseLine, RiDeleteBinLine, RiPencilLine, RiSparklingLine } from 'open-design-ui-tabs/icons';
import { Tabs, TabsList, TabsTrigger } from 'open-design-ui-tabs/tabs';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { hostedPreviewUrl } from '../platform/hosted-runtime';
import type { DesignCommentRecord } from '../providers/design-cloud-client';
import editorStyles from '../components/cloud/CloudEditor.module.css';
import {
  buildDesignCommentBatchHandoff,
  isCloudCommentStale,
  MAX_CLOUD_COMMENT_BATCH_IDS,
  readCloudCommentAnchorMeta,
  type CloudCommentBatchSendHandler,
  type DesignCommentBatchHandoff,
} from './cloud-comment-handoff';
import { getCloudCommentStreamCopy } from './cloud-comments-copy';
import { CommentAvatar } from './CommentAvatar';
import type { CloudCommentController } from './useCloudComments';

type FilterTab = 'all' | 'open' | 'resolved';

export interface CloudCommentStreamProps {
  comments: CloudCommentController;
  workspaceId: string;
  projectId: string;
  headRevision: string;
  currentFilePath?: string;
  canLocateFile?: (path: string) => boolean;
  canWrite: boolean;
  agentBusy?: boolean;
  annotateMode?: boolean;
  focusedCommentId?: string | null;
  brokenAnchorIds?: ReadonlySet<string>;
  onFocusComment?: (commentId: string | null) => void;
  onLocateComment?: (row: DesignCommentRecord) => void;
  onSendBatchToAi?: CloudCommentBatchSendHandler;
  onClose?: () => void;
}

export function CloudCommentStream({
  comments,
  workspaceId,
  projectId,
  headRevision,
  currentFilePath,
  canLocateFile,
  canWrite,
  agentBusy = false,
  annotateMode = false,
  focusedCommentId = null,
  brokenAnchorIds,
  onFocusComment,
  onLocateComment,
  onSendBatchToAi,
  onClose,
}: CloudCommentStreamProps) {
  const { locale, t } = useI18n();
  const copy = getCloudCommentStreamCopy(locale);
  const containerRef = useRef<HTMLDivElement>(null);
  const focusedCardRef = useRef<HTMLElement>(null);
  const prevFocusedRef = useRef<string | null>(null);

  const [filter, setFilter] = useState<FilterTab>('open');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [editingId, setEditingId] = useState<string>();
  const [generalDraft, setGeneralDraft] = useState('');
  const [editDraft, setEditDraft] = useState('');
  const draft = editingId === undefined ? generalDraft : editDraft;
  const setDraft = editingId === undefined ? setGeneralDraft : setEditDraft;
  const [sendingAi, setSendingAi] = useState(false);
  const [handoff, setHandoff] = useState<DesignCommentBatchHandoff | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [failedPreviews, setFailedPreviews] = useState<Set<string>>(() => new Set());
  const [lightboxPreview, setLightboxPreview] = useState<{ commentId: string; url: string; label: string } | null>(null);
  const [actionError, setActionError] = useState('');

  const rows = comments.comments;

  // Reset transient stream state when switching projects.
  useEffect(() => {
    setSelectedIds(new Set());
    setEditingId(undefined);
    setGeneralDraft('');
    setEditDraft('');
    setHandoff(null);
    setCopyState('idle');
    setFailedPreviews(new Set());
    setLightboxPreview(null);
    setActionError('');
  }, [projectId]);

  // Prune selections for comments that were deleted or resolved.
  useEffect(() => {
    if (!rows) return;
    const activeIds = new Set(rows.filter(r => r.status !== 'resolved').map(r => r.commentId));
    setSelectedIds(prev => {
      let changed = false;
      const next = new Set<string>();
      prev.forEach(id => {
        if (activeIds.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [rows]);

  const editingRow = rows?.find(r => r.commentId === editingId);
  // Recover cleanly if the comment being edited was removed or lost canManage on refresh.
  useEffect(() => {
    if (editingId !== undefined && (!editingRow || editingRow.canManage !== true)) {
      setEditingId(undefined);
      setEditDraft('');
    }
  }, [editingId, editingRow]);

  // A pin may point to a comment hidden by the current filter.
  useEffect(() => {
    if (!rows) return;
    if (focusedCommentId === prevFocusedRef.current) return;
    prevFocusedRef.current = focusedCommentId;
    if (!focusedCommentId) return;
    const match = rows.find(r => r.commentId === focusedCommentId);
    if (match) {
      const tab = match.status === 'resolved' ? 'resolved' : 'open';
      setFilter(prev => prev === tab ? prev : 'all');
    }
  }, [focusedCommentId, rows]);

  useEffect(() => {
    focusedCardRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [focusedCommentId, filter]);

  const counts = useMemo(() => {
    const list = rows ?? [];
    const open = list.filter(r => r.status !== 'resolved').length;
    const resolved = list.length - open;
    return { all: list.length, open, resolved };
  }, [rows]);

  const visibleRows = useMemo(() => {
    const list = rows ?? [];
    if (filter === 'open') return list.filter(r => r.status !== 'resolved');
    if (filter === 'resolved') return list.filter(r => r.status === 'resolved');
    return list;
  }, [rows, filter]);

  const selectableOpenRows = useMemo(
    () => (rows ?? []).filter(r => r.status !== 'resolved'),
    [rows],
  );

  const selectableCapRows = useMemo(
    () => selectableOpenRows.slice(0, MAX_CLOUD_COMMENT_BATCH_IDS),
    [selectableOpenRows],
  );

  // Scope batch selection actions strictly to open comments visible in the active filter tab (OPEND-8427).
  const visibleSelectedIds = useMemo(() => {
    if (selectedIds.size === 0) return selectedIds;
    const visibleOpenIds = new Set(
      visibleRows.filter(r => r.status !== 'resolved').map(r => r.commentId),
    );
    const next = new Set<string>();
    selectedIds.forEach(id => {
      if (visibleOpenIds.has(id)) next.add(id);
    });
    return next;
  }, [selectedIds, visibleRows]);

  const allOpenSelected = selectableCapRows.length > 0
    && selectableCapRows.every(r => selectedIds.has(r.commentId));

  // When canvas annotate mode is active on HTML projects, keep the bottom sidebar composer hidden
  // unless actively editing an existing comment so saving automatically collapses it (OPEND-8423).
  const canCompose = editingId === undefined ? !annotateMode && comments.canComment : editingRow?.canManage === true;
  const canHandOff = canWrite && !agentBusy;

  function handleSelectFilter(nextFilter: FilterTab) {
    setFilter(nextFilter);
    if (focusedCommentId && rows) {
      const match = rows.find(r => r.commentId === focusedCommentId);
      if (match && ((nextFilter === 'open' && match.status === 'resolved') || (nextFilter === 'resolved' && match.status !== 'resolved'))) {
        onFocusComment?.(null);
      }
    }
  }

  function toggleSelected(commentId: string) {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(commentId)) {
        next.delete(commentId);
      } else if (next.size < MAX_CLOUD_COMMENT_BATCH_IDS) {
        next.add(commentId);
      }
      return next;
    });
  }

  function toggleSelectAllOpen() {
    if (allOpenSelected) {
      setSelectedIds(new Set());
      return;
    }
    setSelectedIds(new Set(selectableCapRows.map(r => r.commentId)));
  }

  async function handleSubmitNote() {
    if (!canCompose || !draft.trim()) return;
    setActionError('');
    const targetEditingId = editingId;
    const saved = await comments.mutate(targetEditingId, 'save', draft);
    if (saved) {
      if (targetEditingId !== undefined) {
        setEditingId(undefined);
        setEditDraft('');
      } else {
        setGeneralDraft('');
      }
    }
  }

  async function handleSendSelectedToAi(ids = visibleSelectedIds) {
    if (!rows || ids.size === 0 || comments.pending || sendingAi || !canHandOff) return;
    const payload = buildDesignCommentBatchHandoff({
      workspaceId: comments.workspaceId ?? workspaceId,
      projectId,
      projectRevision: headRevision,
      comments: rows,
      selectedIds: ids,
      client: {
        buildCommentPreviewUrl: (pid, cid) =>
          comments.getPreviewUrl({ projectId: pid, commentId: cid }) ?? '',
      },
    });
    if (!payload) return;
    setSendingAi(true);
    setActionError('');
    setCopyState('idle');
    try {
      if (onSendBatchToAi) {
        const result = await onSendBatchToAi(payload);
        if (result?.handled) {
          setSelectedIds(new Set());
          setHandoff(null);
          return;
        }
      }
      // Only emit container-scoped DOM event when no React handler handled the handoff.
      const event = new CustomEvent('od:design-comment-batch-handoff', {
        bubbles: true,
        cancelable: true,
        detail: payload,
      });
      containerRef.current?.dispatchEvent(event);
      if (!event.defaultPrevented) {
        setHandoff(payload);
      }
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSendingAi(false);
    }
  }

  async function handleCopyPrompt() {
    if (!handoff) return;
    try {
      await navigator.clipboard.writeText(handoff.prompt);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
  }

  async function handleMarkHandoffPendingReview() {
    if (!handoff || comments.pending || !canHandOff) return;
    const updated = await comments.batchSetStatus(handoff.commentIds, 'pending_review');
    if (updated) {
      setSelectedIds(new Set());
      setHandoff(null);
    }
  }

  const manageableHandoffCount = useMemo(() => {
    if (!handoff || !rows) return 0;
    const manageable = new Set(rows.filter(r => r.canManage === true).map(r => r.commentId));
    return handoff.commentIds.filter(id => manageable.has(id)).length;
  }, [handoff, rows]);

  const manageableOpenIds = useMemo(() => {
    if (!rows) return [];
    return rows
      .filter(r => r.status !== 'resolved' && r.canManage === true)
      .map(r => r.commentId)
      .slice(0, MAX_CLOUD_COMMENT_BATCH_IDS);
  }, [rows]);

  async function handleResolveAllOpen() {
    if (!canWrite || comments.pending || agentBusy || manageableOpenIds.length < 2) return;
    setActionError('');
    const updated = await comments.batchSetStatus(manageableOpenIds, 'resolved');
    if (updated) {
      setSelectedIds(new Set());
      setHandoff(null);
    }
  }

  return (
    <div ref={containerRef} className={editorStyles.commentStream} data-testid="cloud-comment-stream">
      <div className={editorStyles.visualHeader}>
        <strong>{copy.title} ({counts.all})</strong>
        <div className={editorStyles.row}>
          {onClose && (
            <CloudToolbarButton icon={<RiCloseLine />} label={t('common.close')} onClick={onClose} />
          )}
        </div>
      </div>

      {agentBusy && (
        <p className={editorStyles.notice} role="status">{copy.agentBusyNotice}</p>
      )}

      <Tabs
        value={filter}
        variant="line"
        size="mini"
        className={editorStyles.commentFilterTabs}
        onValueChange={value => {
          if (value === 'all' || value === 'open' || value === 'resolved') handleSelectFilter(value);
        }}
      >
        <TabsList aria-label={copy.title}>
          <TabsTrigger value="all">{copy.filterAll} ({counts.all})</TabsTrigger>
          <TabsTrigger value="open">{copy.filterOpen} ({counts.open})</TabsTrigger>
          <TabsTrigger value="resolved">{copy.filterResolved} ({counts.resolved})</TabsTrigger>
        </TabsList>
      </Tabs>

      {canWrite && selectableOpenRows.length > 0 && filter !== 'resolved' && (
        <div className={editorStyles.commentBatchHeader}>
          <label className={editorStyles.commentCheckLabel}>
            <input
              type="checkbox"
              checked={allOpenSelected}
              disabled={agentBusy || comments.pending}
              onChange={toggleSelectAllOpen}
            />
            <span>{copy.selectAllOpen}</span>
          </label>
          <div className={editorStyles.row}>
            {visibleSelectedIds.size > 0 && (
              <small>{copy.selectedCount(visibleSelectedIds.size)}</small>
            )}
            {manageableOpenIds.length >= 2 && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                data-testid="cloud-comments-resolve-all"
                disabled={agentBusy || comments.pending}
                onClick={() => void handleResolveAllOpen()}
              >
                {locale === 'zh-CN' ? '全部标为已解决' : 'Resolve all'}
              </Button>
            )}
          </div>
        </div>
      )}

      {!rows && (
        <p className={editorStyles.visualEmpty}>
          {comments.error ? (
            <Button size="xs" variant="ghost" type="button" onClick={() => void comments.refresh()}>{t('preview.retry')}</Button>
          ) : t('common.loading')}
        </p>
      )}

      {rows && visibleRows.length === 0 && (
        <p className={editorStyles.visualEmpty}>
          {rows.length === 0 ? t('chat.comments.emptySaved') : copy.emptyFilter}
        </p>
      )}

      <div className={editorStyles.commentList}>
        {visibleRows.map(row => {
          const meta = readCloudCommentAnchorMeta(row);
          const staleByRev = isCloudCommentStale(row, headRevision);
          const brokenOnCanvas = Boolean(brokenAnchorIds?.has(row.commentId));
          const isStale = staleByRev || brokenOnCanvas;
          const path = comments.getPreviewUrl(row);
          const previewUrl = path && hostedPreviewUrl(path);
          const hasVisualPreview = Boolean(previewUrl && (row.hasPreview || meta.position || meta.region || meta.hasMarks));
          const previewFailed = failedPreviews.has(row.commentId);
          const canLocate = Boolean(
            onLocateComment
            && meta.selector
            && meta.selector !== 'body'
            && !meta.region
            && !meta.hasMarks
            && !brokenOnCanvas
            && (!currentFilePath || row.filePath === currentFilePath || (row.filePath && canLocateFile?.(row.filePath))),
          );
          const isFocused = focusedCommentId === row.commentId;
          const isChecked = selectedIds.has(row.commentId);
          const atCap = !isChecked && selectedIds.size >= MAX_CLOUD_COMMENT_BATCH_IDS;

          return (
            <article
              key={row.commentId}
              className={`${editorStyles.commentCard} ${isFocused ? editorStyles.commentCardFocused : ''}`}
              data-testid={`cloud-comment-card-${row.commentId}`}
              ref={isFocused ? focusedCardRef : undefined}
              onClick={() => {
                if (onLocateComment) onLocateComment(row);
                else onFocusComment?.(row.commentId);
              }}
            >
              <div className={editorStyles.commentCardTop}>
                {canWrite && row.status !== 'resolved' && (
                  <input
                    type="checkbox"
                    aria-label={`${copy.sendToAi(1)}: ${row.body.slice(0, 32)}`}
                    checked={isChecked}
                    disabled={agentBusy || comments.pending || atCap}
                    onClick={e => e.stopPropagation()}
                    onChange={() => toggleSelected(row.commentId)}
                  />
                )}
                <span className={editorStyles.commentAuthor}>
                  <CommentAvatar author={row} />
                  <strong dir="auto">{row.authorDisplayName}</strong>
                </span>
                {row.status === 'pending_review' && (
                  <span className={editorStyles.badgeWarn} data-testid="comment-pending-review-badge">
                    {copy.pendingReview}
                  </span>
                )}
                {row.status === 'resolved' && (
                  <span className={editorStyles.badge}>{copy.resolved}</span>
                )}
                {isStale && (
                  <span
                    className={editorStyles.badgeStale}
                    data-testid="comment-stale-badge"
                    title={brokenOnCanvas ? copy.staleAnchorHint : copy.staleBadge}
                  >
                    {copy.staleBadge}
                  </span>
                )}
              </div>

              {brokenOnCanvas && (
                <small className={editorStyles.commentStaleHint}>{copy.staleAnchorHint}</small>
              )}

              <p className={editorStyles.commentBody} dir="auto">{row.body}</p>

              <div className={editorStyles.commentMeta}>
                {hasVisualPreview && previewUrl && (
                  previewFailed ? (
                    <small className={editorStyles.commentMeta}>{copy.previewUnavailable}</small>
                  ) : (
                    <Button
                      type="button"
                      variant="plain"
                      className={editorStyles.commentThumbBtn}
                      aria-label={copy.previewAlt}
                      data-testid={`cloud-comment-thumb-${row.commentId}`}
                      onClick={event => {
                        event.stopPropagation();
                        setLightboxPreview({
                          commentId: row.commentId,
                          url: previewUrl,
                          label: meta.label || row.filePath || copy.previewAlt,
                        });
                      }}
                    >
                      <img src={previewUrl} alt={copy.previewAlt} loading="lazy"
                        onError={() => setFailedPreviews(prev => new Set(prev).add(row.commentId))} />
                    </Button>
                  )
                )}
                <div className={editorStyles.commentSource}>
                  <span>{row.filePath ? <bdi>{row.filePath}</bdi> : copy.projectNote}</span>
                  {meta.label && <span dir="auto">{meta.label}</span>}
                </div>
                {canLocate && (
                  <CloudToolbarButton label={copy.locateOnCanvas} icon={<RiFocus3Line />}
                    type="button"
                    onClick={e => {
                      e.stopPropagation();
                      onLocateComment?.(row);
                    }}
                  />
                )}
              </div>

              <div className={editorStyles.commentActions}>
                {canWrite && row.status !== 'resolved' && visibleSelectedIds.size === 0 && (
                  <Button size="xs" variant="secondary" className={editorStyles.commentAi} icon={<RiSparklingLine />}
                    disabled={sendingAi || comments.pending || !canHandOff}
                    onClick={event => {
                      event.stopPropagation();
                      void handleSendSelectedToAi(new Set([row.commentId]));
                    }}>
                    {copy.sendOne}
                  </Button>
                )}
                {row.canManage === true && !editingId && <>
                  <CloudToolbarButton icon={<RiPencilLine />} label={t('common.edit')}
                    type="button"
                    disabled={comments.pending || (!annotateMode && Boolean(generalDraft))}
                    onClick={e => {
                      e.stopPropagation();
                      setEditingId(row.commentId);
                      setEditDraft(row.body);
                    }}
                  />
                  {row.status !== 'resolved' && (
                    <CloudToolbarButton icon={<RiCheckboxCircleLine />} label={copy.resolve}
                      type="button"
                      disabled={comments.pending}
                      onClick={e => {
                        e.stopPropagation();
                        void comments.mutate(row.commentId, 'resolve');
                      }}
                    />
                  )}
                  {row.status !== 'open' && (
                    <CloudToolbarButton icon={<RiArrowGoBackLine />} label={copy.reopen}
                      type="button"
                      disabled={comments.pending}
                      onClick={e => {
                        e.stopPropagation();
                        void comments.mutate(row.commentId, 'reopen');
                      }}
                    />
                  )}
                  <CloudToolbarButton icon={<RiDeleteBinLine />} label={t('common.delete')}
                    type="button"
                    disabled={comments.pending}
                    onClick={e => {
                      e.stopPropagation();
                      void comments.mutate(row.commentId, 'delete');
                    }}
                  />
                </>}
              </div>
            </article>
          );
        })}
      </div>

      {handoff && canWrite && (
        <div className={editorStyles.handoffCard} role="status" data-testid="cloud-comment-handoff-card">
          <strong>{copy.handoffReadyTitle(handoff.commentIds.length)}</strong>
          {copyState === 'failed' && <>
            <span role="alert">{t('useEverywhere.copyFailed')}</span>
            <Textarea readOnly rows={3} aria-label={copy.copyPrompt} value={handoff.prompt}
              onFocus={event => event.currentTarget.select()} />
          </>}
          <div className={editorStyles.row}>
            <Button size="xs" variant="ghost" type="button" onClick={() => void handleCopyPrompt()}>
              {copyState === 'copied' ? copy.copiedPrompt : copy.copyPrompt}
            </Button>
            {manageableHandoffCount > 0 && (
              <Button size="xs" variant="primary"
                type="button"
                disabled={!canHandOff || comments.pending}
                onClick={() => void handleMarkHandoffPendingReview()}
              >
                {copy.markPendingReview}
              </Button>
            )}
            <Button size="xs" variant="ghost" type="button" onClick={() => setHandoff(null)}>
              {copy.cancel}
            </Button>
          </div>
        </div>
      )}

      {canWrite && visibleSelectedIds.size > 0 && (
        <div className={editorStyles.visualFooter}>
          <Button size="xs" variant="primary"
            type="button"
            data-testid="cloud-comments-send-to-ai"
            disabled={sendingAi || Boolean(comments.pending) || !canHandOff}
            onClick={() => void handleSendSelectedToAi(visibleSelectedIds)}
          >
            {sendingAi ? copy.sendingToAi : copy.sendToAi(visibleSelectedIds.size)}
          </Button>
        </div>
      )}

      {rows && canCompose && (
        <form
          className={editorStyles.commentComposer}
          onSubmit={event => {
            event.preventDefault();
            void handleSubmitNote();
          }}
        >
          <Textarea
            aria-label={t('chat.tabComments')}
            placeholder={copy.commentPlaceholder}
            rows={2}
            dir="auto"
            disabled={comments.pending}
            style={{ minHeight: 44, padding: '3px 4px', resize: 'none', border: 0, background: 'transparent' }}
            value={draft}
            onChange={event => setDraft(event.target.value)}
          />
          <div className={editorStyles.row}>
            <CloudToolbarButton variant="primary" type="submit" disabled={comments.pending || !draft.trim()}
              icon={<RiArrowUpLine />} label={editingId ? t('common.save') : copy.submitComment} />
            {editingId && (
              <Button size="xs" variant="ghost"
                type="button"
                disabled={comments.pending}
                onClick={() => {
                  setEditingId(undefined);
                  setDraft('');
                }}
              >
                {copy.cancel}
              </Button>
            )}
          </div>
        </form>
      )}

      {(actionError || comments.error) && (
        <p role="alert" className={editorStyles.visualError}>
          {actionError || comments.error}
        </p>
      )}

      {lightboxPreview && (
        <Dialog
          role="dialog"
          className={editorStyles.commentPreviewDialog}
          inertBackground
          closeOnEscape
          onClose={() => setLightboxPreview(null)}
        >
          <div className={editorStyles.commentPreviewHeader}>
            <bdi>{lightboxPreview.label}</bdi>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              icon={<RiCloseLine />}
              aria-label={copy.closePreview}
              data-testid="cloud-comment-preview-close"
              onClick={() => setLightboxPreview(null)}
            />
          </div>
          <img
            className={editorStyles.commentPreviewImg}
            src={lightboxPreview.url}
            alt={copy.previewAlt}
            onError={() => {
              setFailedPreviews(prev => new Set(prev).add(lightboxPreview.commentId));
              setLightboxPreview(null);
            }}
          />
        </Dialog>
      )}
    </div>
  );
}
