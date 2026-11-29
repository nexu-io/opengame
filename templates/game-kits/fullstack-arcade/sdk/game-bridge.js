// Unified OpenMotion Full-Stack & Multiplayer SDK (GameBridge v2).
// Speaks identical Supabase protocol for isolated Local Supabase & remote Supabase Cloud,
// and supports extensible Custom Cloud + Multiplayer Room drivers via registerDriver / registerRoomDriver.
import { gameBackendConfig } from './game-config.js';

const STORAGE_KEY_PREFIX = 'om_game_bridge_v2:';
const WS_SEP = ':' + '/' + '/';

function storageKey(gameId, suffix) {
  return `${STORAGE_KEY_PREFIX}${gameId || 'default'}:${suffix}`;
}

function getBridgeStorageRelay() {
  try {
    if (typeof window !== 'undefined' && window.__omBridgeStorage) {
      return window.__omBridgeStorage;
    }
  } catch {
    // Ignore cross-origin window access errors.
  }
  return null;
}

function readStorage(key) {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

async function readStorageAsync(key) {
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(key);
    }
  } catch {
    // Fall back to sandboxed preview storage relay.
  }
  const relay = getBridgeStorageRelay();
  const relayGet = relay && (typeof relay.get === 'function' ? relay.get : typeof relay.getItem === 'function' ? relay.getItem : null);
  if (relayGet) {
    try {
      const value = await relayGet.call(relay, key);
      return typeof value === 'string' ? value : null;
    } catch {
      return null;
    }
  }
  return null;
}

function writeStorage(key, value) {
  try {
    if (typeof localStorage !== 'undefined') {
      if (value == null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
      return;
    }
  } catch {
    // Fall back to sandboxed preview storage relay.
  }
  const relay = getBridgeStorageRelay();
  if (!relay) return;
  try {
    const relayRemove = typeof relay.remove === 'function' ? relay.remove : typeof relay.removeItem === 'function' ? relay.removeItem : null;
    const relaySet = typeof relay.set === 'function' ? relay.set : typeof relay.setItem === 'function' ? relay.setItem : null;
    if (value == null && relayRemove) {
      Promise.resolve(relayRemove.call(relay, key)).catch(() => {});
    } else if (value != null && relaySet) {
      Promise.resolve(relaySet.call(relay, key, value)).catch(() => {});
    }
  } catch {
    // Ignore relay errors.
  }
}

function createBridgeError(message, code = 'BRIDGE_ERROR', status = 400, details = null) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  if (details !== null) err.details = details;
  return err;
}

function normalizeUser(rawUser, profile = null) {
  if (!rawUser && !profile) return null;
  const meta = rawUser?.user_metadata || {};
  const id = rawUser?.id || profile?.id || '';
  const email = rawUser?.email ?? profile?.email ?? null;
  const isAnonymous = rawUser?.is_anonymous !== undefined
    ? Boolean(rawUser.is_anonymous)
    : !email;
  return {
    id,
    email,
    nickname: profile?.nickname || meta.nickname || (isAnonymous ? `Guest_${id.slice(0, 4) || '0000'}` : 'Player'),
    isAnonymous,
    platform: profile?.platform || meta.platform || 'web',
    bestScore: Number(profile?.best_score ?? profile?.bestScore ?? 0),
    createdAt: rawUser?.created_at || profile?.created_at || new Date().toISOString(),
  };
}

function normalizeSave(row) {
  if (!row) return null;
  return {
    userId: row.user_id || row.userId || '',
    slot: row.slot || 'default',
    revision: Number(row.revision ?? 1),
    level: Number(row.level ?? 1),
    coins: Number(row.coins ?? 0),
    payload: row.payload && typeof row.payload === 'object' ? row.payload : {},
    updatedAt: row.updated_at || row.updatedAt || new Date().toISOString(),
  };
}

function toWebSocketBase(httpUrl) {
  const parsed = new URL(httpUrl);
  const wsProto = parsed.protocol === 'https:' ? 'wss' : 'ws';
  const basePath = parsed.pathname.replace(/\/$/, '');
  return `${wsProto}${WS_SEP}${parsed.host}${basePath}`;
}

class SupabaseDriver {
  constructor(config) {
    this.config = config;
    this.baseUrl = String(config.projectUrl || '').replace(/\/$/, '');
    this.anonKey = String(config.anonKey || '');
    this.session = null;
    this.user = null;
    this.save = null;
    this.activeRun = null;
    this._hydrateCachedSession();
  }

