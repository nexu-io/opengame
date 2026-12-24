/**
 * Zero-millisecond gateway short-circuit guard for anti-bot social video links (OTVC-61).
 *
 * Reuses the single source of truth `findBlockedSocialUrlInText` in `shared/tv-capabilities.ts`
 * so Pilot/LLM never wastes turns running shell `curl` probes or inventing an unrelated project
 * when a user pastes a Douyin/Xiaohongshu/Bilibili/YouTube/TikTok link for video adaptation.
 */

import socialUrlGuardCopy from '../../../shared/social-url-guard-copy.json' with { type: 'json' };
import { parseTvAdaptationSelection } from '../../../shared/tv-adaptation-handoff.ts';
import { findBlockedSocialUrlInText, isTvAdaptPlatformHost, isTvAdvancedActionEnabled } from '../../../shared/tv-capabilities.ts';

type GuardLang = 'zh-CN' | 'en';

export interface BlockedSocialVideoTurnAttachment {
  kind?: string;
  modality?: string;
  mimeType?: string;
  title?: string;
  filename?: string;
  filePath?: string;
  relativePath?: string;
  label?: string;
  previewUrl?: string;
  url?: string;
}

export interface BlockedSocialVideoTurnInput {
  text: string;
  attachments?: ReadonlyArray<BlockedSocialVideoTurnAttachment>;
  mode?: string | null;
  intent?: string | null;
  isTvConversation?: boolean;
  tvHandoff?: string;
}

export interface BlockedSocialVideoTurnMatch {
  code: 'SOCIAL_VIDEO_URL_UNSUPPORTED';
  actionRequired: 'upload_local_mp4';
  platform: string;
  url: string;
  message: string;
}

const CJK_CHAR_RE = /[\u3400-\u9fff]/;
const VIDEO_EXT_RE = /\.(?:mp4|mov|webm|m4v)(?:[?#]|$)/i;
const URL_TOKEN_RE = /https?:\/\/[^\s<>"'\]}\u3000-\u303f\uff00-\uffef]+/gi;
const TRAILING_PUNCT_RE = /[.,;:!?)'"\]}]+$/;
const NON_TV_MODES = new Set(['design', 'game', 'coding']);

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const EN_VIDEO_SCRAPE_RES = socialUrlGuardCopy.enVideoScrapeKeywords.map(
  keyword => new RegExp(`(?<![a-z0-9])${escapeRegExp(keyword)}(?![a-z0-9])`, 'i'),
);

function extractBlockedUrlFromText(text: string): string {
  URL_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_TOKEN_RE.exec(text)) !== null) {
    const candidate = match[0].replace(TRAILING_PUNCT_RE, '').replace(/[\u3000-\u303f\uff00-\uffef]+$/, '');
    const check = findBlockedSocialUrlInText(candidate, { videoOnly: true });
    if (check && check.code === 'SOCIAL_VIDEO_URL_UNSUPPORTED') return candidate;
  }
  return '';
}

function hasAttachedVideoFile(attachments?: ReadonlyArray<BlockedSocialVideoTurnAttachment>): boolean {
  if (!attachments?.length) return false;
  return attachments.some(att => {
    if (!att || typeof att !== 'object') return false;
    if (typeof att.modality === 'string' && att.modality.trim().toLowerCase() === 'video') {
      return true;
    }
    if (typeof att.mimeType === 'string' && att.mimeType.trim().toLowerCase().startsWith('video/')) {
      return true;
    }
    for (const candidate of [att.title, att.filename, att.filePath, att.relativePath, att.label, att.previewUrl, att.url]) {
      if (typeof candidate === 'string' && VIDEO_EXT_RE.test(candidate.trim())) {
        return true;
      }
    }
    return false;
  });
}

function hasVideoAdaptationIntent(text: string): boolean {
  const withoutUrls = text.replace(URL_TOKEN_RE, ' ');
  if (socialUrlGuardCopy.cjkVideoScrapeKeywords.some(keyword => withoutUrls.includes(keyword))) {
    return true;
  }
  return EN_VIDEO_SCRAPE_RES.some(re => re.test(withoutUrls));
}

function formatPlatformLabel(platform: string | undefined, lang: GuardLang): string {
  const table = socialUrlGuardCopy.platformLabels[lang] as Record<string, string>;
  const key = (platform ?? '').trim().toLowerCase();
  return (key && table[key]) || table.default || platform || 'social platform';
}

function renderBlockedSocialGuidance(platform: string | undefined, url: string, lang: GuardLang): string {
  const label = formatPlatformLabel(platform, lang);
  const urlClause = url ? socialUrlGuardCopy.urlWrapper[lang].replaceAll('{url}', () => url) : '';
  return socialUrlGuardCopy.templates[lang]
    .replaceAll('{platform}', () => label)
    .replaceAll('{urlClause}', () => urlClause);
}

/**
 * Synchronously checks whether a cloud SuperAgent turn should be intercepted at 0ms
 * with an upload-MP4 guidance reply before starting any Pilot session.
 */
export function evaluateBlockedSocialVideoTurn(
  input: BlockedSocialVideoTurnInput,
): BlockedSocialVideoTurnMatch | null {
  const text = typeof input.text === 'string' ? input.text.trim() : '';
  if (!text) return null;

  const blocked = findBlockedSocialUrlInText(text, { videoOnly: true });
  if (!blocked || blocked.code !== 'SOCIAL_VIDEO_URL_UNSUPPORTED') return null;

  // If the user already uploaded a local video file in this turn, let Pilot process it.
  if (hasAttachedVideoFile(input.attachments)) return null;

  const mode = typeof input.mode === 'string' ? input.mode.trim().toLowerCase() : '';
  const intent = typeof input.intent === 'string' ? input.intent.trim().toLowerCase() : '';
  const explicitVideoIntent = hasVideoAdaptationIntent(text);
  const inTvScope = input.isTvConversation === true || mode === 'tv' || intent === 'tv';

  // Avoid false-positiving non-TV chats (e.g. referencing a Bilibili/RedNote article in a Design or Game brief)
  // unless the user explicitly asks to scrape/adapt/remake the video.
  if (!inTvScope && (NON_TV_MODES.has(mode) || NON_TV_MODES.has(intent)) && !explicitVideoIntent) {
    return null;
  }
  if (!inTvScope && !explicitVideoIntent) {
    return null;
  }

  // A TV launch can nominate one source for the scoped importer. This is
  // routing only. The TV API still verifies the Pilot identity, feature
  // flag, workspace, supported platform and permitted destination.
  if (mode === 'tv' && input.tvHandoff && !input.attachments?.length && isTvAdvancedActionEnabled('adapt_drama')) {
    const selection = parseTvAdaptationSelection(input.tvHandoff);
    if (selection?.subAction === 'analyze' && !selection.blobSha256 && text.match(/https?:\/\//gi)?.length === 1) {
      const source = URL.parse(extractBlockedUrlFromText(text));
      if (source && isTvAdaptPlatformHost(source.hostname) && !source.port &&
          !source.username && !source.password && !VIDEO_EXT_RE.test(source.pathname)) return null;
    }
  }

  const lang: GuardLang = CJK_CHAR_RE.test(text) ? 'zh-CN' : 'en';
  const platform = blocked.platform ?? 'social';
  const url = extractBlockedUrlFromText(text);
  return {
    code: 'SOCIAL_VIDEO_URL_UNSUPPORTED',
    actionRequired: 'upload_local_mp4',
    platform,
    url,
    message: renderBlockedSocialGuidance(platform, url, lang),
  };
}
