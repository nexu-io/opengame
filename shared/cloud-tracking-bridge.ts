import type {
  V2AttachmentKind,
  V2Caller,
  V2CanonicalToolName,
  V2ClientApp,
  V2CreateMode,
  V2FailureCategory,
  V2FeedbackAction,
  V2FeedbackRating,
  V2FeedbackReasonTag,
  V2FeedbackScene,
  V2Outcome,
  V2Studio,
  V2TurnFailureCode,
  V2TurnFailureStage,
  V2UsableVerification,
  V2WorkType,
  V2WorkspaceType,
} from '../tracking/v2/enums.ts';

export interface CloudTrackingBridgeActor {
  readonly accountId: string;
  readonly externalWorkspaceId: string | null;
  readonly workspaceType: V2WorkspaceType;
  readonly email?: string | null;
  readonly traceId?: string | null;
  readonly caller?: V2Caller;
  readonly clientApp?: V2ClientApp;
  readonly chatId?: string;
  readonly turnId?: string;
}

export interface CloudBridgeWorkCreatedEvent {
  readonly workId: string;
  readonly workType: V2WorkType;
  readonly studio: V2Studio;
  readonly createMode: V2CreateMode;
  readonly templateId?: string;
  readonly sourceWorkId?: string;
  readonly refShareId?: string;
  readonly chatId?: string;
  readonly caller: V2Caller;
  readonly clientApp?: V2ClientApp;
  readonly createdAt?: Date;
}

export interface CloudBridgeWorkUsableEvent {
  readonly workId: string;
  readonly workType: V2WorkType;
  readonly studio: V2Studio;
  readonly dedupKey: string;
  readonly verification: V2UsableVerification;
  readonly hasManualEdit?: boolean;
  readonly chatId?: string;
  readonly turnId?: string;
  readonly workCreatedAt?: Date | null;
}

export interface CloudBridgeTurnStartedEvent {
  readonly turnId: string;
  readonly chatId: string;
  readonly workId?: string;
  readonly workType: V2WorkType;
  readonly studio: V2Studio;
  readonly turnIndex: number;
  readonly attachmentCount: number;
  readonly attachmentKinds: readonly V2AttachmentKind[];
  readonly traceId: string;
}

export interface CloudBridgeTurnFinishedEvent {
  readonly turnId: string;
  readonly chatId: string;
  readonly workId?: string;
  readonly workType: V2WorkType;
  readonly studio: V2Studio;
  readonly turnIndex: number;
  readonly outcome: V2Outcome;
  readonly failureStage?: V2TurnFailureStage;
  readonly failureCode?: V2TurnFailureCode;
  readonly failureCategory?: V2FailureCategory;
  readonly isWorkModified: boolean;
  readonly isUsableAfterTurn: boolean;
  readonly isWorkUsableBeforeTurn: boolean;
  readonly durationMs: number;
  readonly firstOutputMs?: number;
  readonly toolCallCount: number;
  readonly toolFailureCount: number;
  readonly toolSequence: readonly V2CanonicalToolName[];
  readonly attachmentCount: number;
  readonly attachmentKinds: readonly V2AttachmentKind[];
  readonly modelId?: string;
  readonly inputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly outputTokens?: number;
  readonly isContextCompacted?: boolean;
  readonly traceId?: string;
  readonly userText?: string;
  readonly assistantText?: string;
  readonly toolCalls?: ReadonlyArray<{
    readonly toolName: V2CanonicalToolName;
    readonly status: string;
    readonly inputText?: string;
    readonly outputText?: string;
  }>;
  readonly occurredAt?: Date;
}

export interface CloudBridgeFeedbackEvent {
  readonly submissionId: string;
  readonly feedbackId: string;
  readonly feedbackScene: V2FeedbackScene;
  readonly action: V2FeedbackAction;
  readonly rating?: V2FeedbackRating;
  readonly score?: number;
  readonly reasonTags?: readonly V2FeedbackReasonTag[];
  readonly note?: string;
  readonly workId?: string;
  readonly workType: V2WorkType;
  readonly studio: V2Studio;
  readonly chatId?: string;
  readonly turnId?: string;
  readonly exportId?: string;
}

export interface CloudTrackingBridgeHooks {
  onWorkCreated(actor: CloudTrackingBridgeActor, event: CloudBridgeWorkCreatedEvent): Promise<void> | void;
  onWorkUsableReached(actor: CloudTrackingBridgeActor, event: CloudBridgeWorkUsableEvent): Promise<void> | void;
  onTurnStarted(
    actor: CloudTrackingBridgeActor,
    event: CloudBridgeTurnStartedEvent,
  ): Promise<{ isWorkUsableBeforeTurn: boolean }>;
  onTurnFinished(actor: CloudTrackingBridgeActor, event: CloudBridgeTurnFinishedEvent): Promise<void> | void;
  onFeedbackSubmitted(actor: CloudTrackingBridgeActor, event: CloudBridgeFeedbackEvent): Promise<void> | void;
}
