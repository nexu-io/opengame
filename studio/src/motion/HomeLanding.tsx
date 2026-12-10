import { Button } from 'open-design-ui/button';
import { useState, type FormEvent, type KeyboardEvent } from 'react';
import { useCloudFeatureEnabled } from '../utils/cloudFeatures';
import { currentProductId } from '../../../shared/product-identity';
import { isKnownCloudGuest, useCloudDisklessMode } from '../utils/cloudRuntime';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import type { SuperAgentHandoffPayload } from '../../../shared/capability-hub';
import { BrandLogo } from '../../../packages/design-system/react/BrandLogo';
import { send, slugField } from './reporting';
import { trackV2ElementClicked } from './trackingV2';
import { sanitizeSnakeEnum } from '../../../tracking/v2/contract.ts';
import { gameBriefHandoff, queueSuperAgentHandoff } from './superAgentHandoff';
import { clearAuthPendingDraft, matchesAuthReturnPath, readAuthPendingDraft } from './authRecoveryStore';
import { useOptionalWorkspaceChrome } from './WorkspaceChromeContext';
import { HorizontalRail } from './HorizontalRail';
import { modelHubCards, type ModelHubCardMeta } from './modelHubCards';
import { useRotatingIndex } from './HomePromptBox';
import { ExploreBlackFridayHero } from './ExploreBlackFridayHero';
import { HomeModelGrid } from './HomeModelGrid';
import type { StudioDestination } from './creativeStudios';
import './homeLanding.css';

/** Rotating hint words in the Agent box, one per kind of work, like a search box's placeholder. */
const AGENT_HINTS: { text: string; mode: NonNullable<SuperAgentHandoffPayload['mode']> }[] = [
  { text: 'Make a Mario-style 2D platformer', mode: 'game' },
  { text: 'A 15-second launch video for my product', mode: 'motion' },
  { text: 'A landing page for a coffee shop', mode: 'website' },
  { text: 'A poster for a weekend music festival', mode: 'image' },
  { text: 'A match-3 puzzle with fruit', mode: 'game' },
  { text: 'A 10-slide pitch deck for my startup', mode: 'deck' },
];
const GAME_HINTS = AGENT_HINTS.filter(hint => hint.mode === 'game');

/**
 * The general Agent entry: type a brief and send it straight into a new Super Agent chat. Sending an empty box
 * prefills the hint shown instead (never sends it), so the visitor can adjust it first.
 */
function AgentCard({ hostedGame, onSubmit }: { hostedGame: boolean; onSubmit: (handoff: SuperAgentHandoffPayload) => void }) {
  const { t } = useI18n();
  const chrome = useOptionalWorkspaceChrome();
  const [draft, setDraft] = useState(() => {
    const pending = hostedGame ? readAuthPendingDraft() : null;
    return pending?.action === 'create_game' && matchesAuthReturnPath(pending.returnTo)
      ? pending.instruction ?? '' : '';
  });
  const hints = hostedGame ? GAME_HINTS : AGENT_HINTS;
  const hint = hints[useRotatingIndex(hints.length) % hints.length];
  const label = hostedGame ? t('Create a game') : t('Create anything');
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    const prompt = draft.trim();
    if (!prompt) {
      onSubmit({ prompt: t(hint.text), mode: hint.mode, newChat: true, autoSend: false });
    } else if (hostedGame) {
      if (chrome?.startGuestSignIn && (chrome.guestMode || isKnownCloudGuest())) {
        chrome.startGuestSignIn({ action: 'create_game', instruction: draft });
        return;
      }
      const pending = readAuthPendingDraft();
      const saved = pending?.action === 'create_game' && matchesAuthReturnPath(pending.returnTo) ? pending : null;
      if (saved) clearAuthPendingDraft();
      onSubmit(gameBriefHandoff(prompt, saved?.instruction?.trim() === prompt ? saved.idempotencyKey : crypto.randomUUID()));
    } else {
      onSubmit({ prompt, newChat: true, autoSend: true });
    }
    setDraft('');
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  };
  return (
    <form className="om-home-card om-home-agent" onSubmit={submit}>
      <span className="om-home-agent-brand"><BrandLogo variant="editor" /></span>
      <span className="om-home-agent-tagline">{label}</span>
      <div className="om-home-agent-prompt">
        <textarea className="om-home-agent-input" aria-label={label} placeholder={t(hint.text)} rows={3}
          value={draft} onChange={event => setDraft(event.target.value)} onKeyDown={onKeyDown} />
        <Button variant="plain" type="submit" className="om-home-agent-go" aria-label={t('Send')}><RemixIcon name="arrow-right-line" size={16} /></Button>
      </div>
    </form>
  );
}

