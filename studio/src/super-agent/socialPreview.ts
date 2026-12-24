import { loadPreviewSource } from '../utils/socialPreviewSource';
import type { SuperAgentHandoffPayload } from '../../../shared/capability-hub';

type DevPreview = {
  id: string;
  title: string;
  poster: string;
  previewVideo: string;
  brief: string;
};

type Form = { upload: string; hint: string; example: string };
type Scene = { scene: string; prompt: string };
type CatalogEntry = DevPreview & {
  briefEn?: string;
  badge: string;
  tags: string[];
  form: Form;
  seconds: number;
  zh: Scene;
  en: Form & Scene & { title: string; badge: string };
};

function isText(value: unknown): value is string {
  return typeof value === 'string' && Boolean(value.trim());
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isPreview(value: unknown): value is DevPreview & Record<string, unknown> {
  return isObject(value) && [value.id, value.title, value.poster, value.previewVideo, value.brief].every(isText);
}

function isEntry(value: unknown): value is CatalogEntry {
  if (!isObject(value) || !isObject(value.form) || !isObject(value.zh) || !isObject(value.en)) return false;
  const { form, zh, en } = value;
  return isPreview(value) && typeof value.seconds === 'number' && Number.isFinite(value.seconds) && value.seconds > 0
    && Array.isArray(value.tags) && value.tags.every(tag => typeof tag === 'string')
    && (value.briefEn === undefined || isText(value.briefEn))
    && [value.badge, form.upload, form.hint, form.example, zh.scene, zh.prompt,
      en.title, en.scene, en.badge, en.upload, en.hint, en.example, en.prompt].every(isText);
}

// The original single-card endpoint returns a scene excerpt without the composer instructions.
function legacyBrief(zh: boolean, brief: string) {
  const direction = zh
    ? '「暮色星星派对」默认分镜。缺图时只提醒我上传一张清晰的宠物照。有图时以我的创意为准，保留从货台滑落到开盖的连续动作。照片只作为角色参考，不做首帧或尾帧。先核验通道是否支持独立主体参考，支持时只绑定一张原图。仅在明确不支持独立参考、可文生视频且能看懂原图时，按照片的主体特征转写并说明相似度有限。否则在提交前换到已验证支持独立参考的通道，遵守用户指定的模型和预算。一次生成 13 秒 9:16 原声短片，保留原片，不做后期。若只要求预览则仅返回文字。'
    : 'Twilight Star Party storyboard. If the pet photo is missing, ask for it first. Follow my creative changes while keeping the continuous fall and reveal. Use the photo for character identity only, never as frame one. Never use an end frame. Verify independent subject reference support before binding the single photo. Only if unavailable and you can see the photo and use text-to-video, describe the pet and disclose approximate likeness. Otherwise select a verified reference channel before submission, respecting locked models and budget. Generate one 13-second 9:16 video with original audio in one take. Keep the raw output. For a preview request, return text only.';
  return direction + '\n' + brief;
}

function legacyEntry(preview: DevPreview): CatalogEntry {
  return {
    ...preview, seconds: 13, badge: '宠物短片', tags: ['宠物', '开箱'],
    form: {
      upload: '上传宠物照',
      hint: '下一步在对话框上传一张宠物照。留空即可复刻，也可以写下你想改的动作或场景。',
      example: '例如，最后让小狗向镜头挥挥爪',
    },
    zh: { scene: '暮色星星派对', prompt: '请用我上传的宠物照，复刻「意外开箱」竖屏短片。' },
    en: {
      title: 'Surprise Unboxing', scene: 'Twilight Star Party', badge: 'Pet video', upload: 'Upload pet photo',
      hint: 'Upload a pet photo in the chat. Leave the idea blank to follow the video, or describe a new action or scene.',
      example: 'For example, have the puppy wave at the end',
      prompt: 'Recreate Surprise Unboxing with my pet photo as a vertical video.',
    },
    brief: legacyBrief(true, preview.brief), briefEn: legacyBrief(false, preview.brief),
  };
}

export function prepareSocialPreview(preview: DevPreview | CatalogEntry) {
  const entry = isEntry(preview) ? preview : legacyEntry(preview);
  const { id, title, poster, previewVideo, seconds, brief, briefEn, en } = entry;
  const card = {
    id, poster, previewVideo, seconds, aspect: '9:16', category: 'social',
    titleZh: title, titleEn: en.title, tags: entry.tags.join(' '),
    zh: { ...entry.form, ...entry.zh, badge: entry.badge }, en,
  };
  function draft(idea: string, zh: boolean): SuperAgentHandoffPayload {
    const label = zh ? card.titleZh : card.titleEn;
    const { prompt, scene, upload } = zh ? card.zh : card.en;
    return {
      prompt: [prompt, idea.trim()].filter(Boolean).join('\n'),
      title: label, newChat: false, autoSend: false, interactionTrack: 'direct',
      storyboard: {
        title: label + ' · ' + scene,
        text: zh ? brief : briefEn ?? brief,
        seedPrompt: prompt, uploadLabel: upload,
      },
    };
  }
  return { card, draft };
}

export async function loadSocialPreview(signal: AbortSignal) {
  const source = await loadPreviewSource(signal);
  if (!Array.isArray(source)) {
    if (!isPreview(source) || source.id !== 'surprise-unboxing') throw new Error('Unexpected preview');
    return [prepareSocialPreview(source)];
  }
  if (!source.length || !source.every(isEntry) || new Set(source.map(item => item.id)).size !== source.length) {
    throw new Error('Invalid preview catalog');
  }
  return source.map(prepareSocialPreview);
}
