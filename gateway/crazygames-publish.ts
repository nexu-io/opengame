/**
 * CrazyGames HTML5 semi-automated publishing service.
 *
 * Compliant scope:
 * - Builds a clean multi-file CrazyGames-ready ZIP (no local dev launcher scripts, `index.html`
 *   at archive root, workspace assets bundled locally, large images and GLB textures WebP-optimized).
 * - Optionally injects a non-destructive HTML5 SDK v3 bridge into the exported ZIP when the game
 *   source has not yet integrated CrazyGames SDK v3 directly.
 * - Audits the real ZIP against official CrazyGames technical, SDK v3, monetization, external-host,
 *   and originality/rights guidelines, and prepares a ready-to-paste Developer Portal listing draft.
 * - Never automates login, CAPTCHAs, or uploads to developer.crazygames.com: the developer tests
 *   the verified ZIP in the official CrazyGames QA Tool and submits via their Developer Portal.
 */
import { spawn } from 'node:child_process';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { GameError, gameProjectsFor } from '../game-projects.ts';
import { zip } from '../scripts/zip.mjs';
import type { GameCard } from '../shared/game-contract.ts';
import {
  CRAZYGAMES_MEDIA_FILES,
  generateCrazyGamesMediaKit,
  scanCrazyGamesMediaDirectory,
  type CrazyGamesMediaKitResult,
} from './crazygames-media.ts';
import { buildPublishBundle, type StagedPublishFile } from './web-publish-bundle.ts';

export type CrazyGamesLaunchMode = 'full' | 'basic';
export type CrazyGamesStepKey = 'track' | 'adapt' | 'package' | 'qa_tool' | 'submit';
export type CrazyGamesConfirmStep = 'qa_tool' | 'submit' | 'portal_upload' | 'submitted';
export type CrazyGamesCanonicalConfirmStep = 'qa_tool' | 'submit';
export type CrazyGamesStepStatus = 'done' | 'todo' | 'blocked';
export type CrazyGamesProgressSaveMode = 'none' | 'local_storage' | 'sdk_data';
export type CrazyGamesRevealTarget = 'upload' | 'media' | 'root';

export const CRAZYGAMES_STEP_KEYS: readonly CrazyGamesStepKey[] = ['track', 'adapt', 'package', 'qa_tool', 'submit'];

export const CRAZYGAMES_SDK_V3_URL = 'https://sdk.crazygames.com/crazygames-sdk-v3.js';
export const CRAZYGAMES_QA_TOOL_URL = 'https://crazygames.com/preview';
export const CRAZYGAMES_PORTAL_URL = 'https://developer.crazygames.com/';
export const CRAZYGAMES_SUBMIT_URL = 'https://developer.crazygames.com/submit';
export const CRAZYGAMES_DOCS_URL = 'https://docs.crazygames.com/sdk/html5/intro/';

export const CRAZYGAMES_BASIC_MAX_BYTES = 50 * 1024 * 1024;
export const CRAZYGAMES_FULL_MAX_BYTES = 250 * 1024 * 1024;
export const CRAZYGAMES_INITIAL_RECOMMENDED_BYTES = 50 * 1024 * 1024;
export const CRAZYGAMES_MOBILE_RECOMMENDED_BYTES = 20 * 1024 * 1024;
export const CRAZYGAMES_MAX_FILES = 1500;
export const CRAZYGAMES_BRIDGE_FILE = 'crazygames-bridge.js';

const COLLECTION_MAX_BYTES = 300 * 1024 * 1024;
const COLLECTION_MAX_FILES = 2000;

export interface CrazyGamesCheck {
  id: string;
  /** English source key translated through `t()` in Studio. */
  label: string;
  /** English source key translated through `t(value, vars)` in Studio. */
  value: string;
  vars?: Record<string, string | number>;
  tone: 'ok' | 'warn' | 'fail';
}

export interface CrazyGamesSdkAudit {
  hasSdkScript: boolean;
  hasInit: boolean;
  hasLoadingLifecycle: boolean;
  hasGameplayLifecycle: boolean;
  hasMuteListener: boolean;
  hasAdCalls: boolean;
  bridgeInjected: boolean;
  missingRequired: string[];
}

export interface CrazyGamesPortalAnswers {
  gameEngine: 'HTML5';
  progressSave: CrazyGamesProgressSaveMode;
  supportsMobile: boolean;
  onlineMultiplayer: boolean;
  worksFullscreen: boolean;
  defaultLanguage: string | null;
  defaultLanguageIsEnglish: boolean;
}

export interface CrazyGamesListingDraft {
  title: string;
  shortDescription: string;
  description: string;
  controls: string;
  suggestedCategory: string;
  suggestedTags: string[];
  portalAnswers: CrazyGamesPortalAnswers;
  requiredMedia: {
    landscapeCover: { ratio: string; ready: boolean; path: string | null };
    portraitCover: { ratio: string; ready: boolean };
    squareCover: { ratio: string; ready: boolean };
    previewVideo: { ratio: string; ready: boolean };
  };
}

export interface CrazyGamesPersistedState {
  mode: CrazyGamesLaunchMode;
  modeConfirmed?: boolean;
  lastAudit?: {
    mode: CrazyGamesLaunchMode;
    readyForUpload: boolean;
    failedCount: number;
    warningCount: number;
    bridgeInjected: boolean;
    fileCount: number;
    bytes: number;
    limitBytes: number;
    checks: CrazyGamesCheck[];
    portalAnswers?: CrazyGamesPortalAnswers;
    at: string;
  };
  lastExport?: {
    fileName: string;
    relativePath: string;
    uploadDirRelativePath?: string;
    uploadDirPath?: string;
    bytes: number;
    limitBytes: number;
    fileCount: number;
    mode: CrazyGamesLaunchMode;
    bridgeInjected: boolean;
    failedChecks: number;
    warningChecks: number;
    checks: CrazyGamesCheck[];
    portalAnswers?: CrazyGamesPortalAnswers;
    at: string;
  };
  mediaKit?: CrazyGamesMediaKitResult;
  confirmed: Partial<Record<CrazyGamesCanonicalConfirmStep, string>>;
  updatedAt: string;
}

export interface CrazyGamesStatusPayload {
  gameId: string;
  mode: CrazyGamesLaunchMode;
  modeConfirmed: boolean;
  steps: Array<{ key: CrazyGamesStepKey; status: CrazyGamesStepStatus; at?: string; detail?: string }>;
  current: CrazyGamesStepKey | null;
  lastAudit: CrazyGamesPersistedState['lastAudit'] | null;
  lastExport: (NonNullable<CrazyGamesPersistedState['lastExport']> & { downloadUrl: string }) | null;
  mediaKit: CrazyGamesMediaKitResult | null;
  game: {
    id: string;
    title: string;
    description: string;
    controls: string;
    genre: GameCard['genre'];
    orientation?: GameCard['orientation'];
    source: GameCard['source'];
    remixOf: GameCard['remixOf'];
    cover?: GameCard['cover'];
  };
  progress: CrazyGamesPersistedState;
  listingDraft: CrazyGamesListingDraft;
  portalUrls: {
    qaTool: string;
    developerPortal: string;
    submitPortal: string;
    sdkDocs: string;
  };
}

export interface CrazyGamesInspectionReport {
  gameId: string;
  mode: CrazyGamesLaunchMode;
  fileName: string;
  bytes: number;
  limitBytes: number;
  fileCount: number;
  maxFiles: number;
  bridgeInjected: boolean;
  readyForUpload: boolean;
  failedCount: number;
  warningCount: number;
  checks: CrazyGamesCheck[];
  sdk: CrazyGamesSdkAudit;
  forbiddenSdks: string[];
  externalHosts: string[];
  unresolvedLocalRefs: string[];
  outboundLinks: string[];
  portalAnswers: CrazyGamesPortalAnswers;
  listingDraft: CrazyGamesListingDraft;
  downloadUrl: string;
  portalUrls: {
    qaTool: string;
    developerPortal: string;
    submitPortal: string;
    sdkDocs: string;
  };
  complianceNotes: string[];
  progress: CrazyGamesPersistedState;
}

export class CrazyGamesPublishError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const TEXT_SCAN_FILE = /\.(?:html?|css|m?js|cjs|json)$/i;
const JS_OR_HTML_FILE = /\.(?:html?|m?js|cjs)$/i;
const XML_NS_HOSTS = new Set(['www.w3.org', 'w3.org', 'schemas.openxmlformats.org']);
const CRAZYGAMES_ALLOWED_HOSTS = new Set(['sdk.crazygames.com', 'crazygames.com', 'www.crazygames.com']);

