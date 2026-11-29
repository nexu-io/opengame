import { GAME_CLOUD_SECTIONS, isGameCloudSectionId, type GameCloudSectionId } from './cloudSections';

export type StudioDatabaseSubView = 'table' | 'schema' | 'json';
export type StudioDatabaseSubPage = 'overview' | 'sql-editor' | 'policies' | 'db-settings';

export type StudioNavigationTarget =
  | {
      kind: 'cloud';
      section: GameCloudSectionId;
      table?: string;
      view?: StudioDatabaseSubView;
      subpage?: StudioDatabaseSubPage;
    }
  | {
      kind: 'code';
      filePath?: string;
    }
  | { kind: 'publish' }
  | { kind: 'preview' }
  | { kind: 'trailer' };

export const OPEN_STUDIO_NAV_EVENT = 'openmotion:open-studio-nav';
export const PENDING_STUDIO_NAV_KEY = 'openmotion:pending-studio-nav';

const CLOUD_SECTION_ALIASES: Record<string, GameCloudSectionId> = {
  overview: 'overview',
  analytics: 'overview',
  dashboard: 'overview',
  cloud: 'overview',
  '概览': 'overview',
  '总览': 'overview',
  database: 'database',
  db: 'database',
  tables: 'database',
  sql: 'database',
  '数据库': 'database',
  '数据表': 'database',
  users: 'users',
  auth: 'users',
  players: 'users',
  accounts: 'users',
  '用户': 'users',
  '玩家': 'users',
  '认证': 'users',
  '账号': 'users',
  storage: 'storage',
  buckets: 'storage',
  '存储': 'storage',
  ai: 'ai',
  'agent-integrations': 'agent-integrations',
  integrations: 'agent-integrations',
  mcp: 'agent-integrations',
  cli: 'agent-integrations',
  functions: 'functions',
  'edge-functions': 'functions',
  'edge functions': 'functions',
  serverless: 'functions',
  '云函数': 'functions',
  '边缘函数': 'functions',
  '服务端': 'functions',
  security: 'security',
  rls: 'security',
  compliance: 'security',
  '安全': 'security',
  secrets: 'secrets',
  env: 'secrets',
  '密钥': 'secrets',
  '环境变量': 'secrets',
  runtime: 'runtime',
  'os & runtime': 'runtime',
  os: 'runtime',
  '运行时': 'runtime',
  usage: 'usage',
  billing: 'usage',
  '用量': 'usage',
  settings: 'settings',
  connection: 'settings',
  byok: 'settings',
  '设置': 'settings',
  '连接配置': 'settings',
};

const KNOWN_CLOUD_TABLES = new Set([
  'player_profiles',
  'game_saves',
  'leaderboard_scores',
  'game_runs',
  'game_rooms',
]);

function normalizeCloudSection(raw: string | undefined): GameCloudSectionId | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/^`|`$/g, '')
    .replace(/[（(][^）)]*[）)]/g, match => ` ${match.slice(1, -1)} `)
    .trim();
  const direct = cleaned.toLowerCase();
  if (isGameCloudSectionId(direct)) return direct;
  if (CLOUD_SECTION_ALIASES[direct]) return CLOUD_SECTION_ALIASES[direct];
  for (const part of cleaned.split(/[\s/]+/)) {
    const token = part.trim().toLowerCase();
    if (!token) continue;
    if (isGameCloudSectionId(token)) return token;
    if (CLOUD_SECTION_ALIASES[token]) return CLOUD_SECTION_ALIASES[token];
  }
  return null;
}

function normalizeDbView(raw: string | undefined): StudioDatabaseSubView | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().replace(/^`|`$/g, '').toLowerCase();
  if (lower === 'table' || lower === 'rows' || lower === 'data' || lower === '表格') return 'table';
  if (lower === 'schema' || lower === 'sql' || lower === 'copy sql' || lower === '表结构') return 'schema';
  if (lower === 'json') return 'json';
  return undefined;
}

