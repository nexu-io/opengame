// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersonalAgentStateSnapshot } from '../../../../shared/personal-agent';
import { I18nProvider } from '../../i18n/I18n';
import { setCachedCloudDisklessMode, setCloudAuthHint } from '../../utils/cloudRuntime';
import { clearPrivateSwrCache, dispatchPrivateAccountChanged, setPrivateSwrIdentity } from '../swrCache';
import {
  publishPersonalAgentAuthRequired,
  publishPersonalAgentPresence,
  resetPersonalAgentPresenceForTests,
} from './personalAgentPresence';
import { SidebarOdiNav } from './SidebarOdiNav';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function makeSnapshot(): PersonalAgentStateSnapshot {
  const now = '2026-04-01T10:00:00.000Z';
  return {
    profile: {
      name: 'Odi',
      persona: 'Creative companion',
      activeWorkerChatId: null,
      proactivePushEnabled: true,
      paused: false,
      compactedDigest: null,
      compactedThroughMessageId: null,
      compactedMessageCount: 0,
      compactionCount: 0,
      lastCompactedAt: null,
      updatedAt: now,
    },
    messages: [],
    memories: [],
    memoryDigest: '',
    memoryLimits: {
      userProfileMaxChars: 1200,
      workingMemoryMaxChars: 2400,
      userProfileUsedChars: 0,
      workingMemoryUsedChars: 0,
    },
    sessions: [],
    activities: [],
    schedules: [],
    briefs: [],
    workspaceSummary: {
      activeSessions: 0,
      runningSessions: 0,
      totalArtifacts: 0,
      pendingApprovals: 0,
      activeSchedules: 0,
      unreadProactiveCount: 0,
    },
    contextStatus: {
      totalMessages: 0,
      archivedMessages: 0,
      activeWindowMessages: 0,
      uncompactedMessages: 0,
      compactedThroughMessageId: null,
      compactedMessageCount: 0,
      compactionCount: 0,
      lastCompactedAt: null,
      hasMoreOlderMessages: false,
      estimatedActiveTokens: 0,
      latestCompaction: null,
    },
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetPersonalAgentPresenceForTests();
  setCachedCloudDisklessMode(false);
  setCloudAuthHint('unknown');
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clearPrivateSwrCache();
  resetPersonalAgentPresenceForTests();
  setCachedCloudDisklessMode(false);
  setCloudAuthHint('unknown');
  vi.restoreAllMocks();
});

describe('SidebarOdiNav signed-out indicator (OPEND-8930)', () => {
  it('hides the green ready dot when authRequired is published or in known cloud-guest state, and restores it after sign-in', async () => {
    setCachedCloudDisklessMode(true);
    setCloudAuthHint('guest');

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="zh-CN">
          <SidebarOdiNav
            odiActive={true}
            conversations={[]}
            openSettings={() => {}}
            navigateAndClose={(fn) => fn()}
            scheduleCloseFlyout={() => {}}
          />
        </I18nProvider>,
      );
    });

    const btn = container.querySelector<HTMLButtonElement>('.om-app-sidebar-odi');
    expect(btn).not.toBeNull();
    expect(btn!.getAttribute('data-odi-status')).toBe('signed_out');
    expect(container.querySelector('.om-app-sidebar-odi-dot')).toBeNull();

    // Even outside cloud-diskless guest hint, explicit authRequired from PersonalAgentPanel suppresses the green dot.
    await act(async () => {
      setCachedCloudDisklessMode(false);
      setCloudAuthHint('unknown');
      publishPersonalAgentAuthRequired(true);
    });
    expect(btn!.getAttribute('data-odi-status')).toBe('signed_out');
    expect(container.querySelector('.om-app-sidebar-odi-dot')).toBeNull();

    // Once signed in and snapshot is published, the ready dot returns.
    await act(async () => {
      setCloudAuthHint('authenticated');
      setPrivateSwrIdentity({ userId: 'user-alice', workspaceId: 'ws-alice' });
      const customSnap = makeSnapshot();
      customSnap.profile.name = 'Alice Odi';
      publishPersonalAgentPresence(customSnap, []);
    });
    expect(btn!.getAttribute('data-odi-status')).toBe('ready');
    expect(container.querySelector('.om-app-sidebar-odi-dot')).not.toBeNull();
    expect(btn!.textContent).toContain('Alice Odi');

    // Same-account balance/plan refresh (bare account-changed without sign-out or identity switch) preserves presence.
    await act(async () => {
      dispatchPrivateAccountChanged(false);
    });
    expect(btn!.getAttribute('data-odi-status')).toBe('ready');
    expect(btn!.textContent).toContain('Alice Odi');

    // Explicit sign-out while PersonalAgentPanel is unmounted clears prior user's name and hides the green dot.
    await act(async () => {
      setCachedCloudDisklessMode(true);
      setCloudAuthHint('guest');
      dispatchPrivateAccountChanged(true);
    });
    expect(btn!.getAttribute('data-odi-status')).toBe('signed_out');
    expect(container.querySelector('.om-app-sidebar-odi-dot')).toBeNull();
    expect(btn!.textContent).not.toContain('Alice Odi');

    // In-place sign-in while PersonalAgentPanel is unmounted clears stale authRequired so sidebar recovers.
    await act(async () => {
      setCloudAuthHint('authenticated');
      dispatchPrivateAccountChanged(false);
    });
    expect(btn!.getAttribute('data-odi-status')).toBe('ready');
    expect(container.querySelector('.om-app-sidebar-odi-dot')).not.toBeNull();
  });

  it('reconciles authRequired when sign-in completes while SidebarOdiNav is unmounted', async () => {
    act(() => root.unmount());
    setCachedCloudDisklessMode(false);
    setCloudAuthHint('unknown');
    publishPersonalAgentAuthRequired(true);

    // User signs in before the mobile sidebar drawer mounts.
    setCloudAuthHint('authenticated');
    setPrivateSwrIdentity({ userId: 'user-bob', workspaceId: 'ws-bob' });

    root = createRoot(container);
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="zh-CN">
          <SidebarOdiNav
            odiActive={false}
            conversations={[]}
            openSettings={() => {}}
            navigateAndClose={(fn) => fn()}
            scheduleCloseFlyout={() => {}}
          />
        </I18nProvider>,
      );
    });
    const btn = container.querySelector<HTMLButtonElement>('.om-app-sidebar-odi');
    expect(btn?.getAttribute('data-odi-status')).toBe('ready');
    expect(container.querySelector('.om-app-sidebar-odi-dot')).not.toBeNull();
  });
});
