/**
 * Autonomous reasoning Agent for the Personal Agent control plane.
 *
 * Gives the assistant tool-calling reasoning over its persona, white-box memory,
 * multi-turn history, and live workspace snapshot. Conversational Q&A, brainstorming,
 * planning, and status synthesis stay directly in-thread; actual creative builds
 * are delegated to isolated Work Agent (`SuperAgent`) sessions via `sessions_dispatch`.
 */
import type {
  PersonalAgentActionButton,
  PersonalAgentArtifactItem,
  PersonalAgentLinkItem,
  PersonalAgentMemoryScope,
  PersonalAgentMessage,
  PersonalAgentMessageSource,
  PersonalAgentProfile,
  PersonalAgentScheduleCadence,
  PersonalAgentScheduleKind,
  PersonalAgentToolCallSummary,
} from '../../shared/personal-agent.ts';
import {
  ODI_BRAIN_TOOLS,
  buildOdiContextBlock,
  buildOdiHistory,
  buildOdiSystemInstructions,
  type OdiArchiveContextInfo,
} from './brain-prompt.ts';
import { formatPaTemplate, paRuntimeMessages } from './i18n.ts';
import { hasChineseChars } from './runtime-intent.ts';
import type { ExtractedMemoryCandidate } from './memory-extractor.ts';
import {
  buildSessionActions,
  buildSessionLinks,
  mapArtifactsForMessage,
  resolveSessionTarget,
  toolHistoryRead,
  toolHistorySearch,
  toolHistoryTimeline,
  toolMemoryDelete,
  toolMemoryList,
  toolMemoryUpsert,
  toolRecallUnified,
  toolSessionsControl,
  toolSessionsInspect,
  toolSessionsList,
  toolSessionsRename,
  toolSessionsSearch,
  toolWorkspacePublish,
  type PersonalAgentMetaToolContext,
} from './meta-tools.ts';
import { computeNextRunAt, formatScheduleLabel } from './scheduler.ts';
import type {
  ChannelDeployTargetKind,
  ChannelSuperAgentTurnResult,
  ChannelUploadedAttachment,
  PersonalAgentBrainPort,
  PersonalAgentBrainToolResult,
  PersonalAgentChannelTurnResult,
  PersonalAgentOwner,
  PersonalAgentProgressEvent,
} from './types.ts';

export {
  buildOdiContextBlock,
  buildOdiHistory,
  buildOdiSystemInstructions,
  type OdiArchiveContextInfo,
};

const MAX_TOOL_CALLS_PER_TURN = 8;

export type WorkerDispatchParams = {
  mode: 'new' | 'continue';
  prompt: string;
  title?: string;
  chatId?: string;
};

export type WorkerDispatchOutcome = {
  mode: 'started_in_background' | 'completed';
  chatId: string;
  state: string;
  title: string;
  assistantText?: string;
  error?: string;
  toolCall?: PersonalAgentToolCallSummary;
  links: PersonalAgentLinkItem[];
  artifacts: PersonalAgentArtifactItem[];
  actions: PersonalAgentActionButton[];
  workerResult?: ChannelSuperAgentTurnResult;
};

export type OdiBrainTurnOptions = {
  model?: string;
  paidGenerationPolicy?: 'auto' | 'ask' | 'forbid';
  allowWebDeploy: boolean;
  requireDeployApproval: boolean;
  channelId?: string;
  attachments?: ChannelUploadedAttachment[];
  waitForResult?: boolean;
  signal?: AbortSignal;
  requestId?: string;
  onProgress?: (event: PersonalAgentProgressEvent) => Promise<void> | void;
  onAsyncResult?: (result: PersonalAgentChannelTurnResult) => Promise<void> | void;
};

export type OdiBrainTurnOutcome = {
  title?: string;
  text: string;
  toolCalls: PersonalAgentToolCallSummary[];
  links: PersonalAgentLinkItem[];
  artifacts?: PersonalAgentArtifactItem[];
  actions: PersonalAgentActionButton[];
  activeWorkerChatId?: string | null;
  workerResult?: ChannelSuperAgentTurnResult;
  command?: string;
  dispatchedBackground?: boolean;
};

function dedupeLinks(links: readonly PersonalAgentLinkItem[]): PersonalAgentLinkItem[] {
  const out: PersonalAgentLinkItem[] = [];
  const seen = new Set<string>();
  for (const link of links) {
    if (!link.url || seen.has(link.url)) continue;
    seen.add(link.url);
    out.push(link);
  }
  return out.slice(0, 6);
}

