import { Readable } from 'node:stream';
import type { StoragePort } from '../contracts/storage.ts';
import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';

export async function archiveDigest(bytes: Buffer, signal?: AbortSignal) {
  const hash = createHash('sha256');
  for (let offset = 0; offset < bytes.length; offset += 2_000_000) {
    if (offset) await setImmediate();
    signal?.throwIfAborted();
    hash.update(bytes.subarray(offset, offset + 2_000_000));
  }
  return hash.digest('hex');
}

export async function uploadArchiveBlob(storage: StoragePort, key: string, bytes: Buffer, type: string) {
  if (!storage.putBlobIfAbsentStream || bytes.length < 2_000_000) {
    return storage.putBlobIfAbsent(key, bytes, type);
  }
  function* chunks() {
    for (let offset = 0; offset < bytes.length; offset += 256 * 1024) {
      yield bytes.subarray(offset, offset + 256 * 1024);
    }
  }
  return storage.putBlobIfAbsentStream(key, () => Readable.from(chunks(), { objectMode: false }), bytes.length, type);
}
