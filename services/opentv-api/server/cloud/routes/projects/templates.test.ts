import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import { Hono } from 'hono';
import type { Pool } from 'pg';
import {
  DEFAULT_PRISM_OPENTV_RESOURCE_ID,
  OPENTV_PRISM_PAGE_ID,
} from '../../../../../../packages/opentv-shared/prism-templates.ts';
import type { CloudEnv } from '../../auth/session.ts';
import type { Storage } from '../../storage/index.ts';
import { stores } from '../assets/media.ts';
import { projects } from './index.ts';
import { INITIAL_BRIEF_NODE_ID, templates } from './templates.ts';

function buildStoredZip(entries: Array<{ name: string; data: Buffer; deflate?: boolean }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data) >>> 0;
    const method = entry.deflate ? 8 : 0;
    const payload = entry.deflate ? deflateRawSync(entry.data) : entry.data;
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);
    localParts.push(local, payload);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centralParts.push(central);
    offset += local.length + payload.length;
  }
  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function makeFakeDb() {
  const insertedProjects: Array<{ id: string; title: string }> = [];
  const insertedCanvases: Array<{ id: string; projectId: string; graph: unknown }> = [];
  const insertedAssets: Array<{ assetId: string; sha256: string }> = [];
  const client = {
    async query(sql: string, params: unknown[] = []) {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
      if (sql.includes('INSERT INTO tv_projects')) {
        const [, id, , title, aspectRatio, kind] = params as [
          string,
          string,
          string,
          string,
          string | undefined,
          string | undefined,
        ];
        insertedProjects.push({ id, title });
        return {
          rows: [
            {
              id,
              title,
              name: title,
              activeCanvasId: null,
              aspectRatio: aspectRatio ?? null,
              kind: kind ?? null,
              createdAt: '2026-12-21T00:00:00.000Z',
            },
          ],
          rowCount: 1,
        };
      }
      if (sql.includes('UPDATE tv_projects') && sql.includes('SET active_canvas_id')) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO tv_workspace_blobs')) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO tv_project_assets')) {
        const [, , assetId, sha256] = params as [string, string, string, string];
        insertedAssets.push({ assetId, sha256 });
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO tv_canvases')) {
        const [, projectId, id, graph, positions] = params as [string, string, string, unknown, unknown];
        insertedCanvases.push({ id, projectId, graph });
        return { rows: [{ id, graph, nodePositions: positions, revision: '1' }], rowCount: 1 };
      }
      throw new Error(`Unexpected SQL in test: ${sql}`);
    },
    release() {},
  };
  const db = {
    async connect() {
      return client;
    },
  } as unknown as Pool;
  return { db, insertedProjects, insertedCanvases, insertedAssets };
}

