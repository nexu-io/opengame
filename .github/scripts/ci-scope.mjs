import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { checkDocument } from '../../scripts/check-readme-resources.mjs';
import { validateMediaManifest } from '../../shared/repository-media.ts';

const presentationDocs = new Set([
  'README.md', 'README.zh-CN.md', 'README.REVERSE-ENGINEERING.md',
  'docs/README.md', 'docs/README.zh-CN.md', 'docs/README.ja.md',
]);

const nonProductMetadata = file => (
  file === '.github/CODEOWNERS'
  || file === '.github/PULL_REQUEST_TEMPLATE.md'
  || file.startsWith('.github/ISSUE_TEMPLATE/')
  || file.startsWith('.github/PULL_REQUEST_TEMPLATE/')
  || file === 'CONTRIBUTING.md'
  || file === 'CONTRIBUTING.zh-CN.md'
  || file === 'CHANGELOG.md'
  || file === 'LICENSE'
);

const gamePackagePath = file => (
  file.startsWith('packages/game/')
  || file.startsWith('studio/src/motion/game/')
  || file.startsWith('studio/src/super-agent/gamePublish/')
  || file.startsWith('studio/src/router/')
  || file === 'studio/package.json'
  || file === 'studio/vite.config.ts'
  || file === 'studio/tsconfig.json'
  || file.startsWith('shared/')
  || file === 'package.json'
  || file === 'package-lock.json'
  || file === 'tsconfig.json'
  || file === '.node-version'
  || file === 'scripts/warp-npm-ci.mjs'
  || file === 'scripts/cloud-npm-ci.sh'
  || file === '.github/workflows/ci.yml'
  || file === '.github/scripts/ci-scope.mjs'
);

// Strictly isolated OpenTV surfaces (enforced on every PR by tests/opentv-architecture-boundary.test.ts).
// Excludes packages/opentv-contracts/ because OpenGame MCP (src/mcp/pilot-tv-kernel.ts) imports it.
const opentvOnlyPath = file => (
  file.startsWith('services/opentv-api/')
  || file.startsWith('packages/opentv-studio/')
  || file.startsWith('packages/opentv-shared/')
);

// Cloud OpenDesign / OpenTV / SuperAgent Studio surfaces that are fully validated by Source checks
// (typecheck:studio, typecheck:backend, typecheck:cloud, typecheck:opentv:cloud, test:opentv:cloud,
// full test:studio, design:test) and do not impact OpenGame local/CLI/game-engine runtime regressions.
const cloudStudioOnlyPath = file => (
  opentvOnlyPath(file)
  || file.startsWith('packages/opentv-contracts/')
  || file.startsWith('services/opendesign-api/')
  || file.startsWith('packages/opendesign-studio/')
  || file.startsWith('packages/opendesign-contracts/')
  || file.startsWith('packages/opendesign-cloud/')
  || file === 'shared/tv-studio-host.ts'
  || file === 'shared/tv-capabilities.ts'
  || file.startsWith('studio/src/opendesign/')
  || file.startsWith('studio/src/design/')
  || (file.startsWith('studio/src/super-agent/') && !file.startsWith('studio/src/super-agent/gamePublish/'))
  || file.startsWith('studio/src/i18n/')
  || file === 'studio/src/motion/AssetDesignCover.tsx'
  || file === 'studio/src/motion/StudioProjectsSection.tsx'
  || file === 'studio/src/motion/studioProjects.css'
  || file === 'studio/src/motion/TvStudioPage.tsx'
  || file === 'studio/src/pages/TvStudioPage.tsx'
  || file === 'studio/src/pages/__tests__/tvStudioHost.test.ts'
  || /^tests\/cloud\/(?:tv|opendesign)-[^/]+\.test\.[cm]?[jt]sx?$/.test(file)
  || file === 'docs/design-system.md'
  || file === 'AGENTS.md'
);

const windowsShimPath = file => (
  file.startsWith('gateway/')
  || file.startsWith('shared/')
  || file.startsWith('tracking/')
  || file === 'tests/agent-cmd-shim.test.ts'
  || file === 'package.json'
  || file === 'package-lock.json'
  || file === '.node-version'
  || file === '.github/workflows/ci.yml'
  || file === '.github/scripts/ci-scope.mjs'
);

const dockerSmokePath = file => (
  file.startsWith('deploy/')
  || file === 'package.json'
  || file === 'package-lock.json'
  || file === 'server.ts'
  || file === 'preview.ts'
  || file === 'game-projects.ts'
  || file === 'scripts/warp-npm-ci.mjs'
  || file === 'scripts/cloud-npm-ci.sh'
  || file === 'scripts/runtime-lock.json'
  || file === '.github/workflows/ci.yml'
  || file === '.github/scripts/ci-scope.mjs'
  || file.startsWith('tests/compose-chromium-sandbox.')
  || /(?:^|\/)(?:[^/]*(?:chromium|sandbox|browser|playtest)[^/]*)\.[cm]?[jt]sx?$/i.test(file)
);

