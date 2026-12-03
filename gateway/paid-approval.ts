/** Server-side paid-action classification and scoped approval grant enforcement. */
import {
  BATCH_RECIPES,
  type BatchPipelineStep,
  type ContentBatchCreateInput,
  type ContentBatchJob,
} from '../shared/content-batch.ts';
import { sha256Canonical } from '../shared/idempotency-key.ts';
import { publicToolName } from '../shared/public-names.mjs';
import type { TriggerKind, TriggerSummary, TriggerTarget } from '../shared/triggers.ts';

export type PaidActionScope =
  | 'asset.generate'
  | 'capability.run'
  | 'scenario.generate'
  | 'transcript.submit'
  | 'batch.execute'
  | 'trigger.execute';

export const ALL_LEAF_PAID_SCOPES: readonly PaidActionScope[] = [
  'asset.generate',
  'capability.run',
  'scenario.generate',
  'transcript.submit',
] as const;

export const ALL_PAID_SCOPES: readonly PaidActionScope[] = [
  ...ALL_LEAF_PAID_SCOPES,
  'batch.execute',
  'trigger.execute',
] as const;

export type AutomationCallerAuthority = 'gui' | 'external-mcp';

export type PaidApprovalGrant = {
  source: 'super-agent' | 'external-mcp' | 'webhook' | 'gui';
  resourceKind?: 'batch' | 'trigger';
  resourceId?: string;
  targetHash?: string;
  allowedActions: PaidActionScope[];
  parentChatId?: string;
  approvedAt: number;
};

export type StoredPaidApprovalPolicy = {
  mode: 'scoped' | 'unrestricted';
  grant?: PaidApprovalGrant;
};

export type PaidExecutionGuard = {
  /** When true, paid leaf and automation actions without a matching grant fail closed. */
  enforce: boolean;
  /** Optional scoped grant approved by the user for this action, batch, or trigger. */
  grant?: PaidApprovalGrant;
  /** Originating Super Agent chat ID for auditability. */
  parentChatId?: string;
  /** When true, newly created batches and triggers persist mode='scoped'. */
  scopeNewAutomation?: boolean;
};

export type PaidApprovalDescriptor = {
  primaryScope: PaidActionScope;
  allowedActions: PaidActionScope[];
  title: string;
  summary: string;
  target?: string;
  detail: string;
  resourceKind?: 'batch' | 'trigger';
  resourceId?: string;
  targetHash?: string;
};

