import { constants, createWriteStream } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { isAssetFileWithinLimit } from './asset-limits.ts';

const SYMLINK_MESSAGE = 'ASSET_SOURCE_SYMLINK: symlinked asset sources are not allowed';

/**
 * Copy a local asset source from one open handle.
 *
 * POSIX opens with O_NOFOLLOW so a link swapped in after any earlier check cannot
 * be followed. Windows has no O_NOFOLLOW, so the source path is checked with
 * lstat before opening; that covers the link types the platform exposes.
 */
export async function copyAssetSource(sourcePath: string, destination: string, tooLargeMessage: string): Promise<void> {
  const noFollow = constants.O_NOFOLLOW ?? 0;
  if (!noFollow) {
    const link = await lstat(sourcePath);
    if (link.isSymbolicLink()) throw new Error(SYMLINK_MESSAGE);
  }
  const source = await open(sourcePath, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ELOOP') throw new Error(SYMLINK_MESSAGE);
    throw error;
  });
  try {
    const info = await source.stat();
    if (!isAssetFileWithinLimit(info)) throw new Error(tooLargeMessage);
    await pipeline(source.createReadStream({ autoClose: false }), createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
  } finally {
    await source.close();
  }
}