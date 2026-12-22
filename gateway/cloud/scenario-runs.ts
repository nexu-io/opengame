/**
 * Cloud scenario / OpenAds workflow store access as conversation code sees it.
 *
 * Cloud scenario runs live in PostgreSQL (`createPgScenarioStores`), not on local disk. The cloud
 * bridge registers one `CloudScenarioAccess` per workspace store directory so Pilot turns can read
 * an attached workflow run before sending the turn and write verified turn outputs back afterward.
 * Without a registration (local desktop mode) nothing is looked up here.
 */
import type { DesignProjects } from '../../design-projects.ts';
import type { AssetVersion, LibraryAsset } from '../../shared/asset-library.ts';
import { isUuid } from '../../shared/project-validation.ts';
import type { ScenarioRun } from '../../shared/scenario-runs.ts';
import { findScenario, type ScenarioDefinition } from '../../shared/scenarios.ts';
import type { SuperAgentChat, SuperAgentResourceAttachment } from '../../shared/super-agent.ts';
import type { ScenarioRecordStore } from '../../src/contracts/scenario-store.ts';
import { ScenarioRuns } from '../scenario-runs.ts';
import { motionProjectLookupFor } from './motion-projects.ts';
import type { PilotDeliveryEvidence } from './pilot/saved-delivery.ts';
import { extractBoundWorkflowAttachment } from './pilot/workflow-context.ts';
import { writeBackPilotWorkflowTurn } from './pilot/workflow-writeback.ts';
import { gameShelf, listShelfFilesAt, type ShelfFileEntry } from './shelf/client.ts';
import { libraryAccessFor, type ShelfIndexReceipt } from './shelf/library-index.ts';
import { chatOutputsShelfProject, indexChatOutputs, OUTPUTS_MOUNT } from './shelf/outputs.ts';

export type ResolvedCloudScenarioAsset = {
  asset: LibraryAsset;
  version: AssetVersion;
};

export type CloudScenarioAccess = {
  records: ScenarioRecordStore;
  designStudioEnabled: boolean;
  publicOrigin: string;
  resolveAsset?: (ref: { assetId: string; versionId?: string }) => Promise<ResolvedCloudScenarioAsset | null>;
};

const registered = new Map<string, CloudScenarioAccess>();
const pendingTurnOutputBaselines = new Map<string, ReadonlyMap<string, string>>();
const MAX_PENDING_BASELINES = 256;

function baselineKey(chatId: string, pilotRequestId?: string): string | undefined {
  return pilotRequestId ? `${chatId}:${pilotRequestId}` : undefined;
}

function rememberBaseline(key: string, baseline: ReadonlyMap<string, string>): void {
  if (pendingTurnOutputBaselines.size >= MAX_PENDING_BASELINES) {
    const oldest = pendingTurnOutputBaselines.keys().next().value;
    if (oldest !== undefined) pendingTurnOutputBaselines.delete(oldest);
  }
  pendingTurnOutputBaselines.set(key, baseline);
}

function consumeBaseline(chatId: string, pilotRequestId?: string): ReadonlyMap<string, string> | undefined {
  const key = baselineKey(chatId, pilotRequestId);
  if (!key) return undefined;
  const found = pendingTurnOutputBaselines.get(key);
  if (found !== undefined) pendingTurnOutputBaselines.delete(key);
  return found;
}

export function setScenarioAccess(directory: string, access: CloudScenarioAccess | undefined): void {
  if (access) registered.set(directory, access);
  else registered.delete(directory);
}

function scenarioAccessFor(directory: string): CloudScenarioAccess | undefined {
  return registered.get(directory);
}

export function validateWorkflowAttachments(attachments: readonly SuperAgentResourceAttachment[] | undefined): void {
  for (const attachment of attachments ?? []) {
    if (attachment.runId !== undefined && (attachment.kind !== 'workflow' || !isUuid(attachment.runId))) {
      throw new Error('Invalid saved workflow run association');
    }
  }
}

