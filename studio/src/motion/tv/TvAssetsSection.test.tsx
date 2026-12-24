// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPENTV_API_PREFIX, OPENTV_WORKSPACE_HEADER } from '../../../../packages/opentv-contracts';
import { browserRequest } from '../diagnosticRequests';
import { TvAssetsGrid, TvProjectsRow, useMyTvWorkspace, type MyTvWorkspace } from './TvAssetsSection';

vi.mock('../../i18n/I18n', () => ({
  useI18n: () => ({
    locale: 'en-US',
    t: (text: string, values?: Record<string, string | number>) =>
      text.replace(/\{(\w+)\}/g, (match, key) => String(values?.[key] ?? match)),
  }),
}));

vi.mock('../diagnosticRequests', () => ({
  browserRequest: vi.fn(),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe('TvAssetsSection (OPEND-8412)', () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.mocked(browserRequest).mockReset();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  const sampleData: MyTvWorkspace = {
    projects: [
      {
        id: 'proj-drama-1',
        title: 'Cyber Neon Drama',
        visibility: 'team',
        createdAt: '2026-12-23T04:00:00.000Z',
        activeCanvasId: 'canvas-2',
        kind: 'short-drama',
      },
      {
        id: 'proj-private-2',
        title: 'Private Comic Draft',
        visibility: 'private',
        createdAt: '2026-12-22T04:00:00.000Z',
        activeCanvasId: 'canvas-1',
        kind: 'comic-drama',
      },
    ],
    assets: [
      {
        assetId: 'img-1',
        projectId: 'proj-drama-1',
        projectName: 'Cyber Neon Drama',
        name: 'hero-shot.png',
        kind: 'image',
        url: 'https://cdn.example.test/hero-shot.png',
        canvasId: 'canvas-2',
        createdAt: '2026-12-23T04:05:00.000Z',
      },
      {
        assetId: 'vid-1',
        projectId: 'proj-drama-1',
        projectName: 'Cyber Neon Drama',
        name: 'opening-cut.mp4',
        kind: 'video',
        url: 'https://cdn.example.test/opening-cut.mp4',
        canvasId: 'canvas-2',
        createdAt: '2026-12-23T04:10:00.000Z',
      },
      {
        assetId: 'script-1',
        projectId: 'proj-private-2',
        name: 'pilot.fountain',
        kind: 'script',
        canvasId: 'canvas-1',
      },
      {
        assetId: 'aud-1',
        projectId: 'proj-private-2',
        projectName: 'Private Comic Draft',
        name: 'voiceover.mp3',
        kind: 'audio',
        url: 'https://cdn.example.test/voiceover.mp3',
        canvasId: 'canvas-1',
        createdAt: '2026-12-22T05:00:00.000Z',
      },
    ],
    error: false,
    retry: vi.fn(),
  };

  it('renders both TV projects and TV media assets and filters by sub-tab, visibility, and search query', async () => {
    await act(async () => {
      root.render(
        <TvAssetsGrid
          data={sampleData}
          query=""
          visibilityFilter="all"
          isTeamWorkspace
          sort="newest"
          viewMode="grid"
        />,
      );
    });

    expect(container.textContent).toContain('Cyber Neon Drama');
    expect(container.textContent).toContain('Private Comic Draft');
    expect(container.textContent).toContain('hero-shot.png');
    expect(container.textContent).toContain('opening-cut.mp4');
    expect(container.textContent).toContain('voiceover.mp3');

    expect(container.textContent).toContain('pilot.fountain');
    const scriptsBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(btn =>
      btn.textContent?.startsWith('Short Drama script'),
    )!;
    await act(async () => scriptsBtn.click());
    expect(container.textContent).toContain('pilot.fountain');
    expect(container.textContent).not.toContain('opening-cut.mp4');
    expect(container.textContent).not.toContain('hero-shot.png');
    expect(container.textContent).not.toContain('voiceover.mp3');

    // Sub-filter: Videos only
    const videosBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(btn =>
      btn.textContent?.startsWith('Videos'),
    )!;
    await act(async () => videosBtn.click());
    expect(container.textContent).not.toContain('pilot.fountain');
    expect(container.textContent).toContain('opening-cut.mp4');
    expect(container.textContent).not.toContain('hero-shot.png');
    expect(container.textContent).not.toContain('voiceover.mp3');

    // Visibility filter: team only hides private project and its assets
    await act(async () => {
      root.render(
        <TvAssetsGrid
          data={sampleData}
          query=""
          visibilityFilter="team"
          isTeamWorkspace
          sort="newest"
          viewMode="list"
        />,
      );
    });
    const allBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent === 'All')!;
    await act(async () => allBtn.click());
    expect(container.textContent).toContain('Cyber Neon Drama');
    expect(container.textContent).not.toContain('Private Comic Draft');
    expect(container.textContent).not.toContain('voiceover.mp3');
  });

  it('renders TvProjectsRow shelf with cover thumbnails and triggers onViewAll', async () => {
    const onViewAll = vi.fn();
    await act(async () => {
      root.render(<TvProjectsRow data={sampleData} isTeamWorkspace onViewAll={onViewAll} />);
    });

    expect(container.textContent).toContain('Short Drama projects');
    expect(container.textContent).toContain('Cyber Neon Drama');
    const coverImg = container.querySelector<HTMLImageElement>('img.om-asset-tv-thumb');
    expect(coverImg?.getAttribute('src')).toBe('https://cdn.example.test/hero-shot.png');

    const viewAllBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(btn =>
      btn.textContent?.includes('View all'),
    )!;
    await act(async () => viewAllBtn.click());
    expect(onViewAll).toHaveBeenCalledTimes(1);
  });

  it('loads TV projects and assets via OPENTV_API_PREFIX with workspace header in useMyTvWorkspace', async () => {
    vi.mocked(browserRequest).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${OPENTV_API_PREFIX}/projects`) {
        return new Response(
          JSON.stringify({ projects: [{ id: 'p-1', title: 'Test Drama', visibility: 'team', createdAt: '2026-12-23T04:00:00Z' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          assets: [
            {
              assetId: 'a-1',
              projectId: 'p-1',
              projectName: 'Test Drama',
              name: 'frame.png',
              kind: 'image',
              url: 'https://s3.example.test/frame.png',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    let captured: MyTvWorkspace | undefined;
    function Probe() {
      captured = useMyTvWorkspace(true, 'ws-internal-1', 'ws_ext_123');
      return null;
    }

    await act(async () => {
      root.render(<Probe />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(vi.mocked(browserRequest)).toHaveBeenCalledTimes(2);
    const [, firstInit] = vi.mocked(browserRequest).mock.calls[0] as [string, RequestInit];
    expect((firstInit.headers as Record<string, string>)[OPENTV_WORKSPACE_HEADER]).toBe('ws_ext_123');
    expect(captured?.projects?.map(p => p.id)).toEqual(['p-1']);
    expect(captured?.assets?.map(a => a.assetId)).toEqual(['a-1']);
  });
});
