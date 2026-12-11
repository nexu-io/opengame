// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { startTouchpointSignIn } from './imageTouchpoints';
vi.mock('./gatewayClient', () => ({ gatewayRequest: vi.fn() }));
vi.mock('./useProviderDirectory', () => ({ notifyProvidersChanged: vi.fn() }));
import { gatewayRequest } from './gatewayClient';
import { SIGN_IN_FREE_MODEL_CONFIG, SIGN_IN_HAPPYWAN_VIDEOS, SIGN_IN_NANO_IMAGES, hasLiveSignInPerk, signInPerkFocus } from './signInPerks';

it('keeps the perk list and its counts in one config', () => {
  expect(SIGN_IN_FREE_MODEL_CONFIG.filter(perk => perk.status === 'live').map(perk => perk.name))
    .toEqual(['Nano Banana 3 Lite', 'GPT Image 2.6 Flare', 'Seedream 5.0 Flash', 'HappyWan Lite']);
  expect([SIGN_IN_NANO_IMAGES, SIGN_IN_HAPPYWAN_VIDEOS]).toEqual([100, 10]);
  expect(hasLiveSignInPerk('both')).toBe(true);
});

it('names the perk of the chosen model family: Nano images, HappyWan videos, or both', () => {
  expect(signInPerkFocus('Nano Banana 3 Lite')).toBe('image');
  expect(signInPerkFocus(undefined, 'nano-banana-pro')).toBe('image');
  expect(signInPerkFocus('HappyWan Lite', 'happywan-lite')).toBe('video');
  expect(signInPerkFocus('GPT Image 2.6 Flare', 'gpt-image-2.6-flare')).toBe('both');
  expect(signInPerkFocus('Seedance 2.5')).toBe('both');
  expect(signInPerkFocus()).toBe('both');
});

it('opens the authorization page itself when the sign-in service could not open the browser', async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  vi.mocked(gatewayRequest).mockResolvedValueOnce({ state: 'authorizing', browserOpened: false, authorizationUrl: ' https://auth.example/activate ' });
  await startTouchpointSignIn({ hookId: 'studio_generate', entryId: 'e' });
  expect(open).toHaveBeenCalledWith('https://auth.example/activate', '_blank', 'noopener,noreferrer');
  vi.mocked(gatewayRequest).mockResolvedValueOnce({ state: 'authorizing', browserOpened: false });
  await expect(startTouchpointSignIn({ hookId: 'studio_generate', entryId: 'e' })).rejects.toThrow();
  vi.mocked(gatewayRequest).mockResolvedValueOnce({ state: 'authorizing', browserOpened: true });
  await expect(startTouchpointSignIn({ hookId: 'studio_generate', entryId: 'e' })).resolves.toBeUndefined();
  expect(open).toHaveBeenCalledTimes(1);
  open.mockRestore();
});