export function createCloudWorkflowRunLookup(
  directory: string,
): ((scenarioId: string, runId: string) => Promise<{
  scenario: ScenarioDefinition;
  run: ScenarioRun;
  designStudioEnabled: boolean;
  locale?: string;
} | null>) | undefined {
  if (!scenarioAccessFor(directory)) return undefined;
  return async (scenarioId: string, runId: string) => {
    const access = scenarioAccessFor(directory);
    const scenario = findScenario(scenarioId);
    if (!access || !scenario) return null;
    const runs = new ScenarioRuns(directory, undefined, undefined, access.records);
    try {
      const { run } = await runs.get(runId);
      if (run.scenarioId !== scenarioId) return null;
      return {
        scenario,
        run,
        designStudioEnabled: access.designStudioEnabled,
        ...(run.locale ? { locale: run.locale } : {}),
      };
    } catch {
      // fail-open: missing or inaccessible run returns null so attachment preparation emits workflowNotFound.
      return null;
    }
  };
}

/**
 * Captures the conversation `_outputs` path->etag baseline before a workflow-bound Pilot turn so
 * turn-end writeback only considers files created or modified during this turn.
 */
export async function snapshotWorkflowOutputsBeforeTurn(
  directory: string,
  chat: Pick<SuperAgentChat, 'id' | 'messages' | 'remote'>,
  turnUserMessageId?: string,
  pilotRequestId?: string,
): Promise<ReadonlyMap<string, string> | undefined> {
  if (!scenarioAccessFor(directory)) return undefined;
  if (!extractBoundWorkflowAttachment(chat.messages, turnUserMessageId)) return undefined;
  const projectId = chatOutputsShelfProject(chat);
  let baseline: ReadonlyMap<string, string> | undefined;
  if (!projectId) {
    baseline = new Map();
  } else {
    const shelf = gameShelf();
    if (!shelf) return undefined;
    try {
      const { files } = await listShelfFilesAt(shelf, projectId);
      baseline = new Map(files.map(file => [file.path, file.etag]));
    } catch {
      // fail-open: turn-end writeback falls back to version timestamps and synced-asset receipts.
      return undefined;
    }
  }
  const key = baselineKey(chat.id, pilotRequestId);
  if (key) rememberBaseline(key, baseline);
  return baseline;
}

