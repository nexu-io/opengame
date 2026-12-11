import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { describe, it } from 'node:test';
import { drizzle } from 'drizzle-orm/node-postgres';
import { setGameShelfForTesting } from '../../gateway/cloud/shelf/client.ts';
import {
  InMemoryAuthCache,
  InMemoryAuthStore,
  SESSION_COOKIE_NAME,
  createBrowserSession,
  createPat,
} from '../../src/auth/index.ts';
import { DEFAULT_PAT_SCOPES, type AuthContext, type WorkspaceRole } from '../../src/contracts/auth.ts';
import type { StoragePort } from '../../src/contracts/storage.ts';
import type { Database } from '../../src/db/client.ts';
import * as schema from '../../src/db/schema/index.ts';
import {
  createApiApp,
  type ApiEventBusPort,
  type ApiQueuesPort,
  type CreateApiAppDeps,
} from '../../src/entrypoints/api.ts';
import { parseConfig, type AppConfig } from '../../src/infra/config.ts';
import { createLogger } from '../../src/infra/logger.ts';
import { workspaceBlobKey } from '../../src/infra/storage.ts';
import { diskGameRecords } from '../../src/services/disk-game-records.ts';
import { FakeLibraryFileStore } from './fake-library-store.ts';

const APP_ORIGIN = 'https://app.open-design.test';
const SHARE_ORIGIN = 'https://share.open-design.test';
const SILENT_LOGGER = createLogger({ level: 'error' });

class MemoryStorage implements StoragePort {
  readonly objects = new Map<string, { bytes: Buffer; contentType: string }>();

  async putObject(
    key: string,
    body: Buffer | Uint8Array | Readable | string,
    contentType: string,
  ): Promise<void> {
    if (Buffer.isBuffer(body)) {
      this.objects.set(key, { bytes: Buffer.from(body), contentType });
    } else if (body instanceof Uint8Array) {
      this.objects.set(key, { bytes: Buffer.from(body), contentType });
    } else if (typeof body === 'string') {
      this.objects.set(key, { bytes: Buffer.from(body, 'utf8'), contentType });
    } else {
      const chunks: Buffer[] = [];
      for await (const chunk of body) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
      }
      this.objects.set(key, { bytes: Buffer.concat(chunks), contentType });
    }
  }

  async putBlobIfAbsent(key: string, body: Buffer, contentType: string): Promise<{ uploaded: boolean }> {
    if (this.objects.has(key)) return { uploaded: false };
    await this.putObject(key, body, contentType);
    return { uploaded: true };
  }

  async getObjectBuffer(key: string): Promise<Buffer> {
    const entry = this.objects.get(key);
    if (!entry) throw new Error(`NoSuchKey: ${key}`);
    return Buffer.from(entry.bytes);
  }

  async getObjectStream(key: string, range?: string) {
    const entry = this.objects.get(key);
    if (!entry) throw new Error(`NoSuchKey: ${key}`);
    const match = range ? /^bytes=(\d+)-(\d+)$/.exec(range) : null;
    const slice = match ? entry.bytes.subarray(Number(match[1]), Number(match[2]) + 1) : entry.bytes;
    return {
      stream: Readable.from([Buffer.from(slice)]),
      contentLength: slice.byteLength,
      contentType: entry.contentType,
      etag: `"${key}"`,
    };
  }

  async headObject(key: string) {
    const entry = this.objects.get(key);
    if (!entry) return null;
    return {
      contentLength: entry.bytes.byteLength,
      contentType: entry.contentType,
      etag: `"${key}"`,
    };
  }

  async deleteObject(key: string): Promise<void> {
    this.objects.delete(key);
  }

  async deletePrefix(prefix: string): Promise<number> {
    let deleted = 0;
    for (const key of [...this.objects.keys()]) {
      if (key.startsWith(prefix)) {
        this.objects.delete(key);
        deleted += 1;
      }
    }
    return deleted;
  }

  async presignPut(): Promise<string> {
    return 'https://s3.example.test/put';
  }

  async presignGet(): Promise<string> {
    return 'https://s3.example.test/get';
  }

  async createMultipartUpload(): Promise<{ uploadId: string }> {
    return { uploadId: 'mpu-1' };
  }

  async presignUploadPart(): Promise<string> {
    return 'https://s3.example.test/part';
  }

  async listMultipartParts(): Promise<[]> {
    return [];
  }

  async completeMultipartUpload(): Promise<void> {}
  async abortMultipartUpload(): Promise<void> {}
  async ensureBucketAndCors(): Promise<void> {}
}

type Row = Record<string, unknown>;

function splitTop(input: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let inStr = false;
  let start = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === "'" && input[i - 1] !== '\\') inStr = !inStr;
    if (inStr) continue;
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (depth === 0 && input.slice(i, i + sep.length) === sep) {
      out.push(input.slice(start, i).trim());
      start = i + sep.length;
      i += sep.length - 1;
    }
  }
  out.push(input.slice(start).trim());
  return out.filter(Boolean);
}

function findKeyword(input: string, keyword: string): number {
  let depth = 0;
  let inStr = false;
  const lower = input.toLowerCase();
  const target = keyword.toLowerCase();
  for (let i = 0; i <= lower.length - target.length; i += 1) {
    const ch = input[i];
    if (ch === "'" && input[i - 1] !== '\\') inStr = !inStr;
    if (inStr) continue;
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (depth === 0 && lower.startsWith(target, i)) {
      const before = i === 0 ? ' ' : lower[i - 1];
      const after = i + target.length >= lower.length ? ' ' : lower[i + target.length];
      if (/\s|\)/.test(before) && /\s|\(/.test(after)) return i;
    }
  }
  return -1;
}

function stripOuterParens(expr: string): string {
  let current = expr.trim();
  while (current.startsWith('(') && current.endsWith(')')) {
    let depth = 0;
    let wraps = true;
    for (let i = 0; i < current.length; i += 1) {
      if (current[i] === '(') depth += 1;
      else if (current[i] === ')') depth -= 1;
      if (depth === 0 && i < current.length - 1) {
        wraps = false;
        break;
      }
    }
    if (!wraps) break;
    current = current.slice(1, -1).trim();
  }
  return current;
}

function parseQualified(raw: string): { table?: string; col: string } {
  const cleaned = raw.trim().replace(/\s+as\s+"[^"]+"$/i, '').trim();
  const m = /^"([^"]+)"\."([^"]+)"$/.exec(cleaned);
  if (m) return { table: m[1], col: m[2] };
  const c = /^"([^"]+)"$/.exec(cleaned);
  return { col: c ? c[1] : cleaned.replaceAll('"', '') };
}

