import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import type { Plugin } from 'vite';
import {
  languages, I18N_EXTENSION_SOURCES, I18N_NAMESPACES, LEGACY_ZH_EXTRA_SOURCE_KEYS,
  LEGACY_ZH_REVERSE_FILES, NON_ENGLISH_LOCALES, type I18nNamespace, type Message, type NonEnglishLocale,
} from '../../../../studio/src/i18n/manifest.ts';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const prefix = 'virtual:game-locale/';
type Dictionary = Record<string, Message>;
type Watch = (file: string) => void;

function workspaceKeys(watch: Watch) {
  const keys = new Set<string>(LEGACY_ZH_EXTRA_SOURCE_KEYS);
  for (const file of globSync([
    'packages/game/src/**/*.{ts,tsx}',
    'studio/src/{super-agent,motion/game,motion/gameAssetPreview,components/ui}/**/*.{ts,tsx}',
    'studio/src/components/{WebPublishPopover,GameShareStatsCard,WebPublishStatsStrip,StudioToast}.tsx',
    'studio/src/motion/ModelAssetPreview.tsx',
  ], { cwd: root })) {
    if (file.includes('.test.') || /\/(?:views|agent|feedback)-test-[^/]+\//.test(file)) continue;
    const path = resolve(root, file);
    watch(path);
    const source = ts.createSourceFile(file, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest);
    function visit(node: ts.Node) {
      if (ts.isStringLiteralLike(node)) keys.add(node.text);
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return keys;
}

// Read only the authored English singular forms, never the Studio runtime.
function singularForms(watch: Watch) {
  const path = resolve(root, 'studio/src/i18n/messages.ts');
  watch(path);
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest);
  const table = source.statements.filter(ts.isVariableStatement)
    .flatMap(item => item.declarationList.declarations)
    .find(item => ts.isIdentifier(item.name) && item.name.text === 'singular')?.initializer;
  if (!table || !ts.isObjectLiteralExpression(table)) throw new Error('Missing English singular message table');
  return Object.fromEntries(table.properties.map(property => {
    if (!ts.isPropertyAssignment(property) || !ts.isStringLiteral(property.name) || !ts.isStringLiteral(property.initializer)) {
      throw new Error('Expected literal singular messages');
    }
    return [property.name.text, property.initializer.text];
  }));
}

// Follow manifest order for overrides. Keep complete feature tables for dynamic
// publish steps, model labels, upload guidance and server-generated messages.
function dictionary(locale: NonEnglishLocale, keys: Set<string>, watch: Watch) {
  const selected = new Set<string>();
  const merged: Dictionary = {};
  function add(path: string, namespace: I18nNamespace, multi = false) {
    const file = resolve(root, path);
    watch(file);
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    const entries: Dictionary = multi ? raw[locale] ?? {} : raw;
    const whole = ['game', 'super-agent', 'settings', 'assets'].includes(namespace)
      || path.includes('/game-') || LEGACY_ZH_REVERSE_FILES.includes(path);
    for (const [key, value] of Object.entries(entries)) {
      merged[key] = value;
      if (whole || keys.has(key) || keys.has(key.replace(/ \([^)]+\)$/, ''))) selected.add(key);
    }
  }
  add(`studio/src/i18n/${locale}.json`, 'core');
  for (const source of I18N_EXTENSION_SOURCES) {
    if (source.kind === 'multi-locale-json') add(source.path, source.namespace, true);
    else if (source.kind === 'per-locale-dir') add(`${source.dir}/${locale}.json`, source.namespace);
    else add(locale === 'zh-CN' ? source.zhPath : source.othersPath, source.namespace, locale !== 'zh-CN');
  }
  return Object.fromEntries([...selected].map(key => [key, merged[key]]));
}

function reverseLabels(zh: Dictionary) {
  const reverse: Record<string, string> = {};
  const legacy = new Set<string>(LEGACY_ZH_EXTRA_SOURCE_KEYS);
  for (const file of LEGACY_ZH_REVERSE_FILES) {
    const entries = JSON.parse(readFileSync(resolve(root, file), 'utf8'))['zh-CN'];
    for (const key of Object.keys(entries ?? {})) legacy.add(key);
  }
  for (const key of legacy) {
    const value = zh[key];
    for (const text of typeof value === 'string' ? [value] : Object.values(value ?? {})) {
      if (text && text !== key) reverse[text] = key;
    }
  }
  return reverse;
}

export function gameLocalePlugin(): Plugin {
  let keys: Set<string> | undefined;
  return {
    name: 'game:locale-chunks',
    buildStart() { keys = undefined; },
    watchChange() { keys = undefined; },
    resolveId(id) {
      if (id.startsWith(prefix)) return '\0' + id;
    },
    load(id) {
      if (!id.startsWith('\0' + prefix)) return;
      const watch = (file: string) => this.addWatchFile(file);
      keys ??= workspaceKeys(watch);
      const spec = id.slice(prefix.length + 1);
      if (spec === 'catalog') {
        const zh = dictionary('zh-CN', keys, watch);
        const metadata = {
          languages, I18N_NAMESPACES, NON_ENGLISH_LOCALES, known: Object.keys(zh),
          reverse: reverseLabels(zh), singular: singularForms(watch),
        };
        const loaders = NON_ENGLISH_LOCALES.map(locale => `"${locale}": () => import("${prefix}${locale}")`);
        return `export const metadata = ${JSON.stringify(metadata)}; export const loaders = {${loaders.join(',')}};`;
      }
      const locale = NON_ENGLISH_LOCALES.find(value => value === spec);
      if (!locale) this.error('Unknown Game locale chunk');
      return 'export default ' + JSON.stringify(dictionary(locale, keys, watch));
    },
  };
}
