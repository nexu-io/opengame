import { useEffect, useRef, useState } from 'react';
import { Button as StudioButton } from 'open-design-ui-tabs/button';
import { RiCloseLine, RiDownloadLine } from 'open-design-ui-tabs/icons';
import { type CloudProjectContext } from '../collab/cloud-project';
import { readCloudCommentAnchorMeta, type CloudCommentBatchSendHandler } from '../comments/cloud-comment-handoff';
import { CloudCommentStream } from '../comments/CloudCommentStream';
import type { CloudCommentController } from '../comments/useCloudComments';
import { useI18n } from '../i18n';
import { designAttachments } from '../platform/design-companion';
import { isCompanion, workbenchHost } from '../platform/hosted-runtime';
import {
  DesignCloudApiError,
  type DesignCloudClient,
  type DesignManifestFile,
  type DesignProjectCapabilities,
  type DesignVersionRecord,
} from '../providers/design-cloud-client';
import type { DesignCloudProjectController, DesignCloudSessionState } from '../providers/design-cloud-controller';
import { navigate as navigateCloud } from '../router';
import {
  exportProjectAsBrowserPdf,
  exportProjectAsBrowserPptx,
  exportProjectAsPrintPdf,
  isExportAbortError,
  type CloudBrowserExportProgress,
} from '../runtime/cloud-export';
import { sourceLooksLikeExportableDeck } from '../runtime/speaker-notes';
import { ShareTab } from './share/CloudSharePanel';
import { CloudDocument, type CloudLocateRequest, type CloudSlideRequest } from './cloud/CloudDocument';
import { CloudSpeakerNotes, type DirtySpeakerNotesMap } from './cloud/CloudSpeakerNotes';
import { CloudStudio, type CloudPanel } from './cloud/CloudStudio';
import { CloudVersionList } from './cloud/CloudVersionList';
import { DeleteImportedCopy } from './cloud/DeleteImportedCopy';
import { editorCopy } from './cloud/editor-copy';
import { migrationCopy } from './cloud/migration-copy';
import { workspaceReadOnlyCopy, workspaceReadOnlyMessage } from './cloud/workspace-readonly-copy';
import editorStyles from './cloud/CloudEditor.module.css';

export interface CloudEditorProps {
  controller: DesignCloudProjectController;
  state: DesignCloudSessionState;
  cloud: CloudProjectContext;
  fileName: string | null;
  onSelectFile: (path: string) => void;
  source: boolean;
  onSourceChange: (source: boolean) => void;
  comments: CloudCommentController;
  onReload: () => void;
  onLeaveRevoked?: () => void;
  onUnsavedNotesChange?: (dirty: boolean) => void;
  agentBusy?: boolean;
  commentsOpen?: boolean;
  onCommentsOpenChange?: (open: boolean) => void;
  onSendBatchToAi?: CloudCommentBatchSendHandler;
}

export type CloudExportFormat = 'html' | 'zip' | 'pdf' | 'print-pdf' | 'pptx';

export interface CloudExportItem {
  format: CloudExportFormat;
  visible: boolean;
  enabled: boolean;
  disabledReason?: 'deck-only' | 'html-only' | 'forbidden';
}

export function cloudExportMenuItems(
  capabilities: DesignProjectCapabilities,
  opts: { isHtml?: boolean; isMarkdown?: boolean; isDeck?: boolean } = {},
): CloudExportItem[] {
  const canExport = capabilities.canExport;
  const isHtml = opts.isHtml ?? true;
  const isMarkdown = opts.isMarkdown ?? false;
  const isDeck = opts.isDeck ?? false;
  const canRenderPdf = isHtml || isMarkdown;
  return [
    { format: 'html', visible: true, enabled: canExport, disabledReason: canExport ? undefined : 'forbidden' },
    { format: 'zip', visible: true, enabled: canExport, disabledReason: canExport ? undefined : 'forbidden' },
    {
      format: 'pdf',
      visible: true,
      enabled: canExport && canRenderPdf,
      disabledReason: !canExport ? 'forbidden' : !canRenderPdf ? 'html-only' : undefined,
    },
    {
      format: 'print-pdf',
      visible: canRenderPdf,
      enabled: canExport && canRenderPdf,
      disabledReason: !canExport ? 'forbidden' : !canRenderPdf ? 'html-only' : undefined,
    },
    {
      format: 'pptx',
      visible: true,
      enabled: canExport && isHtml && isDeck,
      disabledReason: !canExport ? 'forbidden' : !(isHtml && isDeck) ? 'deck-only' : undefined,
    },
  ];
}