function normalizeDbSubPage(raw: string | undefined): StudioDatabaseSubPage | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().replace(/^`|`$/g, '').toLowerCase();
  if (lower === 'sql-editor' || lower === 'sql_editor' || lower === 'sql' || lower === 'editor') return 'sql-editor';
  if (lower === 'policies' || lower === 'rls' || lower === 'rls-policies') return 'policies';
  if (lower === 'db-settings' || lower === 'database-settings' || lower === 'advanced') return 'db-settings';
  if (lower === 'overview') return 'overview';
  return undefined;
}

export function parseStudioNavigationHref(raw: string): StudioNavigationTarget | null {
  const trimmed = raw.trim();
  const match = /^(?:studio|openmotion):\/\/(?:studio\/)?(.+)$/i.exec(trimmed);
  if (!match) return null;
  const body = match[1];
  const [pathPart, queryPart = ''] = body.split('?', 2);
  const segments = pathPart.split('/').map(seg => {
    try {
      return decodeURIComponent(seg);
    } catch {
      return seg;
    }
  }).filter(Boolean);
  const root = (segments[0] || '').toLowerCase();
  const params = new URLSearchParams(queryPart);

  if (root === 'cloud' || root === 'more') {
    const rawSeg1 = (segments[1] ?? '').trim().toLowerCase();
    let section = normalizeCloudSection(segments[1] ?? params.get('section') ?? undefined) ?? 'overview';
    let subpage = normalizeDbSubPage(params.get('subpage') ?? undefined);
    if (!subpage && (rawSeg1 === 'sql' || rawSeg1 === 'sql-editor' || rawSeg1 === 'policies' || rawSeg1 === 'rls')) {
      section = 'database';
      subpage = normalizeDbSubPage(rawSeg1);
    }
    if (!subpage && segments[2] && !KNOWN_CLOUD_TABLES.has(segments[2].toLowerCase())) {
      subpage = normalizeDbSubPage(segments[2]);
    }
    const rawTable = params.get('table') ?? (segments[2] && KNOWN_CLOUD_TABLES.has(segments[2].toLowerCase()) ? segments[2] : undefined);
    const table = rawTable && KNOWN_CLOUD_TABLES.has(rawTable.toLowerCase()) ? rawTable.toLowerCase() : undefined;
    const view = normalizeDbView(params.get('view') ?? segments[3] ?? undefined);
    return {
      kind: 'cloud',
      section,
      ...(table ? { table } : {}),
      ...(view ? { view } : {}),
      ...(subpage ? { subpage } : {}),
    };
  }
  if (root === 'code') {
    const filePath = segments.length > 1 ? segments.slice(1).join('/') : (params.get('path') ?? undefined);
    return { kind: 'code', ...(filePath ? { filePath } : {}) };
  }
  if (root === 'publish') return { kind: 'publish' };
  if (root === 'preview') return { kind: 'preview' };
  if (root === 'trailer') return { kind: 'trailer' };
  return null;
}

export function formatStudioNavigationHref(target: StudioNavigationTarget): string {
  if (target.kind === 'cloud') {
    const params = new URLSearchParams();
    if (target.subpage) params.set('subpage', target.subpage);
    if (target.table) params.set('table', target.table);
    if (target.view) params.set('view', target.view);
    const qs = params.toString();
    return `studio://cloud/${target.section}${qs ? `?${qs}` : ''}`;
  }
  if (target.kind === 'code') {
    return target.filePath ? `studio://code/${target.filePath}` : 'studio://code';
  }
  return `studio://${target.kind}`;
}

export function studioNavigationIcon(target: StudioNavigationTarget): string {
  if (target.kind === 'cloud') {
    return GAME_CLOUD_SECTIONS.find(section => section.id === target.section)?.icon ?? 'cloud-line';
  }
  if (target.kind === 'code') return 'code-s-slash-line';
  if (target.kind === 'publish') return 'upload-2-line';
  if (target.kind === 'trailer') return 'film-line';
  return 'play-circle-line';
}