  _hydrateCachedSession() {
    const raw = readStorage(storageKey(this.config.gameId, 'session'));
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.access_token === 'string') {
        this.session = parsed;
        if (parsed.user) this.user = normalizeUser(parsed.user, parsed.profile || null);
      }
    } catch {
      writeStorage(storageKey(this.config.gameId, 'session'), null);
    }
  }

  _persistSession(sessionObj, profile = null) {
    this.session = sessionObj;
    if (sessionObj) {
      writeStorage(
        storageKey(this.config.gameId, 'session'),
        JSON.stringify({
          access_token: sessionObj.access_token,
          refresh_token: sessionObj.refresh_token || '',
          user: sessionObj.user || null,
          profile: profile || null,
        }),
      );
    } else {
      writeStorage(storageKey(this.config.gameId, 'session'), null);
    }
  }

  _assertConfigured() {
    if (!this.baseUrl || !this.anonKey) {
      throw createBridgeError(
        'Supabase endpoint and anon key are not configured. Start Local Supabase or connect a remote Supabase project.',
        'CLOUD_NOT_CONFIGURED',
        503,
      );
    }
  }

  async _request(pathname, { method = 'GET', body = undefined, headers = {}, auth = true } = {}) {
    this._assertConfigured();
    const token = auth ? this.session?.access_token : null;
    const isJwtKey = typeof this.anonKey === 'string' && !this.anonKey.startsWith('sb_') && this.anonKey.split('.').length === 3;
    const authHeader = token
      ? { Authorization: `Bearer ${token}` }
      : (isJwtKey ? { Authorization: `Bearer ${this.anonKey}` } : {});
    const reqHeaders = {
      apikey: this.anonKey,
      ...authHeader,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    };
    const res = await fetch(`${this.baseUrl}${pathname}`, {
      method,
      headers: reqHeaders,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    if (!res.ok) {
      const msg = json?.error_description || json?.msg || json?.message || json?.error || json?.reason || `HTTP ${res.status}`;
      const code = json?.code || json?.error || json?.reason || (res.status === 409 ? 'CONFLICT' : 'SUPABASE_ERROR');
      throw createBridgeError(String(msg), String(code), res.status, json);
    }
    return json;
  }

  async _ensureProfile(nicknameHint, platform = 'web') {
    if (!this.session?.user?.id) return null;
    const uid = this.session.user.id;
    const rows = await this._request(`/rest/v1/player_profiles?id=eq.${encodeURIComponent(uid)}&select=*`, {
      method: 'GET',
    }).catch(() => []);
    const existing = Array.isArray(rows) ? rows[0] : rows;
    if (existing) {
      this.user = normalizeUser(this.session.user, existing);
      this._persistSession(this.session, existing);
      return existing;
    }
    const nickname = nicknameHint || this.session.user.user_metadata?.nickname || `Guest_${uid.slice(0, 4)}`;
    const inserted = await this._request('/rest/v1/player_profiles?on_conflict=id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
      body: { id: uid, nickname, platform },
    }).catch(() => null);
    const created = Array.isArray(inserted) ? inserted[0] : inserted;
    this.user = normalizeUser(this.session.user, created);
    this._persistSession(this.session, created);
    return created;
  }

  async _hydrateCachedSessionAsync() {
    if (this.session?.access_token) return;
    const raw = await readStorageAsync(storageKey(this.config.gameId, 'session'));
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.access_token === 'string') {
        this.session = parsed;
        if (parsed.user) this.user = normalizeUser(parsed.user, parsed.profile || null);
      }
    } catch {
      writeStorage(storageKey(this.config.gameId, 'session'), null);
    }
  }

  async restoreSession() {
    await this._hydrateCachedSessionAsync();
    if (!this.session?.access_token) return null;
    try {
      const userData = await this._request('/auth/v1/user', { method: 'GET', auth: true });
      const rawUser = userData?.user || userData;
      this.session = { ...this.session, user: rawUser };
      await this._ensureProfile();
      await this.loadSave('default').catch(() => null);
      return this.user;
    } catch (err) {
      // Only clear the cached session on explicit auth rejection; keep it on transient network/5xx errors.
      if (err && (err.status === 401 || err.status === 403)) {
        this.signOut();
        return null;
      }
      if (this.user) return this.user;
      throw err;
    }
  }

  async ensureSession(nickname) {
    await this._hydrateCachedSessionAsync();
    if (this.user && this.session?.access_token) return this.user;
    const restored = await this.restoreSession();
    if (restored) return restored;
    return this.signInAnonymously(nickname);
  }

  async signInAnonymously(nickname) {
    const platform = this.config.targetPlatform || 'web';
    const data = await this._request('/auth/v1/signup', {
      method: 'POST',
      auth: false,
      body: {
        data: {
          nickname: nickname || `Guest_${Math.floor(1000 + Math.random() * 9000)}`,
          platform,
          is_anonymous: true,
        },
      },
    });
    if (!data?.access_token || !data?.user) {
      throw createBridgeError('Anonymous sign-in did not return a session', 'AUTH_FAILED', 500, data);
    }
    this._persistSession(data);
    await this._ensureProfile(nickname, platform);
    await this.loadSave('default').catch(() => null);
    return this.user;
  }

  async signUp({ email, password, nickname } = {}) {
    const platform = this.config.targetPlatform || 'web';
    const data = await this._request('/auth/v1/signup', {
      method: 'POST',
      auth: false,
      body: {
        email,
        password,
        data: { nickname: nickname || String(email || '').split('@')[0] || 'Player', platform },
      },
    });
    if (!data?.access_token) {
      if (data?.user || data?.id) {
        throw createBridgeError(
          'Account created! Please check your email to confirm before signing in (or disable Confirm email in Supabase Auth → Providers → Email for instant testing).',
          'EMAIL_CONFIRMATION_REQUIRED',
          202,
          data,
        );
      }
      throw createBridgeError('Sign-up did not return an active session', 'AUTH_FAILED', 400, data);
    }
    this._persistSession(data);
    await this._ensureProfile(nickname, platform);
    await this.loadSave('default').catch(() => null);
    return this.user;
  }

  async signInWithPassword({ email, password } = {}) {
    const data = await this._request('/auth/v1/token?grant_type=password', {
      method: 'POST',
      auth: false,
      body: { email, password },
    });
    if (!data?.access_token || !data?.user) {
      throw createBridgeError('Invalid email or password', 'INVALID_CREDENTIALS', 401, data);
    }
    this._persistSession(data);
    await this._ensureProfile();
    await this.loadSave('default').catch(() => null);
    return this.user;
  }

  async upgradeGuest({ email, password, nickname } = {}) {
    if (!this.session?.access_token) {
      return this.signUp({ email, password, nickname });
    }
    const updated = await this._request('/auth/v1/user', {
      method: 'PUT',
      auth: true,
      body: {
        email,
        password,
        data: {
          ...(nickname ? { nickname } : {}),
          is_anonymous: false,
        },
      },
    });
    const rawUser = updated?.user || updated;
    this.session = { ...this.session, user: { ...rawUser, email, is_anonymous: false } };
    if (nickname) {
      await this._request(`/rest/v1/player_profiles?id=eq.${encodeURIComponent(rawUser.id)}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: { nickname, updated_at: new Date().toISOString() },
      }).catch(() => null);
    }
    await this._ensureProfile(nickname);
    return this.user;
  }

  async exchangePlatformAuth({ code, platform = 'wechat', nickname } = {}) {
    const data = await this._request('/functions/v1/auth-platform-exchange', {
      method: 'POST',
      auth: false,
      body: { code, platform, nickname },
    });
    if (data?.access_token && data?.user) {
      this._persistSession(data);
      await this._ensureProfile(nickname, platform);
      await this.loadSave('default').catch(() => null);
      return this.user;
    }
    return data;
  }

  signOut() {
    this.session = null;
    this.user = null;
    this.save = null;
    this.activeRun = null;
    writeStorage(storageKey(this.config.gameId, 'session'), null);
  }

  async loadProfile() {
    return this._ensureProfile();
  }

  async loadSave(slot = 'default') {
    if (!this.user?.id) return null;
    const rows = await this._request(
      `/rest/v1/game_saves?user_id=eq.${encodeURIComponent(this.user.id)}&slot=eq.${encodeURIComponent(slot)}&select=*`,
      { method: 'GET' },
    );
    const row = Array.isArray(rows) ? rows[0] : rows;
    this.save = normalizeSave(row);
    return this.save;
  }

  async syncSave(patch = {}, { slot = 'default', revision } = {}) {
    await this.ensureSession();
    const uid = this.user.id;
    const expectedRevision = revision ?? this.save?.revision;

    if (typeof expectedRevision === 'number') {
      const updated = await this._request(
        `/rest/v1/game_saves?user_id=eq.${encodeURIComponent(uid)}&slot=eq.${encodeURIComponent(slot)}&revision=eq.${expectedRevision}`,
        {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: {
            level: patch.level ?? this.save?.level ?? 1,
            coins: patch.coins ?? this.save?.coins ?? 0,
            payload: patch.payload ?? this.save?.payload ?? {},
            revision: expectedRevision + 1,
            updated_at: new Date().toISOString(),
          },
        },
      );
      const row = Array.isArray(updated) ? updated[0] : updated;
      if (!row) {
        const latest = await this.loadSave(slot).catch(() => null);
        throw createBridgeError(
          `Save revision conflict (expected ${expectedRevision}, current ${latest?.revision ?? 'unknown'})`,
          'SAVE_CONFLICT',
          409,
          { latest },
        );
      }
      this.save = normalizeSave(row);
      return this.save;
    }

    const upserted = await this._request('/rest/v1/game_saves?on_conflict=user_id,slot', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
      body: {
        user_id: uid,
        slot,
        revision: 1,
        level: patch.level ?? 1,
        coins: patch.coins ?? 0,
        payload: patch.payload ?? {},
        updated_at: new Date().toISOString(),
      },
    });
    const row = Array.isArray(upserted) ? upserted[0] : upserted;
    this.save = normalizeSave(row);
    return this.save;
  }

  async startRun(payload = {}) {
    await this.ensureSession();
    const run = await this._request('/functions/v1/start-game-run', {
      method: 'POST',
      body: payload,
    });
    this.activeRun = {
      ...run,
      startedClientAt: Date.now(),
    };
    return this.activeRun;
  }

  async submitScore(score, opts = {}) {
    await this.ensureSession();
    const runId = opts.runId || this.activeRun?.runId;
    const durationMs = opts.durationMs ?? (this.activeRun ? Math.max(600, Date.now() - this.activeRun.startedClientAt) : 1000);
    const result = await this._request('/functions/v1/submit-score-verify', {
      method: 'POST',
      body: {
        runId,
        score,
        durationMs,
        board: opts.board || 'main',
        platform: opts.platform || this.config.targetPlatform || 'web',
      },
    });
    this.activeRun = null;
    if (this.user && typeof score === 'number' && result?.accepted !== false) {
      this.user.bestScore = Math.max(this.user.bestScore || 0, score);
    }
    return result;
  }

  async leaderboard(limit = 20, board = 'main') {
    const rows = await this._request(
      `/rest/v1/leaderboard_scores?board_id=eq.${encodeURIComponent(board)}&select=*&order=score.desc,created_at.asc&limit=${Number(limit) || 20}`,
      { method: 'GET', auth: Boolean(this.session?.access_token) },
    );
    const list = Array.isArray(rows) ? rows : [];
    return list.map((row, idx) => ({
      rank: idx + 1,
      id: row.id,
      userId: row.user_id || row.userId,
      nickname: row.nickname || 'Player',
      score: Number(row.score ?? 0),
      platform: row.platform || 'web',
      createdAt: row.created_at || row.createdAt || new Date().toISOString(),
    }));
  }

  getAuthToken() {
    return this.session?.access_token || null;
  }

  async invoke(slug, payload = {}) {
    return this._request(`/functions/v1/${encodeURIComponent(slug)}`, {
      method: 'POST',
      body: payload,
    });
  }
}

class CustomHttpDriver {
  constructor(config) {
    this.config = config;
    this.baseUrl = String(config.custom?.apiUrl || config.projectUrl || '').replace(/\/$/, '');
    this.apiKey = String(config.custom?.apiKey || config.anonKey || '');
    this.endpoints = {
      auth: '/auth',
      saves: '/saves',
      leaderboard: '/leaderboard',
      functions: '/functions',
      ...(config.custom?.endpoints || {}),
    };
    this.token = readStorage(storageKey(config.gameId, 'custom_token'));
    this.user = null;
    this.save = null;
    this.activeRun = null;
  }

  async _fetchJson(pathname, { method = 'GET', body } = {}) {
    if (!this.baseUrl) {
      throw createBridgeError('Custom backend apiUrl is not configured.', 'CLOUD_NOT_CONFIGURED', 503);
    }
    const headers = {
      ...(this.apiKey ? { 'x-api-key': this.apiKey } : {}),
      ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    };
    const res = await fetch(`${this.baseUrl}${pathname}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw createBridgeError(data?.error || `Custom backend HTTP ${res.status}`, data?.code || 'CUSTOM_ERROR', res.status, data);
    }
    return data;
  }

  async restoreSession() {
    if (!this.token) return null;
    const data = await this._fetchJson(`${this.endpoints.auth}/me`).catch(() => null);
    this.user = data?.user ? normalizeUser(data.user, data.profile) : null;
    return this.user;
  }

  async ensureSession(nickname) {
    if (this.user) return this.user;
    return this.signInAnonymously(nickname);
  }

  async signInAnonymously(nickname) {
    const data = await this._fetchJson(`${this.endpoints.auth}/anonymous`, {
      method: 'POST',
      body: { nickname, platform: this.config.targetPlatform || 'web' },
    });
    if (data?.token) {
      this.token = data.token;
      writeStorage(storageKey(this.config.gameId, 'custom_token'), data.token);
    }
    this.user = normalizeUser(data?.user || { id: data?.userId || 'custom-player', is_anonymous: true }, data?.profile);
    return this.user;
  }

  async signUp(creds) {
    const data = await this._fetchJson(`${this.endpoints.auth}/signup`, { method: 'POST', body: creds });
    if (data?.token) {
      this.token = data.token;
      writeStorage(storageKey(this.config.gameId, 'custom_token'), data.token);
    }
    this.user = normalizeUser(data?.user, data?.profile);
    return this.user;
  }

  async signInWithPassword(creds) {
    const data = await this._fetchJson(`${this.endpoints.auth}/login`, { method: 'POST', body: creds });
    if (data?.token) {
      this.token = data.token;
      writeStorage(storageKey(this.config.gameId, 'custom_token'), data.token);
    }
    this.user = normalizeUser(data?.user, data?.profile);
    return this.user;
  }

  async upgradeGuest(creds) {
    const data = await this._fetchJson(`${this.endpoints.auth}/upgrade`, { method: 'POST', body: creds });
    this.user = normalizeUser(data?.user, data?.profile);
    return this.user;
  }

  async exchangePlatformAuth(payload) {
    return this._fetchJson(`${this.endpoints.auth}/platform`, { method: 'POST', body: payload });
  }

  signOut() {
    this.token = null;
    this.user = null;
    this.save = null;
    writeStorage(storageKey(this.config.gameId, 'custom_token'), null);
  }

  async loadProfile() {
    return this.user;
  }

  async loadSave(slot = 'default') {
    const data = await this._fetchJson(`${this.endpoints.saves}?slot=${encodeURIComponent(slot)}`);
    this.save = normalizeSave(data?.save || data);
    return this.save;
  }

  async syncSave(patch = {}, opts = {}) {
    const data = await this._fetchJson(this.endpoints.saves, {
      method: 'PUT',
      body: { slot: opts.slot || 'default', revision: opts.revision ?? this.save?.revision, ...patch },
    });
    this.save = normalizeSave(data?.save || data);
    return this.save;
  }

  async startRun(payload = {}) {
    this.activeRun = await this._fetchJson(`${this.endpoints.functions}/start-game-run`, { method: 'POST', body: payload });
    return this.activeRun;
  }

  async submitScore(score, opts = {}) {
    return this._fetchJson(`${this.endpoints.functions}/submit-score-verify`, {
      method: 'POST',
      body: { score, ...opts, runId: opts.runId || this.activeRun?.runId },
    });
  }

  async leaderboard(limit = 20, board = 'main') {
    const data = await this._fetchJson(`${this.endpoints.leaderboard}?limit=${limit}&board=${encodeURIComponent(board)}`);
    return Array.isArray(data?.scores) ? data.scores : Array.isArray(data) ? data : [];
  }

  getAuthToken() {
    return this.token || null;
  }

  async invoke(slug, payload = {}) {
    return this._fetchJson(`${this.endpoints.functions}/${encodeURIComponent(slug)}`, { method: 'POST', body: payload });
  }
}

