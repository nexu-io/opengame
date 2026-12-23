import { blockWorkspaceWrites, confirmWorkspace, workspaceBlocked, WORKSPACE_TRANSITION } from './workspaceTransition';
import { guardStoredDrafts, canChangeWorkspace, subscribeWorkspaceIdle, WORKSPACE_LOCK } from './workspaceEditGuard';
import { safeLocalStorage, safeSessionStorage } from '../utils/safeStorage';
import { browserRequest } from './diagnosticRequests';
import { isKnownCloudGuest } from '../utils/cloudRuntime';
import { pendingGameLogout } from './odSilentSignIn';
import { dispatchPrivateAccountChanged, subscribePrivateAccountChanged } from './swrCache';
import { apiUrl } from '../../../shared/api-paths';
import { hostAccountPaths } from '../../../gateway/account-paths';
import type { CloudAccountSummary, CloudSummaryApiResponse, CloudWorkspaceSummary } from './cloudAccountTypes';

type StudioSession = {
  authenticated: boolean;
  authMode: string;
  authMethod: string;
  user: { id: string; appUserId: string };
  authUserId: string;
  workspaceMemberId: string;
  activeWorkspaceId: string;
  workspaces: CloudWorkspaceSummary[];
};

type CloudSelection = {
  userId: string;
  appUserId: string;
  workspaceId: string;
  activeWorkspaceId: string;
  activeWorkspaceVersion: number;
  workspaceType: 'personal' | 'team';
  workspaceMemberId: string;
  memberStatus: string;
  lifecycleState: string;
  role: string;
};

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function uniqueWorkspace(directory: CloudWorkspaceSummary[], selection: CloudSelection) {
  if (!Array.isArray(directory)) return;
  const matches = directory.filter(item => item?.externalWorkspaceId === selection.workspaceId);
  if (matches.length === 1 && matches[0].workspaceType === selection.workspaceType && identifier(matches[0].id)) {
    return matches[0];
  }
}

class WorkspaceConflict extends Error {}

async function request<T>(url: string, signal: AbortSignal, body?: object): Promise<T> {
  const response = await browserRequest(url, {
    ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : { method: 'GET' }),
    credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', signal,
  });
  if (body && response.status === 409 && (await response.json()).code === 'WORKSPACE_CHANGED') {
    throw new WorkspaceConflict();
  }
  if (response.status !== 200 || !response.headers.get('content-type')?.startsWith('application/json')) {
    throw new Error('Workspace refresh unavailable');
  }
  return response.json();
}

function selectedWorkspace(session: StudioSession, selection: CloudSelection) {
  if (selection.userId !== session.authUserId || selection.appUserId !== session.user.appUserId ||
      !identifier(selection.workspaceId) || selection.workspaceId !== selection.activeWorkspaceId ||
      !Number.isSafeInteger(selection.activeWorkspaceVersion) || selection.activeWorkspaceVersion < 0 ||
      !['personal', 'team'].includes(selection.workspaceType) || selection.memberStatus !== 'active' ||
      !identifier(selection.workspaceMemberId) || selection.lifecycleState !== 'active' ||
      !['owner', 'admin', 'member'].includes(selection.role)) return;
  return uniqueWorkspace(session.workspaces, selection);
}

// The header, sidebar and settings share one listener and one notification channel.
let workspaceSubscribers = 0;
let stopWorkspaceSync: (() => void) | undefined;
// Automatic switching requires the chat ownership boundary in this Studio build.
const hasChatOwner = './chatOwner.ts' in import.meta.glob('./chatOwner*.ts');
export function subscribeWorkspaceSync(read: () => CloudAccountSummary | null) {
  if (!hasChatOwner) return;
  workspaceSubscribers++;
  stopWorkspaceSync ??= watchCloudWorkspace(() => {
    const account = read();
    if (account?.state !== 'signed-in' || account.authMode !== 'oidc' || account.authMethod !== 'session_cookie' ||
        !account.userId || !account.appUserId || !account.activeWorkspace?.externalWorkspaceId ||
        isKnownCloudGuest() || pendingGameLogout()) return null;
    return account;
  });
  return () => {
    if (--workspaceSubscribers === 0) {
      stopWorkspaceSync?.();
      stopWorkspaceSync = undefined;
    }
  };
}