function trimStr(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function hasTemplateExpr(value: unknown): boolean {
  return typeof value === 'string' && value.includes('{{') && value.includes('}}');
}

function uniqueScopes(scopes: Iterable<PaidActionScope>): PaidActionScope[] {
  return [...new Set(scopes)];
}

/** Normalize a trigger target the same way TriggerService.validateTarget does so hashes match pre/post-save. */
function canonicalizeTriggerTarget(target: TriggerTarget): Record<string, unknown> {
  if (target.kind === 'mcp-tool') {
    return {
      kind: 'mcp-tool',
      tool: target.tool,
      arguments: target.arguments && typeof target.arguments === 'object' ? target.arguments : {},
    };
  }
  if (target.kind === 'content-batch') {
    return {
      kind: 'content-batch',
      batchInput: target.batchInput && typeof target.batchInput === 'object' ? target.batchInput : {},
    };
  }
  return {
    kind: 'super-agent',
    prompt: typeof target.prompt === 'string' ? target.prompt.trim() : '',
    ...(typeof target.runtimeId === 'string' ? { runtimeId: target.runtimeId } : {}),
    ...(typeof target.engine === 'string' ? { engine: target.engine } : {}),
    ...(typeof target.model === 'string' ? { model: target.model } : {}),
    ...(typeof target.reasoning === 'string' ? { reasoning: target.reasoning } : {}),
  };
}

export function hashTriggerTarget(target: TriggerTarget): string {
  return sha256Canonical(canonicalizeTriggerTarget(target));
}

export function hashBatchTarget(
  input: Pick<
    ContentBatchCreateInput | ContentBatchJob,
    'mode' | 'recipeId' | 'pipeline' | 'promptTemplate' | 'criteria' | 'agentConfig' | 'scenarioConfig' | 'sharedVariables' | 'items'
  >,
): string {
  const normalizedRecipeId = typeof input.recipeId === 'string' && input.recipeId.trim()
    ? input.recipeId.trim()
    : undefined;
  const recipe = normalizedRecipeId ? BATCH_RECIPES.find(item => item.id === normalizedRecipeId) : undefined;
  const pipeline: BatchPipelineStep[] = Array.isArray(input.pipeline)
    ? input.pipeline
    : recipe?.pipeline
      ? recipe.pipeline
      : [];
  const items = Array.isArray(input.items)
    ? input.items.map((item, idx) => ({
        id: typeof item?.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 80) : `item-${idx + 1}`,
        label: typeof item?.label === 'string' ? item.label.trim().slice(0, 160) : '',
        target: item?.target && typeof item.target === 'object' ? item.target : null,
        variables: item?.variables && typeof item.variables === 'object' ? item.variables : {},
        prompt: typeof item?.prompt === 'string' && item.prompt.trim() ? item.prompt.trim().slice(0, 12_000) : null,
        criteria: Array.isArray(item?.criteria) ? item.criteria.map(c => String(c).slice(0, 400)) : null,
      }))
    : [];
  const promptTemplate = typeof input.promptTemplate === 'string' && input.promptTemplate
    ? input.promptTemplate.slice(0, 12_000)
    : recipe?.promptTemplate ?? null;
  return sha256Canonical({
    mode: input.mode,
    recipeId: recipe?.id ?? normalizedRecipeId ?? null,
    pipeline: pipeline.map(step => ({
      id: step.id,
      tool: step.tool,
      arguments: step.arguments ?? {},
      optional: Boolean(step.optional),
    })),
    promptTemplate,
    criteria: Array.isArray(input.criteria)
      ? input.criteria.map(c => String(c).slice(0, 400))
      : recipe?.criteria
        ? [...recipe.criteria]
        : [],
    agentConfig: input.agentConfig ?? null,
    scenarioConfig: input.scenarioConfig ?? recipe?.scenarioConfig ?? null,
    sharedVariables: input.sharedVariables && typeof input.sharedVariables === 'object' ? input.sharedVariables : {},
    items,
  });
}

