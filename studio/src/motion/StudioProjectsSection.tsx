import { Button } from 'open-design-ui/button';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { designPreviewHref, type DesignProject } from '../../../shared/design-project';
import { rankSearchResults } from '../../../shared/fuzzy-search';
import { designClient } from '../design/designClient';
import { ScaledPreviewThumb } from '../design/ScaledPreviewThumb';
import { useI18n, type Translate } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { Skeleton } from '../components/ui/Skeleton';
import { isKnownCloudGuest, useCloudDisklessMode } from '../utils/cloudRuntime';
import { initializeWorkspaceHistory, workspaceHistoryIndex, writeWorkspaceHistory } from '../utils/workspaceHistory';
import { workspacePageHref } from './workspacePageRouting';
import { projectHref } from './workspaceRouting';
import { getPrivateSwrIdentity, subscribePrivateCacheInvalidation } from './swrCache';
import { motionApi, type ProjectCatalog, type SavedProject } from './useWorkspace';
import './assets.css';
import './studioProjects.css';

export type AssetLibraryViewMode = 'grid' | 'list';
export type AssetVisibilityFilter = 'all' | 'private' | 'team';

export type AssetTypeFilter =
  | 'all'
  | 'prototype'
  | 'deck'
  | 'document'
  | 'website'
  | 'artifact'
  | 'webgl'
  | 'design-system'
  | 'motion'
  | 'game'
  | 'image'
  | 'video'
  | 'audio';

export const DESIGN_SCENARIO_FILTERS: ReadonlyArray<{
  value: Exclude<AssetTypeFilter, 'all' | 'motion' | 'game' | 'image' | 'video' | 'audio'>;
  scenario: string;
  labelKey: string;
}> = [
  { value: 'prototype', scenario: 'prototype', labelKey: 'Prototype' },
  { value: 'deck', scenario: 'deck', labelKey: 'Slide deck' },
  { value: 'document', scenario: 'document', labelKey: 'Document' },
  { value: 'website', scenario: 'web-clone', labelKey: 'Website clone' },
  { value: 'artifact', scenario: 'live-artifact', labelKey: 'Live artifact' },
  { value: 'webgl', scenario: 'webgl', labelKey: 'WebGL' },
  { value: 'design-system', scenario: 'design-system', labelKey: 'Design system' },
];

function designScenarioLabel(scenario: string | undefined, t: Translate): string {
  const match = DESIGN_SCENARIO_FILTERS.find(item => item.scenario === scenario || item.value === scenario);
  if (match) return t(match.labelKey);
  if (scenario === 'mobile') return t('Mobile App');
  if (scenario === 'image') return t('Image design');
  if (scenario === 'dashboard') return t('Dashboard');
  return t('Design', undefined, 'asset library');
}

export function formatRelativeTime(timestamp: number | string | undefined, t: Translate): string {
  if (timestamp == null) return '';
  const ms = typeof timestamp === 'number' ? timestamp : Date.parse(timestamp);
  // Ignore non-wall-clock / sentinel timestamps before 2000-01-01.
  if (!Number.isFinite(ms) || ms < 946684800000) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return t('Just now');
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t('{count}m ago', { count: diffMin });
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return t('{count}h ago', { count: diffHour });
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return t('{count}d ago', { count: diffDay });
  const diffMonth = Math.floor(diffDay / 30);
  if (diffMonth < 12) return t('{count}mo ago', { count: diffMonth });
  const diffYear = Math.floor(diffDay / 365);
  return t('{count}y ago', { count: diffYear });
}

function openDesignProject(id: string) {
  const target = new URL(workspacePageHref(location.href, { designScene: 'projects', designProject: id, assets: false }), location.href);
  initializeWorkspaceHistory();
  const index = workspaceHistoryIndex();
  writeWorkspaceHistory(target, false, { page: index === null ? null : { href: location.href, index }, settings: null });
}

function navigateToMotionProject(id: string) {
  const target = new URL(projectHref(id), location.href);
  initializeWorkspaceHistory();
  const index = workspaceHistoryIndex();
  writeWorkspaceHistory(target, false, { page: index === null ? null : { href: location.href, index }, settings: null });
}

