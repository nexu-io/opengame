// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { EmbeddedLoginModal } from './EmbeddedLoginModal';
import { armGuestStudioAutoSubmit, clearAuthPendingDraft, hasPendingGuestStudioAutoSubmit, readAuthPendingDraft, saveAuthPendingDraft } from './authRecoveryStore';

const confirmed = vi.hoisted(() => vi.fn(async () => ({ state: 'signed-in' })));
vi.mock('./AccountSettings', () => ({
  probeHostedAccountAfterSignIn: confirmed,
  useAccountSummary: () => ({ account: { state: 'signed-out' }, error: false }),
  buildLoginUrl: () => '/auth/login?returnTo=%2Fexplore',
}));
vi.mock('./googleOneTap', () => ({ MotionGoogleOneTap: () => null }));

let host: HTMLElement;
let root: Root;
let fetcher: ReturnType<typeof vi.fn>;
const defaultBegin = { providers: ['email', 'github', 'apple'], turnstile: { enabled: false }, attemptId: 'fixture-attempt', embeddedEmailEnabled: true };

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  fetcher = vi.fn(async (url: string) => {
    if (url.endsWith('/begin')) return Response.json(defaultBegin);
    if (url.endsWith('/cancel') || url.endsWith('/finish')) return new Response(null, { status: 204 });
    if (url.endsWith('/start')) return Response.json({ kind: 'password' });
    return Response.json({ authenticated: true });
  });
  vi.stubGlobal('fetch', fetcher);
  confirmed.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  clearAuthPendingDraft();
});