const FORBIDDEN_SDK_PATTERNS: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  { name: 'mraid.js', pattern: /\bmraid\.js\b|window\.mraid\b/i },
  { name: 'Google Ads / ExitAPI', pattern: /googlesyndication\.com|adsbygoogle|\bexitapi\.js\b/i },
  { name: 'Poki SDK', pattern: /game-cdn\.poki\.com|\bPokiSDK\b/i },
  { name: 'GameDistribution SDK', pattern: /html5\.api\.gamedistribution\.com|\bgdsdk\b/i },
  { name: 'Yandex Games SDK', pattern: /yandex\.ru\/games\/sdk|\bYaGames\b/i },
  { name: 'Facebook Instant Games SDK', pattern: /connect\.facebook\.net\/[^"']*fbinstant|\bFBInstant\b/i },
  { name: 'IronSource DAPI', pattern: /\bdapi\.js\b|\bdapi\.openStoreUrl\b/i },
];

const GENRE_TO_CRAZYGAMES_CATEGORY: Record<string, string> = {
  action: 'Action',
  arcade: 'Arcade',
  casual: 'Casual',
  'hyper-casual': 'Casual',
  hypercasual: 'Casual',
  puzzle: 'Puzzle',
  racing: 'Driving',
  driving: 'Driving',
  shooter: 'Shooting',
  fps: 'Shooting',
  platformer: 'Adventure',
  adventure: 'Adventure',
  rpg: 'Adventure',
  strategy: 'Strategy',
  towerdefense: 'Strategy',
  'tower-defense': 'Strategy',
  sports: 'Sports',
  simulation: 'Simulation',
  horror: 'Horror',
  clicker: 'Clicker',
  idle: 'Clicker',
};

const CRAZYGAMES_BRIDGE_SOURCE = `/* OpenMotion non-destructive CrazyGames HTML5 SDK v3 bridge. */
(function () {
  if (typeof window === 'undefined' || window.__omCrazyGamesBridgeLoaded) return;
  window.__omCrazyGamesBridgeLoaded = true;

  var trackedContexts = [];
  var mediaMutedSnapshot = typeof WeakMap === 'function' ? new WeakMap() : null;
  var mediaRefs = typeof WeakRef === 'function' && typeof Set === 'function' ? new Set() : null;
  var mediaFallback = !mediaRefs && typeof Set === 'function' ? new Set() : null;
  var mediaSeen = typeof WeakSet === 'function' ? new WeakSet() : null;
  var sdkReady = false;
  var loadingStopped = false;
  var gameplayActive = false;
  var audioMuted = false;
  var adInProgress = false;
  var lastHappytimeAt = 0;

  function syncMediaMute(el) {
    if (!el) return;
    if (audioMuted) {
      if (mediaMutedSnapshot && !mediaMutedSnapshot.has(el)) mediaMutedSnapshot.set(el, Boolean(el.muted));
      el.muted = true;
    } else if (mediaMutedSnapshot && mediaMutedSnapshot.has(el)) {
      el.muted = Boolean(mediaMutedSnapshot.get(el));
      mediaMutedSnapshot.delete(el);
    } else {
      el.muted = false;
    }
  }

  function trackMedia(el) {
    if (!el || typeof el !== 'object') return;
    if (mediaSeen) {
      if (!mediaSeen.has(el)) {
        mediaSeen.add(el);
        if (mediaRefs) mediaRefs.add(new WeakRef(el));
        else if (mediaFallback) mediaFallback.add(el);
      }
    } else if (mediaFallback) {
      mediaFallback.add(el);
    }
    if (audioMuted) syncMediaMute(el);
  }

  // Track detached new Audio() instances and HTMLMediaElement.play() calls so off-DOM SFX mute cleanly too.
  try {
    var MediaProto = typeof HTMLMediaElement !== 'undefined' ? HTMLMediaElement.prototype : null;
    if (MediaProto && typeof MediaProto.play === 'function' && !MediaProto.play.__omCgWrapped) {
      var nativePlay = MediaProto.play;
      var wrappedPlay = function () {
        trackMedia(this);
        return nativePlay.apply(this, arguments);
      };
      wrappedPlay.__omCgWrapped = true;
      MediaProto.play = wrappedPlay;
    }
  } catch (_) {}

  try {
    var NativeAudio = window.Audio;
    if (typeof NativeAudio === 'function' && !NativeAudio.__omCgWrapped) {
      var WrappedAudio = function () {
        var el = typeof Reflect === 'object' && typeof Reflect.construct === 'function'
          ? Reflect.construct(NativeAudio, arguments)
          : new NativeAudio(arguments[0]);
        trackMedia(el);
        return el;
      };
      WrappedAudio.prototype = NativeAudio.prototype;
      try { Object.setPrototypeOf(WrappedAudio, NativeAudio); } catch (_) {}
      WrappedAudio.__omCgWrapped = true;
      window.Audio = WrappedAudio;
    }
  } catch (_) {}

  // Track Web Audio contexts created by the game so CrazyGames muteAudio silences them cleanly.
  ['AudioContext', 'webkitAudioContext'].forEach(function (name) {
    var NativeCtx = window[name];
    if (typeof NativeCtx !== 'function' || NativeCtx.__omWrapped) return;
    function WrappedAudioContext() {
      var ctx = typeof Reflect === 'object' && typeof Reflect.construct === 'function'
        ? Reflect.construct(NativeCtx, arguments)
        : new NativeCtx(arguments[0]);
      trackedContexts.push(ctx);
      if (audioMuted && typeof ctx.suspend === 'function') {
        try { ctx.suspend().catch(function () {}); } catch (_) {}
      }
      return ctx;
    }
    WrappedAudioContext.prototype = NativeCtx.prototype;
    WrappedAudioContext.__omWrapped = true;
    try { window[name] = WrappedAudioContext; } catch (_) {}
  });

  function applyMute(muted) {
    audioMuted = Boolean(muted);
    var visited = typeof Set === 'function' ? new Set() : null;
    var applyOne = function (el) {
      if (!el) return;
      if (visited) {
        if (visited.has(el)) return;
        visited.add(el);
      }
      try { syncMediaMute(el); } catch (_) {}
    };
    try {
      if (document && typeof document.querySelectorAll === 'function') {
        document.querySelectorAll('audio, video').forEach(applyOne);
      }
    } catch (_) {}
    if (mediaRefs) {
      mediaRefs.forEach(function (ref) {
        var el = ref.deref();
        if (!el) { mediaRefs.delete(ref); return; }
        applyOne(el);
      });
    } else if (mediaFallback) {
      mediaFallback.forEach(applyOne);
    }
    trackedContexts.forEach(function (ctx) {
      try {
        if (audioMuted && ctx.state === 'running' && typeof ctx.suspend === 'function') {
          ctx.suspend().catch(function () {});
        } else if (!audioMuted && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
          ctx.resume().catch(function () {});
        }
      } catch (_) {}
    });
    try {
      if (window.__omGame && typeof window.__omGame.setMuted === 'function') {
        window.__omGame.setMuted(audioMuted);
      }
    } catch (_) {}
    try {
      window.dispatchEvent(new CustomEvent('crazygames:mute', { detail: { muted: audioMuted } }));
    } catch (_) {}
  }

  function getSdk() {
    return window.CrazyGames && window.CrazyGames.SDK ? window.CrazyGames.SDK : null;
  }

  function safeCall(fn) {
    try { fn(); } catch (_) {}
  }

  function gameplayStart() {
    if (gameplayActive || adInProgress) return;
    gameplayActive = true;
    var sdk = getSdk();
    if (sdkReady && sdk && sdk.game && typeof sdk.game.gameplayStart === 'function') {
      safeCall(function () { sdk.game.gameplayStart(); });
    }
  }

  function gameplayStop() {
    if (!gameplayActive) return;
    gameplayActive = false;
    var sdk = getSdk();
    if (sdkReady && sdk && sdk.game && typeof sdk.game.gameplayStop === 'function') {
      safeCall(function () { sdk.game.gameplayStop(); });
    }
  }

  function happytime() {
    var now = Date.now();
    if (now - lastHappytimeAt < 15000) return;
    lastHappytimeAt = now;
    var sdk = getSdk();
    if (sdkReady && sdk && sdk.game && typeof sdk.game.happytime === 'function') {
      safeCall(function () { sdk.game.happytime(); });
    }
  }

  function stopLoading() {
    if (loadingStopped) return;
    loadingStopped = true;
    var sdk = getSdk();
    if (sdkReady && sdk && sdk.game && typeof sdk.game.loadingStop === 'function') {
      safeCall(function () { sdk.game.loadingStop(); });
    }
  }

  function requestAd(type, callbacks) {
    var cb = callbacks || {};
    var sdk = getSdk();
    if (!sdkReady || !sdk || !sdk.ad || typeof sdk.ad.requestAd !== 'function') {
      if (typeof cb.adFinished === 'function') safeCall(cb.adFinished);
      return;
    }
    var wasActive = gameplayActive;
    var wasMuted = audioMuted;
    adInProgress = true;
    gameplayStop();
    applyMute(true);
    try {
      sdk.ad.requestAd(type === 'rewarded' ? 'rewarded' : 'midgame', {
        adStarted: function () {
          if (typeof cb.adStarted === 'function') safeCall(cb.adStarted);
        },
        adFinished: function () {
          adInProgress = false;
          applyMute(wasMuted || Boolean(sdk.game && sdk.game.settings && sdk.game.settings.muteAudio));
          if (wasActive) gameplayStart();
          if (typeof cb.adFinished === 'function') safeCall(cb.adFinished);
        },
        adError: function (error) {
          adInProgress = false;
          applyMute(wasMuted || Boolean(sdk.game && sdk.game.settings && sdk.game.settings.muteAudio));
          if (wasActive) gameplayStart();
          if (typeof cb.adError === 'function') safeCall(function () { cb.adError(error); });
        },
      });
    } catch (error) {
      adInProgress = false;
      applyMute(wasMuted);
      if (wasActive) gameplayStart();
      if (typeof cb.adError === 'function') safeCall(function () { cb.adError(error); });
    }
  }

  // Prevent Arrow keys and Space from scrolling the CrazyGames host frame.
  window.addEventListener('keydown', function (event) {
    var tag = event.target && event.target.tagName ? String(event.target.tagName).toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (event.target && event.target.isContentEditable)) return;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', ' '].indexOf(event.key) !== -1 || event.code === 'Space') {
      event.preventDefault();
    }
  }, { passive: false });

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) gameplayStop();
  });

  var readyPromise = (function initSdk() {
    var sdk = getSdk();
    if (!sdk || typeof sdk.init !== 'function') return Promise.resolve(false);
    return Promise.resolve()
      .then(function () { return sdk.init(); })
      .then(function () {
        sdkReady = true;
        if (sdk.game && typeof sdk.game.loadingStart === 'function' && !loadingStopped) {
          safeCall(function () { sdk.game.loadingStart(); });
        }
        if (sdk.game && sdk.game.settings && typeof sdk.game.settings.muteAudio === 'boolean') {
          applyMute(sdk.game.settings.muteAudio);
        }
        if (sdk.game && typeof sdk.game.addSettingsChangeListener === 'function') {
          safeCall(function () {
            sdk.game.addSettingsChangeListener(function (settings) {
              if (settings && typeof settings.muteAudio === 'boolean') applyMute(settings.muteAudio);
            });
          });
        }
        if (document.readyState === 'complete') stopLoading();
        if (gameplayActive && sdk.game && typeof sdk.game.gameplayStart === 'function') {
          safeCall(function () { sdk.game.gameplayStart(); });
        }
        return true;
      })
      .catch(function () { return false; });
  })();

  if (document.readyState === 'complete') {
    stopLoading();
  } else {
    window.addEventListener('load', stopLoading, { once: true });
  }

  // Observe OpenGame's standard window.__omGame.getState() lifecycle when available, with interaction fallback.
  var ACTIVE_PHASES = { playing: 1, running: 1, active: 1, gameplay: 1, ingame: 1 };
  var INACTIVE_PHASES = { menu: 1, title: 1, ready: 1, idle: 1, paused: 1, pause: 1, over: 1, gameover: 1, game_over: 1, won: 1, win: 1, lost: 1, lose: 1, victory: 1, defeat: 1, ended: 1 };
  var VICTORY_PHASES = { won: 1, win: 1, victory: 1 };
  var lastPhase = '';

  function syncOmGamePhase() {
    if (!window.__omGame || typeof window.__omGame.getState !== 'function') return false;
    try {
      var state = window.__omGame.getState();
      var phase = state && typeof state.phase === 'string' ? state.phase.toLowerCase().trim() : '';
      if (!phase || phase === lastPhase) return true;
      lastPhase = phase;
      if (ACTIVE_PHASES[phase]) gameplayStart();
      else if (INACTIVE_PHASES[phase]) {
        gameplayStop();
        if (VICTORY_PHASES[phase]) happytime();
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  window.setInterval(syncOmGamePhase, 400);

  function fallbackStart() {
    if (syncOmGamePhase()) return;
    if (!document.hidden) gameplayStart();
  }
  window.addEventListener('pointerdown', fallbackStart, { passive: true });
  window.addEventListener('keydown', fallbackStart, { passive: true });

  window.__omCrazyGames = {
    ready: readyPromise,
    gameplayStart: gameplayStart,
    gameplayStop: gameplayStop,
    happytime: happytime,
    requestAd: requestAd,
    isMuted: function () { return audioMuted; },
  };
})();
`;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function crazyGamesSlug(title: string | undefined, gameId: string): string {
  const ascii = (title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return ascii || `game-${gameId.slice(0, 8)}`;
}

export function normalizeLaunchMode(value: unknown): CrazyGamesLaunchMode {
  if (value === 'basic' || value === 'Basic Launch (Soft Launch)') return 'basic';
  return 'full';
}

function detectSdkHooks(files: readonly StagedPublishFile[]): Omit<CrazyGamesSdkAudit, 'bridgeInjected' | 'missingRequired'> {
  let hasSdkScript = false;
  let hasInit = false;
  let hasLoadingLifecycle = false;
  let hasGameplayLifecycle = false;
  let hasMuteListener = false;
  let hasAdCalls = false;

  for (const file of files) {
    if (!JS_OR_HTML_FILE.test(file.file)) continue;
    const text = file.data.toString('utf8');
    if (/sdk\.crazygames\.com\/crazygames-sdk-v3\.js/i.test(text)) hasSdkScript = true;
    if (/CrazyGames\s*\.\s*SDK\s*\.\s*init\s*\(|\bsdk\s*\.\s*init\s*\(/i.test(text) && /CrazyGames/i.test(text)) hasInit = true;
    if (/\bloadingStart\s*\(/.test(text) && /\bloadingStop\s*\(/.test(text)) hasLoadingLifecycle = true;
    if (/\bgameplayStart\s*\(/.test(text) && /\bgameplayStop\s*\(/.test(text)) hasGameplayLifecycle = true;
    if (/\bmuteAudio\b/.test(text) && /\baddSettingsChangeListener\s*\(/.test(text)) hasMuteListener = true;
    if (/\brequestAd\s*\(/.test(text)) hasAdCalls = true;
  }

  return { hasSdkScript, hasInit, hasLoadingLifecycle, hasGameplayLifecycle, hasMuteListener, hasAdCalls };
}

/**
 * Non-destructively injects the official CrazyGames SDK v3 script tag, responsive viewport tag
 * (when missing), and the OpenMotion CrazyGames SDK v3 bridge into an in-memory staged file list.
 * Never touches source files on disk.
 */
export function injectCrazyGamesBridge(
  files: readonly StagedPublishFile[],
  options: { mode: CrazyGamesLaunchMode; includeBridge: boolean },
): { files: StagedPublishFile[]; bridgeInjected: boolean; sdkScriptInjected: boolean; viewportInjected: boolean } {
  const entryIndex = files.findIndex(item => item.file.toLowerCase() === 'index.html');
  if (entryIndex === -1) {
    return { files: [...files], bridgeInjected: false, sdkScriptInjected: false, viewportInjected: false };
  }

  const existing = detectSdkHooks(files);
  const alreadyHasNativeSdk = existing.hasSdkScript && existing.hasInit && existing.hasGameplayLifecycle && existing.hasMuteListener;
  const needsBridge = options.includeBridge && !alreadyHasNativeSdk;
  const needsSdkScript = needsBridge && !existing.hasSdkScript;

  let html = files[entryIndex].data.toString('utf8');
  const needsViewport = !/<meta\b[^>]*name\s*=\s*["']viewport["']/i.test(html);

  const headInjections: string[] = [];
  if (needsViewport) {
    headInjections.push('<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">');
  }
  if (needsSdkScript) {
    headInjections.push(`<script src="${CRAZYGAMES_SDK_V3_URL}"></script>`);
  }
  if (needsBridge && !files.some(item => item.file.toLowerCase() === CRAZYGAMES_BRIDGE_FILE)) {
    headInjections.push(`<script src="./${CRAZYGAMES_BRIDGE_FILE}"></script>`);
  }

  if (headInjections.length === 0) {
    return { files: [...files], bridgeInjected: false, sdkScriptInjected: false, viewportInjected: false };
  }

  const block = `\n  ${headInjections.join('\n  ')}\n`;
  if (/<head\b[^>]*>/i.test(html)) {
    html = html.replace(/<head\b[^>]*>/i, match => `${match}${block}`);
  } else if (/<html\b[^>]*>/i.test(html)) {
    html = html.replace(/<html\b[^>]*>/i, match => `${match}<head>${block}</head>`);
  } else {
    html = `${block}${html}`;
  }

  const nextFiles = files.map((item, idx) => (idx === entryIndex ? { file: item.file, data: Buffer.from(html, 'utf8') } : item));
  if (needsBridge && !nextFiles.some(item => item.file.toLowerCase() === CRAZYGAMES_BRIDGE_FILE)) {
    nextFiles.push({ file: CRAZYGAMES_BRIDGE_FILE, data: Buffer.from(CRAZYGAMES_BRIDGE_SOURCE, 'utf8') });
    nextFiles.sort((a, b) => a.file.localeCompare(b.file));
  }

  return {
    files: nextFiles,
    bridgeInjected: needsBridge,
    sdkScriptInjected: needsSdkScript,
    viewportInjected: needsViewport,
  };
}

function truncateShortDescription(text: string, maxLen = 155): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen - 1);
  const boundary = sliced.lastIndexOf(' ');
  const trimmed = (boundary > Math.floor(maxLen * 0.6) ? sliced.slice(0, boundary) : sliced).replace(/[,;:\-–—\s]+$/, '');
  return `${trimmed}…`;
}

type CrazyGamesListingGame = Pick<GameCard, 'id' | 'title' | 'description' | 'controls' | 'genre' | 'style' | 'setting' | 'orientation' | 'cover' | 'multiplayer'> & {
  i18n?: GameCard['i18n'];
};

function pickEnglishGameText(game: CrazyGamesListingGame): { title: string; description: string; controls: string } {
  const en = game.i18n?.en ?? game.i18n?.['en-US'];
  return {
    title: (en?.title || game.title || 'Untitled HTML5 Game').trim(),
    description: (en?.description || game.description || '').trim(),
    controls: (en?.controls || game.controls || '').trim(),
  };
}

function defaultPortalAnswers(game: Pick<GameCard, 'orientation' | 'multiplayer'>): CrazyGamesPortalAnswers {
  return {
    gameEngine: 'HTML5',
    progressSave: 'none',
    supportsMobile: game.orientation === 'portrait',
    onlineMultiplayer: Boolean(game.multiplayer),
    worksFullscreen: true,
    defaultLanguage: null,
    defaultLanguageIsEnglish: true,
  };
}

function buildListingDraft(
  game: CrazyGamesListingGame,
  hasTrailer: boolean,
  portalAnswers?: CrazyGamesPortalAnswers,
): CrazyGamesListingDraft {
  const picked = pickEnglishGameText(game);
  const title = picked.title;
  const rawDescription = picked.description;
  const shortDescription = rawDescription
    ? truncateShortDescription(rawDescription, 155)
    : `Play ${title} instantly in your browser — fast HTML5 gameplay with zero download required.`;
  const description = rawDescription || shortDescription;
  const controls = picked.controls || 'Mouse / Touch or Arrow keys / WASD and Space to play.';
  const genreKey = (game.genre || '').toLowerCase().trim();
  const suggestedCategory = GENRE_TO_CRAZYGAMES_CATEGORY[genreKey] ?? 'Arcade';
  const resolvedAnswers = portalAnswers ?? defaultPortalAnswers(game);

  // CrazyGames Developer Portal enforces MAX. 5 tags (starting with 1 Player / Multiplayer).
  const tagSet = new Set<string>([game.multiplayer ? 'Multiplayer' : '1 Player']);
  if (suggestedCategory) tagSet.add(suggestedCategory);
  if (game.style && /3d/i.test(game.style)) tagSet.add('3D');
  else if (game.style && /pixel/i.test(game.style)) tagSet.add('Pixel');
  if (game.setting && game.setting.trim()) {
    const cleanSetting = game.setting.trim().replace(/^./, ch => ch.toUpperCase());
    tagSet.add(cleanSetting);
  }
  if (resolvedAnswers.supportsMobile) tagSet.add('Mobile');
  if (tagSet.size < 4) tagSet.add('Arcade');
  if (tagSet.size < 5) tagSet.add('HTML5');

  return {
    title,
    shortDescription,
    description,
    controls,
    suggestedCategory,
    suggestedTags: [...tagSet].slice(0, 5),
    portalAnswers: resolvedAnswers,
    requiredMedia: {
      landscapeCover: { ratio: '16:9 (1920x1080)', ready: Boolean(game.cover), path: game.cover ?? null },
      portraitCover: { ratio: '2:3 (800x1200)', ready: false },
      squareCover: { ratio: '1:1 (800x800)', ready: false },
      previewVideo: { ratio: '16:9 & 2:3 MP4', ready: hasTrailer },
    },
  };
}

/**
 * Pure, deterministic CrazyGames preflight compliance audit over the exact files packaged in the ZIP.
 */
export function inspectCrazyGamesBundle(input: {
  files: readonly StagedPublishFile[];
  zipBytes: number;
  mode: CrazyGamesLaunchMode;
  bridgeInjected: boolean;
  game: CrazyGamesListingGame & Pick<GameCard, 'source' | 'remixOf'>;
  hasTrailer?: boolean;
  progress?: CrazyGamesPersistedState;
}): CrazyGamesInspectionReport {
  const { files, zipBytes, mode, bridgeInjected, game } = input;
  const limitBytes = mode === 'basic' ? CRAZYGAMES_BASIC_MAX_BYTES : CRAZYGAMES_FULL_MAX_BYTES;
  const limitMb = Math.round(limitBytes / (1024 * 1024));
  const entry = files.find(item => item.file.toLowerCase() === 'index.html');
  const entryHtml = entry ? entry.data.toString('utf8') : '';

  const sdkHooks = detectSdkHooks(files);
  const missingRequired: string[] = [];
  if (!sdkHooks.hasSdkScript) missingRequired.push('crazygames-sdk-v3.js');
  if (!sdkHooks.hasInit) missingRequired.push('SDK.init()');
  if (!sdkHooks.hasGameplayLifecycle) missingRequired.push('gameplayStart/gameplayStop');
  if (!sdkHooks.hasMuteListener) missingRequired.push('muteAudio listener');

  const sdk: CrazyGamesSdkAudit = {
    ...sdkHooks,
    bridgeInjected,
    missingRequired,
  };

  const forbiddenSet = new Set<string>();
  const externalHostSet = new Set<string>();
  const unresolvedLocalSet = new Set<string>();
  const outboundLinkSet = new Set<string>();
  const hasViewportMeta = /<meta\b[^>]*name\s*=\s*["']viewport["']/i.test(entryHtml);
  let hasScrollLock = false;
  let usesSdkData = false;
  let usesLocalStorage = false;
  let hasTouchControls = game.orientation === 'portrait';
  const htmlLangMatch = entryHtml.match(/<html\b[^>]*\blang\s*=\s*["']([a-zA-Z0-9-]+)["']/i);
  let detectedLang: string | null = htmlLangMatch ? htmlLangMatch[1] : null;

  for (const file of files) {
    if (!TEXT_SCAN_FILE.test(file.file)) continue;
    const text = file.data.toString('utf8');

    for (const rule of FORBIDDEN_SDK_PATTERNS) {
      if (rule.pattern.test(text)) forbiddenSet.add(rule.name);
    }

    if (/(?:https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?|\/(?:motion-api|api)\/(?:assets|games|design)\/)/i.test(text)) {
      const localMatches = text.match(/(?:https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?[^\s"'`<>)]*|\/(?:motion-api|api)\/(?:assets|games|design)\/[^\s"'`<>)]*)/gi) ?? [];
      for (const hit of localMatches.slice(0, 5)) unresolvedLocalSet.add(hit);
    }

    if (/\.html?$/i.test(file.file)) {
      for (const match of text.matchAll(/\b(?:src|href)\s*=\s*["'](https?:\/\/[^"']+)["']/gi)) {
        try {
          const parsed = new URL(match[1]);
          if (CRAZYGAMES_ALLOWED_HOSTS.has(parsed.hostname) || XML_NS_HOSTS.has(parsed.hostname)) continue;
          const before = text.slice(Math.max(0, (match.index ?? 0) - 200), match.index ?? 0);
          if (/<a\b[^>]*$/i.test(before)) {
            outboundLinkSet.add(parsed.hostname);
          } else {
            externalHostSet.add(parsed.hostname);
          }
        } catch {
          externalHostSet.add(match[1]);
        }
      }
      for (const match of text.matchAll(/<a\b[^>]*\bhref\s*=\s*["'](https?:\/\/[^"']+)["']/gi)) {
        try {
          const parsed = new URL(match[1]);
          if (!CRAZYGAMES_ALLOWED_HOSTS.has(parsed.hostname)) outboundLinkSet.add(parsed.hostname);
        } catch {
          outboundLinkSet.add(match[1]);
        }
      }
    }

    if (JS_OR_HTML_FILE.test(file.file)) {
      for (const match of text.matchAll(/\bwindow\.open\s*\(\s*["'](https?:\/\/[^"']+)["']/gi)) {
        try {
          const parsed = new URL(match[1]);
          if (!CRAZYGAMES_ALLOWED_HOSTS.has(parsed.hostname)) outboundLinkSet.add(parsed.hostname);
        } catch {
          outboundLinkSet.add(match[1]);
        }
      }
      if (/preventDefault\s*\(/.test(text) && /(?:ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Space|32|37|38|39|40)/.test(text)) {
        hasScrollLock = true;
      }
      if (file.file.toLowerCase() !== CRAZYGAMES_BRIDGE_FILE) {
        if (/CrazyGames\s*\.\s*SDK\s*\.\s*data\b/i.test(text)) usesSdkData = true;
        if (/\blocalStorage\s*\.\s*(?:setItem|getItem)\s*\(/i.test(text)) usesLocalStorage = true;
        if (/\b(?:touchstart|touchend|touchmove|pointerdown|ontouchstart)\b/i.test(text)) hasTouchControls = true;
        if (!detectedLang) {
          const jsLang = text.match(/\blang\s*:\s*['"]([a-z]{2}(?:-[A-Za-z]{2,4})?)['"]/);
          if (jsLang) detectedLang = jsLang[1];
        }
      }
    } else if (/\.css$/i.test(file.file)) {
      if (/\btouch-action\s*:/i.test(text)) hasTouchControls = true;
    }
  }

  const defaultLanguageIsEnglish = !detectedLang || /^en(?:$|[-_])/i.test(detectedLang);
  const portalAnswers: CrazyGamesPortalAnswers = {
    gameEngine: 'HTML5',
    progressSave: usesSdkData ? 'sdk_data' : usesLocalStorage ? 'local_storage' : 'none',
    supportsMobile: hasTouchControls,
    onlineMultiplayer: Boolean(game.multiplayer),
    worksFullscreen: true,
    defaultLanguage: detectedLang,
    defaultLanguageIsEnglish,
  };

  const forbiddenSdks = [...forbiddenSet];
  const externalHosts = [...externalHostSet];
  const unresolvedLocalRefs = [...unresolvedLocalSet];
  const outboundLinks = [...outboundLinkSet];

  const checks: CrazyGamesCheck[] = [];

  // 1. Package size check
  if (zipBytes > limitBytes) {
    checks.push({
      id: 'size',
      label: 'Package size',
      value: '{size} of {limit} MB',
      vars: { size: formatBytes(zipBytes), limit: limitMb },
      tone: 'fail',
    });
  } else if (zipBytes > CRAZYGAMES_INITIAL_RECOMMENDED_BYTES) {
    checks.push({
      id: 'size',
      label: 'Package size',
      value: '{size} of {limit} MB (initial download should stay under 50 MB)',
      vars: { size: formatBytes(zipBytes), limit: limitMb },
      tone: 'warn',
    });
  } else if (zipBytes > CRAZYGAMES_MOBILE_RECOMMENDED_BYTES) {
    checks.push({
      id: 'size',
      label: 'Package size',
      value: '{size} of {limit} MB (under 20 MB recommended for mobile)',
      vars: { size: formatBytes(zipBytes), limit: limitMb },
      tone: 'warn',
    });
  } else {
    checks.push({
      id: 'size',
      label: 'Package size',
      value: '{size} of {limit} MB',
      vars: { size: formatBytes(zipBytes), limit: limitMb },
      tone: 'ok',
    });
  }

  // 2. Entry HTML check
  checks.push(entry
    ? { id: 'entry', label: 'Entry', value: 'index.html at the root of the zip', tone: 'ok' }
    : { id: 'entry', label: 'Entry', value: 'Missing index.html at the root of the zip', tone: 'fail' });

  // 3. File count check (<= 1,500 files)
  checks.push({
    id: 'file-count',
    label: 'File count',
    value: '{count} of {limit} files',
    vars: { count: files.length, limit: CRAZYGAMES_MAX_FILES },
    tone: files.length <= CRAZYGAMES_MAX_FILES ? 'ok' : 'fail',
  });

  // 4. CrazyGames SDK v3 check
  if (mode === 'full') {
    if (missingRequired.length === 0) {
      checks.push({
        id: 'sdk-v3',
        label: 'CrazyGames SDK v3',
        value: bridgeInjected
          ? 'SDK v3 bridge bundled (lifecycle & audio mute wired)'
          : 'SDK v3 integrated in game source',
        tone: 'ok',
      });
    } else {
      checks.push({
        id: 'sdk-v3',
        label: 'CrazyGames SDK v3',
        value: 'Missing SDK v3 hooks: {missing}',
        vars: { missing: missingRequired.join(', ') },
        tone: 'fail',
      });
    }
  } else {
    checks.push(missingRequired.length === 0
      ? { id: 'sdk-v3', label: 'CrazyGames SDK v3', value: 'SDK v3 integrated in game source', tone: 'ok' }
      : { id: 'sdk-v3', label: 'CrazyGames SDK v3', value: 'Optional for Basic Launch; required for Full Launch and ad revenue', tone: 'warn' });
  }

  // 5. Forbidden third-party ad / rival portal SDKs
  checks.push(forbiddenSdks.length
    ? { id: 'third-party-ads', label: 'Third-party ads', value: 'Forbidden SDK found: {found}', vars: { found: forbiddenSdks.join(', ') }, tone: 'fail' }
    : { id: 'third-party-ads', label: 'Third-party ads', value: 'None', tone: 'ok' });

  // 6. External & unresolved local resources
  if (unresolvedLocalRefs.length) {
    checks.push({
      id: 'external-resources',
      label: 'External resources',
      value: 'Unresolved local API reference(s): {hosts}',
      vars: { hosts: unresolvedLocalRefs.slice(0, 2).join(', ') },
      tone: 'fail',
    });
  } else if (externalHosts.length) {
    checks.push({
      id: 'external-resources',
      label: 'External resources',
      value: 'Still loads from {hosts}',
      vars: { hosts: externalHosts.join(', ') },
      tone: 'warn',
    });
  } else {
    checks.push({
      id: 'external-resources',
      label: 'External resources',
      value: sdk.hasSdkScript ? 'None besides CrazyGames SDK' : 'None',
      tone: 'ok',
    });
  }

  // 7. Outbound promotional links
  checks.push(outboundLinks.length
    ? { id: 'outbound-links', label: 'Outbound links', value: '{count} external link(s) found; remove unapproved promo links', vars: { count: outboundLinks.length }, tone: 'warn' }
    : { id: 'outbound-links', label: 'Outbound links', value: 'None', tone: 'ok' });

  // 8. Responsive viewport & keyboard scroll lock
  const uxMissing: string[] = [];
  if (!hasViewportMeta) uxMissing.push('viewport meta');
  if (!hasScrollLock) uxMissing.push('arrow/Space scroll lock');
  checks.push(uxMissing.length === 0
    ? { id: 'viewport-keys', label: 'Viewport & keys', value: 'Responsive viewport and key scroll lock ready', tone: 'ok' }
    : { id: 'viewport-keys', label: 'Viewport & keys', value: 'Missing {missing}', vars: { missing: uxMissing.join(', ') }, tone: 'warn' });

  // 9. Default language check (CrazyGames requires English by default)
  if (!defaultLanguageIsEnglish && detectedLang) {
    checks.push({
      id: 'default-language',
      label: 'Default language',
      value: 'Defaults to {lang}; CrazyGames requires English as the default language',
      vars: { lang: detectedLang },
      tone: 'warn',
    });
  } else {
    checks.push({
      id: 'default-language',
      label: 'Default language',
      value: 'English default ready',
      tone: 'ok',
    });
  }

  // 10. Originality & commercial rights guardrail
  const isTemplateDerived = game.source === 'template' || Boolean(game.remixOf);
  checks.push(isTemplateDerived
    ? { id: 'rights', label: 'Originality & rights', value: 'Derived from a template; verify commercial rights and original edits before submitting', tone: 'warn' }
    : { id: 'rights', label: 'Originality & rights', value: 'Confirm commercial rights for all assets and PEGI 12 compliance', tone: 'ok' });

  const failedCount = checks.filter(check => check.tone === 'fail').length;
  const warningCount = checks.filter(check => check.tone === 'warn').length;
  const preferredTitle = pickEnglishGameText(game).title;
  const slug = crazyGamesSlug(preferredTitle, game.id);
  const fileName = `${slug}-crazygames.zip`;
  const bridgeParam = bridgeInjected ? '1' : '0';

  const progress: CrazyGamesPersistedState = input.progress ?? {
    mode,
    confirmed: {},
    updatedAt: new Date().toISOString(),
  };

  return {
    gameId: game.id,
    mode,
    fileName,
    bytes: zipBytes,
    limitBytes,
    fileCount: files.length,
    maxFiles: CRAZYGAMES_MAX_FILES,
    bridgeInjected,
    readyForUpload: failedCount === 0,
    failedCount,
    warningCount,
    checks,
    sdk,
    forbiddenSdks,
    externalHosts,
    unresolvedLocalRefs,
    outboundLinks,
    portalAnswers,
    listingDraft: buildListingDraft(game, Boolean(input.hasTrailer), portalAnswers),
    downloadUrl: `/motion-api/publish/crazygames/export/${encodeURIComponent(game.id)}?mode=${mode}&bridge=${bridgeParam}`,
    portalUrls: {
      qaTool: CRAZYGAMES_QA_TOOL_URL,
      developerPortal: CRAZYGAMES_PORTAL_URL,
      submitPortal: CRAZYGAMES_SUBMIT_URL,
      sdkDocs: CRAZYGAMES_DOCS_URL,
    },
    complianceNotes: [
      'AI-assisted games are allowed on CrazyGames and go through the same Basic Launch (7–21 day soft launch) and Full Launch QA process as all HTML5 games.',
      'Developers must hold commercial rights/licenses for all code, art, and audio; unedited templates or asset flips are rejected.',
      'Content must remain within PEGI 12 and contain no third-party ad networks or unapproved external links.',
      'CrazyGames provides no public upload API and rejects .zip archives in its Submit upload box; drag the extracted files and folders from publish/crazygames/upload/ directly into developer.crazygames.com/submit.',
    ],
    progress,
  };
}

async function fileInfo(file: string) {
  try { return await lstat(file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}

function normalizeConfirmStep(step: unknown): CrazyGamesCanonicalConfirmStep | null {
  if (step === 'qa_tool' || step === 'submit') return step;
  if (step === 'portal_upload' || step === 'submitted') return 'submit';
  return null;
}

function deriveStatusSteps(state: CrazyGamesPersistedState): {
  steps: Array<{ key: CrazyGamesStepKey; status: CrazyGamesStepStatus; at?: string; detail?: string }>;
  current: CrazyGamesStepKey | null;
} {
  const audit = state.lastAudit;
  const exp = state.lastExport;
  const adaptStatus: CrazyGamesStepStatus = audit
    ? (audit.readyForUpload ? 'done' : 'blocked')
    : exp
      ? (exp.failedChecks === 0 ? 'done' : 'blocked')
      : 'todo';
  const packageStatus: CrazyGamesStepStatus = exp
    ? (exp.failedChecks === 0 ? 'done' : 'blocked')
    : 'todo';
  const steps: Array<{ key: CrazyGamesStepKey; status: CrazyGamesStepStatus; at?: string; detail?: string }> = [
    { key: 'track', status: state.modeConfirmed ? 'done' : 'todo', ...(state.modeConfirmed ? { detail: state.mode } : {}) },
    {
      key: 'adapt',
      status: adaptStatus,
      ...(audit?.at ? { at: audit.at } : exp?.at ? { at: exp.at } : {}),
      ...(adaptStatus === 'blocked' ? { detail: `${audit?.failedCount ?? exp?.failedChecks ?? 1} check(s) failed` } : {}),
    },
    {
      key: 'package',
      status: packageStatus,
      ...(exp?.at ? { at: exp.at, detail: exp.fileName } : {}),
    },
    { key: 'qa_tool', status: state.confirmed.qa_tool ? 'done' : 'todo', ...(state.confirmed.qa_tool ? { at: state.confirmed.qa_tool } : {}) },
    { key: 'submit', status: state.confirmed.submit ? 'done' : 'todo', ...(state.confirmed.submit ? { at: state.confirmed.submit } : {}) },
  ];
  const current = steps.find(item => item.status !== 'done')?.key ?? null;
  return { steps, current };
}

function defaultRevealDirectory(directory: string): void {
  const command = process.platform === 'darwin'
    ? '/usr/bin/open'
    : process.platform === 'win32'
      ? 'explorer.exe'
      : 'xdg-open';
  const child = spawn(command, [directory], { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => {});
  child.unref();
}

async function writeUploadDirectory(uploadDir: string, files: readonly StagedPublishFile[]): Promise<void> {
  const parent = path.dirname(uploadDir);
  await mkdir(parent, { mode: 0o700, recursive: true });
  const staging = path.join(parent, `.upload-${randomUUID()}`);
  const stagingResolved = path.resolve(staging);
  try {
    await mkdir(staging, { mode: 0o700, recursive: true });
    for (const item of files) {
      const normalized = item.file.replace(/\\/g, '/').replace(/^\/+/, '');
      if (!normalized || normalized.split('/').some(seg => seg === '..' || seg === '.')) continue;
      const dest = path.resolve(staging, normalized);
      if (!dest.startsWith(`${stagingResolved}${path.sep}`)) continue;
      await mkdir(path.dirname(dest), { mode: 0o700, recursive: true });
      await writeFile(dest, item.data, { mode: 0o644 });
    }
    await rm(uploadDir, { recursive: true, force: true });
    await rename(staging, uploadDir);
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

export interface CrazyGamesHttpContext {
  playUrlFor?: (gameId: string) => string;
  runtimeRoot?: string;
}

const services = new Map<string, CrazyGamesPublish>();

export class CrazyGamesPublish {
  private workspace: string;
  private openDirectory: (directory: string) => void;
  constructor(workspace: string, options?: { openDirectory?: (directory: string) => void }) {
    this.workspace = path.resolve(workspace);
    this.openDirectory = options?.openDirectory ?? defaultRevealDirectory;
  }

  private async publishDirectory(id: string, create = false) {
    const { dir } = await gameProjectsFor(this.workspace).locate(id);
    const directory = path.join(dir, 'publish');
    if (create) await mkdir(directory, { mode: 0o700, recursive: true });
    const entry = await fileInfo(directory);
    if (entry && (!entry.isDirectory() || entry.isSymbolicLink())) {
      throw new CrazyGamesPublishError(400, 'INVALID_STATE', 'Invalid CrazyGames publish directory');
    }
    return directory;
  }

  private async stateFile(id: string, create = false) {
    const file = path.join(await this.publishDirectory(id, create), 'crazygames.json');
    const entry = await fileInfo(file);
    if (entry && (!entry.isFile() || entry.isSymbolicLink())) {
      throw new CrazyGamesPublishError(400, 'INVALID_STATE', 'Invalid CrazyGames publish state file');
    }
    return file;
  }

  private async readState(id: string): Promise<CrazyGamesPersistedState> {
    const file = await this.stateFile(id);
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8')) as Partial<CrazyGamesPersistedState> & {
        confirmed?: Record<string, string | undefined>;
      };
      const rawConfirmed = parsed.confirmed ?? {};
      const confirmed: Partial<Record<CrazyGamesCanonicalConfirmStep, string>> = {};
      if (rawConfirmed.qa_tool) confirmed.qa_tool = rawConfirmed.qa_tool;
      const submitAt = rawConfirmed.submit ?? rawConfirmed.submitted ?? rawConfirmed.portal_upload;
      if (submitAt) confirmed.submit = submitAt;
      return {
        mode: normalizeLaunchMode(parsed.mode),
        modeConfirmed: Boolean(parsed.modeConfirmed ?? parsed.lastExport),
        ...(parsed.lastAudit ? { lastAudit: parsed.lastAudit } : {}),
        ...(parsed.lastExport ? { lastExport: parsed.lastExport } : {}),
        ...(parsed.mediaKit ? { mediaKit: parsed.mediaKit } : {}),
        confirmed,
        updatedAt: parsed.updatedAt ?? new Date().toISOString(),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { mode: 'full', modeConfirmed: false, confirmed: {}, updatedAt: new Date().toISOString() };
      }
      throw new CrazyGamesPublishError(400, 'INVALID_STATE', 'Cannot read CrazyGames publish state');
    }
  }

  private async writeState(id: string, state: CrazyGamesPersistedState): Promise<void> {
    const file = await this.stateFile(id, true);
    const temp = path.join(path.dirname(file), `.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, JSON.stringify(state, null, 2), { mode: 0o600, flag: 'wx' });
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true });
    }
  }

  private async hasTrailerFile(dir: string): Promise<boolean> {
    const trailerDir = path.join(dir, 'trailer');
    const entry = await fileInfo(trailerDir);
    return Boolean(entry?.isDirectory());
  }

  private async resolveMediaKit(dir: string, persisted?: CrazyGamesMediaKitResult): Promise<CrazyGamesMediaKitResult | null> {
    const mediaDir = path.join(dir, 'publish', 'crazygames', 'media');
    const scanned = await scanCrazyGamesMediaDirectory(mediaDir, 'publish/crazygames/media');
    return scanned ?? persisted ?? null;
  }

  private buildStatusPayload(
    game: GameCard,
    state: CrazyGamesPersistedState,
    hasTrailer: boolean,
    mediaKit: CrazyGamesMediaKitResult | null,
  ): CrazyGamesStatusPayload {
    const { steps, current } = deriveStatusSteps(state);
    const downloadUrl = `/motion-api/publish/crazygames/download/${encodeURIComponent(game.id)}`;
    const portalAnswers = state.lastExport?.portalAnswers ?? state.lastAudit?.portalAnswers;
    const listingDraft = buildListingDraft(game, hasTrailer || Boolean(mediaKit), portalAnswers);
    if (mediaKit) {
      listingDraft.requiredMedia.landscapeCover.ready = true;
      listingDraft.requiredMedia.portraitCover.ready = true;
      listingDraft.requiredMedia.squareCover.ready = true;
      listingDraft.requiredMedia.previewVideo.ready = true;
    }
    return {
      gameId: game.id,
      mode: state.mode,
      modeConfirmed: Boolean(state.modeConfirmed),
      steps,
      current,
      lastAudit: state.lastAudit ?? null,
      lastExport: state.lastExport ? { ...state.lastExport, downloadUrl } : null,
      mediaKit,
      game: {
        id: game.id,
        title: game.title,
        description: game.description,
        controls: game.controls,
        genre: game.genre,
        orientation: game.orientation,
        source: game.source,
        remixOf: game.remixOf,
        cover: game.cover,
      },
      progress: state,
      listingDraft,
      portalUrls: {
        qaTool: CRAZYGAMES_QA_TOOL_URL,
        developerPortal: CRAZYGAMES_PORTAL_URL,
        submitPortal: CRAZYGAMES_SUBMIT_URL,
        sdkDocs: CRAZYGAMES_DOCS_URL,
      },
    };
  }

  /** Builds the real deflated multi-file CrazyGames ZIP, staged file tree, and full compliance audit in memory. */
  async preparePackage(id: string, options: { mode?: CrazyGamesLaunchMode; injectSdkBridge?: boolean } = {}): Promise<{
    filename: string;
    data: Buffer;
    files: StagedPublishFile[];
    report: CrazyGamesInspectionReport;
  }> {
    const progress = await this.readState(id);
    const mode = options.mode ? normalizeLaunchMode(options.mode) : progress.mode;
    const includeBridge = options.injectSdkBridge ?? (mode === 'full');
    const games = gameProjectsFor(this.workspace);
    const game = await games.get(id);
    const { dir } = await games.locate(id);
    const hasTrailer = await this.hasTrailerFile(dir);

    let bundleFiles: StagedPublishFile[];
    try {
      const bundle = await buildPublishBundle({
        dataDirectory: this.workspace,
        kind: 'game',
        targetId: id,
        sourcePath: dir,
        entryPath: 'index.html',
        maxBytes: COLLECTION_MAX_BYTES,
        maxFiles: COLLECTION_MAX_FILES,
        // Keep CrazyGames archives as standard multi-file trees (up to 1,500 files / 250 MiB)
        // without OpenGame share metadata or VFS .ompack blobs so compliance audits inspect real files cleanly.
        optimizeGameBundle: false,
        injectShareMetadata: false,
      });
      bundleFiles = bundle.files;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/Entry HTML file "index\.html" does not exist/i.test(message)) {
        bundleFiles = [];
      } else if (/exceeds .* MiB limit/i.test(message)) {
        throw new CrazyGamesPublishError(413, 'PACKAGE_TOO_LARGE', message);
      } else {
        throw new CrazyGamesPublishError(400, 'BUNDLE_FAILED', message);
      }
    }

    const prepared = injectCrazyGamesBridge(bundleFiles, { mode, includeBridge });
    const archiveEntries = prepared.files.map(item => ({ name: item.file, data: item.data }));
    const data = zip(archiveEntries, { deflate: true });
    const report = inspectCrazyGamesBundle({
      files: prepared.files,
      zipBytes: data.length,
      mode,
      bridgeInjected: prepared.bridgeInjected,
      game,
      hasTrailer,
      progress,
    });

    return { filename: report.fileName, data, files: prepared.files, report };
  }

  /** Read-only compliance inspection and listing draft generation. */
  async inspect(id: string, options: { mode?: CrazyGamesLaunchMode; injectSdkBridge?: boolean } = {}): Promise<CrazyGamesInspectionReport> {
    const { report } = await this.preparePackage(id, options);
    return report;
  }

  /** Records the user's chosen CrazyGames launch track (`full` or `basic`). */
  async setMode(id: string, mode: CrazyGamesLaunchMode): Promise<CrazyGamesStatusPayload> {
    if (mode !== 'full' && mode !== 'basic') {
      throw new CrazyGamesPublishError(400, 'INVALID_MODE', 'CrazyGames mode must be full or basic');
    }
    const games = gameProjectsFor(this.workspace);
    const game = await games.get(id);
    const { dir } = await games.locate(id);
    const prev = await this.readState(id);
    const changed = prev.modeConfirmed && prev.mode !== mode;
    const now = new Date().toISOString();
    const nextState: CrazyGamesPersistedState = {
      ...prev,
      mode,
      modeConfirmed: true,
      ...(changed ? { lastAudit: undefined, lastExport: undefined } : {}),
      updatedAt: now,
    };
    if (changed) {
      delete nextState.confirmed.qa_tool;
      delete nextState.confirmed.submit;
    }
    await this.writeState(id, nextState);
    const mediaKit = await this.resolveMediaKit(dir, nextState.mediaKit);
    return this.buildStatusPayload(game, nextState, await this.hasTrailerFile(dir), mediaKit);
  }

  /**
   * Persists both the deflated CrazyGames ZIP and the ready-to-drag unzipped folder
   * (`publish/crazygames/upload/`) because CrazyGames Developer Portal rejects `.zip` archives.
   */
  async exportToWorkspace(id: string, options: { mode?: CrazyGamesLaunchMode; injectSdkBridge?: boolean } = {}): Promise<CrazyGamesInspectionReport & CrazyGamesStatusPayload & { savedPath: string }> {
    const { filename, data, files, report } = await this.preparePackage(id, options);
    const games = gameProjectsFor(this.workspace);
    const game = await games.get(id);
    const { dir } = await games.locate(id);
    const publishDir = await this.publishDirectory(id, true);
    const outDir = path.join(publishDir, 'crazygames');
    await mkdir(outDir, { mode: 0o700, recursive: true });
    const outPath = path.join(outDir, filename);
    const temp = path.join(outDir, `.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, data, { mode: 0o600, flag: 'wx' });
      await rename(temp, outPath);
    } finally {
      await rm(temp, { force: true });
    }
    const uploadDir = path.join(outDir, 'upload');
    await writeUploadDirectory(uploadDir, files);

    const now = new Date().toISOString();
    const state = await this.readState(id);
    const nextConfirmed: Partial<Record<CrazyGamesCanonicalConfirmStep, string>> = {};
    const nextState: CrazyGamesPersistedState = {
      ...state,
      mode: report.mode,
      modeConfirmed: true,
      lastAudit: {
        mode: report.mode,
        readyForUpload: report.readyForUpload,
        failedCount: report.failedCount,
        warningCount: report.warningCount,
        bridgeInjected: report.bridgeInjected,
        fileCount: report.fileCount,
        bytes: data.length,
        limitBytes: report.limitBytes,
        checks: report.checks,
        portalAnswers: report.portalAnswers,
        at: now,
      },
      lastExport: {
        fileName: filename,
        relativePath: `publish/crazygames/${filename}`,
        uploadDirRelativePath: 'publish/crazygames/upload',
        uploadDirPath: uploadDir,
        bytes: data.length,
        limitBytes: report.limitBytes,
        fileCount: report.fileCount,
        mode: report.mode,
        bridgeInjected: report.bridgeInjected,
        failedChecks: report.failedCount,
        warningChecks: report.warningCount,
        checks: report.checks,
        portalAnswers: report.portalAnswers,
        at: now,
      },
      confirmed: nextConfirmed,
      updatedAt: now,
    };
    await this.writeState(id, nextState);
    const mediaKit = await this.resolveMediaKit(dir, nextState.mediaKit);
    const statusPayload = this.buildStatusPayload(game, nextState, await this.hasTrailerFile(dir), mediaKit);
    return {
      ...report,
      ...statusPayload,
      progress: nextState,
      downloadUrl: statusPayload.lastExport?.downloadUrl ?? report.downloadUrl,
      savedPath: `publish/crazygames/${filename}`,
    };
  }

  /** Reveals the staged unzipped upload folder or media kit folder in Finder / Explorer / file manager. */
  async revealFolder(id: string, target: CrazyGamesRevealTarget = 'upload'): Promise<{ ok: true; path: string; relativePath: string }> {
    if (target !== 'upload' && target !== 'media' && target !== 'root') {
      throw new CrazyGamesPublishError(400, 'INVALID_TARGET', 'Reveal target must be upload, media, or root');
    }
    const { dir } = await gameProjectsFor(this.workspace).locate(id);
    const baseDir = path.resolve(dir, 'publish', 'crazygames');
    const chosen = target === 'root' ? baseDir : path.resolve(baseDir, target);
    const relativePath = target === 'root' ? 'publish/crazygames' : `publish/crazygames/${target}`;
    if (chosen !== baseDir && !chosen.startsWith(`${baseDir}${path.sep}`)) {
      throw new CrazyGamesPublishError(400, 'INVALID_TARGET', 'Reveal path escapes publish/crazygames');
    }
    let entry = await fileInfo(chosen);
    // Lazily materialize upload/ if an older export only persisted the ZIP before this upgrade.
    if (!entry && target === 'upload') {
      await this.exportToWorkspace(id);
      entry = await fileInfo(chosen);
    }
    if (!entry || !entry.isDirectory() || entry.isSymbolicLink()) {
      throw new CrazyGamesPublishError(404, 'FOLDER_NOT_READY', `CrazyGames ${target} folder has not been generated yet`);
    }
    this.openDirectory(chosen);
    return { ok: true, path: chosen, relativePath };
  }

  /** Records live English gameplay headlessly and writes all 5 mandatory covers & muted MP4 preview videos into publish/crazygames/media/. */
  async generateMediaKit(id: string, options: { playUrl: string; runtimeRoot: string }): Promise<CrazyGamesStatusPayload> {
    const games = gameProjectsFor(this.workspace);
    const game = await games.get(id);
    const { dir } = await games.locate(id);
    const publishDir = await this.publishDirectory(id, true);
    const mediaDir = path.join(publishDir, 'crazygames', 'media');
    const draft = buildListingDraft(game, false);
    const orientation: 'portrait' | 'landscape' = game.orientation === 'portrait' ? 'portrait' : 'landscape';

    let mediaKit: CrazyGamesMediaKitResult;
    try {
      mediaKit = await generateCrazyGamesMediaKit({
        playUrl: options.playUrl,
        outDir: mediaDir,
        relativeDir: 'publish/crazygames/media',
        title: draft.title,
        category: draft.suggestedCategory,
        orientation,
        runtimeRoot: options.runtimeRoot,
      });
    } catch (error) {
      throw new CrazyGamesPublishError(
        500,
        'MEDIA_GENERATION_FAILED',
        error instanceof Error ? error.message : String(error),
      );
    }

    const state = await this.readState(id);
    const nextState: CrazyGamesPersistedState = {
      ...state,
      mediaKit,
      updatedAt: new Date().toISOString(),
    };
    await this.writeState(id, nextState);
    return this.buildStatusPayload(game, nextState, await this.hasTrailerFile(dir), mediaKit);
  }

  /** Serves all 5 generated covers & preview videos plus English listing copy in one downloadable ZIP. */
  async downloadMediaZip(id: string): Promise<{ filename: string; data: Buffer }> {
    const games = gameProjectsFor(this.workspace);
    const game = await games.get(id);
    const { dir } = await games.locate(id);
    const mediaDir = path.join(dir, 'publish', 'crazygames', 'media');
    const mediaKit = await scanCrazyGamesMediaDirectory(mediaDir, 'publish/crazygames/media');
    if (!mediaKit) {
      throw new CrazyGamesPublishError(404, 'MEDIA_NOT_READY', 'Generate the CrazyGames covers and preview videos first');
    }
    const state = await this.readState(id);
    const draft = buildListingDraft(game, true, state.lastExport?.portalAnswers ?? state.lastAudit?.portalAnswers);
    const entries: Array<{ name: string; data: Buffer }> = [];
    for (const spec of CRAZYGAMES_MEDIA_FILES) {
      entries.push({
        name: spec.fileName,
        data: await readFile(path.join(mediaDir, spec.fileName)),
      });
    }
    entries.push({
      name: 'listing-copy-en.txt',
      data: Buffer.from([
        `Title: ${draft.title}`,
        `Category: ${draft.suggestedCategory}`,
        `Tags: ${draft.suggestedTags.join(', ')}`,
        '',
        'Description:',
        draft.description,
        '',
        'Controls:',
        draft.controls,
        '',
      ].join('\n'), 'utf8'),
    });
    const slug = crazyGamesSlug(draft.title, game.id);
    return {
      filename: `${slug}-crazygames-media.zip`,
      data: zip(entries, { deflate: false }),
    };
  }

  /** Serves the persisted exported ZIP if available, otherwise builds it on demand using the saved launch track. */
  async downloadZip(id: string): Promise<{ filename: string; data: Buffer }> {
    const state = await this.readState(id);
    if (state.lastExport?.relativePath) {
      const { dir } = await gameProjectsFor(this.workspace).locate(id);
      const target = path.resolve(dir, state.lastExport.relativePath);
      const publishRoot = path.resolve(dir, 'publish', 'crazygames');
      if (target.startsWith(`${publishRoot}${path.sep}`)) {
        const entry = await fileInfo(target);
        if (entry?.isFile() && !entry.isSymbolicLink()) {
          return { filename: state.lastExport.fileName, data: await readFile(target) };
        }
      }
    }
    const built = await this.preparePackage(id, { mode: state.mode });
    return { filename: built.filename, data: built.data };
  }

  /** Reads persisted CrazyGames publish progress without mutating files. */
  async status(id: string): Promise<CrazyGamesStatusPayload> {
    const games = gameProjectsFor(this.workspace);
    const game = await games.get(id);
    const { dir } = await games.locate(id);
    const progress = await this.readState(id);
    const hasTrailer = await this.hasTrailerFile(dir);
    const mediaKit = await this.resolveMediaKit(dir, progress.mediaKit);
    return this.buildStatusPayload(game, progress, hasTrailer, mediaKit);
  }

  /** Records a user-confirmed milestone (`qa_tool` or `submit`). */
  async confirm(id: string, step: CrazyGamesConfirmStep): Promise<CrazyGamesStatusPayload> {
    const canonical = normalizeConfirmStep(step);
    if (!canonical) {
      throw new CrazyGamesPublishError(400, 'INVALID_STEP', `Invalid CrazyGames confirm step: ${String(step)}`);
    }
    await gameProjectsFor(this.workspace).get(id);
    const state = await this.readState(id);
    const now = new Date().toISOString();
    const nextState: CrazyGamesPersistedState = {
      ...state,
      confirmed: { ...state.confirmed, [canonical]: now },
      updatedAt: now,
    };
    await this.writeState(id, nextState);
    return this.status(id);
  }

  /** Unified MCP tool dispatcher for `openmotion_game_crazygames`. */
  async action(args: {
    id: string;
    action: 'status' | 'set_mode' | 'inspect' | 'export' | 'confirm';
    mode?: CrazyGamesLaunchMode;
    injectSdkBridge?: boolean;
    step?: CrazyGamesConfirmStep;
  }) {
    if (!args || typeof args.id !== 'string' || !args.id.trim()) {
      throw new CrazyGamesPublishError(400, 'INVALID_ARGUMENT', 'Game id is required');
    }
    switch (args.action) {
      case 'status': return this.status(args.id);
      case 'set_mode': return this.setMode(args.id, args.mode as CrazyGamesLaunchMode);
      case 'inspect': return this.inspect(args.id, { mode: args.mode, injectSdkBridge: args.injectSdkBridge });
      case 'export': return this.exportToWorkspace(args.id, { mode: args.mode, injectSdkBridge: args.injectSdkBridge });
      case 'confirm': return this.confirm(args.id, args.step as CrazyGamesConfirmStep);
      default: throw new CrazyGamesPublishError(400, 'INVALID_ACTION', 'CrazyGames action must be status, set_mode, inspect, export, or confirm');
    }
  }

  /** HTTP adapter mounted at `/api/publish/crazygames/*` and `/motion-api/publish/crazygames/*`. */
  async handle(
    method: string,
    pathname: string,
    searchParams: URLSearchParams,
    readBody: () => Promise<any>,
    context?: CrazyGamesHttpContext,
  ): Promise<{ status: number; data: unknown; contentType?: string; filename?: string }> {
    try {
      const sub = pathname.replace(/^\/(?:motion-api|api)\/publish\/crazygames\/?/, '');
      const [endpoint, rawId] = sub.split('/').filter(Boolean);
      const id = rawId ? decodeURIComponent(rawId) : '';
      const modeParam = searchParams.get('mode') ?? undefined;
      const bridgeParam = searchParams.get('bridge');
      const injectSdkBridge = bridgeParam === null ? undefined : bridgeParam !== '0' && bridgeParam !== 'false';

      if (method === 'GET' && (endpoint === 'status' || endpoint === 'state') && id) {
        return { status: 200, data: await this.status(id) };
      }
      if (method === 'GET' && endpoint === 'inspect' && id) {
        return { status: 200, data: await this.inspect(id, { mode: modeParam ? normalizeLaunchMode(modeParam) : undefined, injectSdkBridge }) };
      }
      if (method === 'GET' && endpoint === 'export' && id) {
        const built = await this.preparePackage(id, { mode: modeParam ? normalizeLaunchMode(modeParam) : undefined, injectSdkBridge });
        return { status: 200, data: built.data, contentType: 'application/zip', filename: built.filename };
      }
      if (method === 'GET' && endpoint === 'download' && id) {
        const downloaded = await this.downloadZip(id);
        return { status: 200, data: downloaded.data, contentType: 'application/zip', filename: downloaded.filename };
      }
      if (method === 'GET' && endpoint === 'media-zip' && id) {
        const downloaded = await this.downloadMediaZip(id);
        return { status: 200, data: downloaded.data, contentType: 'application/zip', filename: downloaded.filename };
      }
      if (method === 'POST' && endpoint === 'mode' && id) {
        const body = await readBody();
        return { status: 200, data: await this.setMode(id, body?.mode as CrazyGamesLaunchMode) };
      }
      if (method === 'POST' && endpoint === 'export' && id) {
        const body = await readBody().catch(() => ({}));
        const mode = typeof body?.mode === 'string'
          ? normalizeLaunchMode(body.mode)
          : modeParam
            ? normalizeLaunchMode(modeParam)
            : undefined;
        const bodyBridge = typeof body?.injectSdkBridge === 'boolean' ? body.injectSdkBridge : injectSdkBridge;
        return { status: 200, data: await this.exportToWorkspace(id, { mode, injectSdkBridge: bodyBridge }) };
      }
      if (method === 'POST' && endpoint === 'reveal' && id) {
        const body = await readBody().catch(() => ({}));
        const target = (typeof body?.target === 'string' ? body.target : 'upload') as CrazyGamesRevealTarget;
        return { status: 200, data: await this.revealFolder(id, target) };
      }
      if (method === 'POST' && endpoint === 'media' && id) {
        const playUrl = context?.playUrlFor?.(id);
        if (!playUrl) {
          throw new CrazyGamesPublishError(500, 'MISSING_PREVIEW_URL', 'Local game preview URL is unavailable');
        }
        return {
          status: 200,
          data: await this.generateMediaKit(id, {
            playUrl,
            runtimeRoot: context?.runtimeRoot ?? process.cwd(),
          }),
        };
      }
      if (method === 'POST' && endpoint === 'confirm' && id) {
        const body = await readBody();
        return { status: 200, data: await this.confirm(id, body?.step as CrazyGamesConfirmStep) };
      }
      return { status: 404, data: { error: { code: 'NOT_FOUND', message: 'CrazyGames publish endpoint not found' } } };
    } catch (error) {
      if (error instanceof CrazyGamesPublishError) {
        return { status: error.status, data: { error: { code: error.code, message: error.message } } };
      }
      if (error instanceof GameError) {
        return { status: error.status, data: { error: { code: 'GAME_ERROR', message: error.message } } };
      }
      return { status: 500, data: { error: { code: 'INTERNAL_ERROR', message: error instanceof Error ? error.message : String(error) } } };
    }
  }
}

export function crazygamesPublishFor(workspace: string): CrazyGamesPublish {
  const key = path.resolve(workspace);
  let instance = services.get(key);
  if (!instance) {
    instance = new CrazyGamesPublish(key);
    services.set(key, instance);
  }
  return instance;
}