export function classifyChanges(files) {
  const productFiles = files.filter(file => !file.startsWith('templates/games/') && file !== 'templates/game-sdk-baseline.json');
  const activeProductFiles = productFiles.filter(file => !presentationDocs.has(file) && !nonProductMetadata(file));
  const opentvOnly = activeProductFiles.length > 0 && activeProductFiles.every(opentvOnlyPath);
  const full = files.length === 0 || (activeProductFiles.length > 0 && !opentvOnly);
  const opengameRuntime = full && (files.length === 0 || !activeProductFiles.every(cloudStudioOnlyPath));
  return {
    full,
    opentvOnly,
    opengameRuntime,
    maintainability: files.length === 0 || productFiles.some(file =>
      /\.[cm]?[jt]sx?$/.test(file) || /(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/.test(file)
      || ['package.json', 'package-lock.json', 'knip.json'].includes(file) || file.startsWith('.github/maintainability/')
      || file === '.github/workflows/ci.yml'),
    documents: files.filter(file => presentationDocs.has(file)),
    gameRules: files.some(file => /^templates\/games\/.*\.(?:html?|[cm]?js|ts)$/.test(file)),
    dockerSmoke: full && (files.length === 0 || files.some(dockerSmokePath)),
    gamePackage: full && (files.length === 0 || files.some(gamePackagePath)),
    windowsShim: full && (files.length === 0 || files.some(windowsShimPath)),
  };
}

export function documentationContract(text) {
  const protectedLines = [];
  let fence = '';
  let section = 0;
  for (const line of text.split('\n')) {
    const heading = !fence && line.match(/^(#{1,6})\s+(.*)/);
    if (heading && heading[1].length <= section) section = 0;
    if (heading && /install|setup|quick.?start|安装|快速开始|インストール|セットアップ/i.test(heading[2])) section = heading[1].length;
    const marker = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence || marker || section || /install|setup|\b(?:npm|npx|curl|powershell)\b/i.test(line)) protectedLines.push(line);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = '';
    }
  }
  return protectedLines.join('\n');
}

export async function checkDocs(files) {
  const media = validateMediaManifest(JSON.parse(await readFile('repository-media.json', 'utf8')));
  for (const file of files) {
    if (!presentationDocs.has(file)) throw new Error(`Not a presentation document: ${file}`);
    await checkDocument(file, new Set(media.files.map(entry => entry.url)),
      new Map(media.files.map(entry => [entry.url, entry.bytes])));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--check-docs') {
    await checkDocs(JSON.parse(process.env.CHANGED_DOCS));
  } else {
    let scope = classifyChanges([]);
    const base = process.env.GITHUB_EVENT_NAME === 'pull_request'
      ? execFileSync('git', ['rev-parse', 'HEAD^1'], { encoding: 'utf8' }).trim()
      : process.env.BASE_SHA;
    if (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch' && /^[a-f0-9]{40}$/.test(base ?? '') && !/^0+$/.test(base)) {
      const available = spawnSync('git', ['cat-file', '-e', `${base}^{commit}`]).status === 0;
      const files = available ? execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', base, 'HEAD'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
        .split('\0').filter(Boolean) : [];
      scope = classifyChanges(files);
      const initialFull = scope.full;
      if (!scope.full) {
        for (const file of scope.documents) {
          const previous = spawnSync('git', ['show', `${base}:${file}`], { encoding: 'utf8' });
          const current = await readFile(file, 'utf8').catch(error => {
            if (error.code === 'ENOENT') return '';
            throw error;
          });
          if (previous.status !== 0 || documentationContract(previous.stdout) !== documentationContract(current)) scope.full = true;
        }
      }
      if (scope.full && !initialFull) {
        scope.opentvOnly = false;
        scope.opengameRuntime = true;
        scope.dockerSmoke = true;
        scope.gamePackage = true;
        scope.windowsShim = true;
      }
      if (!scope.full && scope.documents.length) execFileSync('git', ['diff', '--check', base, 'HEAD', '--', ...scope.documents], { stdio: 'inherit' });
    }
    if (process.env.GITHUB_EVENT_NAME !== 'pull_request' && (scope.full || scope.opentvOnly)) {
      scope.full = true;
      scope.opentvOnly = false;
      scope.opengameRuntime = true;
      scope.dockerSmoke = true;
      scope.gamePackage = true;
      scope.windowsShim = true;
    }
    for (const [key, value] of Object.entries(scope)) {
      appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${JSON.stringify(value)}\n`);
    }
    console.log(JSON.stringify(scope));
  }
}
