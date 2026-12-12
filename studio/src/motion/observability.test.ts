// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { matchesTracePropagationTargets } from '@sentry/core';
import {
  RUNTIME_CONFIG_GLOBAL_KEY,
  type BrowserObservabilityConfig,
} from '@openmotion/observability/config';
import {
  addObservabilityBreadcrumb,
  captureBrowserException,
  captureReactBoundaryError,
  createReactRootErrorHandlers,
  flushBrowserObservability,
  initBrowserObservability,
  isBrowserObservabilityEnabled,
  recordPerformanceMetric,
  resetBrowserObservabilityForTests,
  setBrowserRouteResolver,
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
      '/api/projects/p/preview/assets/soundtrack.m4a?original=1',
      '/api/projects/p/sprite-sheet/0/video.mp4', '/api/projects/p/thumbnail?time=1',
      '/api/projects/p/image-thumbnail/assets/image.webp', '/api/projects/p/renders/file/export.mp4',
      '/motion-api/assets/a/versions/v/file', '/motion-api/assets/a/versions/v/file?frame=1', '/motion-api/assets/a/versions/v/thumbnail',
      '/motion-api/project-archives/a/file', '/motion-api/exports/j/view', '/api/render/j/view?frame=1', '/api/render/j/download',
      // `file` is the third alias of the export redirect (OPEND-6849).
      '/api/exports/j/file', '/motion-api/exports/j/file', '/motion-api/render/j/file?download=1', '/cloud-api/exports/j/file#x',
      '/api/templates/t/poster', '/motion-api/templates/t/source/assets/font.woff2', '/api/template-source/t/logo.svg',
      'https://storage.example.test/catalog/blobs/b',
      // Both servers accept `/cloud-api/` for every route, so its storage redirects stay excluded (OPEND-6849).
      '/cloud-api/assets/a/versions/v/file', '/cloud-api/assets/a/versions/v/thumbnail?w=1',
      '/cloud-api/projects/p/preview/assets/soundtrack.m4a', '/cloud-api/projects/p/thumbnail?time=1',
      '/cloud-api/project-archives/a/file', '/cloud-api/exports/j/download', '/cloud-api/render/j/view',
      '/cloud-api/templates/t/poster', '/cloud-api/template-source/t/logo.svg',
      `${origin}/cloud-api/assets/a/versions/v/file`,
    ]) expect(propagates(path), path).toBe(false);
    for (const path of [
      '/motion-api/projects', '/api/projects/p/waveform/assets/soundtrack.m4a',
      '/api/projects/p/file-source?path=assets/soundtrack.m4a', '/motion-api/preview/open',
      '/api/render/j/progress', '/motion-api/templates/t/clone',
      '/cloud-api/super-agent/chats', '/cloud-api/super-agent/chats/c1/turn',
      '/cloud-api/super-agent/chats/c1/queue/q1/send', '/cloud-api/super-agent/chats/c1?fresh=1',
      '/cloud-api/games/g1/preview-url?revision=r1&kind=project', '/cloud-api/agent-runtimes',
      `${origin}/cloud-api/super-agent/chats/c1/stop`,
    ]) expect(propagates(path), path).toBe(true);
    expect(propagates('https://services.example.test/health')).toBe(custom);
    // A cross-origin `/cloud-api/` URL is never a same-origin pathname target.
    expect(propagates('https://other.example.test/cloud-api/super-agent/chats')).toBe(false);
  });

  it('redacts strict-privacy events after Lens sanitizes them and leaves other events alone', () => {
    const { sdk, getOptions } = createFakeSdk();
    setBrowserRouteResolver(path => (path.startsWith('/agent/') ? '/agent/:chatId' : null));
    window.history.replaceState(null, '', '/agent/plantedmarker?q=typed%20prompt#frag');
    try {
      initBrowserObservability({ sdk, config: { dsn: TEST_DSN, environment: 'test', tracesSampleRate: 0 } });
      const strict = new Error('typed prompt amr-tmp-0123456789abcdef');
      captureBrowserException(strict, { area: 'super_agent', strictPrivacy: true });
      expect(sdk.captureException).toHaveBeenLastCalledWith(strict, { tags: { route: '/agent/:chatId', area: 'super_agent' } });
      const beforeSend = getOptions()!.beforeSend as (event: Record<string, any>, hint?: unknown) => Record<string, any> | null;
      const page = `${window.location.origin}/agent/plantedmarker`;
      const event = () => ({
        message: 'typed prompt',
        transaction: '/agent/plantedmarker',
        culprit: 'typed prompt',
        tags: { route: '/agent/:chatId' },
        exception: { values: [
          {
            type: 'Error',
            value: 'typed prompt amr-tmp-0123456789abcdef',
            mechanism: { type: 'instrument', handled: false, data: { function: 'setTimeout', handler: 'typedHandler' } },
            stacktrace: { frames: [
              // Built Studio assets keep their path for source maps; the function name is dropped.
              { filename: `${window.location.origin}/editor-assets/index-AbC_12-z.js?v=typed`, abs_path: `${window.location.origin}/editor-assets/index-AbC_12-z.js`, function: 'Object.typedMethod', lineno: 3, colno: 7, in_app: true, context_line: 'typed prompt' },
              { filename: 'https://r.open-design.ai/opengame/editor-assets/vendor-react-D4e5F6g7.js', function: 'typedComponent', lineno: 1, colno: 2 },
              // An inline script names the page itself.
              { filename: `${page}?q=typed`, abs_path: page, lineno: 9 },
              // A same-origin script outside the build, or another origin's script, may have a dynamic path.
              { filename: `${window.location.origin}/qa/amr-tmp-0123456789abcdef.js`, function: 'typedLilacLantern', lineno: 4 },
              { filename: 'https://typed.example.test/typed/amr-tmp-0123456789abcdef.js', lineno: 5 },
              { filename: 'blob:https://app.test/typed-0123', lineno: 6 },
              { filename: 'data:text/javascript,typed prompt', lineno: 7 },
              { filename: '<anonymous>', function: 'typedLilacLantern' },
              { filename: 'typed prompt amr-tmp-0123456789abcdef' },
            ] },
          },
          { type: 'TypeError', value: "Cannot read properties of undefined (reading 'typedLilacLantern')" },
          { type: 'TypeError', value: 'Failed to fetch dynamically imported module: https://app.test/assets/Page-abc.js?q=typed' },
          { type: 'Error', value: 'Minified React error #185; visit https://react.dev/errors/185?args[]=typed for the full message' },
          { type: 'TypedProjectTitle', value: 'typedLilacLantern is not a function' },
          { type: 'React ErrorBoundary TypedProjectTitle', value: "undefined is not an object (evaluating 'a.typedLilacLantern')" },
          { type: 'TypeError', value: "can't access property \"typedLilacLantern\", a is undefined" },
          { type: 'ReferenceError', value: "Can't find variable: typedLilacLantern" },
          { type: 'Error', value: 'Non-Error value thrown (string)' },
          { type: 'RangeError', value: 'Maximum call stack size exceeded' },
        ] },
        debug_meta: { images: [
          { type: 'sourcemap', code_file: `${window.location.origin}/editor-assets/index-AbC_12-z.js`, debug_id: '00000000-0000-4000-8000-000000000001' },
          { type: 'sourcemap', code_file: `${window.location.origin}/qa/amr-tmp-0123456789abcdef.js`, debug_id: '00000000-0000-4000-8000-000000000002' },
        ] },
        request: { url: 'https://app.test/agent/plantedmarker?q=typed', headers: { 'User-Agent': 'UA', Referer: 'https://app.test/?q=typed' }, query_string: 'q=typed' },
        breadcrumbs: [
          { category: 'console', level: 'warning', message: 'typed prompt', data: { arguments: ['typed prompt'], logger: 'console' } },
          { category: 'sentry.event', level: 'error', event_id: 'e1', message: 'Error: typed prompt' },
          { category: 'ui.click', message: 'button[title="typed prompt"]' },
          { category: 'fetch', type: 'http', data: { method: 'POST', status_code: 502, url: '/cloud-api/super-agent/chats?prompt=typed#x', request_body_size: 9 } },
          { category: 'fetch', type: 'http', data: { method: 'GET', status_code: 200, url: `/api/projects/typed-project/files/${encodeURIComponent('typed name amr-tmp-0123456789abcdef.ts')}` } },
          // A file or project named like a route word is still a parameter.
          { category: 'fetch', type: 'http', data: { method: 'GET', url: '/api/projects/draft/files/draft' } },
          { category: 'fetch', type: 'http', data: { method: 'GET', url: '/motion-api/projects/preview/files/preview/draft/index.html' } },
          { category: 'xhr', type: 'http', data: { method: 'GET', url: `${window.location.origin}/cloud-api/super-agent/chats/typedchat/queue/typedqueue/send` } },
          { category: 'fetch', type: 'http', data: { method: 'GET', url: '/cloud-api/super-agent/uploads/typed-upload' } },
          // Unlisted routes keep the prefix and a known first word only; unknown first words keep the prefix only.
          { category: 'fetch', type: 'http', data: { method: 'GET', url: '/motion-api/games/draft/tuning/commit' } },
          { category: 'fetch', type: 'http', data: { method: 'GET', url: '/motion-api/draft/preview' } },
          { category: 'fetch', type: 'http', data: { method: 'GET', url: '/editor-assets/typed-AbCdEfGh.js' } },
          { category: 'fetch', type: 'http', data: { method: 'GET', url: '/draft/typed' } },
          { category: 'fetch', type: 'http', data: { method: 'GET', status_code: 200, url: 'https://typed.example.test/typed/path' } },
          { category: 'navigation', data: { from: '/agent/plantedmarker?q=typed', to: '/somewhere/plantedmarker' } },
        ],
      });
      const redacted = beforeSend(event(), { originalException: strict })!;
      expect(redacted.message).toBeUndefined();
      expect(redacted.culprit).toBeUndefined();
      expect(redacted.transaction).toBe('/agent/:chatId');
      expect(redacted.exception.values.map((value: { type: string; value: string }) => [value.type, value.value])).toEqual([
        ['Error', '[redacted]'],
        ['TypeError', 'Cannot read properties of undefined (reading [property])'],
        ['TypeError', 'Failed to fetch dynamically imported module'],
        ['Error', 'Minified React error #185'],
        ['Error', '[expression] is not a function'],
        ['React ErrorBoundary Error', 'undefined is not an object (evaluating [expression])'],
        ['TypeError', "can't access property [property], [expression] is undefined"],
        ['ReferenceError', "Can't find variable: [name]"],
        ['Error', 'Non-Error value thrown (string)'],
        ['RangeError', 'Maximum call stack size exceeded'],
      ]);
      expect(redacted.exception.values[0].stacktrace.frames).toEqual([
        {
          filename: `${window.location.origin}/editor-assets/index-AbC_12-z.js`,
          abs_path: `${window.location.origin}/editor-assets/index-AbC_12-z.js`,
          lineno: 3, colno: 7, in_app: true,
        },
        { filename: 'https://r.open-design.ai/opengame/editor-assets/vendor-react-D4e5F6g7.js', lineno: 1, colno: 2 },
        { filename: `${window.location.origin}/agent/:chatId`, abs_path: `${window.location.origin}/agent/:chatId`, lineno: 9 },
        { filename: `${window.location.origin}/*`, lineno: 4 },
        { filename: '<external>', lineno: 5 },
        { filename: 'blob:', lineno: 6 },
        { filename: 'data:', lineno: 7 },
        { filename: '<anonymous>' },
        { filename: '<redacted>' },
      ]);
      expect(redacted.exception.values[0].mechanism).toEqual({ type: 'instrument', handled: false });
      expect(redacted.debug_meta.images).toEqual([
        { type: 'sourcemap', code_file: `${window.location.origin}/editor-assets/index-AbC_12-z.js`, debug_id: '00000000-0000-4000-8000-000000000001' },
        { type: 'sourcemap', code_file: `${window.location.origin}/*`, debug_id: '00000000-0000-4000-8000-000000000002' },
      ]);
      expect(redacted.request).toEqual({ url: `${window.location.origin}/agent/:chatId`, headers: { 'User-Agent': 'UA' } });
      expect(redacted.breadcrumbs).toEqual([
        { category: 'console', level: 'warning' },
        { category: 'sentry.event', level: 'error', event_id: 'e1' },
        { category: 'ui.click' },
        { category: 'fetch', type: 'http', data: { method: 'POST', status_code: 502, url: '/cloud-api/super-agent/chats' } },
        { category: 'fetch', type: 'http', data: { method: 'GET', status_code: 200, url: '/api/projects/*/files/*' } },
        { category: 'fetch', type: 'http', data: { method: 'GET', url: '/api/projects/*/files/*' } },
        { category: 'fetch', type: 'http', data: { method: 'GET', url: '/motion-api/projects/*/files/*' } },
        { category: 'xhr', type: 'http', data: { method: 'GET', url: '/cloud-api/super-agent/chats/*/queue/*/send' } },
        { category: 'fetch', type: 'http', data: { method: 'GET', url: '/cloud-api/super-agent/uploads/*' } },
        { category: 'fetch', type: 'http', data: { method: 'GET', url: '/motion-api/games/*' } },
        { category: 'fetch', type: 'http', data: { method: 'GET', url: '/motion-api/*' } },
        { category: 'fetch', type: 'http', data: { method: 'GET', url: '/editor-assets/*' } },
        { category: 'fetch', type: 'http', data: { method: 'GET' } },
        // Another origin's URL may name anything, so it is left out.
        { category: 'fetch', type: 'http', data: { method: 'GET', status_code: 200 } },
        { category: 'navigation', data: { from: '/agent/:chatId', to: '(unresolved)' } },
      ]);
      expect(JSON.stringify(redacted)).not.toMatch(/typed|Typed|plantedmarker|amr-tmp|LilacLantern|draft/);

      // Events of errors reported without `strictPrivacy` keep Lens's sanitization only.
      const plain = beforeSend(event(), { originalException: new Error('typed prompt') })!;
      expect(plain.exception.values[0].value).toBe('typed prompt amr-tmp-0123456789abcdef');
      expect(plain.transaction).toBe('/agent/plantedmarker');
    } finally {
      setBrowserRouteResolver(null);
    }
  });

  it('reports a thrown non-Error as an Error naming only its kind, live and from the boot buffer', async () => {
    const typed = { prompt: 'typed prompt', pasted: 'amr-tmp-0123456789abcdef' };
    const { sdk } = createFakeSdk();
    let loadSdk!: (loaded: SentryBrowserSdkLike) => void;
    initBrowserObservability({
      loader: () => new Promise<SentryBrowserSdkLike>(resolve => { loadSdk = resolve; }),
      config: { dsn: TEST_DSN, environment: 'test', tracesSampleRate: 0 },
    });
    // Buffered before the SDK loads.
    captureBrowserException(typed, { strictPrivacy: true });
    captureReactBoundaryError('typed prompt' as unknown as Error, { componentStack: '\n in Page' }, 'SettingsSurfaceBoundary', {
      strictPrivacy: true,
    });
    loadSdk(sdk);
    await waitForBrowserObservabilityReady();
    // Live.
    captureBrowserException(42, { strictPrivacy: true });
    captureReactBoundaryError(typed as unknown as Error, { componentStack: '\n in Page' }, 'RouteErrorBoundary', {
      strictPrivacy: true,
    });
    const reported = [
      ...vi.mocked(sdk.captureException).mock.calls.map(call => call[0]),
      ...vi.mocked(sdk.captureReactException).mock.calls.map(call => call[0]),
    ];
    expect(reported.map(error => [error instanceof Error, (error as Error).message])).toEqual([
      [true, 'Non-Error value thrown (object)'],
      [true, 'Non-Error value thrown (number)'],
      [true, 'Non-Error value thrown (string)'],
      [true, 'Non-Error value thrown (object)'],
    ]);
    expect(JSON.stringify(reported.map(error => ({ ...(error as object) })))).not.toMatch(/typed|amr-tmp/);
    // Without `strictPrivacy` the thrown value is passed on unchanged.
    captureBrowserException(typed);
    expect(sdk.captureException).toHaveBeenLastCalledWith(typed, {});
  });

  it('reports an unresolved route when no resolver is registered or it answers with free text', () => {
    const { sdk } = createFakeSdk();
    window.history.replaceState(null, '', '/plantedmarker?q=typed');
    initBrowserObservability({ sdk, config: { dsn: TEST_DSN, environment: 'test', tracesSampleRate: 0 } });
    captureBrowserException(new Error('a'), { strictPrivacy: true });
    expect(sdk.captureException).toHaveBeenLastCalledWith(expect.any(Error), { tags: { route: '(unresolved)' } });
    setBrowserRouteResolver(path => `${path} typed`);
    try {
      captureBrowserException(new Error('b'), { strictPrivacy: true });
      expect(sdk.captureException).toHaveBeenLastCalledWith(expect.any(Error), { tags: { route: '(unresolved)' } });
    } finally {
      setBrowserRouteResolver(null);
      window.history.replaceState(null, '', '/');
    }
  });

  it('passes per-event boundary context, severity and fingerprint without changing the default calls', () => {
    const { sdk } = createFakeSdk();
    initBrowserObservability({ sdk, config: { dsn: TEST_DSN, environment: 'test', tracesSampleRate: 0 } });
    captureReactBoundaryError(new Error('route crash'), { componentStack: '\n in Page' }, 'RouteErrorBoundary', {
      tags: { route: '/agent/:id' },
    });
    // A recoverable boundary tags its own event only, never the scope of later events.
    expect(sdk.setTag).not.toHaveBeenCalledWith('error_boundary', expect.anything());
    expect(sdk.captureReactException).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: 'route crash' }),
      { componentStack: '\n in Page' },
      { tags: { route: '/agent/:id', error_boundary: 'RouteErrorBoundary' } },
    );
    captureReactBoundaryError(new Error('plain crash'), { componentStack: '\n in Other' });
    expect(sdk.setTag).toHaveBeenCalledWith('error_boundary', 'StudioErrorBoundary');
    expect(sdk.captureReactException).toHaveBeenLastCalledWith(expect.any(Error), { componentStack: '\n in Other' });

    captureBrowserException(new Error('stalled'), {
      area: 'super_agent', tags: { k: 'v' }, level: 'warning', fingerprint: ['super-agent', 'stream_stalled'],
    });
    expect(sdk.captureException).toHaveBeenLastCalledWith(expect.any(Error), {
      tags: { k: 'v', area: 'super_agent' }, level: 'warning', fingerprint: ['super-agent', 'stream_stalled'],
    });
  });

  it('replays buffered boundary context once the lazy SDK loads', async () => {
    const { sdk } = createFakeSdk();
    initBrowserObservability({ loader: async () => sdk, config: { dsn: TEST_DSN, environment: 'test', tracesSampleRate: 0 } });
    setBrowserRouteResolver(path => (path.startsWith('/settings') ? '/settings/:section' : null));
    window.history.replaceState(null, '', '/settings/general');
    captureReactBoundaryError(new Error('early'), { componentStack: '\n in Settings' }, 'SettingsSurfaceBoundary', {
      strictPrivacy: true,
    });
    // The route is the page the crash happened on, not the page when the SDK finished loading.
    window.history.replaceState(null, '', '/agent/elsewhere');
    setBrowserRouteResolver(null);
    captureBrowserException(new Error('early send'), { level: 'warning', fingerprint: ['a', 'b'] });
    expect(await waitForBrowserObservabilityReady()).toBe(true);
    expect(sdk.captureReactException).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'early' }),
      { componentStack: '\n in Settings' },
      { tags: { route: '/settings/:section', error_boundary: 'SettingsSurfaceBoundary' } },
    );
    window.history.replaceState(null, '', '/');
    expect(sdk.captureException).toHaveBeenCalledWith(expect.any(Error), { level: 'warning', fingerprint: ['a', 'b'] });
  });

  it('stays completely disabled (no-op) and never triggers lazy loader when runtime config is absent', async () => {
    const loader = vi.fn(async () => createFakeSdk().sdk);
    expect(initBrowserObservability({ loader })).toBe(false);
    expect(isBrowserObservabilityEnabled()).toBe(false);
    expect(loader).not.toHaveBeenCalled();

    expect(captureBrowserException(new Error('ignored'))).toBeUndefined();
    expect(captureReactBoundaryError(new Error('ignored'), { componentStack: '' })).toBeUndefined();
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

  it('captures first-party HTTP 4xx/5xx and CDN/same-origin resource errors while skipping storage redirects and previewOrigin', async () => {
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

      // 2. Resource error capture (first-party CDN + same-origin script captured; skips preview, storage redirect, 3rd-party)
      const cdnImg = document.createElement('img');
      cdnImg.setAttribute('src', 'https://r.open-design.ai/opengame/covers/demo.webp?token=secret123');
      dispatchResourceError(cdnImg);

      const appScript = document.createElement('script');
      appScript.type = 'application/json';
      appScript.setAttribute('src', '/assets/index-abc123.js');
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
      expect(resourceCaptures).toHaveLength(2);
      expect(resourceCaptures[0]).toMatchObject({
        level: 'warning',
        tags: {
          error_source: 'resource_load',
          resource_tag: 'img',
        },
      });
      expect(String(resourceCaptures[0]?.extras.url)).toContain('https://r.open-design.ai/opengame/covers/demo.webp');
      expect(String(resourceCaptures[0]?.extras.url)).not.toContain('secret123');
      expect(resourceCaptures[1]).toMatchObject({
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
