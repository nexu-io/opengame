import type * as SentryTypes from '@sentry/react';
import { AUTH_REQUEST, authSurfaceMounted, canShowAuthForm, protectAuthFetch } from './auth-privacy.ts';
import { cleanBrowserEnvelope, cleanRequestUrls, excludedSpan } from './browser-urls.ts';
import { attachBrowserMemoryContext, attachBrowserMemoryContextToResult } from './memory.ts';
import { createPageBundleFilter, PAGE_BUNDLE } from './page-bundles.ts';
import type { ErrorInfo } from 'react';
import { sentryPlugin, type SentryBrowserSdkLike as LensSentrySdkLike } from '@powerformer/lens/plugins/sentry';
import {
  readBrowserObservabilityConfig,
  type BrowserObservabilityConfig,
} from './config.ts';
import {
  sanitizeText,
  shouldDropBrowserEvent,
  type SentryLikeEvent,
  type SentryLikeEventHint,
} from './sanitize.ts';

const MAX_QUEUED_BOOT_OPERATIONS = 50;
/** Per-session Sentry error cap tuned for Team-plan quota headroom without hiding real crashes. */
export const DEFAULT_MAX_ERRORS_PER_SESSION = 15;
/** Capture only unexpected 5xx server failures (excluding 4xx client states and 501 noise). */
export const SENTRY_CAPTURED_HTTP_STATUS_CODES: Array<[number, number]> = [[500, 500], [502, 599]];
// These API families can redirect to presigned storage. Trace headers attached
// on the first hop travel to the bucket and turn a simple GET into a preflight.
const storageRoutes = [
  /projects\/[^/?#]+\/(?:preview|sprite-sheet|image-thumbnail|thumbnail|renders\/file)/,
  /assets\/[^/?#]+\/versions\/[^/?#]+\/(?:file|thumbnail)/,
  /(?:render|exports)\/[^/?#]+\/(?:view|download)/,
  /project-archives\/[^/?#]+\/file/,
  /templates\/[^/?#]+\/(?:source|poster|preview)/,
  /template-source/,
].map(route => route.source).join('|');
const apiPrefix = '/(?:api|motion-api)/';
const storagePath = `${apiPrefix}(?:${storageRoutes})(?=[/?#]|$)`;
/** Shared RegExp matching API paths that redirect to presigned object storage (must not receive custom trace/session headers). */
export const PRESIGNED_STORAGE_REDIRECT_PATH_PATTERN = new RegExp(
  `^(?:https?://[^/?#]+)?${storagePath}`,
  'i',
);

export interface SentryBrowserSdkLike {
  init: typeof SentryTypes.init;
  breadcrumbsIntegration?: typeof SentryTypes.breadcrumbsIntegration;
  browserTracingIntegration: typeof SentryTypes.browserTracingIntegration;
  captureException: typeof SentryTypes.captureException;
  captureReactException: typeof SentryTypes.captureReactException;
  reactErrorHandler: typeof SentryTypes.reactErrorHandler;
  setUser: typeof SentryTypes.setUser;
  setTag: typeof SentryTypes.setTag;
  setContext: typeof SentryTypes.setContext;
  addBreadcrumb: typeof SentryTypes.addBreadcrumb;
  flush: typeof SentryTypes.flush;
  metrics: typeof SentryTypes.metrics;
  withScope?: typeof SentryTypes.withScope;
}

export interface InitBrowserObservabilityOptions {
  readonly config?: BrowserObservabilityConfig | null;
  readonly sdk?: SentryBrowserSdkLike;
  readonly loader?: () => Promise<SentryBrowserSdkLike>;
}

export interface ObservabilityContextPatch {
  readonly userId?: string | null;
  readonly workspaceId?: string | null;
  readonly workspaceRole?: string | null;
  readonly projectId?: string | null;
  readonly sessionId?: string | null;
  readonly tracertSessionId?: string | null;
  readonly scopeId?: string | null;
  readonly page?: string | null;
  readonly authMode?: string | null;
  readonly hostKind?: 'desktop' | 'connect-script' | 'web' | null;
  readonly shellVersion?: string | null;
  readonly hostPlatform?: string | null;
  readonly releaseChannel?: string | null;
}

export interface CaptureExceptionContext {
  readonly area?: string;
  readonly tags?: Record<string, string>;
  readonly extra?: Record<string, unknown>;
}

export interface PerformanceMetricOptions {
  readonly unit?: 'millisecond' | 'second' | 'none' | 'ratio';
  readonly attributes?: Record<string, string | number | boolean>;
}

export interface ObservabilityBreadcrumbInput {
  readonly category: string;
  readonly message?: string;
  readonly level?: 'info' | 'warning' | 'error';
  readonly data?: Record<string, string | number | boolean>;
}

type QueuedOperation =
  | { readonly kind: 'exception'; readonly error: unknown; readonly context: CaptureExceptionContext }
  | { readonly kind: 'render_crash'; readonly event: SentryTypes.ErrorEvent }
  | {
      readonly kind: 'react_boundary';
      readonly error: Error;
      readonly componentStack?: string;
      readonly boundaryName: string;
    }
  | { readonly kind: 'metric'; readonly name: string; readonly value: number; readonly options: PerformanceMetricOptions }
  | { readonly kind: 'breadcrumb'; readonly breadcrumb: ObservabilityBreadcrumbInput };

let activeSdk: SentryBrowserSdkLike | null = null;
let renderCrashClient: ReturnType<typeof SentryTypes.init>;
let activeMonitorReset: (() => void) | null = null;
let activeConfig: BrowserObservabilityConfig | null = null;
let enabled = false;
let loadPromise: Promise<boolean> | null = null;
let pendingContext: ObservabilityContextPatch = {};
let queuedOperations: QueuedOperation[] = [];
let removeEarlyBootListeners: (() => void) | null = null;
let bootEpoch = 0;
let liveIdentityProvider: (() => { userId: string | null; sessionId: string | null; anonymousId: string | null }) | null = null;

export function registerObservabilityIdentityProvider(
  provider: (() => { userId: string | null; sessionId: string | null; anonymousId: string | null }) | null,
): void {
  liveIdentityProvider = provider;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Keep the i flag so Sentry uses this target directly instead of rebuilding it from source.
class TraceTarget extends RegExp {
  override test(url: string): boolean {
    return !AUTH_REQUEST.test(url) && super.test(url);
  }
}

function resolveTracePropagationTargets(
  config: BrowserObservabilityConfig,
): Array<string | RegExp> {
  if (config.tracePropagationTargets && config.tracePropagationTargets.length > 0) {
    // Sentry tests custom strings as substrings, against the full URL and,
    // for same-origin requests, the pathname. Exclude redirects in both forms.
    return config.tracePropagationTargets.map(target => new TraceTarget(
      `^(?!(?:https?://[^/?#]+)?${storagePath}).*${escapeRegExp(target)}`, 'i',
    ));
  }
  // A pathname target matches only same-origin requests in the browser SDK.
  return [new TraceTarget(`^(?!${storagePath})${apiPrefix}`, 'i')];
}

function resolveBrowserAppName(): string {
  const rawProduct =
    typeof globalThis !== 'undefined'
      ? (globalThis as { __OM_SOURCE_PRODUCT__?: unknown }).__OM_SOURCE_PRODUCT__
      : undefined;
  const sourceProduct = typeof rawProduct === 'string' ? rawProduct.trim() : '';
  const product = sourceProduct === 'openmotion' || sourceProduct === 'opengame' ? sourceProduct : 'opengame';
  return `${product}-cloud-web`;
}

function isEmbeddedPresentation(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).get('embed') === '1';
  } catch {
    return false;
  }
}

function enqueueOperation(op: QueuedOperation): void {
  if (authSurfaceMounted() || queuedOperations.length >= MAX_QUEUED_BOOT_OPERATIONS) return;
  queuedOperations.push(op);
}

function applyContextToSdk(sdk: SentryBrowserSdkLike, patch: ObservabilityContextPatch): void {
  if ('userId' in patch) {
    const id = patch.userId?.trim();
    sdk.setUser(id ? { id } : null);
  }
  if ('workspaceId' in patch) {
    sdk.setTag('workspace_id', patch.workspaceId?.trim() || undefined);
  }
  if ('workspaceRole' in patch) {
    sdk.setTag('workspace_role', patch.workspaceRole?.trim() || undefined);
  }
  if ('projectId' in patch) {
    sdk.setTag('project_id', patch.projectId?.trim() || undefined);
  }
  if ('authMode' in patch) {
    sdk.setTag('auth_mode', patch.authMode?.trim() || undefined);
  }
  if ('page' in patch) {
    sdk.setTag('studio_page', patch.page?.trim() || undefined);
  }
  if ('hostKind' in patch) {
    sdk.setTag('host_kind', patch.hostKind?.trim() || undefined);
  }
  if ('shellVersion' in patch) {
    sdk.setTag('shell_version', patch.shellVersion?.trim() || undefined);
  }
  if ('hostPlatform' in patch) {
    sdk.setTag('host_platform', patch.hostPlatform?.trim() || undefined);
  }
  if ('releaseChannel' in patch) {
    sdk.setTag('release_channel', patch.releaseChannel?.trim() || undefined);
  }
  if ('sessionId' in patch) {
    sdk.setContext(
      'studio_session',
      patch.sessionId?.trim() ? { session_id: patch.sessionId.trim() } : null,
    );
  }
  if ('tracertSessionId' in patch) {
    sdk.setTag('session_id', patch.tracertSessionId?.trim() || undefined);
  }
  if ('scopeId' in patch) {
    sdk.setTag('scope_id', patch.scopeId?.trim() || undefined);
  }
}

function captureScopedReactBoundaryException(
  sdk: SentryBrowserSdkLike,
  error: Error,
  componentStack: string | undefined,
  boundaryName: string,
): string | undefined {
  if (typeof sdk.withScope === 'function') {
    let eventId: string | undefined;
    sdk.withScope((scope) => {
      scope.setTag('error_boundary', boundaryName);
      eventId = sdk.captureReactException(error, { componentStack });
    });
    return eventId;
  }
  // Fallback for minimal SDK stubs without `withScope`: clear the global tag in `finally`
  // so subsequent unrelated events never inherit `error_boundary` and bypass noise filters.
  sdk.setTag('error_boundary', boundaryName);
  try {
    return sdk.captureReactException(error, { componentStack });
  } finally {
    sdk.setTag('error_boundary', undefined);
  }
}

function replayQueuedOperations(sdk: SentryBrowserSdkLike): void {
  const contextSnapshot = pendingContext;
  pendingContext = {};
  if (Object.keys(contextSnapshot).length > 0) {
    applyContextToSdk(sdk, contextSnapshot);
  }

  const pending = queuedOperations;
  queuedOperations = [];
  for (const op of pending) {
    try {
      if (op.kind === 'breadcrumb') {
        sdk.addBreadcrumb({
          category: op.breadcrumb.category,
          ...(op.breadcrumb.message ? { message: sanitizeText(op.breadcrumb.message) } : {}),
          ...(op.breadcrumb.level ? { level: op.breadcrumb.level } : {}),
          ...(op.breadcrumb.data ? { data: op.breadcrumb.data } : {}),
        });
      } else if (op.kind === 'metric') {
        sdk.metrics.distribution(op.name, op.value, {
          ...(op.options.unit ? { unit: op.options.unit } : {}),
          ...(op.options.attributes ? { attributes: op.options.attributes } : {}),
        });
      } else if (op.kind === 'render_crash') {
        void sendRenderCrash(op.event);
      } else if (op.kind === 'react_boundary') {
        captureScopedReactBoundaryException(sdk, op.error, op.componentStack, op.boundaryName);
      } else if (op.kind === 'exception') {
        const tags: Record<string, string> = { ...(op.context.tags ?? {}) };
        if (op.context.area) tags.area = op.context.area;
        sdk.captureException(op.error, {
          ...(Object.keys(tags).length > 0 ? { tags } : {}),
          ...(op.context.extra ? { extra: op.context.extra } : {}),
        });
      }
    } catch {
      // Never allow buffered telemetry replay to throw.
    }
  }
}

function installEarlyBootListeners(): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {};
  }
  const onError = (event: ErrorEvent) => {
    const err = event.error instanceof Error ? event.error : new Error(event.message || 'Unhandled error');
    enqueueOperation({ kind: 'exception', error: err, context: { area: 'early_boot_error' } });
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    const err = event.reason instanceof Error ? event.reason : new Error(String(event.reason));
    enqueueOperation({ kind: 'exception', error: err, context: { area: 'early_boot_rejection' } });
  };
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
  };
}

function initializeSdkInstance(
  sdk: SentryBrowserSdkLike,
  config: BrowserObservabilityConfig,
  allowEvent: ReturnType<typeof createPageBundleFilter>,
): boolean {
  try {
    // Delegate Sentry initialization to Lens `sentryPlugin` so `propagateTraceparent: true`,
    // `/t/events` anti-loop filtering, PII scrubbing, session error quota, and live `session_id`
    // linkage are enabled uniformly by default, while also preserving OpenGame's preview-path
    // suppression on transactions (`beforeSendTransaction`).
    const privateDocument = typeof document !== 'undefined' && canShowAuthForm(document);
    const wrappedSdk: SentryBrowserSdkLike = {
      ...sdk,
      browserTracingIntegration(options) {
        // These Sentry metrics include DOM selectors. Tracert keeps the numeric vitals.
        return sdk.browserTracingIntegration(privateDocument
          ? { ...options, webVitals: { ignore: ['inp', 'lcp', 'cls'] } }
          : options);
      },
      init(initOptions) {
        const prevBeforeSendTransaction = initOptions.beforeSendTransaction;
        const resolvedErrorSampleRate =
          typeof config.errorSampleRate === 'number' && Number.isFinite(config.errorSampleRate)
            ? Math.min(1, Math.max(0, config.errorSampleRate))
            : undefined;
        // Perform non-fatal error sampling before Lens's `initOptions.beforeSend` charges its
        // per-session error quota (`maxErrorsPerSession = 15`), and keep SDK `sampleRate` at 1
        // when enabled so Sentry v11 (`Client._processEvent` when `session.status === "ok"`)
        // neither double-samples nor burns session quota on sampled-out handled errors.
        const sdkSampleRate =
          resolvedErrorSampleRate !== undefined ? (resolvedErrorSampleRate <= 0 ? 0 : 1) : undefined;
        renderCrashClient = sdk.init({
          ...initOptions,
          ...(sdkSampleRate !== undefined ? { sampleRate: sdkSampleRate } : {}),
          dataCollection: { ...initOptions.dataCollection, urlQueryParams: false },
          beforeSendSpan(span) {
            const accepted = initOptions.beforeSendSpan ? initOptions.beforeSendSpan(span) : span;
            if (!accepted) {
              Object.assign(span, { [excludedSpan]: true });
              return accepted;
            }
            return cleanRequestUrls(accepted);
          },
          beforeBreadcrumb(crumb, hint) {
            if (authSurfaceMounted()) return null;
            return cleanRequestUrls(initOptions.beforeBreadcrumb ? initOptions.beforeBreadcrumb(crumb, hint) : crumb);
          },
          beforeSend(event, hint) {
            // Drop auth surfaces, browser noise, and duplicate bundle failures before Lens charges its session quota.
            if (authSurfaceMounted() || AUTH_REQUEST.test(event.request?.url ?? '') ||
                (typeof event.extra?.url === 'string' && AUTH_REQUEST.test(event.extra.url))) {
              return null;
            }
            if (shouldDropBrowserEvent(
              event as unknown as SentryLikeEvent,
              hint as SentryLikeEventHint,
              { previewOrigin: config.previewOrigin },
            )) {
              return null;
            }
            if (!allowEvent(event)) return null;
            const bypassSampling =
              Boolean(
                hint &&
                  typeof hint === 'object' &&
                  '__bypassErrorSampleRate' in hint &&
                  (hint as { __bypassErrorSampleRate?: unknown }).__bypassErrorSampleRate === true,
              );
            if (!bypassSampling && resolvedErrorSampleRate !== undefined) {
              if (
                resolvedErrorSampleRate <= 0 ||
                (resolvedErrorSampleRate < 1 && Math.random() >= resolvedErrorSampleRate)
              ) {
                return null;
              }
            }
            return attachBrowserMemoryContextToResult(
              initOptions.beforeSend ? initOptions.beforeSend(event, hint) : event,
            );
          },
          beforeSendTransaction(event, hint) {
            if (AUTH_REQUEST.test(event.request?.url ?? '') || AUTH_REQUEST.test(event.transaction ?? '')) return null;
            if (shouldDropBrowserEvent(
              event as unknown as SentryLikeEvent,
              hint as SentryLikeEventHint,
              { previewOrigin: config.previewOrigin },
            )) {
              return null;
            }
            return typeof prevBeforeSendTransaction === 'function'
              ? prevBeforeSendTransaction(event, hint)
              : event;
          },
        });
        renderCrashClient?.on?.('beforeEnvelope', cleanBrowserEnvelope);
        return renderCrashClient;
      },
    };
    const previewExcludeUrls: Array<string | RegExp> = config.previewOrigin
      ? [config.previewOrigin]
      : [];
    const monitor = sentryPlugin({
      sdk: wrappedSdk as unknown as LensSentrySdkLike,
      dsn: config.dsn,
      tracesSampleRate: config.tracesSampleRate,
      maxErrorsPerSession: DEFAULT_MAX_ERRORS_PER_SESSION,
      tracePropagationTargets: resolveTracePropagationTargets(config),
      storageRedirectPaths: [PRESIGNED_STORAGE_REDIRECT_PATH_PATTERN],
      previewOrigin: config.previewOrigin ?? null,
      replay: false,
      extraIgnoreUrls: [AUTH_REQUEST],
      // Avoid installing the keypress listener in the first place.
      extraIntegrations: privateDocument && sdk.breadcrumbsIntegration
        ? [sdk.breadcrumbsIntegration({ dom: false })] : [],
      captureHttpErrors: {
        enabled: true,
        statusCodes: SENTRY_CAPTURED_HTTP_STATUS_CODES,
        ...(previewExcludeUrls.length > 0 ? { excludeUrls: previewExcludeUrls } : {}),
      },
      captureResourceErrors: {
        enabled: true,
        targets: [PAGE_BUNDLE],
        ...(previewExcludeUrls.length > 0 ? { excludeUrls: previewExcludeUrls } : {}),
      },
    });

    const previous = globalThis.window?.fetch;
    monitor.init({
      app: resolveBrowserAppName(),
      environment: config.environment,
      ...(config.release ? { release: config.release } : {}),
      consent: 'granted',
      getIdentity: () =>
        liveIdentityProvider?.() ?? { userId: null, sessionId: null, anonymousId: null },
    });

    protectAuthFetch(previous);
    sdk.setTag('app_surface', 'studio-web');
    sdk.setTag('deployment_mode', config.deploymentMode ?? 'cloud-container');
    if (config.appVersion) sdk.setTag('app_version', config.appVersion);
    sdk.setTag('embedded', isEmbeddedPresentation() ? 'true' : 'false');

    activeSdk = sdk;
    activeMonitorReset = () => monitor.setConsent('denied');
    removeEarlyBootListeners?.();
    removeEarlyBootListeners = null;
    replayQueuedOperations(sdk);
    return true;
  } catch {
    removeEarlyBootListeners?.();
    removeEarlyBootListeners = null;
    enabled = false;
    activeConfig = null;
    activeSdk = null;
    renderCrashClient = undefined;
    activeMonitorReset = null;
    pendingContext = {};
    queuedOperations = [];
    return false;
  }
}

/**
 * Initializes Web Sentry from runtime-injected config (`window.__OPENMOTION_OBSERVABILITY__`)
 * or an explicitly supplied config object.
 *
 * When unconfigured (no DSN), returns `false` synchronously and never imports `@sentry/react`,
 * guaranteeing zero bundle download and zero network overhead for local/self-hosted users.
 * When configured, lazily code-splits and loads `@sentry/react` while buffering any early
 * errors, context tags, or metrics until initialization finishes.
 */
export function initBrowserObservability(
  options: InitBrowserObservabilityOptions = {},
): boolean {
  if (enabled) return true;

  const config =
    options.config !== undefined ? options.config : readBrowserObservabilityConfig();
  if (!config) return false;

  enabled = true;
  activeConfig = config;
  const currentEpoch = ++bootEpoch;
  const allowEvent = createPageBundleFilter();

  if (options.sdk) {
    const ok = initializeSdkInstance(options.sdk, config, allowEvent);
    loadPromise = Promise.resolve(ok);
    return ok;
  }

  removeEarlyBootListeners = installEarlyBootListeners();
  const loadSdk = options.loader ?? (() => import('@sentry/react'));
  let sdkPromise: Promise<SentryBrowserSdkLike>;
  try {
    sdkPromise = Promise.resolve(loadSdk());
  } catch (error) {
    sdkPromise = Promise.reject(error);
  }
  loadPromise = sdkPromise
    .then((sdk) => {
      if (currentEpoch !== bootEpoch || !enabled) return false;
      return initializeSdkInstance(sdk, config, allowEvent);
    })
    .catch(() => {
      if (currentEpoch !== bootEpoch) return false;
      removeEarlyBootListeners?.();
      removeEarlyBootListeners = null;
      enabled = false;
      activeConfig = null;
      activeSdk = null;
      pendingContext = {};
      queuedOperations = [];
      return false;
    });

  return true;
}

export function isBrowserObservabilityEnabled(): boolean { return enabled; }
export function getActiveBrowserObservabilityConfig(): BrowserObservabilityConfig | null { return activeConfig; }
export async function waitForBrowserObservabilityReady(): Promise<boolean> { return loadPromise ? loadPromise : activeSdk !== null; }

export function captureBrowserException(
  error: unknown,
  context: CaptureExceptionContext = {},
): string | undefined {
  if (!enabled || authSurfaceMounted()) return undefined;
  if (!activeSdk) {
    enqueueOperation({ kind: 'exception', error, context });
    return undefined;
  }
  try {
    const tags: Record<string, string> = { ...(context.tags ?? {}) };
    if (context.area) tags.area = context.area;
    return activeSdk.captureException(error, {
      ...(Object.keys(tags).length > 0 ? { tags } : {}),
      ...(context.extra ? { extra: context.extra } : {}),
    });
  } catch {
    return undefined;
  }
}

function isStudioModule(url: string): boolean {
  return performance.getEntriesByName(url, 'resource').some(entry => {
    const { initiatorType, responseStatus } = entry as PerformanceResourceTiming;
    if (responseStatus && responseStatus !== 200 && responseStatus !== 304) return false;
    // An ordinary preload also produces a timing entry. Vite uses modulepreload.
    if (initiatorType === 'link') {
      return Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]'))
        .some(link => link.href === url);
    }
    // Dynamic imports have no script element. Exclude classic scripts.
    return initiatorType === 'script' && !Array.from(document.scripts)
      .some(script => script.src === url && script.type !== 'module');
  });
}

