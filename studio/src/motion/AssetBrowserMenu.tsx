import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import type { ReactNode } from 'react';
import { assetSourceLabel, assetVersion, type AssetVersion, type LibraryAsset } from '../../../shared/asset-library';
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuRadioGroup, MenuRadioItem, MenuSeparator } from '../components/ui/Menu';
import { useI18n, type Translate } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { formatRelativeTime } from './StudioProjectsSection';
import { RiArrowGoBackLine, RiCheckLine, RiDeleteBinLine, RiDownload2Line, RiEditLine, RiFilter3Line, RiGamepadLine, RiMoreLine, RiSearchLine, RiSparklingLine } from 'open-design-ui/icons';

export function AssetSearchInput({
  query,
  setQuery,
  submitQuery,
}: {
  query: string;
  setQuery: (value: string) => void;
  submitQuery: (value: string) => void;
}) {
  const { t } = useI18n();
  return (
    <label className="om-field om-asset-search">
      <RiSearchLine size={16} />
      <input
        type="search"
        aria-label={t('Search assets')}
        placeholder={t('Search assets...')}
        value={query}
        onChange={event => setQuery(event.currentTarget.value)}
        onBlur={event => setQuery(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) submitQuery(event.currentTarget.value);
        }}
        maxLength={200}
      />
    </label>
  );
}

