import { htmlCommunityAvailable } from '../utils/htmlCommunityAvailable';
import { mergedStudioPath, specialtyStudios } from '../../../shared/merged-studio-path';
import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  Outlet,
  useLocation,
  useNavigationType,
  RouterProvider,
  replace,
  createBrowserRouter,
  createMemoryRouter,
  type RouteObject,
} from 'react-router';
import { gameShellEnabled, gameShellTarget } from '../utils/gameShell';
import { motionLaneEnabled, motionLaneTarget } from '../utils/motionLane';
import { publicUrl, registerStudioRoutes, studioHref, studioPathname, studioRouterBasename } from '../utils/publicBase';
import { registerWorkspaceHistoryBridge, type WorkspaceLocationState } from '../utils/workspaceHistory';
import { LOCALIZED_MODEL_HUB_SLUGS, MODEL_HUB_LOCALES, localizedModelHubPath } from '../../../shared/localized-model-hub';
import { LocalizedModelHubRoute } from './LocalizedModelHubRoute';
import { LegacyQueryRedirect } from './LegacyQueryRedirect';
import { getRouteDefinition, type WorkspaceRouteId } from './routeRegistry';
import { isSpaRoutePath, openTemplateTarget } from '../../../shared/spa-routes';

// Only the SPA routes move under the merged-site page prefix; public-site pages such as /pricing stay at the root.
registerStudioRoutes(path => isSpaRoutePath(path, htmlCommunityAvailable()));

export type AppRouteHandle = {
  id: WorkspaceRouteId;
  keepAlive: boolean;
  standalone: boolean;
  trackingPage: ReturnType<typeof getRouteDefinition>['trackingPage'];
};

function handleFor(id: WorkspaceRouteId): AppRouteHandle {
  const def = getRouteDefinition(id);
  return {
    id: def.id,
    keepAlive: def.keepAlive,
    standalone: def.standalone,
    trackingPage: def.trackingPage,
  };
}

/**
 * Declarative React Router route tree backed by `workspaceRouteRegistry`.
 * Every semantic path prefix from `shared/spa-routes.ts` plus root `/` renders
 * through the unified App Shell layout while attaching route metadata via `handle`.
 */
