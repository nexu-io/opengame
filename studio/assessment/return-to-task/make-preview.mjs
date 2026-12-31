// Build the review-only variant and start the repository's local Studio runtime.
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { runtimeEnv } from '../../../shared/runtime-env.ts';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
process.chdir(repo);
// A clean checkout needs only the repository's pinned Node version and npm.
function npm(...args) {
  execFileSync('npm', args, { stdio: 'inherit', shell: process.platform === 'win32' });
}
function node(...args) {
  execFileSync(process.execPath, args, { stdio: 'inherit' });
}
if (!existsSync('node_modules/vite/package.json')) npm('ci', '--no-audit', '--no-fund');
runtimeEnv.set('sharedEditor', '0');
runtimeEnv.set('telemetry', '0');
runtimeEnv.set('trackingEnabled', '0');
// Each checkout must serve its own build even when another Studio preview is open.
const checkout = createHash('sha256').update(repo).digest('hex').slice(0, 12);
runtimeEnv.set('dataDir', path.join(tmpdir(), 'opendesign-return-' + checkout));
runtimeEnv.set('port', runtimeEnv.raw('port') || '4393');
if (!process.argv.includes('--reuse-build') || !existsSync('studio/build/index.html')) {
  // Same prerequisites and auxiliary bundles as build:studio. The extra mode
  // only applies to this Vite invocation and is never set in the user's shell.
  node('packages/game/src/locales/plugin.ts');
  npm('run', 'build:inline');
  npm('run', 'build:template-cards');
  node('node_modules/vite/bin/vite.js', 'build', '--config', 'studio/vite.config.ts', '--mode', 'design-assessment');
  node('scripts/build-browser-export.mjs');
  node('scripts/build-template-guide.mjs');
  node('scripts/build-local-edit.mjs');
}
const { openPreview } = await import('../../../preview.ts');
const result = await openPreview();
const url = new URL('/create/text-to-image?entry=workspace&previewGate=journey', result.previewUrl);
if (!result.ready || !result.editorReady || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  throw new Error('Local Studio is not ready.');
console.log('Open the local assessment in Chrome\n' + url.href);
