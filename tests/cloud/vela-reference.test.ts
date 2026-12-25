import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import sharp from 'sharp';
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
    await assert.rejects(sdk.gateway.uploadReference(ctx, { ...input, bytes: Buffer.concat([bytes, bytes]), mimeType }), { code: 'asset_too_large' });
  }
  assert.equal(legacy.calls.length + sdk.calls.length, 0);
  await sdk.gateway.uploadReference(ctx, { ...input, bytes });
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
  await assert.rejects(gateway.uploadReference(ctx, { ...input, bytes, preserveDimensions: true }), { code: 'asset_too_large' });
  assert.equal(calls.length, 0);
  await gateway.uploadReference(ctx, { ...input, bytes });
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
