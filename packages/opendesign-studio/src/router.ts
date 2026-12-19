import { createContext, createElement, useContext, type ReactNode } from 'react';

export type OpenDesignRoute =
  | { kind: 'home'; view?: 'studio' | 'projects' | 'systems' }
  | { kind: 'project'; projectId: string; fileName: string | null };

export interface NavigateOptions {
  replace?: boolean;
  onCancel?: () => void;
  onCommit?: () => void;
}

type NavigationGuard = (leaving: boolean) => boolean;

interface RouterBridge {
  route: OpenDesignRoute;
  navigate: (next: OpenDesignRoute, options?: NavigateOptions) => void;
}

const guards = new Map<NavigationGuard, () => boolean>();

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

export function registerNavigationGuard(guard: NavigationGuard, active = () => true): () => void {
  guards.set(guard, active);
  return () => {
    guards.delete(guard);
  };
}

export function hasActiveNavigationGuards(): boolean {
  return Array.from(guards.values()).some(active => active());
}

export function confirmNavigation(leaving = true): boolean {
  for (const [guard, active] of guards) {
    if (active() && !guard(leaving)) return false;
  }
  return true;
}

export function navigate(next: OpenDesignRoute, options?: NavigateOptions): void {
  if (!confirmNavigation()) return options?.onCancel?.();
  activeNavigate?.(next, options);
}
