import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { isClientRequestId, uuidForRequest } from '../../gateway/request-uuid.ts';
import type { ManagedSessionDetail, ManagedSessionSummary } from '../../shared/personal-agent.ts';
import type { PersonalAgentSessionsPort } from '../personal-agent/types.ts';
import {
  ASYNC_JOB_POLL_INTERVAL_MS,
  DEFAULT_ASYNC_JOB_WATCH_TIMEOUT_MS,
  SYNC_JOB_TIMEOUT_MS,
  ensureOdiWorkspaceLinkForOrigin,
  requiredActionForJob,
  submitAndAwaitTurnJob,
  syntheticEventForJob,
  watchAsyncTurnJob,
  type TurnJobPayload,
} from './cloud-turn-job-types.ts';
import {
  decodeTurnJobBytes,
  encodeTurnJobBytes,
  MAX_TURN_JOB_MEDIA_BYTES,
} from './codecs/turn-job-media.ts';
import { buildChannelErrorOutbound, resolveChannelWorkspaceName } from './error-presenter.ts';
import { isChinesePrompt } from './interaction.ts';
import {
  formatDirectTurnResult,
  sanitizeSessionContextMeta,
  type ChannelActorAction,
  type ChannelRouterDeps,
} from './router-helpers.ts';
import type { CloudTurnJob, CloudTurnJobPort } from './turn-job-port.ts';
import {
  PERSONAL_AGENT_SESSION_ID,
  type ChannelDeployPort,
  type ChannelDeployResult,
  type ChannelOwner,
  type ChannelReactionHandle,
  type ChannelSuperAgentRunner,
  type ChannelSuperAgentTurnResult,
  type ChannelTurnInboundContext,
  type ChannelUploadedAttachment,
  type InboundChannelEvent,
  type OutboundChannelMessage,
} from './types.ts';

type InteractionAckSnapshot = {
  progressMessageId?: string;
  workingReactionHandle?: ChannelReactionHandle;
};

type TrackedInboundContext = ChannelTurnInboundContext & {
  durableCallbackHandled?: boolean;
  awaitInitialAck?: () => Promise<InteractionAckSnapshot>;
  isSubmittedJobStillRunning?: () => Promise<boolean>;
};

const inboundContextStorage = new AsyncLocalStorage<TrackedInboundContext>();

function attachCallbackInteractionMeta(
  outbound: OutboundChannelMessage,
  inboundCtx: ChannelTurnInboundContext,
): OutboundChannelMessage {
  return {
    ...outbound,
    ...(outbound.replyToMessageId || !inboundCtx.messageId ? {} : { replyToMessageId: inboundCtx.messageId }),
    ...(inboundCtx.progressMessageId ? { progressMessageId: inboundCtx.progressMessageId } : {}),
    ...(inboundCtx.workingReactionHandle ? { workingReactionHandle: inboundCtx.workingReactionHandle } : {}),
  };
}

/**
 * Propagates inbound chat metadata across `personalAgent.handleChannelTurn` so
 * worker `sessions.startAsyncSession` can attach it to durable turn-jobs without
 * widening the frozen `PersonalAgentSessionsPort` signature.
 */
export function runWithChannelInboundContext<T>(
  ctx: TrackedInboundContext,
  fn: () => Promise<T>,
): Promise<T> {
  return inboundContextStorage.run(ctx, fn);
}

/**
 * Worker-side adapters backed strictly by `CloudTurnJobPort` (zero CloudBridge import).
 * Direct turns enqueue asynchronously for callback delivery; deploy & Odi session tools
 * round-trip through the API turn-job consumer.
 */
