import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { renderStandaloneBridgeScript } from '../gateway/agent-bridge-script.ts';

/** Load the generated bridge's CodexAppRpc so close behavior is tested against the shipped source. */
function loadCodexAppRpc() {
  const source = renderStandaloneBridgeScript({ defaultServerUrl: 'https://cloud.example.com', version: '1.0.0' });
  const start = source.indexOf('class CodexAppRpc {');
  const end = source.indexOf('async function consumeSse', start);
  assert.ok(start >= 0 && end > start, 'standalone bridge must define CodexAppRpc');
  const factory = new Function('spawn', 'adoptAgentProcess', `${source.slice(start, end)}\nreturn CodexAppRpc;`);
  return factory(spawn, (child: unknown) => child) as new (
    bin: string,
    cwd: string,
    onMessage: (message: unknown) => void,
    onClose: (error: Error) => void,
    args?: string[],
  ) => {
    close(): void;
    send(value: unknown): void;
    request(method: string, params: unknown): Promise<unknown>;
  };
}

test('standalone bridge CodexAppRpc rejects requests and ignores sends after close', async () => {
  const CodexAppRpc = loadCodexAppRpc();
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'openmotion-bridge-rpc-close-'));
  try {
    const errors: Error[] = [];
    const { promise: closed, resolve: reportClosed } = Promise.withResolvers<void>();
    const rpc = new CodexAppRpc(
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
      await assert.rejects(rpc.request('thread/start', {}), /Agent connection closed|Agent process (exited|terminated)/);
      assert.ok(Date.now() - started < 1500, 'requests after close must reject immediately instead of timing out');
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
