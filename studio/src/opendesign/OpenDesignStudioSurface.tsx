import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { SuperAgentDesignModuleId, SuperAgentResourceAttachment } from '../../../shared/super-agent';
import { useI18n as useHostI18n } from '../i18n/I18n';
import { readStorage, writeStorage } from '../gameHostBoundary/storage';
import { queueSuperAgentHandoff } from '../motion/superAgentHandoff';
import type { DesignSceneTarget } from '../motion/workspacePageRouting';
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
  scene: DesignSceneTarget | null;
  projectId: string | null;
  embedded?: boolean;
  catalogOnly?: boolean;
  activeScenario?: string;
  externalRevision?: string;
  onNavigateDesign: (next: { scene: DesignSceneTarget; projectId: string | null }, replace?: boolean) => void;
  onOpenSuperAgentDesign?: (moduleId: SuperAgentDesignModuleId) => void;
  onAttachResource?: (attachment: SuperAgentResourceAttachment) => void;
  onAttachAnnotations?: (attachments: SuperAgentResourceAttachment[]) => boolean | void;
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
  onNavigateDesign,
  onOpenSuperAgentDesign,
  onAttachResource,
  onAttachAnnotations,
  onToggleFullscreen,
  onRequestSignIn,
}: OpenDesignStudioSurfaceProps) {
  const { locale, t } = useHostI18n();
  const [hasUnsavedDraft, setHasUnsavedDraft] = useState(false);
  const unsavedRef = useRef(false);
  unsavedRef.current = hasUnsavedDraft;

  const { runtime, failed, workspaceRevoked, refresh, select, logout } = useCloudWorkspaceSession({
    shouldHoldRevokedWorkspace: () => unsavedRef.current,
  });

  const handleCompanionEvent = useCallback(
    (event: CompanionEvent): boolean => {
      if (event.type === 'prompt') {
        const moduleId = SCENARIO_TO_SUPER_AGENT_MODULE[event.scenario] ?? 'prototype';
        const parts = [event.prompt.trim()];
        if (event.templateId) parts.push(`[Template: ${event.templateId}]`);
        if (event.designSystemId) parts.push(`[Design System: ${event.designSystemId}]`);
        queueSuperAgentHandoff({
          prompt: parts.join('\n'),
          ...(event.attachments && { attachments: toSuperAgentAttachments(event.attachments) }),
          mode: 'design',
          designModule: moduleId,
          newChat: !embedded,
          autoSend: true,
        });
        onOpenSuperAgentDesign?.(moduleId);
        return true;
      }
      if (event.type === 'attachments' && event.attachments.length > 0) {
        if (onAttachAnnotations) {
          const result = onAttachAnnotations(toSuperAgentAttachments(event.attachments));
          return result !== false;
        }
        const summaryLines = event.attachments.map(
          item => `- [${item.annotation.filePath}] ${item.annotation.comment}`,
        );
        queueSuperAgentHandoff({
          prompt: `Please address these design review annotations:\n${summaryLines.join('\n')}`,
          mode: 'design',
          designModule: 'prototype',
          newChat: false,
          attachments: toSuperAgentAttachments(event.attachments),
          autoSend: false,
        });
        onOpenSuperAgentDesign?.('prototype');
        return true;
      }
      return false;
    },
    [embedded, onAttachAnnotations, onOpenSuperAgentDesign],
  );

  // Install the native in-process WorkbenchHost bridge so CloudDesignLanding,
  // CloudWorkspace, and CloudFileViewer operate natively inside OpenGame's shell.
  const hostBridge = useMemo<WorkbenchHost>(() => {
    const makeSnapshot = (): WorkbenchSnapshot => ({
      href: typeof window !== 'undefined' ? window.location.href : 'http://localhost/design',
      theme: 'dark',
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
      theme: 'dark',
      apiPrefix: '',
      assetPrefix: '/',
      snapshot: makeSnapshot,
      subscribe: () => () => {},
      navigate: async (path: string, replace = false) => {
        const match = /^\/projects\/([^/?#]+)/.exec(path);
        if (match) {
          onNavigateDesign({ scene: scene ?? 'projects', projectId: decodeURIComponent(match[1]!) }, replace);
        } else {
          onNavigateDesign({ scene: 'prototype', projectId: null }, replace);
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
      onSendToSuperAgent: attachments => handleCompanionEvent({ type: 'attachments', attachments }),
      onToggleFullscreen,
      storage: {
        migrationDaemonOrigin: () => readStorage('local', 'open-design:migration-daemon-origin'),
        read: async area => {
          try {
            return readStorage(area, 'od.cloud.state');
          } catch {
            return null;
          }
        },
        write: async (area, value) => {
          try {
            writeStorage(area, 'od.cloud.state', value);
          } catch {
            // Ignore storage errors in restricted browsing contexts.
          }
        },
      },
    };
  }, [embedded, locale, runtime, scene, onNavigateDesign, onRequestSignIn, onToggleFullscreen, handleCompanionEvent]);

  installWorkbenchHost(hostBridge);
  useEffect(() => {
    installWorkbenchHost(hostBridge);
  }, [hostBridge]);

  const route = useMemo<OpenDesignRoute>(() => {
    if (projectId) {
      return { kind: 'project', projectId, fileName: null };
    }
    return { kind: 'home', view: scene === 'projects' ? 'projects' : 'studio' };
  }, [projectId, scene]);

  const handleRouteNavigate = useCallback(
    (next: OpenDesignRoute, options?: { replace?: boolean }) => {
      if (next.kind === 'project') {
        onNavigateDesign({ scene: scene ?? 'projects', projectId: next.projectId }, options?.replace);
      } else {
        onNavigateDesign(
          { scene: next.view === 'projects' ? 'projects' : 'prototype', projectId: null },
          options?.replace,
        );
      }
    },
    [scene, onNavigateDesign],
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
        id: `design-system:${item.id}`,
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
      data-theme="dark"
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
              activeScenario={activeScenario}
              externalRevision={externalRevision}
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