function evalScalar(expr: string, params: unknown[]): unknown {
  const trimmed = expr.trim();
  if (/^\$\d+$/.test(trimmed)) return params[Number(trimmed.slice(1)) - 1];
  if (/^null$/i.test(trimmed)) return null;
  if (/^true$/i.test(trimmed)) return true;
  if (/^false$/i.test(trimmed)) return false;
  if (/^now\(\)$/i.test(trimmed)) return new Date();
  if (/^default$/i.test(trimmed)) return undefined;
  if (/^'[\s\S]*'$/.test(trimmed)) return trimmed.slice(1, -1).replaceAll("''", "'");
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

function splitBool(expr: string, op: 'and' | 'or'): string[] {
  const stripped = stripOuterParens(expr);
  const parts: string[] = [];
  let depth = 0;
  let inStr = false;
  let start = 0;
  const lower = stripped.toLowerCase();
  for (let i = 0; i < stripped.length; i += 1) {
    const ch = stripped[i];
    if (ch === "'" && stripped[i - 1] !== '\\') inStr = !inStr;
    if (inStr) continue;
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (depth === 0 && lower.startsWith(op, i)) {
      const before = i === 0 ? '' : lower[i - 1];
      const after = i + op.length >= lower.length ? '' : lower[i + op.length];
      if (/\s|\)/.test(before) && /\s|\(/.test(after)) {
        parts.push(stripped.slice(start, i).trim());
        start = i + op.length;
        i += op.length - 1;
      }
    }
  }
  parts.push(stripped.slice(start).trim());
  return parts;
}

function lookupColumn(tables: Map<string, Row | null>, defaultTable: string, expr: string): unknown {
  const { table, col } = parseQualified(expr);
  const target = tables.get(table ?? defaultTable);
  return target ? target[col] : undefined;
}

function evalWhere(tables: Map<string, Row | null>, defaultTable: string, expr: string, params: unknown[]): boolean {
  const cleaned = stripOuterParens(expr);
  if (!cleaned) return true;
  const orParts = splitBool(cleaned, 'or');
  if (orParts.length > 1) return orParts.some((part) => evalWhere(tables, defaultTable, part, params));
  const andParts = splitBool(cleaned, 'and');
  if (andParts.length > 1) return andParts.every((part) => evalWhere(tables, defaultTable, part, params));

  const isNullM = /^("[^"]+"(?:\."[^"]+")?)\s+is\s+(not\s+)?null$/i.exec(cleaned);
  if (isNullM) {
    const val = lookupColumn(tables, defaultTable, isNullM[1]);
    return isNullM[2] ? val !== null && val !== undefined : val === null || val === undefined;
  }
  const inM = /^("[^"]+"(?:\."[^"]+")?)\s+in\s*\(([\s\S]+)\)$/i.exec(cleaned);
  if (inM) {
    const lhs = lookupColumn(tables, defaultTable, inM[1]);
    const list = splitTop(inM[2], ',').map((item) => evalScalar(item, params));
    return list.includes(lhs);
  }
  const cmpM = /^("[^"]+"(?:\."[^"]+")?)\s*(=|!=|<>|>=|<=|>|<)\s*([\s\S]+)$/.exec(cleaned);
  if (cmpM) {
    const lhs = lookupColumn(tables, defaultTable, cmpM[1]);
    const rhsRaw = cmpM[3].trim();
    const rhs = /^"[^"]+"(?:\."[^"]+")?$/.test(rhsRaw)
      ? lookupColumn(tables, defaultTable, rhsRaw)
      : evalScalar(rhsRaw, params);
    switch (cmpM[2]) {
      case '=': return lhs === rhs;
      case '!=':
      case '<>': return lhs !== rhs;
      case '>=': return Number(lhs) >= Number(rhs);
      case '<=': return Number(lhs) <= Number(rhs);
      case '>': return Number(lhs) > Number(rhs);
      case '<': return Number(lhs) < Number(rhs);
    }
  }
  throw new Error(`Unsupported WHERE clause in ShareTestPgClient: ${cleaned}`);
}

/**
 * Lightweight Drizzle-compatible in-memory PG client supporting the tables and SQL
 * shapes exercised by asset management, project isolation, and asset share routes.
 */
class ShareTestPgClient {
  readonly tables = new Map<string, Row[]>([
    ['workspaces', []],
    ['projects', []],
    ['agent_turns', []],
    ['project_files', []],
    ['project_versions', []],
    ['project_version_files', []],
    ['project_grants', []],
    ['sessions', []],
    ['jobs', []],
    ['idempotency_receipts', []],
    ['workspace_blobs', []],
    ['assets', []],
    ['asset_versions', []],
    ['asset_shares', []],
    ['library_shelf_tombstones', []],
    ['upload_tickets', []],
    ['game_web_publications', []],
  ]);

  private snapshot: Map<string, Row[]> | null = null;

  seed(table: string, row: Row): void {
    this.tables.get(table)!.push({ ...row });
  }

  rows(table: string): Row[] {
    return this.tables.get(table)!;
  }

  async connect() {
    return { query: this.query.bind(this), release() {} };
  }

  async query(
    config: string | { text: string; rowMode?: string },
    params: unknown[] = [],
  ): Promise<{ rows: unknown[] }> {
    const sqlText = (typeof config === 'string' ? config : config.text).trim();
    const rowMode = typeof config === 'string' ? undefined : config.rowMode;
    const upper = sqlText.toUpperCase();

    if (upper === 'SELECT PG_ADVISORY_XACT_LOCK(HASHTEXTEXTENDED($1, 0))') return { rows: [[]] };
    if (upper === 'SELECT 1') return { rows: [rowMode === 'array' ? [1] : { '?column?': 1 }] };
    if (upper === 'BEGIN' || upper.startsWith('BEGIN ')) {
      this.snapshot = new Map(
        [...this.tables.entries()].map(([k, v]) => [k, v.map((r) => structuredClone(r))]),
      );
      return { rows: [] };
    }
    if (upper === 'COMMIT') {
      this.snapshot = null;
      return { rows: [] };
    }
    if (upper === 'ROLLBACK') {
      if (this.snapshot) {
        this.tables.clear();
        for (const [k, v] of this.snapshot) this.tables.set(k, v);
        this.snapshot = null;
      }
      return { rows: [] };
    }
    if (upper.startsWith('SELECT ')) return this.select(sqlText, params, rowMode);
    if (upper.startsWith('INSERT INTO ')) return this.insert(sqlText, params, rowMode);
    if (upper.startsWith('UPDATE ')) return this.update(sqlText, params, rowMode);
    if (upper.startsWith('DELETE FROM ')) return this.del(sqlText, params, rowMode);
    throw new Error(`Unsupported SQL in ShareTestPgClient: ${sqlText}`);
  }

