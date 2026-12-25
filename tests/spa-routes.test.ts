import { MODEL_HUB_LOCALES, injectLocalizedModelHubSeo, localizedModelHubRedirect } from '../shared/localized-model-hub.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RESERVED_BACKEND_PREFIXES,
  SPA_ROUTE_PREFIXES,
  editorProjectIdFromPath,
  gameBookmarkRedirect,
  isEditorSpaPath,
  isNotFoundSpaPath,
  isReservedBackendPath,
  isSpaRoutePath,
  isStandaloneSpaPath,
  spaPathnameToSearch,
} from '../shared/spa-routes.ts';

test('SPA route prefixes never collide with reserved backend or cloud prefixes', () => {
  for (const spa of SPA_ROUTE_PREFIXES) {
    if (spa === '/') continue;
    assert.equal(isReservedBackendPath(spa), false, `SPA prefix "${spa}" collides with reserved backend prefix`);
    for (const reserved of RESERVED_BACKEND_PREFIXES) {
      assert.notEqual(spa, reserved, `Exact collision on "${spa}"`);
      assert.equal(spa.startsWith(reserved + '/'), false, `SPA prefix "${spa}" nests under "${reserved}"`);
      assert.equal(reserved.startsWith(spa + '/'), false, `Reserved prefix "${reserved}" nests under "${spa}"`);
    }
  }
  // Explicitly guard /mcp (cloud Streamable HTTP MCP) vs /mcp-setup (frontend page).
  assert.equal(isReservedBackendPath('/mcp'), true);
  assert.equal(isReservedBackendPath('/mcp/stream'), true);
  assert.equal(isSpaRoutePath('/mcp'), false);
  assert.equal(isSpaRoutePath('/mcp/stream'), false);
  assert.equal(isSpaRoutePath('/mcp-setup'), true);
  assert.equal(isSpaRoutePath('/mcp-setup/claude'), true);
});

test('whitelisted SPA routes match while backend, missing asset, and source paths are rejected', () => {
  const allowed = [
    '/',
    '/explore',
    '/explore/',
    '/explore/film',
    '/create/text-to-image',
    '/motion',
    '/cinema',
    '/cinema/text-to-video',
    '/design/prototype',
    '/design/projects/demo-1',
    '/sound/speech',
    '/audio',
    '/audio/sfx',
    '/studios/3d',
    '/studios/3d/text-to-video',
    '/studios/game',
    '/scenarios',
    '/scenarios/product-launch',
    '/apps',
    '/apps/drama-ad',
    '/game',
    '/skills',
    '/skills/kinetic-type',
    '/models/gemini-4.0',
    '/models/fal%3Afal-ai%2Fsuno%2Fv4',
    '/model-hub/gemini-4',
    '/models/hub/gemini-4',
    '/assets',
    '/assets/asset-1',
    '/brand-kit',
    '/brand-kit/mine',
    '/settings',
    '/settings/providers',
    '/account',
    '/account/subscription',
    '/mcp-setup',
    '/templates',
    '/editor/project',
    '/editor/project.v2',
    '/404',
  ];
  for (const route of allowed) {
    assert.equal(isSpaRoutePath(route), true, `expected SPA route: ${route}`);
  }

  const rejected = [
    '/api',
    '/api/unknown',
    '/motion-api/projects',
    '/design-api/sessions',
    '/mcp',
    '/mcp/tools',
    '/mcp-ui/card',
    '/connect/config',
    '/sessions/abc',
    '/editor-assets/missing.js',
    '/guide-assets/viewer.js',
    '/design-system',
    '/web/app.ts',
    '/.well-known/oauth-protected-resource',
    '/__hyperframes_config',
    '/workspace.ts',
    '/studio/src/main.tsx',
    '/explore/chunk.js',
    '/settings/style.css',
    '/unknown-page',
    '/apps/en',
    '/apps/zh-CN',
    '/apps/drama-ad/extra',
    '/apps/en/models/nano-banana-3',
  ];
  for (const route of rejected) {
    assert.equal(isSpaRoutePath(route), false, `must not match SPA fallback: ${route}`);
  }
});