class MockDriver {
  constructor(config) {
    this.config = config;
    this.user = null;
    this.save = null;
    this.scores = [];
  }

  async restoreSession() {
    return this.user;
  }

  async ensureSession(nickname) {
    return this.signInAnonymously(nickname);
  }

  async signInAnonymously(nickname) {
    this.user = this.user || {
      id: `mock-${crypto.randomUUID?.() || Date.now()}`,
      email: null,
      nickname: nickname || 'OfflinePlayer',
      isAnonymous: true,
      platform: this.config.targetPlatform || 'web',
      bestScore: 0,
      createdAt: new Date().toISOString(),
    };
    return this.user;
  }

  async signUp({ email, nickname } = {}) {
    this.user = {
      id: this.user?.id || `mock-${Date.now()}`,
      email: email || 'player@example.com',
      nickname: nickname || 'Player',
      isAnonymous: false,
      platform: this.config.targetPlatform || 'web',
      bestScore: this.user?.bestScore || 0,
      createdAt: new Date().toISOString(),
    };
    return this.user;
  }

  async signInWithPassword(creds) {
    return this.signUp(creds);
  }

  async upgradeGuest(creds) {
    return this.signUp(creds);
  }

  async exchangePlatformAuth(payload = {}) {
    return { ok: true, platform: payload.platform || 'web', mode: 'mock' };
  }

