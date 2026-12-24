import test from 'node:test';
import assert from 'node:assert/strict';
import type { Client, QueryResult, QueryResultRow } from 'pg';
import {
  parseCliArgs,
  runLegacyDesignMigration,
  shouldUpdateExistingProject,
} from '../src/scripts/migrate-legacy-design-projects.js';

interface TargetProjectState {
  project_id: string;
  workspace_id: string;
  owner_app_user_id: string;
  owner_member_id: string;
  visibility: string;
  title: string;
  template_id: string | null;
  entry_path: string;
  shelf_project_id: string;
  shelf_scope_path: string;
  head_revision: string;
  current_version_id: string | null;
  scenario: string;
  design_system_id: string | null;
  origin_source: string;
  exports_shelf_project_id: string | null;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

function makeResult<T extends QueryResultRow>(rows: T[]): QueryResult<T> {
  return {
    rows,
    rowCount: rows.length,
    command: 'SELECT',
    oid: 0,
    fields: [],
  };
}

function createFakeSourceDb(state: {
  projects: Array<{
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
  }>;
  versions: Array<{
    project_id: string;
    version_id: string;
    number: number;
    data: Record<string, unknown>;
    created_at: Date;
  }>;
  exports: Array<{
    export_id: string;
    project_id: string;
    format: string;
    shelf_project_id: string;
    shelf_path: string;
    shelf_revision: string;
    data: Record<string, unknown>;
    created_at: Date;
  }>;
}) {
  return {
    async query<T extends QueryResultRow = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      if (normalized === 'BEGIN READ ONLY' || normalized === 'COMMIT' || normalized === 'ROLLBACK') {
        return makeResult([] as T[]);
      }
      if (normalized.includes('FROM public.design_projects dp')) {
        const since = params[0] ? Date.parse(String(params[0])) : null;
        const rows = state.projects.filter(p => (since === null ? true : p.updated_at.getTime() >= since));
        return makeResult(rows as unknown as T[]);
      }
      if (normalized.includes('FROM public.design_project_versions')) {
        const ids = new Set((params[0] as string[]) ?? []);
        return makeResult(state.versions.filter(v => ids.has(v.project_id)) as unknown as T[]);
      }
      if (normalized.includes('FROM public.design_exports')) {
        const ids = new Set((params[0] as string[]) ?? []);
        return makeResult(state.exports.filter(e => ids.has(e.project_id)) as unknown as T[]);
      }
      throw new Error(`Unexpected source SQL: ${normalized}`);
    },
  };
}

