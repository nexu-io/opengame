import { Button } from 'open-design-ui/button';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useNearViewport } from '../hooks/useNearViewport';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { releaseMediaElement } from '../utils/releaseMediaElement';
import type { SuperAgentHandoffPayload } from '../../../shared/capability-hub';
import { BrandLogo } from '../../../packages/design-system/react/BrandLogo';
import { newTrackingId, send, slugField } from './reporting';
import { queueSuperAgentHandoff } from './superAgentHandoff';
import { modelHubCards, type ModelHubCardMeta } from './modelHubCards';
import { useRotatingIndex } from './HomePromptBox';
import { HomeModelGrid } from './HomeModelGrid';
import { HorizontalRail } from './HorizontalRail';
import type { StudioDestination } from './creativeStudios';
import happyWanPreviewVideo from './model-hubs/hellowan/explore-featured-happywan.mp4?no-inline';
import happyWanWordmark from './model-hubs/hellowan/wordmark.webp';
import nanoBananaHeroVideo from './model-hubs/nano-banana-3/explore-featured-nano-banana-3.mp4?no-inline';
import nanoBananaHeroPoster from './model-hubs/nano-banana-3/hero-car.webp';
import seedancePreviewVideo from './model-hubs/seedance-2-5/explore-featured-seedance-2-5.mp4?no-inline';
import seedanceWordmark from './model-hubs/seedance-2-5/wordmark.webp';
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

/**
 * The general Agent entry: type a brief and send it straight into a new Super Agent chat. Sending an empty box
 * prefills the hint shown instead (never sends it), so the visitor can adjust it first.
 */
function AgentCard({ onSubmit }: { onSubmit: (handoff: SuperAgentHandoffPayload) => void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState('');
  const hint = AGENT_HINTS[useRotatingIndex(AGENT_HINTS.length)];
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    const prompt = draft.trim();
    onSubmit(prompt
      ? { prompt, newChat: true, autoSend: true, interactionTrack: 'creative-align', supportsChoiceCard: true }
      : { prompt: t(hint.text), mode: hint.mode, newChat: true, autoSend: false, interactionTrack: 'direct', supportsChoiceCard: false });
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
      <span className="om-home-agent-tagline">{t('Create anything')}</span>
      <div className="om-home-agent-prompt">
        <textarea className="om-home-agent-input" aria-label={t('Create anything')} placeholder={t(hint.text)} rows={3}
          value={draft} onChange={event => setDraft(event.target.value)} onKeyDown={onKeyDown} />
        <Button variant="plain" type="submit" className="om-home-agent-go" aria-label={t('Send')}><RemixIcon name="arrow-right-line" size={16} /></Button>
      </div>
    </form>
  );
}

function FeaturedModelPreview({ active, poster, src, posterClassName, videoClassName, eager }: {
  active: boolean;
  poster: string;
  src: string;
  posterClassName: string;
  videoClassName: string;
  eager?: boolean;
}) {
  const [posterElement, setPosterElement] = useState<HTMLImageElement | null>(null);
  const inView = useNearViewport(posterElement, '0px');
  const playing = active && inView;
  const videoRef = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = videoRef.current;
    if (!playing || !video) return;
    video.src = src;
    return () => releaseMediaElement(video);
  }, [playing, src]);

  return <>
    <img ref={setPosterElement} className={posterClassName} src={poster} alt="" loading={eager ? 'eager' : 'lazy'} />
    {playing && <video ref={videoRef} className={videoClassName} poster={poster} autoPlay loop muted playsInline preload="metadata" aria-hidden="true" />}
  </>;
}

function NanoBananaFeaturedCard({ hub, active, onOpen }: { hub: ModelHubCardMeta; active: boolean; onOpen: () => void }) {
  return (
    <div
      className="om-home-card om-home-studio om-home-model om-home-model-featured"
      data-hub={hub.id}
    >
      <Button
        variant="plain"
        type="button"
        className="om-home-model-featured-trigger"
        aria-label={hub.title}
        onClick={onOpen}
      >
        <FeaturedModelPreview
          active={active}
          poster={nanoBananaHeroPoster}
          src={nanoBananaHeroVideo}
          posterClassName="om-home-model-featured-art"
          videoClassName="om-home-model-featured-art"
          eager
        />
        <span className="om-home-model-featured-body">
          <span className="om-home-model-featured-brand" aria-hidden="true">
            <BrandLogo variant="editor" compact />
          </span>
          <strong className="om-home-model-featured-title" lang="en">{hub.title}</strong>
        </span>
      </Button>
    </div>
  );
}

