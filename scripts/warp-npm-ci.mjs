import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const mountedSdkDir = process.env.WARP_NPM_BUILD_DIR;
const privateDir = mountedSdkDir ?? path.join(process.env.RUNNER_TEMP, 'opengame-ci-npm');
const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
for (const name of ['pilot-sdk', 'shelf-sdk', 'auth-ui']) {
  lock.packages[`node_modules/@powerformer-internal/${name}`].resolved =
    pathToFileURL(path.join(privateDir, `${name}.tgz`)).href;
}

// npm gives shrinkwrap precedence. Keep the tracked lockfile intact for source and diff checks.
await writeFile('npm-shrinkwrap.json', JSON.stringify(lock), { flag: 'wx', mode: 0o600 });
let mountedCache;
try {
  if (mountedSdkDir) mountedCache = await mkdtemp(path.join(tmpdir(), 'opengame-ci-npm-'));
  const cache = mountedCache ?? path.join(privateDir, 'cache');
  const result = spawnSync('npm', ['ci', '--no-audit', '--no-fund', '--cache', cache, ...process.argv.slice(2)], {
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await rm('npm-shrinkwrap.json');
  const cleanupDir = mountedSdkDir ? mountedCache : privateDir;
  if (cleanupDir) await rm(cleanupDir, { recursive: true });
}