export function UploadPickerFilterBar<K extends string>({
  query,
  setQuery,
  submitQuery,
  sort,
  setSort,
  kind,
  kinds,
  setKind,
}: {
  query: string;
  setQuery: (value: string) => void;
  submitQuery: (value: string) => void;
  sort: string;
  setSort: (value: string) => void;
  kind: K;
  kinds: ReadonlyArray<{ id: K; label: string; icon: string }>;
  setKind: (kind: K) => void;
}) {
  const { t } = useI18n();
  const sorts = [
    { value: 'newest', label: 'Newest first', icon: 'time-line' },
    { value: 'oldest', label: 'Oldest first', icon: 'sort-desc' },
    { value: 'name', label: 'Name', icon: 'text' },
  ] as const;
  return (
    <div className="om-control-row om-upload-picker-filters">
      <AssetSearchInput query={query} setQuery={setQuery} submitQuery={submitQuery} />
      <Menu
        modal={false}
        align="end"
        aria-label={t('Filter')}
        className="om-filter-menu om-upload-picker-menu"
        trigger={<Button size="sm" variant="secondary" icon={<RiFilter3Line size={16} />}>{t('Filter')}</Button>}
      >
        <MenuGroup>
          <MenuGroupLabel>{t('Sort')}</MenuGroupLabel>
          <MenuRadioGroup value={sort} onValueChange={value => setSort(String(value))}>
            {sorts.map(item => (
              <MenuRadioItem value={item.value} key={item.value} closeOnClick>
                <span><RemixIcon name={item.icon} size={15} />{t(item.label)}</span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
        <MenuGroup>
          <MenuGroupLabel>{t('Media type')}</MenuGroupLabel>
          <MenuRadioGroup
            value={kind}
            onValueChange={value => {
              const matched = kinds.find(item => item.id === value);
              if (matched) setKind(matched.id);
            }}
          >
            {kinds.map(item => (
              <MenuRadioItem value={item.id} key={item.id} closeOnClick>
                <span><RemixIcon name={item.icon} size={15} />{t(item.label)}</span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
      </Menu>
    </div>
  );
}

export type AssetCardActions = {
  onDownload?: (asset: LibraryAsset) => void;
  onRename?: (asset: LibraryAsset) => void;
  onReuse?: (asset: LibraryAsset) => void;
  onTrash?: (asset: LibraryAsset) => void;
  onRestore?: (asset: LibraryAsset) => void;
  onDeletePermanently?: (asset: LibraryAsset) => void;
};

export function hasVisibleAssetCardActions(
  cardActions: AssetCardActions | undefined,
  isTrashed: boolean,
): boolean {
  if (!cardActions) return false;
  if (isTrashed) {
    return Boolean(cardActions.onRestore || cardActions.onDeletePermanently);
  }
  return Boolean(cardActions.onDownload || cardActions.onRename || cardActions.onReuse || cardActions.onTrash);
}

export function modalityTypeTag(modality: LibraryAsset['modality'], t: Translate): string {
  if (modality === 'image') return `# ${t('Image')}`;
  if (modality === 'video') return `# ${t('Video')}`;
  if (modality === 'audio') return `# ${t('Audio')}`;
  return '# 3D';
}

export function AssetTileSource({
  asset,
  version,
  position,
}: {
  asset: LibraryAsset;
  version: AssetVersion | undefined;
  position: number;
}) {
  const { t } = useI18n();
  const rel = formatRelativeTime(version?.createdAt ?? asset.updatedAt ?? asset.createdAt, t);
  if (version?.source === 'game' && version.game) {
    return (
      <span className="om-muted om-asset-tile-game" title={version.game.title}>
        <RiGamepadLine size={12} />
        <span>{version.game.title}</span>
        <span>{rel ? ` · ${rel}` : ` · V${position}`}</span>
      </span>
    );
  }
  const srcLabel = version?.source === 'render'
    ? t('Rendered export')
    : t(assetSourceLabel(version?.source ?? 'generated', version?.mimeType));
  return <span className="om-muted">{rel ? `${srcLabel} · ${rel}` : `${srcLabel} · V${position}`}</span>;
}

export function AssetCardActionMenu({
  asset,
  isTrashed,
  cardActions,
  triggerClassName,
}: {
  asset: LibraryAsset;
  isTrashed: boolean;
  cardActions: AssetCardActions;
  triggerClassName: string;
}) {
  const { t } = useI18n();
  if (!hasVisibleAssetCardActions(cardActions, isTrashed)) return null;
  return (
    <Menu
      modal={false}
      side="bottom"
      align="end"
      aria-label={t('More actions')}
      className="om-selection-panel om-menu-panel"
      trigger={
        <IconButton
          size="sm"
          variant="plain"
          type="button"
          className={triggerClassName}
          aria-label={t('More actions')}
          icon={<RiMoreLine size={15} />}
          onClick={event => event.stopPropagation()}
        />
      }
    >
      {!isTrashed ? (
        <>
          {cardActions.onDownload && (
            <MenuItem onClick={() => cardActions.onDownload!(asset)}>
              <span className="om-menu-label"><RiDownload2Line size={15} />{t('Download')}</span>
            </MenuItem>
          )}
          {cardActions.onRename && (
            <MenuItem onClick={() => cardActions.onRename!(asset)}>
              <span className="om-menu-label"><RiEditLine size={15} />{t('Rename')}</span>
            </MenuItem>
          )}
          {cardActions.onReuse && (
            <MenuItem onClick={() => cardActions.onReuse!(asset)}>
              <span className="om-menu-label"><RiSparklingLine size={15} />{t('Create from asset')}</span>
            </MenuItem>
          )}
          {cardActions.onTrash && (
            <>
              <MenuSeparator />
              <MenuItem className="om-menu-danger" onClick={() => cardActions.onTrash!(asset)}>
                <span className="om-menu-label"><RiDeleteBinLine size={15} />{t('Move to trash')}</span>
              </MenuItem>
            </>
          )}
        </>
      ) : (
        <>
          {cardActions.onRestore && (
            <MenuItem onClick={() => cardActions.onRestore!(asset)}>
              <span className="om-menu-label"><RiArrowGoBackLine size={15} />{t('Restore')}</span>
            </MenuItem>
          )}
          {cardActions.onDeletePermanently && (
            <>
              <MenuSeparator />
              <MenuItem className="om-menu-danger" onClick={() => cardActions.onDeletePermanently!(asset)}>
                <span className="om-menu-label"><RiDeleteBinLine size={15} />{t('Delete permanently')}</span>
              </MenuItem>
            </>
          )}
        </>
      )}
    </Menu>
  );
}

export function AssetListView({
  assetList,
  leadingTiles,
  kind,
  selectable,
  selectedId,
  selectedIds,
  cardActions,
  onOpen,
  onToggleSelect,
  renderPreview,
  renderTitle,
}: {
  assetList: LibraryAsset[];
  leadingTiles?: ReactNode;
  kind: string;
  selectable: boolean;
  selectedId?: string;
  selectedIds?: ReadonlySet<string>;
  cardActions?: AssetCardActions;
  onOpen: (asset: LibraryAsset) => void;
  onToggleSelect?: (asset: LibraryAsset) => void;
  renderPreview: (asset: LibraryAsset) => ReactNode;
  renderTitle: (name: string) => ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className="om-asset-list" role="list" aria-label={t('Asset library')}>
      {leadingTiles}
      {assetList.map(asset => {
        const current = assetVersion(asset);
        const isSelected = selectedId === asset.id || Boolean(selectedIds?.has(asset.id));
        const isTrashed = Boolean(asset.trashedAt) || kind === 'trash';
        const showCardMenu = !selectable && hasVisibleAssetCardActions(cardActions, isTrashed);
        return (
          <div key={asset.id} className="om-asset-list-row om-card" role="listitem" data-selected={selectable && isSelected ? 'true' : undefined}>
            <Button
              variant="plain"
              className="om-nav-item om-asset-list-open"
              onClick={() => (selectable && onToggleSelect ? onToggleSelect(asset) : onOpen(asset))}
              aria-label={asset.name}
              aria-pressed={selectedIds ? selectedIds.has(asset.id) : undefined}
            >
              {selectable && (
                <span className="om-asset-list-check" data-checked={isSelected || undefined} aria-hidden="true">
                  {isSelected && <RiCheckLine size={13} />}
                </span>
              )}
              <span className="om-asset-list-thumb om-media-surface">{renderPreview(asset)}</span>
              <span className="om-asset-list-main">
                {renderTitle(asset.name)}
                <AssetTileSource asset={asset} version={current} position={asset.versions.findIndex(v => v.id === asset.currentVersionId) + 1} />
              </span>
              <span className="om-asset-type-pill">{modalityTypeTag(asset.modality, t)}</span>
            </Button>
            {showCardMenu && cardActions && (
              <AssetCardActionMenu
                asset={asset}
                isTrashed={isTrashed}
                cardActions={cardActions}
                triggerClassName="om-asset-list-menu-btn"
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