function ModelHubCard({ hub, onOpen }: { hub: ModelHubCardMeta; onOpen: () => void }) {
  const { t } = useI18n();
  return (
    <Button variant="plain" type="button" className="om-home-card om-home-studio om-home-model" data-hub={hub.id} onClick={onOpen}>
      <img src={hub.poster} alt="" loading="lazy" />
      <span className="om-home-studio-label om-home-model-label">
        <small>{t(hub.vendor)}</small>
        <span>{t(hub.title)}<RemixIcon name="arrow-right-up-line" size={14} /></span>
      </span>
    </Button>
  );
}

/** The landscape home page with the campaign, Agent entry, model hubs and featured models. */
export function HomeLanding({ showCampaignHero, active, onExpireCampaign, onMarkHeroCheckoutReturn, onMarkGridCheckoutReturn, onOpenModelHub, onOpenAgent, onOpenModel }: {
  /** The Black Friday hero shows while the campaign runs and the visitor has not dismissed it. */
  showCampaignHero: boolean;
  active: boolean;
  onExpireCampaign: () => void;
  onMarkHeroCheckoutReturn?: (entryId: string) => void;
  onMarkGridCheckoutReturn?: (entryId: string) => void;
  onOpenModelHub: (id: string) => void;
  onOpenAgent: () => void;
  onOpenModel: (target: StudioDestination) => void;
}) {
  const gamesEnabled = useCloudFeatureEnabled('gameStudio');
  const hostedGame = useCloudDisklessMode() && currentProductId() === 'opengame';
  const showAgent = !hostedGame || gamesEnabled;
  const hubs = modelHubCards.filter(hub => gamesEnabled || hub.id !== 'fable-5-2');
  const track = (extra: Record<string, string>) =>
    send('ui_click', { page_name: 'explore', area: 'explore_featured', element: 'open_studio', ...extra });

  return (
    <div className="om-home-landing">
      {(showCampaignHero || showAgent) && <div className="om-home-row om-home-row-hero" data-campaign={(showCampaignHero && showAgent) || undefined}>
        {showCampaignHero && <div className="om-home-campaign">
          <ExploreBlackFridayHero active={active} onExpire={onExpireCampaign} onMarkCheckoutReturn={onMarkHeroCheckoutReturn} />
        </div>}
        {showAgent && <AgentCard hostedGame={hostedGame} onSubmit={handoff => {
          // nav_target must be a hyphenated slug: an event with an invalid field is dropped whole.
          trackV2ElementClicked(
            {
              page: 'explore',
              area: 'composer',
              element: 'try_prompt',
              option_value: sanitizeSnakeEnum(handoff.mode ?? 'agent'),
              nav_target: 'home',
            },
            { studio: 'super_agent' },
          );
          track({ ...slugField('studio_id', handoff.mode ?? 'agent'), nav_target: 'super-agent' } as Record<string, string>);
          queueSuperAgentHandoff(handoff);
          onOpenAgent();
        }} />}
      </div>}
      <HorizontalRail
        label="Models"
        viewportClassName="om-home-studios-viewport"
      >
        {hubs.map((hub, index) => (
          <ModelHubCard
            key={hub.id}
            hub={hub}
            onOpen={() => {
              trackV2ElementClicked({
                page: 'explore',
                area: 'home_model_rail',
                element: 'open',
                position: index + 1,
                option_value: sanitizeSnakeEnum(hub.id),
                nav_target: 'explore',
              });
              track({ ...slugField('hub_id', hub.id), nav_target: 'model-hub' } as Record<string, string>);
              onOpenModelHub(hub.id);
            }}
          />
        ))}
      </HorizontalRail>
      <HomeModelGrid active={active} showCampaign={showCampaignHero} onExpireCampaign={onExpireCampaign} onMarkCheckoutReturn={onMarkGridCheckoutReturn} onNavigate={onOpenModel} />
    </div>
  );
}
