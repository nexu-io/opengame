import { Button } from 'open-design-ui/button';
import type { AgentPreviewModel } from '../../../shared/agent-runtimes';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { ModelAvatar } from '../motion/settingsPrimitives';

export function LockedChatModels({ previews, showHeading, providerRef, openGate }: {
  previews?: AgentPreviewModel[];
  showHeading: boolean;
  providerRef: { id: string; custom: boolean };
  openGate: (plan: AgentPreviewModel['minPlan']) => void;
}) {
  const { t } = useI18n();
  if (!previews?.length) return null;
  return (
    <>
      {showHeading && (
        <div className="om-sa-model-section-label" role="presentation">{t('Locked models')}</div>
      )}
      {previews.map(model => (
        <div className="om-sa-model-row" key={model.id} data-locked>
          <Button variant="plain" type="button" role="option" aria-selected={false}
            className="om-sa-model-row-main" onClick={() => openGate(model.minPlan)}>
            <span className="om-sa-model-avatar" aria-hidden="true">
              <ModelAvatar name={model.label} modelId={model.id} provider={providerRef} preferMark />
            </span>
            <span className="om-sa-model-option-text"><strong>{model.label}</strong></span>
            <span className="om-sa-model-tag">
              <RemixIcon name="lock-line" size={11} />
              {model.minPlan === 'go' ? 'Go' : model.minPlan === 'plus' ? 'Plus' : 'Pro'}
            </span>
          </Button>
        </div>
      ))}
    </>
  );
}
