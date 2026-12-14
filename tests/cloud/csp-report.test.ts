import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cspReportRoutes } from '../../src/routes/csp-report.ts';
import { WindowedRateLimiter } from '../../src/infra/request-rate-limit.ts';
import { createLogger } from '../../src/infra/logger.ts';

const APP_ORIGIN = 'https://app.example.test';

function fixture() {
  const entries: Record<string, unknown>[] = [];
  const router = cspReportRoutes({
    logger: createLogger({ sink: (_, line) => entries.push(JSON.parse(line)) }),
    limiter: new WindowedRateLimiter(),
    trustProxyHops: 0,
    appOrigin: APP_ORIGIN,
  });
  const report = (body: unknown, contentType = 'application/csp-report', origin = APP_ORIGIN) =>
    router.request('/', { method: 'POST', body: JSON.stringify(body), headers: {
      'content-type': contentType, origin,
    } });
  return { entries, report };
}

describe('Studio CSP reports', () => {
  it('accepts both browser report formats without retaining URLs, samples or user information', async () => {
    const { entries, report } = fixture();
    assert.equal((await report({ 'csp-report': {
      'document-uri': 'https://app.example.test/private-document',
      'effective-directive': 'script-src-elem',
      'blocked-uri': 'https://assets.example.test/private-file?private-query#private-fragment',
      'script-sample': 'private-sample',
      'source-file': 'private-source',
    } })).status, 204);
    assert.equal((await report([{ type: 'csp-violation', url: 'private-document', body: {
      effectiveDirective: 'style-src-attr', blockedURL: 'inline', sample: 'private-sample',
    } }, { type: 'csp-violation', body: {
      effectiveDirective: 'img-src', blockedURL: 'data:text/plain,private-data',
    } }], 'application/reports+json')).status, 204);
    assert.deepEqual(entries.map(({ directive, resourceOrigin }) => ({ directive, resourceOrigin })), [
      { directive: 'script-src-elem', resourceOrigin: 'https://assets.example.test' },
      { directive: 'style-src-attr', resourceOrigin: 'inline' },
      { directive: 'img-src', resourceOrigin: 'data' },
    ]);
    assert.doesNotMatch(JSON.stringify(entries), /private-/);
  });

  it('rejects cross-origin, excessive and unsupported submissions, and rate limits entries not batches', async () => {
    const { entries, report } = fixture();
    const entry = { type: 'csp-violation', body: { effectiveDirective: 'script-src', blockedURL: 'inline' } };
    assert.equal((await report([entry], 'application/reports+json', 'https://other.example.test')).status, 403);
    assert.equal((await report(entry, 'application/json')).status, 415);
    assert.equal((await report(Array(21).fill(entry), 'application/reports+json')).status, 400);
    assert.equal((await report({ 'csp-report': { huge: 'x'.repeat(40_000) } })).status, 413);
    for (let i = 0; i < 3; i++) assert.equal((await report(Array(20).fill(entry), 'application/reports+json')).status, 204);
    assert.equal((await report([entry], 'application/reports+json')).status, 429);
    assert.equal(entries.length, 60);
  });
});
