import type { Envelope } from '@sentry/core';

type Position = 'ordinary' | 'request' | 'headers' | 'stacktrace' | 'frames' | 'navigation' | 'http';
type Policy = 'text' | 'path' | 'source' | 'verbatim' | 'omit';

// Field names have different meanings in SDK records and application metadata.
function fieldPolicy(position: Position, key: string): Policy {
  if (/^(?:url\.(?:query|fragment)|http\.query)$/i.test(key)) return 'omit';
  if (/^(?:url|url\.(?:full|original|path)|http\.(?:url|target))$/i.test(key)) return 'path';
  if ((position === 'request' || position === 'http') && /^(?:query_string|queryString)$/i.test(key)) return 'omit';
  if (position === 'navigation' && (key === 'from' || key === 'to')) return 'path';
  if (position === 'headers' && /^(?:location|referer|referrer)$/i.test(key)) return 'path';
  if (position === 'frames' && (key === 'filename' || key === 'abs_path')) return 'source';
  return key === 'filename' ? 'verbatim' : 'text';
}

function childPosition(parent: Position, key: string, category: unknown): Position {
  if (key === 'request' || key === 'headers' || key === 'stacktrace') return key;
  if (parent === 'stacktrace' && key === 'frames') return 'frames';
  if (key === 'data') {
    if (category === 'navigation') return 'navigation';
    if (category === 'fetch' || category === 'xhr' || category === 'http') return 'http';
  }
  return 'ordinary';
}

function requestPath(url: string): string {
  return url.split(/[?#]/, 1)[0].replace(/^(?:https?:)?\/\/[^/]+/i, '') || '/';
}

function cleanText(text: string, policy: Policy): string {
  if (policy === 'verbatim') return text;
  if (policy === 'source') return text.split(/[?#]/, 1)[0];
  if (policy === 'path') return requestPath(text);
  if (!text.includes('?') && !text.includes('#')) return text;
  // Apostrophes are valid inside a URL, including after the query delimiter.
  return text.replace(/https?:\/\/[^\s"<>]+|(?<![\w./])\/[^\s"<>]*/gi,
    token => /[?#]/.test(token) ? requestPath(token) : token);
}

function cleanRequestUrls<T>(value: T): T {
  function clean(input: unknown, position: Position, policy: Policy, depth: number): unknown {
    if (typeof input === 'string') return cleanText(input, policy);
    if (typeof input === 'function') return undefined;
    if (!input || typeof input !== 'object') return input;
    if (depth > 24) return undefined;
    if (input instanceof URL) return input.pathname;
    if (Array.isArray(input)) return input.map(item => clean(item, position, policy, depth + 1));
    if (input instanceof Date) return Date.prototype.toISOString.call(input);
    // Snapshot enumerable fields so later serialization cannot restore raw URLs
    // through a custom prototype or toJSON method.
    const entries = Object.entries(input);
    const category = entries.find(([key]) => key === 'category')?.[1];
    return Object.fromEntries(entries.flatMap(([key, child]) => {
      // Serialized span attributes wrap their raw value in a typed record.
      const next = key === 'value' && policy === 'path' ? policy : fieldPolicy(position, key);
      if (next === 'omit') return [];
      return [[key, clean(child, childPosition(position, key, category), next, depth + 1)]];
    }));
  }
  return clean(value, 'ordinary', 'text', 0) as T;
}

// Include SDK callbacks and property access in the same failure boundary.
// Never report the original error through the pipeline currently being cleaned.
export function tryCleanRequestUrls<T>(read: () => T) {
  try {
    return { ok: true, value: cleanRequestUrls(read()) } as const;
  } catch {
    return { ok: false } as const;
  }
}

// Sentry 11 falls back to the original span on a null callback result. Preserve
// the prior filter through its object copies until the final envelope is built.
export const excludedSpan = Symbol('excludedSpan');

function cleanBatch(items: unknown[]): unknown[] {
  const kept: unknown[] = [];
  for (let i = 0; i < items.length; i++) {
    const result = tryCleanRequestUrls(() => {
      const item = items[i];
      return item && typeof item === 'object' && !(excludedSpan in item) ? item : null;
    });
    if (result.ok && result.value) kept.push(result.value);
  }
  return kept;
}

export function cleanBrowserEnvelope(envelope: Envelope): void {
  try {
    envelope[0] = cleanRequestUrls(envelope[0]);
    const items = envelope[1];
    for (let i = items.length - 1; i >= 0; i--) {
      try {
        const [header, payload] = items[i];
        if (header.type === 'attachment') continue;
        const cleanedHeader = cleanRequestUrls(header);
        if ((header.type === 'span' || 'item_count' in cleanedHeader) && typeof payload === 'object' && 'items' in payload) {
          const { items: batch, ...metadata } = payload;
          const records = cleanBatch(batch);
          if (!records.length) {
            items.splice(i, 1);
            continue;
          }
          items[i] = [
            { ...cleanedHeader, item_count: records.length },
            { ...cleanRequestUrls(metadata), items: records },
          ] as typeof items[number];
        } else {
          items[i] = [cleanedHeader, cleanRequestUrls(payload)] as typeof items[number];
        }
      } catch {
        items.splice(i, 1);
      }
    }
  } catch {
    // The SDK skips empty envelopes. Never hand an unsanitized header to transport.
    envelope[0] = {};
    envelope[1] = [];
  }
}
