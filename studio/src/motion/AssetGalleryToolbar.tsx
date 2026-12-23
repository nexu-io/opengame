import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { Input } from 'open-design-ui/input';
import { Menu, MenuGroup, MenuGroupLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator } from '../components/ui/Menu';
import { useI18n } from '../i18n/I18n';
import { preloadWorkspacePage } from '../router/lazyPages';
import { assetKinds, useAssetSourceOptions, type AssetKind, type useAssetBrowser } from './AssetBrowser';
import { DESIGN_SCENARIO_FILTERS, type AssetLibraryViewMode, type AssetVisibilityFilter } from './StudioProjectsSection';
import { RiArrowDownSLine, RiCheckboxCircleLine, RiDeleteBinLine, RiLayoutGridLine, RiMenuLine, RiMore2Line, RiSearchLine } from 'open-design-ui/icons';

/**
 * Library toolbar (3 strictly orthogonal dimensions):
 * 1. Left: Primary Category Tabs (All | Design | Motion | Games | Images | Video | Audio)
 * 2. Right (Context-aware secondary filter ONLY):
 *    - Design tab: Design sub-type dropdown (+ visibility scope in team workspace)
 *    - Image / Video / Audio tabs: Source dropdown (All / AI generated / Local upload / Rendered export)
 *    - All / Motion / Games tabs: no redundant dropdown
 * 3. Far Right: Fixed 3 utility controls (Select, Sort+View menu, Trash)
 */
