import type { WorkspaceCollabContext } from '../../shims/contracts';
import { isCompanion, workbenchHost } from '../../platform/hosted-runtime';
import { isBrowserWorkspace } from '../../collab/workspace-identity';
import { CloudMemberConsole } from './CloudMemberConsole';
import { CloudWorkspaceSwitcher } from './CloudWorkspaceSwitcher';
import { cloudDirectory, type useCloudWorkspaceSession } from './useCloudWorkspaceSession';
import { CloudPilotSession, setInitialPrompt, useCloudPilotActions } from './CloudPilot';
import { DesktopMigrationModal } from './DesktopMigrationModal';
import { Dialog, DialogDescription, DialogFooter, DialogTitle } from '../../shims/components';
import { ArrowUpFromLine, File, Lock, LogOut, RefreshCw, Trash2, Users } from '../../shims/lucide-icons';
import { Button, Divider } from 'open-design-ui-tabs';
import { cloudLabels } from '../../collab/cloud-labels';
import { CloudProjectActions } from './CloudProjectActions';
import { migrationCopy } from './migration-copy';
import { formatTrashTimestamp, trashCopy } from './trash-copy';
import { workspaceReadOnlyCopy, workspaceReadOnlyMessage, workspaceReadOnlyState } from './workspace-readonly-copy';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import { navigate, registerNavigationGuard, useRoute } from '../../router';
import {
  createDesignCloudClient, DesignCloudApiError, type DesignCloudClient, type DesignProjectDetail,
  type DesignProjectSummary, type DesignSystemSummary, type DesignTemplate, type DesignTemplateProjectInput,
  type DesignTrashedProject,
} from '../../providers/design-cloud-client';
import { CloudDesignLanding } from './CloudDesignLanding';
import {
  createDesignCloudProjectController, type DesignCloudProjectController, type DesignCloudSessionState,
} from '../../providers/design-cloud-controller';
import { CloudFileViewer } from '../FileViewer';
import { CloudProjectView } from '../ProjectView';
import { editorCopy } from './editor-copy';
// Both browser entries lazy-load this module only for a cloud workspace.
import './cloud-ui.css';
import styles from './CloudProjectsHome.module.css';

function openProject({ projectId }: DesignProjectSummary) {
  navigate({ kind: 'project', projectId, fileName: null });
}

type WorkspaceActions = Pick<ReturnType<typeof useCloudWorkspaceSession>, 'select' | 'logout'> & {
  context: WorkspaceCollabContext;
  refreshSession: () => Promise<void>;
};

export function CloudWorkspace({
  workspaceMemberId,
  pilotEnabled,
  workspaceRevoked = false,
  catalogOnly = false,
  activeScenario,
  externalRevision,
  onAttachTemplate,
  onAttachSystem,
  onUnsavedDraftChange,
  ...actions
}: WorkspaceActions & {
  workspaceMemberId?: string;
  pilotEnabled: boolean;
  workspaceRevoked?: boolean;
  catalogOnly?: boolean;
  activeScenario?: string;
  externalRevision?: string;
  onAttachTemplate?: (item: DesignTemplate) => void;
  onAttachSystem?: (item: DesignSystemSummary) => void;
  onUnsavedDraftChange?: (dirty: boolean) => void;
}) {
  const { workspaceId } = actions.context;
  const route = useRoute();
  const host = workbenchHost();
  const companion = route.kind === 'project' && isCompanion(host);
  const client = useMemo(() => createDesignCloudClient(workspaceId, undefined, workspaceMemberId ?? undefined), [workspaceId, workspaceMemberId]);
  useEffect(() => {
    if (route.kind === 'project') return;
    onUnsavedDraftChange?.(false);
    if (workspaceRevoked) void actions.refreshSession();
  }, [route.kind, workspaceRevoked, onUnsavedDraftChange, actions.refreshSession]);
  if (route.kind !== 'project') {
    return (
      <Projects
        pilotEnabled={pilotEnabled && !isCompanion(host)}
        catalogOnly={catalogOnly}
        activeScenario={activeScenario}
        onAttachTemplate={onAttachTemplate}
        onAttachSystem={onAttachSystem}
        {...actions}
        client={client}
      />
    );
  }
  const key = JSON.stringify([workspaceId, workspaceMemberId, route.projectId]);
  return <ProjectSession key={key} projectAuthorizationKey={key} client={client} context={actions.context}
    projectId={route.projectId} fileName={route.fileName} pilotEnabled={pilotEnabled && !companion}
    workspaceRevoked={workspaceRevoked} externalRevision={externalRevision}
    onUnsavedDraftChange={onUnsavedDraftChange}
    refreshSession={actions.refreshSession} />;
}