  signOut() {
    this.user = null;
    this.save = null;
  }

  async loadProfile() {
    return this.user;
  }

  async loadSave() {
    return this.save;
  }

  async syncSave(patch = {}, opts = {}) {
    this.save = {
      userId: this.user?.id || 'mock-player',
      slot: opts.slot || 'default',
      revision: (this.save?.revision || 0) + 1,
      level: patch.level ?? this.save?.level ?? 1,
      coins: patch.coins ?? this.save?.coins ?? 0,
      payload: patch.payload ?? this.save?.payload ?? {},
      updatedAt: new Date().toISOString(),
    };
    return this.save;
  }

  async startRun() {
    return { runId: `mock-run-${Date.now()}`, seed: 'mock', startedAt: new Date().toISOString() };
  }

  async submitScore(score) {
    const entry = {
      rank: 1,
      id: this.scores.length + 1,
      userId: this.user?.id || 'mock-player',
      nickname: this.user?.nickname || 'OfflinePlayer',
      score,
      platform: this.config.targetPlatform || 'web',
      createdAt: new Date().toISOString(),
    };
    this.scores.push(entry);
    this.scores.sort((a, b) => b.score - a.score);
    return { accepted: true, score };
  }

  async leaderboard(limit = 20) {
    return this.scores.slice(0, limit).map((row, idx) => ({ ...row, rank: idx + 1 }));
  }