async function render(props: Partial<ComponentProps<typeof EmbeddedLoginModal>> = {}) {
  await act(async () => root.render(<EmbeddedLoginModal open mode="guest" hookId="header_signin" onClose={() => {}} {...props} />));
}
async function fill(name: string, value: string) {
  await act(async () => {
    const input = host.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function submit() {
  await act(async () => { host.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
}

it('confirms the server session, restores the draft, and never invokes a saved send callback', async () => {
  const onCompleted = vi.fn();
  const onAuthSuccess = vi.fn();
  const onBeforeAuthRedirect = vi.fn();
  armGuestStudioAutoSubmit('image/fixture');
  await render({ onCompleted, onAuthSuccess, onBeforeAuthRedirect, pendingRedirectDraft: { action: 'create_game', instruction: 'Draft game' } });
  expect(hasPendingGuestStudioAutoSubmit('image/fixture')).toBe(false);
  expect(host.textContent).toContain('GitHub · Opens provider page');
  expect(host.textContent).toContain('Apple · Opens provider page');
  await fill('email', 'fixture@example.test');
  await submit();
  await fill('password', 'fixture-password');
  await submit();
  expect(confirmed).toHaveBeenCalledTimes(1);
  expect(onBeforeAuthRedirect).toHaveBeenCalledTimes(1);
  expect(onAuthSuccess).not.toHaveBeenCalled();
  expect(onCompleted).toHaveBeenCalledTimes(1);
  expect(readAuthPendingDraft()).toMatchObject({ action: 'create_game', instruction: 'Draft game' });
  expect(readAuthPendingDraft()?.autoResume).toBeFalsy();
});

it.each([
  { action: 'game_reaction', gameId: 'fixture-game', reactionValue: 1 },
  { action: 'game_favorite', gameId: 'fixture-game', favoriteValue: true },
] as const)('resumes the explicit $action click once, after account sync, without replacing an authoring draft', async pendingRedirectDraft => {
  saveAuthPendingDraft({ action: 'start_session', instruction: 'Keep my draft', autoResume: true });
  const order: string[] = [];
  const accountChanged = () => order.push('account');
  window.addEventListener('motion:account-changed', accountChanged);
  const onAuthSuccess = vi.fn(async () => { order.push('interaction'); });
  const onCompleted = vi.fn(() => { order.push('completed'); });
  try {
    await render({ pendingRedirectDraft, onAuthSuccess, onCompleted });
    await fill('email', 'fixture@example.test');
    await submit();
    await fill('password', 'fixture-password');
    await submit();
    expect(confirmed).toHaveBeenCalledTimes(1);
    expect(onAuthSuccess).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['account', 'interaction', 'completed']);
    expect(readAuthPendingDraft()).toMatchObject({ action: 'start_session', instruction: 'Keep my draft' });
    expect(readAuthPendingDraft()?.autoResume).toBeFalsy();
  } finally {
    window.removeEventListener('motion:account-changed', accountChanged);
  }
});

it.each([
  { action: 'game_reaction', gameId: 'fixture-game', reactionValue: 1 },
  { action: 'game_favorite', gameId: 'fixture-game', favoriteValue: true },
] as const)('persists only the explicit $action for a hosted redirect', async pendingRedirectDraft => {
  const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
  const onAuthSuccess = vi.fn();
  try {
    await render({ pendingRedirectDraft, onAuthSuccess, returnTo: '/explore' });
    await act(async () => { [...host.querySelectorAll('button')].find(button => button.textContent?.includes('GitHub'))!.click(); });
    expect(assign).toHaveBeenCalledTimes(1);
    expect(readAuthPendingDraft()).toMatchObject({ ...pendingRedirectDraft, returnTo: '/explore', autoResume: true });
    expect(onAuthSuccess).not.toHaveBeenCalled();
  } finally {
    assign.mockRestore();
  }
});

it('preserves an unrelated authoring draft over a hosted game interaction without replaying generation', async () => {
  saveAuthPendingDraft({ action: 'start_session', instruction: 'Keep my draft', autoResume: true });
  const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
  try {
    await render({ pendingRedirectDraft: { action: 'game_favorite', gameId: 'fixture-game', favoriteValue: true } });
    await act(async () => { [...host.querySelectorAll('button')].find(button => button.textContent?.includes('Apple'))!.click(); });
    expect(assign).toHaveBeenCalledTimes(1);
    expect(readAuthPendingDraft()).toMatchObject({ action: 'start_session', instruction: 'Keep my draft' });
    expect(readAuthPendingDraft()?.autoResume).toBeFalsy();
  } finally {
    assign.mockRestore();
  }
});

it('keeps the modal open for an invalid code, supports registration and displays rate limits', async () => {
  let attempts = 0;
  fetcher.mockImplementation(async (url: string) => {
    if (url.endsWith('/begin')) return Response.json(defaultBegin);
    if (url.endsWith('/cancel') || url.endsWith('/finish')) return new Response(null, { status: 204 });
    if (url.endsWith('/start')) return Response.json({ kind: 'register' });
    if (url.endsWith('/resend')) return Response.json({ code: 'OTP_RATE_LIMITED', retryAfterSeconds: 60 }, { status: 429 });
    if (url.endsWith('/verify') && ++attempts === 1) return Response.json({ code: 'INVALID_OTP' }, { status: 400 });
    if (url.endsWith('/verify')) return Response.json({ stage: 'profile', needsName: true });
    return Response.json({ authenticated: true });
  });
  const onCompleted = vi.fn();
  await render({ onCompleted });
  await fill('email', 'fixture@example.test');
  await submit();
  await act(async () => { [...host.querySelectorAll('button')].find(button => button.textContent === 'Resend code')!.click(); });
  expect(host.textContent).toContain('Please wait before requesting another code.');
  await fill('otp', '000000');
  await submit();
  expect(host.textContent).toContain('Incorrect verification code.');
  expect(onCompleted).not.toHaveBeenCalled();
  await fill('otp', '123456');
  await submit();
  await fill('name', 'Fixture');
  await fill('password', 'fixture-password');
  await submit();
  expect(onCompleted).toHaveBeenCalledTimes(1);
});

it('cancels an uncommitted attempt on close without confirming a session', async () => {
  const onClose = vi.fn();
  await render({ onClose });
  await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click(); });
  expect(onClose).toHaveBeenCalledTimes(1);
  act(() => root.unmount());
  expect(fetcher.mock.calls.some(([url]) => url === '/auth/embedded/cancel')).toBe(true);
  expect(confirmed).not.toHaveBeenCalled();
  root = createRoot(host);
});

it('does not begin a closed controlled modal, and cancels the attempt when open changes to false', async () => {
  await render({ open: false });
  expect(fetcher).not.toHaveBeenCalled();
  await render({ open: true });
  expect(fetcher.mock.calls.some(([url]) => url === '/auth/embedded/begin')).toBe(true);
  await render({ open: false });
  expect(fetcher.mock.calls.some(([url]) => url === '/auth/embedded/cancel')).toBe(true);
  expect(host.querySelector('dialog')).toBeNull();
});
