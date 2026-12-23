import test from 'node:test';
import assert from 'node:assert/strict';
import type { Pool } from 'pg';
import { Hono } from 'hono';
import type { CloudEnv } from '../../auth/session.ts';
import type { WorkspaceActor } from '../../../../../../packages/opentv-shared/cloud-contracts.ts';
import { projects } from './index.ts';

type StoredProject = {
  workspace_id: string;
  project_id: string;
  owner_member_id: string;
  title: string;
  visibility: 'private' | 'team';
  created_at: string;
};

type StoredCanvas = {
  workspace_id: string;
  project_id: string;
  canvas_id: string;
  graph: Record<string, unknown>;
  node_positions: Record<string, unknown>;
  revision: number;
};

function createInMemoryTvDb() {
  const projectRows: StoredProject[] = [];
  const canvasRows: StoredCanvas[] = [];

  const isVisible = (row: StoredProject, wsType: string, memberId: string) =>
    wsType !== 'team' || row.owner_member_id === memberId || row.visibility === 'team';

  const toProjectDto = (row: StoredProject) => ({
    id: row.project_id,
    title: row.title,
    name: row.title,
    visibility: row.visibility,
    ownerMemberId: row.owner_member_id,
    createdAt: row.created_at,
  });

  const query = async (sql: string, params: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    if (normalized === 'BEGIN' || normalized === 'COMMIT' || normalized === 'ROLLBACK') {
      return { rows: [], rowCount: 0 };
    }
    if (normalized.startsWith('INSERT INTO tv_projects(')) {
      const colsMatch = /^INSERT INTO tv_projects\(([^)]+)\)/.exec(normalized);
      const cols = colsMatch ? colsMatch[1].split(',').map(col => col.trim()) : [];
      const colVal = (name: string, fallbackIndex: number) => {
        const idx = cols.indexOf(name);
        return params[idx >= 0 ? idx : fallbackIndex];
      };
      const row: StoredProject = {
        workspace_id: String(colVal('workspace_id', 0)),
        project_id: String(colVal('project_id', 1)),
        owner_member_id: String(colVal('owner_member_id', 2)),
        title: String(colVal('title', 3)),
        visibility: colVal('visibility', 7) as 'private' | 'team',
        created_at: new Date().toISOString(),
      };
      projectRows.push(row);
      return { rows: [toProjectDto(row)], rowCount: 1 };
    }
    if (normalized.startsWith('INSERT INTO tv_canvases(') && normalized.includes('VALUES')) {
      const [workspace_id, project_id, canvas_id, graph, node_positions] = params as [
        string,
        string,
        string,
        Record<string, unknown>,
        Record<string, unknown>,
      ];
      const row: StoredCanvas = { workspace_id, project_id, canvas_id, graph, node_positions, revision: 1 };
      canvasRows.push(row);
      return { rows: [{ id: canvas_id, graph, nodePositions: node_positions, revision: '1' }], rowCount: 1 };
    }
    if (normalized.includes('FROM tv_projects WHERE workspace_id = $1 AND project_id <> $2')) {
      const [wsId, internalId, wsType, memberId] = params as [string, string, string, string];
      const matched = projectRows.filter(
        r => r.workspace_id === wsId && r.project_id !== internalId && isVisible(r, wsType, memberId),
      );
      return { rows: matched.map(toProjectDto), rowCount: matched.length };
    }
    if (normalized.startsWith('SELECT owner_member_id, visibility FROM tv_projects')) {
      const [wsId, projectId, wsType, memberId] = params as [string, string, string, string];
      const matched = projectRows.filter(
        r => r.workspace_id === wsId && r.project_id === projectId && isVisible(r, wsType, memberId),
      );
      return { rows: matched, rowCount: matched.length };
    }
    if (normalized.startsWith('SELECT p.owner_member_id, p.visibility FROM tv_projects p')) {
      const [wsId, projectId, wsType, memberId] = params as [string, string, string, string];
      const matched = projectRows.filter(
        r => r.workspace_id === wsId && r.project_id === projectId && isVisible(r, wsType, memberId),
      );
      return {
        rows: matched.map(r => ({ owner_member_id: r.owner_member_id, visibility: r.visibility })),
        rowCount: matched.length,
      };
    }
    if (normalized.includes('FROM tv_projects WHERE workspace_id = $1 AND project_id = $2')) {
      const [wsId, projectId, wsType, memberId] = params as [string, string, string, string];
      const matched = projectRows.filter(
        r => r.workspace_id === wsId && r.project_id === projectId && isVisible(r, wsType, memberId),
      );
      return { rows: matched.map(toProjectDto), rowCount: matched.length };
    }
    if (normalized.startsWith('UPDATE tv_projects SET visibility = $3')) {
      const [wsId, projectId, visibility, ownerMemberId, expectedVisibility] = params as [
        string,
        string,
        'private' | 'team',
        string,
        'private' | 'team' | null,
      ];
      const row = projectRows.find(
        r =>
          r.workspace_id === wsId &&
          r.project_id === projectId &&
          r.owner_member_id === ownerMemberId &&
          (expectedVisibility === null || r.visibility === expectedVisibility),
      );
      if (!row) return { rows: [], rowCount: 0 };
      row.visibility = visibility;
      return { rows: [toProjectDto(row)], rowCount: 1 };
    }
    if (normalized.startsWith('UPDATE tv_projects SET active_canvas_id = $3')) {
      return { rows: [], rowCount: 1 };
    }
    if (normalized.startsWith('UPDATE tv_projects SET title = $3')) {
      const [wsId, projectId, title, wsType, memberId] = params as [string, string, string, string, string];
      const row = projectRows.find(
        r =>
          r.workspace_id === wsId &&
          r.project_id === projectId &&
          (wsType !== 'team' || r.owner_member_id === memberId),
      );
      if (!row) return { rows: [], rowCount: 0 };
      row.title = title;
      return { rows: [toProjectDto(row)], rowCount: 1 };
    }
    if (normalized.startsWith('SELECT 1 FROM tv_projects WHERE workspace_id = $1 AND project_id = $2')) {
      const [wsId, projectId, wsType, memberId] = params as [string, string, string, string];
      const matched = projectRows.filter(
        r => r.workspace_id === wsId && r.project_id === projectId && isVisible(r, wsType, memberId),
      );
      return { rows: matched.map(() => ({ '?column?': 1 })), rowCount: matched.length };
    }
    if (normalized.includes('FROM tv_projects p LEFT JOIN tv_canvases c')) {
      const [wsId, projectId, wsType, memberId] = params as [string, string, string, string];
      const proj = projectRows.find(
        r => r.workspace_id === wsId && r.project_id === projectId && isVisible(r, wsType, memberId),
      );
      if (!proj) return { rows: [], rowCount: 0 };
      const canvases = canvasRows.filter(c => c.workspace_id === wsId && c.project_id === projectId);
      return {
        rows: canvases.length
          ? canvases.map(c => ({ id: c.canvas_id, graph: c.graph, nodePositions: c.node_positions, revision: String(c.revision) }))
          : [{ id: null }],
        rowCount: Math.max(1, canvases.length),
      };
    }
    throw new Error(`Unhandled mock SQL: ${normalized}`);
  };

  const client = { query, release: () => {} };
  const pool = { query, connect: async () => client } as unknown as Pool;
  return { pool, projectRows };
}

