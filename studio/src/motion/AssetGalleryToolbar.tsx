import { RiArrowDownSLine, RiDeleteBinLine, RiSearchLine } from 'open-design-ui-studio/icons';
import { Input } from 'open-design-ui-studio/input';
import { Button } from 'open-design-ui-studio/button';
import { Dropdown, DropdownTrigger, DropdownContent, DropdownRadioGroup, DropdownRadioItem } from 'open-design-ui-studio/dropdown';
import { IconButton } from 'open-design-ui-studio/icon-button';
import { Tooltip, TooltipTrigger, TooltipContent } from 'open-design-ui-studio/tooltip';
import { useI18n } from '../i18n/I18n';
import { preloadWorkspacePage } from '../router/lazyPages';
import { assetKinds, useAssetSourceOptions, type AssetKind, type useAssetBrowser } from './AssetBrowser';

/**
 * Library toolbar: asset kinds plus, when enabled, Games and Brand Kit integrated into the same Library workspace.
 * While Games or Brand Kit is selected, asset source and sort options do not apply and are hidden.
 */
export function AssetGalleryToolbar({ browser, onKindChange, games = false, onGames, brandKits = false, onBrandKits }: {
  browser: ReturnType<typeof useAssetBrowser>;
  onKindChange: (kind: AssetKind) => void;
  /** The Games category (games made in Game Studio) is shown when onGames is provided. */
  games?: boolean;
  onGames?: () => void;
  /** The Brand Kit category is shown when onBrandKits is provided. */
  brandKits?: boolean;
  onBrandKits?: () => void;
}) {
  const { t } = useI18n();
  const { kind, query, setQuery, submitQuery, source, setSource, sort, setSort } = browser;
  const sources = useAssetSourceOptions();
  const sorts = [{ value: 'newest', label: t('Newest') }, { value: 'oldest', label: t('Oldest first') }, { value: 'name', label: t('Name') }];
  return <div className="om-asset-gallery-toolbar">
    <div className="om-asset-gallery-browse">
      <nav className="om-asset-tabs" aria-label={t('Asset types')}>
        {assetKinds.map(item => <Button variant={kind === item.id && !games && !brandKits ? 'secondary' : 'ghost'} size="sm" key={item.id} aria-current={kind === item.id && !games && !brandKits ? 'page' : undefined} onClick={() => onKindChange(item.id)}>{t(item.id === 'all' ? 'All' : item.label)}</Button>)}
        {onGames && <Button variant={games ? 'secondary' : 'ghost'} size="sm" aria-current={games ? 'page' : undefined} onClick={onGames}>{t('Games')}</Button>}
        {onBrandKits && (
          <Button
            variant={brandKits ? 'secondary' : 'ghost'}
            size="sm"
            aria-current={brandKits ? 'page' : undefined}
            onPointerEnter={() => preloadWorkspacePage('brandKit')}
            onFocus={() => preloadWorkspacePage('brandKit')}
            onClick={onBrandKits}
          >
            {t('Brand Kit')}
          </Button>
        )}
      </nav>
      {!games && !brandKits && <><span className="bg-(--od-border-subtle) om-asset-toolbar-divider" aria-hidden="true" />
      <div className="om-asset-gallery-options">
        <Dropdown modal={false}>
          <DropdownTrigger render={<Button variant="ghost" size="sm" aria-label={t('Source')}>{sources.find(item => item.value === source)?.label}<RiArrowDownSLine size={14} /></Button>} />
          <DropdownContent data-odui-surface="studio" positionerClassName="z-200" aria-label={t('Source')} align="start">
            <DropdownRadioGroup value={source} onValueChange={value => setSource(String(value))}>{sources.map(item => <DropdownRadioItem key={item.value} value={item.value} closeOnClick>{item.label}</DropdownRadioItem>)}</DropdownRadioGroup>
          </DropdownContent>
        </Dropdown>
        <Dropdown modal={false}>
          <DropdownTrigger render={<Button variant="ghost" size="sm" aria-label={t('Sort')}>{sorts.find(item => item.value === sort)?.label}<RiArrowDownSLine size={14} /></Button>} />
          <DropdownContent data-odui-surface="studio" positionerClassName="z-200" aria-label={t('Sort')} align="start">
            <DropdownRadioGroup value={sort} onValueChange={value => setSort(String(value))}>{sorts.map(item => <DropdownRadioItem key={item.value} value={item.value} closeOnClick>{item.label}</DropdownRadioItem>)}</DropdownRadioGroup>
          </DropdownContent>
        </Dropdown>
      </div></>}
    </div>
    <div className="om-asset-gallery-tools">
      <Input className="om-asset-search" prefix={<RiSearchLine size={16} />}
        type="search"
        aria-label={t(games ? 'Search games' : 'Search library assets')}
        placeholder={t(games ? 'Search games' : 'Search library assets')}
        value={query}
        onChange={event => setQuery(event.currentTarget.value)}
        onBlur={event => setQuery(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            if (games) setQuery(event.currentTarget.value);
            else submitQuery(event.currentTarget.value);
          }
        }}
        maxLength={200}
      />
      <Tooltip><TooltipTrigger render={<IconButton size="lg" variant={kind === 'trash' && !games && !brandKits ? 'secondary' : 'ghost'} aria-label={t('Trash')} aria-pressed={kind === 'trash' && !games && !brandKits} icon={<RiDeleteBinLine size={16} />} onClick={() => onKindChange('trash')} />} /><TooltipContent positionerClassName="z-200">{t('Trash')}</TooltipContent></Tooltip>
    </div>
    {(query || (source !== 'all' && !games && !brandKits)) && <div className="om-asset-gallery-clear"><Button variant="ghost" onClick={() => { setQuery(''); setSource('all'); }}>{t('Clear filters')}</Button></div>}
  </div>;
}