function HappyWanFeaturedCard({ hub, active, onOpen }: { hub: ModelHubCardMeta; active: boolean; onOpen: () => void }) {
  return (
    <Button
      variant="plain"
      type="button"
      className="om-home-card om-home-studio om-home-model om-home-model-hellowan"
      data-hub={hub.id}
      aria-label={hub.title}
      onClick={onOpen}
    >
      <FeaturedModelPreview active={active} poster={hub.poster} src={happyWanPreviewVideo}
        posterClassName="om-home-hellowan-art" videoClassName="om-home-hellowan-video" />
      <span className="om-home-hellowan-lockup" aria-hidden="true">
        <span className="om-home-hellowan-brand">
          <BrandLogo variant="editor" compact />
        </span>
        <img className="om-home-hellowan-wordmark" src={happyWanWordmark} alt="" />
      </span>
    </Button>
  );
}

const SEEDANCE_CARD_POSTER = 'https://static-public-media.higgsfield.ai/katana-presets/ca5b7b18-27be-487c-9cd2-f31a745e7973.webp';

function SeedanceFeaturedCard({ hub, active, onOpen }: { hub: ModelHubCardMeta; active: boolean; onOpen: () => void }) {
  return (
    <Button
      variant="plain"
      type="button"
      className="om-home-card om-home-studio om-home-model om-home-model-seedance"
      data-hub={hub.id}
      aria-label={hub.title}
      onClick={onOpen}
    >
      <FeaturedModelPreview active={active} poster={SEEDANCE_CARD_POSTER} src={seedancePreviewVideo}
        posterClassName="om-home-seedance-art" videoClassName="om-home-seedance-video" />
      <span className="om-home-seedance-lockup" aria-hidden="true">
        <span className="om-home-seedance-brand">
          <BrandLogo variant="editor" compact />
        </span>
        <img className="om-home-seedance-wordmark" src={seedanceWordmark} alt="" />
      </span>
    </Button>
  );
}

