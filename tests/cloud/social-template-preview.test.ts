import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { prismCatalogUrl, prismPublicOrigin } from '../../shared/prism-publication.ts';
import { createSocialTemplatePreview } from '../../src/routes/social-template-preview.ts';

const site = new URL('https://studio-lane.test');
const request = new Request(site, { headers: { host: site.host } });

test('a managed Test link binds the direct site, internal Prism origin and reviewed edition', async () => {
  const base = 'https://files.example';
  const id = 'b'.repeat(64);
  const catalog = base + '/files/' + id;
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  const link = { site: hash(site.origin), catalog: hash(site.origin + '\n' + catalog), origin: () => base };
  const env = { APP_PRODUCT: 'opengame', APP_DEPLOYMENT_MODE: 'cloud', APP_TRACKING_ENV: 'test' } as const;
  const get = async (): Promise<never> => { throw new Error('no server-side media requests'); };
  const route = createSocialTemplatePreview(env, site, get, link);
  assert.ok(route && 'linkOnly' in route);
  const req = (revision: string, host = site.host) => new Request(site, { headers: {
    host, 'X-Gallery-Revision': revision,
  } });
  assert.deepEqual(await (await route.handle(req(id))).json(), { catalog });
  for (const bad of [request, req('a'.repeat(64)), req('../'), req(id, 'other.test')]) {
    assert.equal((await route.handle(bad)).status, 404);
  }
  assert.equal(createSocialTemplatePreview(env, new URL('https://elsewhere.test'), get, link), null);
  assert.equal(createSocialTemplatePreview({ ...env, APP_TRACKING_ENV: 'production' }, site, get, link), null);
  assert.equal(createSocialTemplatePreview(env, site, get, { ...link, origin: () => undefined }), null);
  const other = createSocialTemplatePreview(env, site, get, { ...link, origin: () => 'https://wrong.test' });
  assert.equal((await other!.handle(req(id))).status, 404);
});
const resourceId = randomUUID();
const publicationId = randomUUID();
const recipe = {
  name: 'surprise-unboxing', version: 3, cast: 'pet',
  single_take: { camera: '{duration}秒vertical', approach: 'move', reveal: 'reveal', continuity: 'one take' },
  opening: '{place}', opening_defaults: { truck: 'truck' },
  worlds: [{ title: '暮色星星派对', place: 'street', ribbon: 'stars', landing: 'thud',
    surprise: 'surprise', performance: 'wave', sound: 'native audio' }],
};
const fence = String.fromCharCode(96).repeat(3);
const skillMarkdown = ['private notes', fence + 'json', JSON.stringify(recipe), fence].join('\n');
const settings = {
  APP_PRODUCT: 'opengame', APP_DEPLOYMENT_MODE: 'cloud', APP_TRACKING_ENV: 'test',
  OPS_PREVIEW_SITE: site.origin, OPS_PREVIEW_RESOURCE: resourceId,
  OPS_PREVIEW_PUBLICATION: publicationId, OPS_PREVIEW_RECIPE: createHash('sha256').update(skillMarkdown).digest('hex'),
} as const;

test('only an explicitly configured Test origin can expose the social template', () => {
  const changes: Partial<Parameters<typeof createSocialTemplatePreview>[0]>[] = [
    { APP_PRODUCT: 'openmotion' }, { APP_DEPLOYMENT_MODE: 'local' }, { APP_TRACKING_ENV: undefined },
    { APP_TRACKING_ENV: 'production' }, { APP_TRACKING_PROD_HOSTS: site.host },
    { OPS_PREVIEW_SITE: undefined }, { OPS_PREVIEW_SITE: site.href },
    { OPS_PREVIEW_RESOURCE: '../another' }, { OPS_PREVIEW_PUBLICATION: '' }, { OPS_PREVIEW_RECIPE: 'missing' },
  ];
  for (const change of changes) assert.equal(createSocialTemplatePreview({ ...settings, ...change }, site), null);
  for (const origin of ['http://studio-lane.test', 'https://open-design.ai']) {
    assert.equal(createSocialTemplatePreview({ ...settings, OPS_PREVIEW_SITE: origin }, new URL(origin)), null);
  }
});

