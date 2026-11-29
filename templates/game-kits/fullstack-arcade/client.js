import * as L from './logic.js';
import { GameBridge } from './sdk/game-bridge.js';

const ORIENTATION = 'portrait';
const STRINGS = {
  en: { title: 'Neon Orbit', goal: 'Collect energy cores & climb the verified leaderboard.', start: 'Tap to play', win: 'Sector Cleared!', loss: 'Run Complete', again: 'Play again', best: 'Best', score: 'Score' },
  'zh-CN': { title: '霓虹轨道', goal: '收集能量核并冲刺全服防作弊排行榜', start: '点击开始', win: '通关！', loss: '本局结束', again: '再来一局', best: '最高', score: '得分' },
};
const T = STRINGS[navigator.language?.startsWith('zh') ? 'zh-CN' : 'en'];
const PALETTE = { bg: '#0c101b', bg2: '#131a2c', player: '#f8fafc', spark: '#4ade80', rock: '#fb7185', text: '#f3f6fc' };

const canvas = document.getElementById('game');
const g = canvas.getContext('2d');
const ui = {
  card: document.getElementById('card'),
  title: document.getElementById('card-title'),
  sub: document.getElementById('card-sub'),
  cloudNote: document.getElementById('card-cloud-note'),
  btn: document.getElementById('start'),
  submitScoreBtn: document.getElementById('card-submit-score'),
  hud: document.getElementById('hud'),
  mute: document.getElementById('mute'),
  openAuth: document.getElementById('open-auth'),
  openLb: document.getElementById('open-leaderboard'),
  authModal: document.getElementById('auth-modal'),
  closeAuth: document.getElementById('close-auth'),
  authStatusText: document.getElementById('auth-status-text'),
  authForm: document.getElementById('auth-form'),
  authNick: document.getElementById('auth-nickname'),
  authEmail: document.getElementById('auth-email'),
  authPass: document.getElementById('auth-password'),
  authErr: document.getElementById('auth-error'),
  btnSignUp: document.getElementById('btn-auth-signup'),
  btnGuest: document.getElementById('btn-auth-guest'),
  btnLogout: document.getElementById('btn-auth-logout'),
  lbModal: document.getElementById('leaderboard-modal'),
  closeLb: document.getElementById('close-leaderboard'),
  lbList: document.getElementById('lb-list'),
};

const debug = new URLSearchParams(location.search).has('debug');
const ctx = { tick: 0, now: 0 };
let state = L.setup(ctx, ['player-1']);
let running = false;
let paused = false;
let lastEvent = 0;
let coinsBank = 0;
let runSubmitted = false;

let scale = 1, ox = 0, oy = 0, dpr = 1;
function resize() {
  dpr = Math.min(2, devicePixelRatio || 1);
  canvas.width = innerWidth * dpr;
  canvas.height = innerHeight * dpr;
  scale = Math.min(canvas.width / L.config.W, canvas.height / L.config.H);
  ox = (canvas.width - L.config.W * scale) / 2;
  oy = (canvas.height - L.config.H * scale) / 2;
}
addEventListener('resize', resize);
resize();
const sx = x => ox + x * scale;
const sz = z => oy + z * scale;

function refreshAuthChip() {
  if (!GameBridge.isEnabled()) {
    ui.openAuth.textContent = 'Offline';
    return;
  }
  if (GameBridge.user) {
    ui.openAuth.textContent = GameBridge.user.isAnonymous
      ? `${GameBridge.user.nickname} (Guest)`
      : GameBridge.user.nickname;
    ui.authStatusText.textContent = GameBridge.user.isAnonymous
      ? `Signed in as Guest (${GameBridge.user.nickname}). Link an email to keep your save across devices.`
      : `Signed in as ${GameBridge.user.nickname} (${GameBridge.user.email || 'Account'}) · Best ${GameBridge.user.bestScore}`;
    ui.btnLogout.hidden = false;
    ui.btnSignUp.textContent = GameBridge.user.isAnonymous ? 'Upgrade Guest' : 'Create Account';
  } else {
    ui.openAuth.textContent = 'Sign In';
    ui.authStatusText.textContent = 'Sign in or play as Guest to sync cloud saves and verified scores.';
    ui.btnLogout.hidden = true;
    ui.btnSignUp.textContent = 'Create Account';
  }
}

async function initCloud() {
  if (!GameBridge.isEnabled()) return;
  await GameBridge.restoreSession().catch(() => null);
  if (!GameBridge.user) {
    await GameBridge.ensureSession().catch(() => null);
  }
  if (GameBridge.save) {
    coinsBank = GameBridge.save.coins || 0;
  }
  if (GameBridge.user) {
    state.best = Math.max(state.best, GameBridge.user.bestScore || 0);
  }
  refreshAuthChip();
}
void initCloud();

