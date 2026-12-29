import { afterEach, describe, expect, it, vi } from 'vitest';
import { gatewayRequest, invalidateGatewayCache, loadGateway } from './gatewayClient';
import { detectMonetizationGateFromError } from './monetization/monetizationGateBus';
import { DEFAULT_READ_TIMEOUT_MS } from './requestTimeout';
import { setCachedCloudDisklessMode } from '../utils/cloudRuntime';

function respond(status: number, body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => body,
  })));
}

async function refusal(status: number, body: unknown) {
  respond(status, body);
  return gatewayRequest('phase1/call', 'POST', {}).then(() => { throw new Error('expected a refusal'); }, (error: unknown) => error as Error & { status?: number; code?: string; applied?: boolean });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  invalidateGatewayCache();
  setCachedCloudDisklessMode(null);
});

describe('gatewayRequest refusals', () => {
  it('keeps the default redirect policy unless the caller explicitly rejects redirects', async () => {
    respond(200, {});
    const path = 'account/summary?refresh=true';
    await gatewayRequest(path, 'GET', undefined, { suppressAuthRecovery: true });
    await gatewayRequest(path, 'GET', undefined, { suppressAuthRecovery: true, rejectRedirects: true });
    expect(vi.mocked(fetch).mock.calls.map(([, init]) => init?.redirect)).toEqual([undefined, 'error']);
  });

  it('keeps the HTTP status and the service code, so a 402 with any wording opens the top-up card', async () => {
    const error = await refusal(402, { error: 'QA simulated refusal', code: 'insufficient_balance' });
    expect(error.message).toBe('QA simulated refusal');
    expect(error.status).toBe(402);
    expect(error.code).toBe('insufficient_balance');
    expect(detectMonetizationGateFromError(error)?.kind).toBe('balance');
  });

  it('recognises a code-only balance refusal that is not a 402', async () => {
    const error = await refusal(403, { error: 'Nope', code: 'insufficient_credits' });
    expect(detectMonetizationGateFromError(error)?.kind).toBe('balance');
  });

  it('recognises a code-only concurrency refusal', async () => {
    const error = await refusal(429, { error: 'Busy', code: 'concurrency_limit' });
    expect(error.code).toBe('concurrency_limit');
    expect(detectMonetizationGateFromError(error)?.kind).toBe('concurrency');
  });

  it('never turns a server error into a billing card, even with a billing code', async () => {
    const error = await refusal(503, { error: 'Upstream down', code: 'insufficient_balance' });
    expect(error.status).toBe(503);
    expect(detectMonetizationGateFromError(error)).toBeNull();
  });

  it('drops a code that is not a plain identifier and keeps applied:false', async () => {
    const error = await refusal(400, { error: 'Bad', code: '<script>alert(1)</script>', applied: false });
    expect(error.code).toBeUndefined();
    expect(error.applied).toBe(false);
  });
});