test('standalone SPA paths skip native Studio pre-launch while editor paths extract project IDs', () => {
  assert.equal(isStandaloneSpaPath('/explore'), true);
  assert.equal(isStandaloneSpaPath('/cinema/text-to-video'), true);
  assert.equal(isStandaloneSpaPath('/design/prototype'), true);
  assert.equal(isStandaloneSpaPath('/settings/providers', '?project=project'), true);
  assert.equal(isStandaloneSpaPath('/mcp-setup', '?project=project'), true);
  assert.equal(isStandaloneSpaPath('/model-hub/gemini-4', '?session=conversation'), true);
  assert.equal(isStandaloneSpaPath('/models/veo-3', '?session=conversation'), true);
  assert.equal(isStandaloneSpaPath('/model-hub', '?session=conversation'), true);
  assert.equal(isStandaloneSpaPath('/models', '?session=conversation'), false);
  assert.equal(isStandaloneSpaPath('/audio/sfx', '?session=conversation'), true);
  assert.equal(isStandaloneSpaPath('/sound', '?session=conversation'), true);
  assert.equal(isStandaloneSpaPath('/studios/3d', '?session=conversation'), true);
  assert.equal(isStandaloneSpaPath('/studios/3d/text-to-video', '?session=conversation'), true);
  assert.equal(isStandaloneSpaPath('/studios/game', '?session=conversation&game=done'), true);
  assert.equal(isStandaloneSpaPath('/studios', '?session=conversation'), false);
  assert.equal(isStandaloneSpaPath('/studios/unknown', '?session=conversation'), false);
  assert.equal(isStandaloneSpaPath('/create/text-to-image', '?session=conversation'), true);
  assert.equal(isStandaloneSpaPath('/create/missing', '?session=conversation'), false);
  assert.equal(isStandaloneSpaPath('/create', '?session=conversation'), false);
  assert.equal(isStandaloneSpaPath('/', '?page=settings&section=providers'), true);

  assert.equal(isStandaloneSpaPath('/', '?project=project'), false);
  assert.equal(isStandaloneSpaPath('/editor/project'), false);
  assert.equal(isStandaloneSpaPath('/models'), false);
  assert.equal(isStandaloneSpaPath('/404'), true);
  assert.equal(editorProjectIdFromPath('/editor/my%20proj'), 'my proj');
  assert.equal(editorProjectIdFromPath('/explore'), null);
});

test('unknown and incomplete routes are classified as 404 rather than editor routes', () => {
  for (const [pathname, search, hash] of [
    ['/editor', '', ''],
    ['/editor/proj-1', '', ''],
    ['/', '?page=editor', ''],
    ['/', '?project=proj-1', ''],
    ['/', '?session=sess-1', ''],
    ['/', '', '#project/proj-1'],
    ['/', '?templates=1&embed=1', ''],
    ['/', '?page=api&project=proj-1', '#project/proj-1'],
  ] as const) {
    assert.equal(isEditorSpaPath(pathname, search, hash), true, `expected editor route: ${pathname}${search}${hash}`);
    assert.equal(isNotFoundSpaPath(pathname, search, hash), false, `editor route must not be 404: ${pathname}${search}${hash}`);
  }

  for (const [pathname, search, hash] of [
    ['/404', '', ''],
    ['/404/extra', '', ''],
    ['/', '?page=404', ''],
    ['/brand-kits', '', ''],
    ['/brand-kits', '?project=proj-1', '#project/proj-1'],
    ['/unknown-page', '', ''],
    ['/projects/client-route', '', ''],
    ['/create', '', ''],
    ['/create/missing', '', ''],
    ['/models', '', ''],
    ['/studios', '', ''],
    ['/studios/unknown', '', ''],
    ['/templates/unknown', '', ''],
    ['/editor/proj-1/extra', '', ''],
    ['/', '?page=unknown', ''],
    ['/', '?page=create&scene=missing', ''],
    ['/', '?page=model', ''],
  ] as const) {
    assert.equal(isEditorSpaPath(pathname, search, hash), false, `must not classify as editor: ${pathname}${search}${hash}`);
    assert.equal(isNotFoundSpaPath(pathname, search, hash), true, `expected 404 route: ${pathname}${search}${hash}`);
  }

  assert.equal(isNotFoundSpaPath('/', '?page=model-hub'), false);
  for (const route of ['/model-hub', '/explore', '/brand-kit', '/design/deck', '/scenarios', '/apps', '/apps/drama-ad', '/studios/game', '/settings/local', '/templates', '/']) {
    assert.equal(isNotFoundSpaPath(route), false, `valid route must not be 404: ${route}`);
  }
});

