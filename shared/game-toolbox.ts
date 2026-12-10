/**
 * Game Toolbox: the game services an Agent can run for the user (publishing, playtests, IP review,
 * trailers, official platform helpers), shown as cards on the Game Studio home so people know they
 * exist before they start a conversation.
 *
 * This registry only describes services. Whether a card is usable is derived from the real
 * capability registries at runtime (see `resolveGameToolbox`):
 *  - every MCP tool in `tools` must be registered (shared/game-tools.ts), and
 *  - a `reference` document must be registered as an openmotion-game workflow section
 *    (shared/workflow.ts), because that is how the Agent reads it.
 * A service whose requirements are missing is listed as "coming soon" instead of being hidden, and
 * becomes available on its own once the tool or document lands in the registry.
 *
 * Copy is an English source key translated through `t()` (studio/src/i18n/game-toolbox-ui.json).
 * Keep this module free of Node imports: Studio bundles it as the offline fallback.
 */

export const gameToolboxServiceIds = ['publish', 'ip-review', 'playtest', 'wechat-helper', 'trailer'] as const;
export type GameToolboxServiceId = typeof gameToolboxServiceIds[number];

export interface GameToolboxService {
  id: GameToolboxServiceId;
  /** Remix icon name (packages/design-system/react/RemixIcons.tsx). */
  icon: string;
  /** Optional thumbnail showing what the service produces: a file name in
   * studio/src/super-agent/art/game-toolbox/. Cards without one show the icon. */
  thumbnail?: string;
  title: string;
  /** One sentence: what it does for the user. */
  summary: string;
  /** When to reach for it. */
  scenario: string;
  /** A short phrase the user can say in the conversation to call it. */
  invoke: string;
  /** The full prompt placed in the composer by "Try it". */
  prompt: string;
  /** Optional source label, e.g. an official platform Skill. */
  badge?: 'official';
  /** MCP tools the Agent calls for this service; all must be registered. */
  tools: readonly string[];
  /** openmotion-game reference document the Agent reads; must be a registered workflow section. */
  reference?: string;
}

export type GameToolboxAvailability = 'available' | 'coming-soon';

export interface GameToolboxEntry extends GameToolboxService {
  availability: GameToolboxAvailability;
  /** openmotion://workflow/game/<section> for the registered reference document. */
  workflowUri?: string;
}

export interface GameToolboxCatalog {
  services: GameToolboxEntry[];
}

