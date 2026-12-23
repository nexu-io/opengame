import assert from 'node:assert/strict';
import test from 'node:test';
import { switchWorkspace } from '../web/src/api/cloud.ts';
import { seedSignedAssetUrls, signedUrl, type AssetRow } from '../web/src/api/cloudAssetCache.ts';

test('seedSignedAssetUrls caches presigned https URLs and returns only unsigned rows (OPEND-8412)', () => {
  switchWorkspace('ws_test_8412');
  try {
    const signedRow: AssetRow = {
      projectId: 'proj-1',
      assetId: '62e05806-cb43-45c4-ab8e-685d3dd0047c',
      relativePath: '62e05806-cb43-45c4-ab8e-685d3dd0047c.png',
      url: 'https://s3.example.test/ws/ws_test_8412/blobs/abc?X-Amz-Expires=900',
      previewUrl: 'https://s3.example.test/ws/ws_test_8412/blobs/abc?X-Amz-Expires=900',
    };
    const unsignedRow: AssetRow = {
      projectId: 'proj-2',
      assetId: 'assets/raw.png',
      url: '/api/opentv/assets/proj-2/assets%2Fraw.png/file',
    };

    const pending = seedSignedAssetUrls([signedRow, unsignedRow]);
    assert.deepEqual(
      pending.map(row => `${row.projectId}:${row.assetId}`),
      ['proj-2:assets/raw.png'],
    );
    assert.equal(
      signedUrl('proj-1', '62e05806-cb43-45c4-ab8e-685d3dd0047c.png'),
      signedRow.url,
    );
    assert.equal(
      signedUrl('proj-1', '62e05806-cb43-45c4-ab8e-685d3dd0047c'),
      signedRow.url,
    );
    assert.equal(signedUrl('proj-2', 'assets/raw.png'), '');
  } finally {
    switchWorkspace(undefined);
  }
});
