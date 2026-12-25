import { RiArrowRightUpLine, RiCloseLine, RiErrorWarningLine, RiPauseLine, RiRefreshLine } from 'open-design-ui-studio/icons';
import { Button } from 'open-design-ui-studio/button';
import { useEffect, useRef, useState } from 'react';
import { assetThumbnailUrl } from '../../../shared/asset-library';
import { SETTLED_AUDIO_MESSAGE, resumableJob, settledCloudAudio, type GenerationJob, type Model } from '../../../shared/gateway';
import { useI18n } from '../i18n/I18n';
import { Tooltip, TooltipTrigger, TooltipContent } from 'open-design-ui-studio/tooltip';
import { WorkingIndicator } from './AssetCreationVisuals';
import { FailureCardGateButton } from './monetization/FailureCardGateButton';
import type { Fields } from './reporting';
import { formatElapsed, formatJobParameterSpecs, formatJobTime, modelDisplayLabel } from './generationLabels';
import { formatGenerationJobError } from './jobErrors';
import { useOptionalWorkspaceChrome } from './WorkspaceChromeContext';

function useElapsedMs(startedAt: number, active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = window.setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [active, startedAt]);
  return Math.max(0, now - startedAt);
}

/**
 * Single-focus blurred generation placeholder:
 * - `variant="overlay"`: fills a `.om-gen-media` slot inside MediaGenerationHistory so completed
 *   outputs unblur in place on the exact same DOM card with zero layout jump.
 * - `variant="tile"`: standalone card for the global `/assets` AssetBrowser leadingTiles grid.
 */
