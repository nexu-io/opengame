// @vitest-environment happy-dom
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';
import { CloudWorkspace } from '../../../packages/opendesign-studio/src/components/cloud/CloudWorkspace';
import { formatTrashTimestamp } from '../../../packages/opendesign-studio/src/components/cloud/trash-copy';
import {
  createDesignCloudClient,
  type DesignProjectSummary,
  type DesignTrashedProject,
} from '../../../packages/opendesign-studio/src/providers/design-cloud-client';
import { OpenDesignRouterProvider } from '../../../packages/opendesign-studio/src/router';
import { installWorkbenchHost } from '../../../packages/opendesign-studio/src/platform/hosted-runtime';
import type { WorkspaceCollabContext } from '../../../packages/opendesign-studio/src/shims/contracts';

const MICROSECOND_STAMP = '2026-12-19 08:15:30.654321+00';

function makeContext(overrides: Partial<WorkspaceCollabContext> = {}): WorkspaceCollabContext {
  return {
    workspaceId: 'ws-1',
    workspaceName: 'Studio Team',
    workspaceType: 'team',
    workspaceMemberId: 'mem-1',
    role: 'owner',
    memberStatus: 'active',
    lifecycleState: 'active',
    effectiveWriteAccess: 'writable',
    permissions: { canShareProjects: true, canWriteSyncedFiles: true },
    ...overrides,
  };
}

function makeProject(id: string, title: string): DesignProjectSummary {
  return {
    projectId: id,
    workspaceId: 'ws-1',
    ownerMemberId: 'mem-1',
    visibility: 'private',
    projectMode: 'editable',
    isOwner: true,
    title,
    description: '',
    templateId: 'blank',
    entryPath: 'index.html',
    headRevision: '1',
    currentVersionId: 'ver-1',
    createdAt: '2026-12-18T00:00:00Z',
    updatedAt: '2026-12-18T01:00:00Z',
    capabilities: {
      canWrite: true,
      canComment: true,
      canFork: true,
      canRestoreVersion: true,
      canExport: true,
      canPublish: true,
      canStopShare: true,
      canManageProject: true,
    },
  };
}

function makeTrashed(id: string, title: string, overrides: Partial<DesignTrashedProject> = {}): DesignTrashedProject {
  return {
    projectId: id,
    workspaceId: 'ws-1',
    title,
    deletedAt: MICROSECOND_STAMP,
    canManageProject: true,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  installWorkbenchHost(undefined);
  window.history.replaceState({}, '', '/projects');
});

afterEach(() => {
  vi.restoreAllMocks();
  installWorkbenchHost(undefined);
  document.body.innerHTML = '';
  window.history.replaceState({}, '', '/');
});

describe('formatTrashTimestamp', () => {
  it('formats PostgreSQL whole-hour and compact timezone offsets instead of returning raw microseconds', () => {
    for (const stamp of [
      '2026-12-19 08:15:30.654321+00',
      '2026-12-19 08:15:30.654321+08',
      '2026-12-19 08:15:30.654321-0530',
    ]) {
      const formatted = formatTrashTimestamp(stamp, 'en');
      expect(formatted).not.toBe(stamp);
      expect(formatted).not.toContain('654321');
      expect(formatted).toContain('2026');
    }
  });

  it('falls back to the raw string when the timestamp is genuinely unparseable', () => {
    expect(formatTrashTimestamp('not-a-timestamp', 'en')).toBe('not-a-timestamp');
  });
});

