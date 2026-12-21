import { useEffect, useMemo, useRef } from 'react';
import { bindTvHostSync, readTvHostTheme, readValidTvWorkspaceId, toTvLocale } from '../../../shared/tv-studio-host';
import { useI18n } from '../i18n/I18n';
import { useAccountSummary } from './AccountSettings';
import './tvStudio.css';

type TvSuperAgentLaunch = {
  prompt: string;
  projectId: string;
  canvasId: string;
};

type TvStudioPageProps = {
  active: boolean;
  subPath?: string | null;
  onSubPathChange?: (nextPath: string | null) => void;
  onOpenSuperAgent?: (launch: TvSuperAgentLaunch) => void;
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
  const frameRef = useRef<HTMLIFrameElement>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const onSubPathChangeRef = useRef(onSubPathChange);
  onSubPathChangeRef.current = onSubPathChange;
  const onOpenSuperAgentRef = useRef(onOpenSuperAgent);
  onOpenSuperAgentRef.current = onOpenSuperAgent;
  const lastReportedPathRef = useRef<string>(normalizeTvSubPath(subPath));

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
    return `/opentv-app${startPath === '/' ? '/' : startPath}?${params.toString()}`;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initial mount URL only
  }, []);

  useEffect(
    () => bindTvHostSync(() => frameRef.current, locale, activeWorkspaceId),
    [locale, activeWorkspaceId],
  );

  // Push host route changes (sidebar click, browser Back/Forward) into the embedded OpenTV router.
  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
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
          window.location.assign(`/auth/login?${new URLSearchParams({ returnTo }).toString()}`);
        }
        return;
      }
      if (
        payload.type === 'opentv:super-agent'
        && typeof payload.prompt === 'string'
        && typeof payload.projectId === 'string'
        && typeof payload.canvasId === 'string'
      ) {
        if (activeRef.current) {
          onOpenSuperAgentRef.current?.({
            prompt: payload.prompt,
            projectId: payload.projectId,
            canvasId: payload.canvasId,
          });
        }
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
      title={t('TV Studio')}
      className="om-tv-studio-frame"
      allow="clipboard-read; clipboard-write"
    />
  );
}
