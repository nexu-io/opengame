import { Button } from 'open-design-ui/button';
import { Menu, MenuRadioGroup, MenuRadioItem } from '../components/ui/Menu';
import { IconButton } from 'open-design-ui/icon-button';
import { Tooltip } from '../components/ui/Tooltip';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { preloadWorkspacePage } from '../router/lazyPages';
import { assetKinds, useAssetSourceOptions, type AssetKind, type useAssetBrowser } from './AssetBrowser';

/**
 * Library toolbar: asset kinds plus, when enabled, Products, Games and Brand Kit integrated into the same Library workspace.
 * While Products, Games or Brand Kit is selected, asset source and sort options do not apply and are hidden.
 */
export function AssetGalleryToolbar({ browser, onKindChange, products = false, onProducts, games = false, onGames, brandKits = false, onBrandKits }: {
  browser: ReturnType<typeof useAssetBrowser>;
  onKindChange: (kind: AssetKind) => void;
  /** The Products category (saved products reusable across Marketing Studio) is shown when onProducts is provided. */
  products?: boolean;
  onProducts?: () => void;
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
  const nonMediaTab = products || games || brandKits;
  const searchPlaceholder = products ? t('Search products') : games ? t('Search games') : t('Search library assets');
  return <div className="om-asset-gallery-toolbar">
    <div className="om-asset-gallery-browse">
      <nav className="om-asset-tabs" aria-label={t('Asset types')}>
        {assetKinds.map(item => <Button variant="plain" key={item.id} className="om-nav-item" aria-current={kind === item.id && !nonMediaTab ? 'page' : undefined} onClick={() => onKindChange(item.id)}>{t(item.id === 'all' ? 'All' : item.label)}</Button>)}
        {onProducts && <Button variant="plain" className="om-nav-item" aria-current={products ? 'page' : undefined} onClick={onProducts}>{t('Products')}</Button>}
        {onGames && <Button variant="plain" className="om-nav-item" aria-current={games ? 'page' : undefined} onClick={onGames}>{t('Games')}</Button>}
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
      {!nonMediaTab && <><span className="om-divider om-asset-toolbar-divider" aria-hidden="true" />
      <div className="om-asset-gallery-options">
        <Menu modal={false} aria-label={t('Source')} trigger={<Button variant="plain" className="om-nav-item" data-compact aria-label={t('Source')}>{sources.find(item => item.value === source)?.label}<RemixIcon name="arrow-down-s-line" size={14} /></Button>}>
          <MenuRadioGroup value={source} onValueChange={value => setSource(String(value))}>{sources.map(item => <MenuRadioItem key={item.value} value={item.value} closeOnClick>{item.label}</MenuRadioItem>)}</MenuRadioGroup>
        </Menu>
        <Menu modal={false} aria-label={t('Sort')} trigger={<Button variant="plain" className="om-nav-item" data-compact aria-label={t('Sort')}>{sorts.find(item => item.value === sort)?.label}<RemixIcon name="arrow-down-s-line" size={14} /></Button>}>
          <MenuRadioGroup value={sort} onValueChange={value => setSort(String(value))}>{sorts.map(item => <MenuRadioItem key={item.value} value={item.value} closeOnClick>{item.label}</MenuRadioItem>)}</MenuRadioGroup>
        </Menu>
      </div></>}
    </div>
    <div className="om-asset-gallery-tools">
      <label className="om-field om-asset-search"><RemixIcon name="search-line" size={16} /><input
        type="search"
        aria-label={searchPlaceholder}
        placeholder={searchPlaceholder}
        value={query}
        onChange={event => setQuery(event.currentTarget.value)}
        onBlur={event => setQuery(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            if (games || products) setQuery(event.currentTarget.value);
            else submitQuery(event.currentTarget.value);
          }
        }}
        maxLength={200}
      /></label>
      <Tooltip label={t('Trash')}><IconButton size="lg" variant={kind === 'trash' && !nonMediaTab ? 'secondary' : 'ghost'} aria-label={t('Trash')} aria-pressed={kind === 'trash' && !nonMediaTab} icon={<RemixIcon name="delete-bin-line" size={16} />} onClick={() => onKindChange('trash')} /></Tooltip>
    </div>
    {(query || (source !== 'all' && !nonMediaTab)) && <div className="om-asset-gallery-clear"><Button variant="plain" className="om-nav-item" onClick={() => { setQuery(''); setSource('all'); }}>{t('Clear filters')}</Button></div>}
  </div>;
}
