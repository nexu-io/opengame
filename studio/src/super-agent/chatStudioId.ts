import { modeToSuperAgentIntent, type SuperAgentChat, type SuperAgentModeId } from '../../../shared/super-agent';

export function resolveLiveMediaStudioId(
  chat: Pick<SuperAgentChat, 'projectKind' | 'intent'>,
): 'game' | 'motion' | 'design' | 'super_agent' {
  if (chat.projectKind === 'game' || chat.intent === 'game') return 'game';
  if (chat.projectKind === 'motion' || chat.intent === 'video' || chat.intent === 'audio') return 'motion';
  if (
    chat.projectKind === 'design'
    || chat.intent === 'design'
    || chat.intent === 'website'
    || chat.intent === 'slides'
    || chat.intent === 'document'
    || chat.intent === 'poster'
    || chat.intent === 'brand'
    || chat.intent === 'image'
  ) {
    return 'design';
  }
  return 'super_agent';
}

export function resolvePickerStudioId(
  mode: SuperAgentModeId | 'poster' | null,
  chat?: Pick<SuperAgentChat, 'projectKind' | 'intent'> | null,
): ReturnType<typeof resolveLiveMediaStudioId> {
  return resolveLiveMediaStudioId(mode ? { intent: modeToSuperAgentIntent(mode) } : chat ?? {});
}
