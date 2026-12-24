// @vitest-environment happy-dom
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { saveProduct, type StudioProduct } from '../scenario/productLibrary';
import { safeLocalStorage } from '../utils/safeStorage';
import { loadProductAttachmentsForComposer, studioProductToAttachment } from './composerProductMentions';
import { mentionToneForKind } from './MentionNode';
import { resourceIcon } from './ResourcePickerDialog';

function sampleProduct(): StudioProduct {
  return {
    id: 'prod-100',
    name: 'Holiday Court Tote',
    url: 'https://www.shop.example.com/tote',
    description: 'Canvas commuter tote with waterproof lining',
    images: [
      { assetId: 'asset-front', versionId: 'ver-front', name: 'front.png' },
      { assetId: 'asset-detail', versionId: 'ver-detail', name: 'detail.png' },
    ],
    createdAt: 1700000000000,
  };
}

describe('Super Agent composer product mentions', () => {
  beforeEach(() => {
    safeLocalStorage()?.clear();
  });

  afterEach(() => {
    safeLocalStorage()?.clear();
  });

  it('converts saved StudioProduct records into structured SuperAgentResourceAttachment items', () => {
    const attachment = studioProductToAttachment(sampleProduct());
    expect(attachment.kind).toBe('product');
    expect(attachment.id).toBe('prod-100');
    expect(attachment.title).toBe('Holiday Court Tote');
    expect(attachment.subtitle).toBe('shop.example.com');
    expect(attachment.productUrl).toBe('https://www.shop.example.com/tote');
    expect(attachment.productDescription).toBe('Canvas commuter tote with waterproof lining');
    expect(attachment.assetId).toBe('asset-front');
    expect(attachment.versionId).toBe('ver-front');
    expect(attachment.productImages).toHaveLength(2);
    expect(attachment.previewUrl).toContain('asset-front');
    expect(resourceIcon(attachment)).toBe('box-3-line');
    expect(mentionToneForKind('product')).toBe('brand');
  });

  it('loads saved products from the workspace product store for composer @ mentions and submenus', async () => {
    saveProduct(sampleProduct());
    const items = await loadProductAttachmentsForComposer();
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('product');
    expect(items[0].title).toBe('Holiday Court Tote');
    expect(items[0].productImages?.map(img => img.assetId)).toEqual(['asset-front', 'asset-detail']);
  });
});
