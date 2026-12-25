import { tvRoute } from '../../../../../shared/tv-route.ts';
import { fromPublic } from '../../../../../shared/public-base.ts';
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from 'open-design-ui/button';
import { api, ApiError } from '../api/client';
import { cloudScope, loginPath, subscribeWorkspace } from '../api/cloud';
import { isApiMounted } from '../api/transport';
import { tabStorage } from '../store/preferences';
import { useI18n } from '../store/useI18n';
import { isStudioEmbed } from '../utils/studioEmbed';

function requestHostAuth() {
  if (typeof window === 'undefined' || window.self === window.top) return false;
  const rawPath = fromPublic(window.location.pathname);
  const returnPath = rawPath.startsWith('/opentv-app')
    ? rawPath.slice('/opentv-app'.length) || '/'
    : rawPath || '/';
  window.parent.postMessage({ type: 'opentv:auth-required', returnPath: tvRoute(returnPath + window.location.search).path }, window.location.origin);
  return true;
}

export function CloudGate({ children }: { children: ReactNode }) {
  const [, setScopeTick] = useState(0);
  useEffect(() => subscribeWorkspace(() => setScopeTick((n) => n + 1)), []);
  const scope = cloudScope()!;
  const studioEmbed = isStudioEmbed();
  const t = useI18n();
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(!scope.id && !studioEmbed);
  const [authNeeded, setAuthNeeded] = useState(false);
  const [workspace, setWorkspace] = useState(scope.id);
  const [attempt, retry] = useState(0);
  const mounted = isApiMounted();

  useEffect(() => {
    setWorkspace(scope.id);
    if (!scope.id && !studioEmbed) {
      setReady(false);
      setError(true);
      return;
    }
    let current = true;
    const key = 'opentv.login.attempt';
    setError(false);
    setAuthNeeded(false);
    void api.cloudFeatures({ fresh: attempt > 0 }).then(features => {
      if (!current || scope !== cloudScope()) return;
      if (!features.SingleMainShell) throw new Error('Cloud unavailable');
      scope.features = features;
      if (!mounted) tabStorage().removeItem(key);
      setReady(true);
    }).catch(reason => {
      if (!current || scope !== cloudScope()) return;
      const isAuthFailure = reason instanceof ApiError && [401, 403].includes(reason.status);
      if (isAuthFailure) {
        setAuthNeeded(true);
        if (studioEmbed) {
          // Never redirect inside an iframe (OIDC forbids framing and loses the Studio shell).
          if (tabStorage().getItem(key) !== 'studio-embed') {
            tabStorage().setItem(key, 'studio-embed');
            requestHostAuth();
          }
          setError(true);
          return;
        }
        if (!mounted && tabStorage().getItem(key) !== scope.id) {
          tabStorage().setItem(key, scope.id);
          window.location.assign(loginPath(new URL(window.location.href), scope.id));
        }
      }
      setError(true);
    });
    return () => { current = false; };
  }, [scope, studioEmbed, mounted, attempt]);

  if (ready) return children;
  if (!error) return <div aria-busy="true" />;
  return <div className="otv-app">
    <p role="alert">{scope.id || studioEmbed ? t.cloud.unavailable : t.cloud.workspace}</p>
    {mounted ? <Button onClick={() => retry(attempt + 1)}>{t.app.refresh}</Button> :
      studioEmbed ? (
        <div style={{ display: 'flex', gap: 8 }}>
          {authNeeded && (
            <Button onClick={() => { tabStorage().removeItem('opentv.login.attempt'); requestHostAuth(); }}>
              {t.app.signIn}
            </Button>
          )}
          <Button onClick={() => retry(attempt + 1)}>{t.app.refresh}</Button>
        </div>
      ) : (
        <form onSubmit={event => {
          event.preventDefault();
          const url = new URL(window.location.href);
          url.searchParams.set('workspaceId', workspace);
          tabStorage().setItem('opentv.login.attempt', workspace);
          window.location.assign(loginPath(url, workspace));
        }}>
          <input required pattern="[a-zA-Z0-9_-]+" aria-label={t.cloud.workspace}
            value={workspace} onChange={event => setWorkspace(event.target.value)} />
          <Button type="submit">{t.app.signIn}</Button>
        </form>
      )}
  </div>;
}
