import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import { Hono } from 'hono';
import type { Pool } from 'pg';
import type { CloudEnv } from '../../auth/session.ts';
import type { Storage } from '../../storage/index.ts';
import { stores } from '../assets/media.ts';
import { templates } from './templates.ts';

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
        const [, id, , title] = params as [string, string, string, string];
        insertedProjects.push({ id, title });
        return { rows: [{ id, title, name: title, createdAt: '2026-12-21T00:00:00.000Z' }], rowCount: 1 };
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