function Projects({
  client,
  context,
  select,
  logout,
  refreshSession,
  pilotEnabled,
  catalogOnly = false,
  activeScenario,
  onAttachTemplate,
  onAttachSystem,
}: WorkspaceActions & {
  client: DesignCloudClient;
  pilotEnabled: boolean;
  catalogOnly?: boolean;
  activeScenario?: string;
  onAttachTemplate?: (item: DesignTemplate) => void;
  onAttachSystem?: (item: DesignSystemSummary) => void;
}) {
  const hosted = workbenchHost() !== undefined;
  const oidc = !!client.workspaceMemberId && isBrowserWorkspace(context);
  const canUseTrash = Boolean(client.workspaceMemberId) && client.workspaceId !== 'guest';
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const { t, locale } = useI18n();
  const copy = migrationCopy[locale];
  const tCopy = trashCopy(locale);
  const readOnlyState = workspaceReadOnlyState(context);
  const workspaceReadOnly = readOnlyState.readOnly;
  const readOnlyCopy = workspaceReadOnlyCopy(locale);
  const [migrating, setMigrating] = useState(false);
  const [revision, refresh] = useState(0);
  const [catalogAttempt, retryCatalog] = useState(0);
  const reload = () => refresh(n => n + 1);
  const [projects, setProjects] = useState<DesignProjectSummary[]>();
  const [trashedProjects, setTrashedProjects] = useState<DesignTrashedProject[]>();
  const [trashError, setTrashError] = useState(false);
  const [trashNotice, setTrashNotice] = useState<string | null>(null);
  const [trashBusyId, setTrashBusyId] = useState<string | null>(null);
  const [pendingPermanentDelete, setPendingPermanentDelete] = useState<DesignTrashedProject | null>(null);
  const [permanentDeleteError, setPermanentDeleteError] = useState<string | null>(null);
  const activeClientRef = useRef(client);
  activeClientRef.current = client;
  const trashBusyRef = useRef(false);
  const permanentDeleteLabel = useId();
  const permanentDeleteDesc = useId();
  const [templates, setTemplates] = useState<DesignTemplate[]>([]);
  const [designSystems, setDesignSystems] = useState<DesignSystemSummary[]>([]);
  const [creating, setCreating] = useState<string>();
  const [error, setError] = useState(false);
  const [listError, setListError] = useState(false);
  const recheckingAccess = useRef(false);

  useEffect(() => {
    let current = true;
    void client.listTemplates().then(catalog => {
      if (!current) return;
      setTemplates(catalog);
      if (catalog.some(item => item.builtIn)) {
        void client.listDesignSystems().then(list => {
          if (current && Array.isArray(list)) setDesignSystems(list);
        }).catch(() => {
          // Hosts without bundled design-systems remain usable.
        });
      }
    }, cause => {
      if (!current) return;
      setError(true);
      if (cause instanceof DesignCloudApiError && [401, 403].includes(cause.status)) void refreshSession();
    });
    return () => { current = false; };
  }, [client, refreshSession, catalogAttempt]);

  // A foreground session check publishes a fresh context even when the tab keeps its client.
  // Reload only the list. A move in another tab can change either side of the catalog.
  const verifiedContext = oidc ? context : null;
  useEffect(() => {
    if (client.workspaceId === 'guest') {
      setProjects([]);
      setListError(false);
      return;
    }
    let current = true;
    void client.listProjects().then(list => {
      if (!current) return;
      recheckingAccess.current = false;
      setListError(false);
      setProjects(list);
    }, cause => {
      if (!current) return;
      setListError(true);
      if (cause instanceof DesignCloudApiError && [401, 403].includes(cause.status)) {
        setProjects([]);
        // Revalidating the same membership triggers this effect again. Bound the retry.
        if (!recheckingAccess.current) {
          recheckingAccess.current = true;
          void refreshSession();
        }
      }
    });
    return () => { current = false; };
  }, [client, revision, refreshSession, verifiedContext]);

  useEffect(() => {
    setTrashedProjects(undefined);
    setTrashError(false);
    setTrashNotice(null);
    setPendingPermanentDelete(null);
    setPermanentDeleteError(null);
    setTrashBusyId(null);
    trashBusyRef.current = false;
  }, [client]);

  useEffect(() => {
    if (!canUseTrash) {
      setTrashedProjects(undefined);
      setTrashError(false);
      return;
    }
    let current = true;
    void client.listTrashedProjects().then(list => {
      if (!current) return;
      setTrashError(false);
      setTrashedProjects(list);
    }, cause => {
      if (!current) return;
      setTrashError(true);
      if (cause instanceof DesignCloudApiError && [401, 403].includes(cause.status)) {
        setTrashedProjects([]);
        if (!recheckingAccess.current) {
          recheckingAccess.current = true;
          void refreshSession();
        }
      }
    });
    return () => { current = false; };
  }, [client, canUseTrash, revision, refreshSession, verifiedContext]);

  async function restoreTrashed(item: DesignTrashedProject) {
    if (workspaceReadOnly || !item.canManageProject || trashBusyRef.current) return;
    const requestClient = client;
    trashBusyRef.current = true;
    setTrashBusyId(item.projectId);
    setTrashNotice(null);
    try {
      await requestClient.restoreProject(item.projectId, item.deletedAt);
      if (!mounted.current || activeClientRef.current !== requestClient) return;
      reload();
    } catch (cause) {
      if (!mounted.current || activeClientRef.current !== requestClient) return;
      if (cause instanceof DesignCloudApiError && cause.status === 409) {
        setTrashNotice(tCopy.conflictNotice);
        reload();
      } else {
        setTrashNotice(tCopy.actionFailed);
        if (cause instanceof DesignCloudApiError && [401, 403].includes(cause.status)) void refreshSession();
      }
    } finally {
      if (mounted.current && activeClientRef.current === requestClient) {
        trashBusyRef.current = false;
        setTrashBusyId(null);
      }
    }
  }

  async function confirmPermanentDelete() {
    const item = pendingPermanentDelete;
    if (!item || workspaceReadOnly || !item.canManageProject || trashBusyRef.current) return;
    const requestClient = client;
    trashBusyRef.current = true;
    setTrashBusyId(item.projectId);
    setPermanentDeleteError(null);
    setTrashNotice(null);
    try {
      await requestClient.deleteTrashedProject(item.projectId, item.deletedAt);
      if (!mounted.current || activeClientRef.current !== requestClient) return;
      setPendingPermanentDelete(null);
      reload();
    } catch (cause) {
      if (!mounted.current || activeClientRef.current !== requestClient) return;
      if (cause instanceof DesignCloudApiError && cause.status === 409) {
        setPendingPermanentDelete(null);
        setTrashNotice(tCopy.conflictNotice);
        reload();
      } else {
        setPermanentDeleteError(tCopy.actionFailed);
        if (cause instanceof DesignCloudApiError && [401, 403].includes(cause.status)) void refreshSession();
      }
    } finally {
      if (mounted.current && activeClientRef.current === requestClient) {
        trashBusyRef.current = false;
        setTrashBusyId(null);
      }
    }
  }

  async function create(input: Omit<DesignTemplateProjectInput, 'requestId'>, prompt?: string) {
    if (workspaceReadOnly || creating) return;
    setCreating(input.designSystemId ? 'ds:' + input.designSystemId : input.templateId);
    try {
      const project = await client.createTemplateProject({ ...input, requestId: crypto.randomUUID() });
      if (!mounted.current) return;
      if (prompt && pilotEnabled) setInitialPrompt(client, project.projectId, prompt);
      navigate({ kind: 'project', projectId: project.projectId, fileName: null }, {
        onCancel: () => {
          if (prompt) setInitialPrompt(client, project.projectId, undefined);
          if (mounted.current) { setCreating(undefined); setError(true); reload(); }
        },
      });
    } catch {
      if (mounted.current) { setError(true); setCreating(undefined); }
    }
  }

  const catalogHeaderTools = catalogOnly ? (
    <>
      {oidc && <CloudWorkspaceSwitcher context={context} select={select} disabled={!!creating} />}
      {oidc && <CloudMemberConsole context={context} />}
      <Button
        size="sm"
        variant="secondary"
        icon={<ArrowUpFromLine />}
        data-testid="open-desktop-migration-button"
        disabled={!!creating || workspaceReadOnly}
        onClick={() => setMigrating(true)}
      >
        {copy.start}
      </Button>
    </>
  ) : undefined;

  return <main className={styles.home}>
    {!catalogOnly && <header className={styles.bar} data-hosted={hosted}>
      <div className={styles.identity}>
        {!hosted && <>
          <img alt="" src="/logo-mark.svg" width="30" height="30" />
          <strong>Open Design</strong>
          {oidc && <Divider orientation="vertical" />}
        </>}
        {oidc && <CloudWorkspaceSwitcher context={context} select={select} disabled={!!creating} />}
      </div>
      <div className={styles.tools}>
        {oidc && <CloudMemberConsole context={context} />}
        <Button size="sm" variant="secondary" icon={<ArrowUpFromLine />} data-testid="open-desktop-migration-button"
          disabled={!!creating || workspaceReadOnly} onClick={() => setMigrating(true)}>{copy.start}</Button>
        {!hosted && <Button size="sm" variant="ghost" icon={<LogOut />} aria-label={t('settings.amrLogout')}
          title={t('settings.amrLogout')} onClick={() => void logout().catch(() => setError(true))} />}
      </div>
    </header>}
    {migrating && <DesktopMigrationModal workspaceId={client.workspaceId} onClose={() => setMigrating(false)} onCompleted={reload}
      onOpenTarget={oidc ? async (destination, projectId) => {
        const target = (await cloudDirectory()).find(row => row.workspaceId === destination);
        if (!mounted.current || !target) throw new Error('Unavailable migration target');
        await select(target);
        navigate({ kind: 'project', projectId, fileName: null });
      } : undefined} />}
    <div className={styles.content}>
      {workspaceReadOnly && <div role="status" className={styles.notice} data-testid="cloud-workspace-readonly-banner">
        <span>{workspaceReadOnlyMessage(locale, readOnlyState)}</span>
        {readOnlyState.billingUrl && <a className={styles.noticeLink} href={readOnlyState.billingUrl} target="_blank" rel="noopener noreferrer">
          {readOnlyCopy.manageBilling}
        </a>}
      </div>}
      {(error || listError) && <div role="alert" className={styles.notice}>
        {listError ? t('entry.projectsLoadFailed') : t('designs.status.failed')}
        <Button size="sm" onClick={() => {
          if (!workbenchHost()) return location.reload();
          // Reloading the frame would drop its single-use connection to the shell.
          setError(false);
          setListError(false);
          retryCatalog(n => n + 1);
          reload();
        }}>{t('preview.retry')}</Button>
      </div>}
      <CloudDesignLanding hosted={hosted} pilotEnabled={pilotEnabled} client={client} templates={templates} systems={designSystems}
        projects={projects} showTrash={canUseTrash} trashedProjects={trashedProjects}
        trashNotice={trashNotice} trashError={trashError} onRetryTrash={reload}
        workspaceReadOnly={workspaceReadOnly} creating={creating}
        catalogOnly={catalogOnly} activeScenario={activeScenario} headerTools={catalogHeaderTools}
        onAttachTemplate={onAttachTemplate} onAttachSystem={onAttachSystem}
        create={create} renderTrashedProject={item => {
          const itemDisabled = workspaceReadOnly || !item.canManageProject || trashBusyId !== null;
          const itemBusy = trashBusyId === item.projectId;
          const disabledTitle = workspaceReadOnly || !item.canManageProject ? tCopy.readOnlyHint : undefined;
          return <article className={`${styles.card} ${styles.trashCard}`} key={`${item.projectId}:${item.deletedAt}`}
            data-testid={`cloud-trash-card-${item.projectId}`}>
            <div className={styles.trashBody}>
              <span className={styles.cover}>
                <span aria-hidden="true" className={styles.sheet}>
                  <Trash2 size={22} />
                </span>
              </span>
              <strong dir="auto" title={item.title} className={styles.trashTitle}>{item.title}</strong>
              <time dateTime={item.deletedAt} className={styles.trashTime}>
                {tCopy.deletedPrefix} · {formatTrashTimestamp(item.deletedAt, locale)}
              </time>
            </div>
            <div className={styles.trashActions}>
              <Button size="xs" variant="secondary" icon={<RefreshCw size={13} />}
                data-testid={`cloud-trash-restore-${item.projectId}`}
                disabled={itemDisabled} loading={itemBusy && !pendingPermanentDelete}
                title={disabledTitle ?? tCopy.restore}
                onClick={() => void restoreTrashed(item)}>
                {itemBusy && !pendingPermanentDelete ? tCopy.restoring : tCopy.restore}
              </Button>
              <Button size="xs" variant="ghost" className={styles.trashDeleteBtn} icon={<Trash2 size={13} />}
                data-testid={`cloud-trash-delete-${item.projectId}`}
                disabled={itemDisabled}
                title={disabledTitle ?? tCopy.deletePermanently}
                onClick={() => {
                  setPermanentDeleteError(null);
                  setPendingPermanentDelete(item);
                }}>
                {tCopy.deletePermanently}
              </Button>
            </div>
          </article>;
        }}
        renderProject={project => {
          const matchedTemplate = project.templateId ? templates.find(item => item.templateId === project.templateId) : undefined;
          const posterUrl = matchedTemplate?.previewPosterUrl;
          return <article className={styles.card} key={project.projectId}>
            <Button variant="plain" className={styles.open} onClick={() => openProject(project)}>
              <span className={styles.cover} data-template={project.templateId}>
                {posterUrl ? <img src={posterUrl} alt="" loading="lazy" /> : (
                  <span aria-hidden="true" className={styles.sheet}>
                    {Array.from(project.title.trim())[0] || <File />}
                  </span>
                )}
                <span className={styles.badges}>
                  {context.workspaceType === 'team' && (project.visibility === 'team' || project.visibility === 'private') && (
                    <span className={styles.visibilityBadge} data-visibility={project.visibility}>
                      {project.visibility === 'team' ? <Users size={11} aria-hidden="true" /> : <Lock size={11} aria-hidden="true" />}
                      {project.visibility === 'team' ? t('pluginsView.tab.team') : cloudLabels[locale][1]}
                    </span>
                  )}
                  {project.projectMode === 'archived' && <span>{copy.archive}</span>}
                  {project.isImported && <span>{copy.imported}</span>}
                </span>
              </span>
              <strong dir="auto" title={project.title}>{project.title}</strong>
              {project.updatedAt && <time dateTime={project.updatedAt}>{new Date(project.updatedAt).toLocaleString(locale, {
                year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
              })}</time>}
            </Button>
            <CloudProjectActions key={JSON.stringify([project.title, project.projectMode, project.isImported])}
              project={project} client={client}
              workspaceId={context.workspaceId} workspaceType={context.workspaceType}
              oidc={oidc} workspaceReadOnly={workspaceReadOnly}
              onChanged={reload} />
          </article>;
        }} />
      {pendingPermanentDelete && (
        <Dialog as="form" role="alertdialog" className={styles.dialog}
          ariaLabelledBy={permanentDeleteLabel} ariaDescribedBy={permanentDeleteDesc}
          inertBackground closeOnEscape
          onClose={trashBusyId ? undefined : () => { setPendingPermanentDelete(null); setPermanentDeleteError(null); }}
          onSubmit={event => { event.preventDefault(); void confirmPermanentDelete(); }}>
          <DialogTitle id={permanentDeleteLabel}>{tCopy.confirmDeleteTitle}</DialogTitle>
          <DialogDescription id={permanentDeleteDesc}>
            <bdi>{pendingPermanentDelete.title}</bdi>
            <span>{tCopy.confirmDeleteDescription}</span>
          </DialogDescription>
          {permanentDeleteError && <span role="alert">{permanentDeleteError}</span>}
          <DialogFooter>
            <Button type="button" disabled={trashBusyId !== null}
              onClick={() => { setPendingPermanentDelete(null); setPermanentDeleteError(null); }}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="danger" loading={trashBusyId !== null}
              disabled={workspaceReadOnly || !pendingPermanentDelete.canManageProject || trashBusyId !== null}
              data-testid="cloud-trash-confirm-delete">
              {trashBusyId !== null ? tCopy.deleting : tCopy.deletePermanently}
            </Button>
          </DialogFooter>
        </Dialog>
      )}
    </div>
  </main>;
}

