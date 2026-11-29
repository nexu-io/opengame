import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeWsTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  if (payload.length < 126) {
    const out = Buffer.alloc(2 + payload.length);
    out[0] = 0x81;
    out[1] = payload.length;
    payload.copy(out, 2);
    return out;
  }
  const out = Buffer.alloc(4 + payload.length);
  out[0] = 0x81;
  out[1] = 126;
  out.writeUInt16BE(payload.length, 2);
  payload.copy(out, 4);
  return out;
}

function decodeWsFrames(buffer: Buffer): { frames: string[]; rest: Buffer } {
  const frames: string[] = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let len = second & 0x7f;
    let pos = offset + 2;
    if (len === 126) {
      if (pos + 2 > buffer.length) break;
      len = buffer.readUInt16BE(pos);
      pos += 2;
    } else if (len === 127) {
      break;
    }
    const maskLen = masked ? 4 : 0;
    if (pos + maskLen + len > buffer.length) break;
    const mask = masked ? buffer.subarray(pos, pos + 4) : null;
    pos += maskLen;
    const data = Buffer.from(buffer.subarray(pos, pos + len));
    if (mask) {
      for (let i = 0; i < data.length; i++) {
        data[i] ^= mask[i % 4];
      }
    }
    offset = pos + len;
    if (opcode === 0x8) {
      break;
    }
    if (opcode === 0x1 || opcode === 0x0) {
      frames.push(data.toString('utf8'));
    }
  }
  return { frames, rest: buffer.subarray(offset) };
}

type StubUser = {
  id: string;
  email: string | null;
  passwordHash: string | null;
  is_anonymous: boolean;
  user_metadata: Record<string, unknown>;
  created_at: string;
};

type StubProfile = {
  id: string;
  email: string | null;
  nickname: string;
  is_anonymous: boolean;
  platform: string;
  best_score: number;
  created_at: string;
  updated_at: string;
};

type StubSave = {
  user_id: string;
  slot: string;
  revision: number;
  level: number;
  coins: number;
  payload: Record<string, unknown>;
  updated_at: string;
};

type StubRun = {
  id: string;
  user_id: string;
  seed: string;
  started_at: string;
  consumed_at: string | null;
  verified_score: number | null;
};

type StubScore = {
  id: number;
  board_id: string;
  user_id: string;
  nickname: string;
  score: number;
  platform: string;
  created_at: string;
};

type StubRoom = {
  id: string;
  code: string;
  host_user_id: string;
  status: string;
  max_players: number;
  state: Record<string, unknown>;
  created_at: string;
  updated_at: string;
};

type StubRoomPlayer = {
  room_id: string;
  user_id: string;
  nickname: string;
  seat: number;
  ready: boolean;
  joined_at: string;
};

export type SupabaseProtocolStub = {
  port: number;
  url: string;
  anonKey: string;
  serviceRoleKey: string;
  reset: () => void;
  close: () => Promise<void>;
  inspectState: () => {
    usersCount: number;
    savesCount: number;
    runsCount: number;
    scoresCount: number;
    roomsCount: number;
  };
};

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text ? JSON.parse(text) : {};
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(JSON.stringify(body));
}

