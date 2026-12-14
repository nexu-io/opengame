import type { PendingIntent, SessionAccount, SignInRequest } from '@opendesignai/contracts';
import type { AccountSummary } from '../../../../../shared/provider-directory.ts';
import { getGameHost, isCurrentGameHost } from '../binding.ts';
import type { GameHost } from '../types.ts';

// Match the Studio handoff deadline and leave the gateway its full 15-minute authorization window.
const LOGIN_TIMEOUT = 16 * 60_000;

type Attempt = {
  started: boolean;
  confirmation?: SessionAccount;
  entryId: string;
  intent?: PendingIntent;
  onAuthSuccess?: () => void | Promise<void>;
  onAuthCancel?: () => void;
};
type Login = Pick<SignInRequest, 'hookId' | 'mode' | 'returnTo' | 'intent' | 'entryId'> &
  Pick<Attempt, 'onAuthSuccess' | 'onAuthCancel'>;

interface Callbacks {
  changed(): void;
  confirm(account: SessionAccount, cancelled?: boolean): Promise<void>;
}

export function createSignIn(
  { session, chrome, signal, basePath }: Pick<GameHost, 'session' | 'chrome' | 'signal' | 'basePath'>,
  callbacks: Callbacks,
) {
  let attempt: Attempt | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  // The shell shares a single intent slot across products. Never clear a newer or foreign intent.
  async function clearIntent(intent?: PendingIntent) {
    if (!intent?.idempotencyKey || signal.aborted) return;
    const result = await session.readPendingIntent();
    const saved = result.ok && result.data.intent;
    if (!saved || signal.aborted || saved.idempotencyKey !== intent.idempotencyKey ||
        saved.action !== intent.action || saved.returnTo !== intent.returnTo) return;
    const cleared = await session.clearPendingIntent();
    if (!cleared.ok) throw new Error('Could not clear sign-in intent');
  }

  function takeAttempt() {
    clearTimeout(timer);
    const previous = attempt;
    attempt = undefined;
    return previous;
  }

  async function cancel() {
    const previous = takeAttempt();
    if (!previous) return;
    callbacks.changed();
    try {
      previous.onAuthCancel?.();
    } catch {
      console.warn('Game sign-in cancellation callback failed');
    }
    // A declined prompt cannot authorize a replay, but another tab may have signed in.
    const sync = !attempt && previous.confirmation && !signal.aborted
      ? callbacks.confirm(previous.confirmation, true) : undefined;
    await Promise.all([sync, clearIntent(previous.intent)]);
  }

  async function login(request: Login) {
    signal.throwIfAborted();
    if (attempt) {
      request.onAuthCancel?.();
      throw new Error('Sign-in is already in progress');
    }
    const mount = getGameHost();
    if (mount.signal !== signal) throw new Error('Game mount changed');
    const entryId = request.entryId || crypto.randomUUID();
    const intent = request.intent;
    const pending: Attempt = { ...request, entryId, started: false };
    attempt = pending;
    callbacks.changed();
    try {
      // The composer queues its draft synchronously. A redirect can tear down the entire
      // product, so wait for durable writes before asking the shell to leave this page.
      await mount.storage.flush();
      signal.throwIfAborted();
      if (!isCurrentGameHost(mount) || attempt !== pending) throw new DOMException('Sign-in cancelled', 'AbortError');
      if (intent) {
        const saved = await session.savePendingIntent({ intent });
        signal.throwIfAborted();
        if (saved.ok && attempt !== pending) await clearIntent(intent);
        if (!saved.ok || !isCurrentGameHost(mount) || attempt !== pending) throw new Error('Could not save sign-in intent');
      }
      const result = await chrome.requestSignIn({
        hookId: request.hookId, entryId, mode: request.mode ?? 'account',
        returnTo: request.returnTo ?? basePath,
      });
      signal.throwIfAborted();
      if (!isCurrentGameHost(mount) || attempt !== pending || !result.ok || !result.data.started) throw new Error('Could not start sign-in');
      pending.started = true;
      if (pending.confirmation) {
        await callbacks.confirm(pending.confirmation);
      } else {
        timer = setTimeout(() => {
          // Only stop waiting locally. Expiry belongs to the gateway, and the shell owns the saved intent.
          if (attempt !== pending) return;
          takeAttempt();
          callbacks.changed();
        }, LOGIN_TIMEOUT);
      }
      // Only accountChanged or a fresh account read confirms completion. A synchronous event
      // may have already resumed the publish effect before this request settled.
      return { state: 'authorizing', signInEntryId: entryId, consoleUrl: basePath } satisfies AccountSummary;
    } catch (error) {
      if (attempt !== pending) throw new DOMException('Sign-in cancelled', 'AbortError');
      await cancel();
      throw error;
    }
  }

  function deferConfirmation(next: SessionAccount) {
    if (!attempt || attempt.started) return false;
    attempt.confirmation = next;
    return true;
  }

  return { login, cancel, takeAttempt, deferConfirmation, clearIntent, entryId: () => attempt?.entryId };
}
