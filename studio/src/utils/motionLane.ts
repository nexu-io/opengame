import { useLayoutEffect } from 'react';
import { publicUrl, studioRouterBasename } from './publicBase';

/** The cloud shell decides whether this document shares its origin with a Motion mount. */
export function motionLaneEnabled(): boolean {
  return typeof document !== 'undefined' &&
    !!document.head?.querySelector('meta[data-motion-lane="1"]');
}

function mounted(path: string): boolean {
  return path === '/motion' || path.startsWith('/motion/');
}

function entry(url: URL): boolean {
  const page = url.pathname === '/' ? url.searchParams.get('page') : null;
  return mounted(url.pathname) || page === 'motion' ||
    ((/^\/agent\/?$/.test(url.pathname) || page === 'agent') &&
      url.searchParams.get('mode') === 'motion' && !url.searchParams.get('chat')?.trim());
}

function relative(url: URL): string {
  return url.pathname + url.search + url.hash;
}

function safeReturn(value: string | null, origin: string): string | null {
  if (!value || !/^\/(?!\/)/.test(value) || /[\\\u0000-\u001f\u007f]/.test(value)) return null;
  const url = new URL(value, origin);
  if (url.origin !== origin || url.pathname.startsWith('//') || entry(url)) return null;
  return relative(url);
}

/** Old projects, editor hashes and conversations belong to the original database. */
export function motionLaneTarget(target: URL, current: URL): string | null {
  if (studioRouterBasename() || !motionLaneEnabled() || target.origin !== current.origin || !entry(target)) return null;
  const url = new URL(target);
  if (!mounted(url.pathname)) {
    url.pathname = '/motion';
    url.searchParams.delete('page');
  }
  // Workspace links retain the old editor selection across pages. It belongs only in returnTo.
  if (url.pathname === '/motion' || url.pathname === '/motion/') {
    url.searchParams.delete('project');
    url.searchParams.delete('session');
    if (url.hash.startsWith('#project/')) url.hash = '';
  }
  const source = safeReturn(relative(current), current.origin);
  const back = safeReturn(url.searchParams.get('returnTo'), current.origin);
  url.searchParams.set('returnTo', source ?? back ?? '/explore');
  return relative(url);
}

export function newMotionTarget(): string | null {
  if (!motionLaneEnabled()) return null;
  return motionLaneTarget(new URL('/motion', location.origin), new URL(location.href));
}

const draftGuards = new Set<symbol>();

function warn(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}

// Electron is a UX hint only. The merged desktop site exposes no host bridge.
export function isElectronRenderer() {
  return typeof navigator !== 'undefined' && /\bElectron\//.test(navigator.userAgent);
}

/** A retained composer can still have unsent input while Account settings is open. */
export function useUnsentDraft(dirty: boolean) {
  useLayoutEffect(() => dirty ? guardDraft() : undefined, [dirty]);
}

export function guardDraft() {
  if (!motionLaneEnabled() && !isElectronRenderer()) return;
  const editor = Symbol();
  draftGuards.add(editor);
  window.addEventListener('beforeunload', warn);
  return () => {
    draftGuards.delete(editor);
    if (!draftGuards.size) window.removeEventListener('beforeunload', warn);
  };
}

// A local logout owns navigation until its bounded upstream requests settle.
// Mounted editors still unmount immediately when their account disappears.
let pendingNavigation = 0;

export async function deferLogoutNavigation<T>(logout: () => Promise<T>): Promise<T> {
  pendingNavigation++;
  try {
    return await logout();
  } finally {
    pendingNavigation--;
  }
}

export function redirectToLogin(url: string): void {
  // Desktop may intercept the navigation and keep this document alive.
  window.removeEventListener('beforeunload', warn);
  try {
    window.location.assign(url);
  } finally {
    setTimeout(() => {
      if (draftGuards.size) window.addEventListener('beforeunload', warn);
    }, 0);
  }
}

export function redirectAfterLogout(): void {
  if (pendingNavigation) return;
  draftGuards.clear();
  window.removeEventListener('beforeunload', warn);
  window.location.replace(publicUrl('/'));
}
