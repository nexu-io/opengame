import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { isMain } from '../shared/entry.ts';
import { lfsPointer } from '../shared/repository-template-catalog.ts';
import { mediaPath } from '../shared/repository-media.ts';
import type { GameBundle } from '../shared/hosted-game-templates.ts';
import { prepareMediaCleanup, publishMedia, type CleanupChange, type TreeFile } from './repository-media-publication.ts';
import { buildGameTemplateBundles, checkGameDownloadIndex, gameDeliveryManifest, includedGameBundlePath, offlineGame, planGameTemplates, publish, verifyPublicGameHead } from './game-template-publication.ts';
import { checkRepositoryStorage } from './check-repository-storage.ts';
import { checkTemplateLibrary } from './check-template-library.ts';
import { publishTemplateCatalog } from '../.github/scripts/publish-template-catalog.mjs';
import { publishStudioPreviews } from './publish-studio-previews.ts';

const execute = promisify(execFile);
const repository = 'nexu-io/opengame';
const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
type Git = (args: string[]) => Promise<string>;

export async function repositoryTree(root: string): Promise<TreeFile[]> {
  const { stdout } = await execute('git', ['ls-tree', '-rlz', 'HEAD'], { cwd: root, maxBuffer: 32 * 1024 * 1024 });
  return stdout.split('\0').filter(Boolean).map(entry => {
    const match = /^(\d+) (\w+) ([a-f0-9]+) +([\d-]+)\t([\s\S]+)$/.exec(entry);
    assert(match, 'Invalid Git tree entry');
    return { mode: match[1], type: match[2], sha: match[3], size: Number(match[4]), path: match[5] };
  });
}

const sameGameBundle = (left: GameBundle, right: GameBundle) =>
  left.sha256 === right.sha256 && left.bytes === right.bytes && left.format === right.format && left.url === right.url;

export async function gameCleanupChanges(root: string, files: TreeFile[], games: Record<string, GameBundle>): Promise<CleanupChange[]> {
  const templates = path.join(root, 'templates/games');
  const { sourceIds, hostedIds, hosted } = await planGameTemplates(templates);
  const changes: CleanupChange[] = [];
  let indexChanged = false;
  for (const id of sourceIds) {
    if (id === offlineGame) continue;
    assert(games[id], 'Missing verified game bundle: ' + id);
    const prefix = `templates/games/${id}/`;
    const card = JSON.parse(await readFile(path.join(root, prefix, 'game.json'), 'utf8'));
    const keep = new Set(['game.json']);
    if (card.cover && !/^(?:[a-z]+:|\/)/i.test(card.cover)) keep.add(mediaPath(card.cover));
    for (const file of files.filter(file => file.path.startsWith(prefix))) {
      const relative = file.path.slice(prefix.length);
      if (!includedGameBundlePath(relative) || keep.has(relative) || /(?:^|\/)(?:licen[cs]e|notice|copying|authors|credits)(?:[./_-]|$)/i.test(relative) || /\.md$/i.test(relative)) continue;
      changes.push({ path: file.path, content: null });
    }
    hosted[id] = games[id];
    indexChanged = true;
  }
  const editDescriptors = new Set(files.filter(file => file.path.startsWith('templates/game-edits/')).map(file => file.path));
  for (const id of hostedIds) {
    // Delivery ZIPs may include newer cards. Keep the original HTML or reproducible edit pin in Git.
    if (hosted[id].format === 'html' || editDescriptors.has(`templates/game-edits/${id}/edits.json`)) continue;
    const next = games[id];
    if (!next || sameGameBundle(hosted[id], next)) continue;
    hosted[id] = next;
    indexChanged = true;
  }
  if (changes.length || indexChanged) {
    const sorted = Object.fromEntries(Object.keys(hosted).sort().map(id => [id, hosted[id]]));
    changes.push({ path: 'templates/game-downloads.json', content: Buffer.from(json({ schemaVersion: 1, games: sorted })).toString('base64') });
  }
  return changes;
}

export async function applyCleanup(root: string, changes: CleanupChange[]) {
  for (const change of changes) {
    mediaPath(change.path);
    const target = path.join(root, change.path);
    if (change.content === null) await rm(target);
    else {
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, Buffer.from(change.content, 'base64'));
    }
  }
}

