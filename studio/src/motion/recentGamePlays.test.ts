import { describe, expect, it } from 'vitest';
import type { WebPublicationRecord, WebPublishStats } from '../../../shared/web-publish';
import { summarizeRecentGamePlays } from './recentGamePlays';

function stats(last7dPlays: number): WebPublishStats {
  return { plays: last7dPlays * 3, uniquePlayers: 1, last7dPlays, last7dUniquePlayers: 1, avgDurationSec: null, mobileRatio: null, errorCount: 0, lastPlayedAt: null, updatedAt: null };
}

const NOW = 10 * 24 * 60 * 60 * 1000;

function record(partial: Partial<WebPublicationRecord> & Pick<WebPublicationRecord, 'targetKind' | 'targetId'>): WebPublicationRecord {
  return {
    schemaVersion: 1, cloudProjectId: 'p', projectId: partial.targetId, filePath: 'index.html', entryPath: 'index.html', name: partial.targetId,
    workspaceId: 'w', ownerMemberId: 'm', resourceId: 'r', sourceFileId: 's', sourceKey: 'k', slug: `${partial.targetId}-slug`, version: 1, versionId: 'v',
    status: 'published', statsFetchedAt: NOW - 60_000, url: `https://share.example/${partial.targetId}`, publishedAt: 1, updatedAt: 1, fileCount: 1, totalBytes: 1, sourceRevision: 'rev',
    ...partial,
  };
}

describe('summarizeRecentGamePlays', () => {
  it('adds up last-7-day plays of shared games only and names the most played one', () => {
    expect(summarizeRecentGamePlays([
      record({ targetKind: 'game', targetId: 'goose', name: 'Goose', stats: stats(120) }),
      record({ targetKind: 'game', targetId: 'drift', name: 'Drift', stats: stats(30) }),
      record({ targetKind: 'game', targetId: 'drift', name: 'Drift (old link)', filePath: 'b.html', status: 'stopped', stats: stats(100) }),
      // Shared pages and videos are not games; their visits stay out of the game plays figure.
      record({ targetKind: 'design', targetId: 'site', stats: stats(999) }),
      // Shared, but the cloud has not reported stats yet.
      record({ targetKind: 'game', targetId: 'comet', statsFetchedAt: undefined }),
      // Fetched 8 days ago: its "last 7 days" is out of date and stays out.
      record({ targetKind: 'game', targetId: 'old', name: 'Old', stats: stats(500), statsFetchedAt: NOW - 8 * 24 * 60 * 60 * 1000 }),
    ], NOW)).toEqual({ last7dPlays: 250, mostPlayed: { id: 'drift', title: 'Drift', last7dPlays: 130 } });
  });

  it('has no number to show when nothing was played', () => {
    expect(summarizeRecentGamePlays([], NOW)).toEqual({ last7dPlays: 0, mostPlayed: null });
    expect(summarizeRecentGamePlays([record({ targetKind: 'game', targetId: 'g', stats: stats(0) })], NOW)).toEqual({ last7dPlays: 0, mostPlayed: null });
  });
});
