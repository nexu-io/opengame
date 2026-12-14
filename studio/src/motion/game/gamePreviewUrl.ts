import repositoryMedia from '../../../../repository-media.json';

const previewDirectory = 'library/game-previews/';
const hostedPreviews = new Map(repositoryMedia.files.filter(file => file.path.startsWith(previewDirectory)).map(file => [file.path, file.url]));
const draftPreviews = new Set(
  import.meta.env.DEV ? Object.keys(import.meta.glob('../../../../library/game-previews/*.mp4')) : [],
);

export function resolveGamePreviewUrl(id: string, options?: { allowDevDrafts?: boolean }): string | undefined {
  const filename = `${id}.mp4`;
  const path = previewDirectory + filename;
  const allowDevDrafts = options?.allowDevDrafts ?? import.meta.env.DEV;
  return hostedPreviews.get(path) ?? (allowDevDrafts && draftPreviews.has(`../../../../${path}`) ? `/game-preview-drafts/${filename}` : undefined);
}

export function gamePreviewUrl(id: string) {
  return resolveGamePreviewUrl(id);
}
