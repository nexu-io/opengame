import { activeSignupGrant, signupGrantImageModel } from '../../../shared/signup-grant';
import { useMemo, useState, type ReactNode } from 'react';
import { Button } from 'open-design-ui/button';
import { isModelRunnableOnProvider, type Model, type ProviderState } from '../../../shared/gateway';
import { rankSearchResults } from '../../../shared/fuzzy-search';
import { cn } from '../components/ui/cn';
import { FieldInput, FieldTrigger } from '../components/ui/FormField';
import { MenuPanel } from '../components/ui/MenuPanel';
import { Popover } from '../components/ui/Popover';
import { Select } from '../components/ui/Select';
import { SelectArrow } from '../components/ui/SelectArrow';
import { RemixIcon } from '../icons/RemixIcons';
import { useI18n } from '../i18n/I18n';
import type { AccountSummary } from '../../../shared/provider-directory';
import { AccountOfferBadge } from './AccountOfferBadge';
import { ModelAvatar, ProviderAvatar } from './settingsPrimitives';
import { imageModelBadge, isOpenDesignProvider, modelFamilyKey, modelFamilyLabel, providerDisplayName, providerRank, providerReady } from './imageMenuModels';
import { newTrackingId } from './reporting';
import { openPlansDialogWith } from './upgradeRouting';

/** Library creation outside a Studio: one model list across ready providers. */
export function GenerationModelPickers({ models, preferred, modelHeading, disabled, onChoose }: {
  models: Model[]; preferred?: Model; modelHeading: ReactNode; disabled: boolean; onChoose: (id: string) => void;
}) {
  const { t } = useI18n();
  return <div className="om-generation-pickers">
    <div className="om-generation-picker">
      {modelHeading}
      <Select label={t('Generation model')} disabled={disabled} value={preferred?.id ?? ''} onCommit={onChoose}
        options={models.map(model => ({ value: model.id, label: model.label, description: model.provider + ' · ' + model.mode,
          icon: <ModelAvatar name={model.label} modelId={model.modelId} provider={{ id: model.provider, custom: model.source === 'custom' }} /> }))} />
    </div>
  </div>;
}

/**
 * Studio creation: choose the provider, then one of its models. Providers needing setup keep their configuration action.
 */