/** Classify paid action scopes for a normalized (or templated) MCP/Kernel tool invocation. */
export function classifyToolPaidScopes(
  rawToolName: string,
  args: Record<string, unknown>,
  options: { treatTemplatedAsPaid?: boolean } = {},
): PaidActionScope[] {
  const tool = rawToolName.startsWith('opendesign_') ? rawToolName : publicToolName(rawToolName);
  const treatTemplated = Boolean(options.treatTemplatedAsPaid);

  if (tool === 'openmotion_assets_use' || tool === 'openmotion_assets') {
    const action = trimStr(args?.action);
    if (treatTemplated && (!action || hasTemplateExpr(action))) {
      return [...ALL_PAID_SCOPES];
    }
    if (action === 'generate') return ['asset.generate'];
    if (action === 'scenario') {
      const scenario = args?.scenario && typeof args.scenario === 'object' ? (args.scenario as Record<string, unknown>) : {};
      const cmd = trimStr(scenario.command);
      if (cmd === 'generate' || (treatTemplated && (!cmd || hasTemplateExpr(cmd)))) {
        return ['scenario.generate', 'asset.generate'];
      }
      return [];
    }
    if (action === 'transcript') {
      const transcript = args?.transcript && typeof args.transcript === 'object' ? (args.transcript as Record<string, unknown>) : {};
      const cmd = trimStr(transcript.command);
      if (cmd === 'submit' || (treatTemplated && (!cmd || hasTemplateExpr(cmd)))) {
        return ['transcript.submit'];
      }
      return [];
    }
    if (action === 'batch') {
      const batch = args?.batch && typeof args.batch === 'object' ? (args.batch as Record<string, unknown>) : {};
      const cmd = trimStr(batch.command);
      if (treatTemplated && (!cmd || hasTemplateExpr(cmd))) {
        return ['batch.execute', ...ALL_LEAF_PAID_SCOPES];
      }
      if (cmd === 'start' || cmd === 'retry_failed') {
        return ['batch.execute', ...ALL_LEAF_PAID_SCOPES];
      }
      if (cmd === 'create') {
        if (batch.autoStart === true || (treatTemplated && hasTemplateExpr(batch.autoStart))) {
          const inner = collectBatchPaidScopes(batch as any, { treatUnknownAsPaid: treatTemplated });
          return inner.length ? uniqueScopes(['batch.execute', ...inner]) : [];
        }
      }
      return [];
    }
    if (action === 'trigger') {
      const trigger = args?.trigger && typeof args.trigger === 'object' ? (args.trigger as Record<string, unknown>) : {};
      const cmd = trimStr(trigger.command);
      if (treatTemplated && (!cmd || hasTemplateExpr(cmd))) {
        return [...ALL_PAID_SCOPES];
      }
      if (cmd === 'fire' || cmd === 'update') {
        return [...ALL_PAID_SCOPES];
      }
      if (cmd === 'create') {
        const enabled = trigger.enabled !== false;
        const kind = trimStr(trigger.kind);
        if (enabled && kind !== 'manual') {
          const target = trigger.target && typeof trigger.target === 'object' ? (trigger.target as TriggerTarget) : null;
          return target ? collectTriggerTargetPaidScopes(target) : [...ALL_PAID_SCOPES];
        }
      }
      return [];
    }
    return [];
  }

  if (tool === 'openmotion_media_use') {
    const action = trimStr(args?.action);
    if (action === 'generate' || (treatTemplated && (!action || hasTemplateExpr(action)))) {
      return ['asset.generate'];
    }
    return [];
  }

  if (tool === 'openmotion_capability_run' || tool === 'opendesign_capability_run') {
    const action = trimStr(args?.action);
    const isRun = tool === 'opendesign_capability_run' || !action || action === 'run' || (treatTemplated && hasTemplateExpr(action));
    if (isRun && args?.dryRun !== true) {
      return ['capability.run'];
    }
    return [];
  }

  if (tool === 'opendesign_studio_action') {
    const studio = trimStr(args?.studio);
    const action = trimStr(args?.action);
    const params = args?.params && typeof args.params === 'object' ? (args.params as Record<string, unknown>) : {};
    const cmd = trimStr(params.command);
    if (treatTemplated && (!studio || hasTemplateExpr(studio) || !action || hasTemplateExpr(action))) {
      return ['transcript.submit'];
    }
    if (studio === 'motion' && action === 'captions' && (cmd === 'submit' || (treatTemplated && (!cmd || hasTemplateExpr(cmd))))) {
      return ['transcript.submit'];
    }
    return [];
  }

  if (tool === 'opendesign_automation') {
    const kind = trimStr(args?.kind);
    const cmd = trimStr(args?.command);
    const params = args?.params && typeof args.params === 'object' ? (args.params as Record<string, unknown>) : {};
    if (treatTemplated && (!kind || hasTemplateExpr(kind) || !cmd || hasTemplateExpr(cmd))) {
      return [...ALL_PAID_SCOPES];
    }
    if (kind === 'scenario' && cmd === 'generate') {
      return ['scenario.generate', 'asset.generate'];
    }
    if (kind === 'batch') {
      if (cmd === 'start' || cmd === 'retry_failed') return ['batch.execute', ...ALL_LEAF_PAID_SCOPES];
      if (cmd === 'create' && (params.autoStart === true || (treatTemplated && hasTemplateExpr(params.autoStart)))) {
        const inner = collectBatchPaidScopes(params as any, { treatUnknownAsPaid: treatTemplated });
        return inner.length ? uniqueScopes(['batch.execute', ...inner]) : [];
      }
      return [];
    }
    if (kind === 'trigger') {
      if (cmd === 'fire' || cmd === 'update') return [...ALL_PAID_SCOPES];
      if (cmd === 'create') {
        const enabled = params.enabled !== false;
        const triggerKind = trimStr(params.kind);
        if (enabled && triggerKind !== 'manual') {
          const target = params.target && typeof params.target === 'object' ? (params.target as TriggerTarget) : null;
          return target ? collectTriggerTargetPaidScopes(target) : [...ALL_PAID_SCOPES];
        }
      }
      return [];
    }
    return [];
  }

  return [];
}