interface SessionProps {
  refreshSession: () => Promise<void>;
  context: WorkspaceCollabContext;
  pilotEnabled: boolean;
  workspaceRevoked: boolean;
  externalRevision?: string;
  onUnsavedDraftChange?: (dirty: boolean) => void;
  client: DesignCloudClient;
  projectId: string;
  projectAuthorizationKey: string;
  fileName: string | null;
}

function CloudProjectSessionBody({
  controller, state, fileName, onSelectFile, source, onSourceChange,
  projectAuthorizationKey, onLeaveRevoked, onReload, cloud,
}: Omit<Parameters<typeof CloudProjectView>[0], 'viewer' | 'onSendBatchToAi'>) {
  const pilot = useCloudPilotActions();
  return <CloudProjectView viewer={CloudFileViewer} controller={controller} state={state} fileName={fileName}
    onSelectFile={onSelectFile} source={source} onSourceChange={onSourceChange}
    projectAuthorizationKey={projectAuthorizationKey}
    onLeaveRevoked={onLeaveRevoked}
    onReload={onReload}
    onSendBatchToAi={pilot.enabled ? async payload => {
      const dispatched = await pilot.sendPrompt(payload.prompt);
      return dispatched ? { handled: true, markPendingReview: true } : { handled: false };
    } : undefined}
    cloud={cloud} />;
}

