import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildWorkspaceAssetFileUrl,
  buildWorkspaceAssetPreviewUrl,
  classifyCrossStudioSource,
  getCrossStudioBadgeLabel,
  inferUploadMimeType,
  isCrossStudioAsset,
  isSafeWorkspaceAssetFileUrl,
  sanitizeCrossStudioFilename,
  toWorkspaceModalityParam,
  toWorkspaceSourceParam,
  workspaceLibraryAssetToAssetItem,
} from '../../../../../../packages/opentv-shared/workspace-assets.ts';

test('workspace-assets classifies cross-studio sources and maps API query params', () => {
  assert.equal(classifyCrossStudioSource('generated'), 'design');
  assert.equal(classifyCrossStudioSource('game'), 'game');
  assert.equal(classifyCrossStudioSource('render'), 'motion');
  assert.equal(classifyCrossStudioSource('upload'), 'upload');
  assert.equal(classifyCrossStudioSource(undefined), 'design');

  assert.equal(toWorkspaceSourceParam('all'), undefined);
  assert.equal(toWorkspaceSourceParam('design'), 'generated');
  assert.equal(toWorkspaceSourceParam('game'), 'game');
  assert.equal(toWorkspaceSourceParam('motion'), 'render');
  assert.equal(toWorkspaceSourceParam('upload'), 'upload');

  assert.equal(toWorkspaceModalityParam('all'), undefined);
  assert.equal(toWorkspaceModalityParam('image'), 'image');
  assert.equal(toWorkspaceModalityParam('video'), 'video');
  assert.equal(toWorkspaceModalityParam('audio'), 'audio');
  assert.equal(toWorkspaceModalityParam('model3d'), '3d');
  assert.equal(toWorkspaceModalityParam('script'), undefined);
});

test('workspace-assets converts Design, Game, and Motion assets with pinned version URLs', () => {
  const gameAsset = workspaceLibraryAssetToAssetItem({
    id: 'asset-game-1',
    name: 'boss-capture',
    modality: 'video',
    currentVersionId: 'ver-2',
    versions: [
      { id: 'ver-1', source: 'game', filename: 'old.mp4', mimeType: 'video/mp4', bytes: 1000 },
      {
        id: 'ver-2',
        source: 'game',
        filename: 'boss-capture.mp4',
        mimeType: 'video/mp4',
        bytes: 409600,
        duration: 6.5,
        width: 1920,
        height: 1080,
        sha256: 'a'.repeat(64),
        game: { id: 'g-1', title: 'Cyber Blade' },
      },
    ],
  });
  assert.ok(gameAsset);
  assert.equal(gameAsset.kind, 'video');
  assert.equal(gameAsset.projectId, '');
  assert.equal(gameAsset.projectName, 'Cyber Blade');
  assert.equal(gameAsset.durationSec, 6.5);
  assert.equal(gameAsset.sha256, 'a'.repeat(64));
  assert.equal(isCrossStudioAsset(gameAsset), true);
  assert.equal(gameAsset.crossStudio?.studio, 'game');
  assert.equal(gameAsset.crossStudio?.fileUrl, '/motion-api/assets/asset-game-1/versions/ver-2/file');
  assert.equal(gameAsset.crossStudio?.thumbnailUrl, '/motion-api/assets/asset-game-1/versions/ver-2/file');
  assert.equal(getCrossStudioBadgeLabel(gameAsset.crossStudio!, true), '游戏工作室 · Cyber Blade');

  const designPoster = workspaceLibraryAssetToAssetItem({
    id: 'asset-design-9',
    name: 'key-visual-poster',
    modality: 'image',
    currentVersionId: 'ver-p1',
    versions: [
      {
        id: 'ver-p1',
        source: 'generated',
        filename: 'poster.png',
        mimeType: 'image/png',
        bytes: 204800,
        width: 1024,
        height: 1536,
        prompt: 'Neon film poster',
        model: 'nano-banana-3',
      },
    ],
  });
  assert.ok(designPoster);
  assert.equal(designPoster.kind, 'image');
  assert.equal(designPoster.prompt, 'Neon film poster');
  assert.equal(designPoster.crossStudio?.studio, 'design');
  assert.equal(
    designPoster.crossStudio?.thumbnailUrl,
    '/motion-api/assets/asset-design-9/versions/ver-p1/thumbnail?spec=w320',
  );
  assert.equal(
    buildWorkspaceAssetPreviewUrl('asset-design-9', 'ver-p1', 'image/gif'),
    buildWorkspaceAssetFileUrl('asset-design-9', 'ver-p1'),
  );
});

