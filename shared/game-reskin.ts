import type { GameSetting, GameStyle } from './game-contract.ts';

export type GameReskinPresetId =
  | 'meme-doodle'
  | 'tactile-toy'
  | 'hyper-cartoon'
  | 'cozy-handpainted'
  | 'guochao-ink'
  | 'spooky-toon'
  | 'wasteland-comic'
  | 'retro-pixel'
  | 'fresh-anime'
  | 'cyber-neon';

export type GameReskinPreset = {
  id: GameReskinPresetId;
  /** Canonical English name (localized via studio/src/i18n/game-reskin-ui.json). */
  name: string;
  /** Short badge/tag summarizing the mini-game appeal. */
  tag: string;
  /** Concise one-line visual & audio summary. */
  description: string;
  /** Domain color palette swatches rendered in the style card preview (4 colors). */
  swatches: readonly [string, string, string, string];
  /** Underlying Game Studio art style hint passed to remix metadata & Agent brief. */
  style: GameStyle;
  /** Underlying Game Studio setting hint passed to remix metadata & Agent brief. */
  setting: GameSetting;
  /** Cohesive English art direction paragraph injected into the Agent reskin brief. */
  artDirection: string;
  /** Matching audio & UI feel guidance for the Agent reskin brief. */
  audioDirection: string;
};

/**
 * Curated top-performing casual & mini-game visual style presets (10 styles).
 * Structured so single-select v1 can extend naturally to multi-select batch reskin in v2.
 */
