import type { GalleryTemplate } from '../../../shared/catalog';
import type { SuperAgentResourceAttachment } from '../../../shared/super-agent';
import type { MotionSkill } from '../motion/skillCatalog';

export type ShowcaseResource = SuperAgentResourceAttachment & { prompt?: string };

export function motionTemplatePromptCard(tpl: GalleryTemplate): ShowcaseResource {
  return {
    id: tpl.id,
    kind: 'motion-template',
    title: tpl.title,
    subtitle: tpl.brand || tpl.subtitle || tpl.collection || 'Motion',
    previewUrl: tpl.posterUrl,
    tags: tpl.tags,
    prompt: [tpl.description?.trim(), tpl.styleDescription?.trim()].filter(Boolean).join('\n\n') || tpl.title,
  };
}

export function motionSkillToAttachment(skill: MotionSkill): SuperAgentResourceAttachment {
  return {
    id: skill.id,
    kind: 'skill',
    title: skill.title,
    subtitle: `${skill.category} · ${skill.useWhen}`,
    previewUrl: skill.cover?.poster || skill.cover?.gif,
    tags: [skill.category],
  };
}
