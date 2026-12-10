import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { serialize } from 'node:v8';
import { NON_ENGLISH_LOCALES } from './src/i18n/manifest.ts';
import { buildLocaleDictionary } from './vite-i18n-plugin.ts';

/**
 * Serialize all merged non-English locale dictionaries once per Vitest run using
 * V8's binary format so per-file test setup can hydrate them in ~20ms directly
 * from disk instead of importing 110 virtual Vite modules per test file.
 */
export default function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'openmotion-vitest-i18n-'));
  const bundlePath = path.join(dir, 'locales.v8');
  const dictionaries = Object.fromEntries(
    NON_ENGLISH_LOCALES.map(locale => [locale, buildLocaleDictionary(locale)]),
  );
  writeFileSync(bundlePath, serialize(dictionaries));
  process.env.OM_VITEST_I18N_BUNDLE = bundlePath;
  return () => {
    delete process.env.OM_VITEST_I18N_BUNDLE;
    rmSync(dir, { recursive: true, force: true });
  };
}
