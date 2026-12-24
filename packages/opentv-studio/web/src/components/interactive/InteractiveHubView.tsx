import { getInteractiveShareCopy } from '@/i18n/interactive-share';
import { getInteractiveStudioCopy } from '@/i18n/interactive-studio';
import { use, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { Dropdown, DropdownContent, DropdownItem, DropdownSeparator, DropdownTrigger } from 'open-design-ui/dropdown';
import RiMoreLine from 'open-design-ui/icons/more-line';
import RiAddLine from 'open-design-ui/icons/add-line';
import RiFolderFill from 'open-design-ui/icons/folder-fill';
import RiCloseLine from 'open-design-ui/icons/close-line';
import { Dialog } from '@base-ui/react/dialog';
import { api } from '@/api/client';
import { RecentProjectTrack } from '../home/RecentProjects';
import { PortalContainer } from '../../productRoot';
import { useI18n } from '../../store/useI18n';
import { defaultProjectCover, useProjectCovers } from '../home/CardCover';
import { ScriptComposerControls } from './ScriptComposerControls';
import RiFileTextLine from 'open-design-ui/icons/file-text-line';
import RiPlayFill from 'open-design-ui/icons/play-fill';
import RiGitBranchLine from 'open-design-ui/icons/git-branch-line';
import RiUploadLine from 'open-design-ui/icons/upload-line';
import RiDeleteBinLine from 'open-design-ui/icons/delete-bin-line';
import RiFileCopyLine from 'open-design-ui/icons/file-copy-line';
import RiRefreshLine from 'open-design-ui/icons/refresh-line';
import RiShareForwardLine from 'open-design-ui/icons/share-forward-line';
import { getLocalizedInteractiveTemplates, localizeInteractiveTemplateMeta } from '@shared/interactive-templates';
import type { InteractiveStoryDocument, InteractiveStorySummary, InteractiveTemplateMeta } from '@shared/interactive-types';
import { InteractiveShareModal } from './InteractiveShareModal';
import { normalizeTrackingTemplateId } from '@shared/tracking-config';
import { interactiveApi } from '@/api/interactive';
import { SelectDropdown } from '@/components/common/SelectDropdown';
import { LazyStyle } from '../common/LazyStyle';
import interactiveCss from './interactive.css?inline';
import interactiveHubCss from './interactive-hub.css?inline';
import { buildWorkspacePath } from '@/router/paths';
import { useAppStore } from '@/store/useAppStore';
import { trackUiClick } from '@/tracking/tracert';
import { difficultyLabels, TemplateTopologyPreview } from './TemplateTopologyPreview';
import { deriveInteractiveHubStoriesState } from './interactiveHubState';

const row: CSSProperties = { display: 'flex', gap: 'var(--od-space-10)', alignItems: 'center', flexWrap: 'wrap' };
const grid: CSSProperties = { display: 'grid', gap: 'var(--od-space-16)', gridTemplateColumns: 'repeat(auto-fit,minmax(min(320px,100%),1fr))' };
const panel: CSSProperties = { display: 'grid', gap: 'var(--od-space-12)', alignContent: 'start', padding: 'var(--od-space-20)',
  background: 'var(--otv-surface-1)', border: '1px solid var(--otv-border-subtle)', borderRadius: 'var(--otv-radius-lg)' };

export function ScriptImport({ zh, busy, onImport, composer }: {
  zh: boolean;
  busy: boolean;
  onImport: (scriptText: string, title?: string, aspectRatio?: '16:9' | '9:16') => void;
  composer?: boolean;
}) {
  const { hub } = getInteractiveStudioCopy(zh);
  const fileInput = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [reading, setReading] = useState(false);
  const [error, setError] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const send = useRef<HTMLButtonElement>(null);
  const picker = (
    <input ref={fileInput} data-testid="interactive-script-file" type="file" hidden accept=".txt,.md,.markdown,text/plain,text/markdown"
        onChange={async event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (!file) return;
          setReading(true);
          setError(false);
          try {
            const content = await file.text();
            if (!content.trim()) { setError(true); return; }
            setText(content);
            setTitle(file.name.replace(/\.[^.]+$/, ''));
          } catch {
            setError(true);
          } finally {
            setReading(false);
          }
        }} />
  );
  if (composer) {
    const disabled = busy || reading;
    return (
      <header className="otv-ig-composer otv-home-agent-inner" aria-label={hub.title}>
        <div className="otv-composer-card">
          {picker}
          <div className="otv-source-row">
            <div className="otv-source-actions">
              <div className="otv-script-slot">
                <Button type="button" variant="plain" className="otv-source-tile" disabled={disabled}
                  title={title || hub.chooseFile + ' (.txt, .md)'} onClick={() => fileInput.current?.click()}>
                  <RiFileTextLine size={19} aria-hidden="true" />
                  <span>{title || hub.importScript}</span>
                </Button>
              </div>
            </div>
            <div className="otv-source-text">
              <textarea ref={editor} data-testid="interactive-script-text" rows={1} aria-label={hub.script}
                placeholder={hub.composerHint} disabled={disabled} value={text}
                onChange={event => {
                  setText(event.target.value);
                  if (!event.target.value.trim()) setTitle('');
                  setError(false);
                }}
                onKeyDown={event => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    send.current?.click();
                  }
                }} />
              {error && <span role="alert">{hub.fileError}</span>}
            </div>
          </div>
          <ScriptComposerControls zh={zh} disabled={disabled} text={text} title={title} editor={editor} send={send}
            pick={() => fileInput.current?.click()} update={value => { setText(value); setError(false); }} onImport={onImport} />
        </div>
      </header>
    );
  }
  return (
    <div className="otv-ig-script" style={{ display: 'grid', gap: 'var(--od-space-12)' }}>
      <h3>{hub.importScript}</h3>
      {picker}
      <textarea className="otv-ig-textarea" data-testid="interactive-script-text" rows={5}
        aria-label={hub.script} disabled={reading || busy} value={text}
        onChange={event => setText(event.target.value)}
        placeholder={hub.scriptExample} />
      {error && <span role="alert">{hub.fileError}</span>}
      <div style={row}>
        <Button variant="secondary" icon={<RiUploadLine />} disabled={busy || reading} onClick={() => fileInput.current?.click()}>
          {hub.chooseFile}
        </Button>
        <Button data-testid="interactive-import-script" icon={<RiGitBranchLine />} disabled={busy || reading || !text.trim()}
          onClick={() => onImport(text.trim(), title || undefined)}>{hub.buildTree}</Button>
      </div>
    </div>
  );
}

