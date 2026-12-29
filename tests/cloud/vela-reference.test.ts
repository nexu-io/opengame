import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import sharp from 'sharp';
import { OPEN_DESIGN_MEDIA_PATH } from '../../gateway/opendesign.ts';
import { OpenDesignModelGateway } from '../../src/services/opendesign-adapter.ts';
import { preserveReferenceDimensions } from '../../src/services/vela-reference.ts';

const require = createRequire(import.meta.url);
const nodeEntry = '@powerformer-internal/vela-sdk/node';
const hasSdk = (() => {
  try { require.resolve(nodeEntry); return true; } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'MODULE_NOT_FOUND') return false;
    throw error;
  }
})();
const ctx = { workspaceId: 'local', externalWorkspaceId: 'team', amrWorkspaceMemberId: 'member', amrWorkspaceRole: 'owner' as const };
const input = { mimeType: 'image/png', idempotencyKey: 'upload-test' };

function fixture(limit: number, enabled = true) {
  const calls: Array<{ url: string; headers: Headers; body: unknown }> = [];
  const gateway = new OpenDesignModelGateway({
    apiUrl: 'https://api.example.invalid', linkUrl: 'https://link.example.invalid',
    internalToken: 'fixture-only', maxRefImageBytes: limit,
    velaClient: enabled ? () => assert.fail('uploads must not create tasks') : undefined,
    fetcher: async (url, init) => {
      calls.push({ url: String(url), headers: new Headers(init?.headers), body: init?.body });
      if (String(url).endsWith('/uploads')) {
        return Response.json({ asset_id: 'asset', upload_url: 'https://storage.example.invalid/put' });
      }
      if (String(url).endsWith('/commit')) return Response.json({ status: 'ready' });
      assert.equal(String(url), 'https://storage.example.invalid/put');
      return new Response(null);
    },
  });
  return { gateway, calls };
}

test('only oversize SDK images with matching file signatures can enter the codec', async () => {
  const bytes = await sharp({ create: { width: 8, height: 8, channels: 4, background: 'transparent' } }).png().toBuffer();
  const legacy = fixture(bytes.length - 1, false);
  const sdk = fixture(bytes.length);
  await assert.rejects(legacy.gateway.uploadReference(ctx, { ...input, bytes }), { code: 'asset_too_large' });
  for (const mimeType of ['video/mp4', 'image/jpeg']) {
    await assert.rejects(sdk.gateway.uploadReference({ ...ctx, mediaSdkEnabled: true }, { ...input, bytes: Buffer.concat([bytes, bytes]), mimeType }), { code: 'asset_too_large' });
  }
  assert.equal(legacy.calls.length + sdk.calls.length, 0);
  await sdk.gateway.uploadReference({ ...ctx, mediaSdkEnabled: true }, { ...input, bytes });
  assert.deepEqual(sdk.calls[1].body, new Uint8Array(bytes));
});

test('paired frames, masks and markup keep reference coordinates', () => {
  const job = { modality: 'image', parameters: {}, references: [{}] };
  assert.equal(preserveReferenceDimensions({ ...job, modality: 'video' }), true);
  for (const field of ['mask_asset_id', 'markup_asset_id', 'maskAssetId', 'crop', 'bounding_box']) {
    assert.equal(preserveReferenceDimensions({ ...job, parameters: { [field]: 'asset' } }), true);
  }
  assert.equal(preserveReferenceDimensions({ ...job, parameters: { edit: { mask_asset_id: 'asset' } } }), true);
  for (const role of ['first_frame', 'last_frame']) assert.equal(preserveReferenceDimensions(job, role), true);
  assert.equal(preserveReferenceDimensions({ ...job, parameters: { aspect_ratio: '1:1', resolution: '2K' } }, 'reference'), false);
});

test('private SDK fits transparent PNG before signing and keeps storage transfers uncredentialed', {
  skip: !hasSdk && 'private cloud SDK is optional in public source installs',
}, async () => {
  const bytes = await sharp(randomBytes(256 * 256 * 4), { raw: { width: 256, height: 256, channels: 4 } }).png().toBuffer();
  const limit = Math.floor(bytes.length / 2);
  const { gateway, calls } = fixture(limit);
  await assert.rejects(gateway.uploadReference({ ...ctx, mediaSdkEnabled: true }, { ...input, bytes, preserveDimensions: true }), { code: 'asset_too_large' });
  assert.equal(calls.length, 0);
  await gateway.uploadReference({ ...ctx, mediaSdkEnabled: true }, { ...input, bytes });
  assert.equal(calls.length, 3);
  const [sign, put, commit] = calls;
  assert.ok(put.body instanceof Uint8Array && put.body.length <= limit);
  const meta = await sharp(put.body).metadata();
  assert.equal(meta.format, 'png');
  assert.equal(meta.hasAlpha, true);
  assert.ok(meta.width < 256);
  assert.deepEqual(JSON.parse(String(sign.body)), { mime_type: 'image/png', size_bytes: put.body.length });
  assert.deepEqual(Object.fromEntries(put.headers), { 'content-type': 'image/png', 'content-length': String(put.body.length) });
  assert.equal(sign.headers.get('idempotency-key'), 'upload-test-upload');
  assert.equal(commit.headers.get('idempotency-key'), 'upload-test-commit');
  for (const call of [sign, commit]) {
    assert.equal(call.headers.get('x-workspace-team-id'), 'team');
    assert.equal(call.headers.get('x-workspace-member-id'), 'member');
  }
});