function createFakeTargetDb() {
  const projects = new Map<string, TargetProjectState>();
  const versions = new Map<string, { project_id: string; shelf_revision: string; version_id: string }>();
  const comments = new Map<string, { comment_id: string; project_id: string; body: string }>();
  const exportsMap = new Map<
    string,
    {
      export_id: string;
      project_id: string;
      workspace_id: string;
      owner_app_user_id: string;
      format: string;
      shelf_project_id: string;
      shelf_path: string;
      shelf_revision: string;
      record: Record<string, unknown>;
      created_at: Date;
    }
  >();

  return {
    projects,
    versions,
    comments,
    exportsMap,
    async query<T extends QueryResultRow = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<QueryResult<T>> {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      if (normalized === 'BEGIN' || normalized === 'COMMIT' || normalized === 'ROLLBACK') {
        return makeResult([] as T[]);
      }
      if (normalized.startsWith('SELECT project_id, head_revision, current_version_id, title, entry_path')) {
        const row = projects.get(String(params[0]));
        return makeResult((row ? [row] : []) as unknown as T[]);
      }
      if (normalized.startsWith('SELECT export_id FROM design_superagent_exports WHERE project_id = $1')) {
        const projectId = String(params[0]);
        const rows = [...exportsMap.values()]
          .filter(e => e.project_id === projectId)
          .map(e => ({ export_id: e.export_id }));
        return makeResult(rows as unknown as T[]);
      }
      if (normalized.startsWith('INSERT INTO design_projects')) {
        const shelfId = String(params[8]);
        for (const p of projects.values()) {
          if (p.shelf_project_id === shelfId) return makeResult([] as T[]);
        }
        const projectId = String(params[0]);
        projects.set(projectId, {
          project_id: projectId,
          workspace_id: String(params[1]),
          owner_app_user_id: String(params[2]),
          owner_member_id: String(params[3]),
          visibility: String(params[4]),
          title: String(params[5]),
          template_id: (params[6] as string | null) ?? null,
          entry_path: String(params[7]),
          shelf_project_id: shelfId,
          shelf_scope_path: String(params[9]),
          head_revision: String(params[10]),
          current_version_id: (params[11] as string | null) ?? null,
          scenario: String(params[12]),
          design_system_id: (params[13] as string | null) ?? null,
          origin_source: String(params[14]),
          exports_shelf_project_id: (params[15] as string | null) ?? null,
          created_at: params[16] as Date,
          updated_at: params[17] as Date,
          deleted_at: (params[18] as Date | null) ?? null,
        });
        return makeResult([{ project_id: projectId }] as unknown as T[]);
      }
      if (normalized.startsWith('INSERT INTO design_project_versions')) {
        const versionId = String(params[0]);
        const projectId = String(params[1]);
        const shelfRevision = String(params[2]);
        const key = `${projectId}:${shelfRevision}`;
        if (versions.has(key)) return makeResult([] as T[]);
        versions.set(key, { project_id: projectId, shelf_revision: shelfRevision, version_id: versionId });
        return makeResult([{ version_id: versionId }] as unknown as T[]);
      }
      if (normalized.startsWith('UPDATE design_projects SET head_revision = $2')) {
        const projectId = String(params[0]);
        const existing = projects.get(projectId)!;
        const incomingUpdatedAt = params[6] as Date;
        projects.set(projectId, {
          ...existing,
          head_revision: String(params[1]),
          current_version_id: (params[2] as string | null) ?? existing.current_version_id,
          title: String(params[3]),
          entry_path: String(params[4]),
          exports_shelf_project_id: (params[5] as string | null) ?? existing.exports_shelf_project_id,
          updated_at: incomingUpdatedAt > existing.updated_at ? incomingUpdatedAt : existing.updated_at,
          deleted_at: (params[7] as Date | null) ?? null,
        });
        return makeResult([] as T[]);
      }
      if (normalized.startsWith('UPDATE design_projects SET current_version_id = COALESCE($2')) {
        const projectId = String(params[0]);
        const existing = projects.get(projectId)!;
        const incomingUpdatedAt = params[5] as Date;
        projects.set(projectId, {
          ...existing,
          current_version_id: (params[1] as string | null) ?? existing.current_version_id,
          title: String(params[2]),
          entry_path: String(params[3]),
          exports_shelf_project_id: (params[4] as string | null) ?? existing.exports_shelf_project_id,
          updated_at: incomingUpdatedAt > existing.updated_at ? incomingUpdatedAt : existing.updated_at,
          deleted_at: (params[6] as Date | null) ?? null,
        });
        return makeResult([] as T[]);
      }
      if (normalized.startsWith('INSERT INTO design_superagent_exports')) {
        const exportId = String(params[0]);
        if (exportsMap.has(exportId)) return makeResult([] as T[]);
        exportsMap.set(exportId, {
          export_id: exportId,
          project_id: String(params[1]),
          workspace_id: String(params[2]),
          owner_app_user_id: String(params[3]),
          format: String(params[4]),
          shelf_project_id: String(params[5]),
          shelf_path: String(params[6]),
          shelf_revision: String(params[7]),
          record: JSON.parse(String(params[8])) as Record<string, unknown>,
          created_at: params[9] as Date,
        });
        return makeResult([{ export_id: exportId }] as unknown as T[]);
      }
      if (normalized.startsWith('INSERT INTO design_project_comments')) {
        const commentId = String(params[0]);
        if (comments.has(commentId)) return makeResult([] as T[]);
        comments.set(commentId, {
          comment_id: commentId,
          project_id: String(params[1]),
          body: String(params[6]),
        });
        return makeResult([{ comment_id: commentId }] as unknown as T[]);
      }
      throw new Error(`Unexpected target SQL: ${normalized}`);
    },
  };
}

