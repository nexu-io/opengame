import { apiPath } from '../../../../shared/public-base';
import { Button } from 'open-design-ui/button';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { OPENTV_API_PREFIX, OPENTV_WORKSPACE_HEADER } from '../../../../packages/opentv-contracts';
import { rankSearchResults } from '../../../../shared/fuzzy-search';
import { readValidTvWorkspaceId } from '../../../../shared/tv-studio-host';
import { useI18n, type Translate } from '../../i18n/I18n';
import { isKnownCloudGuest } from '../../utils/cloudRuntime';
import { initializeWorkspaceHistory, workspaceHistoryIndex, writeWorkspaceHistory } from '../../utils/workspaceHistory';
import { browserRequest } from '../diagnosticRequests';
import {
  formatRelativeTime,
  ProjectSkeletonGrid,
  useWorkspaceScopeVersion,
  type AssetLibraryViewMode,
  type AssetVisibilityFilter,
  type StudioProjectCardActions,
  type StudioProjectSelection,
} from '../StudioProjectsSection';
import {
  ProjectCardCaption,
  ProjectCardMoreMenu,
  ProjectCoverVisibilityBadge,
  ProjectCreatorMeta,
  type ProjectOwnerFallback,
} from '../ProjectCardPrimitives';
import { getPrivateSwrIdentity, subscribePrivateCacheInvalidation } from '../swrCache';
import '../assets.css';
import '../studioProjects.css';
import { RiArrowRightSLine, RiCheckLine, RiGroupLine, RiLockLine, RiMovieLine } from 'open-design-ui/icons';

export interface TvProjectCard {
  id: string;
  title: string;
  visibility?: 'private' | 'team';
  ownerName?: string | null;
  ownerAvatarUrl?: string | null;
  isOwner?: boolean;
  createdAt?: string;
  updatedAt?: string;
  activeCanvasId?: string | null;
  aspectRatio?: string | null;
  kind?: string | null;
}

export interface TvMediaAssetCard {
  assetId: string;
  projectId: string;
  projectName?: string;
  name: string;
  kind: 'image' | 'video' | 'audio' | 'script' | 'model3d' | 'other';
  url?: string;
  previewUrl?: string;
  prompt?: string;
  canvasId?: string;
  createdAt?: string;
}

export interface MyTvWorkspace {
  projects: TvProjectCard[] | null;
  assets: TvMediaAssetCard[] | null;
  error: boolean;
  retry: () => void;
}

function openTvStudioHome() {
  const target = new URL('/studios/tv', location.href);
  initializeWorkspaceHistory();
  const index = workspaceHistoryIndex();
  writeWorkspaceHistory(target, false, { page: index === null ? null : { href: location.href, index }, settings: null });
}

function openTvProject(projectId: string, canvasId?: string | null) {
  const cleanProject = encodeURIComponent(projectId);
  const path = canvasId
    ? `/studios/tv/projects/${cleanProject}/canvas/${encodeURIComponent(canvasId)}`
    : `/studios/tv/projects/${cleanProject}/canvas`;
  const target = new URL(path, location.href);
  initializeWorkspaceHistory();
  const index = workspaceHistoryIndex();
  writeWorkspaceHistory(target, false, { page: index === null ? null : { href: location.href, index }, settings: null });
}

function tvKindLabel(kind: string | null | undefined, t: Translate): string {
  switch (kind) {
    case 'short-drama':
      return t('Short Drama');
    case 'comic-drama':
      return t('Motion Comic');
    case 'commercial':
      return t('Commercial');
    case 'music-video':
      return t('Music Video');
    case 'video':
      return t('Short Drama Video');
    default:
      return t('Short Drama');
  }
}

function parseTimestamp(value: string | undefined): number {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

function normalizeTvProjects(raw: unknown): TvProjectCard[] {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { projects?: unknown }).projects)
    ? (raw as { projects: unknown[] }).projects
    : [];
  const projects: TvProjectCard[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!id) continue;
    const title = (typeof rec.title === 'string' && rec.title.trim())
      || (typeof rec.name === 'string' && rec.name.trim())
      || id;
    projects.push({
      id,
      title,
      visibility: rec.visibility === 'private' ? 'private' : rec.visibility === 'team' ? 'team' : undefined,
      ownerName: typeof rec.ownerName === 'string' ? rec.ownerName : null,
      ownerAvatarUrl: typeof rec.ownerAvatarUrl === 'string' ? rec.ownerAvatarUrl : null,
      isOwner: typeof rec.isOwner === 'boolean' ? rec.isOwner : undefined,
      createdAt: typeof rec.createdAt === 'string' ? rec.createdAt : undefined,
      updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : undefined,
      activeCanvasId: typeof rec.activeCanvasId === 'string' ? rec.activeCanvasId : null,
      aspectRatio: typeof rec.aspectRatio === 'string' ? rec.aspectRatio : null,
      kind: typeof rec.kind === 'string' ? rec.kind : null,
    });
  }
  return projects;
}

