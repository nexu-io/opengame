/**
 * Single-threaded, cloud-native Personal Agent (Odi) runtime.
 *
 * Guarantees strict per-owner FIFO serial execution (`withOwnerTurnLock`) across
 * Web + all connected Bot Channels + async worker events so memory, focused
 * worker session state, and unified timeline history never interleave.
 *
 * Cloud-native invariants:
 * - Pure store-port persistence (PG in production, in-memory store in unit tests).
 * - Local 30s scheduler polling loop is disabled by default in cloud mode to
 *   prevent duplicate firing across horizontal replicas.
 * - Export always forces `redactSecrets=true` in cloud mode.
 * - Real 90-day archive TTL purge (`purgeExpiredArchive`) soft-deletes expired
 *   messages, repairs compaction watermarks, and writes `archive.ttl_purge` audit.
 * - AMR billing gate / direct-key guardrail `CloudError`s are rethrown immediately
 *   and never fall back to deterministic routing or Work Agent spawns.
 */
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_PERSONAL_AGENT_NAME,
  type PersonalAgentContextStatus,
  type PersonalAgentMessage,
  type PersonalAgentMessageReplyRef,
  type PersonalAgentMessageSource,
  type PersonalAgentProfilePatchInput,
  type PersonalAgentStateSnapshot,
  type PersonalAgentTurnInput,
  type PersonalAgentTurnResponse,
} from '../../shared/personal-agent.ts';
import { isCloudError } from '../contracts/errors.ts';
import { estimateTokens } from './archive-search.ts';
import { runOdiBrainTurn, type OdiBrainTurnOptions } from './brain.ts';
import { generateProactiveBriefs } from './briefs.ts';
import { formatPaTemplate, paRuntimeMessages } from './i18n.ts';
import { buildMemoryDigest } from './memory-digest.ts';
import {
  extractMemoriesFromMessage,
  looksLikeTaskRequest,
  type ExtractedMemoryCandidate,
} from './memory-extractor.ts';
import {
  internalAgentPath,
  type PersonalAgentMetaToolContext,
} from './meta-tools.ts';
import { createRuntimeArchiveController } from './runtime-archive.ts';
import {
  dispatchWorkerTask,
  executeIntent,
  type RuntimeCommandDeps,
} from './runtime-commands.ts';
import {
  buildFriendlyChatReply,
  detectIntent,
  hasChineseChars,
  parseSlash,
  type DetectedIntent,
} from './runtime-intent.ts';
import {
  createRuntimeMutations,
  type PersonalAgentStateLocaleOption,
} from './runtime-mutations.ts';
import {
  absolutizeAssetLinksInText,
  executeScheduleLocked,
  needsReconciliation,
  reconcileWorkerStateLocked,
} from './runtime-reconcile.ts';
import {
  createPersonalAgentScheduler,
  type PersonalAgentScheduler,
} from './scheduler.ts';
import { redactSensitiveSecrets } from './security.ts';
import {
  DEFAULT_STATE_MESSAGE_PAGE_SIZE,
  computePersonalAgentMemoryLimits,
  type ChannelDeployPort,
  type ChannelSuperAgentTurnResult,
  type ChannelUploadedAttachment,
  type PersonalAgentBrainPort,
  type PersonalAgentChannelPort,
  type PersonalAgentChannelTurnInput,
  type PersonalAgentChannelTurnResult,
  type PersonalAgentHistorySearchOptions,
  type PersonalAgentOwner,
  type PersonalAgentProgressEvent,
  type PersonalAgentRuntimeAuditEvent,
  type PersonalAgentSessionsPort,
  type PersonalAgentStorePort,
} from './types.ts';

const DEFAULT_ARCHIVE_RETENTION_DAYS = 90;
const DEFAULT_ARCHIVE_PURGE_INTERVAL_MS = 60 * 60 * 1000;

export type PersonalAgentRuntimeDeps = {
  store: PersonalAgentStorePort;
  sessions: PersonalAgentSessionsPort;
  deploy?: ChannelDeployPort;
  publicOrigin: string;
  brain?: PersonalAgentBrainPort;
  /** Defaults to `true` (cloud-native). Forces export redaction and disables the local 30s scheduler loop. */
  cloudMode?: boolean;
  /** Defaults to `!cloudMode`. Explicitly disabled in cloud mode to prevent multi-replica duplicate runs. */
  schedulerSupported?: boolean;
  /** Default archive retention window in days for `purgeExpiredArchive` (defaults to 90). */
  archiveRetentionDays?: number;
  /** Interval in ms for the decoupled distributed archive TTL maintenance loop (defaults to 1 hour). */
  archivePurgeIntervalMs?: number;
  /** Starts the `.unref()` distributed archive TTL maintenance timer automatically in cloud mode (defaults to `cloudMode`). */
  autoStartArchiveMaintenance?: boolean;
};

