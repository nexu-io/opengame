import { describe, expect, it } from 'vitest';
import {
  buildGameSocialSharePayload,
  isLocalHostUrl,
  isPublicShareUrl,
  socialSharePlatformsForLocale,
} from '../../../../shared/game-social-share';

describe('game-social-share (Open Design pattern)', () => {
  it('classifies localhost vs public HTTP(S) URLs accurately', () => {
    expect(isLocalHostUrl('http://127.0.0.1:5173/agent?mode=game')).toBe(true);
    expect(isLocalHostUrl('http://localhost:4174/profile')).toBe(true);
    expect(isLocalHostUrl('https://open-design.app/artifact/123/abc?kind=game')).toBe(false);

    expect(isPublicShareUrl('http://127.0.0.1:5173/agent?mode=game')).toBe(false);
    expect(isPublicShareUrl('https://open-design.app/artifact/123/abc?kind=game')).toBe(true);
    expect(isPublicShareUrl('javascript:alert(1)')).toBe(false);
  });

  it('builds game share intent URLs and newline-separated copy text for English locales', () => {
    const payload = buildGameSocialSharePayload({
      kind: 'game',
      title: 'Neon Drift',
      genre: 'Racing',
      url: 'https://opengame.studio/play/neon-drift',
      locale: 'en',
    });

    expect(payload.kind).toBe('game');
    expect(payload.url).toBe('https://opengame.studio/play/neon-drift');
    expect(payload.text).toContain('Neon Drift');
    expect(payload.text).toContain('Racing');
    expect(payload.copyText).toBe(`${payload.text}\nhttps://opengame.studio/play/neon-drift`);

    const x = payload.platforms.find(p => p.platform === 'x')!;
    expect(x.mode).toBe('intent');
    expect(x.shareUrl).toContain('https://twitter.com/intent/tweet?');

    const discord = payload.platforms.find(p => p.platform === 'discord')!;
    expect(discord.mode).toBe('copy-open');
    expect(discord.entryUrl).toBe('https://discord.com/channels/@me');
  });

  it('supports semantic share copy across all 11 locales and locale-aware platform ordering', () => {
    expect(socialSharePlatformsForLocale('zh-CN').slice(0, 3)).toEqual(['wechat', 'xiaohongshu', 'weibo']);
    expect(socialSharePlatformsForLocale('ja').slice(0, 3)).toEqual(['x', 'discord', 'instagram']);
    expect(socialSharePlatformsForLocale('ko').slice(0, 3)).toEqual(['x', 'discord', 'instagram']);

    for (const locale of ['en', 'zh-CN', 'ja', 'ko', 'de', 'fr', 'ru', 'es', 'pt-BR', 'it', 'tr'] as const) {
      const gamePayload = buildGameSocialSharePayload({
        kind: 'game',
        title: 'Star Drift',
        genre: 'Arcade',
        url: 'https://open-design.app/artifact/p1/s1?kind=game',
        locale,
      });
      expect(gamePayload.copyText).toContain('Star Drift');
      expect(gamePayload.copyText.endsWith('\nhttps://open-design.app/artifact/p1/s1?kind=game')).toBe(true);
      expect(gamePayload.platforms).toHaveLength(10);

      const profilePayload = buildGameSocialSharePayload({
        kind: 'creator-profile',
        title: '像素史莱姆工坊',
        creatorHandle: '@slime_studio',
        url: 'https://open-design.app/profile/slime',
        locale,
      });
      expect(profilePayload.text).toContain('像素史莱姆工坊');
      expect(profilePayload.text).toContain('@slime_studio');
      expect(profilePayload.copyText.endsWith('\nhttps://open-design.app/profile/slime')).toBe(true);
    }

    const wechat = buildGameSocialSharePayload({ kind: 'game', title: 'X', locale: 'zh-CN' })
      .platforms.find(p => p.platform === 'wechat')!;
    expect(wechat.mode).toBe('copy-open');
    expect(wechat.entryUrl).toBeUndefined();
  });
});
