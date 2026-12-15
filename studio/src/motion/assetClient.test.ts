// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assetRequest, uploadLibraryAsset } from './assetClient';
import { gatewayRequest } from './gatewayClient';
import { MAX_ASSET_BYTES } from '../../../shared/asset-limits';
import { MULTIPART_DEFAULT_PART_BYTES, MULTIPART_THRESHOLD_BYTES, UPLOAD_COMMIT_MAX_WAIT_MS } from '../hooks/cloudDirectUpload';
import { setCachedCloudDisklessMode } from '../utils/cloudRuntime';

vi.mock('./gatewayClient', () => ({ gatewayRequest: vi.fn() }));

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.mocked(gatewayRequest).mockReset(); setCachedCloudDisklessMode(null); });
it('keeps browser selection evidence out of public MCP tool arguments', async () => {
  const args = { action: 'generate', references: [{ assetId: 'asset', versionId: 'v2' }] };
  await assetRequest({ ...args, selectedReferenceVersions: ['v2'] });
  expect(vi.mocked(gatewayRequest).mock.calls[0][2]).toEqual({
    channel: 'gui', name: 'openmotion_assets_use', arguments: args, selectedReferenceVersions: ['v2'],
  });
});

const file = () => new File(['media'], 'network error ENOENT.png', { type: 'image/png' });
it('rejects empty and oversized files before sending a request', async () => {
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
  await expect(uploadLibraryAsset(new File([], 'empty.png'))).rejects.toMatchObject({ outcome: 'rejected', reason: 'unreadable' });
  const oversized = file(); Object.defineProperty(oversized, 'size', { value: MAX_ASSET_BYTES + 1 });
  await expect(uploadLibraryAsset(oversized)).rejects.toMatchObject({ outcome: 'rejected', reason: 'size' });
  expect(fetcher).not.toHaveBeenCalled();
});
it('rejects SVG by extension or MIME type before sending a request', async () => {
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
  for (const file of [new File(['<svg/>'], 'logo.SVG'), new File(['<svg/>'], 'logo', { type: 'image/svg+xml' })]) {
    await expect(uploadLibraryAsset(file)).rejects.toMatchObject({ outcome: 'rejected', reason: 'unsupported' });
  }
  expect(fetcher).not.toHaveBeenCalled();
});
it.each([
  [413, '', 'size'],
  [400, JSON.stringify({ error: 'This file is not readable image, video or audio media' }), 'unreadable'],
  [400, JSON.stringify({ error: 'This file is not readable image, video, audio or GLB 3D media' }), 'unreadable'],
  [400, JSON.stringify({ error: 'The media file could not be decoded' }), 'unreadable'],
  [400, JSON.stringify({ error: 'Unsupported media type' }), 'unsupported'],
  [400, JSON.stringify({ error: 'Generated media type does not match the request' }), 'unsupported'],
  [409, JSON.stringify({ error: 'Internal runtime detail', applied: false }), undefined],
])('recognizes explicit refusals without exposing diagnostics (%s / %s)', async (status, body, reason) => {
  const fetcher = vi.fn(async () => new Response(body, { status })); vi.stubGlobal('fetch', fetcher);
  await expect(uploadLibraryAsset(file())).rejects.toMatchObject({ outcome: 'rejected', reason, message: 'File was not uploaded.' });
  expect(fetcher).toHaveBeenCalledOnce();
});
it.each([
  [200, ''], [200, '{}'], [200, '{"asset":{"id":"a"}}'], [200, '{"asset":{"id":"a","currentVersionId":"v","versions":[]}}'],
  [502, '<html>proxy error</html>'], [400, '{"error":"Failed cleanup after saving /private/path"}'],
])('keeps an unconfirmed response uncertain (%s / %s)', async (status, body) => {
  const fetcher = vi.fn(async () => new Response(body, { status })); vi.stubGlobal('fetch', fetcher);
  await expect(uploadLibraryAsset(file())).rejects.toMatchObject({ outcome: 'unknown', reason: undefined });
  expect(fetcher).toHaveBeenCalledOnce();
});
it.each([new TypeError('Failed to fetch'), new DOMException('Timed out', 'AbortError')])('does not retry a transport error', async error => {
  const fetcher = vi.fn().mockRejectedValue(error); vi.stubGlobal('fetch', fetcher);
  await expect(uploadLibraryAsset(file())).rejects.toMatchObject({ outcome: 'unknown' });
  expect(fetcher).toHaveBeenCalledOnce();
});
it('returns confirmed assets and preserves the version destination and request identity', async () => {
  const asset = { id: 'asset', currentVersionId: 'version', versions: [{ id: 'version' }] };
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ asset })); vi.stubGlobal('fetch', fetcher);
  await expect(uploadLibraryAsset(file(), { assetId: 'asset', parentVersionId: 'parent' })).resolves.toEqual(asset);
  const url = new URL(String(fetcher.mock.calls[0][0]), 'http://localhost');
  expect(url.searchParams.get('assetId')).toBe('asset');
  expect(url.searchParams.get('parentVersionId')).toBe('parent');
  expect(url.searchParams.get('requestId')).toMatch(/^[\w-]+$/);
  expect(fetcher).toHaveBeenCalledOnce();
});

