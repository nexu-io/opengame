import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { Pool } from 'pg';
import { createApp } from '../src/app.js';
import { createOpenGameIdentityResolver } from '../src/auth/opengame-resolver.js';
import { migrate } from '../src/db/migrate.js';
import { createPgDatabase } from '../src/db/types.js';
import { runLegacyDesignMigration } from '../src/scripts/migrate-legacy-design-projects.js';
import { ShelfClient } from '../src/shelf/client.js';

interface StoredShelfProject {
  projectId: string;
  revision: number;
  revisions: Map<number, Map<string, { data: Buffer; contentType: string; sha256: string }>>;
}

function startMockShelfServer(): Promise<{ url: string; close(): Promise<void> }> {
  const projects = new Map<string, StoredShelfProject>();
  const idempotency = new Map<string, { projectId: string; revision: string }>();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const bodyText = Buffer.concat(chunks).toString('utf8');
    const body = bodyText ? JSON.parse(bodyText) : {};
    const idemKey = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : '';

    const json = (status: number, data: object) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };

    if (req.method === 'POST' && url.pathname === '/v1/projects') {
      if (idemKey && idempotency.has(`create:${idemKey}`)) {
        return json(200, idempotency.get(`create:${idemKey}`)!);
      }
      const projectId = `shelf_${randomUUID().slice(0, 12)}`;
      const files = new Map<string, { data: Buffer; contentType: string; sha256: string }>();
      for (const f of (body.files ?? []) as Array<{ path: string; dataBase64?: string; contentType?: string }>) {
        const buf = Buffer.from(f.dataBase64 ?? '', 'base64');
        files.set(f.path, {
          data: buf,
          contentType: f.contentType ?? 'application/octet-stream',
          sha256: createHash('sha256').update(buf).digest('hex'),
        });
      }
      const stored: StoredShelfProject = { projectId, revision: 1, revisions: new Map([[1, files]]) };
      projects.set(projectId, stored);
      const result = { projectId, revision: '1' };
      if (idemKey) idempotency.set(`create:${idemKey}`, result);
      return json(201, result);
    }

    const commitMatch = /^\/v1\/projects\/([^/]+)\/commits$/.exec(url.pathname);
    if (req.method === 'POST' && commitMatch) {
      const projectId = decodeURIComponent(commitMatch[1]!);
      if (idemKey && idempotency.has(`commit:${projectId}:${idemKey}`)) {
        return json(200, idempotency.get(`commit:${projectId}:${idemKey}`)!);
      }
      const proj = projects.get(projectId);
      if (!proj) return json(404, { code: 'not_found', message: 'Not found' });
      if (String(proj.revision) !== String(body.baseRevision)) {
        return json(409, { code: 'revision_conflict', headRevision: String(proj.revision) });
      }
      const nextFiles = new Map(proj.revisions.get(proj.revision));
      for (const del of (body.deletes ?? []) as string[]) nextFiles.delete(del);
      for (const put of (body.puts ?? []) as Array<{ path: string; dataBase64?: string; contentType?: string }>) {
        const buf = Buffer.from(put.dataBase64 ?? '', 'base64');
        nextFiles.set(put.path, {
          data: buf,
          contentType: put.contentType ?? 'application/octet-stream',
          sha256: createHash('sha256').update(buf).digest('hex'),
        });
      }
      proj.revision += 1;
      proj.revisions.set(proj.revision, nextFiles);
      const result = { projectId, revision: String(proj.revision) };
      if (idemKey) idempotency.set(`commit:${projectId}:${idemKey}`, result);
      return json(200, result);
    }

    const filesMatch = /^\/v1\/projects\/([^/]+)\/files$/.exec(url.pathname);
    if (req.method === 'GET' && filesMatch) {
      const projectId = decodeURIComponent(filesMatch[1]!);
      const proj = projects.get(projectId);
      if (!proj) return json(404, { code: 'not_found', message: 'Not found' });
      const rev = url.searchParams.get('revision') ? Number(url.searchParams.get('revision')) : proj.revision;
      const map = proj.revisions.get(rev);
      if (!map) return json(404, { code: 'not_found', message: 'Revision not found' });
      return json(200, {
        revision: String(rev),
        files: [...map.entries()].map(([p, meta]) => ({
          path: p,
          blobSha256: meta.sha256,
          sizeBytes: meta.data.byteLength,
          contentType: meta.contentType,
        })),
      });
    }

    const fileMatch = /^\/v1\/projects\/([^/]+)\/file$/.exec(url.pathname);
    if (req.method === 'GET' && fileMatch) {
      const projectId = decodeURIComponent(fileMatch[1]!);
      const proj = projects.get(projectId);
      if (!proj) return json(404, { code: 'not_found', message: 'Not found' });
      const rev = url.searchParams.get('revision') ? Number(url.searchParams.get('revision')) : proj.revision;
      const filePath = url.searchParams.get('path') ?? '';
      const entry = proj.revisions.get(rev)?.get(filePath);
      if (!entry) return json(404, { code: 'not_found', message: 'File not found' });
      res.writeHead(200, {
        'Content-Type': entry.contentType,
        'Content-Length': String(entry.data.byteLength),
        ETag: `"sha256:${entry.sha256}"`,
        'X-Shelf-Revision': String(rev),
      });
      res.end(entry.data);
      return;
    }

    return json(404, { code: 'not_found' });
  });

  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise(done => server.close(() => done())),
      });
    });
  });
}

