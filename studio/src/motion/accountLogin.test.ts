// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { buildLoginUrl } from './accountLogin';
import { optOutOfOdSilentSignIn, resetOdSilentSignInAfterSignIn } from './odSilentSignIn';

const environment = vi.hoisted(() => ({ desktop: false }));
vi.mock('../utils/platformHost', () => ({
  isDesktopApp: () => environment.desktop,
}));

beforeEach(() => {
  environment.desktop = false;
  resetOdSilentSignInAfterSignIn();
});
afterEach(resetOdSilentSignInAfterSignIn);

it('requires fresh authentication for full-page and popup sign-in after confirmed logout', () => {
  const returnTo = '/game?from=gallery#play';
  const deviceId = '11111111-1111-4111-8111-111111111111';
  const attribution = { hookId: 'header_signin', entryId: 'entry', deviceId };
  const params = (popup: boolean) => new URL(buildLoginUrl(returnTo, {
    ...attribution,
    popup,
    ...(popup ? { popupAttemptId: 'attempt' } : {}),
  }), window.location.origin).searchParams;

  expect(params(false).has('prompt')).toBe(false);

  optOutOfOdSilentSignIn();
  expect(Object.fromEntries(params(false))).toEqual({
    returnTo,
    prompt: 'login',
    surface: 'cloud_web',
    hook_id: 'header_signin',
    entry_id: 'entry',
    device_id: deviceId,
  });
  expect(Object.fromEntries(params(true))).toEqual({
    returnTo,
    prompt: 'login',
    popup: '1',
    popup_id: 'attempt',
    surface: 'cloud_web',
    hook_id: 'header_signin',
    entry_id: 'entry',
    device_id: deviceId,
  });

  // Merely starting (or cancelling) sign-in does not reset the logout choice.
  expect(params(false).get('prompt')).toBe('login');
  resetOdSilentSignInAfterSignIn();
  expect(params(false).has('prompt')).toBe(false);
});

it('does not change the separate desktop login flow', () => {
  environment.desktop = true;
  optOutOfOdSilentSignIn();
  const login = new URL(buildLoginUrl('/', { deviceId: 'device' }), window.location.origin);
  expect(login.searchParams.has('prompt')).toBe(false);
});
