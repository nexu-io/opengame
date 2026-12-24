import { assetMediaUrl } from '../../../shared/asset-library';
import type { SuperAgentResourceAttachment } from '../../../shared/super-agent';
import type { StudioProduct } from '../scenario/productLibrary';
import { refreshStudioProducts } from '../scenario/productStore';

function productSubtitle(product: StudioProduct): string {
  if (product.url) {
    try {
      return new URL(product.url).hostname.replace(/^www\./, '');
    } catch {
      return product.url;
    }
  }
  if (product.description) return product.description;
  return product.images.length > 1 ? `${product.images.length} photos` : 'Product';
}

export function studioProductToAttachment(product: StudioProduct): SuperAgentResourceAttachment {
  const cover = product.images[0];
  return {
    id: product.id,
    kind: 'product',
    title: product.name,
    subtitle: productSubtitle(product),
    ...(cover ? { assetId: cover.assetId, versionId: cover.versionId, previewUrl: assetMediaUrl(cover.assetId, cover.versionId) } : {}),
    ...(product.url ? { productUrl: product.url } : {}),
    ...(product.description ? { productDescription: product.description } : {}),
    productImages: product.images.map(image => ({ assetId: image.assetId, versionId: image.versionId, name: image.name })),
    updatedAt: product.createdAt,
    tags: ['product'],
  };
}

export async function loadProductAttachmentsForComposer(): Promise<SuperAgentResourceAttachment[]> {
  try {
    const products = await refreshStudioProducts();
    return products.map(studioProductToAttachment);
  } catch {
    // fail-open: return an empty list when the product library cannot be reached.
    return [];
  }
}
