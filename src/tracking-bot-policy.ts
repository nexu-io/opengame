import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { apiUrl } from '../shared/api-paths.ts';
import type { AppConfig } from './infra/config.ts';
import { createLogger, type CreateLoggerOptions } from './infra/logger.ts';
import type { RateLimitConsumer } from './infra/request-rate-limit.ts';

type BotConfig = Pick<AppConfig,
  | 'APP_PUBLIC_ORIGIN'
  | 'APP_TRACKING_BOT_SAMPLE_BPS'
  | 'APP_TRACKING_BOT_SCORE_THRESHOLD'
  | 'APP_TRACKING_BOT_EDGE_SECRET'
  | 'APP_TRACKING_BOT_IP_SECRET'
>;

export type BotEntry = '/settings/mcp' | '/settings' | '/account';

export interface TrackingBotSignals {
  readonly edgeBot: boolean;
  readonly sample?: (entry: BotEntry | null, uaMatch: string | null) => Promise<void>;
}

export function botEntry(page: unknown, scene: unknown): BotEntry | null {
  if (page === 'account') return '/account';
  if (page === 'settings') return scene === 'mcp' ? '/settings/mcp' : '/settings';
  return null;
}

// Only retain complete, known UA shapes. An extension, URL, model name or opaque suffix can
// contain a credential even when it has no recognizable token prefix.
const REDUCED_BROWSER_UA = /^Mozilla\/5\.0 \((?:Windows NT 10\.0; Win64; x64|X11; Linux x86_64|Macintosh; Intel Mac OS X 10_15_7)\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) (?:Headless)?Chrome\/[1-9]\d{1,2}\.0\.0\.0 Safari\/537\.36(?: Edg\/[1-9]\d{1,2}\.0\.0\.0)?$/;
const TOOL_UA = /^(?:curl|Wget|python-requests|Googlebot|HeadlessChrome|Playwright|Puppeteer|axios|Go-http-client)\/\d{1,3}(?:\.\d{1,3}){0,2}$/;
const FIREFOX_UA = /^Mozilla\/5\.0 \((?:Windows NT 10\.0; Win64; x64|X11; Linux x86_64); rv:([1-9]\d{1,2})\.0\) Gecko\/20100101 Firefox\/\1\.0$/;

function safeUserAgent(raw: string | null): string | null {
  if (!raw || raw.length > 256) return null;
  const ua = raw.replaceAll('\t', ' ').trim();
  return REDUCED_BROWSER_UA.test(ua) || FIREFOX_UA.test(ua) || TOOL_UA.test(ua) ? ua : null;
}

function safeReferer(raw: string | null, publicOrigin: string): string | null {
  if (!raw || raw.length > 2048) return null;
  const url = URL.parse(raw);
  if (!url || url.protocol !== 'https:' || url.username || url.password ||
      url.origin !== publicOrigin || isIP(url.hostname.replace(/^\[|\]$/g, ''))) return null;
  const path = url.pathname.replace(/\/$/, '');
  return ['', '/settings/mcp', '/settings', '/account', '/explore'].includes(path)
    ? url.origin + (path || '/')
    : url.origin;
}

function secret(value: string | undefined): Buffer | null {
  return value && /^[a-fA-F0-9]{64}$/.test(value) ? Buffer.from(value, 'hex') : null;
}

function boundedSetting(value: string | undefined, max: number): number {
  return value && /^[1-9]\d{0,2}$/.test(value) && Number(value) <= max ? Number(value) : 0;
}

// The signer at the edge must remove client values and sign only its own observations.
// No proxy hop count, client country, or presence of CF headers establishes trust.
function verifiedEdge(headers: Headers, body: string, key: Buffer) {
  const timestamp = headers.get('x-od-edge-time');
  const signature = headers.get('x-od-edge-signature');
  if (!timestamp || !/^\d{10}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 30 ||
      !signature || !/^[a-f0-9]{64}$/.test(signature)) return null;
  const score = headers.get('x-od-bot-score');
  const country = headers.get('cf-ipcountry');
  const ray = headers.get('cf-ray');
  const ip = headers.get('cf-connecting-ip');
  const message = JSON.stringify([
    'v1', 'POST', apiUrl('tracking'), timestamp, score, country, ray, ip,
    headers.get('user-agent'), headers.get('referer'), body,
  ]);
  const expected = createHmac('sha256', key).update(message).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return null;
  return {
    score: score && /^[1-9]\d?$/.test(score) ? Number(score) : null,
    country: country && /^[A-Z]{2}$/.test(country) && country !== 'XX' && country !== 'ZZ' ? country : null,
    ray: ray && /^[0-9a-f]{16}-[A-Z]{3}$/i.test(ray) ? ray : null,
    ip: ip && !ip.includes('%') && isIP(ip) ? ip : null,
  };
}

export function createTrackingBotPolicy(
  config: BotConfig,
  limiter?: RateLimitConsumer,
  options: { draw?: () => number; sink?: CreateLoggerOptions['sink'] } = {},
) {
  const sampleBps = boundedSetting(config.APP_TRACKING_BOT_SAMPLE_BPS, 100);
  const threshold = boundedSetting(config.APP_TRACKING_BOT_SCORE_THRESHOLD, 99);
  const edgeKey = secret(config.APP_TRACKING_BOT_EDGE_SECRET);
  const ipKey = secret(config.APP_TRACKING_BOT_IP_SECRET);
  const origin = new URL(config.APP_PUBLIC_ORIGIN).origin;
  // A child of the API logger would add Lens request, user or session context.
  const logger = createLogger({ sink: options.sink });
  const draw = options.draw ?? (() => randomInt(10_000));

  return async (headers: Headers, readBody: () => Promise<string>): Promise<TrackingBotSignals | undefined> => {
    try {
      const selected = limiter && sampleBps > 0 && draw() < sampleBps;
      if (!selected && !(threshold && edgeKey)) return undefined;
      const edge = edgeKey && headers.has('x-od-edge-signature')
        ? verifiedEdge(headers, await readBody(), edgeKey)
        : null;
      // Positive evidence is additive. A high score cannot clear a UA match.
      const edgeBot = edge?.score != null && edge.score <= threshold;
      if (!selected) return { edgeBot };
      const fields = {
        user_agent: safeUserAgent(headers.get('user-agent')),
        referer: safeReferer(headers.get('referer'), origin),
        cf_ipcountry: edge?.country ?? null,
        cf_ray: edge?.ray ?? null,
        ...(edge?.ip && ipKey && edgeKey && !ipKey.equals(edgeKey)
          ? { ip_hmac: createHmac('sha256', ipKey).update(edge.ip).digest('hex').slice(0, 24) }
          : {}),
      };
      return {
        edgeBot,
        async sample(entry, uaMatch) {
          if (!entry && !uaMatch) return;
          try {
            // One cluster-wide budget. Never fall back to a per-replica counter.
            if (!(await limiter.consume('tracking:bot-diagnostics', 10, 60_000)).allowed) return;
            logger.info('tracking_bot_diagnostic', {
              entry, is_bot: edgeBot || Boolean(uaMatch), ua_match: uaMatch, edge_bot: edgeBot, ...fields,
            });
          } catch {
            // fail-open: A failed limiter or log sink must not echo request data or disrupt ingestion.
          }
        },
      };
    } catch {
      // fail-open: Discard the optional signal and keep UA detection without logging raw input.
      return undefined;
    }
  };
}