  async invoke(slug, payload = {}) {
    return { ok: true, slug, payload, mode: 'mock' };
  }
}

class SupabaseRealtimeRoomDriver {
  constructor(config, getDataDriver) {
    this.config = config;
    this.getDataDriver = getDataDriver;
    this.socket = null;
    this.currentRoom = null;
    this.refCounter = 1;
    this.heartbeatTimer = null;
    this.listeners = { state: new Set(), presence: new Set(), event: new Set() };
  }

  _emit(type, payload) {
    for (const cb of this.listeners[type]) {
      try {
        cb(payload);
      } catch {
        // Isolate user listener errors.
      }
    }
  }

  _nextRef() {
    return String(this.refCounter++);
  }

  async createRoom(opts = {}) {
    const driver = this.getDataDriver();
    await driver.ensureSession();
    const code = opts.code || Math.random().toString(36).slice(2, 8).toUpperCase();
    const roomRows = await driver._request('/rest/v1/game_rooms', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: {
        code,
        host_user_id: driver.user.id,
        status: 'lobby',
        max_players: opts.maxPlayers || this.config.multiplayer?.maxPlayers || 4,
        state: opts.initialState || {},
      },
    });
    const room = Array.isArray(roomRows) ? roomRows[0] : roomRows;
    return this.joinRoom(room?.code || code, opts, room);
  }

  async joinRoom(codeOrId, opts = {}, preloadedRoom = null) {
    const driver = this.getDataDriver();
    await driver.ensureSession();
    let room = preloadedRoom;
    if (!room) {
      const rows = await driver._request(
        `/rest/v1/game_rooms?code=eq.${encodeURIComponent(codeOrId)}&select=*`,
        { method: 'GET' },
      );
      room = Array.isArray(rows) ? rows[0] : rows;
    }
    const roomId = room?.id || codeOrId;
    const code = room?.code || codeOrId;
    if (room?.id) {
      await driver._request('/rest/v1/game_room_players?on_conflict=room_id,user_id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
        body: {
          room_id: room.id,
          user_id: driver.user.id,
          nickname: opts.nickname || driver.user.nickname,
          seat: opts.seat ?? 0,
          ready: true,
        },
      }).catch(() => null);
    }

    this.leaveRoom();
    this.currentRoom = { roomId, code, topic: `realtime:room:${code}`, state: room?.state || {} };

    const wsBase = toWebSocketBase(this.config.projectUrl);
    const wsUrl = `${wsBase}/realtime/v1/websocket?apikey=${encodeURIComponent(this.config.anonKey || '')}&vsn=1.0.0`;
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(wsUrl);
      this.socket = socket;
      const timer = setTimeout(() => reject(createBridgeError('Realtime room handshake timeout', 'REALTIME_TIMEOUT', 504)), 8000);
      socket.onopen = () => {
        socket.send(JSON.stringify({
          topic: this.currentRoom.topic,
          event: 'phx_join',
          payload: {
            config: {
              broadcast: { self: true },
              presence: { key: driver.user.id },
            },
            access_token: driver.session?.access_token,
          },
          ref: this._nextRef(),
        }));
        this.heartbeatTimer = setInterval(() => {
          if (socket.readyState === 1) {
            socket.send(JSON.stringify({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: this._nextRef() }));
          }
        }, 25000);
      };
      socket.onerror = () => {
        clearTimeout(timer);
        reject(createBridgeError('Failed to connect to Supabase Realtime room', 'REALTIME_CONNECT_FAILED', 502));
      };
      socket.onmessage = ev => {
        const msg = JSON.parse(ev.data);
        if (msg.event === 'phx_reply' && msg.topic === this.currentRoom?.topic) {
          clearTimeout(timer);
          resolve({ ...this.currentRoom, transport: 'supabase-realtime' });
        } else if (msg.event === 'broadcast') {
          const eventName = msg.payload?.event;
          const body = msg.payload?.payload;
          if (eventName === 'state') {
            this.currentRoom.state = body;
            this._emit('state', body);
          } else {
            this._emit('event', { event: eventName, payload: body });
          }
        } else if (msg.event === 'presence_state' || msg.event === 'presence_diff') {
          this._emit('presence', msg.payload);
        }
      };
    });
  }

  broadcast(event, payload) {
    if (!this.socket || !this.currentRoom) return;
    this.socket.send(JSON.stringify({
      topic: this.currentRoom.topic,
      event: 'broadcast',
      payload: { type: 'broadcast', event, payload },
      ref: this._nextRef(),
    }));
  }

  sendInput(action) {
    this.broadcast('input', { action });
  }

  startMatch() {
    this.broadcast('start', {});
  }

  leaveRoom() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // Ignore close errors.
      }
      this.socket = null;
    }
    this.currentRoom = null;
  }

  onState(cb) {
    this.listeners.state.add(cb);
    return () => this.listeners.state.delete(cb);
  }

  onPresence(cb) {
    this.listeners.presence.add(cb);
    return () => this.listeners.presence.delete(cb);
  }

  onEvent(cb) {
    this.listeners.event.add(cb);
    return () => this.listeners.event.delete(cb);
  }
}

class AuthoritativeWsRoomDriver {
  constructor(config) {
    this.config = config;
    this.socket = null;
    this.currentRoom = null;
    this.listeners = { state: new Set(), presence: new Set(), event: new Set() };
  }

