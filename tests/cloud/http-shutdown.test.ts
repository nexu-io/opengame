import assert from 'node:assert/strict';
import http from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import { registerHttpShutdown } from '../../src/entrypoints/api.ts';
import { ShutdownCoordinator, closeHttpServerWithDrain, retireDrainingSockets } from '../../src/infra/shutdown.ts';

describe('HTTP and Cloud Bridge shutdown order (OPEND-6399)', () => {
  it('lets a conversation request in flight at SIGTERM complete before the bridge refuses requests', async () => {
    const order: string[] = [];
    let bridgeClosed = false;
    let release!: () => void;
    const released = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const requestStarted = new Promise<void>(resolve => { started = resolve; });
    // Stands in for a conversation request: it answers 503 like the bridge once the bridge is closed.
    const server = http.createServer(async (_req, res) => {
      started();
      await released;
      res.writeHead(bridgeClosed ? 503 : 200).end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const response = new Promise<number>((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path: '/motion-api/super-agent/chats' }, res => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }).on('error', reject);
      });
      await requestStarted;

      const coordinator = new ShutdownCoordinator({ timeoutMs: 2_000 });
      registerHttpShutdown(
        coordinator,
        async () => {
          await closeHttpServerWithDrain(server, { activeDrainTimeoutMs: 200 });
          order.push('http-server');
        },
        async () => ({
          drain: () => { order.push('drain'); },
          close: async () => { bridgeClosed = true; order.push('cloud-bridge'); },
        }),
      );
      const shutdown = coordinator.shutdown('SIGTERM');
      setTimeout(release, 20);

      assert.equal(await response, 200);
      assert.equal(await shutdown, true);
      assert.deepEqual(order, ['drain', 'http-server', 'cloud-bridge']);
    } finally {
      server.closeAllConnections?.();
      server.close();
    }
  });

  it('retires a draining keep-alive socket only after all pipelined responses flush', { timeout: 5000 }, async t => {
    const server = http.createServer();
    const coordinator = new ShutdownCoordinator();
    retireDrainingSockets(server, coordinator);
    const replies: http.ServerResponse[] = [];
    const queued = new Promise<void>(resolve => {
      server.on('request', (_req, res) => {
        replies.push(res);
        if (replies.length === 2) resolve();
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const socket = connect((server.address() as AddressInfo).port, '127.0.0.1');
    t.after(() => {
      socket.destroy();
      server.closeAllConnections();
      server.close();
    });
    let data = '';
    const eof = new Promise<void>((resolve, reject) => {
      socket.setEncoding('utf8').on('data', chunk => { data += chunk; });
      socket.once('end', resolve).once('error', reject);
    });
    socket.write('GET / HTTP/1.1\r\nHost: localhost\r\n\r\n'.repeat(2));
    await queued;
    replies[0].writeHead(200, { 'Content-Length': 5 }).flushHeaders();
    await coordinator.shutdown('SIGTERM');
    await new Promise<void>(resolve => replies[0].end('first', resolve));
    const body = 'second'.repeat(65536);
    replies[1].writeHead(200, { 'Content-Length': body.length }).end(body);
    await eof;
    assert.equal(data.match(/HTTP\/1.1 200 OK/g)?.length, 2);
    assert.ok(data.includes('\r\n\r\nfirstHTTP/1.1'));
    assert.equal(data.match(/Connection: close/gi)?.length, 1);
    assert.ok(data.endsWith('\r\n\r\n' + body));
  });

  it('registers only the HTTP server without the Cloud Bridge', async () => {
    const order: string[] = [];
    const coordinator = new ShutdownCoordinator({ timeoutMs: 1_000 });
    registerHttpShutdown(coordinator, async () => { order.push('http-server'); });
    assert.equal(await coordinator.shutdown('SIGTERM'), true);
    assert.deepEqual(order, ['http-server']);
  });
});
