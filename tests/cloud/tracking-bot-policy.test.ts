import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { it } from 'node:test';
import { apiUrl } from '../../shared/api-paths.ts';
import { sanitizeSentryEvent } from '../../packages/observability/sanitize.ts';
import { createCloudTracking } from '../../src/cloud-tracking.ts';
import { createApiApp, type CreateApiAppDeps } from '../../src/entrypoints/api.ts';
import { parseConfig } from '../../src/infra/config.ts';
import { InMemoryAuthCache, InMemoryAuthStore } from '../../src/auth/index.ts';
import { MockModelGateway } from '../../src/services/mock-model-adapter.ts';
import { createTrackingBotPolicy } from '../../src/tracking-bot-policy.ts';
import { parseClientUserAgent } from '../../tracking/v2/ingest-helpers.ts';
import { createPosthogSink } from './one-tap-tracking-fixtures.ts';

const origin = 'https://apps.open-design.ai';
const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const edge = chrome + ' Edg/143.0.0.0';
const edgeKey = randomBytes(32).toString('hex');
const ipKey = randomBytes(32).toString('hex');
const config = {
  APP_PUBLIC_ORIGIN: origin,
  APP_TRACKING_BOT_SAMPLE_BPS: '10',
  APP_TRACKING_BOT_SCORE_THRESHOLD: '20',
  APP_TRACKING_BOT_EDGE_SECRET: edgeKey,
  APP_TRACKING_BOT_IP_SECRET: ipKey,
};
const ip = '2001:db8::f';
const ray = '0123456789abcdef-SJC';
const body = '{"events":[]}';
const readBody = async () => body;
const allow = { consume: async () => ({ allowed: true }) };

function signed(overrides: Record<string, string> = {}, payload = body, withScore = true) {
  const headers = new Headers({
    'user-agent': edge, referer: origin + '/settings/mcp/?token=private#fragment',
    'cf-ipcountry': 'US', 'cf-ray': ray, 'cf-connecting-ip': ip,
    'x-od-edge-time': String(Math.floor(Date.now() / 1000)), 'x-od-bot-score': '20',
    ...overrides,
  });
  if (!withScore) headers.delete('x-od-bot-score');
  const message = JSON.stringify([
    'v1', 'POST', apiUrl('tracking'), ...[
      'x-od-edge-time', 'x-od-bot-score', 'cf-ipcountry', 'cf-ray', 'cf-connecting-ip', 'user-agent', 'referer',
    ].map(name => headers.get(name)), payload,
  ]);
  headers.set('x-od-edge-signature', createHmac('sha256', Buffer.from(edgeKey, 'hex')).update(message).digest('hex'));
  return headers;
}

it('keeps stock Chrome and Edge human and reports only the first literal UA match', () => {
  for (const ua of [chrome, edge, edge + ' robotics/1.0', chrome + ' MyWebDriverX']) {
    const result = parseClientUserAgent(ua);
    assert.equal(result.isBot, false);
    assert.equal(result.botMatch, null);
  }
  for (const [ua, match] of [
    [chrome.replace('Chrome', 'HeadlessChrome'), 'headlesschrome'],
    ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'googlebot'],
    [edge + ' WebDriver/1.0 bot', 'webdriver'], [chrome + ' WhatsApp/2', 'whatsapp'],
    ['curl/8.1.0', 'curl'], ['Playwright/1.4', 'playwright'],
  ]) {
    assert.equal(parseClientUserAgent(ua).botMatch, match);
    assert.equal(parseClientUserAgent(ua).isBot, true);
  }
});

it('requires an enabled threshold and a fresh signature bound to the headers and exact body', async () => {
  const inspect = createTrackingBotPolicy(config);
  assert.equal((await inspect(signed(), readBody))?.edgeBot, true);
  const forged = signed();
  forged.set('cf-ipcountry', 'GB');
  const unsigned = signed();
  unsigned.delete('x-od-edge-signature');
  for (const headers of [
    forged, unsigned, signed({}, body + ' '), signed({ 'x-od-edge-time': '1000000000' }),
    ...['', '0', '21', '100', '09', '1.5', '1e0', '5, 2', '-1'].map(score => signed({ 'x-od-bot-score': score })),
  ]) assert.equal((await inspect(headers, readBody))?.edgeBot, false);
  for (const change of [
    { APP_TRACKING_BOT_SCORE_THRESHOLD: undefined }, { APP_TRACKING_BOT_SCORE_THRESHOLD: '100' },
    { APP_TRACKING_BOT_EDGE_SECRET: undefined }, { APP_TRACKING_BOT_EDGE_SECRET: 'short' },
    { APP_TRACKING_BOT_EDGE_SECRET: ipKey },
  ]) assert.ok(!(await createTrackingBotPolicy({ ...config, ...change })(signed(), readBody))?.edgeBot);
  assert.ok(!(await inspect(signed(), async () => { throw new Error('private'); }))?.edgeBot);
});