test('POST /projects/import extracts a frozen .opentv.zip archive, uploads assets, and persists project + canvas', async () => {
  const { db, insertedProjects, insertedCanvases, insertedAssets } = makeFakeDb();
  const storedObjects = new Map<string, Buffer>();
  const storage = {
    async exists(key: string) {
      return storedObjects.has(key);
    },
    async put(key: string, body: Buffer) {
      storedObjects.set(key, body);
    },
  } as unknown as Storage;
  stores.set(db, storage);

  const app = new Hono<CloudEnv>();
  app.use('*', async (c, next) => {
    c.set('actor', {
      appUserId: 'u1',
      workspaceId: 'ws-1',
      memberId: 'm1',
      role: 'owner',
      writable: true,
    });
    await next();
  });
  app.route('/projects', templates(db));

  const archive = buildStoredZip([
    {
      name: 'neon-rain/project.json',
      data: Buffer.from(JSON.stringify({ name: 'Neon Rain Frozen', canvases: [{ file: 'canvases/canvas-1.canvas.json' }] })),
    },
    {
      name: 'neon-rain/canvases/canvas-1.canvas.json',
      data: Buffer.from(JSON.stringify({
        name: 'Main Canvas',
        nodes: [{ id: 'n1', type: 'image', position: { x: 10, y: 20 }, data: { prompt: 'Rainy alley' } }],
        edges: [],
      })),
    },
    {
      name: 'neon-rain/assets/images/frame-1.png',
      data: Buffer.from('fake-png-bytes'),
    },
  ]);

  const res = await app.request('http://opentv.test/projects/import', {
    method: 'POST',
    headers: { 'content-type': 'application/zip' },
    body: new Uint8Array(archive),
  });
  assert.equal(res.status, 201);
  const body = (await res.json()) as {
    project: { id: string; title: string };
    canvas: { id: string; revision: string };
    assets: Array<{ assetId: string; kind: string }>;
  };
  assert.equal(body.project.title, 'Neon Rain Frozen');
  assert.equal(insertedProjects.length, 1);
  assert.equal(insertedCanvases.length, 1);
  assert.equal(insertedAssets.length, 1);
  assert.equal(insertedAssets[0]?.assetId, 'assets/images/frame-1.png');
  assert.equal(storedObjects.size, 1);

  // Multipart/form-data upload matching Studio web client's FormData(`file`) contract.
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(archive)], { type: 'application/zip' }), 'neon-rain.opentv.zip');
  const multipartRes = await app.request('http://opentv.test/projects/import', {
    method: 'POST',
    body: form,
  });
  assert.equal(multipartRes.status, 201);
  const multipartBody = (await multipartRes.json()) as {
    project: { id: string; title: string };
    canvas: { id: string; revision: string };
  };
  assert.equal(multipartBody.project.title, 'Neon Rain Frozen');
  assert.ok(multipartBody.canvas.id);

  // Compressed bomb: small deflated payload (6 x 25 MiB = 150 MiB > 128 MiB budget, each under per-entry 32 MiB cap).
  const chunk25MiB = Buffer.alloc(25 * 1024 * 1024, 0);
  const zipBomb = buildStoredZip([
    {
      name: 'project.json',
      data: Buffer.from(JSON.stringify({ name: 'Bomb', canvases: [{ file: 'canvases/c1.canvas.json' }] })),
    },
    {
      name: 'canvases/c1.canvas.json',
      data: Buffer.from(JSON.stringify({ name: 'C1', nodes: [], edges: [] })),
    },
    { name: 'assets/a1.png', data: chunk25MiB, deflate: true },
    { name: 'assets/a2.png', data: chunk25MiB, deflate: true },
    { name: 'assets/a3.png', data: chunk25MiB, deflate: true },
    { name: 'assets/a4.png', data: chunk25MiB, deflate: true },
    { name: 'assets/a5.png', data: chunk25MiB, deflate: true },
    { name: 'assets/a6.png', data: chunk25MiB, deflate: true },
  ]);
  assert.ok(zipBomb.length < 1024 * 1024, 'compressed bomb should stay well under the 64 MiB compressed cap');
  const bombRes = await app.request('http://opentv.test/projects/import', {
    method: 'POST',
    headers: { 'content-type': 'application/zip' },
    body: new Uint8Array(zipBomb),
  });
  assert.equal(bombRes.status, 413);
  assert.equal(((await bombRes.json()) as { error: string }).error, 'archive_too_large');

  // Empty archive rejected with 400
  const emptyRes = await app.request('http://opentv.test/projects/import', {
    method: 'POST',
    headers: { 'content-type': 'application/zip' },
    body: new Uint8Array(0),
  });
  assert.equal(emptyRes.status, 400);

  // Archive missing storage when assets exist fails closed with 503
  const { db: noStoreDb } = makeFakeDb();
  const appNoStore = new Hono<CloudEnv>();
  appNoStore.use('*', async (c, next) => {
    c.set('actor', { appUserId: 'u1', workspaceId: 'ws-1', memberId: 'm1', role: 'owner', writable: true });
    await next();
  });
  appNoStore.route('/projects', templates(noStoreDb));
  const noStoreRes = await appNoStore.request('http://opentv.test/projects/import', {
    method: 'POST',
    headers: { 'content-type': 'application/zip' },
    body: new Uint8Array(archive),
  });
  assert.equal(noStoreRes.status, 503);
});