test('the public lane endpoint only returns the reviewed card and coalesces concurrent reads', async () => {
  let reads = 0;
  const card = {
    id: recipe.name, title: 'test', kind: 'template', studio: 'video', isVisible: true,
    preview: {
      coverImageUrl: prismPublicOrigin('prod') + '/files/' + 'a'.repeat(64),
      previewVideoUrl: prismPublicOrigin('prod') + '/files/' + 'b'.repeat(64),
    },
    agentSpec: { skillMarkdown },
  };
  const preview = createSocialTemplatePreview(settings, site, async (url, options) => {
    reads++;
    assert.equal(url, prismCatalogUrl('dev', resourceId));
    assert.equal(options?.redirect, 'error');
    assert.equal(options?.credentials, 'omit');
    return Response.json({
      resourceId, publicationId, environment: 'dev', channel: 'default',
      content: { 'zh-CN': { items: [{ id: 'another-draft' }, card] } },
    });
  });
  assert.ok(preview);
  assert.ok(preview.visible(request));
  const otherHosts: HeadersInit[] = [{ host: 'other.test' }, { host: site.host, 'x-forwarded-host': 'other.test' }];
  for (const headers of otherHosts) {
    const other = new Request(site, { headers });
    assert.equal(preview.visible(other), false);
    assert.equal((await preview.handle(other)).status, 404);
  }
  assert.equal(reads, 0);
  const responses = await Promise.all([preview.handle(request), preview.handle(request)]);
  for (const response of responses) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    const body = await response.json();
    assert.deepEqual(Object.keys(body).sort(), ['brief', 'id', 'poster', 'previewVideo', 'title']);
    assert.match(body.brief, /native audio/);
    assert.doesNotMatch(JSON.stringify(body), /private notes|another-draft/);
  }
  assert.equal(reads, 1);
});

test('publication and transport failures never disclose the payload or source', async () => {
  for (const get of [async () => Response.json({ environment: 'prod' }), async () => { throw new Error('private'); }]) {
    const preview = createSocialTemplatePreview(settings, site, get);
    assert.ok(preview);
    const response = await preview.handle(request);
    assert.equal(response.status, 503);
    assert.equal(await response.text(), 'null');
  }
});

test('a pinned gallery is read by the browser, never proxied through the cloud service', async () => {
  const file = 'https://store.example/files/' + 'b'.repeat(64);
  const options = {
    APP_PRODUCT: settings.APP_PRODUCT, APP_DEPLOYMENT_MODE: settings.APP_DEPLOYMENT_MODE,
    APP_TRACKING_ENV: settings.APP_TRACKING_ENV, OPS_PREVIEW_SITE: site.origin,
    OPS_PREVIEW_CATALOG: file,
  };
  let reads = 0;
  const preview = createSocialTemplatePreview(options, site, async () => { reads++; throw new Error(); });
  assert.ok(preview);
  const response = await preview.handle(request);
  assert.deepEqual(await response.json(), { catalog: file });
  assert.equal(reads, 0);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await preview.handle(new Request(site, { headers: {
    host: site.host, 'x-od-public-origin': 'https://other.test',
  } }))).status, 404);
  for (const value of [file + '?q=1', file + '#fragment', file.replace('https:', 'http:'), file.slice(0, -1), '']) {
    assert.equal(createSocialTemplatePreview({ ...settings, OPS_PREVIEW_CATALOG: value }, site), null);
  }
  assert.equal(createSocialTemplatePreview({ ...options, APP_TRACKING_ENV: 'production' }, site), null);
  assert.equal(createSocialTemplatePreview({ ...options, APP_TRACKING_PROD_HOSTS: site.host }, site), null);
});
