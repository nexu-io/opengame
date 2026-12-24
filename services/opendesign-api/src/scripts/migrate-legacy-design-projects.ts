/**
 * Standalone offline two-phase migration CLI: copies legacy Design Studio metadata
 * from `opengame` PostgreSQL (`public.design_projects`, `public.design_project_versions`)
 * into the independent `opendesign` PostgreSQL database (`design_projects`,
 * `design_project_versions`, optional `design_project_comments`).
 *
 * Zero file copying: reuses existing `shelf_project_id` references in shared AMR Shelf.
 * Never imported or executed inside the online `opendesign-api` HTTP request path.
 *
 * Usage:
 *   Pass 1 (after dark release, before cutover):
 *     OPENGAME_DATABASE_URL=... OPENDESIGN_DATABASE_URL=... \
 *       node services/opendesign-api/dist/scripts/migrate-legacy-design-projects.js --mode=full
 *
 *   Pass 2 (immediately after cutover closes legacy `/motion-api/design/*` writes):
 *     OPENGAME_DATABASE_URL=... OPENDESIGN_DATABASE_URL=... \
 *       node services/opendesign-api/dist/scripts/migrate-legacy-design-projects.js --mode=incremental --since=<T1_ISO>
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';

export interface LegacyMigrationOptions {
  mode: 'full' | 'incremental';
  sinceIso?: string;
  overlapMinutes?: number;
  includeComments?: boolean;
  dryRun?: boolean;
}

export interface LegacyMigrationReport {
  mode: 'full' | 'incremental';
  watermarkIso: string;
  windowStartIso: string | null;
  dryRun: boolean;
  scannedProjects: number;
  insertedProjects: number;
  updatedProjects: number;
  skippedProjects: number;
  insertedVersions: number;
  insertedComments: number;
}

interface LegacyProjectRow {
  workspace_id: string;
  user_id: string;
  project_id: string;
  current_version_id: string | null;
  data: Record<string, unknown>;
  comments: unknown[];
  updated_at: Date;
  canonical_workspace_id: string;
  workspace_type: string | null;
  canonical_app_user_id: string;
}

interface LegacyVersionRow {
  project_id: string;
  version_id: string;
  number: number;
  data: Record<string, unknown>;
  created_at: Date;
}

function mapLegacyVersionSource(raw: unknown): 'init' | 'manual' | 'visual' | 'agent' | 'restore' | 'fork' | 'import' {
  switch (raw) {
    case 'agent':
      return 'agent';
    case 'manual':
      return 'manual';
    case 'restore':
      return 'restore';
    case 'import':
      return 'import';
    case 'visual':
      return 'visual';
    case 'fork':
      return 'fork';
    case 'create':
    case 'init':
    default:
      return 'init';
  }
}

function toTimestamp(raw: unknown, fallback: Date): Date {
  if (typeof raw === 'number' && Number.isFinite(raw)) return new Date(raw);
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return new Date(parsed);
  }
  return fallback;
}

function parseShelfRevision(raw: unknown, fallbackNumber: number): string {
  if (typeof raw === 'string' && /^[1-9]\d*$/.test(raw.trim())) return raw.trim();
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1) return String(raw);
  return String(Math.max(1, fallbackNumber));
}

function normalizeManifest(rawFiles: unknown) {
  if (!Array.isArray(rawFiles)) return [];
  return rawFiles
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map(item => ({
      path: typeof item.path === 'string' ? item.path : 'index.html',
      blobSha256: typeof item.sha256 === 'string' ? item.sha256 : (typeof item.blobSha256 === 'string' ? item.blobSha256 : ''),
      sizeBytes: typeof item.size === 'number' ? item.size : (typeof item.sizeBytes === 'number' ? item.sizeBytes : 0),
    }));
}

export async function runLegacyDesignMigration(
  sourceDb: Pick<Client, 'query'>,
  targetDb: Pick<Client, 'query'>,
  options: LegacyMigrationOptions,
): Promise<LegacyMigrationReport> {
  const overlapMinutes = options.overlapMinutes ?? 5;
  const watermarkIso = new Date().toISOString();
  let windowStartIso: string | null = null;

  if (options.mode === 'incremental') {
    if (!options.sinceIso || !Number.isFinite(Date.parse(options.sinceIso))) {
      throw new Error('--since=<ISO timestamp> is required for --mode=incremental');
    }
    const startMs = Date.parse(options.sinceIso) - overlapMinutes * 60_000;
    windowStartIso = new Date(startMs).toISOString();
  }

  let legacyProjects: LegacyProjectRow[] = [];
  const versionsByProject = new Map<string, LegacyVersionRow[]>();

  // Read legacy data strictly inside a READ ONLY transaction on opengame PG.
  await sourceDb.query('BEGIN READ ONLY');
  try {
    const projectSql = `
      SELECT
        dp.workspace_id,
        dp.user_id,
        dp.project_id,
        dp.current_version_id,
        dp.data,
        dp.comments,
        dp.updated_at,
        COALESCE(NULLIF(BTRIM(w.external_workspace_id), ''), dp.workspace_id::text) AS canonical_workspace_id,
        w.workspace_type,
        COALESCE(NULLIF(BTRIM(u.app_user_id), ''), dp.user_id::text) AS canonical_app_user_id
      FROM public.design_projects dp
      LEFT JOIN public.workspaces w ON w.id = dp.workspace_id
      LEFT JOIN public.users u ON u.id = dp.user_id
      ${windowStartIso ? 'WHERE dp.updated_at >= $1' : ''}
      ORDER BY dp.updated_at ASC, dp.project_id ASC
    `;
    const projectRes = await sourceDb.query<LegacyProjectRow>(projectSql, windowStartIso ? [windowStartIso] : []);
    legacyProjects = projectRes.rows;

    if (legacyProjects.length > 0) {
      const projectIds = legacyProjects.map(row => row.project_id);
      const versionRes = await sourceDb.query<LegacyVersionRow>(
        `SELECT project_id, version_id, number, data, created_at
           FROM public.design_project_versions
          WHERE project_id = ANY($1::text[])
          ORDER BY project_id ASC, number ASC, created_at ASC`,
        [projectIds],
      );
      for (const ver of versionRes.rows) {
        const list = versionsByProject.get(ver.project_id) ?? [];
        list.push(ver);
        versionsByProject.set(ver.project_id, list);
      }
    }
    await sourceDb.query('COMMIT');
  } catch (error) {
    await sourceDb.query('ROLLBACK').catch(() => {});
    throw error;
  }

  const report: LegacyMigrationReport = {
    mode: options.mode,
    watermarkIso,
    windowStartIso,
    dryRun: Boolean(options.dryRun),
    scannedProjects: legacyProjects.length,
    insertedProjects: 0,
    updatedProjects: 0,
    skippedProjects: 0,
    insertedVersions: 0,
    insertedComments: 0,
  };

  for (const row of legacyProjects) {
    const data = row.data && typeof row.data === 'object' ? row.data : {};
    const shelfProjectId = typeof data.shelfProjectId === 'string' && data.shelfProjectId.trim()
      ? data.shelfProjectId.trim()
      : null;
    if (!shelfProjectId) {
      // Legacy local-disk-only rows without Shelf backing cannot be migrated without file copy.
      report.skippedProjects += 1;
      continue;
    }

    const legacyVersions = versionsByProject.get(row.project_id) ?? [];
    const highestRevision = legacyVersions.reduce((max, ver) => {
      const rev = BigInt(parseShelfRevision(ver.data?.revision, ver.number));
      return rev > max ? rev : max;
    }, 1n);

    const title = typeof data.title === 'string' && data.title.trim() ? data.title.trim() : 'Untitled design';
    const entryPath = typeof data.entry === 'string' && data.entry.trim() ? data.entry.trim() : 'index.html';
    const scenario = typeof data.scenario === 'string' && data.scenario.trim() ? data.scenario.trim() : 'prototype';
    const templateId = typeof data.templateId === 'string' && data.templateId.trim() ? data.templateId.trim() : null;
    const designSystemId = typeof data.designSystemId === 'string' && data.designSystemId.trim() ? data.designSystemId.trim() : null;
    const originSource = typeof data.source === 'string' && data.source.trim() ? data.source.trim() : 'blank';
    const exportsShelfProjectId = typeof data.exportsShelfProjectId === 'string' && data.exportsShelfProjectId.trim()
      ? data.exportsShelfProjectId.trim()
      : null;
    const visibility = row.workspace_type === 'team' ? 'team' : 'private';
    const createdAt = toTimestamp(data.createdAt, row.updated_at);
    const updatedAt = toTimestamp(data.updatedAt, row.updated_at);
    const deletedAt = data.trashedAt ? toTimestamp(data.trashedAt, row.updated_at) : null;

    if (options.dryRun) {
      const existing = await targetDb.query<{ project_id: string; head_revision: string; updated_at: Date }>(
        'SELECT project_id, head_revision, updated_at FROM design_projects WHERE project_id = $1',
        [row.project_id],
      );
      if (!existing.rows.length) {
        report.insertedProjects += 1;
        report.insertedVersions += legacyVersions.length;
      } else if (BigInt(existing.rows[0]!.head_revision) < highestRevision) {
        report.updatedProjects += 1;
      } else {
        report.skippedProjects += 1;
      }
      continue;
    }

    await targetDb.query('BEGIN');
    try {
      const existingRes = await targetDb.query<{
        project_id: string;
        head_revision: string;
        current_version_id: string | null;
        updated_at: Date;
      }>(
        'SELECT project_id, head_revision, current_version_id, updated_at FROM design_projects WHERE project_id = $1 FOR UPDATE',
        [row.project_id],
      );

      let isNewProject = false;
      const existing = existingRes.rows[0];
      if (!existing) {
        const insertRes = await targetDb.query(
          `INSERT INTO design_projects
            (project_id, workspace_id, owner_app_user_id, owner_member_id, visibility, title,
             template_id, entry_path, shelf_project_id, shelf_scope_path, head_revision,
             current_version_id, scenario, design_system_id, origin_source, exports_shelf_project_id,
             created_at, updated_at, deleted_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
           ON CONFLICT (shelf_project_id) DO NOTHING
           RETURNING project_id`,
          [
            row.project_id,
            row.canonical_workspace_id,
            row.canonical_app_user_id,
            row.canonical_app_user_id,
            visibility,
            title,
            templateId,
            entryPath,
            shelfProjectId,
            '',
            String(highestRevision),
            row.current_version_id,
            scenario,
            designSystemId,
            originSource,
            exportsShelfProjectId,
            createdAt,
            updatedAt,
            deletedAt,
          ],
        );
        if (insertRes.rows.length > 0) {
          isNewProject = true;
          report.insertedProjects += 1;
        } else {
          report.skippedProjects += 1;
          await targetDb.query('COMMIT');
          continue;
        }
      }

      let addedVersionCount = 0;
      for (const ver of legacyVersions) {
        const vData = ver.data && typeof ver.data === 'object' ? ver.data : {};
        const shelfRevision = parseShelfRevision(vData.revision, ver.number);
        const label = typeof vData.label === 'string' ? vData.label : `v${ver.number}`;
        const summary = typeof vData.summary === 'string' ? vData.summary : '';
        const prompt = typeof vData.prompt === 'string' ? vData.prompt : null;
        const filesManifest = normalizeManifest(vData.files);
        const vCreatedAt = toTimestamp(vData.createdAt, ver.created_at);

        const verInsert = await targetDb.query(
          `INSERT INTO design_project_versions
            (version_id, project_id, shelf_revision, source, label, summary, prompt,
             created_by_app_user_id, created_by_member_id, files_manifest, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)
           ON CONFLICT (project_id, shelf_revision) DO NOTHING
           RETURNING version_id`,
          [
            ver.version_id,
            row.project_id,
            shelfRevision,
            mapLegacyVersionSource(vData.source),
            label,
            summary,
            prompt,
            row.canonical_app_user_id,
            row.canonical_app_user_id,
            JSON.stringify(filesManifest),
            vCreatedAt,
          ],
        );
        if (verInsert.rows.length > 0) {
          addedVersionCount += 1;
        }
      }
      report.insertedVersions += addedVersionCount;

      if (!isNewProject && existing) {
        // Only advance head_revision/current_version_id if the project has NOT been mutated ahead by the new entrypoint.
        const targetHead = BigInt(existing.head_revision);
        if (highestRevision > targetHead) {
          const targetCurrentVersion = row.current_version_id ?? existing.current_version_id;
          await targetDb.query(
            `UPDATE design_projects
                SET head_revision = $2,
                    current_version_id = COALESCE($3, current_version_id),
                    title = $4,
                    entry_path = $5,
                    updated_at = GREATEST(updated_at, $6),
                    deleted_at = $7
              WHERE project_id = $1`,
            [row.project_id, String(highestRevision), targetCurrentVersion, title, entryPath, updatedAt, deletedAt],
          );
          report.updatedProjects += 1;
        } else if (addedVersionCount > 0) {
          report.updatedProjects += 1;
        } else {
          report.skippedProjects += 1;
        }
      }

      if (options.includeComments && Array.isArray(row.comments)) {
        for (const rawComment of row.comments) {
          if (!rawComment || typeof rawComment !== 'object') continue;
          const comment = rawComment as Record<string, unknown>;
          const commentId = typeof comment.id === 'string' && comment.id.trim() ? comment.id.trim() : null;
          const bodyText = typeof comment.text === 'string' ? comment.text : '';
          if (!commentId || !bodyText) continue;
          const anchor = comment.anchor && typeof comment.anchor === 'object' ? (comment.anchor as Record<string, unknown>) : {};
          const filePath = typeof anchor.filePath === 'string' ? anchor.filePath : 'index.html';
          const status = comment.status === 'resolved' ? 'resolved' : 'open';
          const cInsert = await targetDb.query(
            `INSERT INTO design_project_comments
              (comment_id, project_id, author_app_user_id, author_member_id, author_display_name,
               file_path, anchor, body, status, shelf_revision, created_at, updated_at)
             VALUES ($1,$2,$3,$4,'',$5,$6::jsonb,$7,$8,$9,$10,$11)
             ON CONFLICT (comment_id) DO NOTHING
             RETURNING comment_id`,
            [
              commentId,
              row.project_id,
              row.canonical_app_user_id,
              row.canonical_app_user_id,
              filePath,
              JSON.stringify(anchor),
              bodyText,
              status,
              String(highestRevision),
              toTimestamp(comment.createdAt, createdAt),
              toTimestamp(comment.updatedAt, updatedAt),
            ],
          );
          if (cInsert.rows.length > 0) report.insertedComments += 1;
        }
      }

      await targetDb.query('COMMIT');
    } catch (error) {
      await targetDb.query('ROLLBACK').catch(() => {});
      throw error;
    }
  }

  return report;
}

function parseCliArgs(argv: string[]): LegacyMigrationOptions {
  let mode: 'full' | 'incremental' = 'full';
  let sinceIso: string | undefined;
  let overlapMinutes = 5;
  let includeComments = false;
  let dryRun = false;

  for (const arg of argv) {
    if (arg.startsWith('--mode=')) {
      const value = arg.slice('--mode='.length);
      if (value !== 'full' && value !== 'incremental') {
        throw new Error(`Invalid --mode=${value}; expected full or incremental`);
      }
      mode = value;
    } else if (arg.startsWith('--since=')) {
      sinceIso = arg.slice('--since='.length);
    } else if (arg.startsWith('--overlap-minutes=')) {
      overlapMinutes = Number(arg.slice('--overlap-minutes='.length));
    } else if (arg === '--include-comments') {
      includeComments = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    }
  }

  return {
    mode,
    ...(sinceIso !== undefined ? { sinceIso } : {}),
    overlapMinutes,
    includeComments,
    dryRun,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sourceUrl = process.env.OPENGAME_DATABASE_URL?.trim();
  const targetUrl = process.env.OPENDESIGN_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim();
  if (!sourceUrl || !targetUrl) {
    throw new Error('OPENGAME_DATABASE_URL and OPENDESIGN_DATABASE_URL (or DATABASE_URL) are required');
  }
  const options = parseCliArgs(process.argv.slice(2));
  const sourceDb = new Client({ connectionString: sourceUrl, connectionTimeoutMillis: 10_000 });
  const targetDb = new Client({ connectionString: targetUrl, connectionTimeoutMillis: 10_000 });
  try {
    await Promise.all([sourceDb.connect(), targetDb.connect()]);
    const report = await runLegacyDesignMigration(sourceDb, targetDb, options);
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await Promise.allSettled([sourceDb.end(), targetDb.end()]);
  }
}