export function createWorkerTurnJobBridge(
  turnJobs: CloudTurnJobPort,
  options?: { syncTimeoutMs?: number; asyncTimeoutMs?: number; asyncPollIntervalMs?: number },
): {
  runner: ChannelSuperAgentRunner;
  deploy: ChannelDeployPort;
  sessions: PersonalAgentSessionsPort;
} {
  const timeoutMs = options?.syncTimeoutMs ?? SYNC_JOB_TIMEOUT_MS;
  const asyncTimeoutMs = options?.asyncTimeoutMs ?? DEFAULT_ASYNC_JOB_WATCH_TIMEOUT_MS;
  const asyncPollIntervalMs = options?.asyncPollIntervalMs ?? ASYNC_JOB_POLL_INTERVAL_MS;

  const runner: ChannelSuperAgentRunner = {
    async runTurn(owner, input) {
      const activeCtx = inboundContextStorage.getStore();
      const ack = activeCtx?.awaitInitialAck
        ? await activeCtx.awaitInitialAck().catch((): InteractionAckSnapshot => {
            // fail-open: initial ack metadata is optional; callback falls back to sendMessage.
            return {};
          })
        : undefined;
      const inboundContext: ChannelTurnInboundContext | undefined = input.inboundContext
        ? {
            ...input.inboundContext,
            ...(ack?.progressMessageId && !input.inboundContext.progressMessageId
              ? { progressMessageId: ack.progressMessageId }
              : {}),
            ...(ack?.workingReactionHandle && !input.inboundContext.workingReactionHandle
              ? { workingReactionHandle: ack.workingReactionHandle }
              : {}),
          }
        : undefined;
      const job = await turnJobs.submit({
        idempotencyKey: input.requestId,
        workspaceId: owner.workspaceId,
        channelId: input.channelId,
        payload: {
          kind: 'run_turn',
          owner,
          input: {
            channelId: input.channelId,
            chatId: input.chatId,
            title: input.title,
            text: input.text,
            hiddenInstructions: input.hiddenInstructions,
            requestId: input.requestId,
            model: input.model,
            paidGenerationPolicy: input.paidGenerationPolicy,
            ...(input.attachments?.length ? { attachments: input.attachments } : {}),
            inboundContext,
          },
        } satisfies TurnJobPayload,
      });
      return {
        chatId: input.chatId ?? job.id,
        state: 'running',
        assistantText: '',
        artifacts: [],
        approvals: [],
      };
    },
    async uploadAttachment(owner, input) {
      const bytesBase64 = encodeTurnJobBytes(input.bytes, MAX_TURN_JOB_MEDIA_BYTES);
      return submitAndAwaitTurnJob<ChannelUploadedAttachment>(
        turnJobs,
        {
          idempotencyKey: `attach:${owner.workspaceId}:${randomUUID()}`,
          workspaceId: owner.workspaceId,
          channelId: 'attachment',
          payload: {
            kind: 'upload_attachment',
            owner,
            input: {
              ...(input.chatId ? { chatId: input.chatId } : {}),
              filename: input.filename,
              mimeType: input.mimeType,
              bytesBase64,
            },
          } satisfies TurnJobPayload,
        },
        timeoutMs,
      );
    },
    async stopTurn(owner, chatId) {
      await turnJobs.cancel(chatId);
      await turnJobs.submit({
        idempotencyKey: `abort:${chatId}:${randomUUID()}`,
        workspaceId: owner.workspaceId,
        channelId: 'control',
        payload: { kind: 'abort_turn', owner, chatId } satisfies TurnJobPayload,
      });
    },
    async answerApproval(owner, chatId, approvalId, approved) {
      return submitAndAwaitTurnJob<ChannelSuperAgentTurnResult>(
        turnJobs,
        {
          idempotencyKey: `approval:${chatId}:${approvalId}:${approved}:${randomUUID()}`,
          workspaceId: owner.workspaceId,
          channelId: 'control',
          payload: { kind: 'answer_approval', owner, chatId, approvalId, approved },
        },
        timeoutMs,
      );
    },
    async getChat(_owner, chatId) {
      const job = await turnJobs.getJob?.(chatId);
      if (!job) return null;
      return {
        chatId: job.id,
        state: job.status === 'cancelled'
          ? 'cancelled'
          : job.status === 'failed'
            ? 'failed'
            : job.status === 'completed'
              ? 'idle'
              : 'running',
        assistantText: '',
        artifacts: [],
        approvals: [],
      };
    },
  };

  const deploy: ChannelDeployPort = {
    publishProject: (owner, input) =>
      submitAndAwaitTurnJob<ChannelDeployResult>(
        turnJobs,
        {
          idempotencyKey: `deploy:pub:${owner.workspaceId}:${input.projectId}:${randomUUID()}`,
          workspaceId: owner.workspaceId,
          channelId: 'deploy',
          payload: { kind: 'deploy_publish', owner, input },
        },
        timeoutMs,
      ),
    getPublicationStatus: (owner, input) =>
      submitAndAwaitTurnJob<ChannelDeployResult>(
        turnJobs,
        {
          idempotencyKey: `deploy:status:${input.projectId}:${randomUUID()}`,
          workspaceId: owner.workspaceId,
          channelId: 'deploy',
          payload: { kind: 'deploy_status', owner, input },
        },
        timeoutMs,
      ),
    stopPublication: (owner, input) =>
      submitAndAwaitTurnJob<ChannelDeployResult>(
        turnJobs,
        {
          idempotencyKey: `deploy:stop:${input.projectId}:${randomUUID()}`,
          workspaceId: owner.workspaceId,
          channelId: 'deploy',
          payload: { kind: 'deploy_stop', owner, input },
        },
        timeoutMs,
      ),
  };

  const sessions: PersonalAgentSessionsPort = {
    listSessions: (owner) =>
      submitAndAwaitTurnJob<ManagedSessionSummary[]>(
        turnJobs,
        {
          idempotencyKey: `pa:list:${owner.workspaceId}:${randomUUID()}`,
          workspaceId: owner.workspaceId,
          channelId: 'odi',
          payload: { kind: 'pa_list_sessions', owner },
        },
        timeoutMs,
      ),
    inspectSession: (owner, chatId) =>
      submitAndAwaitTurnJob<ManagedSessionDetail | null>(
        turnJobs,
        {
          idempotencyKey: `pa:inspect:${chatId}:${randomUUID()}`,
          workspaceId: owner.workspaceId,
          channelId: 'odi',
          payload: { kind: 'pa_inspect_session', owner, chatId },
        },
        timeoutMs,
      ),
    searchSessions: (owner, query) =>
      submitAndAwaitTurnJob<ManagedSessionSummary[]>(
        turnJobs,
        {
          idempotencyKey: `pa:search:${owner.workspaceId}:${randomUUID()}`,
          workspaceId: owner.workspaceId,
          channelId: 'odi',
          payload: { kind: 'pa_search_sessions', owner, query },
        },
        timeoutMs,
      ),
    createAndRunSession: (owner, input) =>
      submitAndAwaitTurnJob<ChannelSuperAgentTurnResult>(
        turnJobs,
        {
          idempotencyKey: `pa:create:${input.requestId}`,
          workspaceId: owner.workspaceId,
          channelId: input.channelId ?? 'odi',
          payload: { kind: 'pa_create_and_run', owner, input },
        },
        timeoutMs,
      ),
    sendToSession: (owner, input) =>
      submitAndAwaitTurnJob<ChannelSuperAgentTurnResult>(
        turnJobs,
        {
          idempotencyKey: `pa:send:${input.requestId}`,
          workspaceId: owner.workspaceId,
          channelId: input.channelId ?? 'odi',
          payload: { kind: 'pa_send_to_session', owner, input },
        },
        timeoutMs,
      ),
    async startAsyncSession(owner, input, onSettled) {
      const activeCtx = inboundContextStorage.getStore();
      const claimPrimaryProgress = Boolean(activeCtx && !activeCtx.durableCallbackHandled);
      const ack = claimPrimaryProgress && activeCtx?.awaitInitialAck
        ? await activeCtx.awaitInitialAck().catch((): InteractionAckSnapshot => {
            // fail-open: initial ack metadata is optional; callback falls back to sendMessage.
            return {};
          })
        : undefined;
      const primaryProgressId = claimPrimaryProgress
        ? (ack?.progressMessageId ?? activeCtx?.progressMessageId)
        : undefined;
      const primaryReactionHandle = claimPrimaryProgress
        ? (ack?.workingReactionHandle ?? activeCtx?.workingReactionHandle)
        : undefined;
      const inboundContext: ChannelTurnInboundContext | undefined = activeCtx
        ? {
            platform: activeCtx.platform,
            chatId: activeCtx.chatId,
            threadKey: activeCtx.threadKey,
            threadId: activeCtx.threadId,
            messageId: activeCtx.messageId,
            ...(primaryProgressId ? { progressMessageId: primaryProgressId } : {}),
            ...(primaryReactionHandle ? { workingReactionHandle: primaryReactionHandle } : {}),
            senderId: activeCtx.senderId,
            senderName: activeCtx.senderName,
            chatType: activeCtx.chatType,
            contextMeta: activeCtx.contextMeta,
          }
        : undefined;
      const job = await turnJobs.submit({
        idempotencyKey: `pa:async:${input.requestId}`,
        workspaceId: owner.workspaceId,
        channelId: input.channelId ?? 'odi',
        payload: {
          kind: 'pa_start_async',
          owner,
          input: {
            ...(input.chatId ? { chatId: input.chatId } : {}),
            title: input.title,
            text: input.text,
            hiddenInstructions: input.hiddenInstructions,
            requestId: input.requestId,
            model: input.model,
            paidGenerationPolicy: input.paidGenerationPolicy,
            channelId: input.channelId,
            ...(input.attachments?.length ? { attachments: input.attachments } : {}),
            ...(inboundContext ? { inboundContext } : {}),
          },
        } satisfies TurnJobPayload,
      });
      if (activeCtx && claimPrimaryProgress) {
        activeCtx.durableCallbackHandled = true;
        activeCtx.isSubmittedJobStillRunning = async () => {
          const current = await turnJobs.getJob?.(job.id);
          return !current || (current.status !== 'completed' && current.status !== 'failed' && current.status !== 'cancelled');
        };
      }
      const chatId = input.chatId
        ?? (isClientRequestId(input.requestId) ? uuidForRequest('og-chat', input.requestId) : job.id);
      watchAsyncTurnJob(turnJobs, job.id, chatId, onSettled, asyncTimeoutMs, asyncPollIntervalMs);
      return { chatId, state: 'running' };
    },
    stopSession: async (owner, chatId) => {
      await submitAndAwaitTurnJob<boolean>(
        turnJobs,
        {
          idempotencyKey: `pa:stop:${chatId}:${randomUUID()}`,
          workspaceId: owner.workspaceId,
          channelId: 'odi',
          payload: { kind: 'pa_stop_session', owner, chatId },
        },
        timeoutMs,
      );
    },
    answerSessionApproval: (owner, chatId, approvalId, accepted) =>
      submitAndAwaitTurnJob<ChannelSuperAgentTurnResult>(
        turnJobs,
        {
          idempotencyKey: `pa:approve:${chatId}:${approvalId}:${accepted}:${randomUUID()}`,
          workspaceId: owner.workspaceId,
          channelId: 'odi',
          payload: { kind: 'pa_answer_approval', owner, chatId, approvalId, accepted },
        },
        timeoutMs,
      ),
    renameSession: (owner, chatId, title) =>
      submitAndAwaitTurnJob<boolean>(
        turnJobs,
        {
          idempotencyKey: `pa:rename:${chatId}:${randomUUID()}`,
          workspaceId: owner.workspaceId,
          channelId: 'odi',
          payload: { kind: 'pa_rename_session', owner, chatId, title },
        },
        timeoutMs,
      ),
  };

  return { runner, deploy, sessions };
}