test('workspace-assets skips trashed entries and validates safe same-origin file URLs', () => {
  const trashed = workspaceLibraryAssetToAssetItem({
    id: 'a-trash',
    name: 'deleted.png',
    modality: 'image',
    trashedAt: 1700000000000,
    currentVersionId: 'v1',
    versions: [{ id: 'v1', source: 'upload', mimeType: 'image/png' }],
  });
  assert.equal(trashed, null);

  assert.equal(isSafeWorkspaceAssetFileUrl('/motion-api/assets/a1/versions/v1/file'), true);
  assert.equal(isSafeWorkspaceAssetFileUrl('https://evil.example/motion-api/assets/a1/versions/v1/file'), false);
  assert.equal(isSafeWorkspaceAssetFileUrl('/motion-api/assets/a1/versions/v1/file?redirect=http://x'), false);
  assert.equal(isSafeWorkspaceAssetFileUrl('/api/opentv/assets/foo'), false);

  assert.equal(sanitizeCrossStudioFilename('poster/hero:01', 'image/png'), 'poster_hero_01.png');
  assert.equal(sanitizeCrossStudioFilename('clip.mp4', 'video/mp4'), 'clip.mp4');
  assert.equal(inferUploadMimeType('scene.webp', 'application/octet-stream', 'image'), 'image/webp');
  assert.equal(inferUploadMimeType('untitled', undefined, 'video'), 'video/mp4');
});

test('storage.signGet emits immutable private Cache-Control and bucket-aligned deterministic URLs for inline blob previews', async () => {
  const { alignPresignDate, blobKey, storage } = await import('../../storage/index.ts');
  const { computeSignedUrlExpiresAt } = await import('./media.ts');

  const store = storage({
    S3_BUCKET: 'test-bucket',
    S3_REGION: 'us-east-1',
    S3_ENDPOINT: 'https://s3.example.test',
    S3_ACCESS_KEY_ID: 'AKIAIOSFODNN7EXAMPLE',
    S3_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    S3_PRESIGN_GET_TTL_SEC: '900',
  });
  const key = blobKey('ws_1', 'a'.repeat(64));

  const t1 = Date.UTC(2026, 11, 25, 2, 11, 12);
  const t2 = Date.UTC(2026, 11, 25, 2, 14, 59);
  const t3 = Date.UTC(2026, 11, 25, 2, 15, 0);
  assert.equal(alignPresignDate(t1, 900).toISOString(), '2026-12-25T02:10:00.000Z');
  assert.equal(alignPresignDate(t2, 900).toISOString(), '2026-12-25T02:10:00.000Z');
  assert.equal(alignPresignDate(t3, 900).toISOString(), '2026-12-25T02:15:00.000Z');

  const urlA = await store.signGet(key, { signingDate: alignPresignDate(t1, 900) });
  const urlB = await store.signGet(key, { signingDate: alignPresignDate(t2, 900) });
  assert.equal(urlA, urlB, 'requests within the same time bucket must emit identical presigned URLs for browser caching');

  const previewUrl = new URL(await store.signGet(key));
  assert.equal(previewUrl.searchParams.get('response-cache-control'), 'private, max-age=900, immutable');
  assert.equal(previewUrl.searchParams.get('response-content-disposition'), null);

  const downloadUrl = new URL(await store.signGet(key, { responseContentDisposition: 'attachment; filename="a.png"' }));
  assert.equal(downloadUrl.searchParams.get('response-cache-control'), null);
  assert.equal(downloadUrl.searchParams.get('response-content-disposition'), 'attachment; filename="a.png"');

  const exactExpiry = computeSignedUrlExpiresAt(
    'https://s3.example.test/bucket/key?X-Amz-Date=20261223T080000Z&X-Amz-Expires=900',
    900,
    Date.UTC(2026, 11, 23, 8, 5, 0),
  );
  assert.equal(exactExpiry, '2026-12-23T08:15:00.000Z');
});