const keys = new Set();
let pointerDir = 0;
let pointerDown = false;

function begin() {
  if (!running) {
    running = true;
    runSubmitted = false;
    ui.card.hidden = true;
    ui.submitScoreBtn.hidden = true;
    ui.cloudNote.hidden = true;
    audio.unlock();
    void GameBridge.startRun().catch(() => null);
  } else if (state.result) {
    runSubmitted = false;
    ui.card.hidden = true;
    ui.submitScoreBtn.hidden = true;
    ui.cloudNote.hidden = true;
    send({ type: 'restart' });
    void GameBridge.startRun().catch(() => null);
  }
}

addEventListener('keydown', e => {
  if (!ui.authModal.hidden || !ui.lbModal.hidden) return;
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(e.code)) e.preventDefault();
  keys.add(e.code);
  if (e.code === 'Enter' || (e.code === 'Space' && (!running || state.result))) return begin();
  if (e.code === 'Space' || e.code === 'ShiftLeft') send({ type: 'dash' });
  if (e.code === 'KeyP') paused = !paused;
  if (e.code === 'KeyR' && state.result) begin();
});
addEventListener('keyup', e => keys.delete(e.code));
addEventListener('blur', () => { keys.clear(); pointerDown = false; });
canvas.addEventListener('pointerdown', e => {
  pointerDown = true;
  if (!running || state.result) return begin();
  aim(e);
});
canvas.addEventListener('pointermove', e => { if (pointerDown || e.pointerType === 'mouse') aim(e); });
addEventListener('pointerup', () => { pointerDown = false; pointerDir = 0; });
function aim(e) {
  const x = (e.clientX * dpr - ox) / scale;
  const p = state.players[state.selfId];
  pointerDir = Math.max(-1, Math.min(1, (x - p.x) * 1.5));
}

ui.btn.addEventListener('click', begin);
ui.mute.addEventListener('click', () => {
  audio.muted = !audio.muted;
  ui.mute.textContent = audio.muted ? '🔇' : '🔊';
});

function showAuthError(msg) {
  ui.authErr.textContent = msg;
  ui.authErr.hidden = !msg;
}

ui.openAuth.addEventListener('click', () => {
  showAuthError('');
  refreshAuthChip();
  ui.authModal.hidden = false;
});
ui.closeAuth.addEventListener('click', () => { ui.authModal.hidden = true; });

ui.authForm.addEventListener('submit', async e => {
  e.preventDefault();
  showAuthError('');
  try {
    await GameBridge.login(ui.authEmail.value.trim(), ui.authPass.value);
    await initCloud();
    ui.authModal.hidden = true;
  } catch (err) {
    showAuthError(err.message || 'Sign in failed');
  }
});

ui.btnSignUp.addEventListener('click', async () => {
  showAuthError('');
  try {
    const email = ui.authEmail.value.trim();
    const pass = ui.authPass.value;
    const nick = ui.authNick.value.trim() || undefined;
    if (GameBridge.user?.isAnonymous) {
      await GameBridge.linkAccount(email, pass, nick);
    } else {
      await GameBridge.signUp(email, pass, nick);
    }
    await initCloud();
    ui.authModal.hidden = true;
  } catch (err) {
    showAuthError(err.message || 'Could not create account');
  }
});

ui.btnGuest.addEventListener('click', async () => {
  showAuthError('');
  try {
    await GameBridge.signInGuest(ui.authNick.value.trim() || undefined);
    await initCloud();
    ui.authModal.hidden = true;
  } catch (err) {
    showAuthError(err.message || 'Guest sign in failed');
  }
});

ui.btnLogout.addEventListener('click', async () => {
  await GameBridge.logout();
  refreshAuthChip();
  ui.authModal.hidden = true;
});

async function openLeaderboard() {
  ui.lbModal.hidden = false;
  ui.lbList.innerHTML = '<div class="lb-row">Loading…</div>';
  try {
    const data = await GameBridge.getLeaderboard('main', 12);
    if (!data.entries?.length) {
      ui.lbList.innerHTML = '<div class="lb-row"><span>No verified scores yet — be the first!</span></div>';
      return;
    }
    ui.lbList.innerHTML = data.entries.map(row => {
      const isMe = GameBridge.user && row.userId === GameBridge.user.id;
      return `<div class="lb-row${isMe ? ' me' : ''}"><span>#${row.rank} ${String(row.nickname).replace(/[<>&]/g, '')}</span><span class="lb-score">${row.score}</span></div>`;
    }).join('');
  } catch {
    ui.lbList.innerHTML = '<div class="lb-row"><span>Leaderboard unavailable offline</span></div>';
  }
}

