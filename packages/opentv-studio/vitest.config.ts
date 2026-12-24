import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const resolveOpentvPackage = (pkg: string) => {
  const studioPath = fileURLToPath(new URL(`./node_modules/${pkg}`, import.meta.url));
  if (existsSync(studioPath)) return studioPath;
  return fileURLToPath(new URL(`../../services/opentv-api/node_modules/${pkg}`, import.meta.url));
};

// Run DOM hook tests with the repository's Vitest and the same aliases as the web app.
export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./web/src', import.meta.url)),
      '@shared': fileURLToPath(new URL('../opentv-shared', import.meta.url)),
      '@opendesignai/contracts': resolveOpentvPackage('@opendesignai/contracts'),
      '@opendesignai/shell-sdk': resolveOpentvPackage('@opendesignai/shell-sdk'),
    },
  },
  test: { include: ['packages/opentv-studio/tests/dom/*.test.ts'], environment: 'jsdom' },
});
