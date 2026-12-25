import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool, PoolClient } from 'pg';
import { storage } from '../../storage/index.ts';
import {
  DEFAULT_UPLOAD_PART_BYTES,
  MAX_UPLOAD_PART_BYTES,
  MAX_UPLOAD_PARTS,
  MIN_UPLOAD_PART_BYTES,
  parseUploadPartBytes,
} from '../../upload-config.ts';
import { mediaConfig } from '../../workers/media/runtime.ts';
import { router } from '../projects/common.ts';
import { uploads, type UploadsOptions } from './uploads.ts';

const env = {
  S3_BUCKET: 'tv-assets',
  S3_ENDPOINT: 'http://storage.internal:9000',
  S3_ACCESS_KEY_ID: 'test',
  S3_SECRET_ACCESS_KEY: 'test',
};

const MIB = 1024 * 1024;
const VALID_ETAG = '"' + 'a'.repeat(32) + '"';
const VALID_SHA = 'b'.repeat(64);

type SessionRow = {
  workspace_id: string;
  upload_id: string;
  project_id: string | null;
  member_id: string;
  size_bytes: number;
  part_size_bytes: number | null;
  expected_sha256: string | null;
  multipart_id: string;
};

function createMemoryDb() {
  const sessions = new Map<string, SessionRow>();
  const query = async (sql: string, params: unknown[] = []) => {
    const trimmed = sql.trim();
    if (trimmed === 'BEGIN' || trimmed === 'COMMIT' || trimmed === 'ROLLBACK') {
      return { rows: [], rowCount: 0 };
    }
    if (trimmed.startsWith('INSERT INTO tv_upload_sessions')) {
      const [workspace_id, upload_id, project_id, member_id, size_bytes, part_size_bytes, expected_sha256, multipart_id] = params;
      sessions.set(`${workspace_id}:${upload_id}`, {
        workspace_id: String(workspace_id),
        upload_id: String(upload_id),
        project_id: project_id == null ? null : String(project_id),
        member_id: String(member_id),
        size_bytes: Number(size_bytes),
        part_size_bytes: part_size_bytes == null ? null : Number(part_size_bytes),
        expected_sha256: expected_sha256 == null ? null : String(expected_sha256),
        multipart_id: String(multipart_id),
      });
      return { rows: [], rowCount: 1 };
    }
    if (trimmed.startsWith('SELECT * FROM tv_upload_sessions')) {
      const [workspace_id, upload_id, member_id] = params;
      const row = sessions.get(`${workspace_id}:${upload_id}`);
      if (!row || row.member_id !== member_id) return { rows: [], rowCount: 0 };
      return { rows: [row], rowCount: 1 };
    }
    if (trimmed.startsWith('INSERT INTO tv_workspace_blobs')) {
      return { rows: [], rowCount: 1 };
    }
    if (trimmed.startsWith('UPDATE tv_upload_sessions')) {
      return { rows: [], rowCount: 1 };
    }
    if (trimmed.startsWith('DELETE FROM tv_upload_sessions')) {
      const [workspace_id, upload_id] = params;
      sessions.delete(`${workspace_id}:${upload_id}`);
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 1 };
  };
  const client = { query, release() {} } as unknown as PoolClient;
  const db = { query, connect: async () => client } as unknown as Pool;
  return { db, sessions };
}

function createFakeStore() {
  const signedLengths: number[] = [];
  const objects = new Set<string>();
  const store = {
    client: {
      send: async (cmd: { constructor?: { name?: string }; input?: { Key?: string } }) => {
        if (cmd.constructor?.name === 'HeadObjectCommand') {
          const key = cmd.input?.Key ?? '';
          if (!objects.has(key)) return null;
          return { ContentLength: sizeByKey.get(key) ?? 0 };
        }
        return {};
      },
      destroy() {},
    },
    async begin() { return 'multipart-id'; },
    async signPart(_key: string, _uploadId: string, partNumber: number, contentLength: number) {
      signedLengths[partNumber - 1] = contentLength;
      return `https://uploads.example.org/tv-assets/${_key}?partNumber=${partNumber}&len=${contentLength}`;
    },
    async signGet(key: string) {
      return `https://uploads.example.org/tv-assets/${key}`;
    },
    async exists(key: string) { return objects.has(key); },
    async complete(key: string) { objects.add(key); },
    async abort() {},
    async hash() { return VALID_SHA; },
  };
  const sizeByKey = new Map<string, number>();
  return { store: store as unknown as ReturnType<typeof storage>, signedLengths, objects, sizeByKey };
}