/** Collect all paid action scopes a batch execution could invoke. */
export function collectBatchPaidScopes(
  input: Partial<Pick<ContentBatchCreateInput | ContentBatchJob, 'mode' | 'recipeId' | 'pipeline'>> | null | undefined,
  options: { treatUnknownAsPaid?: boolean } = {},
): PaidActionScope[] {
  if (!input || typeof input !== 'object') {
    return options.treatUnknownAsPaid ? ['batch.execute', ...ALL_LEAF_PAID_SCOPES] : [];
  }
  const mode = trimStr(input.mode);
  if (mode === 'agent-optimize') {
    return ['batch.execute', ...ALL_LEAF_PAID_SCOPES];
  }
  if (mode === 'scenario-matrix') {
    // scenario-matrix only runs scenario create / update_brief / create_page / export (no paid generation).
    return [];
  }
  if (mode === 'mcp-pipeline') {
    if (input.pipeline !== undefined && !Array.isArray(input.pipeline)) {
      return ['batch.execute', ...ALL_LEAF_PAID_SCOPES];
    }
    if (!Array.isArray(input.pipeline) && hasTemplateExpr(input.recipeId)) {
      return ['batch.execute', ...ALL_LEAF_PAID_SCOPES];
    }
    const normalizedRecipeId = typeof input.recipeId === 'string' ? input.recipeId.trim() : '';
    const recipe = normalizedRecipeId
      ? BATCH_RECIPES.find(item => item.id === normalizedRecipeId)
      : undefined;
    const pipeline = Array.isArray(input.pipeline)
      ? input.pipeline
      : recipe?.pipeline ?? [];
    if (!pipeline.length) {
      return options.treatUnknownAsPaid ? ['batch.execute', ...ALL_LEAF_PAID_SCOPES] : [];
    }
    const scopes = new Set<PaidActionScope>();
    for (const step of pipeline) {
      if (!step || typeof step !== 'object' || typeof step.tool !== 'string') {
        if (options.treatUnknownAsPaid) return ['batch.execute', ...ALL_LEAF_PAID_SCOPES];
        continue;
      }
      if (hasTemplateExpr(step.tool)) {
        return ['batch.execute', ...ALL_LEAF_PAID_SCOPES];
      }
      const stepScopes = classifyToolPaidScopes(
        step.tool,
        step.arguments && typeof step.arguments === 'object' ? step.arguments : {},
        { treatTemplatedAsPaid: true },
      );
      for (const s of stepScopes) scopes.add(s);
    }
    return scopes.size ? uniqueScopes(['batch.execute', ...scopes]) : [];
  }
  return options.treatUnknownAsPaid || hasTemplateExpr(mode)
    ? ['batch.execute', ...ALL_LEAF_PAID_SCOPES]
    : [];
}

/** Collect all paid action scopes a trigger target could invoke when executed. */
export function collectTriggerTargetPaidScopes(target: TriggerTarget | null | undefined): PaidActionScope[] {
  if (!target || typeof target !== 'object') return [];
  if (target.kind === 'super-agent') {
    return ['trigger.execute', ...ALL_LEAF_PAID_SCOPES];
  }
  if (target.kind === 'mcp-tool') {
    if (typeof target.tool !== 'string' || hasTemplateExpr(target.tool)) {
      return [...ALL_PAID_SCOPES];
    }
    const inner = classifyToolPaidScopes(
      target.tool,
      target.arguments && typeof target.arguments === 'object' ? target.arguments : {},
      { treatTemplatedAsPaid: true },
    );
    return inner.length ? uniqueScopes(['trigger.execute', ...inner]) : [];
  }
  if (target.kind === 'content-batch') {
    const inner = collectBatchPaidScopes(target.batchInput as any, { treatUnknownAsPaid: true });
    return inner.length ? uniqueScopes(['trigger.execute', 'batch.execute', ...inner]) : [];
  }
  return [...ALL_PAID_SCOPES];
}