export function CreationModelPicker({ models, providers, selected, providerHeading, providerNotice, modelHeading, disabled, onChoose, onManageProviders, onConfigureProvider, accountPrompt, account, showImageTierBadges = false, appearance = 'standard', popupClassName }: {
  models: Model[]; providers: ProviderState[]; selected?: Model; providerHeading?: ReactNode; providerNotice?: ReactNode; modelHeading: ReactNode; disabled: boolean;
  accountPrompt?: 'sign-in' | 'upgrade'; account?: AccountSummary | null; showImageTierBadges?: boolean; onChoose: (id: string) => void; onManageProviders?: () => void; onConfigureProvider?: (providerId: string) => void; appearance?: 'standard' | 'boxed'; popupClassName?: string;
}) {
  const { t } = useI18n();
  const boxed = appearance === 'boxed';
  const SearchInput = boxed ? FieldInput : 'input';
  const popupClass = cn('om-picker-popover', !boxed && 'om-selection-panel', popupClassName);
  const menuPanel = boxed ? <MenuPanel data-form-surface="subtle" /> : undefined;
  const [open, setOpen] = useState<'model' | 'provider' | null>(null);
  const [query, setQuery] = useState('');
  const providerIds = useMemo(() => {
    const tier = (id: string) => isOpenDesignProvider(id) ? (providerReady(providers, id) ? 0 : 1) : 2;
    const rank = (id: string) => accountPrompt && id === 'account' ? -1 : providerRank(id);
    return [...new Set(models.map(model => model.provider))].sort((a, b) => (tier(a) - tier(b)) || (rank(a) - rank(b)));
  }, [models, providers, accountPrompt]);
  const currentProvider = selected?.provider ?? providerIds[0];
  const signedInAccount = account?.state === 'signed-in';
  const usage = signedInAccount && !account.billingUnavailable ? account.signupGrantUsage : undefined;
  const activeGrant = activeSignupGrant(usage);
  const lockedLabel = accountPrompt ? t(accountPrompt === 'sign-in' ? 'Plus and above' : 'Requires upgrade to Plus') : undefined;
  type TierBadgeState = { kind: 'free' | 'locked' | 'legacy'; label: string } | { kind: 'none'; label?: undefined };

  const modelTierState = (model?: Model): TierBadgeState => {
    if (!model || model.provider !== 'account') return { kind: 'none' };
    if (showImageTierBadges && signupGrantImageModel(activeGrant, model.modelId)) {
      return { kind: 'free', label: t('Free', undefined, 'signup grant') };
    }
    if (showImageTierBadges && usage?.enabled && signedInAccount) {
      const provider = providers.find(provider => provider.id === model.provider);
      const exhaustedModel = usage.status === 'exhausted' && signupGrantImageModel(usage, model.modelId);
      if (provider?.mediaEntitlement === 'not-included' && !exhaustedModel && !isModelRunnableOnProvider(model, providers)) {
        return { kind: 'locked', label: t('View plans') };
      }
      return { kind: 'none' };
    }
    if (lockedLabel && !isModelRunnableOnProvider(model, providers)) return { kind: 'legacy', label: lockedLabel };
    return { kind: 'none' };
  };

  const renderTierBadge = (state: TierBadgeState, testIdPrefix: string) => {
    if (state.kind === 'free') {
      return <span className="om-picker-free-badge" data-testid={`${testIdPrefix}-free-badge`}>{state.label}</span>;
    }
    if (state.kind === 'locked') {
      return <span className="om-picker-lock-badge"><RemixIcon name="lock-line" size={11} />{state.label}</span>;
    }
    if (state.kind === 'legacy') return <AccountOfferBadge label={state.label} appearance="compact" />;
  };

  const selectedTierState = modelTierState(selected);
  const accountLabel = selectedTierState.kind === 'none'
    ? (Boolean(!selected && accountPrompt && currentProvider === 'account') ? lockedLabel : undefined)
    : selectedTierState.label;
  const signInStatus = accountPrompt === 'sign-in' && currentProvider === 'account' ? t('Signed out') : undefined;
  const accountBadge = renderTierBadge(selectedTierState, 'picker')
    ?? (!selected && accountPrompt && currentProvider === 'account' && lockedLabel
      ? <AccountOfferBadge label={lockedLabel} appearance="compact" />
      : undefined);
  const providerModels = models.filter(model => model.provider === currentProvider);
  const needle = query.trim();
  const close = () => { setOpen(null); setQuery(''); };
  const openChange = (which: 'model' | 'provider') => (next: boolean) => { setOpen(next ? which : null); if (!next) setQuery(''); };
  const providerName = (id: string) => providerDisplayName(id, providers);
  const search = (placeholder: string, label: string) => <label className="om-field om-picker-search">
    <RemixIcon name="search-line" size={14} />
    <SearchInput {...(boxed ? { appearance: 'embedded' as const } : {})} type="search" value={query}
      onChange={event => setQuery(event.target.value)} placeholder={placeholder} aria-label={label} />
  </label>;
  const footer = onManageProviders && <footer className="om-picker-footer">
    <Button variant="plain" className="om-nav-item" onClick={() => { close(); onManageProviders(); }}>
      <RemixIcon name="settings-3-line" size={15} /><span>{t('Manage providers & API keys')}</span>
    </Button>
  </footer>;
  const trigger = (label: string, content: ReactNode, description?: string) => {
    const props = { className: 'om-picker-trigger', disabled, 'aria-label': label, 'aria-description': description };
    return boxed ? <FieldTrigger {...props}>{content}<SelectArrow /></FieldTrigger>
      : <Button variant="plain" {...props}>{content}<RemixIcon name="arrow-down-s-line" size={15} /></Button>;
  };

  /** Switching provider keeps the same model when the new provider serves it. */
  const chooseProvider = (providerId: string) => {
    const candidates = models.filter(model => model.provider === providerId);
    const same = selected && candidates.find(model => modelFamilyKey(model) === modelFamilyKey(selected));
    const next = same
      ?? candidates.find(model => model.provider === 'account' && signupGrantImageModel(activeGrant, model.modelId))
      ?? candidates.find(model => isModelRunnableOnProvider(model, providers))
      ?? candidates[0];
    if (next && next.id !== selected?.id) onChoose(next.id);
  };
  const visibleProviders = open === 'provider' && needle
    ? rankSearchResults(providerIds, needle, id => ({ id, title: providerName(id) })).map(r => r.item)
    : providerIds;
  const currentReady = Boolean(currentProvider && providerReady(providers, currentProvider));
  const providerPicker = currentProvider && <Popover side="bottom" align="start" open={open === 'provider'} onOpenChange={openChange('provider')}
    aria-label={t('Provider')} tooltip={providerName(currentProvider)} className={popupClass} renderPanel={menuPanel}
    trigger={trigger(t('Provider'), <>
      <ProviderAvatar name={providerName(currentProvider)} provider={{ id: currentProvider, custom: selected?.source === 'custom' }} />
      <span className="om-picker-trigger-label" data-placeholder={!currentReady || undefined}>{providerName(currentProvider)}</span>
      {signInStatus && <span className="om-badge">{signInStatus}</span>}
    </>, signInStatus)}>
    {providerIds.length > 5 && search(t('Filter providers…'), t('Filter providers'))}
    <div className="om-picker-list" role="listbox" aria-label={t('Provider')}>
      {visibleProviders.length === 0 && <p className="om-muted om-picker-empty">{t('No matching providers')}</p>}
      {visibleProviders.map(id => {
        const ready = providerReady(providers, id), chosen = id === currentProvider;
        return <div key={id} className="om-picker-provider-row" data-ready={ready || undefined}>
          <Button variant="plain" role="option" aria-selected={chosen} disabled={!ready && !(accountPrompt && isOpenDesignProvider(id))} className="om-nav-item om-picker-option"
            onClick={() => { close(); chooseProvider(id); }}>
            <ProviderAvatar name={providerName(id)} provider={{ id, custom: models.some(model => model.provider === id && model.source === 'custom') }} />
            <span className="om-picker-option-copy">
              <strong>{providerName(id)}</strong>
              {!ready && <small>{t(id === 'account' ? 'Sign-in required' : 'API key required')}</small>}
            </span>
            {chosen && <RemixIcon name="check-line" size={15} />}
          </Button>
          {!ready && onConfigureProvider && <Button variant="plain" className="om-picker-setup" onClick={() => { close(); onConfigureProvider(id); }}>
            {t(id === 'account' ? 'Sign in' : 'Setup')}
          </Button>}
        </div>;
      })}
    </div>
    {footer}
  </Popover>;

  const label = (model: Model) => modelFamilyLabel(model);
  const visibleModels = open === 'model' && needle
    ? rankSearchResults(providerModels, needle, model => ({ id: model.modelId, title: label(model), aliases: [model.id, model.provider] })).map(r => r.item)
    : providerModels;
  const modelPicker = <Popover side="bottom" align="start" open={open === 'model'} onOpenChange={openChange('model')}
    aria-label={t('Generation model')} tooltip={selected ? label(selected) : undefined} className={popupClass} renderPanel={menuPanel}
    trigger={trigger(t('Generation model'), selected ? <>
      <ModelAvatar name={label(selected)} modelId={selected.modelId} provider={{ id: selected.provider, custom: selected.source === 'custom' }} />
      <span className="om-picker-trigger-label">{label(selected)}</span>{accountBadge}
    </> : <span className="om-picker-trigger-label" data-placeholder>{t('Choose model')}</span>, accountLabel)}>
    {providerModels.length > 6 && search(t('Search models…'), t('Search models'))}
    <div className="om-picker-list" role="listbox" aria-label={t('Generation model')}>
      {visibleModels.length === 0 && <p className="om-muted om-picker-empty">{t('No matching models')}</p>}
      {visibleModels.map(model => {
        const chosen = model.id === selected?.id;
        const badge = imageModelBadge(model);
        const tierState = modelTierState(model);
        const rowBadge = renderTierBadge(tierState, 'picker-option');
        return <Button key={model.id} variant="plain" role="option" aria-selected={chosen} className="om-nav-item om-picker-option" data-ready={currentReady || undefined} data-locked={tierState.kind === 'locked' || undefined}
          onClick={() => {
            close();
            if (tierState.kind === 'locked') {
              const entryId = newTrackingId();
              void openPlansDialogWith({ hookId: 'studio_generate', entryId, modality: model.modality }).catch(() => {
                window.open('https://open-design.ai/cloud/dashboard?billing=plan', '_blank', 'noopener,noreferrer');
              });
              return;
            }
            if (!chosen) onChoose(model.id);
          }}>
          <ModelAvatar name={label(model)} modelId={model.modelId} provider={{ id: model.provider, custom: model.source === 'custom' }} />
          <span className="om-picker-option-copy"><strong>{label(model)}</strong></span>
          {rowBadge || (badge && <span className="om-image-menu-badge" data-tone={badge === 'New' ? 'new' : 'top'}>{t(badge)}</span>)}
          {chosen && <RemixIcon name="check-line" size={15} />}
        </Button>;
      })}
    </div>
  </Popover>;

  return <div className="om-generation-pickers" data-paired data-account-guide={accountLabel ? true : undefined}>
    <div className="om-generation-picker">{providerHeading ?? <span className="om-eyebrow">{t('Provider')}</span>}{providerPicker}</div>
    {providerNotice}
    <div className="om-generation-picker">{modelHeading}{modelPicker}</div>
  </div>;
}
