// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiUrl } from '../../../shared/api-paths';
import { BrowserClient, Scope } from '@sentry/react';
import { createTransport, matchesTracePropagationTargets } from '@sentry/core';
import {
  RUNTIME_CONFIG_GLOBAL_KEY,
  type BrowserObservabilityConfig,
} from '@openmotion/observability/config';
import {
  addObservabilityBreadcrumb,
  captureBrowserException,
  captureReactBoundaryError,
  captureStudioRenderCrash,
  createReactRootErrorHandlers,
  flushBrowserObservability,
  initBrowserObservability,
  isBrowserObservabilityEnabled,
  recordPerformanceMetric,
  rememberStudioCrashFrame,
  resetBrowserObservabilityForTests,
  setObservabilityContext,
  waitForBrowserObservabilityReady,
  type SentryBrowserSdkLike,
} from '@openmotion/observability/browser';

const TEST_DSN = 'https://publickey@sentry.example.invalid/42';

function createFakeSdk() {
  let capturedOptions: Record<string, unknown> | null = null;
  const sdk: SentryBrowserSdkLike = {
    init: vi.fn((options) => {
      capturedOptions = options as Record<string, unknown>;
      return undefined;
    }) as unknown as SentryBrowserSdkLike['init'],
    browserTracingIntegration: vi.fn((opts) => ({
      name: 'BrowserTracing',
      opts,
    })) as unknown as SentryBrowserSdkLike['browserTracingIntegration'],
    captureException: vi.fn(() => 'evt-1'),
    captureReactException: vi.fn(() => 'react-evt-1'),
    reactErrorHandler: vi.fn(() => vi.fn()),
    setUser: vi.fn(),
    setTag: vi.fn(),
    setContext: vi.fn(),
    addBreadcrumb: vi.fn(),
    flush: vi.fn(async () => true),
    metrics: {
      count: vi.fn(),
      gauge: vi.fn(),
      distribution: vi.fn(),
    },
  };
  return {
    sdk,
    getOptions: () => capturedOptions,
  };
}