test('GET /projects/templates merges built-in 4 workflow templates with Prism templates without duplicates and fails open offline', async () => {
  const { db, insertedCanvases } = makeFakeDb();
  const prismPayload = {
    resourceId: DEFAULT_PRISM_OPENTV_RESOURCE_ID,
    environment: 'prod',
    channel: 'default',
    publicationId: 'pub-test-1',
    defaultLocale: 'zh-CN',
    content: {
      'zh-CN': {
        pageId: OPENTV_PRISM_PAGE_ID,
        templates: [
          {
            id: 'tpl-short-drama-9x16',
            name: 'Duplicate Builtin From Prism',
            summary: 'Duplicate stub',
            category: 'short-drama',
            aspectRatio: '9:16',
          },
          {
            id: 'prism-community-1',
            name: 'Community Sci-Fi Opening',
            summary: 'Community sci-fi workflow',
            category: 'commercial',
            aspectRatio: '16:9',
          },
        ],
      },
    },
  };

  const fakeFetch: typeof fetch = async () =>
    new Response(JSON.stringify(prismPayload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

  const app = new Hono<CloudEnv>();
  app.use('*', async (c, next) => {
    c.set('actor', { appUserId: 'u1', workspaceId: 'ws-1', memberId: 'm1', role: 'owner', writable: true });
    await next();
  });
  app.route('/projects', templates(db, fakeFetch));

  const res = await app.request('http://opentv.test/projects/templates?locale=zh-CN');
  assert.equal(res.status, 200);
  const body = (await res.json()) as { templates: Array<{ id: string; name: string; source?: string; nodes?: unknown[] }> };
  const ids = body.templates.map(t => t.id);
  assert.equal(new Set(ids).size, ids.length, 'template IDs must be deduplicated');
  assert.ok(ids.includes('tpl-short-drama-9x16'));
  assert.ok(ids.includes('tpl-comic-changan-16x9'));
  assert.ok(ids.includes('tpl-digital-human-lipsync'));
  assert.ok(ids.includes('tpl-ab-compare-h3-happywan'));
  assert.ok(ids.includes('prism-community-1'));
  const shortDrama = body.templates.find(t => t.id === 'tpl-short-drama-9x16') as
    | { source?: string; nodes?: Array<{ type?: string; data?: { model?: string } }> }
    | undefined;
  assert.equal(shortDrama?.source, 'builtin');
  assert.ok((shortDrama?.nodes?.length ?? 0) >= 7, 'builtin template must not be overwritten by empty Prism stub');
  // Cloud-adapted built-in templates replace legacy desktop model IDs with cloud opendesign:* IDs
  const templateModels = (shortDrama?.nodes ?? []).map(n => n.data?.model).filter(Boolean);
  assert.ok(templateModels.includes('opendesign:nano-banana-3'), 'image node should resolve to cloud nano-banana-3');
  assert.ok(templateModels.includes('opendesign:minimax-h3'), 'video node should resolve to cloud minimax-h3');
  assert.ok(templateModels.includes('opendesign:byteplus-tts-2'), 'legacy Gemini TTS should adapt to cloud TTS');
  assert.ok(!templateModels.includes('google/gemini-2.5-flash-tts'), 'legacy desktop Gemini TTS ID must not leak to cloud');

  // Instantiating a built-in workflow template creates project + canvas preserving aspectRatio and nodes
  const instRes = await app.request('http://opentv.test/projects/from-template', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ templateId: 'tpl-short-drama-9x16', name: 'Neon Rain Cloud' }),
  });
  assert.equal(instRes.status, 201);
  assert.equal(insertedCanvases.length, 1);
  const persistedGraph = insertedCanvases[0].graph as { aspectRatio?: string; templateId?: string; nodes?: unknown[] };
  assert.equal(persistedGraph.aspectRatio, '9:16');
  assert.equal(persistedGraph.templateId, 'tpl-short-drama-9x16');
  assert.ok((persistedGraph.nodes?.length ?? 0) >= 7);

  // Offline Prism catalog fails open to the 4 built-in templates
  const offlineApp = new Hono<CloudEnv>();
  offlineApp.use('*', async (c, next) => {
    c.set('actor', { appUserId: 'u1', workspaceId: 'ws-1', memberId: 'm1', role: 'owner', writable: true });
    await next();
  });
  offlineApp.route('/projects', templates(db, async () => new Response('down', { status: 503 })));
  const offlineRes = await offlineApp.request('http://opentv.test/projects/templates');
  assert.equal(offlineRes.status, 200);
  const offlineBody = (await offlineRes.json()) as { templates: Array<{ id: string }> };
  assert.equal(offlineBody.templates.length, 4);
});

