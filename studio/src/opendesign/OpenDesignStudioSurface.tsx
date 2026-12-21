import { UNSAFE_LocationContext } from 'react-router';
import { writeWorkspaceHistory } from '../utils/workspaceHistory';
import { useContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { SuperAgentDesignModuleId, SuperAgentResourceAttachment } from '../../../shared/super-agent';
import { useI18n as useHostI18n } from '../i18n/I18n';
import { queueSuperAgentHandoff } from '../motion/superAgentHandoff';
import { shownStudioTheme, useShownStudioTheme } from '../utils/studioTheme';
import type { DesignCatalogScene } from './DesignCatalogScene';
import { CloudWorkspace } from '../../../packages/opendesign-studio/src/components/cloud/CloudWorkspace';
import { useCloudWorkspaceSession } from '../../../packages/opendesign-studio/src/components/cloud/useCloudWorkspaceSession';
import type { CompanionEvent, designAttachments } from '../../../packages/opendesign-studio/src/platform/design-companion';
import { installWorkbenchHost, type WorkbenchHost, type WorkbenchSnapshot } from '../../../packages/opendesign-studio/src/platform/hosted-runtime';
import { OpenDesignLocaleProvider } from '../../../packages/opendesign-studio/src/i18n';
import { OpenDesignRouterProvider, type OpenDesignRoute } from '../../../packages/opendesign-studio/src/router';
import type { DesignSystemSummary, DesignTemplate } from '../../../packages/opendesign-studio/src/providers/design-cloud-client';
import type { WorkspaceCollabContext } from '../../../packages/opendesign-studio/src/shims/contracts';

const GUEST_CONTEXT: WorkspaceCollabContext = {
  workspaceId: 'guest',
  workspaceName: 'OpenDesign',
  workspaceType: 'personal',
  workspaceMemberId: '',
  role: 'member',
  memberStatus: 'active',
  lifecycleState: 'active',
  effectiveWriteAccess: 'read_only',
  permissions: { canShareProjects: false, canWriteSyncedFiles: false },
};

const SCENARIO_TO_SUPER_AGENT_MODULE: Record<string, SuperAgentDesignModuleId> = {
  prototype: 'prototype',
  image: 'image',
  mobile: 'mobile-app',
  'mobile-app': 'mobile-app',
  deck: 'deck',
  'web-clone': 'web-clone',
  dashboard: 'live-artifact',
  'live-artifact': 'live-artifact',
  document: 'document',
  poster: 'poster',
  webgl: 'webgl',
};

export interface OpenDesignStudioSurfaceProps {
  scene: DesignCatalogScene | null;
  projectId: string | null;
  embedded?: boolean;
  catalogOnly?: boolean;
  activeScenario?: string;
  externalRevision?: string;
  externalReloadKey?: number;
  onNavigateDesign: (next: { scene: DesignCatalogScene; projectId: string | null }, replace?: boolean) => void;
  onOpenSuperAgentDesign?: (moduleId: SuperAgentDesignModuleId) => void;
  onAttachResource?: (attachment: SuperAgentResourceAttachment) => void;
  onAttachAnnotations?: (
    attachments: SuperAgentResourceAttachment[],
  ) => boolean | 'sent' | 'attached' | void | Promise<boolean | 'sent' | 'attached' | void>;
  onToggleFullscreen?: (fullscreen: boolean) => void;
  onRequestSignIn?: () => void;
}

function toSuperAgentAttachments(
  items: ReturnType<typeof designAttachments>,
): SuperAgentResourceAttachment[] {
  return items.map(item => ({
    id: item.id,
    kind: 'browser-annotation',
    title: item.title,
    subtitle: item.subtitle,
    previewUrl: item.previewUrl,
    annotation: {
      mode: 'design-comment',
      projectId: item.annotation.projectId,
      revision: item.annotation.revision,
      commentId: item.annotation.commentId,
      filePath: item.annotation.filePath,
      artifactId: item.annotation.artifactId,
      artifactKind: 'design-project',
      pageUrl: item.annotation.pageUrl,
      comment: item.annotation.comment,
      screenshotUrl: item.annotation.screenshotUrl,
      screenshotSource: item.annotation.screenshotSource,
      viewport: item.annotation.viewport,
      region: item.annotation.region,
      element: item.annotation.element
        ? {
            selector: item.annotation.element.selector,
            id: item.annotation.element.id,
            label: item.annotation.element.label,
            sourceFile: item.annotation.element.sourceFile,
            pageUrl: item.annotation.element.pageUrl,
            tagName: item.annotation.element.tagName,
            htmlPreview: item.annotation.element.htmlPreview,
            styles: item.annotation.element.styles,
            rect: item.annotation.element.rect,
            viewport: item.annotation.element.viewport,
          }
        : undefined,
    },
  }));
}

export default function OpenDesignStudioSurface({
  scene,
  projectId,
  embedded = false,
  catalogOnly = false,
  activeScenario,
  externalRevision,
  externalReloadKey,
  onNavigateDesign,
  onOpenSuperAgentDesign,
  onAttachResource,
  onAttachAnnotations,
  onToggleFullscreen,
  onRequestSignIn,
}: OpenDesignStudioSurfaceProps) {
  const theme = useShownStudioTheme();
  const { locale, t } = useHostI18n();
  const unsavedRef = useRef(false);
  const setHasUnsavedDraft = useCallback((dirty: boolean) => {
    unsavedRef.current = dirty;
  }, []);

  const { runtime, failed, workspaceRevoked, refresh, select, logout } = useCloudWorkspaceSession({
    shouldHoldRevokedWorkspace: () => unsavedRef.current,
  });

  const handleAnnotationsHandoff = useCallback(
    async (attachments: ReturnType<typeof designAttachments>): Promise<'sent' | 'attached' | false> => {
      if (!attachments.length) return false;
      const converted = toSuperAgentAttachments(attachments);
      if (onAttachAnnotations) {
        const result = await onAttachAnnotations(converted);
        return result === true ? 'sent' : result || false;
      }
      const summaryLines = attachments.map(
        item => `- [${item.annotation.filePath}] ${item.annotation.comment}`,
      );
      queueSuperAgentHandoff({
        prompt: `Please address these design review annotations:\n${summaryLines.join('\n')}`,
        attachments: converted,
        mode: 'design',
        designModule: 'prototype',
        newChat: false,
        autoSend: false,
      });
      onOpenSuperAgentDesign?.('prototype');
      return 'attached';
    },
    [onAttachAnnotations, onOpenSuperAgentDesign],
  );

  const handleCompanionEvent = useCallback(
    (event: CompanionEvent): boolean => {
      if (event.type === 'prompt') {
        const moduleId = SCENARIO_TO_SUPER_AGENT_MODULE[event.scenario] ?? 'prototype';
        const parts = [event.prompt.trim()];
        if (event.templateId) parts.push(`[Template: ${event.templateId}]`);
        if (event.designSystemId) parts.push(`[Design System: ${event.designSystemId}]`);
        queueSuperAgentHandoff({
          prompt: parts.join('\n'),
          mode: 'design',
          designModule: moduleId,
          newChat: !embedded,
          autoSend: true,
        });
        onOpenSuperAgentDesign?.(moduleId);
        return true;
      }
      if (event.type === 'attachments' && event.attachments.length > 0) {
        void handleAnnotationsHandoff(event.attachments);
        return true;
      }
      return false;
    },
    [embedded, handleAnnotationsHandoff, onOpenSuperAgentDesign],
  );

  // Install the native in-process WorkbenchHost bridge so CloudDesignLanding,
  // CloudWorkspace, and CloudFileViewer operate natively inside OpenGame's shell.
  const hostBridge = useMemo<WorkbenchHost>(() => {
    const makeSnapshot = (): WorkbenchSnapshot => ({
      href: typeof window !== 'undefined' ? window.location.href : 'http://localhost/design',
      theme: shownStudioTheme(),
      locale,
      locales: ['en', 'zh-CN', 'zh-TW'],
      account: {
        signedIn: Boolean(runtime?.session.authenticated),
        email: runtime?.session.email ?? null,
      },
      tokens: {},
    });
    return {
      embedded,
      get theme() { return shownStudioTheme(); },
      apiPrefix: '',
      assetPrefix: '/',
      snapshot: makeSnapshot,
      subscribe: listener => {
        const observer = new MutationObserver(() => listener(makeSnapshot()));
        observer.observe(document.documentElement, { attributeFilter: ['data-theme'] });
        return () => observer.disconnect();
      },
      navigate: async (path: string, replace = false) => {
        const pathname = path.split(/[?#]/)[0]!.replace(/^\/design\//, '/').replace(/\/$/, '');
        const match = /^\/projects\/([^/]+)/.exec(pathname);
        if (match) {
          onNavigateDesign({ scene: scene ?? 'projects', projectId: decodeURIComponent(match[1]!) }, replace);
        } else {
          const target = pathname === '/design-systems' ? 'systems' : pathname === '/projects' ? 'projects' : 'prototype';
          onNavigateDesign({ scene: target, projectId: null }, replace);
        }
        return true;
      },
      back: async () => {
        onNavigateDesign({ scene: 'projects', projectId: null }, false);
        return true;
      },
      setLeaveGuard: () => {},
      fetch: (input, init) => fetch(input, { credentials: 'include', ...init }),
      track: () => {},
      setLocale: () => {},
      openSettings: () => {},
      signIn: () => {
        if (onRequestSignIn) onRequestSignIn();
        else {
          const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}` || '/design/prototype';
          window.location.assign(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
        }
      },
      onCompanionEvent: handleCompanionEvent,
      onSendToSuperAgent: handleAnnotationsHandoff,
      onToggleFullscreen,
      storage: {
        read: async area => {
          try {
            return (area === 'local' ? localStorage : sessionStorage).getItem('od.cloud.state');
          } catch {
            return null;
          }
        },
        write: async (area, value) => {
          try {
            (area === 'local' ? localStorage : sessionStorage).setItem('od.cloud.state', value);
          } catch {
            // Ignore storage errors in restricted browsing contexts.
          }
        },
      },
    };
  }, [embedded, locale, runtime, scene, onNavigateDesign, onRequestSignIn, onToggleFullscreen, handleCompanionEvent, handleAnnotationsHandoff]);

  installWorkbenchHost(hostBridge);
  useEffect(() => {
    installWorkbenchHost(hostBridge);
  }, [hostBridge]);

  const search = useContext(UNSAFE_LocationContext)?.location.search ?? window.location.search;
  const [embeddedFile, setEmbeddedFile] = useState<string | null>(null);
  useEffect(() => {
    setEmbeddedFile(null);
  }, [projectId]);
  const route = useMemo<OpenDesignRoute>(() => {
    if (projectId) {
      return {
        kind: 'project',
        projectId,
        fileName: embedded ? embeddedFile : new URLSearchParams(search).get('file'),
      };
    }
    return { kind: 'home', view: scene === 'projects' || scene === 'systems' ? scene : 'studio' };
  }, [embedded, embeddedFile, projectId, scene, search]);

  const handleRouteNavigate = useCallback(
    (next: OpenDesignRoute, options?: { replace?: boolean }) => {
      if (next.kind === 'project' && next.projectId === projectId) {
        if (embedded) {
          setEmbeddedFile(next.fileName ?? null);
          return;
        }
        const url = new URL(window.location.href);
        if (next.fileName) url.searchParams.set('file', next.fileName);
        else url.searchParams.delete('file');
        writeWorkspaceHistory(url, true);
      } else if (next.kind === 'project') {
        onNavigateDesign({ scene: scene ?? 'projects', projectId: next.projectId }, options?.replace);
      } else {
        onNavigateDesign(
          { scene: next.view === 'projects' || next.view === 'systems' ? next.view : 'prototype', projectId: null },
          options?.replace,
        );
      }
    },
    [embedded, projectId, scene, onNavigateDesign],
  );

  const handleAttachTemplate = useCallback(
    (item: DesignTemplate) => {
      if (!onAttachResource) return;
      onAttachResource({
        id: item.templateId,
        kind: 'design-template',
        title: item.title,
        subtitle: [item.scenario, item.category].filter(Boolean).join(' · '),
        scenario: item.scenario ?? undefined,
        previewUrl: item.previewPosterUrl ?? undefined,
        tags: item.tags ? [...item.tags] : undefined,
      });
    },
    [onAttachResource],
  );

  const handleAttachSystem = useCallback(
    (item: DesignSystemSummary) => {
      if (!onAttachResource) return;
      onAttachResource({
        id: `catalog:${item.id}`,
        kind: 'brand-kit',
        title: item.name,
        subtitle: item.category || item.description,
        swatches: [...item.swatches],
      });
    },
    [onAttachResource],
  );

  const authenticated = Boolean(runtime?.session.authenticated && runtime.context);
  const activeContext = runtime?.context ?? GUEST_CONTEXT;

  return (
    <div
      className="od-cloud-surface"
      data-theme={theme}
      data-catalog-only={catalogOnly ? 'true' : undefined}
      data-testid="opendesign-cloud-surface"
    >
      {!catalogOnly && !authenticated && runtime !== undefined && (
        <div className="od-cloud-guest-banner" role="status">
          <span>
            {locale.toLowerCase().startsWith('zh')
              ? '当前为只读预览模式，登录后可创建、编辑、协作和公开分享设计项目。'
              : 'Browsing in read-only mode. Sign in to create, edit, collaborate, and share design projects.'}
          </span>
          <Button size="sm" variant="primary" onClick={() => hostBridge.signIn()}>
            {t('Sign in')}
          </Button>
        </div>
      )}
      {failed && !runtime && (
        <div className="od-cloud-guest-banner" role="alert">
          <span>
            {locale.toLowerCase().startsWith('zh')
              ? 'OpenDesign 云端会话加载失败，请重试。'
              : 'Could not load OpenDesign cloud session.'}
          </span>
          <Button size="sm" variant="secondary" onClick={() => void refresh()}>
            {t('Retry')}
          </Button>
        </div>
      )}
      {runtime !== undefined ? (
        <OpenDesignLocaleProvider locale={locale}>
          <OpenDesignRouterProvider route={route} onNavigate={handleRouteNavigate}>
            <CloudWorkspace
              context={activeContext}
              workspaceMemberId={authenticated ? (activeContext.workspaceMemberId ?? undefined) : undefined}
              pilotEnabled={false}
              catalogOnly={catalogOnly}
              activeScenario={activeScenario ?? scene ?? undefined}
              externalRevision={externalRevision}
              externalReloadKey={externalReloadKey}
              onAttachTemplate={onAttachResource ? handleAttachTemplate : undefined}
              onAttachSystem={onAttachResource ? handleAttachSystem : undefined}
              workspaceRevoked={workspaceRevoked}
              onUnsavedDraftChange={setHasUnsavedDraft}
              select={select}
              logout={logout}
              refreshSession={refresh}
            />
          </OpenDesignRouterProvider>
        </OpenDesignLocaleProvider>
      ) : null}
    </div>
  );
}