export function createAppRouteObjects(shellElement: ReactNode): RouteObject[] {
  const leaf = (path: string, id: WorkspaceRouteId, element: ReactNode = null): RouteObject => ({
    path,
    handle: handleFor(id),
    element,
  });

  return [
    {
      path: '/',
      element: gameShellEnabled() ? <GameShellBoundary>{shellElement}</GameShellBoundary> : shellElement,
      children: [
        { index: true, handle: handleFor('agent'), element: <LegacyQueryRedirect /> },
        {
          ...leaf('open', 'not-found'),
          caseSensitive: true,
          async loader({ request }) {
            const target = openTemplateTarget(new URL(request.url).search);
            if (!target) return replace('/404');
            try {
              const { motionApi } = await import('../motion/useWorkspace');
              const detail = await motionApi<{ id: string }>(target.detail, {
                signal: request.signal,
                suppressAuthRecovery: true,
              });
              if (detail.id === target.slug) return replace(studioRouterBasename() ? mergedStudioPath(target.href) : target.href);
            } catch (error) {
              if (request.signal.aborted) throw error;
            }
            return replace('/404');
          },
        },
        leaf('explore', 'explore'),
        leaf('explore/:community', 'explore'),
        ...(htmlCommunityAvailable() ? [
          leaf('html-explore', 'html-community'),
          leaf('html-explore/:id', 'html-community'),
          leaf('html-explore/category/:category', 'html-community'),
          leaf('html-explore/tag/:tag', 'html-community'),
          leaf(':locale/html-explore', 'html-community'),
          leaf(':locale/html-explore/:id', 'html-community'),
          leaf(':locale/html-explore/category/:category', 'html-community'),
          leaf(':locale/html-explore/tag/:tag', 'html-community'),
          leaf('html', 'html-community'),
          leaf('html/:id', 'html-community'),
          leaf('html/category/:category', 'html-community'),
          leaf('html/tag/:tag', 'html-community'),
          leaf(':locale/html', 'html-community'),
          leaf(':locale/html/:id', 'html-community'),
          leaf(':locale/html/category/:category', 'html-community'),
          leaf(':locale/html/tag/:tag', 'html-community'),
          leaf('profile', 'profile'),
          leaf('profile/:tab', 'profile'),
        ] : []),
        leaf('agent', 'agent'),
        leaf('agent/:chatId', 'agent'),
        leaf('create/:scene', 'studio'),
        ...(motionLaneEnabled() && !studioRouterBasename() ? [] : [leaf('motion', 'motion')]),
        leaf('short-drama', 'short-drama'),
        leaf('cinema', 'cinema'),
        leaf('cinema/:scene', 'studio'),
        leaf('design', 'design'),
        leaf('design/projects/:projectId', 'design'),
        leaf('design/:scene', 'design'),
        leaf('sound', 'studio'),
        leaf('sound/:tab', 'studio'),
        leaf('audio', 'studio'),
        leaf('audio/:tab', 'studio'),
        { ...leaf('game', 'game', <LegacyQueryRedirect />), caseSensitive: true },
        { ...leaf('studios/game', 'game', <LegacyQueryRedirect />), caseSensitive: true },
        ...['game', 'studios/game'].flatMap(base =>
          ([
            [base + '/app', 'game'],
            [base + '/play/:slug', 'game'],
            [base + '/app?/explore', 'explore'],
            [base + '/app?/editor/:projectId', 'editor'],
          ] as const).map(([path, id]) => ({
            ...leaf(path, id, <LegacyQueryRedirect />),
            caseSensitive: true,
          })),
        ),
        leaf('studios/:studioId', 'skills'),
        leaf('studios/:studioId/:scene', 'studio'),
        leaf('scenarios', 'scenarios'),
        leaf('scenarios/:id', 'scenario'),
        leaf('apps', 'apps'),
        leaf('apps/:slug', 'apps'),
        leaf('skills', 'skills'),
        leaf('skills/:id', 'skills'),
        leaf('plugins', 'plugins'),
        leaf('plugins/:skill', 'plugins'),
        ...LOCALIZED_MODEL_HUB_SLUGS.flatMap(slug => [
          ...MODEL_HUB_LOCALES.map(locale => ({
            ...leaf(localizedModelHubPath(locale, slug).slice(1), 'model-hub', <LocalizedModelHubRoute />),
            caseSensitive: true,
          })),
          { ...leaf(`zh/models/${slug}`, 'model-hub', <LocalizedModelHubRoute />), caseSensitive: true },
          { ...leaf(`model-hub/${slug}`, 'model-hub', <LocalizedModelHubRoute />), caseSensitive: true },
          { ...leaf(`models/hub/${slug}`, 'model-hub', <LocalizedModelHubRoute />), caseSensitive: true },
        ]),
        leaf('model-hub', 'model-hub'),
        leaf('model-hub/:id', 'model-hub'),
        leaf('models/hub/:id', 'model-hub'),
        leaf('models/:id', 'model-overview'),
        leaf('models/*', 'model-overview'),
        leaf('assets', 'assets'),
        leaf('assets/:id', 'assets'),
        leaf('brand-kit', 'brand-kit'),
        leaf('brand-kit/:id', 'brand-kit'),
        leaf('account', 'settings'),
        leaf('account/:section', 'settings'),
        leaf('settings', 'settings'),
        leaf('settings/:section', 'settings'),
        ...(studioRouterBasename() ? [
          leaf('mcp/', 'mcp'),
          leaf('game/:scene', 'studio'),
          ...specialtyStudios.filter(id => id !== 'game').flatMap(id => [
            leaf(id, 'skills'),
            leaf(id + '/:scene', 'studio'),
          ]),
        ] : []),
        leaf('mcp-setup', 'mcp'),
        leaf('mcp-setup/:client', 'mcp'),
        leaf('templates', 'templates'),
        leaf('editor', 'editor'),
        leaf('editor/:projectId', 'editor'),
        leaf('404', 'not-found'),
        leaf('*', 'not-found'),
      ],
    },
  ];
}

export type AppRouterOptions = {
  memory?: boolean;
  initialEntries?: string[];
};

