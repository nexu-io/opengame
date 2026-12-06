import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AssetAgentRpc } from '../gateway/asset-chat.ts';
import { superAgentError } from '../tracking/tool-fields.ts';

test('AssetAgentRpc reports malformed app-server output once and rejects pending requests with it', async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'openmotion-rpc-protocol-'));
  try {
    const errors: Error[] = [];
    const { promise: closed, resolve: reportClosed } = Promise.withResolvers<void>();
    const rpc = new AssetAgentRpc(
      process.execPath,
      tempDir,
      () => {},
      error => {
        errors.push(error);
        if (errors.length === 1) setTimeout(reportClosed, 300);
      },
      ['-e', "process.stdout.write('not json\\n'); setTimeout(() => {}, 5000);"],
    );
    const pendingError = rpc.request('thread/start', {}).then(
      () => { throw new Error('pending request must reject'); },
      error => error as Error,
    );
    await closed;
    assert.equal(errors.length, 1, 'malformed output must notify close exactly once');
    assert.match(errors[0].message, /Invalid Agent protocol response/);
    assert.equal(superAgentError(errors[0]), 'PROTOCOL_ERROR');
    assert.equal(await pendingError, errors[0]);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
