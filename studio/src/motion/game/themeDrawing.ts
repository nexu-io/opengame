// How the pictures of a drawn theme fit into a game: the template declares the parts a theme swaps
// (`remix.themeAi.parts`), and each one is posted to the running game with `og-asset`.
import type { ThemeAiPart } from './gameSkins';

/** True when a part is a cut-out on a transparent background. */
export const isCutOut = (part: ThemeAiPart) => part.transparent ?? (part.role === 'hero' || part.role === 'prop');

/** How the game fits a part into the original picture's frame (sent with `og-asset`). */
export const partFit = (part: ThemeAiPart | undefined): 'cover' | 'contain' => part?.fit ?? (part && !isCutOut(part) ? 'cover' : 'contain');