export const GAME_RESKIN_PRESETS: readonly GameReskinPreset[] = [
  {
    id: 'meme-doodle',
    name: 'Quirky Doodle Cartoon',
    tag: 'Viral casual hit',
    description: 'Thick dark outlines, bright flat fills, goofy expressive icons & bouncy pop SFX',
    swatches: ['#7ed957', '#fff8e7', '#ff6b4a', '#2b2118'],
    style: 'minimal',
    setting: 'modern',
    artDirection:
      'Viral 2D quirky doodle mini-game aesthetic (inspired by Sheep a Sheep and goofy viral WeChat/Douyin hits): bright fresh meadow-green (#7ed957) or cream-paper (#fff8e7) backdrop, chunky uniform dark-brown/black hand-drawn outlines (#2b2118), crisp flat solid color fills with minimal cel shading, cheeky goofy-eyed chibi characters and simplified rounded card/tile icons with lively comic sweat-drops and pop stars, coral-orange (#ff6b4a) punchy focal accents, ultra-clean chunky pill HUD with bold borders.',
    audioDirection:
      'Quirky bouncy boing & wooden pop tap SFX, upbeat playful marimba-whistle BGM loop, comedic slide-whistle fail and triumphant ding combo SFX.',
  },
  {
    id: 'tactile-toy',
    name: 'Tactile Puzzle Toy',
    tag: 'ASMR candy & wood',
    description: 'Glossy candy bolts, translucent acrylic & wood layers, crisp shadows & crisp clicks',
    swatches: ['#ff4d6d', '#ffb703', '#219ebc', '#f4d58d'],
    style: '3d',
    setting: 'modern',
    artDirection:
      'Ultra-tactile ASMR casual puzzle toy aesthetic (inspired by Screw Pin Jam, Grab the Goose, and glossy tabletop block puzzles): warm smooth light-oak wood (#f4d58d) or clean studio board layered with frosted translucent acrylic surfaces and chunky gleaming candy-coated pieces, crisp multi-layer drop shadows and bright specular highlights for instant depth legibility, high-contrast color coding in candy red (#ff4d6d), sunshine yellow (#ffb703), and cobalt teal (#219ebc), glossy rounded 2.5D button HUD with squishy press depth.',
    audioDirection:
      'Crisp mechanical click, metallic screw-turn and satisfying tactile snap SFX, cheerful light marimba-percussion BGM loop, juicy sparkle clear chimes.',
  },
  {
    id: 'hyper-cartoon',
    name: 'Hyper-Casual Cartoon',
    tag: 'Smooth 3D comedy',
    description: 'Plump matte clay-like 3D characters, sunny studio light & lively comedic flair',
    swatches: ['#2ec4b6', '#ff9f1c', '#4361ee', '#ffd166'],
    style: '3d',
    setting: 'modern',
    artDirection:
      'Vibrant stylized 3D hyper-casual comedy aesthetic (inspired by Find the Alien, Royal Match, and Voodoo/Supercell casual hits): bright sunlit stylized arena with clean rounded low-poly/smooth-vinyl geometry and soft studio global illumination, plump chibi matte-clay characters with exaggerated expressive eyes and humorous silhouettes, cheerful high-saturation teal (#2ec4b6), tangerine (#ff9f1c), cobalt (#4361ee), and sunny yellow (#ffd166) visual hierarchy, bold friendly glossy cartoon HUD banners.',
    audioDirection:
      'Snappy cartoonish whoosh, bouncy rubber-pop and comedic honk/cheer SFX, energetic upbeat sunny funk-marimba BGM loop.',
  },
  {
    id: 'cozy-handpainted',
    name: 'Cozy Storybook',
    tag: 'Warm pastoral',
    description: 'Soft warm gouache textures, woodland pets, handcrafted wood UI & calm acoustic vibe',
    swatches: ['#ff8896', '#f4a950', '#7bc49e', '#f6ead9'],
    style: 'anime',
    setting: 'fantasy',
    artDirection:
      'Warm storybook gouache and cozy pastoral hand-painted illustration: sunlit cream and warm cedar-wood base tones (#f6ead9), gentle painterly watercolor/gouache brush texture, charming rounded woodland creatures and cozy cottage props in coral peach (#ff8896), honey amber (#f4a950), and sage leaf (#7bc49e), dappled warm sunbeams and handcrafted wooden/parchment HUD frames.',
    audioDirection:
      'Warm acoustic guitar & kalimba BGM loop, soft wooden tap clicks, cozy chime and gentle leaf-rustle feedback SFX.',
  },
  {
    id: 'guochao-ink',
    name: 'Guochao Ink Cultivation',
    tag: 'Q-style Eastern',
    description: 'Rice-paper ink wash, cinnabar & jade-gold accents, playful chibi immortal charm',
    swatches: ['#d64545', '#2a9d8f', '#e9b949', '#f3ead8'],
    style: 'anime',
    setting: 'fantasy',
    artDirection:
      'Lively Chinese Guochao ink-wash Q-version cultivation aesthetic (inspired by Xundao Daqian and modern Chinese folk-fantasy hits): warm cream rice-paper sky (#f3ead8) with stylized rolling misty blue-green mountain peaks (#2a9d8f) and swirling auspicious clouds, expressive ink-brush outlines paired with high-contrast modern Guochao accents in vermilion cinnabar (#d64545) and luminous brushed gold (#e9b949), charming approachable chibi immortal silhouettes, cloud-scroll gilded HUD plaques.',
    audioDirection:
      'Crisp jade-chime clicks, lively pentatonic guzheng & bamboo-flute BGM loop, resonant wooden clack and golden aura whoosh SFX.',
  },
  {
    id: 'spooky-toon',
    name: 'Spooky Folklore Toon',
    tag: 'Playful eerie night',
    description: 'Moonlit indigo shadows, warm lantern glows, quirky spooky ghosts & eerie-fun suspense',
    swatches: ['#7b2cbf', '#ff9f1c', '#2ec4b6', '#161426'],
    style: 'anime',
    setting: 'fantasy',
    artDirection:
      'Playfully eerie dark cartoon folklore aesthetic (inspired by Haunted Dorm / Menggui Sushe and quirky midnight defense hits): deep moonlit indigo-violet backdrop (#161426 / #7b2cbf) dramatically carved by warm glowing amber paper-lantern and flashlight cones (#ff9f1c) plus ghostly jade-teal rim accents (#2ec4b6), expressive humorous cartoon ghosts and quirky nocturnal props (spooky yet charming, never gory), dramatic lantern-lit dark-wood HUD.',
    audioDirection:
      'Mischievous plucked pizzicato & eerie-cute music-box BGM loop, soft creak, ghostly woo-pop and lantern spark SFX.',
  },
  {
    id: 'wasteland-comic',
    name: 'Wasteland Comic Action',
    tag: 'Bold sci-fi survival',
    description: 'Bold comic ink lines, rusted scrap barricades, icy/fiery FX & punchy arcade impact',
    swatches: ['#ff5400', '#00bbf9', '#ffbd00', '#2b2d42'],
    style: '3d',
    setting: 'modern',
    artDirection:
      'Punchy Q-version American comic post-apocalyptic survival aesthetic (inspired by BangBang Survivor / Xiang Jiangshi Kaipao): gritty stylized bolted scrap-steel barricades and dusty twilight slate ground (#2b2d42) outlined with crisp bold comic ink strokes and cel shading, heroic chibi defenders unleashing dazzling high-contrast electric-cyan beams (#00bbf9), fiery orange explosions (#ff5400), and hazard-yellow (#ffbd00) power-ups, riveted tactical comic-panel HUD.',
    audioDirection:
      'Punchy bass-heavy synth-rock action BGM loop, crisp plasma-zap, metallic reload click and explosive comic-impact SFX.',
  },
  {
    id: 'retro-pixel',
    name: 'Retro Pixel Arcade',
    tag: 'Crisp 16-bit classic',
    description: 'Sharp 16-bit pixel sprites, vibrant arcade glow particles & punchy chiptune energy',
    swatches: ['#e43b44', '#0095e9', '#63c74d', '#feae34'],
    style: 'pixel',
    setting: 'retro',
    artDirection:
      'Crisp modern 16-bit SNES/GBA arcade pixel art: nearest-neighbor sharp pixel edges, deep twilight navy backdrop with subtle scanline texture, high-contrast saturated arcade primaries (#e43b44, #0095e9, #63c74d, #feae34) with clean 1px dark outlines, deliberate pixel shading and glowing modern particle sparkles, chunky beveled pixel-frame HUD and bitmap-style score readouts.',
    audioDirection:
      'Punchy 8-bit/16-bit chiptune square-wave BGM loop, crisp arcade coin pickup, jump, and retro explosion SFX.',
  },
  {
    id: 'fresh-anime',
    name: 'Fresh Anime Cel',
    tag: 'Crisp cel-shaded',
    description: 'Radiant azure skies, crisp cel-shaded highlights, sleek anime silhouettes & upbeat synth',
    swatches: ['#38bdf8', '#fb7185', '#fde047', '#f0f9ff'],
    style: 'anime',
    setting: 'modern',
    artDirection:
      'Radiant sunlit Japanese cel-shaded anime action aesthetic: crystal-clear cerulean sky (#38bdf8) with luminous towering summer clouds (#f0f9ff), sharp hard-edged cel shading and breezy rim highlights, energetic anime character/prop silhouettes accented with coral rose (#fb7185) and sunlit star-gold (#fde047), dynamic speed lines and floating light petals, sleek translucent-white beveled anime UI bars.',
    audioDirection:
      'Bright J-pop inspired upbeat synth-piano BGM loop, sparkling bell pickups, crisp anime wind-whoosh and starlight chime SFX.',
  },
  {
    id: 'cyber-neon',
    name: 'Cyberpunk Neon',
    tag: 'Synthwave arcade',
    description: 'Deep midnight grid, glowing cyan & magenta neon trails, sleek synthwave energy',
    swatches: ['#ff2e97', '#00f0ff', '#9dff20', '#12182d'],
    style: '3d',
    setting: 'cyberpunk',
    artDirection:
      'Stylized cyberpunk synthwave arcade aesthetic: deep midnight indigo-slate backdrop (#12182d) with glowing perspective laser grid and rain-slick atmospheric rim glow, brushed dark titanium and translucent energy-core surfaces, electric cyan (#00f0ff) hero silhouettes popping cleanly against hot magenta (#ff2e97) and acid-lime (#9dff20) signal hazards/pickups, crisp geometric holographic HUD panels.',
    audioDirection:
      'Crisp synth-pulse UI clicks, energetic retro-futuristic arpeggio BGM loop, electric zap and power-surge impact SFX.',
  },
] as const;

export function findGameReskinPreset(id: string | null | undefined): GameReskinPreset | null {
  if (!id) return null;
  return GAME_RESKIN_PRESETS.find(preset => preset.id === id) ?? null;
}