function TemplateLibrary({ zh, busy, creatingTemplateId, templates: catalog, refreshing, onRefresh, onCreate }: {
  zh: boolean;
  busy: boolean;
  creatingTemplateId: string | null;
  templates: InteractiveTemplateMeta[];
  refreshing: boolean;
  onRefresh: () => void;
  onCreate: (id: string) => void;
}) {
  const { hub } = getInteractiveStudioCopy(zh);
  const [kind, setKind] = useState('');
  const [category, setCategory] = useState('');
  const [difficulty, setDifficulty] = useState('');
  const [ratio, setRatio] = useState('');
  const categories = new Set(catalog.flatMap(item => item.category ? [item.category] : []));
  const templates = catalog.filter(item =>
    (!kind || kind === (item.kind ?? 'playable')) && (!category || category === item.category)
    && (!difficulty || difficulty === (item.difficulty ?? 'beginner')) && (!ratio || ratio === item.aspectRatio));
  const allTypesLabel = zh ? '全部类型' : 'All types';
  const allCategoriesLabel = zh ? '全部分类' : 'All categories';
  function pills(label: string, options: Record<string, string>, value: string, select: (id: string) => void) {
    return <div role="group" aria-label={label} style={{ ...row, gap: 'var(--od-space-6)' }}>
      {Object.entries(options).map(([id, text]) => <Button key={id} size="sm" variant={value === id ? 'secondary' : 'ghost'}
        aria-pressed={value === id} onClick={() => select(id)} style={{ borderRadius: 'var(--otv-radius-pill)' }}>
        {text}
      </Button>)}
    </div>;
  }
  return <section className="otv-ig-stack">
    <div className="otv-projects-heading" style={row}>
      <strong role="heading" aria-level={2}>{hub.templates}</strong>
      <Button size="sm" variant="ghost" icon={<RiRefreshLine />} data-testid="interactive-refresh-templates"
        disabled={refreshing || busy} onClick={onRefresh}>
        {hub.refreshTemplates}
      </Button>
    </div>
    <div style={{ ...row, justifyContent: 'space-between' }}>
      {pills(hub.type, { '': allTypesLabel, playable: hub.samples, skeleton: hub.skeletons }, kind, setKind)}
      <div style={row}>
        <SelectDropdown variant="outline" ariaLabel={hub.difficulty} value={difficulty} onValueChange={setDifficulty}
          options={[{ value: '', label: hub.allLevels }, ...Object.entries(difficultyLabels(zh)).map(([value, label]) => ({ value, label }))]} />
        <SelectDropdown variant="outline" ariaLabel={hub.ratio} value={ratio} onValueChange={setRatio}
          options={[{ value: '', label: hub.allRatios }, { value: '16:9', label: '16:9' }, { value: '9:16', label: '9:16' }]} />
      </div>
    </div>
    {categories.size > 0 && pills(hub.category, { '': allCategoriesLabel, ...Object.fromEntries(Array.from(categories, name => [name, name])) }, category, setCategory)}
    {!templates.length && <div className="otv-ig-empty" role="status">
      {hub.noMatches}
      <Button size="sm" variant="ghost" onClick={() => { setKind(''); setCategory(''); setDifficulty(''); setRatio(''); }}>
        {hub.clearFilters}
      </Button>
    </div>}
    <div className="otv-ig-templates" style={{ ...grid, gridTemplateColumns: 'repeat(auto-fill,minmax(min(320px,100%),1fr))' }}>
      {templates.map(template => {
        const isLoadingThis = creatingTemplateId === template.id && template.hasRealVideo;
        return (
          <article key={template.id} className="otv-ig-card" style={{ ...panel, padding: 'var(--od-space-16)' }}>
            <TemplateTopologyPreview template={template} zh={zh} />
            <div style={row}>
              <h3>{template.title}</h3>
              {template.category && <span className="otv-ig-chip">{template.category}</span>}
            </div>
            <p>{template.description}</p>
            <div className="otv-ig-stack">
              <span>{hub.templateStats(template)}</span>
              <small>{template.tags.join(' · ')}</small>
            </div>
            <Button variant="secondary" data-testid={`interactive-template-${template.id}`} disabled={busy} onClick={() => onCreate(template.id)}>
              {isLoadingThis ? hub.downloadingTemplate : template.kind === 'skeleton' ? hub.useTemplate : hub.trySample}
            </Button>
          </article>
        );
      })}
    </div>
  </section>;
}