it('uses one shared budget, a separate IP key and a context-free log with only approved fields', async () => {
  const lines: string[] = [];
  let consumed = 0;
  const inspect = createTrackingBotPolicy(config, {
    async consume(...args) {
      assert.deepEqual(args, ['tracking:bot-diagnostics', 10, 60_000]);
      return { allowed: ++consumed === 1 };
    },
  }, { draw: () => 9, sink: (_, line) => lines.push(line) });
  const headers = signed({ cookie: 'private', authorization: 'Bearer private', 'x-request-id': 'private' });
  await (await inspect(headers, readBody))?.sample?.(null, null);
  assert.equal(consumed, 0);
  assert.equal(lines.length, 0);
  for (let i = 0; i < 2; ++i) await (await inspect(headers, readBody))?.sample?.('/settings/mcp', null);
  assert.equal(consumed, 2);
  assert.equal(lines.length, 1);
  const record = JSON.parse(lines[0]);
  assert.deepEqual(record, {
    ts: record.ts, level: 'info', msg: 'tracking_bot_diagnostic', entry: '/settings/mcp',
    is_bot: true, edge_bot: true, ua_match: null, user_agent: edge, cf_ipcountry: 'US', cf_ray: ray,
    referer: origin + '/settings/mcp',
    ip_hmac: createHmac('sha256', Buffer.from(ipKey, 'hex')).update(ip).digest('hex').slice(0, 24),
  });
  const event = sanitizeSentryEvent({ request: {
    url: origin + apiUrl('tracking') + '?id=private', query_string: 'id=private',
    headers: Object.fromEntries(headers), data: 'private', env: { REMOTE_ADDR: ip },
  } });
  assert.deepEqual(event.request, { url: apiUrl('tracking') });
});

it('can verify metadata without a score and never classifies by OS, browser or country', async () => {
  const lines: string[] = [];
  const inspect = createTrackingBotPolicy(config, allow, { draw: () => 0, sink: (_, line) => lines.push(line) });
  const firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:144.0) Gecko/20100101 Firefox/144.0';
  const headers = signed({ 'user-agent': firefox, 'cf-ipcountry': 'DE' }, body, false);
  const signals = await inspect(headers, readBody);
  assert.equal(signals?.edgeBot, false);
  await signals?.sample?.('/settings', parseClientUserAgent(firefox).botMatch);
  const record = JSON.parse(lines[0]);
  assert.equal(record.user_agent, firefox);
  assert.equal(record.is_bot, false);
  assert.equal(record.cf_ipcountry, 'DE');
  assert.equal(record.cf_ray, ray);
  assert.match(record.ip_hmac, /^[a-f0-9]{24}$/);
});

it('drops unknown UA shapes, private paths and forged or malformed edge metadata', async () => {
  for (const [ua, referer] of [
    [edge + ' private', origin + '/alice@example.test'],
    ['curl/8.1.0\tBearer private', origin + '/settings/mcp/private'],
    ['Googlebot/2.1 ' + ip, origin + '/t/0123456789abcdef'],
    ['cookie=private', 'https://user:private@apps.open-design.ai/account'],
    [chrome + 'x'.repeat(300), 'https://private.example.test/account'],
    ['custom-private', origin + '/account/%70rivate'],
  ]) {
    const lines: string[] = [];
    const inspect = createTrackingBotPolicy(config, allow, { draw: () => 0, sink: (_, line) => lines.push(line) });
    const headers = signed({
      'user-agent': ua, referer, 'cf-ipcountry': 'XX', 'cf-ray': 'private', 'cf-connecting-ip': '127.0.0.1, 127.0.0.2',
    });
    await (await inspect(headers, readBody))?.sample?.('/account', null);
    const record = JSON.parse(lines[0]);
    assert.equal(record.user_agent, null);
    assert.equal(record.cf_ipcountry, null);
    assert.equal(record.cf_ray, null);
    assert.ok(!('ip_hmac' in record));
    assert.ok(record.referer === null || record.referer === origin);
    assert.ok(!lines[0].includes('private'));
  }
  for (const change of [
    { APP_TRACKING_BOT_IP_SECRET: undefined }, { APP_TRACKING_BOT_IP_SECRET: edgeKey },
    { APP_TRACKING_BOT_IP_SECRET: 'weak' }, { APP_TRACKING_BOT_EDGE_SECRET: undefined },
  ]) {
    const lines: string[] = [];
    const inspect = createTrackingBotPolicy({ ...config, ...change }, allow, { draw: () => 0, sink: (_, line) => lines.push(line) });
    const headers = signed();
    await (await inspect(headers, readBody))?.sample?.('/account', null);
    assert.ok(!('ip_hmac' in JSON.parse(lines[0])));
    headers.set('x-od-edge-signature', 'bad');
    await (await inspect(headers, readBody))?.sample?.('/account', null);
    assert.equal(JSON.parse(lines[1]).cf_ray, null);
    assert.equal(JSON.parse(lines[1]).cf_ipcountry, null);
    assert.ok(!('ip_hmac' in JSON.parse(lines[1])));
  }
});