function makeApp(db: Pool, store: ReturnType<typeof storage>, options?: UploadsOptions) {
  const app = router();
  app.use('*', async (c, next) => {
    c.set('actor', { workspaceId: 'ws1', memberId: 'm1', appUserId: 'u1', role: 'editor', writable: true });
    await next();
  });
  app.route('/', uploads(db, store, options));
  return app;
}

function makeParts(count: number) {
  return Array.from({ length: count }, (_, i) => ({ partNumber: i + 1, etag: VALID_ETAG }));
}

test('multipart init signs browser PUTs on the public endpoint and keeps S3 operations internal', async t => {
  const publicOrigin = 'https://uploads.example.org';
  const store = storage({ ...env, S3_PUBLIC_ENDPOINT: publicOrigin });
  t.after(() => store.client.destroy());
  const requests: string[] = [];
  store.client.middlewareStack.add((_next, context) => async args => {
    const { protocol, hostname, port } = args.request as URL;
    requests.push(context.commandName + ' ' + protocol + '//' + hostname + ':' + port);
    return { response: {}, output: { $metadata: {}, UploadId: 'multipart-id' } };
  }, { step: 'finalizeRequest', priority: 'low' });

  const app = makeApp({ query: async () => ({ rowCount: 1 }) } as unknown as Pool, store, { env: {} });
  const response = await app.request('/init', {
    method: 'POST', body: JSON.stringify({ sizeBytes: 10 * MIB + 1 }),
  });
  assert.equal(response.status, 201);
  const { uploadId, partSizeBytes, parts } = await response.json();
  assert.equal(partSizeBytes, DEFAULT_UPLOAD_PART_BYTES);
  const key = 'ws/ws1/uploads/' + uploadId;
  assert.equal(parts.length, 2);
  for (const [i, part] of parts.entries()) {
    const url = new URL(part.putUrl);
    assert.equal(url.origin, publicOrigin);
    assert.equal(url.pathname, '/tv-assets/' + key);
    assert.equal(url.searchParams.get('uploadId'), 'multipart-id');
    assert.equal(url.searchParams.get('partNumber'), String(i + 1));
    assert.equal(url.searchParams.get('X-Amz-Expires'), '900');
    assert.equal(url.searchParams.get('X-Amz-SignedHeaders'), 'content-length;host');
    assert.match(url.searchParams.get('X-Amz-Signature') ?? '', /^[a-f0-9]{64}$/);
  }
  await store.complete(key, 'multipart-id', [{ PartNumber: 1, ETag: 'etag' }]);
  await store.abort(key, 'other-id');
  assert.deepEqual(requests, [
    'CreateMultipartUploadCommand ' + env.S3_ENDPOINT,
    'CompleteMultipartUploadCommand ' + env.S3_ENDPOINT,
    'AbortMultipartUploadCommand ' + env.S3_ENDPOINT,
  ]);
});

test('multipart signing defaults to the storage endpoint', async t => {
  const store = storage(env);
  t.after(() => store.client.destroy());
  const url = new URL(await store.signPart('key', 'upload', 1, 42));
  assert.equal(url.origin, env.S3_ENDPOINT);
  assert.equal(url.pathname, '/tv-assets/key');
});

test('parseUploadPartBytes unifies bounds and defaults with mediaConfig', () => {
  assert.equal(parseUploadPartBytes({}), DEFAULT_UPLOAD_PART_BYTES);
  assert.equal(parseUploadPartBytes({ OPENTV_UPLOAD_PART_BYTES: '   ' }), DEFAULT_UPLOAD_PART_BYTES);
  assert.equal(parseUploadPartBytes({ OPENTV_UPLOAD_PART_BYTES: String(20 * MIB) }), 20 * MIB);
  assert.equal(parseUploadPartBytes({ OPENTV_UPLOAD_PART_BYTES: String(MIN_UPLOAD_PART_BYTES) }), MIN_UPLOAD_PART_BYTES);
  assert.equal(parseUploadPartBytes({ OPENTV_UPLOAD_PART_BYTES: String(MAX_UPLOAD_PART_BYTES) }), MAX_UPLOAD_PART_BYTES);

  assert.equal(mediaConfig({}).partBytes, DEFAULT_UPLOAD_PART_BYTES);
  assert.equal(mediaConfig({ OPENTV_UPLOAD_PART_BYTES: String(20 * MIB) }).partBytes, 20 * MIB);

  for (const invalid of ['abc', '0', '-1', '10485760.5', String(MAX_UPLOAD_PART_BYTES + 1)]) {
    assert.throws(() => parseUploadPartBytes({ OPENTV_UPLOAD_PART_BYTES: invalid }), /Invalid UPLOAD_PART_BYTES/);
    assert.throws(() => mediaConfig({ OPENTV_UPLOAD_PART_BYTES: invalid }), /Invalid UPLOAD_PART_BYTES/);
  }
  assert.throws(
    () => parseUploadPartBytes({ OPENTV_UPLOAD_PART_BYTES: String(MIN_UPLOAD_PART_BYTES - 1) }),
    /S3 parts must be at least 5 MiB/,
  );
  assert.throws(
    () => mediaConfig({ OPENTV_UPLOAD_PART_BYTES: String(MIN_UPLOAD_PART_BYTES - 1) }),
    /S3 parts must be at least 5 MiB/,
  );
});

