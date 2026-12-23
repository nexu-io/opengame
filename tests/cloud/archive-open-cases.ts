import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { it } from 'node:test';
import { runInNewContext } from 'node:vm';
import { parseHTMLContent } from '@hyperframes/core/compiler/html-document';
import { healthPaths } from '../../gateway/health-paths.ts';
import { projectArchiveTool } from '../../shared/project-archive.ts';
import { PREVIEW_BRIDGE_SOURCE, PREVIEW_BRIDGE_VERSION } from '../../studio/src/player/lib/previewAdapter.ts';
import { buildProjectApiPath } from '../../studio/src/utils/projectRouting.ts';
import { apiUrl } from '../../shared/api-paths.ts';
import { buildProjectZip } from '../../src/services/project-archive-service.ts';
import { checkCompositionDepth, MAX_COMPOSITION_DEPTH } from '../../src/studio/engine/composition-error.ts';
import { lintProjectInMemory } from '../../src/studio/engine/lint-project.ts';
import { InMemoryVirtualProject } from '../../src/studio/virtual-project-store.ts';
import type { createApiFixture } from './api-integration.test.ts';

export function registerArchiveOpenCases(fixture: typeof createApiFixture) {
  const timed = (depth: number, content: string) => '<main data-composition-id="root">' +
    '<div data-start="0" data-duration="1">'.repeat(depth) + content + '</div>'.repeat(depth) + '</main>';
  const mount = (path: string) => '<div data-composition-src="' + path + '"></div>';

  it('counts enclosing containers and linked content without charging the mount slot', () => {
    const check = (childDepth: number) => checkCompositionDepth(new InMemoryVirtualProject({
      projectId: 'mount-slot', projectName: 'Example', revision: '1', files: [],
      textContents: {
        'index.html': timed(MAX_COMPOSITION_DEPTH, mount('middle.html')),
        'middle.html': timed(0, mount('child.html')),
        'child.html': timed(childDepth, ''),
      },
    }), ['index.html']);
    check(0);
    assert.throws(() => check(1), { code: 'INVALID_ARGUMENT' });
  });

  for (const order of [['b', 'a'], ['a', 'b']]) {
    for (const hops of [MAX_COMPOSITION_DEPTH, MAX_COMPOSITION_DEPTH + 1, 3_500]) {
      it('checks a shared cyclic mount path of ' + hops + ' hops in order ' + order.join(', '), async () => {
        const { app } = fixture();
        const files = new Map<string, Buffer>();
        const add = (name: string, children: string[]) => {
          const body = children.map(child => mount(child + '.html')).join('');
          files.set(name + '.html', Buffer.from('<main data-composition-id="' + name + '">' + body + '</main>'));
        };
        // The longest simple path is index -> b -> a -> 1 -> ... -> tail.
        add('index', order);
        add('a', ['b', '1']);
        add('b', ['a']);
        const tail = hops - 2;
        for (let i = 1; i <= tail; i++) add(String(i), i === tail ? [] : [String(i + 1)]);
        const uploaded = await app.request(apiUrl('project-archives/import'), {
          method: 'POST', body: new Uint8Array(buildProjectZip(files)),
        });
        assert.equal(uploaded.status, 201);
        const id = (await uploaded.json()).imported[0].projectId;
        const lint = await app.request(buildProjectApiPath(id, '/lint'));
        const archive = await app.request(apiUrl('project-archives/export'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectIds: [id] }),
        });
        const status = hops > MAX_COMPOSITION_DEPTH ? 400 : 200;
        assert.deepEqual([lint.status, archive.status], [status, status]);
      });
    }
  }

  for (const cycle of [false, true]) {
    it('rejects 3500 directly mounted documents in a ' + (cycle ? 'cycle' : 'chain'), async t => {
      const { app } = fixture();
      const files = new Map<string, Buffer>();
      const name = (i: number) => i ? i + '.html' : 'index.html';
      const count = 3_500;
      for (let i = 0; i < count; i++) {
        const content = i + 1 < count || cycle ? mount(name((i + 1) % count)) : 'ok';
        files.set(name(i), Buffer.from('<main data-composition-id="c' + i + '">' + content + '</main>'));
      }
      const uploaded = await app.request(apiUrl('project-archives/import'), {
        method: 'POST', body: new Uint8Array(buildProjectZip(files)),
      });
      assert.equal(uploaded.status, 201);
      const id = (await uploaded.json()).imported[0].projectId;
      const events: Record<string, unknown>[] = [];
      t.mock.method(process.stderr, 'write', (line: string) => {
        if (line.includes('composition_depth_exceeded')) events.push(JSON.parse(line));
        return true;
      });
      const lint = () => app.request(buildProjectApiPath(id, '/lint'));
      const download = () => app.request(apiUrl('project-archives/export'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectIds: [id] }),
      });
      const requests = cycle ? [download, lint] : [lint, download];
      const responses = [await requests[0](), await requests[1]()];
      assert.deepEqual(responses.map(r => r.status), [400, 400]);
      for (const response of responses) assert.equal((await response.json()).code, 'INVALID_ARGUMENT');
      assert.equal(events.length, 1);
      const { ts, ...event } = events[0];
      assert.equal(typeof ts, 'string');
      assert.deepEqual(event, {
        msg: 'composition_depth_exceeded', level: 'warn', depth: '>' + MAX_COMPOSITION_DEPTH,
        limit: MAX_COMPOSITION_DEPTH, composition: 'child', entry: cycle ? 'export' : 'lint', projectId: id,
      });
    });
  }

  it('limits mount paths, including deeper remounts, without counting siblings or back edges', () => {
    const files = new Map<string, string>();
    const limit = MAX_COMPOSITION_DEPTH;
    // The stack reaches the last sibling first, then reaches it again via longer paths.
    files.set('index.html', mount('1.html') + mount((limit - 1) + '.html'));
    for (let i = 1; i < limit; i++) files.set(i + '.html', mount((i + 1) + '.html'));
    files.set(limit + '.html', mount('index.html'));
    const check = () => checkCompositionDepth(new InMemoryVirtualProject({
      projectId: 'mount-boundary', projectName: 'Example', revision: '1', files: [], textContents: files,
    }), ['index.html'], 'lint');
    check();
    files.set(limit + '.html', mount('extra.html'));
    files.set('extra.html', '<main>Done</main>');
    assert.throws(check, { code: 'INVALID_ARGUMENT' });
  });

  it('keeps depth-first lint ordering and revisits shared audio after leaving a mount', async () => {
    const audio = (src: string) => '<audio data-start="0" data-duration="1" data-track-index="1" src="' + src + '"></audio>';
    const lint = await lintProjectInMemory(new InMemoryVirtualProject({
      projectId: 'audio-order', projectName: 'Example', revision: '1', files: [],
      textContents: {
        'index.html': '<main data-composition-id="root"><div data-composition-src="child.html">' +
          audio('host.mp3') + '</div>' + mount('child.html') + mount('last.html') + '</main>',
        'child.html': '<main data-composition-id="child">' + audio('child.mp3') + mount('first.html') + '</main>',
      },
    }));
    const messages = (code: string) => lint.findings.filter(f => f.code === code).map(f => f.message);
    assert.deepEqual(messages('duplicate_audio_track').map(m => m.match(/\((.*)\)/)?.[1]), [
      'child.mp3 and host.mp3', 'child.mp3 and child.mp3', 'host.mp3 and child.mp3',
    ]);
    assert.deepEqual(messages('missing_or_empty_sub_composition').map(m => m.split('"')[1]), ['first.html', 'last.html']);
  });

  for (const [name, depths] of [['two mounted files', [997, 998]], ['four chained scenes', [0, 990, 990, 990, 990]]] as const) {
    it('rejects excessive total nesting across ' + name, async () => {
      const { app } = fixture();
      const files = new Map<string, Buffer>();
      depths.forEach((depth, i) => {
        const next = i + 1 === depths.length ? '<span>Leaf</span>' : mount((i ? '' : 'compositions/') + i + '.html');
        files.set(i ? 'compositions/' + (i - 1) + '.html' : 'index.html', Buffer.from(timed(depth, next)));
      });
      const uploaded = await app.request(apiUrl('project-archives/import'), {
        method: 'POST', body: new Uint8Array(buildProjectZip(files)),
      });
      assert.equal(uploaded.status, 201);
      const id = (await uploaded.json()).imported[0].projectId;
      const base = buildProjectApiPath(id);
      const reads = await Promise.all([
        ...['/info', '/timeline', '', '/lint', '/preview'].map(path => app.request(base + path)),
        app.request(apiUrl('project?projectId=' + id)),
        app.request(apiUrl('project-archives/export'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectIds: [id] }),
        }),
      ]);
      assert.deepEqual(reads.map(r => r.status), Array(7).fill(400));
    });
  }

  it('accepts the exact boundary with optional document tags and a template composition root', () => {
    const check = (html: string) => checkCompositionDepth(new InMemoryVirtualProject({
      projectId: 'boundary', projectName: 'Example', revision: '1', files: [], textContents: { 'index.html': html },
    }), ['index.html']);
    for (const shell of ['<!doctype html><body>', '<html><body>', '<html>', '<body>', '']) {
      check(shell + timed(MAX_COMPOSITION_DEPTH, '<img>'));
      assert.throws(() => check(shell + timed(MAX_COMPOSITION_DEPTH + 1, '')), { code: 'INVALID_ARGUMENT' });
    }
    check('<template>' + timed(MAX_COMPOSITION_DEPTH - 1, '') + '</template>');
    assert.throws(() => check('<template>' + timed(MAX_COMPOSITION_DEPTH, '') + '</template>'), { code: 'INVALID_ARGUMENT' });
  });

  it('counts parsed containers and follows repeated, circular and nested template mounts once', () => {
    const check = (html: string) => {
      const project = new InMemoryVirtualProject({
        projectId: 'test', projectName: 'Example', revision: '1', files: [],
        textContents: {
          'index.html': '<div data-composition-src="scenes/one.html"></div>'.repeat(2),
          'scenes/one.html': '<template><div data-composition-src="../index.html"></div>' +
            '<div data-composition-src="two%20words.html?v=1"></div></template>',
          'scenes/two words.html': html,
        },
      });
      checkCompositionDepth(project, ['index.html']);
    };
    const limit = MAX_COMPOSITION_DEPTH;
    const tags = '<div>'.repeat(limit + 1);
    const shallow = '<!--' + tags + '--><script>' + tags + '</script><style>' + tags + '</style>' +
      '<p>'.repeat(limit + 1) + '<img><br><input>'.repeat(limit + 1);
    check(shallow);
    // The containing template contributes one level to every mounted scene.
    for (const levels of [limit - 2, limit - 1]) {
      check('<html><body><main data-composition-id="root">' + '<div>'.repeat(levels) + '<img>');
    }
    assert.throws(() => check('<div>'.repeat(limit)), { code: 'INVALID_ARGUMENT' });
    assert.throws(() => check(tags), { code: 'INVALID_ARGUMENT' });
    assert.throws(() => check('<template>' + '<div>'.repeat(limit) + '</template>'), { code: 'INVALID_ARGUMENT' });
  });

  it('stores single-file uploads and enforces the inclusive depth limit on reads', async () => {
    const { app } = fixture();
    const created = await app.request(apiUrl('projects'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Boundary' }),
    });
    assert.equal(created.status, 201);
    const { projectId } = await created.json();
    const base = buildProjectApiPath(projectId);
    for (const depth of [MAX_COMPOSITION_DEPTH - 1, MAX_COMPOSITION_DEPTH, MAX_COMPOSITION_DEPTH + 1]) {
      const html = '<main data-composition-id="root">' + '<div>'.repeat(depth) + '<img data-start="0" data-duration="1">';
      const body = new FormData();
      body.set('path', 'index.html');
      body.set('file', new File([html], 'index.html', { type: 'text/html' }));
      assert.equal((await app.request(base + '/upload', { method: 'POST', body })).status, 201);
      for (const url of [base + '/info', base + '/timeline', apiUrl('project?projectId=' + projectId)]) {
        const response = await app.request(url);
        assert.equal(response.status, depth <= MAX_COMPOSITION_DEPTH ? 200 : 400, url);
      }
    }
  });

  it('limits safe rejection events per project and preserves editable source after failed reads and writes', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const events: Record<string, unknown>[] = [];
    let brokenSink = false;
    t.mock.method(process.stderr, 'write', (line: string) => {
      if (!line.includes('composition_depth_exceeded')) return true;
      events.push(JSON.parse(line));
      if (brokenSink) throw new Error('Log unavailable');
      return true;
    });
    const { app } = fixture();
    const post = (url: string, data: unknown) => app.request(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
    const child = 'compositions/private.html';
    const deep = Buffer.from('<!-- private content -->\r\n' + timed(4_000, '<img>'));
    const root = Buffer.from(mount(child));
    async function upload(files: Map<string, Buffer>) {
      const result = await app.request(apiUrl('project-archives/import?filename=private.zip'), {
        method: 'POST', body: new Uint8Array(buildProjectZip(files)),
      });
      assert.equal(result.status, 201);
      return (await result.json()).imported[0].projectId as string;
    }
    const id = await upload(new Map([['index.html', root], [child, deep]]));
    const other = await upload(new Map([['index.html', deep]]));
    const base = buildProjectApiPath(id);
    const reads = {
      info: () => app.request(base + '/info'),
      timeline: () => app.request(base + '/timeline'),
      detail: () => app.request(apiUrl('project?projectId=' + id)),
      preview: () => app.request(base + '/preview'),
      lint: () => app.request(base + '/lint'),
      export: () => post(apiUrl('project-archives/export'), { projectIds: [id] }),
    };
    assert.equal(events.length, 0);
    for (const [entry, read] of Object.entries(reads)) {
      assert.equal((await read()).status, 400);
      assert.equal((await read()).status, 400);
      assert.equal(events.length, 1);
      const { ts, ...event } = events.pop()!;
      assert.equal(typeof ts, 'string');
      assert.deepEqual(event, {
        msg: 'composition_depth_exceeded', level: 'warn', depth: '>' + MAX_COMPOSITION_DEPTH,
        limit: MAX_COMPOSITION_DEPTH, composition: 'child', entry, projectId: id,
      });
      t.mock.timers.tick(60_000);
    }
    brokenSink = true;
    assert.equal((await reads.info()).status, 400);
    assert.equal((await app.request(buildProjectApiPath(other, '/info'))).status, 400);
    assert.deepEqual(events.map(event => [event.projectId, event.composition]), [[id, 'child'], [other, 'root']]);

    const file = base + '/files/index.html';
    const original = await (await app.request(file)).json();
    assert.equal((await app.request(file, {
      method: 'PUT', body: deep.toString(), headers: { 'Content-Type': 'text/plain', 'If-Match': original.version },
    })).status, 400);
    assert.equal((await post(base + '/file-mutations/batch', {
      files: [{ path: 'index.html', content: deep.toString() }],
    })).status, 400);
    const current = await (await app.request(file)).json();
    const scene = await (await app.request(base + '/files/' + encodeURIComponent(child))).json();
    assert.deepEqual(Buffer.from(current.content), root);
    assert.deepEqual(Buffer.from(scene.content), deep);
    assert.equal(current.version, original.version);
    const edit = await post(base + '/text-edits/batch', {
      operations: [{ id: 'shorten', files: [{ path: child, baseVersion: scene.version, content: timed(1, 'OK') }] }],
    });
    assert.equal(edit.status, 200);
    for (const read of Object.values(reads)) assert.equal((await read()).status, 200);
  });

  it('keeps failed imported previews scoped to their project and allows opening another copy', async () => {
    const studio = 'https://studio.test';
    const { app } = fixture({ config: { APP_PUBLIC_ORIGIN: studio, PREVIEW_PUBLIC_ORIGIN: 'https://preview.test' } });
    const post = (url: string, data = {}) => app.request(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
    async function upload(index: string, child?: string) {
      const files = new Map([['index.html', Buffer.from(index)]]);
      if (child) files.set('compositions/scene.html', Buffer.from(child));
      const response = await app.request(apiUrl('project-archives/import'), {
        method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: new Uint8Array(buildProjectZip(files)),
      });
      assert.equal(response.status, 201);
      return (await response.json()).imported[0].projectId as string;
    }
    async function assertTooDeep(responses: Response[]) {
      for (const response of responses) {
        assert.equal(response.status, 400);
        const data = await response.json();
        assert.equal(data.code, 'INVALID_ARGUMENT');
        assert.equal(data.error, 'The project HTML is nested too deeply. Reduce the nesting and try again.');
      }
    }
    async function preview(id: string) {
      const grant = await post(studio + buildProjectApiPath(id, '/preview-token'));
      assert.equal(grant.status, 200);
      const url = new URL((await grant.json()).previewUrl);
      return app.request(url.href, { headers: { host: url.host } });
    }
    const healthy = await upload('<main data-composition-id="root" data-duration="3">Healthy</main>');
    const broken = await upload('<div data-composition-src="compositions/scene.html"></div>', '<!doctype html>');
    const deep = await upload('<div>'.repeat(10_000));
    const nested = await upload('<div>'.repeat(4_000));
    for (const id of [broken, deep]) {
      assert.equal((await post(apiUrl(`projects/${id}/open?view=editor`))).status, 200);
      const response = await preview(id);
      assert.equal(response.status, id === broken ? 500 : 400);
      assert.match(await response.clone().text(), /Preview failed to load/);
      assert.match(response.headers.get('cache-control') ?? '', /no-store/);
      const html = await response.text();
      assert.doesNotMatch(html, /call stack|documentElement/i);
      const script = parseHTMLContent(html).querySelector('script')?.textContent;
      assert.ok(script);
      const sent: unknown[] = [];
      runInNewContext(script, {
        URL, location: { href: 'https://preview.test/preview?pt=grant' },
        window: { parent: { postMessage(message: object, origin: string) { sent.push([{ ...message }, origin]); } } },
      });
      assert.deepEqual(sent, [[{ source: PREVIEW_BRIDGE_SOURCE, version: PREVIEW_BRIDGE_VERSION, projectId: id,
        token: 'grant', type: 'preview-build-failed' }, studio]]);
    }
    for (const id of [broken, deep, nested]) {
      const reason = id === broken ? /Check the root element/ : /nested too deeply/;
      const args = { action: 'export', projectIds: [id], requestId: randomUUID() };
      for (const check of [
        await app.request(buildProjectApiPath(id, '/lint?view=findings')),
        await post(apiUrl('project-archives/export'), args),
        await post(apiUrl('phase1/call'), { name: projectArchiveTool.name, arguments: args }),
      ]) {
        const data = await check.json();
        assert.equal(check.status, 400, JSON.stringify(data).slice(0, 200));
        assert.match(data.error, reason);
        assert.doesNotMatch(data.error, /call stack|documentElement/i);
      }
      const info = await app.request(buildProjectApiPath(id, '/info'));
      const timeline = await app.request(buildProjectApiPath(id, '/timeline'));
      const detail = await app.request(apiUrl('project?projectId=' + id));
      if (id === broken) {
        // A doctype-only child contributes no rows, but its host remains inspectable.
        assert.equal(info.status, 200);
        const metadata = await info.json();
        assert.equal(metadata.fileCount, 2);
        assert.equal(metadata.elements, 1);
        assert.equal(timeline.status, 200);
        const { tracks } = await timeline.json();
        assert.equal(tracks.length, 1);
        assert.equal(tracks[0].rows.length, 1);
        assert.equal(tracks[0].rows[0].sourceFile, 'compositions/scene.html');
        assert.equal(detail.status, 200);
        assert.deepEqual((await detail.json()).info, metadata);
      } else {
        await assertTooDeep([info, timeline, detail]);
      }
      const list = await app.request(apiUrl('projects'));
      assert.equal(list.status, 200);
      const ids = (await list.json()).projects.map((project: { id: string }) => project.id);
      assert.ok(ids.includes(healthy) && ids.includes(id));
      assert.equal((await post(apiUrl(`projects/${healthy}/open?view=editor`))).status, 200);
      assert.equal((await app.request(apiUrl('project?projectId=' + healthy))).status, 200);
      const good = await preview(healthy);
      assert.equal(good.status, 200);
      assert.match(await good.text(), /Healthy/);
      assert.equal((await app.request(buildProjectApiPath(healthy, '/lint'))).status, 200);
      assert.equal((await app.request(healthPaths.live)).status, 200);
    }
    // The media leaf used to reach a regular expression with almost no stack left.
    for (const depth of [MAX_COMPOSITION_DEPTH + 1, 1_642, 1_647, 2_000]) {
      const rows = '<main data-composition-id="scene">' + '<div data-start="0" data-duration="1">'.repeat(depth) +
        '<img src="a.png" data-start="0" data-duration="1">' + '</div>'.repeat(depth) + '</main>';
      for (const id of [
        await upload(rows),
        await upload('<div data-composition-src="compositions/scene.html"></div>', rows),
      ]) {
        await assertTooDeep([
          await app.request(buildProjectApiPath(id, '/info')),
          await app.request(buildProjectApiPath(id, '/timeline')),
          await app.request(apiUrl('project?projectId=' + id)),
          await app.request(buildProjectApiPath(id, '/lint?view=findings')),
          await post(apiUrl('project-archives/export'), { projectIds: [id] }),
        ]);
        assert.equal((await preview(id)).status, 400);
        assert.equal((await app.request(healthPaths.live)).status, 200);
        assert.equal((await app.request(apiUrl('project?projectId=' + healthy))).status, 200);
      }
    }
    const ordinary = await upload('<div data-composition-id="root"></div>');
    const lint = await app.request(buildProjectApiPath(ordinary, '/lint'));
    assert.equal(lint.status, 200);
    assert.ok((await lint.json()).errorCount > 0);
    assert.equal((await post(apiUrl('project-archives/export'), { projectIds: [ordinary] })).status, 200);
  });
}