  _roomWsUrl(code) {
    if (this.config.multiplayer?.roomServerUrl) {
      const wsBase = toWebSocketBase(this.config.multiplayer.roomServerUrl);
      return `${wsBase}/rooms/${encodeURIComponent(code)}`;
    }
    const url = new URL(location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname = `${url.pathname.split('/play/')[0]}/rooms/${encodeURIComponent(code)}`;
    url.search = '';
    url.hash = '';
    return url.href;
  }

  async createRoom(opts = {}) {
    const code = opts.code || crypto.randomUUID().replaceAll('-', '').slice(0, 8);
    return this.joinRoom(code, opts);
  }

  async joinRoom(code) {
    this.leaveRoom();
    const tokenKey = `openmotion-room:${location.pathname}:${code}`;
    let reconnectToken;
    try {
      reconnectToken = sessionStorage.getItem(tokenKey) || undefined;
    } catch {
      reconnectToken = undefined;
    }
    const wsUrl = this._roomWsUrl(code);
    this.currentRoom = { roomId: code, code, state: null };

    return new Promise((resolve, reject) => {
      const socket = new WebSocket(wsUrl);
      this.socket = socket;
      const timer = setTimeout(() => reject(createBridgeError('Room connection timeout', 'ROOM_TIMEOUT', 504)), 8000);
      socket.onopen = () => {
        socket.send(JSON.stringify({ type: 'join', reconnectToken }));
      };
      socket.onerror = () => {
        clearTimeout(timer);
        reject(createBridgeError('Room WebSocket connection failed', 'ROOM_CONNECT_FAILED', 502));
      };
      socket.onmessage = ev => {
        const m = JSON.parse(ev.data);
        if (m.type === 'joined') {
          clearTimeout(timer);
          try {
            if (m.reconnectToken) sessionStorage.setItem(tokenKey, m.reconnectToken);
          } catch {
            // Ignore storage errors.
          }
          resolve({ ...this.currentRoom, playerId: m.playerId, transport: this.config.multiplayer?.transport || 'openmotion-ws' });
        } else if (m.type === 'state') {
          this.currentRoom.state = m.view;
          for (const cb of this.listeners.state) cb(m.view);
        } else if (m.type === 'presence') {
          for (const cb of this.listeners.presence) cb(m);
        } else {
          for (const cb of this.listeners.event) cb(m);
        }
      };
    });
  }

  sendInput(action) {
    this.socket?.send(JSON.stringify({ type: 'input', action }));
  }

  startMatch() {
    this.socket?.send(JSON.stringify({ type: 'start' }));
  }

  broadcast(event, payload) {
    this.socket?.send(JSON.stringify({ type: 'input', action: { type: event, payload } }));
  }

  leaveRoom() {
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // Ignore close errors.
      }
      this.socket = null;
    }
    this.currentRoom = null;
  }

  onState(cb) {
    this.listeners.state.add(cb);
    return () => this.listeners.state.delete(cb);
  }

  onPresence(cb) {
    this.listeners.presence.add(cb);
    return () => this.listeners.presence.delete(cb);
  }

  onEvent(cb) {
    this.listeners.event.add(cb);
    return () => this.listeners.event.delete(cb);
  }
}

class MockRoomDriver {
  constructor() {
    this.currentRoom = null;
    this.listeners = { state: new Set(), presence: new Set(), event: new Set() };
  }

  async createRoom(opts = {}) {
    return this.joinRoom(opts.code || 'MOCK01', opts);
  }

  async joinRoom(code) {
    this.currentRoom = { roomId: code, code, state: { players: {} }, transport: 'mock' };
    return this.currentRoom;
  }

  sendInput(action) {
    for (const cb of this.listeners.event) cb({ event: 'input', payload: action });
  }

  startMatch() {
    for (const cb of this.listeners.event) cb({ event: 'start', payload: {} });
  }

  broadcast(event, payload) {
    for (const cb of this.listeners.event) cb({ event, payload });
  }

  leaveRoom() {
    this.currentRoom = null;
  }

  onState(cb) {
    this.listeners.state.add(cb);
    return () => this.listeners.state.delete(cb);
  }

  onPresence(cb) {
    this.listeners.presence.add(cb);
    return () => this.listeners.presence.delete(cb);
  }

  onEvent(cb) {
    this.listeners.event.add(cb);
    return () => this.listeners.event.delete(cb);
  }
}

const dataDriverFactories = new Map([
  ['supabase', cfg => new SupabaseDriver(cfg)],
  ['custom', cfg => new CustomHttpDriver(cfg)],
  ['mock', cfg => new MockDriver(cfg)],
]);

const roomDriverFactories = new Map([
  ['supabase-realtime', (cfg, getData) => new SupabaseRealtimeRoomDriver(cfg, getData)],
  ['openmotion-ws', cfg => new AuthoritativeWsRoomDriver(cfg)],
  ['custom-ws', cfg => new AuthoritativeWsRoomDriver(cfg)],
  ['mock', () => new MockRoomDriver()],
]);

class UnconfiguredAiDriver {
  constructor(config) {
    this.config = config;
  }

  _notConfigured(action) {
    const provider = this.config?.ai?.provider || 'none';
    throw createBridgeError(
      `AI driver for provider "${provider}" is not registered yet (attempted ${action}).`,
      'AI_NOT_CONFIGURED',
      501,
    );
  }

  async chat() {
    this._notConfigured('chat');
  }

  async stream() {
    this._notConfigured('stream');
  }

  async generateJson() {
    this._notConfigured('generateJson');
  }

  async generateImage() {
    this._notConfigured('generateImage');
  }

  async tts() {
    this._notConfigured('tts');
  }

  async getQuota() {
    return {
      enabled: Boolean(this.config?.ai?.enabled),
      provider: this.config?.ai?.provider || 'none',
      billingMode: this.config?.ai?.billingMode || 'creator-plan',
      quota: this.config?.ai?.quota || null,
      remainingCalls: null,
    };
  }
}

class MockAiDriver {
  constructor(config, getDataDriver) {
    this.config = config;
    this.getDataDriver = getDataDriver;
    this.calls = 0;
  }