async function triggerCloudDownload(
  client: DesignCloudClient,
  projectId: string,
  format: 'html' | 'zip',
  opts: { versionId?: string; filePath?: string; fallbackTitle: string },
) {
  const host = workbenchHost();
  const baseUrl = host?.apiPrefix ? `${host.apiPrefix}/api/design` : '/api/design';
  const params = new URLSearchParams({ format, workspaceId: client.workspaceId });
  if (opts.versionId) params.set('versionId', opts.versionId);
  if (opts.filePath) params.set('filePath', opts.filePath);
  const url = `${baseUrl}/projects/${encodeURIComponent(projectId)}/export?${params.toString()}`;
  const response = await fetch(url, { credentials: 'include' });
  if (!response.ok) {
    throw new DesignCloudApiError(response.status, 'EXPORT_FAILED', 'Export failed', false, false);
  }
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  const safeName = (opts.fallbackTitle || 'design').replace(/[^\w\-. ]+/g, '_').trim() || 'design';
  anchor.download = `${safeName}.${format}`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

export function CloudFileViewer(props: CloudEditorProps) {
  const {
    controller,
    state,
    cloud: { project, client },
    fileName,
    onReload,
    onLeaveRevoked,
    onUnsavedNotesChange,
    commentsOpen,
    onCommentsOpenChange,
    onSendBatchToAi,
    agentBusy = false,
  } = props;
  const { projectId, workspaceId, capabilities, currentVersionId, headRevision, filesManifest } = project;
  const { t, locale } = useI18n();
  const archived = project.projectMode === 'archived';
  const copy = migrationCopy[locale];
  const [conflict, busy, purged, discard, , , accessRevokedDraft] = editorCopy[locale];
  const revoked = Boolean(state.accessDenied);
  const host = workbenchHost();
  const companion = isCompanion(host);
  const [snapshotTheme, setSnapshotTheme] = useState(() =>
    companion && !host?.theme ? host?.snapshot?.().theme : undefined,
  );
  useEffect(() => {
    if (companion && !host?.theme) return host?.subscribe(next => setSnapshotTheme(next.theme));
  }, [companion, host]);
  const [fullscreen, setFullscreen] = useState(false);
  const embedded = companion && !fullscreen;
  const [panel, setPanel] = useState<CloudPanel | undefined>(commentsOpen ? 'comments' : undefined);
  const [annotateMode, setAnnotateMode] = useState(false);
  const [focusedCommentId, setFocusedCommentId] = useState<string | null>(null);
  const [brokenAnchorIds, setBrokenAnchorIds] = useState<Set<string>>(() => new Set());
  const [locateRequest, setLocateRequest] = useState<CloudLocateRequest | null>(null);
  const [slideRequest, setSlideRequest] = useState<CloudSlideRequest | null>(null);
  const slideSeqRef = useRef(0);
  const [speakerNotesByKey, setSpeakerNotesByKey] = useState<
    Record<string, { slideIndex: number; dirtyDrafts: DirtySpeakerNotesMap }>
  >({});
  const [history, setHistory] = useState<DesignVersionRecord[]>();
  const [version, setVersion] = useState<DesignVersionRecord>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [exportProgress, setExportProgress] = useState<CloudBrowserExportProgress | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const [detectedDeck, setDetectedDeck] = useState<boolean | null>(null);

  useEffect(() => () => {
    exportAbortRef.current?.abort();
    exportAbortRef.current = null;
  }, []);
  const { source, onSourceChange: setSource, onSelectFile } = props;
  const manifest: DesignManifestFile[] = version?.files_manifest ?? filesManifest;
  const path =
    manifest.find((file: DesignManifestFile) => file.path === fileName)?.path ??
    manifest.find((file: DesignManifestFile) => file.path === project.entryPath)?.path ??
    manifest[0]?.path;
  const activeExportPath = path && /\.(?:html?|md|markdown)$/i.test(path) ? path : project.entryPath;
  const exportIsHtml = /\.html?$/i.test(activeExportPath);
  const exportIsMarkdown = /\.(?:md|markdown)$/i.test(activeExportPath);
  const templateHintIsDeck = Boolean(project.templateId && /^(?:deck-|html-ppt-|fs-|hps-|ve-|frontend-slides|kami-deck|open-design-landing-deck)/i.test(project.templateId));
  const exportIsDeck = detectedDeck ?? templateHintIsDeck;
  const isZh = locale === 'zh-CN' || locale === 'zh-TW';

  useEffect(() => {
    controller.setViewingFile(!revoked && project.visibility === 'team' ? path : undefined);
    return () => controller.setViewingFile(undefined);
  }, [controller, path, project.visibility, revoked]);

  const notesStateKey = path ? (version ? `${projectId}:${path}:hist:${version.version_id}` : `${projectId}:${path}`) : '';
  const activeNotesState = (notesStateKey && speakerNotesByKey[notesStateKey]) || {
    slideIndex: 0,
    dirtyDrafts: {} as DirtySpeakerNotesMap,
  };
  const hasUnsavedNotes = !version && Object.keys(activeNotesState.dirtyDrafts).length > 0;
  const onUnsavedNotesChangeRef = useRef(onUnsavedNotesChange);
  onUnsavedNotesChangeRef.current = onUnsavedNotesChange;
  useEffect(() => {
    onUnsavedNotesChangeRef.current?.(hasUnsavedNotes);
  }, [hasUnsavedNotes]);
  useEffect(() => () => { onUnsavedNotesChangeRef.current?.(false); }, []);

  const dirty = state.hasUnsavedChanges || hasUnsavedNotes;
  const ahead = !!state.conflict || (state.hasUnsavedChanges && state.remoteHeadRevision !== headRevision);
  const versionId = version?.version_id ?? currentVersionId ?? undefined;
  const canAnnotateHtml = !archived && !version && Boolean(path && /\.html?$/i.test(path)) && capabilities.canComment;

  useEffect(() => {
    if (commentsOpen === undefined) return;
    if (commentsOpen) {
      setPanel('comments');
    } else {
      setPanel(prev => (prev === 'comments' ? undefined : prev));
      setAnnotateMode(false);
    }
  }, [commentsOpen]);

  useEffect(() => {
    if (source || !canAnnotateHtml) setAnnotateMode(false);
  }, [source, canAnnotateHtml]);

  useEffect(() => {
    if (panel !== 'notes') {
      setSlideRequest(null);
      return;
    }
    if (path && activeNotesState.slideIndex > 0) {
      setSlideRequest({
        filePath: path,
        slideIndex: activeNotesState.slideIndex,
        seq: ++slideSeqRef.current,
      });
    }
  }, [panel, path]);

  useEffect(() => {
    setSlideRequest(null);
  }, [path]);

  useEffect(() => {
    if (panel !== 'export' || !exportIsHtml || !activeExportPath) return;
    const abort = new AbortController();
    void client.readProjectFileText(projectId, activeExportPath, { versionId, signal: abort.signal }).then(
      html => {
        if (!abort.signal.aborted) {
          setDetectedDeck(sourceLooksLikeExportableDeck(html));
        }
      },
      () => {
        if (!abort.signal.aborted) setDetectedDeck(null);
      },
    );
    return () => abort.abort();
  }, [panel, exportIsHtml, activeExportPath, client, projectId, versionId, headRevision]);

  useEffect(() => {
    if (panel !== 'versions') return;
    const abort = new AbortController();
    setHistory(undefined);
    void controller.listVersions({ signal: abort.signal }).then(
      rows => {
        if (!abort.signal.aborted) setHistory(rows);
      },
      () => {
        if (!abort.signal.aborted) {
          setError(t('fileViewer.versions.loadFailed'));
          setHistory([]);
        }
      },
    );
    return () => abort.abort();
  }, [controller, panel, headRevision, t]);

  function canLeaveDocument() {
    if (revoked || pending || controller.mutating) return false;
    if (!dirty) return true;
    if (!window.confirm(discard)) return false;
    if (state.hasUnsavedChanges) controller.setDirty(false);
    if (notesStateKey && hasUnsavedNotes) {
      setSpeakerNotesByKey(prev => {
        const entry = prev[notesStateKey];
        if (!entry) return prev;
        return { ...prev, [notesStateKey]: { ...entry, dirtyDrafts: {} } };
      });
    }
    return true;
  }

  function selectFile(next: string) {
    if (next === path) return true;
    if (!manifest.some((file: DesignManifestFile) => file.path === next) || !canLeaveDocument()) return false;
    onSelectFile(next);
    setError('');
    return true;
  }

  function toggle(next: CloudPanel) {
    const resolved = panel === next ? undefined : next;
    setPanel(resolved);
    if (resolved !== 'comments') setAnnotateMode(false);
    onCommentsOpenChange?.(resolved === 'comments');
    setError('');
  }

  function toggleAnnotate() {
    if (annotateMode) {
      setAnnotateMode(false);
      return;
    }
    setSource(false);
    setPanel('comments');
    onCommentsOpenChange?.(true);
    setAnnotateMode(true);
    setError('');
  }

  async function run(action: () => Promise<unknown>, fallback: string, opts?: { includeErrorDetail?: boolean }) {
    setPending(true);
    setError('');
    try {
      await action();
    } catch (cause) {
      if (isExportAbortError(cause)) return;
      if (cause instanceof DesignCloudApiError && cause.code === 'REVISION_GC_PURGED') {
        setError(purged);
      } else if (opts?.includeErrorDetail && cause instanceof Error && cause.message.trim()) {
        setError(`${fallback}: ${cause.message.trim().slice(0, 160)}`);
      } else {
        setError(fallback);
      }
    } finally {
      setPending(false);
    }
  }

  function cancelBrowserExport() {
    exportAbortRef.current?.abort();
    exportAbortRef.current = null;
    setExportProgress(null);
  }

  function download(format: CloudExportFormat) {
    const filePath = activeExportPath;
    if (format === 'html' || format === 'zip') {
      void run(
        () =>
          triggerCloudDownload(client, projectId, format, {
            versionId,
            fallbackTitle: project.title,
            filePath,
          }),
        t('fileViewer.exportFailedTitle'),
      );
      return;
    }
    if (format === 'print-pdf') {
      void run(async () => {
        const result = await exportProjectAsPrintPdf({
          client,
          projectId,
          filePath,
          versionId,
          fallbackTitle: project.title,
        });
        if (!result.ok) {
          setError(
            isZh
              ? '浏览器拦截了打印弹窗，请允许此站点弹窗后重试。'
              : 'Popup blocked by browser. Allow pop-ups for this site and try again.',
          );
        }
      }, t('fileViewer.exportFailedTitle'));
      return;
    }
    void run(async () => {
      exportAbortRef.current?.abort();
      const abortController = new AbortController();
      exportAbortRef.current = abortController;
      setExportProgress({ done: 0, total: 1, phase: 'loading' });
      try {
        if (format === 'pdf') {
          await exportProjectAsBrowserPdf({
            client,
            projectId,
            filePath,
            versionId,
            fallbackTitle: project.title,
            signal: abortController.signal,
            onProgress: setExportProgress,
          });
        } else {
          await exportProjectAsBrowserPptx({
            client,
            projectId,
            filePath,
            versionId,
            fallbackTitle: project.title,
            signal: abortController.signal,
            onProgress: setExportProgress,
          });
        }
      } finally {
        if (exportAbortRef.current === abortController) {
          exportAbortRef.current = null;
        }
        setExportProgress(null);
      }
    }, t('fileViewer.exportFailedTitle'), { includeErrorDetail: true });
  }

  useEffect(() => {
    if (!revoked) return;
    setAnnotateMode(false);
    setPanel(prev => (prev === 'inspect' ? prev : undefined));
    onCommentsOpenChange?.(false);
  }, [revoked, onCommentsOpenChange]);

  const inspectable = !archived && !source && !!path && /\.html?$/i.test(path);
  function toggleFullscreen() {
    if (!fullscreen && !revoked && (!panel || (panel === 'inspect' && !inspectable))) {
      toggle(inspectable ? 'inspect' : 'versions');
    }
    setFullscreen(value => !value);
  }

  const [fileDrawer, setFileDrawer] = useState(false);
  const fullscreenToggle = useRef(toggleFullscreen);
  useEffect(() => {
    fullscreenToggle.current = toggleFullscreen;
  });
  useEffect(() => {
    if (!companion || !host?.registerFullscreenToggle) return;
    host.registerFullscreenToggle(() => fullscreenToggle.current());
    return () => host.registerFullscreenToggle?.(null);
  }, [companion, host]);
  const collapseNavigation = fullscreen || fileDrawer || (!!panel && (panel !== 'inspect' || inspectable));
  useEffect(() => {
    if (companion) host?.onCompanionEvent?.({ type: 'layout', fullscreen, collapseNavigation });
  }, [companion, host, fullscreen, collapseNavigation]);
  useEffect(
    () => () => {
      if (companion) host?.onCompanionEvent?.({ type: 'layout', fullscreen: false, collapseNavigation: false });
    },
    [companion, host],
  );
  useEffect(() => {
    if (!companion || !collapseNavigation) return;
    host?.onRequestHostSidebarCollapse?.(true);
    return () => host?.onRequestHostSidebarCollapse?.(false);
  }, [companion, host, collapseNavigation]);
  useEffect(() => {
    if (!companion || !fullscreen) return;
    host?.onToggleFullscreen?.(true);
    return () => host?.onToggleFullscreen?.(false);
  }, [companion, host, fullscreen]);

  const showSidePanel = Boolean(
    panel && panel !== 'inspect' && !revoked && !(archived && (panel === 'comments' || panel === 'share')),
  );

  return (
    <CloudStudio
      {...props}
      onFilesOpenChange={setFileDrawer}
      embedded={embedded}
      companion={companion}
      theme={host?.theme ?? (companion ? snapshotTheme : undefined)}
      onToggleFullscreen={companion ? toggleFullscreen : undefined}
      onReload={() => {
        if (!controller.mutating) onReload();
      }}
      path={path}
      manifest={manifest}
      panel={panel}
      toggle={toggle}
      annotate={annotateMode}
      onAnnotate={canAnnotateHtml ? toggleAnnotate : undefined}
      dirty={dirty}
      pending={pending}
      revoked={revoked}
      historical={!!version}
      onSelectFile={selectFile}
      notices={
        <>
          {archived && (
            <div className={`${editorStyles.row} ${editorStyles.notice}`} data-testid="archived-project-banner">
              <strong>{copy.banner}</strong>
              {capabilities.canExport && (
                <StudioButton
                  size="xs"
                  variant="secondary"
                  type="button"
                  data-testid="archived-download-zip-button"
                  disabled={pending}
                  onClick={() => download('zip')}
                >
                  {copy.zip}
                </StudioButton>
              )}
              <DeleteImportedCopy
                client={client}
                project={project}
                onDeleted={() => navigateCloud({ kind: 'home', view: 'projects' })}
              />
            </div>
          )}
          {revoked && (
            <div role="alert" className={editorStyles.notice} data-testid="cloud-access-revoked-banner">
              {accessRevokedDraft}
              {onLeaveRevoked && (
                <StudioButton size="xs" variant="secondary" type="button" onClick={onLeaveRevoked}>
                  {t('project.backToProjects')}
                </StudioButton>
              )}
            </div>
          )}
          {!revoked && !archived && props.cloud.workspaceReadOnly && (
            <div role="status" className={`${editorStyles.row} ${editorStyles.notice}`} data-testid="cloud-editor-readonly-banner">
              <span>
                {workspaceReadOnlyMessage(locale, {
                  readOnly: true,
                  billingFrozen: Boolean(props.cloud.workspaceBillingFrozen),
                  canManageBilling: Boolean(props.cloud.canManageBilling),
                })}
              </span>
              {props.cloud.workspaceBillingUrl && (
                <a href={props.cloud.workspaceBillingUrl} target="_blank" rel="noopener noreferrer">
                  {workspaceReadOnlyCopy(locale).manageBilling}
                </a>
              )}
            </div>
          )}
          {!revoked && ahead && (
            <div role="alert" className={editorStyles.notice}>
              {conflict}{' '}
              <StudioButton size="xs" variant="secondary" onClick={onReload}>
                {t('fileViewer.reload')}
              </StudioButton>
            </div>
          )}
          {!revoked && state.busy && (
            <div role="alert" className={editorStyles.notice}>
              {busy}
            </div>
          )}
          {error && (
            <div role="alert" className={editorStyles.notice}>
              {error}
            </div>
          )}
          {version && (
            <div className={`${editorStyles.row} ${editorStyles.version}`}>
              <strong>{t('fileViewer.versions.versionLabel', { version: version.shelf_revision })}</strong>
              <span>{t('critiqueTheater.readOnly')}</span>
              <StudioButton
                size="xs"
                variant="secondary"
                disabled={pending}
                onClick={() => {
                  setVersion(undefined);
                  setError('');
                }}
              >
                {t('fileViewer.versions.current')}
              </StudioButton>
              {!revoked && capabilities.canRestoreVersion && project.projectMode === 'editable' && (
                <StudioButton
                  size="xs"
                  variant="secondary"
                  disabled={pending || dirty || agentBusy || state.remoteHeadRevision !== headRevision}
                  onClick={() =>
                    void run(async () => {
                      await controller.restoreVersion(version.version_id);
                      setVersion(undefined);
                    }, t('fileViewer.versions.restoreFailed'))
                  }
                >
                  {t('fileViewer.versions.restore')}
                </StudioButton>
              )}
            </div>
          )}
        </>
      }
    >
      {path && (
        <CloudDocument
          key={JSON.stringify([path, version?.version_id, version ? 'history' : (state.documentRevision ?? headRevision)])}
          {...props}
          path={path}
          manifest={manifest}
          versionId={versionId}
          historical={!!version}
          inspect={!archived && panel === 'inspect'}
          staticPreview={panel === 'notes' || panel === 'comments' || Boolean(locateRequest)}
          annotate={canAnnotateHtml && annotateMode}
          focusedCommentId={focusedCommentId}
          locateRequest={locateRequest}
          slideRequest={panel === 'notes' ? slideRequest : null}
          onBrokenAnchorsChange={setBrokenAnchorIds}
          onPinClick={commentId => {
            setFocusedCommentId(commentId);
            setPanel('comments');
            onCommentsOpenChange?.(true);
          }}
        />
      )}
      {showSidePanel && (
        <aside className={editorStyles.panel}>
          {panel && panel !== 'comments' && (
            <div className={editorStyles.visualHeader}>
              <strong>
                {panel === 'versions'
                  ? t('fileViewer.versions.title')
                  : panel === 'notes'
                    ? t('fileViewer.speakerNotes')
                    : panel === 'export'
                      ? t('pluginsHome.facet.export')
                      : t('common.share')}
              </strong>
              <StudioButton
                variant="ghost"
                size="xs"
                icon={<RiCloseLine />}
                aria-label={t('common.close')}
                onClick={() => toggle(panel)}
              />
            </div>
          )}
          {panel === 'comments' && !archived && (
            <CloudCommentStream
              comments={props.comments}
              workspaceId={workspaceId}
              projectId={projectId}
              headRevision={headRevision}
              currentFilePath={path}
              canLocateFile={target => manifest.some((file: DesignManifestFile) => file.path === target && /\.html?$/i.test(target))}
              canWrite={capabilities.canWrite}
              agentBusy={agentBusy}
              focusedCommentId={focusedCommentId}
              brokenAnchorIds={brokenAnchorIds}
              onFocusComment={setFocusedCommentId}
              annotateMode={canAnnotateHtml && annotateMode && !source}
              onStartAnnotate={
                canAnnotateHtml
                  ? () => {
                      setSource(false);
                      setAnnotateMode(true);
                    }
                  : undefined
              }
              onClose={() => {
                setPanel(undefined);
                setAnnotateMode(false);
                onCommentsOpenChange?.(false);
              }}
              onSendBatchToAi={
                host?.onSendToSuperAgent
                  ? async batch => {
                      const attachments = designAttachments(batch, host.apiPrefix);
                      const result = await host.onSendToSuperAgent?.(attachments);
                      const sent = result === 'sent' || result === true;
                      return { handled: sent || result === 'attached', markPendingReview: sent };
                    }
                  : onSendBatchToAi
              }
              onLocateComment={row => {
                const targetFilePath = row.filePath || path || '';
                if (!selectFile(targetFilePath)) return;
                setFocusedCommentId(row.commentId);
                setSource(false);
                const meta = readCloudCommentAnchorMeta(row);
                if (meta.selector && meta.selector !== 'body' && targetFilePath) {
                  setLocateRequest({
                    commentId: row.commentId,
                    filePath: targetFilePath,
                    selector: meta.selector,
                    elementId: meta.elementId,
                    seq: Date.now(),
                  });
                }
              }}
            />
          )}
          {panel === 'notes' && !archived && path && (
            <CloudSpeakerNotes
              client={client}
              controller={controller}
              projectId={projectId}
              filePath={path}
              headRevision={headRevision}
              versionId={versionId}
              historical={!!version}
              readOnly={revoked || !!version || !capabilities.canWrite || Boolean(props.cloud.workspaceReadOnly)}
              slideIndex={activeNotesState.slideIndex}
              onSlideIndexChange={nextIndex => {
                if (!notesStateKey) return;
                setSpeakerNotesByKey(prev => {
                  const cur = prev[notesStateKey] ?? { slideIndex: 0, dirtyDrafts: {} };
                  if (cur.slideIndex === nextIndex) return prev;
                  return { ...prev, [notesStateKey]: { ...cur, slideIndex: nextIndex } };
                });
              }}
              dirtyDrafts={activeNotesState.dirtyDrafts}
              onDirtyDraftsChange={updater => {
                if (!notesStateKey) return;
                setSpeakerNotesByKey(prev => {
                  const cur = prev[notesStateKey] ?? { slideIndex: 0, dirtyDrafts: {} };
                  const nextDrafts = typeof updater === 'function' ? updater(cur.dirtyDrafts) : updater;
                  return { ...prev, [notesStateKey]: { ...cur, dirtyDrafts: nextDrafts } };
                });
              }}
              onSlideChange={slideIndex => {
                setSlideRequest({
                  filePath: path,
                  slideIndex,
                  seq: ++slideSeqRef.current,
                });
              }}
            />
          )}
          {panel === 'versions' && (
            <CloudVersionList
              history={history}
              versionId={versionId}
              disabled={pending}
              memberId={client.workspaceMemberId}
              authors={props.comments.comments}
              onSelect={row => {
                if (versionId === row.version_id || !canLeaveDocument()) return;
                setError('');
                setVersion(row.version_id === currentVersionId ? undefined : row);
              }}
            />
          )}
          {panel === 'export' && (
            <div className={editorStyles.exportList} data-testid="cloud-export-panel">
              {exportProgress && (
                <div role="status" className={`${editorStyles.row} ${editorStyles.exportHint}`} data-testid="cloud-export-progress">
                  <span>
                    {exportProgress.phase === 'loading'
                      ? (isZh ? '正在准备页面资源…' : 'Preparing export assets…')
                      : exportProgress.phase === 'packaging'
                        ? (isZh ? '正在打包导出文件…' : 'Packaging export file…')
                        : exportProgress.total > 1
                          ? (isZh
                            ? `正在渲染第 ${Math.min(exportProgress.done + 1, exportProgress.total)} / ${exportProgress.total} 页…`
                            : `Rendering page ${Math.min(exportProgress.done + 1, exportProgress.total)} / ${exportProgress.total}…`)
                          : (isZh ? '正在渲染页面…' : 'Rendering page…')}
                  </span>
                  <StudioButton
                    size="xs"
                    variant="ghost"
                    type="button"
                    data-testid="cloud-export-cancel"
                    onClick={cancelBrowserExport}
                  >
                    {isZh ? '取消' : 'Cancel'}
                  </StudioButton>
                </div>
              )}
              {cloudExportMenuItems(capabilities, {
                isHtml: exportIsHtml,
                isMarkdown: exportIsMarkdown,
                isDeck: exportIsDeck,
              }).map(({ format, visible, enabled, disabledReason }) => {
                if (
                  !visible ||
                  (archived && !((format === 'html' && /\.html?$/i.test(project.entryPath)) || format === 'zip'))
                ) {
                  return null;
                }
                const label = format === 'print-pdf'
                  ? (isZh ? '打印 / 矢量 PDF' : 'Print / Vector PDF')
                  : format.toUpperCase();
                const hint = disabledReason === 'deck-only'
                  ? (isZh ? '仅演示文稿 (PPT) 支持导出 PPTX' : 'Available for slide decks only')
                  : disabledReason === 'html-only'
                    ? (isZh ? '仅 HTML / Markdown 页面支持导出 PDF' : 'Available for HTML and Markdown files only')
                    : format === 'print-pdf'
                      ? (isZh ? '文字可选中，支持外链字体与复杂样式' : 'Selectable text, external fonts & full CSS')
                      : undefined;
                return (
                  <div key={format} className={editorStyles.exportItem}>
                    <StudioButton
                      size="sm"
                      variant="ghost"
                      icon={<RiDownloadLine />}
                      data-testid={`cloud-export-${format}`}
                      disabled={!enabled || pending}
                      title={hint}
                      onClick={() => download(format)}
                    >
                      {label}
                    </StudioButton>
                    {hint && <span className={editorStyles.exportHint}>{hint}</span>}
                  </div>
                );
              })}
            </div>
          )}
          {!archived && panel === 'share' && (
            <ShareTab
              t={t}
              cloudShare={{
                client,
                projectId,
                capabilities,
                currentRevision: headRevision,
                currentVersionId,
                workspaceReadOnly: props.cloud.workspaceReadOnly,
              }}
              copyShareLink={async url => {
                await navigator.clipboard.writeText(url);
                return true;
              }}
            />
          )}
        </aside>
      )}
    </CloudStudio>
  );
}