for (const scenario of ['grant', 'grant rejected', 'paid'] as const) {
  test(`private SDK validates reference edits and submits once to the correct funding route: ${scenario}`, {
    skip: !hasSdk && 'private cloud SDK is optional in public source installs',
  }, async () => {
    const grant = scenario !== 'paid';
    const calls: string[] = [];
    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://api.example.invalid', linkUrl: 'https://link.example.invalid',
      internalToken: 'fixture-only',
      fetcher: async (url, init) => {
        const path = new URL(String(url)).pathname;
        calls.push(path);
        const headers = new Headers(init?.headers);
        assert.equal(headers.get('x-vela-require-signup-grant'), grant ? 'true' : null);
        const body = JSON.parse(String(init?.body));
        if (path === OPEN_DESIGN_MEDIA_PATH + '/prepare') {
          assert.equal(body.operation, 'images.edits');
          return Response.json({ ...body, rule_version: 'v1' });
        }
        assert.equal(headers.get('idempotency-key'), 'ref-job');
        assert.deepEqual(body.images, ['uploaded-ref']);
        if (scenario === 'grant rejected') return Response.json({ error: 'invalid_request' }, { status: 400 });
        return Response.json({ task_id: 'ref-task', status: 'queued' }, { status: 202 });
      },
    });
    const submission = gateway.submitTask({ ...ctx, mediaSdkEnabled: true }, {
      jobId: 'ref-job', modelId: 'image', modality: 'image', mode: 'text-to-image',
      prompt: 'A flower', inputs: [{ remoteAssetId: 'uploaded-ref' }], parameters: {}, requireSignupGrant: grant,
    });
    if (scenario === 'grant rejected') await assert.rejects(submission, { code: 'invalid_request' });
    else assert.equal((await submission).remoteTaskId, 'ref-task');
    assert.deepEqual(calls, [
      OPEN_DESIGN_MEDIA_PATH + '/prepare',
      grant ? OPEN_DESIGN_MEDIA_PATH + '/images/signup-grant/generations' : OPEN_DESIGN_MEDIA_PATH + '/images/edits',
    ]);
  });
}

for (const code of ['request_in_progress', 'request_state_unknown']) {
  test(`private SDK recovers the original video once after HTTP 429 ${code} without resubmitting`, {
    skip: !hasSdk && 'private cloud SDK is optional in public source installs',
  }, async () => {
    const calls: string[] = [];
    const idempotencyKey = 'video-attempt-1';
    let fingerprint: string | undefined;
    const gateway = new OpenDesignModelGateway({
      apiUrl: 'https://api.example.invalid', linkUrl: 'https://link.example.invalid',
      internalToken: 'fixture-only',
      fetcher: async (url, init) => {
        const { pathname, searchParams } = new URL(String(url));
        calls.push(`${init?.method} ${pathname}`);
        if (pathname === OPEN_DESIGN_MEDIA_PATH + '/prepare') {
          return Response.json({ ...JSON.parse(String(init?.body)), rule_version: 'v1' });
        }
        assert.equal(new Headers(init?.headers).get('idempotency-key'), idempotencyKey);
        if (init?.method === 'POST') return Response.json({ error: code }, { status: 429 });
        assert.equal(searchParams.get('fingerprint'), fingerprint);
        return Response.json({ task_id: 'original-video', status: 'queued' });
      },
    });
    const result = await gateway.submitTask({ ...ctx, mediaSdkEnabled: true, idempotencyKey }, {
      jobId: 'video-job', modelId: 'clip', modality: 'video', mode: 'text-to-video',
      prompt: 'A mountain lake', inputs: [], parameters: {},
    }, async key => {
      assert.equal(key.idempotencyKey, idempotencyKey);
      fingerprint = key.fingerprint;
    });
    assert.equal(result.remoteTaskId, 'original-video');
    assert.deepEqual(calls, [
      `POST ${OPEN_DESIGN_MEDIA_PATH}/prepare`,
      `POST ${OPEN_DESIGN_MEDIA_PATH}/videos/tasks`,
      `GET ${OPEN_DESIGN_MEDIA_PATH}/videos/tasks`,
    ]);
  });
}
