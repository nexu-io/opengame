/**
 * OpenDesign Tracking v2 — Collector / Ingest Helpers.
 *
 * Implements:
 * - Client-only User-Agent & bot detection (NEVER invoked on server/offline events)
 * - Client-only coarse geo extraction from trusted edge headers (never stores raw IP)
 * - Internal principal matcher (account / device / email_domain)
 * - Three Environment Leak Gates (Section 7.2)
 */

import { V2_ENVS } from './enums.ts';
import type { V2DeviceType, V2Env } from './enums.ts';

export interface ParsedClientUa {
  isBot: boolean;
  deviceType: V2DeviceType;
  os: string | null;
  browser: string | null;
}

const BOT_UA_RE =
  /\b(?:bot|crawler|spider|slurp|bingpreview|mediapartners-google|googlebot|baiduspider|yandexbot|duckduckbot|facebookexternalhit|twitterbot|discordbot|telegrambot|slackbot|whatsapp|linkedinbot|applebot|semrushbot|ahrefsbot|mj12bot|dotbot|petalbot|bytespider|gptbot|claudebot|headlesschrome|phantomjs|puppeteer|playwright|selenium|webdriver|curl|wget|python-requests|httpclient|go-http-client|node-fetch|undici|axios|postmanruntime)\b/i;

export function parseClientUserAgent(ua: string | null | undefined): ParsedClientUa {
  if (!ua || !ua.trim()) {
    return { isBot: false, deviceType: 'unknown', os: null, browser: null };
  }
  const s = ua.trim();
  const isBot = BOT_UA_RE.test(s);

  let deviceType: V2DeviceType = 'desktop';
  if (/ipad|tablet|playbook|silk|(?:android(?!.*mobi))/i.test(s)) {
    deviceType = 'tablet';
  } else if (/iphone|ipod|android.*mobi|windows phone|blackberry|iemobile|opera mini|mobile/i.test(s)) {
    deviceType = 'mobile';
  } else if (!/mozilla|webkit|gecko|chrome|safari|firefox|edg|opera|macintosh|windows|linux|x11|cros/i.test(s)) {
    deviceType = 'unknown';
  }

  let os: string | null = null;
  if (/iphone|ipad|ipod|cpu (?:iphone )?os /i.test(s)) {
    os = 'ios';
  } else if (/android/i.test(s)) {
    os = 'android';
  } else if (/windows nt|win64|wow64/i.test(s)) {
    os = 'windows';
  } else if (/mac os x|macintosh/i.test(s)) {
    os = 'macos';
  } else if (/cros\b/i.test(s)) {
    os = 'chromeos';
  } else if (/linux|x11/i.test(s)) {
    os = 'linux';
  }

  let browser: string | null = null;
  if (/edg(?:a|ios)?\//i.test(s)) {
    browser = 'edge';
  } else if (/opr\/|opera/i.test(s)) {
    browser = 'opera';
  } else if (/firefox\/|fxios\//i.test(s)) {
    browser = 'firefox';
  } else if (/chrome\/|crios\//i.test(s)) {
    browser = 'chrome';
  } else if (/safari\//i.test(s) && !/chrome|chromium|crios/i.test(s)) {
    browser = 'safari';
  }

  return { isBot, deviceType, os, browser };
}

export interface CoarseGeo {
  country: string | null;
  region: string | null;
}

export function extractCoarseGeoFromHeaders(
  headers: Record<string, string | string[] | undefined>,
): CoarseGeo {
  const read = (name: string): string | undefined => {
    const val = headers[name] ?? headers[name.toLowerCase()];
    if (Array.isArray(val)) return val[0]?.trim();
    return typeof val === 'string' ? val.trim() : undefined;
  };

  const rawCountry =
    read('cf-ipcountry') ??
    read('x-vercel-ip-country') ??
    read('cloudfront-viewer-country') ??
    read('x-geo-country') ??
    read('x-country-code');
  const country =
    rawCountry && /^[A-Za-z]{2}$/.test(rawCountry) && rawCountry.toUpperCase() !== 'XX' && rawCountry.toUpperCase() !== 'T1'
      ? rawCountry.toUpperCase()
      : null;

  const rawRegion =
    read('cf-region-code') ??
    read('x-vercel-ip-country-region') ??
    read('cloudfront-viewer-country-region') ??
    read('x-geo-region') ??
    read('x-region-code');
  const region =
    rawRegion && /^[A-Za-z0-9._-]{1,64}$/.test(rawRegion)
      ? rawRegion.toUpperCase()
      : null;

  return { country, region };
}

