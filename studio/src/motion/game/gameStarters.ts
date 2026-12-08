// Prompt starters under the Game Studio composer. Each one is a ready-to-send brief bound to a built-in
// template, so a first-time user starts from a game that already plays instead of a blank box.
// Order follows remix data (unique devices that remixed each template, last 14 days to 2026-12-03),
// with tower defense and tycoon kept in because players search for them and the market has few of them.
import type { GameCard } from '../../../../shared/game-contract';

export type GameStarter = {
  /** Built-in template id the starter remixes. */
  templateId: string;
  /** Short chip label (i18n key). */
  label: string;
  /** Full brief written into the composer (i18n key). Sent as-is it delivers the template copy instantly. */
  prompt: string;
};

export const gameStarters: readonly GameStarter[] = [
  { templateId: 'screw-puzzle', label: 'Unscrew puzzle', prompt: 'A relaxing unscrew puzzle: pull the screws off layer by layer until every plank drops' },
  { templateId: 'catch-goose-3d', label: 'Catch the goose', prompt: 'A 3D pile-matching game: grab three of the same item from the heap before the tray fills up' },
  { templateId: 'tile-stack', label: 'Tile match', prompt: 'A tile-stacking match-3 game where the second level is much harder than the first' },
  { templateId: 'crowd-rush-3d', label: 'Crowd runner', prompt: 'A 3D crowd runner: pass through gates to grow your squad and beat the boss at the finish' },
  { templateId: 'dungeon-escape-horde', label: 'Horde survivor', prompt: 'A dungeon survivor where your hero auto-attacks waves of monsters and picks an upgrade each level' },
  { templateId: 'plants-vs-zombies', label: 'Tower defense', prompt: 'A lane tower defense game: plant defenders to stop waves of zombies crossing the garden' },
  { templateId: 'backpack-hero', label: 'Backpack RPG', prompt: 'A backpack RPG: arrange weapons and items in your bag to win auto-battles' },
  { templateId: 'supermarket-tycoon', label: 'Supermarket tycoon', prompt: 'A supermarket tycoon: stock shelves, serve customers and expand the store' },
];

/** How many starters show at once; "More ideas" rotates to the next page. */
export const starterPageSize = 4;

export type ResolvedStarter = GameStarter & { game: GameCard };

/** Keeps only starters whose template is in the loaded catalog and can be remixed. */
export function resolveStarters(games: readonly GameCard[], starters: readonly GameStarter[] = gameStarters): ResolvedStarter[] {
  const byId = new Map(games.map(game => [game.id, game]));
  return starters.flatMap(starter => {
    const game = byId.get(starter.templateId);
    return game && game.source === 'template' && !game.multiplayer && !game.external ? [{ ...starter, game }] : [];
  });
}

/** The page of starters shown for a given rotation step. */
export function starterPage<T>(starters: readonly T[], page: number, size = starterPageSize): T[] {
  if (starters.length <= size) return [...starters];
  const pages = Math.ceil(starters.length / size);
  const start = ((page % pages) + pages) % pages * size;
  return starters.slice(start, start + size);
}