export function AssetGenerationPlaceholder({
  job,
  variant = 'tile',
  active = true,
  showTaskInfo = false,
  models,
  pageName = 'creative_studio',
  studioId,
  onCancel,
  onView,
  onRetrySave,
  onResume,
  onRetryJob,
  onReusePrompt,
  onDismiss,
  onOpenBilling,
}: {
  job: GenerationJob;
  variant?: 'overlay' | 'tile';
  active?: boolean;
  showTaskInfo?: boolean;
  models?: readonly Model[];
  pageName?: NonNullable<Fields<'surface_view'>['page_name']>;
  studioId?: string;
  onCancel: (job: GenerationJob) => void;
  onView: (job: GenerationJob) => void;
  onRetrySave?: (job: GenerationJob) => Promise<void>;
  onResume?: (job: GenerationJob) => Promise<void>;
  onRetryJob?: (job: GenerationJob) => void | Promise<unknown>;
  onReusePrompt?: (prompt: string) => void;
  onDismiss?: (jobId: string) => void;
  onOpenBilling?: () => void;
}) {
  const { t } = useI18n();
  const chrome = useOptionalWorkspaceChrome();
  const openBilling = onOpenBilling ?? chrome?.openSubscriptionSettings ?? chrome?.openAccountSettings;
  const working = job.state === 'queued' || job.state === 'running';
  const done = job.state === 'completed';
  const saving = job.phase === 'downloading' || job.phase === 'saving';
  const queuedConcurrency = job.state === 'queued' && job.queueReason === 'concurrency_limit';
  const queuedBusy = job.state === 'queued' && job.phase === 'queued_busy';
  const resumable = resumableJob(job);
  const accountImage = job.model.provider === 'account' && job.modality === 'image';
  const [retrying, setRetrying] = useState(false);
  const [backdropFailed, setBackdropFailed] = useState(false);
  const resuming = useRef(false);

  const elapsedMs = useElapsedMs(job.startedAt ?? job.createdAt, active && working);
  const elapsed = formatElapsed(elapsedMs);

  const reference = job.library?.references?.[0];
  const result = job.libraryAssets?.[0];
  const backdropUrl = !backdropFailed
    ? (done && result && job.modality === 'image'
      ? assetThumbnailUrl(result.assetId, result.versionId, 'w320')
      : reference
        ? assetThumbnailUrl(reference.assetId, reference.versionId, 'w320')
        : undefined)
    : undefined;

  const statusLine = saving && working
    ? t('Saving to assets')
    : working && job.phase === 'reconnecting'
      ? t('Reconnecting…')
      : queuedConcurrency
        ? t('Queued · waiting for slot…')
        : queuedBusy
          ? t('Service busy · retrying automatically…')
        : job.state === 'queued'
          ? t(job.phase === 'resuming' ? 'Checking original task…' : 'Queued')
          : working
            ? `${t('Generating')} · ${elapsed}`
            : done
              ? t('Saving to assets')
              : job.savePending && job.state === 'failed'
                ? t('Saving needs attention')
                : job.state === 'failed'
                  ? t('Generation failed')
                  : t('Generation stopped');

  const errorText = formatGenerationJobError(settledCloudAudio(job) ? SETTLED_AUDIO_MESSAGE : job.error, t);
  const modelName = modelDisplayLabel(models, job.model.id, job.model.label);
  const taskTitle = job.prompt?.trim() || modelName || job.model.label;
  const taskMeta = [
    modelName || job.model.label,
    ...formatJobParameterSpecs(job.parameters),
    formatJobTime(job.createdAt),
  ].filter(Boolean).join(' · ');

  const retrySave = async () => {
    if (!onRetrySave || retrying) return;
    setRetrying(true);
    try { await onRetrySave(job); } finally { setRetrying(false); }
  };
  const resume = async () => {
    if (!onResume || resuming.current) return;
    resuming.current = true;
    setRetrying(true);
    try { await onResume(job); } finally { resuming.current = false; setRetrying(false); }
  };

  // Single continuous bottom progress bar (0–100%).
  const progressPercent = done
    ? 100
    : accountImage && job.download && job.download.totalBytes > 0
      ? Math.round(78 + Math.min(1, job.download.receivedBytes / job.download.totalBytes) * 20)
      : saving
        ? 86
        : job.state === 'running'
          ? Math.round(24 + 56 * (1 - Math.exp(-elapsedMs / 35_000)))
          : 14;

  const stage = (
    <div
      className="om-placeholder-stage"
      data-state={job.state}
      data-phase={job.phase}
      data-variant={variant}
      aria-label={t('Generation activity')}
      aria-busy={working}
    >
      {backdropUrl ? (
        <img
          className="om-placeholder-backdrop"
          src={backdropUrl}
          alt=""
          aria-hidden="true"
          onError={() => setBackdropFailed(true)}
        />
      ) : (
        <div className="om-placeholder-aura" aria-hidden="true" />
      )}
      <div className="om-placeholder-scrim" aria-hidden="true" />

      <div className="om-placeholder-overlay">
        <div className="om-placeholder-corner">
          {working ? (
            <Tooltip><TooltipTrigger render={<Button
                variant="secondary" size="sm" icon={<RiCloseLine size={14} />}
                className="om-placeholder-close"
                aria-label={t('Cancel')}
                onClick={() => onCancel(job)}
              />} /><TooltipContent positionerClassName="z-200">{t('Cancel')}</TooltipContent></Tooltip>
          ) : onDismiss ? (
            <Tooltip><TooltipTrigger render={<Button
                variant="secondary" size="sm" icon={<RiCloseLine size={14} />}
                className="om-placeholder-close"
                data-pinned="true"
                aria-label={t('Dismiss')}
                onClick={() => onDismiss(job.id)}
              />} /><TooltipContent positionerClassName="z-200">{t('Dismiss')}</TooltipContent></Tooltip>
          ) : null}
        </div>

        <div className="om-placeholder-center">
          {working || done ? (
            <WorkingIndicator />
          ) : (
            job.state === 'failed' ? <RiErrorWarningLine size={22} /> : <RiPauseLine size={22} />
          )}
          <span className="om-placeholder-status-line" role="status">{statusLine}</span>
          {accountImage && job.download && !done && (
            <span className="om-placeholder-download" role="status">
              {(job.download.receivedBytes / 1024 / 1024).toFixed(1)} / {(job.download.totalBytes / 1024 / 1024).toFixed(1)} MB
            </span>
          )}
          {!working && !done && errorText && (
            <Tooltip><TooltipTrigger render={<span className="om-placeholder-error">{errorText}</span>} /><TooltipContent positionerClassName="z-200">{errorText}</TooltipContent></Tooltip>
          )}
          {!working && !done && (
            <div className="om-placeholder-actions">
              <FailureCardGateButton
                job={job}
                pageName={pageName}
                studioId={studioId}
                variant="secondary"
                onRetryJob={onRetryJob}
                onOpenBilling={openBilling}
              />
              {resumable && onResume && (
                <Button variant="secondary" size="xs" disabled={retrying} onClick={() => void resume()}>
                  {t(accountImage ? (retrying ? 'Continuing download…' : 'Continue download') : (retrying ? 'Checking original task…' : 'Check original task'))}
                </Button>
              )}
              {job.savePending && onRetrySave && (
                <Button variant="secondary" size="xs" disabled={retrying} onClick={() => void retrySave()}>
                  {t(retrying ? 'Retrying save…' : 'Retry saving')}
                </Button>
              )}
              {job.prompt && onReusePrompt && (
                <Button variant="secondary" size="xs" onClick={() => onReusePrompt(job.prompt)}>
                  <RiRefreshLine size={12} />{t('Reuse prompt')}
                </Button>
              )}
              {result && (
                <Button variant="secondary" size="xs" onClick={() => onView(job)}>
                  {t('View asset')}<RiArrowRightUpLine size={12} />
                </Button>
              )}
            </div>
          )}
        </div>

        {showTaskInfo && (
          <div className="om-placeholder-meta">
            <Tooltip><TooltipTrigger render={<strong className="om-placeholder-prompt">{taskTitle}</strong>} /><TooltipContent positionerClassName="z-200">{taskTitle}</TooltipContent></Tooltip>
            {taskMeta && <span className="om-placeholder-meta-sub">{taskMeta}</span>}
          </div>
        )}

        {(working || done) && (
          <div className="om-placeholder-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPercent} aria-label={t('Generation progress')}>
            <span
              className="om-placeholder-progress-bar"
              style={{ transform: `scaleX(${progressPercent / 100})` }}
              data-active={working || undefined}
            />
          </div>
        )}
      </div>
    </div>
  );

  if (variant === 'overlay') {
    return (
      <div className="om-placeholder-tile om-placeholder-overlay-host" data-state={job.state} data-modality={job.modality}>
        {stage}
      </div>
    );
  }

  return (
    <article
      className="om-asset-tile om-placeholder-tile om-creation-job"
      data-modality={job.modality}
      data-state={job.state}
      data-aspect={job.modality === 'video' ? 'wide' : 'card'}
    >
      <div className="om-asset-preview">{stage}</div>
      <div className="om-asset-tile-caption">
        <Tooltip><TooltipTrigger render={<strong>{job.prompt || modelName || job.model.label}</strong>} /><TooltipContent positionerClassName="z-200">{job.prompt || modelName || job.model.label}</TooltipContent></Tooltip>
        <span className="text-(--od-muted)">{modelName || job.model.label}</span>
      </div>
    </article>
  );
}
