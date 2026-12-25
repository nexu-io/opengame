import { RiArrowRightUpLine, RiCheckLine, RiCheckboxCircleLine, RiErrorWarningLine, RiFilmLine, RiImageLine, RiPauseLine, RiSparklingFill, RiSparklingLine, RiVoiceprintLine } from 'open-design-ui-studio/icons';
import { Button } from "open-design-ui-studio/button";
import { Tooltip, TooltipTrigger, TooltipContent } from 'open-design-ui-studio/tooltip';
import { useRef, useState } from 'react';
import { SETTLED_AUDIO_MESSAGE, resumableJob, settledCloudAudio, type GenerationJob, type Modality } from '../../../shared/gateway';
import { assetMediaUrl } from '../../../shared/asset-library';
import { useI18n } from '../i18n/I18n';
import { isInsufficientBalanceError } from './AccountSettings';
import { isCloudWebMode } from './entitlementModalBus';
import { InsufficientBalanceFailureGate } from './EntitlementTouchpointCards';
import { formatGenerationJobError, jobErrorCode } from './jobErrors';
import { FailureCardGateButton } from './monetization/FailureCardGateButton';
import type { Fields } from './reporting';

export const creationIcons = { image: RiImageLine, video: RiFilmLine, audio: RiVoiceprintLine, agent: RiSparklingLine };
export const creationKinds = [
  { id: 'image', label: 'Image', icon: 'image-line', title: 'Give your imagination a frame.', hint: 'Describe a subject, a mood, a world.', action: 'Generate image' },
  { id: 'video', label: 'Video', icon: 'film-line', title: 'Set your story in motion.', hint: 'Describe the scene, movement and atmosphere.', action: 'Generate video' },
  { id: 'audio', label: 'Audio', icon: 'voiceprint-line', title: 'Find the sound of your idea.', hint: 'Create a voice, a soundtrack, an atmosphere.', action: 'Generate audio' },
] as const;
export function CreationEmblem({ kind = 'agent', working = false }: { kind?: Modality | 'agent'; working?: boolean }) {
  const Emblem = working ? RiSparklingFill : creationIcons[kind];
  return <div className="om-creation-emblem" data-modality={kind} data-working={working} aria-hidden="true"><div className="om-creation-orbit" /><div className="om-creation-orbit" /><span className="om-creation-emblem-core"><Emblem size={28} /></span><span className="om-creation-satellite"><RiSparklingFill size={12} /></span></div>;
}
export function WorkingIndicator() {
  return <span className="om-creation-wave" aria-hidden="true"><i /><i /><i /><i /><i /></span>;
}
export function AssetGenerationCard({ job, pageName = 'assets', studioId, onCancel, onView, onRetrySave, onResume, onRetryJob, onOpenBilling }: { job: GenerationJob; pageName?: NonNullable<Fields<'surface_view'>['page_name']>; studioId?: string; onCancel: (job: GenerationJob) => void; onView: (job: GenerationJob) => void; onRetrySave?: (job: GenerationJob) => Promise<void>; onResume?: (job: GenerationJob) => Promise<void>; onRetryJob?: (job: GenerationJob) => void | Promise<unknown>; onOpenBilling?: () => void }) {
  const { t } = useI18n();
  const working = job.state === 'queued' || job.state === 'running', done = job.state === 'completed';
  const saving = job.phase === 'downloading' || job.phase === 'saving';
  const queuedConcurrency = job.state === 'queued' && job.queueReason === 'concurrency_limit';
  const queuedBusy = job.state === 'queued' && job.phase === 'queued_busy';
  const [retrying, setRetrying] = useState(false);
  const retrySave = async () => { if (!onRetrySave || retrying) return; setRetrying(true); try { await onRetrySave(job); } finally { setRetrying(false); } };
  const resumable = resumableJob(job);
  const accountImage = job.model.provider === 'account' && job.modality === 'image';
  const resuming = useRef(false);
  const resume = async () => { if (!onResume || resuming.current) return; resuming.current = true; setRetrying(true); try { await onResume(job); } finally { resuming.current = false; setRetrying(false); } };
  const title = t(done ? 'Ready for your next creation' : job.savePending && job.state === 'failed' ? 'Saving needs attention' : job.state === 'failed' ? 'Generation needs attention' : job.state === 'cancelled' ? 'Generation stopped' : queuedConcurrency ? 'Queued · waiting for slot…' : queuedBusy ? 'Service busy · retrying automatically…' : job.state === 'queued' ? 'Your idea is in the queue' : saving ? 'Bringing your asset home' : 'Your idea is taking shape');
  const result = job.libraryAssets?.[0];
  const [failedPreview, setFailedPreview] = useState<string>();
  const preview = result && assetMediaUrl(result.assetId, result.versionId);
  const error = formatGenerationJobError(settledCloudAudio(job) ? SETTLED_AUDIO_MESSAGE : job.error, t);
  const errorCode = jobErrorCode(job);
  const legacyBalanceFailure = job.state === 'failed' && !errorCode
    && (job.model.provider === 'account' || job.model.provider === 'opendesign' || isCloudWebMode())
    && isInsufficientBalanceError(job.error);
  const statusText = t(saving && working ? 'Saving to assets' : working && job.phase === 'reconnecting' ? 'Reconnecting…' : queuedConcurrency ? 'Queued · waiting for slot…' : queuedBusy ? 'Service busy · retrying automatically…' : job.state);
  return <section className="om-creation-job" data-modality={job.modality} data-state={job.state} aria-label={t('Generation activity')} aria-busy={working}>
    <div className="om-creation-job-row">
      <div className="om-creation-job-thumbnail" aria-hidden="true">
        {done && preview && preview !== failedPreview && job.modality === 'image' ? <img src={preview} onError={() => setFailedPreview(preview)} alt="" /> : working ? <WorkingIndicator /> : done ? <RiCheckboxCircleLine size={18} /> : job.state === 'failed' ? <RiErrorWarningLine size={18} /> : <RiPauseLine size={18} />}
      </div>
      <div className="om-creation-job-copy"><div className="om-creation-job-title"><Tooltip><TooltipTrigger render={<span className="om-creation-status" role="status">{statusText}</span>} /><TooltipContent positionerClassName="z-200">{title}</TooltipContent></Tooltip><span className="om-asset-caption">{job.model.label}</span></div><Tooltip><TooltipTrigger render={<p className="text-(--od-muted) om-creation-job-prompt">{job.prompt}</p>} /><TooltipContent positionerClassName="z-200">{job.prompt}</TooltipContent></Tooltip>{title !== statusText && <span className="sr-only">{title}</span>}</div>
      {working ? <Button variant="ghost" onClick={() => onCancel(job)}>{t('Cancel')}</Button> : <>
        {!legacyBalanceFailure && <FailureCardGateButton job={job} pageName={pageName} studioId={studioId} variant="ghost" onRetryJob={onRetryJob} onOpenBilling={onOpenBilling} />}
        {resumable && onResume && <Button variant="ghost" disabled={retrying} onClick={() => void resume()}>{t(accountImage ? retrying ? 'Continuing download…' : 'Continue download' : retrying ? 'Checking original task…' : 'Check original task')}</Button>}
        {job.savePending && onRetrySave && <Button variant="ghost" disabled={retrying} onClick={() => void retrySave()}>{t(retrying ? 'Retrying save…' : 'Retry saving')}</Button>}
        {result && <Button variant="ghost" onClick={() => onView(job)}>{t('View asset')}<RiArrowRightUpLine size={14} /></Button>}
      </>}
    </div>
    {(working || done) && <ol className="om-creation-steps" aria-label={t('Generation progress')}>{['Submitted', 'Creating', 'Saved to assets'].map((label, i) => <li key={label} data-complete={done || i === 0 && job.state === 'running' || i === 1 && saving} data-current={working && (i === 0 && job.state === 'queued' || i === 1 && job.state === 'running' && !saving || i === 2 && saving)}><span>{done || i === 0 && job.state === 'running' || i === 1 && saving ? <RiCheckLine size={12} /> : i + 1}</span>{t(label)}</li>)}</ol>}
    {job.savePending && !working && <p className="text-(--od-muted)">{t('Retry saving without generating again.')}</p>}
    {accountImage && job.download && !done && <p className="text-(--od-muted)" role="status">{t('Downloaded')}: {(job.download.receivedBytes / 1024 / 1024).toFixed(1)} / {(job.download.totalBytes / 1024 / 1024).toFixed(1)} MB</p>}
    {accountImage && (resumable || working && job.remoteId) && <p className="text-(--od-muted)">{t('Download the original task image. Draft changes apply only to your next generation.')}</p>}
    {legacyBalanceFailure && (
      <InsufficientBalanceFailureGate
        attribution={{
          modelId: job.model.modelId ?? job.model.id,
          modelProvider: job.model.provider,
          modality: job.modality,
          gateReason: 'insufficient_credits',
        }}
      />
    )}
    {error && (job.state === 'failed' && errorCode
      ? <p className="text-(--od-muted)">{error}</p>
      : <details className="om-creation-job-error" open={job.state === 'failed' || undefined}><summary>{t('Failure details')}</summary><p>{error}</p></details>)}
  </section>;
}