export async function indexAndWriteBackPilotTurnOutputs(params: {
  directory: string;
  chat: SuperAgentChat;
  deleted?: boolean;
  hasPilotStop?: boolean;
  cancelledOutputs?: Promise<void>;
  setCancelledOutputs: (next: Promise<void> | undefined) => void;
  turnStartedAt: number;
  turnUserMessageId?: string;
  turnArtifactIds?: ReadonlySet<string>;
  pilotRequestId?: string;
  outputsBeforeTurn?: ReadonlyMap<string, string>;
  pilotDelivery?: Pick<PilotDeliveryEvidence, 'media'>;
  outcome: { state: 'idle' | 'failed' | 'cancelled' | 'stopped'; revisions?: Record<string, string> };
  designProjects?: Pick<DesignProjects, 'get'>;
  skipWriteback?: boolean;
}): Promise<void> {
  const projectId = chatOutputsShelfProject(params.chat);
  const library = libraryAccessFor(params.directory);
  const shelf = gameShelf();
  const outputsBeforeTurn = params.outputsBeforeTurn ?? consumeBaseline(params.chat.id, params.pilotRequestId);
  let receipts: ShelfIndexReceipt[] = [];
  let turnChangedOutputPaths: ReadonlySet<string> | undefined;
  if (projectId && library && shelf) {
    const committed = params.outcome.state === 'idle' ? params.outcome.revisions?.[projectId] : undefined;
    const writable = params.chat.remote?.session?.mounts?.some(mount =>
      mount.projectId === OUTPUTS_MOUNT && mount.shelfProjectId === projectId && mount.access === 'rw');
    const canIndex = params.outcome.state === 'idle' ? Boolean(committed) : Boolean(writable);
    if (canIndex) {
      const cancelled = params.outcome.state === 'cancelled' || (params.outcome.state === 'stopped' && Boolean(params.hasPilotStop));
      try {
        if (cancelled) {
          if (!params.deleted) {
            const pending = params.cancelledOutputs ?? library.queueCancelledOutputs(projectId);
            params.setCancelledOutputs(pending);
            await pending;
          }
        } else {
          let listedFiles: readonly ShelfFileEntry[] = [];
          receipts = await indexChatOutputs(shelf, projectId, library.index, committed, files => {
            listedFiles = files;
          });
          // Backfill confirmed library assetId/versionId onto pilot-asset: media artifacts so
          // viewer "+ Attach" and tab deduplication resolve to the persisted asset (OPEND-8466, OPEND-8473).
          if (receipts.length > 0 && Array.isArray(params.chat.artifacts) && params.chat.artifacts.length > 0) {
            const normalizePath = (p?: string) => (p ?? '').trim().replace(/^\/+/, '').replace(/^\.\//, '');
            const byPath = new Map<string, { assetId: string; versionId: string }>();
            const byBase = new Map<string, { assetId: string; versionId: string } | null>();
            for (const r of receipts) {
              if (r.status !== 'confirmed') continue;
              const norm = normalizePath(r.path);
              if (!norm) continue;
              const entry = { assetId: r.assetId, versionId: r.versionId };
              byPath.set(norm, entry);
              const base = norm.split('/').pop() ?? norm;
              byBase.set(base, byBase.has(base) ? null : entry);
            }
            if (byPath.size > 0) {
              const now = Date.now();
              for (const artifact of params.chat.artifacts) {
                if (!artifact.id.startsWith('pilot-asset:') || artifact.assetId || !artifact.filePath) continue;
                const norm = normalizePath(artifact.filePath);
                const base = norm.split('/').pop() ?? norm;
                const matched = byPath.get(norm) ?? byBase.get(base) ?? null;
                if (matched) {
                  artifact.assetId = matched.assetId;
                  artifact.versionId = matched.versionId;
                  artifact.updatedAt = Math.max(artifact.updatedAt || 0, now);
                }
              }
            }
          }
          if (outputsBeforeTurn !== undefined) {
            const changed = new Set<string>();
            for (const entry of params.pilotDelivery?.media.values() ?? []) {
              if (entry.file && !entry.file.gameId && entry.file.path) changed.add(entry.file.path);
            }
            for (const file of listedFiles) {
              if (outputsBeforeTurn.get(file.path) !== file.etag) changed.add(file.path);
            }
            turnChangedOutputPaths = changed;
          }
        }
      } catch (error) {
        if (cancelled) params.setCancelledOutputs(undefined);
        console.warn('[super-agent] Could not add the conversation outputs to the library', {
          chatId: params.chat.id,
          error: (error as Error)?.message,
        });
      }
    }
  }
  if (!params.skipWriteback) {
    await runCloudPilotWorkflowWriteback({
      directory: params.directory,
      chat: params.chat,
      turnStartedAt: params.turnStartedAt,
      turnUserMessageId: params.turnUserMessageId,
      turnArtifactIds: params.turnArtifactIds,
      pilotRequestId: params.pilotRequestId,
      outcome: params.outcome,
      indexedReceipts: receipts,
      turnChangedOutputPaths,
      designProjects: params.designProjects,
    });
  }
}

async function runCloudPilotWorkflowWriteback(params: {
  directory: string;
  chat: SuperAgentChat;
  turnStartedAt: number;
  turnUserMessageId?: string;
  turnArtifactIds?: ReadonlySet<string>;
  pilotRequestId?: string;
  outcome: { state: 'idle' | 'failed' | 'cancelled' | 'stopped'; revisions?: Record<string, string> };
  indexedReceipts: readonly ShelfIndexReceipt[];
  turnChangedOutputPaths?: ReadonlySet<string>;
  designProjects?: Pick<DesignProjects, 'get'>;
}): Promise<void> {
  const scenarioAccess = scenarioAccessFor(params.directory);
  if (!scenarioAccess) return;
  const outputsProjectId = chatOutputsShelfProject(params.chat);
  const outputsCommittedRevision = params.outcome.state === 'idle' && outputsProjectId
    ? params.outcome.revisions?.[outputsProjectId]
    : undefined;
  try {
    await writeBackPilotWorkflowTurn({
      chat: params.chat,
      directory: params.directory,
      turnStartedAt: params.turnStartedAt,
      turnUserMessageId: params.turnUserMessageId,
      turnArtifactIds: params.turnArtifactIds,
      pilotRequestId: params.pilotRequestId,
      outcomeState: params.outcome.state,
      indexedReceipts: params.indexedReceipts,
      turnChangedOutputPaths: params.turnChangedOutputPaths,
      outputsProjectId,
      outputsCommittedRevision,
      libraryAccess: libraryAccessFor(params.directory),
      scenarioAccess,
      designProjects: params.designProjects,
      motionLookup: motionProjectLookupFor(params.directory),
      log: (message, detail) => console.warn(`[super-agent] ${message}`, detail ?? {}),
    });
  } catch (error) {
    console.warn('[super-agent] Could not write Pilot outputs back to workflow run', {
      chatId: params.chat.id,
      error: (error as Error)?.message,
    });
  }
}