function startMockOpenGameSessionServer(expectedToken: string): Promise<{
  url: string;
  calls: { resolve: number; select: number };
  setActiveWorkspace(id: string): void;
  close(): Promise<void>;
}> {
  let activeWorkspaceId = 'ws_canonical_personal';
  const calls = { resolve: 0, select: 0 };

  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    const send = (status: number, data: object) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };

    if (req.headers['x-internal-service-token'] !== expectedToken) {
      return send(401, { code: 'UNAUTHORIZED', error: 'Invalid token' });
    }

    if (req.url === '/api/internal/session/resolve') {
      calls.resolve += 1;
      if (body.sessionId) {
        return send(200, { active: body.sessionId === 'sess_live_1' });
      }
      if (!body.cookie || !String(body.cookie).includes('om_session=valid_session_token')) {
        return send(200, { authenticated: false });
      }
      return send(200, {
        authenticated: true,
        mode: 'oidc',
        sessionId: 'sess_live_1',
        credentialRevision: 'rev_1',
        user: {
          authUserId: 'sub_user_1',
          appUserId: 'app_user_1',
          displayName: 'Alice',
          email: 'alice@example.com',
          avatarUrl: null,
        },
        activeWorkspaceId,
        workspaces: [
          {
            workspaceId: 'ws_canonical_personal',
            workspaceName: 'Personal',
            workspaceType: 'personal',
            workspaceMemberId: 'mem_personal_1',
            role: 'owner',
            lifecycleState: 'active',
            effectiveWriteAccess: 'writable',
            isDefault: true,
            planTier: 'pro',
          },
          {
            workspaceId: 'ws_canonical_team',
            workspaceName: 'Team Alpha',
            workspaceType: 'team',
            workspaceMemberId: 'mem_team_1',
            role: 'member',
            lifecycleState: 'active',
            effectiveWriteAccess: 'writable',
            isDefault: false,
            planTier: 'team',
          },
        ],
        canSwitchWorkspace: true,
        amrConsoleUrl: 'https://open-design.ai/cloud',
      });
    }

    if (req.url === '/api/internal/session/workspace') {
      calls.select += 1;
      if (body.workspaceId !== 'ws_canonical_personal' && body.workspaceId !== 'ws_canonical_team') {
        return send(403, { code: 'WORKSPACE_FORBIDDEN' });
      }
      activeWorkspaceId = body.workspaceId;
      return send(200, { ok: true, activeWorkspaceId });
    }

    return send(404, { code: 'NOT_FOUND' });
  });

  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        calls,
        setActiveWorkspace(id: string) {
          activeWorkspaceId = id;
        },
        close: () => new Promise(done => server.close(() => done())),
      });
    });
  });
}

function listenServer(server: Server): Promise<{ url: string; port: number; close(): Promise<void> }> {
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        port: addr.port,
        close: () => new Promise(done => server.close(() => done())),
      });
    });
  });
}

