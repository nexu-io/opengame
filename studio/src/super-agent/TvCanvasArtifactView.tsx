import { useEffect, useMemo, useRef } from 'react';
import {
  bindTvHostSync,
  readTvHostTheme,
  readValidTvWorkspaceId,
  toTvLocale,
  tvCanvasEmbedPath,
} from '../../../shared/tv-studio-host';
import { useI18n } from '../i18n/I18n';
import { useAccountSummary } from '../motion/AccountSettings';

type TvCanvasArtifactViewProps = {
  url: string;
  title: string;
  reloadKey: number;
  workspaceId?: string | null;
};

export function TvCanvasArtifactView({ url, title, reloadKey, workspaceId }: TvCanvasArtifactViewProps) {
  const { locale, t } = useI18n();
  const { account } = useAccountSummary();
  const effectiveWorkspaceId = readValidTvWorkspaceId(
    workspaceId ?? account?.activeWorkspace?.externalWorkspaceId ?? account?.activeWorkspace?.id ?? null,
  );
  const frameRef = useRef<HTMLIFrameElement>(null);

  const iframeSrc = useMemo(() => {
    const embedPath = tvCanvasEmbedPath(url);
    if (!embedPath) return null;
    const [pathname, rawSearch = ''] = embedPath.split('?');
    const params = new URLSearchParams(rawSearch);
    params.set('cloud', '1');
    params.set('embed', 'studio');
    params.set('pane', '1');
    params.set('theme', readTvHostTheme());
    params.set('locale', toTvLocale(locale));
    if (effectiveWorkspaceId && !params.get('workspaceId')) {
      params.set('workspaceId', effectiveWorkspaceId);
    }
    return `${pathname}?${params.toString()}`;
    // Keep initial theme/locale locked in src; runtime updates flow via postMessage.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initial mount URL only
  }, [url, reloadKey]);

  useEffect(
    () => bindTvHostSync(() => frameRef.current, locale, effectiveWorkspaceId),
    [locale, effectiveWorkspaceId],
  );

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
        />
      </div>
    </div>
  );
}