export type MyDesignProjects = { projects: DesignProject[] | null; error: boolean; retry: () => void };

function openDesignStudioHome() {
  const target = new URL('/design', location.href);
  initializeWorkspaceHistory();
  const index = workspaceHistoryIndex();
  writeWorkspaceHistory(target, false, { page: index === null ? null : { href: location.href, index }, settings: null });
}

function navigateToMotionStudioHome() {
  const target = new URL('/studios/motion', location.href);
  initializeWorkspaceHistory();
  const index = workspaceHistoryIndex();
  writeWorkspaceHistory(target, false, { page: index === null ? null : { href: location.href, index }, settings: null });
}

export function useWorkspaceScopeVersion(workspaceKey: string): number {
  const [scope, setScope] = useState(() => ({
    key: workspaceKey,
    hydrated: workspaceKey !== '',
    version: 0,
  }));
  let activeVersion = scope.version;
  if (scope.key !== workspaceKey) {
    const isInitialHydration = !scope.hydrated && scope.key === '' && workspaceKey !== '';
    const nextVersion = isInitialHydration ? scope.version : scope.version + 1;
    activeVersion = nextVersion;
    setScope({
      key: workspaceKey,
      hydrated: scope.hydrated || workspaceKey !== '',
      version: nextVersion,
    });
  }
  return activeVersion;
}

function useCloudProjectList<T>(
  active: boolean,
  load: () => Promise<T[]>,
  workspaceKey = '',
): { projects: T[] | null; error: boolean; retry: () => void } {
  const scopeVersion = useWorkspaceScopeVersion(workspaceKey);
  const [state, setState] = useState<{ scopeVersion: number; projects: T[] | null; error: boolean }>({
    scopeVersion,
    projects: null,
    error: false,
  });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => subscribePrivateCacheInvalidation(() => {
    setState(current => ({ scopeVersion: current.scopeVersion, projects: null, error: false }));
    // Mirror useWorkspace.ts: a scope clear can be triggered by a 401 on this very read.
    // Only re-arm the fetch when an authenticated private scope still exists; otherwise a
    // denied non-diskless read would loop forever on 401.
    if (getPrivateSwrIdentity()) setAttempt(v => v + 1);
  }), []);
  useEffect(() => {
    setState(current => (
      current.scopeVersion === scopeVersion
        ? current
        : { scopeVersion, projects: null, error: false }
    ));
  }, [scopeVersion]);
  useEffect(() => {
    if (!active) return;
    if (isKnownCloudGuest()) {
      setState({ scopeVersion, projects: [], error: false });
      return;
    }
    let cancelled = false;
    void load()
      .then(list => {
        if (cancelled) return;
        setState({ scopeVersion, projects: list, error: false });
      })
      .catch(err => {
        if (cancelled) return;
        const status = err && typeof err === 'object' && 'status' in err ? (err as { status?: number }).status : undefined;
        if (status === 401) {
          setState({ scopeVersion, projects: [], error: false });
          return;
        }
        setState(current => ({
          scopeVersion,
          projects: current.scopeVersion === scopeVersion ? current.projects : null,
          error: true,
        }));
      });
    return () => { cancelled = true; };
  }, [active, attempt, load, scopeVersion]);
  const currentScopeMatch = state.scopeVersion === scopeVersion;
  return {
    projects: currentScopeMatch ? state.projects : null,
    error: currentScopeMatch ? state.error : false,
    retry: useCallback(() => {
      setState(current => ({ ...current, error: false }));
      setAttempt(v => v + 1);
    }, []),
  };
}

const loadMyDesignProjects = () =>
  designClient.listProjects().then(res => (Array.isArray(res.projects) ? res.projects : []));

export function useMyDesignProjects(active: boolean, workspaceKey = ''): MyDesignProjects {
  return useCloudProjectList(active, loadMyDesignProjects, workspaceKey);
}

export type MyMotionProjects = { projects: SavedProject[] | null; error: boolean; retry: () => void };