test('Contract 1: session resolve, guest catalog, CSRF origin protection, workspace writeback, and preview isolation', async () => {
  const sessionToken = 'session_resolve_token_0123456789abcdef';
  const superAgentToken = 'superagent_service_token_fedcba9876543210';
  const opengameMock = await startMockOpenGameSessionServer(sessionToken);
  const shelfMock = await startMockShelfServer();
  const appOrigin = 'https://apps.open-design.ai';
  const previewOrigin = 'https://preview.open-design.app';

  const identityResolver = createOpenGameIdentityResolver({
    baseUrl: opengameMock.url,
    serviceToken: sessionToken,
    appPublicOrigin: appOrigin,
  });

  const dummyDb = {
    query: async () => ({ rows: [], rowCount: 0 }),
    withTransaction: async <T>(fn: (tx: { query: () => Promise<{ rows: []; rowCount: 0 }> }) => Promise<T>) =>
      fn({ query: async () => ({ rows: [], rowCount: 0 }) }),
  };

  const app = createApp(
    previewOrigin,
    { postgres: async () => {}, redis: async () => {}, storage: async () => {} },
    {
      db: dummyDb as never,
      shelf: new ShelfClient({ baseUrl: shelfMock.url }),
      identityResolver,
      superAgentServiceToken: superAgentToken,
      appPublicOrigin: appOrigin,
      bindAuthorize: async () => async () => {
        throw new Error('unused');
      },
    },
  );
  const running = await listenServer(app);

  try {
    // 1. Guest can load templates catalog without authentication.
    const tplRes = await fetch(`${running.url}/api/design/templates`);
    assert.equal(tplRes.status, 200);
    const tpls = (await tplRes.json()) as unknown[];
    assert.ok(Array.isArray(tpls) && tpls.length >= 2);

    // 2. Unauthenticated /api/design/session returns { authenticated: false }.
    const guestSessionRes = await fetch(`${running.url}/api/design/session`);
    assert.equal(guestSessionRes.status, 200);
    assert.deepEqual(await guestSessionRes.json(), { authenticated: false });

    // 3. Authenticated /api/design/session resolves canonical user + workspaces via Contract 1.
    const authSessionRes = await fetch(`${running.url}/api/design/session`, {
      headers: { Cookie: 'om_session=valid_session_token' },
    });
    assert.equal(authSessionRes.status, 200);
    const sessionBody = (await authSessionRes.json()) as {
      authenticated: boolean;
      activeWorkspaceId: string;
      workspaces: Array<{ workspaceId: string }>;
    };
    assert.equal(sessionBody.authenticated, true);
    assert.equal(sessionBody.activeWorkspaceId, 'ws_canonical_personal');
    assert.equal(sessionBody.workspaces.length, 2);

    // 4. Cross-origin POST /api/design/workspaces/select is blocked by CSRF check BEFORE hitting opengame-api.
    const selectCountBefore = opengameMock.calls.select;
    const csrfRes = await fetch(`${running.url}/api/design/workspaces/select`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: 'om_session=valid_session_token',
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ workspaceId: 'ws_canonical_team' }),
    });
    assert.equal(csrfRes.status, 403);
    assert.equal(opengameMock.calls.select, selectCountBefore);

    // 5. Same-origin POST /api/design/workspaces/select writes back to opengame-api.
    const okSelectRes = await fetch(`${running.url}/api/design/workspaces/select`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: 'om_session=valid_session_token',
        Origin: appOrigin,
      },
      body: JSON.stringify({ workspaceId: 'ws_canonical_team' }),
    });
    assert.equal(okSelectRes.status, 200);
    const selectJson = (await okSelectRes.json()) as { ok: boolean; activeWorkspaceId: string };
    assert.equal(selectJson.ok, true);
    assert.equal(selectJson.activeWorkspaceId, 'ws_canonical_team');
    assert.equal(opengameMock.calls.select, selectCountBefore + 1);

    // 5b. OPEND-7722: GET /api/design/workspace/members/console resolves invite/member AMR console URL cleanly.
    const consoleInviteOk = await fetch(`${running.url}/api/design/workspace/members/console`, {
      headers: {
        Cookie: 'om_session=valid_session_token',
        'x-od-workspace-id': 'ws_canonical_personal',
        'x-od-workspace-member-id': 'mem_personal_1',
        'x-od-console-intent': 'invite',
      },
    });
    assert.equal(consoleInviteOk.status, 200);
    assert.deepEqual(await consoleInviteOk.json(), {
      url: 'https://open-design.ai/cloud/team?workspaceId=ws_canonical_personal&invite=auto',
    });

    // Non-admin team member and mismatched member IDs are rejected with 403.
    const consoleMemberDenied = await fetch(`${running.url}/api/design/workspace/members/console`, {
      headers: {
        Cookie: 'om_session=valid_session_token',
        'x-od-workspace-id': 'ws_canonical_team',
        'x-od-workspace-member-id': 'mem_team_1',
        'x-od-console-intent': 'invite',
      },
    });
    assert.equal(consoleMemberDenied.status, 403);

    const consoleWrongMember = await fetch(`${running.url}/api/design/workspace/members/console`, {
      headers: {
        Cookie: 'om_session=valid_session_token',
        'x-od-workspace-id': 'ws_canonical_personal',
        'x-od-workspace-member-id': 'mem_wrong_1',
        'x-od-console-intent': 'invite',
      },
    });
    assert.equal(consoleWrongMember.status, 403);

    // 6. Preview host isolation returns 403 PREVIEW_ORIGIN_ISOLATED with zero Set-Cookie on non-allowlisted paths.
    const isolated = await new Promise<{ status: number; setCookie: string | string[] | undefined; body: string }>((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port: running.port,
          path: '/api/design/session',
          method: 'GET',
          headers: { Host: 'preview.open-design.app' },
        },
        res => {
          const chunks: Buffer[] = [];
          res.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
          res.on('end', () => resolve({
            status: res.statusCode ?? 0,
            setCookie: res.headers['set-cookie'],
            body: Buffer.concat(chunks).toString('utf8'),
          }));
        },
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(isolated.status, 403);
    assert.equal(isolated.setCookie, undefined);
    assert.deepEqual(JSON.parse(isolated.body), {
      error: 'PREVIEW_ORIGIN_ISOLATED',
    });

    // 7. Contract 2 endpoint rejects missing or wrong token (and never accepts Contract 1 token).
    const wrongTokRes = await fetch(`${running.url}/api/internal/design/projects/list`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-service-token': sessionToken,
      },
      body: JSON.stringify({ actor: { workspaceId: 'ws_1', userId: 'u_1' } }),
    });
    assert.equal(wrongTokRes.status, 401);
  } finally {
    await Promise.all([running.close(), opengameMock.close(), shelfMock.close()]);
  }
});

