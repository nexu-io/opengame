import { Button } from 'open-design-ui-studio/button';
import type { ReactNode } from 'react';
import { isModelRunnableOnProvider, type Modality, type Model, type ProviderState } from '../../../shared/gateway';
import { cn } from 'open-design-ui-studio/cn';
import { Popover, PopoverContent, PopoverTrigger } from 'open-design-ui-studio/popover';
import { Tooltip, TooltipTrigger, TooltipContent } from 'open-design-ui-studio/tooltip';
import { useI18n } from '../i18n/I18n';
import { RiAddLine, RiArrowDownSLine, RiArrowRightUpLine, RiCheckLine, RiMovieLine, RiSettings3Line, RiSparklingFill } from 'open-design-ui-studio/icons';
import { ModelAvatar } from './ModelArtwork';
import './mediaModelPopover.css';

function modelShortDescription(model: Model, t: (text: string) => string): string {
  if (model.description?.trim()) return t(model.description.trim());
  const hints: string[] = [];
  if (model.modality === 'image' && model.supportsImageReference) hints.push(t('Supports image reference & edit'));
  if (model.modality === 'video' && (model.maxInputImages ?? 0) > 0) hints.push(t('Supports start-frame reference'));
  if (model.modality === 'audio') {
    hints.push(t(model.mode === 'text-to-speech' ? 'Text to speech' : 'Audio'));
  }
  if (hints.length) return hints.join(' · ');
  return model.provider;
}

export interface ImageSettings {
  summary: string;
  panel: ReactNode;
  advancedCount?: number;
}

