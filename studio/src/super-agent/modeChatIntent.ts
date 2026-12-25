import type { SuperAgentIntent } from '../../../shared/super-agent';
import type { SuperAgentCreationModeId } from './ModeResourceShowcase';

export function modeChatIntent(mode?: SuperAgentCreationModeId | null): SuperAgentIntent | undefined {
  if (mode === 'game') return 'game';
  if (mode === 'design') return 'design';
  if (mode === 'research') return 'research';
  if (mode === 'visualization') return 'visualization';
  if (mode === 'motion' || mode === 'media') return 'video';
  return undefined;
}