test('Contract 2: projects/comments/sync preserves pending_review and concurrently inserted comments', async () => {
  const superAgentToken = 'sa_comments_sync_token';
  const projectId = randomUUID();
  const actor = {
    workspaceId: 'ws_sync',
    userId: 'usr_sync',
    appUserId: 'app_sync',
    workspaceMemberId: 'mem_sync',
    workspaceType: 'team' as const,
    effectiveWriteAccess: 'writable' as const,
    displayName: 'Sync Tester',
  };

  type CommentRow = {
    comment_id: string;
    file_path: string;
    anchor: Record<string, unknown>;
    body: string;
    status: string;
  };

  const rows = new Map<string, CommentRow>([
    [
      'c_pending_keep',
      {
        comment_id: 'c_pending_keep',
        file_path: 'index.html',
        // PostgreSQL jsonb returns keys in length-then-byte order rather than insertion order.
        anchor: { x: 12, selector: '#hero', __superagent: { page: 1, author: 'user' } },
        body: 'Keep pending',
        status: 'pending_review',
      },
    ],
    ['c_pending_edit', { comment_id: 'c_pending_edit', file_path: 'index.html', anchor: { __superagent: { author: 'user' } }, body: 'Old body', status: 'pending_review' }],
    ['c_pending_resolve', { comment_id: 'c_pending_resolve', file_path: 'index.html', anchor: { __superagent: { author: 'user' } }, body: 'Resolve me', status: 'pending_review' }],
    ['c_deleted', { comment_id: 'c_deleted', file_path: 'index.html', anchor: { __superagent: { author: 'user' } }, body: 'Remove me', status: 'open' }],
    ['c_concurrent_new', { comment_id: 'c_concurrent_new', file_path: 'index.html', anchor: { __superagent: { author: 'user' } }, body: 'Teammate new comment', status: 'open' }],
  ]);
  const updatedIds: string[] = [];

  const mockTx = {
    async query(sql: string, params: unknown[] = []) {
      const normalized = sql.trim();
      if (normalized.startsWith('SELECT * FROM design_projects')) {
        return {
          rows: [{
            project_id: projectId,
            workspace_id: actor.workspaceId,
            owner_app_user_id: actor.appUserId,
            owner_member_id: actor.workspaceMemberId,
            project_mode: 'editable',
            head_revision: '5',
          }],
          rowCount: 1,
        };
      }
      if (normalized.startsWith('SELECT comment_id')) {
        return { rows: [...rows.values()], rowCount: rows.size };
      }
      if (normalized.startsWith('DELETE FROM design_project_comments')) {
        for (const id of (params[1] as string[])) rows.delete(id);
        return { rows: [], rowCount: 1 };
      }
      if (normalized.startsWith('INSERT INTO design_project_comments')) {
        const id = String(params[0]);
        updatedIds.push(id);
        rows.set(id, {
          comment_id: id,
          file_path: String(params[5]),
          anchor: JSON.parse(String(params[6])),
          body: String(params[7]),
          status: String(params[8]),
        });
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };

  const mockDb = {
    query: mockTx.query,
    withTransaction: async <T>(fn: (tx: typeof mockTx) => Promise<T>) => fn(mockTx),
  };

  const app = createApp(
    'https://preview.open-design.app',
    { postgres: async () => {}, redis: async () => {}, storage: async () => {} },
    {
      db: mockDb as never,
      shelf: new ShelfClient({ baseUrl: 'http://127.0.0.1:1' }),
      superAgentServiceToken: superAgentToken,
      appPublicOrigin: 'https://apps.open-design.ai',
      bindAuthorize: async () => async () => { throw new Error('unused'); },
    },
  );
  const running = await listenServer(app);
  try {
    const res = await fetch(`${running.url}/api/internal/design/projects/comments/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-service-token': superAgentToken,
      },
      body: JSON.stringify({
        actor,
        projectId,
        observedCommentIds: ['c_pending_keep', 'c_pending_edit', 'c_pending_resolve', 'c_deleted'],
        comments: [
          {
            id: 'c_pending_keep',
            file: 'index.html',
            target: { selector: '#hero', x: 12 },
            page: 1,
            body: 'Keep pending',
            author: 'user',
            status: 'open',
            createdAt: 1,
            updatedAt: 1,
          },
          { id: 'c_pending_edit', file: 'index.html', target: {}, body: 'Edited body', author: 'user', status: 'open', createdAt: 1, updatedAt: 2 },
          { id: 'c_pending_resolve', file: 'index.html', target: {}, body: 'Resolve me', author: 'user', status: 'resolved', createdAt: 1, updatedAt: 2 },
        ],
      }),
    });
    assert.equal(res.status, 200);
    assert.equal(rows.get('c_pending_keep')?.status, 'pending_review');
    assert.equal(rows.get('c_pending_edit')?.status, 'pending_review');
    assert.equal(rows.get('c_pending_edit')?.body, 'Edited body');
    assert.equal(rows.get('c_pending_resolve')?.status, 'resolved');
    assert.equal(rows.has('c_deleted'), false);
    assert.equal(rows.has('c_concurrent_new'), true);
    assert.deepEqual(updatedIds, ['c_pending_edit', 'c_pending_resolve']);
  } finally {
    await running.close();
  }
});

test('Contract 2 atomic SuperAgent HTTP API & Two-Phase Offline Legacy Migration (real PostgreSQL)', {
  skip: !process.env.TEST_OPENDESIGN_DATABASE_URL,
}, async () => {
  const targetPool = new Pool({ connectionString: process.env.TEST_OPENDESIGN_DATABASE_URL });
  const sourcePool = process.env.TEST_OPENGAME_DATABASE_URL
    ? new Pool({ connectionString: process.env.TEST_OPENGAME_DATABASE_URL })
    : null;
  const shelfMock = await startMockShelfServer();
  const superAgentToken = 'superagent_token_integration_0123456789abcdef';

  try {
    await migrate(targetPool);
    const db = createPgDatabase(targetPool);
    const shelf = new ShelfClient({ baseUrl: shelfMock.url });
    const app = createApp(
      'https://preview.open-design.app',
      { postgres: async () => {}, redis: async () => {}, storage: async () => {} },
      {
        db,
        shelf,
        superAgentServiceToken: superAgentToken,
        appPublicOrigin: 'https://apps.open-design.ai',
        bindAuthorize: async () => async () => {
          throw new Error('unused');
        },
      },
    );
    const running = await listenServer(app);

    const callInternal = async (route: string, body: object) => {
      const res = await fetch(`${running.url}/api/internal/design/${route}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-service-token': superAgentToken,
        },
        body: JSON.stringify(body),
      });
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    };

    try {
      const actor = {
        workspaceId: `ws_${randomUUID().slice(0, 8)}`,
        userId: `u_${randomUUID().slice(0, 8)}`,
        appUserId: `app_${randomUUID().slice(0, 8)}`,
        workspaceMemberId: `mem_${randomUUID().slice(0, 8)}`,
        workspaceType: 'personal' as const,
        effectiveWriteAccess: 'writable' as const,
      };
      const projectId = randomUUID();

      // Create atomically
      const created = await callInternal('projects/create', {
        actor,
        project: {
          id: projectId,
          title: 'Hero Landing',
          scenario: 'prototype',
          entry: 'index.html',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
        files: [{ path: 'index.html', contentBase64: Buffer.from('<h1>v1</h1>').toString('base64') }],
      });
      assert.equal(created.status, 200);
      assert.equal(created.json.revision, '1');

      // Frozen / read_only workspace cannot commit
      const frozen = await callInternal('projects/commit', {
        actor: { ...actor, effectiveWriteAccess: 'read_only' },
        projectId,
        basis: '1',
        puts: [{ path: 'index.html', contentBase64: Buffer.from('<h1>blocked</h1>').toString('base64') }],
        deletes: [],
        requestKey: 'req_frozen',
      });
      assert.equal(frozen.status, 403);

      // Commit v2 atomically + idempotent replay
      const commitPayload = {
        actor,
        projectId,
        basis: '1',
        puts: [{ path: 'index.html', contentBase64: Buffer.from('<h1>v2</h1>').toString('base64') }],
        deletes: [],
        requestKey: 'req_v2',
        summary: 'Update heading',
      };
      const commit1 = await callInternal('projects/commit', commitPayload);
      assert.equal(commit1.status, 200);
      assert.equal(commit1.json.revision, '2');

      const commitReplay = await callInternal('projects/commit', commitPayload);
      assert.equal(commitReplay.status, 200);
      assert.equal(commitReplay.json.revision, '2');
      assert.equal(commitReplay.json.versionId, commit1.json.versionId);

      // Optimistic concurrency conflict on stale basis
      const conflict = await callInternal('projects/commit', {
        actor,
        projectId,
        basis: '1',
        puts: [{ path: 'index.html', contentBase64: Buffer.from('<h1>stale</h1>').toString('base64') }],
        deletes: [],
        requestKey: 'req_stale',
      });
      assert.equal(conflict.status, 409);

      // Idempotent addVersion enriches v2 without creating duplicate row
      const addVer = await callInternal('projects/versions/add', {
        actor,
        projectId,
        version: {
          id: randomUUID(),
          number: 2,
          label: 'v2 Hero',
          source: 'agent',
          createdAt: Date.now(),
          summary: 'Hero updated',
          prompt: 'Make hero bold',
          restoredFrom: null,
          revision: '2',
          files: [],
        },
      });
      assert.equal(addVer.status, 200);

      const fetched = await callInternal('projects/get', { actor, projectId });
      assert.equal(fetched.status, 200);
      assert.equal((fetched.json.versions as unknown[]).length, 2);

      // Read file back
      const readRes = await callInternal('projects/files/read', { actor, projectId, filePath: 'index.html' });
      assert.equal(readRes.status, 200);
      assert.equal(Buffer.from(String(readRes.json.contentBase64), 'base64').toString('utf8'), '<h1>v2</h1>');

      // Exports round-trip through Shelf + design_superagent_exports
      const exportId = `exp_${randomUUID().slice(0, 8)}`;
      const expSave = await callInternal('exports/save', {
        actor,
        projectId,
        record: {
          exportId,
          projectId,
          format: 'html',
          filename: 'hero.html',
          mime: 'text/html',
          sizeBytes: 11,
          createdAt: Date.now(),
          versionId: null,
          filePath: 'index.html',
        },
        dataBase64: Buffer.from('<h1>v2</h1>').toString('base64'),
      });
      assert.equal(expSave.status, 200);
      const expRead = await callInternal('exports/read', { actor, exportId });
      assert.equal(expRead.status, 200);
      assert.equal(expRead.json.found, true);

      // Share source lookup
      const shareSrc = await callInternal('projects/share-source', { actor, projectId });
      assert.equal(shareSrc.status, 200);
      assert.equal(shareSrc.json.found, true);

      // Two-Phase Offline Legacy Migration test when source DB is provided
      if (sourcePool) {
        const wsInternalId = randomUUID();
        const userInternalId = randomUUID();
        const canonicalWs = `ws_ext_${randomUUID().slice(0, 8)}`;
        const canonicalAppUser = `app_ext_${randomUUID().slice(0, 8)}`;
        const legacyProj1 = randomUUID();
        const legacyProj2 = randomUUID();
        const shelfId1 = `shelf_legacy_${randomUUID().slice(0, 8)}`;
        const shelfId2 = `shelf_legacy_${randomUUID().slice(0, 8)}`;

        await sourcePool.query(
          `INSERT INTO public.users (id, oidc_sub, app_user_id, display_name) VALUES ($1,$2,$3,'Legacy User')`,
          [userInternalId, `sub_${userInternalId}`, canonicalAppUser],
        );
        await sourcePool.query(
          `INSERT INTO public.workspaces (id, slug, external_workspace_id, workspace_type, name, owner_user_id)
           VALUES ($1,$2,$3,'personal','Legacy WS',$4)`,
          [wsInternalId, `slug-${wsInternalId.slice(0, 8)}`, canonicalWs, userInternalId],
        );
        const v1Id = randomUUID();
        await sourcePool.query(
          `INSERT INTO public.design_projects (workspace_id, user_id, project_id, current_version_id, data, updated_at)
           VALUES ($1,$2,$3,$4,$5::jsonb, NOW())`,
          [
            wsInternalId, userInternalId, legacyProj1, v1Id,
            JSON.stringify({ id: legacyProj1, title: 'Legacy One', scenario: 'prototype', entry: 'index.html', shelfProjectId: shelfId1 }),
          ],
        );
        await sourcePool.query(
          `INSERT INTO public.design_project_versions (workspace_id, user_id, project_id, version_id, number, data)
           VALUES ($1,$2,$3,$4,1,$5::jsonb)`,
          [wsInternalId, userInternalId, legacyProj1, v1Id, JSON.stringify({ id: v1Id, number: 1, label: 'v1', source: 'create', revision: '1', files: [] })],
        );

        // Pass 1: full migration
        const pass1 = await runLegacyDesignMigration(sourcePool, targetPool, { mode: 'full' });
        assert.ok(pass1.insertedProjects >= 1);
        assert.ok(pass1.insertedVersions >= 1);

        // Verify canonical workspace mapping & zero-copy shelf_project_id preservation
        const migratedRow = await targetPool.query<{ workspace_id: string; shelf_project_id: string; head_revision: string }>(
          'SELECT workspace_id, shelf_project_id, head_revision FROM design_projects WHERE project_id = $1',
          [legacyProj1],
        );
        assert.equal(migratedRow.rows[0]?.workspace_id, canonicalWs);
        assert.equal(migratedRow.rows[0]?.shelf_project_id, shelfId1);
        assert.equal(migratedRow.rows[0]?.head_revision, '1');

        // Cutover window: legacyProj1 gets v2 AND legacyProj2 is created
        const v2Id = randomUUID();
        await sourcePool.query(
          `INSERT INTO public.design_project_versions (workspace_id, user_id, project_id, version_id, number, data)
           VALUES ($1,$2,$3,$4,2,$5::jsonb)`,
          [wsInternalId, userInternalId, legacyProj1, v2Id, JSON.stringify({ id: v2Id, number: 2, label: 'v2', source: 'agent', revision: '2', files: [] })],
        );
        await sourcePool.query(
          `UPDATE public.design_projects SET current_version_id = $2, updated_at = NOW() WHERE project_id = $1`,
          [legacyProj1, v2Id],
        );
        const p2v1 = randomUUID();
        await sourcePool.query(
          `INSERT INTO public.design_projects (workspace_id, user_id, project_id, current_version_id, data, updated_at)
           VALUES ($1,$2,$3,$4,$5::jsonb, NOW())`,
          [
            wsInternalId, userInternalId, legacyProj2, p2v1,
            JSON.stringify({ id: legacyProj2, title: 'Legacy Two', scenario: 'deck', entry: 'index.html', shelfProjectId: shelfId2 }),
          ],
        );
        await sourcePool.query(
          `INSERT INTO public.design_project_versions (workspace_id, user_id, project_id, version_id, number, data)
           VALUES ($1,$2,$3,$4,1,$5::jsonb)`,
          [wsInternalId, userInternalId, legacyProj2, p2v1, JSON.stringify({ id: p2v1, number: 1, label: 'v1', source: 'create', revision: '1', files: [] })],
        );

        // Pass 2: incremental catch-up
        const pass2 = await runLegacyDesignMigration(sourcePool, targetPool, {
          mode: 'incremental',
          sinceIso: pass1.watermarkIso,
        });
        assert.equal(pass2.insertedProjects, 1);
        assert.equal(pass2.updatedProjects, 1);
        assert.equal(pass2.insertedVersions, 2);

        const afterPass2 = await targetPool.query<{ head_revision: string; current_version_id: string }>(
          'SELECT head_revision, current_version_id FROM design_projects WHERE project_id = $1',
          [legacyProj1],
        );
        assert.equal(afterPass2.rows[0]?.head_revision, '2');
        assert.equal(afterPass2.rows[0]?.current_version_id, v2Id);
      }
    } finally {
      await running.close();
    }
  } finally {
    await shelfMock.close();
    await targetPool.end();
    await sourcePool?.end();
  }
});

