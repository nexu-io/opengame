import type { SuperAgentArtifact, SuperAgentChat, SuperAgentResourceAttachment } from '../../../shared/super-agent';

export const assetKindForModality = {
  image: 'asset-image', video: 'asset-video', audio: 'asset-audio', '3d': 'asset-3d',
} as const;

export function isMediaArtifact(kind: SuperAgentArtifact['kind']): kind is typeof assetKindForModality[keyof typeof assetKindForModality] {
  return kind === 'asset-image' || kind === 'asset-video' || kind === 'asset-audio' || kind === 'asset-3d';
}

export function mediaDownloadExtension(kind: SuperAgentArtifact['kind']): string {
  if (kind === 'motion-export' || kind === 'asset-video') return 'mp4';
  if (kind === 'asset-audio') return 'mp3';
  if (kind === 'asset-3d') return 'glb';
  return 'png';
}

export function presentedAssetIds(chat: SuperAgentChat) {
  const ids = new Set<string>();
  for (const message of chat.messages) {
    if (message.role !== 'assistant' || !message.id.startsWith('presentation:')) continue;
    for (const id of message.artifactIds ?? []) if (message.id === `presentation:${id}`) ids.add(id);
  }
  return ids;
}

export function mediaArtifactAttachment(artifact: SuperAgentArtifact): SuperAgentResourceAttachment | null {
  if (!artifact.assetId || !isMediaArtifact(artifact.kind)) return null;
  return {
    id: artifact.assetId,
    kind: 'asset',
    title: artifact.title,
    subtitle: artifact.subtitle,
    modality: ({ 'asset-image': 'image', 'asset-video': 'video', 'asset-audio': 'audio', 'asset-3d': '3d' } as const)[artifact.kind],
    versionId: artifact.versionId,
    previewUrl: artifact.url,
  };
}

const PROJECT_ARTIFACT_KINDS = new Set<SuperAgentArtifact['kind']>([
  'game-project',
  'design-project',
  'motion-project',
]);

const PROJECT_ARTIFACT_ID_RE = /^(?:game|design|motion):([^@]+?)(?:@(\d+))?$/;

function projectArtifactGroupKey(artifact: SuperAgentArtifact): string | null {
  if (!PROJECT_ARTIFACT_KINDS.has(artifact.kind)) return null;
  const direct = artifact.projectId?.trim();
  if (direct) return `${artifact.kind}:${direct}`;
  const match = PROJECT_ARTIFACT_ID_RE.exec(artifact.id);
  return match?.[1] ? `${artifact.kind}:${match[1]}` : null;
}

function projectArtifactReadinessRank(artifact: SuperAgentArtifact): number {
  if (artifact.buildPhase === 'ready') return 3;
  if (artifact.buildPhase === 'playable_preview') return 2;
  if (artifact.buildPhase === 'building') return 0;
  return 1;
}

function projectArtifactTimestamp(artifact: SuperAgentArtifact): number {
  return Math.max(
    typeof artifact.presentedAt === 'number' ? artifact.presentedAt : 0,
    artifact.updatedAt || 0,
    artifact.createdAt || 0,
  );
}

