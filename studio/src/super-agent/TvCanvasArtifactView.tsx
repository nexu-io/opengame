import { toPublic } from '../../../shared/public-base';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { SuperAgentArtifact, SuperAgentResourceAttachment } from '../../../shared/super-agent';
import {
  bindTvHostSync,
  formatTvCanvasNodesContext,
  parseTvCanvasArtifactUrl,
  parseTvCanvasAttachMessage,
  parseTvSuperAgentLaunchMessage,
  postTvCanvasFocusNodes,
  readTvHostTheme,
  readValidTvWorkspaceId,
  toTvLocale,
  tvCanvasEmbedPath,
} from '../../../shared/tv-studio-host';
import { useI18n } from '../i18n/I18n';
import { useAccountSummary } from '../motion/AccountSettings';
import { buildLoginUrl, navigateToHostedLogin } from '../motion/accountLogin';
import { currentReturnToPath } from '../motion/authRecoveryStore';

export type PendingTvCanvasFocus = {
  projectId: string;
  canvasId: string;
  nodeIds: string[];
  nonce: number;
};

type TvCanvasArtifactViewProps = {
  url: string;
  title: string;
  reloadKey: number;
  workspaceId?: string | null;
  artifact?: SuperAgentArtifact;
  onAttachTvContext?: (attachment: SuperAgentResourceAttachment) => void;
  onFocusComposer?: (prompt?: string) => void;
  pendingFocus?: PendingTvCanvasFocus | null;
  onConsumePendingFocus?: (nonce: number) => void;
};