export function InteractiveHubView() {
  const locale = useAppStore(state => state.locale);
  const standalone = useAppStore(state => state.standalone);
  const { hub, isZh: zh } = getInteractiveStudioCopy(locale);
  const shareCopy = getInteractiveShareCopy(locale);
  const projects = useAppStore(state => state.projects);
  const createProject = useAppStore(state => state.createProject);
  const deleteProject = useAppStore(state => state.deleteProject);
  const pushToast = useAppStore(state => state.pushToast);
  const navigate = useNavigate();
  const [stories, setStories] = useState<InteractiveStorySummary[]>();
  const [templates, setTemplates] = useState<InteractiveTemplateMeta[]>(() => getLocalizedInteractiveTemplates(locale));
  const [refreshingTemplates, setRefreshingTemplates] = useState(false);
  const [creatingTemplateId, setCreatingTemplateId] = useState<string | null>(null);
  const [shareTarget, setShareTarget] = useState<{ projectId: string; story: InteractiveStoryDocument } | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const templateReqSeq = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const {
    storiesLoading,
  } = deriveInteractiveHubStoriesState(stories, loadError);
  useEffect(() => {
    let cancelled = false;
    setLoadError(false);
    interactiveApi.listAllStories().then(result => {
      if (!cancelled) setStories(result.stories);
    }).catch(() => { if (!cancelled) setLoadError(true); });
    return () => { cancelled = true; };
  }, [reload]);

  useEffect(() => {
    setTemplates(getLocalizedInteractiveTemplates(locale));
    const reqId = ++templateReqSeq.current;
    interactiveApi.listTemplates({ locale }).then(result => {
      if (mounted.current && reqId === templateReqSeq.current && result.templates.length > 0) {
        setTemplates(result.templates.map(item => localizeInteractiveTemplateMeta(item, locale)));
      }
    }).catch(() => {
      // fail-open: keep bundled built-in interactive templates if catalog fetch fails.
      return undefined;
    });
  }, [locale]);

  function refreshTemplates() {
    if (refreshingTemplates) return;
    const reqId = ++templateReqSeq.current;
    setRefreshingTemplates(true);
    interactiveApi.listTemplates({ locale, refresh: true }).then(result => {
      if (!mounted.current || reqId !== templateReqSeq.current) return;
      if (result.templates.length > 0) {
        setTemplates(result.templates.map(item => localizeInteractiveTemplateMeta(item, locale)));
      }
      if (result.syncError) pushToast(result.syncError, 'error');
    }).catch(error => {
      if (!mounted.current || reqId !== templateReqSeq.current) return;
      pushToast(error instanceof Error ? error.message : hub.operationFailed, 'error');
    }).finally(() => {
      if (mounted.current) setRefreshingTemplates(false);
    });
  }

  function open(owner: string, id: string, play = false, canvasId?: string) {
    const params = new URLSearchParams({ story: id });
    if (play) {
      params.set('mode', 'play');
      trackUiClick('interactive', 'play_story', { work_id: owner, trigger: 'hub' });
    }
    void navigate(`${buildWorkspacePath(owner, 'interactive', canvasId)}?${params}`);
  }
  async function run(operation: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await operation();
    } catch (error) {
      pushToast(error instanceof Error ? error.message : hub.operationFailed, 'error');
    } finally {
      setBusy(false);
    }
  }
  function create(body: Parameters<typeof interactiveApi.createStory>[1]) {
    const trackedTemplateId = body.templateId ? normalizeTrackingTemplateId(body.templateId, true) : undefined;
    trackUiClick('interactive', 'create_story', {
      option_value: body.mode,
      ...(trackedTemplateId ? { template_id: trackedTemplateId } : {}),
      trigger: 'hub',
    });
    void run(async () => {
      setCreatingTemplateId(body.templateId ?? null);
      let ownerId: string | null = null;
      try {
        const template = templates.find(item => item.id === body.templateId);
        const owner = await createProject({
          name: template?.title ?? body.title ?? hub.untitled,
          aspectRatio: template?.aspectRatio ?? body.aspectRatio ?? '16:9', launchAgent: false,
        });
        ownerId = owner.id;
        const { story } = await interactiveApi.createStory(owner.id, body);
        ownerId = null;
        open(owner.id, story.id);
      } catch (error) {
        if (ownerId) {
          await deleteProject(ownerId).catch(() => {
            // fail-open: preserve original creation failure if empty-project rollback fails.
            return false;
          });
        }
        throw error;
      } finally {
        setCreatingTemplateId(null);
      }
    });
  }
  const t = useI18n();
  const portal = use(PortalContainer);
  const covers = useProjectCovers(projects);
  const [expanded, setExpanded] = useState(false);
  const [canvasOpen, setCanvasOpen] = useState(false);
  const activeProjectId = useAppStore(state => state.activeProjectId);
  const [projectId, setProjectId] = useState(activeProjectId);
  const [canvasId, setCanvasId] = useState('');
  const project = projects.find(item => item.id === projectId) ?? projects[0];
  const [loaded, setLoaded] = useState<{ id: string; canvases: { id: string; name: string }[] }>();
  const remoteId = canvasOpen && project && !project.canvases.length ? project.id : undefined;
  useEffect(() => {
    if (!remoteId) return;
    let cancelled = false;
    setLoaded(undefined);
    void api.listCanvases(remoteId).then(docs => {
      if (!cancelled) setLoaded({ id: remoteId, canvases: docs.map(({ id, name }) => ({ id, name })) });
    }).catch(() => {
      if (cancelled) return;
      setLoaded({ id: remoteId, canvases: [] });
      pushToast(hub.operationFailed, 'error');
    });
    return () => { cancelled = true; };
  }, [remoteId, pushToast, hub.operationFailed]);
  const canvases = remoteId ? (loaded?.id === remoteId ? loaded.canvases : []) : project?.canvases ?? [];
  const canvas = canvases.find(item => item.id === (canvasId || project?.activeCanvasId)) ?? canvases[0];
  const films = [...(stories ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((item, index) => {
    const sources = covers.get(item.projectId) ?? [defaultProjectCover(index)];
    const status = item.publishable ? hub.ready : item.errorCount ? hub.issues(item.errorCount) : hub.reviewNeeded;
    return {
      id: `${item.projectId}:${item.id}`,
      name: item.title.trim() || hub.untitled,
      updatedAt: item.updatedAt,
      sources: item.coverUrl ? [item.coverUrl, ...sources] : sources,
      details: `${hub.filmStats(item)} · ${status}`,
      onOpen: () => open(item.projectId, item.id),
      disabled: busy,
      loading: false,
      testId: `interactive-story-${item.id}`,
      actions: (
        <div className="otv-film-menu">
          <Dropdown>
            <DropdownTrigger render={<IconButton size="sm" variant="ghost" icon={<RiMoreLine />} disabled={busy}
              aria-label={t.workspace.moreActions} title={t.workspace.moreActions} data-testid={`interactive-more-${item.id}`} />} />
            <DropdownContent container={portal} placement="bottom-end" positionerClassName="otv-od-positioner">
              <DropdownItem icon={<RiPlayFill />} data-testid={`interactive-play-${item.id}`}
                onClick={() => open(item.projectId, item.id, true)}>{hub.playNow}</DropdownItem>
              {standalone && <DropdownItem icon={<RiShareForwardLine />} disabled={busy}
                data-testid={`interactive-share-${item.id}`}
                onClick={() => void run(async () => {
                  trackUiClick('interactive', 'share_story', { work_id: item.projectId, option_value: 'open', trigger: 'hub' });
                  const loaded = await interactiveApi.getStory(item.projectId, item.id);
                  setShareTarget({ projectId: item.projectId, story: loaded.story });
                })}
              >{shareCopy.manageShare}</DropdownItem>}
              {standalone && item.share?.status === 'published' && item.share.url && (
                <DropdownItem
                  icon={<RiFileCopyLine />}
                  disabled={busy}
                  aria-label={shareCopy.copyQuickLink}
                  title={shareCopy.copyQuickLink}
                  data-testid={`interactive-copy-share-${item.id}`}
                  onClick={() => {
                    const url = item.share?.url;
                    if (!url) return;
                    trackUiClick('interactive', 'share_story', { work_id: item.projectId, option_value: 'copy', trigger: 'hub' });
                    if (!navigator.clipboard?.writeText) {
                      pushToast(shareCopy.copyFailed, 'error');
                      return;
                    }
                    void navigator.clipboard.writeText(url).then(
                      () => pushToast(shareCopy.copied, 'success'),
                      () => pushToast(shareCopy.copyFailed, 'error'),
                    );
                  }}
                >{shareCopy.copyQuickLink}</DropdownItem>
              )}
              {standalone && <DropdownSeparator />}
              <DropdownItem icon={<RiDeleteBinLine />} disabled={busy} aria-label={hub.deleteFilm}
                data-testid={`interactive-delete-${item.id}`} onClick={() => {
                  if (!window.confirm(hub.confirmDelete(item.title))) return;
                  void run(async () => {
                    await interactiveApi.deleteStory(item.projectId, item.id);
                    setStories(previous => previous?.filter(story => story.id !== item.id || story.projectId !== item.projectId));
                  });
                }}>{hub.deleteFilm}</DropdownItem>
            </DropdownContent>
          </Dropdown>
        </div>
      ),
    };
  });
  const myStoriesSection = (
    <section className="otv-home-hero-grid" data-projects={Math.max(2, films.length)} aria-busy={storiesLoading || undefined}>
      <div className="otv-projects-heading">
        <strong>{t.home.recentProjects}</strong>
        <Button size="sm" variant="plain" style={{ visibility: films.length ? 'visible' : 'hidden' }}
          aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? hub.collapse : t.home.viewAllProjects + ' ›'}
        </Button>
      </div>
      <Button variant="plain" className="otv-hero-card otv-hero-card--canvas" disabled={busy}
        data-testid="interactive-create-blank" onClick={() => create({ mode: 'blank' })}>
        <span className="otv-hero-plus-tile" aria-hidden="true"><RiAddLine size={22} /></span>
        <span className="otv-hero-title">{hub.newFilm}</span>
      </Button>
      <Button variant="plain" className="otv-hero-card otv-hero-card--import" disabled={busy}
        data-testid="interactive-open-canvas" onClick={() => setCanvasOpen(true)}>
        <span className="otv-hero-folder-icon" aria-hidden="true"><RiFolderFill size={32} /><span className="otv-hero-folder-sheets" /></span>
        <span className="otv-hero-title">{hub.importCanvas}</span>
      </Button>
      {films.length > 0 && <RecentProjectTrack items={films} expanded={expanded} label={t.home.recentProjects} />}
      {loadError && <Button variant="outline" onClick={() => setReload(reload + 1)}>{hub.loadFailed}</Button>}
    </section>
  );
  return (
    <div className="otv-ig-hub" data-testid="interactive-hub">
      <LazyStyle id="interactive" css={interactiveCss} />
      <LazyStyle id="interactive-hub" css={interactiveHubCss} />
      <ScriptImport zh={zh} busy={busy} composer
        onImport={(scriptText, title, aspectRatio) => create({ mode: 'script', scriptText, title, aspectRatio })} />
      <div className="otv-ig-hub-body">
        {myStoriesSection}
        <TemplateLibrary zh={zh} busy={busy} creatingTemplateId={creatingTemplateId} templates={templates}
          refreshing={refreshingTemplates} onRefresh={refreshTemplates}
          onCreate={templateId => create({ mode: 'template', templateId })} />
      </div>
      <Dialog.Root open={canvasOpen} onOpenChange={setCanvasOpen}>
        <Dialog.Portal container={portal}>
          <Dialog.Viewport className="otv-modal-backdrop">
            <Dialog.Popup className="otv-modal otv-source-modal">
              <div className="otv-modal-header">
                <Dialog.Title className="otv-modal-title">{hub.importExisting}</Dialog.Title>
                <Dialog.Close render={<IconButton variant="ghost" size="sm" aria-label={t.app.close} icon={<RiCloseLine size={16} />} />} />
              </div>
              <div className="otv-source-body">
                <SelectDropdown
                  testId="interactive-project"
                  variant="outline"
                  size="sm"
                  ariaLabel={hub.selectProject}
                  placeholder={hub.noProjects}
                  disabled={busy || !projects.length}
                  value={project?.id ?? ''}
                  style={{ width: '100%' }}
                  options={projects.map(item => ({ value: item.id, label: item.name }))}
                  onValueChange={nextId => { setProjectId(nextId); setCanvasId(''); }}
                />
                <SelectDropdown
                  testId="interactive-canvas"
                  variant="outline"
                  size="sm"
                  ariaLabel={hub.projectCanvas}
                  placeholder={remoteId && loaded?.id !== remoteId ? t.app.loading : hub.noCanvases}
                  disabled={busy || !canvas}
                  value={canvas?.id ?? ''}
                  style={{ width: '100%' }}
                  options={canvases.map(item => ({ value: item.id, label: item.name }))}
                  onValueChange={setCanvasId}
                />
                <Button data-testid="interactive-import-canvas" disabled={!project || !canvas || busy} onClick={() => void run(async () => {
                  trackUiClick('interactive', 'import_canvas', { work_id: project.id, trigger: 'hub' });
                  const { story } = await interactiveApi.importFromCanvas(project.id, { canvasId: canvas.id });
                  open(project.id, story.id, false, canvas.id);
                })}>{hub.importCreate}</Button>
              </div>
            </Dialog.Popup>
          </Dialog.Viewport>
        </Dialog.Portal>
      </Dialog.Root>
      {standalone && shareTarget && (
        <InteractiveShareModal
          projectId={shareTarget.projectId}
          story={shareTarget.story}
          locale={locale}
          hasUnsavedEdits={false}
          onSaveBeforeShare={async () => true}
          onFocusIssue={() => open(shareTarget.projectId, shareTarget.story.id)}
          onStatusChange={next => {
            setStories(previous => previous?.map(entry => (
              entry.projectId === shareTarget.projectId && entry.id === shareTarget.story.id
                ? {
                    ...entry,
                    share: next.active
                      ? {
                          status: next.active.status,
                          url: next.active.url,
                          version: next.active.version,
                          freshness: next.freshness,
                          plays: next.active.stats?.plays,
                          uniquePlayers: next.active.stats?.uniquePlayers,
                          updatedAt: next.active.updatedAt,
                        }
                      : undefined,
                  }
                : entry
            )));
          }}
          onClose={() => setShareTarget(null)}
        />
      )}
    </div>
  );
}