export async function publishBeforeCleanup(operations: {
  upload: () => Promise<void>;
  currentHead: () => Promise<string>;
  sourceSHA: string;
  cleanup: () => Promise<void>;
}) {
  await operations.upload();
  assert.equal(await operations.currentHead(), operations.sourceSHA, 'main advanced during publication; retry on its latest commit. Source files are retained.');
  await operations.cleanup();
}

export async function commitPublishedCleanup(root: string, sourceSHA: string, changes: CleanupChange[], git: Git) {
  if (!changes.length) return sourceSHA;
  await applyCleanup(root, changes);
  for (let index = 0; index < changes.length; index += 100) {
    await git(['add', '-A', '--', ...changes.slice(index, index + 100).map(change => change.path)]);
  }
  const storage = checkRepositoryStorage(root, sourceSHA, { finalTreeOnly: true });
  const errors = [...storage.errors, ...checkTemplateLibrary(root)];
  assert.deepEqual(errors, [], 'Published cleanup failed repository validation: ' + errors.join('\n'));
  await checkGameDownloadIndex(path.join(root, 'templates/games'));
  await git(['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
    '-c', 'commit.gpgSign=false', 'commit', '-m', 'chore: replace published assets with verified R2 references']);
  return git(['rev-parse', 'HEAD']);
}

export function assertPublicationContext(env: NodeJS.ProcessEnv) {
  assert.equal(env.GITHUB_ACTIONS, 'true', 'Publication runs only in the automatic main workflow');
  assert.equal(env.GITHUB_EVENT_NAME, 'push', 'Publication requires a push to main');
  assert.equal(env.GITHUB_REPOSITORY, repository);
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(env.GITHUB_WORKFLOW_REF, `${repository}/.github/workflows/publish-template-catalog.yml@refs/heads/main`);
}

const cleanupPrefix = 'automation/r2-cleanup-';
type CleanupPull = {
  number: number;
  html_url: string;
  state: string;
  base: { ref: string };
  head: { ref: string; sha: string; repo: { full_name: string } | null };
};

export async function openCleanupPullRequest(sourceSHA: string, prepareCommit: () => Promise<string>, git: Git, token: string, request = fetch) {
  const headers = { authorization: 'Bearer ' + token, accept: 'application/vnd.github+json', 'content-type': 'application/json' };
  const api = async (route: string, body?: object) => {
    const response = await request(`https://api.github.com/repos/${repository}/${route}`, {
      method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined,
      redirect: 'error', signal: AbortSignal.timeout(30_000),
    });
    assert(response.ok, `Cleanup PR request failed: HTTP ${response.status}`);
    return response.json();
  };
  for (let page = 1; ; page++) {
    const pulls = await api(`pulls?state=open&base=main&per_page=100&page=${page}`) as CleanupPull[];
    const pending = pulls.find(pr => pr.state === 'open' && pr.base.ref === 'main'
      && pr.head.repo?.full_name === repository && pr.head.ref.startsWith(cleanupPrefix));
    if (pending) {
      console.log(`Cleanup already pending: ${pending.html_url}`);
      return { number: pending.number, html_url: pending.html_url, commit: pending.head.sha };
    }
    if (pulls.length < 100) break;
  }

  let commit = await prepareCommit();
  if (commit === sourceSHA) return;
  const branch = cleanupPrefix + sourceSHA;
  const existing = (await git(['ls-remote', 'origin', `refs/heads/${branch}`])).split(/\s/)[0];
  if (existing) {
    await git(['fetch', 'origin', `refs/heads/${branch}`]);
    assert.equal(await git(['rev-parse', `${existing}^{tree}`]), await git(['rev-parse', `${commit}^{tree}`]), 'Existing cleanup branch has different changes; inspect its PR');
    assert.equal(await git(['rev-parse', `${existing}^`]), sourceSHA, 'Existing cleanup branch has a different parent');
    commit = existing;
  } else await git(['push', 'origin', `${commit}:refs/heads/${branch}`]);
  const pulls = await api(`pulls?state=all&head=nexu-io:${branch}&base=main`) as { number: number; html_url: string; state: string }[];
  assert(!pulls[0] || pulls[0].state === 'open', 'Cleanup PR was closed; inspect it before retrying');
  const pull = pulls[0] ?? await api('pulls', {
    title: 'chore: clean verified R2 source assets', head: branch, base: 'main',
    body: `Assets from ${sourceSHA} are uploaded to R2 and publicly hash-verified. This automated cleanup replaces source payloads with pinned download records and retains card metadata, covers and licenses.\n\nRepository, template and game-index checks pass before this PR is opened. QA must review and merge this PR manually after checks pass.`,
  }) as { number: number; html_url: string };
  console.log(`Cleanup PR: ${pull.html_url}`);
  return { ...pull, commit };
}