describe('gatewayRequest timeouts and recovery (OPEND-6700)', () => {
  it('aborts a stalled GET request after timeoutMs and rejects with REQUEST_TIMEOUT', async () => {
    vi.useFakeTimers();
    let aborted = false;
    vi.stubGlobal('fetch', vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
        reject(new DOMException('Aborted', 'AbortError'));
      }, { once: true });
    })));

    const pending = gatewayRequest('models/status', 'GET', undefined, { timeoutMs: 500 });
    const caught = pending.catch((error: unknown) => error as Error & { code?: string });
    await vi.advanceTimersByTimeAsync(500);

    const error = await caught;
    expect(aborted).toBe(true);
    expect(error.name).toBe('TimeoutError');
    expect(error.code).toBe('REQUEST_TIMEOUT');
  });

  it('retries once when models/catalog stalls on cloud and clears inflight state after double timeout', async () => {
    vi.useFakeTimers();
    setCachedCloudDisklessMode(true);
    let catalogCalls = 0;
    let statusCalls = 0;

    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      const path = String(input);
      if (path.endsWith('/models/status')) {
        statusCalls++;
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ providers: [], routes: {} }),
        });
      }
      catalogCalls++;
      if (catalogCalls === 1) {
        return new Promise(() => {});
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          mode: 'opendesign',
          models: [{ id: 'model-1', provider: 'opendesign', modelId: 'm1', label: 'Model 1', modality: 'image', source: 'live' }],
        }),
      });
    }));

    const loadPromise = loadGateway();
    await vi.advanceTimersByTimeAsync(DEFAULT_READ_TIMEOUT_MS);
    const loaded = await loadPromise;
    expect(statusCalls).toBe(1);
    expect(catalogCalls).toBe(2);
    expect(loaded.models.map(model => model.id)).toEqual(['model-1']);

    // If both initial attempt and single retry time out, inflightGateway must clear so a later call can succeed.
    invalidateGatewayCache();
    let stalledAttempts = 0;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      const path = String(input);
      if (path.endsWith('/models/status')) {
        stalledAttempts++;
        if (stalledAttempts <= 2) return new Promise(() => {});
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ providers: [], routes: {} }),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ mode: 'opendesign', models: [] }),
      });
    }));

    const failing = loadGateway().catch((error: unknown) => error as Error & { code?: string });
    await vi.advanceTimersByTimeAsync(DEFAULT_READ_TIMEOUT_MS * 2);
    const failure = await failing;
    expect(failure.code).toBe('REQUEST_TIMEOUT');
    expect(stalledAttempts).toBe(2);

    const recovered = await loadGateway();
    expect(recovered.models).toEqual([]);
    expect(stalledAttempts).toBe(3);
  });
});

it('preserves a sign-out response even if the account error body is unreadable', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: false, status: 401, json: async () => { throw new SyntaxError(); },
  })));
  await expect(gatewayRequest('account/summary')).rejects.toMatchObject({ status: 401 });
});

describe.each(['account/summary', 'account/summary?refresh=true'])('%s', path => {
  const htmlBodies = [
    '<!doctype html><html></html>',
    '<html></html><!-- footer -->',
    '<!-- header --><!doctype html><html></html>',
    '<html><script>const closing = "</html>',
    '<html><!-- unfinished </html>',
    '<!doctype html><html><body',
    '<html><body>Loading</body>',
    'broken</html>',
    '',
  ];

  describe.each([false, true])('cloud mode %s', cloud => {
    it.each(htmlBodies)('allows the HTML guest fallback only on static hosts (%s)', async body => {
      setCachedCloudDisklessMode(cloud);
      vi.stubGlobal('fetch', vi.fn(async () => new Response(body, {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })));
      if (cloud) await expect(gatewayRequest(path)).rejects.toThrow(SyntaxError);
      else await expect(gatewayRequest(path)).resolves.toEqual({});
    });

    it('rejects an empty response with no content type', async () => {
      setCachedCloudDisklessMode(cloud);
      vi.stubGlobal('fetch', vi.fn(async () => new Response(null)));
      await expect(gatewayRequest(path)).rejects.toThrow(SyntaxError);
    });

    it.each(['', '{"authenticated":'])('rejects an invalid JSON summary (%s)', async body => {
      setCachedCloudDisklessMode(cloud);
      vi.stubGlobal('fetch', vi.fn(async () => new Response(body, {
        headers: { 'Content-Type': 'application/json' },
      })));
      await expect(gatewayRequest(path)).rejects.toThrow(SyntaxError);
    });

    it('propagates an interrupted body read instead of reporting an empty account', async () => {
      setCachedCloudDisklessMode(cloud);
      const interrupted = new TypeError('Failed to fetch');
      vi.stubGlobal('fetch', vi.fn(async () => ({
        ok: true, status: 200, json: async () => { throw interrupted; },
      })));
      await expect(gatewayRequest(path)).rejects.toBe(interrupted);
    });
  });
});