export type TurnJobConsumerDeps = {
  turnJobs: CloudTurnJobPort;
  routerDeps: ChannelRouterDeps;
  runner: ChannelSuperAgentRunner;
  deploy?: ChannelDeployPort;
  sessions: PersonalAgentSessionsPort;
  authorizeActor?: (
    owner: ChannelOwner,
    event: InboundChannelEvent,
    action: ChannelActorAction,
  ) => Promise<{ allowed: boolean; reason?: string }>;
  logger?: {
    warn: (msg: string, meta?: Record<string, unknown>) => void;
    error: (msg: string, meta?: Record<string, unknown>) => void;
  };
};

/**
 * API-side consumer handler for `og:turnjob:*` jobs produced by `worker-channels`.
 * Validates workspace authorization, executes via CloudChannelAdapters, updates
 * session pointers, completes the job, and enqueues formatted platform callbacks.
 */
export function createTurnJobConsumerHandler(deps: TurnJobConsumerDeps): (job: CloudTurnJob) => Promise<void> {
  const { turnJobs, routerDeps, runner, deploy, sessions, authorizeActor, logger } = deps;
  const waitForTerminalTurn = async (
    owner: ChannelOwner,
    initial: ChannelSuperAgentTurnResult,
    heartbeat: () => Promise<unknown> | undefined,
  ): Promise<ChannelSuperAgentTurnResult> => {
    if (initial.state !== 'running') return initial;
    const deadline = Date.now() + DEFAULT_ASYNC_JOB_WATCH_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, ASYNC_JOB_POLL_INTERVAL_MS));
      await Promise.resolve(heartbeat?.()).catch(() => {
        // fail-open: heartbeat renewal is best-effort while polling the worker chat.
      });
      const current = await runner.getChat(owner, initial.chatId);
      if (current && current.state !== 'running') return current;
    }
    throw new Error(`Timed out waiting for channel turn ${initial.chatId}`);
  };

  return async (job: CloudTurnJob) => {
    const raw = (job.payload && typeof job.payload === 'object' ? job.payload : {}) as Partial<TurnJobPayload> & {
      ownerId?: string;
      chatId?: string;
      title?: string;
      text?: string;
    };

    const payload: TurnJobPayload = raw.kind
      ? (raw as TurnJobPayload)
      : {
          kind: 'run_turn',
          owner: { workspaceId: job.workspaceId, ownerId: String(raw.ownerId ?? '') },
          input: {
            channelId: job.channelId,
            chatId: raw.chatId,
            title: raw.title ?? 'Channel turn',
            text: raw.text ?? '',
            requestId: job.idempotencyKey,
          },
        };

    const isCallbackEligible = payload.kind === 'run_turn' || payload.kind === 'pa_start_async';
    const inboundCtx = isCallbackEligible ? payload.input.inboundContext : undefined;
    const promptText = isCallbackEligible ? payload.input.text : '';
    const event = syntheticEventForJob(job, inboundCtx, promptText);
    const ensureOdiWorkspaceLink = (outbound: OutboundChannelMessage): OutboundChannelMessage =>
      payload.kind === 'pa_start_async'
        ? ensureOdiWorkspaceLinkForOrigin(routerDeps.publicOrigin, event.text, outbound)
        : outbound;

    if (authorizeActor) {
      const authz = await authorizeActor(payload.owner, event, requiredActionForJob(payload));
      if (!authz.allowed) {
        const reason = authz.reason ?? 'forbidden';
        await turnJobs.failJob?.(job.id, reason);
        if (isCallbackEligible && inboundCtx) {
          const workspaceName = await resolveChannelWorkspaceName(routerDeps.store, job.channelId);
          const forbiddenOutbound: OutboundChannelMessage = attachCallbackInteractionMeta(
            ensureOdiWorkspaceLink(buildChannelErrorOutbound({
              platform: inboundCtx.platform,
              chatId: inboundCtx.chatId,
              threadId: inboundCtx.threadId,
              replyToMessageId: inboundCtx.messageId,
              isZh: isChinesePrompt(promptText),
              publicOrigin: routerDeps.publicOrigin,
              workspaceName,
              code: reason === 'owner_only' ? 'DEPLOY_OWNER_ONLY' : 'WORKSPACE_WRITE_FORBIDDEN',
              httpStatus: 403,
              contextMeta: inboundCtx.contextMeta,
            })),
            inboundCtx,
          );
          await turnJobs.enqueueCallback?.({
            deliveryId: `cb-${job.id}`,
            jobId: job.id,
            channelId: job.channelId,
            payload: forbiddenOutbound,
          });
        }
        return;
      }
    }

    try {
      switch (payload.kind) {
        case 'run_turn': {
          await turnJobs.heartbeat(job.id);
          const initial = await runner.runTurn(payload.owner, {
            channelId: payload.input.channelId,
            chatId: payload.input.chatId,
            title: payload.input.title,
            text: payload.input.text,
            hiddenInstructions: payload.input.hiddenInstructions,
            requestId: payload.input.requestId,
            model: payload.input.model,
            paidGenerationPolicy: payload.input.paidGenerationPolicy,
            ...(payload.input.attachments?.length ? { attachments: payload.input.attachments } : {}),
          });
          const heartbeatTimer = setInterval(() => {
            void Promise.resolve(turnJobs.heartbeat?.(job.id)).catch(() => {
              // fail-open: heartbeat renewal is best-effort while the turn runs.
            });
          }, 15_000);
          (heartbeatTimer as unknown as { unref?: () => void }).unref?.();
          if (inboundCtx && initial.chatId && initial.state === 'running') {
            await routerDeps.store.upsertSession({
              channelId: job.channelId,
              externalThreadKey: inboundCtx.threadKey,
              externalChatId: inboundCtx.chatId,
              externalSenderId: inboundCtx.senderId,
              externalSenderName: inboundCtx.senderName ?? null,
              superAgentChatId: initial.chatId,
              contextMeta: sanitizeSessionContextMeta(inboundCtx.contextMeta),
            }).catch(() => {
              // fail-open: session pointer persistence must not cancel the worker turn.
            });
          }
          let result: ChannelSuperAgentTurnResult;
          try {
            result = await waitForTerminalTurn(payload.owner, initial, async () => {
              await turnJobs.heartbeat?.(job.id);
            });
          } finally {
            clearInterval(heartbeatTimer);
          }
          if (inboundCtx) {
            await routerDeps.store.upsertSession({
              channelId: job.channelId,
              externalThreadKey: inboundCtx.threadKey,
              externalChatId: inboundCtx.chatId,
              externalSenderId: inboundCtx.senderId,
              externalSenderName: inboundCtx.senderName ?? null,
              superAgentChatId: result.chatId,
              contextMeta: sanitizeSessionContextMeta(inboundCtx.contextMeta),
            }).catch(() => {
              // fail-open: session pointer update is non-fatal before callback enqueue.
            });
            const outbound = attachCallbackInteractionMeta(
              await formatDirectTurnResult(routerDeps, payload.owner, event, result, false),
              inboundCtx,
            );
            await turnJobs.enqueueCallback?.({
              deliveryId: `cb-${job.id}`,
              jobId: job.id,
              channelId: job.channelId,
              payload: outbound,
            });
          }
          await turnJobs.completeJob?.(job.id, result);
          return;
        }
        case 'upload_attachment': {
          if (!runner.uploadAttachment) {
            throw new Error('Attachment upload is unavailable on this API consumer');
          }
          const bytes = decodeTurnJobBytes(payload.input.bytesBase64, MAX_TURN_JOB_MEDIA_BYTES);
          const uploaded = await runner.uploadAttachment(payload.owner, {
            ...(payload.input.chatId ? { chatId: payload.input.chatId } : {}),
            filename: payload.input.filename,
            mimeType: payload.input.mimeType,
            bytes,
          });
          await turnJobs.completeJob?.(job.id, uploaded);
          return;
        }
        case 'abort_turn': {
          await runner.stopTurn(payload.owner, payload.chatId);
          await turnJobs.completeJob?.(job.id, true);
          return;
        }
        case 'answer_approval': {
          const result = await runner.answerApproval(payload.owner, payload.chatId, payload.approvalId, payload.approved);
          await turnJobs.completeJob?.(job.id, result);
          return;
        }
        case 'deploy_publish': {
          if (!deploy) throw new Error('Deploy adapter is not configured');
          const result = await deploy.publishProject(payload.owner, payload.input);
          await turnJobs.completeJob?.(job.id, result);
          return;
        }
        case 'deploy_status': {
          if (!deploy) throw new Error('Deploy adapter is not configured');
          const result = await deploy.getPublicationStatus(payload.owner, payload.input);
          await turnJobs.completeJob?.(job.id, result);
          return;
        }
        case 'deploy_stop': {
          if (!deploy) throw new Error('Deploy adapter is not configured');
          const result = await deploy.stopPublication(payload.owner, payload.input);
          await turnJobs.completeJob?.(job.id, result);
          return;
        }
        case 'pa_list_sessions': {
          const result = await sessions.listSessions(payload.owner);
          await turnJobs.completeJob?.(job.id, result);
          return;
        }
        case 'pa_inspect_session': {
          const result = await sessions.inspectSession(payload.owner, payload.chatId);
          await turnJobs.completeJob?.(job.id, result);
          return;
        }
        case 'pa_search_sessions': {
          const result = await sessions.searchSessions(payload.owner, payload.query);
          await turnJobs.completeJob?.(job.id, result);
          return;
        }
        case 'pa_create_and_run': {
          const result = await sessions.createAndRunSession(payload.owner, payload.input);
          await turnJobs.completeJob?.(job.id, result);
          return;
        }
        case 'pa_send_to_session': {
          const result = await sessions.sendToSession(payload.owner, payload.input);
          await turnJobs.completeJob?.(job.id, result);
          return;
        }
        case 'pa_start_async': {
          await turnJobs.heartbeat(job.id);
          void (async () => {
            const heartbeatTimer = setInterval(() => {
              void Promise.resolve(turnJobs.heartbeat?.(job.id)).catch(() => {
                // fail-open: lease renewal is best-effort while the detached session runs.
              });
            }, 15_000);
            (heartbeatTimer as unknown as { unref?: () => void }).unref?.();
            try {
              if (inboundCtx && payload.input.chatId) {
                await routerDeps.store.upsertSession({
                  channelId: job.channelId,
                  externalThreadKey: inboundCtx.threadKey,
                  externalChatId: inboundCtx.chatId,
                  externalSenderId: inboundCtx.senderId,
                  externalSenderName: inboundCtx.senderName ?? null,
                  superAgentChatId: PERSONAL_AGENT_SESSION_ID,
                  contextMeta: {
                    ...sanitizeSessionContextMeta(inboundCtx.contextMeta),
                    routingMode: 'personal_agent',
                    activeWorkerChatId: payload.input.chatId,
                  },
                }).catch(() => {
                  // fail-open: session pointer persistence must not cancel the worker turn.
                });
              }
              const result = payload.input.chatId
                ? await sessions.sendToSession(payload.owner, {
                    ...payload.input,
                    chatId: payload.input.chatId,
                  })
                : await sessions.createAndRunSession(payload.owner, payload.input);
              if (inboundCtx) {
                const sanitized = sanitizeSessionContextMeta(inboundCtx.contextMeta);
                const contextMeta: Record<string, unknown> = {
                  ...sanitized,
                  routingMode: 'personal_agent',
                  activeWorkerChatId: result.chatId,
                };
                await routerDeps.store.upsertSession({
                  channelId: job.channelId,
                  externalThreadKey: inboundCtx.threadKey,
                  externalChatId: inboundCtx.chatId,
                  externalSenderId: inboundCtx.senderId,
                  externalSenderName: inboundCtx.senderName ?? null,
                  superAgentChatId: PERSONAL_AGENT_SESSION_ID,
                  contextMeta,
                }).catch(() => {
                  // fail-open: session pointer update is non-fatal before callback enqueue.
                });
                const outbound = attachCallbackInteractionMeta(
                  ensureOdiWorkspaceLink(
                    await formatDirectTurnResult(routerDeps, payload.owner, event, result, false),
                  ),
                  inboundCtx,
                );
                await turnJobs.enqueueCallback?.({
                  deliveryId: `cb-${job.id}`,
                  jobId: job.id,
                  channelId: job.channelId,
                  payload: outbound,
                });
              }
              await turnJobs.completeJob?.(job.id, result);
            } catch (error) {
              const errMsg = error instanceof Error ? error.message : String(error);
              await Promise.resolve(turnJobs.failJob?.(job.id, errMsg)).catch(() => {
                // fail-open: detached failure cleanup must never create an unhandled rejection.
              });
              if (inboundCtx) {
                const workspaceName = await resolveChannelWorkspaceName(routerDeps.store, job.channelId);
                const failOutbound = attachCallbackInteractionMeta(
                  ensureOdiWorkspaceLink(buildChannelErrorOutbound({
                    platform: inboundCtx.platform,
                    chatId: inboundCtx.chatId,
                    threadId: inboundCtx.threadId,
                    replyToMessageId: inboundCtx.messageId,
                    isZh: isChinesePrompt(promptText),
                    publicOrigin: routerDeps.publicOrigin,
                    workspaceName,
                    error,
                    contextMeta: inboundCtx.contextMeta,
                  })),
                  inboundCtx,
                );
                await Promise.resolve(turnJobs.enqueueCallback?.({
                  deliveryId: `cb-${job.id}`,
                  jobId: job.id,
                  channelId: job.channelId,
                  payload: failOutbound,
                })).catch(() => {
                  // fail-open: detached error callback enqueue must never create an unhandled rejection.
                });
              }
            } finally {
              clearInterval(heartbeatTimer);
            }
          })();
          return;
        }
        case 'pa_stop_session': {
          await sessions.stopSession(payload.owner, payload.chatId);
          await turnJobs.completeJob?.(job.id, true);
          return;
        }
        case 'pa_answer_approval': {
          const result = await sessions.answerSessionApproval(
            payload.owner,
            payload.chatId,
            payload.approvalId,
            payload.accepted,
          );
          await turnJobs.completeJob?.(job.id, result);
          return;
        }
        case 'pa_rename_session': {
          const result = await sessions.renameSession(payload.owner, payload.chatId, payload.title);
          await turnJobs.completeJob?.(job.id, result);
          return;
        }
      }
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      logger?.warn('Turn job execution failed', { jobId: job.id, kind: payload.kind, error: errMsg });
      await turnJobs.failJob?.(job.id, errMsg);
      if (isCallbackEligible && inboundCtx) {
        const workspaceName = await resolveChannelWorkspaceName(routerDeps.store, job.channelId);
        const failOutbound: OutboundChannelMessage = attachCallbackInteractionMeta(
          ensureOdiWorkspaceLink(buildChannelErrorOutbound({
            platform: inboundCtx.platform,
            chatId: inboundCtx.chatId,
            threadId: inboundCtx.threadId,
            replyToMessageId: inboundCtx.messageId,
            isZh: isChinesePrompt(promptText),
            publicOrigin: routerDeps.publicOrigin,
            workspaceName,
            error,
            contextMeta: inboundCtx.contextMeta,
          })),
          inboundCtx,
        );
        await turnJobs.enqueueCallback?.({
          deliveryId: `cb-${job.id}`,
          jobId: job.id,
          channelId: job.channelId,
          payload: failOutbound,
        });
      }
    }
  };
}