  private select(sqlText: string, params: unknown[], rowMode?: string): { rows: unknown[] } {
    const cleaned = sqlText.replace(/\s+for\s+(?:update|share)\s*$/i, '').trim();
    const m = /^select\s+([\s\S]+?)\s+from\s+"([^"]+)"([\s\S]*)$/i.exec(cleaned);
    if (!m) throw new Error(`Unsupported SELECT: ${sqlText}`);
    const selectList = m[1].trim();
    const baseTable = m[2];
    let rem = m[3].trim();
    let limit: number | null = null;
    let order = '';

    const limM = /\s+limit\s+(\$\d+|\d+)\s*$/i.exec(rem);
    if (limM) {
      limit = Number(limM[1].startsWith('$') ? params[Number(limM[1].slice(1)) - 1] : limM[1]);
      rem = rem.slice(0, limM.index).trim();
    }
    const ordM = /\s+order\s+by\s+([\s\S]+)$/i.exec(rem);
    if (ordM) {
      order = ordM[1].trim();
      rem = rem.slice(0, ordM.index).trim();
    }

    const whereIdx = findKeyword(rem, 'where');
    const joinsClause = whereIdx >= 0 ? rem.slice(0, whereIdx).trim() : rem.trim();
    const whereClause = whereIdx >= 0 ? rem.slice(whereIdx + 5).trim() : '';

    const joins: Array<{ table: string; on: string; inner: boolean }> = [];
    let jc = joinsClause;
    while (jc) {
      const jm = /^(inner|left(?:\s+outer)?)\s+join\s+"([^"]+)"\s+on\s+/i.exec(jc);
      if (!jm) throw new Error(`Unsupported JOIN: ${sqlText}`);
      const inner = /^inner/i.test(jm[1]);
      const joinTable = jm[2];
      const afterOn = jc.slice(jm[0].length);
      const nextLeft = findKeyword(afterOn, 'left');
      const nextInner = findKeyword(afterOn, 'inner');
      const candidates = [nextLeft, nextInner].filter((idx) => idx >= 0);
      const nextIdx = candidates.length > 0 ? Math.min(...candidates) : -1;
      const onExpr = nextIdx >= 0 ? afterOn.slice(0, nextIdx).trim() : afterOn.trim();
      joins.push({ table: joinTable, on: onExpr, inner });
      jc = nextIdx >= 0 ? afterOn.slice(nextIdx).trim() : '';
    }

    let combined: Map<string, Row | null>[] = this.rows(baseTable).map((r) => new Map([[baseTable, r]]));
    for (const join of joins) {
      const next: Map<string, Row | null>[] = [];
      for (const rowMap of combined) {
        let matchedAny = false;
        for (const candidate of this.rows(join.table)) {
          const merged = new Map(rowMap);
          merged.set(join.table, candidate);
          if (evalWhere(merged, baseTable, join.on, params)) {
            next.push(merged);
            matchedAny = true;
          }
        }
        if (!matchedAny && !join.inner) {
          const merged = new Map(rowMap);
          merged.set(join.table, null);
          next.push(merged);
        }
      }
      combined = next;
    }

    if (whereClause) {
      combined = combined.filter((rowMap) => evalWhere(rowMap, baseTable, whereClause, params));
    }

    if (order) {
      const specs = splitTop(order, ',').map((part) => {
        const tokens = part.trim().split(/\s+/);
        return {
          spec: parseQualified(tokens[0]),
          dir: tokens[1]?.toLowerCase() === 'desc' ? -1 : 1,
        };
      });
      combined = [...combined].sort((a, b) => {
        for (const { spec, dir } of specs) {
          const av = a.get(spec.table ?? baseTable)?.[spec.col];
          const bv = b.get(spec.table ?? baseTable)?.[spec.col];
          const an = av instanceof Date ? av.getTime() : String(av ?? '');
          const bn = bv instanceof Date ? bv.getTime() : String(bv ?? '');
          if (an < bn) return -dir;
          if (an > bn) return dir;
        }
        return 0;
      });
    }

    if (limit !== null) combined = combined.slice(0, limit);

    const cols = splitTop(selectList, ',');
    const out = combined.map((rowMap) => {
      const values = cols.map((rawCol) => {
        const jsonProp = /^"([^"]+)"\."([^"]+)"\s*->>\s*'([^']+)'/.exec(rawCol);
        if (jsonProp) {
          const obj = rowMap.get(jsonProp[1])?.[jsonProp[2]] as Record<string, unknown> | null | undefined;
          return obj?.[jsonProp[3]] ?? null;
        }
        const parsed = parseQualified(rawCol);
        return rowMap.get(parsed.table ?? baseTable)?.[parsed.col] ?? null;
      });
      if (rowMode === 'array') return values;
      return Object.fromEntries(cols.map((rawCol, idx) => [parseQualified(rawCol).col, values[idx]]));
    });
    return { rows: out };
  }

  private insert(sqlText: string, params: unknown[], rowMode?: string): { rows: unknown[] } {
    const noConflict = sqlText.replace(/\s+on\s+conflict[\s\S]*$/i, '').trim();
    const retM = /\s+returning\s+([\s\S]+)$/i.exec(noConflict);
    const base = retM ? noConflict.slice(0, retM.index).trim() : noConflict;
    const m = /^insert\s+into\s+"([^"]+)"\s*\(([^)]+)\)\s+values\s*\(([\s\S]+)\)$/i.exec(base);
    if (!m) throw new Error(`Unsupported INSERT: ${sqlText}`);
    const table = m[1];
    const cols = splitTop(m[2], ',').map((c) => c.replaceAll('"', ''));
    const vals = splitTop(m[3], ',').map((v) => evalScalar(v, params));
    const row: Row = {};
    cols.forEach((col, i) => {
      row[col] = vals[i];
    });
    if (!row.id && ['assets', 'asset_versions', 'asset_shares'].includes(table)) row.id = randomUUID();
    if (!row.created_at) row.created_at = new Date();
    if (!row.updated_at) row.updated_at = new Date();
    if (table === 'asset_shares' && row.rotation_version === undefined) row.rotation_version = 1;
    if (table === 'asset_shares' && row.status === undefined) row.status = 'active';
    this.rows(table).push(row);
    if (!retM) return { rows: [] };
    const retCols = splitTop(retM[1], ',').map((c) => parseQualified(c).col);
    return {
      rows: [rowMode === 'array' ? retCols.map((c) => row[c] ?? null) : Object.fromEntries(retCols.map((c) => [c, row[c] ?? null]))],
    };
  }

  private update(sqlText: string, params: unknown[], rowMode?: string): { rows: unknown[] } {
    const retM = /\s+returning\s+([\s\S]+)$/i.exec(sqlText);
    const body = retM ? sqlText.slice(0, retM.index).trim() : sqlText;
    const m = /^update\s+"([^"]+)"\s+set\s+([\s\S]+?)(?:\s+where\s+([\s\S]+))?$/i.exec(body);
    if (!m) throw new Error(`Unsupported UPDATE: ${sqlText}`);
    const table = m[1];
    const assignments = splitTop(m[2], ',').map((item) => {
      const idx = item.indexOf('=');
      return {
        col: item.slice(0, idx).trim().replaceAll('"', ''),
        rawExpr: item.slice(idx + 1).trim(),
      };
    });
    const whereClause = m[3]?.trim() ?? '';
    const updated: Row[] = [];
    for (const row of this.rows(table)) {
      if (!whereClause || evalWhere(new Map([[table, row]]), table, whereClause, params)) {
        const snapshot = { ...row };
        for (const { col, rawExpr } of assignments) {
          const decM = /^"[^"]+"\."ref_count"\s*-\s*(\$\d+|\d+)$/i.exec(rawExpr);
          if (decM) {
            row[col] = Number(snapshot.ref_count ?? 0) - Number(evalScalar(decM[1], params));
          } else if (/^CASE\s+WHEN/i.test(rawExpr)) {
            const caseDec = /-\s*(\$\d+|\d+)/.exec(rawExpr);
            const nextCount = Number(snapshot.ref_count ?? 0) - Number(caseDec ? evalScalar(caseDec[1], params) : 0);
            row[col] = nextCount === 0 ? new Date() : null;
          } else {
            row[col] = evalScalar(rawExpr, params);
          }
        }
        updated.push(row);
      }
    }
    if (!retM) return { rows: [] };
    const retCols = splitTop(retM[1], ',').map((c) => parseQualified(c).col);
    return {
      rows: updated.map((row) =>
        rowMode === 'array'
          ? retCols.map((c) => row[c] ?? null)
          : Object.fromEntries(retCols.map((c) => [c, row[c] ?? null])),
      ),
    };
  }

  private del(sqlText: string, params: unknown[], _rowMode?: string): { rows: unknown[] } {
    const m = /^delete\s+from\s+"([^"]+)"(?:\s+where\s+([\s\S]+))?$/i.exec(sqlText);
    if (!m) throw new Error(`Unsupported DELETE: ${sqlText}`);
    const table = m[1];
    const whereClause = m[2]?.trim() ?? '';
    const current = this.rows(table);
    const removed: Row[] = [];
    const kept: Row[] = [];
    for (const row of current) {
      if (!whereClause || evalWhere(new Map([[table, row]]), table, whereClause, params)) {
        removed.push(row);
      } else {
        kept.push(row);
      }
    }
    this.tables.set(table, kept);

    // Mirror ON DELETE CASCADE foreign keys on assets -> asset_versions / asset_shares and asset_versions -> asset_shares.
    if (table === 'assets' && removed.length > 0) {
      const deletedAssetIds = new Set(removed.map((r) => r.id));
      this.tables.set(
        'asset_versions',
        this.rows('asset_versions').filter((v) => !deletedAssetIds.has(v.asset_id)),
      );
      this.tables.set(
        'asset_shares',
        this.rows('asset_shares').filter((s) => !deletedAssetIds.has(s.asset_id)),
      );
    } else if (table === 'asset_versions' && removed.length > 0) {
      const deletedVersionIds = new Set(removed.map((r) => r.id));
      this.tables.set(
        'asset_shares',
        this.rows('asset_shares').filter((s) => !deletedVersionIds.has(s.version_id)),
      );
    }

    return { rows: [] };
  }
}

