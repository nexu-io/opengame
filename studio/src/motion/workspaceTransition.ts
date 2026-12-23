import { apiUrl } from '../../../shared/api-paths';
import { safeLocalStorage, safeSessionStorage } from '../utils/safeStorage';

// Each document remembers its last verified generation. A suspended tab must
// reject writes even before its queued storage event runs.
export const WORKSPACE_TRANSITION = 'om:workspace-transition';
function generation() {
  return safeLocalStorage()?.getItem(WORKSPACE_TRANSITION) ?? null;
}
let verified = generation();
let blocked = Boolean(safeSessionStorage()?.getItem(WORKSPACE_TRANSITION) || verified?.startsWith('pending:'));
const listeners = new Set<() => void>();

export function workspaceBlocked() {
  const latest = generation();
  return blocked || (latest !== null && latest !== verified);
}

export function blockWorkspaceWrites() {
  if (blocked && safeSessionStorage()?.getItem(WORKSPACE_TRANSITION)) return;
  blocked = true;
  safeSessionStorage()?.setItem(WORKSPACE_TRANSITION, 'pending');
  for (const notify of listeners) notify();
}

export function confirmWorkspace() {
  verified = generation();
  blocked = false;
  safeSessionStorage()?.removeItem(WORKSPACE_TRANSITION);
  for (const notify of listeners) notify();
}

export function subscribeWorkspaceBlock(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function blockMutation(method: string, input: string | URL) {
  if (/^(GET|HEAD|OPTIONS)$/i.test(method)) return false;
  const url = new URL(input, location.href);
  if (url.origin !== location.origin) return false;
  const path = url.pathname.replace(/^\/studio(?:\/_api\/(?:game|site))?\//, '/');
  if (!/^\/(?:motion-api|cloud-api|design-api|api)\//.test(path) ||
      path === apiUrl('account/workspaces/sync')) return false;
  return workspaceBlocked();
}

// Never enqueue a write for replay under a different owner. Reject it through
// the caller's existing failed-request path. Authentication remains available.
export function installWorkspaceWriteGuard() {
  if (workspaceBlocked() && document.body) document.body.inert = true;
  const original = window.fetch;
  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  const targets = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
  const wrapped: typeof fetch = (input, init) => {
    const request = input instanceof Request ? input : null;
    if (blockMutation(init?.method ?? request?.method ?? 'GET', request?.url ?? String(input))) {
      return Promise.resolve(new Response(null, { status: 409 }));
    }
    return original.call(window, input, init);
  };
  window.fetch = wrapped;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...args: unknown[]) {
    Reflect.apply(open, this, [method, url, ...args]);
    targets.set(this, { method, url: new URL(url, location.href).href });
  };
  XMLHttpRequest.prototype.send = function (body) {
    const target = targets.get(this);
    if (target && blockMutation(target.method, target.url)) throw new DOMException('', 'InvalidStateError');
    send.call(this, body);
  };
  return () => {
    if (window.fetch === wrapped) window.fetch = original;
    XMLHttpRequest.prototype.open = open;
    XMLHttpRequest.prototype.send = send;
  };
}