test('OPEND-7961 & OPEND-7962: OpenGame resolver restricts allowPersonalRecovery to unscoped session bootstrap and re-resolves cross-workspace requests', async () => {
  const token = 'contract1_resolver_check_0123456789';
  const receivedPayloads: Array<Record<string, unknown>> = [];
  let teamRevoked = false;

  const mockOpenGame = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>) : {};
    receivedPayloads.push(body);
    const send = (status: number, data: object) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.headers['x-internal-service-token'] !== token) {
      return send(401, { code: 'UNAUTHORIZED' });
    }
    if (body.workspaceId === 'ws_team_ro' && teamRevoked) {
      return send(403, { code: 'WORKSPACE_FORBIDDEN', error: 'Workspace unavailable' });
    }
    const workspaces = [
      {
        workspaceId: 'ws_personal_main',
        workspaceName: 'Personal',
        workspaceType: 'personal',
        workspaceMemberId: 'mem_personal_main',
        role: 'owner',
        lifecycleState: 'active',
        effectiveWriteAccess: 'writable',
        isDefault: true,
        planTier: 'pro',
      },
      ...(teamRevoked
        ? []
        : [{
            workspaceId: 'ws_team_ro',
            workspaceName: 'Team RO',
            workspaceType: 'team',
            workspaceMemberId: 'mem_team_ro',
            role: 'member',
            lifecycleState: 'active',
            effectiveWriteAccess: 'read_only',
            isDefault: false,
            planTier: 'team',
          }]),
    ];
    return send(200, {
      authenticated: true,
      mode: 'oidc',
      sessionId: 'sess_cross_1',
      credentialRevision: 'rev_cross_1',
      user: {
        authUserId: 'sub_cross_1',
        appUserId: 'app_cross_1',
        displayName: 'Bob',
        email: 'bob@example.test',
        avatarUrl: null,
      },
      activeWorkspaceId: 'ws_personal_main',
      workspaces,
      canSwitchWorkspace: workspaces.length > 1,
      amrConsoleUrl: 'https://open-design.ai/cloud',
    });
  });

  await new Promise<void>(resolve => mockOpenGame.listen(0, '127.0.0.1', () => resolve()));
  const port = (mockOpenGame.address() as AddressInfo).port;
  try {
    const resolver = createOpenGameIdentityResolver({
      baseUrl: `http://127.0.0.1:${port}`,
      serviceToken: token,
      appPublicOrigin: 'http://127.0.0.1:4173',
    });

    // 1. Unscoped cookie-backed GET /api/design/session sets allowPersonalRecovery: true.
    await resolver.resolve({
      method: 'GET',
      url: '/api/design/session',
      headers: { cookie: 'om_session=tok_1' },
    } as never);
    assert.equal(receivedPayloads.at(-1)?.allowPersonalRecovery, true);

    // 2. Scoped or non-session routes NEVER set allowPersonalRecovery.
    await resolver.resolve({
      method: 'GET',
      url: '/api/design/session?workspaceId=ws_team_ro',
      headers: { cookie: 'om_session=tok_1' },
    } as never);
    assert.equal(receivedPayloads.at(-1)?.allowPersonalRecovery, undefined);

    await resolver.resolve({
      method: 'GET',
      url: '/api/design/workspaces',
      headers: { cookie: 'om_session=tok_1' },
    } as never);
    assert.equal(receivedPayloads.at(-1)?.allowPersonalRecovery, undefined);

    // 3. browserWorkspace re-resolves cross-workspace lookups against opengame-api with explicit workspaceId
    //    and preserves canonical read_only effectiveWriteAccess & workspaceMemberId.
    receivedPayloads.length = 0;
    const lookup = await resolver.browserWorkspace({
      method: 'GET',
      url: '/api/design/workspaces/ws_team_ro/projects',
      headers: { cookie: 'om_session=tok_1' },
    } as never);
    assert.ok(lookup);
    assert.equal(receivedPayloads.length, 1);

    const teamIdentity = await lookup('ws_team_ro');
    assert.equal(receivedPayloads.length, 2);
    assert.equal(receivedPayloads[1]?.workspaceId, 'ws_team_ro');
    assert.equal(teamIdentity.workspace?.workspaceId, 'ws_team_ro');
    assert.equal(teamIdentity.workspace?.workspaceMemberId, 'mem_team_ro');
    assert.equal(teamIdentity.workspace?.effectiveWriteAccess, 'read_only');

    // 4. After team removal, cross-workspace lookup fails closed with 403 WORKSPACE_FORBIDDEN.
    teamRevoked = true;
    await assert.rejects(
      () => lookup('ws_team_ro'),
      (err: unknown) =>
        Boolean(err && typeof err === 'object' && 'status' in err && (err as { status: number }).status === 403),
    );
  } finally {
    await new Promise<void>(resolve => mockOpenGame.close(() => resolve()));
  }
});
