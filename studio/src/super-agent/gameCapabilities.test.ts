// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  GAME_CAPABILITIES,
  dismissCapability,
  integratedCapabilities,
  isPickableCapability,
  mockGameCapabilityReport,
  readDismissedCapabilities,
  visibleCapabilitySuggestions,
} from './gameCapabilities';

beforeEach(() => localStorage.clear());

describe('game capability catalog', () => {
  it('only lets creators pick capabilities that exist today', () => {
    const pickable = GAME_CAPABILITIES.filter(isPickableCapability).map(item => item.id);
    expect(pickable).toEqual(['storage', 'engagement', 'share', 'ads', 'device', 'platform']);
    for (const id of ['login', 'cloud-save', 'funnel', 'multiplayer'] as const) {
      expect(pickable).not.toContain(id);
    }
  });
});

describe('visibleCapabilitySuggestions', () => {
  it('drops integrated, planned, unknown, declined and repeated suggestions', () => {
    const report = {
      integrated: ['storage' as const],
      suggestions: [
        { id: 'storage' as const, reason: 'already there' },
        { id: 'login' as const, reason: 'planned' },
        { id: 'engagement' as const, reason: 'scores' },
        { id: 'engagement' as const, reason: 'again' },
        { id: 'share' as const, reason: 'declined' },
        { id: 'nope' as never, reason: 'unknown' },
      ],
    };
    expect(visibleCapabilitySuggestions(report, new Set(['share']))).toEqual([{ id: 'engagement', reason: 'scores' }]);
  });

  it('shows nothing without a report', () => {
    expect(visibleCapabilitySuggestions(undefined, new Set())).toEqual([]);
    expect(integratedCapabilities(undefined)).toEqual([]);
  });
});

describe('declined suggestions', () => {
  it('are remembered per game', () => {
    dismissCapability('game-a', 'ads');
    dismissCapability('game-a', 'ads');
    expect([...readDismissedCapabilities('game-a')]).toEqual(['ads']);
    expect(readDismissedCapabilities('game-b').size).toBe(0);
  });

  it('ignore corrupted storage', () => {
    localStorage.setItem('om:game-capability-dismissed', '{not json');
    expect(readDismissedCapabilities('game-a').size).toBe(0);
  });
});

describe('mockGameCapabilityReport', () => {
  it('is available only on development builds that ask for it', () => {
    expect(mockGameCapabilityReport('?mockGameCapabilities=1', false)).toBeUndefined();
    expect(mockGameCapabilityReport('', true)).toBeUndefined();
    expect(mockGameCapabilityReport('?mockGameCapabilities=1', true)?.integrated).toEqual(['storage']);
  });
});
