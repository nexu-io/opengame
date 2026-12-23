import { toPublic } from '../../../shared/public-base';
import { useEffect, useMemo, useRef } from 'react';
import {
  bindTvHostSync,
  parseTvStudioCanvasSubPath,
  parseTvSuperAgentLaunchMessage,
  readTvHostTheme,
  readValidTvWorkspaceId,
  toTvLocale,
  type TvSuperAgentLaunchPayload,
} from '../../../shared/tv-studio-host';
import { useI18n } from '../i18n/I18n';
import { useAccountSummary } from './AccountSettings';
import { buildLoginUrl, navigateToHostedLogin } from './accountLogin';
import './tvStudio.css';

export type TvSuperAgentLaunch = TvSuperAgentLaunchPayload;
export type TvSuperAgentLaunchResult = { ok: boolean; error?: string };

type TvStudioPageProps = {
  active: boolean;
  subPath?: string | null;
  onSubPathChange?: (nextPath: string | null) => void;
  onOpenSuperAgent?: (launch: TvSuperAgentLaunch) => void | TvSuperAgentLaunchResult | Promise<void | TvSuperAgentLaunchResult>;
};

function normalizeTvSubPath(raw?: string | null): string {
  if (!raw || raw === '/') return '/';
  const cleaned = raw.startsWith('/') ? raw : `/${raw}`;
  return cleaned.startsWith('//') ? '/' : cleaned;
}

export function TvStudioPage({
  active,
  subPath,
  onSubPathChange,
  onOpenSuperAgent,
}: TvStudioPageProps) {
  const { locale, t } = useI18n();
  const { account } = useAccountSummary();
  const activeWorkspaceId = readValidTvWorkspaceId(
    account?.activeWorkspace?.externalWorkspaceId ?? account?.activeWorkspace?.id ?? null,
  );
  const activeWriteAccess = account?.activeWorkspace?.effectiveWriteAccess ?? null;
  const frameRef = useRef<HTMLIFrameElement>(null);
  const activeRef = useRef(active);
  const wasActiveRef = useRef(active);
  activeRef.current = active;
  const onSubPathChangeRef = useRef(onSubPathChange);
  onSubPathChangeRef.current = onSubPathChange;
  const onOpenSuperAgentRef = useRef(onOpenSuperAgent);
  onOpenSuperAgentRef.current = onOpenSuperAgent;
  const lastReportedPathRef = useRef<string>(normalizeTvSubPath(subPath));
  const previousWorkspaceIdRef = useRef<string | undefined>(activeWorkspaceId);

  // Lock initial src so internal iframe navigation never reloads the OpenTV React tree.
  const initialSrc = useMemo(() => {
    const startPath = normalizeTvSubPath(subPath);
    const params = new URLSearchParams({
      cloud: '1',
      embed: 'studio',
      theme: readTvHostTheme(),
      locale: toTvLocale(locale),
      ...(activeWorkspaceId ? { workspaceId: activeWorkspaceId } : {}),
    });
    return toPublic(`/opentv-app${startPath === '/' ? '/' : startPath}?${params.toString()}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initial mount URL only
  }, []);

  useEffect(
    () => bindTvHostSync(() => frameRef.current, locale, activeWorkspaceId, activeWriteAccess),
    [locale, activeWorkspaceId, activeWriteAccess],
  );

  // Exit any open project/canvas from the old workspace when the host switches workspaces.
  useEffect(() => {
    const previous = previousWorkspaceIdRef.current;
    previousWorkspaceIdRef.current = activeWorkspaceId;
    if (!previous || !activeWorkspaceId || previous === activeWorkspaceId) return;
    if (lastReportedPathRef.current !== '/') {
      lastReportedPathRef.current = '/';
      onSubPathChangeRef.current?.(null);
      if (typeof window !== 'undefined') {
        frameRef.current?.contentWindow?.postMessage(
          { type: 'opentv:navigate', path: '/' },
          window.location.origin,
        );
      }
    }
  }, [activeWorkspaceId]);

  // Push host route changes (sidebar click, browser Back/Forward) into the embedded OpenTV router.
  // When deactivated while showing a canvas route (e.g. handed off to the SuperAgent companion),
  // reset the background hub iframe back to '/' so returning to TV Studio lands cleanly on Home
  // without running a duplicate background canvas.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const becameActive = active && !wasActiveRef.current;
    wasActiveRef.current = active;
    if (!active) {
      if (parseTvStudioCanvasSubPath(lastReportedPathRef.current)) {
        lastReportedPathRef.current = '/';
        frameRef.current?.contentWindow?.postMessage(
          { type: 'opentv:navigate', path: '/' },
          window.location.origin,
        );
      }
      return;
    }
    if (becameActive) {
      frameRef.current?.contentWindow?.postMessage(
        { type: 'opentv:refresh-projects' },
        window.location.origin,
      );
    }
    const next = normalizeTvSubPath(subPath);
    if (next === lastReportedPathRef.current) return;
    lastReportedPathRef.current = next;
    frameRef.current?.contentWindow?.postMessage(
      { type: 'opentv:navigate', path: next },
      window.location.origin,
    );
  }, [active, subPath]);

  // Receive route updates and SuperAgent launch requests from the embedded OpenTV app.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (event.source !== frameRef.current?.contentWindow) return;
      const payload = event.data as {
        type?: unknown;
        path?: unknown;
        returnPath?: unknown;
        prompt?: unknown;
        projectId?: unknown;
        canvasId?: unknown;
      } | null;
      if (!payload) return;
      if (payload.type === 'opentv:auth-required') {
        if (activeRef.current) {
          const sub = typeof payload.returnPath === 'string' ? normalizeTvSubPath(payload.returnPath) : '/';
          const returnTo = sub === '/' ? '/studios/tv' : `/studios/tv${sub}`;
          void navigateToHostedLogin(
            buildLoginUrl(returnTo, { hookId: 'session_expired_401' }),
            { returnTo, hookId: 'session_expired_401', entryType: 'tv' },
          );
        }
        return;
      }
      const launch = parseTvSuperAgentLaunchMessage(payload);
      if (launch) {
        const replyAck = (ok: boolean, error?: string) => {
          if (!launch.handoffId) return;
          const target =
            frameRef.current?.contentWindow
            ?? (event.source && typeof (event.source as Window).postMessage === 'function'
              ? (event.source as Window)
              : null);
          target?.postMessage(
            {
              type: 'opentv:super-agent-ack',
              handoffId: launch.handoffId,
              ok,
              ...(error ? { error } : {}),
            },
            window.location.origin,
          );
        };
        if (!activeRef.current || !onOpenSuperAgentRef.current) {
          replyAck(false, 'TV Studio host is not ready. Please retry.');
          return;
        }
        void Promise.resolve(onOpenSuperAgentRef.current(launch))
          .then(result => {
            if (result && typeof result === 'object' && 'ok' in result) {
              replyAck(result.ok, result.error);
            } else {
              replyAck(true);
            }
          })
          .catch(error => {
            replyAck(false, error instanceof Error ? error.message : undefined);
          });
        return;
      }
      if (payload.type !== 'opentv:route' || typeof payload.path !== 'string') return;
      const next = normalizeTvSubPath(payload.path);
      if (next === lastReportedPathRef.current) return;
      lastReportedPathRef.current = next;
      if (activeRef.current) {
        onSubPathChangeRef.current?.(next === '/' ? null : next);
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  return (
    <iframe
      ref={frameRef}
      src={initialSrc}
      title={t('Short Drama Studio')}
      className="om-tv-studio-frame"
      allow="clipboard-read; clipboard-write"
    />
  );
}