describe('cloud library upload', () => {
  const asset = { id: 'asset-1', modality: 'image', currentVersionId: 'version-2', versions: [{ id: 'version-1' }, { id: 'version-2' }] };
  type Route = (init: RequestInit | undefined, body: Record<string, unknown>) => Response | Promise<Response>;
  const cloud = (routes: Record<string, Route>) => {
    setCachedCloudDisklessMode(true);
    // Use the fetch transport for presigned PUTs instead of XMLHttpRequest.
    vi.stubGlobal('XMLHttpRequest', undefined);
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const route = routes[url];
      if (!route) throw new Error(`Unexpected fetch: ${url}`);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {};
      return route(init, body);
    });
    vi.stubGlobal('fetch', fetcher);
    vi.mocked(gatewayRequest).mockResolvedValue({ asset });
    return fetcher;
  };
  const calls = (fetcher: ReturnType<typeof cloud>, url: string) => fetcher.mock.calls.filter(([input]) => String(input) === url);
  const committed = Response.json({ state: 'committed', result: { assetId: 'asset-1', versionId: 'version-2' } });

  it('mints a library ticket, uploads to storage, confirms, polls until committed and reads the asset back', async () => {
    let polls = 0;
    const fetcher = cloud({
      '/motion-api/assets/uploads/tickets': () => Response.json({ uploadId: 'up-1', uploadUrl: 'https://s3.local/up-1', method: 'PUT', headers: { 'Content-Type': 'image/png' }, mode: 'single' }, { status: 201 }),
      'https://s3.local/up-1': init => { expect(init?.method).toBe('PUT'); return new Response(null, { status: 200 }); },
      '/motion-api/assets/uploads/up-1/confirm': () => (++polls < 3
        ? Response.json({ state: 'queued', jobId: 'job-1' }, { status: 202 })
        : Response.json({ state: 'committed', result: { assetId: 'asset-1', versionId: 'version-2' } })),
    });

    await expect(uploadLibraryAsset(file(), { assetId: 'asset-1', parentVersionId: 'version-1' })).resolves.toEqual(asset);

    const ticket = JSON.parse(String(calls(fetcher, '/motion-api/assets/uploads/tickets')[0][1]?.body));
    expect(ticket).toMatchObject({ purpose: 'library_asset', filename: 'network error ENOENT.png', mimeType: 'image/png', sizeBytes: 5, targetAssetId: 'asset-1' });
    expect(ticket.multipart).toBeUndefined();
    const confirms = calls(fetcher, '/motion-api/assets/uploads/up-1/confirm').map(([, init]) => JSON.parse(String(init?.body)));
    expect(confirms).toHaveLength(3);
    for (const body of confirms) expect(body).toEqual({ name: 'network error ENOENT.png', requestId: ticket.requestId, parentVersionId: 'version-1' });
    expect(gatewayRequest).toHaveBeenCalledWith('phase1/call', 'POST', expect.objectContaining({ arguments: { action: 'get', assetId: 'asset-1', versionId: 'version-2' } }), { suppressAuthRecovery: true });
    expect(fetcher.mock.calls.some(([input]) => String(input).startsWith('/motion-api/assets/upload?'))).toBe(false);
  });

  it('switches to multipart at the shared project-upload threshold', async () => {
    const below = cloud({
      '/motion-api/assets/uploads/tickets': () => Response.json({ uploadId: 'up-s', uploadUrl: 'https://s3.local/up-s', method: 'PUT' }, { status: 201 }),
      'https://s3.local/up-s': () => new Response(null, { status: 200 }),
      '/motion-api/assets/uploads/up-s/confirm': () => committed.clone(),
    });
    const small = file(); Object.defineProperty(small, 'size', { value: MULTIPART_THRESHOLD_BYTES - 1 });
    await expect(uploadLibraryAsset(small)).resolves.toEqual(asset);
    expect(JSON.parse(String(calls(below, '/motion-api/assets/uploads/tickets')[0][1]?.body)).multipart).toBeUndefined();

    const large = file(); Object.defineProperty(large, 'size', { value: MULTIPART_THRESHOLD_BYTES });
    const multipart = cloud({
      '/motion-api/assets/uploads/tickets': () => Response.json({ uploadId: 'up-m', mode: 'multipart', partSize: MULTIPART_DEFAULT_PART_BYTES, totalParts: 1 }, { status: 201 }),
      '/motion-api/assets/uploads/up-m/parts': () => Response.json({ uploadedParts: [], urls: [{ partNumber: 1, uploadUrl: 'https://s3.local/up-m/1', sizeBytes: 5 }] }),
      'https://s3.local/up-m/1': () => new Response(null, { status: 200, headers: { ETag: '"etag-1"' } }),
      '/motion-api/assets/uploads/up-m/complete-multipart': (_, body) => { expect(body).toEqual({ parts: [{ partNumber: 1, etag: '"etag-1"' }] }); return Response.json({ completed: true }); },
      '/motion-api/assets/uploads/up-m/confirm': () => committed.clone(),
    });
    await expect(uploadLibraryAsset(large)).resolves.toEqual(asset);
    expect(JSON.parse(String(calls(multipart, '/motion-api/assets/uploads/tickets')[0][1]?.body))).toMatchObject({ multipart: true, partSize: MULTIPART_DEFAULT_PART_BYTES });
    expect(calls(multipart, '/motion-api/assets/uploads/up-m/complete-multipart')).toHaveLength(1);
  });

  it('keeps a commit that outlasts polling uncertain without uploading again', async () => {
    vi.useFakeTimers();
    const fetcher = cloud({
      '/motion-api/assets/uploads/tickets': () => Response.json({ uploadId: 'up-slow', uploadUrl: 'https://s3.local/up-slow', method: 'PUT' }, { status: 201 }),
      'https://s3.local/up-slow': () => new Response(null, { status: 200 }),
      '/motion-api/assets/uploads/up-slow/confirm': () => Response.json({ state: 'processing', jobId: 'job-slow' }, { status: 202 }),
    });
    const outcome = expect(uploadLibraryAsset(file())).rejects.toMatchObject({ outcome: 'unknown' });
    await vi.advanceTimersByTimeAsync(UPLOAD_COMMIT_MAX_WAIT_MS + 5_000);
    await outcome;
    expect(calls(fetcher, '/motion-api/assets/uploads/tickets')).toHaveLength(1);
    expect(calls(fetcher, 'https://s3.local/up-slow')).toHaveLength(1);
    expect(gatewayRequest).not.toHaveBeenCalled();
  });

  it('reports a failed commit and a refused ticket as not uploaded', async () => {
    cloud({
      '/motion-api/assets/uploads/tickets': () => Response.json({ uploadId: 'up-bad', uploadUrl: 'https://s3.local/up-bad', method: 'PUT' }, { status: 201 }),
      'https://s3.local/up-bad': () => new Response(null, { status: 200 }),
      '/motion-api/assets/uploads/up-bad/confirm': () => Response.json({ state: 'failed', result: { error: 'The media file could not be decoded' } }),
    });
    await expect(uploadLibraryAsset(file())).rejects.toMatchObject({ outcome: 'rejected', reason: 'unreadable' });

    const fetcher = cloud({
      '/motion-api/assets/uploads/tickets': () => Response.json({ code: 'ASSET_VERSION_UNAVAILABLE', error: 'Restore this asset before adding a new version' }, { status: 400 }),
    });
    await expect(uploadLibraryAsset(file(), { assetId: 'trashed' })).rejects.toMatchObject({ outcome: 'rejected' });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(gatewayRequest).not.toHaveBeenCalled();
  });
});
