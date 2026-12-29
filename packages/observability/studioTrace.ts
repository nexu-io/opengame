// Only commands and subscriptions that terminate on the Studio API. In particular,
// never forward a carrier to a signed file, game preview or arbitrary fetch.
export const studioTraceRoute = /^\/(?:(?:cloud|motion)-api\/super-agent\/chats(?:\/[^/]+\/(?:turn|events))?|api\/(?:projects\/[^/]+\/render|render\/[^/]+\/progress))$/;

function randomHex(size: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(size)), byte => byte.toString(16).padStart(2, '0')).join('');
}

// Install below Sentry so we can retain the fetch span's IDs without changing its
// transaction sampling, sentry-trace or baggage. Fall back during lazy SDK boot.
export function studioTraceInit(input: RequestInfo | URL, init?: RequestInit): RequestInit | undefined {
  try {
    const request = input instanceof Request ? input : undefined;
    const url = new URL(request?.url ?? String(input), location.href);
    if (url.origin !== location.origin || !studioTraceRoute.test(url.pathname) ||
        (init?.mode ?? request?.mode) === 'no-cors') return init;
    const headers = new Headers(init?.headers ?? request?.headers);
    const parent = headers.get('traceparent');
    if (!parent) {
      headers.set('traceparent', `00-${randomHex(16)}-${randomHex(8)}-01`);
    } else if (/^00-[a-f0-9]{32}-[a-f0-9]{16}-00$/.test(parent) &&
        headers.get('sentry-trace') === parent.slice(3, -3) + '-0') {
      headers.set('traceparent', parent.slice(0, -2) + '01');
    }
    if (!headers.has('x-request-id')) headers.set('x-request-id', randomHex(16));
    return { ...init, headers };
  } catch {
    return init;
  }
}
