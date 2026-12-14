// Game runtime capabilities the conversation can point a creator to: save data, scores, sharing, ads and
// the like. Picking one only drafts a request the creator can edit; the Agent still decides what fits.
// Available entries mirror the Game SDK modules documented in docs-site/data/capabilities.json.
import type { SuperAgentGameCapabilityReport, SuperAgentGameCapabilityId } from '../../../shared/super-agent';

export type GameCapabilityId = SuperAgentGameCapabilityId;
export type GameCapabilityGroup = 'retention' | 'reach' | 'monetization' | 'experience' | 'planned';

export type GameCapability = {
  id: GameCapabilityId;
  icon: string;
  group: GameCapabilityGroup;
  /** English source strings; components translate them with `t()`. */
  label: string;
  description: string;
  /** Request drafted into the composer. Planned capabilities have none and cannot be picked. */
  prompt?: string;
};

export const GAME_CAPABILITY_GROUPS: readonly { id: GameCapabilityGroup; label: string }[] = [
  { id: 'retention', label: 'Keep players coming back' },
  { id: 'reach', label: 'Reach more players' },
  { id: 'monetization', label: 'Earn from your game' },
  { id: 'experience', label: 'Play experience' },
  { id: 'planned', label: 'Coming soon' },
];

export const GAME_CAPABILITIES: readonly GameCapability[] = [
  {
    id: 'storage',
    icon: 'save-line',
    group: 'retention',
    label: 'Save progress',
    description: 'Best score, coins and unlocks load again after a refresh.',
    prompt: 'Save the player’s best score, coins and unlocked skins with the unified save data, and load them automatically after a refresh or the next visit.',
  },
  {
    id: 'engagement',
    icon: 'fire-line',
    group: 'retention',
    label: 'Scores and new records',
    description: 'Submit the score and celebrate a new best.',
    prompt: 'When the player beats their best score, submit the score automatically and show a light “New record!” toast.',
  },
  {
    id: 'share',
    icon: 'share-forward-line',
    group: 'reach',
    label: 'Share results',
    description: 'A “Show off my score” button on the results screen.',
    prompt: 'Add a “Show off my score” share button on the results screen with this round’s score; when native sharing is unavailable, copy the game link and say it was copied.',
  },
  {
    id: 'ads',
    icon: 'movie-line',
    group: 'monetization',
    label: 'Rewarded and interstitial ads',
    description: 'Revive or double rewards after a video; interstitials only at natural pauses.',
    prompt: 'Add a “Watch a video to revive” button after the player dies, once per round; pause and mute the game while the ad plays and revive only after it finishes.',
  },
  {
    id: 'device',
    icon: 'smartphone-line',
    group: 'experience',
    label: 'Safe area and haptics',
    description: 'Keep the HUD clear of notches and mini-game buttons.',
    prompt: 'Adjust the top HUD so it automatically avoids the iPhone notch and the mini-game capsule button in the top-right corner.',
  },
  {
    id: 'platform',
    icon: 'volume-mute-line',
    group: 'experience',
    label: 'Follow host mute and pause',
    description: 'Mute with the host and pause timers in the background.',
    prompt: 'Listen for the platform’s mute and background events: turn off music and sound effects when the host mutes, and pause the countdown when the game goes to the background.',
  },
  {
    id: 'login',
    icon: 'user-3-line',
    group: 'planned',
    label: 'Player sign-in',
    description: 'Play without signing in, keep one account across games.',
  },
  {
    id: 'cloud-save',
    icon: 'cloud-line',
    group: 'planned',
    label: 'Cross-device cloud save',
    description: 'Pick up on another device. Saves stay on this device for now.',
  },
  {
    id: 'funnel',
    icon: 'filter-3-line',
    group: 'planned',
    label: 'Level funnel analytics',
    description: 'See which level players get stuck on.',
  },
  {
    id: 'multiplayer',
    icon: 'group-line',
    group: 'planned',
    label: 'Online multiplayer',
    description: 'Local room invites work today; online play comes later.',
  },
];

const byId = new Map(GAME_CAPABILITIES.map(item => [item.id, item]));

export function gameCapability(id: GameCapabilityId): GameCapability | undefined {
  return byId.get(id);
}

export function isPickableCapability(item: GameCapability): item is GameCapability & { prompt: string } {
  return Boolean(item.prompt) && item.group !== 'planned';
}

/**
 * Suggestions worth showing: known, available today, not already in the game, not declined before,
 * and each capability once. The Agent's report is a hint; the creator always confirms.
 */
export function visibleCapabilitySuggestions(
  report: SuperAgentGameCapabilityReport | undefined,
  dismissed: ReadonlySet<GameCapabilityId>,
): { id: GameCapabilityId; reason: string }[] {
  if (!report) return [];
  const integrated = new Set(report.integrated);
  const seen = new Set<GameCapabilityId>();
  return report.suggestions.filter(item => {
    const capability = byId.get(item.id);
    if (!capability || !isPickableCapability(capability)) return false;
    if (integrated.has(item.id) || dismissed.has(item.id) || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

export function integratedCapabilities(report: SuperAgentGameCapabilityReport | undefined): GameCapability[] {
  if (!report) return [];
  return [...new Set(report.integrated)].map(id => byId.get(id)).filter((item): item is GameCapability => Boolean(item));
}

const DISMISSED_KEY = 'om:game-capability-dismissed';

function readDismissedMap(): Record<string, GameCapabilityId[]> {
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage?.getItem(DISMISSED_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' ? parsed as Record<string, GameCapabilityId[]> : {};
  } catch {
    return {};
  }
}

export function readDismissedCapabilities(gameId: string): Set<GameCapabilityId> {
  const list = readDismissedMap()[gameId];
  return new Set(Array.isArray(list) ? list.filter(id => byId.has(id)) : []);
}

/** A declined suggestion stays declined for that game; asking for it in the conversation still works. */
export function dismissCapability(gameId: string, id: GameCapabilityId): void {
  const map = readDismissedMap();
  map[gameId] = [...new Set([...(map[gameId] ?? []), id])];
  try {
    globalThis.localStorage?.setItem(DISMISSED_KEY, JSON.stringify(map));
  } catch {
    // Storage can be full or blocked; the suggestion simply returns next time.
  }
}

/**
 * Development preview only (`?mockGameCapabilities=1` on a dev build). The Agent does not report
 * capabilities yet; this stands in so the conversation note can be reviewed. Never used in production.
 */
export function mockGameCapabilityReport(search: string, isDev: boolean): SuperAgentGameCapabilityReport | undefined {
  if (!isDev || new URLSearchParams(search).get('mockGameCapabilities') !== '1') return undefined;
  return {
    integrated: ['storage'],
    suggestions: [
      { id: 'storage', reason: 'Already saved; never suggested twice.' },
      { id: 'engagement', reason: 'Players compete on distance, so a new best deserves a moment.' },
      { id: 'share', reason: 'A results-screen share brings new players to your link.' },
      { id: 'login', reason: 'Planned capabilities are never suggested.' },
    ],
  };
}