  async chat(input = {}) {
    this.calls += 1;
    const prompt = typeof input === 'string' ? input : (input.prompt || input.messages?.at(-1)?.content || '');
    return {
      id: `mock-ai-${this.calls}`,
      model: input.model || this.config?.ai?.allowedModels?.[0] || 'mock-game-llm',
      text: `[Mock AI] ${String(prompt).slice(0, 120)}`.trim(),
      usage: { inputTokens: 16, outputTokens: 24 },
      mock: true,
    };
  }

  async stream(input = {}, onChunk) {
    const res = await this.chat(input);
    if (typeof onChunk === 'function') {
      onChunk({ delta: res.text, done: true });
    }
    return res;
  }

  async generateJson(input = {}) {
    this.calls += 1;
    return {
      id: `mock-json-${this.calls}`,
      model: input.model || this.config?.ai?.allowedModels?.[0] || 'mock-game-llm',
      data: input.fallback ?? { ok: true, mock: true },
      mock: true,
    };
  }

  async generateImage(input = {}) {
    this.calls += 1;
    return {
      id: `mock-img-${this.calls}`,
      model: input.model || 'mock-image',
      url: '',
      mock: true,
    };
  }

  async tts(input = {}) {
    this.calls += 1;
    return {
      id: `mock-tts-${this.calls}`,
      model: input.model || 'mock-tts',
      audioBase64: '',
      mimeType: 'audio/mpeg',
      mock: true,
    };
  }

  async getQuota() {
    const cap = this.config?.ai?.quota?.perPlayerDailyCalls ?? 100;
    return {
      enabled: Boolean(this.config?.ai?.enabled),
      provider: this.config?.ai?.provider || 'none',
      billingMode: this.config?.ai?.billingMode || 'creator-plan',
      playerId: this.getDataDriver?.()?.user?.id || null,
      usedCalls: this.calls,
      remainingCalls: Math.max(0, cap - this.calls),
      mock: true,
    };
  }
}

const aiDriverFactories = new Map([
  ['none', cfg => new UnconfiguredAiDriver(cfg)],
  ['mock', (cfg, getData) => new MockAiDriver(cfg, getData)],
]);

function normalizeAuthArgs(a, b, c) {
  if (a && typeof a === 'object') return a;
  return {
    ...(a !== undefined ? { email: a } : {}),
    ...(b !== undefined ? { password: b } : {}),
    ...(c !== undefined ? { nickname: c } : {}),
  };
}

function normalizeScoreArgs(scoreOrOpts, opts = {}) {
  if (scoreOrOpts && typeof scoreOrOpts === 'object') {
    const { score = 0, ...rest } = scoreOrOpts;
    return { score, opts: { ...rest, ...opts } };
  }
  return { score: scoreOrOpts, opts };
}

function selectDataDriverName(cfg) {
  if (typeof location !== 'undefined') {
    try {
      if (new URLSearchParams(location.search).get('omMockCloud') === '1') return 'mock';
    } catch {
      // Ignore malformed location search strings.
    }
  }
  if (!cfg || cfg.provider === 'none') return 'mock';
  if (cfg.driver && dataDriverFactories.has(cfg.driver)) return cfg.driver;
  if (cfg.provider === 'custom') return 'custom';
  if (cfg.provider === 'supabase' || cfg.provider === 'supabase-local') return 'supabase';
  return 'mock';
}

function selectRoomDriverName(cfg) {
  const transport = cfg?.multiplayer?.transport;
  if (transport && transport !== 'none' && roomDriverFactories.has(transport)) return transport;
  if (cfg?.multiplayer?.enabled && (cfg.provider === 'supabase' || cfg.provider === 'supabase-local')) {
    return 'supabase-realtime';
  }
  return 'mock';
}

function selectAiDriverName(cfg) {
  if (typeof location !== 'undefined') {
    try {
      if (new URLSearchParams(location.search).get('omMockCloud') === '1') return 'mock';
    } catch {
      // Ignore malformed location search strings.
    }
  }
  const preferred = cfg?.ai?.driver || cfg?.ai?.provider;
  if (preferred && aiDriverFactories.has(preferred)) return preferred;
  return 'none';
}

let activeConfig = { ...gameBackendConfig };
let activeDriver = dataDriverFactories.get(selectDataDriverName(activeConfig))(activeConfig);
let activeRoomDriver = roomDriverFactories.get(selectRoomDriverName(activeConfig))(activeConfig, () => activeDriver);
let activeAiDriver = aiDriverFactories.get(selectAiDriverName(activeConfig))(activeConfig, () => activeDriver);