export function createAppRouter(shellElement: ReactNode, options?: AppRouterOptions) {
  const basename = studioRouterBasename();
  if (!options?.memory && basename) {
    const { pathname, search, hash } = location;
    const relative = pathname.startsWith(basename + '/') ? pathname.slice(basename.length) : pathname;
    const canonical = basename + mergedStudioPath(relative);
    if (canonical !== pathname && (pathname.startsWith(basename + '/') || pathname.startsWith('/studios/'))) {
      history.replaceState(history.state, '', canonical + search + hash);
    }
  }
  const routes = createAppRouteObjects(shellElement);
  return options?.memory
    ? createMemoryRouter(routes, { initialEntries: options.initialEntries ?? ['/'] })
    // Under the merged-site page prefix the router matches and links below its basename; without it the basename is unset.
    : createBrowserRouter(routes, { basename: studioRouterBasename() });
}

function GameShellBoundary({ children }: { children: ReactNode }) {
  const route = useLocation();
  const action = useNavigationType();
  const target = gameShellTarget(route);
  const initialKey = useRef(route.key);
  useLayoutEffect(() => {
    if (!target) return;
    // An initial document already served here by a misconfigured gateway
    // must not reload itself. Later navigations have committed a history
    // entry, so replace that entry to preserve Back and Forward.
    if (action === 'POP' && route.key === initialKey.current &&
        target === studioPathname() + location.search + location.hash) return;
    location.replace(publicUrl(target));
  }, [target, action, route.key]);
  return target ? null : children;
}

const ShellSlotContext = createContext<ReactNode>(null);

function ShellSlot() {
  const children = useContext(ShellSlotContext);
  const route = useLocation();
  const target = motionLaneEnabled()
    ? motionLaneTarget(new URL(route.pathname + route.search + route.hash, location.origin), new URL(studioHref()))
    : null;
  useLayoutEffect(() => {
    // Replace direct bookmarks so Back cannot bounce between the alias and the shell.
    if (target && target !== studioPathname() + location.search + location.hash) location.replace(publicUrl(target));
  }, [target]);
  if (target) return null;
  return (
    <>
      {children}
      <Outlet />
    </>
  );
}

/**
 * Root React Router Data Router provider that connects `workspaceHistory`
 * to the active router instance, stays safe across React StrictMode remounts,
 * and cleans up on unmount.
 */
export function StudioRouterProvider({
  children,
  memory,
  initialEntries,
}: {
  children: ReactNode;
  memory?: boolean;
  initialEntries?: string[];
}) {
  const [router, setRouter] = useState(() => createAppRouter(<ShellSlot />, { memory, initialEntries }));
  const disposedRef = useRef(false);

  useLayoutEffect(() => {
    if (disposedRef.current) {
      disposedRef.current = false;
      setRouter(createAppRouter(<ShellSlot />, { memory, initialEntries }));
      return;
    }

    const memoryKeys: string[] = [router.state.location.key];
    let memoryIdx = 0;
    const unsubscribe = memory
      ? router.subscribe(state => {
          const key = state.location.key;
          if (state.historyAction === 'PUSH') {
            memoryKeys.splice(memoryIdx + 1, memoryKeys.length - (memoryIdx + 1), key);
            memoryIdx = memoryKeys.length - 1;
          } else if (state.historyAction === 'REPLACE') {
            memoryKeys[memoryIdx] = key;
          } else if (state.historyAction === 'POP') {
            const found = memoryKeys.indexOf(key);
            if (found >= 0) memoryIdx = found;
          }
        })
      : null;

    const unregister = registerWorkspaceHistoryBridge({
      navigate: (to, options) => {
        if (typeof to === 'number') {
          return Promise.resolve(router.navigate(to)).then(() => undefined);
        }
        return Promise.resolve(
          router.navigate(studioRouterBasename() ? mergedStudioPath(to) : to, {
            replace: options?.replace,
            state: options?.state as WorkspaceLocationState | undefined,
          }),
        ).then(() => undefined);
      },
      getLocationState: () => router.state.location.state,
      getIndex: () => {
        if (memory) return memoryIdx;
        const rrIdx = history.state?.idx;
        if (Number.isSafeInteger(rrIdx) && rrIdx >= 0) return rrIdx;
        return 0;
      },
    });

    return () => {
      unsubscribe?.();
      unregister();
      router.dispose();
      disposedRef.current = true;
    };
  }, [router, memory]);

  return (
    <ShellSlotContext.Provider value={children}>
      <RouterProvider router={router} />
    </ShellSlotContext.Provider>
  );
}
