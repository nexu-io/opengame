import { createContext, createElement, useContext, type ReactNode } from 'react';

export type OpenDesignRoute =
  | { kind: 'home'; view?: 'studio' | 'projects' | 'systems' }
  | { kind: 'project'; projectId: string; fileName: string | null };

export interface NavigateOptions {
  replace?: boolean;
  onCancel?: () => void;
  onCommit?: () => void;
}

type NavigationGuard = () => boolean | Promise<boolean>;

interface RouterBridge {
  route: OpenDesignRoute;
  navigate: (next: OpenDesignRoute, options?: NavigateOptions) => void;
}

const guards = new Set<NavigationGuard>();

let activeNavigate: ((next: OpenDesignRoute, options?: NavigateOptions) => void) | null = null;

const RouteContext = createContext<RouterBridge>({
  route: { kind: 'home', view: 'studio' },
  navigate: () => {},
});

export function OpenDesignRouterProvider({
  route,
  onNavigate,
  children,
}: {
  route: OpenDesignRoute;
  onNavigate: (next: OpenDesignRoute, options?: NavigateOptions) => void;
  children: ReactNode;
}) {
  activeNavigate = onNavigate;
  return createElement(RouteContext.Provider, { value: { route, navigate: onNavigate } }, children);
}

export function useRoute(): OpenDesignRoute {
  return useContext(RouteContext).route;
}

export function registerNavigationGuard(guard: NavigationGuard): () => void {
  guards.add(guard);
  return () => {
    guards.delete(guard);
  };
}

export function navigate(next: OpenDesignRoute, options?: NavigateOptions): void {
  for (const guard of guards) {
    const allowed = guard();
    if (allowed === false) {
      options?.onCancel?.();
      return;
    }
  }
  activeNavigate?.(next, options);
}
