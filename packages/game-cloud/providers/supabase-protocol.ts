import { readFile } from 'node:fs/promises';
import {
  GameCloudProviderError,
  type CloudInvokeResult,
  type CloudPushResult,
  type CloudTableLeaderboardRow,
  type CloudTablePlayerRow,
  type CloudTableRoomRow,
  type CloudTableRunRow,
  type CloudTableSaveRow,
  type GameCloudTablesSnapshot,
} from '../contract.ts';
import { resolveGameFunctionPath, resolveGameMigrationPath } from '../isolation.ts';
import {
  DEFAULT_MIGRATION_SQL,
  DEFAULT_MULTIPLAYER_MIGRATION_SQL,
  DEFAULT_PLATFORM_EXCHANGE_FUNCTION_TS,
  DEFAULT_START_RUN_FUNCTION_TS,
  DEFAULT_VERIFY_FUNCTION_TS,
} from './supabase-templates.ts';

const SUPABASE_HOST_RE = /^https:\/\/([a-z0-9-]+)\.supabase\.co\/?$/i;

export function parseSupabaseProjectRef(rawUrl?: string): string | undefined {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  const match = SUPABASE_HOST_RE.exec(trimmed);
  if (match) return match[1];
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' && parsed.hostname) {
      return parsed.hostname.split('.')[0];
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function validateSupabaseUrl(
  raw: unknown,
  options: { allowLoopback?: boolean } = {},
): { projectUrl: string; projectRef?: string } {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new GameCloudProviderError('Supabase projectUrl is required', 400, 'INVALID_SUPABASE_URL');
  }
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new GameCloudProviderError('Supabase projectUrl must be a valid URL', 400, 'INVALID_SUPABASE_URL');
  }
  const isLoopbackHttp =
    options.allowLoopback
    && parsed.protocol === 'http:'
    && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  if ((parsed.protocol !== 'https:' && !isLoopbackHttp) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new GameCloudProviderError(
      options.allowLoopback
        ? 'Supabase URL must be a clean https:// or loopback http://127.0.0.1 origin'
        : 'Supabase projectUrl must be a clean https:// origin',
      400,
      'INVALID_SUPABASE_URL',
    );
  }
  const projectUrl = parsed.origin;
  return { projectUrl, projectRef: parseSupabaseProjectRef(projectUrl) };
}

export function isSupabaseJwt(token?: string): boolean {
  if (typeof token !== 'string') return false;
  const trimmed = token.trim();
  return trimmed.length > 0 && !trimmed.startsWith('sb_') && trimmed.split('.').length === 3;
}

export function validateSupabasePublicKey(rawKey?: string): void {
  if (!rawKey || typeof rawKey !== 'string') return;
  const trimmed = rawKey.trim();
  if (!trimmed) return;
  if (/^sb_secret_/i.test(trimmed)) {
    throw new GameCloudProviderError(
      'Do not paste a Supabase Secret key (sb_secret_...) here. Copy the public Publishable key (sb_publishable_...) or Legacy anon key (eyJ...) from Supabase Dashboard → Project Settings → API Keys.',
      400,
      'SECRET_KEY_NOT_ALLOWED',
    );
  }
  if (isSupabaseJwt(trimmed)) {
    try {
      const payloadPart = trimmed.split('.')[1];
      const decoded = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
      if (decoded && typeof decoded === 'object' && decoded.role === 'service_role') {
        throw new GameCloudProviderError(
          'Do not paste a Supabase service_role key here. Copy the public Publishable key (sb_publishable_...) or Legacy anon key (eyJ...) from Supabase Dashboard → Project Settings → API Keys.',
          400,
          'SECRET_KEY_NOT_ALLOWED',
        );
      }
    } catch (err) {
      if (err instanceof GameCloudProviderError) throw err;
      // Non-standard JWT payload; allow through.
    }
  }
}