const LEAF_PAID_SCOPE_SET = new Set<PaidActionScope>(ALL_LEAF_PAID_SCOPES);

/**
 * Strip batch/trigger orchestration privileges and resource bindings before passing a grant
 * into a headless child Super Agent turn so it can only execute granted leaf paid scopes.
 */
export function narrowGrantForChildAgent(grant: PaidApprovalGrant | undefined): PaidApprovalGrant | undefined {
  if (!grant || !Array.isArray(grant.allowedActions)) return undefined;
  return {
    source: grant.source,
    allowedActions: uniqueScopes(grant.allowedActions.filter(scope => LEAF_PAID_SCOPE_SET.has(scope))),
    ...(grant.parentChatId ? { parentChatId: grant.parentChatId } : {}),
    approvedAt: grant.approvedAt,
  };
}

/**
 * Derive a single-batch grant bound to one resolved batch target from an approved trigger grant.
 * Strips trigger.execute so the launched batch cannot recursively manipulate triggers.
 */
export function deriveBatchGrantFromTrigger(
  grant: PaidApprovalGrant | undefined,
  batchTarget: Parameters<typeof hashBatchTarget>[0],
  batchId?: string,
): PaidApprovalGrant | undefined {
  if (!grant || !Array.isArray(grant.allowedActions)) return undefined;
  if (grant.resourceKind !== 'trigger') return undefined;
  if (!grant.allowedActions.includes('trigger.execute') || !grant.allowedActions.includes('batch.execute')) {
    return undefined;
  }
  return {
    source: grant.source,
    resourceKind: 'batch',
    ...(batchId ? { resourceId: batchId } : {}),
    targetHash: hashBatchTarget(batchTarget),
    allowedActions: uniqueScopes(grant.allowedActions.filter(scope => scope !== 'trigger.execute')),
    ...(grant.parentChatId ? { parentChatId: grant.parentChatId } : {}),
    approvedAt: grant.approvedAt,
  };
}

/** Mint a resource-bound grant for explicit trusted Studio GUI or external MCP caller actions. */
export function mintAuthorityGrant(
  authority: AutomationCallerAuthority,
  allowedActions: PaidActionScope[],
  resource: { kind: 'batch' | 'trigger'; id?: string; targetHash: string },
): PaidApprovalGrant {
  return {
    source: authority,
    resourceKind: resource.kind,
    ...(resource.id ? { resourceId: resource.id } : {}),
    targetHash: resource.targetHash,
    allowedActions: uniqueScopes(allowedActions),
    approvedAt: Date.now(),
  };
}

export function isPaidGrantValidForScope(
  grant: PaidApprovalGrant | undefined,
  scope: PaidActionScope,
  resource?: { kind: 'batch' | 'trigger'; id?: string; targetHash?: string },
): boolean {
  if (!grant || !Array.isArray(grant.allowedActions)) return false;
  if (!grant.allowedActions.includes(scope)) return false;
  if (!resource) {
    return scope !== 'batch.execute' && scope !== 'trigger.execute';
  }

  if (resource.kind === 'batch') {
    if (grant.resourceKind !== 'batch') return false;
    if (grant.resourceId && grant.resourceId !== resource.id) return false;
    if ((resource.targetHash || grant.targetHash) && grant.targetHash !== resource.targetHash) return false;
    return true;
  }

  if (grant.resourceKind !== 'trigger') return false;
  if (grant.resourceId && grant.resourceId !== resource.id) return false;
  if ((resource.targetHash || grant.targetHash) && grant.targetHash !== resource.targetHash) return false;
  return true;
}

export function assertPaidExecutionAllowed(
  guard: PaidExecutionGuard | undefined,
  scope: PaidActionScope,
  detail: string,
  resource?: { kind: 'batch' | 'trigger'; id?: string; targetHash?: string },
): void {
  if (!guard?.enforce) return;
  if (isPaidGrantValidForScope(guard.grant, scope, resource)) return;
  throw new Error(`APPROVAL_REQUIRED: Paid action "${scope}" requires user approval (${detail})`);
}

export type StoredTriggerApprovalSnapshot = {
  summary: TriggerSummary;
  paidApproval?: StoredPaidApprovalPolicy;
};