function normalizeTvAssets(raw: unknown): TvMediaAssetCard[] {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { assets?: unknown }).assets)
    ? (raw as { assets: unknown[] }).assets
    : [];
  const assets: TvMediaAssetCard[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const assetId = typeof rec.assetId === 'string' ? rec.assetId.trim() : '';
    const projectId = typeof rec.projectId === 'string' ? rec.projectId.trim() : '';
    if (!assetId || !projectId) continue;
    const rawKind = typeof rec.kind === 'string' ? rec.kind : 'other';
    const kind: TvMediaAssetCard['kind'] =
      rawKind === 'image' || rawKind === 'video' || rawKind === 'audio' || rawKind === 'script' || rawKind === 'model3d'
        ? rawKind
        : 'other';
    const name = (typeof rec.name === 'string' && rec.name.trim())
      || (typeof rec.relativePath === 'string' && rec.relativePath.split('/').pop()?.trim())
      || assetId;
    if (/^(orig-shot-|orig-clip-|orig-audio-|remake-image-|remake-video-|remake-audio-|role-)/i.test(name)) {
      continue;
    }
    assets.push({
      assetId,
      projectId,
      projectName: typeof rec.projectName === 'string' ? rec.projectName : undefined,
      name,
      kind,
      url: typeof rec.url === 'string' ? rec.url : undefined,
      previewUrl: typeof rec.previewUrl === 'string' ? rec.previewUrl : undefined,
      prompt: typeof rec.prompt === 'string' ? rec.prompt : undefined,
      canvasId: typeof rec.canvasId === 'string' ? rec.canvasId : undefined,
      createdAt: typeof rec.createdAt === 'string' ? rec.createdAt : undefined,
    });
  }
  return assets;
}

/**
 * Loads TV Studio projects and media assets for the active workspace so host `/assets`
 * can render both the `TV` filter tab and the `All` shelf row cleanly (OPEND-8412).
 */
