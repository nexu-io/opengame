// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPrivateSwrIdentity } from '../swrCache';
import { readGameAudioPref, writeGameAudioPref } from './gameAudioPref';
import {
  clearStoredGameReactions,
  readStoredGameReaction,
  setGameReactionUserScope,
  toggleGameReaction,
  writeStoredGameReaction,
} from './gameReactions';

beforeEach(() => {
  localStorage.clear();
  setGameReactionUserScope(undefined);
  setPrivateSwrIdentity(null);
});

afterEach(() => {
  setGameReactionUserScope(undefined);
  setPrivateSwrIdentity(null);
  localStorage.clear();
});

describe('gameReactions account-scoped isolation', () => {
  it('isolates cached reactions across signed-in accounts without touching local audio preferences', () => {
    writeGameAudioPref({ muted: true, volume: 0.4 });

    setPrivateSwrIdentity({ userId: 'user-a', workspaceId: 'ws-a' });
    expect(toggleGameReaction('community-voxel-musou', 'like')).toBe('like');
    expect(readStoredGameReaction('community-voxel-musou')).toBe('like');

    // Switch to Account B in the same browser -> B must not inherit Account A's like
    setPrivateSwrIdentity({ userId: 'user-b', workspaceId: 'ws-b' });
    expect(readStoredGameReaction('community-voxel-musou')).toBeNull();

    // Account B sets dislike independently
    expect(toggleGameReaction('community-voxel-musou', 'dislike')).toBe('dislike');
    expect(readStoredGameReaction('community-voxel-musou')).toBe('dislike');

    // Switching back to Account A restores A's own state cleanly
    setPrivateSwrIdentity({ userId: 'user-a', workspaceId: 'ws-a' });
    expect(readStoredGameReaction('community-voxel-musou')).toBe('like');

    // Clearing all scoped reactions never touches local device audio preference
    clearStoredGameReactions({ allScopes: true });
    expect(readStoredGameReaction('community-voxel-musou')).toBeNull();
    expect(readGameAudioPref()).toEqual({ muted: true, volume: 0.4 });
  });

  it('falls back to legacy unscoped key when no cloud identity is active', () => {
    writeStoredGameReaction('apex-drift-3d', 'like');
    expect(readStoredGameReaction('apex-drift-3d')).toBe('like');
    expect(localStorage.getItem('om.game-feed.reactions.v1')).toContain('apex-drift-3d');
  });
});
