// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesignProject } from '../../../shared/design-project';
import { designClient } from '../design/designClient';
import { clearPrivateSwrCache, setPrivateSwrIdentity } from './swrCache';
import {
  DesignProjectsGrid,
  useMyDesignProjects,
  useMyMotionProjects,
  useTrashedDesignProjects,
  type AssetVisibilityFilter,
  type MyDesignProjects,
} from './StudioProjectsSection';
import { useMyGames, type MyGames } from './game/GameAssetsSection';
import { gameApi } from './game/gameCatalogRuntime';

vi.mock('../i18n/I18n', () => ({
  useI18n: () => ({
    locale: 'en',
    t: (text: string, values?: Record<string, string | number>) =>
      text.replace(/\{(\w+)\}/g, (match, key) => String(values?.[key] ?? match)),
  }),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function makeDesignProject(id: string, title: string, visibility?: 'private' | 'team'): DesignProject {
  return {
    id,
    title,
    scenario: 'prototype',
    entry: 'index.html',
    designSystemId: null,
    templateId: null,
    source: 'blank',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_001_000,
    trashedAt: null,
    ...(visibility ? { visibility } : {}),
    revision: 'rev-1',
    versionId: 'ver-1',
    versionLabel: 'V1',
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('StudioProjectsSection visibility filtering & workspace-switch cache clearing', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    clearPrivateSwrCache();
    vi.restoreAllMocks();
  });

  it('filters team-shared vs private Design projects accurately and shows Team badge in team workspaces', async () => {
    const teamProject = makeDesignProject('p-team', 'Team Landing Page', 'team');
    const privateProject = makeDesignProject('p-priv', 'Private Exploration', 'private');
    const data: MyDesignProjects = {
      projects: [teamProject, privateProject],
      error: false,
      retry: () => {},
    };

    const renderFilter = async (visibilityFilter: AssetVisibilityFilter) => {
      await act(async () => {
        root.render(
          <DesignProjectsGrid
            data={data}
            query=""
            scenarioFilter={null}
            visibilityFilter={visibilityFilter}
            isTeamWorkspace
            sort="newest"
            viewMode="list"
          />,
        );
      });
    };

    await renderFilter('all');
    expect(container.textContent).toContain('Team Landing Page');
    expect(container.textContent).toContain('Private Exploration');
    expect(container.textContent).toContain('Team');
    expect(container.textContent).toContain('Private');

    await renderFilter('team');
    expect(container.textContent).toContain('Team Landing Page');
    expect(container.textContent).not.toContain('Private Exploration');

    await renderFilter('private');
    expect(container.textContent).toContain('Private Exploration');
    expect(container.textContent).not.toContain('Team Landing Page');
  });

  it('clears cached Design projects synchronously on workspace switch and ignores late responses from the previous workspace', async () => {
    const teamReq = deferred<{ projects: DesignProject[] }>();
    const personalReq = deferred<{ projects: DesignProject[] }>();
    const listSpy = vi.spyOn(designClient, 'listProjects')
      .mockReturnValueOnce(teamReq.promise)
      .mockReturnValueOnce(personalReq.promise);

    const snapshots: Array<string[] | null> = [];
    function Harness({ active, workspaceKey }: { active: boolean; workspaceKey: string }) {
      const res = useMyDesignProjects(active, workspaceKey);
      snapshots.push(res.projects ? res.projects.map(p => p.id) : null);
      return <div data-testid="ids">{res.projects ? res.projects.map(p => p.id).join(',') : 'loading'}</div>;
    }

    await act(async () => {
      root.render(<Harness active workspaceKey="ws-team" />);
    });
    expect(container.textContent).toBe('loading');

    await act(async () => {
      teamReq.resolve({ projects: [makeDesignProject('team-1', 'Team Project', 'team')] });
      await teamReq.promise;
    });
    expect(container.textContent).toBe('team-1');

    // Switch workspace while active: old team cards must disappear immediately on the very first render frame.
    snapshots.length = 0;
    await act(async () => {
      root.render(<Harness active workspaceKey="ws-personal" />);
    });
    expect(snapshots[0]).toBeNull();
    expect(container.textContent).toBe('loading');
    expect(listSpy).toHaveBeenCalledTimes(2);

    await act(async () => {
      personalReq.resolve({ projects: [makeDesignProject('personal-1', 'Personal Project', 'private')] });
      await personalReq.promise;
    });
    expect(container.textContent).toBe('personal-1');
  });

  it('clears cached Motion and trashed Design projects when hidden across a workspace switch or private cache invalidation', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({
          projects: [{ id: 'm-team', title: 'Team Film', createdAt: 1, openedAt: 2 }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({
          projects: [{ id: 'm-personal', title: 'Personal Film', createdAt: 1, openedAt: 3 }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
      );

    const listTrashedSpy = vi.spyOn(designClient, 'listProjects')
      .mockResolvedValueOnce({ projects: [makeDesignProject('trash-team', 'Trashed Team', 'team')] })
      .mockResolvedValueOnce({ projects: [] });

    const motionSnapshots: Array<string[] | null> = [];
    function Harness({ active, workspaceKey }: { active: boolean; workspaceKey: string }) {
      const motion = useMyMotionProjects(active, workspaceKey);
      const trashed = useTrashedDesignProjects(active, workspaceKey);
      motionSnapshots.push(motion.projects ? motion.projects.map(p => p.id) : null);
      return (
        <div>
          <span data-testid="motion">{motion.projects ? motion.projects.map(p => p.id).join(',') : 'loading'}</span>
          <span data-testid="trashed">{trashed.projects.map(p => p.id).join(',')}</span>
        </div>
      );
    }

    await act(async () => {
      root.render(<Harness active workspaceKey="ws-team" />);
    });
    expect(container.querySelector('[data-testid="motion"]')?.textContent).toBe('m-team');
    expect(container.querySelector('[data-testid="trashed"]')?.textContent).toBe('trash-team');

    // Hide page, switch workspace via invalidation + new workspaceKey, then re-show page: must never flash m-team.
    await act(async () => {
      root.render(<Harness active={false} workspaceKey="ws-team" />);
    });
    motionSnapshots.length = 0;
    await act(async () => {
      clearPrivateSwrCache();
      root.render(<Harness active workspaceKey="ws-personal" />);
    });
    expect(motionSnapshots[0]).toBeNull();
    expect(container.querySelector('[data-testid="motion"]')?.textContent).toBe('m-personal');
    expect(container.querySelector('[data-testid="trashed"]')?.textContent).toBe('');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(listTrashedSpy).toHaveBeenCalledTimes(2);
  });

  it('clears cached games synchronously when workspaceKey changes in useMyGames', async () => {
    const teamGames = deferred<{ games: Array<{ id: string; title: string; source: 'mine'; updatedAt: string; status: 'ready' }> }>();
    const personalGames = deferred<{ games: Array<{ id: string; title: string; source: 'mine'; updatedAt: string; status: 'ready' }> }>();
    vi.spyOn(gameApi, 'catalog')
      .mockReturnValueOnce(teamGames.promise as ReturnType<typeof gameApi.catalog>)
      .mockReturnValueOnce(personalGames.promise as ReturnType<typeof gameApi.catalog>);

    const seen: Array<MyGames['games']> = [];
    function Harness({ workspaceKey }: { workspaceKey: string }) {
      const res = useMyGames(true, workspaceKey);
      seen.push(res.games);
      return <div>{res.games ? res.games.map(g => g.id).join(',') : 'loading'}</div>;
    }

    await act(async () => {
      root.render(<Harness workspaceKey="ws-team" />);
    });
    await act(async () => {
      teamGames.resolve({ games: [{ id: 'g-team', title: 'Team Game', source: 'mine', updatedAt: '2026-12-22T10:00:00Z', status: 'ready' }] });
      await teamGames.promise;
    });
    expect(container.textContent).toBe('g-team');

    seen.length = 0;
    await act(async () => {
      root.render(<Harness workspaceKey="ws-personal" />);
    });
    expect(seen[0]).toBeNull();
    expect(container.textContent).toBe('loading');

    await act(async () => {
      personalGames.resolve({ games: [] });
      await personalGames.promise;
    });
    expect(container.textContent).toBe('');
  });

  it('does not loop on 401 responses that clear the private SWR scope', async () => {
    setPrivateSwrIdentity('user-1:ws-team');
    const motionFetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const trashListSpy = vi.spyOn(designClient, 'listProjects').mockImplementation(async () => {
      clearPrivateSwrCache();
      throw Object.assign(new Error('Unauthorized'), { status: 401 });
    });

    function Harness() {
      const motion = useMyMotionProjects(true, 'ws-team');
      const trashed = useTrashedDesignProjects(true, 'ws-team');
      return (
        <div>
          <span data-testid="motion">{motion.projects ? motion.projects.length : 'loading'}</span>
          <span data-testid="trashed">{trashed.projects.length}</span>
        </div>
      );
    }

    await act(async () => {
      root.render(<Harness />);
    });
    // Flush extra microtasks to prove neither hook re-arms after clearPrivateSwrCache() clears identity.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(motionFetchSpy).toHaveBeenCalledTimes(1);
    expect(trashListSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="motion"]')?.textContent).toBe('0');
    expect(container.querySelector('[data-testid="trashed"]')?.textContent).toBe('0');
  });

  it('adopts initial workspaceKey hydration from empty without clearing or refetching across Design, Motion, Trash, and Games', async () => {
    const designListSpy = vi.spyOn(designClient, 'listProjects').mockImplementation(async opts => (
      opts?.trashed
        ? { projects: [makeDesignProject('trash-1', 'Trashed Team', 'team')] }
        : { projects: [makeDesignProject('d-1', 'Design Team', 'team')] }
    ));
    const motionFetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({
        projects: [{ id: 'm-1', title: 'Motion Team', createdAt: 1, openedAt: 2 }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
    const gameCatalogSpy = vi.spyOn(gameApi, 'catalog').mockResolvedValue({
      games: [{ id: 'g-1', title: 'Game Team', source: 'mine', updatedAt: '2026-12-22T10:00:00Z', status: 'ready' }],
    } as Awaited<ReturnType<typeof gameApi.catalog>>);

    const designSeen: Array<string[] | null> = [];
    const motionSeen: Array<string[] | null> = [];
    const gameSeen: Array<string[] | null> = [];

    function Harness({ workspaceKey }: { workspaceKey: string }) {
      const design = useMyDesignProjects(true, workspaceKey);
      const motion = useMyMotionProjects(true, workspaceKey);
      const trashed = useTrashedDesignProjects(true, workspaceKey);
      const games = useMyGames(true, workspaceKey);
      designSeen.push(design.projects ? design.projects.map(p => p.id) : null);
      motionSeen.push(motion.projects ? motion.projects.map(p => p.id) : null);
      gameSeen.push(games.games ? games.games.map(g => g.id) : null);
      return (
        <div>
          <span data-testid="design">{design.projects ? design.projects.map(p => p.id).join(',') : 'loading'}</span>
          <span data-testid="motion">{motion.projects ? motion.projects.map(p => p.id).join(',') : 'loading'}</span>
          <span data-testid="trashed">{trashed.projects.map(p => p.id).join(',')}</span>
          <span data-testid="games">{games.games ? games.games.map(g => g.id).join(',') : 'loading'}</span>
        </div>
      );
    }

    await act(async () => {
      root.render(<Harness workspaceKey="" />);
    });
    expect(container.querySelector('[data-testid="design"]')?.textContent).toBe('d-1');
    expect(container.querySelector('[data-testid="motion"]')?.textContent).toBe('m-1');
    expect(container.querySelector('[data-testid="trashed"]')?.textContent).toBe('trash-1');
    expect(container.querySelector('[data-testid="games"]')?.textContent).toBe('g-1');
    expect(designListSpy).toHaveBeenCalledTimes(2);
    expect(motionFetchSpy).toHaveBeenCalledTimes(1);
    expect(gameCatalogSpy).toHaveBeenCalledTimes(1);

    // Cold account hydration: '' -> 'ws-team' must NOT clear lists or trigger duplicate refetches.
    designSeen.length = 0;
    motionSeen.length = 0;
    gameSeen.length = 0;
    await act(async () => {
      root.render(<Harness workspaceKey="ws-team" />);
    });
    expect(designSeen).not.toContain(null);
    expect(motionSeen).not.toContain(null);
    expect(gameSeen).not.toContain(null);
    expect(designListSpy).toHaveBeenCalledTimes(2);
    expect(motionFetchSpy).toHaveBeenCalledTimes(1);
    expect(gameCatalogSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="design"]')?.textContent).toBe('d-1');

    // Subsequent real workspace switch ('ws-team' -> 'ws-personal') MUST clear synchronously and refetch.
    designSeen.length = 0;
    await act(async () => {
      root.render(<Harness workspaceKey="ws-personal" />);
    });
    expect(designSeen[0]).toBeNull();
    expect(designListSpy).toHaveBeenCalledTimes(4);
    expect(motionFetchSpy).toHaveBeenCalledTimes(2);
    expect(gameCatalogSpy).toHaveBeenCalledTimes(2);
  });
});