describe('design-cloud-client trash endpoints', () => {
  it('lists trashed projects and forwards microsecond deletedAt verbatim to restore and delete', async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });
      if (url.startsWith('/api/design/trash')) {
        return jsonResponse({ projects: [makeTrashed('proj-9', 'Deleted Deck')] });
      }
      if (url.endsWith('/restore')) {
        return jsonResponse({ projectId: 'proj-9', workspaceId: 'ws-1', action: 'restore', deletedAt: null });
      }
      if (url.endsWith('/delete')) {
        return jsonResponse({ projectId: 'proj-9', workspaceId: 'ws-1', action: 'delete', deletedAt: null });
      }
      return jsonResponse({}, 404);
    });

    const client = createDesignCloudClient('ws-1', undefined, 'mem-1');
    const trashed = await client.listTrashedProjects();
    expect(trashed).toHaveLength(1);
    expect(trashed[0]!.deletedAt).toBe(MICROSECOND_STAMP);

    const restored = await client.restoreProject('proj-9', MICROSECOND_STAMP);
    expect(restored.action).toBe('restore');

    const deleted = await client.deleteTrashedProject('proj-9', MICROSECOND_STAMP);
    expect(deleted.action).toBe('delete');

    expect(calls[0]).toEqual({
      url: '/api/design/trash?workspaceId=ws-1&workspaceMemberId=mem-1',
      method: 'GET',
      body: undefined,
    });
    expect(calls[1]).toEqual({
      url: '/api/design/projects/proj-9/restore',
      method: 'POST',
      body: { workspaceId: 'ws-1', deletedAt: MICROSECOND_STAMP },
    });
    expect(calls[2]).toEqual({
      url: '/api/design/projects/proj-9/delete',
      method: 'POST',
      body: { workspaceId: 'ws-1', deletedAt: MICROSECOND_STAMP },
    });
  });
});

