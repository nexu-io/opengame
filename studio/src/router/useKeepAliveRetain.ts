import { useEffect, useMemo, useRef, useState } from 'react';
import { useKeepAliveVisited } from './KeepAliveOutlet';
import type { WorkspaceRouteId } from './routeRegistry';

/**
 * Report a boolean keep-alive retention flag to an optional parent callback and
 * automatically clear it back to `false` on unmount.
 */
export function useReportKeepAliveState(
  retained: boolean,
  onChange?: (retained: boolean) => void,
): void {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const lastReportedRef = useRef<boolean | null>(null);

  useEffect(() => {
    if (lastReportedRef.current === retained) return;
    lastReportedRef.current = retained;
    onChangeRef.current?.(retained);
  }, [retained]);

  useEffect(() => () => {
    if (lastReportedRef.current) {
      lastReportedRef.current = false;
      onChangeRef.current?.(false);
    }
  }, []);
}

/**
 * Workspace-level KeepAlive tracker combining pinned routes (`tv`, `editor`) with
 * busy-aware LRU eviction for `agent` and `assets`.
 */
export function useWorkspaceKeepAlive(
  activeRouteId: WorkspaceRouteId,
  initiallyActive: readonly WorkspaceRouteId[],
) {
  const [agentRetained, setAgentRetained] = useState(false);
  const [assetsRetained, setAssetsRetained] = useState(false);
  const retainedRoutes = useMemo(() => {
    const next = new Set<WorkspaceRouteId>();
    if (agentRetained) next.add('agent');
    if (assetsRetained) next.add('assets');
    return next;
  }, [agentRetained, assetsRetained]);

  const visited = useKeepAliveVisited(activeRouteId, initiallyActive, { retainedRoutes });
  const agentMounted = visited.has('agent');
  const assetsMounted = visited.has('assets');

  useEffect(() => {
    if (!agentMounted && agentRetained) setAgentRetained(false);
  }, [agentMounted, agentRetained]);

  useEffect(() => {
    if (!assetsMounted && assetsRetained) setAssetsRetained(false);
  }, [assetsMounted, assetsRetained]);

  return { visited, setAgentRetained, setAssetsRetained };
}