export const GameBridge = {
  get config() {
    return activeConfig;
  },
  get provider() {
    return activeConfig.provider || 'none';
  },
  get capabilities() {
    return {
      cloud: activeConfig.provider !== 'none',
      multiplayer: Boolean(activeConfig.multiplayer?.enabled),
      ai: Boolean(activeConfig.ai?.enabled && activeConfig.ai?.provider !== 'none'),
    };
  },
  get user() {
    return activeDriver.user || null;
  },
  get save() {
    return activeDriver.save || null;
  },
  isEnabled() {
    return activeConfig.provider !== 'none' || Boolean(activeConfig.ai?.enabled) || Boolean(activeConfig.multiplayer?.enabled);
  },
  getAuthToken: () => (typeof activeDriver.getAuthToken === 'function' ? activeDriver.getAuthToken() : (activeDriver.user ? 'mock-token' : null)),
  registerDriver(name, factory) {
    dataDriverFactories.set(name, factory);
  },
  registerRoomDriver(name, factory) {
    roomDriverFactories.set(name, factory);
  },
  registerAiDriver(name, factory) {
    aiDriverFactories.set(name, factory);
  },
  configure(overrideConfig = {}) {
    activeConfig = {
      ...gameBackendConfig,
      ...overrideConfig,
      capabilities: { ...gameBackendConfig.capabilities, ...(overrideConfig.capabilities || {}) },
      multiplayer: { ...(gameBackendConfig.multiplayer || {}), ...(overrideConfig.multiplayer || {}) },
      ai: { ...(gameBackendConfig.ai || {}), ...(overrideConfig.ai || {}) },
    };
    activeDriver = dataDriverFactories.get(selectDataDriverName(activeConfig))(activeConfig);
    activeRoomDriver = roomDriverFactories.get(selectRoomDriverName(activeConfig))(activeConfig, () => activeDriver);
    activeAiDriver = aiDriverFactories.get(selectAiDriverName(activeConfig))(activeConfig, () => activeDriver);
    return activeConfig;
  },
  getProvider: () => activeConfig.provider || 'none',
  restoreSession: () => activeDriver.restoreSession(),
  ensureSession: nickname => activeDriver.ensureSession(nickname),
  signInAnonymously: nickname => activeDriver.signInAnonymously(nickname),
  signInGuest: nickname => activeDriver.signInAnonymously(nickname),
  signUp: (a, b, c) => activeDriver.signUp(normalizeAuthArgs(a, b, c)),
  signIn: (a, b) => activeDriver.signInWithPassword(normalizeAuthArgs(a, b)),
  login: (a, b) => activeDriver.signInWithPassword(normalizeAuthArgs(a, b)),
  signInWithPassword: (a, b) => activeDriver.signInWithPassword(normalizeAuthArgs(a, b)),
  upgradeGuest: (a, b, c) => activeDriver.upgradeGuest(normalizeAuthArgs(a, b, c)),
  linkAccount: (a, b, c) => activeDriver.upgradeGuest(normalizeAuthArgs(a, b, c)),
  exchangePlatformAuth: payload => activeDriver.exchangePlatformAuth(payload),
  signOut: () => activeDriver.signOut(),
  logout: () => activeDriver.signOut(),
  loadProfile: () => activeDriver.loadProfile(),
  loadSave: slot => activeDriver.loadSave(slot),
  syncSave: (patch, opts) => activeDriver.syncSave(patch, opts),
  saveProgress: (patch, opts) => activeDriver.syncSave(patch, opts),
  startRun: payload => activeDriver.startRun(payload),
  submitScore: (scoreOrOpts, opts) => {
    const normalized = normalizeScoreArgs(scoreOrOpts, opts);
    return activeDriver.submitScore(normalized.score, normalized.opts);
  },
  submitVerifiedScore: (scoreOrOpts, opts) => {
    const normalized = normalizeScoreArgs(scoreOrOpts, opts);
    return activeDriver.submitScore(normalized.score, normalized.opts);
  },
  leaderboard: (limit, board) => activeDriver.leaderboard(limit, board),
  getLeaderboard: async (board = 'main', limit = 20) => {
    const entries = await activeDriver.leaderboard(limit, board);
    const uid = activeDriver.user?.id;
    const mine = uid ? entries.find(e => e.userId === uid) : null;
    return { entries, callerRank: mine?.rank ?? null };
  },
  invoke: (slug, payload) => activeDriver.invoke(slug, payload),

  auth: {
    get user() {
      return activeDriver.user || null;
    },
    restoreSession: () => activeDriver.restoreSession(),
    ensureSession: nickname => activeDriver.ensureSession(nickname),
    signInAnonymously: nickname => activeDriver.signInAnonymously(nickname),
    signUp: (a, b, c) => activeDriver.signUp(normalizeAuthArgs(a, b, c)),
    signInWithPassword: (a, b) => activeDriver.signInWithPassword(normalizeAuthArgs(a, b)),
    upgradeGuest: (a, b, c) => activeDriver.upgradeGuest(normalizeAuthArgs(a, b, c)),
    exchangePlatformAuth: payload => activeDriver.exchangePlatformAuth(payload),
    signOut: () => activeDriver.signOut(),
    loadProfile: () => activeDriver.loadProfile(),
  },
  db: {
    get save() {
      return activeDriver.save || null;
    },
    loadSave: slot => activeDriver.loadSave(slot),
    syncSave: (patch, opts) => activeDriver.syncSave(patch, opts),
    leaderboard: (limit, board) => activeDriver.leaderboard(limit, board),
  },
  functions: {
    startRun: payload => activeDriver.startRun(payload),
    submitScore: (scoreOrOpts, opts) => {
      const normalized = normalizeScoreArgs(scoreOrOpts, opts);
      return activeDriver.submitScore(normalized.score, normalized.opts);
    },
    invoke: (slug, payload) => activeDriver.invoke(slug, payload),
  },
  rooms: {
    get current() {
      return activeRoomDriver.currentRoom || null;
    },
    get transport() {
      return selectRoomDriverName(activeConfig);
    },
    createRoom: opts => activeRoomDriver.createRoom(opts),
    joinRoom: (code, opts) => activeRoomDriver.joinRoom(code, opts),
    leaveRoom: () => activeRoomDriver.leaveRoom(),
    sendInput: action => activeRoomDriver.sendInput(action),
    broadcast: (event, payload) => activeRoomDriver.broadcast(event, payload),
    startMatch: () => activeRoomDriver.startMatch(),
    onState: cb => activeRoomDriver.onState(cb),
    onPresence: cb => activeRoomDriver.onPresence(cb),
    onEvent: cb => activeRoomDriver.onEvent(cb),
  },
  ai: {
    get provider() {
      return activeConfig.ai?.provider || 'none';
    },
    isEnabled: () => Boolean(activeConfig.ai?.enabled && activeConfig.ai?.provider !== 'none'),
    chat: input => activeAiDriver.chat(input),
    stream: (input, onChunk) => activeAiDriver.stream(input, onChunk),
    generateJson: input => activeAiDriver.generateJson(input),
    generateImage: input => activeAiDriver.generateImage(input),
    tts: input => activeAiDriver.tts(input),
    getQuota: () => activeAiDriver.getQuota(),
  },
};

if (typeof window !== 'undefined') {
  window.GameBridge = GameBridge;
}

export default GameBridge;