ui.openLb.addEventListener('click', () => void openLeaderboard());
ui.closeLb.addEventListener('click', () => { ui.lbModal.hidden = true; });

ui.submitScoreBtn.addEventListener('click', async () => {
  if (runSubmitted) return;
  ui.submitScoreBtn.disabled = true;
  ui.submitScoreBtn.textContent = 'Verifying…';
  try {
    const res = await GameBridge.submitVerifiedScore(state.score);
    runSubmitted = true;
    ui.submitScoreBtn.hidden = true;
    ui.cloudNote.textContent = res?.accepted ? `Verified! Global Rank #${res.rank}` : 'Score recorded';
    ui.cloudNote.hidden = false;
    refreshAuthChip();
  } catch (err) {
    ui.cloudNote.textContent = err.message || 'Score verification failed';
    ui.cloudNote.hidden = false;
    ui.submitScoreBtn.disabled = false;
    ui.submitScoreBtn.textContent = 'Retry Submit Score';
  }
});

function heldDx() {
  const k = (keys.has('ArrowRight') || keys.has('KeyD') ? 1 : 0) - (keys.has('ArrowLeft') || keys.has('KeyA') ? 1 : 0);
  return k || pointerDir;
}

function send(action) {
  ctx.now = (ctx.tick * 1000) / L.meta.tickRate;
  if (L.validateAction(state, state.selfId, action, ctx)) {
    state = L.applyAction(state, state.selfId, action, ctx);
  }
}

const fx = { shake: 0, hitStop: 0, flash: 0, particles: [] };
function burst(x, z, color, n = 12, speed = 0.16) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2;
    const v = speed * (0.4 + Math.random());
    fx.particles.push({ x, z, vx: Math.cos(a) * v, vz: Math.sin(a) * v, life: 1, color });
  }
}
const audio = {
  ctx: null,
  muted: false,
  unlock() { try { this.ctx ??= new (window.AudioContext || window.webkitAudioContext)(); this.ctx.resume(); } catch {} },
  blip(freq, dur = 0.08, type = 'square', gain = 0.05) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const v = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    v.gain.setValueAtTime(gain, t);
    v.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(v).connect(this.ctx.destination);
    o.start(t);
    o.stop(t + dur);
  },
};

function onEvent(e) {
  if (e.kind === 'pickup') { burst(e.x, e.z, PALETTE.spark, 10); audio.blip(660 + Math.min(e.combo, 12) * 35, 0.06, 'triangle'); }
  if (e.kind === 'hurt') { burst(e.x, e.z, PALETTE.rock, 20, 0.25); fx.shake = 12; fx.hitStop = 4; fx.flash = 1; audio.blip(150, 0.22, 'sawtooth', 0.07); }
  if (e.kind === 'dash') { burst(e.x, e.z, PALETTE.player, 8, 0.12); audio.blip(340, 0.09, 'triangle', 0.04); }
  if (e.kind === 'win' || e.kind === 'loss' || e.kind === 'timeout') {
    showEnd();
  }
}

function showEnd() {
  state.best = Math.max(state.best, state.score);
  coinsBank += state.coins;
  ui.title.textContent = state.result === 'win' ? T.win : T.loss;
  ui.sub.textContent = `${T.score} ${state.score} · ${T.best} ${state.best} · +${state.coins} Coins`;
  ui.btn.textContent = T.again;
  ui.card.hidden = false;
  if (GameBridge.isEnabled()) {
    ui.submitScoreBtn.disabled = false;
    ui.submitScoreBtn.textContent = 'Submit Verified Score';
    ui.submitScoreBtn.hidden = runSubmitted;
    void GameBridge.saveProgress({ level: state.result === 'win' ? 2 : 1, coins: coinsBank, payload: { bestScore: state.best } })
      .then(() => {
        ui.cloudNote.textContent = `Cloud save synced (${coinsBank} coins)`;
        ui.cloudNote.hidden = false;
      })
      .catch(() => null);
  }
}

