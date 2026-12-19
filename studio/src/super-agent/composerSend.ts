import type {
  SuperAgentArtifact, SuperAgentChoiceCardResponse, SuperAgentContextTag, SuperAgentEngine,
  SuperAgentFollowUpMode, SuperAgentInteractionTrack, SuperAgentPromptSegment, SuperAgentResourceAttachment,
} from '../../../shared/super-agent';
import type { SuperAgentCreationModeId } from './ModeResourceShowcase';

export interface ComposerSendOptions {
  segments?: SuperAgentPromptSegment[];
  hiddenInstructions?: string;
  contextTags?: SuperAgentContextTag[];
  mode?: SuperAgentCreationModeId;
  workingDir?: string;
  overrideAttachments?: SuperAgentResourceAttachment[];
  initialArtifact?: Partial<SuperAgentArtifact>;
  followUpBehavior?: SuperAgentFollowUpMode;
  /** Reuse a caller-owned requestId so retries of the same logical send are deduplicated by the gateway. */
  requestId?: string;
  /** Told which conversation the message went to (the running one, or the one created for it). */
  onTargetChat?: (chatId: string) => void;
  /** Leave the composer's draft attachments untouched (system-initiated sends such as account resume). */
  keepDraftAttachments?: boolean;
  /** Run this turn on another Agent (recovery after a sign-in failure); the selection follows it. */
  engine?: SuperAgentEngine;
  interactionTrack?: SuperAgentInteractionTrack;
  supportsChoiceCard?: boolean;
  choiceCardResponse?: SuperAgentChoiceCardResponse;
}