export function AssetGalleryToolbar({
  browser,
  onKindChange,
  design = false,
  onDesign,
  designScenarioFilter = null,
  onDesignScenarioFilterChange,
  motion = false,
  onMotion,
  games = false,
  onGames,
  tv = false,
  onTv,
  brandKits = false,
  onBrandKits,
  visibilityFilter = 'all',
  onVisibilityFilterChange,
  hideSearch = false,
  viewMode = 'grid',
  onViewModeChange,
  selecting = false,
  onToggleSelecting,
}: {
  browser: ReturnType<typeof useAssetBrowser>;
  onKindChange: (kind: AssetKind) => void;
  design?: boolean;
  onDesign?: () => void;
  designScenarioFilter?: string | null;
  onDesignScenarioFilterChange?: (next: string | null) => void;
  motion?: boolean;
  onMotion?: () => void;
  /** The Games category (games made in Game Studio) is shown when onGames is provided. */
  games?: boolean;
  onGames?: () => void;
  /** The TV category (projects and media made in TV Studio) is shown when onTv is provided. */
  tv?: boolean;
  onTv?: () => void;
  /** The Brand Kit category is shown when onBrandKits is provided. */
  brandKits?: boolean;
  onBrandKits?: () => void;
  visibilityFilter?: AssetVisibilityFilter;
  onVisibilityFilterChange?: (next: AssetVisibilityFilter) => void;
  hideSearch?: boolean;
  viewMode?: AssetLibraryViewMode;
  onViewModeChange?: (next: AssetLibraryViewMode) => void;
  selecting?: boolean;
  onToggleSelecting?: () => void;
}) {
  const { t, locale } = useI18n();
  const isZh = (locale ?? '').toLowerCase().startsWith('zh');
  const { kind, query, setQuery, submitQuery, source, setSource, sort, setSort } = browser;
  const sources = useAssetSourceOptions().filter(item => item.value !== 'game');
  const sorts = [
    { value: 'newest', label: t('Newest') },
    { value: 'oldest', label: t('Oldest first') },
    { value: 'name', label: t('Name') },
  ];
  const inProjectTab = design || motion || games || tv;
  const inExternalSection = inProjectTab || brandKits;
  const isMediaKindTab = !inExternalSection && (kind === 'image' || kind === 'video' || kind === 'audio');
  const allKindItem = assetKinds.find(item => item.id === 'all');
  const mediaKindItems = assetKinds.filter(item => item.id !== 'all');
  const matchedDesignScenario = designScenarioFilter
    ? DESIGN_SCENARIO_FILTERS.find(item => item.scenario === designScenarioFilter)
    : undefined;
  const activeDesignSubLabel = matchedDesignScenario ? t(matchedDesignScenario.labelKey) : t('All design');
  const searchPlaceholder = design
    ? t('Search design projects')
    : motion
      ? t('Search Motion projects')
      : games
        ? t('Search games')
        : tv
          ? t('Search TV projects')
          : t('Search library assets');

  return <div className="om-asset-gallery-toolbar">
    <div className="om-asset-gallery-browse">
      <nav className="om-asset-tabs" aria-label={t('Asset types')}>
        {allKindItem && (
          <Button
            variant="plain"
            key={allKindItem.id}
            className="om-nav-item"
            aria-current={kind === 'all' && !inExternalSection ? 'page' : undefined}
            onClick={() => onKindChange('all')}
          >
            {t('All')}
          </Button>
        )}
        {onDesign && (
          <Button
            variant="plain"
            className="om-nav-item"
            aria-current={design ? 'page' : undefined}
            onClick={onDesign}
          >
            {t('Design', undefined, 'asset library')}
          </Button>
        )}
        {onMotion && (
          <Button
            variant="plain"
            className="om-nav-item"
            aria-current={motion ? 'page' : undefined}
            onClick={onMotion}
          >
            Motion
          </Button>
        )}
        {onGames && (
          <Button
            variant="plain"
            className="om-nav-item"
            aria-current={games ? 'page' : undefined}
            onClick={onGames}
          >
            {t('Games')}
          </Button>
        )}
        {onTv && (
          <Button
            variant="plain"
            className="om-nav-item"
            aria-current={tv ? 'page' : undefined}
            onClick={onTv}
          >
            {t('TV', undefined, 'asset library')}
          </Button>
        )}
        {mediaKindItems.map(item => (
          <Button
            variant="plain"
            key={item.id}
            className="om-nav-item"
            aria-current={kind === item.id && !inExternalSection ? 'page' : undefined}
            onClick={() => onKindChange(item.id)}
          >
            {t(item.label)}
          </Button>
        ))}
        {onBrandKits && (
          <Button
            variant="plain"
            className="om-nav-item"
            aria-current={brandKits ? 'page' : undefined}
            onPointerEnter={() => preloadWorkspacePage('brandKit')}
            onFocus={() => preloadWorkspacePage('brandKit')}
            onClick={onBrandKits}
          >
            {t('Brand Kit')}
          </Button>
        )}
      </nav>
    </div>
    <div className="om-asset-gallery-tools">
      {!hideSearch && (
        <Input
          size="default"
          type="search"
          className="om-asset-search"
          prefix={<RiSearchLine size={15} className="text-text-muted" />}
          aria-label={searchPlaceholder}
          placeholder={searchPlaceholder}
          value={query}
          onValueChange={setQuery}
          onBlur={event => setQuery(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              if (inExternalSection) setQuery(event.currentTarget.value);
              else submitQuery(event.currentTarget.value);
            }
          }}
          maxLength={200}
        />
      )}
      {design && onDesignScenarioFilterChange && (
        <Menu
          modal={false}
          align="end"
          aria-label={t('Design type')}
          trigger={
            <Button variant="secondary" size="sm" className="om-asset-type-filter-btn">
              {activeDesignSubLabel}
              <RiArrowDownSLine size={14} />
            </Button>
          }
        >
          <MenuRadioGroup
            value={designScenarioFilter ?? 'all'}
            onValueChange={value => onDesignScenarioFilterChange(value === 'all' ? null : String(value))}
          >
            <MenuRadioItem value="all" closeOnClick>{t('All design')}</MenuRadioItem>
            {DESIGN_SCENARIO_FILTERS.map(item => (
              <MenuRadioItem key={item.value} value={item.scenario} closeOnClick>
                {t(item.labelKey)}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </Menu>
      )}
      {isMediaKindTab && (
        <Menu
          modal={false}
          align="end"
          aria-label={t('Source')}
          trigger={
            <Button variant="secondary" size="sm" className="om-asset-type-filter-btn" aria-label={t('Source')}>
              {sources.find(item => item.value === source)?.label ?? sources[0]?.label}
              <RiArrowDownSLine size={14} />
            </Button>
          }
        >
          <MenuRadioGroup value={source} onValueChange={value => setSource(String(value))}>
            {sources.map(item => <MenuRadioItem key={item.value} value={item.value} closeOnClick>{item.label}</MenuRadioItem>)}
          </MenuRadioGroup>
        </Menu>
      )}
      {inProjectTab && onVisibilityFilterChange && (
        <Menu
          modal={false}
          align="end"
          aria-label={t('Visibility')}
          trigger={
            <Button variant="ghost" size="sm" className="om-asset-type-filter-btn" aria-label={t('Visibility')}>
              {visibilityFilter === 'team'
                ? t('Team shared')
                : visibilityFilter === 'private'
                  ? t('Private')
                  : t('All scope')}
              <RiArrowDownSLine size={14} />
            </Button>
          }
        >
          <MenuRadioGroup value={visibilityFilter} onValueChange={value => onVisibilityFilterChange(value as AssetVisibilityFilter)}>
            <MenuRadioItem value="all" closeOnClick>{t('All scope')}</MenuRadioItem>
            <MenuRadioItem value="private" closeOnClick>{t('Private')}</MenuRadioItem>
            <MenuRadioItem value="team" closeOnClick>{t('Team shared')}</MenuRadioItem>
          </MenuRadioGroup>
        </Menu>
      )}
      {onToggleSelecting && !inExternalSection && (
        <Button
          size="sm"
          variant={selecting ? 'secondary' : 'ghost'}
          className="om-asset-toolbar-select-btn"
          aria-pressed={selecting}
          icon={<RiCheckboxCircleLine size={15} />}
          onClick={onToggleSelecting}
        >
          {t('Select')}
        </Button>
      )}
      {!brandKits && (
        <Menu
          modal={false}
          align="end"
          aria-label={t('Sort')}
          className="om-selection-panel om-menu-panel"
          trigger={
            <IconButton
              size="xs"
              variant="ghost"
              aria-label={t('Sort')}
              icon={<RiMore2Line size={16} />}
            />
          }
        >
          <MenuGroup>
            <MenuGroupLabel>{t('Sort')}</MenuGroupLabel>
            <MenuRadioGroup value={sort} onValueChange={value => setSort(String(value))}>
              {sorts.map(item => (
                <MenuRadioItem key={item.value} value={item.value} closeOnClick>
                  {item.label}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuGroup>
          {onViewModeChange && (
            <>
              <MenuSeparator />
              <MenuGroup>
                <MenuGroupLabel>{t('View')}</MenuGroupLabel>
                <MenuRadioGroup value={viewMode} onValueChange={value => onViewModeChange(value as AssetLibraryViewMode)}>
                  <MenuRadioItem value="grid" closeOnClick>
                    <span className="om-menu-label"><RiLayoutGridLine size={15} />{t('Grid view')}</span>
                  </MenuRadioItem>
                  <MenuRadioItem value="list" closeOnClick>
                    <span className="om-menu-label"><RiMenuLine size={15} />{t('List view')}</span>
                  </MenuRadioItem>
                </MenuRadioGroup>
              </MenuGroup>
            </>
          )}
        </Menu>
      )}
      <Button
        size="sm"
        variant={kind === 'trash' && !inExternalSection ? 'secondary' : 'ghost'}
        className="om-asset-trash-btn"
        aria-label={t('Trash')}
        aria-pressed={kind === 'trash' && !inExternalSection}
        icon={<RiDeleteBinLine size={15} />}
        onClick={() => onKindChange('trash')}
      >
        {t('Trash')}
      </Button>
    </div>
    {(query || (source !== 'all' && !inExternalSection) || (design && Boolean(designScenarioFilter))) && (
      <div className="om-asset-gallery-clear">
        <Button
          variant="plain"
          className="om-nav-item"
          onClick={() => {
            setQuery('');
            setSource('all');
            if (onDesignScenarioFilterChange) onDesignScenarioFilterChange(null);
          }}
        >
          {t('Clear filters')}
        </Button>
      </div>
    )}
  </div>;
}
