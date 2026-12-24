import { hostedPopupApi } from '../utils/hostedPopup';
import { publicUrl } from '../utils/publicBase';

const providerOrigins = {
  google: 'https://accounts.google.com',
  github: 'https://github.com',
  apple: 'https://appleid.apple.com',
};
export type Provider = keyof typeof providerOrigins;
export const socialProviders = Object.keys(providerOrigins) as Provider[];

/** Reuse the normalized handoff fields without forwarding Studio navigation parameters. */
export function signInAttribution(params: URLSearchParams, attemptId?: string) {
  // Match the hosted login route even when the browser opts out of attribution.
  const query = new URLSearchParams({ surface: 'cloud_web' });
  if (params.get('tracking') === 'off') return query;
  const hook = params.get('hook_id');
  const entry = params.get('entry_id');
  if (hook && entry) {
    query.set('hook_id', hook);
    query.set('entry_id', entry);
    query.set('attempt_id', attemptId ?? crypto.randomUUID());
  }
  const studio = params.get('studio');
  if (studio) query.set('studio', studio);
  const workType = params.get('work_type');
  if (workType) query.set('work_type', workType);
  return query;
}

export class ProviderNetworkError extends Error {}

export function hostedPopupClient(signal: AbortSignal, fetcher: typeof fetch = fetch) {
  async function request(path: 'v1/auth/providers' | 'auth/account/resolve' | 'auth/sign-in/social', body?: object, query?: URLSearchParams) {
    if (!hostedPopupApi || signal.aborted) throw new Error('Login unavailable');
    const suffix = query?.size ? '?' + query.toString() : '';
    const response = await fetcher(`${hostedPopupApi}/api/${path}${suffix}`, {
      credentials: 'include', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      ...(body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    if (!response.ok || signal.aborted) throw new Error('Login unavailable');
    return response.json();
  }
  return {
    async providers() {
      try {
        return await request('v1/auth/providers');
      } catch (error) {
        if (error instanceof TypeError || (error instanceof DOMException && ['TimeoutError', 'AbortError'].includes(error.name))) {
          throw new ProviderNetworkError();
        }
        throw error;
      }
    },
    async account(expectedEmail?: string) {
      const { current: account } = await request('auth/account/resolve');
      if (typeof account?.appUserId !== 'string' || !account.appUserId || typeof account.sessionId !== 'string' || !account.sessionId ||
          (expectedEmail !== undefined && (!expectedEmail.trim() || account.email?.trim().toLowerCase() !== expectedEmail.trim().toLowerCase()))) {
        throw new Error('No matching account');
      }
      return { appUserId: account.appUserId as string, sessionId: account.sessionId as string };
    },
    async authorization(provider: Provider, callback: URL, attemptId: string) {
      const errorCallbackURL = new URL(publicUrl('/auth/popup-error/' + attemptId), location.origin).href;
      const result = await request('auth/sign-in/social', {
        provider, callbackURL: callback.href, errorCallbackURL,
      }, signInAttribution(callback.searchParams));
      const url = new URL(result.url);
      if (url.origin !== providerOrigins[provider] || url.username || url.password) throw new Error('Invalid provider');
      return url.href;
    },
    async ready(id: string) {
      const response = await fetcher(publicUrl('/auth/session'), {
        headers: { 'x-studio-popup-id': id }, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      });
      return response.ok && (await response.json()).popupReady === true;
    },
  };
}
