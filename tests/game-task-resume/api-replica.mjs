import { randomUUID } from 'node:crypto';
import product from '../../packages/game/product.json' with { type: 'json' };
import { Context } from 'hono';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import { startApiServer } from '../../src/entrypoints/api.ts';
import { parseConfig } from '../../src/infra/config.ts';

const [port, dir, redis, pilot, resume] = process.argv.slice(2);
const config = parseConfig({
  APP_DATA_DIR: dir, NODE_ENV: 'test', MODEL_GATEWAY_MODE: 'mock', APP_PUBLIC_ORIGIN: 'http://game.invalid',
  SESSION_SECRET: randomUUID(), AUTH_MODE: 'dev', BIND_HOST: '127.0.0.1',
  ...(resume === 'false' ? {} : { APP_GAME_TASK_RESUME_ENABLED: true, }),
  DATABASE_URL: 'postgres://postgres@127.0.0.1:' + port + '/postgres', REDIS_URL: 'redis://127.0.0.1:' + redis,
  [product.aliases.sourceProduct.toUpperCase() + '_INTERNAL_API_TOKEN']: randomUUID(), AMR_API_INTERNAL_URL: pilot, OPENDESIGN_API_URL: pilot,
});
const log = (request, event, more = {}) => process.send({ request, event, ...more });
const descriptor = Object.getOwnPropertyDescriptor(Context.prototype, 'res');
Object.defineProperty(Context.prototype, 'res', { ...descriptor, set(value) {
  descriptor.set.call(this, value);
  if (value !== RESPONSE_ALREADY_SENT) return;
  const response = this.env.outgoing;
  log(response.trace, 'RESPONSE_ALREADY_SENT', { sent: response.headersSent });
  const header = this.header;
  this.header = (key, ...args) => {
    if (key === 'Connection') log(response.trace, 'Connection', { sent: response.headersSent });
    return header(key, ...args);
  };
} });
const { server } = await startApiServer({ config: { ...config, PORT: 0 }, installSignals: true });
let socketId = 0;
server.on('connection', socket => {
  const sid = ++socketId;
  socket.sid = sid;
  socket.once('close', () => log('socket', 'close', { sid }));
});
server.prependListener('request', (req, res) => {
  const id = req.headers['x-synthetic-id'];
  res.trace = id;
  log(id, 'request', { sid: req.socket.sid, cursor: req.headers['last-event-id'] });
  const write = res.writeHead;
  res.writeHead = function (status, ...args) {
    log(id, 'writeHead', { status, sent: this.headersSent });
    return write.call(this, status, ...args);
  };
  res.once('finish', () => log(id, 'finish', { sid: req.socket.sid, keepAlive: res.shouldKeepAlive }));
});
process.on('SIGTERM', () => log('process', 'SIGTERM'));
process.send({ port: server.address().port });