test('spaPathnameToSearch maps semantic SPA pathnames to workspace query parameters', () => {
  assert.equal(spaPathnameToSearch('/settings/providers'), '?page=settings&section=providers');
  assert.equal(spaPathnameToSearch('/cinema/text-to-video'), '?page=cinema&scene=text-to-video');
  assert.equal(spaPathnameToSearch('/design/projects/d-1'), '?page=design&scene=projects&designProject=d-1');
  assert.equal(spaPathnameToSearch('/mcp-setup/claude', '?setup=manual'), '?setup=manual&page=mcp&host=claude');
  assert.equal(spaPathnameToSearch('/model-hub/gemini-4'), '?page=model-hub&hub=gemini-4');
  assert.equal(spaPathnameToSearch('/models/hub/gemini-4'), '?page=model-hub&hub=gemini-4');
  assert.equal(spaPathnameToSearch('/models/veo-3'), '?page=model&model=veo-3');
  assert.equal(spaPathnameToSearch('/models/fal:fal-ai/suno/v4'), '?page=model&model=fal%3Afal-ai%2Fsuno%2Fv4');
  assert.equal(spaPathnameToSearch('/models/fal%3Afal-ai%2Fsuno%2Fv4'), '?page=model&model=fal%3Afal-ai%2Fsuno%2Fv4');
  assert.equal(spaPathnameToSearch('/sound'), '?page=sound&home=1');
  assert.equal(spaPathnameToSearch('/sound/speech'), '?page=sound&scene=speech');
  assert.equal(spaPathnameToSearch('/audio'), '?page=audio');
  assert.equal(spaPathnameToSearch('/audio/sfx'), '?page=audio&scene=sfx');
  assert.equal(spaPathnameToSearch('/studios/3d'), '?page=3d');
  assert.equal(spaPathnameToSearch('/studios/3d/text-to-video'), '?page=3d&scene=text-to-video');
  assert.equal(spaPathnameToSearch('/studios/game', '?game=done'), '?game=done&page=game');
  assert.equal(spaPathnameToSearch('/studios/game', '?id=done'), '?page=game&game=done');
  assert.equal(spaPathnameToSearch('/game', '?id=done'), '?page=game&game=done');
  assert.equal(spaPathnameToSearch('/game', '?game=explicit&id=legacy'), '?game=explicit&page=game');
  assert.equal(spaPathnameToSearch('/studios'), '?page=studios');
  assert.equal(spaPathnameToSearch('/apps'), '?page=apps');
  assert.equal(spaPathnameToSearch('/apps/drama-ad'), '?page=apps&appSlug=drama-ad');
  assert.equal(spaPathnameToSearch('/apps/en/models/nano-banana-3'), '');
  assert.equal(spaPathnameToSearch('/templates'), '?templates=1');
  assert.equal(spaPathnameToSearch('/editor/proj-1'), '?page=editor&project=proj-1');
  assert.equal(spaPathnameToSearch('/', '?page=assets'), '?page=assets');
  assert.equal(isStandaloneSpaPath('/account'), true);
  assert.equal(isStandaloneSpaPath('/account/subscription'), true);
  assert.equal(isNotFoundSpaPath('/account'), false);
  const mcpAccountQuery = new URLSearchParams(
    spaPathnameToSearch(
      '/account',
      '?hook_id=mcp_balance_low&od_origin=opengame&od_placement_id=local_app__mcp__all__media__mcp_402',
    ),
  );
  assert.equal(mcpAccountQuery.get('page'), 'settings');
  assert.equal(mcpAccountQuery.get('section'), 'account');
  assert.equal(mcpAccountQuery.get('hook_id'), 'mcp_balance_low');
  assert.equal(mcpAccountQuery.get('od_origin'), 'opengame');
  assert.equal(mcpAccountQuery.get('od_placement_id'), 'local_app__mcp__all__media__mcp_402');
  assert.equal(spaPathnameToSearch('/account/subscription'), '?page=settings&section=subscription');
});

