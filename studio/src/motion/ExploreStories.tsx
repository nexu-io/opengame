import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button } from 'open-design-ui/button';
import { isReadyBuiltInTemplate } from '../../../shared/game-contract';
import { ExploreGridPreview } from './ExploreGridPreview';
import { HorizontalRail } from './HorizontalRail';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { CoverPlaceholder } from '../components/ui/CoverPlaceholder';
import { Skeleton } from '../components/ui/Skeleton';
import { Tab, TabPanel, Tabs, TabsList } from '../components/ui/Tabs';
import { ModelStoryGallery, StoryCard } from './ModelStoryGallery';
import { useWorkspaceChrome } from './WorkspaceChromeContext';
import type { useMediaCatalog } from './useMediaCatalog';
import { storyModels, type ModelStory } from './exploreModelStories';
import { supportsScene, type StudioDestination } from './creativeStudios';
import { bundledGames, communityGames, coverUrl, gameApi, genreLabels, isMarketGame } from './game/gameCatalog';
import { buildGameLeaderboards, LEADERBOARD_IP_EXCLUDED } from './game/gameLeaderboardData';
import { localizedGameTitle } from './game/gameSuperAgent';
import { getFableCollectionGames } from './model-hubs/fableCollection';
import { useBlackFridayActive } from './campaignAttribution';
import './fableSpotlight.css';

type StoryActions = {
  onNavigate: (target: StudioDestination, prompt: string) => void;
  onModel: (id: string) => void;
};

function ModelFeature({ heading, title, tone, description, note, action, children }: {
  heading: string; title: string; tone: string; description?: string; note?: ReactNode;
  action: ReactNode; children: ReactNode;
}) {
  return <section className="om-model-feature" aria-labelledby={heading} data-tone={tone}>
    <header className="om-model-feature-copy">
      <h2 id={heading} tabIndex={-1}>{title}</h2>
      {tone === 'agent' && action}
      {description && <p>{description}</p>}
      {note}
      {tone !== 'agent' && action}
    </header>
    <div className="om-model-feature-examples">{children}</div>
  </section>;
}

export const ModelCollection = memo(function ModelCollection({ story, gateway, onNavigate, onModel }: {
  story: ModelStory; gateway: ReturnType<typeof useMediaCatalog>;
} & Pick<StoryActions, 'onNavigate' | 'onModel'>) {
  const { t } = useI18n(), { openModelSettings } = useWorkspaceChrome();
  const models = storyModels(story, gateway.catalog);
  const loading = !gateway.catalog && !gateway.failed;
  const previewStory = story.wideCase ? { ...story, cases: [...story.cases, story.wideCase] } : story;
  const featured = models.find(model => supportsScene(model, story.cases[0].destination.scene))
    ?? models.find(model => story.cases.some(c => supportsScene(model, c.destination.scene)));
  const action = loading ? <Skeleton className="om-story-action-skeleton" />
    : gateway.failed ? <Button type="button" variant="secondary" className="om-button" onClick={gateway.retry}>{t('Retry loading models')}</Button>
      : featured
        ? <Button type="button" variant="ghost" size="lg" className="text-step-14" onClick={() => onModel(featured.id)}>{t('View examples')}<RemixIcon name="arrow-right-line" size={18} /></Button>
        : <Button type="button" variant="secondary" className="om-button" onClick={openModelSettings}>{t('Manage providers')}<RemixIcon name="arrow-right-line" size={16} /></Button>;
  return <ModelFeature heading={'explore-' + story.id} title={story.title} tone={story.modality} description={t(story.description)} action={action}>
    <ModelStoryGallery story={previewStory} models={models} loading={loading} onNavigate={onNavigate} brandedFallback showLabels={false} preview />
  </ModelFeature>;
});

const fallbackGameCatalog = [...communityGames, ...bundledGames.map(game => ({ ...game, cover: null }))];
const exploreGameTabs = [
  { id: 'money', label: 'Money-making games' },
  { id: 'play', label: 'For players' },
  { id: 'make', label: 'For creators' },
] as const;
const exploreGameLimit = 8;
const loadingGameCards = Array.from({ length: exploreGameLimit }, (_, index) => <CoverPlaceholder key={index} />);