export function studioNavigationTooltip(target: StudioNavigationTarget): string {
  if (target.kind === 'cloud') {
    const sectionLabel = GAME_CLOUD_SECTIONS.find(section => section.id === target.section)?.label ?? target.section;
    const parts = ['Game Studio', 'Cloud', sectionLabel];
    if (target.subpage && target.subpage !== 'overview') {
      const subLabel = target.subpage === 'sql-editor'
        ? 'SQL editor'
        : target.subpage === 'policies'
          ? 'RLS policies'
          : 'Database settings';
      parts.push(subLabel);
    }
    if (target.table) parts.push(target.table);
    if (target.view) {
      const viewLabel = target.view === 'schema' ? 'Schema' : target.view === 'json' ? 'JSON' : 'Table';
      parts.push(viewLabel);
    }
    return parts.join(' → ');
  }
  if (target.kind === 'code') {
    return target.filePath ? `Game Studio → Code → ${target.filePath}` : 'Game Studio → Code';
  }
  if (target.kind === 'publish') return 'Game Studio → Publish';
  if (target.kind === 'trailer') return 'Game Studio → Trailer';
  return 'Game Studio → Preview';
}

/**
 * Matches explicit arrow-chained Studio navigation breadcrumbs written in prose, e.g.:
 * - `云端 (Cloud) → 设置 (Settings)`
 * - `Cloud → Database → `game_saves` → Schema → Copy SQL`
 * - `Cloud -> Functions`
 */
export const STUDIO_BREADCRUMB_RE_SOURCE =
  '(?:云端\\s*[（(]Cloud[）)]|Cloud\\s*[（(]云端[）)]|Cloud|云端)(?:\\s*(?:→|->)\\s*(?:`[^`\\n]{1,40}`|[A-Za-z0-9_\\u4e00-\\u9fff& -]{1,36}(?:\\s*[（(][A-Za-z0-9_\\u4e00-\\u9fff& -]{1,28}[）)])?)){1,4}';

export function parseStudioBreadcrumb(raw: string): StudioNavigationTarget | null {
  const parts = raw
    .split(/\s*(?:→|->)\s*/)
    .map(p => p.trim().replace(/[。，、,.;；]+$/, '').trim())
    .filter(Boolean);
  if (parts.length < 2) return null;
  const head = parts[0].toLowerCase();
  if (!head.includes('cloud') && !head.includes('云端')) return null;

  const section = normalizeCloudSection(parts[1]);
  if (!section) return null;

  let table: string | undefined;
  let view: StudioDatabaseSubView | undefined;
  for (let i = 2; i < parts.length; i += 1) {
    const clean = parts[i].replace(/^`|`$/g, '').trim();
    const lower = clean.toLowerCase();
    if (!table && KNOWN_CLOUD_TABLES.has(lower)) {
      table = lower;
      continue;
    }
    const maybeView = normalizeDbView(clean);
    if (maybeView) {
      view = maybeView;
    }
  }
  return {
    kind: 'cloud',
    section,
    ...(table ? { table } : {}),
    ...(view ? { view } : {}),
  };
}

export function dispatchStudioNavigation(target: StudioNavigationTarget): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(PENDING_STUDIO_NAV_KEY, JSON.stringify(target));
  } catch {
    // Ignore storage restriction.
  }
  window.dispatchEvent(
    new CustomEvent<StudioNavigationTarget>(OPEN_STUDIO_NAV_EVENT, {
      detail: target,
    }),
  );
}

export function consumePendingStudioNavigation(): StudioNavigationTarget | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_STUDIO_NAV_KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(PENDING_STUDIO_NAV_KEY);
    const parsed = JSON.parse(raw) as StudioNavigationTarget;
    if (parsed && typeof parsed.kind === 'string') return parsed;
  } catch {
    // Ignore storage/parse errors.
  }
  return null;
}