export interface InternalPrincipalEntry {
  principalType: 'account' | 'device' | 'email_domain';
  principalId: string;
}

export class InternalPrincipalsMatcher {
  private readonly accounts = new Set<string>();
  private readonly devices = new Set<string>();
  private readonly emailDomains = new Set<string>();

  constructor(entries: readonly InternalPrincipalEntry[] = []) {
    this.replaceAll(entries);
  }

  replaceAll(entries: readonly InternalPrincipalEntry[]): void {
    this.accounts.clear();
    this.devices.clear();
    this.emailDomains.clear();
    for (const entry of entries) {
      const id = entry.principalId.trim();
      if (!id) continue;
      if (entry.principalType === 'account') {
        this.accounts.add(id);
      } else if (entry.principalType === 'device') {
        this.devices.add(id.toLowerCase());
      } else if (entry.principalType === 'email_domain') {
        this.emailDomains.add(id.toLowerCase().replace(/^@/, ''));
      }
    }
  }

  addSeedFromEnv(env: Record<string, string | undefined>): void {
    const parseList = (raw: string | undefined): string[] =>
      (raw ?? '')
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean);

    for (const acc of parseList(env.APP_TRACKING_INTERNAL_ACCOUNTS)) {
      this.accounts.add(acc);
    }
    for (const dev of parseList(env.APP_TRACKING_INTERNAL_DEVICES)) {
      this.devices.add(dev.toLowerCase());
    }
    for (const domain of parseList(env.APP_TRACKING_INTERNAL_EMAIL_DOMAINS)) {
      this.emailDomains.add(domain.toLowerCase().replace(/^@/, ''));
    }
  }

  isInternal(input: {
    accountId?: string | null;
    deviceId?: string | null;
    email?: string | null;
  }): boolean {
    if (input.accountId && this.accounts.has(input.accountId.trim())) {
      return true;
    }
    if (input.deviceId && this.devices.has(input.deviceId.trim().toLowerCase())) {
      return true;
    }
    if (input.email) {
      const atIdx = input.email.lastIndexOf('@');
      if (atIdx >= 0) {
        const domain = input.email.slice(atIdx + 1).trim().toLowerCase();
        if (domain && this.emailDomains.has(domain)) {
          return true;
        }
      }
    }
    return false;
  }

  listEntries(): InternalPrincipalEntry[] {
    const out: InternalPrincipalEntry[] = [];
    for (const accountId of [...this.accounts].sort()) {
      out.push({ principalType: 'account', principalId: accountId });
    }
    for (const deviceId of [...this.devices].sort()) {
      out.push({ principalType: 'device', principalId: deviceId });
    }
    for (const domain of [...this.emailDomains].sort()) {
      out.push({ principalType: 'email_domain', principalId: domain });
    }
    return out;
  }
}

export const DEFAULT_PROD_HOST_ALLOWLIST: readonly string[] = [
  'open-design.ai',
  'www.open-design.ai',
  'app.open-design.ai',
  'apps.open-design.ai',
  'cloud.open-design.ai',
  'console.open-design.ai',
  'api.open-design.ai',
  'amr-api.open-design.ai',
  'go.open-design.ai',
  'share.open-design.ai',
  'open-design.app',
  'www.open-design.app',
  'share.open-design.app',
];

export interface EnvGateResolution {
  enabled: boolean;
  env: V2Env;
  unregisteredEnv?: string;
  startupError?: string;
}

export interface ResolveEnvGateInput {
  rawTrackingEnv?: string | null;
  nodeEnv?: string | null;
  hasAnySinkConfigured: boolean;
  activeApiKey?: string | null;
  prodApiKey?: string | null;
  nonProdApiKey?: string | null;
  onUnregisteredEnv?: (rawEnv: string) => void;
}

/**
 * Gate 1 & Gate 2 startup resolution:
 * - Strict 3-state env: production | test | development (never silently coerces unknown to production)
 * - In production container (NODE_ENV=production) with tracking configured: missing/unknown APP_TRACKING_ENV fails fast
 * - In local/non-production without APP_TRACKING_ENV: defaults OFF (never falls back to production)
 * - Enforces key isolation if both prod and non-prod keys are passed
 */