function mountApp(pool: Pool, getActor: () => WorkspaceActor) {
  const app = new Hono<CloudEnv>();
  app.use('*', async (c, next) => {
    const actor = getActor();
    if (!actor.writable && !['GET', 'HEAD'].includes(c.req.method)) return c.body(null, 403);
    c.set('actor', actor);
    await next();
  });
  app.route('/projects', projects(pool));
  return app;
}

test('OpenTV: team projects default to team visibility, private projects stay hidden from teammates, and role/read-only checks apply', async () => {
  const { pool } = createInMemoryTvDb();
  let actor: WorkspaceActor = {
    appUserId: 'user-a',
    workspaceId: 'ws-team-1',
    workspaceType: 'team',
    memberId: 'mem-a',
    role: 'member',
    writable: true,
  };
  const app = mountApp(pool, () => actor);

  // 1. Creator A creates a project in team workspace -> defaults to 'team'.
  const createdRes = await app.request('/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Team Commercial' }),
  });
  assert.equal(createdRes.status, 201);
  const created = (await createdRes.json()) as { project: { id: string; visibility: string; ownerMemberId: string } };
  assert.equal(created.project.visibility, 'team');
  assert.equal(created.project.ownerMemberId, 'mem-a');

  // 2. Teammate B sees the team project & its canvases.
  actor = { ...actor, appUserId: 'user-b', memberId: 'mem-b', role: 'member', writable: true };
  const listB1 = await app.request('/projects');
  assert.equal(listB1.status, 200);
  assert.deepEqual(
    ((await listB1.json()) as { projects: Array<{ id: string }> }).projects.map(p => p.id),
    [created.project.id],
  );
  assert.equal((await app.request(`/projects/${created.project.id}/canvases`)).status, 200);

  // 3. Non-owner teammate B (and even admin) cannot rename or flip A's project visibility (403, review #04/#07).
  const deniedRename = await app.request(`/projects/${created.project.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Hijacked Title' }),
  });
  assert.equal(deniedRename.status, 403);
  const deniedToggle = await app.request(`/projects/${created.project.id}/visibility`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ visibility: 'private' }),
  });
  assert.equal(deniedToggle.status, 403);

  // 4. Owner A tests conditional visibility update: stale expectedVisibility returns 409, valid succeeds.
  actor = { ...actor, appUserId: 'user-a', memberId: 'mem-a', role: 'member', writable: true };
  const conflictToggle = await app.request(`/projects/${created.project.id}/visibility`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ visibility: 'private', expectedVisibility: 'private' }),
  });
  assert.equal(conflictToggle.status, 409);
  const togglePrivate = await app.request(`/projects/${created.project.id}/visibility`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ visibility: 'private', expectedVisibility: 'team' }),
  });
  assert.equal(togglePrivate.status, 200);
  assert.equal(((await togglePrivate.json()) as { project: { visibility: string } }).project.visibility, 'private');

  // 5. Teammate B can no longer list or read the private project or its canvases (404).
  actor = { ...actor, appUserId: 'user-b', memberId: 'mem-b', role: 'member', writable: true };
  const listB2 = await app.request('/projects');
  assert.deepEqual(((await listB2.json()) as { projects: unknown[] }).projects, []);
  assert.equal((await app.request(`/projects/${created.project.id}`)).status, 404);
  assert.equal((await app.request(`/projects/${created.project.id}/canvases`)).status, 404);

  // 6. Read-only / viewer member is blocked from mutating projects (403).
  actor = { ...actor, appUserId: 'user-a', memberId: 'mem-a', role: 'member', writable: false };
  const roToggle = await app.request(`/projects/${created.project.id}/visibility`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ visibility: 'team' }),
  });
  assert.equal(roToggle.status, 403);
});

test('OpenTV: personal workspace projects default to private and reject team visibility', async () => {
  const { pool } = createInMemoryTvDb();
  const actor: WorkspaceActor = {
    appUserId: 'user-a',
    workspaceId: 'ws-personal-1',
    workspaceType: 'personal',
    memberId: 'mem-p',
    role: 'owner',
    writable: true,
  };
  const app = mountApp(pool, () => actor);

  const createdRes = await app.request('/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Solo Short' }),
  });
  assert.equal(createdRes.status, 201);
  const created = (await createdRes.json()) as { project: { id: string; visibility: string } };
  assert.equal(created.project.visibility, 'private');

  const badToggle = await app.request(`/projects/${created.project.id}/visibility`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ visibility: 'team' }),
  });
  assert.equal(badToggle.status, 400);
});