export async function publishRepositoryAssets(root: string, gameManifestPath?: string) {
  assertPublicationContext(process.env);
  const token = process.env.OPENGAME_MEDIA_MAINTAINER_TOKEN;
  assert(token, 'Configure OPENGAME_MEDIA_MAINTAINER_TOKEN for automatic cleanup PRs and CI');
  const git: Git = async args => (await execute('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: root, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })).stdout.trim();
  assert.equal(await git(['status', '--porcelain']), '', 'Require a clean main checkout');
  const sourceSHA = await git(['rev-parse', 'HEAD']);
  const currentHead = async () => (await git(['ls-remote', 'origin', 'refs/heads/main'])).split(/\s/)[0];
  assert.equal(await currentHead(), sourceSHA, 'Checkout the latest main before publication');
  const files = await repositoryTree(root);
  const read = async (file: TreeFile) => (await execute('git', ['cat-file', 'blob', file.sha], {
    cwd: root, encoding: 'buffer', maxBuffer: 51 * 1024 * 1024,
  })).stdout;
  const media = await prepareMediaCleanup({ head: files, base: [], sourceSHA }, read);
  const storage = { endpoint: process.env.MOTION_R2_ENDPOINT ?? '', bucket: process.env.MOTION_R2_BUCKET ?? '' };
  let games: Record<string, GameBundle> = {};
  let cleanupUrl: string | undefined;
  let catalog: Awaited<ReturnType<typeof publishTemplateCatalog>>;
  await publishBeforeCleanup({
    sourceSHA, currentHead,
    upload: async () => {
      const previews = await publishStudioPreviews(root, storage, { hydrateMissingLfs: true });
      console.log(`Verified ${previews.verifiedObjects} public objects for ${previews.previews} Studio previews.`);
      for (const lock of media.media) {
        const bytes = await readFile(path.join(root, lock.path));
        assert(!lfsPointer(bytes), 'Fetch Git LFS source before publication: ' + lock.path);
        await publishMedia(lock, bytes, storage);
      }
      const gameRoot = path.join(root, 'templates/games');
      games = await buildGameTemplateBundles(gameRoot, publish, {
        verifyHosted: verifyPublicGameHead, publishHostedEdits: true, includeOffline: true, reconcileHostedCards: true,
      });
      if (gameManifestPath && sourceSHA === process.env.GITHUB_SHA) {
        await writeFile(gameManifestPath, json(await gameDeliveryManifest(gameRoot, sourceSHA, games)));
      }
      catalog = await publishTemplateCatalog(root, { ...storage, commit: sourceSHA });
    },
    cleanup: async () => {
      const pull = await openCleanupPullRequest(sourceSHA, async () => {
        const gameChanges = await gameCleanupChanges(root, files, games);
        return commitPublishedCleanup(root, sourceSHA, [...media.changes, ...gameChanges], git);
      }, git, token);
      cleanupUrl = pull?.html_url;
    },
  });
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY,
    `Published and verified ${media.media.length} media files and ${Object.keys(games).length} game bundles.\n\nSource: ${sourceSHA}\nCleanup PR: ${cleanupUrl ?? 'None required'}\nCatalog: ${catalog.pointerUrl}\n`);
  return { sourceSHA, cleanupUrl, media: media.media.length, games: Object.keys(games).length, catalog };
}

if (isMain(import.meta.url)) {
  const result = await publishRepositoryAssets(process.cwd(), process.argv[2]);
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `source_sha=${result.sourceSHA}\n`);
  console.log(json(result));
}
