import { createHash } from 'node:crypto';
import { optionalPrismInternalOrigin, prismCatalogUrl, prismPublicOrigin } from '../../shared/prism-publication.ts';
import { runtimeEnv } from '../../shared/runtime-env.ts';
import { isSha256Hex, isUuid } from '../../shared/project-validation.ts';
import { boundedMediaBody } from '../../shared/repository-media.ts';
import { readPreview } from '../../shared/social-template-preview.ts';
import { parseProdHostList, ProdHostAllowlistGate } from '../../tracking/v2/ingest-helpers.ts';
import type { AppConfig } from '../infra/config.ts';
import { directApplicationHost } from '../infra/merged-site.ts';

type PreviewSettings = Pick<AppConfig,
  'APP_PRODUCT' | 'APP_DEPLOYMENT_MODE' | 'APP_TRACKING_ENV' | 'APP_TRACKING_PROD_HOSTS' |
  'OPS_PREVIEW_SITE' | 'OPS_PREVIEW_CATALOG' | 'OPS_PREVIEW_RESOURCE' | 'OPS_PREVIEW_PUBLICATION' | 'OPS_PREVIEW_RECIPE'>;

// A managed Test deployment supplies its own Prism origin. Only fingerprints of the
// reviewed site and catalog are committed. Neither fingerprint is a file address.
const review = {
  site: 'd287431afe37c77de4c215ebafa955e654dc43434f328a74125bba849402a4fb',
  catalog: '3a361d4651f17a4e57c2d1e18c48dcef3c0a00cf1a681a41142beaf8f3b7357f',
  origin: () => runtimeEnv.raw('prismEnv') === 'dev' ? optionalPrismInternalOrigin() : undefined,
};
const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex');

export function createSocialTemplatePreview(config: PreviewSettings, site: URL, get: typeof fetch = fetch, link = review) {
  const { OPS_PREVIEW_RESOURCE: resource, OPS_PREVIEW_PUBLICATION: publication, OPS_PREVIEW_RECIPE: digest } = config;
  if (config.APP_PRODUCT !== 'opengame' || config.APP_DEPLOYMENT_MODE !== 'cloud' ||
      config.APP_TRACKING_ENV?.trim().toLowerCase() !== 'test' ||
      site.protocol !== 'https:') return null;
  const production = new ProdHostAllowlistGate(parseProdHostList(config.APP_TRACKING_PROD_HOSTS));
  if (production.checkClientHost('production', site.origin).allowed) return null;

  const visible = (request: Request) => directApplicationHost(request, site.host);
  const headers = { 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin' };
  if (config.OPS_PREVIEW_SITE === undefined) {
    if (fingerprint(site.origin) !== link.site || config.OPS_PREVIEW_CATALOG !== undefined ||
        resource !== undefined || publication !== undefined || digest !== undefined) return null;
    const origin = link.origin();
    if (!origin) return null;
    return {
      linkOnly: true, visible,
      async handle(request: Request) {
        const id = request.headers.get('X-Gallery-Revision');
        if (!visible(request) || !isSha256Hex(id)) return new Response(null, { status: 404, headers });
        const catalog = origin + '/files/' + id;
        if (fingerprint(site.origin + '\n' + catalog) !== link.catalog) return new Response(null, { status: 404, headers });
        return Response.json({ catalog }, { headers });
      },
    };
  }
  if (site.origin !== config.OPS_PREVIEW_SITE) return null;
  // The browser must have its own access to the private catalog. Do not proxy it or its assets.
  if (config.OPS_PREVIEW_CATALOG !== undefined) {
    const file = URL.parse(config.OPS_PREVIEW_CATALOG);
    if (!file || file.protocol !== 'https:' || config.OPS_PREVIEW_CATALOG !== file.origin + file.pathname ||
        !/^\/files\/[0-9a-f]{64}$/.test(file.pathname)) return null;
    return {
      visible,
      async handle(request: Request) {
        if (!visible(request)) return new Response(null, { status: 404, headers });
        return Response.json({ catalog: file.href }, { headers });
      },
    };
  }
  if (!isUuid(resource) || !isUuid(publication) || !isSha256Hex(digest)) return null;
  const settings = {
    OPS_PREVIEW_MAIN: prismCatalogUrl('dev', resource),
    OPS_PREVIEW_PUBLICATION: publication,
    OPS_PREVIEW_MEDIA: prismPublicOrigin('prod'),
    OPS_PREVIEW_RECIPE: digest,
  };
  const load = async () => {
    const signal = AbortSignal.timeout(15_000);
    const response = await get(settings.OPS_PREVIEW_MAIN, { signal, redirect: 'error', credentials: 'omit' });
    const bytes = await boundedMediaBody(response, 16 * 1024 * 1024, { signal });
    return readPreview(JSON.parse(bytes.toString('utf8')), settings);
  };

  // Collapse concurrent requests to one bounded read. Retain only the projected card.
  let pending: ReturnType<typeof load> | undefined;
  let cached: { card: Awaited<ReturnType<typeof load>>; until: number } | undefined;
  return {
    visible,
    async handle(request: Request) {
      if (!visible(request)) return new Response(null, { status: 404, headers });
      try {
        if (!cached || cached.until <= Date.now()) {
          pending ??= load().finally(() => { pending = undefined; });
          cached = { card: await pending, until: Date.now() + 30_000 };
        }
        return Response.json(cached.card, { headers });
      } catch {
        return Response.json(null, { status: 503, headers });
      }
    },
  };
}
