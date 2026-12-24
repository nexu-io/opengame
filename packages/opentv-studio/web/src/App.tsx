import { toPublic } from '../../../../shared/public-base.ts';
import { useEffect } from 'react';
import { RouterProvider } from 'react-router';
import { IconTooltips } from './components/common/IconTooltips';
import { createAppRouter } from './router';
import { parseWorkspacePath } from './router/paths';
import { useAppStore } from './store/useAppStore';
import { registerTrackingLoader } from './tracking/tracert';
import { isStudioEmbed, isStudioPaneEmbed } from './utils/studioEmbed';

registerTrackingLoader(() => import('./tracking/tracert-client'));

let appRouter: ReturnType<typeof createAppRouter> | null = null;
const EMBED_BASE = toPublic('/opentv-app');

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
    if (!isStudioEmbed() || typeof window === 'undefined' || window.self === window.top) return;
    const toRelativePath = (pathname: string) => (
      pathname.startsWith(EMBED_BASE)
        ? pathname.slice(EMBED_BASE.length) || '/'
        : (pathname || '/')
    );

    if (isStudioPaneEmbed()) {
      let lastReported = '';
      const notifyActiveCanvas = (pathname: string) => {
        const parsed = parseWorkspacePath(toRelativePath(pathname));
        if (!parsed?.projectId || !parsed.canvasId || parsed.viewMode !== 'canvas') return;
        const key = `${parsed.projectId}:${parsed.canvasId}`;
        if (key === lastReported) return;
        lastReported = key;
        window.parent.postMessage(
          { type: 'opentv:active-canvas', projectId: parsed.projectId, canvasId: parsed.canvasId },
          window.location.origin,
        );
      };
      notifyActiveCanvas(router.state.location.pathname);
      return router.subscribe((state) => {
        notifyActiveCanvas(state.location.pathname);
      });
    }

    const toRelativeRoute = (pathname: string, search: string) => {
      const relPath = toRelativePath(pathname);
      const parsed = parseWorkspacePath(relPath);
      if (parsed?.viewMode === 'interactive' && search) {
        const params = new URLSearchParams(search);
        const filtered = new URLSearchParams();
        const story = params.get('story')?.trim();
        const mode = params.get('mode')?.trim().toLowerCase();
        if (story && /^[a-zA-Z0-9_-]{3,80}$/.test(story)) filtered.set('story', story);
        if (mode === 'edit' || mode === 'split' || mode === 'play') filtered.set('mode', mode);
        const serialized = filtered.toString();
        if (serialized) return `${relPath}?${serialized}`;
      }
      return relPath;
    };

    const notify = (pathname: string, search: string) => {
      window.parent.postMessage({ type: 'opentv:route', path: toRelativeRoute(pathname, search) }, window.location.origin);
    };
    notify(router.state.location.pathname, router.state.location.search);
    const unsubscribe = router.subscribe((state) => {
      notify(state.location.pathname, state.location.search);
    });
    const handleHostMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== window.parent) return;
      const data = event.data as { type?: unknown; path?: unknown } | null;
      if (!data) return;
      if (data.type === 'opentv:refresh-projects') {
        const state = useAppStore.getState();
        void state.refreshProjects();
        if (state.homeTab === 'assets' || toRelativePath(router.state.location.pathname) === '/assets') {
          void state.refreshAllAssets();
        }
        return;
      }
      if (data.type !== 'opentv:navigate' || typeof data.path !== 'string') return;
      const target = data.path.startsWith('/') && !data.path.startsWith('//') ? data.path : '/';
      const currentRel = toRelativeRoute(router.state.location.pathname, router.state.location.search);
      if (target !== currentRel) {
        void router.navigate(target);
      }
    };
    window.addEventListener('message', handleHostMessage);
    return () => {
      unsubscribe();
      window.removeEventListener('message', handleHostMessage);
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
