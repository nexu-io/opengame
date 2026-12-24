/**
 * Native TV Studio staged quote confirmation card rendered inside SuperAgent turns (OPEND-8429).
 *
 * Uses the shared borderless tonal approval recipe (`.om-sa-approval`) and shared `Button`
 * control. Confirms directly against the same-origin OpenTV endpoint, which immediately
 * dispatches the quoted canvas nodes and streams live progress to the right-side canvas.
 */
import { Button } from 'open-design-ui/button';
import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../i18n/I18n';
import { useAccountSummary } from '../motion/AccountSettings';
import { openBalanceGate } from '../motion/monetization/monetizationGateBus';
import {
  confirmTvStageQuote,
  fetchTvQuoteConfirmationStatus,
  formatTvQuoteNodeLabel,
  inspectTvStageQuoteLiveState,
  isPartialTvStageQuote,
  isTvQuoteConfirmedCached,
  refreshTvStageQuote,
  resolveTvQuoteWorkspaceId,
  type TvQuoteConfirmErrorKind,
  type TvStageQuoteCardData,
} from './tvStageQuote';
import { RiAlertLine, RiCheckLine, RiClapperboardLine, RiCloseLine, RiRefreshLine } from 'open-design-ui/icons';

export interface TvStageQuoteFocusPayload {
  projectId: string;
  canvasId: string;
  nodeIds: string[];
  artifactId?: string;
}

export interface TvStageQuoteCardProps {
  card: TvStageQuoteCardData;
  isLatest?: boolean;
  continueDisabled?: boolean;
  onOpenArtifactId?: (artifactId: string) => void;
  onFocusTvCanvasNodes?: (payload: TvStageQuoteFocusPayload) => void;
  onContinueTvWorkflow?: (prompt: string) => void;
  onNotify?: (message: string, tone?: 'info' | 'error') => void;
}

type CardState = 'ready' | 'confirming' | 'confirmed' | 'covered' | 'dismissed';

const STAGE_LABEL_KEYS: Record<string, string> = {
  casting: 'Casting',
  keyframes: 'Keyframes',
  production: 'Production',
  video: 'Production',
  audio: 'Audio',
  stitch: 'Final stitch',
  retake: 'Retake',
};

function formatCreditCount(raw: string, formatNumber: (n: number) => string): string {
  const num = Number(raw);
  return Number.isFinite(num) ? formatNumber(num) : raw;
}