test('OPEND-8456: POST /projects with initialPrompt and 0-node AI remix templates seed a starter brief node', async () => {
  const { db, insertedCanvases } = makeFakeDb();
  const prismPayload = {
    resourceId: DEFAULT_PRISM_OPENTV_RESOURCE_ID,
    environment: 'prod',
    channel: 'default',
    publicationId: 'pub-test-8456',
    defaultLocale: 'zh-CN',
    content: {
      'zh-CN': {
        pageId: OPENTV_PRISM_PAGE_ID,
        templates: [
          {
            id: 'prism-ai-remix-ep4',
            name: '她会养你（第四集）',
            summary: '高甜反转短剧复刻模板',
            category: 'short-drama',
            aspectRatio: '9:16',
            creationPrompt: '参考《她会养你》第四集节奏，设计4幕高反转短剧分镜。',
          },
        ],
      },
    },
  };
  const fakeFetch: typeof fetch = async () =>
    new Response(JSON.stringify(prismPayload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

  const app = new Hono<CloudEnv>();
  app.use('*', async (c, next) => {
    c.set('actor', { appUserId: 'u1', workspaceId: 'ws-1', memberId: 'm1', role: 'owner', writable: true });
    await next();
  });
  app.route('/projects', projects(db, fakeFetch));

  // 1. POST /projects with initialPrompt seeds node-initial-prompt instead of a 0-node blank canvas
  const createRes = await app.request('http://opentv.test/projects', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: '她会养你（第四集）',
      kind: 'short-drama',
      aspectRatio: '9:16',
      initialPrompt: '参考《她会养你》第四集，策划4幕9:16原创复刻短剧。',
    }),
  });
  assert.equal(createRes.status, 201);
  assert.equal(insertedCanvases.length, 1);
  const g1 = insertedCanvases[0].graph as { nodes?: Array<{ id: string; type: string; data?: { prompt?: string } }> };
  assert.equal(g1.nodes?.length, 1);
  assert.equal(g1.nodes?.[0]?.id, INITIAL_BRIEF_NODE_ID);
  assert.equal(g1.nodes?.[0]?.type, 'text');
  assert.match(String(g1.nodes?.[0]?.data?.prompt), /她会养你/);

  // 2. POST /projects/from-template on a 0-node Prism AI remix template also seeds starter brief from creationPrompt
  const tplRes = await app.request('http://opentv.test/projects/from-template', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ templateId: 'prism-ai-remix-ep4', name: '复刻测试' }),
  });
  assert.equal(tplRes.status, 201);
  assert.equal(insertedCanvases.length, 2);
  const g2 = insertedCanvases[1].graph as { nodes?: Array<{ id: string; type: string; data?: { prompt?: string } }> };
  assert.equal(g2.nodes?.length, 1);
  assert.equal(g2.nodes?.[0]?.id, INITIAL_BRIEF_NODE_ID);
  assert.match(String(g2.nodes?.[0]?.data?.prompt), /4幕高反转短剧分镜/);
});
