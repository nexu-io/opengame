/**
 * Tests saved Marketing Studio product context flowing into Cloud Super Agent:
 * 1) `preparePilotAttachments` materializes multi-photo `kind: 'product'` attachments into the sandbox
 *    and exposes structured product metadata in `<opendesign_turn_attachments>`.
 * 2) `handlePilotAssetRead(action="products")` routes through `ports.assets.handleAssetsUse` with
 *    `productId`, `query`, `offset`, and `limit` normalized cleanly.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { preparePilotAttachments, type PilotAttachmentSources } from '../../gateway/cloud/pilot/attachments.ts';
import type { AuthContext } from '../../src/contracts/auth.ts';
import { handlePilotAssetRead } from '../../src/mcp/pilot-kernel-extras.ts';
import type { McpDispatchContext, McpDomainPorts } from '../../src/mcp/tool-dispatcher.ts';

function stubAuth(): AuthContext {
  return {
    userId: 'user-1',
    workspaceId: 'ws-1',
    role: 'owner',
    scopes: ['mcp:tools', 'assets:read'],
    authMode: 'dev',
    authMethod: 'session_cookie',
  };
}

describe('Cloud Super Agent saved product context', () => {
  it('materializes multi-photo product attachments and emits structured product metadata in turn context', async () => {
    const copiedBatches: Array<{ projectId: string; count: number }> = [];
    const sources: PilotAttachmentSources = {
      upload: async () => null,
      screenshot: async () => null,
      hasGame: async () => false,
      libraryVersion: async (assetId, versionId) => ({
        filename: assetId === 'asset-1' ? 'front.png' : 'inside.png',
        mimeType: 'image/png',
        sizeBytes: 1200,
        shelf: { projectId: 'lib-1', path: `assets/${assetId}/${versionId}.png`, revision: 'rev-1' },
      }),
      copyToGame: async (projectId, files) => {
        copiedBatches.push({ projectId, count: files.length });
      },
    };

    const prepared = await preparePilotAttachments(
      [{
        id: 'prod-tote',
        kind: 'product',
        title: 'Holiday Court Tote',
        productUrl: 'https://shop.example.com/tote',
        productDescription: 'Canvas commuter tote with waterproof lining',
        productImages: [
          { assetId: 'asset-1', versionId: 'ver-1', name: 'front.png' },
          { assetId: 'asset-2', versionId: 'ver-2', name: 'inside.png' },
        ],
      }],
      sources,
    );

    assert.ok(prepared);
    assert.equal(prepared.hasImages, true);
    assert.equal(prepared.hasFiles, true);

    const handed = await prepared.handOver({
      target: { shelfProjectId: 'chat-shelf-1', mountDir: '/workspace/projects/chat-1' },
      showImages: true,
    });

    assert.equal(copiedBatches.length, 1);
    assert.equal(copiedBatches[0].count, 2);
    assert.equal(handed.attachments.length, 2);
    assert.ok(handed.text.includes('<opendesign_turn_attachments>'));
    assert.ok(handed.text.includes('"type": "product"'));
    assert.ok(handed.text.includes('"productId": "prod-tote"'));
    assert.ok(handed.text.includes('Holiday Court Tote'));
    assert.ok(handed.text.includes('https://shop.example.com/tote'));
    assert.ok(handed.text.includes('Canvas commuter tote with waterproof lining'));
    assert.ok(handed.text.includes('asset-1'));
    assert.ok(handed.text.includes('asset-2'));
  });

  it('routes opendesign_asset_read(action="products") through ports.assets.handleAssetsUse', async () => {
    let seenArgs: Record<string, unknown> | null = null;
    const ctx: McpDispatchContext = {
      auth: stubAuth(),
      supportsMcpAppsUi: false,
    };
    const ports: McpDomainPorts = {
      assets: {
        handleAssetsUse: async (_auth: AuthContext, args: Record<string, unknown>) => {
          seenArgs = args;
          return {
            products: [{
              id: 'prod-tote',
              name: 'Holiday Court Tote',
              url: 'https://shop.example.com/tote',
              description: 'Canvas commuter tote',
              images: [{ assetId: 'asset-1', versionId: 'ver-1', name: 'front.png' }],
              createdAt: 1,
            }],
            total: 1,
          };
        },
      },
    } as unknown as McpDomainPorts;

    const { result } = await handlePilotAssetRead(ctx, ports, {
      action: 'products',
      query: 'tote',
      limit: 10,
    });

    assert.deepEqual(seenArgs, { action: 'products', query: 'tote', limit: 10 });
    assert.equal(result.total, 1);

    await handlePilotAssetRead(ctx, ports, {
      action: 'products',
      id: 'prod-tote',
    });
    assert.deepEqual(seenArgs, { action: 'products', productId: 'prod-tote' });
  });

  it('handles malformed productImages safely and clips oversized multi-product descriptions within the 16 KiB budget', async () => {
    const sources: PilotAttachmentSources = {
      upload: async () => null,
      screenshot: async () => null,
      hasGame: async () => false,
      libraryVersion: async (assetId, versionId) => ({
        filename: `${assetId}.png`,
        mimeType: 'image/png',
        sizeBytes: 1200,
        shelf: { projectId: 'lib-1', path: `assets/${assetId}/${versionId}.png`, revision: 'rev-1' },
      }),
      copyToGame: async () => {},
    };

    // Malformed non-array productImages must not throw TypeError.
    const malformed = await preparePilotAttachments(
      [{
        id: 'prod-bad',
        kind: 'product',
        title: 'Malformed Product',
        productImages: 'not-an-array' as unknown as Array<{ assetId: string; versionId: string; name: string }>,
      }],
      sources,
    );
    assert.ok(malformed);
    const malformedHanded = await malformed.handOver({
      target: { shelfProjectId: 'chat-shelf-1', mountDir: '/workspace/projects/chat-1' },
      showImages: true,
    });
    assert.equal(malformedHanded.attachments.length, 0);

    // Four 8-photo products with long descriptions must stay under PILOT_ATTACHMENTS_MAX_BYTES (16 KiB).
    const heavyProducts = Array.from({ length: 4 }, (_, pIdx) => ({
      id: `prod-heavy-${pIdx}`,
      kind: 'product' as const,
      title: `Heavy Product ${pIdx}`,
      productUrl: `https://shop.example.com/products/heavy-${pIdx}`,
      productDescription: 'Detailed selling point copy. '.repeat(45),
      productImages: Array.from({ length: 8 }, (_, iIdx) => ({
        assetId: `asset-${pIdx}-${iIdx}`,
        versionId: `ver-${pIdx}-${iIdx}`,
        name: `photo-${iIdx}.png`,
      })),
    }));
    const heavy = await preparePilotAttachments(heavyProducts, sources);
    assert.ok(heavy);
    const heavyHanded = await heavy.handOver({
      target: { shelfProjectId: 'chat-shelf-1', mountDir: '/workspace/projects/chat-1' },
      showImages: true,
    });
    assert.ok(Buffer.byteLength(heavyHanded.text, 'utf8') <= 16 * 1024);
  });
});
