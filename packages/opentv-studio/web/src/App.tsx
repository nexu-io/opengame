import { useEffect } from 'react';
import { RouterProvider } from 'react-router';
import { IconTooltips } from './components/common/IconTooltips';
import { createAppRouter } from './router';
import { registerTrackingLoader } from './tracking/tracert';
import { isStudioEmbed, isStudioPaneEmbed } from './utils/studioEmbed';

registerTrackingLoader(() => import('./tracking/tracert-client'));

let appRouter: ReturnType<typeof createAppRouter> | null = null;
const EMBED_BASE = '/opentv-app';

function getAppRouter() {
  if (!appRouter) {
    const basename = typeof window !== 'undefined' && window.location.pathname.startsWith(EMBED_BASE)
      ? EMBED_BASE
      : undefined;
    appRouter = createAppRouter(basename);
  }
  return appRouter;
}

export function App() {
  const router = getAppRouter();

  useEffect(() => {
    if (!isStudioEmbed() || isStudioPaneEmbed() || typeof window === 'undefined' || window.self === window.top) return;
    const notify = (pathname: string) => {
      const relative = pathname.startsWith(EMBED_BASE)
        ? pathname.slice(EMBED_BASE.length) || '/'
        : (pathname || '/');
      window.parent.postMessage({ type: 'opentv:route', path: relative }, window.location.origin);
    };
    notify(router.state.location.pathname);
    const unsubscribe = router.subscribe((state) => {
      notify(state.location.pathname);
    });
    const handleHostNavigate = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== window.parent) return;
      const data = event.data as { type?: unknown; path?: unknown } | null;
      if (!data || data.type !== 'opentv:navigate' || typeof data.path !== 'string') return;
      const target = data.path.startsWith('/') && !data.path.startsWith('//') ? data.path : '/';
      const currentRaw = router.state.location.pathname;
      const currentRel = currentRaw.startsWith(EMBED_BASE)
        ? currentRaw.slice(EMBED_BASE.length) || '/'
        : (currentRaw || '/');
      if (target !== currentRel) {
        void router.navigate(target);
      }
    };
    window.addEventListener('message', handleHostNavigate);
    return () => {
      unsubscribe();
      window.removeEventListener('message', handleHostNavigate);
    };
  }, [router]);

  return (
    <>
      <RouterProvider router={router} />
      <IconTooltips />
    </>
  );
}

export default App;