// A formatted stack can contain a previous, longer message. Even a matching
// header cannot distinguish that text from frames. Only use native call sites.
function nativeCrashSite(error: Error): NodeJS.CallSite | undefined {
  const readStack = Object.getOwnPropertyDescriptor(new Error(), 'stack')?.get;
  if (!readStack || Object.getOwnPropertyDescriptor(error, 'stack')?.get !== readStack) return;
  const previous = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace');
  if (previous && (!previous.configurable || !('value' in previous))) return;
  if (Error.prepareStackTrace !== undefined) return;

  let site: NodeJS.CallSite | undefined;
  function restore() {
    if (previous) Object.defineProperty(Error, 'prepareStackTrace', previous);
    else Reflect.deleteProperty(Error, 'prepareStackTrace');
  }
  // V8 calls the formatter synchronously, only on the first stack read.
  // Restore it before delegating to V8's built-in string formatting.
  const collect = (value: Error, frames: NodeJS.CallSite[]) => {
    restore();
    if (value === error) site = frames[0];
    return readStack.call(value);
  };
  Object.defineProperty(Error, 'prepareStackTrace', { configurable: true, value: collect });
  try {
    readStack.call(error);
  } finally {
    if (Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')?.value === collect) restore();
  }
  return site;
}

const studioCrashFrames = new WeakMap<object, {
  filename: string; lineno: number; colno: number; in_app: true;
}>();

/** Read before React logs the error. Only report once componentDidCatch commits. */
export function rememberStudioCrashFrame(error: unknown): void {
  try {
    if (!(error instanceof Error) || studioCrashFrames.has(error)) return;
    const site = nativeCrashSite(error);
    if (!site || site.isEval() || site.isNative()) return;
    const url = site.getFileName();
    const lineno = site.getLineNumber();
    const colno = site.getColumnNumber();
    if (!url || !lineno || !colno || !url.startsWith(location.origin + '/')) return;
    const match = /^\/editor-assets\/[\w.-]+-([\w-]{8})\.js$/.exec(url.slice(location.origin.length));
    if (!match || !isStudioModule(url)) return;
    studioCrashFrames.set(error, { filename: 'studio-' + match[1] + '.js', lineno, colno, in_app: true });
  } catch {
    // Unsupported engines, inaccessible stacks and unverified sites stay unknown.
  }
}

async function sendRenderCrash(event: SentryTypes.ErrorEvent): Promise<void> {
  try {
    const client = renderCrashClient;
    if (!client) return;
    const options = client.getOptions();
    // Fatal React render-boundary crashes capture at 100% whenever error reporting is enabled
    // (unified with OpenTV cloudSentry), while preserving errorSampleRate <= 0 as a hard kill-switch
    // and still enforcing Lens consent + session error quota via beforeSend.
    const rawSampleRate = activeConfig?.errorSampleRate ?? options.sampleRate;
    if (typeof rawSampleRate === 'number' && Number.isFinite(rawSampleRate) && rawSampleRate <= 0) {
      return;
    }
    // Sentry 11 runs beforeSend in captureEvent, upstream of sendEvent.
    // Apply Lens consent and quota once (bypassing non-fatal error sampling), then send only
    // the prepared event without scope attachments, session updates or consecutive deduplication.
    const allowed = await options.beforeSend?.(event, { __bypassErrorSampleRate: true } as never);
    if (allowed && client === renderCrashClient) {
      // Lens beforeSend returns a shallow copy; attach zero-PII browser_memory directly to `event`
      // without copying Lens scope/session tags back onto the privacy-isolated crash payload.
      attachBrowserMemoryContext(event);
      client.sendEvent(event);
    }
  } catch {
    // Reporting must never interrupt recovery or trigger another exception.
  }
}

/** Returns the same verified location for local diagnostics, even without a DSN. */
export function captureStudioRenderCrash(
  error: unknown,
  boundary: 'RouteErrorBoundary' | 'SettingsSurfaceBoundary' | 'SectionErrorBoundary',
): string {
  const frame = error && typeof error === 'object' ? studioCrashFrames.get(error) : undefined;
  const site = frame ? [frame.filename, frame.lineno, frame.colno].join(':') : 'unknown';
  if (!enabled || !activeConfig) return site;
  try {
    const event: SentryTypes.ErrorEvent = {
      type: undefined,
      event_id: crypto.randomUUID().replaceAll('-', ''),
      timestamp: Date.now() / 1000,
      platform: 'javascript',
      level: 'error',
      environment: activeConfig.environment,
      release: activeConfig.release,
      tags: { app: resolveBrowserAppName(), app_surface: 'studio-web', error_boundary: boundary },
      fingerprint: ['StudioRenderError', boundary, site],
      exception: { values: [{
        type: 'StudioRenderError',
        value: boundary,
        mechanism: { type: 'react', handled: true },
        ...(frame && { stacktrace: { frames: [frame] } }),
      }] },
    };
    if (activeSdk) void sendRenderCrash(event);
    else enqueueOperation({ kind: 'render_crash', event });
  } catch {
    // Even during lazy initialization, never queue the original exception.
  }
  return site;
}

/**
 * Intentionally reports through `sdk.captureReactException` so non-fatal
 * `config.errorSampleRate` sampling runs in `beforeSend` ahead of Lens's
 * per-session error quota rather than bypassing sampling like
 * `captureStudioRenderCrash`: all Studio routes and sections are already
 * covered by privacy-isolated `captureStudioRenderCrash`
 * (`RouteErrorBoundary` / `SettingsSurfaceBoundary` / `SectionErrorBoundary`),
 * which reports at 100% whenever `errorSampleRate > 0`. Keeping this boundary on
 * `captureReactException` preserves the full React `componentStack`, scope and
 * breadcrumbs, and pre-quota error sampling protection (notably for noisy
 * `ReactRootRecoverable` hydration/transition loops) while keeping SDK
 * `sampleRate: 1` when enabled (`0` when kill-switched) so Sentry v11 does not
 * burn session quota on sampled-out events.
 */
export function captureReactBoundaryError(
  error: Error,
  info: Pick<ErrorInfo, 'componentStack'>,
  boundaryName = 'StudioErrorBoundary',
): string | undefined {
  if (!enabled || authSurfaceMounted()) return undefined;
  if (!activeSdk) {
    enqueueOperation({
      kind: 'react_boundary',
      error,
      componentStack: info.componentStack ?? undefined,
      boundaryName,
    });
    return undefined;
  }
  try {
    return captureScopedReactBoundaryException(
      activeSdk,
      error,
      info.componentStack ?? undefined,
      boundaryName,
    );
  } catch {
    return undefined;
  }
}

/**
 * Returns React 19 `createRoot` callbacks for uncaught/recoverable errors.
 * Intentionally omits `onCaughtError` so errors already handled by `StudioErrorBoundary`
 * are reported once via `captureReactBoundaryError`.
 */
export function createReactRootErrorHandlers(): {
  onUncaughtError?: (error: unknown, errorInfo: ErrorInfo) => void;
  onRecoverableError?: (error: unknown, errorInfo: ErrorInfo) => void;
} {
  if (!enabled) return {};
  return {
    onUncaughtError(error: unknown, errorInfo: ErrorInfo) {
      const normalized = error instanceof Error ? error : new Error(String(error));
      captureReactBoundaryError(normalized, errorInfo, 'ReactRootUncaught');
    },
    onRecoverableError(error: unknown, errorInfo: ErrorInfo) {
      const normalized = error instanceof Error ? error : new Error(String(error));
      captureReactBoundaryError(normalized, errorInfo, 'ReactRootRecoverable');
    },
  };
}

/**
 * Updates non-PII contextual tags (never email, display name, or tokens).
 */
export function setObservabilityContext(patch: ObservabilityContextPatch): void {
  if (!enabled) return;
  if (!activeSdk) {
    pendingContext = { ...pendingContext, ...patch };
    return;
  }
  try {
    applyContextToSdk(activeSdk, patch);
  } catch {
    // Observability context updates must never disrupt editor execution.
  }
}

export function recordPerformanceMetric(
  name: string,
  value: number,
  options: PerformanceMetricOptions = {},
): void {
  if (!enabled || !Number.isFinite(value) || value < 0) return;
  if (!activeSdk) {
    enqueueOperation({ kind: 'metric', name, value, options });
    return;
  }
  try {
    activeSdk.metrics.distribution(name, value, {
      ...(options.unit ? { unit: options.unit } : {}),
      ...(options.attributes ? { attributes: options.attributes } : {}),
    });
  } catch {
    // Performance measurement must never break the caller.
  }
}

export function addObservabilityBreadcrumb(breadcrumb: ObservabilityBreadcrumbInput): void {
  if (!enabled || authSurfaceMounted()) return;
  if (!activeSdk) {
    enqueueOperation({ kind: 'breadcrumb', breadcrumb });
    return;
  }
  try {
    activeSdk.addBreadcrumb({
      category: breadcrumb.category,
      ...(breadcrumb.message ? { message: sanitizeText(breadcrumb.message) } : {}),
      ...(breadcrumb.level ? { level: breadcrumb.level } : {}),
      ...(breadcrumb.data ? { data: breadcrumb.data } : {}),
    });
  } catch {
    // Breadcrumbs are best effort.
  }
}

export async function flushBrowserObservability(timeoutMs = 2000): Promise<boolean> {
  if (!enabled) return false;
  try {
    if (loadPromise && !activeSdk) {
      await Promise.race([
        loadPromise,
        new Promise<void>((resolve) => {
          setTimeout(resolve, timeoutMs);
        }),
      ]);
    }
    if (!activeSdk) return false;
    return await activeSdk.flush(timeoutMs);
  } catch {
    return false;
  }
}

export function resetBrowserObservabilityForTests(): void {
  bootEpoch += 1;
  activeMonitorReset?.();
  activeMonitorReset = null;
  removeEarlyBootListeners?.();
  removeEarlyBootListeners = null;
  activeSdk = null;
  renderCrashClient = undefined;
  activeConfig = null;
  enabled = false;
  loadPromise = null;
  pendingContext = {};
  queuedOperations = [];
  liveIdentityProvider = null;
}