function dedupeArtifacts(artifacts: readonly PersonalAgentArtifactItem[]): PersonalAgentArtifactItem[] {
  const out: PersonalAgentArtifactItem[] = [];
  const seen = new Set<string>();
  for (const art of artifacts) {
    const key = art.assetId && art.versionId
      ? `${art.assetId}:${art.versionId}`
      : art.projectId
        ? `${art.kind}:${art.projectId}`
        : art.id || `${art.kind}:${art.previewUrl || art.downloadUrl || art.url || ''}`;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(art);
  }
  return out;
}

function dedupeActions(actions: readonly PersonalAgentActionButton[]): PersonalAgentActionButton[] {
  const out: PersonalAgentActionButton[] = [];
  const seen = new Set<string>();
  for (const action of actions) {
    const key = `${action.kind}:${action.chatId}:${action.targetId ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(action);
  }
  return out.slice(0, 6);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export async function runOdiBrainTurn(params: {
  brain: PersonalAgentBrainPort;
  metaCtx: PersonalAgentMetaToolContext;
  owner: PersonalAgentOwner;
  profile: PersonalAgentProfile;
  messages: readonly PersonalAgentMessage[];
  currentUserMessageId?: string;
  userText: string;
  source: PersonalAgentMessageSource;
  autoSavedMemories: readonly ExtractedMemoryCandidate[];
  turnOptions: OdiBrainTurnOptions;
  dispatchWorkerTask: (
    owner: PersonalAgentOwner,
    dispatch: WorkerDispatchParams,
    source: PersonalAgentMessageSource,
    options: OdiBrainTurnOptions,
  ) => Promise<WorkerDispatchOutcome>;
  archiveInfo?: OdiArchiveContextInfo;
  compactContext?: (focus?: string) => Promise<{
    compacted: boolean;
    coveredCount: number;
    mode: 'llm' | 'extractive' | 'none';
    promotedMemories: number;
    summary: string | null;
  }>;
}): Promise<OdiBrainTurnOutcome | null> {
  const {
    brain,
    metaCtx,
    owner,
    profile: initialProfile,
    messages,
    currentUserMessageId,
    userText,
    source,
    autoSavedMemories,
    turnOptions,
    dispatchWorkerTask,
    archiveInfo,
    compactContext,
  } = params;

  let liveProfile = initialProfile;
  const [memories, sessions, schedules] = await Promise.all([
    metaCtx.store.listMemories(owner),
    metaCtx.sessions.listSessions(owner),
    metaCtx.store.listSchedules(owner),
  ]);

  const instructions = buildOdiSystemInstructions(liveProfile);
  const contextBlock = buildOdiContextBlock({
    source,
    profile: liveProfile,
    memories,
    sessions,
    schedules,
    autoSavedMemories,
    attachments: turnOptions.attachments,
    archiveInfo,
  });
  const history = buildOdiHistory(messages, liveProfile, currentUserMessageId);

  const toolCalls: PersonalAgentToolCallSummary[] = [];
  const links: PersonalAgentLinkItem[] = [];
  const artifacts: PersonalAgentArtifactItem[] = [];
  const actions: PersonalAgentActionButton[] = [];
  let activeWorkerChatId: string | null | undefined = liveProfile.activeWorkerChatId;
  let workerResult: ChannelSuperAgentTurnResult | undefined;
  let dispatchedBackground = false;
  let pendingAttachments = turnOptions.attachments;
  let execCount = 0;
  const runtimeCopy = paRuntimeMessages(/[\u4e00-\u9fff]/.test(userText));

  const emitProgress = async (step: string, phase: PersonalAgentProgressEvent['phase'] = 'tool') => {
    if (!turnOptions.onProgress) return;
    try {
      await turnOptions.onProgress({ step, phase });
    } catch (progressErr) {
      // fail-open: progress notifications are strictly best-effort
      void progressErr;
    }
  };

  const describeToolStep = (name: string, args: Record<string, unknown>): string | null => {
    if (name === 'sessions_dispatch') {
      const title = asString(args.title) || asString(args.prompt)?.slice(0, 28) || '';
      return title
        ? formatPaTemplate(runtimeCopy.stepDispatchTitled, { title })
        : runtimeCopy.stepDispatchDefault;
    }
    if (name === 'sessions_list' || name === 'sessions_inspect' || name === 'sessions_search') {
      return runtimeCopy.stepSessions;
    }
    if (name === 'memory_remember' || name === 'memory_list' || name === 'memory_forget') {
      return runtimeCopy.stepMemory;
    }
    if (name === 'workspace_publish') {
      return runtimeCopy.stepPublish;
    }
    if (name === 'schedule_create' || name === 'schedule_list') {
      return runtimeCopy.stepSchedule;
    }
    if (name === 'recall_unified') {
      return runtimeCopy.stepRecallUnified;
    }
    if (name === 'history_search' || name === 'history_read' || name === 'history_timeline') {
      return runtimeCopy.stepHistory;
    }
    if (name === 'context_compact') {
      return runtimeCopy.stepCompact;
    }
    return null;
  };

  const executeTool = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<PersonalAgentBrainToolResult> => {
    execCount += 1;
    if (execCount > MAX_TOOL_CALLS_PER_TURN) {
      return { ok: false, output: { error: `Tool call limit (${MAX_TOOL_CALLS_PER_TURN}) reached for this turn. Summarize what you have so far.` } };
    }
    const stepLabel = describeToolStep(name, args);
    if (stepLabel) {
      await emitProgress(stepLabel, 'tool');
    }

    try {
      if (name === 'sessions_list') {
        const res = await toolSessionsList(metaCtx);
        toolCalls.push(res.toolCall);
        return {
          ok: true,
          output: {
            count: res.data.length,
            focusedChatId: liveProfile.activeWorkerChatId,
            sessions: res.data.slice(0, 25).map((s, idx) => ({
              index: idx + 1,
              chatId: s.chatId,
              title: s.title,
              state: s.state,
              artifactCount: s.artifactCount,
              pendingApprovalCount: s.pendingApprovalCount,
              latestProjectKind: s.latestProjectKind,
              latestArtifactTitle: s.latestArtifactTitle,
              previewText: s.previewText,
              updatedAt: s.updatedAt,
              focused: s.chatId === liveProfile.activeWorkerChatId,
            })),
          },
        };
      }

      if (name === 'sessions_inspect') {
        const target = asString(args.target);
        const res = await toolSessionsInspect(metaCtx, target);
        toolCalls.push(res.toolCall);
        if (!res.data) {
          return { ok: false, output: { error: 'Session not found.' } };
        }
        const mappedArtifacts = mapArtifactsForMessage(res.data.artifacts, res.data.digest);
        artifacts.push(...mappedArtifacts);
        links.push(...buildSessionLinks(res.data.chatId, metaCtx.publicOrigin, mappedArtifacts));
        actions.push(...buildSessionActions(
          res.data.chatId,
          res.data.state,
          res.data.approvals,
          Boolean(res.data.latestProjectKind && res.data.latestProjectId),
        ));
        return {
          ok: true,
          output: {
            chatId: res.data.chatId,
            title: res.data.title,
            state: res.data.state,
            artifactCount: res.data.artifactCount,
            latestProjectKind: res.data.latestProjectKind,
            digest: res.data.digest.slice(0, 2400),
            artifacts: mappedArtifacts.map((a) => ({
              kind: a.kind,
              title: a.title,
              projectId: a.projectId,
              previewUrl: a.previewUrl,
              downloadUrl: a.downloadUrl,
              mimeType: a.mimeType,
            })),
            approvals: res.data.approvals,
          },
        };
      }

      if (name === 'sessions_search') {
        const query = asString(args.query) ?? '';
        const res = await toolSessionsSearch(metaCtx, query);
        toolCalls.push(res.toolCall);
        return {
          ok: true,
          output: {
            query,
            count: res.data.length,
            matches: res.data.slice(0, 15).map((s) => ({
              chatId: s.chatId,
              title: s.title,
              state: s.state,
              artifactCount: s.artifactCount,
              previewText: s.previewText,
              updatedAt: s.updatedAt,
            })),
          },
        };
      }

      if (name === 'sessions_dispatch') {
        const mode = args.mode === 'continue' ? 'continue' : 'new';
        const prompt = asString(args.prompt);
        if (!prompt) {
          return { ok: false, output: { error: 'A non-empty prompt is required.' } };
        }
        const title = asString(args.title);
        let chatId: string | undefined;
        if (mode === 'continue') {
          const target = asString(args.target);
          const resolved = await resolveSessionTarget(metaCtx, target);
          if (resolved) chatId = resolved.chatId;
        }
        const dispatchAttachments = pendingAttachments;
        pendingAttachments = undefined;
        const dispatched = await dispatchWorkerTask(
          owner,
          { mode: chatId ? 'continue' : 'new', prompt, title, chatId },
          source,
          { ...turnOptions, attachments: dispatchAttachments },
        );
        activeWorkerChatId = dispatched.chatId;
        liveProfile = { ...liveProfile, activeWorkerChatId: dispatched.chatId };
        if (dispatched.mode === 'started_in_background') {
          dispatchedBackground = true;
        }
        if (dispatched.toolCall) toolCalls.push(dispatched.toolCall);
        else {
          toolCalls.push({
            name: 'sessions_dispatch',
            summary: `${dispatched.mode === 'started_in_background' ? 'Started' : 'Completed'} ${dispatched.title.slice(0, 28)}`,
            ok: dispatched.state !== 'failed',
          });
        }
        links.push(...dispatched.links);
        artifacts.push(...dispatched.artifacts);
        actions.push(...dispatched.actions);
        if (dispatched.workerResult) workerResult = dispatched.workerResult;
        return {
          ok: dispatched.state !== 'failed',
          output: {
            mode: dispatched.mode,
            chatId: dispatched.chatId,
            title: dispatched.title,
            state: dispatched.state,
            ...(dispatched.assistantText ? { assistantText: dispatched.assistantText.slice(0, 2400) } : {}),
            ...(dispatched.error ? { error: dispatched.error } : {}),
            artifactCount: dispatched.artifacts.length,
            links: dispatched.links.map((l) => ({ label: l.label, url: l.url })),
          },
        };
      }

      if (name === 'sessions_control') {
        const action = asString(args.action);
        if (!action || !['approve', 'reject', 'stop', 'focus', 'rename'].includes(action)) {
          return { ok: false, output: { error: 'Invalid sessions_control action.' } };
        }
        const resolved = await resolveSessionTarget(metaCtx, asString(args.target));
        if (!resolved) {
          toolCalls.push({ name: 'sessions_control', summary: 'Session not found', ok: false });
          return { ok: false, output: { error: 'No matching session found.' } };
        }
        if (action === 'focus') {
          await metaCtx.store.updateProfile(owner, { activeWorkerChatId: resolved.chatId });
          activeWorkerChatId = resolved.chatId;
          liveProfile = { ...liveProfile, activeWorkerChatId: resolved.chatId };
          toolCalls.push({ name: 'sessions_control', summary: `Focused ${resolved.title.slice(0, 28)}`, ok: true });
          links.push(...buildSessionLinks(resolved.chatId, metaCtx.publicOrigin));
          return { ok: true, output: { chatId: resolved.chatId, title: resolved.title, focused: true } };
        }
        if (action === 'rename') {
          const newTitle = asString(args.title);
          if (!newTitle) return { ok: false, output: { error: 'title is required for rename.' } };
          const res = await toolSessionsRename(metaCtx, resolved.chatId, newTitle);
          toolCalls.push(res.toolCall);
          links.push(...buildSessionLinks(resolved.chatId, metaCtx.publicOrigin));
          return { ok: res.data, output: { chatId: resolved.chatId, renamed: res.data, title: newTitle } };
        }
        const res = await toolSessionsControl(metaCtx, {
          chatId: resolved.chatId,
          action: action as 'approve' | 'reject' | 'stop',
          approvalId: asString(args.approvalId),
        });
        toolCalls.push(res.toolCall);
        if (res.data.turnResult) {
          workerResult = res.data.turnResult;
          const mappedArtifacts = mapArtifactsForMessage(res.data.turnResult.artifacts, res.data.turnResult.assistantText);
          artifacts.push(...mappedArtifacts);
          links.push(...buildSessionLinks(resolved.chatId, metaCtx.publicOrigin, mappedArtifacts));
        } else {
          links.push(...buildSessionLinks(resolved.chatId, metaCtx.publicOrigin));
        }
        return {
          ok: res.data.ok,
          output: {
            chatId: resolved.chatId,
            message: res.data.message,
            ...(res.data.turnResult?.assistantText ? { assistantText: res.data.turnResult.assistantText.slice(0, 1800) } : {}),
          },
        };
      }

      if (name === 'workspace_publish') {
        if (!turnOptions.allowWebDeploy) {
          toolCalls.push({ name: 'workspace_publish', summary: 'Publishing disabled on channel', ok: false });
          return { ok: false, output: { error: 'Publishing is disabled for this channel. Enable Web Deploy in channel settings.' } };
        }
        const target = asString(args.target);
        const resolved = target ? await resolveSessionTarget(metaCtx, target) : null;
        const rawKind = asString(args.targetKind);
        const targetKind: ChannelDeployTargetKind | undefined =
          rawKind === 'game' || rawKind === 'design' || rawKind === 'motion' ? rawKind : undefined;
        const res = await toolWorkspacePublish(metaCtx, {
          chatId: resolved?.chatId,
          targetKind,
          requireApproval: turnOptions.requireDeployApproval,
          channelPlatform: source.platform,
        });
        toolCalls.push(res.toolCall);
        const data = res.data;
        if (data.status === 'published') {
          if (data.url) links.push({ label: 'Open live link', url: data.url });
          await metaCtx.store.upsertActivity(owner, {
            kind: 'publish',
            title: `Published ${data.targetKind}`,
            summary: data.url || 'Project published live.',
            status: 'completed',
            chatId: resolved?.chatId,
            platform: source.platform,
          });
          return { ok: true, output: { status: 'published', targetKind: data.targetKind, url: data.url } };
        }
        return {
          ok: data.status === 'approval_required',
          output: data,
        };
      }

      if (name === 'memory_list') {
        const res = await toolMemoryList(metaCtx);
        toolCalls.push(res.toolCall);
        return { ok: true, output: res.data };
      }

      if (name === 'memory_remember') {
        const scope: PersonalAgentMemoryScope = args.scope === 'working_memory' ? 'working_memory' : 'user_profile';
        const key = asString(args.key);
        const content = asString(args.content);
        if (!key || !content) {
          return { ok: false, output: { error: 'Both key and content are required.' } };
        }
        const res = await toolMemoryUpsert(metaCtx, { scope, key, content });
        toolCalls.push(res.toolCall);
        await metaCtx.store.upsertActivity(owner, {
          kind: 'memory',
          title: `Remembered: ${res.data.key}`,
          summary: res.data.content,
          status: 'completed',
          platform: source.platform,
        });
        return { ok: true, output: res.data };
      }

      if (name === 'memory_forget') {
        const idOrKey = asString(args.idOrKey);
        if (!idOrKey) return { ok: false, output: { error: 'idOrKey is required.' } };
        const res = await toolMemoryDelete(metaCtx, idOrKey);
        toolCalls.push(res.toolCall);
        return { ok: res.data, output: { deleted: res.data, idOrKey } };
      }

      if (name === 'schedule_list') {
        const list = await metaCtx.store.listSchedules(owner);
        toolCalls.push({ name: 'schedule_list', summary: `${list.length} schedule${list.length === 1 ? '' : 's'}`, ok: true });
        return { ok: true, output: { count: list.length, schedules: list } };
      }

      if (name === 'schedule_create') {
        if (metaCtx.schedulerSupported === false) {
          const copy = paRuntimeMessages(hasChineseChars(asString(args.prompt) ?? ''));
          toolCalls.push({ name: 'schedule_create', summary: 'Scheduling unavailable in cloud mode', ok: false });
          return { ok: false, output: { error: copy.scheduleManualHint, manualOnly: true } };
        }
        const title = asString(args.title);
        const prompt = asString(args.prompt);
        const rawCadence = asString(args.cadence) ?? 'daily';
        const cadence: PersonalAgentScheduleCadence =
          rawCadence === 'once' || rawCadence === 'hourly' || rawCadence === 'daily' || rawCadence === 'weekly'
            ? rawCadence
            : 'daily';
        if (!title || !prompt) {
          return { ok: false, output: { error: 'Both title and prompt are required.' } };
        }
        const rawKind = asString(args.kind);
        const kind: PersonalAgentScheduleKind =
          rawKind === 'briefing' || rawKind === 'creative_task' || rawKind === 'check_in' || rawKind === 'reminder'
            ? rawKind
            : /build|create|generate|make|video|game|design|image|制作|生成|做/i.test(prompt)
              ? 'creative_task'
              : 'briefing';
        const created = await metaCtx.store.createSchedule(owner, {
          title: title.slice(0, 60),
          description: asString(args.description) ?? prompt.slice(0, 140),
          prompt,
          kind,
          cadence,
          scheduleLabel: formatScheduleLabel(cadence),
          status: 'active',
          targetPlatform: source.platform,
          nextRunAt: computeNextRunAt(cadence, new Date(), true),
        });
        toolCalls.push({ name: 'schedule_create', summary: `Scheduled "${created.title.slice(0, 28)}"`, ok: true });
        await metaCtx.store.upsertActivity(owner, {
          kind: 'schedule',
          title: `Routine created: ${created.title}`,
          summary: `${created.scheduleLabel} · ${created.prompt.slice(0, 100)}`,
          status: 'completed',
          platform: source.platform,
        });
        return { ok: true, output: created };
      }

      if (name === 'persona_update') {
        const nextName = asString(args.name);
        const nextPersona = asString(args.persona);
        if (!nextName && !nextPersona) {
          return { ok: false, output: { error: 'Provide name or persona to update.' } };
        }
        const updated = await metaCtx.store.updateProfile(owner, {
          ...(nextName ? { name: nextName } : {}),
          ...(nextPersona ? { persona: nextPersona } : {}),
        });
        liveProfile = updated;
        toolCalls.push({ name: 'persona_update', summary: 'Updated persona', ok: true });
        return { ok: true, output: { name: updated.name, persona: updated.persona } };
      }

      if (name === 'recall_unified') {
        const query = typeof args.query === 'string' ? args.query : '';
        const res = await toolRecallUnified(metaCtx, {
          query,
          platform: asString(args.platform),
          since: asString(args.since),
          until: asString(args.until),
          limit: typeof args.limit === 'number' ? args.limit : 6,
        });
        toolCalls.push(res.toolCall);
        for (const s of res.data.sessions.slice(0, 2)) {
          links.push(...buildSessionLinks(s.chatId, metaCtx.publicOrigin));
        }
        return { ok: true, output: res.data };
      }

      if (name === 'history_search') {
        const query = typeof args.query === 'string' ? args.query : '';
        const rawRole = asString(args.role);
        const role = rawRole === 'user' || rawRole === 'assistant' || rawRole === 'event' ? rawRole : undefined;
        const limit = typeof args.limit === 'number' ? args.limit : 8;
        const res = await toolHistorySearch(metaCtx, {
          query,
          role,
          platform: asString(args.platform),
          since: asString(args.since),
          until: asString(args.until),
          limit,
        });
        toolCalls.push(res.toolCall);
        return { ok: true, output: res.data };
      }

      if (name === 'history_read') {
        const res = await toolHistoryRead(metaCtx, {
          aroundMessageId: asString(args.aroundMessageId),
          beforeMessageId: asString(args.beforeMessageId),
          afterMessageId: asString(args.afterMessageId),
          limit: typeof args.limit === 'number' ? args.limit : 8,
        });
        toolCalls.push(res.toolCall);
        return { ok: res.data.targetFound, output: res.data };
      }

      if (name === 'history_timeline') {
        const res = await toolHistoryTimeline(
          metaCtx,
          typeof args.limit === 'number' ? args.limit : 12,
        );
        toolCalls.push(res.toolCall);
        return { ok: true, output: res.data };
      }

      if (name === 'context_compact') {
        if (!compactContext) {
          return { ok: false, output: { error: 'Context compaction is not enabled in this runtime.' } };
        }
        const focus = asString(args.focus);
        const compacted = await compactContext(focus);
        liveProfile = await metaCtx.store.getProfile(owner);
        toolCalls.push({
          name: 'context_compact',
          summary: compacted.compacted
            ? `Compacted ${compacted.coveredCount} msg${compacted.coveredCount === 1 ? '' : 's'} (${compacted.mode})`
            : 'Nothing new to compact',
          ok: true,
        });
        return { ok: true, output: compacted };
      }

      return { ok: false, output: { error: `Unknown tool: ${name}` } };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Tool execution failed.';
      toolCalls.push({ name, summary: message.slice(0, 60), ok: false });
      return { ok: false, output: { error: message } };
    }
  };

  const result = await brain.runTurn({
    owner,
    instructions,
    contextBlock,
    history,
    userText,
    tools: ODI_BRAIN_TOOLS,
    executeTool,
    preferredModel: turnOptions.model,
    signal: turnOptions.signal,
    requestId: turnOptions.requestId,
  });

  if (!result || !result.text.trim()) {
    return null;
  }

  const dedupedArtifacts = dedupeArtifacts(artifacts);
  return {
    text: result.text.trim(),
    toolCalls,
    links: dedupeLinks(links),
    ...(dedupedArtifacts.length > 0 ? { artifacts: dedupedArtifacts } : {}),
    actions: dedupeActions(actions),
    activeWorkerChatId,
    workerResult,
    ...(dispatchedBackground ? { dispatchedBackground: true } : {}),
  };
}