function ModelHubCard({ hub, active, onOpen }: { hub: ModelHubCardMeta; active: boolean; onOpen: () => void }) {
  const { t } = useI18n();
  if (hub.id === 'nano-banana-3') {
    return <NanoBananaFeaturedCard hub={hub} active={active} onOpen={onOpen} />;
  }
  if (hub.id === 'happywan') {
    return <HappyWanFeaturedCard hub={hub} active={active} onOpen={onOpen} />;
  }
  if (hub.id === 'seedance-2-5') {
    return <SeedanceFeaturedCard hub={hub} active={active} onOpen={onOpen} />;
  }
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

/** The landscape home page: the Agent entry (when the Year-End hero is not rendered above it), the model hubs, optional editorial slot, then the model grid. */
export function HomeLanding({ showCampaignHero, heroRenderedExternally = false, active, onExpireCampaign, onMarkGridCheckoutReturn, onOpenModelHub, onOpenAgent, onOpenModel, afterModelsSlot }: {
  /** Whether an active campaign card should appear beside the model grid. */
  showCampaignHero: boolean;
  /** When Explore renders the full-bleed Year-End arcade hero above HomeLanding, omit the duplicate top hero row. */
  heroRenderedExternally?: boolean;
  active: boolean;
  onExpireCampaign: () => void;
  onMarkHeroCheckoutReturn?: (entryId: string) => void;
  onMarkGridCheckoutReturn?: (entryId: string) => void;
  onOpenModelHub: (id: string) => void;
  onOpenAgent: () => void;
  /** Opens the image or video editor with a model already picked. */
  onOpenModel: (target: StudioDestination) => void;
  /** Optional shelf rendered directly below the featured model strip (e.g. PR #747 Hot Games remix rail). */
  afterModelsSlot?: ReactNode;
}) {
  const { t } = useI18n();
  const [allowPreviewPlayback, setAllowPreviewPlayback] = useState(false);
  useEffect(() => {
    if (typeof IntersectionObserver !== 'function' || typeof window.matchMedia !== 'function') return;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setAllowPreviewPlayback(!document.hidden && !motion.matches);
    update();
    document.addEventListener('visibilitychange', update);
    motion.addEventListener('change', update);
    return () => {
      document.removeEventListener('visibilitychange', update);
      motion.removeEventListener('change', update);
    };
  }, []);
  const track = (extra: Record<string, string>) =>
    send('ui_click', { page_name: 'explore', area: 'explore_featured', element: 'open_studio', ...extra });
  // Model hub card exposure (HappyWan's featured card among them): once per hub while Explore stays active, when the card has
  // stayed at least half visible in the rail for a second (the registry's surface_view rule). The click carries the exposure's
  // entry_id so the two join in one funnel.
  const modelsRef = useRef<HTMLElement>(null);
  const cardEntryIds = useRef(new Map<string, string>());
  useEffect(() => {
    const section = modelsRef.current;
    if (!active) { cardEntryIds.current.clear(); return; }
    if (!section || typeof IntersectionObserver !== 'function') return;
    const pending = new Map<Element, number>();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const hubId = (entry.target as HTMLElement).dataset.hub;
        if (!hubId || cardEntryIds.current.has(hubId)) continue;
        // The first callback reports any overlap as intersecting; only a card at least half visible counts.
        const seen = entry.isIntersecting && entry.intersectionRatio >= 0.5;
        const timer = pending.get(entry.target);
        if (!seen) {
          if (timer !== undefined) { window.clearTimeout(timer); pending.delete(entry.target); }
          continue;
        }
        if (timer !== undefined) continue;
        pending.set(entry.target, window.setTimeout(() => {
          pending.delete(entry.target);
          if (cardEntryIds.current.has(hubId)) return;
          const entryId = newTrackingId();
          cardEntryIds.current.set(hubId, entryId);
          send('surface_view', { page_name: 'explore', area: 'explore_featured', element: 'card', ...slugField('hub_id', hubId), entry_id: entryId });
          observer.unobserve(entry.target);
        }, 1000));
      }
    }, { threshold: 0.5 });
    section.querySelectorAll<HTMLElement>('[data-hub]').forEach(card => { if (!cardEntryIds.current.has(card.dataset.hub ?? '')) observer.observe(card); });
    return () => {
      observer.disconnect();
      for (const timer of pending.values()) window.clearTimeout(timer);
    };
  }, [active]);

  return (
    <div className="om-home-landing">
      {!heroRenderedExternally && (
        <div className="om-home-row om-home-row-hero">
          <AgentCard onSubmit={handoff => {
            // nav_target must be a hyphenated slug: an event with an invalid field is dropped whole.
            track({ ...slugField('studio_id', handoff.mode ?? 'agent'), nav_target: 'super-agent' } as Record<string, string>);
            queueSuperAgentHandoff(handoff);
            onOpenAgent();
          }} />
        </div>
      )}
      <section ref={modelsRef} className="om-home-row-studios-section" aria-label={t('Models')}>
        <HorizontalRail label="Models" className="om-home-row-studios-rail" viewportClassName="om-home-row om-home-row-studios">
          {modelHubCards.map(hub => (
            <ModelHubCard key={hub.id} hub={hub} active={active && allowPreviewPlayback} onOpen={() => {
              const entryId = cardEntryIds.current.get(hub.id);
              track({ ...slugField('hub_id', hub.id), nav_target: 'model-hub', ...(entryId ? { entry_id: entryId } : {}) } as Record<string, string>);
              onOpenModelHub(hub.id);
            }} />
          ))}
        </HorizontalRail>
      </section>
      {afterModelsSlot}
      <HomeModelGrid active={active} showCampaign={showCampaignHero && heroRenderedExternally} yearEnd={heroRenderedExternally} onExpireCampaign={onExpireCampaign} onMarkCheckoutReturn={onMarkGridCheckoutReturn} onNavigate={onOpenModel} />
    </div>
  );
}
