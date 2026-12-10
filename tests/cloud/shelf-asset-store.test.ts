import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ShelfError } from '@powerformer-internal/shelf-sdk';
import { readRecordedShelfFile, type ShelfClient } from '../../gateway/cloud/shelf/client.ts';
import { isCloudError } from '../../src/contracts/errors.ts';
import type { Database } from '../../src/db/client.ts';
import { ShelfLibraryFileStore } from '../../src/services/shelf-asset-store.ts';

type ReadInput = { projectId: string; path: string; revision?: string; range?: string };

/**
 * A Shelf stand-in with one file at the latest revision `head`. Revisions in `pruned` are gone, as after Shelf's
 * revision GC; any other revision reads the same bytes.
 */
function fakeShelf(options: { body: Uint8Array; etag: string; head?: string; pruned?: string[]; headFailure?: ShelfError }) {
  const head = options.head ?? 'r-200';
  const reads: ReadInput[] = [];
  const client = {
    async read(input: ReadInput) {
      reads.push(input);
      if (input.revision && options.pruned?.includes(input.revision)) throw new ShelfError('not_found', 'revision not found', { status: 404 });
      if (!input.revision && options.headFailure) throw options.headFailure;
      const match = /^bytes=(\d+)-(\d+)$/.exec(input.range ?? '');
      const body = match ? options.body.subarray(Number(match[1]), Number(match[2]) + 1) : options.body;
      return { status: 'ok', body, revision: input.revision ?? head, etag: options.etag };
    },
  } as unknown as ShelfClient;
  return { client, reads };
}

const bytes = new TextEncoder().encode('red triangle');
const recorded = { projectId: 'p-attachments', path: 'uploads/red_triangle.png', revision: 'r-12', etag: '"sha256:aa"' };

describe('reading a file at the revision it was recorded at (OPEND-6655)', () => {
  it('reads the recorded revision while Shelf still has it', async () => {
    const shelf = fakeShelf({ body: bytes, etag: recorded.etag });
    const result = await readRecordedShelfFile(shelf.client, recorded);
    assert.equal(result.status === 'ok' && result.revision, 'r-12');
    assert.deepEqual(shelf.reads.map(read => read.revision), ['r-12']);
  });

  it('reads the latest revision when the recorded one was pruned and the file is unchanged', async () => {
    const shelf = fakeShelf({ body: bytes, etag: recorded.etag, pruned: ['r-12'] });
    const result = await readRecordedShelfFile(shelf.client, recorded, 'bytes=0-2');
    assert.equal(result.status, 'ok');
    assert.equal(result.status === 'ok' && result.revision, 'r-200');
    assert.deepEqual(result.status === 'ok' && [...result.body], [...bytes.subarray(0, 3)]);
    assert.deepEqual(shelf.reads.map(read => [read.revision, read.range]), [['r-12', 'bytes=0-2'], [undefined, 'bytes=0-2']]);
  });

  it('keeps the not-found error when the file changed since, or when no etag was recorded', async () => {
    const changed = fakeShelf({ body: bytes, etag: '"sha256:bb"', pruned: ['r-12'] });
    await assert.rejects(readRecordedShelfFile(changed.client, recorded), (error: unknown) => error instanceof ShelfError && error.code === 'not_found');
    const unknown = fakeShelf({ body: bytes, etag: recorded.etag, pruned: ['r-12'] });
    await assert.rejects(readRecordedShelfFile(unknown.client, { ...recorded, etag: undefined }), (error: unknown) => error instanceof ShelfError && error.code === 'not_found');
    assert.equal(unknown.reads.length, 1, 'without an etag the latest revision is not read at all');
  });

  it('keeps not-found for a file deleted since, and reports Shelf being unavailable as it is', async () => {
    const deleted = fakeShelf({ body: bytes, etag: recorded.etag, pruned: ['r-12'], headFailure: new ShelfError('not_found', 'No such file', { status: 404 }) });
    await assert.rejects(readRecordedShelfFile(deleted.client, recorded), (error: unknown) => error instanceof ShelfError && error.message === 'revision not found');
    const down = fakeShelf({ body: bytes, etag: recorded.etag, pruned: ['r-12'], headFailure: new ShelfError('unavailable', 'Shelf is down', { status: 503 }) });
    await assert.rejects(readRecordedShelfFile(down.client, recorded), (error: unknown) => error instanceof ShelfError && error.code === 'unavailable');
  });
});

describe('library file reads after Shelf pruned the recorded revision (OPEND-6655)', () => {
  const store = (client: ShelfClient) => new ShelfLibraryFileStore({ db: {} as Database, client: () => client });
  const collect = async (pieces: AsyncIterable<Uint8Array>) => {
    const parts: Uint8Array[] = [];
    for await (const piece of pieces) parts.push(piece);
    return Buffer.concat(parts);
  };

  it('serves the unchanged file and reads every later piece at the revision the first one fell back to', async () => {
    const body = new Uint8Array(9 * 1024 * 1024).map((_, index) => index % 251);
    const shelf = fakeShelf({ body, etag: recorded.etag, pruned: ['r-12'] });
    const read = await collect(store(shelf.client).read({ ...recorded, size: body.byteLength }));
    assert.ok(read.equals(body), 'the whole file is served');
    assert.deepEqual(shelf.reads.map(entry => entry.revision), ['r-12', undefined, 'r-200'], 'the second piece is pinned to the revision read');
  });

  it('still answers 404 file_gone when the file at the latest revision is a different one', async () => {
    const shelf = fakeShelf({ body: bytes, etag: '"sha256:bb"', pruned: ['r-12'] });
    await assert.rejects(collect(store(shelf.client).read({ ...recorded, size: bytes.byteLength })), (error: unknown) =>
      isCloudError(error) && error.status === 404 && error.code === 'ASSET_VERSION_UNAVAILABLE');
  });
});