function makeConfig(dataDir: string): AppConfig {
  return parseConfig({
    APP_PRODUCT: 'opengame',
    APP_DEPLOYMENT_MODE: 'cloud',
    APP_TRACKING_ENV: 'test',
    NODE_ENV: 'test',
    WORKER_ROLE: 'api',
    APP_PUBLIC_ORIGIN: APP_ORIGIN,
    APP_GAME_PREVIEW_ORIGIN: SHARE_ORIGIN,
    APP_DATA_DIR: dataDir,
    AUTH_MODE: 'oidc',
    PAT_AUTH_ENABLED: 'true',
    OIDC_ISSUER: 'https://idp.example.test',
    OIDC_CLIENT_ID: 'opengame-test',
    OIDC_CLIENT_SECRET: 'opengame-test-secret',
    SESSION_SECRET: 's'.repeat(40),
    MODEL_GATEWAY_MODE: 'mock',
    LOG_LEVEL: 'error',
    DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/opengame_test',
    REDIS_URL: 'redis://127.0.0.1:6379',
  });
}

async function setupHarness(t: { after: (fn: () => void | Promise<void>) => void }) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'opengame-asset-shares-'));
  setGameShelfForTesting(null);
  t.after(async () => {
    setGameShelfForTesting(undefined);
    await rm(dataDir, { recursive: true, force: true });
  });

  const config = makeConfig(dataDir);
  const pgClient = new ShareTestPgClient();
  const db = drizzle({ client: pgClient as never, schema }) as unknown as Database;
  const storage = new MemoryStorage();
  const library = new FakeLibraryFileStore();
  const authStore = new InMemoryAuthStore();
  const authCache = new InMemoryAuthCache();
  const eventBus = {
    publish: async () => 1,
    subscribe: () => () => {},
    checkHealth: async () => true,
  } as unknown as ApiEventBusPort;
  const queues = {
    enqueueMediaIngest: async () => ({ id: 'job-1' }),
    checkHealth: async () => true,
  } as unknown as ApiQueuesPort;

  const readOnlyUsers = new Set<string>();
  const amrIdentity = {
    isOneTapConfigured: () => false,
    async verifyAndEnrichAuthContext(_store: unknown, auth: AuthContext): Promise<AuthContext> {
      return {
        ...auth,
        effectiveWriteAccess: readOnlyUsers.has(auth.userId) ? 'read_only' : 'writable',
      };
    },
  } as unknown as CreateApiAppDeps['amrIdentity'];

  const { app } = createApiApp({
    config,
    db,
    storage,
    library,
    queues,
    eventBus,
    authStore,
    authCache,
    amrIdentity,
    gameRecords: diskGameRecords(dataDir),
    disableWelcomeBootstrap: true,
    logger: SILENT_LOGGER,
  });

  const seedActor = async (opts: {
    workspaceId: string;
    role: WorkspaceRole;
    email: string;
    effectiveWriteAccess?: 'writable' | 'read_only';
    patScopes?: readonly ('projects:read' | 'projects:write' | 'assets:read' | 'assets:write')[];
  }) => {
    const userId = randomUUID();
    if (opts.effectiveWriteAccess === 'read_only') readOnlyUsers.add(userId);
    authStore.seedWorkspace({
      workspaceId: opts.workspaceId,
      userId,
      email: opts.email,
      role: opts.role,
    });
    const session = await createBrowserSession(authStore, { workspaceId: opts.workspaceId, userId });
    const authCtx: AuthContext = {
      workspaceId: opts.workspaceId,
      userId,
      role: opts.role,
      scopes: [...DEFAULT_PAT_SCOPES],
      authMode: 'oidc',
      authMethod: 'session_cookie',
    };
    const pat = opts.patScopes
      ? await createPat(authStore, authCtx, { name: `pat-${opts.email}`, scopes: [...opts.patScopes] })
      : null;
    return {
      workspaceId: opts.workspaceId,
      userId,
      cookie: `${SESSION_COOKIE_NAME}=${session.token}`,
      patToken: pat?.token ?? null,
    };
  };

  return { app, pgClient, storage, library, seedActor };
}