const loadMyMotionProjects = () =>
  motionApi<ProjectCatalog>('/projects', { suppressAuthRecovery: true })
    .then(data => (Array.isArray(data?.projects) ? data.projects : []).filter(item => !item.trashedAt));

export function useMyMotionProjects(active: boolean, workspaceKey = ''): MyMotionProjects {
  return useCloudProjectList(active, loadMyMotionProjects, workspaceKey);
}

export function ProjectSkeletonGrid({ previewKind }: { previewKind?: string } = {}) {
  return (
    <div className="om-asset-grid" aria-busy="true">
      {Array.from({ length: 6 }, (_, idx) => (
        <div key={idx} className="om-asset-tile om-card om-asset-skeleton-tile" aria-hidden="true">
          <div className="om-asset-open">
            <span className="om-asset-preview om-media-surface" data-kind={previewKind}>
              <Skeleton className="om-asset-poster-skeleton" />
            </span>
            <span className="om-asset-tile-caption">
              <Skeleton className="om-asset-skeleton-line" style={{ width: '72%' }} />
              <Skeleton className="om-asset-skeleton-subline" style={{ width: '48%' }} />
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

export function DesignProjectsGrid({
  data,
  query,
  scenarioFilter,
  visibilityFilter = 'all',
  isTeamWorkspace = false,
  sort,
  viewMode,
  active = true,
}: {
  data: MyDesignProjects;
  query: string;
  scenarioFilter: string | null;
  visibilityFilter?: AssetVisibilityFilter;
  isTeamWorkspace?: boolean;
  sort: string;
  viewMode: AssetLibraryViewMode;
  active?: boolean;
}) {
  const { t } = useI18n();
  const shown = useMemo(() => {
    const base = (data.projects ?? []).filter(project => {
      const scenarioOk = !scenarioFilter
        || project.scenario === scenarioFilter
        || (scenarioFilter === 'design-system' && Boolean(project.designSystemId));
      if (!scenarioOk) return false;
      if (visibilityFilter === 'all') return true;
      if (visibilityFilter === 'team') return project.visibility === 'team';
      return project.visibility !== 'team';
    });
    const filtered: DesignProject[] = query.trim()
      ? rankSearchResults(base, query, project => ({
          id: project.id,
          title: project.title,
          subtitle: designScenarioLabel(project.scenario, t),
          tags: [project.scenario],
        })).map(entry => entry.item)
      : base;
    return [...filtered].sort((a, b) => {
      if (sort === 'name') return a.title.localeCompare(b.title);
      if (sort === 'oldest') return (a.updatedAt ?? a.createdAt ?? 0) - (b.updatedAt ?? b.createdAt ?? 0);
      return (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0);
    });
  }, [data.projects, scenarioFilter, visibilityFilter, query, sort, t]);

  if (data.error && !data.projects) {
    return (
      <div className="om-asset-empty">
        <p>{t('Could not load design projects')}</p>
        <Button variant="secondary" onClick={data.retry}>{t('Retry')}</Button>
      </div>
    );
  }
  if (!data.projects) return <ProjectSkeletonGrid />;
  if (shown.length === 0) {
    return (
      <div className="om-empty om-asset-empty">
        <RemixIcon name="layout-2-line" size={36} />
        <h2 className="om-subtitle">{query.trim() ? t('No matching design projects') : t('No design projects yet')}</h2>
        {!query.trim() && (
          <Button variant="primary" onClick={openDesignStudioHome}>
            {t('Create in Design Studio')}
          </Button>
        )}
      </div>
    );
  }

  if (viewMode === 'list') {
    return (
      <div className="om-asset-list" role="list" aria-label={t('Design projects')}>
        {shown.map(project => {
          const timeLabel = formatRelativeTime(project.updatedAt ?? project.createdAt, t);
          const typeLabel = designScenarioLabel(project.scenario, t);
          const isTeamItem = project.visibility === 'team';
          return (
            <div key={project.id} className="om-asset-list-row om-card" role="listitem">
              <Button variant="plain" className="om-nav-item om-asset-list-open" onClick={() => openDesignProject(project.id)}>
                <span className="om-asset-list-thumb om-media-surface">
                  <RemixIcon name="layout-2-line" size={18} />
                </span>
                <span className="om-asset-list-main">
                  <strong title={project.title}>{project.title}</strong>
                  <span className="om-muted">{timeLabel || t('Design project')}</span>
                </span>
                {isTeamWorkspace && (
                  <span className="om-asset-visibility-pill">
                    <RemixIcon name={isTeamItem ? 'group-line' : 'lock-line'} size={12} />
                    {isTeamItem ? t('Team') : t('Private')}
                  </span>
                )}
                <span className="om-asset-type-pill">{`# ${typeLabel}`}</span>
              </Button>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="om-asset-grid" aria-label={t('Design projects')}>
      {shown.map(project => (
        <DesignProjectTile key={project.id} project={project} isTeamWorkspace={isTeamWorkspace} active={active} t={t} />
      ))}
    </div>
  );
}

const motionThumbStateCache = new Map<string, 'ready' | 'missing'>();
const MOTION_THUMB_RETRY_DELAYS_MS = [1500, 2500, 4000, 6000, 8000];

function MotionProjectThumb({
  project,
  active = true,
}: {
  project: SavedProject;
  active?: boolean;
}) {
  const cloudWeb = useCloudDisklessMode();
  const cacheKey = `${project.id}:${project.revision ?? ''}`;
  const thumbUrl = useMemo(() => {
    const params = new URLSearchParams({ w: '640', h: '360', t: '1.2' });
    if (project.revision) params.set('rev', project.revision);
    return `/api/projects/${encodeURIComponent(project.id)}/thumbnail?${params.toString()}`;
  }, [project.id, project.revision]);
  const hostRef = useRef<HTMLSpanElement>(null);
  const [inView, setInView] = useState(false);
  const [status, setStatus] = useState<'idle' | 'pending' | 'ready' | 'missing'>(() => {
    if (!cloudWeb) return 'missing';
    return motionThumbStateCache.get(cacheKey) ?? 'idle';
  });

  useEffect(() => {
    if (!cloudWeb) {
      setStatus('missing');
      return;
    }
    setStatus(motionThumbStateCache.get(cacheKey) ?? 'idle');
  }, [cloudWeb, cacheKey]);

  useEffect(() => {
    const el = hostRef.current;
    if (!cloudWeb || !el || !active) return;
    if (typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setInView(true);
      },
      { rootMargin: '160px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [cloudWeb, active]);

  useEffect(() => {
    if (!cloudWeb || !active || !inView) return;
    const cached = motionThumbStateCache.get(cacheKey);
    if (cached === 'ready') {
      setStatus('ready');
      return;
    }
    if (cached === 'missing') {
      setStatus('missing');
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const pollHead = async (attempt: number) => {
      try {
        const res = await fetch(thumbUrl, { method: 'HEAD', credentials: 'include', redirect: 'manual' });
        if (cancelled) return;
        if (res.type === 'opaqueredirect' || res.status === 302 || res.ok) {
          motionThumbStateCache.set(cacheKey, 'ready');
          setStatus('ready');
          return;
        }
        if (res.status === 401 || res.status === 403 || res.status >= 500) {
          setStatus('missing');
          return;
        }
      } catch {
        if (cancelled) return;
        setStatus('missing');
        return;
      }
      if (attempt < MOTION_THUMB_RETRY_DELAYS_MS.length) {
        timer = setTimeout(() => { void pollHead(attempt + 1); }, MOTION_THUMB_RETRY_DELAYS_MS[attempt]);
      } else {
        setStatus('missing');
      }
    };
    const trigger = async () => {
      try {
        const res = await fetch(thumbUrl, { method: 'GET', credentials: 'include', redirect: 'manual' });
        if (cancelled) return;
        if (res.type === 'opaqueredirect' || res.status === 302 || res.status === 200) {
          motionThumbStateCache.set(cacheKey, 'ready');
          setStatus('ready');
          return;
        }
        if (res.status === 202) {
          setStatus('pending');
          timer = setTimeout(() => { void pollHead(0); }, MOTION_THUMB_RETRY_DELAYS_MS[0]);
          return;
        }
        setStatus('missing');
      } catch {
        if (!cancelled) setStatus('missing');
      }
    };
    void trigger();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [cloudWeb, active, inView, thumbUrl, cacheKey]);

  return (
    <span ref={hostRef} className="om-asset-preview om-media-surface" data-kind="motion">
      {status === 'ready' ? (
        <img
          src={thumbUrl}
          alt=""
          className="om-asset-motion-thumb"
          loading="lazy"
          decoding="async"
          onError={() => {
            motionThumbStateCache.set(cacheKey, 'missing');
            setStatus('missing');
          }}
        />
      ) : status === 'pending' ? (
        <Skeleton className="om-asset-poster-skeleton" />
      ) : (
        <RemixIcon name="film-line" size={30} />
      )}
    </span>
  );
}

function DesignProjectTile({
  project,
  isTeamWorkspace,
  active = true,
  t,
}: {
  project: DesignProject;
  isTeamWorkspace: boolean;
  active?: boolean;
  t: Translate;
}) {
  const timeLabel = formatRelativeTime(project.updatedAt ?? project.createdAt, t);
  const typeLabel = designScenarioLabel(project.scenario, t);
  const isTeamItem = project.visibility === 'team';
  const previewSrc = designPreviewHref(project, project.entry);
  return (
    <div className="om-asset-tile om-card">
      <Button variant="plain" className="om-nav-item om-asset-open" onClick={() => openDesignProject(project.id)}>
        <span className="om-asset-preview om-media-surface" data-kind="design">
          {previewSrc ? (
            <ScaledPreviewThumb
              src={previewSrc}
              title={project.title}
              active={active}
              viewport={project.scenario === 'deck' ? { width: 1280, height: 720 } : undefined}
              className="om-asset-design-thumb"
            />
          ) : (
            <RemixIcon name="layout-2-line" size={30} />
          )}
        </span>
        <span className="om-asset-tile-caption">
          <strong title={project.title}>{project.title}</strong>
          <span className="om-muted">{`${t('Design Studio')}${timeLabel ? ` · ${timeLabel}` : ''}`}</span>
          <span className="om-asset-tile-meta">
            <span className="om-asset-type-pill">{`# ${typeLabel}`}</span>
            {isTeamWorkspace && (
              <span className="om-asset-visibility-pill">
                <RemixIcon name={isTeamItem ? 'group-line' : 'lock-line'} size={11} />
                {isTeamItem ? t('Team') : t('Private')}
              </span>
            )}
          </span>
        </span>
      </Button>
    </div>
  );
}

function MotionProjectTile({
  project,
  badge,
  active = true,
  t,
}: {
  project: SavedProject;
  badge: string;
  active?: boolean;
  t: Translate;
}) {
  const timeLabel = formatRelativeTime(project.openedAt ?? project.createdAt, t);
  return (
    <div className="om-asset-tile om-card">
      <Button variant="plain" className="om-nav-item om-asset-open" onClick={() => navigateToMotionProject(project.id)}>
        <MotionProjectThumb project={project} active={active} />
        <span className="om-asset-tile-caption">
          <strong title={project.title}>{project.title}</strong>
          <span className="om-muted">{`Motion Studio${timeLabel ? ` · ${timeLabel}` : ''}`}</span>
          <span className="om-asset-tile-meta">
            <span className="om-asset-type-pill">{badge}</span>
          </span>
        </span>
      </Button>
    </div>
  );
}

export function useTrashedDesignProjects(active: boolean, workspaceKey = '') {
  const scopeVersion = useWorkspaceScopeVersion(workspaceKey);
  const [state, setState] = useState<{ scopeVersion: number; projects: DesignProject[] }>({
    scopeVersion,
    projects: [],
  });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => subscribePrivateCacheInvalidation(() => {
    setState(current => ({ scopeVersion: current.scopeVersion, projects: [] }));
    if (getPrivateSwrIdentity()) setAttempt(v => v + 1);
  }), []);
  useEffect(() => {
    setState(current => (
      current.scopeVersion === scopeVersion ? current : { scopeVersion, projects: [] }
    ));
  }, [scopeVersion]);
  useEffect(() => {
    if (!active || isKnownCloudGuest()) {
      setState({ scopeVersion, projects: [] });
      return;
    }
    let cancelled = false;
    void designClient.listProjects({ trashed: true })
      .then(res => {
        if (!cancelled) setState({ scopeVersion, projects: Array.isArray(res.projects) ? res.projects : [] });
      })
      .catch(() => {
        if (!cancelled) setState({ scopeVersion, projects: [] });
      });
    return () => { cancelled = true; };
  }, [active, attempt, scopeVersion]);
  return {
    projects: state.scopeVersion === scopeVersion ? state.projects : [],
    refresh: useCallback(() => setAttempt(v => v + 1), []),
  };
}

export function TrashedDesignProjectsSection({
  projects,
  readOnly = false,
  onRestore,
  onDeletePermanently,
}: {
  projects: DesignProject[];
  readOnly?: boolean;
  onRestore: (project: DesignProject) => void;
  onDeletePermanently: (project: DesignProject) => void;
}) {
  const { locale, t } = useI18n();
  const isZh = (locale ?? '').toLowerCase().startsWith('zh');
  if (!projects.length) return null;
  return (
    <section className="om-trashed-design-section" aria-label={isZh ? '已删除的设计项目' : 'Deleted design projects'}>
      <h2 className="om-subtitle">{isZh ? `已删除的设计项目 (${projects.length})` : `Deleted design projects (${projects.length})`}</h2>
      <div className="om-asset-list" role="list">
        {projects.map(project => {
          const timeLabel = formatRelativeTime(project.trashedAt ?? project.updatedAt ?? project.createdAt, t);
          const typeLabel = designScenarioLabel(project.scenario, t);
          return (
            <div key={project.id} className="om-asset-list-row om-card" role="listitem">
              <div className="om-asset-list-open">
                <span className="om-asset-list-thumb om-media-surface">
                  <RemixIcon name="layout-2-line" size={18} />
                </span>
                <span className="om-asset-list-main">
                  <strong title={project.title}>{project.title}</strong>
                  <span className="om-muted">{`${t('Design Studio')}${timeLabel ? ` · ${timeLabel}` : ''}`}</span>
                </span>
                <span className="om-asset-type-pill">{`# ${typeLabel}`}</span>
              </div>
              {!readOnly && (
                <div className="om-trashed-design-actions">
                  <Button size="sm" variant="secondary" onClick={() => onRestore(project)}>
                    <RemixIcon name="arrow-go-back-line" size={14} />
                    {t('Restore')}
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => onDeletePermanently(project)}>
                    <RemixIcon name="delete-bin-line" size={14} />
                    {t('Delete permanently')}
                  </Button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function StudioProjectsShelfRow({
  heading,
  viewAllLabel,
  onViewAll,
  children,
}: {
  heading: string;
  viewAllLabel: string;
  onViewAll: () => void;
  children: ReactNode;
}) {
  return (
    <section className="om-asset-games" aria-label={heading}>
      <header className="om-asset-games-heading">
        <h2 className="om-subtitle">{heading}</h2>
        <Button variant="plain" className="om-nav-item" data-compact onClick={onViewAll}>
          {viewAllLabel}
          <RemixIcon name="arrow-right-s-line" size={14} />
        </Button>
      </header>
      <div className="om-asset-grid">{children}</div>
    </section>
  );
}

export function MotionProjectsRow({
  data,
  onViewAll,
}: {
  data: MyMotionProjects;
  onViewAll: () => void;
}) {
  const { t, locale } = useI18n();
  const isZh = (locale ?? '').toLowerCase().startsWith('zh');
  const items = useMemo(
    () => [...(data.projects ?? [])]
      .sort((a, b) => (b.openedAt ?? b.createdAt ?? 0) - (a.openedAt ?? a.createdAt ?? 0))
      .slice(0, 5),
    [data.projects],
  );
  if (!items.length) return null;
  const heading = isZh ? 'Motion 项目' : 'Motion projects';
  const badge = isZh ? '# Motion 动效' : '# Motion';
  return (
    <StudioProjectsShelfRow heading={heading} viewAllLabel={t('View all')} onViewAll={onViewAll}>
      {items.map(project => (
        <MotionProjectTile key={project.id} project={project} badge={badge} t={t} />
      ))}
    </StudioProjectsShelfRow>
  );
}

export function DesignProjectsRow({
  data,
  isTeamWorkspace = false,
  onViewAll,
}: {
  data: MyDesignProjects;
  isTeamWorkspace?: boolean;
  onViewAll: () => void;
}) {
  const { t, locale } = useI18n();
  const isZh = (locale ?? '').toLowerCase().startsWith('zh');
  const items = useMemo(
    () => [...(data.projects ?? [])]
      .sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))
      .slice(0, 5),
    [data.projects],
  );
  if (!items.length) return null;
  const heading = isZh ? '设计项目' : 'Design projects';
  return (
    <StudioProjectsShelfRow heading={heading} viewAllLabel={t('View all')} onViewAll={onViewAll}>
      {items.map(project => (
        <DesignProjectTile key={project.id} project={project} isTeamWorkspace={isTeamWorkspace} t={t} />
      ))}
    </StudioProjectsShelfRow>
  );
}

export function MotionProjectsGrid({
  data,
  query,
  sort,
  viewMode,
  active = true,
}: {
  data: MyMotionProjects;
  query: string;
  sort: string;
  viewMode: AssetLibraryViewMode;
  active?: boolean;
}) {
  const { t } = useI18n();
  const shown = useMemo(() => {
    const base = data.projects ?? [];
    const filtered: SavedProject[] = query.trim()
      ? rankSearchResults(base, query, project => ({
          id: project.id,
          title: project.title,
          subtitle: 'Motion',
        })).map(entry => entry.item)
      : base;
    return [...filtered].sort((a, b) => {
      if (sort === 'name') return a.title.localeCompare(b.title);
      if (sort === 'oldest') return (a.openedAt ?? a.createdAt ?? 0) - (b.openedAt ?? b.createdAt ?? 0);
      return (b.openedAt ?? b.createdAt ?? 0) - (a.openedAt ?? a.createdAt ?? 0);
    });
  }, [data.projects, query, sort]);

  if (data.error && !data.projects) {
    return (
      <div className="om-asset-empty">
        <p>{t('Could not load Motion projects')}</p>
        <Button variant="secondary" onClick={data.retry}>{t('Retry')}</Button>
      </div>
    );
  }
  if (!data.projects) return <ProjectSkeletonGrid />;
  if (shown.length === 0) {
    return (
      <div className="om-empty om-asset-empty">
        <RemixIcon name="film-line" size={36} />
        <h2 className="om-subtitle">{query.trim() ? t('No matching Motion projects') : t('No Motion projects yet')}</h2>
        {!query.trim() && (
          <Button variant="primary" onClick={navigateToMotionStudioHome}>
            {t('Create in Motion Studio')}
          </Button>
        )}
      </div>
    );
  }

  const badge = '# Motion';
  if (viewMode === 'list') {
    return (
      <div className="om-asset-list" role="list" aria-label={t('Motion projects')}>
        {shown.map(project => {
          const timeLabel = formatRelativeTime(project.openedAt ?? project.createdAt, t);
          return (
            <div key={project.id} className="om-asset-list-row om-card" role="listitem">
              <Button variant="plain" className="om-nav-item om-asset-list-open" onClick={() => navigateToMotionProject(project.id)}>
                <span className="om-asset-list-thumb om-media-surface">
                  <RemixIcon name="film-line" size={18} />
                </span>
                <span className="om-asset-list-main">
                  <strong title={project.title}>{project.title}</strong>
                  <span className="om-muted">{timeLabel || t('Motion project')}</span>
                </span>
                <span className="om-asset-type-pill">{badge}</span>
              </Button>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="om-asset-grid" aria-label={t('Motion projects')}>
      {shown.map(project => (
        <MotionProjectTile key={project.id} project={project} badge={badge} active={active} t={t} />
      ))}
    </div>
  );
}
