import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import type { StudioVariables } from '../../src/studio/context.ts';
import { withPreviewSources } from '../../src/studio/engine/preview-sources.ts';
import { it } from 'node:test';
import { parseHTMLContent } from '@hyperframes/core/compiler';
import { InMemoryVirtualProject, buildSubCompositionHtmlInMemory, bundlePreviewInMemory, sha256Hex } from '../../src/studio/index.ts';
import { PREVIEW_BRIDGE_SOURCE } from '../../studio/src/player/lib/previewAdapter.ts';
import { buildProjectApiPath } from '../../studio/src/utils/projectRouting.ts';
import type { createStudioTestEnv } from './studio-diskless.test.ts';

function fixture(sources: Record<string, string>, preload = true) {
  return new InMemoryVirtualProject({
    projectId: 'fixture', projectName: 'Fixture', revision: 'a'.repeat(64),
    textContents: preload ? sources : {},
    files: Object.entries(sources).map(([path, content]) => ({
      path, blobScope: 'workspace', sha256: sha256Hex(content), sizeBytes: Buffer.byteLength(content),
      mimeType: path.endsWith('.js') ? 'text/javascript' : 'text/html', isText: true, updatedAt: new Date(),
    })),
  });
}

const padding = (kib: number) => '/*' + 'x'.repeat(kib * 1024) + '*/';
const mounts = (count: number) => Array.from({ length: count }, (_, index) =>
  `<div data-composition-id="part${index}" data-composition-src="clip.html"></div>`).join('');