test('shouldUpdateExistingProject detects non-revision metadata updates without overwriting newer target rows', () => {
  const t1 = new Date('2026-12-24T10:00:00.000Z');
  const t2 = new Date('2026-12-24T10:05:00.000Z');
  const baseExisting = {
    project_id: 'p1',
    head_revision: '2',
    current_version_id: 'v2',
    title: 'Old Title',
    entry_path: 'index.html',
    exports_shelf_project_id: null,
    updated_at: t1,
    deleted_at: null,
  };

  // Pure rename with same revision and newer updatedAt -> sync_metadata
  assert.equal(
    shouldUpdateExistingProject(baseExisting, {
      highestRevision: 2n,
      currentVersionId: 'v2',
      title: 'Renamed Title',
      entryPath: 'index.html',
      exportsShelfProjectId: null,
      updatedAt: t2,
      deletedAt: null,
    }),
    'sync_metadata',
  );

  // Move to trash with same revision -> sync_metadata
  assert.equal(
    shouldUpdateExistingProject(baseExisting, {
      highestRevision: 2n,
      currentVersionId: 'v2',
      title: 'Old Title',
      entryPath: 'index.html',
      exportsShelfProjectId: null,
      updatedAt: t2,
      deletedAt: t2,
    }),
    'sync_metadata',
  );

  // Restore from trash with same revision -> sync_metadata
  assert.equal(
    shouldUpdateExistingProject({ ...baseExisting, deleted_at: t1 }, {
      highestRevision: 2n,
      currentVersionId: 'v2',
      title: 'Old Title',
      entryPath: 'index.html',
      exportsShelfProjectId: null,
      updatedAt: t2,
      deletedAt: null,
    }),
    'sync_metadata',
  );

  // No-op when incoming updatedAt is not newer than target (protects new entrypoint edits)
  assert.equal(
    shouldUpdateExistingProject({ ...baseExisting, updated_at: t2 }, {
      highestRevision: 2n,
      currentVersionId: 'v2',
      title: 'Stale Legacy Title',
      entryPath: 'index.html',
      exportsShelfProjectId: null,
      updatedAt: t1,
      deletedAt: null,
    }),
    'none',
  );

  // Never overwrite when target revision has already moved ahead via new entrypoint
  assert.equal(
    shouldUpdateExistingProject({ ...baseExisting, head_revision: '3' }, {
      highestRevision: 2n,
      currentVersionId: 'v2',
      title: 'Stale Legacy Title',
      entryPath: 'index.html',
      exportsShelfProjectId: null,
      updatedAt: t2,
      deletedAt: t2,
    }),
    'none',
  );

  // Revision increased -> advance_revision
  assert.equal(
    shouldUpdateExistingProject(baseExisting, {
      highestRevision: 3n,
      currentVersionId: 'v3',
      title: 'Old Title',
      entryPath: 'index.html',
      exportsShelfProjectId: null,
      updatedAt: t2,
      deletedAt: null,
    }),
    'advance_revision',
  );
});

