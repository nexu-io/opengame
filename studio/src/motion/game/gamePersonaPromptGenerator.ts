import type { GameGenre } from '../../../../shared/game-contract';
import type { GameCreatorPersona, GamePersonaAudience } from '../../../../shared/game-persona-contract';
import type { ModeComposerOptions } from '../../super-agent/ModeComposerControls';
import { MECHANIC_DESCRIPTORS, type MechanicId } from './gameMarketTrends';

export type GeneratedPersonaPrompt = {
  title: string;
  prompt: string;
  optionsPatch: Partial<ModeComposerOptions>;
  summaryTags: string[];
};

const GENRE_TWISTS_EN: Record<GameGenre, readonly string[]> = {
  casual: [
    'one-hand tactile physics cascades with escalating 60-second combo streaks',
    'satisfying drag-and-snap spatial puzzles with instant retry and juicy sound pops',
  ],
  shooter: [
    'auto-firing roguelike wave survival with 1-of-3 elemental skill evolutions between waves',
    'twin-stick neon arena blaster with ricochet shots and bullet-time dash pickups',
  ],
  platformer: [
    'crisp coyote-time grapple platforming through clockwork sky islands with speedrun splits',
    'wall-jumping dungeon dash with bounce pads, crumbling bridges, and secret relic rooms',
  ],
  strategy: [
    'compact lane-defense tactics where merging units unlocks combo synergies against waves',
    'turn-based hex territory puzzle with chain-reaction captures in under 3 minutes',
  ],
  racing: [
    'one-thumb drift-and-boost arcade sprints with nitro gates and ghost lap rivals',
    'chaotic bumper-kart physics arena with grapple hooks and crumbling track tiles',
  ],
  story: [
    'atmospheric mystery visual novel with clue-board deductions and branching trust choices',
    'cozy late-night diner story game where serving custom orders unlocks hidden character arcs',
  ],
  horror: [
    'tense flashlight-battery escape in an abandoned retro subway with audio-cue stealth',
    'eerie anomaly-spotting night shift monitor game with escalating environmental twists',
  ],
};

const GENRE_TWISTS_ZH: Record<GameGenre, readonly string[]> = {
  casual: [
    '单手爽快物理连锁反应与 60 秒冲榜连击节奏',
    '强解压吸附手感与零等待重开的轻度关卡解谜',
  ],
  shooter: [
    '自动射击肉鸽割草波次防守，每波三选一元素技能进化构筑流派',
    '快节奏霓虹弹幕竞技场，带子弹反弹与闪避冲刺拾取',
  ],
  platformer: [
    '丝滑钩爪与二段跳机关闯关，加入速通计时与隐藏遗物收集',
    '踩墙跳跃的像素地牢冲刺，结合弹跳板与限时塌陷机关',
  ],
  strategy: [
    '轻量化合成布阵塔防，同色棋子合成解锁羁绊技能抵御波次进攻',
    '3 分钟一局的六边形地块连锁占领策略对战',
  ],
  racing: [
    '单指弯道漂移氮气加速街机竞速，带连击门与幽灵车对手',
    '混乱物理碰碰车擂台，抢夺道具把对手撞出崩塌赛道',
  ],
  story: [
    '带线索拼图板与多分支好感度抉择的悬疑文字冒险',
    '深夜治愈小馆物语，为不同访客制作定制料理并解锁秘密剧情',
  ],
  horror: [
    '依赖手电筒电量管理与声音线索潜行的复古地铁微恐逃脱',
    '夜班监控异常排查玩法，随时间推进出现越来越诡异的细节变化',
  ],
};

const MECHANICS_BY_GENRE: Record<GameGenre, readonly MechanicId[]> = {
  casual: ['match-merge', 'screw-puzzle', 'organizing-unpack', 'puzzle-casual', 'stone-gacha'],
  shooter: ['roguelike-td', 'action-arcade'],
  platformer: ['rpg-idle', 'action-arcade'],
  strategy: ['roguelike-td', 'slg-sim', 'simulation'],
  racing: ['action-arcade', 'parking-sort'],
  story: ['word-trivia', 'simulation'],
  horror: ['organizing-unpack', 'word-trivia'],
};

function pickAt<T>(items: readonly T[], index: number): T {
  return items[Math.abs(index) % items.length];
}

function preferPortrait(audiences: readonly GamePersonaAudience[], genre: GameGenre): boolean {
  if (audiences.includes('monetize') || audiences.includes('casual')) return true;
  if (genre === 'casual' || genre === 'strategy') return true;
  return false;
}

/** Synthesize an original, playable AI prompt tailored to the creator persona's genre, region, and audience. */
export function generatePersonaGamePrompt(
  persona: GameCreatorPersona | null,
  locale = 'en',
  seed = 0,
): GeneratedPersonaPrompt {
  const isZh = locale.toLowerCase().startsWith('zh');
  const genres = persona?.genres.length ? persona.genres : (['casual', 'shooter'] as GameGenre[]);
  const genre = pickAt(genres, seed);
  const audiences = persona?.audiences.length ? persona.audiences : (['casual'] as GamePersonaAudience[]);
  const regions = persona?.regions.length ? persona.regions : ['global'];

  const portrait = preferPortrait(audiences, genre);
  const playableAd = audiences.includes('monetize');
  const mechanicId = pickAt(MECHANICS_BY_GENRE[genre] ?? ['match-merge'], seed + 1);
  const mechanic = MECHANIC_DESCRIPTORS[mechanicId];
  const twist = isZh
    ? pickAt(GENRE_TWISTS_ZH[genre], seed + 2)
    : pickAt(GENRE_TWISTS_EN[genre], seed + 2);

  const regionHint = isZh
    ? (regions.includes('cn') ? '适配微信/抖音小游戏竖屏单手体验与清晰短局奖励循环' : '面向全球网页与移动端玩家，界面简洁直观、开局即玩')
    : (regions.includes('cn') ? 'tailored for instant portrait mini-game sessions' : 'built for instant-play web & mobile players globally');

  const audienceHint = isZh
    ? (playableAd
      ? '前 3 秒自带手势引导、短局目标明确，并保留复活/双倍激励交互口'
      : audiences.includes('social')
        ? '加入高分榜单、搞笑翻车瞬间和适合分享挑战的局内战绩卡'
        : '注重核心操作手感和清晰的成长正反馈')
    : (playableAd
      ? 'with a 3-second hand tutorial, tight 45-second loop, and clear reward retry moments'
      : audiences.includes('social')
        ? 'featuring shareable high-score badges and quick rematch hooks for friends'
        : 'focused on crisp game feel, clear progression, and high replayability');

  const prompt = isZh
    ? `制作一款 100% 原创的${portrait ? '竖屏' : '横屏'}游戏，融合「${twist}」玩法，${regionHint}，${audienceHint}。美术、命名与音效全部原创。`
    : `Create a 100% original ${portrait ? 'portrait' : 'landscape'} ${genre} game featuring ${twist}, ${regionHint}, ${audienceHint}. Use completely original studio art, names, and audio.`;

  return {
    title: mechanic.title,
    prompt,
    optionsPatch: {
      gameGenre: genre,
      gameOrientation: portrait ? 'portrait' : 'landscape',
      gamePlayableAd: playableAd,
      gameTemplate: null,
    },
    summaryTags: [genre, portrait ? 'portrait' : 'landscape', ...(playableAd ? ['playable-ad'] : [])],
  };
}
