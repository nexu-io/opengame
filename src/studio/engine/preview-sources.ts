import { createHash } from 'node:crypto';
import { CloudError } from '../../contracts/errors.ts';
import type { VirtualFileRecord, VirtualProjectReader } from '../virtual-project-store.ts';

// Keep the project inventory independent of the amount of text a single page consumes.
export const PREVIEW_PREFETCH_BYTES = 64 * 1024 * 1024;
export const MAX_PREVIEW_SOURCE_BYTES = 192 * 1024 * 1024;

export function previewSizeError(): CloudError {
  return new CloudError('ASSET_TOO_LARGE', 'This page exceeds the 192 MiB preview limit.', { status: 413 });
}

class MissingSource {
  readonly file: VirtualFileRecord;
  constructor(file: VirtualFileRecord) { this.file = file; }
}

// The compiler only needs the identity of a large data URL. Restore the original bytes
// after the last DOM pass. Content-based markers keep scene fingerprints deterministic.
const dataUrl = /data:(?:image|font)\/[\w.+-]+;base64,([a-z0-9+/]+=*)/gi;
const marker = /data:(?:image|font)\/[\w.+-]+;base64,omPreview([a-f0-9]{64})=/gi;

export async function withPreviewSources(
  project: VirtualProjectReader,
  load: (file: VirtualFileRecord) => Promise<string>,
  build: (reader: VirtualProjectReader) => Promise<string | null>,
): Promise<string | null> {
  const sources = new Map<string, string>();
  const pending = new Map<string, VirtualFileRecord>();
  const payloads = new Map<string, string>();
  let bytes = 0;
  let mediaBytes = 0;
  function remember(file: VirtualFileRecord, source: string) {
    bytes += Buffer.byteLength(source);
    if (bytes > MAX_PREVIEW_SOURCE_BYTES) throw previewSizeError();
    if (/\.(?:html?|css)$/i.test(file.path) && source.length >= 64 * 1024) {
      source = source.replace(dataUrl, (url: string, body: string) => {
        if (body.length < 64 * 1024) return url;
        // Keep ordinary embedded assets in the original scene fingerprint.
        mediaBytes += body.length;
        if (mediaBytes <= 8 * 1024 * 1024) return url;
        const digest = createHash('sha256').update(url).digest('hex');
        payloads.set(digest, url);
        return url.slice(0, url.length - body.length) + 'omPreview' + digest + '=';
      });
    }
    sources.set(file.path, source);
    return source;
  }

  const reader: VirtualProjectReader = {
    projectId: project.projectId, projectName: project.projectName, templateId: project.templateId,
    revision: project.revision,
    listFiles: () => project.listFiles(),
    exists: path => project.exists(path),
    getFile: path => project.getFile(path),
    getBlobMetadata: path => project.getBlobMetadata(path),
    readText(path) {
      const file = project.getFile(path);
      if (!file?.isText) return project.readText(path);
      const known = sources.get(file.path);
      if (known !== undefined) return known;
      const text = project.readText(path);
      if (text === null) {
        // Discover sibling script references in one pass. This provisional document
        // is discarded before it can be served or put into the document cache.
        if (!/\.[cm]?js$/i.test(file.path)) throw new MissingSource(file);
        pending.set(file.path, file);
        return null;
      }
      return remember(file, text);
    },
  };

  // Hydrate only from this authorized revision. Bound both bytes and concurrent reads.
  for (;;) {
    try {
      const html = await build(reader);
      if (pending.size) {
        const files = [...pending.values()];
        if (files.reduce((size, file) => size + file.sizeBytes, bytes) > MAX_PREVIEW_SOURCE_BYTES) throw previewSizeError();
        for (let i = 0; i < files.length; i += 8) {
          await Promise.all(files.slice(i, i + 8).map(async file => remember(file, await load(file))));
        }
        pending.clear();
        continue;
      }
      if (!html || !payloads.size) return html;
      let size = Buffer.byteLength(html);
      return html.replace(marker, (match: string, key: string) => {
        const url = payloads.get(key);
        if (!url) return match;
        size += url.length - match.length;
        if (size > MAX_PREVIEW_SOURCE_BYTES) throw previewSizeError();
        return url;
      });
    } catch (error) {
      if (!(error instanceof MissingSource)) throw error;
      if (bytes + error.file.sizeBytes > MAX_PREVIEW_SOURCE_BYTES) throw previewSizeError();
      remember(error.file, await load(error.file));
    }
  }
}