export function buildSupabaseAuthHeaders(apiKey: string, bearerToken?: string): Record<string, string> {
  const headers: Record<string, string> = { apikey: apiKey };
  const explicitBearer = bearerToken?.trim();
  if (explicitBearer && !explicitBearer.startsWith('sb_publishable_')) {
    headers.Authorization = `Bearer ${explicitBearer}`;
  } else if (!explicitBearer && isSupabaseJwt(apiKey)) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

async function fetchRestRows(apiUrl: string, apiKey: string, queryPath: string): Promise<any[]> {
  const base = apiUrl.replace(/\/+$/, '');
  const res = await fetch(`${base}/rest/v1/${queryPath}`, {
    method: 'GET',
    headers: {
      ...buildSupabaseAuthHeaders(apiKey),
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new GameCloudProviderError(`PostgREST query failed (${res.status}): ${body.slice(0, 180)}`, 502, 'POSTGREST_FAILED');
  }
  const parsed = await res.json().catch(() => []);
  return Array.isArray(parsed) ? parsed : [];
}

function mapPlayerRow(row: any): CloudTablePlayerRow {
  return {
    id: String(row.id ?? ''),
    email: typeof row.email === 'string' ? row.email : null,
    nickname: String(row.nickname ?? 'Player'),
    isAnonymous: Boolean(row.is_anonymous ?? !row.email),
    platform: String(row.platform ?? 'web'),
    bestScore: Number(row.best_score ?? 0),
    createdAt: String(row.created_at ?? ''),
    updatedAt: String(row.updated_at ?? row.created_at ?? ''),
  };
}

function mapSaveRow(row: any): CloudTableSaveRow {
  return {
    userId: String(row.user_id ?? ''),
    slot: String(row.slot ?? 'default'),
    revision: Number(row.revision ?? 1),
    level: Number(row.level ?? 1),
    coins: Number(row.coins ?? 0),
    payload: row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload) ? row.payload : {},
    updatedAt: String(row.updated_at ?? ''),
  };
}

function mapLeaderboardRow(row: any, idx: number): CloudTableLeaderboardRow {
  return {
    rank: idx + 1,
    id: Number(row.id ?? idx + 1),
    userId: String(row.user_id ?? ''),
    nickname: String(row.nickname ?? 'Player'),
    score: Number(row.score ?? 0),
    platform: String(row.platform ?? 'web'),
    createdAt: String(row.created_at ?? ''),
  };
}

function mapRunRow(row: any): CloudTableRunRow {
  return {
    id: String(row.id ?? ''),
    userId: String(row.user_id ?? ''),
    startedAt: String(row.started_at ?? ''),
    consumedAt: typeof row.consumed_at === 'string' ? row.consumed_at : null,
    verifiedScore: typeof row.verified_score === 'number' ? row.verified_score : null,
  };
}

function mapRoomRow(row: any): CloudTableRoomRow {
  return {
    id: String(row.id ?? ''),
    code: String(row.code ?? ''),
    hostUserId: String(row.host_user_id ?? ''),
    status: String(row.status ?? 'lobby'),
    maxPlayers: Number(row.max_players ?? 4),
    createdAt: String(row.created_at ?? ''),
    updatedAt: String(row.updated_at ?? row.created_at ?? ''),
  };
}

export async function querySupabaseTables(options: {
  apiUrl: string;
  apiKey: string;
  includeRooms: boolean;
  migrationSql: string;
  multiplayerMigrationSql?: string;
}): Promise<GameCloudTablesSnapshot> {
  const [profilesRaw, savesRaw, lbRaw, runsRaw, roomsRaw] = await Promise.all([
    fetchRestRows(options.apiUrl, options.apiKey, 'player_profiles?select=*&order=updated_at.desc&limit=50'),
    fetchRestRows(options.apiUrl, options.apiKey, 'game_saves?select=*&order=updated_at.desc&limit=50'),
    fetchRestRows(options.apiUrl, options.apiKey, 'leaderboard_scores?select=*&board_id=eq.main&order=score.desc,created_at.asc&limit=50'),
    fetchRestRows(options.apiUrl, options.apiKey, 'game_runs?select=*&order=started_at.desc&limit=25'),
    options.includeRooms
      ? fetchRestRows(options.apiUrl, options.apiKey, 'game_rooms?select=*&order=created_at.desc&limit=25').catch(() => [])
      : Promise.resolve([]),
  ]);

  return {
    player_profiles: profilesRaw.map(mapPlayerRow),
    game_saves: savesRaw.map(mapSaveRow),
    leaderboard_scores: lbRaw.map(mapLeaderboardRow),
    game_runs: runsRaw.map(mapRunRow),
    ...(options.includeRooms ? { game_rooms: roomsRaw.map(mapRoomRow) } : {}),
    migrationSql: options.migrationSql,
    ...(options.multiplayerMigrationSql ? { multiplayerMigrationSql: options.multiplayerMigrationSql } : {}),
    liveConnected: true,
  };
}

export async function invokeSupabaseFunction(options: {
  apiUrl: string;
  apiKey: string;
  bearerToken?: string;
  slug: string;
  payload?: Record<string, unknown>;
}): Promise<CloudInvokeResult> {
  const base = options.apiUrl.replace(/\/+$/, '');
  const started = performance.now();
  const res = await fetch(`${base}/functions/v1/${encodeURIComponent(options.slug)}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...buildSupabaseAuthHeaders(options.apiKey, options.bearerToken),
    },
    body: JSON.stringify(options.payload ?? {}),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  let parsed: unknown = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { raw: text };
  }
  return {
    ok: res.ok,
    status: res.status,
    slug: options.slug,
    durationMs: Math.round(performance.now() - started),
    result: parsed,
  };
}

export async function pushSupabaseManagementApi(options: {
  gameDir: string;
  ref: string;
  pat: string;
  includeMultiplayer: boolean;
  apiBase?: string;
}): Promise<CloudPushResult> {
  const managementBase = (options.apiBase || 'https://api.supabase.com').replace(/\/+$/, '');
  const coreSql = await readFile(await resolveGameMigrationPath(options.gameDir, '001_om_game_core.sql'), 'utf8')
    .catch(() => DEFAULT_MIGRATION_SQL);
  const sqlParts = [coreSql];
  if (options.includeMultiplayer) {
    const mpSql = await readFile(await resolveGameMigrationPath(options.gameDir, '002_om_game_multiplayer.sql'), 'utf8')
      .catch(() => DEFAULT_MULTIPLAYER_MIGRATION_SQL);
    sqlParts.push(mpSql);
  }
  const sqlRes = await fetch(`${managementBase}/v1/projects/${encodeURIComponent(options.ref)}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${options.pat}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sqlParts.join('\n\n') }),
  });
  if (!sqlRes.ok) {
    const errText = await sqlRes.text().catch(() => '');
    throw new GameCloudProviderError(
      `Supabase SQL push failed (${sqlRes.status}): ${errText.slice(0, 240)}`,
      502,
      'SUPABASE_SQL_FAILED',
    );
  }

  const functionSpecs: Array<{ slug: string; verifyJwt: boolean; fallback: string }> = [
    { slug: 'start-game-run', verifyJwt: true, fallback: DEFAULT_START_RUN_FUNCTION_TS },
    { slug: 'submit-score-verify', verifyJwt: true, fallback: DEFAULT_VERIFY_FUNCTION_TS },
    { slug: 'auth-platform-exchange', verifyJwt: false, fallback: DEFAULT_PLATFORM_EXCHANGE_FUNCTION_TS },
  ];
  const deployedFunctions: string[] = [];

  for (const spec of functionSpecs) {
    const fnCode = await readFile(await resolveGameFunctionPath(options.gameDir, spec.slug), 'utf8')
      .catch(() => spec.fallback);
    const form = new FormData();
    form.append('metadata', JSON.stringify({ entrypoint_path: 'index.ts', name: spec.slug, verify_jwt: spec.verifyJwt }));
    form.append('file', new Blob([fnCode], { type: 'application/typescript' }), 'index.ts');
    const fnRes = await fetch(
      `${managementBase}/v1/projects/${encodeURIComponent(options.ref)}/functions/deploy?slug=${encodeURIComponent(spec.slug)}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${options.pat}` },
        body: form,
      },
    );
    if (!fnRes.ok) {
      const errText = await fnRes.text().catch(() => '');
      throw new GameCloudProviderError(
        `Supabase Edge Function "${spec.slug}" deploy failed (${fnRes.status}): ${errText.slice(0, 240)}`,
        502,
        'SUPABASE_FN_FAILED',
      );
    }
    deployedFunctions.push(spec.slug);
  }

  return { ok: true, projectRef: options.ref, migrationApplied: true, deployedFunctions };
}