export const gameToolboxServices: readonly GameToolboxService[] = [
  {
    id: 'publish',
    icon: 'upload-2-line',
    thumbnail: 'publish.svg',
    title: 'Publish & earn',
    summary: 'Takes your game to WeChat, Douyin, QQ, itch.io and more, one guided step at a time, and builds each platform package.',
    scenario: 'Your game plays well and you want it live on a mini-game platform or a web portal.',
    invoke: 'Publish this game to WeChat Mini Game',
    prompt: 'Help me publish the game I just made. First list the platforms I can publish to and what each one needs, then guide me through the one I pick, step by step.',
    tools: ['openmotion_game_publish', 'openmotion_game_wechat'],
    reference: 'skills/openmotion-game/references/wechat-minigame-port.md',
  },
  {
    id: 'ip-review',
    icon: 'shield-check-line',
    thumbnail: 'ip-review.svg',
    title: 'Copyright & IP check',
    summary: 'Reviews names, art, music and gameplay for imitation of existing games, brands or characters before you publish, and suggests original replacements.',
    scenario: 'Before you publish or monetize, or when your game was inspired by a famous title.',
    invoke: 'Check this game for copyright risks',
    prompt: 'Check the game I just made for copyright and IP risks before I publish it: its name, characters, art, music and gameplay. List anything that imitates an existing game, brand or character, rate each risk, and suggest original replacements.',
    tools: ['openmotion_game_compliance_audit'],
    reference: 'skills/openmotion-game/references/game-original-remake.md',
  },
  {
    id: 'playtest',
    icon: 'play-circle-line',
    thumbnail: 'playtest.svg',
    title: 'Auto playtest',
    summary: 'Validates the code, simulates winning and idle runs, and plays the game in a headless browser, then reports what broke.',
    scenario: 'After every change, before you publish, or when the game freezes or will not start.',
    invoke: 'Playtest this game and fix what fails',
    prompt: 'Playtest the game I just made: validate its files, simulate a winning run and an idle run, play it in a headless browser, then tell me what failed and fix it.',
    tools: ['openmotion_game_validate', 'openmotion_game_simulate', 'openmotion_game_playtest'],
    reference: 'skills/openmotion-game/references/game-gates.md',
  },
  {
    id: 'wechat-helper',
    icon: 'smartphone-line',
    thumbnail: 'wechat-helper.svg',
    title: 'WeChat Mini Game Helper',
    summary: 'The official WeChat Mini Game Skill and CLI: preview with the wx layer, read logs, make the device QR code and upload a build.',
    scenario: 'You are shipping to WeChat and want the official tools for real-device preview, debugging and review.',
    invoke: 'Use the WeChat Mini Game Helper to preview this game',
    prompt: 'Use the official WeChat Mini Game Helper for the game I just made: tell me what it does next to OpenGame\'s own WeChat steps, ask before installing anything, then preview the game and show me its logs.',
    badge: 'official',
    tools: ['openmotion_game_wechat'],
    reference: 'skills/openmotion-game/references/wechat-official-helper.md',
  },
  {
    id: 'trailer',
    icon: 'film-line',
    thumbnail: 'trailer.svg',
    title: 'Gameplay trailer',
    summary: 'Records real gameplay and cuts it into a short trailer you can post or use as a store video.',
    scenario: 'You need a promo clip for a store page, an ad or social media.',
    invoke: 'Make a trailer for this game',
    prompt: 'Make a short gameplay trailer for the game I just made from real recorded gameplay, then show me the result.',
    tools: ['openmotion_game_trailer'],
  },
];

export interface GameToolboxRegistries {
  /** Names of registered MCP tools. */
  tools: Iterable<string>;
  /** openmotion-game workflow sections: section name → document path. */
  gameSections: Record<string, string>;
}

/** Mark each service available only when every tool and its reference document are registered. */
export function resolveGameToolbox(registries: GameToolboxRegistries, services: readonly GameToolboxService[] = gameToolboxServices): GameToolboxCatalog {
  const tools = new Set(registries.tools);
  const sectionByDocument = new Map<string, string>();
  for (const [section, document] of Object.entries(registries.gameSections)) if (!sectionByDocument.has(document)) sectionByDocument.set(document, section);
  return {
    services: services.map(service => {
      const section = service.reference ? sectionByDocument.get(service.reference) : undefined;
      const ready = service.tools.every(tool => tools.has(tool)) && (!service.reference || Boolean(section));
      return {
        ...service,
        availability: ready ? 'available' as const : 'coming-soon' as const,
        ...(section ? { workflowUri: `openmotion://workflow/game/${section}` } : {}),
      };
    }),
  };
}

/**
 * openmotion-game workflow sections registered when this build was made (shared/workflow.ts).
 * Studio uses them only when the local game service cannot be reached, so a newer document never
 * shows as available before it ships. tests/game-toolbox.test.ts keeps this inside the registry.
 */
export const BUNDLED_GAME_TOOLBOX_SECTIONS: Record<string, string> = {
  wechat: 'skills/openmotion-game/references/wechat-minigame-port.md',
  gates: 'skills/openmotion-game/references/game-gates.md',
  remake: 'skills/openmotion-game/references/game-original-remake.md',
};

/** The offline answer: every service's tools ship with the build; documents follow the snapshot. */
export function bundledGameToolbox(): GameToolboxCatalog {
  return resolveGameToolbox({ tools: gameToolboxServices.flatMap(service => service.tools), gameSections: BUNDLED_GAME_TOOLBOX_SECTIONS });
}