describe('CloudWorkspace Trash UI (OPEND-7909)', () => {
  function setupFetch(state: {
    projects: DesignProjectSummary[];
    trashed: DesignTrashedProject[];
    restoreStatus?: number;
    deleteStatus?: number;
  }) {
    const requests: Array<{ url: string; method: string; body: unknown }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      requests.push({ url, method, body });

      if (url === '/api/design/templates') return jsonResponse([]);
      if (url === '/api/design/design-systems') return jsonResponse([]);
      if (url.startsWith('/api/design/workspaces/') && url.endsWith('/projects')) {
        return jsonResponse(state.projects);
      }
      if (url.startsWith('/api/design/trash')) {
        return jsonResponse({ projects: state.trashed });
      }
      if (url.endsWith('/restore')) {
        if (state.restoreStatus && state.restoreStatus !== 200) {
          return jsonResponse({ error: { code: 'CONFLICT', message: 'Trash entry changed' } }, state.restoreStatus);
        }
        const projectId = url.split('/')[4]!;
        const found = state.trashed.find(item => item.projectId === projectId);
        state.trashed = state.trashed.filter(item => item.projectId !== projectId);
        if (found) state.projects = [...state.projects, makeProject(found.projectId, found.title)];
        return jsonResponse({ projectId, workspaceId: 'ws-1', action: 'restore', deletedAt: null });
      }
      if (url.endsWith('/delete')) {
        if (state.deleteStatus && state.deleteStatus !== 200) {
          return jsonResponse({ error: { code: 'CONFLICT', message: 'Trash entry changed' } }, state.deleteStatus);
        }
        const projectId = url.split('/')[4]!;
        state.trashed = state.trashed.filter(item => item.projectId !== projectId);
        return jsonResponse({ projectId, workspaceId: 'ws-1', action: 'delete', deletedAt: null });
      }
      return jsonResponse({}, 404);
    });
    return requests;
  }

  function renderWorkspace(options: {
    context?: WorkspaceCollabContext;
    workspaceMemberId?: string;
    locale?: string;
  } = {}) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const context = options.context ?? makeContext();
    const memberId = 'workspaceMemberId' in options ? options.workspaceMemberId : 'mem-1';
    act(() => {
      root.render(
        <I18nProvider initialLocale={options.locale ?? 'en'}>
          <OpenDesignRouterProvider route={{ kind: 'home', view: 'projects' }} onNavigate={vi.fn()}>
            <CloudWorkspace
              context={context}
              workspaceMemberId={memberId}
              pilotEnabled={false}
              select={vi.fn(async () => {})}
              logout={vi.fn(async () => {})}
              refreshSession={vi.fn(async () => {})}
            />
          </OpenDesignRouterProvider>
        </I18nProvider>,
      );
    });
    return { container, unmount: () => act(() => root.unmount()) };
  }

  it('opens directly on Trash tab via ?tab=trash, restores a project, and refreshes both lists', async () => {
    window.history.replaceState({}, '', '/projects?tab=trash');
    const state = {
      projects: [makeProject('p-live', 'Active Landing')],
      trashed: [makeTrashed('p-old', 'Archived Poster')],
    };
    const requests = setupFetch(state);
    const { container, unmount } = renderWorkspace();

    try {
      await flushMicrotasks();

      const trashTab = container.querySelector<HTMLButtonElement>('[data-testid="cloud-tab-trash"]');
      expect(trashTab).not.toBeNull();
      expect(trashTab!.getAttribute('aria-pressed')).toBe('true');
      expect(trashTab!.textContent).toContain('1');

      const card = container.querySelector('[data-testid="cloud-trash-card-p-old"]');
      expect(card?.textContent).toContain('Archived Poster');

      const restoreBtn = container.querySelector<HTMLButtonElement>('[data-testid="cloud-trash-restore-p-old"]')!;
      await act(async () => {
        restoreBtn.click();
      });
      await flushMicrotasks();

      const restoreCall = requests.find(req => req.url.endsWith('/p-old/restore'));
      expect(restoreCall?.body).toEqual({ workspaceId: 'ws-1', deletedAt: MICROSECOND_STAMP });
      expect(container.querySelector('[data-testid="cloud-trash-empty"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="cloud-tab-projects"]')?.textContent).toContain('2');
    } finally {
      unmount();
    }
  });

  it('requires alertdialog confirmation before permanently deleting a trashed project', async () => {
    window.history.replaceState({}, '', '/projects?tab=trash');
    const state = {
      projects: [],
      trashed: [makeTrashed('p-gone', 'Old Prototype')],
    };
    const requests = setupFetch(state);
    const { container, unmount } = renderWorkspace();

    try {
      await flushMicrotasks();

      const deleteBtn = container.querySelector<HTMLButtonElement>('[data-testid="cloud-trash-delete-p-gone"]')!;
      await act(async () => {
        deleteBtn.click();
      });

      const dialog = document.body.querySelector<HTMLElement>('[role="alertdialog"]');
      expect(dialog).not.toBeNull();
      expect(dialog!.textContent).toContain('Old Prototype');
      expect(requests.some(req => req.url.endsWith('/delete'))).toBe(false);

      const confirmBtn = dialog!.querySelector<HTMLButtonElement>('[data-testid="cloud-trash-confirm-delete"]')!;
      await act(async () => {
        confirmBtn.click();
      });
      await flushMicrotasks();

      const deleteCall = requests.find(req => req.url.endsWith('/p-gone/delete'));
      expect(deleteCall?.body).toEqual({ workspaceId: 'ws-1', deletedAt: MICROSECOND_STAMP });
      expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
      expect(container.querySelector('[data-testid="cloud-trash-empty"]')).not.toBeNull();
    } finally {
      unmount();
    }
  });

  it('disables Trash actions when workspace is read-only or item cannot be managed', async () => {
    window.history.replaceState({}, '', '/projects?tab=trash');
    setupFetch({
      projects: [],
      trashed: [
        makeTrashed('p-1', 'Frozen Design', { canManageProject: true }),
        makeTrashed('p-2', 'Locked Design', { canManageProject: false }),
      ],
    });

    const frozen = renderWorkspace({
      context: makeContext({
        effectiveWriteAccess: 'read_only',
        lifecycleState: 'frozen',
        permissions: { canShareProjects: false, canWriteSyncedFiles: false },
      }),
    });

    try {
      await flushMicrotasks();
      expect(frozen.container.querySelector<HTMLButtonElement>('[data-testid="cloud-trash-restore-p-1"]')?.disabled).toBe(true);
      expect(frozen.container.querySelector<HTMLButtonElement>('[data-testid="cloud-trash-delete-p-1"]')?.disabled).toBe(true);
      expect(frozen.container.querySelector<HTMLButtonElement>('[data-testid="cloud-trash-restore-p-2"]')?.disabled).toBe(true);
      expect(frozen.container.querySelector<HTMLButtonElement>('[data-testid="cloud-trash-delete-p-2"]')?.disabled).toBe(true);
    } finally {
      frozen.unmount();
    }

    const active = renderWorkspace();
    try {
      await flushMicrotasks();
      expect(active.container.querySelector<HTMLButtonElement>('[data-testid="cloud-trash-restore-p-1"]')?.disabled).toBe(false);
      expect(active.container.querySelector<HTMLButtonElement>('[data-testid="cloud-trash-delete-p-1"]')?.disabled).toBe(false);
      expect(active.container.querySelector<HTMLButtonElement>('[data-testid="cloud-trash-restore-p-2"]')?.disabled).toBe(true);
      expect(active.container.querySelector<HTMLButtonElement>('[data-testid="cloud-trash-delete-p-2"]')?.disabled).toBe(true);
    } finally {
      active.unmount();
    }
  });

  it('auto-refreshes trash list and shows conflict notice on 409 CONFLICT', async () => {
    window.history.replaceState({}, '', '/projects?tab=trash');
    const state = {
      projects: [],
      trashed: [makeTrashed('p-race', 'Concurrent Item')],
      restoreStatus: 409,
    };
    const requests = setupFetch(state);
    const { container, unmount } = renderWorkspace();

    try {
      await flushMicrotasks();
      const initialTrashLoads = requests.filter(req => req.url.startsWith('/api/design/trash')).length;

      const restoreBtn = container.querySelector<HTMLButtonElement>('[data-testid="cloud-trash-restore-p-race"]')!;
      await act(async () => {
        restoreBtn.click();
      });
      await flushMicrotasks();

      const afterTrashLoads = requests.filter(req => req.url.startsWith('/api/design/trash')).length;
      expect(afterTrashLoads).toBeGreaterThan(initialTrashLoads);
      expect(container.querySelector('[data-testid="cloud-trash-notice"]')?.textContent).toContain('refreshed');
    } finally {
      unmount();
    }
  });

  it('hides the Trash tab for guest / non-OIDC sessions', async () => {
    setupFetch({ projects: [], trashed: [] });
    const { container, unmount } = renderWorkspace({
      context: makeContext({ workspaceId: 'guest', workspaceMemberId: '' }),
      workspaceMemberId: undefined,
    });

    try {
      await flushMicrotasks();
      expect(container.querySelector('[data-testid="cloud-tab-trash"]')).toBeNull();
    } finally {
      unmount();
    }
  });

  it('preserves ?tab=trash under React StrictMode with activeScenario and deduplicates rapid double-clicks', async () => {
    window.history.replaceState({}, '', '/projects?tab=trash');
    let resolveRestore: (() => void) | null = null;
    const restoreRequests: unknown[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/design/templates') return jsonResponse([]);
      if (url === '/api/design/design-systems') return jsonResponse([]);
      if (url.startsWith('/api/design/workspaces/') && url.endsWith('/projects')) return jsonResponse([]);
      if (url.startsWith('/api/design/trash')) return jsonResponse({ projects: [makeTrashed('p-strict', 'Strict Item')] });
      if (url.endsWith('/restore')) {
        restoreRequests.push(typeof init?.body === 'string' ? JSON.parse(init.body) : null);
        await new Promise<void>(resolve => { resolveRestore = resolve; });
        return jsonResponse({ projectId: 'p-strict', workspaceId: 'ws-1', action: 'restore', deletedAt: null });
      }
      return jsonResponse({}, 404);
    });

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        <StrictMode>
          <I18nProvider initialLocale="en">
            <OpenDesignRouterProvider route={{ kind: 'home', view: 'projects' }} onNavigate={vi.fn()}>
              <CloudWorkspace
                context={makeContext()}
                workspaceMemberId="mem-1"
                pilotEnabled={false}
                activeScenario="prototype"
                select={vi.fn(async () => {})}
                logout={vi.fn(async () => {})}
                refreshSession={vi.fn(async () => {})}
              />
            </OpenDesignRouterProvider>
          </I18nProvider>
        </StrictMode>,
      );
    });

    try {
      await flushMicrotasks();
      const trashTab = container.querySelector<HTMLButtonElement>('[data-testid="cloud-tab-trash"]');
      expect(trashTab?.getAttribute('aria-pressed')).toBe('true');

      const restoreBtn = container.querySelector<HTMLButtonElement>('[data-testid="cloud-trash-restore-p-strict"]')!;
      await act(async () => {
        restoreBtn.click();
        restoreBtn.click();
      });
      expect(restoreRequests).toHaveLength(1);
      resolveRestore?.();
      await flushMicrotasks();
    } finally {
      act(() => root.unmount());
    }
  });
});
