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
  isPartialTvStageQuote,
  isTvQuoteConfirmedCached,
  resolveTvQuoteWorkspaceId,
  type TvQuoteConfirmErrorKind,
  type TvStageQuoteCardData,
} from './tvStageQuote';
import { RiAlertLine, RiCheckLine, RiClapperboardLine, RiCloseLine } from 'open-design-ui/icons';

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

type CardState = 'ready' | 'confirming' | 'confirmed' | 'dismissed';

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

  const [state, setState] = useState<CardState>(() => (
    card.alreadyExecutedInChat || isTvQuoteConfirmedCached(card.quoteId, workspaceId) ? 'confirmed' : 'ready'
  ));
  const [errorInfo, setErrorInfo] = useState<{ kind: TvQuoteConfirmErrorKind; message: string } | null>(null);

  useEffect(() => {
    if (card.alreadyExecutedInChat || isTvQuoteConfirmedCached(card.quoteId, workspaceId)) {
      setState('confirmed');
      setErrorInfo(null);
      return;
    }
    setState('ready');
    setErrorInfo(null);
  }, [card.id, card.quoteId, card.alreadyExecutedInChat, workspaceId]);

  // Verify live server confirmation state on mount for every visible card so historical cards
  // remain accurate across follow-up turns and page reloads.
  useEffect(() => {
    if (!card.canConfirmInChat || !card.quoteId || !workspaceId || state !== 'ready') return;
    let cancelled = false;
    void fetchTvQuoteConfirmationStatus(card.quoteId, workspaceId).then((status) => {
      if (cancelled) return;
      if (status === 'confirmed') {
        setState('confirmed');
        setErrorInfo(null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [card.canConfirmInChat, card.quoteId, state, workspaceId]);

  const focusNodeIds = useMemo(() => {
    if (card.nodeIds?.length) return card.nodeIds;
    if (card.nodeId) return [card.nodeId];
    return card.pricedNodeIds;
  }, [card.nodeId, card.nodeIds, card.pricedNodeIds]);

  const creditsLabel = formatCreditCount(card.baselineCost, formatNumber);
  const stageKey = card.stage ? STAGE_LABEL_KEYS[card.stage.toLowerCase()] : undefined;
  const stageBadge = stageKey ? t(stageKey) : undefined;
  const nodeCount = focusNodeIds.length;
  const isPartial = isPartialTvStageQuote(card);
  const totalCanvasNodes = typeof card.totalCanvasNodeCount === 'number' && card.totalCanvasNodeCount > nodeCount
    ? card.totalCanvasNodeCount
    : undefined;
  const remainingNodes = totalCanvasNodes !== undefined ? totalCanvasNodes - nodeCount : undefined;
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
    () => card.pricedNodeIds.map((id) => formatTvQuoteNodeLabel(id, card.pricedNodeLabels)),
    [card.pricedNodeIds, card.pricedNodeLabels],
  );
  const hasReadableLabels = useMemo(
    () => card.pricedNodeIds.some((id) => Boolean(card.pricedNodeLabels?.[id]?.trim())),
    [card.pricedNodeIds, card.pricedNodeLabels],
  );
  const inlineNodePreview = hasReadableLabels && pricedNodeDisplayNames.length > 0 && pricedNodeDisplayNames.length <= 3
    ? pricedNodeDisplayNames.join(' · ')
    : undefined;
  const activeOverlapCount = card.activeNodeIds?.length ?? 0;
  const completedOverlapCount = card.completedNodeIds?.length ?? 0;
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
    if (card.projectId && onFocusTvCanvasNodes) {
      onFocusTvCanvasNodes({
        projectId: card.projectId,
        canvasId: card.canvasId,
        nodeIds: focusNodeIds,
        artifactId: card.canvasArtifactId,
      });
      return;
    }
    if (card.canvasArtifactId && onOpenArtifactId) {
      onOpenArtifactId(card.canvasArtifactId);
    }
  };

  const handleConfirm = async () => {
    if (!workspaceId || state === 'confirming' || state === 'confirmed') return;
    setState('confirming');
    setErrorInfo(null);
    const result = await confirmTvStageQuote(card, workspaceId);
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
        message: t('The canvas changed or this quote expired. Ask Super Agent to refresh the quote.'),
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

  const isConfirmed = state === 'confirmed';
  const heading = isConfirmed
    ? t('TV canvas stage running')
    : t('Confirm TV canvas stage');
  const summaryText = isConfirmed
    ? (isPartial
      ? (remainingNodes !== undefined && remainingNodes > 0
        ? t('Confirmed {count} of {total} nodes ({credits} credits). Watch progress on the right TV canvas; {remaining} remaining workflow nodes have not started yet.', {
            count: nodeCount,
            total: totalCanvasNodes!,
            credits: creditsLabel,
            remaining: remainingNodes,
          })
        : t('Confirmed {count} nodes in this stage ({credits} credits). Remaining workflow nodes on the canvas have not started yet; once happy, continue below.', {
            count: nodeCount,
            credits: creditsLabel,
          }))
      : t('Confirmed ({credits} credits). Follow live node progress directly on the right TV canvas.', { credits: creditsLabel }))
    : card.canConfirmInChat
      ? (isPartial && totalCanvasNodes !== undefined
        ? t('Estimated {credits} credits for this stage only ({count}/{total} nodes; includes up to {retakeCapPercent}% retake buffer). Remaining nodes will wait until you continue.', {
            credits: creditsLabel,
            count: nodeCount,
            total: totalCanvasNodes,
            retakeCapPercent: card.retakeCapPercent ?? 20,
          })
        : t('Estimated {credits} credits (includes up to {retakeCapPercent}% retake buffer). Confirmed nodes start running directly on the right canvas.', {
            credits: creditsLabel,
            retakeCapPercent: card.retakeCapPercent ?? 20,
          }))
      : t('Estimated {credits} credits. Open the TV canvas to review the full node list and confirm.', { credits: creditsLabel });

  const handleContinueRemaining = () => {
    if (!onContinueTvWorkflow || continueDisabled) return;
    onContinueTvWorkflow(
      t('The current TV canvas stage has started. Please check progress and quote/generate the remaining unfinished nodes in this workflow.'),
    );
  };

  return (
    <section
      className="om-sa-approval om-sa-tv-quote"
      data-tv-quote-state={isConfirmed ? 'confirmed' : errorInfo ? 'error' : 'ready'}
      aria-label={heading}
    >
      <div className="om-sa-approval-head">
        <span className="om-sa-approval-icon" data-kind={isConfirmed ? 'confirmed' : 'generation'}>
          {isConfirmed ? <RiCheckLine size={16} aria-hidden="true" /> : <RiClapperboardLine size={17} aria-hidden="true" />}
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

      {card.pricedNodeIds.length > 0 && (
        <details className="om-sa-approval-details">
          <summary className="om-sa-approval-details-toggle">
            <span>
              {inlineNodePreview
                ? t('Included nodes ({count}): {names}', { count: card.pricedNodeIds.length, names: inlineNodePreview })
                : t('Included nodes ({count})', { count: card.pricedNodeIds.length })}
            </span>
          </summary>
          <pre className="om-sa-approval-pre">{pricedNodeDisplayNames.join('\n')}</pre>
        </details>
      )}

      <div className="om-sa-approval-actions">
        {isConfirmed ? (
          <>
            {isPartial && isLatest && onContinueTvWorkflow && (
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
            {(card.canvasArtifactId || (card.projectId && onFocusTvCanvasNodes)) && (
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
        ) : card.canConfirmInChat ? (
          <>
            <Button
              variant="plain"
              type="button"
              className="om-sa-approval-btn"
              data-primary
              disabled={!workspaceId || state === 'confirming' || errorInfo?.kind === 'expired_or_conflict'}
              onClick={() => { void handleConfirm(); }}
            >
              <RiCheckLine size={15} aria-hidden="true" />
              <span>{state === 'confirming' ? t('Confirming…') : t('Confirm & run')}</span>
            </Button>
            {(card.canvasArtifactId || (card.projectId && onFocusTvCanvasNodes)) && (
              <Button
                variant="plain"
                type="button"
                className="om-sa-approval-btn"
                disabled={state === 'confirming'}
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
              disabled={state === 'confirming'}
              onClick={() => setState('dismissed')}
            >
              <RiCloseLine size={14} aria-hidden="true" />
              <span>{t('Cancel')}</span>
            </Button>
          </>
        ) : (
          <>
            {(card.canvasArtifactId || (card.projectId && onFocusTvCanvasNodes)) && (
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
