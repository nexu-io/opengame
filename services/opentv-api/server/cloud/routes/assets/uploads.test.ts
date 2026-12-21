import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { storage } from '../../storage/index.ts';
import { router } from '../projects/common.ts';
import { uploads } from './uploads.ts';

const env = {
  S3_BUCKET: 'tv-assets',
  S3_ENDPOINT: 'http://storage.internal:9000',
  S3_ACCESS_KEY_ID: 'test',
  S3_SECRET_ACCESS_KEY: 'test',
};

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

  const app = router();
  app.use('*', async (c, next) => {
    c.set('actor', { workspaceId: 'ws1', memberId: 'm1', appUserId: 'u1', role: 'editor', writable: true });
    await next();
  });
  app.route('/', uploads({ query: async () => ({ rowCount: 1 }) } as unknown as Pool, store));
  const response = await app.request('/init', {
    method: 'POST', body: JSON.stringify({ sizeBytes: 10 * 1024 * 1024 + 1 }),
  });
  assert.equal(response.status, 201);
  const { uploadId, parts } = await response.json();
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