function assertNoStoreHeaders(res: Response, context: string): void {
  assert.equal(res.headers.get('cache-control'), 'no-store', `${context}: expected Cache-Control: no-store`);
  assert.equal(res.headers.get('cdn-cache-control'), 'no-store', `${context}: expected CDN-Cache-Control: no-store`);
  assert.equal(
    res.headers.get('cloudflare-cdn-cache-control'),
    'no-store',
    `${context}: expected Cloudflare-CDN-Cache-Control: no-store`,
  );
  assert.equal(res.headers.get('set-cookie'), null, `${context}: public response must never set cookies`);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff', `${context}: expected nosniff`);
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer', `${context}: expected Referrer-Policy: no-referrer`);
}

describe('Cloud library asset shares (OPEND-6768 / ASSET-17)', () => {
  it('pins share links strictly to V1 render output, supports Range playback, and isolates source project and workspace access', async (t) => {
    const { app, pgClient, library, seedActor } = await setupHarness(t);

    const workspaceA = randomUUID();
    const workspaceB = randomUUID();
    const ownerA = await seedActor({ workspaceId: workspaceA, role: 'owner', email: 'owner-a@example.test' });
    const viewerA = await seedActor({ workspaceId: workspaceA, role: 'viewer', email: 'viewer-a@example.test' });
    const readOnlyA = await seedActor({
      workspaceId: workspaceA,
      role: 'editor',
      email: 'readonly-a@example.test',
      effectiveWriteAccess: 'read_only',
    });
    const readOnlyPatA = await seedActor({
      workspaceId: workspaceA,
      role: 'editor',
      email: 'pat-ro-a@example.test',
      patScopes: ['assets:read'],
    });
    const userB = await seedActor({ workspaceId: workspaceB, role: 'owner', email: 'owner-b@example.test' });

    // Seed Workspace A's private source project + archived render V1 and newer V2 on the same asset.
    const sourceProjectId = randomUUID();
    const sourceProjectVersionId = randomUUID();
    const assetId = randomUUID();
    const versionV1Id = randomUUID();
    const versionV2Id = randomUUID();
    const now = new Date();

    pgClient.seed('projects', {
      id: sourceProjectId,
      workspace_id: workspaceA,
      owner_user_id: ownerA.userId,
      title: 'Secret Launch Motion Project',
      trashed: false,
      current_version_number: 1,
      current_history_seq: 1,
      created_at: now,
      updated_at: now,
    });

    const v1Bytes = Buffer.from('RENDER_V1_MP4_PAYLOAD_0123456789ABCDEF');
    const v2Bytes = Buffer.from('RENDER_V2_NEWER_EXPORT_ZZZZZZZZZZZZZZZ');
    const v1Loc = await library.put({
      workspaceId: workspaceA,
      assetId,
      versionId: versionV1Id,
      filename: 'media.mp4',
      contentType: 'video/mp4',
      body: v1Bytes,
    });
    const v2Loc = await library.put({
      workspaceId: workspaceA,
      assetId,
      versionId: versionV2Id,
      filename: 'media.mp4',
      contentType: 'video/mp4',
      body: v2Bytes,
    });

    pgClient.seed('assets', {
      id: assetId,
      workspace_id: workspaceA,
      name: 'Launch Trailer Final',
      modality: 'video',
      current_version_id: versionV1Id,
      trashed: false,
      trashed_at: null,
      created_at: now,
      updated_at: now,
    });
    pgClient.seed('asset_versions', {
      id: versionV1Id,
      workspace_id: workspaceA,
      asset_id: assetId,
      source: 'render',
      filename: 'media.mp4',
      display_name: 'Launch Trailer Final',
      sha256: createHash('sha256').update(v1Bytes).digest('hex'),
      size_bytes: v1Bytes.byteLength,
      mime_type: 'video/mp4',
      width: 1920,
      height: 1080,
      duration_sec: 12.5,
      prompt: 'INTERNAL_SECRET_PROMPT',
      parameters: { secretFlag: true },
      references: [],
      shelf_project_id: v1Loc.projectId,
      shelf_path: v1Loc.path,
      shelf_revision: v1Loc.revision,
      shelf_etag: v1Loc.etag,
      source_project_id: sourceProjectId,
      source_project_version_id: sourceProjectVersionId,
      created_at: now,
    });

    const shareApiUrl = `${APP_ORIGIN}/motion-api/assets/${assetId}/versions/${versionV1Id}/share`;

    // 1. Management AuthZ negative checks before share exists
    assert.equal((await app.request(shareApiUrl)).status, 401);
    assert.equal(
      (await app.request(shareApiUrl, { headers: { Cookie: userB.cookie } })).status,
      404,
      'Cross-workspace user must not see share status',
    );
    assert.equal(
      (
        await app.request(shareApiUrl, {
          method: 'POST',
          headers: { Cookie: viewerA.cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'create' }),
        })
      ).status,
      403,
      'Workspace viewer cannot create share links',
    );
    assert.equal(
      (
        await app.request(shareApiUrl, {
          method: 'POST',
          headers: { Authorization: `Bearer ${readOnlyPatA.patToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'create' }),
        })
      ).status,
      403,
      'PAT lacking assets:write cannot create share links',
    );
    assert.equal(
      (
        await app.request(shareApiUrl, {
          method: 'POST',
          headers: { Cookie: readOnlyA.cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'create' }),
        })
      ).status,
      403,
      'Read-only workspace member cannot create share links',
    );
    assert.equal(
      (
        await app.request(shareApiUrl, {
          method: 'POST',
          headers: { Cookie: ownerA.cookie, Origin: 'https://evil.example.test', 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'create' }),
        })
      ).status,
      403,
      'Cross-origin cookie POST must fail CSRF check',
    );

    // 2. Owner reads empty share state, then creates share pinned to V1
    const initialStatus = await app.request(shareApiUrl, { headers: { Cookie: ownerA.cookie } });
    assert.equal(initialStatus.status, 200);
    assert.deepEqual(await initialStatus.json(), {
      assetId,
      versionId: versionV1Id,
      trashed: false,
      share: null,
    });

    // Viewer can read share status
    assert.equal((await app.request(shareApiUrl, { headers: { Cookie: viewerA.cookie } })).status, 200);

    const createdRes = await app.request(shareApiUrl, {
      method: 'POST',
      headers: { Cookie: ownerA.cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'create' }),
    });
    assert.equal(createdRes.status, 201);
    const createdBody = (await createdRes.json()) as {
      created: boolean;
      share: { slug: string; status: string; url: string; mediaUrl: string; rotationVersion: number };
    };
    assert.equal(createdBody.created, true);
    assert.equal(createdBody.share.status, 'active');
    assert.equal(createdBody.share.rotationVersion, 1);
    assert.equal(createdBody.share.url, `${SHARE_ORIGIN}/share/asset/${createdBody.share.slug}`);
    assert.equal(createdBody.share.mediaUrl, `${SHARE_ORIGIN}/share/asset/${createdBody.share.slug}/media`);

    // Add V2 to the same asset and advance currentVersionId to V2.
    pgClient.seed('asset_versions', {
      id: versionV2Id,
      workspace_id: workspaceA,
      asset_id: assetId,
      source: 'render',
      filename: 'media.mp4',
      display_name: 'Launch Trailer V2',
      sha256: createHash('sha256').update(v2Bytes).digest('hex'),
      size_bytes: v2Bytes.byteLength,
      mime_type: 'video/mp4',
      width: 1920,
      height: 1080,
      duration_sec: 15,
      references: [],
      shelf_project_id: v2Loc.projectId,
      shelf_path: v2Loc.path,
      shelf_revision: v2Loc.revision,
      shelf_etag: v2Loc.etag,
      source_project_id: sourceProjectId,
      source_project_version_id: randomUUID(),
      created_at: new Date(now.getTime() + 1000),
    });
    pgClient.rows('assets')[0]!.current_version_id = versionV2Id;

    // 3. Public viewer HTML + metadata + media streaming remain strictly pinned to V1 with zero leakage
    const htmlRes = await app.request(createdBody.share.url);
    assert.equal(htmlRes.status, 200);
    assertNoStoreHeaders(htmlRes, 'public viewer HTML');
    const htmlCsp = htmlRes.headers.get('content-security-policy') ?? '';
    assert.match(htmlCsp, /\bsandbox\b/);
    assert.match(htmlCsp, /script-src 'none'/);
    assert.doesNotMatch(htmlCsp, /allow-same-origin/);
    assert.doesNotMatch(htmlCsp, /allow-scripts/);
    const html = await htmlRes.text();
    assert.match(html, /<video[^>]+src="https:\/\/share\.open-design\.test\/share\/asset\/[^"]+\/media"[^>]+controls/);
    assert.ok(html.includes('Launch Trailer Final'));
    for (const secret of [
      sourceProjectId,
      sourceProjectVersionId,
      workspaceA,
      assetId,
      versionV1Id,
      versionV2Id,
      v1Loc.projectId,
      v1Loc.path,
      'INTERNAL_SECRET_PROMPT',
      'Secret Launch Motion Project',
    ]) {
      assert.ok(!html.includes(secret), `Viewer HTML leaked internal field: ${secret}`);
    }

    const metaRes = await app.request(`${SHARE_ORIGIN}/share/asset/${createdBody.share.slug}/meta`);
    assert.equal(metaRes.status, 200);
    assertNoStoreHeaders(metaRes, 'public meta JSON');
    const metaJson = (await metaRes.json()) as Record<string, unknown>;
    assert.equal(metaJson.title, 'Launch Trailer Final');
    assert.equal(metaJson.modality, 'video');
    assert.equal(metaJson.mimeType, 'video/mp4');
    assert.equal(metaJson.bytes, v1Bytes.byteLength);
    assert.equal(metaJson.readOnly, true);
    const serializedMeta = JSON.stringify(metaJson);
    for (const forbiddenKey of [
      'sourceProjectId',
      'sourceProjectVersionId',
      'workspaceId',
      'assetId',
      'versionId',
      's3Key',
      'shelfProjectId',
      'prompt',
      sourceProjectId,
      workspaceA,
    ]) {
      assert.ok(!serializedMeta.includes(forbiddenKey), `Public meta leaked: ${forbiddenKey}`);
    }

    // HEAD /media
    const headRes = await app.request(createdBody.share.mediaUrl, { method: 'HEAD' });
    assert.equal(headRes.status, 200);
    assertNoStoreHeaders(headRes, 'HEAD /media');
    assert.equal(headRes.headers.get('accept-ranges'), 'bytes');
    assert.equal(headRes.headers.get('content-length'), String(v1Bytes.byteLength));
    assert.match(headRes.headers.get('content-disposition') ?? '', /^inline;/);

    // Full GET /media returns V1 bytes (not V2!)
    const mediaRes = await app.request(createdBody.share.mediaUrl);
    assert.equal(mediaRes.status, 200);
    assertNoStoreHeaders(mediaRes, 'GET /media');
    assert.deepEqual(Buffer.from(await mediaRes.arrayBuffer()), v1Bytes);

    // Partial Range GET /media -> 206
    const rangeRes = await app.request(createdBody.share.mediaUrl, { headers: { Range: 'bytes=0-9' } });
    assert.equal(rangeRes.status, 206);
    assertNoStoreHeaders(rangeRes, 'Range 206 /media');
    assert.equal(rangeRes.headers.get('content-range'), `bytes 0-9/${v1Bytes.byteLength}`);
    assert.equal(rangeRes.headers.get('content-length'), '10');
    assert.equal(await rangeRes.text(), 'RENDER_V1_');

    // Unsatisfiable Range -> 416 with Content-Range
    const badRangeRes = await app.request(createdBody.share.mediaUrl, { headers: { Range: 'bytes=9999-10000' } });
    assert.equal(badRangeRes.status, 416);
    assertNoStoreHeaders(badRangeRes, 'Range 416 /media');
    assert.equal(badRangeRes.headers.get('content-range'), `bytes */${v1Bytes.byteLength}`);

    // Download flag -> attachment + sandbox CSP
    const dlRes = await app.request(`${createdBody.share.mediaUrl}?download=1`);
    assert.equal(dlRes.status, 200);
    assertNoStoreHeaders(dlRes, 'GET /media?download=1');
    assert.match(dlRes.headers.get('content-disposition') ?? '', /^attachment;.*Launch Trailer Final\.mp4/);
    assert.equal(dlRes.headers.get('content-security-policy'), "sandbox; default-src 'none'");

    // Host isolation: main app origin must NOT serve /share/asset/* when share origin differs
    assert.equal((await app.request(`${APP_ORIGIN}/share/asset/${createdBody.share.slug}`)).status, 404);
    assert.equal((await app.request(`${APP_ORIGIN}/share/asset/${createdBody.share.slug}/media`)).status, 404);

    // 4. Other signed-in account (Workspace B) can view V1 via share link, but stays denied on source project & library APIs
    const userBShareRes = await app.request(createdBody.share.mediaUrl, { headers: { Cookie: userB.cookie } });
    assert.equal(userBShareRes.status, 200);
    assertNoStoreHeaders(userBShareRes, 'Other account GET /media');
    assert.deepEqual(Buffer.from(await userBShareRes.arrayBuffer()), v1Bytes);

    // Anonymous and Workspace B cannot read or edit source project or library assets / V2
    for (const [label, headers] of [
      ['anonymous', {} as Record<string, string>],
      ['workspace-b', { Cookie: userB.cookie, Origin: APP_ORIGIN }],
    ] as const) {
      const expectedReadStatus = label === 'anonymous' ? 401 : 404;
      assert.equal(
        (await app.request(`${APP_ORIGIN}/motion-api/projects/${sourceProjectId}`, { headers })).status,
        expectedReadStatus,
        `${label} must not read source project`,
      );
      assert.equal(
        (
          await app.request(`${APP_ORIGIN}/motion-api/projects/${sourceProjectId}`, {
            method: 'PATCH',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: 'Hacked' }),
          })
        ).status,
        expectedReadStatus,
        `${label} must not edit source project`,
      );
      assert.equal(
        (await app.request(`${APP_ORIGIN}/motion-api/assets/${assetId}`, { headers })).status,
        expectedReadStatus,
        `${label} must not read library asset`,
      );
      assert.equal(
        (await app.request(`${APP_ORIGIN}/motion-api/assets/${assetId}/versions/${versionV2Id}/file`, { headers })).status,
        expectedReadStatus,
        `${label} must not read V2 bytes`,
      );
    }
  });

  it('immediately invalidates share links on rotate, stop, soft-trash, and version deletion, and sandboxes SVG media', async (t) => {
    const { app, pgClient, storage, seedActor } = await setupHarness(t);

    const workspaceId = randomUUID();
    const owner = await seedActor({ workspaceId, role: 'owner', email: 'owner@example.test' });
    const viewer = await seedActor({ workspaceId, role: 'viewer', email: 'viewer@example.test' });

    const assetId = randomUUID();
    const v1Id = randomUUID();
    const v2Id = randomUUID();
    const now = new Date();
    const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="10" height="10"/></svg>');
    const svgSha = createHash('sha256').update(svgBytes).digest('hex');
    const blobKey = workspaceBlobKey(workspaceId, svgSha);
    await storage.putObject(blobKey, svgBytes, 'image/svg+xml');
    pgClient.seed('workspace_blobs', {
      workspace_id: workspaceId,
      sha256: svgSha,
      size_bytes: svgBytes.byteLength,
      mime_type: 'image/svg+xml',
      s3_key: blobKey,
      metadata: null,
      ref_count: 2,
      zero_ref_since: null,
      gc_state: 'active',
      created_at: now,
    });
    pgClient.seed('assets', {
      id: assetId,
      workspace_id: workspaceId,
      name: 'Poster <script>alert("xss")</script>',
      modality: 'image',
      current_version_id: v1Id,
      trashed: false,
      trashed_at: null,
      created_at: now,
      updated_at: now,
    });
    pgClient.seed('asset_versions', {
      id: v1Id,
      workspace_id: workspaceId,
      asset_id: assetId,
      source: 'upload',
      filename: 'poster.svg',
      display_name: null,
      sha256: svgSha,
      size_bytes: svgBytes.byteLength,
      mime_type: 'image/svg+xml',
      width: 640,
      height: 480,
      duration_sec: null,
      references: [],
      shelf_project_id: null,
      shelf_path: null,
      shelf_revision: null,
      shelf_etag: null,
      source_project_id: null,
      source_project_version_id: null,
      created_at: now,
    });
    pgClient.seed('asset_versions', {
      id: v2Id,
      workspace_id: workspaceId,
      asset_id: assetId,
      source: 'upload',
      filename: 'poster-v2.svg',
      display_name: null,
      sha256: svgSha,
      size_bytes: svgBytes.byteLength,
      mime_type: 'image/svg+xml',
      width: 640,
      height: 480,
      duration_sec: null,
      references: [],
      shelf_project_id: null,
      shelf_path: null,
      shelf_revision: null,
      shelf_etag: null,
      source_project_id: null,
      source_project_version_id: null,
      created_at: new Date(now.getTime() + 1000),
    });

    const shareApi = `${APP_ORIGIN}/motion-api/assets/${assetId}/versions/${v1Id}/share`;

    // Create share for SVG asset
    const created = (await (
      await app.request(shareApi, {
        method: 'POST',
        headers: { Cookie: owner.cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'create' }),
      })
    ).json()) as { share: { slug: string; url: string; mediaUrl: string; rotationVersion: number } };
    const slug1 = created.share.slug;

    // Verify XSS escaping on HTML viewer and sandbox CSP on SVG media (GET & HEAD)
    const viewerHtml = await (await app.request(created.share.url)).text();
    assert.ok(!viewerHtml.includes('<script>alert("xss")</script>'), 'Title must be HTML-escaped');
    assert.ok(viewerHtml.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));

    for (const method of ['GET', 'HEAD'] as const) {
      const svgRes = await app.request(created.share.mediaUrl, { method });
      assert.equal(svgRes.status, 200);
      assertNoStoreHeaders(svgRes, `SVG ${method} /media`);
      assert.equal(svgRes.headers.get('content-type'), 'image/svg+xml');
      assert.equal(
        svgRes.headers.get('content-security-policy'),
        "sandbox; default-src 'none'; style-src 'unsafe-inline'",
      );
    }

    // Parameterized SVG MIME type must still receive the strict sandbox CSP
    const v1Row = pgClient.rows('asset_versions').find((r) => r.id === v1Id);
    assert.ok(v1Row);
    v1Row.mime_type = 'image/svg+xml; charset=utf-8';
    const paramSvgRes = await app.request(created.share.mediaUrl);
    assert.equal(paramSvgRes.status, 200);
    assert.equal(
      paramSvgRes.headers.get('content-security-policy'),
      "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    );
    v1Row.mime_type = 'image/svg+xml';

    // Non-JSON non-empty body is rejected with 400 and oversized body (>4 KiB) with 413
    const nonJsonPost = await app.request(shareApi, {
      method: 'POST',
      headers: { Cookie: owner.cookie, Origin: APP_ORIGIN, 'Content-Type': 'text/plain' },
      body: 'not-json',
    });
    assert.equal(nonJsonPost.status, 400);

    const oversizedPost = await app.request(shareApi, {
      method: 'POST',
      headers: { Cookie: owner.cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'create', padding: 'x'.repeat(5000) }),
    });
    assert.equal(oversizedPost.status, 413);

    // Rotate -> old slug1 immediately returns 404 across HTML, meta, GET/HEAD media; new slug2 works
    const rotated = (await (
      await app.request(shareApi, {
        method: 'POST',
        headers: { Cookie: owner.cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'rotate' }),
      })
    ).json()) as { rotated: boolean; share: { slug: string; url: string; mediaUrl: string; rotationVersion: number } };
    assert.equal(rotated.rotated, true);
    assert.notEqual(rotated.share.slug, slug1);
    assert.equal(rotated.share.rotationVersion, 2);

    for (const staleReq of [
      app.request(`${SHARE_ORIGIN}/share/asset/${slug1}`, { headers: { Accept: 'text/html', 'Accept-Language': 'zh-CN' } }),
      app.request(`${SHARE_ORIGIN}/share/asset/${slug1}/meta`),
      app.request(`${SHARE_ORIGIN}/share/asset/${slug1}/media`),
      app.request(`${SHARE_ORIGIN}/share/asset/${slug1}/media`, { method: 'HEAD' }),
    ]) {
      const res = await staleReq;
      assert.equal(res.status, 404);
      assertNoStoreHeaders(res, 'stale rotated slug');
      if (res.headers.get('content-type')?.includes('text/html')) {
        assert.match(res.headers.get('content-security-policy') ?? '', new RegExp(`frame-ancestors 'self' ${APP_ORIGIN}`));
      }
    }
    assert.equal((await app.request(rotated.share.mediaUrl)).status, 200);

    // Viewer cannot disable share
    assert.equal(
      (
        await app.request(shareApi, {
          method: 'DELETE',
          headers: { Cookie: viewer.cookie, Origin: APP_ORIGIN },
        })
      ).status,
      403,
    );

    // Owner stops share -> immediately 404 everywhere
    const stoppedRes = await app.request(shareApi, {
      method: 'DELETE',
      headers: { Cookie: owner.cookie, Origin: APP_ORIGIN },
    });
    assert.equal(stoppedRes.status, 200);
    const stoppedBody = (await stoppedRes.json()) as { share: { status: string; url: string | null; mediaUrl: string | null } };
    assert.equal(stoppedBody.share.status, 'stopped');
    assert.equal(stoppedBody.share.url, null);
    assert.equal(stoppedBody.share.mediaUrl, null);

    for (const stoppedReq of [
      app.request(rotated.share.url, { headers: { Accept: 'application/json' } }),
      app.request(`${SHARE_ORIGIN}/share/asset/${rotated.share.slug}/meta`),
      app.request(rotated.share.mediaUrl),
      app.request(rotated.share.mediaUrl, { method: 'HEAD' }),
    ]) {
      const res = await stoppedReq;
      assert.equal(res.status, 404);
      assertNoStoreHeaders(res, 'stopped share');
    }

    // Resume -> works again
    const resumed = (await (
      await app.request(shareApi, {
        method: 'POST',
        headers: { Cookie: owner.cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'resume' }),
      })
    ).json()) as { share: { status: string; url: string; mediaUrl: string } };
    assert.equal(resumed.share.status, 'active');
    assert.equal((await app.request(resumed.share.mediaUrl)).status, 200);

    // Move asset to trash -> immediately invalidates share, blocks creating new shares, and does not auto-resurrect on restore
    const trashRes = await app.request(`${APP_ORIGIN}/motion-api/assets/${assetId}`, {
      method: 'PATCH',
      headers: { Cookie: owner.cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    });
    assert.equal(trashRes.status, 200);

    const afterTrashHtml = await app.request(resumed.share.url);
    assert.equal(afterTrashHtml.status, 404);
    assertNoStoreHeaders(afterTrashHtml, 'trashed asset viewer');
    const afterTrashMedia = await app.request(resumed.share.mediaUrl);
    assert.equal(afterTrashMedia.status, 404);
    assertNoStoreHeaders(afterTrashMedia, 'trashed asset media');

    const createWhileTrashed = await app.request(shareApi, {
      method: 'POST',
      headers: { Cookie: owner.cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'create' }),
    });
    assert.equal(createWhileTrashed.status, 400);

    // Restoring from trash must keep previously invalidated share stopped until explicitly reopened
    const restoreRes = await app.request(`${APP_ORIGIN}/motion-api/assets/${assetId}`, {
      method: 'PATCH',
      headers: { Cookie: owner.cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: false }),
    });
    assert.equal(restoreRes.status, 200);
    assert.equal((await app.request(resumed.share.mediaUrl)).status, 404);

    // Reopen share, then delete V1 version -> share immediately returns 404
    const reopened = (await (
      await app.request(shareApi, {
        method: 'POST',
        headers: { Cookie: owner.cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'resume' }),
      })
    ).json()) as { share: { url: string; mediaUrl: string } };
    assert.equal((await app.request(reopened.share.mediaUrl)).status, 200);

    const delVerRes = await app.request(`${APP_ORIGIN}/motion-api/assets/${assetId}/versions/${v1Id}`, {
      method: 'DELETE',
      headers: { Cookie: owner.cookie, Origin: APP_ORIGIN },
    });
    assert.equal(delVerRes.status, 200);
    const afterDeleteMedia = await app.request(reopened.share.mediaUrl);
    assert.equal(afterDeleteMedia.status, 404);
    assertNoStoreHeaders(afterDeleteMedia, 'deleted version media');
  });

  it('rate-limits unauthenticated public /share/asset floods with 429 and no-store headers', async () => {
    const { createPublicAssetShareRoutes } = await import('../../src/routes/asset-shares.ts');
    const { WindowedRateLimiter } = await import('../../src/infra/request-rate-limit.ts');
    const stubService = {
      resolveActiveShare: async () => null,
      headPublicShareMedia: async () => {
        throw new Error('unexpected');
      },
      openPublicShareMedia: async () => {
        throw new Error('unexpected');
      },
    } as unknown as import('../../src/services/asset-share-service.ts').AssetShareService;

    const router = createPublicAssetShareRoutes({
      shareService: stubService,
      appOrigin: APP_ORIGIN,
      rateLimiter: new WindowedRateLimiter(),
      trustProxyHops: 1,
      rateLimitPolicy: { perKeyLimit: 2, globalLimit: 10, windowMs: 60_000 },
    });

    const slug = randomUUID();
    const first = await router.request(`/${slug}/meta`, { headers: { 'X-Forwarded-For': '203.0.113.9' } });
    const second = await router.request(`/${slug}/meta`, { headers: { 'X-Forwarded-For': '203.0.113.9' } });
    const third = await router.request(`/${slug}/meta`, { headers: { 'X-Forwarded-For': '203.0.113.9' } });
    assert.equal(first.status, 404);
    assert.equal(second.status, 404);
    assert.equal(third.status, 429);
    assert.equal(third.headers.get('retry-after'), '60');
    assertNoStoreHeaders(third, 'rate limited public asset share');

    // A distinct client IP still gets its own bucket
    const otherIp = await router.request(`/${slug}/meta`, { headers: { 'X-Forwarded-For': '203.0.113.10' } });
    assert.equal(otherIp.status, 404);
  });
});
