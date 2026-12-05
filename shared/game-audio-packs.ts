/**
 * Built-in procedural WebAudio sound packs for quick-remix game templates.
 * Shared across Studio UI (picker + live audition), runtime iframe audio morphing,
 * and backend persistence (`GameRemixState.soundId`).
 */

export const ORIGINAL_SOUND_ID = 'original';
export const MAX_REMIX_AUDIO_BYTES = 3 * 1024 * 1024;
export const MAX_BGM_NAME_LENGTH = 64;

export type BuiltInSoundPackId = 'original' | 'guofeng' | 'retro8bit' | 'cyber' | 'musicbox' | 'woodfish';
export type AudioOscWave = 'sine' | 'triangle' | 'square' | 'sawtooth';
export type AudioFilterKind = 'allpass' | 'lowpass' | 'highshelf' | 'bandpass';
export type AudioSfxStyle = 'guofeng' | 'retro8bit' | 'cyber' | 'musicbox' | 'woodfish';

export type GameAudioPackRecipe = {
  sfxStyle: AudioSfxStyle;
  wave: AudioOscWave;
  /** Semitone offsets inside one octave (0..11) used to quantize oscillator frequencies. */
  scale: readonly number[];
  /** Multiplier applied before scale quantization. */
  pitchRatio: number;
  /** Oscillator detune in cents. */
  detune: number;
  /** Fallback playback rate multiplier when blending AudioBufferSourceNode SFX. */
  bufferRate: number;
  filterType: AudioFilterKind;
  filterFreq: number;
  filterQ: number;
  /** Highshelf gain in dB when `filterType === 'highshelf'`. */
  filterGainDb?: number;
  /** Gain trim applied to morphed oscillator SFX so square/sawtooth waves match sine loudness. */
  gainScale: number;
  /** Optional downward pitch ratio applied on short un-ramped oscillator notes (woodblock tap). */
  pitchDrop?: number;
  /** Signature scale pitches (Hz) used to resynthesize pre-recorded `.mp3` SFX buffers distinctly. */
  sfxNotes: readonly number[];
  /** Looping ambient BGM melody phrase (Hz, 0 = rest). */
  bgmNotes: readonly number[];
  /** Optional warm bass/root accompaniment aligned every 4 melody steps (Hz, 0 = rest). */
  bgmBass: readonly number[];
  bgmWave: AudioOscWave;
  bgmStepMs: number;
  bgmVol: number;
  bgmDecay: number;
  /** Gentle lowpass cutoff applied to the synth BGM bus so square/sawtooth waves stay warm. */
  bgmFilterHz: number;
};

export type GameAudioPack = {
  id: BuiltInSoundPackId;
  /** English i18n key displayed as the card title. */
  name: string;
  /** English i18n key displayed as the concise subtitle. */
  subtitle: string;
  /** Undefined for `original`, which runs 100% transparent pass-through. */
  recipe?: GameAudioPackRecipe;
};