const step = 1000 / L.meta.tickRate;
let acc = 0, last = performance.now(), frames = 0, fps = 0, fpsT = last;
function frame(now) {
  const dt = Math.min(100, now - last);
  last = now;
  frames++;
  if (now - fpsT > 1000) { fps = frames; frames = 0; fpsT = now; }
  if (running && !paused && !state.result) {
    acc += dt;
    while (acc >= step) {
      acc -= step;
      if (fx.hitStop > 0) { fx.hitStop--; continue; }
      send({ type: 'input', dx: heldDx() });
      ctx.tick++;
      ctx.now = (ctx.tick * 1000) / L.meta.tickRate;
      state = L.applyAction(state, null, { type: 'tick' }, ctx);
      for (const e of state.events) {
        if (e.id > lastEvent) { lastEvent = e.id; onEvent(e); }
      }
    }
  } else if (state.result && ui.card.hidden) {
    showEnd();
  }
  if (!state.result && lastEvent > (state.events.at(-1)?.id ?? 0)) lastEvent = 0;
  draw();
  requestAnimationFrame(frame);
}

function draw() {
  const p = state.players[state.selfId];
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = PALETTE.bg;
  g.fillRect(0, 0, canvas.width, canvas.height);
  const s = fx.shake > 0.3 ? fx.shake * dpr : 0;
  fx.shake *= 0.85;
  g.translate((Math.random() - 0.5) * s, (Math.random() - 0.5) * s);
  const grad = g.createLinearGradient(0, oy, 0, oy + L.config.H * scale);
  grad.addColorStop(0, PALETTE.bg2);
  grad.addColorStop(1, PALETTE.bg);
  g.fillStyle = grad;
  g.fillRect(ox, oy, L.config.W * scale, L.config.H * scale);

  for (const o of state.objects) {
    g.fillStyle = o.kind === 'spark' ? PALETTE.spark : PALETTE.rock;
    g.beginPath();
    if (o.kind === 'spark') {
      const r = 0.32 * scale * (1 + 0.14 * Math.sin(o.z * 4));
      g.moveTo(sx(o.x), sz(o.z) - r);
      g.lineTo(sx(o.x) + r * 0.65, sz(o.z));
      g.lineTo(sx(o.x), sz(o.z) + r);
      g.lineTo(sx(o.x) - r * 0.65, sz(o.z));
    } else {
      g.arc(sx(o.x), sz(o.z), 0.42 * scale, 0, Math.PI * 2);
    }
    g.fill();
  }
  const blink = state.tick < p.invulnerableUntil && (state.tick >> 2) % 2;
  if (!blink) {
    g.fillStyle = PALETTE.player;
    g.beginPath();
    g.roundRect(sx(p.x) - 0.45 * scale, sz(p.z) - 0.3 * scale, 0.9 * scale, 0.6 * scale, 0.18 * scale);
    g.fill();
  }
  for (const q of fx.particles) {
    q.x += q.vx; q.z += q.vz; q.vz += 0.006; q.life -= 0.03;
    g.globalAlpha = Math.max(0, q.life);
    g.fillStyle = q.color;
    g.fillRect(sx(q.x) - 3 * dpr, sz(q.z) - 3 * dpr, 6 * dpr, 6 * dpr);
  }
  fx.particles = fx.particles.filter(q => q.life > 0);
  g.globalAlpha = 1;
  if (fx.flash > 0) {
    g.fillStyle = `rgba(251,113,133,${fx.flash * 0.32})`;
    g.fillRect(0, 0, canvas.width, canvas.height);
    fx.flash *= 0.85;
  }
  const left = Math.max(0, Math.ceil((L.config.duration - (state.tick - state.startTick)) / L.meta.tickRate));
  ui.hud.textContent = `${'♥'.repeat(Math.max(0, p.lives))}  ${T.score} ${state.score}/${L.config.targetScore}  ${left}s`;
  if (debug) {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#4ade80';
    g.font = `${12 * dpr}px monospace`;
    g.fillText(`fps ${fps} tick ${state.tick}`, 8 * dpr, canvas.height - 8 * dpr);
  }
}

window.__omGame = {
  start: begin,
  getState: () => ({ ...state, rules: L.config }),
  getStats: () => ({ fps, tick: state.tick, entities: state.objects.length }),
  sendAction: a => { if (!running) begin(); send(a); },
  runSelfTests: async () => {
    const p = state.players[state.selfId];
    return [
      { name: 'playerBounds', passed: p.x >= 0.5 && p.x <= L.config.W - 0.5, expected: 'player inside arena', actual: p.x },
      { name: 'bridgeAvailable', passed: typeof GameBridge.ensureSession === 'function', expected: 'GameBridge ready', actual: GameBridge.getProvider() },
    ];
  },
  bridge: GameBridge,
};

ui.title.textContent = T.title;
ui.sub.textContent = T.goal;
ui.btn.textContent = T.start;
document.title = T.title;
document.documentElement.dataset.orientation = ORIENTATION;
if (new URLSearchParams(location.search).has('autostart')) begin();
requestAnimationFrame(frame);
