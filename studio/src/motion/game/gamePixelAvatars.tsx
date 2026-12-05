import { memo } from 'react';
import type { GameAvatarBackdrop, GamePixelAvatarId } from '../../../../shared/game-persona-contract';
import {
  PIXEL_AVATAR_LABELS,
  PIXEL_SPRITES,
  pixelSpriteRects,
  pixelSpriteViewBox,
} from '../../../../shared/game-pixel-sprites';

export { PIXEL_AVATAR_LABELS, pixelSpriteRects, pixelSpriteViewBox };

export const GamePixelAvatar = memo(function GamePixelAvatar({
  avatarId,
  backdrop = 'mint',
  size = 32,
  className = '',
  label,
}: {
  avatarId: GamePixelAvatarId;
  backdrop?: GameAvatarBackdrop;
  size?: number;
  className?: string;
  label?: string;
}) {
  const rects = pixelSpriteRects(avatarId);
  const viewBox = pixelSpriteViewBox(avatarId);
  return (
    <span
      className={`om-pixel-avatar${className ? ` ${className}` : ''}`}
      data-backdrop={backdrop}
      data-avatar-id={avatarId}
      style={{ width: size, height: size }}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      role={label ? 'img' : undefined}
    >
      <svg
        viewBox={viewBox}
        preserveAspectRatio="xMidYMid meet"
        width={size}
        height={size}
        shapeRendering="crispEdges"
      >
        {rects.map(rect => (
          <rect
            key={`${rect.y}-${rect.x}`}
            x={rect.x}
            y={rect.y}
            width={rect.w}
            height={1}
            fill={rect.fill}
          />
        ))}
      </svg>
    </span>
  );
});

const BACKDROPS: readonly GameAvatarBackdrop[] = ['mint', 'sky', 'amber', 'rose', 'violet', 'slate'];
const AVATAR_KEYS: readonly GamePixelAvatarId[] = Object.keys(PIXEL_SPRITES) as GamePixelAvatarId[];

/** Deterministically pick a consistent pixel avatar + backdrop for any creator handle. */
export function avatarForCreatorHandle(handle: string): { avatarId: GamePixelAvatarId; backdrop: GameAvatarBackdrop } {
  let hash = 2166136261;
  for (let i = 0; i < handle.length; i += 1) {
    hash ^= handle.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const positive = hash >>> 0;
  return {
    avatarId: AVATAR_KEYS[positive % AVATAR_KEYS.length],
    backdrop: BACKDROPS[(positive >>> 4) % BACKDROPS.length],
  };
}

const EN_ADJECTIVES = ['Pixel', 'Turbo', 'Neon', 'Cozy', 'Astro', 'Crispy', 'Glitch', 'Lucky', 'Pocket', 'Hyper', 'Tiny', 'Midnight'];
const EN_NOUNS = ['Slime', 'Arcade', 'Forge', 'Fox', 'Sprite', 'Quest', 'Duck', 'Voxel', 'Byte', 'Noodle', 'Comet', 'Wizard'];

const ZH_PREFIXES = ['像素', '暴走', '霓虹', '摸鱼', '宇宙', '脆皮', '街机', '口袋', '松鼠', '闪光', '深夜', '糖豆'];
const ZH_SUFFIXES = ['史莱姆工坊', '勇者社', '游乐厅', '造梦机', '小分队', '实验室', '鸭鸭社', '狐狸屋', '方块铺', '电玩部', '炼金屋', '冒险团'];

/** Generate a playful indie-game studio / developer handle. */
export function generateFunGameHandle(locale: string, seedOffset = 0): string {
  const entropy = Math.floor(Math.random() * 10000) + seedOffset;
  if (locale.toLowerCase().startsWith('zh')) {
    const prefix = ZH_PREFIXES[Math.abs(entropy) % ZH_PREFIXES.length];
    const suffix = ZH_SUFFIXES[Math.abs(entropy * 7 + 3) % ZH_SUFFIXES.length];
    return `${prefix}${suffix}`;
  }
  const adj = EN_ADJECTIVES[Math.abs(entropy) % EN_ADJECTIVES.length];
  const noun = EN_NOUNS[Math.abs(entropy * 5 + 11) % EN_NOUNS.length];
  const num = 10 + (Math.abs(entropy * 13) % 89);
  return `${adj}${noun}${num}`;
}