export function watchCloudWorkspace(account: () => CloudAccountSummary | null) {
  const local = safeLocalStorage();
  if (location.protocol !== 'https:' || !navigator.locks || !local || !safeSessionStorage()) return () => {};
  const storage = local;
  let channel: BroadcastChannel;
  try { channel = new window.BroadcastChannel('od-auth-session'); } catch { return () => {}; }
  const stopDraftGuard = guardStoredDrafts();
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let pending = workspaceBlocked();
  let revision = 0;
  let checkedDraft = -1;
  let running = false;
  let signingOut = false;
  let navigating = false;
  let preflight = false;
  let retry: number | undefined;
  let delay = 500;

  function freeze() {
    blockWorkspaceWrites();
    if (canChangeWorkspace()) document.body.inert = true;
  }

  function resume() {
    pending = false;
    preflight = false;
    confirmWorkspace();
    document.body.inert = false;
  }

  function reload() {
    if (signal.aborted || !canChangeWorkspace()) return;
    navigating = true;
    // A cancelled navigation (including HTTP 204) leaves this document alive.
    // Retry navigation, never use the timer to infer a successful switch.
    retry = window.setTimeout(() => {
      navigating = false;
      run();
    }, Math.max(3000, delay));
    delay = Math.min(Math.max(3000, delay) * 2, 30_000);
    location.reload();
  }

  async function reconcile(exclusive: boolean) {
    if (signal.aborted || (!pending && !workspaceBlocked())) return;
    const idle = canChangeWorkspace();
    const deferred = !workspaceBlocked() && (!idle || !exclusive);
    if (!workspaceBlocked() && (!account() || signingOut || (deferred && checkedDraft === revision))) return;
    preflight = !workspaceBlocked() && !deferred;
    if (!deferred) freeze();
    const start = revision;
    const read = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
    const current = () => !read.aborted && start === revision;
    const session = await request<StudioSession>('/auth/me', read);
    if (!current() || !session.authenticated || session.authMethod !== 'session_cookie' ||
        session.authMode !== 'oidc' || !identifier(session.user?.id) || !identifier(session.user.appUserId) ||
        !identifier(session.authUserId) || !identifier(session.activeWorkspaceId)) return;
    if (deferred) {
      // A draft can stay writable only while the session still belongs to its editor.
      const editor = account();
      checkedDraft = start;
      if (editor?.userId !== session.user.id || editor.activeWorkspace?.id !== session.activeWorkspaceId) freeze();
      return;
    }
    const selection = await request<CloudSelection>(hostAccountPaths.currentWorkspace, read);
    const target = selectedWorkspace(session, selection);
    if (!current() || !target) return;
    const owner = account();
    if (!owner) {
      dispatchPrivateAccountChanged(false, true);
      return;
    }
    const previousWorkspaceId = session.activeWorkspaceId;
    if (target.id === previousWorkspaceId && selection.workspaceMemberId !== session.workspaceMemberId) return;
    const failure = JSON.stringify([session.user.id, previousWorkspaceId, target.id, selection.activeWorkspaceVersion]);
    const marker = storage.getItem(WORKSPACE_TRANSITION);
    // A failed switch may leave the old workspace active. Never retry the same
    // failed selection in a peer or on boot, or move its draft to the target.
    if (previousWorkspaceId !== target.id && !marker?.endsWith(':' + failure)) {
      if (!exclusive || signingOut || !canChangeWorkspace() ||
          owner.userId !== session.user.id || owner.appUserId !== session.user.appUserId) return;
      const { userId, appUserId, workspaceId, activeWorkspaceId, workspaceMemberId, workspaceType,
        memberStatus, role, lifecycleState } = selection;
      const id = crypto.randomUUID();
      preflight = false;
      storage.setItem(WORKSPACE_TRANSITION, 'pending:' + id);
      let switched = false;
      let conflict = false;
      try {
        const result = await request<{ ok: boolean; activeWorkspaceId: string }>(
          apiUrl('account/workspaces/sync'), read, { userId, appUserId, workspaceId, activeWorkspaceId,
            workspaceMemberId, workspaceType, memberStatus, role, lifecycleState, previousWorkspaceId });
        switched = result.ok === true && result.activeWorkspaceId === target.id;
        if (switched && current()) {
          const after = await request<CloudSelection>(hostAccountPaths.currentWorkspace, read);
          if (after.activeWorkspaceVersion > selection.activeWorkspaceVersion) revision++;
        }
      } catch (error) {
        if (!(error instanceof WorkspaceConflict)) throw error;
        // Even an unchanged workspace ID can have a newer revision. Re-read the
        // session and current selection before deciding whether another write is needed.
        conflict = true;
      } finally {
        storage.setItem(WORKSPACE_TRANSITION, switched || conflict ? id : id + ':' + failure);
        if (!conflict && (start === revision || signingOut)) reload();
      }
      return;
    }
    const summary = await request<CloudSummaryApiResponse>(apiUrl('account/summary'), read);
    if (!current() || !summary.authenticated || summary.authMethod !== session.authMethod ||
        summary.authMode !== session.authMode || summary.user?.id !== session.user.id ||
        summary.user.appUserId !== session.user.appUserId || summary.activeWorkspace?.id !== previousWorkspaceId ||
        !identifier(summary.activeWorkspace.externalWorkspaceId) ||
        !session.workspaces.some(w => w.id === previousWorkspaceId &&
          w.externalWorkspaceId === summary.activeWorkspace?.externalWorkspaceId)) return;
    const active = account();
    if (!active) return;
    if (active.userId !== session.user.id || active.appUserId !== session.user.appUserId ||
        active.activeWorkspace?.id !== previousWorkspaceId ||
        active.activeWorkspace.externalWorkspaceId !== summary.activeWorkspace.externalWorkspaceId) return reload();
    resume();
  }

  function run() {
    if (signal.aborted || navigating || (!pending && !workspaceBlocked())) return;
    // A peer can enter the write phase while this tab is queued for verification.
    if (workspaceBlocked()) freeze();
    if (running) return;
    window.clearTimeout(retry);
    const start = revision;
    running = true;
    // Serialize verification with writes, independently of draft locks. A tab
    // which acquired a draft during preflight can still verify the old owner.
    void navigator.locks.request(WORKSPACE_TRANSITION, { signal }, () =>
      navigator.locks.request(WORKSPACE_LOCK, { ifAvailable: true }, lock => reconcile(Boolean(lock))))
      .catch(() => {
        if (!signal.aborted && !navigating) console.warn('Workspace refresh unavailable');
      })
      .finally(() => {
        running = false;
        preflight = false;
        if (signal.aborted || navigating || (!pending && !workspaceBlocked())) return;
        if (start !== revision) return run();
        retry = window.setTimeout(run, delay);
        delay = Math.min(delay * 2, 10_000);
      });
  }

  channel.onmessage = ({ data }) => {
    if (data?.type === 'workspace_changed' && Object.keys(data).length === 1 && !signingOut) {
      revision++;
      pending = true;
      delay = 500;
      run();
    } else if (data === 'changed' || data?.type === 'signing_out' || data?.type === 'signed_out') {
      revision++;
      pending = false;
      signingOut = data?.type === 'signing_out';
      if (preflight) resume();
    }
  };
  window.addEventListener('storage', event => {
    if (event.key === WORKSPACE_TRANSITION) run();
  }, { signal });
  const stopAccount = subscribePrivateAccountChanged(run);
  const stopIdle = subscribeWorkspaceIdle(run);
  for (const event of ['focus', 'online', 'pageshow']) window.addEventListener(event, run, { signal });
  for (const event of ['visibilitychange', 'scrollend', 'pause', 'ended', 'close', 'focusout']) {
    document.addEventListener(event, run, { signal, capture: true });
  }
  run();
  return () => {
    lifetime.abort();
    window.clearTimeout(retry);
    channel.close();
    stopAccount();
    stopIdle();
    stopDraftGuard();
  };
}
