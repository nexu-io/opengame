import { Button } from 'open-design-ui/button';
import type { GenerationJob, Modality } from '../../../../shared/gateway';
import { useI18n } from '../../i18n/I18n';
import { newTrackingId, reportEntitlementGateClick } from '../pageTracking';
import type { Fields } from '../reporting';
import { detectMonetizationGateFromError, failureCardHookId, openMonetizationGate } from './monetizationGateBus';

export function resolveFailureCardGate(
  job: Pick<GenerationJob, 'state' | 'error' | 'errorCode' | 'modality' | 'model'>,
  context: {
    pageName: NonNullable<Fields<'surface_view'>['page_name']>;
    studioId?: string;
    fallbackModality?: Modality;
  },
) {
  if (job.state !== 'failed' || !job.error) return null;
  const modality: Modality =
    job.modality === 'image' || job.modality === 'video' || job.modality === 'audio'
      ? job.modality
      : (context.fallbackModality ?? 'image');
  const gate = detectMonetizationGateFromError(
    { code: job.errorCode, message: job.error },
    {
      pageName: context.pageName,
      studioId: context.studioId,
      modality,
      provider: job.model.provider,
    },
  );
  if (!gate) return null;
  return {
    gate,
    modality,
    hookId: failureCardHookId(gate),
  };
}

export function FailureCardGateButton({
  job,
  pageName = 'creative_studio',
  studioId,
  fallbackModality,
  variant = 'plain',
  className,
  onRetryJob,
}: {
  job: GenerationJob;
  pageName?: NonNullable<Fields<'surface_view'>['page_name']>;
  studioId?: string;
  fallbackModality?: Modality;
  variant?: 'plain' | 'ghost';
  className?: string;
  onRetryJob?: (job: GenerationJob) => void | Promise<unknown>;
}) {
  const { t } = useI18n();
  const resolved = resolveFailureCardGate(job, { pageName, studioId, fallbackModality });
  if (!resolved) return null;
  const { gate, modality, hookId } = resolved;
  const effectiveStudioId = studioId ?? (modality === 'video' ? 'video' : modality === 'audio' ? 'sound' : 'image');

  return (
    <Button
      type="button"
      variant={variant}
      className={className}
      data-monetization-gate={gate.kind}
      onClick={() => {
        const entryId = newTrackingId();
        reportEntitlementGateClick(pageName, 'open_pricing', hookId, {
          entry_id: entryId,
          studio_id: effectiveStudioId,
          modality,
        });
        openMonetizationGate({
          ...gate,
          studioId: effectiveStudioId,
          entryId,
          hookId,
          ...(onRetryJob ? { onRecovered: () => onRetryJob(job) } : {}),
        });
      }}
    >
      {t(gate.kind === 'balance' ? 'Top up or upgrade' : 'Upgrade plan')}
    </Button>
  );
}
