import type { GameReskinPresetId } from '../../../shared/game-reskin';
import memeDoodleArt from './reskin-presets/meme-doodle.webp';
import tactileToyArt from './reskin-presets/tactile-toy.webp';
import hyperCartoonArt from './reskin-presets/hyper-cartoon.webp';
import cozyHandpaintedArt from './reskin-presets/cozy-handpainted.webp';
import guochaoInkArt from './reskin-presets/guochao-ink.webp';
import spookyToonArt from './reskin-presets/spooky-toon.webp';
import wastelandComicArt from './reskin-presets/wasteland-comic.webp';
import retroPixelArt from './reskin-presets/retro-pixel.webp';
import freshAnimeArt from './reskin-presets/fresh-anime.webp';
import cyberNeonArt from './reskin-presets/cyber-neon.webp';

export const GAME_RESKIN_PRESET_ART: Record<GameReskinPresetId, string> = {
  'meme-doodle': memeDoodleArt,
  'tactile-toy': tactileToyArt,
  'hyper-cartoon': hyperCartoonArt,
  'cozy-handpainted': cozyHandpaintedArt,
  'guochao-ink': guochaoInkArt,
  'spooky-toon': spookyToonArt,
  'wasteland-comic': wastelandComicArt,
  'retro-pixel': retroPixelArt,
  'fresh-anime': freshAnimeArt,
  'cyber-neon': cyberNeonArt,
};
