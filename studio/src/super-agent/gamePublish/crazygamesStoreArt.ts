/**
 * CrazyGames Developer Portal cover art & listing kit, built in the browser from the game's cover.
 * Dimensions follow CrazyGames official submission requirements (checked 2026-11-30):
 *  - Landscape cover (16:9): 1920 × 1080
 *  - Portrait cover (2:3): 800 × 1200
 *  - Square cover (1:1): 800 × 800
 *  - Preview videos (optional/recommended): 16:9 landscape & 2:3 portrait, muted, 15–20s, up to 1080p.
 */
import { formatCrazyGamesListingText, type CrazyGamesListingDraft } from './crazygamesClient';
import { formatBytes, zipStore, type GamePackageCheck, type GamePackageResult } from './gamePackage';
import { coverCrop, type Rasterize } from './taptapStoreArt';

export const CRAZYGAMES_COVER_SPECS = [
  { id: 'landscape', fileName: 'cover-landscape-16x9-1920x1080.jpg', ratio: '16:9', width: 1920, height: 1080 },
  { id: 'portrait', fileName: 'cover-portrait-2x3-800x1200.jpg', ratio: '2:3', width: 800, height: 1200 },
  { id: 'square', fileName: 'cover-square-1x1-800x800.jpg', ratio: '1:1', width: 800, height: 800 },
] as const;

export const CRAZYGAMES_COVER_MAX_BYTES = 2 * 1024 * 1024;

export interface CrazyGamesStoreArtInput {
  gameId: string;
  slug: string;
  listingDraft: CrazyGamesListingDraft;
  fetchImpl?: typeof fetch;
  decode?: (blob: Blob) => Promise<ImageBitmap>;
  rasterize?: Rasterize;
}

const canvasRasterize: Rasterize = async (source, width, height, type, quality) => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas is not available');
  // Paint the stretched cover underneath so transparent cover pixels never leave blank borders.
  context.drawImage(source, 0, 0, width, height);
  const crop = coverCrop(source.width, source.height, width, height);
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, width, height);
  return new Promise((resolve, reject) =>
    canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('Could not encode the cover image'))), type, quality),
  );
};

async function encodeUnderLimit(make: (quality: number) => Promise<Blob>): Promise<Blob> {
  let blob = await make(0.9);
  for (const quality of [0.8, 0.7, 0.6]) {
    if (blob.size <= CRAZYGAMES_COVER_MAX_BYTES) break;
    blob = await make(quality);
  }
  return blob;
}

function buildListingReadme(draft: CrazyGamesListingDraft): string {
  return [
    formatCrazyGamesListingText(draft),
    '',
    'CrazyGames Cover & Media Checklist:',
    '- cover-landscape-16x9-1920x1080.jpg -> Landscape cover (16:9, 1920x1080)',
    '- cover-portrait-2x3-800x1200.jpg -> Portrait cover (2:3, 800x1200)',
    '- cover-square-1x1-800x800.jpg -> Square cover (1:1, 800x800)',
    '- Preview videos: upload muted 16:9 & 2:3 gameplay clips (15-20s, up to 1080p, no black bars)',
    '- Developer Portal: https://developer.crazygames.com/',
    '',
  ].join('\n');
}

/** Builds a ready-to-upload CrazyGames covers & English listing ZIP in the browser. */
export async function buildCrazyGamesStoreArt(input: CrazyGamesStoreArtInput): Promise<GamePackageResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const decode = input.decode ?? (blob => createImageBitmap(blob));
  const rasterize = input.rasterize ?? canvasRasterize;
  const base = `/motion-api/games/${encodeURIComponent(input.gameId)}`;

  let coverPath = input.listingDraft.requiredMedia.landscapeCover.path;
  if (!coverPath) {
    try {
      const res = await fetchImpl(base, { cache: 'no-store' });
      if (res.ok) {
        const card = (await res.json()) as { cover?: string | null };
        if (card.cover) coverPath = card.cover;
      }
    } catch {
      // Fall back to default assets/cover.png.
    }
  }

  const coverUrl = coverPath && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(coverPath)
    ? (coverPath.startsWith('/') ? coverPath.replace(/^\/api\//, '/motion-api/') : `${base}/play/${coverPath}`)
    : `${base}/play/assets/cover.png`;

  const coverRes = await fetchImpl(coverUrl, { cache: 'no-store' });
  if (!coverRes.ok) {
    throw new Error('The game has no cover yet; capture or generate one first.');
  }
  const cover = await decode(await coverRes.blob());

  const files: Array<{ name: string; data: Uint8Array | string }> = [];
  const checks: GamePackageCheck[] = [];

  for (const spec of CRAZYGAMES_COVER_SPECS) {
    const blob = await encodeUnderLimit(quality => rasterize(cover, spec.width, spec.height, 'image/jpeg', quality));
    files.push({ name: spec.fileName, data: new Uint8Array(await blob.arrayBuffer()) });
    checks.push({
      label: spec.id === 'landscape' ? 'Landscape cover (16:9)' : spec.id === 'portrait' ? 'Portrait cover (2:3)' : 'Square cover (1:1)',
      value: '{size} · {width} × {height} JPEG',
      vars: { size: formatBytes(blob.size), width: spec.width, height: spec.height },
      tone: blob.size <= CRAZYGAMES_COVER_MAX_BYTES ? 'ok' : 'fail',
    });
  }

  files.push({ name: 'listing-copy-en.txt', data: buildListingReadme(input.listingDraft) });

  if (cover.width < 1920 || cover.height < 1080) {
    checks.push({
      label: 'Source cover resolution',
      value: 'Scaled from {width} × {height}; check cropping and sharpness before uploading',
      vars: { width: cover.width, height: cover.height },
      tone: 'warn',
      notice: true,
    });
  }
  checks.push({
    label: 'Preview video',
    value: 'Upload muted 16:9 and 2:3 gameplay clips (15–20s, up to 1080p) in Developer Portal',
    tone: 'warn',
    notice: true,
  });

  const data = zipStore(files);
  return {
    fileName: `${input.slug}-crazygames-covers.zip`,
    bytes: data.length,
    checks,
    blob: new Blob([data], { type: 'application/zip' }),
  };
}
