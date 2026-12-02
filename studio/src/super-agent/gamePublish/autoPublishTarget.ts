/**
 * "Publish when done" target picked on the Game Studio home (the publish-and-earn strip under the hero).
 *
 * - `opendesign`: the Agent publishes the OpenDesign link itself once the game is ready (web_publish).
 * - any Publish-wizard platform: the Agent only builds the game; when it is ready, Studio opens the Publish
 *   panel straight on that platform (`gamePublishActions.choose`), which runs that platform's own flow
 *   (WeChat porting, the TapTap Agent hand-off, packages to download…).
 */
import { ENABLED_PUBLISH_PLATFORMS, gamePublishPlatform, type GamePublishPlatformId } from './platforms';

export type GameAutoPublishTarget = 'opendesign' | GamePublishPlatformId;

/** Targets a player can pick, in strip order: OpenDesign first, then the Publish wizard's platforms. */
export const AUTO_PUBLISH_TARGETS: readonly GameAutoPublishTarget[] = ['opendesign', ...ENABLED_PUBLISH_PLATFORMS];

export function isAutoPublishTarget(value: unknown): value is GameAutoPublishTarget {
  return typeof value === 'string' && (AUTO_PUBLISH_TARGETS as readonly string[]).includes(value);
}

/** English source name (translated by callers through `t()`, except the OpenDesign brand). */
export function autoPublishTargetName(target: GameAutoPublishTarget): string {
  return target === 'opendesign' ? 'OpenDesign' : gamePublishPlatform(target)?.name ?? target;
}

const SHARED_RULES = 'Publish only after the game reaches status "ready" and openmotion_game_validate passes; if validation still fails after your fixes, say the game was not published and why. '
  + 'Never re-publish on later edit turns unless asked.';

/**
 * Hidden instruction for the picked target. Picking a target is the user's explicit publish request, so the
 * game skill's "publish only when asked" rule is satisfied for that target only.
 */
export function buildAutoPublishDirective(target: GameAutoPublishTarget): string {
  if (target === 'opendesign') {
    return 'Auto-publish target: OpenDesign (the user picked it under the composer; treat it as an explicit publish request). '
      + 'Once ready and validated, publish it once with openmotion_assets_use(action="web_publish", webPublish={command:"publish", targetKind:"game", targetId:<the game id>}) without asking again, then put the public play link first in the final reply. '
      + 'If web_publish returns OPENDESIGN_SIGN_IN_REQUIRED / AUTH_REQUIRED, do not retry: say the game is ready but not yet published and point to the inline "Sign in & publish" card. '
      + 'On any other publish error, retry at most once; then keep the game ready, explain in plain words, and point to the Publish button on the game. '
      + 'Never upload to third-party stores. ' + SHARED_RULES;
  }
  const name = autoPublishTargetName(target);
  return `Auto-publish target: ${name} (the user picked it under the composer). `
    + `Build and verify the game as usual. Do not port, package or upload to ${name} yourself and do not call web_publish: `
    + `when the game is ready and this turn ends, Studio opens the ${name} publish panel by itself and runs that platform's own steps`
    + (target === 'taptap' ? ' (for TapTap, Studio then sends you a follow-up turn to publish with TapTap CLI).' : '.')
    + ` In the final reply, say that the ${name} publish steps open on the right. ` + SHARED_RULES;
}

/* Pending targets per game, read when the game's build finishes. Kept in localStorage so a reload mid-build
 * still opens the panel; storage can be unavailable, so a tab-local map backs it up. */
const STORAGE_KEY = 'opengame.auto-publish.pending.v1';
/** Pending picks older than this are dropped: the build either finished long ago or never will. */
export const AUTO_PUBLISH_PENDING_MS = 6 * 60 * 60 * 1000;
let memory: Record<string, { target: GameAutoPublishTarget; at: number }> | null = null;

function readPending(): Record<string, { target: GameAutoPublishTarget; at: number }> {
  if (memory) return memory;
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (!raw || typeof raw !== 'object') return {};
    const out: Record<string, { target: GameAutoPublishTarget; at: number }> = {};
    for (const [gameId, value] of Object.entries(raw as Record<string, unknown>)) {
      const entry = value as { target?: unknown; at?: unknown };
      if (isAutoPublishTarget(entry?.target) && typeof entry.at === 'number') out[gameId] = { target: entry.target, at: entry.at };
    }
    return out;
  } catch {
    return {};
  }
}

function writePending(next: Record<string, { target: GameAutoPublishTarget; at: number }>): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    memory = null;
  } catch {
    memory = next;
  }
}

/** Remembers that this game should open the given platform's Publish panel once it is built. */
export function rememberAutoPublishTarget(gameId: string, target: GameAutoPublishTarget, now = Date.now()): void {
  if (typeof window === 'undefined' || target === 'opendesign') return;
  const fresh = Object.fromEntries(Object.entries(readPending()).filter(([, entry]) => now - entry.at < AUTO_PUBLISH_PENDING_MS));
  writePending({ ...fresh, [gameId]: { target, at: now } });
}

export function pendingAutoPublishTarget(gameId: string | null | undefined, now = Date.now()): GamePublishPlatformId | null {
  if (!gameId || typeof window === 'undefined') return null;
  const entry = readPending()[gameId];
  if (!entry || entry.target === 'opendesign' || now - entry.at >= AUTO_PUBLISH_PENDING_MS) return null;
  return entry.target;
}

/** Clears the pick so the panel opens only once per game. */
export function clearAutoPublishTarget(gameId: string): void {
  if (typeof window === 'undefined') return;
  const pending = readPending();
  if (!(gameId in pending)) return;
  const { [gameId]: _dropped, ...rest } = pending;
  writePending(rest);
}

/** Resets the in-memory fallback between tests. */
export function resetAutoPublishMemoryForTests(): void {
  memory = null;
}
