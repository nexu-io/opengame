import { describe, expect, it } from 'vitest';
import type { SuperAgentArtifact } from '../../../shared/super-agent';
import {
  collapseSupersededProjectArtifacts,
  dedupeTurnProjectArtifacts,
} from './assetPresentation';

function gameArtifact(
  id: string,
  overrides: Partial<SuperAgentArtifact> = {},
): SuperAgentArtifact {
  return {
    id,
    kind: 'game-project',
    title: 'Fruit Stack',
    subtitle: 'casual · Game Studio',
    projectId: 'p1',
    url: `/motion-api/games/${overrides.projectId ?? 'p1'}/play/index.html`,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  };
}

describe('project artifact deduplication', () => {
  it('drops superseded building placeholders for the same game project and records redirect mapping', () => {
    const staleBuilding = gameArtifact('game:p1@1', {
      projectId: 'p1',
      buildPhase: 'building',
      playableRevision: '1',
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const readyOld = gameArtifact('game:p1@4', {
      projectId: 'p1',
      buildPhase: 'ready',
      playableRevision: '4',
      createdAt: 2_000,
      updatedAt: 2_000,
      presentedAt: 2_000,
    });
    const readyNew = gameArtifact('game:p2@7', {
      projectId: 'p2',
      buildPhase: 'ready',
      playableRevision: '7',
      createdAt: 2_100,
      updatedAt: 2_100,
      presentedAt: 2_100,
      previewUrl: '/motion-api/games/p2/play/assets/cover.png',
    });

    const { artifacts, replaced } = collapseSupersededProjectArtifacts([staleBuilding, readyOld, readyNew]);
    expect(artifacts.map(item => item.id)).toEqual(['game:p1@4', 'game:p2@7']);
    expect(replaced.get('game:p1@1')).toBe('game:p1@4');
    expect(replaced.size).toBe(1);
  });

  it('preserves completed cross-turn snapshots and newer follow-up building placeholders', () => {
    const turn1Ready = gameArtifact('game:p1@1', {
      projectId: 'p1',
      buildPhase: 'ready',
      playableRevision: '1',
      createdAt: 1_000,
      updatedAt: 1_000,
      presentedAt: 1_000,
    });
    const turn2Building = gameArtifact('game:p1@2', {
      projectId: 'p1',
      buildPhase: 'building',
      playableRevision: '2',
      createdAt: 5_000,
      updatedAt: 5_000,
    });
    const turn2Ready = gameArtifact('game:p1@4', {
      projectId: 'p1',
      buildPhase: 'ready',
      playableRevision: '4',
      createdAt: 9_000,
      updatedAt: 9_000,
      presentedAt: 9_000,
    });

    const whileBuilding = collapseSupersededProjectArtifacts([turn1Ready, turn2Building]);
    expect(whileBuilding.artifacts.map(item => item.id)).toEqual(['game:p1@1', 'game:p1@2']);
    expect(whileBuilding.replaced.size).toBe(0);

    const afterTurn2 = collapseSupersededProjectArtifacts([turn1Ready, turn2Building, turn2Ready]);
    expect(afterTurn2.artifacts.map(item => item.id)).toEqual(['game:p1@1', 'game:p1@4']);
    expect(afterTurn2.replaced.get('game:p1@2')).toBe('game:p1@4');
  });

  it('collapses duplicate building placeholders with identical timestamps without dropping both', () => {
    const first = gameArtifact('game:p1@alpha', {
      projectId: 'p1',
      buildPhase: 'building',
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const second = gameArtifact('game:p1@beta', {
      projectId: 'p1',
      buildPhase: 'building',
      createdAt: 1_000,
      updatedAt: 1_000,
    });

    const result = collapseSupersededProjectArtifacts([first, second]);
    expect(result.artifacts.map(item => item.id)).toEqual(['game:p1@beta']);
    expect(result.replaced.get('game:p1@alpha')).toBe('game:p1@beta');
  });

  it('deduplicates same-turn project artifacts by (kind, projectId) keeping the strongest latest revision', () => {
    const oldRev = gameArtifact('game:p1@1', {
      projectId: 'p1',
      buildPhase: 'building',
      playableRevision: '1',
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const readyRev = gameArtifact('game:p1@4', {
      projectId: 'p1',
      buildPhase: 'ready',
      playableRevision: '4',
      createdAt: 2_000,
      updatedAt: 2_000,
      presentedAt: 2_000,
    });
    const newerReadyRev = gameArtifact('game:p1@5', {
      projectId: 'p1',
      buildPhase: 'ready',
      playableRevision: '5',
      createdAt: 2_500,
      updatedAt: 2_500,
      presentedAt: 2_500,
    });
    const imageAsset: SuperAgentArtifact = {
      id: 'asset:img-1:v1',
      kind: 'asset-image',
      assetId: 'img-1',
      versionId: 'v1',
      title: 'Cover',
      url: '/motion-api/assets/img-1/versions/v1/media',
      createdAt: 2_100,
      updatedAt: 2_100,
    };

    const deduped = dedupeTurnProjectArtifacts([oldRev, imageAsset, readyRev, newerReadyRev]);
    expect(deduped.map(item => item.id)).toEqual(['game:p1@5', 'asset:img-1:v1']);
  });
});
