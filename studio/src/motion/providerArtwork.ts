import { designSystemAsset, providerIcons } from '../../../packages/design-system/index.js';

// Version media-model artwork with the Studio bundle, including on already-running editor servers.
const modelArtwork = import.meta.glob<string>([
  '../../../packages/design-system/providers/models/*.svg',
  '../../../packages/design-system/providers/*-mark.svg',
], {
  eager: true, import: 'default', query: '?url&no-inline',
});


type ProviderArtwork = {
  file?: string;
  markFile?: string;
  monochrome?: boolean;
  padded?: boolean;
  symbol?: string;
};

export function providerArtwork(id: string | undefined, preferMark = false) {
  const icon = id ? (providerIcons as Record<string, ProviderArtwork>)[id] : undefined;
  const markFile = preferMark ? icon?.markFile : undefined;
  const file = markFile ?? icon?.file;
  const src = file ? modelArtwork[`../../../packages/design-system/${file}`] ?? designSystemAsset(file) : undefined;
  return { icon, markFile, src };
}
