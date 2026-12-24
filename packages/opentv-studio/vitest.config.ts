import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Run DOM hook tests with the repository's Vitest and the same aliases as the web app.
export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./web/src', import.meta.url)),
      '@shared': fileURLToPath(new URL('../opentv-shared', import.meta.url)),
    },
  },
  test: { include: ['packages/opentv-studio/tests/dom/*.test.ts'], environment: 'jsdom' },
});
