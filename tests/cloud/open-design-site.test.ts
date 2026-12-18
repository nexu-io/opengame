import test from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../../src/infra/config.ts';
import { buildOpenDesignSiteUrl, normalizeOpenDesignSiteOrigin, openDesignSiteOriginMeta } from '../../shared/open-design-site.ts';

const env = { DATABASE_URL: 'postgres://localhost/test', REDIS_URL: 'redis://localhost', AUTH_MODE: 'dev', MODEL_GATEWAY_MODE: 'mock' };
const metaOrigin = (html: string) => html.match(/^<meta name="opendesign-site-origin" content="([^"]+)">$/)?.[1];

test('the cloud HTML declares the production website by default', () => {
  assert.equal(metaOrigin(openDesignSiteOriginMeta(parseConfig(env))), 'https://open-design.ai');
});

test('each environment links to the website of its own console unless APP_SITE_ORIGIN names one', () => {
  const testEnv = { ...env, OPENDESIGN_CONSOLE_URL: 'https://site.test.example/cloud' };
  assert.equal(metaOrigin(openDesignSiteOriginMeta(parseConfig(testEnv))), 'https://site.test.example');
  const explicit = parseConfig({ ...testEnv, APP_SITE_ORIGIN: 'https://site.example.test/ignored/path?x=1' });
  assert.equal(metaOrigin(openDesignSiteOriginMeta(explicit)), 'https://site.example.test');
  assert.throws(() => parseConfig({ ...env, APP_SITE_ORIGIN: 'not a url' }), /APP_SITE_ORIGIN/);
});

test('website origins accept only bare http(s) origins', () => {
  assert.equal(normalizeOpenDesignSiteOrigin('https://site.test.example/'), 'https://site.test.example');
  for (const unsafe of [undefined, null, '', 'javascript:alert(1)', 'ftp://open-design.ai', 'https://user:pass@open-design.ai', '"><script>']) {
    assert.equal(normalizeOpenDesignSiteOrigin(unsafe), 'https://open-design.ai', String(unsafe));
  }
});

test('website links use the website language prefix for every Studio locale', () => {
  const expected: Record<string, string> = {
    en: '', 'zh-CN': '/zh', ja: '/ja', ko: '/ko', de: '/de', fr: '/fr', ru: '/ru', es: '/es', 'pt-BR': '/pt-br', it: '/it', tr: '/tr',
  };
  for (const [locale, prefix] of Object.entries(expected)) {
    assert.equal(buildOpenDesignSiteUrl('https://open-design.ai', locale, '/'), `https://open-design.ai${prefix}/`);
    assert.equal(buildOpenDesignSiteUrl('https://open-design.ai', locale, '/download/'), `https://open-design.ai${prefix}/download/`);
  }
  assert.equal(buildOpenDesignSiteUrl('https://open-design.ai', 'xx', '/download/'), 'https://open-design.ai/download/');
});