/**
 * Inspect a normalized Super Agent tool call and return an approval descriptor if it triggers
 * (or enables automated execution of) any paid upstream operation. Returns null for free/read-only calls.
 */
export async function inspectPaidSuperAgentToolCall(
  toolName: string,
  normalizedArgs: Record<string, unknown>,
  loaders: {
    loadBatch: (batchId: string) => Promise<ContentBatchJob | null>;
    loadTrigger: (triggerId: string) => Promise<StoredTriggerApprovalSnapshot | null>;
  },
): Promise<PaidApprovalDescriptor | null> {
  const tool = toolName.startsWith('opendesign_') ? toolName : publicToolName(toolName);
  const isAssetsTool = tool === 'openmotion_assets_use' || tool === 'openmotion_assets';

  // 1) Direct asset/media generate
  if ((isAssetsTool || tool === 'openmotion_media_use') && trimStr(normalizedArgs.action) === 'generate') {
    return {
      primaryScope: 'asset.generate',
      allowedActions: ['asset.generate'],
      title: 'Generate media asset',
      summary: typeof normalizedArgs.prompt === 'string' && normalizedArgs.prompt.trim()
        ? normalizedArgs.prompt.trim().slice(0, 140)
        : 'Generate a media asset using your configured model.',
      target: typeof normalizedArgs.model === 'string' ? normalizedArgs.model.trim() || undefined : undefined,
      detail: JSON.stringify(normalizedArgs, null, 2),
    };
  }

  // 2) Capability run (non-dryRun)
  if (
    (tool === 'openmotion_capability_run' || tool === 'opendesign_capability_run')
    && (tool === 'opendesign_capability_run' || normalizedArgs.action === undefined || trimStr(normalizedArgs.action) === 'run')
    && normalizedArgs.dryRun !== true
  ) {
    const capId = trimStr(normalizedArgs.capabilityId);
    return {
      primaryScope: 'capability.run',
      allowedActions: ['capability.run'],
      title: capId ? `Run capability (${capId})` : 'Run capability',
      summary: capId ? `Run paid capability "${capId}".` : 'Run a paid workspace capability.',
      target: capId || undefined,
      detail: JSON.stringify(normalizedArgs, null, 2),
    };
  }

  // 3) Scenario generate (legacy openmotion_assets_use action=scenario OR Kernel v2 opendesign_automation kind=scenario)
  const scenarioPayload =
    isAssetsTool && trimStr(normalizedArgs.action) === 'scenario'
      ? (normalizedArgs.scenario && typeof normalizedArgs.scenario === 'object' ? normalizedArgs.scenario as Record<string, unknown> : null)
      : tool === 'opendesign_automation' && trimStr(normalizedArgs.kind) === 'scenario'
        ? { ...(normalizedArgs.params && typeof normalizedArgs.params === 'object' ? normalizedArgs.params as Record<string, unknown> : {}), command: normalizedArgs.command }
        : null;
  if (scenarioPayload && trimStr(scenarioPayload.command) === 'generate') {
    const model = trimStr(scenarioPayload.model) || undefined;
    return {
      primaryScope: 'scenario.generate',
      allowedActions: ['scenario.generate', 'asset.generate'],
      title: 'Generate scenario media',
      summary: typeof scenarioPayload.prompt === 'string' && scenarioPayload.prompt.trim()
        ? scenarioPayload.prompt.trim().slice(0, 140)
        : 'Generate media for a scenario workflow step.',
      target: model,
      detail: JSON.stringify(normalizedArgs, null, 2),
    };
  }

  // 4) Transcript submit (legacy openmotion_assets_use action=transcript OR Kernel v2 opendesign_studio_action studio=motion action=captions)
  const transcriptPayload =
    isAssetsTool && trimStr(normalizedArgs.action) === 'transcript'
      ? (normalizedArgs.transcript && typeof normalizedArgs.transcript === 'object' ? normalizedArgs.transcript as Record<string, unknown> : null)
      : tool === 'opendesign_studio_action' && trimStr(normalizedArgs.studio) === 'motion' && trimStr(normalizedArgs.action) === 'captions'
        ? (normalizedArgs.params && typeof normalizedArgs.params === 'object' ? normalizedArgs.params as Record<string, unknown> : null)
        : null;
  if (transcriptPayload && trimStr(transcriptPayload.command) === 'submit') {
    const model = trimStr(transcriptPayload.model) || trimStr(transcriptPayload.sourcePath) || undefined;
    return {
      primaryScope: 'transcript.submit',
      allowedActions: ['transcript.submit'],
      title: 'Submit audio transcription',
      summary: `Submit paid transcription for "${trimStr(transcriptPayload.sourcePath) || 'project media'}".`,
      target: model,
      detail: JSON.stringify(normalizedArgs, null, 2),
    };
  }

  // 5) Batch create(autoStart) / start / retry_failed
  const batchPayload =
    isAssetsTool && trimStr(normalizedArgs.action) === 'batch'
      ? (normalizedArgs.batch && typeof normalizedArgs.batch === 'object' ? normalizedArgs.batch as Record<string, unknown> : null)
      : tool === 'opendesign_automation' && trimStr(normalizedArgs.kind) === 'batch'
        ? { ...(normalizedArgs.params && typeof normalizedArgs.params === 'object' ? normalizedArgs.params as Record<string, unknown> : {}), command: normalizedArgs.command }
        : null;
  if (batchPayload) {
    const cmd = trimStr(batchPayload.command);
    if (cmd === 'create' && batchPayload.autoStart === true) {
      const scopes = collectBatchPaidScopes(batchPayload as any);
      if (!scopes.length) return null;
      const title = trimStr(batchPayload.title) || 'Content batch';
      return {
        primaryScope: 'batch.execute',
        allowedActions: scopes,
        title: `Run content batch (${title})`,
        summary: `Create and immediately run "${title}" (${trimStr(batchPayload.mode) || 'batch'}).`,
        target: title,
        detail: JSON.stringify(normalizedArgs, null, 2),
        resourceKind: 'batch',
        targetHash: hashBatchTarget(batchPayload as any),
      };
    }
    if (cmd === 'start' || cmd === 'retry_failed') {
      const batchId = trimStr(batchPayload.batchId);
      if (!batchId) return null;
      const existing = await loaders.loadBatch(batchId);
      if (!existing) return null;
      const scopes = collectBatchPaidScopes(existing);
      if (!scopes.length) return null;
      return {
        primaryScope: 'batch.execute',
        allowedActions: scopes,
        title: cmd === 'retry_failed' ? `Retry content batch (${existing.title})` : `Run content batch (${existing.title})`,
        summary: `${cmd === 'retry_failed' ? 'Retry failed items in' : 'Run'} "${existing.title}" (${existing.mode}, ${existing.items.length} item(s)).`,
        target: existing.title,
        detail: JSON.stringify({
          command: cmd,
          batchId: existing.id,
          title: existing.title,
          mode: existing.mode,
          items: existing.items.length,
          pipeline: existing.pipeline,
        }, null, 2),
        resourceKind: 'batch',
        resourceId: existing.id,
        targetHash: hashBatchTarget(existing),
      };
    }
    return null;
  }

  // 6) Trigger create(enabled schedule/webhook) / update(enable or change paid target) / fire
  const triggerPayload =
    isAssetsTool && trimStr(normalizedArgs.action) === 'trigger'
      ? (normalizedArgs.trigger && typeof normalizedArgs.trigger === 'object' ? normalizedArgs.trigger as Record<string, unknown> : null)
      : tool === 'opendesign_automation' && trimStr(normalizedArgs.kind) === 'trigger'
        ? { ...(normalizedArgs.params && typeof normalizedArgs.params === 'object' ? normalizedArgs.params as Record<string, unknown> : {}), command: normalizedArgs.command }
        : null;
  if (triggerPayload) {
    const cmd = trimStr(triggerPayload.command);
    if (cmd === 'create') {
      const enabled = triggerPayload.enabled !== false;
      const kind = trimStr(triggerPayload.kind) as TriggerKind;
      if (!enabled || kind === 'manual') return null;
      const target = triggerPayload.target && typeof triggerPayload.target === 'object'
        ? triggerPayload.target as TriggerTarget
        : null;
      if (!target) return null;
      const scopes = collectTriggerTargetPaidScopes(target);
      if (!scopes.length) return null;
      const name = trimStr(triggerPayload.name) || 'Automated trigger';
      return {
        primaryScope: 'trigger.execute',
        allowedActions: scopes,
        title: `Create automated trigger (${name})`,
        summary: `Create enabled ${kind} trigger "${name}" targeting ${target.kind}.`,
        target: name,
        detail: JSON.stringify(normalizedArgs, null, 2),
        resourceKind: 'trigger',
        targetHash: hashTriggerTarget(target),
      };
    }
    if (cmd === 'update') {
      const triggerId = trimStr(triggerPayload.triggerId);
      if (!triggerId) return null;
      const existing = await loaders.loadTrigger(triggerId);
      if (!existing) return null;
      const nextEnabled = triggerPayload.enabled !== undefined
        ? Boolean(triggerPayload.enabled)
        : existing.summary.enabled;
      const nextTarget = triggerPayload.target && typeof triggerPayload.target === 'object'
        ? triggerPayload.target as TriggerTarget
        : existing.summary.target;
      if (!nextEnabled || existing.summary.kind === 'manual') return null;
      const scopes = collectTriggerTargetPaidScopes(nextTarget);
      if (!scopes.length) return null;
      const nextHash = hashTriggerTarget(nextTarget);
      const nextInterval = existing.summary.kind === 'schedule' && triggerPayload.intervalSeconds !== undefined
        ? Math.floor(Number(triggerPayload.intervalSeconds))
        : existing.summary.intervalSeconds;
      const intervalShortened = existing.summary.kind === 'schedule'
        && existing.summary.intervalSeconds !== undefined
        && nextInterval !== undefined
        && Number.isFinite(nextInterval)
        && nextInterval < existing.summary.intervalSeconds;
      const alreadyApprovedForTarget = existing.summary.enabled
        && !intervalShortened
        && isPaidGrantValidForScope(existing.paidApproval?.grant, 'trigger.execute', {
          kind: 'trigger',
          id: existing.summary.id,
          targetHash: nextHash,
        })
        && scopes.every(scope => existing.paidApproval?.grant?.allowedActions.includes(scope));
      if (alreadyApprovedForTarget) return null;
      const name = trimStr(triggerPayload.name) || existing.summary.name;
      return {
        primaryScope: 'trigger.execute',
        allowedActions: scopes,
        title: `Update automated trigger (${name})`,
        summary: `Enable or update ${existing.summary.kind} trigger "${name}" targeting ${nextTarget.kind}.`,
        target: name,
        detail: JSON.stringify({
          command: 'update',
          triggerId: existing.summary.id,
          name,
          kind: existing.summary.kind,
          enabled: nextEnabled,
          ...(nextInterval !== undefined ? { intervalSeconds: nextInterval } : {}),
          target: nextTarget,
        }, null, 2),
        resourceKind: 'trigger',
        resourceId: existing.summary.id,
        targetHash: nextHash,
      };
    }
    if (cmd === 'fire') {
      const triggerId = trimStr(triggerPayload.triggerId);
      if (!triggerId) return null;
      const existing = await loaders.loadTrigger(triggerId);
      if (!existing || !existing.summary.enabled) return null;
      const scopes = collectTriggerTargetPaidScopes(existing.summary.target);
      if (!scopes.length) return null;
      return {
        primaryScope: 'trigger.execute',
        allowedActions: scopes,
        title: `Fire trigger (${existing.summary.name})`,
        summary: `Execute trigger "${existing.summary.name}" (${existing.summary.target.kind}).`,
        target: existing.summary.name,
        detail: JSON.stringify({
          command: 'fire',
          triggerId: existing.summary.id,
          name: existing.summary.name,
          kind: existing.summary.kind,
          target: existing.summary.target,
          ...(triggerPayload.payload ? { payload: triggerPayload.payload } : {}),
        }, null, 2),
        resourceKind: 'trigger',
        resourceId: existing.summary.id,
        targetHash: hashTriggerTarget(existing.summary.target),
      };
    }
  }

  return null;
}
