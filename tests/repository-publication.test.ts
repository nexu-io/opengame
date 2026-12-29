import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { GameProjects } from '../game-projects.ts';
import { TemplateCatalog } from '../prism-templates.ts';
import { mediaDigest } from '../shared/repository-media.ts';
import { gameBundleUrl, hostedHtmlOrigin } from '../shared/hosted-game-templates.ts';
import { buildGameTemplateBundles } from '../scripts/game-template-publication.ts';
import { prepareMediaCleanup } from '../scripts/repository-media-publication.ts';
import { applyCleanup, assertPublicationContext, commitPublishedCleanup, gameCleanupChanges, openCleanupPullRequest, repositoryTree } from '../scripts/publish-repository-assets.ts';
import { publishTemplateCatalog } from '../.github/scripts/publish-template-catalog.mjs';

test('only merged main pushes can publish and cleanup; contributor and manual entries cannot', () => {
  const env = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push', GITHUB_REPOSITORY: 'nexu-io/opengame', GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: 'nexu-io/opengame/.github/workflows/publish-template-catalog.yml@refs/heads/main' };
  assert.doesNotThrow(() => assertPublicationContext(env));
  for (const change of [{ GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_EVENT_NAME: 'workflow_dispatch' },
    { GITHUB_REF: 'refs/heads/cloud/main' }, { GITHUB_REPOSITORY: 'contributor/opengame' }, { GITHUB_WORKFLOW_REF: 'other.yml' }]) {
    assert.throws(() => assertPublicationContext({ ...env, ...change }));
  }
});