export function resolveTrackingEnvironmentGate(input: ResolveEnvGateInput): EnvGateResolution {
  const raw = input.rawTrackingEnv?.trim();
  const isProdContainer = input.nodeEnv?.trim().toLowerCase() === 'production';

  if (raw) {
    const normalized = raw.toLowerCase();
    if (!(V2_ENVS as readonly string[]).includes(normalized)) {
      input.onUnregisteredEnv?.(raw);
      return {
        enabled: false,
        env: 'development',
        unregisteredEnv: raw,
        startupError: `Unregistered APP_TRACKING_ENV "${raw}". Allowed values: ${V2_ENVS.join(', ')}.`,
      };
    }
    const env = normalized as V2Env;
    const prodKey = input.prodApiKey?.trim();
    const nonProdKey = input.nonProdApiKey?.trim();
    const activeKey = input.activeApiKey?.trim();
    if (prodKey && nonProdKey && prodKey === nonProdKey) {
      return {
        enabled: false,
        env,
        startupError: 'Tracking key isolation violation: production and non-production API keys must be distinct.',
      };
    }
    if (activeKey && env === 'production' && nonProdKey && activeKey === nonProdKey) {
      return {
        enabled: false,
        env,
        startupError: 'Tracking key isolation violation: production environment cannot use the non-production API key.',
      };
    }
    if (activeKey && env !== 'production' && prodKey && activeKey === prodKey) {
      return {
        enabled: false,
        env,
        startupError: `Tracking key isolation violation: ${env} environment cannot use the production API key.`,
      };
    }
    return {
      enabled: input.hasAnySinkConfigured,
      env,
    };
  }

  // APP_TRACKING_ENV is unset
  if (isProdContainer && input.hasAnySinkConfigured) {
    return {
      enabled: false,
      env: 'development',
      startupError: 'Missing APP_TRACKING_ENV in production container while tracking sinks are configured.',
    };
  }

  // Local development default-off (never fall back to production!)
  return {
    enabled: false,
    env: 'development',
  };
}

export interface UnknownHostSummary {
  windowStartedAt: string;
  flushedAt: string;
  hosts: Record<string, number>;
}

/**
 * Gate 2 & Gate 3 runtime host checker for client events in production:
 * verifies Origin/Host against the production hostname allowlist and tracks
 * unknown hosts for daily summary reporting.
 */
export class ProdHostAllowlistGate {
  private readonly allowedHosts: Set<string>;
  private readonly unknownHostCounts = new Map<string, number>();
  private windowStartedAt: string;

  constructor(hosts: readonly string[] = DEFAULT_PROD_HOST_ALLOWLIST) {
    this.allowedHosts = new Set(
      hosts
        .map((h) => h.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0]?.split(':')[0] ?? '')
        .filter(Boolean),
    );
    this.windowStartedAt = new Date().toISOString();
  }

  static parseHost(raw: string | null | undefined): string | null {
    if (!raw) return null;
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed) return null;
    try {
      const candidate = trimmed.includes('://') ? new URL(trimmed).hostname : trimmed.split('/')[0]?.split(':')[0] ?? '';
      return candidate ? candidate.toLowerCase() : null;
    } catch {
      return null;
    }
  }

  checkClientHost(env: V2Env, rawOriginOrHost: string | null | undefined): {
    allowed: boolean;
    hostname: string | null;
  } {
    const hostname = ProdHostAllowlistGate.parseHost(rawOriginOrHost);
    if (env !== 'production') {
      return { allowed: true, hostname };
    }
    if (!hostname) {
      this.recordUnknownHost('(missing)');
      return { allowed: false, hostname: null };
    }
    if (this.allowedHosts.has(hostname)) {
      return { allowed: true, hostname };
    }
    // Also permit exact subdomain match for root domains in allowlist (e.g., *.open-design.ai)
    for (const allowed of this.allowedHosts) {
      if (allowed.startsWith('*.') && hostname.endsWith(allowed.slice(1))) {
        return { allowed: true, hostname };
      }
    }
    this.recordUnknownHost(hostname);
    return { allowed: false, hostname };
  }

  private recordUnknownHost(host: string): void {
    this.unknownHostCounts.set(host, (this.unknownHostCounts.get(host) ?? 0) + 1);
  }

  getUnknownHostSnapshot(): Record<string, number> {
    return Object.fromEntries(this.unknownHostCounts.entries());
  }

  flushDailySummary(now = new Date()): UnknownHostSummary {
    const summary: UnknownHostSummary = {
      windowStartedAt: this.windowStartedAt,
      flushedAt: now.toISOString(),
      hosts: Object.fromEntries(this.unknownHostCounts.entries()),
    };
    this.unknownHostCounts.clear();
    this.windowStartedAt = now.toISOString();
    return summary;
  }
}
