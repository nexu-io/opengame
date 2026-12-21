import { useEffect } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import type { AppEvent } from '@shared/types';
import { cloudEnabled } from '../api/cloud';
import { subscribeEvents } from '../api/sse';
import { parseWorkspacePath } from '../router/paths';
import { useAppStore } from '../store/useAppStore';

export function CloudStudio() {
  const { pathname } = useLocation();
  const target = parseWorkspacePath(pathname);
  const handleAppEvent = useAppStore(s => s.handleAppEvent);

  useEffect(() => subscribeEvents((event: AppEvent) => {
    handleAppEvent(event);
  }), [handleAppEvent]);

  const disabled = /^\/(settings|plugins|pricing|usage|skills|academy|challenge)(\/|$)/.test(pathname) ||
    (pathname === '/remake' && !cloudEnabled('AdaptStudio')) ||
    (pathname === '/mcp-hub' && !cloudEnabled('RemoteMcp')) ||
    ((pathname === '/interactive' || target?.viewMode === 'interactive') && !cloudEnabled('InteractiveStudio'));

  return disabled ? <Navigate replace to="/" /> : <Outlet />;
}