it('fails closed on invalid sampling, unavailable budget or a failed sink', async () => {
  const lines: string[] = [];
  const sink = (_: string, line: string) => { lines.push(line); };
  for (const rate of [undefined, '0', '101', '-1', '1e2']) {
    const inspect = createTrackingBotPolicy({ ...config, APP_TRACKING_BOT_SAMPLE_BPS: rate }, allow, { draw: () => 0, sink });
    assert.equal((await inspect(signed(), readBody))?.sample, undefined);
  }
  assert.equal((await createTrackingBotPolicy(config, allow, { draw: () => 10 })(signed(), readBody))?.sample, undefined);
  const fail = () => { throw new Error('private'); };
  for (const limiter of [undefined, { consume: fail }, allow]) {
    const inspect = createTrackingBotPolicy(config, limiter, { draw: () => 0, sink: limiter === allow ? fail : sink });
    await (await inspect(signed(), readBody))?.sample?.('/settings', null);
  }
  assert.deepEqual(lines, []);
});

it('counts a signed-in Edge visit to Explore with a verified low score as a bot without sampling it', async () => {
  const capture = createPosthogSink();
  const lines: string[] = [];
  const inspect = createTrackingBotPolicy(config, allow, { draw: () => 0, sink: (_, line) => lines.push(line) });
  const tracking = createCloudTracking('1.0.0', {
    APP_TRACKING_ENABLED: '1', APP_POSTHOG_TOKEN: 'phc_test', APP_TRACKING_ENV: 'test',
    APP_TRACKING_TEST_RUN_ID: randomUUID(),
  }, { posthogFetch: capture.posthogFetch });
  try {
    const accountId = randomUUID();
    const events = [{ event_id: randomUUID(), device_id: randomUUID(), visit_id: randomUUID(),
      event_name: 'page_viewed', properties: { page: 'explore' } }];
    const payload = JSON.stringify(events);
    const headers = signed({ 'user-agent': edge, referer: origin + '/explore', 'x-od-bot-score': '1' }, payload);
    const signals = await inspect(headers, async () => payload);
    assert.ok(signals?.edgeBot && signals.sample);
    let attempts = 0;
    const sample = signals.sample;
    const accepted = tracking.acceptBrowserBatch(events, {
      accountId, userAgent: edge, origin,
      botSignals: { ...signals, sample: (...args) => { attempts++; return sample(...args); } },
    });
    assert.equal(accepted, 1);
    await tracking.flush();
    assert.equal(capture.events.length, 1);
    assert.equal(capture.events[0].properties.account_id, accountId);
    assert.equal(capture.events[0].properties.is_bot, true);
    assert.equal(attempts, 0);
    assert.deepEqual(lines, []);
  } finally {
    await tracking.shutdown();
  }
});