test('respects OPENTV_UPLOAD_PART_BYTES for 10 MiB and 20 MiB boundaries and last-part length', async () => {
  const cases = [
    { partBytes: 10 * MIB, sizeBytes: 20 * MIB, expectedParts: 2, expectedLengths: [10 * MIB, 10 * MIB] },
    { partBytes: 10 * MIB, sizeBytes: 20 * MIB + 1, expectedParts: 3, expectedLengths: [10 * MIB, 10 * MIB, 1] },
    { partBytes: 20 * MIB, sizeBytes: 20 * MIB, expectedParts: 1, expectedLengths: [20 * MIB] },
    { partBytes: 20 * MIB, sizeBytes: 20 * MIB + 1, expectedParts: 2, expectedLengths: [20 * MIB, 1] },
  ];

  for (const tc of cases) {
    const { db, sessions } = createMemoryDb();
    const { store, signedLengths, sizeByKey } = createFakeStore();
    const app = makeApp(db, store, { env: { OPENTV_UPLOAD_PART_BYTES: String(tc.partBytes) } });

    const initRes = await app.request('/init', {
      method: 'POST',
      body: JSON.stringify({ sizeBytes: tc.sizeBytes }),
    });
    assert.equal(initRes.status, 201);
    const body = await initRes.json() as { uploadId: string; partSizeBytes: number; parts: unknown[] };
    assert.equal(body.partSizeBytes, tc.partBytes);
    assert.equal(body.parts.length, tc.expectedParts);
    assert.deepEqual(signedLengths, tc.expectedLengths);
    assert.equal(sessions.get(`ws1:${body.uploadId}`)?.part_size_bytes, tc.partBytes);

    sizeByKey.set(`ws/ws1/uploads/${body.uploadId}`, tc.sizeBytes);
    const commitRes = await app.request(`/${body.uploadId}/commit`, {
      method: 'POST',
      body: JSON.stringify({ parts: makeParts(tc.expectedParts) }),
    });
    assert.equal(commitRes.status, 200);
    assert.deepEqual(await commitRes.json(), { blobSha256: VALID_SHA });
  }
});

test('in-flight session validates commit against init-time part_size_bytes across config switch', async () => {
  const { db, sessions } = createMemoryDb();
  const { store, sizeByKey } = createFakeStore();
  const initApp = makeApp(db, store, { env: { OPENTV_UPLOAD_PART_BYTES: String(20 * MIB) } });

  const sizeBytes = 20 * MIB + 1;
  const initRes = await initApp.request('/init', {
    method: 'POST',
    body: JSON.stringify({ sizeBytes }),
  });
  assert.equal(initRes.status, 201);
  const { uploadId, partSizeBytes, parts } = await initRes.json() as {
    uploadId: string; partSizeBytes: number; parts: unknown[];
  };
  assert.equal(partSizeBytes, 20 * MIB);
  assert.equal(parts.length, 2);
  assert.equal(sessions.get(`ws1:${uploadId}`)?.part_size_bytes, 20 * MIB);

  // Switch active server config to 10 MiB before commit.
  const switchedApp = makeApp(db, store, { env: { OPENTV_UPLOAD_PART_BYTES: String(10 * MIB) } });
  sizeByKey.set(`ws/ws1/uploads/${uploadId}`, sizeBytes);

  // Submitting 3 parts (matching the new 10 MiB config) must be rejected.
  const wrongCountRes = await switchedApp.request(`/${uploadId}/commit`, {
    method: 'POST',
    body: JSON.stringify({ parts: makeParts(3) }),
  });
  assert.equal(wrongCountRes.status, 400);
  assert.deepEqual(await wrongCountRes.json(), { error: 'invalid_parts' });

  // Submitting 1 part (missing receipt) must be rejected.
  const missingPartRes = await switchedApp.request(`/${uploadId}/commit`, {
    method: 'POST',
    body: JSON.stringify({ parts: makeParts(1) }),
  });
  assert.equal(missingPartRes.status, 400);
  assert.deepEqual(await missingPartRes.json(), { error: 'invalid_parts' });

  // Submitting the original 2-part plan must succeed.
  const okRes = await switchedApp.request(`/${uploadId}/commit`, {
    method: 'POST',
    body: JSON.stringify({ parts: makeParts(2) }),
  });
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), { blobSha256: VALID_SHA });
});