export type CloudSqlQueryResult = {
  ok: true;
  source: 'supabase-remote' | 'supabase-local';
  columns: string[];
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  durationMs: number;
  notice?: string;
};

export type CloudRlsPolicyItem = {
  name: string;
  table: string;
  command: string;
  permissive: string;
  roles: string[];
  usingExpr: string | null;
  checkExpr: string | null;
  source: 'live' | 'migration';
};

export async function executeSupabaseManagementSql(options: {
  ref: string;
  pat: string;
  query: string;
  apiBase?: string;
}): Promise<CloudSqlQueryResult> {
  const query = options.query.trim();
  if (!query) {
    throw new GameCloudProviderError('SQL query cannot be empty', 400, 'EMPTY_SQL');
  }
  const managementBase = (options.apiBase || 'https://api.supabase.com').replace(/\/+$/, '');
  const started = performance.now();
  const res = await fetch(`${managementBase}/v1/projects/${encodeURIComponent(options.ref)}/database/query`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${options.pat}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new GameCloudProviderError(
      `Supabase SQL execution failed (${res.status}): ${text.slice(0, 260)}`,
      res.status >= 400 && res.status < 500 ? res.status : 502,
      'SUPABASE_SQL_ERROR',
    );
  }
  let parsed: unknown = [];
  try {
    parsed = text ? JSON.parse(text) : [];
  } catch {
    parsed = text ? [{ result: text }] : [];
  }
  const rawRows = Array.isArray(parsed)
    ? parsed
    : (parsed && typeof parsed === 'object' ? [parsed] : []);
  const rows: Array<Record<string, unknown>> = rawRows.map(item =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? item as Record<string, unknown>
      : { value: item },
  );
  const columns = rows.length > 0 ? Object.keys(rows[0]!) : [];
  return {
    ok: true,
    source: 'supabase-remote',
    columns,
    rows,
    rowCount: rows.length,
    durationMs: Math.max(1, Math.round(performance.now() - started)),
  };
}