export const GAME_AUDIO_PACKS: readonly GameAudioPack[] = [
  {
    id: 'original',
    name: 'Original sound',
    subtitle: 'Default game audio',
  },
  {
    id: 'guofeng',
    name: 'Guofeng chimes',
    subtitle: 'Guzheng & jade',
    recipe: {
      sfxStyle: 'guofeng',
      wave: 'triangle',
      scale: [0, 2, 4, 7, 9],
      pitchRatio: 1.0,
      detune: 0,
      bufferRate: 0.96,
      filterType: 'lowpass',
      filterFreq: 2400,
      filterQ: 1.0,
      gainScale: 0.95,
      sfxNotes: [392, 440, 523.25, 587.33, 659.25, 783.99, 880, 1046.5],
      bgmNotes: [
        523.25, 0, 587.33, 659.25,
        783.99, 0, 659.25, 587.33,
        659.25, 587.33, 523.25, 440,
        392, 0, 440, 523.25,
      ],
      bgmBass: [130.81, 196, 164.81, 130.81],
      bgmWave: 'triangle',
      bgmStepMs: 300,
      bgmVol: 0.11,
      bgmDecay: 0.34,
      bgmFilterHz: 2200,
    },
  },
  {
    id: 'retro8bit',
    name: 'Retro 8-bit',
    subtitle: 'Chiptune arcade',
    recipe: {
      sfxStyle: 'retro8bit',
      wave: 'square',
      scale: [0, 2, 4, 5, 7, 9, 11],
      pitchRatio: 1.25,
      detune: 0,
      bufferRate: 1.15,
      filterType: 'lowpass',
      filterFreq: 3600,
      filterQ: 0.7,
      gainScale: 0.58,
      sfxNotes: [523.25, 587.33, 659.25, 783.99, 880, 987.77, 1046.5, 1318.51],
      bgmNotes: [
        523.25, 659.25, 783.99, 659.25,
        587.33, 739.99, 880, 739.99,
        523.25, 659.25, 1046.5, 783.99,
        659.25, 587.33, 523.25, 0,
      ],
      bgmBass: [130.81, 146.83, 130.81, 196],
      bgmWave: 'square',
      bgmStepMs: 175,
      bgmVol: 0.068,
      bgmDecay: 0.14,
      bgmFilterHz: 2600,
    },
  },
  {
    id: 'cyber',
    name: 'Cyber synth',
    subtitle: 'Synthwave pulse',
    recipe: {
      sfxStyle: 'cyber',
      wave: 'sawtooth',
      scale: [0, 2, 3, 5, 7, 8, 10],
      pitchRatio: 0.78,
      detune: 14,
      bufferRate: 0.88,
      filterType: 'lowpass',
      filterFreq: 1500,
      filterQ: 4.5,
      gainScale: 0.62,
      sfxNotes: [220, 261.63, 293.66, 329.63, 392, 440, 523.25, 587.33],
      bgmNotes: [
        220, 220, 329.63, 261.63,
        196, 196, 293.66, 246.94,
        174.61, 174.61, 261.63, 220,
        164.81, 246.94, 329.63, 293.66,
      ],
      bgmBass: [110, 98, 87.31, 82.41],
      bgmWave: 'sawtooth',
      bgmStepMs: 205,
      bgmVol: 0.072,
      bgmDecay: 0.19,
      bgmFilterHz: 1500,
    },
  },
  {
    id: 'musicbox',
    name: 'Cozy music box',
    subtitle: 'Bright bell tones',
    recipe: {
      sfxStyle: 'musicbox',
      wave: 'sine',
      scale: [0, 2, 4, 7, 9, 11],
      pitchRatio: 2.0,
      detune: 2,
      bufferRate: 1.24,
      filterType: 'highshelf',
      filterFreq: 1800,
      filterQ: 0.7,
      filterGainDb: 6.0,
      gainScale: 0.95,
      sfxNotes: [783.99, 880, 987.77, 1046.5, 1174.66, 1318.51, 1567.98, 1760],
      bgmNotes: [
        783.99, 987.77, 1174.66, 987.77,
        0, 783.99, 659.25, 880,
        1046.5, 880, 0, 659.25,
        783.99, 1046.5, 1318.51, 0,
      ],
      bgmBass: [261.63, 220, 174.61, 196],
      bgmWave: 'sine',
      bgmStepMs: 295,
      bgmVol: 0.095,
      bgmDecay: 0.42,
      bgmFilterHz: 5200,
    },
  },
  {
    id: 'woodfish',
    name: 'Zen woodblock',
    subtitle: 'Warm hollow tap',
    recipe: {
      sfxStyle: 'woodfish',
      wave: 'sine',
      scale: [0, 2, 4, 7, 9],
      pitchRatio: 0.56,
      detune: 0,
      bufferRate: 0.78,
      filterType: 'lowpass',
      filterFreq: 950,
      filterQ: 3.0,
      gainScale: 1.2,
      pitchDrop: 0.58,
      sfxNotes: [293.66, 329.63, 369.99, 392, 440, 493.88],
      bgmNotes: [
        329.63, 0, 392, 0,
        440, 0, 0, 392,
        329.63, 0, 293.66, 0,
        261.63, 0, 329.63, 0,
      ],
      bgmBass: [130.81, 164.81, 146.83, 130.81],
      bgmWave: 'sine',
      bgmStepMs: 360,
      bgmVol: 0.115,
      bgmDecay: 0.32,
      bgmFilterHz: 1150,
    },
  },
];

/** Built-in templates known to ship their own looping background music (also detected dynamically at runtime). */
export const TEMPLATES_WITH_NATIVE_BGM: ReadonlySet<string> = new Set([
  'tile-stack',
  'bus-queue-sort',
]);