test('only allowlisted locale and NB3 slug pairs are standalone SPA routes', () => {
  for (const locale of [...MODEL_HUB_LOCALES, 'zh']) {
    const path = `/${locale}/models/nano-banana-3`;
    assert.equal(isSpaRoutePath(path), true);
    assert.equal(isStandaloneSpaPath(path, '?session=conversation'), true);
    assert.equal(isNotFoundSpaPath(path), false);
    const query = new URLSearchParams(spaPathnameToSearch(path, '?prompt=hello&page=model&hub=other'));
    assert.equal(query.get('page'), 'model-hub');
    assert.equal(query.get('hub'), 'nano-banana-3');
    assert.equal(query.get('prompt'), 'hello');
  }
  for (const path of ['/en/models/other', '/xx/models/nano-banana-3', '/zh-cn/models/nano-banana-3',
    '/en/models/nano-banana-3/extra', '/en/models/nano-banana-3//', '/en/explore', '/en/api', '/apps/en/models/nano-banana-3']) {
    assert.equal(isSpaRoutePath(path), false, path);
    assert.equal(isNotFoundSpaPath(path), true, path);
  }
  assert.equal(spaPathnameToSearch('/models/nano-banana-3'), '?page=model&model=nano-banana-3');
  assert.equal(spaPathnameToSearch('/model-hub/happywan'), '?page=model-hub&hub=happywan');
});

test('NB3 canonical replacement preserves the original search and hash bytes', () => {
  const search = '?prompt=hello%20world&ref=a&ref=b&empty=&utm_source=old';
  const hash = '#draft%2F123';
  assert.equal(localizedModelHubRedirect('/model-hub/nano-banana-3', search, hash, 'pt-BR'),
    `/pt-BR/models/nano-banana-3${search}${hash}`);
  assert.equal(localizedModelHubRedirect('/models/hub/nano-banana-3', search, hash, 'en'),
    `/en/models/nano-banana-3${search}${hash}`);
  assert.equal(localizedModelHubRedirect('/zh/models/nano-banana-3', search, hash, 'en'),
    `/zh-CN/models/nano-banana-3${search}${hash}`);
  assert.equal(localizedModelHubRedirect('/model-hub/happywan', search, hash, 'en'), null);
  assert.equal(localizedModelHubRedirect('/models/nano-banana-3', search, hash, 'en'), null);
});

test('NB3 HTML advertises canonical and reciprocal language alternates without changing other pages', () => {
  const html = '<html lang="en"><head><title>Studio</title></head></html>';
  const origin = 'https://studio.example.test';
  for (const locale of MODEL_HUB_LOCALES) {
    const localized = injectLocalizedModelHubSeo(html, `/${locale}/models/nano-banana-3`, origin);
    assert.ok(localized.includes(`<html lang="${locale}">`));
    assert.ok(localized.includes(`rel="canonical" href="${origin}/${locale}/models/nano-banana-3"`));
    for (const other of MODEL_HUB_LOCALES) {
      assert.ok(localized.includes(`rel="alternate" href="${origin}/${other}/models/nano-banana-3" hreflang="${other}"`));
    }
    assert.ok(localized.includes(`href="${origin}/en/models/nano-banana-3" hreflang="x-default"`));
    assert.equal([...localized.matchAll(/hreflang=/g)].length, MODEL_HUB_LOCALES.length + 1);
  }
  assert.equal(injectLocalizedModelHubSeo(html, '/models/nano-banana-3', origin), html);
  assert.equal(injectLocalizedModelHubSeo(html, '/model-hub/happywan', origin), html);
});