export function TvCanvasArtifactView({
  url,
  title,
  reloadKey,
  workspaceId,
  artifact,
  onAttachTvContext,
  onFocusComposer,
  pendingFocus,
  onConsumePendingFocus,
}: TvCanvasArtifactViewProps) {
  const { locale, t } = useI18n();
  const { account } = useAccountSummary();
  const activeAccountWorkspaceId = readValidTvWorkspaceId(
    account?.activeWorkspace?.externalWorkspaceId ?? account?.activeWorkspace?.id ?? null,
  );
  const explicitWorkspaceId = readValidTvWorkspaceId(workspaceId);
  const effectiveWorkspaceId = explicitWorkspaceId ?? activeAccountWorkspaceId;
  const effectiveWriteAccess =
    !explicitWorkspaceId || explicitWorkspaceId === activeAccountWorkspaceId
      ? (account?.activeWorkspace?.effectiveWriteAccess ?? null)
      : null;
  const frameRef = useRef<HTMLIFrameElement>(null);
  const loadedRef = useRef(false);
  const liveCanvasRef = useRef<{ projectId: string; canvasId: string } | null>(null);
  const lastUrlRef = useRef(url);
  const parsedTarget = useMemo(() => parseTvCanvasArtifactUrl(url), [url]);
  const tRef = useRef(t);
  tRef.current = t;
  const urlRef = useRef(url);
  urlRef.current = url;
  const titleRef = useRef(title);
  titleRef.current = title;
  const artifactRef = useRef(artifact);
  artifactRef.current = artifact;
  const onAttachTvContextRef = useRef(onAttachTvContext);
  onAttachTvContextRef.current = onAttachTvContext;
  const onFocusComposerRef = useRef(onFocusComposer);
  onFocusComposerRef.current = onFocusComposer;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.source !== frameRef.current?.contentWindow) return;
      const payload = event.data as { type?: unknown; projectId?: unknown; canvasId?: unknown } | null;
      if (
        !payload
        || payload.type !== 'opentv:active-canvas'
        || typeof payload.projectId !== 'string'
        || typeof payload.canvasId !== 'string'
      ) {
        return;
      }
      const nextProjectId = payload.projectId.trim();
      const nextCanvasId = payload.canvasId.trim();
      if (!nextProjectId || !nextCanvasId) return;
      if (parsedTarget && parsedTarget.projectId !== nextProjectId) return;
      liveCanvasRef.current = { projectId: nextProjectId, canvasId: nextCanvasId };
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [parsedTarget]);

  const iframeSrc = useMemo(() => {
    if (lastUrlRef.current !== url) {
      lastUrlRef.current = url;
      liveCanvasRef.current = null;
    }
    const embedPath = tvCanvasEmbedPath(url);
    if (!embedPath) return null;
    const [rawPathname, rawSearch = ''] = embedPath.split('?');
    const liveCanvas = liveCanvasRef.current;
    const pathname = parsedTarget && liveCanvas && liveCanvas.projectId === parsedTarget.projectId
      ? `/opentv-app/projects/${encodeURIComponent(parsedTarget.projectId)}/canvas/${encodeURIComponent(liveCanvas.canvasId)}`
      : rawPathname;
    const params = new URLSearchParams(rawSearch);
    params.set('cloud', '1');
    params.set('embed', 'studio');
    params.set('pane', '1');
    params.set('theme', readTvHostTheme());
    params.set('locale', toTvLocale(locale));
    if (effectiveWorkspaceId && !params.get('workspaceId')) {
      params.set('workspaceId', effectiveWorkspaceId);
    }
    return toPublic(`${pathname}?${params.toString()}`);
    // Keep initial theme/locale locked in src; runtime updates flow via postMessage.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initial mount URL only
  }, [url, reloadKey]);

  useEffect(() => {
    loadedRef.current = false;
  }, [iframeSrc]);

  useEffect(
    () => bindTvHostSync(() => frameRef.current, locale, effectiveWorkspaceId, effectiveWriteAccess),
    [locale, effectiveWorkspaceId, effectiveWriteAccess, reloadKey],
  );

  // Handle auth renewal, node-to-composer attachment, and AI Chat focus requests from the embedded canvas.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const replyAck = (handoffId: string | undefined, ok: boolean, error?: string) => {
      if (!handoffId) return;
      frameRef.current?.contentWindow?.postMessage(
        {
          type: 'opentv:super-agent-ack',
          handoffId,
          ok,
          ...(error ? { error } : {}),
        },
        window.location.origin,
      );
    };

    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.source !== frameRef.current?.contentWindow) return;
      const payload = event.data as { type?: unknown } | null;
      if (!payload || typeof payload !== 'object') return;

      if (payload.type === 'opentv:auth-required') {
        const returnTo = currentReturnToPath();
        void navigateToHostedLogin(
          buildLoginUrl(returnTo, { hookId: 'session_expired_401' }),
          { returnTo, hookId: 'session_expired_401', entryType: 'tv' },
        );
        return;
      }

      const attachMsg = parseTvCanvasAttachMessage(payload);
      if (attachMsg) {
        const summary = formatTvCanvasNodesContext(attachMsg.nodes, {
          multiTitle: tRef.current('{count} Canvas Nodes', { count: attachMsg.nodes.length }),
          header: tRef.current('Selected TV Canvas nodes:'),
        });
        const currentArtifact = artifactRef.current;
        const attachment: SuperAgentResourceAttachment = {
          id: `tv-nodes:${attachMsg.projectId ?? 'canvas'}:${attachMsg.nodes.map(n => n.id).join(',')}`,
          kind: 'browser-annotation',
          title: summary.title,
          subtitle: summary.subtitle,
          ...(currentArtifact?.id ? { artifactId: currentArtifact.id } : {}),
          annotation: {
            mode: 'select',
            pageUrl: urlRef.current,
            pageTitle: titleRef.current || undefined,
            comment: summary.comment,
            ...(currentArtifact?.id ? { artifactId: currentArtifact.id } : {}),
            ...(currentArtifact?.kind ? { artifactKind: currentArtifact.kind } : {}),
            ...(attachMsg.projectId ? { projectId: attachMsg.projectId } : {}),
          },
        };
        onAttachTvContextRef.current?.(attachment);
        onFocusComposerRef.current?.();
        replyAck(attachMsg.handoffId, true);
        return;
      }

      const launchMsg = parseTvSuperAgentLaunchMessage(payload);
      if (launchMsg) {
        onFocusComposerRef.current?.(launchMsg.prompt || undefined);
        replyAck(launchMsg.handoffId, true);
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  const flushPendingFocus = useCallback(() => {
    if (!pendingFocus || !loadedRef.current || !parsedTarget) return;
    if (
      pendingFocus.projectId !== parsedTarget.projectId
      || pendingFocus.canvasId !== parsedTarget.canvasId
    ) {
      return;
    }
    if (
      postTvCanvasFocusNodes(frameRef.current, {
        projectId: pendingFocus.projectId,
        canvasId: pendingFocus.canvasId,
        nodeIds: pendingFocus.nodeIds,
        force: true,
      })
    ) {
      onConsumePendingFocus?.(pendingFocus.nonce);
    }
  }, [onConsumePendingFocus, parsedTarget, pendingFocus]);

  useEffect(() => {
    flushPendingFocus();
  }, [flushPendingFocus]);

  if (!iframeSrc) return null;

  return (
    <div className="om-sa-iframe-stage" data-viewport="desktop">
      <div className="om-sa-iframe-frame">
        <iframe
          key={`${url}:${reloadKey}`}
          ref={frameRef}
          src={iframeSrc}
          title={title || t('TV Studio')}
          allow="clipboard-read; clipboard-write"
          onLoad={() => {
            loadedRef.current = true;
            flushPendingFocus();
          }}
        />
      </div>
    </div>
  );
}