test('the automatic workflow combines publications and keeps cleanup inside branch protection', async () => {
  const workflow = await readFile(new URL('../.github/workflows/publish-template-catalog.yml', import.meta.url), 'utf8');
  assert.match(workflow, /push:\n    branches: \[main\]/);
  assert.doesNotMatch(workflow, /workflow_dispatch|pull_request_target/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.match(workflow, /token: \$\{\{ secrets.OPENGAME_MEDIA_MAINTAINER_TOKEN \}\}/);
  assert.match(workflow, /node scripts\/publish-repository-assets.ts/);
  assert.match(workflow, /MOTION_R2_BUCKET: \$\{\{ vars\.OPENGAME_R2_BUCKET \}\}/);
  assert.match(workflow, /lfs: false/);
  const publisher = await readFile(new URL('../scripts/publish-repository-assets.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(publisher, /mergeCleanupPullRequest|\/merge\b|enablePullRequestAutoMerge/);
  assert.equal(publisher.match(/await publishTemplateCatalog\(/g)?.length, 1);
  assert.match(publisher, /upload: async \(\) => \{\s*const previews = await publishStudioPreviews\(root, storage, \{ hydrateMissingLfs: true \}\)/);
  assert.match(workflow, /if: steps\.publication\.outputs\.source_sha == github\.sha/);
  assert.match(workflow, /name: game-templates-\$\{\{ steps\.publication\.outputs\.source_sha \}\}/);
  for (const file of ['prepare-pr-media.yml', 'publish-game-templates.yml']) {
    await assert.rejects(readFile(new URL('../.github/workflows/' + file, import.meta.url)), { code: 'ENOENT' });
  }
});

async function fixture(context: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(path.join(tmpdir(), 'opengame-publication-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const git = (args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false',
    '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'filter.lfs.process=', '-c', 'filter.lfs.clean=', '-c', 'filter.lfs.required=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
  git(['init', '-q']);
  const save = async (name: string, content: string | Buffer) => {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), content);
  };
  const prefix = 'library/templates/catalog/motion-fixture/';
  const mediaPath = 'assets/lfs/poster.webp';
  const bytes = Buffer.alloc(100_001, 42), sha256 = mediaDigest(bytes);
  const html = `<img src="${mediaPath}">`;
  const mdBytes = Buffer.from('# Guide');
  const mdSha = mediaDigest(mdBytes);
  const mdUrl = `https://r.open-design.ai/files/${mdSha}`;
  const htmlBytes = Buffer.from(html);
  const htmlSha = mediaDigest(htmlBytes);
  const manifestFiles = [{ path: 'motion.md', bytes: mdBytes.length, sha256: mdSha },
    { path: 'preview.html', bytes: htmlBytes.length, sha256: htmlSha },
    { path: mediaPath, bytes: bytes.length, sha256 }];
  const entryFiles = [
    { path: 'motion.md', mimeType: 'text/markdown', bytes: mdBytes.length, sha256: mdSha, url: mdUrl },
    { path: 'preview.html', mimeType: 'text/html', bytes: htmlBytes.length, sha256: htmlSha, url: `https://r.open-design.ai/files/${htmlSha}` },
    { path: mediaPath, mimeType: 'image/webp', bytes: bytes.length, sha256, url: `https://r.open-design.ai/files/${sha256}` },
  ];
  const record = { templateId: 'motion-fixture', entry: { templateId: 'motion-fixture', original: { templateName: 'Fixture' }, files: entryFiles }, locales: { en: {} }, localMedia: { poster: mediaPath } };
  await save(prefix + 'template.json', JSON.stringify(record));
  await save(prefix + 'TEMPLATE.md', '# Usage');
  await save(prefix + 'source/motion.md', mdBytes);
  await save(prefix + 'source/preview.html', html);
  await save(prefix + 'source/manifest.json', JSON.stringify({ files: manifestFiles }));
  await save(prefix + 'source/' + mediaPath, `version https://git-lfs.github.com/spec/v1\noid sha256:${sha256}\nsize ${bytes.length}\n`);
  await save('library/templates/catalog/catalog.json', JSON.stringify({ schemaVersion: 1, templateIds: ['motion-fixture'], publication: { defaultLocale: 'en', locales: ['en'] } }));
  await save('.gitattributes', 'library/templates/catalog/*/source/assets/lfs/** filter=lfs diff=lfs merge=lfs -text\n');
  await save('repository-media.json', '{"schemaVersion":1,"files":[]}');
  for (const id of ['arcade', 'tidebreaker']) {
    await save(`templates/games/${id}/game.json`, JSON.stringify({ id, title: id, description: 'Fixture', genre: 'casual', status: 'published', cover: 'cover.webp' }));
    await save(`templates/games/${id}/cover.webp`, 'cover');
    await save(`templates/games/${id}/index.html`, '<script src="game.js"></script>');
    await save(`templates/games/${id}/game.js`, 'document.title = "Playable";');
    await save(`templates/games/${id}/LICENSE`, 'Fixture license');
  }
  git(['add', '.']); git(['commit', '-qm', 'Source assets']);
  const sourceSHA = git(['rev-parse', 'HEAD']);
  return { root, git, save, prefix, mediaPath, bytes, sourceSHA };
}

test('LFS images and template hashes survive cleanup and serve through the shared consumer', async context => {
  const state = await fixture(context);
  const tree = await repositoryTree(state.root);
  const plan = await prepareMediaCleanup({ head: tree, base: [], sourceSHA: state.sourceSHA }, async file => Buffer.from(execFileSync('git', ['cat-file', 'blob', file.sha], { cwd: state.root })));
  assert.equal(plan.media.length, 1);
  assert.equal(plan.media[0].bytes, state.bytes.length);
  const commit = await commitPublishedCleanup(state.root, state.sourceSHA, plan.changes, async args => state.git(args));
  assert.notEqual(commit, state.sourceSHA);
  assert.equal(state.git(['rev-parse', 'HEAD^']), state.sourceSHA);
  assert.match(state.git(['show', `${state.sourceSHA}:${state.prefix}source/${state.mediaPath}`]), /git-lfs/);
  const cleanedRecord = JSON.parse(await readFile(path.join(state.root, state.prefix, 'template.json'), 'utf8'));
  const cleanedManifest = JSON.parse(await readFile(path.join(state.root, state.prefix, 'source/manifest.json'), 'utf8'));
  const mdEntry = cleanedRecord.entry.files.find((file: any) => file.path === 'motion.md');
  assert.equal(mdEntry.mimeType, 'text/markdown');
  assert.equal(mdEntry.url, `https://r.open-design.ai/files/${mediaDigest(Buffer.from('# Guide'))}`);
  const previewEntry = cleanedRecord.entry.files.find((file: any) => file.path === 'preview.html');
  const previewManifest = cleanedManifest.files.find((file: any) => file.path === 'preview.html');
  assert.equal(previewEntry.mimeType, 'text/html');
  assert.equal(previewEntry.url, undefined);
  assert.equal(previewEntry.bytes, previewManifest.bytes);
  assert.equal(previewEntry.sha256, previewManifest.sha256);
  const treeAfter = await repositoryTree(state.root);
  assert.equal((await prepareMediaCleanup({ head: treeAfter, base: [], sourceSHA: commit }, async file => Buffer.from(execFileSync('git', ['cat-file', 'blob', file.sha], { cwd: state.root })))).changes.length, 0);
  let downloads = 0;
  const catalog = new TemplateCatalog(path.join(state.root, 'workspace'), { source: 'repository', repositoryRoot: path.join(state.root, 'library/templates/catalog'), fetch: async url => {
    assert.equal(String(url), plan.media[0].url); downloads++;
    return new Response(new Uint8Array(state.bytes));
  } });
  assert.equal((await catalog.page()).items[0].posterUrl, plan.media[0].url);
  assert.equal(downloads, 0);
  assert.deepEqual(await catalog.sourceFile('motion-fixture', state.mediaPath), state.bytes);
  assert((await catalog.sourceFile('motion-fixture', 'preview.html')).toString().includes(plan.media[0].url));
  const objects = new Map<string, Buffer>([[new URL(plan.media[0].url).pathname.slice(1), state.bytes]]);
  const fetcher = async (url: string | URL | Request) => {
    const bytes = objects.get(new URL(String(url)).pathname.slice(1));
    return bytes ? new Response(new Uint8Array(bytes)) : new Response(null, { status: 404 });
  };
  await publishTemplateCatalog(state.root, { commit, endpoint: 'https://test.r2.cloudflarestorage.com', bucket: 'test-media', fetcher,
    run: async (_command: string, args: string[]) => {
      if (args.includes('list-objects-v2')) return '{}';
      objects.set(args[args.indexOf('--key') + 1], await readFile(args[args.indexOf('--body') + 1]));
      return '{}';
    },
  });
  const hosted = new TemplateCatalog(path.join(state.root, 'hosted-workspace'), { source: 'hosted', fetch: fetcher });
  assert.equal((await hosted.page()).items[0].posterUrl, plan.media[0].url);
  assert.deepEqual(await hosted.sourceFile('motion-fixture', state.mediaPath), state.bytes);
  assert((await hosted.sourceFile('motion-fixture', 'preview.html')).toString().includes(plan.media[0].url));
});

test('cleaned games keep offline cards and licenses while play and remix use verified R2 bytes', async context => {
  const state = await fixture(context), archives = new Map<string, Buffer>();
  const root = path.join(state.root, 'templates/games');
  for (const file of ['.gitattributes', 'publish/record.json', 'trailer/source.mp4']) await state.save(`templates/games/arcade/${file}`, 'Retained source');
  state.git(['add', '.']); state.git(['commit', '-qm', 'Keep publication records']);
  const games = await buildGameTemplateBundles(root, async (lock, bytes) => { archives.set(gameBundleUrl(lock.sha256), bytes); });
  const changes = await gameCleanupChanges(state.root, await repositoryTree(state.root), games);
  assert(changes.some(change => change.path === 'templates/game-downloads.json'));
  assert(!changes.some(change => change.path.startsWith('templates/games/tidebreaker/')));
  await applyCleanup(state.root, changes);
  for (const file of ['.gitattributes', 'publish/record.json', 'trailer/source.mp4']) assert.equal(await readFile(path.join(root, 'arcade', file), 'utf8'), 'Retained source');
  assert.equal(await readFile(path.join(root, 'arcade/LICENSE'), 'utf8'), 'Fixture license');
  await assert.rejects(readFile(path.join(root, 'arcade/index.html')), { code: 'ENOENT' });
  let requests = 0, corrupt = true;
  context.mock.method(globalThis, 'fetch', async url => {
    requests++;
    const bytes = archives.get(String(url)); assert(bytes);
    return new Response(new Uint8Array(corrupt ? Buffer.alloc(bytes.length) : bytes));
  });
  const studio = new GameProjects(path.join(state.root, 'workspace'), root);
  assert((await studio.catalog()).games.some(game => game.id === 'arcade'));
  assert.equal((await studio.staticFile('arcade', 'cover.webp')).data.toString(), 'cover');
  assert.equal(requests, 0);
  await assert.rejects(studio.staticFile('arcade', 'index.html'), /Could not download/);
  corrupt = false;
  assert.match((await studio.staticFile('arcade', 'index.html')).data.toString(), /game.js/);
  const requestCount = requests;
  const remixed = await studio.remix('arcade');
  assert.match((await studio.read(remixed.game.id, 'game.js')).content, /Playable/);
  assert.equal(requests, requestCount);
  assert.deepEqual(await gameCleanupChanges(state.root, await repositoryTree(state.root), games), []);
});

test('hosted card-only cover edit reconciles zip bundle and preserves unedited html-format entries in game-downloads.json', async context => {
  const state = await fixture(context), archives = new Map<string, Buffer>();
  const root = path.join(state.root, 'templates/games');
  const initialGames = await buildGameTemplateBundles(root, async (lock, bytes) => { archives.set(gameBundleUrl(lock.sha256), bytes); });
  const initialChanges = await gameCleanupChanges(state.root, await repositoryTree(state.root), initialGames);
  await applyCleanup(state.root, initialChanges);

  const htmlBytes = Buffer.from('<!doctype html><title>Single File</title><canvas></canvas>');
  const htmlSha = mediaDigest(htmlBytes);
  const htmlUrl = `${hostedHtmlOrigin}/files/${htmlSha}`;
  const htmlLock = { sha256: htmlSha, bytes: htmlBytes.length, format: 'html' as const, url: htmlUrl };
  archives.set(htmlUrl, htmlBytes);
  await state.save('templates/games/single-file-html/game.json', JSON.stringify({
    id: 'single-file-html', title: 'Single File', description: 'Fixture', genre: 'casual', status: 'published',
    cover: `${hostedHtmlOrigin}/files/${'a'.repeat(64)}`,
  }));
  const indexPath = path.join(state.root, 'templates/game-downloads.json');
  const baselineIndex = JSON.parse(await readFile(indexPath, 'utf8'));
  baselineIndex.games['single-file-html'] = htmlLock;
  await state.save('templates/game-downloads.json', JSON.stringify(baselineIndex, null, 2) + '\n');
  state.git(['add', '-A']); state.git(['commit', '-qm', 'Hosted card-only baseline with html template']);
  const oldLock = JSON.parse(await readFile(indexPath, 'utf8')).games.arcade;
  assert.equal(oldLock.sha256, initialGames.arcade.sha256);

  await state.save('templates/games/arcade/cover.webp', 'updated-hosted-cover');
  state.git(['add', 'templates/games/arcade/cover.webp']); state.git(['commit', '-qm', 'Update hosted cover']);
  context.mock.method(globalThis, 'fetch', async url => {
    const bytes = archives.get(String(url));
    return bytes ? new Response(new Uint8Array(bytes)) : new Response(null, { status: 404 });
  });
  const reconciled = await buildGameTemplateBundles(root, async (lock, bytes) => {
    archives.set(gameBundleUrl(lock.sha256), bytes);
  }, { reconcileHostedCards: true, includeOffline: true });
  assert.notEqual(reconciled.arcade.sha256, oldLock.sha256);
  assert.equal(reconciled['single-file-html'].format, undefined, 'reconcileHostedCards still packs a ZIP for Prism delivery');
  const tree = await repositoryTree(state.root);
  const descriptor = { ...tree[0], path: 'templates/game-edits/arcade/edits.json' };
  assert.deepEqual(await gameCleanupChanges(state.root, [...tree, descriptor], reconciled), [],
    'a delivery-only cover change must not replace the pin verified by --check-edits');
  const coverChanges = await gameCleanupChanges(state.root, tree, reconciled);
  assert.deepEqual(coverChanges.map(change => change.path), ['templates/game-downloads.json']);
  const nextIndex = JSON.parse(Buffer.from(coverChanges[0].content!, 'base64').toString('utf8'));
  assert.deepEqual(nextIndex.games.arcade, reconciled.arcade);
  assert.deepEqual(nextIndex.games['single-file-html'], htmlLock);
  assert.equal(Object.hasOwn(nextIndex.games, 'tidebreaker'), false);
  await applyCleanup(state.root, coverChanges);
  assert.deepEqual(await gameCleanupChanges(state.root, await repositoryTree(state.root), reconciled), []);
});

test('cleanup PR retries reuse verified branch content without forcing or bypassing main', async () => {
  const source = 'a'.repeat(40), commit = 'b'.repeat(40), existing = 'c'.repeat(40);
  const commands: string[][] = [];
  const git = async (args: string[]) => {
    commands.push(args);
    if (args[0] === 'ls-remote') return `${existing}\trefs/heads/automation/r2-cleanup-${source}`;
    if (args[0] === 'rev-parse') return args[1].endsWith('^{tree}') ? 'tree' : source;
    return '';
  };
  const pull = await openCleanupPullRequest(source, async () => commit, git, 'test-token', async url => Response.json(String(url).includes('state=open') ? [] : [{ number: 42, html_url: 'https://github.com/nexu-io/opengame/pull/42', state: 'open' }]));
  assert.equal(pull?.commit, existing);
  assert(!commands.some(command => command[0] === 'push'));
  await assert.rejects(openCleanupPullRequest(source, async () => commit, git, 'test-token', async url => Response.json(String(url).includes('state=open') ? [] : [{ number: 42, state: 'closed' }])), /was closed/);
});

test('cleanup creates a PR for manual QA review and stops', async () => {
  const source = 'a'.repeat(40), commit = 'b'.repeat(40);
  const calls: string[] = [];
  await openCleanupPullRequest(source, async () => commit, async () => '', 'test-token', async (url, options) => {
    calls.push(`${options?.method} ${String(url).split('?')[0]}`);
    if (options?.method === 'GET') return Response.json([]);
    const body = JSON.parse(String(options?.body));
    assert.equal(body.base, 'main');
    assert.match(body.body, /merge this PR manually/);
    return Response.json({ number: 42, html_url: 'https://github.com/nexu-io/opengame/pull/42' });
  });
  const pulls = 'https://api.github.com/repos/nexu-io/opengame/pulls';
  assert.deepEqual(calls, [`GET ${pulls}`, `GET ${pulls}`, `POST ${pulls}`]);
});

test('a pending cleanup for an older main skips all branch work and returns its summary link', async () => {
  const head = { ref: 'automation/r2-cleanup-old', sha: 'b'.repeat(40), repo: { full_name: 'nexu-io/opengame' } };
  const pending = { number: 42, html_url: 'https://github.com/nexu-io/opengame/pull/42', state: 'open', base: { ref: 'main' }, head };
  const others = [
    { ...pending, state: 'closed' },
    { ...pending, base: { ref: 'other' } },
    { ...pending, head: { ...head, repo: { full_name: 'fork/opengame' } } },
    { ...pending, head: { ...head, repo: null } },
    { ...pending, head: { ...head, ref: 'feature/automation/r2-cleanup-old' } },
  ].map(pr => ({ ...pr, html_url: 'unrelated' }));
  let pages = 0;
  const unexpected = async () => assert.fail('must not prepare or push a cleanup branch');
  const result = await openCleanupPullRequest('a'.repeat(40), unexpected, unexpected, 'test-token', async (url, options) => {
    assert.equal(options?.method, 'GET');
    assert.equal(new URL(String(url)).search, `?state=open&base=main&per_page=100&page=${++pages}`);
    return Response.json(pages === 1 ? Array(20).fill(others).flat() : [pending]);
  });
  assert.equal(pages, 2);
  assert.equal(result?.html_url, pending.html_url);
  assert.equal(result?.commit, head.sha);
});

test('after cleanup merges the next run recomputes changes without pushing an empty branch', async () => {
  const source = 'a'.repeat(40);
  let prepared = false;
  const result = await openCleanupPullRequest(source, async () => {
    prepared = true;
    return source;
  }, async () => assert.fail('no branch needed'), 'test-token', async () => Response.json([]));
  assert(prepared);
  assert.equal(result, undefined);
});