export interface ImageDockSettings extends ImageSettings {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Design Studio and the image dock keep the same popover mounted while changing models. */
export function MediaModelPopover({
  open, onOpenChange, title, modality, list, providers, defaultRouteModel, selectedModel,
  parameterStyle, modelsActive = true, fallbackLabel = title, disabled, imageSettings, onSelect, onOpenModelSettings, modelTier, dock,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  title: string;
  modality: Modality;
  list: Model[];
  providers: ProviderState[];
  defaultRouteModel?: Model;
  selectedModel?: Model;
  parameterStyle?: boolean;
  modelsActive?: boolean;
  fallbackLabel?: string;
  disabled?: boolean;
  imageSettings?: ImageSettings;
  onSelect: (id: string, model?: Model) => void;
  onOpenModelSettings?: () => void;
  modelTier?: (model: Model) => { locked: boolean; badge: ReactNode };
  dock?: {
    label: (model: Model) => string;
    total: number;
    search?: ReactNode;
    filtering: boolean;
    badge?: ReactNode;
    description?: string;
    footer?: ReactNode;
    tier: (model: Model) => { locked: boolean; badge: ReactNode };
  };
}) {
  const { t } = useI18n();
  const advancedCount = imageSettings?.advancedCount ?? 0;
  const displayModel = selectedModel ?? defaultRouteModel;
  const modelLabel = (model: Model) => dock?.label(model) ?? model.label;
  const label = displayModel ? modelLabel(displayModel) : fallbackLabel;
  const settingsTitle = imageSettings ? t('Parameter settings') : undefined;
  const summary = imageSettings?.summary || (!dock && settingsTitle);
  const triggerLabel = summary ? `${label} · ${summary}` : label;
  const autoSelected = modelsActive && !selectedModel;

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <Tooltip disabled={!settingsTitle}><TooltipTrigger render={<PopoverTrigger render={
        <Button
          variant="plain"
          type="button"
          className={cn('om-sa-composer-top-pill', dock && 'om-image-settings-trigger')}
          aria-description={dock ? [triggerLabel, dock.description].filter(Boolean).join(' · ') : undefined}
          aria-label={dock ? t('Generation model') : imageSettings ? [settingsTitle, label, imageSettings.summary].filter(Boolean).join(' · ') : undefined}
          data-active={!imageSettings || undefined}
          data-open={open || undefined}
          disabled={disabled}
        >
          {displayModel ? (
            <span className="om-sa-mode-param-avatar" aria-hidden="true">
              <ModelAvatar
                size={16}
                name={displayModel.label}
                modelId={displayModel.modelId}
                provider={{ id: displayModel.provider, custom: displayModel.source === 'custom' }}
              />
            </span>
          ) : modality === 'video' ? (
            <span className="om-sa-mode-param-avatar" aria-hidden="true">
              <RiMovieLine size={14} />
            </span>
          ) : (
            <RiAddLine size={13} />
          )}
          <span className="om-sa-composer-top-pill-label">{triggerLabel}</span>
          {dock?.badge}
          {imageSettings && advancedCount > 0 && (
            <span className="om-sa-param-badge">+{advancedCount}</span>
          )}
          <RiArrowDownSLine size={14} className="om-sa-pill-chevron" />
        </Button>
      } />} /><TooltipContent positionerClassName="z-200">{settingsTitle}</TooltipContent></Tooltip>
      <PopoverContent data-odui-surface="studio" positionerClassName="z-200" side="top" align="start" initialFocus={false} aria-label={settingsTitle ?? title} className={imageSettings
        ? 'om-sa-mode-popover om-asset-parameters om-sa-creation-settings'
        : cn('om-sa-mode-popover om-sa-mode-model-popover', parameterStyle && 'om-asset-parameters')}>
      <div className="om-sa-mode-menu">
        <div className="om-sa-mode-menu-head">
          <span className="om-sa-popover-label">{title}</span>
          <span className="om-sa-mode-menu-count">{dock?.total ?? list.length}</span>
        </div>
        {dock?.search}
        <div className="om-sa-mode-model-list" role="listbox" aria-label={title}>
          {(!dock || (defaultRouteModel && !dock.filtering)) && <Button
            variant="plain"
            type="button"
            role="option"
            aria-selected={autoSelected}
            data-active={autoSelected || undefined}
            className="om-sa-mode-model-row"
            onClick={() => {
              onSelect('auto', defaultRouteModel);
              if (!imageSettings) onOpenChange(false);
            }}
          >
            <span className="om-sa-mode-model-avatar" aria-hidden="true">
              <RiSparklingFill size={14} />
            </span>
            <span className="om-sa-mode-model-copy">
              <strong>{t('Auto (Recommended)')}</strong>
              <span>{defaultRouteModel ? t('Uses {model}', { model: modelLabel(defaultRouteModel) }) : t('Pick best configured model automatically')}</span>
            </span>
            {autoSelected && <RiCheckLine size={15} />}
          </Button>}

          {list.map(model => {
            const tier = modelTier?.(model) ?? dock?.tier(model);
            const isSelected = modelsActive && selectedModel?.id === model.id && !tier?.locked;
            const ready = isModelRunnableOnProvider(model, providers);
            return (
              <Button
                key={model.id}
                variant="plain"
                type="button"
                role="option"
                aria-selected={isSelected}
                data-locked={tier?.locked || undefined}
                data-active={isSelected || undefined}
                className="om-sa-mode-model-row"
                onClick={() => {
                  onSelect(model.id, model);
                  if (!imageSettings || tier?.locked) onOpenChange(false);
                }}
              >
                <span className="om-sa-mode-model-avatar" aria-hidden="true">
                  <ModelAvatar name={model.label} modelId={model.modelId} provider={{ id: model.provider, custom: model.source === 'custom' }} />
                </span>
                <span className="om-sa-mode-model-copy">
                  <span className="om-sa-mode-model-title-line">
                    <strong>{modelLabel(model)}</strong>
                    <span className="om-sa-model-group-dot" data-ready={ready || undefined} aria-hidden="true" />
                  </span>
                  <span>{modelShortDescription(model, t)}</span>
                </span>
                {tier?.badge}
                {isSelected && <RiCheckLine size={15} />}
              </Button>
            );
          })}

          {dock?.filtering && !list.length && <p className="text-(--od-muted)">{t('No matching models')}</p>}
          {!dock?.filtering && list.length === 0 && (
            <div className="om-sa-model-unavailable">
              <p className="text-(--od-muted)">{t(onOpenModelSettings ? 'No configured models yet. Connect a provider in Settings.' : 'No models available')}</p>
            </div>
          )}
        </div>
        {dock?.footer}
        {onOpenModelSettings && (
          <div className="om-sa-model-menu-foot">
            <Button
              variant="plain"
              type="button"
              className="om-sa-popover-link-row"
              onClick={() => {
                onOpenChange(false);
                onOpenModelSettings();
              }}
            >
              <RiSettings3Line size={15} />
              <span>{t('Manage providers')}</span>
              <RiArrowRightUpLine size={14} />
            </Button>
          </div>
        )}
      </div>
      {imageSettings?.panel}
    </PopoverContent></Popover>
  );
}