export function TvStageQuoteCard({
  card,
  isLatest = false,
  continueDisabled = false,
  onOpenArtifactId,
  onFocusTvCanvasNodes,
  onContinueTvWorkflow,
  onNotify,
}: TvStageQuoteCardProps) {
  const { t, formatNumber } = useI18n();
  const { account } = useAccountSummary();
  const accountWorkspaceId = account?.activeWorkspace?.externalWorkspaceId ?? account?.activeWorkspace?.id ?? null;
  const workspaceId = resolveTvQuoteWorkspaceId(card, accountWorkspaceId);

  const [activeCard, setActiveCard] = useState<TvStageQuoteCardData>(card);
  const [refreshing, setRefreshing] = useState(false);

  const [state, setState] = useState<CardState>(() => (
    card.alreadyExecutedInChat || isTvQuoteConfirmedCached(card.quoteId, workspaceId) ? 'confirmed' : 'ready'
  ));
  const [errorInfo, setErrorInfo] = useState<{ kind: TvQuoteConfirmErrorKind; message: string } | null>(null);

  useEffect(() => {
    setActiveCard(card);
    setRefreshing(false);
    if (card.alreadyExecutedInChat || isTvQuoteConfirmedCached(card.quoteId, workspaceId)) {
      setState('confirmed');
      setErrorInfo(null);
      return;
    }
    setState('ready');
    setErrorInfo(null);
  }, [card, workspaceId]);

  // Verify live server confirmation state on mount for every visible card so historical cards
  // remain accurate across follow-up turns and page reloads, downgrading already-completed cards
  // (OPEND-8697) and proactively surfacing Refresh quote when the canvas changed (OPEND-8758).
  useEffect(() => {
    if (!activeCard.canConfirmInChat || !activeCard.quoteId || !workspaceId || state !== 'ready') return;
    let cancelled = false;
    void fetchTvQuoteConfirmationStatus(activeCard.quoteId, workspaceId).then(async (status) => {
      if (cancelled) return;
      if (status === 'confirmed') {
        setState('confirmed');
        setErrorInfo(null);
        return;
      }
      if (status === 'unconfirmed' && activeCard.projectId && activeCard.canvasId) {
        const live = await inspectTvStageQuoteLiveState(activeCard, workspaceId);
        if (cancelled) return;
        if (live.kind === 'all_covered') {
          setState('covered');
          setErrorInfo(null);
          return;
        }
        if (live.kind === 'revision_stale') {
          if (live.activeNodeIds.length > 0 || live.completedNodeIds.length > 0) {
            setActiveCard((prev) => ({
              ...prev,
              activeNodeIds: live.activeNodeIds,
              completedNodeIds: live.completedNodeIds,
            }));
          }
          setErrorInfo({
            kind: 'expired_or_conflict',
            message: t('The canvas changed or this quote expired. Refresh the quote to continue.'),
          });
          return;
        }
        if (live.kind === 'ready' && (live.activeNodeIds.length > 0 || live.completedNodeIds.length > 0)) {
          setActiveCard((prev) => ({
            ...prev,
            activeNodeIds: live.activeNodeIds,
            completedNodeIds: live.completedNodeIds,
          }));
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeCard.canConfirmInChat, activeCard.canvasId, activeCard.expectedRevision, activeCard.projectId, activeCard.quoteId, state, t, workspaceId]);

  const focusNodeIds = useMemo(() => {
    if (activeCard.nodeIds?.length) return activeCard.nodeIds;
    if (activeCard.nodeId) return [activeCard.nodeId];
    return activeCard.pricedNodeIds;
  }, [activeCard.nodeId, activeCard.nodeIds, activeCard.pricedNodeIds]);

  const creditsLabel = formatCreditCount(activeCard.baselineCost, formatNumber);
  const retakeCapNum = Number(activeCard.retakeCap);
  const hasRetakeCap = Number.isFinite(retakeCapNum) && retakeCapNum > 0;
  const retakeCapLabel = formatCreditCount(activeCard.retakeCap, formatNumber);
  const retakeCapPercent = activeCard.retakeCapPercent ?? 20;
  const stageKey = activeCard.stage ? STAGE_LABEL_KEYS[activeCard.stage.toLowerCase()] : undefined;
  const stageBadge = stageKey ? t(stageKey) : undefined;
  const nodeCount = focusNodeIds.length;
  const isPartial = isPartialTvStageQuote(activeCard);
  const totalCanvasNodes = typeof activeCard.totalCanvasNodeCount === 'number' && activeCard.totalCanvasNodeCount > nodeCount
    ? activeCard.totalCanvasNodeCount
    : undefined;
  const remainingNodes = typeof activeCard.remainingUnfinishedNodeCount === 'number'
    ? activeCard.remainingUnfinishedNodeCount
    : (totalCanvasNodes !== undefined ? Math.max(0, totalCanvasNodes - nodeCount) : undefined);
  const scopePill = isPartial
    ? (totalCanvasNodes !== undefined
      ? t('Partial stage · {count}/{total} nodes', { count: nodeCount, total: totalCanvasNodes })
      : t('Stage subset · {count} nodes', { count: nodeCount }))
    : (nodeCount > 0
      ? t('Full canvas · {count} nodes', { count: nodeCount })
      : t('Full canvas'));
  const targetBadge = stageBadge
    ? `${stageBadge} · ${totalCanvasNodes !== undefined ? t('{count}/{total} nodes', { count: nodeCount, total: totalCanvasNodes }) : t('{count} nodes', { count: nodeCount })}`
    : scopePill;
  const pricedNodeDisplayNames = useMemo(
    () => activeCard.pricedNodeIds.map((id) => formatTvQuoteNodeLabel(id, activeCard.pricedNodeLabels)),
    [activeCard.pricedNodeIds, activeCard.pricedNodeLabels],
  );
  const hasReadableLabels = useMemo(
    () => activeCard.pricedNodeIds.some((id) => Boolean(activeCard.pricedNodeLabels?.[id]?.trim())),
    [activeCard.pricedNodeIds, activeCard.pricedNodeLabels],
  );
  const inlineNodePreview = hasReadableLabels && pricedNodeDisplayNames.length > 0 && pricedNodeDisplayNames.length <= 3
    ? pricedNodeDisplayNames.join(' · ')
    : undefined;
  const activeOverlapCount = activeCard.activeNodeIds?.length ?? 0;
  const completedOverlapCount = activeCard.completedNodeIds?.length ?? 0;
  const overlapWarning = state !== 'confirmed' && (activeOverlapCount > 0 || completedOverlapCount > 0)
    ? (activeOverlapCount > 0 && completedOverlapCount > 0
      ? t('Overlap warning: {active} node(s) are already running and {completed} are already completed. Confirming will regenerate and bill them again.', {
          active: activeOverlapCount,
          completed: completedOverlapCount,
        })
      : activeOverlapCount > 0
        ? t('Overlap warning: {active} node(s) are already running on this canvas. Confirming will run and bill them again.', {
            active: activeOverlapCount,
          })
        : t('Overlap warning: {completed} node(s) are already completed. Confirming will regenerate and bill them again.', {
            completed: completedOverlapCount,
          }))
    : undefined;

  if (state === 'dismissed') return null;

  const focusCanvas = () => {
    if (activeCard.projectId && onFocusTvCanvasNodes) {
      onFocusTvCanvasNodes({
        projectId: activeCard.projectId,
        canvasId: activeCard.canvasId,
        nodeIds: focusNodeIds,
        artifactId: activeCard.canvasArtifactId,
      });
      return;
    }
    if (activeCard.canvasArtifactId && onOpenArtifactId) {
      onOpenArtifactId(activeCard.canvasArtifactId);
    }
  };

  const handleConfirm = async () => {
    if (!workspaceId || state === 'confirming' || state === 'confirmed' || refreshing) return;
    setState('confirming');
    setErrorInfo(null);
    const result = await confirmTvStageQuote(activeCard, workspaceId);
    if (result.ok) {
      setState('confirmed');
      onNotify?.(t('TV canvas stage confirmed and running on the right canvas.'), 'info');
      focusCanvas();
      return;
    }
    setState('ready');
    if (result.kind === 'balance') {
      openBalanceGate({
        pageName: 'creative_studio',
        studioId: 'tv',
        reason: 'insufficient_balance',
        mediaFailure: true,
      });
      setErrorInfo({
        kind: 'balance',
        message: t('Insufficient balance to run this TV canvas stage. Top up credits and confirm again.'),
      });
      return;
    }
    if (result.kind === 'expired_or_conflict') {
      setErrorInfo({
        kind: 'expired_or_conflict',
        message: t('The canvas changed or this quote expired. Refresh the quote to continue.'),
      });
      return;
    }
    if (result.kind === 'auth') {
      setErrorInfo({
        kind: 'auth',
        message: t('Sign in or check workspace write permission before confirming this stage.'),
      });
      return;
    }
    setErrorInfo({
      kind: 'generic',
      message: result.message || t('Could not confirm this TV canvas quote. Please try again.'),
    });
  };

  const handleRefreshQuote = async () => {
    if (!workspaceId || refreshing || state === 'confirming' || state === 'confirmed' || state === 'covered') return;
    setRefreshing(true);
    const result = await refreshTvStageQuote(activeCard, workspaceId);
    setRefreshing(false);
    if (result.ok) {
      setActiveCard(result.card);
      setErrorInfo(null);
      if (result.card.allCovered) {
        setState('covered');
        return;
      }
      setState('ready');
      onNotify?.(t('Quote refreshed with latest canvas state. Review credits and confirm.'), 'info');
      return;
    }
    if (result.kind === 'auth') {
      setErrorInfo({
        kind: 'auth',
        message: t('Sign in or check workspace write permission before confirming this stage.'),
      });
      return;
    }
    setErrorInfo({
      kind: result.kind,
      message: result.message || t('Could not refresh this TV canvas quote. Ask Super Agent to re-quote.'),
    });
  };

  const isConfirmed = state === 'confirmed';
  const isCovered = state === 'covered';
  const isSettled = isConfirmed || isCovered;
  const heading = isCovered
    ? t('TV canvas stage already covered')
    : isConfirmed
      ? t('TV canvas stage running')
      : t('Confirm TV canvas stage');
  const summaryText = isCovered
    ? t('All nodes in this quote are already running or completed on the canvas. No need to confirm again.')
    : isConfirmed
    ? (isPartial
      ? (remainingNodes !== undefined && remainingNodes > 0
        ? t('Confirmed {count} of {total} nodes ({credits} credits). Watch progress on the right TV canvas; {remaining} remaining workflow nodes have not started yet.', {
            count: nodeCount,
            total: totalCanvasNodes ?? (nodeCount + remainingNodes),
            credits: creditsLabel,
            remaining: remainingNodes,
          })
        : remainingNodes === 0
          ? t('Confirmed {count} nodes ({credits} credits). All remaining workflow nodes on this canvas are now running or completed.', {
              count: nodeCount,
              credits: creditsLabel,
            })
          : t('Confirmed {count} nodes in this stage ({credits} credits). Remaining workflow nodes on the canvas have not started yet; once happy, continue below.', {
              count: nodeCount,
              credits: creditsLabel,
            }))
      : t('Confirmed ({credits} credits). Follow live node progress directly on the right TV canvas.', { credits: creditsLabel }))
    : activeCard.canConfirmInChat
      ? (isPartial && totalCanvasNodes !== undefined
        ? (remainingNodes === 0
          ? (hasRetakeCap
            ? t('Base estimate {credits} credits for the remaining {count}/{total} nodes (+ up to {retakeCapPercent}% / {retakeCap} credits separate retake reserve). Confirmed nodes start running directly on the right canvas.', {
                credits: creditsLabel,
                count: nodeCount,
                total: totalCanvasNodes,
                retakeCapPercent,
                retakeCap: retakeCapLabel,
              })
            : t('Base estimate {credits} credits for the remaining {count}/{total} nodes (+ up to {retakeCapPercent}% separate retake reserve). Confirmed nodes start running directly on the right canvas.', {
                credits: creditsLabel,
                count: nodeCount,
                total: totalCanvasNodes,
                retakeCapPercent,
              }))
          : (hasRetakeCap
            ? t('Base estimate {credits} credits for this stage only ({count}/{total} nodes; + up to {retakeCapPercent}% / {retakeCap} credits separate retake reserve). Remaining nodes will wait until you continue.', {
                credits: creditsLabel,
                count: nodeCount,
                total: totalCanvasNodes,
                retakeCapPercent,
                retakeCap: retakeCapLabel,
              })
            : t('Base estimate {credits} credits for this stage only ({count}/{total} nodes; + up to {retakeCapPercent}% separate retake reserve). Remaining nodes will wait until you continue.', {
                credits: creditsLabel,
                count: nodeCount,
                total: totalCanvasNodes,
                retakeCapPercent,
              })))
        : (hasRetakeCap
          ? t('Base estimate {credits} credits (+ up to {retakeCapPercent}% / {retakeCap} credits separate retake reserve). Confirmed nodes start running directly on the right canvas.', {
              credits: creditsLabel,
              retakeCapPercent,
              retakeCap: retakeCapLabel,
            })
          : t('Base estimate {credits} credits (+ up to {retakeCapPercent}% separate retake reserve). Confirmed nodes start running directly on the right canvas.', {
              credits: creditsLabel,
              retakeCapPercent,
            })))
      : t('Estimated {credits} credits. Open the TV canvas to review the full node list and confirm.', { credits: creditsLabel });

  const showContinueRemaining = isPartial && remainingNodes !== 0 && isLatest && Boolean(onContinueTvWorkflow);

  const handleContinueRemaining = () => {
    if (!onContinueTvWorkflow || continueDisabled) return;
    onContinueTvWorkflow(
      t('The current TV canvas stage has started. Please check progress and quote/generate the remaining unfinished nodes in this workflow.'),
    );
  };

  return (
    <section
      className="om-sa-approval om-sa-tv-quote"
      data-tv-quote-state={isCovered ? 'covered' : isConfirmed ? 'confirmed' : errorInfo ? 'error' : 'ready'}
      aria-label={heading}
    >
      <div className="om-sa-approval-head">
        <span className="om-sa-approval-icon" data-kind={isSettled ? 'confirmed' : 'generation'}>
          {isSettled ? <RiCheckLine size={16} aria-hidden="true" /> : <RiClapperboardLine size={17} aria-hidden="true" />}
        </span>
        <div className="om-sa-approval-copy">
          <div className="om-sa-approval-title-row">
            <h3 className="om-sa-approval-title">{heading}</h3>
            <span className="om-sa-approval-target" title={targetBadge}>
              {targetBadge}
            </span>
          </div>
          <p className="om-sa-approval-summary">{summaryText}</p>
        </div>
      </div>

      {overlapWarning && !errorInfo && (
        <div className="om-sa-tv-quote-error" role="alert">
          <RiAlertLine size={14} aria-hidden="true" />
          <span>{overlapWarning}</span>
        </div>
      )}

      {errorInfo && (
        <div className="om-sa-tv-quote-error" role="alert">
          <RiAlertLine size={14} aria-hidden="true" />
          <span>{errorInfo.message}</span>
        </div>
      )}

      {activeCard.pricedNodeIds.length > 0 && (
        <details className="om-sa-approval-details">
          <summary className="om-sa-approval-details-toggle">
            <span>
              {inlineNodePreview
                ? t('Included nodes ({count}): {names}', { count: activeCard.pricedNodeIds.length, names: inlineNodePreview })
                : t('Included nodes ({count})', { count: activeCard.pricedNodeIds.length })}
            </span>
          </summary>
          <pre className="om-sa-approval-pre">{pricedNodeDisplayNames.join('\n')}</pre>
        </details>
      )}

      <div className="om-sa-approval-actions">
        {isSettled ? (
          <>
            {isConfirmed && showContinueRemaining && (
              <Button
                variant="plain"
                type="button"
                className="om-sa-approval-btn"
                data-primary
                disabled={continueDisabled}
                onClick={handleContinueRemaining}
              >
                <span>{t('Continue remaining nodes')}</span>
              </Button>
            )}
            {(activeCard.canvasArtifactId || (activeCard.projectId && onFocusTvCanvasNodes)) && (
              <Button
                variant="plain"
                type="button"
                className="om-sa-approval-btn"
                onClick={focusCanvas}
              >
                <span>{t('Focus on canvas')}</span>
              </Button>
            )}
          </>
        ) : activeCard.canConfirmInChat ? (
          <>
            {errorInfo?.kind === 'expired_or_conflict' ? (
              <Button
                variant="plain"
                type="button"
                className="om-sa-approval-btn"
                data-primary
                disabled={!workspaceId || refreshing}
                onClick={() => { void handleRefreshQuote(); }}
              >
                <RiRefreshLine size={15} aria-hidden="true" />
                <span>{refreshing ? t('Refreshing quote…') : t('Refresh quote')}</span>
              </Button>
            ) : (
              <Button
                variant="plain"
                type="button"
                className="om-sa-approval-btn"
                data-primary
                disabled={!workspaceId || state === 'confirming' || refreshing}
                onClick={() => { void handleConfirm(); }}
              >
                <RiCheckLine size={15} aria-hidden="true" />
                <span>{state === 'confirming' ? t('Confirming…') : t('Confirm & run')}</span>
              </Button>
            )}
            {(activeCard.canvasArtifactId || (activeCard.projectId && onFocusTvCanvasNodes)) && (
              <Button
                variant="plain"
                type="button"
                className="om-sa-approval-btn"
                disabled={state === 'confirming' || refreshing}
                onClick={focusCanvas}
              >
                <span>{t('Open canvas')}</span>
              </Button>
            )}
            <Button
              variant="plain"
              type="button"
              className="om-sa-approval-btn"
              data-quiet
              disabled={state === 'confirming' || refreshing}
              onClick={() => setState('dismissed')}
            >
              <RiCloseLine size={14} aria-hidden="true" />
              <span>{t('Cancel')}</span>
            </Button>
          </>
        ) : (
          <>
            {(activeCard.canvasArtifactId || (activeCard.projectId && onFocusTvCanvasNodes)) && (
              <Button
                variant="plain"
                type="button"
                className="om-sa-approval-btn"
                data-primary
                onClick={focusCanvas}
              >
                <span>{t('Open canvas to confirm')}</span>
              </Button>
            )}
            <Button
              variant="plain"
              type="button"
              className="om-sa-approval-btn"
              data-quiet
              onClick={() => setState('dismissed')}
            >
              <RiCloseLine size={14} aria-hidden="true" />
              <span>{t('Cancel')}</span>
            </Button>
          </>
        )}
      </div>
    </section>
  );
}