describe('@openmotion/observability/browser', () => {
  beforeEach(() => {
    resetBrowserObservabilityForTests();
    delete (window as unknown as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL_KEY];
  });

  afterEach(() => {
    resetBrowserObservabilityForTests();
    delete (window as unknown as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL_KEY];
  });

  it('keeps request paths across span and envelope formats', () => {
    const { sdk } = createFakeSdk();
    const on = vi.fn();
    vi.mocked(sdk.init).mockReturnValueOnce({ on } as unknown as ReturnType<typeof sdk.init>);
    initBrowserObservability({ sdk, config: { dsn: TEST_DSN, environment: 'test', tracesSampleRate: 1 } });
    const options = vi.mocked(sdk.init).mock.calls[0][0]!;
    expect(options.dataCollection?.urlQueryParams).toBe(false);
    const beforeSpan = options.beforeSendSpan as unknown as (span: Record<string, unknown>) => unknown;
    const url = 'https://app.example.test/catalog?code=fixtureQuery#fragment';
    const crumb = options.beforeBreadcrumb!({ category: 'navigation', data: { to: url } }, {});
    expect(crumb?.data?.to).toBe('/catalog');
    const attrs = {
      'url.full': url, 'url.query': 'code=fixtureQuery', 'url.fragment': 'fragment',
      'http.url': url, 'http.response.status_code': 200,
    };
    const raw = { trace_id: 'request-trace', name: 'GET ' + url, description: url, attributes: attrs, links: [{ attributes: attrs }] };
    const span = beforeSpan(raw);
    expect(span).toMatchObject({
      trace_id: 'request-trace', name: 'GET /catalog', description: '/catalog',
      attributes: { 'url.full': '/catalog', 'http.response.status_code': 200 },
    });
    expect(JSON.stringify(span)).not.toMatch(/fixtureQuery|fragment/);
    expect(raw.attributes['url.full']).toBe(url);
    const ignored = { attributes: { 'url.full': apiUrl('assets/a/versions/v/file') } };
    const authSpan = beforeSpan({ attributes: { 'url.full': '/auth/session' } });
    const filtered = beforeSpan(Object.freeze(ignored));
    const malformed = beforeSpan({ get attributes() { throw new Error('invalid attributes'); } });
    const envelope = [
      { trace: { transaction: url } },
      [
        [{ type: 'span' }, { items: [authSpan, { name: 'kept' }] }],
        [{ type: 'span', item_count: 4 }, { version: 2, items: [authSpan, filtered, malformed, { name: url, attributes: { 'url.query': { value: 'fixtureQuery' } } }] }],
        [{ type: 'event' }, { request: { url, query_string: 'code=fixtureQuery' }, extra: { url }, contexts: { trace: { data: attrs } } }],
        [{ type: 'transaction' }, { transaction: url, spans: [{ data: attrs }], breadcrumbs: [{ data: { from: url, to: url } }] }],
        [{ type: 'metric' }, { items: [{ attributes: { 'url.full': { value: url } } }] }],
      ],
    ];
    on.mock.calls.find(([event]) => event === 'beforeEnvelope')![1](envelope);
    expect(JSON.stringify(envelope)).not.toMatch(/fixtureQuery|fragment|auth\/session|versions\/v/);
    expect(envelope[1][0]).toEqual([{ type: 'span', item_count: 1 }, { items: [{ name: 'kept' }] }]);
    expect(JSON.stringify(envelope)).toContain('"item_count":1');
    expect(JSON.stringify(envelope)).toContain('"version":2');
    expect(JSON.stringify(envelope)).toContain('"value":"/catalog"');
  });

  function createRecordingClient() {
    const { sdk } = createFakeSdk();
    const sent: string[] = [];
    const client = new BrowserClient({
      dsn: TEST_DSN, integrations: [], stackParser: () => [],
      transport: options => createTransport(options, async ({ body }) => {
        sent.push(typeof body === 'string' ? body : new TextDecoder().decode(body));
        return { statusCode: 200 };
      }),
    });
    vi.mocked(sdk.init).mockReturnValueOnce(client);
    initBrowserObservability({ sdk, config: { dsn: TEST_DSN, environment: 'test', tracesSampleRate: 1 } });
    return { sdk, client, sent, options: vi.mocked(sdk.init).mock.calls[0][0]! };
  }

  it.each([
    ["Read https://app.example.test/file#one'ZZfragment", 'Read /file'],
    ["Fetch https://app.example.test/item?q=one'two&state=ZZtail#ZZfrag", 'Fetch /item'],
    ['Fetch /item?flag#ZZfrag', 'Fetch /item'],
    ['Fetch /item?flag and https://app.example.test/help#ZZfrag', 'Fetch /item and /help'],
  ])('cleans URLs in serialized errors and subsequent breadcrumbs (%s)', async (message, expected) => {
    const { client, sent, options } = createRecordingClient();
    try {
      if (message.startsWith('Read')) client.captureException(new Error(message));
      else client.sendEvent({ message });
      await client.flush();
      const crumb = options.beforeBreadcrumb!({ category: 'sentry.event', message }, {});
      client.sendEvent({ message: 'later', breadcrumbs: [crumb!] });
      await client.flush();
      expect(sent).toHaveLength(2);
      expect.soft(sent[0]).toContain(JSON.stringify(expected));
      expect.soft(sent[1]).toContain(JSON.stringify(expected));
      expect(sent.join('')).not.toMatch(/ZZfragment|ZZtail|ZZfrag/);
    } finally {
      await client.close();
    }
  });

  it.each([
    ['business fields', { filename: 'file#2.webp', from: 'tab#2', location: 'Rack #3', queryString: 'blue' }],
    ['nested file paths', { filename: 'drafts/file#2.webp' }],
    ['absolute file paths', { filename: '/drafts/file#2.webp' }],
  ] as const)('preserves %s while cleaning requests and navigation', async (_, extra) => {
    const { client, sent } = createRecordingClient();
    try {
      client.sendEvent({
        extra, request: { url: '/list?page=1', query_string: 'page=1' },
        breadcrumbs: [{ category: 'navigation', data: { from: 'list#start', to: 'list?page=1' } }],
      });
      await client.flush();
      const event = JSON.parse(sent[0].split('\n')[2]);
      expect(event.extra).toEqual(extra);
      expect(event.request).toEqual({ url: '/list' });
      expect(event.breadcrumbs[0].data).toEqual({ from: 'list', to: 'list' });
    } finally {
      await client.close();
    }
  });

  it.each(['fetch', 'xhr', 'http'])('cleans explicit URLs and %s queries through both send paths', async category => {
    const { sdk, client, sent, options } = createRecordingClient();
    const scope = new Scope();
    vi.mocked(sdk.addBreadcrumb).mockImplementation(crumb => {
      const accepted = options.beforeBreadcrumb!(crumb, {});
      if (accepted) scope.addBreadcrumb(accepted);
    });
    vi.mocked(sdk.captureException).mockImplementation((error, context) => {
      if (context && 'extra' in context && context.extra) scope.setExtras(context.extra);
      return client.captureException(error, {}, scope);
    });
    const crumb = { category, data: { url: 'preview#ZZproductFetch', query_string: 'q=ZZproductCrumb' } };
    const extra = {
      url: 'preview#ZZproductRelative', other: { url: '?ZZproductFlag' },
      filename: 'drafts/file#2.webp', queryString: 'blue',
    };
    try {
      addObservabilityBreadcrumb(crumb);
      captureBrowserException(new Error('ProductProbe'), { extra });
      await client.flush();
      client.sendEvent({ extra, breadcrumbs: [crumb] });
      await client.flush();
      expect(sent).toHaveLength(2);
      for (const body of sent) {
        const event = JSON.parse(body.split('\n')[2]);
        expect.soft(event.extra).toEqual({ ...extra, url: 'preview', other: { url: '/' } });
        expect.soft(event.breadcrumbs.at(-1).data).toEqual({ url: 'preview' });
        expect.soft(body).not.toContain('ZZproduct');
      }
    } finally {
      await client.close();
    }
  });

  it.each(['', '?v=2#asset'])('retains distinct stack frame origins and coordinates (%s)', async suffix => {
    const { client, sent } = createRecordingClient();
    const frames = ['a', 'b'].map(host => {
      const source = `https://${host}.example.test/js/bundle.js`;
      return { filename: source, abs_path: source, lineno: 52, colno: 8 };
    });
    try {
      client.sendEvent({ exception: { values: [{ stacktrace: {
        frames: frames.map(frame => ({ ...frame, filename: frame.filename + suffix, abs_path: frame.abs_path + suffix })),
      } }] } });
      await client.flush();
      const event = JSON.parse(sent[0].split('\n')[2]);
      expect(event.exception.values[0].stacktrace.frames).toEqual(frames);
    } finally {
      await client.close();
    }
  });

  it('serializes native URLs as paths for direct SDK sends', async () => {
    const { client, sent } = createRecordingClient();
    try {
      client.sendEvent({ extra: { target: new URL('https://app.example.test/list?q=fixtureQuery#fragment') } });
      client.sendEvent({ extra: { get url() { throw new Error('invalid field'); } } });
      client.sendEvent({ message: 'after fault' });
      await client.flush();
      expect(sent[0]).toContain('"target":"/list"');
      expect(sent).toHaveLength(2);
      expect(sent[1]).toContain('after fault');
    } finally {
      await client.close();
    }
  });

  it('isolates invalid events and spans and drops envelopes with invalid headers', () => {
    const { sdk } = createFakeSdk();
    const on = vi.fn();
    vi.mocked(sdk.init).mockReturnValueOnce({ on } as unknown as ReturnType<typeof sdk.init>);
    initBrowserObservability({ sdk, config: { dsn: TEST_DSN, environment: 'test', tracesSampleRate: 1 } });
    const clean = on.mock.calls.find(([event]) => event === 'beforeEnvelope')?.[1];
    const invalid = { get url() { throw new Error('invalid field'); } };
    const valid = { trace_id: 'trace-id', attributes: { 'http.response.status_code': 400 } };
    const envelope = [{}, [
      [{ type: 'event' }, invalid],
      [{ type: 'span', item_count: 2 }, { items: [invalid, valid] }],
      [{ type: 'event' }, { request: { url: '/list?q=fixtureQuery' } }],
    ]];
    expect(clean).toBeTypeOf('function');
    clean(envelope);
    expect(envelope).toEqual([{}, [
      [{ type: 'span', item_count: 1 }, { items: [valid] }],
      [{ type: 'event' }, { request: { url: '/list' } }],
    ]]);
    const broken = [invalid, [[{ type: 'event' }, valid]]];
    clean(broken);
    expect(broken).toEqual([{}, []]);
  });

  it.each([false, true])('omits trace headers on storage redirect routes (custom targets: %s)', custom => {
    const { sdk, getOptions } = createFakeSdk();
    const origin = window.location.origin;
    initBrowserObservability({ sdk, config: {
      dsn: TEST_DSN, environment: 'test', tracesSampleRate: 1,
      ...(custom && { tracePropagationTargets: [origin, '/motion-api/', 'https://services.example.test/'] }),
    } });
    const targets = getOptions()!.tracePropagationTargets as Array<string | RegExp>;
    function propagates(input: string) {
      const url = new URL(input, origin);
      return matchesTracePropagationTargets(url.href, targets) ||
        (url.origin === origin && matchesTracePropagationTargets(url.pathname, targets));
    }
    for (const path of [
      ...['email-flow/start', 'email-flow/verify', 'email-flow/complete', 'sign-in/email', 'get-session']
        .map(path => new URL('api/auth/' + path, origin).pathname),
      '/auth/session', '/studio/_api/game/auth/session',
      'https://services.example.test/api/auth/account/resolve', 'https://services.example.test/api/auth/list-sessions',
      '/api/projects/p/preview/assets/soundtrack.m4a?original=1',
      '/api/projects/p/sprite-sheet/0/video.mp4', '/api/projects/p/thumbnail?time=1',
      '/api/projects/p/image-thumbnail/assets/image.webp', '/api/projects/p/renders/file/export.mp4',
      '/motion-api/assets/a/versions/v/file', '/motion-api/assets/a/versions/v/file?frame=1', '/motion-api/assets/a/versions/v/thumbnail',
      '/motion-api/project-archives/a/file', '/motion-api/exports/j/view', '/api/render/j/view?frame=1', '/api/render/j/download',
      '/api/templates/t/poster', '/motion-api/templates/t/source/assets/font.woff2', '/api/template-source/t/logo.svg',
      'https://storage.example.test/catalog/blobs/b',
    ]) expect(propagates(path), path).toBe(false);
    for (const path of [
      '/motion-api/projects', '/api/projects/p/waveform/assets/soundtrack.m4a',
      '/api/projects/p/file-source?path=assets/soundtrack.m4a', '/motion-api/preview/open',
      apiUrl('catalog?next=/auth/session'), apiUrl('projects/auth/files'), apiUrl('catalog#/auth/session'),
      '/api/render/j/progress', '/motion-api/templates/t/clone',
    ]) expect(propagates(path), path).toBe(true);
    expect(propagates('https://services.example.test/health')).toBe(custom);
  });

  it('stays completely disabled (no-op) and never triggers lazy loader when runtime config is absent', async () => {
    const loader = vi.fn(async () => createFakeSdk().sdk);
    expect(initBrowserObservability({ loader })).toBe(false);
    expect(isBrowserObservabilityEnabled()).toBe(false);
    expect(loader).not.toHaveBeenCalled();

    expect(captureBrowserException(new Error('ignored'))).toBeUndefined();
    expect(captureReactBoundaryError(new Error('ignored'), { componentStack: '' })).toBeUndefined();
    expect(captureStudioRenderCrash(new Error('ignored'), 'RouteErrorBoundary')).toBe('unknown');
    expect(createReactRootErrorHandlers()).toEqual({});
    setObservabilityContext({ userId: 'u-1', workspaceId: 'w-1', projectId: 'p-1' });
    recordPerformanceMetric('openmotion.studio.load_ms', 120, { unit: 'millisecond' });
    addObservabilityBreadcrumb({ category: 'studio', message: 'opened' });
    expect(await flushBrowserObservability()).toBe(false);
    expect(loader).not.toHaveBeenCalled();
  });

  it('lazily loads the Sentry SDK when configured and replays buffered early-boot calls', async () => {
    const config: BrowserObservabilityConfig = {
      dsn: TEST_DSN,
      environment: 'production',
      release: 'openmotion@1.0.0',
      tracesSampleRate: 0.1,
    };
    (window as unknown as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL_KEY] = config;

    const { sdk } = createFakeSdk();
    let resolveLoader!: (value: SentryBrowserSdkLike) => void;
    const loader = vi.fn(
      () =>
        new Promise<SentryBrowserSdkLike>((resolve) => {
          resolveLoader = resolve;
        }),
    );

    expect(initBrowserObservability({ loader })).toBe(true);
    expect(isBrowserObservabilityEnabled()).toBe(true);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(sdk.init).not.toHaveBeenCalled();

    // Early calls before the async chunk arrives are buffered cleanly
    setObservabilityContext({ userId: 'u-early', workspaceId: 'ws-early', projectId: 'p-early' });
    addObservabilityBreadcrumb({ category: 'boot', message: 'starting' });
    recordPerformanceMetric('openmotion.studio.load_ms', 88, { unit: 'millisecond' });
    const rootHandlers = createReactRootErrorHandlers();
    rootHandlers.onUncaughtError?.(new Error('early root boom'), { componentStack: '\n in Root' });

    resolveLoader(sdk);
    expect(await waitForBrowserObservabilityReady()).toBe(true);

    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(sdk.setUser).toHaveBeenCalledWith({ id: 'u-early' });
    expect(sdk.setTag).toHaveBeenCalledWith('workspace_id', 'ws-early');
    expect(sdk.setTag).toHaveBeenCalledWith('project_id', 'p-early');
    expect(sdk.addBreadcrumb).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'boot', message: 'starting' }),
    );
    expect(sdk.metrics.distribution).toHaveBeenCalledWith('openmotion.studio.load_ms', 88, {
      unit: 'millisecond',
    });
    expect(sdk.setTag).toHaveBeenCalledWith('error_boundary', 'ReactRootUncaught');
    expect(sdk.captureReactException).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'early root boom' }),
      { componentStack: '\n in Root' },
    );
  });

  it('never treats formatted text as a frame, even for a loaded module and a matching error header', () => {
    const url = 'https://studio.example.invalid/editor-assets/page-AbC123xy.js';
    vi.stubGlobal('location', new URL(url));
    vi.stubGlobal('performance', { getEntriesByName: () => [{ initiatorType: 'script', responseStatus: 200 }] });
    try {
      const error = new Error('message at ' + url + ':101:102\n    at ' + url + ':103:104');
      error.name = 'custom\n    at ' + url + ':105:106';
      error.stack = error.toString() + '\n    at Page (' + url + ':7:18)';
      rememberStudioCrashFrame(error);
      expect(captureStudioRenderCrash(error, 'RouteErrorBoundary')).toBe('unknown');
      error.message = error.message.split('\n')[0];
      rememberStudioCrashFrame(error);
      expect(captureStudioRenderCrash(error, 'SettingsSurfaceBoundary')).toBe('unknown');
      error.message = 'different from the cached stack';
      rememberStudioCrashFrame(error);
      expect(captureStudioRenderCrash(error, 'RouteErrorBoundary')).toBe('unknown');
      error.stack = error.toString() + '\n    at arbitrary note at ' + url + ':99:99';
      rememberStudioCrashFrame(error);
      expect(captureStudioRenderCrash(error, 'SettingsSurfaceBoundary')).toBe('unknown');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('preserves native stack formatting and leaves existing formatters alone', () => {
    const previous = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace');
    try {
      Reflect.deleteProperty(Error, 'prepareStackTrace');
      const fresh = new Error('original message');
      rememberStudioCrashFrame(fresh);
      expect(fresh.stack).toMatch(/^Error: original message\n    at /);
      const cached = new Error('cached message');
      const original = cached.stack;
      rememberStudioCrashFrame(cached);
      expect(cached.stack).toBe(original);
      expect(Object.hasOwn(Error, 'prepareStackTrace')).toBe(false);

      const format = vi.fn(() => 'custom format');
      Error.prepareStackTrace = format;
      const custom = new Error('private');
      rememberStudioCrashFrame(custom);
      expect(Error.prepareStackTrace).toBe(format);
      expect(format).not.toHaveBeenCalled();
      expect(custom.stack).toBe('custom format');
      expect(captureStudioRenderCrash(custom, 'RouteErrorBoundary')).toBe('unknown');
    } finally {
      if (previous) Object.defineProperty(Error, 'prepareStackTrace', previous);
      else Reflect.deleteProperty(Error, 'prepareStackTrace');
    }
  });

  it('buffers only the prepared render event and honors Lens decisions without inheriting scope data', async () => {
    const { sdk } = createFakeSdk();
    const sendEvent = vi.fn();
    const beforeSend = vi.fn().mockReturnValue({ user: { id: 'private' } });
    vi.mocked(sdk.init).mockReturnValue({ sendEvent, getOptions: () => ({ beforeSend }) } as ReturnType<typeof sdk.init>);
    initBrowserObservability({
      config: { dsn: TEST_DSN, environment: 'test', tracesSampleRate: 0 },
      loader: async () => sdk,
    });
    const error = new Error('private');
    Object.defineProperty(error, 'stack', { get() { throw new Error('private'); } });
    rememberStudioCrashFrame(error);
    captureStudioRenderCrash(error, 'RouteErrorBoundary');
    expect(sendEvent).not.toHaveBeenCalled();
    expect(await waitForBrowserObservabilityReady()).toBe(true);
    expect(sendEvent).toHaveBeenCalledTimes(1);
    expect(sendEvent.mock.calls[0][0].fingerprint).toEqual(['StudioRenderError', 'RouteErrorBoundary', 'unknown']);
    expect(JSON.stringify([sendEvent.mock.calls, beforeSend.mock.calls])).not.toContain('private');

    beforeSend.mockReturnValueOnce(null);
    captureStudioRenderCrash(error, 'SettingsSurfaceBoundary');
    await Promise.resolve();
    expect(sendEvent).toHaveBeenCalledTimes(1);
    sendEvent.mockImplementationOnce(() => { throw new Error('transport failure'); });
    captureStudioRenderCrash(error, 'SettingsSurfaceBoundary');
    await Promise.resolve();
    expect(sendEvent).toHaveBeenCalledTimes(2);
    expect(sdk.setTag).not.toHaveBeenCalledWith('error_boundary', expect.anything());
    expect(sdk.captureException).not.toHaveBeenCalled();
    expect(sdk.captureReactException).not.toHaveBeenCalled();
  });

  it('fails closed cleanly if the lazy Sentry SDK chunk fails to load', async () => {
    (window as unknown as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL_KEY] = {
      dsn: TEST_DSN,
      environment: 'production',
      tracesSampleRate: 0.1,
    };
    const loader = vi.fn(async () => {
      throw new Error('chunk fetch failed');
    });

    expect(initBrowserObservability({ loader })).toBe(true);
    expect(await waitForBrowserObservabilityReady()).toBe(false);
    expect(isBrowserObservabilityEnabled()).toBe(false);
  });

  it('initializes from window runtime config with privacy, tracing, sanitization, and session cap', async () => {
    const config: BrowserObservabilityConfig = {
      dsn: TEST_DSN,
      environment: 'production',
      release: 'openmotion@1.0.0',
      tracesSampleRate: 0.25,
      previewOrigin: 'https://preview.openmotion.example.com',
      appVersion: '1.0.0',
      deploymentMode: 'cloud-container',
    };
    (window as unknown as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL_KEY] = config;

    const { sdk, getOptions } = createFakeSdk();
    expect(initBrowserObservability({ sdk })).toBe(true);
    // Idempotent second call
    expect(initBrowserObservability({ sdk })).toBe(true);
    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(isBrowserObservabilityEnabled()).toBe(true);

    const options = getOptions()!;
    expect(options.dsn).toBe(TEST_DSN);
    expect(options.environment).toBe('production');
    expect(options.release).toBe('openmotion@1.0.0');
    expect(options.sendDefaultPii).toBe(false);
    expect(options.propagateTraceparent).toBe(true);
    expect(options.tracesSampleRate).toBe(0.25);
    expect(sdk.browserTracingIntegration).toHaveBeenCalledWith(
      expect.objectContaining({
        shouldCreateSpanForRequest: expect.any(Function),
      }),
    );

    // Trace propagation only matches same-origin API routes (never S3 presigned URLs)
    const targets = options.tracePropagationTargets as Array<string | RegExp>;
    expect(targets.some((t) => t instanceof RegExp && t.test('/motion-api/projects'))).toBe(true);
    expect(
      targets.some((t) => t instanceof RegExp && t.test('https://s3.example.com/bucket/object')),
    ).toBe(false);

    // beforeSend filters noise & preview origin, sanitizes URLs, and caps session error volume at 50
    const beforeSend = options.beforeSend as (
      event: Record<string, unknown>,
      hint?: Record<string, unknown>,
    ) => Record<string, unknown> | null;
    expect(beforeSend({ message: 'ResizeObserver loop limit exceeded' })).toBeNull();
    expect(
      beforeSend({
        exception: {
          values: [
            {
              type: 'Error',
              value: 'preview error',
              stacktrace: {
                frames: [{ abs_path: 'https://preview.openmotion.example.com/api/projects/p1/preview' }],
              },
            },
          ],
        },
      }),
    ).toBeNull();

    const sanitized = beforeSend({
      message: 'Failed fetch https://motion.example.com/api/projects/p1/preview?preview_token=secret999',
      request: { cookies: { om_session: 'secret' }, data: { body: 'private' } },
    });
    expect(sanitized).not.toBeNull();
    expect(String(sanitized?.message)).not.toContain('secret999');
    expect((sanitized?.request as Record<string, unknown>)?.cookies).toBeUndefined();

    // 49 more allowed events hit the 50-event session cap; 51st is dropped
    for (let i = 0; i < 49; i++) {
      expect(beforeSend({ message: `err-${i}` })).not.toBeNull();
    }
    expect(beforeSend({ message: 'err-over-cap' })).toBeNull();

    // beforeBreadcrumb drops Sentry ingest URLs
    const beforeBreadcrumb = options.beforeBreadcrumb as (
      crumb: Record<string, unknown>,
    ) => Record<string, unknown> | null;
    expect(
      beforeBreadcrumb({ category: 'fetch', data: { url: 'https://sentry.example.invalid/api/42/envelope/' } }),
    ).toBeNull();

    // React root handlers omit onCaughtError to avoid duplicating ErrorBoundary reports
    const rootHandlers = createReactRootErrorHandlers();
    expect(typeof rootHandlers.onUncaughtError).toBe('function');
    expect(typeof rootHandlers.onRecoverableError).toBe('function');
    expect('onCaughtError' in rootHandlers).toBe(false);

    // Boundary capture and non-PII context tagging
    expect(
      captureReactBoundaryError(new Error('crash'), { componentStack: '\n in Timeline' }, 'StudioErrorBoundary'),
    ).toBe('react-evt-1');
    expect(sdk.setTag).toHaveBeenCalledWith('error_boundary', 'StudioErrorBoundary');
    expect(sdk.captureReactException).toHaveBeenCalledWith(expect.any(Error), {
      componentStack: '\n in Timeline',
    });

    setObservabilityContext({
      userId: 'user-123',
      workspaceId: 'ws-456',
      workspaceRole: 'editor',
      projectId: 'proj-789',
      sessionId: 'sess-1',
      page: 'editor',
      authMode: 'oidc',
      hostKind: 'desktop',
      shellVersion: '0.2.1',
      hostPlatform: 'darwin',
      releaseChannel: 'stable',
    });
    expect(sdk.setUser).toHaveBeenCalledWith({ id: 'user-123' });
    expect(sdk.setTag).toHaveBeenCalledWith('workspace_id', 'ws-456');
    expect(sdk.setTag).toHaveBeenCalledWith('project_id', 'proj-789');
    expect(sdk.setTag).toHaveBeenCalledWith('studio_page', 'editor');
    expect(sdk.setTag).toHaveBeenCalledWith('host_kind', 'desktop');
    expect(sdk.setTag).toHaveBeenCalledWith('shell_version', '0.2.1');
    expect(sdk.setTag).toHaveBeenCalledWith('host_platform', 'darwin');
    expect(sdk.setTag).toHaveBeenCalledWith('release_channel', 'stable');

    // Performance metrics
    recordPerformanceMetric('openmotion.preview.first_frame_ms', 412, {
      unit: 'millisecond',
      attributes: { clip_count: 5 },
    });
    recordPerformanceMetric('openmotion.preview.first_frame_ms', -10, { unit: 'millisecond' });
    expect(sdk.metrics.distribution).toHaveBeenCalledTimes(1);
    expect(sdk.metrics.distribution).toHaveBeenCalledWith('openmotion.preview.first_frame_ms', 412, {
      unit: 'millisecond',
      attributes: { clip_count: 5 },
    });

    expect(await flushBrowserObservability(500)).toBe(true);
    expect(sdk.flush).toHaveBeenCalledWith(500);
  });

  it('groups initial bundles by clean URL and limits failures to three per page before the Lens quota', () => {
    const { sdk, getOptions } = createFakeSdk();
    const shell = document.createElement('div');
    shell.innerHTML = `
      <script src="/editor-assets/boot.js"></script>
      <link rel="modulepreload" href="/editor-assets/main.js">
      <link rel="preload" as="style" href="/editor-assets/main.css">
      <link rel="preload" as="style" href="/editor-assets/page.css">
      <link rel="prefetch" href="/editor-assets/next.js">
    `;
    document.body.append(shell);
    try {
      initBrowserObservability({ sdk, config: { dsn: TEST_DSN, environment: 'test', tracesSampleRate: 0 } });
      const send = getOptions()!.beforeSend as (event: Record<string, unknown>) => Record<string, unknown> | null;
      const resource = (tag: string, url: string, status?: string) => send({
        exception: { values: [{ type: 'ResourceLoadError' }] },
        tags: { error_source: 'resource_load', resource_tag: tag, http_status: status },
        extra: { url },
      });
      shell.insertAdjacentHTML('beforeend', '<link rel="preload" as="style" href="/editor-assets/later.css">');
      for (const path of ['next.js', 'later.css', 'genre-casual.webp', 'codex-mark.svg']) {
        expect(resource('link', '/editor-assets/' + path)).toBeNull();
      }
      expect(resource('img', '/design-system/providers/logo.svg')).toBeNull();
      expect(resource('img', '/editor-assets/boot.js')).toBeNull();
      expect(resource('script', 'https://external.example/editor-assets/boot.js')).toBeNull();
      expect(resource('script', '/editor-assets/main.css')).toBeNull();
      const main = location.origin + '/editor-assets/main.js';
      expect(resource('link', main + '?v=1#part', '503')).toMatchObject({
        fingerprint: ['studio-bundle', main],
        exception: { values: [{ type: 'StudioBundleLoadError' }] },
        tags: { resource_url: main, http_status: '503' },
        extra: { url: main },
      });
      for (let i = 0; i < 55; i++) expect(resource('script', main + '?v=' + i)).toBeNull();
      expect(resource('script', '/editor-assets/boot.js')).not.toBeNull();
      expect(resource('link', '/editor-assets/main.css')).not.toBeNull();
      expect(resource('link', '/editor-assets/page.css')).toBeNull();
      expect(send({ tags: { error_source: 'http_client', http_status: '502' } })).not.toBeNull();
      expect(send({ message: 'ordinary exception' })).not.toBeNull();
    } finally {
      shell.remove();
    }
  });

  it('captures first-party HTTP 4xx/5xx and Studio bundles while skipping storage redirects and previewOrigin', async () => {
    const happyDomCtrl = (globalThis as unknown as { happyDOM?: { setURL: (url: string) => void } }).happyDOM;
    const prevHref = window.location.href;
    happyDomCtrl?.setURL('https://app.open-design.ai/studio');

    const captured: Array<{
      error: unknown;
      level?: string;
      tags: Record<string, string>;
      extras: Record<string, unknown>;
      fingerprint?: string[];
    }> = [];

    const { sdk } = createFakeSdk();
    let activeScope: {
      level?: string;
      tags: Record<string, string>;
      extras: Record<string, unknown>;
      fingerprint?: string[];
    } | null = null;
    sdk.withScope = vi.fn((cb: (scope: unknown) => void) => {
      activeScope = { tags: {}, extras: {} };
      const scope = {
        setLevel: (lvl: string) => {
          if (activeScope) activeScope.level = lvl;
        },
        setTag: (k: string, v: string) => {
          if (activeScope) activeScope.tags[k] = v;
        },
        setExtras: (e: Record<string, unknown>) => {
          if (activeScope) Object.assign(activeScope.extras, e);
        },
        setFingerprint: (fp: string[]) => {
          if (activeScope) activeScope.fingerprint = fp;
        },
      };
      try {
        cb(scope);
      } finally {
        activeScope = null;
      }
    }) as unknown as SentryBrowserSdkLike['withScope'];
    sdk.captureException = vi.fn((err: unknown) => {
      captured.push({
        error: err,
        level: activeScope?.level,
        tags: { ...(activeScope?.tags ?? {}) },
        extras: { ...(activeScope?.extras ?? {}) },
        fingerprint: activeScope?.fingerprint,
      });
      return `evt-${captured.length}`;
    }) as unknown as SentryBrowserSdkLike['captureException'];

    const origFetch = window.fetch;
    window.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/motion-api/projects/broken')) {
        return new Response('Bad Gateway', {
          status: 502,
          statusText: 'Bad Gateway',
          headers: { 'x-request-id': 'req-502-abc' },
        });
      }
      if (url.includes('/motion-api/projects/missing')) {
        return new Response('Not Found', { status: 404, statusText: 'Not Found' });
      }
      if (url.includes('/motion-api/assets/a1/versions/v1/file')) {
        return new Response('Forbidden', { status: 403 });
      }
      if (url.includes('preview.openmotion.example.com')) {
        return new Response('Preview Error', { status: 500 });
      }
      if (url.includes('/t/events')) {
        return new Response('Collector Unavailable', { status: 503 });
      }
      return new Response('OK', { status: 200 });
    }) as typeof fetch;

    const elements: HTMLElement[] = [];
    const dispatchResourceError = (el: HTMLElement) => {
      document.body.appendChild(el);
      elements.push(el);
      el.dispatchEvent(new Event('error', { bubbles: false }));
    };

    try {
      expect(
        initBrowserObservability({
          sdk,
          config: {
            dsn: TEST_DSN,
            environment: 'test',
            tracesSampleRate: 0.1,
            previewOrigin: 'https://preview.openmotion.example.com',
          },
        }),
      ).toBe(true);

      // 1. HTTP error capture (5xx -> error, 4xx -> warning; skips storage redirects, previewOrigin, /t/events)
      await window.fetch('/motion-api/projects/broken');
      await window.fetch('/motion-api/projects/missing');
      await window.fetch('/motion-api/assets/a1/versions/v1/file');
      await window.fetch('https://preview.openmotion.example.com/api/render');
      await window.fetch('/t/events');

      // 2. Only Studio bundle URLs should reach the SDK.
      const cdnImg = document.createElement('img');
      cdnImg.setAttribute('src', 'https://r.open-design.ai/opengame/covers/demo.webp?token=secret123');
      dispatchResourceError(cdnImg);

      const appScript = document.createElement('script');
      appScript.type = 'application/json';
      appScript.setAttribute('src', '/editor-assets/index-abc123.js');
      dispatchResourceError(appScript);

      const previewImg = document.createElement('img');
      previewImg.setAttribute('src', 'https://preview.openmotion.example.com/sprites/hero.png');
      dispatchResourceError(previewImg);

      const storageThumb = document.createElement('img');
      storageThumb.setAttribute('src', '/motion-api/assets/a1/versions/v1/thumbnail');
      dispatchResourceError(storageThumb);

      const thirdPartyImg = document.createElement('img');
      thirdPartyImg.setAttribute('src', 'https://third-party.example.net/pixel.gif');
      dispatchResourceError(thirdPartyImg);

      const httpCaptures = captured.filter((c) => c.tags.error_source === 'http_client');
      expect(httpCaptures).toHaveLength(2);
      expect(httpCaptures[0]).toMatchObject({
        level: 'error',
        tags: {
          error_source: 'http_client',
          http_method: 'GET',
          http_status: '502',
          http_status_class: '5xx',
          request_id: 'req-502-abc',
        },
        fingerprint: ['http-client-error', 'GET', '502', '/motion-api/projects/broken'],
      });
      expect(httpCaptures[1]).toMatchObject({
        level: 'warning',
        tags: {
          error_source: 'http_client',
          http_method: 'GET',
          http_status: '404',
          http_status_class: '4xx',
        },
      });

      const resourceCaptures = captured.filter((c) => c.tags.error_source === 'resource_load');
      expect(resourceCaptures).toHaveLength(1);
      expect(resourceCaptures[0]).toMatchObject({
        level: 'error',
        tags: {
          error_source: 'resource_load',
          resource_tag: 'script',
        },
      });
    } finally {
      for (const el of elements) el.remove();
      window.fetch = origFetch;
      resetBrowserObservabilityForTests();
      if (prevHref) happyDomCtrl?.setURL(prevHref);
    }
  });
});
