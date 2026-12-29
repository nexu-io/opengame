import { execFileSync, fork, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrowserSession } from '../../src/auth/session.ts';
import { createPgAuthStore } from '../../src/auth/store.ts';
import { createDbHandle } from '../../src/db/client.ts';
import { runMigrations } from '../../src/db/migrate.ts';
import { stageGameMigrations } from './migrations.ts';
import { pilotFixture } from './pilot.mjs';

export async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

// A rootless Docker daemon cannot see host listeners, and another process may claim the probe port.
export async function startContainer(name, inner, options) {
  for (let attempt = 1; ; attempt++) {
    const probe = createServer();
    const port = new URL(await listen(probe)).port;
    await new Promise(resolve => probe.close(resolve));
    const result = spawnSync('docker', ['run', '--pull=never', '--rm', '-d', '--name', name, '-p',
      '127.0.0.1:' + port + ':' + inner, ...options], { encoding: 'utf8' });
    if (result.error) throw result.error;
    if (result.status === 0) return port;
    if (attempt >= 4 || !result.stderr.includes('address already in use')) throw new Error(result.stderr);
    execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
  }
}

export async function local(t, client = globalThis.fetch, agent, resume = true) {
  const dir = await mkdtemp(join(tmpdir(), 'game-task-'));
  const name = 'game-task-' + randomUUID();
  const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
  const children = new Set();
  const pilot = pilotFixture();
  const pilotUrl = await listen(pilot.server);
  let target;
  const proxy = createServer((req, res) => {
    const upstream = request(target + req.url, { method: req.method, headers: req.headers, agent }, response => {
      res.writeHead(response.statusCode, response.headers);
      res.flushHeaders();
      response.on('aborted', () => res.destroy()).pipe(res);
    });
    res.on('close', () => upstream.destroy());
    upstream.on('error', () => res.destroy());
    req.pipe(upstream);
  });
  const origin = await listen(proxy);
  let db;
  t.after(async () => {
    for (const child of children) child.kill('SIGKILL');
    for (const server of [proxy, pilot.server]) {
      server.closeAllConnections();
      server.close();
    }
    await db?.close();
    docker('rm', '-f', name);
    await rm(dir, { recursive: true, force: true });
  });
  const port = await startContainer(name, 5432, ['-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:16']);
  execFileSync('waitfor', ['--timeout', '2m', '--', 'docker', 'exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']);
  const connectionString = 'postgres://postgres@127.0.0.1:' + port + '/postgres';
  const migrationsFolder = resume ? await stageGameMigrations(dir) : undefined;
  await runMigrations({ connectionString, migrationsFolder });
  await runMigrations({ connectionString, migrationsFolder });
  db = createDbHandle({ connectionString });
  const store = createPgAuthStore(db.db);
  const workspaceId = randomUUID();
  const query = (sql, params) => db.pool.query(sql, params);
  async function member(first = false) {
    const userId = randomUUID();
    await query('INSERT INTO users(id,oidc_sub,display_name) VALUES($1,$2,$2)', [userId, userId]);
    if (first) await query('INSERT INTO workspaces(id,slug,name,owner_user_id) VALUES($1,$2,$2,$3)', [workspaceId, workspaceId, userId]);
    await query("INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'editor')", [workspaceId, userId]);
    const session = await createBrowserSession(store, { workspaceId, userId });
    return { userId, tokenHash: session.tokenHash, cookie: 'om_session=' + session.token, logout: () => store.revokeSessionById(session.sessionId) };
  }
  const owner = await member(true);
  async function replica(enabled = true) {
    const child = fork(new URL('./replica.mjs', import.meta.url), [port, join(dir, randomUUID()), String(enabled)], {
      env: { TMPDIR: dir, HOME: dir, PILOT_URLS: pilotUrl }, execArgv: [],
    });
    children.add(child);
    child.once('exit', () => children.delete(child));
    const address = await new Promise((resolve, reject) => {
      child.once('message', resolve);
      child.once('exit', code => reject(new Error('Replica exited ' + code)));
    });
    return {
      select() { target = 'http://127.0.0.1:' + address; },
      async stop(kill = false) {
        const done = once(child, 'exit');
        if (kill) child.kill('SIGKILL');
        else child.send('drain');
        await done;
      },
    };
  }
  const send = (path, body, headers = {}) => client(origin + '/cloud-api/super-agent/chats' + path, {
    method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), signal: AbortSignal.timeout(60000),
    headers: { origin: 'http://game.invalid', cookie: owner.cookie, 'Content-Type': 'application/json', ...headers },
  });
  return { replica, send, pilot, query, owner, member, origin, db, workspaceId, dir, port, pilotUrl,
    select(address) { target = 'http://127.0.0.1:' + address; } };
}