function ownerKey(owner: PersonalAgentOwner): string {
  return `${owner.workspaceId}::${owner.ownerId}`;
}

function isFatalBrainError(err: unknown): boolean {
  if (!isCloudError(err)) return false;
  if (err.details?.billingGate === 'amr_preflight') return true;
  if (err.details?.guardrail === 'cloud_llm_direct_key_forbidden') return true;
  return (
    err.code === 'QUOTA_EXCEEDED'
    || err.code === 'FORBIDDEN'
    || err.code === 'RATE_LIMITED'
    || err.code === 'SERVICE_UNAVAILABLE'
  );
}

export function createPersonalAgentRuntime(deps: PersonalAgentRuntimeDeps) {
  const cloudMode = deps.cloudMode ?? true;
  const schedulerSupported = deps.schedulerSupported ?? !cloudMode;
  const defaultRetentionDays = Math.max(1, Math.floor(deps.archiveRetentionDays ?? DEFAULT_ARCHIVE_RETENTION_DAYS));
  const archivePurgeIntervalMs = Math.max(
    100,
    Math.floor(deps.archivePurgeIntervalMs ?? DEFAULT_ARCHIVE_PURGE_INTERVAL_MS),
  );

  const ownerLocks = new Map<string, Promise<unknown>>();

  function withLocalOwnerTurnLock<T>(owner: PersonalAgentOwner, fn: () => Promise<T>): Promise<T> {
    const key = ownerKey(owner);
    const previous = ownerLocks.get(key) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    const tail = run.catch((err) => {
      // fail-open: keep lock chain settled for subsequent callers while `run` propagates rejection
      void err;
    });
    ownerLocks.set(key, tail);
    return run.finally(() => {
      if (ownerLocks.get(key) === tail) {
        ownerLocks.delete(key);
      }
    });
  }

  function withOwnerTurnLock<T>(owner: PersonalAgentOwner, fn: () => Promise<T>): Promise<T> {
    return withLocalOwnerTurnLock(owner, () =>
      deps.store.withOwnerLock ? deps.store.withOwnerLock(owner, fn) : fn(),
    );
  }

  function ctxFor(owner: PersonalAgentOwner): PersonalAgentMetaToolContext {
    return {
      owner,
      store: deps.store,
      sessions: deps.sessions,
      deploy: deps.deploy,
      publicOrigin: deps.publicOrigin,
      schedulerSupported,
    };
  }

  async function appendAuditBestEffort(
    owner: PersonalAgentOwner,
    entry: Omit<PersonalAgentRuntimeAuditEvent, 'id' | 'createdAt'>,
  ): Promise<PersonalAgentRuntimeAuditEvent | null> {
    try {
      return await deps.store.appendAuditLog(owner, entry);
    } catch (err) {
      // fail-open: audit logging must never crash user turns
      console.warn('[personal-agent] Best-effort audit write failed:', err instanceof Error ? err.message : err);
      return null;
    }
  }

  async function buildState(
    owner: PersonalAgentOwner,
    options?: { locked?: boolean; locale?: string },
  ): Promise<PersonalAgentStateSnapshot> {
    let [profile, page, counts, compactions, memories, sessions, activities, schedules, briefPrefs] = await Promise.all([
      deps.store.getProfile(owner),
      deps.store.listMessagesPage(owner, { limit: DEFAULT_STATE_MESSAGE_PAGE_SIZE }),
      deps.store.countMessages(owner),
      deps.store.listCompactions(owner),
      deps.store.listMemories(owner),
      deps.sessions.listSessions(owner),
      deps.store.listActivities(owner),
      deps.store.listSchedules(owner),
      deps.store.getBriefPreferences(owner),
    ]);
    let messages = page.messages;
    if (needsReconciliation(profile, sessions, activities)) {
      const reconciled = options?.locked
        ? await reconcileWorkerStateLocked(deps, owner, sessions)
        : await withOwnerTurnLock(owner, () => reconcileWorkerStateLocked(deps, owner, sessions));
      profile = reconciled.profile;
      activities = reconciled.activities;
      const refreshedPage = await deps.store.listMessagesPage(owner, { limit: DEFAULT_STATE_MESSAGE_PAGE_SIZE });
      page = refreshedPage;
      messages = refreshedPage.messages;
      counts = await deps.store.countMessages(owner);
    }
    const { compactedCount, uncompacted } = await deps.store.listUncompactedMessages(
      owner,
      profile.compactedThroughMessageId,
      200,
    );
    const activeChars = (profile.compactedDigest ?? '')
      + '\n'
      + uncompacted.slice(-28).map((m) => m.text).join('\n')
      + '\n'
      + memories.map((m) => `${m.key}:${m.content}`).join('\n');
    const contextStatus: PersonalAgentContextStatus = {
      totalMessages: counts.total,
      archivedMessages: counts.archived,
      activeWindowMessages: messages.length,
      uncompactedMessages: uncompacted.length,
      compactedThroughMessageId: profile.compactedThroughMessageId ?? null,
      compactedMessageCount: Math.max(profile.compactedMessageCount ?? 0, compactedCount),
      compactionCount: profile.compactionCount ?? compactions.length,
      lastCompactedAt: profile.lastCompactedAt ?? compactions.at(-1)?.createdAt ?? null,
      hasMoreOlderMessages: page.hasMore,
      estimatedActiveTokens: estimateTokens(activeChars),
      latestCompaction: compactions.at(-1) ?? null,
    };
    const hasChineseContext = messages.some((m) => m.role === 'user' && hasChineseChars(m.text));
    const briefs = generateProactiveBriefs({
      sessions,
      memories,
      schedules,
      dismissedIds: briefPrefs.dismissedIds,
      feedbackMap: briefPrefs.feedback,
      locale: options?.locale,
      hasChineseContext,
    });
    const memoryDigest = buildMemoryDigest(memories, sessions, profile, {
      locale: options?.locale,
      hasChineseContext,
    });
    const workspaceSummary = {
      activeSessions: sessions.length,
      runningSessions: sessions.filter((s) => s.state === 'running').length,
      totalArtifacts: sessions.reduce((sum, s) => sum + s.artifactCount, 0),
      pendingApprovals: sessions.reduce((sum, s) => sum + s.pendingApprovalCount, 0),
      activeSchedules: schedules.filter((s) => s.status === 'active').length,
      unreadProactiveCount: messages.filter((m) => m.proactive).length,
    };
    return {
      profile,
      messages,
      memories,
      sessions,
      activities,
      schedules,
      briefs,
      memoryDigest,
      workspaceSummary,
      limits: computePersonalAgentMemoryLimits(memories),
      contextStatus,
    };
  }

  const archiveCtrl = createRuntimeArchiveController({
    store: deps.store,
    brain: deps.brain,
    cloudMode,
    defaultRetentionDays,
    archivePurgeIntervalMs,
    ownerKey,
    withOwnerTurnLock,
    buildState,
    appendAuditBestEffort,
  });
  if (deps.autoStartArchiveMaintenance ?? (cloudMode && Boolean(deps.store.purgeAllExpiredMessages))) {
    archiveCtrl.startArchiveMaintenance(archivePurgeIntervalMs);
  }

  const mutations = createRuntimeMutations({
    store: deps.store,
    sessions: deps.sessions,
    publicOrigin: deps.publicOrigin,
    ctxFor,
    withOwnerTurnLock,
    buildState,
    appendAuditBestEffort,
  });

  const commandDeps: RuntimeCommandDeps = {
    store: deps.store,
    sessions: deps.sessions,
    publicOrigin: deps.publicOrigin,
    schedulerSupported,
    ctxFor,
    withOwnerTurnLock,
    scheduleAutoCompaction: archiveCtrl.scheduleAutoCompaction,
    runCompactionCore: archiveCtrl.runCompactionCore,
    appendAuditBestEffort,
  };

  let scheduler: PersonalAgentScheduler | null = null;

  async function handleTurn(
    owner: PersonalAgentOwner,
    input: PersonalAgentTurnInput,
    source: PersonalAgentMessageSource = { kind: 'web' },
    channelOpts?: {
      command?: string;
      commandArgs?: string;
      channelId?: string;
      attachments?: ChannelUploadedAttachment[];
      allowWebDeploy?: boolean;
      requireDeployApproval?: boolean;
      waitForResult?: boolean;
      onProgress?: (event: PersonalAgentProgressEvent) => Promise<void> | void;
      onAsyncResult?: (result: PersonalAgentChannelTurnResult) => Promise<void> | void;
      signal?: AbortSignal;
      requestId?: string;
    },
  ): Promise<PersonalAgentTurnResponse & { workerResult?: ChannelSuperAgentTurnResult; command?: string; dispatchedBackground?: boolean }> {
    const text = input.text.trim();
    if (!text) {
      throw new Error('Message text is required.');
    }
    return withOwnerTurnLock(owner, async () => {
      if (input.activeWorkerChatId !== undefined) {
        await deps.store.updateProfile(owner, { activeWorkerChatId: input.activeWorkerChatId });
      }
      const replyTarget = input.replyToMessageId
        ? await deps.store.getMessageById(owner, input.replyToMessageId)
        : null;
      const replyTo: PersonalAgentMessageReplyRef | undefined = replyTarget
        ? {
            messageId: replyTarget.id,
            role: replyTarget.role,
            preview: replyTarget.text
              .replace(/```[\s\S]*?```/g, ' ')
              .replace(/[*_`~#>]+/g, '')
              .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 140),
          }
        : undefined;
      const reasoningText = replyTo
        ? `[Replying to earlier ${replyTo.role === 'user' ? 'user' : 'assistant'} message: "${replyTo.preview}"]\n\n${text}`
        : text;
      const userMessage = await deps.store.appendMessage(owner, {
        role: 'user',
        text,
        source,
        ...(replyTo ? { replyTo } : {}),
      });

      const autoSaved: ExtractedMemoryCandidate[] = [];
      const extracted = extractMemoriesFromMessage(text);
      const sourceLabel = source.kind === 'channel'
        ? (source.channelName || source.platform || 'Channel')
        : 'Web';
      for (const candidate of extracted) {
        try {
          const scrubbed = redactSensitiveSecrets(candidate.content);
          await deps.store.upsertMemory(owner, {
            scope: candidate.scope,
            key: candidate.key,
            content: scrubbed.text,
            origin: 'auto',
            sourceLabel,
          });
          if (scrubbed.redactedCount > 0) {
            await appendAuditBestEffort(owner, {
              action: 'security.secret_redacted',
              actorSource: source.kind === 'channel' ? 'channel' : 'web',
              outcome: 'redacted',
              detail: { surface: 'auto_memory', kinds: scrubbed.kinds, count: scrubbed.redactedCount },
            });
          }
          autoSaved.push({ ...candidate, content: scrubbed.text });
          // Always store scrubbed text in activity summaries (never raw candidate.content).
          await deps.store.upsertActivity(owner, {
            kind: 'memory',
            title: `Remembered: ${candidate.key}`,
            summary: scrubbed.text,
            status: 'completed',
            platform: source.platform,
          });
        } catch (err) {
          // fail-open: never fail a conversation turn if memory budget is full
          void err;
        }
      }

      const turnOptions: OdiBrainTurnOptions = {
        model: input.model,
        paidGenerationPolicy: input.paidGenerationPolicy,
        allowWebDeploy: channelOpts?.allowWebDeploy ?? true,
        requireDeployApproval: channelOpts?.requireDeployApproval ?? false,
        channelId: channelOpts?.channelId ?? source.channelId,
        attachments: channelOpts?.attachments,
        waitForResult: channelOpts?.waitForResult,
        onProgress: channelOpts?.onProgress,
        onAsyncResult: channelOpts?.onAsyncResult,
        signal: channelOpts?.signal,
        requestId: channelOpts?.requestId ?? `pa-turn-${randomUUID().slice(0, 12)}`,
      };
      const isExplicitSlash = Boolean(channelOpts?.command) || Boolean(parseSlash(text));
      let outcome: Awaited<ReturnType<typeof executeIntent>> | null = null;

      if (!isExplicitSlash && deps.brain) {
        try {
          const liveProfile = await deps.store.getProfile(owner);
          const { compactedCount, uncompacted } = await deps.store.listUncompactedMessages(
            owner,
            liveProfile.compactedThroughMessageId,
            200,
          );
          const archiveInfo = await archiveCtrl.buildArchiveContextInfo(
            owner,
            liveProfile,
            uncompacted.length,
            compactedCount,
          );
          outcome = await runOdiBrainTurn({
            brain: deps.brain,
            metaCtx: ctxFor(owner),
            owner,
            profile: {
              ...liveProfile,
              compactedThroughMessageId: null,
            },
            messages: uncompacted,
            currentUserMessageId: userMessage.id,
            userText: reasoningText,
            source,
            autoSavedMemories: autoSaved,
            turnOptions,
            dispatchWorkerTask: (dispatchOwner, dispatchParams, dispatchSource, dispatchOpts) =>
              dispatchWorkerTask(commandDeps, dispatchOwner, dispatchParams, dispatchSource, dispatchOpts),
            archiveInfo,
            compactContext: async (focus?: string) => {
              const res = await archiveCtrl.runCompactionCore(owner, {
                trigger: 'manual',
                focus,
                model: turnOptions.model,
              });
              return {
                compacted: res.compacted,
                coveredCount: res.coveredCount,
                mode: res.mode,
                promotedMemories: res.promotedMemories,
                summary: res.summary,
              };
            },
          });
        } catch (err) {
          // Billing preflight denials and cloud LLM security guardrails must fail closed (0 fallback / 0 worker spawns).
          // Roll back the eagerly appended user message so fatal rejections never leave orphan turns persisted.
          if (isFatalBrainError(err)) {
            await deps.store.deleteMessage(owner, userMessage.id).catch((delErr) => {
              // fail-open: preserve the original fatal error even if cleanup fails
              void delErr;
            });
            throw err;
          }
          console.warn('[personal-agent] Brain turn failed, falling back to deterministic router:', err instanceof Error ? err.message : err);
          outcome = null;
        }
      }

      if (!outcome) {
        const liveProfile = await deps.store.getProfile(owner);
        const recentPage = !isExplicitSlash
          ? (await deps.store.listMessagesPage(owner, { limit: 4 })).messages
          : [];
        const recentAssistantAskedClarify = !isExplicitSlash && Boolean(
          recentPage
            .slice(0, -1)
            .toReversed()
            .find((m) => m.role === 'assistant')?.text.match(/确认两个关键方向|quickly lock two details/),
        );
        const rawIntent = recentAssistantAskedClarify
          ? {
              kind: 'run_task' as const,
              prompt: `${recentPage.filter((m) => m.role === 'user').slice(-2, -1)[0]?.text ?? ''}\n${text}`.trim(),
            }
          : detectIntent(text, channelOpts?.command, channelOpts?.commandArgs, {
              hasActiveSession: Boolean(liveProfile.activeWorkerChatId),
              hasAttachments: Boolean(channelOpts?.attachments && channelOpts.attachments.length > 0),
              replyToWorker: Boolean(replyTarget?.source.workerChatId || replyTarget?.activeWorkerChatId),
            });
        const intent: DetectedIntent = !recentAssistantAskedClarify && rawIntent.kind === 'run_task' && autoSaved.length > 0 && !looksLikeTaskRequest(text)
          ? { kind: 'casual_chat', text }
          : rawIntent;

        if (intent.kind === 'casual_chat') {
          const [sessionsList, memList] = await Promise.all([
            deps.sessions.listSessions(owner),
            deps.store.listMemories(owner),
          ]);
          outcome = {
            text: buildFriendlyChatReply(text, autoSaved, sessionsList.length, memList.length, liveProfile.name || DEFAULT_PERSONAL_AGENT_NAME),
            toolCalls: [],
            links: [],
            actions: [],
            activeWorkerChatId: liveProfile.activeWorkerChatId,
          };
        } else {
          outcome = await executeIntent(
            commandDeps,
            owner,
            intent.kind === 'run_task' && replyTo
              ? { ...intent, prompt: reasoningText }
              : intent,
            source,
            turnOptions,
          );
        }
      }
      const assistantMessage = await deps.store.appendMessage(owner, {
        role: 'assistant',
        title: outcome.title,
        text: outcome.text,
        source: { kind: source.kind, platform: source.platform, channelName: source.channelName },
        toolCalls: outcome.toolCalls,
        links: outcome.links,
        ...(outcome.artifacts && outcome.artifacts.length > 0 ? { artifacts: outcome.artifacts } : {}),
        actions: outcome.actions,
        activeWorkerChatId: outcome.activeWorkerChatId ?? null,
      });
      if (outcome.command !== 'compact') {
        archiveCtrl.scheduleAutoCompaction(owner, turnOptions.model);
      }
      const state = await buildState(owner, { locked: true, locale: input.locale });
      return {
        userMessage,
        assistantMessage,
        state,
        workerResult: outcome.workerResult,
        command: outcome.command,
        ...(outcome.dispatchedBackground ? { dispatchedBackground: true } : {}),
      };
    });
  }

  async function ingestWorkerEvent(
    owner: PersonalAgentOwner,
    event: { chatId: string; title?: string; text: string },
  ): Promise<PersonalAgentMessage> {
    return withOwnerTurnLock(owner, async () => {
      const saved = await deps.store.appendMessage(owner, {
        role: 'event',
        title: event.title,
        text: event.text,
        source: { kind: 'worker', workerChatId: event.chatId },
        links: [{ label: 'View task', url: `${deps.publicOrigin.replace(/\/+$/, '')}${internalAgentPath(event.chatId)}`, internalPath: internalAgentPath(event.chatId) }],
      });
      archiveCtrl.scheduleAutoCompaction(owner);
      return saved;
    });
  }

  const channelPort: PersonalAgentChannelPort = {
    async getAssistantName(owner: PersonalAgentOwner): Promise<string> {
      const profile = await deps.store.getProfile(owner);
      return profile.name?.trim() || DEFAULT_PERSONAL_AGENT_NAME;
    },
    async handleChannelTurn(
      owner: PersonalAgentOwner,
      input: PersonalAgentChannelTurnInput,
    ): Promise<PersonalAgentChannelTurnResult> {
      if (input.dryRun) {
        const profile = await deps.store.getProfile(owner);
        const assistantName = profile.name?.trim() || DEFAULT_PERSONAL_AGENT_NAME;
        const copy = paRuntimeMessages(hasChineseChars(input.text));
        return {
          title: `${assistantName} · Dry Run`,
          text: formatPaTemplate(copy.dryRunReply, {
            assistantName,
            channel: input.channelName || input.platform,
            snippet: input.text.slice(0, 300),
          }),
          links: [],
          actions: [],
          activeWorkerChatId: profile.activeWorkerChatId ?? null,
          command: input.command,
        };
      }
      const res = await handleTurn(
        owner,
        {
          text: input.text,
          model: input.defaultModel,
          paidGenerationPolicy: input.paidGenerationPolicy,
        },
        {
          kind: 'channel',
          platform: input.platform,
          channelId: input.channelId,
          channelName: input.channelName,
          senderName: input.senderName,
        },
        {
          command: input.command,
          commandArgs: input.commandArgs,
          channelId: input.channelId,
          attachments: input.attachments,
          allowWebDeploy: input.allowWebDeploy,
          requireDeployApproval: input.requireDeployApproval,
          waitForResult: input.waitForResult,
          onProgress: input.onProgress,
          onAsyncResult: input.onAsyncResult,
          signal: input.signal,
        },
      );
      return {
        title: res.assistantMessage.title,
        text: absolutizeAssetLinksInText(deps.publicOrigin, res.assistantMessage.text),
        links: res.assistantMessage.links ?? [],
        ...(res.assistantMessage.artifacts && res.assistantMessage.artifacts.length > 0
          ? { artifacts: res.assistantMessage.artifacts }
          : {}),
        actions: res.assistantMessage.actions ?? [],
        activeWorkerChatId: res.assistantMessage.activeWorkerChatId ?? null,
        workerResult: res.workerResult,
        command: res.command,
        ...(res.dispatchedBackground ? { dispatchedBackground: true } : {}),
      };
    },
  };

  return {
    getState: (owner: PersonalAgentOwner, opts?: PersonalAgentStateLocaleOption) =>
      buildState(owner, { locked: false, locale: opts?.locale }),
    async updateProfile(
      owner: PersonalAgentOwner,
      patch: PersonalAgentProfilePatchInput,
      opts?: PersonalAgentStateLocaleOption,
    ) {
      return withOwnerTurnLock(owner, async () => {
        await deps.store.updateProfile(owner, patch);
        return buildState(owner, { locked: true, locale: opts?.locale });
      });
    },
    handleTurn,
    listSessions: (owner: PersonalAgentOwner) => deps.sessions.listSessions(owner),
    listActivities: (owner: PersonalAgentOwner) => deps.store.listActivities(owner),
    listMessagesPage: (
      owner: PersonalAgentOwner,
      opts?: { beforeId?: string; afterId?: string; limit?: number },
    ) => deps.store.listMessagesPage(owner, opts),
    listMessagesAround: (owner: PersonalAgentOwner, messageId: string, radius?: number) =>
      deps.store.listMessagesAround(owner, messageId, radius),
    searchMessages: (owner: PersonalAgentOwner, opts: PersonalAgentHistorySearchOptions) =>
      deps.store.searchMessages(owner, opts),
    listCompactions: archiveCtrl.listCompactions,
    deleteMessage: mutations.deleteMessage,
    /**
     * Soft-deletes archived messages older than the retention window (default 90 days),
     * repairs the owner's compaction watermark & count, and emits `archive.ttl_purge`.
     */
    purgeExpiredArchive: archiveCtrl.purgeExpiredArchive,
    /**
     * Runs a set-based cross-workspace archive TTL purge guarded by a distributed
     * PostgreSQL `pg_try_advisory_lock` so multi-replica runs never overlap.
     */
    purgeAllExpiredArchives: archiveCtrl.purgeAllExpiredArchives,
    startArchiveMaintenance: archiveCtrl.startArchiveMaintenance,
    stopArchiveMaintenance: archiveCtrl.stopArchiveMaintenance,
    isArchiveMaintenanceRunning: archiveCtrl.isArchiveMaintenanceRunning,
    exportMessages: archiveCtrl.exportMessages,
    listAuditLogs: (owner: PersonalAgentOwner, limit?: number) => deps.store.listAuditLogs(owner, limit),
    recordAuditEvent: (
      owner: PersonalAgentOwner,
      entry: Omit<PersonalAgentRuntimeAuditEvent, 'id' | 'createdAt'>,
    ) => appendAuditBestEffort(owner, entry),
    compactNow: archiveCtrl.compactNow,
    waitForIdleCompactions: archiveCtrl.waitForIdleCompactions,
    inspectSession: (owner: PersonalAgentOwner, chatId: string) => deps.sessions.inspectSession(owner, chatId),
    runSessionAction: mutations.runSessionAction,
    listMemories: mutations.listMemories,
    upsertMemory: mutations.upsertMemory,
    deleteMemory: mutations.deleteMemory,
    listSchedules: (owner: PersonalAgentOwner) => deps.store.listSchedules(owner),
    createSchedule: mutations.createSchedule,
    updateSchedule: mutations.updateSchedule,
    deleteSchedule: mutations.deleteSchedule,
    runScheduleNow: mutations.runScheduleNow,
    recordBriefFeedback: mutations.recordBriefFeedback,
    toggleMessageReaction: mutations.toggleMessageReaction,
    tickDueSchedules: mutations.tickDueSchedules,
    /**
     * Disabled by default in cloud mode (`cloudMode=true` or `schedulerSupported=false`)
     * to prevent duplicate schedule execution across multi-replica deployments.
     */
    startScheduler(owner: PersonalAgentOwner, tickMs = 30_000) {
      if (cloudMode || !schedulerSupported) return;
      if (scheduler) return;
      scheduler = createPersonalAgentScheduler({
        tickMs,
        onTick: async () => {
          await withOwnerTurnLock(owner, async () => {
            const profile = await deps.store.getProfile(owner);
            if (profile.paused || profile.proactivePushEnabled === false) return;
            const schedules = await deps.store.listSchedules(owner);
            const nowMs = Date.now();
            for (const s of schedules) {
              if (s.status !== 'active' || !s.nextRunAt) continue;
              if (Date.parse(s.nextRunAt) <= nowMs) {
                await executeScheduleLocked(mutations.workerSupportDeps, owner, s);
              }
            }
          });
        },
      });
      scheduler.start();
    },
    stopScheduler() {
      scheduler?.stop();
      scheduler = null;
    },
    /** Stops all background timers owned by this runtime (user scheduler and archive maintenance). */
    stop() {
      scheduler?.stop();
      scheduler = null;
      archiveCtrl.stopArchiveMaintenance();
    },
    isSchedulerRunning(): boolean {
      return Boolean(scheduler);
    },
    ingestWorkerEvent,
    channelPort,
  };
}

export type PersonalAgentRuntime = ReturnType<typeof createPersonalAgentRuntime>;