export function useMyTvWorkspace(
  active: boolean,
  workspaceKey = '',
  externalWorkspaceId?: string | null,
): MyTvWorkspace {
  const scopeVersion = useWorkspaceScopeVersion(workspaceKey);
  const [state, setState] = useState<{
    scopeVersion: number;
    projects: TvProjectCard[] | null;
    assets: TvMediaAssetCard[] | null;
    error: boolean;
  }>({
    scopeVersion,
    projects: null,
    assets: null,
    error: false,
  });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => subscribePrivateCacheInvalidation(() => {
    setState(current => ({ scopeVersion: current.scopeVersion, projects: null, assets: null, error: false }));
    if (getPrivateSwrIdentity()) setAttempt(v => v + 1);
  }), []);

  useEffect(() => {
    setState(current => (
      current.scopeVersion === scopeVersion
        ? current
        : { scopeVersion, projects: null, assets: null, error: false }
    ));
  }, [scopeVersion]);

  const validWs = readValidTvWorkspaceId(externalWorkspaceId);

  useEffect(() => {
    if (!active) return;
    if (isKnownCloudGuest()) {
      setState({ scopeVersion, projects: [], assets: [], error: false });
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (validWs) headers[OPENTV_WORKSPACE_HEADER] = validWs;

    const load = async () => {
      try {
        const [projRes, assetRes] = await Promise.all([
          browserRequest(apiPath(`${OPENTV_API_PREFIX}/projects`), { credentials: 'include', headers, signal: controller.signal }),
          browserRequest(apiPath(`${OPENTV_API_PREFIX}/assets`), { credentials: 'include', headers, signal: controller.signal }),
        ]);
        if (cancelled) return;
        if (projRes.status === 401 || projRes.status === 403 || projRes.status === 404) {
          setState({ scopeVersion, projects: [], assets: [], error: false });
          return;
        }
        if (!projRes.ok) {
          throw Object.assign(new Error(`TV projects request failed (${projRes.status})`), { status: projRes.status });
        }
        const projJson = await projRes.json().catch(() => ({ projects: [] }));
        const assetJson = assetRes.ok ? await assetRes.json().catch(() => ({ assets: [] })) : { assets: [] };
        if (cancelled) return;
        setState({
          scopeVersion,
          projects: normalizeTvProjects(projJson),
          assets: normalizeTvAssets(assetJson),
          error: false,
        });
      } catch (err) {
        if (cancelled || (err instanceof DOMException && err.name === 'AbortError')) return;
        const status = err && typeof err === 'object' && 'status' in err ? (err as { status?: number }).status : undefined;
        if (status === undefined) {
          // Local/test environments without mounted /api/opentv should degrade silently to empty.
          setState({ scopeVersion, projects: [], assets: [], error: false });
          return;
        }
        setState(current => ({
          scopeVersion,
          projects: current.scopeVersion === scopeVersion ? current.projects : null,
          assets: current.scopeVersion === scopeVersion ? current.assets : null,
          error: true,
        }));
      }
    };

    void load();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [active, attempt, scopeVersion, validWs]);

  const currentScopeMatch = state.scopeVersion === scopeVersion;
  return {
    projects: currentScopeMatch ? state.projects : null,
    assets: currentScopeMatch ? state.assets : null,
    error: currentScopeMatch ? state.error : false,
    retry: useCallback(() => {
      setState(current => ({ ...current, error: false }));
      setAttempt(v => v + 1);
    }, []),
  };
}

function buildProjectCoverMap(assets: readonly TvMediaAssetCard[] | null): Map<string, TvMediaAssetCard> {
  const covers = new Map<string, TvMediaAssetCard>();
  if (!assets) return covers;
  for (const asset of assets) {
    if ((asset.kind !== 'image' && asset.kind !== 'video') || !(asset.previewUrl || asset.url)) continue;
    const existing = covers.get(asset.projectId);
    // Prefer image cover over video cover when available.
    if (!existing || (existing.kind !== 'image' && asset.kind === 'image')) {
      covers.set(asset.projectId, asset);
    }
  }
  return covers;
}

function TvProjectTile({
  project,
  cover,
  isTeamWorkspace,
  readOnly = false,
  currentUser,
  actions,
  selection,
  t,
}: {
  project: TvProjectCard;
  cover?: TvMediaAssetCard;
  isTeamWorkspace: boolean;
  readOnly?: boolean;
  currentUser?: ProjectOwnerFallback | null;
  actions?: StudioProjectCardActions<TvProjectCard>;
  selection?: StudioProjectSelection;
  t: Translate;
}) {
  const timeLabel = formatRelativeTime(project.updatedAt ?? project.createdAt, t);
  const typeLabel = tvKindLabel(project.kind, t);
  const coverSrc = cover?.previewUrl || cover?.url;
  const canManage = !readOnly && (isTeamWorkspace ? project.isOwner !== false : true);
  const selecting = Boolean(selection?.active);
  const canSelect = selecting && canManage;
  const isSelected = canSelect && Boolean(selection?.isSelected(project.id));

  return (
    <div
      className="om-asset-tile om-card"
      data-project-card=""
      data-selectable={selecting ? 'true' : undefined}
      data-selected={isSelected ? 'true' : undefined}
      data-select-disabled={selecting && !canManage ? 'true' : undefined}
    >
      <Button
        variant="plain"
        className="om-nav-item om-asset-open"
        disabled={selecting && !canManage}
        aria-pressed={canSelect ? isSelected : undefined}
        onClick={() => {
          if (selecting) {
            if (canSelect) selection?.onToggle(project.id);
            return;
          }
          openTvProject(project.id);
        }}
      >
        <span className="om-asset-preview om-media-surface" data-kind="tv">
          {coverSrc && cover?.kind === 'image' ? (
            <img src={coverSrc} alt="" className="om-asset-tv-thumb" loading="lazy" decoding="async" />
          ) : coverSrc && cover?.kind === 'video' ? (
            <video src={coverSrc} className="om-asset-tv-thumb" muted playsInline preload="metadata" />
          ) : (
            <RiMovieLine size={30} />
          )}
          <ProjectCoverVisibilityBadge visibility={project.visibility} isTeamWorkspace={isTeamWorkspace} />
        </span>
        {canSelect && (
          <span className="om-asset-select-check" data-checked={isSelected || undefined} aria-hidden="true">
            {isSelected && <RiCheckLine size={13} />}
          </span>
        )}
        <ProjectCardCaption
          title={project.title}
          ownerName={project.ownerName}
          ownerAvatarUrl={project.ownerAvatarUrl}
          isOwner={project.isOwner}
          currentUser={currentUser}
          fallbackLabel={t('Short Drama Studio')}
          timeLabel={timeLabel}
          typePill={`# ${typeLabel}`}
        />
      </Button>
      {!selecting && canManage && actions && (
        <ProjectCardMoreMenu
          visibility={project.visibility}
          isTeamWorkspace={isTeamWorkspace}
          canToggleVisibility={Boolean(actions.onToggleVisibility)}
          canRename={Boolean(actions.onRename)}
          canDelete={Boolean(actions.onDelete)}
          callbacks={{
            onToggleVisibility: actions.onToggleVisibility
              ? next => actions.onToggleVisibility!(project, next)
              : undefined,
            onRename: actions.onRename ? () => actions.onRename!(project) : undefined,
            onDelete: actions.onDelete ? () => actions.onDelete!(project) : undefined,
            deleteKind: 'delete',
            busy: actions.busyId === project.id,
          }}
        />
      )}
    </div>
  );
}

/** Shelf row inside the host `/assets` "All" tab showing recent TV Studio projects. */
export function TvProjectsRow({
  data,
  isTeamWorkspace = false,
  readOnly = false,
  currentUser,
  actions,
  selection,
  onViewAll,
}: {
  data: MyTvWorkspace;
  isTeamWorkspace?: boolean;
  readOnly?: boolean;
  currentUser?: ProjectOwnerFallback | null;
  actions?: StudioProjectCardActions<TvProjectCard>;
  selection?: StudioProjectSelection;
  onViewAll: () => void;
}) {
  const { t } = useI18n();
  const covers = useMemo(() => buildProjectCoverMap(data.assets), [data.assets]);
  const items = useMemo(
    () => [...(data.projects ?? [])]
      .sort((a, b) => parseTimestamp(b.updatedAt ?? b.createdAt) - parseTimestamp(a.updatedAt ?? a.createdAt))
      .slice(0, 5),
    [data.projects],
  );
  if (!items.length) return null;
  const heading = t('Short Drama projects');
  return (
    <section className="om-asset-games" aria-label={heading}>
      <header className="om-asset-games-heading">
        <h2 className="om-subtitle">{heading}</h2>
        <Button variant="plain" className="om-nav-item" data-compact onClick={onViewAll}>
          {t('View all')}
          <RiArrowRightSLine size={14} />
        </Button>
      </header>
      <div className="om-asset-grid">
        {items.map(project => (
          <TvProjectTile
            key={project.id}
            project={project}
            cover={covers.get(project.id)}
            isTeamWorkspace={isTeamWorkspace}
            readOnly={readOnly}
            currentUser={currentUser}
            actions={actions}
            selection={selection}
            t={t}
          />
        ))}
      </div>
    </section>
  );
}

/** Dedicated `TV` category view on host `/assets`: flat project grid/list matching Design, Motion, and Game tabs. */
export function TvAssetsGrid({
  data,
  query,
  visibilityFilter = 'all',
  isTeamWorkspace = false,
  readOnly = false,
  currentUser,
  actions,
  sort,
  viewMode,
}: {
  data: MyTvWorkspace;
  query: string;
  visibilityFilter?: AssetVisibilityFilter;
  isTeamWorkspace?: boolean;
  readOnly?: boolean;
  currentUser?: ProjectOwnerFallback | null;
  actions?: StudioProjectCardActions<TvProjectCard>;
  sort: string;
  viewMode: AssetLibraryViewMode;
}) {
  const { t } = useI18n();
  const covers = useMemo(() => buildProjectCoverMap(data.assets), [data.assets]);

  const shownProjects = useMemo(() => {
    const base = (data.projects ?? []).filter(project => {
      if (visibilityFilter === 'all') return true;
      if (visibilityFilter === 'team') return project.visibility === 'team';
      return project.visibility !== 'team';
    });
    const filtered = query.trim()
      ? rankSearchResults(base, query, project => ({
          id: project.id,
          title: project.title,
          subtitle: tvKindLabel(project.kind, t),
          tags: [project.kind ?? 'tv'],
        })).map(entry => entry.item)
      : base;
    return [...filtered].sort((a, b) => {
      if (sort === 'name') return a.title.localeCompare(b.title);
      if (sort === 'oldest') return parseTimestamp(a.createdAt) - parseTimestamp(b.createdAt);
      return parseTimestamp(b.updatedAt ?? b.createdAt) - parseTimestamp(a.updatedAt ?? a.createdAt);
    });
  }, [data.projects, visibilityFilter, query, sort, t]);

  if (data.error && !data.projects) {
    return (
      <div className="om-asset-empty">
        <p>{t('Could not load Short Drama projects')}</p>
        <Button size="sm" variant="secondary" onClick={data.retry}>{t('Retry')}</Button>
      </div>
    );
  }
  if (!data.projects) return <ProjectSkeletonGrid previewKind="tv" />;

  if (shownProjects.length === 0) {
    return (
      <div className="om-empty om-asset-empty">
        <RiMovieLine size={36} />
        <h2 className="om-subtitle">
          {query.trim() || visibilityFilter !== 'all'
            ? t('No matching Short Drama projects')
            : t('No Short Drama projects yet')}
        </h2>
        {!query.trim() && visibilityFilter === 'all' && (
          <Button size="sm" variant="primary" onClick={openTvStudioHome}>
            {t('Create in Short Drama Studio')}
          </Button>
        )}
      </div>
    );
  }

  const projectsHeading = t('Short Drama projects');

  if (viewMode === 'list') {
    return (
      <div className="om-asset-list" role="list" aria-label={projectsHeading}>
        {shownProjects.map(project => {
          const timeLabel = formatRelativeTime(project.updatedAt ?? project.createdAt, t);
          const typeLabel = tvKindLabel(project.kind, t);
          const isTeamItem = project.visibility === 'team';
          const canManage = !readOnly && (isTeamWorkspace ? project.isOwner !== false : true);
          return (
            <div key={project.id} className="om-asset-list-row om-card" role="listitem">
              <Button variant="plain" className="om-nav-item om-asset-list-open" onClick={() => openTvProject(project.id)}>
                <span className="om-asset-list-thumb om-media-surface">
                  <RiMovieLine size={18} />
                </span>
                <span className="om-asset-list-main">
                  <strong title={project.title}>{project.title}</strong>
                  <ProjectCreatorMeta
                    ownerName={project.ownerName}
                    ownerAvatarUrl={project.ownerAvatarUrl}
                    isOwner={project.isOwner}
                    currentUser={currentUser}
                    fallbackLabel={t('Short Drama Studio')}
                    timeLabel={timeLabel}
                  />
                </span>
                {isTeamWorkspace && (
                  <span className="om-asset-visibility-pill">
                    {isTeamItem ? <RiGroupLine size={12} /> : <RiLockLine size={12} />}
                    {isTeamItem ? t('Team') : t('Private')}
                  </span>
                )}
                <span className="om-asset-type-pill">{`# ${typeLabel}`}</span>
              </Button>
              {canManage && actions && (
                <ProjectCardMoreMenu
                  visibility={project.visibility}
                  isTeamWorkspace={isTeamWorkspace}
                  canToggleVisibility={Boolean(actions.onToggleVisibility)}
                  canRename={Boolean(actions.onRename)}
                  canDelete={Boolean(actions.onDelete)}
                  variant="list"
                  callbacks={{
                    onToggleVisibility: actions.onToggleVisibility
                      ? next => actions.onToggleVisibility!(project, next)
                      : undefined,
                    onRename: actions.onRename ? () => actions.onRename!(project) : undefined,
                    onDelete: actions.onDelete ? () => actions.onDelete!(project) : undefined,
                    deleteKind: 'delete',
                    busy: actions.busyId === project.id,
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="om-asset-grid" aria-label={projectsHeading}>
      {shownProjects.map(project => (
        <TvProjectTile
          key={project.id}
          project={project}
          cover={covers.get(project.id)}
          isTeamWorkspace={isTeamWorkspace}
          readOnly={readOnly}
          currentUser={currentUser}
          actions={actions}
          t={t}
        />
      ))}
    </div>
  );
}
