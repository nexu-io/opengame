import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AssetAgentRpc } from '../gateway/asset-chat.ts';

test('AssetAgentRpc rejects requests and ignores sends after close without crashing the process', async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'openmotion-rpc-close-write-'));
  try {
    const errors: Error[] = [];
    const { promise: closed, resolve: reportClosed } = Promise.withResolvers<void>();
    const rpc = new AssetAgentRpc(
      process.execPath,
      tempDir,
      () => {},
      error => {
        errors.push(error);
        reportClosed();
      },
      ['-e', 'process.stdin.resume(); setTimeout(() => {}, 5000);'],
    );
    const crashes: Error[] = [];
    const capture = (error: Error) => { crashes.push(error); };
    process.on('uncaughtException', capture);
    try {
      rpc.close();
      rpc.send({ method: 'after/close' });
      await closed;
      const started = Date.now();
      await assert.rejects(rpc.request('thread/start', {}), /Agent connection closed/);
      assert.ok(Date.now() - started < 1500, 'requests after close must reject immediately');
      await new Promise(resolve => setTimeout(resolve, 100));
    } finally {
      process.off('uncaughtException', capture);
    }
    assert.deepEqual(crashes, [], 'a send after close must not surface an uncaught stdin error');
    assert.equal(errors.length, 1);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