const PACK_MAP = new Map<string, GameAudioPack>(GAME_AUDIO_PACKS.map(pack => [pack.id, pack]));

export function isBuiltInSoundPackId(value: unknown): value is BuiltInSoundPackId {
  return typeof value === 'string' && PACK_MAP.has(value);
}

export function normalizeSoundId(value: unknown): BuiltInSoundPackId {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (PACK_MAP.has(trimmed)) return trimmed as BuiltInSoundPackId;
  }
  return ORIGINAL_SOUND_ID;
}

export function soundPackFor(soundId: string | undefined): GameAudioPack {
  return PACK_MAP.get(soundId ?? '') ?? GAME_AUDIO_PACKS[0];
}

export function sanitizeBgmName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.replace(/[\r\n\u0000-\u001f]+/g, ' ').trim();
  if (!cleaned) return undefined;
  return cleaned.length > MAX_BGM_NAME_LENGTH ? cleaned.slice(0, MAX_BGM_NAME_LENGTH) : cleaned;
}

const SKIN_SOUND_RECOMMENDATION: Record<string, BuiltInSoundPackId> = {
  // 8 shared preset skins (PR #422 & PR #441)
  'guochao-ink': 'guofeng',
  'retro-pixel': 'retro8bit',
  'hyper-cartoon': 'retro8bit',
  'wasteland-comic': 'cyber',
  'spooky-toon': 'cyber',
  'cozy-handpainted': 'musicbox',
  'tactile-toy': 'woodfish',
  'meme-doodle': 'woodfish',
  // Theme skins across the other 14 quick-remix templates
  pagoda: 'guofeng',
  ninja: 'guofeng',
  robot: 'retro8bit',
  rally: 'retro8bit',
  dino: 'retro8bit',
  pirate: 'retro8bit',
  castle: 'retro8bit',
  navy: 'retro8bit',
  jungle: 'retro8bit',
  space: 'cyber',
  lava: 'cyber',
  halloween: 'cyber',
  candy: 'musicbox',
  bakery: 'musicbox',
  xmas: 'musicbox',
  snow: 'musicbox',
  ice: 'musicbox',
  garden: 'musicbox',
  forest: 'musicbox',
  sea: 'musicbox',
  gems: 'musicbox',
  toy: 'woodfish',
  sunset: 'woodfish',
  tropic: 'woodfish',
  desert: 'woodfish',
};

/**
 * Suggests a matching built-in sound pack when the player picks a themed skin.
 * Returns `null` on `original` or AI-drawn themes so the picker stays quiet by default.
 */
export function recommendedSoundPackForSkin(skinId: string | undefined): GameAudioPack | null {
  if (!skinId || skinId === 'original' || skinId.startsWith('ai-')) return null;
  const recId = SKIN_SOUND_RECOMMENDATION[skinId];
  if (!recId || recId === ORIGINAL_SOUND_ID) return null;
  return PACK_MAP.get(recId) ?? null;
}

/** Guesses a fitting SFX voice pack from a free-text AI music prompt so clicks match the generated track. */
export function matchSoundPackForPrompt(prompt: string): BuiltInSoundPackId | null {
  const text = prompt.toLowerCase();
  if (/古风|古筝|国潮|竹笛|修仙|琵琶|京都|茶室|guzheng|koto|bamboo|zen flute|oriental/.test(text)) return 'guofeng';
  if (/8-?bit|像素|红白机|街机|复古|chiptune|arcade|nes|pixel|retro/.test(text)) return 'retro8bit';
  if (/赛博|电音|霓虹|合成器|电子|科幻|废土|cyber|synth|neon|edm|techno|laser|space/.test(text)) return 'cyber';
  if (/八音盒|治愈|温馨|咖啡|童话|绘本|甜品|圣诞|music\s*box|lullaby|cozy|cafe|bell|piano|fairy/.test(text)) return 'musicbox';
  if (/木鱼|禅|解压|敲击|冥想|woodblock|temple|lo-?fi|calm|ambient/.test(text)) return 'woodfish';
  return null;
}

/** Compact JSON-serializable map of active non-original pack recipes for inline iframe injection. */
export function serializedAudioPackRecipes(): Record<string, GameAudioPackRecipe> {
  const out: Record<string, GameAudioPackRecipe> = {};
  for (const pack of GAME_AUDIO_PACKS) {
    if (pack.recipe) out[pack.id] = pack.recipe;
  }
  return out;
}
