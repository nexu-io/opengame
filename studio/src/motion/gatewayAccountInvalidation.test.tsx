// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invalidateGatewayCache, loadGateway, peekCachedGateway } from './gatewayClient';
import { useMediaCatalog } from './useMediaCatalog';
import { setCachedCloudDisklessMode, setCloudAuthHint } from '../utils/cloudRuntime';
import { setClientCacheOverrideForTest } from '../utils/clientCacheMode';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let originalFetch: typeof fetch;
let signedIn = false;
let billingRead = false;
const gatewayRequests: string[] = [];

function catalogResponse() {
  return Response.json({
    provider: 'opendesign',
    mode: 'opendesign',
    defaults: signedIn ? { image: 'opendesign:image-pro' } : {},
    models: [{ id: `model-${signedIn ? 'plus' : 'guest'}`, provider: 'opendesign', modelId: 'm', label: 'Model', modality: 'image', source: 'live' }],
  });
}

function statusResponse() {
  return Response.json({
    providers: [
      { id: 'opendesign', label: 'OpenDesign', configured: true, enabled: true, available: signedIn, plan: signedIn ? 'plus' : undefined },
      // The media entitlement is only known once this account's billing has been read.
      { id: 'account', label: 'OpenDesign', configured: true, enabled: true, available: signedIn,
        mediaEntitlement: !signedIn ? undefined : billingRead ? 'included' : 'unknown' },
    ],
    routes: {},
  });
}

beforeEach(() => {
  originalFetch = globalThis.fetch;
  signedIn = false;
  billingRead = false;
  gatewayRequests.length = 0;
  setCachedCloudDisklessMode(true);
  setCloudAuthHint('guest');
  setClientCacheOverrideForTest(true);
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), location.origin).pathname;
    if (path.endsWith('/models/catalog')) {
      gatewayRequests.push('catalog');
      return catalogResponse();
    }
    if (path.endsWith('/models/status')) {
      gatewayRequests.push('status');
      return statusResponse();
    }
    if (path.endsWith('/settings/account')) {
      gatewayRequests.push('billing');
      billingRead = true;
      return Response.json({ state: 'signed-in', plan: 'plus', billing: { plan: 'plus', mediaEntitlement: 'included' } });
    }
    return originalFetch(input, init);
  });
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
  globalThis.fetch = originalFetch;
  invalidateGatewayCache();
  setCachedCloudDisklessMode(null);
  setCloudAuthHint(null);
  setClientCacheOverrideForTest(null);
  vi.restoreAllMocks();
});

async function flush(ms = 30) {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms));
  });
}

it('drops the cached gateway catalog on motion:account-changed so signed-in reads are not guest defaults', async () => {
  const guestGateway = await loadGateway();
  expect(guestGateway.models[0]?.id).toBe('model-guest');
  expect(guestGateway.status.providers[0]?.plan).toBeUndefined();
  expect(peekCachedGateway()).toBeTruthy();

  // Google One Tap sign-in only announces motion:account-changed.
  signedIn = true;
  setCloudAuthHint('authenticated');
  window.dispatchEvent(new Event('motion:account-changed'));
  expect(peekCachedGateway()).toBeUndefined();

  const signedInGateway = await loadGateway();
  expect(signedInGateway.models[0]?.id).toBe('model-plus');
  expect(signedInGateway.status.providers[0]?.plan).toBe('plus');

  // In-place sign-out must clear the previous user's cached billing/defaults again.
  signedIn = false;
  setCloudAuthHint('guest');
  window.dispatchEvent(new Event('motion:account-changed'));
  expect(peekCachedGateway()).toBeUndefined();
});

it('reloads an open media catalog when the account changes in place', async () => {
  function CatalogProbe() {
    const { catalog } = useMediaCatalog(true);
    return <div data-gateway-models={catalog?.models.map(model => model.id).join(',') ?? ''} />;
  }
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);

  await act(async () => root!.render(<CatalogProbe />));
  await flush();
  const probe = () => host.firstElementChild as HTMLElement;
  expect(probe().dataset.gatewayModels).toBe('model-guest');
  const requestsBeforeSignIn = gatewayRequests.length;

  signedIn = true;
  setCloudAuthHint('authenticated');
  await act(async () => {
    window.dispatchEvent(new Event('motion:account-changed'));
  });
  await flush(80);

  expect(gatewayRequests.length).toBeGreaterThan(requestsBeforeSignIn);
  expect(probe().dataset.gatewayModels).toBe('model-plus');
});

it('persists sessionStorage Frame-0 prefill scoped by auth state and clears it on account change', async () => {
  signedIn = true;
  setCloudAuthHint('authenticated');
  const loaded = await loadGateway();
  expect(loaded.models[0]?.id).toBe('model-plus');
  const raw = window.sessionStorage.getItem('om_gateway_cache_v1');
  expect(raw).toBeTruthy();

  // Switching auth scope to guest invalidates the cached signed-in snapshot immediately.
  setCloudAuthHint('guest');
  expect(peekCachedGateway()).toBeUndefined();
  expect(window.sessionStorage.getItem('om_gateway_cache_v1')).toBeNull();
});

it('resolves the new account billing before publishing its available account models', async () => {
  // The sign-in and upgrade guidance is rendered from the catalog and owns the plan resolution of
  // an account that signed in in place. Publishing the reloaded catalog while the account provider
  // is available but its media entitlement is still unknown removes that guidance, so the panel
  // would never learn the plan. The reload has to resolve billing first.
  const published: string[] = [];
  function CatalogProbe() {
    const { catalog } = useMediaCatalog(true);
    const account = catalog?.status.providers.find(provider => provider.id === 'account');
    if (catalog) published.push(`${account?.available ? 'available' : 'unavailable'}:${account?.mediaEntitlement ?? 'none'}`);
    return <div data-account-entitlement={account?.mediaEntitlement ?? ''} />;
  }
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);

  await act(async () => root!.render(<CatalogProbe />));
  await flush();
  published.length = 0;

  signedIn = true;
  setCloudAuthHint('authenticated');
  await act(async () => {
    window.dispatchEvent(new Event('motion:account-changed'));
  });
  await flush(80);

  expect(gatewayRequests).toContain('billing');
  expect(gatewayRequests.indexOf('billing')).toBeLessThan(gatewayRequests.lastIndexOf('status'));
  expect((host.firstElementChild as HTMLElement).dataset.accountEntitlement).toBe('included');
  expect(published).toContain('available:included');
  expect(published).not.toContain('available:unknown');
});