type SessionError = 'denied' | 'unavailable';

function classifySessionError(cause: unknown): SessionError {
  return cause instanceof DesignCloudApiError && [401, 403, 404].includes(cause.status)
    ? 'denied' : 'unavailable';
}

function ProjectSession({
  client, context, projectId, projectAuthorizationKey, fileName, pilotEnabled,
  workspaceRevoked, externalRevision, onUnsavedDraftChange, refreshSession,
}: SessionProps) {
  const { t, locale } = useI18n();
  const [controller, setController] = useState<DesignCloudProjectController>();
  const [state, setState] = useState<DesignCloudSessionState>();
  const [error, setError] = useState<SessionError | null>(null);
  const [attempt, retry] = useState(0);
  const discard = useRef(editorCopy[locale][3]);
  discard.current = editorCopy[locale][3];
  const denialRechecked = useRef(false);
  const lastExternalRevision = useRef(externalRevision);
  const [visibility, setVisibility] = useState<DesignProjectSummary['visibility']>();
  const [activeFile, setActiveFile] = useState(fileName);
  const [showSource, setShowSource] = useState(false);
  useEffect(() => { setActiveFile(fileName); }, [fileName]);
  useEffect(() => () => { onUnsavedDraftChange?.(false); }, [onUnsavedDraftChange]);
  useEffect(() => {
    if (!externalRevision || externalRevision === lastExternalRevision.current) return;
    lastExternalRevision.current = externalRevision;
    void controller?.pollNow();
  }, [controller, externalRevision]);
  useEffect(() => {
    if (!state?.accessDenied) denialRechecked.current = false;
  }, [state?.accessDenied]);

  useEffect(() => {
    let live = true;
    denialRechecked.current = false;
    const session = createDesignCloudProjectController({
      client, projectId,
      onStateChange: next => {
        onUnsavedDraftChange?.(next.hasUnsavedChanges);
        setState(next);
      },
      onAccessDenied: cause => {
        if (!live) return;
        onUnsavedDraftChange?.(session.hasUnsavedChanges);
        if (!session.hasUnsavedChanges) setError('denied');
        if (!denialRechecked.current || cause.status === 401) {
          denialRechecked.current = true;
          void refreshSession();
        }
      },
      loadRemoteProject: (): Promise<DesignProjectDetail> => client.getProject(projectId),
      onManifestError: cause => {
        if (live) setError(classifySessionError(cause));
      },
    });
    setController(session);
    setState(undefined);
    setError(null);
    void session.initialize().then(() => {
      if (live) session.startPolling();
    }, cause => {
      if (!live) return;
      const kind = classifySessionError(cause);
      setError(kind);
      if (kind === 'denied') void refreshSession();
    });
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (session.hasUnsavedChanges) { event.preventDefault(); event.returnValue = true; }
    };
    window.addEventListener('beforeunload', beforeUnload);
    const unregister = registerNavigationGuard(() => !session.hasUnsavedChanges || window.confirm(discard.current));
    return () => {
      live = false;
      session.dispose();
      unregister();
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [client, projectId, attempt, refreshSession, onUnsavedDraftChange]);

  useEffect(() => {
    if (!workspaceRevoked || !controller) return;
    if (!controller.getState().accessDenied) {
      controller.revokeAccess(new DesignCloudApiError(403, 'WORKSPACE_FORBIDDEN', 'Workspace membership changed', false, false));
    }
    if (!controller.hasUnsavedChanges) setError('denied');
  }, [workspaceRevoked, controller]);

  const leaveToProjects = () => {
    navigate({ kind: 'home', view: 'projects' });
  };

  useEffect(() => {
    if (error) setInitialPrompt(client, projectId, undefined);
  }, [error, client, projectId]);

  const project = state?.project;
  if (error === 'denied') return <div className={styles.state} role="alert" data-testid="cloud-access-denied-view">
    {editorCopy[locale][5]}
    <Button type="button" onClick={() => {
      onUnsavedDraftChange?.(false);
      navigate({ kind: 'home', view: 'projects' });
      void refreshSession();
    }}>{t('project.backToProjects')}</Button>
  </div>;
  if (error === 'unavailable') return <div className={styles.state} role="alert">{t('fileViewer.publishFileContentUnavailable')}
    <Button onClick={() => retry(n => n + 1)}>{t('preview.retry')}</Button>
    <Button onClick={leaveToProjects}>{t('project.backToProjects')}</Button>
  </div>;
  if (!controller || !state || !project) return <div className={styles.state} role="status">{t('common.loading')}</div>;
  const readOnlyState = workspaceReadOnlyState(context);
  const current = { ...project, visibility: visibility ?? project.visibility, capabilities: state.capabilities ?? project.capabilities,
    projectMode: state.projectMode ?? project.projectMode };
  return <CloudPilotSession enabled={pilotEnabled && !readOnlyState.readOnly} client={client} project={current}
    hasUnsavedChanges={state.hasUnsavedChanges}
    onDiscardUnsaved={() => controller.setDirty(false)}
    onRunCompleted={() => { void controller.pollNow(); }}>
    <CloudProjectSessionBody controller={controller} state={state} fileName={activeFile}
      onSelectFile={setActiveFile} source={showSource} onSourceChange={setShowSource}
      projectAuthorizationKey={projectAuthorizationKey}
      onLeaveRevoked={leaveToProjects}
      onReload={() => { if (!controller.hasUnsavedChanges || window.confirm(discard.current)) retry(n => n + 1); }}
      cloud={{
        client, project: current, workspaceType: context.workspaceType, onForkSuccess: openProject,
        onVisibilityChange: updated => setVisibility(updated.visibility),
        workspaceReadOnly: readOnlyState.readOnly,
        workspaceBillingFrozen: readOnlyState.billingFrozen,
        canManageBilling: readOnlyState.canManageBilling,
        workspaceBillingUrl: readOnlyState.billingUrl,
      }} />
  </CloudPilotSession>;
}
