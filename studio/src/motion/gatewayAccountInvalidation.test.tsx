// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invalidateGatewayCache, loadGateway, peekCachedGateway, prefetchGateway } from './gatewayClient';
import { useMediaCatalog } from './useMediaCatalog';
import { setPrivateSwrIdentity } from './swrCache';
import { getGatewayCacheGeneration, peekCachedMediaGateway, saveCachedGateway } from './gatewayCache';
import { resolveCapabilityCatalog } from '../../../shared/capability-registry';
import { readWorkspacePage } from './workspacePageRouting';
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
  setPrivateSwrIdentity(null);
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
    if (path.endsWith('/account/summary')) {
      gatewayRequests.push('billing');
      billingRead = true;
      return Response.json({ authenticated: true, user: { id: 'u1' }, billing: { plan: 'plus', mediaEntitlement: 'included' } });
    }
    if (path.endsWith('/settings/account')) {
      gatewayRequests.push('local-billing');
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
  setPrivateSwrIdentity(null);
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
  setPrivateSwrIdentity({ userId: 'user-a', workspaceId: 'workspace-a' });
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
  expect(gatewayRequests).not.toContain('local-billing');
  expect(gatewayRequests.indexOf('billing')).toBeLessThan(gatewayRequests.lastIndexOf('status'));
  expect((host.firstElementChild as HTMLElement).dataset.accountEntitlement).toBe('included');
  expect(published).toContain('available:included');
  expect(published).not.toContain('available:unknown');
});

it('never restores a private catalog before the workspace identity is known or across workspaces', async () => {
  signedIn = true;
  setCloudAuthHint('authenticated');
  setPrivateSwrIdentity({ userId: 'user-a', workspaceId: 'workspace-a' });
  await loadGateway();
  expect(peekCachedGateway()).toBeTruthy();
  setPrivateSwrIdentity({ userId: 'user-a', workspaceId: 'workspace-b' });
  expect(peekCachedGateway()).toBeUndefined();
  await loadGateway();
  expect(peekCachedGateway()).toBeTruthy();
  setCloudAuthHint('unknown');
  expect(peekCachedGateway()).toBeUndefined();
  await loadGateway();
  expect(peekCachedGateway()).toBeUndefined();
  expect(window.sessionStorage.getItem('om_gateway_cache_v1')).toBeNull();
});

it('rechecks cloud membership on the next read and never prefills a stale upgrade gate (OPEND-6714)', async () => {
  setCloudAuthHint('authenticated');
  setPrivateSwrIdentity({ userId: 'membership-user', workspaceId: 'membership-workspace' });
  let plan = 'free';
  let fail = false;
  const requests: string[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), location.origin).pathname;
    requests.push(path);
    if (path.endsWith('/models/status')) {
      if (fail) return Response.json({ error: 'unavailable' }, { status: 503 });
      return Response.json({ providers: [{
        id: 'opendesign', label: 'OpenDesign', configured: true, enabled: true,
        credentialSource: 'environment', available: plan !== 'free', plan,
        mediaEntitlement: plan === 'free' ? 'not-included' : 'included',
      }], routes: {} });
    }
    return Response.json({ models: [] });
  });

  const free = await loadGateway();
  expect(free.status.providers[0]?.plan).toBe('free');
  expect(peekCachedMediaGateway()).toBeUndefined();
  // Routing must still be able to resolve a runtime-promoted scene using
  // cached metadata, independently of the unavailable billing hint.
  const capabilities = resolveCapabilityCatalog([
    { id: 'upscale-4k', status: 'live', channels: { gui: true, mcp: true } },
  ]);
  saveCachedGateway({ ...free, capabilities }, getGatewayCacheGeneration());
  expect(peekCachedMediaGateway()).toBeUndefined();
  expect(readWorkspacePage('', '', '/create/upscale-4k', peekCachedGateway()?.capabilities).studio?.scene.id).toBe('upscale-4k');
  // Repeated route warmup should not add requests; actual reads revalidate.
  prefetchGateway();
  expect(requests.filter(path => path.endsWith('/models/status'))).toHaveLength(1);
  plan = 'pro';
  // No browser reload, checkout callback, manual refresh or 30-second wait.
  expect((await loadGateway()).status.providers[0]?.plan).toBe('pro');
  plan = 'plus';
  expect((await loadGateway()).status.providers[0]?.plan).toBe('plus');
  expect(requests.filter(path => path.endsWith('/models/status'))).toHaveLength(3);

  function CatalogProbe() {
    const { catalog, failed } = useMediaCatalog(true);
    return <div data-plan={catalog?.status.providers[0]?.plan ?? ''} data-failed={String(failed)} />;
  }
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  plan = 'free';
  invalidateGatewayCache();
  await act(async () => root!.render(<CatalogProbe />));
  await flush();
  expect(host.firstElementChild?.getAttribute('data-plan')).toBe('free');

  // A failed focus refresh is recoverable by another live read.
  fail = true;
  await act(async () => window.dispatchEvent(new Event('focus')));
  await flush();
  expect(host.firstElementChild?.getAttribute('data-failed')).toBe('true');
  fail = false;
  // The user returns from the AMR pricing tab without an OpenGame event.
  plan = 'pro';
  await act(async () => window.dispatchEvent(new Event('focus')));
  await flush();
  expect(host.firstElementChild?.getAttribute('data-plan')).toBe('pro');
  expect(host.firstElementChild?.getAttribute('data-failed')).toBe('false');
});