test('listAssets filters kind, projectIds, and coversOnly before signing S3 URLs', async () => {
  const { listAssets, stores } = await import('./media.ts');
  const signedKeys: string[] = [];
  const queryParams: unknown[][] = [];
  const fakeDb = {
    async query(sql: string, params: unknown[] = []) {
      queryParams.push(params);
      if (sql.includes('FROM tv_project_assets')) {
        return {
          rows: [
            { projectId: 'p1', projectName: 'P1', assetId: 'img-gen-1.png', blobSha256: '1'.repeat(64), remoteCdnUrl: null, sizeBytes: '100', createdAt: '2026-12-24T00:00:00Z' },
            { projectId: 'p1', projectName: 'P1', assetId: 'img-gen-2.png', blobSha256: '2'.repeat(64), remoteCdnUrl: null, sizeBytes: '100', createdAt: '2026-12-24T00:00:00Z' },
            { projectId: 'p1', projectName: 'P1', assetId: 'img-up-1.png', blobSha256: '3'.repeat(64), remoteCdnUrl: null, sizeBytes: '100', createdAt: '2026-12-24T00:00:00Z' },
            { projectId: 'p1', projectName: 'P1', assetId: 'clip-1.mp4', blobSha256: '4'.repeat(64), remoteCdnUrl: null, sizeBytes: '900', createdAt: '2026-12-24T00:00:00Z' },
          ],
          rowCount: 4,
        };
      }
      if (sql.includes('FROM tv_canvases')) {
        return {
          rows: [
            {
              projectId: 'p1',
              canvasId: 'c1',
              graph: {
                nodes: [
                  {
                    id: 'n1',
                    type: 'image',
                    data: {
                      outputAssets: [
                        { id: 'img-gen-1.png', relativePath: 'img-gen-1.png', kind: 'image' },
                        { id: 'img-gen-2.png', relativePath: 'img-gen-2.png', kind: 'image' },
                      ],
                    },
                  },
                ],
              },
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as import('pg').Pool;

  stores.set(fakeDb, {
    async signGet(key: string) {
      signedKeys.push(key);
      return `https://s3.example.test/${key}`;
    },
  } as unknown as import('../../storage/index.ts').Storage);

  const items = await listAssets(
    fakeDb,
    { workspaceId: 'ws-1', memberId: 'm1', workspaceType: 'personal' },
    undefined,
    '',
    { kind: 'image', projectIds: ['p1'], coversOnly: true },
  );

  assert.deepEqual(queryParams[0]?.[5], ['p1']);
  assert.deepEqual(items.map(i => `${i.assetId}:${i.source}`), ['img-gen-1.png:generated', 'img-up-1.png:uploaded']);
  assert.equal(signedKeys.length, 2, 'must not sign videos or redundant cover images');
});

test('POST /assets/sign resolves prefixed paths, tolerates partial missing IDs in batch, and still 404s when none match or project is unreadable', async () => {
  const { Hono } = await import('hono');
  const { assets } = await import('./index.ts');
  const { resolveAssetLookupCandidates } = await import('./media.ts');
  type CloudEnv = import('../../auth/session.ts').CloudEnv;
  type Pool = import('pg').Pool;
  type Storage = import('../../storage/index.ts').Storage;

  const uuidA = '11111111-1111-4111-8111-111111111111';
  const uuidB = '22222222-2222-4222-8222-222222222222';
  assert.deepEqual(
    resolveAssetLookupCandidates(`assets/${uuidA}.mp4`),
    [`assets/${uuidA}.mp4`, `${uuidA}.mp4`, uuidA],
  );
  assert.deepEqual(
    resolveAssetLookupCandidates(`remote/${uuidB}.mp4`),
    [`remote/${uuidB}.mp4`, `${uuidB}.mp4`, uuidB],
  );

  let unreadableProject = false;
  const stored = new Map<string, { asset_id: string; blob_sha256: string; remote_cdn_url: string | null }>([
    [uuidA, { asset_id: uuidA, blob_sha256: 'a'.repeat(64), remote_cdn_url: null }],
    [uuidB, { asset_id: uuidB, blob_sha256: 'b'.repeat(64), remote_cdn_url: null }],
  ]);
  const db = {
    async query(_sql: string, params?: unknown[]) {
      if (unreadableProject) return { rows: [], rowCount: 0 };
      const lookupIds = Array.isArray(params?.[2]) ? (params![2] as string[]) : [];
      const rows = lookupIds.map(id => stored.get(id)).filter((r): r is NonNullable<typeof r> => Boolean(r));
      return { rows, rowCount: rows.length };
    },
  } as unknown as Pool;
  const mockStorage = {
    async signGet(key: string) {
      return `https://s3.example.test/${key}?X-Amz-Date=20261224T120000Z&X-Amz-Expires=900&X-Amz-Signature=sig`;
    },
    async exists() {
      return true;
    },
  } as unknown as Storage;

  const app = new Hono<CloudEnv>();
  app.use('*', async (c, next) => {
    c.set('actor', { workspaceId: 'ws-1', memberId: 'm-1', role: 'editor', appUserId: 'u-1', writable: true });
    await next();
  });
  app.route('/assets', assets(db, mockStorage));

  // 1. Batch with prefixed paths + one stale/deleted asset signs valid entries instead of poisoning the whole batch with 404.
  const partialRes = await app.request('/assets/sign', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      projectId: 'p1',
      assetIds: [`assets/${uuidA}.mp4`, `remote/${uuidB}.mp4`, 'deleted-clip-999.mp4'],
    }),
  });
  assert.equal(partialRes.status, 200);
  const partialBody = (await partialRes.json()) as {
    urls: Record<string, { url: string }>;
    missing?: string[];
  };
  assert.ok(partialBody.urls[`assets/${uuidA}.mp4`]?.url.includes('a'.repeat(64)));
  assert.ok(partialBody.urls[`remote/${uuidB}.mp4`]?.url.includes('b'.repeat(64)));
  assert.deepEqual(partialBody.missing, ['deleted-clip-999.mp4']);

  // 2. Single missing asset (e.g. renewMedia on deleted asset) STILL returns 404.
  const missingOneRes = await app.request('/assets/sign', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: 'p1', assetIds: ['deleted-clip-999.mp4'] }),
  });
  assert.equal(missingOneRes.status, 404);

  // 3. Unreadable / unauthorized project STILL returns 404 even for valid asset IDs.
  unreadableProject = true;
  const hiddenRes = await app.request('/assets/sign', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: 'p1', assetIds: [uuidA] }),
  });
  assert.equal(hiddenRes.status, 404);
});