test('legacy session without stored part_size_bytes falls back to active configured partSizeBytes', async () => {
  const { db, sessions } = createMemoryDb();
  const { store, sizeByKey } = createFakeStore();
  const uploadId = 'legacy-upload';
  const sizeBytes = 20 * MIB + 1;
  sessions.set(`ws1:${uploadId}`, {
    workspace_id: 'ws1',
    upload_id: uploadId,
    project_id: null,
    member_id: 'm1',
    size_bytes: sizeBytes,
    part_size_bytes: null,
    expected_sha256: null,
    multipart_id: 'mp-legacy',
  });
  sizeByKey.set(`ws/ws1/uploads/${uploadId}`, sizeBytes);

  const app = makeApp(db, store, { env: { OPENTV_UPLOAD_PART_BYTES: String(20 * MIB) } });
  const badRes = await app.request(`/${uploadId}/commit`, {
    method: 'POST',
    body: JSON.stringify({ parts: makeParts(3) }),
  });
  assert.equal(badRes.status, 400);
  assert.deepEqual(await badRes.json(), { error: 'invalid_parts' });

  const okRes = await app.request(`/${uploadId}/commit`, {
    method: 'POST',
    body: JSON.stringify({ parts: makeParts(2) }),
  });
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), { blobSha256: VALID_SHA });
});

test('allows >50 parts when OPENTV_UPLOAD_PART_BYTES is set to 5 MiB (up to MAX_UPLOAD_PARTS)', async () => {
  const { db } = createMemoryDb();
  const { store, sizeByKey } = createFakeStore();
  const partBytes = 5 * MIB;
  const sizeBytes = 500 * MIB; // 100 parts at 5 MiB
  assert.equal(MAX_UPLOAD_PARTS, 100);

  const app = makeApp(db, store, { env: { OPENTV_UPLOAD_PART_BYTES: String(partBytes) } });
  const initRes = await app.request('/init', {
    method: 'POST',
    body: JSON.stringify({ sizeBytes }),
  });
  assert.equal(initRes.status, 201);
  const { uploadId, partSizeBytes, parts } = await initRes.json() as {
    uploadId: string; partSizeBytes: number; parts: unknown[];
  };
  assert.equal(partSizeBytes, partBytes);
  assert.equal(parts.length, 100);

  sizeByKey.set(`ws/ws1/uploads/${uploadId}`, sizeBytes);
  const commitRes = await app.request(`/${uploadId}/commit`, {
    method: 'POST',
    body: JSON.stringify({ parts: makeParts(100) }),
  });
  assert.equal(commitRes.status, 200);
  assert.deepEqual(await commitRes.json(), { blobSha256: VALID_SHA });
});

test('uploads defaults to reading process.env.OPENTV_UPLOAD_PART_BYTES when options are omitted', async t => {
  const prev = process.env.OPENTV_UPLOAD_PART_BYTES;
  process.env.OPENTV_UPLOAD_PART_BYTES = String(20 * MIB);
  t.after(() => {
    if (prev === undefined) delete process.env.OPENTV_UPLOAD_PART_BYTES;
    else process.env.OPENTV_UPLOAD_PART_BYTES = prev;
  });

  const { db } = createMemoryDb();
  const { store } = createFakeStore();
  const app = makeApp(db, store);
  const res = await app.request('/init', {
    method: 'POST',
    body: JSON.stringify({ sizeBytes: 20 * MIB + 1 }),
  });
  assert.equal(res.status, 201);
  const { partSizeBytes, parts } = await res.json() as { partSizeBytes: number; parts: unknown[] };
  assert.equal(partSizeBytes, 20 * MIB);
  assert.equal(parts.length, 2);
});