export async function startSupabaseProtocolStub(options: {
  anonKey?: string;
  serviceRoleKey?: string;
} = {}): Promise<SupabaseProtocolStub> {
  const anonKey = options.anonKey ?? 'sb_publishable_stub_anon_key';
  const serviceRoleKey = options.serviceRoleKey ?? 'sb_secret_stub_service_role_key';

  let users = new Map<string, StubUser>();
  let tokens = new Map<string, string>(); // token -> userId
  let profiles = new Map<string, StubProfile>();
  let saves = new Map<string, StubSave>();
  let runs = new Map<string, StubRun>();
  let scores: StubScore[] = [];
  let rooms = new Map<string, StubRoom>();
  let roomPlayers = new Map<string, StubRoomPlayer>();
  let nextScoreId = 1;

  const realtimeSockets = new Set<Duplex>();
  const topicSubscribers = new Map<string, Set<Duplex>>();

  const reset = () => {
    users = new Map();
    tokens = new Map();
    profiles = new Map();
    saves = new Map();
    runs = new Map();
    scores = [];
    rooms = new Map();
    roomPlayers = new Map();
    nextScoreId = 1;
  };

  function resolveCaller(req: IncomingMessage): { user: StubUser | null; isServiceRole: boolean } {
    const authHeader = String(req.headers.authorization || '');
    const apiKeyHeader = String(req.headers.apikey || '');
    const bearer = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (bearer === serviceRoleKey || apiKeyHeader === serviceRoleKey) {
      return { user: null, isServiceRole: true };
    }
    const uid = tokens.get(bearer);
    return { user: uid ? (users.get(uid) ?? null) : null, isServiceRole: false };
  }

  function parseEqFilter(url: URL, key: string): string | undefined {
    const raw = url.searchParams.get(key);
    if (!raw) return undefined;
    return raw.startsWith('eq.') ? raw.slice(3) : raw;
  }

  const server = createServer((req, res) => {
    void (async () => {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': '*',
          'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
        });
        res.end();
        return;
      }

      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = url.pathname;

      // GoTrue Auth routes
      if (pathname === '/auth/v1/signup' && req.method === 'POST') {
        const body = await readJson(req);
        const now = new Date().toISOString();
        const email = typeof body.email === 'string' && body.email ? body.email.toLowerCase() : null;
        if (email && [...users.values()].some(u => u.email === email)) {
          sendJson(res, 400, { error: 'USER_ALREADY_EXISTS', error_description: 'Email already registered' });
          return;
        }
        const id = randomUUID();
        const isAnon = !email;
        const user: StubUser = {
          id,
          email,
          passwordHash: typeof body.password === 'string' ? body.password : null,
          is_anonymous: isAnon,
          user_metadata: body.data && typeof body.data === 'object' ? body.data : {},
          created_at: now,
        };
        users.set(id, user);
        const token = `jwt_${randomUUID()}`;
        tokens.set(token, id);
        sendJson(res, 200, {
          access_token: token,
          refresh_token: `rt_${id}`,
          user: {
            id: user.id,
            email: user.email,
            is_anonymous: user.is_anonymous,
            user_metadata: user.user_metadata,
            created_at: user.created_at,
          },
        });
        return;
      }

      if (pathname === '/auth/v1/token' && req.method === 'POST') {
        const body = await readJson(req);
        const email = typeof body.email === 'string' ? body.email.toLowerCase() : '';
        const found = [...users.values()].find(u => u.email === email && u.passwordHash === body.password);
        if (!found) {
          sendJson(res, 400, { error: 'invalid_grant', error_description: 'Invalid login credentials' });
          return;
        }
        const token = `jwt_${randomUUID()}`;
        tokens.set(token, found.id);
        sendJson(res, 200, {
          access_token: token,
          refresh_token: `rt_${found.id}`,
          user: {
            id: found.id,
            email: found.email,
            is_anonymous: found.is_anonymous,
            user_metadata: found.user_metadata,
            created_at: found.created_at,
          },
        });
        return;
      }

      if (pathname === '/auth/v1/user' && req.method === 'GET') {
        const { user } = resolveCaller(req);
        if (!user) {
          sendJson(res, 401, { error: 'UNAUTHORIZED' });
          return;
        }
        sendJson(res, 200, {
          user: {
            id: user.id,
            email: user.email,
            is_anonymous: user.is_anonymous,
            user_metadata: user.user_metadata,
            created_at: user.created_at,
          },
        });
        return;
      }

      if (pathname === '/auth/v1/user' && req.method === 'PUT') {
        const { user } = resolveCaller(req);
        if (!user) {
          sendJson(res, 401, { error: 'UNAUTHORIZED' });
          return;
        }
        const body = await readJson(req);
        if (typeof body.email === 'string' && body.email) {
          user.email = body.email.toLowerCase();
          user.is_anonymous = false;
        }
        if (typeof body.password === 'string' && body.password) {
          user.passwordHash = body.password;
        }
        if (body.data && typeof body.data === 'object') {
          user.user_metadata = { ...user.user_metadata, ...body.data };
        }
        const existingProfile = profiles.get(user.id);
        if (existingProfile) {
          existingProfile.email = user.email;
          existingProfile.is_anonymous = user.is_anonymous;
          if (typeof body.data?.nickname === 'string') existingProfile.nickname = body.data.nickname;
          existingProfile.updated_at = new Date().toISOString();
        }
        sendJson(res, 200, {
          user: {
            id: user.id,
            email: user.email,
            is_anonymous: user.is_anonymous,
            user_metadata: user.user_metadata,
            created_at: user.created_at,
          },
        });
        return;
      }

      // PostgREST routes
      if (pathname === '/rest/v1/player_profiles') {
        const { user, isServiceRole } = resolveCaller(req);
        if (req.method === 'GET') {
          const idFilter = parseEqFilter(url, 'id');
          let list = [...profiles.values()];
          if (idFilter) list = list.filter(p => p.id === idFilter);
          list.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
          sendJson(res, 200, list);
          return;
        }
        if (req.method === 'POST') {
          const body = await readJson(req);
          const id = String(body.id || user?.id || '');
          if (!isServiceRole && user?.id !== id) {
            sendJson(res, 403, { code: '42501', message: 'RLS policy violation' });
            return;
          }
          const now = new Date().toISOString();
          const prev = profiles.get(id);
          const next: StubProfile = {
            id,
            email: users.get(id)?.email ?? prev?.email ?? null,
            nickname: body.nickname ?? prev?.nickname ?? 'Player',
            is_anonymous: users.get(id)?.is_anonymous ?? prev?.is_anonymous ?? true,
            platform: body.platform ?? prev?.platform ?? 'web',
            best_score: prev?.best_score ?? 0,
            created_at: prev?.created_at ?? now,
            updated_at: now,
          };
          profiles.set(id, next);
          sendJson(res, 201, [next]);
          return;
        }
        if (req.method === 'PATCH') {
          const idFilter = parseEqFilter(url, 'id');
          if (!isServiceRole && (!user || user.id !== idFilter)) {
            sendJson(res, 403, { code: '42501', message: 'RLS policy violation' });
            return;
          }
          const body = await readJson(req);
          const prev = idFilter ? profiles.get(idFilter) : undefined;
          if (!prev) {
            sendJson(res, 200, []);
            return;
          }
          const updated: StubProfile = { ...prev, ...body, updated_at: new Date().toISOString() };
          profiles.set(prev.id, updated);
          sendJson(res, 200, [updated]);
          return;
        }
      }

      if (pathname === '/rest/v1/game_saves') {
        const { user, isServiceRole } = resolveCaller(req);
        if (req.method === 'GET') {
          const uidFilter = parseEqFilter(url, 'user_id');
          const slotFilter = parseEqFilter(url, 'slot');
          let list = [...saves.values()];
          if (!isServiceRole) {
            list = user ? list.filter(s => s.user_id === user.id) : [];
          }
          if (uidFilter) list = list.filter(s => s.user_id === uidFilter);
          if (slotFilter) list = list.filter(s => s.slot === slotFilter);
          list.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
          sendJson(res, 200, list);
          return;
        }
        if (req.method === 'POST') {
          const body = await readJson(req);
          const uid = String(body.user_id || user?.id || '');
          const slot = String(body.slot || 'default');
          if (!isServiceRole && user?.id !== uid) {
            sendJson(res, 403, { code: '42501', message: 'RLS policy violation' });
            return;
          }
          const key = `${uid}:${slot}`;
          const prev = saves.get(key);
          const row: StubSave = {
            user_id: uid,
            slot,
            revision: Number(body.revision ?? prev?.revision ?? 1),
            level: Number(body.level ?? 1),
            coins: Number(body.coins ?? 0),
            payload: body.payload && typeof body.payload === 'object' ? body.payload : {},
            updated_at: new Date().toISOString(),
          };
          saves.set(key, row);
          sendJson(res, 201, [row]);
          return;
        }
        if (req.method === 'PATCH') {
          const uidFilter = parseEqFilter(url, 'user_id');
          const slotFilter = parseEqFilter(url, 'slot') ?? 'default';
          const revFilter = parseEqFilter(url, 'revision');
          if (!isServiceRole && (!user || user.id !== uidFilter)) {
            sendJson(res, 200, []);
            return;
          }
          const key = `${uidFilter}:${slotFilter}`;
          const prev = saves.get(key);
          if (!prev || (revFilter !== undefined && prev.revision !== Number(revFilter))) {
            sendJson(res, 200, []);
            return;
          }
          const body = await readJson(req);
          const updated: StubSave = {
            ...prev,
            level: body.level ?? prev.level,
            coins: body.coins ?? prev.coins,
            payload: body.payload ?? prev.payload,
            revision: body.revision ?? (prev.revision + 1),
            updated_at: new Date().toISOString(),
          };
          saves.set(key, updated);
          sendJson(res, 200, [updated]);
          return;
        }
      }

      if (pathname === '/rest/v1/leaderboard_scores' && req.method === 'GET') {
        const board = parseEqFilter(url, 'board_id');
        let list = [...scores];
        if (board) list = list.filter(s => s.board_id === board);
        list.sort((a, b) => b.score - a.score || a.created_at.localeCompare(b.created_at));
        const limit = Number(url.searchParams.get('limit') || 50);
        sendJson(res, 200, list.slice(0, limit));
        return;
      }

      if (pathname === '/rest/v1/game_runs' && req.method === 'GET') {
        const { user, isServiceRole } = resolveCaller(req);
        let list = [...runs.values()];
        if (!isServiceRole) list = user ? list.filter(r => r.user_id === user.id) : [];
        list.sort((a, b) => b.started_at.localeCompare(a.started_at));
        sendJson(res, 200, list);
        return;
      }

      if (pathname === '/rest/v1/game_rooms') {
        const { user, isServiceRole } = resolveCaller(req);
        if (req.method === 'GET') {
          const code = parseEqFilter(url, 'code');
          let list = [...rooms.values()];
          if (code) list = list.filter(r => r.code === code);
          sendJson(res, 200, list);
          return;
        }
        if (req.method === 'POST') {
          if (!isServiceRole && !user) {
            sendJson(res, 401, { error: 'UNAUTHORIZED' });
            return;
          }
          const body = await readJson(req);
          const now = new Date().toISOString();
          const room: StubRoom = {
            id: randomUUID(),
            code: String(body.code || randomUUID().slice(0, 6).toUpperCase()),
            host_user_id: String(body.host_user_id || user?.id || ''),
            status: String(body.status || 'lobby'),
            max_players: Number(body.max_players ?? 4),
            state: body.state && typeof body.state === 'object' ? body.state : {},
            created_at: now,
            updated_at: now,
          };
          rooms.set(room.id, room);
          sendJson(res, 201, [room]);
          return;
        }
      }

      if (pathname === '/rest/v1/game_room_players' && req.method === 'POST') {
        const body = await readJson(req);
        const key = `${body.room_id}:${body.user_id}`;
        const row: StubRoomPlayer = {
          room_id: String(body.room_id),
          user_id: String(body.user_id),
          nickname: String(body.nickname || 'Player'),
          seat: Number(body.seat ?? 0),
          ready: Boolean(body.ready ?? true),
          joined_at: new Date().toISOString(),
        };
        roomPlayers.set(key, row);
        sendJson(res, 201, [row]);
        return;
      }

      // Edge Functions
      if (pathname === '/functions/v1/start-game-run' && req.method === 'POST') {
        const { user, isServiceRole } = resolveCaller(req);
        if (!user && !isServiceRole) {
          sendJson(res, 401, { error: 'UNAUTHORIZED' });
          return;
        }
        const ownerId = user?.id ?? 'service-test';
        const run: StubRun = {
          id: randomUUID(),
          user_id: ownerId,
          seed: randomUUID().replace(/-/g, '').slice(0, 12),
          started_at: new Date().toISOString(),
          consumed_at: null,
          verified_score: null,
        };
        runs.set(run.id, run);
        sendJson(res, 201, { runId: run.id, seed: run.seed, startedAt: run.started_at });
        return;
      }

      if (pathname === '/functions/v1/submit-score-verify' && req.method === 'POST') {
        const { user, isServiceRole } = resolveCaller(req);
        if (!user && !isServiceRole) {
          sendJson(res, 401, { accepted: false, reason: 'UNAUTHORIZED' });
          return;
        }
        const body = await readJson(req);
        const score = Number(body.score);
        if (!Number.isFinite(score) || score < 0 || score > 100000) {
          sendJson(res, 400, { accepted: false, reason: 'SCORE_OUT_OF_RANGE' });
          return;
        }
        const board = String(body.board || 'main');
        const platform = String(body.platform || 'web');
        const ownerId = user?.id ?? 'service-test';
        let run = body.runId ? runs.get(String(body.runId)) : undefined;
        if (!run && isServiceRole && !body.runId) {
          run = {
            id: randomUUID(),
            user_id: ownerId,
            seed: 'svc-invoke',
            started_at: new Date(Date.now() - 3000).toISOString(),
            consumed_at: null,
            verified_score: null,
          };
          runs.set(run.id, run);
        }
        if (!run || run.user_id !== ownerId || run.consumed_at) {
          sendJson(res, 400, {
            accepted: false,
            code: 'INVALID_OR_CONSUMED_RUN',
            reason: 'INVALID_OR_CONSUMED_RUN',
            message: 'Run ticket is invalid or already consumed',
          });
          return;
        }
        const durationMs = Math.max(Number(body.durationMs ?? 0), Date.now() - new Date(run.started_at).getTime());
        if (score > 0 && durationMs < 500) {
          sendJson(res, 400, {
            accepted: false,
            code: 'RUN_TOO_SHORT',
            reason: 'RUN_TOO_SHORT',
            message: 'Run duration too short',
          });
          return;
        }
        const maxAllowed = Math.max(50, Math.ceil((durationMs / 1000) * 250));
        if (score > maxAllowed) {
          sendJson(res, 400, {
            accepted: false,
            code: 'SCORE_RATE_EXCEEDED',
            reason: 'SCORE_RATE_EXCEEDED',
            message: 'Score rate exceeded',
          });
          return;
        }
        run.consumed_at = new Date().toISOString();
        run.verified_score = score;

        const profile = profiles.get(ownerId);
        const nickname = profile?.nickname ?? 'Player';
        const entry: StubScore = {
          id: nextScoreId++,
          board_id: board,
          user_id: ownerId,
          nickname,
          score,
          platform,
          created_at: new Date().toISOString(),
        };
        scores.push(entry);
        scores.sort((a, b) => b.score - a.score || a.created_at.localeCompare(b.created_at));
        const rank = scores.filter(s => s.board_id === board).findIndex(s => s.id === entry.id) + 1;
        if (profile && score > profile.best_score) {
          profile.best_score = score;
          profile.updated_at = new Date().toISOString();
        }
        sendJson(res, 200, { accepted: true, score, board, rank });
        return;
      }

      if (pathname === '/functions/v1/auth-platform-exchange' && req.method === 'POST') {
        const body = await readJson(req);
        if (!body.code) {
          sendJson(res, 400, { error: 'MISSING_PLATFORM_CODE' });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          platform: body.platform || 'wechat',
          notice: 'Platform code verified by stub Edge Function.',
        });
        return;
      }

      sendJson(res, 404, { error: `Unknown stub route: ${pathname}` });
    })().catch(err => {
      sendJson(res, 500, { error: err instanceof Error ? err.message : 'Stub server error' });
    });
  });

  // Supabase Realtime Phoenix WebSocket handler (/realtime/v1/websocket)
  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/realtime/v1/websocket') {
      socket.destroy();
      return;
    }
    const wsKey = req.headers['sec-websocket-key'];
    if (typeof wsKey !== 'string') {
      socket.destroy();
      return;
    }
    const accept = createHash('sha1').update(`${wsKey}${WS_GUID}`).digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '',
        '',
      ].join('\r\n'),
    );
    realtimeSockets.add(socket);
    const subscribedTopics = new Set<string>();
    let pending = Buffer.alloc(0);

    socket.on('data', chunk => {
      pending = Buffer.concat([pending, chunk]);
      const { frames, rest } = decodeWsFrames(pending);
      pending = rest;
      for (const raw of frames) {
        let msg: any;
        try {
          msg = JSON.parse(raw);
        } catch {
          continue;
        }
        if (msg.event === 'phx_join' && typeof msg.topic === 'string') {
          let set = topicSubscribers.get(msg.topic);
          if (!set) {
            set = new Set();
            topicSubscribers.set(msg.topic, set);
          }
          set.add(socket);
          subscribedTopics.add(msg.topic);
          socket.write(encodeWsTextFrame(JSON.stringify({
            topic: msg.topic,
            event: 'phx_reply',
            payload: { status: 'ok', response: {} },
            ref: msg.ref,
          })));
        } else if (msg.event === 'broadcast' && typeof msg.topic === 'string') {
          const subscribers = topicSubscribers.get(msg.topic);
          if (subscribers) {
            const outbound = encodeWsTextFrame(JSON.stringify({
              topic: msg.topic,
              event: 'broadcast',
              payload: msg.payload,
            }));
            for (const target of subscribers) {
              target.write(outbound);
            }
          }
        } else if (msg.event === 'heartbeat') {
          socket.write(encodeWsTextFrame(JSON.stringify({
            topic: 'phoenix',
            event: 'phx_reply',
            payload: { status: 'ok', response: {} },
            ref: msg.ref,
          })));
        }
      }
    });

    socket.on('close', () => {
      realtimeSockets.delete(socket);
      for (const topic of subscribedTopics) {
        topicSubscribers.get(topic)?.delete(socket);
      }
    });
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind Supabase stub port');
  }

  return {
    port: addr.port,
    url: `http://127.0.0.1:${addr.port}`,
    anonKey,
    serviceRoleKey,
    reset,
    inspectState: () => ({
      usersCount: users.size,
      savesCount: saves.size,
      runsCount: runs.size,
      scoresCount: scores.length,
      roomsCount: rooms.size,
    }),
    close: async () => {
      for (const sock of realtimeSockets) sock.destroy();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
