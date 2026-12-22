import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Hono } from 'hono';
import type { Pool } from 'pg';
import type { WorkspaceActor } from '../../../../../../packages/opentv-shared/cloud-contracts.ts';
import type { CloudEnv } from '../../auth/session.ts';
import { templates as projectTemplates } from '../projects/templates.ts';
import { customTemplates, MAX_CUSTOM_TEMPLATES_PER_WORKSPACE } from './index.ts';

interface StoredTemplate {
  workspace_id: string;
  template_id: string;
  name: string;
  description: string;
  category: string;
  aspect_ratio: string;
  tags: unknown;
  nodes: unknown;
  edges: unknown;
  created_by: string;
  created_at: Date;
}

function makeTemplateDb() {
  const rows = new Map<string, StoredTemplate>();
  const insertedCanvases: Array<{ projectId: string; graph: Record<string, unknown>; positions: Record<string, unknown> }> = [];
  const key = (ws: string, id: string) => `${ws}::${id}`;

  const queryImpl = async (sql: string, params: unknown[] = []) => {
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
    if (sql.includes('FROM tv_custom_templates') && sql.includes('count(*)')) {
      const ws = String(params[0]);
      const id = String(params[1]);
      let cnt = 0;
      let exists = false;
      for (const row of rows.values()) {
        if (row.workspace_id === ws) {
          cnt += 1;
          if (row.template_id === id) exists = true;
        }
      }
      return { rows: [{ cnt: String(cnt), exists }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO tv_custom_templates')) {
      const [ws, id, name, description, category, aspectRatio, tagsJson, nodesJson, edgesJson, createdBy] = params as [
        string, string, string, string, string, string, string, string, string, string,
      ];
      const existing = rows.get(key(ws, id));
      const stored: StoredTemplate = {
        workspace_id: ws,
        template_id: id,
        name,
        description,
        category,
        aspect_ratio: aspectRatio,
        tags: JSON.parse(tagsJson),
        nodes: JSON.parse(nodesJson),
        edges: JSON.parse(edgesJson),
        created_by: existing?.created_by ?? createdBy,
        created_at: existing?.created_at ?? new Date(),
      };
      rows.set(key(ws, id), stored);
      return { rows: [stored], rowCount: 1 };
    }
    if (sql.includes('DELETE FROM tv_custom_templates')) {
      const k = key(String(params[0]), String(params[1]));
      const existed = rows.delete(k);
      return existed ? { rows: [{ template_id: String(params[1]) }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.includes('FROM tv_custom_templates') && sql.includes('AND template_id = $2')) {
      const found = rows.get(key(String(params[0]), String(params[1])));
      return found ? { rows: [found], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.includes('FROM tv_custom_templates') && sql.includes('ORDER BY created_at DESC')) {
      const ws = String(params[0]);
      const list = [...rows.values()]
        .filter((r) => r.workspace_id === ws)
        .sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
      return { rows: list, rowCount: list.length };
    }
    if (sql.includes('INSERT INTO tv_projects')) {
      const [, id, , title] = params as [string, string, string, string];
      return { rows: [{ id, title, name: title, createdAt: new Date().toISOString() }], rowCount: 1 };
    }
    if (sql.includes('INSERT INTO tv_canvases')) {
      const [, projectId, id, graph, positions] = params as [
        string, string, string, Record<string, unknown>, Record<string, unknown>,
      ];
      insertedCanvases.push({ projectId, graph, positions });
      return { rows: [{ id, graph, nodePositions: positions, revision: '1' }], rowCount: 1 };
    }
    throw new Error(`Unexpected SQL in custom templates test: ${sql}`);
  };

  const client = { query: queryImpl, release() {} };
  const db = {
    query: queryImpl,
    async connect() {
      return client;
    },
  } as unknown as Pool;
  return { db, rows, insertedCanvases };
}

function makeApp(db: Pool, getActor: () => WorkspaceActor) {
  const app = new Hono<CloudEnv>();
  app.use('*', async (c, next) => {
    c.set('actor', getActor());
    await next();
  });
  app.route('/templates', customTemplates(db));
  app.route(
    '/projects',
    projectTemplates(db, async () => new Response('offline', { status: 503 })),
  );
  return app;
}

const WS1_OWNER: WorkspaceActor = {
  appUserId: 'u-1',
  workspaceId: 'ws-1',
  memberId: 'm-1',
  role: 'owner',
  writable: true,
};

const WS1_READONLY: WorkspaceActor = {
  appUserId: 'u-2',
  workspaceId: 'ws-1',
  memberId: 'm-2',
  role: 'viewer',
  writable: false,
};

const WS2_OWNER: WorkspaceActor = {
  appUserId: 'u-3',
  workspaceId: 'ws-2',
  memberId: 'm-3',
  role: 'owner',
  writable: true,
};

describe('OPEND-8398: Cloud workspace-isolated custom workflow templates', () => {
  it('supports create (201), merged listing, project instantiation with remapped IDs, and delete with strict workspace isolation', async () => {
    const { db, insertedCanvases } = makeTemplateDb();
    let actor = WS1_OWNER;
    const app = makeApp(db, () => actor);

    // 1. Create custom template in ws-1
    const createRes = await app.request('http://opentv.test/templates', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Cyberpunk Intro Pipeline',
        description: '3-shot sci-fi opening',
        aspectRatio: '16:9',
        tags: ['sci-fi', '16:9', 'sci-fi'],
        nodes: [
          {
            id: 'src-img-1',
            type: 'image',
            position: { x: 120, y: 80 },
            data: {
              label: 'Opening Frame',
              model: 'opendesign:nano-banana-3',
              prompt: 'Rainy neon street',
              status: 'completed',
              lastJobId: 'job-stale-1',
              errorMessage: 'old error',
              outputAssets: [{ id: 'a1', relativePath: 'assets/a1.png', url: 'https://s3.signed/secret?X-Amz-Signature=abc' }],
            },
          },
          {
            id: 'src-vid-1',
            type: 'video',
            position: { x: 460, y: 80 },
            data: {
              label: 'Opening Motion',
              model: 'opendesign:happywan',
              prompt: 'Slow dolly forward',
              status: 'failed',
            },
          },
        ],
        edges: [
          { id: 'e-1', source: 'src-img-1', target: 'src-vid-1' },
          { id: 'e-dangling', source: 'missing-node', target: 'src-vid-1' },
        ],
      }),
    });
    assert.equal(createRes.status, 201);
    const createdBody = (await createRes.json()) as {
      template: {
        id: string;
        name: string;
        source: string;
        builtin: boolean;
        aspectRatio: string;
        tags: string[];
        nodes: Array<{ id: string; data: Record<string, unknown> }>;
        edges: Array<{ source: string; target: string }>;
      };
    };
    const tpl = createdBody.template;
    assert.match(tpl.id, /^tpl-/);
    assert.equal(tpl.name, 'Cyberpunk Intro Pipeline');
    assert.equal(tpl.source, 'custom');
    assert.equal(tpl.builtin, false);
    assert.equal(tpl.aspectRatio, '16:9');
    assert.deepEqual(tpl.tags, ['sci-fi']);
    assert.equal(tpl.nodes.length, 2);
    assert.equal(tpl.nodes[0].data.status, 'idle');
    assert.equal(tpl.nodes[0].data.lastJobId, undefined);
    assert.equal(tpl.nodes[0].data.errorMessage, undefined);
    const firstOut = (tpl.nodes[0].data.outputAssets as Array<Record<string, unknown>>)[0];
    assert.equal(firstOut.url, undefined, 'ephemeral signed URL must be stripped');
    assert.equal(firstOut.relativePath, 'assets/a1.png');
    assert.equal(tpl.edges.length, 1, 'dangling edges must be dropped');

    // 2. Merged catalog GET /projects/templates shows custom template first for ws-1
    const listRes = await app.request('http://opentv.test/projects/templates');
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as { templates: Array<{ id: string; source?: string }> };
    assert.equal(listBody.templates[0]?.id, tpl.id);
    assert.equal(listBody.templates[0]?.source, 'custom');
    assert.ok(listBody.templates.some((t) => t.id === 'tpl-short-drama-9x16'));

    // 3. Instantiating custom template in ws-1 creates canvas with remapped IDs & preserved edges
    const instRes = await app.request('http://opentv.test/projects/from-template', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ templateId: tpl.id, name: 'My Cyberpunk Shot' }),
    });
    assert.equal(instRes.status, 201);
    assert.equal(insertedCanvases.length, 1);
    const persisted = insertedCanvases[0].graph as {
      templateId: string;
      aspectRatio: string;
      nodes: Array<{ id: string }>;
      edges: Array<{ source: string; target: string }>;
    };
    assert.equal(persisted.templateId, tpl.id);
    assert.equal(persisted.aspectRatio, '16:9');
    assert.equal(persisted.nodes.length, 2);
    assert.notEqual(persisted.nodes[0].id, 'src-img-1');
    assert.equal(persisted.edges.length, 1);
    assert.equal(persisted.edges[0].source, persisted.nodes[0].id);
    assert.equal(persisted.edges[0].target, persisted.nodes[1].id);
    assert.deepEqual(insertedCanvases[0].positions[persisted.nodes[0].id], { x: 120, y: 80 });

    // 4. Cross-workspace isolation: ws-2 cannot list, instantiate, or delete ws-1's custom template
    actor = WS2_OWNER;
    const ws2List = (await (await app.request('http://opentv.test/projects/templates')).json()) as {
      templates: Array<{ id: string }>;
    };
    assert.ok(!ws2List.templates.some((t) => t.id === tpl.id));

    const ws2Inst = await app.request('http://opentv.test/projects/from-template', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ templateId: tpl.id }),
    });
    assert.equal(ws2Inst.status, 404);

    const ws2Del = await app.request(`http://opentv.test/templates/${tpl.id}`, { method: 'DELETE' });
    assert.equal(ws2Del.status, 404);

    // 5. Read-only member in ws-1 cannot create or delete
    actor = WS1_READONLY;
    const roCreate = await app.request('http://opentv.test/templates', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Should Fail', nodes: [], edges: [] }),
    });
    assert.equal(roCreate.status, 403);
    const roDelete = await app.request(`http://opentv.test/templates/${tpl.id}`, { method: 'DELETE' });
    assert.equal(roDelete.status, 403);

    // 6. Owner cannot overwrite or delete built-in template
    actor = WS1_OWNER;
    const overwriteBuiltin = await app.request('http://opentv.test/templates', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'tpl-short-drama-9x16', name: 'Hijack', nodes: [], edges: [] }),
    });
    assert.equal(overwriteBuiltin.status, 403);

    const deleteBuiltin = await app.request('http://opentv.test/templates/tpl-short-drama-9x16', {
      method: 'DELETE',
    });
    assert.equal(deleteBuiltin.status, 403);

    // 7. Owner deletes custom template cleanly and it disappears from GET /projects/templates
    const delRes = await app.request(`http://opentv.test/templates/${tpl.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    assert.deepEqual(await delRes.json(), { ok: true });

    const afterList = (await (await app.request('http://opentv.test/projects/templates')).json()) as {
      templates: Array<{ id: string }>;
    };
    assert.ok(!afterList.templates.some((t) => t.id === tpl.id));
  });

  it('enforces per-workspace template limit cleanly with 409', async () => {
    const { db, rows } = makeTemplateDb();
    for (let i = 0; i < MAX_CUSTOM_TEMPLATES_PER_WORKSPACE; i++) {
      rows.set(`ws-1::tpl-${i}`, {
        workspace_id: 'ws-1',
        template_id: `tpl-${i}`,
        name: `T${i}`,
        description: '',
        category: 'custom',
        aspect_ratio: '9:16',
        tags: ['自定义'],
        nodes: [],
        edges: [],
        created_by: 'm-1',
        created_at: new Date(),
      });
    }
    const app = makeApp(db, () => WS1_OWNER);
    const overCap = await app.request('http://opentv.test/templates', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'One Too Many', nodes: [], edges: [] }),
    });
    assert.equal(overCap.status, 409);
  });
});