export const ExploreGameTemplates = memo(function ExploreGameTemplates({ onOpenGame }: { onOpenGame: (id?: string, view?: 'templates') => void }) {
  const { t, locale } = useI18n();
  const [catalog, setCatalog] = useState<typeof fallbackGameCatalog | null>(null);

  useEffect(() => {
    let active = true;
    void gameApi.catalog().then(({ games, templateSource }) => {
      if (active) {
        setCatalog(games.length || templateSource === 'prism' ? [...communityGames, ...games] : fallbackGameCatalog);
      }
    }).catch(() => {
      if (active) setCatalog(fallbackGameCatalog);
    });
    return () => { active = false; };
  }, []);

  const gamesByTab = useMemo(() => {
    if (!catalog) return null;
    const boards = buildGameLeaderboards(catalog);
    const gamesOn = (id: 'monetize' | 'social') =>
      (boards.find(board => board.id === id)?.entries ?? []).slice(0, exploreGameLimit).map(entry => entry.game);
    const templates = catalog.filter(game => game.source === 'template' && isMarketGame(game) && !LEADERBOARD_IP_EXCLUDED.has(game.id))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { money: gamesOn('monetize'), play: gamesOn('social'), make: templates.slice(0, exploreGameLimit) };
  }, [catalog]);

  return <section aria-labelledby="explore-game-templates">
    <Tabs defaultValue="money" className="om-explore-shelf">
      <header className="om-discovery-heading">
        <h2 id="explore-game-templates">{t('Game leaderboards')}</h2>
      </header>
      <HorizontalRail label="Game leaderboards" className="om-category-strip" viewportClassName="om-category-strip-viewport" plainArrows>
        <TabsList className="om-category-strip-track bg-transparent" aria-labelledby="explore-game-templates">
          {exploreGameTabs.map(tab => <Tab key={tab.id} value={tab.id} className="om-button om-filter-pill h-ctl font-medium">{t(tab.label)}</Tab>)}
        </TabsList>
      </HorizontalRail>
      {exploreGameTabs.map(tab => {
        const games = gamesByTab?.[tab.id];
        return <TabPanel key={tab.id} value={tab.id} className="om-route-surface" aria-busy={!games}>
          {games?.length === 0 && <p className="om-muted">{t('No games yet')}</p>}
          <ExploreGridPreview sectionLabel="Game templates" className="om-explore-cover-preview" onViewAll={() => onOpenGame(undefined, 'templates')}
            cards={games?.map((game, index) => (
              <StoryCard key={game.id} title={localizedGameTitle(game, locale)} labels={[t(genreLabels[game.genre])]}
                featureLabel={!game.multiplayer && isReadyBuiltInTemplate(game) ? '1-Click Remix' : undefined}
                poster={coverUrl(game) ?? ''} rank={index < 3 ? index + 1 : undefined} coverCaption tryGame
                onClick={() => onOpenGame(game.id)} />
            )) ?? loadingGameCards} />
        </TabPanel>;
      })}
    </Tabs>
  </section>;
});

export const ClaudeStories = memo(function ClaudeStories({ onOpen, onPlayGame }: { onOpen: () => void; onPlayGame: (gameId: string, position: number) => void }) {
  const { t, locale } = useI18n();
  const bfActive = useBlackFridayActive();
  const games = useMemo(() => getFableCollectionGames().filter(game => coverUrl(game)).slice(0, 4), []);
  return <ModelFeature heading="explore-claude" title="Claude Fable 5.2" tone="agent"
    description={t('Turn one prompt into a playable 3D or web game.')}
    note={<p className="om-fable-spotlight-offer" data-offer={bfActive ? 'campaign' : 'plan'}>
      {bfActive && <strong>{t('Black Friday 50% Off')}</strong>}
      <span>{t('Use {model} on Pro and above', { model: 'Claude Fable 5.2' })}</span>
    </p>}
    action={<Button type="button" variant="primary" size="lg" data-tone="brand" className="max-w-full rounded-xl" onClick={onOpen}>{t('Build with Fable 5.2')}<RemixIcon name="arrow-right-line" size={16} /></Button>}>
    {games.map((game, index) => (
      <StoryCard key={game.id} title={localizedGameTitle(game, locale)} labels={[t(genreLabels[game.genre])]}
        poster={coverUrl(game) ?? ''} coverCaption tryGame onClick={() => onPlayGame(game.id, index)} />
    ))}
  </ModelFeature>;
});
