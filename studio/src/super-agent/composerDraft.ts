import type { GameCard } from '../../../shared/game-contract';
import type {
  SuperAgentArtifact, SuperAgentChoiceCardResponse, SuperAgentContextTag, SuperAgentEngine,
  SuperAgentFollowUpMode, SuperAgentInteractionTrack, SuperAgentPromptSegment, SuperAgentResourceAttachment,
} from '../../../shared/super-agent';
import type { ComposerSnapshot } from './ConversationPromptEditor';
import type { MotionGallerySelection, SuperAgentCreationModeId } from './ModeResourceShowcase';
import type { ModeComposerOptions } from './ModeComposerControls';
import type { ComposerExample } from './composerExample';
import type { MotionSelection } from './motionComposerTracking';

// A cloud guest's draft, kept across the sign-in page round trip started from the send button (OPEND-6277 / OPEND-6439 / OPEND-6463).
export const GUEST_SEND_DRAFT_KEY = 'om:sa-guest-send-draft';
export type GuestSendDraft = {
  text: string;
  example: boolean;
  gameTemplate: GameCard | null;
  projectStarterId?: string;
  motionGallery?: MotionGallerySelection;
  motionSelection?: MotionSelection;
  modeId?: SuperAgentCreationModeId | null;
  modeOptions?: ModeComposerOptions;
  appliedMoneyDefaultPortrait?: boolean;
  returnTo?: string;
  savedAt?: number;
};

export type DraftStudio = 'create' | 'game' | 'motion' | 'design';

export type ComposerDraft = ComposerSnapshot & {
  attachments: SuperAgentResourceAttachment[];
  hiddenInstructions?: string;
  contextTags?: SuperAgentContextTag[];
  modeId: SuperAgentCreationModeId | null;
  modeOptions: ModeComposerOptions;
  appliedMoneyDefaultPortrait: boolean;
  editedKeys: string[];
  starter: string | MotionGallerySelection | null;
  example: ComposerExample | null;
};

export type AgentSelection = {
  runtimeId?: string;
  engine: SuperAgentEngine;
  model: string;
  reasoning: string;
};

export type ComposerSendMeta = {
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
  turnRequestId?: string;
  /** Told which conversation the message went to (the running one, or the one created for it). */
  onTargetChat?: (chatId: string) => void;
  /** Leave the composer's draft attachments untouched (system-initiated sends such as account resume). */
  keepDraftAttachments?: boolean;
  /** Run this turn on another Agent (recovery after a sign-in failure); the selection follows it. */
  engine?: SuperAgentEngine;
  /** Explicit cloud model override for switch and retry. */
  model?: string;
  interactionTrack?: SuperAgentInteractionTrack;
  supportsChoiceCard?: boolean;
  choiceCardResponse?: SuperAgentChoiceCardResponse;
};