test('incremental migration syncs rename, trash/restore, and legacy exports idempotently with matching dry-run', async () => {
  const t1 = new Date('2026-12-24T10:00:00.000Z');
  const t2 = new Date('2026-12-24T10:02:00.000Z');
  const t3 = new Date('2026-12-24T10:04:00.000Z');

  const sourceState: Parameters<typeof createFakeSourceDb>[0] = {
    projects: [
      {
        workspace_id: 'ws-int-1',
        user_id: 'u-int-1',
        project_id: 'proj-1',
        current_version_id: 'v1',
        data: {
          id: 'proj-1',
          title: 'Initial Title',
          entry: 'index.html',
          shelfProjectId: 'shelf-1',
          createdAt: t1.toISOString(),
          updatedAt: t1.toISOString(),
          trashedAt: null,
        },
        comments: [{ id: 'c1', text: 'Needs polish', status: 'open', createdAt: t1.toISOString() }],
        updated_at: t1,
        canonical_workspace_id: 'ws_amr_1',
        workspace_type: 'personal',
        canonical_app_user_id: 'user_amr_1',
      },
      {
        workspace_id: 'ws-int-1',
        user_id: 'u-int-1',
        project_id: 'proj-mutated-in-new',
        current_version_id: 'v1',
        data: {
          id: 'proj-mutated-in-new',
          title: 'Legacy Title',
          entry: 'index.html',
          shelfProjectId: 'shelf-2',
          createdAt: t1.toISOString(),
          updatedAt: t1.toISOString(),
        },
        comments: [],
        updated_at: t1,
        canonical_workspace_id: 'ws_amr_1',
        workspace_type: 'personal',
        canonical_app_user_id: 'user_amr_1',
      },
    ],
    versions: [
      {
        project_id: 'proj-1',
        version_id: 'v1',
        number: 1,
        data: { id: 'v1', number: 1, revision: '1', label: 'v1', source: 'create', files: [] },
        created_at: t1,
      },
      {
        project_id: 'proj-mutated-in-new',
        version_id: 'v1',
        number: 1,
        data: { id: 'v1', number: 1, revision: '1', label: 'v1', source: 'create', files: [] },
        created_at: t1,
      },
    ],
    exports: [
      {
        export_id: 'exp-1',
        project_id: 'proj-1',
        format: 'zip',
        shelf_project_id: 'shelf-exp-1',
        shelf_path: 'exports/exp-1.zip',
        shelf_revision: '1',
        data: { exportId: 'exp-1', format: 'zip', filename: 'site.zip', sizeBytes: 123, createdAt: t1.toISOString() },
        created_at: t1,
      },
    ],
  };

  const sourceDb = createFakeSourceDb(sourceState) as unknown as Pick<Client, 'query'>;
  const targetDb = createFakeTargetDb();
  const targetQuery = targetDb as unknown as Pick<Client, 'query'>;

  // Pass 1: full migration with comments and exports
  const pass1 = await runLegacyDesignMigration(sourceDb, targetQuery, {
    mode: 'full',
    includeComments: true,
    includeExports: true,
  });
  assert.equal(pass1.insertedProjects, 2);
  assert.equal(pass1.insertedVersions, 2);
  assert.equal(pass1.insertedComments, 1);
  assert.equal(pass1.insertedExports, 1);
  assert.equal(targetDb.exportsMap.get('exp-1')?.workspace_id, 'ws_amr_1');

  // Window mutation 1: proj-1 is renamed & trashed without bumping revision, and gets a new export
  sourceState.projects[0]!.data = {
    ...sourceState.projects[0]!.data,
    title: 'Renamed During Cutover',
    exportsShelfProjectId: 'shelf-exp-1',
    trashedAt: t2.toISOString(),
    updatedAt: t2.toISOString(),
  };
  sourceState.projects[0]!.updated_at = t2;
  sourceState.exports.push({
    export_id: 'exp-2',
    project_id: 'proj-1',
    format: 'html',
    shelf_project_id: 'shelf-exp-1',
    shelf_path: 'exports/exp-2.html',
    shelf_revision: '2',
    data: { exportId: 'exp-2', format: 'html', filename: 'index.html', sizeBytes: 456, createdAt: t2.toISOString() },
    created_at: t2,
  });

  // Simulate proj-mutated-in-new already edited via the new entrypoint (revision 2)
  const mutatedTarget = targetDb.projects.get('proj-mutated-in-new')!;
  mutatedTarget.head_revision = '2';
  mutatedTarget.title = 'Edited In New Entrypoint';
  sourceState.projects[1]!.data = {
    ...sourceState.projects[1]!.data,
    title: 'Stale Legacy Rename',
    updatedAt: t2.toISOString(),
  };
  sourceState.projects[1]!.updated_at = t2;

  // Dry-run matches actual Pass 2 counts
  const dryRun = await runLegacyDesignMigration(sourceDb, targetQuery, {
    mode: 'incremental',
    sinceIso: t2.toISOString(),
    overlapMinutes: 1,
    includeComments: true,
    includeExports: true,
    dryRun: true,
  });
  assert.equal(dryRun.updatedProjects, 1);
  assert.equal(dryRun.skippedProjects, 1);
  assert.equal(dryRun.insertedExports, 1);

  // Actual Pass 2 execution
  const pass2 = await runLegacyDesignMigration(sourceDb, targetQuery, {
    mode: 'incremental',
    sinceIso: t2.toISOString(),
    overlapMinutes: 1,
    includeComments: true,
    includeExports: true,
  });
  assert.equal(pass2.updatedProjects, 1);
  assert.equal(pass2.skippedProjects, 1);
  assert.equal(pass2.insertedExports, 1);

  const p1After = targetDb.projects.get('proj-1')!;
  assert.equal(p1After.title, 'Renamed During Cutover');
  assert.equal(p1After.exports_shelf_project_id, 'shelf-exp-1');
  assert.equal(p1After.deleted_at?.toISOString(), t2.toISOString());
  assert.equal(targetDb.exportsMap.size, 2);

  // New entrypoint row was strictly protected from overwrite
  assert.equal(targetDb.projects.get('proj-mutated-in-new')?.title, 'Edited In New Entrypoint');

  // Window mutation 2: proj-1 restored from trash -> deleted_at cleared back to null
  sourceState.projects[0]!.data = {
    ...sourceState.projects[0]!.data,
    trashedAt: null,
    updatedAt: t3.toISOString(),
  };
  sourceState.projects[0]!.updated_at = t3;
  const pass3 = await runLegacyDesignMigration(sourceDb, targetQuery, {
    mode: 'incremental',
    sinceIso: t3.toISOString(),
    overlapMinutes: 1,
    includeExports: true,
  });
  assert.equal(pass3.updatedProjects, 1);
  assert.equal(pass3.insertedExports, 0);
  assert.equal(targetDb.projects.get('proj-1')?.deleted_at, null);
});

test('parseCliArgs parses --include-comments and --include-exports flags', () => {
  const opts = parseCliArgs([
    '--mode=incremental',
    '--since=2026-12-24T12:00:00Z',
    '--overlap-minutes=10',
    '--include-comments',
    '--include-exports',
    '--dry-run',
  ]);
  assert.deepEqual(opts, {
    mode: 'incremental',
    sinceIso: '2026-12-24T12:00:00Z',
    overlapMinutes: 10,
    includeComments: true,
    includeExports: true,
    dryRun: true,
  });
});