test('Game editor bookmarks discard competing destinations and preserve unrelated query fields', () => {
  const discarded = [
    'page=agent&game=old&id=stale',
    'scene=text-to-video',
    'templates=1',
    'template=abc',
    'chat=other',
    'templates=1&template=abc&%74emplate=other&scene=text-to-video',
  ];
  const retained = [
    'templatePublicationId=release',
    'view=templates&tab=community&home=1',
    'project=x&session=s&openArtifact=1',
    'embed=1&sidebar=0&conversation=0&hostChrome=1',
    'superAgent=1&saBridge=example&projectList=collapsed',
    'mode=game&prompt=hello',
    'info=news&earnings=sample&community=real',
    'skill=x&collection=x&industry=x&creator=x&medium=video',
    'model=x&designProject=x&cinemaTemplate=x&hub=x',
    'scenario=x&category=x&run=x&step=x&entry=workspace',
    'asset=x&version=x&kit=x&section=x&provider=x&skillCategory=x',
    'host=x&setup=manual&example=x',
    'type=motion&slug=x',
    'remix=x&ratio=1&aspect=1&duration=5',
    'auth_cancelled=1&billingReturn=1',
    'previewGate=plan&remixSignedOut=1&remixPlan=free',
    'preview=yearend&bf_modal_preview=1&bf_modal_variant=x&od_bf_seen=1',
    'tracking_context=x&entry_from=x&od_ref_share=x&ref=x',
    'utm_source=x&utm_medium=x&utm_campaign=x&utm_content=x&utm_term=x',
    'od_origin=x&od_entry_id=x&od_entry_source=x&od_entry_at=x&od_campaign_id=x&od_placement_id=x&od_conversion_source=x',
    'lang=ja&mobile=1&via=a%20b&tag=a&tag=b',
  ];
  for (const path of ['/game/editor/p1', '/studios/game/app/editor/p1/']) {
    for (const fields of [...discarded, ...retained]) {
      const keep = retained.includes(fields) ? fields + '&' : '';
      assert.equal(gameBookmarkRedirect(path, '?' + fields, '#clip'), '/studios/game?' + keep + 'game=p1#clip', fields);
      const page = new URLSearchParams(spaPathnameToSearch(path, '?' + fields));
      assert.deepEqual([...page], [...new URLSearchParams(keep + 'game=p1&page=game')], fields);
    }
  }
});

test('Game editor bookmarks open Game Studio and leave service routes and unrelated paths untouched', () => {
  for (const prefix of ['/game', '/studios/game']) {
    for (const suffix of ['/app/editor/p1', '/editor/p1/']) {
      const path = prefix + suffix;
      assert.equal(isSpaRoutePath(path), true);
      assert.equal(isEditorSpaPath(path), false);
      assert.equal(isStandaloneSpaPath(path), true);
      assert.equal(editorProjectIdFromPath(path), null);
      assert.equal(gameBookmarkRedirect(path, '?game=old&id=other&project=x&tag=a&tag=b', '#tab'),
        '/studios/game?project=x&tag=a&tag=b&game=p1#tab');
      const query = new URLSearchParams(spaPathnameToSearch(path, '?game=old'));
      assert.equal(query.get('page'), 'game');
      assert.equal(query.get('game'), 'p1');
    }
    for (const suffix of ['/app/unknown', '/app//explore', '/app/editor', '/app/editor/a%2Fb', '/play/a%5Cb', '/play/fail.js']) {
      assert.equal(gameBookmarkRedirect(prefix + suffix, ''), null);
      assert.equal(isNotFoundSpaPath(prefix + suffix), true);
    }
  }
  assert.equal(isStandaloneSpaPath('/studios/game/text-to-video'), true);
  assert.equal(isNotFoundSpaPath('/studios/game/shorts'), true);
  for (const path of ['/game/application', '/game/app-other', '/Game/app', '/studios/gamemaker',
    '/studios/game/shorts', '/studios/game/arcade/level', '/motion/studios/game',
    '/share/game/lantern', ...RESERVED_BACKEND_PREFIXES.flatMap(prefix => [
      prefix + '/gameplay', prefix + '/games/lantern/play/index.html',
      prefix + '/games/lantern/play/.publication/locked/index.html',
    ])]) {
    assert.equal(gameBookmarkRedirect(path, '?id=old'), null, path);
  }
});