export function registerPreviewMemoryCases(createEnv: typeof createStudioTestEnv) {
  it('shares versioned large scripts between interactive project and clip previews', async () => {
    const script = '/*' + 'v'.repeat(40 * 1024) + '*/window.vendorReady = true;';
    const sources = {
      'index.html': '<html><head><script src="vendor.js"></script></head><body></body></html>',
      'vendor.js': script,
      'compositions/clip.html': '<div data-composition-id="clip">Clip</div>',
    };
    const project = fixture(sources);
    const options = { baseHref: 'https://preview.example/authorized/', skipDeterministicFonts: true };
    const interactive = await bundlePreviewInMemory(project, { ...options, cacheProjectScripts: true });
    assert.ok(interactive);
    const pinned = options.baseHref + 'vendor.js?om-script=' + sha256Hex(script);
    assert.ok(interactive.includes(pinned));
    const clip = await buildSubCompositionHtmlInMemory(project, 'compositions/clip.html', { ...options, cacheProjectScripts: true });
    assert.ok(clip?.includes(pinned));
    assert.ok(!interactive.includes(script));
    assert.ok((await bundlePreviewInMemory(project, options))?.includes(script));
  });

  for (const kib of [135, 2100]) {
    it(`preserves classic script execution across two ${kib} KiB chunks and splits invalid combinations`, async () => {
      const build = async (first: string, second: string) => {
        const entry = '<html><body><script>' + padding(kib) + first + '</script><script>' + padding(kib) + second + '</script></body></html>';
        const html = await bundlePreviewInMemory(fixture({ 'index.html': entry }), { skipDeterministicFonts: true });
        return [...parseHTMLContent(html!).querySelectorAll('body script[type="text/hf-after-fonts"]')];
      };
      const scripts = await build(
        '"use strict"; function frame(){return 1} var f=10; let g=20; const h=12; window.before=document.currentScript; window.out=[nextFrame(),frame()];',
        'function nextFrame(){return 42} function frame(){return 2} window.out.push(frame(), f+g+h, (function(){return this===undefined})(), window.before===document.currentScript);',
      );
      const window = { out: [] as unknown[] };
      const context = { window, document: { currentScript: scripts[0] } };
      assert.equal(scripts.length, 1);
      runInNewContext(scripts[0].textContent!, context);
      assert.deepEqual([...window.out], [42, 2, 2, 42, true, true]);
      assert.equal((await build('let x = 1;', 'let x = 2;')).length, 2);
    });
  }

  it('keeps a mounted project script inline, ordered and deduplicated across hosts', async () => {
    const sources = {
      'index.html': '<html><body><main data-composition-id="root">' + mounts(2) + '</main></body></html>',
      'clip.html': '<template><div data-composition-id="clip"></div><script>beforeFrames()</script><script src="frames.js"></script><script>afterFrames()</script></template>',
      'frames.js': padding(40) + 'window.frameSource = document.currentScript.src;',
    };
    const html = await bundlePreviewInMemory(fixture(sources), { cacheProjectScripts: true, skipDeterministicFonts: true });
    assert.ok(html);
    assert.equal(html.split('window.frameSource').length, 2);
    assert.equal(html.split('beforeFrames()').length, 3);
    assert.equal(html.split('afterFrames()').length, 3);
    assert.ok(html.indexOf('beforeFrames()') < html.indexOf('window.frameSource'));
    assert.ok(html.indexOf('window.frameSource') < html.indexOf('afterFrames()'));
    assert.ok(!html.includes('frames.js?om-script'));
  });

  for (const capture of [false, true]) {
    it(`counts only the mounted subtree for repeated hosts (capture=${capture})`, async () => {
      const env = createEnv();
      const { projectId } = await env.workspace.createProject(env.auth, {
        initialFiles: [
          { path: 'index.html', content: '<html><body><main data-composition-id="root">' + mounts(24) + '</main></body></html>' },
          { path: 'clip.html', content: '<!--' + 'X'.repeat(8 * 1024 * 1024) + '--><template><div data-composition-id="clip">Ready!</div></template>' },
        ],
      });
      const response = await env.studioApp.request(buildProjectApiPath(projectId, capture ? '/preview?capture=1' : '/preview'));
      assert.equal(response.status, 200);
      assert.equal((await response.text()).split('Ready!').length - 1, 24);
    });

    for (const [size, unused] of [[40, 0], [40, 5120], [4200, 0]]) {
      it(`includes dynamic glyphs from ${size} KiB of mounted JS with ${unused} KiB unreferenced (capture=${capture})`, async () => {
        const glyph = String.fromCodePoint(0x661f);
        const family = 'Subset Probe ' + randomUUID();
        const sources = {
          'index.html': `<html><head><style>body{font-family:"${family}"}</style></head><body><main data-composition-id="root">${mounts(1)}</main></body></html>`,
          'clip.html': '<template><div data-composition-id="clip"></div><script src="labels.js"></script></template>',
          'labels.js': padding(size) + `window.title="${glyph}";`,
          'unused.js': padding(unused),
        };
        const texts: string[] = [];
        const html = await bundlePreviewInMemory(fixture(sources), {
          capture, cacheProjectScripts: !capture, fetchImpl: async input => {
            const url = new URL(String(input));
            if (url.hostname === 'fonts.googleapis.com') texts.push(url.searchParams.get('text') ?? '');
            return new Response(null, { status: 404 });
          },
        });
        assert.ok(texts.some(text => text.includes(glyph)));
        assert.ok(html?.includes(`window.title="${glyph}"`));
      });
    }
  }

  it('rejects repeated mounted script output over the preview budget without caching the error', async () => {
    const env = createEnv();
    const { projectId } = await env.workspace.createProject(env.auth, {
      initialFiles: [
        { path: 'index.html', content: '<html><body><main data-composition-id="root">' + mounts(24) + '</main></body></html>' },
        { path: 'clip.html', content: '<template><div data-composition-id="clip"></div><script>' + padding(8192) + 'window.frame=1;</script></template>' },
      ],
    });
    const response = await env.studioApp.request(buildProjectApiPath(projectId, '/preview'));
    assert.equal(response.status, 413);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(await response.text(), /192 MiB preview limit/);
  });

  it('keeps repeated inline scripts under budget when only discarded markup is large', async () => {
    const env = createEnv();
    const { projectId } = await env.workspace.createProject(env.auth, {
      initialFiles: [
        { path: 'index.html', content: '<html><body><main data-composition-id="root">' + mounts(24) + '</main></body></html>' },
        { path: 'clip.html', content: '<!--' + 'X'.repeat(8 * 1024 * 1024) + '--><template><div data-composition-id="clip"></div><script>window.frame=1;</script></template>' },
      ],
    });
    const response = await env.studioApp.request(buildProjectApiPath(projectId, '/preview'));
    assert.equal(response.status, 200);
    assert.equal((await response.text()).split('window.frame=1;').length - 1, 24);
  });

  it('hydrates two hundred scripts in one batch of dependencies without rebuilding per file', async () => {
    const sources: Record<string, string> = { 'index.html': '<html><body>' };
    for (let i = 0; i < 200; i++) {
      sources['index.html'] += `<script src="f${i}.js"></script>`;
      sources[`f${i}.js`] = `window.a=${i};`;
    }
    sources['index.html'] += '</body></html>';
    let builds = 0;
    const html = await withPreviewSources(fixture(sources, false), async file => sources[file.path], reader => {
      builds++;
      return bundlePreviewInMemory(reader, { skipDeterministicFonts: true });
    });
    assert.ok(html?.includes('window.a=199;'));
    assert.ok(builds <= 3, `expected at most three builds, got ${builds}`);
  });

  it('reads only referenced blobs when a large project exceeds the preview prefetch budget', async t => {
    const env = createEnv();
    const { projectId } = await env.workspace.createProject(env.auth, {
      initialFiles: [
        { path: 'index.html', content: '<html><body><div data-composition-src="scene.html"></div></body></html>' },
        { path: 'scene.html', content: '<div data-composition-id="child">Ready</div>' },
        { path: 'unused.txt', content: 'unused' },
      ],
    });
    const rows = env.pgClient.tables.get('project_files')!.filter(file => file.project_id === projectId);
    const unused = rows.find(file => file.path === 'unused.txt')!;
    unused.size_bytes = 65 * 1024 * 1024;
    const reads = t.mock.method(env.files, 'readTextBlob');
    const response = await env.studioApp.request(buildProjectApiPath(projectId, '/preview'));
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Ready/);
    assert.equal(reads.mock.callCount(), 2);
    assert.ok(reads.mock.calls.every(call => call.arguments[2] !== unused.sha256));
  });

  it('restores repeated embedded images and rejects excessive expansion without caching the error', async () => {
    const env = createEnv();
    const src = 'data:image/png;base64,' + 'A'.repeat(128 * 1024);
    const { projectId } = await env.workspace.createProject(env.auth, {
      initialFiles: [
        { path: 'index.html', content: '<html><body>' + '<img src="' + src + '"><img src="' + src + '"></body></html>' },
      ],
    });
    const preview = () => env.studioApp.request(buildProjectApiPath(projectId, '/preview'));
    const row = env.pgClient.tables.get('project_files')!.find(file => file.project_id === projectId)!;
    const size = row.size_bytes;
    row.size_bytes = 193 * 1024 * 1024;
    const error = await preview();
    assert.equal(error.status, 413);
    assert.match(await error.text(), /192 MiB preview limit/);
    assert.equal(error.headers.get('cache-control'), 'no-store');
    const app = new Hono<{ Variables: StudioVariables }>();
    app.use('*', async (c, next) => { c.set('previewAssetBase', 'https://preview.test/base/'); await next(); });
    app.route('/', env.studioApp);
    const isolated = await app.request(buildProjectApiPath(projectId, '/preview?pt=example-token'));
    assert.equal(isolated.status, 413);
    assert.equal(isolated.headers.get('retry-after'), null);
    const script = parseHTMLContent(await isolated.text()).querySelector('script')?.textContent;
    assert.ok(script);
    const messages: unknown[] = [];
    const parent = { postMessage(message: Record<string, unknown>, origin: string) { messages.push([{ ...message }, origin]); } };
    runInNewContext(script, { window: { parent }, URL, document: { referrer: 'https://studio.test/' },
      location: { href: 'https://preview.test/doc?pt=example-token' } });
    assert.deepEqual(messages, [[{ source: PREVIEW_BRIDGE_SOURCE, version: 1, type: 'preview-too-large',
      status: 413, message: 'This page exceeds the 192 MiB preview limit.', projectId, token: 'example-token' }, 'https://studio.test']]);
    row.size_bytes = size;
    const response = await preview();
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.equal(html.split(src).length, 3);
    assert.ok(!html.includes('omPreview'));
  });
}