it('discards an incompatible stored cloud gateway snapshot before checking its entitlement', () => {
  setCloudAuthHint('authenticated');
  setPrivateSwrIdentity({ userId: 'invalid-user', workspaceId: 'invalid-workspace' });
  window.sessionStorage.setItem('om_gateway_cache_v1', JSON.stringify({
    value: { status: {} },
    prefillUntil: Date.now() + 60_000,
    cloud: true,
    authScope: 'workspace:invalid-user:invalid-workspace',
  }));
  expect(peekCachedGateway()).toBeUndefined();
  expect(window.sessionStorage.getItem('om_gateway_cache_v1')).toBeNull();
});

it('falls back to the loaded catalog if account plan refresh stalls (OPEND-6700)', async () => {
  vi.useFakeTimers();
  try {
    signedIn = true;
    setCloudAuthHint('authenticated');
    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      const path = new URL(String(input), location.origin).pathname;
      if (path.endsWith('/models/catalog')) return Promise.resolve(catalogResponse());
      if (path.endsWith('/models/status')) return Promise.resolve(statusResponse());
      if (path.endsWith('/account/summary')) return new Promise(() => {});
      throw new Error(`Unexpected fetch: ${path}`);
    });

    function CatalogProbe() {
      const { catalog, failed } = useMediaCatalog(true, true);
      return <div data-model-count={String(catalog?.models.length ?? -1)} data-failed={String(failed)} />;
    }

    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root!.render(<CatalogProbe />));
    await act(async () => { await vi.advanceTimersByTimeAsync(8_500); });

    expect(host.firstElementChild?.getAttribute('data-model-count')).toBe('1');
    expect(host.firstElementChild?.getAttribute('data-failed')).toBe('false');
  } finally {
    vi.useRealTimers();
  }
});

it('skips account summary refresh for known cloud guests and keeps settings/account in local mode', async () => {
  signedIn = true;
  setCachedCloudDisklessMode(true);
  setCloudAuthHint('guest');
  function CatalogProbe() {
    const { catalog } = useMediaCatalog(true, true);
    return <div data-models={String(catalog?.models.length ?? 0)} />;
  }
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<CatalogProbe />));
  await flush();
  expect(gatewayRequests).not.toContain('billing');
  expect(gatewayRequests).not.toContain('local-billing');

  act(() => root!.unmount());
  gatewayRequests.length = 0;
  billingRead = false;
  invalidateGatewayCache();
  setCachedCloudDisklessMode(false);
  setCloudAuthHint(null);
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), location.origin).pathname;
    if (path.endsWith('/models/capabilities')) {
      gatewayRequests.push('status');
      return statusResponse();
    }
    if (path.endsWith('/models')) {
      gatewayRequests.push('catalog');
      return catalogResponse();
    }
    if (path.endsWith('/capabilities')) return Response.json({ capabilities: [] });
    if (path.endsWith('/settings/account')) {
      gatewayRequests.push('local-billing');
      billingRead = true;
      return Response.json({ state: 'signed-in', plan: 'plus' });
    }
    throw new Error(`Unexpected local fetch: ${path}`);
  });
  root = createRoot(host);
  await act(async () => root!.render(<CatalogProbe />));
  await flush();
  expect(gatewayRequests).toContain('local-billing');
  expect(gatewayRequests).not.toContain('billing');
});
