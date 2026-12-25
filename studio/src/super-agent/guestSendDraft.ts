import type { GameCard } from '../../../shared/game-contract';
import type { SuperAgentResourceAttachment } from '../../../shared/super-agent';
import { motionSkills } from '../motion/skillCatalog';
import type { ModeComposerOptions } from './ModeComposerControls';
import type { MotionGallerySelection, SuperAgentCreationModeId } from './ModeResourceShowcase';

export type GuestSendDraft = {
  text: string;
  example: boolean;
  gameTemplate: GameCard | null;
  attachments?: SuperAgentResourceAttachment[];
  projectStarterId?: string;
  motionGallery?: MotionGallerySelection;
  modeId?: SuperAgentCreationModeId | null;
  modeOptions?: ModeComposerOptions;
  appliedMoneyDefaultPortrait?: boolean;
};

// Carry public catalog chips only. Private assets, files and project references stay on their original host.
export function guestAttachments(items?: SuperAgentResourceAttachment[]): SuperAgentResourceAttachment[] {
  if (!Array.isArray(items)) return [];
  return items.flatMap<SuperAgentResourceAttachment>(item => {
    if (!item || typeof item.id !== 'string' || !item.id || typeof item.title !== 'string') return [];
    const { kind, id, title, scenario } = item;
    if (kind === 'skill') {
      const skill = motionSkills.find(entry => entry.id === id);
      return skill ? [{ id, kind, title: skill.title }] : [];
    }
    if (kind !== 'design-template' && kind !== 'motion-template' && kind !== 'design-skill') return [];
    return [{ id, title, kind, scenario: typeof scenario === 'string' ? scenario : undefined }];
  });
}