export async function listSupabaseRlsPolicies(options: {
  ref: string;
  pat: string;
  apiBase?: string;
}): Promise<CloudRlsPolicyItem[]> {
  const res = await executeSupabaseManagementSql({
    ref: options.ref,
    pat: options.pat,
    apiBase: options.apiBase,
    query: `select policyname, tablename, cmd, permissive, roles, qual, with_check from pg_policies where schemaname = 'public' order by tablename, policyname;`,
  });
  return res.rows.map(row => ({
    name: String(row.policyname ?? 'policy'),
    table: String(row.tablename ?? 'unknown'),
    command: String(row.cmd ?? 'ALL').toUpperCase(),
    permissive: String(row.permissive ?? 'PERMISSIVE'),
    roles: Array.isArray(row.roles)
      ? row.roles.map(String)
      : typeof row.roles === 'string'
        ? row.roles.replace(/^\{|\}$/g, '').split(',').filter(Boolean)
        : ['public'],
    usingExpr: typeof row.qual === 'string' && row.qual ? row.qual : null,
    checkExpr: typeof row.with_check === 'string' && row.with_check ? row.with_check : null,
    source: 'live',
  }));
}

export function parseRlsPoliciesFromSql(sql: string): CloudRlsPolicyItem[] {
  const policies: CloudRlsPolicyItem[] = [];
  const re = /create\s+policy\s+(?:"([^"]+)"|([a-zA-Z0-9_]+))\s+on\s+(?:public\.)?(?:"([^"]+)"|([a-zA-Z0-9_]+))([\s\S]*?);/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(sql)) !== null) {
    const name = match[1] || match[2] || 'policy';
    const table = match[3] || match[4] || 'unknown';
    const body = match[5] || '';
    const cmdMatch = /\bfor\s+(all|select|insert|update|delete)\b/i.exec(body);
    const usingMatch = /\busing\s*\(([\s\S]*?)\)(?=\s*(?:with\s+check|$))/i.exec(body);
    const checkMatch = /\bwith\s+check\s*\(([\s\S]*?)\)\s*$/i.exec(body);
    policies.push({
      name,
      table,
      command: (cmdMatch?.[1] || 'ALL').toUpperCase(),
      permissive: 'PERMISSIVE',
      roles: ['authenticated'],
      usingExpr: usingMatch?.[1]?.trim() || null,
      checkExpr: checkMatch?.[1]?.trim() || null,
      source: 'migration',
    });
  }
  return policies;
}