function projectArtifactRevisionNumber(artifact: SuperAgentArtifact): number | null {
  const raw = artifact.playableRevision?.trim() || PROJECT_ARTIFACT_ID_RE.exec(artifact.id)?.[2];
  if (!raw || !/^\d+$/.test(raw)) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function isPreferredProjectArtifact(
  candidate: SuperAgentArtifact,
  candidateIndex: number,
  current: SuperAgentArtifact,
  currentIndex: number,
): boolean {
  const candRank = projectArtifactReadinessRank(candidate);
  const currRank = projectArtifactReadinessRank(current);
  if (candRank !== currRank) return candRank > currRank;

  const candPresented = typeof candidate.presentedAt === 'number' ? 1 : 0;
  const currPresented = typeof current.presentedAt === 'number' ? 1 : 0;
  if (candPresented !== currPresented) return candPresented > currPresented;

  const candTs = projectArtifactTimestamp(candidate);
  const currTs = projectArtifactTimestamp(current);
  if (candTs !== currTs) return candTs > currTs;

  const candRev = projectArtifactRevisionNumber(candidate);
  const currRev = projectArtifactRevisionNumber(current);
  if (candRev !== null && currRev !== null && candRev !== currRev) return candRev > currRev;

  return candidateIndex > currentIndex;
}

function isArtifactAtLeastAsNew(
  newer: SuperAgentArtifact,
  newerIndex: number,
  older: SuperAgentArtifact,
  olderIndex: number,
): boolean {
  const newerTs = projectArtifactTimestamp(newer);
  const olderTs = projectArtifactTimestamp(older);
  if (newerTs !== olderTs) return newerTs > olderTs;
  const newerRev = projectArtifactRevisionNumber(newer);
  const olderRev = projectArtifactRevisionNumber(older);
  if (newerRev !== null && olderRev !== null && newerRev !== olderRev) return newerRev > olderRev;
  return newerIndex > olderIndex;
}

/**
 * Drops superseded `building` placeholder cards (e.g. `game:<id>@1` with `buildPhase: "building"`)
 * when a newer or equally recent card exists for the same project, while preserving distinct
 * completed cross-turn snapshots (`@1` ready in turn 1 and `@4` ready in turn 2) and any newer
 * active `building` card created in a follow-up turn.
 */
export function collapseSupersededProjectArtifacts(artifacts: readonly SuperAgentArtifact[]): {
  artifacts: SuperAgentArtifact[];
  replaced: Map<string, string>;
} {
  const byProject = new Map<string, Array<{ item: SuperAgentArtifact; index: number }>>();
  for (let index = 0; index < artifacts.length; index += 1) {
    const item = artifacts[index];
    if (item.kind !== 'game-project') continue;
    const key = projectArtifactGroupKey(item);
    if (!key) continue;
    const list = byProject.get(key);
    if (list) list.push({ item, index });
    else byProject.set(key, [{ item, index }]);
  }

  const replaced = new Map<string, string>();
  for (const group of byProject.values()) {
    if (group.length < 2) continue;
    for (const entry of group) {
      if (entry.item.buildPhase !== 'building' || typeof entry.item.presentedAt === 'number') continue;
      let superseding: { item: SuperAgentArtifact; index: number } | null = null;
      for (const other of group) {
        if (other.index === entry.index) continue;
        if (!isArtifactAtLeastAsNew(other.item, other.index, entry.item, entry.index)) continue;
        if (!isPreferredProjectArtifact(other.item, other.index, entry.item, entry.index)) continue;
        if (!superseding || isPreferredProjectArtifact(other.item, other.index, superseding.item, superseding.index)) {
          superseding = other;
        }
      }
      if (superseding) {
        replaced.set(entry.item.id, superseding.item.id);
      }
    }
  }

  return {
    artifacts: replaced.size ? artifacts.filter(item => !replaced.has(item.id)) : [...artifacts],
    replaced,
  };
}

/**
 * Collapses duplicate project-version artifacts (e.g. `game:<id>@1` and `game:<id>@4`) that land
 * within the same turn so each project renders at most one deliverable card per turn while
 * preserving per-turn snapshots across different turns.
 */
export function dedupeTurnProjectArtifacts(artifacts: readonly SuperAgentArtifact[]): SuperAgentArtifact[] {
  if (artifacts.length < 2) return [...artifacts];
  const winnerByKey = new Map<string, { item: SuperAgentArtifact; index: number }>();
  for (let index = 0; index < artifacts.length; index += 1) {
    const item = artifacts[index];
    const key = projectArtifactGroupKey(item);
    if (!key) continue;
    const existing = winnerByKey.get(key);
    if (!existing || isPreferredProjectArtifact(item, index, existing.item, existing.index)) {
      winnerByKey.set(key, { item, index });
    }
  }

  const emittedKeys = new Set<string>();
  const result: SuperAgentArtifact[] = [];
  for (const item of artifacts) {
    const key = projectArtifactGroupKey(item);
    if (!key) {
      result.push(item);
      continue;
    }
    if (emittedKeys.has(key)) continue;
    emittedKeys.add(key);
    result.push(winnerByKey.get(key)!.item);
  }
  return result;
}

export function presentChatArtifacts(artifacts: SuperAgentArtifact[]) {
  const { artifacts: withoutSupersededProjects, replaced } = collapseSupersededProjectArtifacts(artifacts);
  const motionExports = withoutSupersededProjects.filter((item): item is SuperAgentArtifact & { projectId: string } =>
    item.kind === 'motion-export' && Boolean(item.projectId && item.downloadUrl));
  const latestByProject = new Map<string, SuperAgentArtifact>();
  for (const item of motionExports) {
    const latest = latestByProject.get(item.projectId);
    if (!latest || (item.exportRequestedAt ?? item.createdAt) >= (latest.exportRequestedAt ?? latest.createdAt)) {
      latestByProject.set(item.projectId, item);
    }
  }
  for (const item of motionExports) {
    const latest = latestByProject.get(item.projectId);
    if (latest && latest.id !== item.id) replaced.set(item.id, latest.id);
  }
  return {
    artifacts: replaced.size ? artifacts.filter(item => !replaced.has(item.id)) : artifacts,
    replaced,
  };
}