it('samples only accepted batches, keeps UA fallback and isolates diagnostics from analytics', async () => {
  const lines: string[] = [];
  const sent: string[] = [];
  const traces: string[] = [];
  const inspect = createTrackingBotPolicy(config, allow, { draw: () => 0, sink: (_, line) => lines.push(line) });
  const tracking = createCloudTracking('1.0.0', {
    APP_TRACKING_ENABLED: '1', APP_POSTHOG_TOKEN: 'phc_test', APP_TRACKING_ENV: 'test',
    APP_TRACKING_TEST_RUN_ID: randomUUID(),
    APP_TRACERT_SPM_A: 'a1234', APP_TRACERT_ENDPOINT: 'https://tracert.example.test/collect',
  }, {
    getRequestContext: () => ({ sessionId: 'private', anonymousId: 'private' }),
    tracertFetch: async (_, init) => {
      traces.push(String(init?.body));
      return Response.json({ status: 1 });
    },
    posthogFetch: async (_, init) => {
      sent.push(String(init?.body));
      return Response.json({ status: 1 });
    },
  });
  const page = (page: string, scene?: string) => ({
    event_id: randomUUID(), device_id: randomUUID(), visit_id: randomUUID(),
    event_name: 'page_viewed', properties: { page, scene },
  });
  const submit = async (events: unknown[], userAgent: string, score: string, doNotTrack = false) => {
    const payload = JSON.stringify(events);
    const headers = signed({ 'user-agent': userAgent, 'x-od-bot-score': score }, payload);
    return tracking.acceptBrowserBatch(events, {
      userAgent, origin, doNotTrack, email: 'private@example.test',
      botSignals: await inspect(headers, async () => payload),
    });
  };
  try {
    const first = page('settings', 'mcp');
    assert.equal(await submit([first, page('account')], edge, '99'), 2);
    assert.equal(await submit([first], edge, '99'), 0);
    assert.equal(await submit([page('settings')], edge, '99', true), 0);
    assert.equal(await submit([page('settings/private')], edge, '20'), 0);
    assert.equal(await submit([page('explore')], edge, '99'), 1);
    assert.equal(await submit([page('settings')], chrome, '99'), 1);
    assert.equal(await submit([page('account')], chrome, 'invalid'), 1);
    assert.equal(await submit([page('explore')], 'curl/8.1.0', '99'), 1);
    assert.equal(await submit([page('explore')], edge, '1'), 1);
    await tracking.flush();
    assert.deepEqual(lines.map(line => JSON.parse(line).entry), ['/settings/mcp', '/settings', '/account', null]);
    assert.equal(JSON.parse(lines[3]).ua_match, 'curl');
    const events = sent.flatMap(line => JSON.parse(line).batch);
    assert.deepEqual(events.map(event => event.properties.is_bot), [false, false, false, false, false, true, true]);
    assert.ok(traces.join('').includes('page_viewed'));
    for (const value of [ip, ipKey, edgeKey, 'private', 'cookie', 'token=', 'sessionId']) {
      assert.ok(!lines.join('').includes(value));
    }
    for (const value of [ip, ipKey, edgeKey, ray, 'ip_hmac', 'ua_match', 'user_agent', 'referer', 'edge_bot', chrome, 'curl/']) {
      assert.ok(!sent.join('').includes(value));
      assert.ok(!traces.join('').includes(value));
      assert.ok(!JSON.stringify(tracking.browserConfig()).includes(value));
    }
  } finally {
    await tracking.shutdown();
  }
});

it('binds the actual tracking POST body to the edge verdict and ignores client headers alone', async () => {
  const capture = createPosthogSink();
  const { app, cloudTracking } = createApiApp({
    config: parseConfig({
      ...config, NODE_ENV: 'test', WORKER_ROLE: 'api', MODEL_GATEWAY_MODE: 'mock',
      DATABASE_URL: 'postgres://127.0.0.1:5432/openmotion', REDIS_URL: 'redis://127.0.0.1:6379',
      AUTH_MODE: 'oidc', OIDC_ISSUER: 'https://auth.example.test', OIDC_CLIENT_ID: 'test',
      SESSION_SECRET: randomBytes(32).toString('hex'),
    }),
    db: {} as CreateApiAppDeps['db'], storage: {} as CreateApiAppDeps['storage'],
    queues: {} as CreateApiAppDeps['queues'], eventBus: {} as CreateApiAppDeps['eventBus'],
    authStore: new InMemoryAuthStore(), authCache: new InMemoryAuthCache(),
    gateway: new MockModelGateway(), disableWelcomeBootstrap: true,
    trackingEnv: {
      APP_TRACKING_ENABLED: '1', APP_POSTHOG_TOKEN: 'phc_test', APP_TRACKING_ENV: 'test',
      APP_TRACKING_TEST_RUN_ID: randomUUID(),
    },
    trackingOptions: { posthogFetch: capture.posthogFetch },
  });
  try {
    for (const mode of ['signed', 'modified', 'unsigned']) {
      const payload = JSON.stringify([{ event_name: 'page_viewed', device_id: randomUUID(),
        visit_id: randomUUID(), event_id: randomUUID(), properties: { page: 'account' } }]);
      const headers = signed({
        origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', 'cf-bot-score': '1',
      }, payload);
      if (mode === 'unsigned') headers.delete('x-od-edge-signature');
      const response = await app.request(apiUrl('tracking'), {
        method: 'POST', headers, body: mode === 'modified' ? payload + ' ' : payload,
      });
      assert.equal(response.status, 202);
      assert.deepEqual(await response.json(), { ok: true, accepted: true, acceptedCount: 1 });
    }
    await cloudTracking.flush();
    assert.deepEqual(capture.events.map(e => e.properties.is_bot), [true, false, false]);
    const browser = await (await app.request(apiUrl('tracking'))).text();
    for (const value of [edgeKey, ipKey, ray, ip, 'x-od-edge-signature', 'ip_hmac']) {
      assert.ok(!browser.includes(value));
      assert.ok(!JSON.stringify(capture.events).includes(value));
    }
  } finally {
    await cloudTracking.shutdown();
  }
});
