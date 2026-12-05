// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameCard } from '../../../../shared/game-contract';
import { defaultGamePersona } from '../../../../shared/game-persona-contract';
import { I18nProvider } from '../../i18n/I18n';
import { PIXEL_SPRITES } from '../../../../shared/game-pixel-sprites';
import { GamePixelAvatar, pixelSpriteRects, pixelSpriteViewBox } from './gamePixelAvatars';
import { GameShareDialog, type GameShareDialogTarget } from './GameShareDialog';

const { mockGetStatus, mockPublish, mockUnpublish, mockAccountSummary } = vi.hoisted(() => ({
  mockGetStatus: vi.fn(),
  mockPublish: vi.fn(),
  mockUnpublish: vi.fn(),
  mockAccountSummary: vi.fn(),
}));

vi.mock('../../components/webPublishClient', () => ({
  webPublishClient: {
    getStatus: mockGetStatus,
    publish: mockPublish,
    unpublish: mockUnpublish,
  },
  webPublishErrorKind: () => 'other',
}));

vi.mock('../AccountSettings', () => ({
  useAccountSummary: () => ({
    account: mockAccountSummary(),
    refresh: vi.fn(async () => mockAccountSummary()),
    setAccount: vi.fn(),
  }),
}));

const templateGame: GameCard = {
  id: 'stickman-sniper-pro',
  title: 'Stickman Sniper Pro',
  description: 'Peer through a steady sniper scope across rooftop and city missions.',
  genre: 'shooter',
  style: 'minimal',
  setting: 'modern',
  multiplayer: false,
  maxPlayers: 1,
  status: 'published',
  cover: '/cover.webp',
  playUrl: '/play',
  plays: 2,
  likes: 0,
  dislikes: 0,
  reaction: 0,
  favorite: false,
  source: 'template',
  remixOf: null,
  controls: 'Mouse',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};

const sampleTarget: GameShareDialogTarget = {
  kind: 'game',
  game: templateGame,
  title: 'Stickman Sniper Pro',
  genreLabel: 'Shooter',
  creatorHandle: '@星野Hoshino',
  creatorAvatarId: 'astronaut',
  creatorBackdrop: 'mint',
  publicUrl: null,
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let clipboardWrites: string[];

beforeEach(() => {
  clipboardWrites = [];
  mockGetStatus.mockReset();
  mockPublish.mockReset();
  mockAccountSummary.mockReset().mockReturnValue({ state: 'signed-in', user: { email: 'test@example.com' } });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: vi.fn(async (text: string) => {
        clipboardWrites.push(text);
      }),
    },
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
  document.body.innerHTML = '';
});

describe('GamePixelAvatar optical centering & GameShareDialog workflow', () => {
  it('computes optically centered square SVG viewBox bounds for padded sprites', () => {
    for (const id of ['astronaut', 'mimic', 'slime', 'cyber-ninja'] as const) {
      const parts = pixelSpriteViewBox(id).split(' ').map(Number);
      expect(parts).toHaveLength(4);
      const [vx, vy, vw, vh] = parts;
      expect(vw).toBeCloseTo(vh, 3);
      expect(vx).toBeLessThanOrEqual(2);
      expect(vy).toBeLessThanOrEqual(2);
    }

    act(() => {
      root.render(<GamePixelAvatar avatarId="astronaut" backdrop="mint" size={36} />);
    });
    const svg = container.querySelector('svg');
    expect(svg?.getAttribute('viewBox')).toBe(pixelSpriteViewBox('astronaut'));
    expect(svg?.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet');
  });

  it('requires Deploy first before unlocking Copy link and 10 full-color social buttons', async () => {
    const liveUrl = 'https://open-design.app/artifact/proj-1/slug-1?kind=game&product=opengame';
    mockGetStatus.mockResolvedValue({
      targetKind: 'game',
      targetId: 'stickman-sniper-pro',
      projectId: 'stickman-sniper-pro',
      accountSignedIn: true,
      accountState: 'signed-in',
      publications: [],
      deployments: [],
      active: null,
    });
    mockPublish.mockResolvedValue({
      publication: {
        schemaVersion: 1,
        targetKind: 'game',
        targetId: 'stickman-sniper-pro',
        cloudProjectId: 'proj-1',
        projectId: 'stickman-sniper-pro',
        filePath: 'index.html',
        entryPath: 'index.html',
        name: 'Stickman Sniper Pro',
        workspaceId: 'ws-1',
        ownerMemberId: 'm-1',
        resourceId: 'res-1',
        sourceFileId: 'sf-1',
        sourceKey: 'sk-1',
        slug: 'slug-1',
        version: 1,
        versionId: 'v1',
        status: 'published',
        url: liveUrl,
        publishedAt: Date.now(),
        updatedAt: Date.now(),
        fileCount: 10,
        totalBytes: 1024,
        sourceRevision: 'rev1',
      },
      url: liveUrl,
      updated: true,
    });

    const onPublished = vi.fn();

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GameShareDialog open target={sampleTarget} onClose={vi.fn()} onPublished={onPublished} />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    expect(document.body.querySelector('[data-testid="game-share-deploy-step"]')).toBeTruthy();
    expect(document.body.querySelector('[data-testid="game-share-link-row"]')).toBeNull();
    expect(document.body.textContent).not.toContain('127.0.0.1');

    const lockedGrid = document.body.querySelector('.om-social-share-grid[data-locked="true"]');
    expect(lockedGrid).toBeTruthy();
    expect(lockedGrid!.querySelectorAll('button:disabled')).toHaveLength(10);

    const deployBtn = Array.from(document.body.querySelectorAll('button')).find(btn => btn.textContent?.includes('Deploy & get link'));
    expect(deployBtn).toBeTruthy();

    await act(async () => {
      deployBtn!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockPublish).toHaveBeenCalledWith('game', 'stickman-sniper-pro', {
      deployMode: 'publish',
      name: 'Stickman Sniper Pro',
      embedUrl: undefined,
    });
    expect(onPublished).toHaveBeenCalledWith(templateGame, liveUrl);
    expect(clipboardWrites[0]).toBe(liveUrl);

    const linkRow = document.body.querySelector('[data-testid="game-share-link-row"]');
    expect(linkRow?.textContent).toContain(liveUrl);

    const copyLinkBtn = Array.from(linkRow!.querySelectorAll('button')).find(btn => btn.textContent?.includes('Copy') || btn.textContent?.includes('Copied'));
    await act(async () => {
      copyLinkBtn!.click();
      await Promise.resolve();
    });
    expect(clipboardWrites[clipboardWrites.length - 1]).toBe(liveUrl);

    const messageBox = document.body.querySelector('[data-testid="game-share-message-box"]');
    const copyMsgBtn = Array.from(messageBox!.querySelectorAll('button')).find(btn => btn.textContent?.includes('Copy message'));
    await act(async () => {
      copyMsgBtn!.click();
      await Promise.resolve();
    });
    const lastCopiedMsg = clipboardWrites[clipboardWrites.length - 1];
    expect(lastCopiedMsg).toContain('Stickman Sniper Pro');
    expect(lastCopiedMsg.endsWith(`\n${liveUrl}`)).toBe(true);
    expect(document.body.querySelector('.om-social-share-grid[data-locked="true"]')).toBeNull();
    expect(document.body.querySelectorAll('.om-social-share-button svg rect')).toHaveLength(11);
  });

  it('opens directly in Step 2 for an already deployed game and prompts Sign in & deploy when signed out', async () => {
    const deployedUrl = 'https://open-design.app/artifact/dino-proj/dino-slug?kind=game&product=opengame';
    mockGetStatus.mockResolvedValueOnce({
      targetKind: 'game',
      targetId: 'stickman-sniper-pro',
      projectId: 'stickman-sniper-pro',
      accountSignedIn: true,
      accountState: 'signed-in',
      freshness: 'fresh',
      publications: [],
      deployments: [],
      active: {
        status: 'published',
        url: deployedUrl,
      },
    });

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GameShareDialog open target={sampleTarget} onClose={vi.fn()} />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    expect(document.body.querySelector('[data-testid="game-share-link-row"]')?.textContent).toContain(deployedUrl);
    expect(document.body.querySelector('[data-testid="game-share-deploy-step"]')).toBeNull();

    // Signed-out game without active cloud publication
    mockAccountSummary.mockReturnValue({ state: 'signed-out' });
    mockGetStatus.mockResolvedValueOnce({
      targetKind: 'game',
      targetId: 'stickman-sniper-pro',
      projectId: 'stickman-sniper-pro',
      accountSignedIn: false,
      accountState: 'signed-out',
      publications: [],
      deployments: [],
      active: null,
    });

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GameShareDialog
            open
            target={{ ...sampleTarget, game: { ...templateGame, id: 'other-game' } }}
            onClose={vi.fn()}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    expect(document.body.textContent).toContain('Sign in & deploy');
  });

  it('publishes creator-profile as HTML target before unlocking copy & share with @username', async () => {
    const liveProfileUrl = 'https://open-design.app/artifact/prof-proj/pocketfox?product=opengame';
    const onProfilePublished = vi.fn();
    mockGetStatus.mockResolvedValueOnce({
      targetKind: 'html',
      targetId: 'creator-profile-pocketfox',
      projectId: 'creator-profile-pocketfox',
      accountSignedIn: true,
      accountState: 'signed-in',
      freshness: 'unpublished',
      publications: [],
      deployments: [],
      active: null,
    });
    mockPublish.mockResolvedValueOnce({
      status: 'published',
      publication: {
        id: 'pub-profile-1',
        targetKind: 'html',
        targetId: 'creator-profile-pocketfox',
        projectId: 'creator-profile-pocketfox',
        filePath: 'index.html',
        entryPath: 'index.html',
        name: 'PocketFox (@pocketfox)',
        workspaceId: 'ws-1',
        ownerMemberId: 'm-1',
        resourceId: 'res-prof-1',
        sourceFileId: 'sf-prof-1',
        sourceKey: 'sk-prof-1',
        slug: 'pocketfox',
        version: 1,
        versionId: 'v1',
        status: 'published',
        url: liveProfileUrl,
        publishedAt: Date.now(),
        updatedAt: Date.now(),
        fileCount: 1,
        totalBytes: 4096,
        sourceRevision: 'rev1',
      },
      url: liveProfileUrl,
      updated: true,
    });

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GameShareDialog
            open
            target={{
              kind: 'creator-profile',
              persona: {
                ...defaultGamePersona('PocketFox'),
                username: 'pocketfox',
              },
              gamesCount: 4,
              totalPlays: 1200,
              profileUrl: null,
            }}
            onProfilePublished={onProfilePublished}
            onClose={vi.fn()}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    expect(mockGetStatus).toHaveBeenCalledWith('html', 'creator-profile-pocketfox', {
      embedUrl: undefined,
      title: 'PocketFox (@pocketfox)',
    });
    expect(document.body.textContent).toContain('@pocketfox');
    expect(document.body.textContent).toContain('Publish profile page');
    expect(document.body.querySelector('.om-social-share-grid[data-locked="true"]')).toBeTruthy();

    const publishBtn = Array.from(document.body.querySelectorAll('button')).find(btn =>
      btn.textContent?.includes('Publish profile & get link'),
    );
    expect(publishBtn).toBeTruthy();

    await act(async () => {
      publishBtn!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockPublish).toHaveBeenCalledWith('html', 'creator-profile-pocketfox', {
      deployMode: 'publish',
      name: 'PocketFox (@pocketfox)',
      embedUrl: undefined,
    });
    expect(onProfilePublished).toHaveBeenCalledWith(liveProfileUrl);
    expect(document.body.querySelector('[data-testid="game-share-link-row"]')?.textContent).toContain(liveProfileUrl);
    expect(document.body.querySelector('[data-testid="game-share-message-box"]')?.textContent).toContain('@pocketfox');
  });

  it('deploys external games through OpenDesign Cloud instead of sharing third-party URLs and supports stopping live links', async () => {
    const externalUrl = 'https://omw-game.kimaki.dev/';
    const cloudUrl = 'https://open-design.app/artifact/ext-proj/omw-castle-valley?kind=game&product=opengame';
    const externalGame: GameCard = {
      ...templateGame,
      id: 'omw-castle-valley',
      title: 'omw: Castle Valley',
      playUrl: externalUrl,
      external: { url: externalUrl, embeddable: true },
    };
    mockGetStatus.mockResolvedValueOnce({
      targetKind: 'game',
      targetId: 'omw-castle-valley',
      projectId: 'omw-castle-valley',
      accountSignedIn: true,
      accountState: 'signed-in',
      freshness: 'unpublished',
      publications: [],
      deployments: [],
      active: null,
    });
    mockPublish.mockResolvedValueOnce({
      status: 'published',
      publication: {
        id: 'pub-ext-1',
        targetKind: 'game',
        targetId: 'omw-castle-valley',
        projectId: 'omw-castle-valley',
        filePath: 'index.html',
        entryPath: 'index.html',
        name: 'omw: Castle Valley',
        workspaceId: 'ws-1',
        ownerMemberId: 'm-1',
        resourceId: 'res-ext-1',
        sourceFileId: 'sf-ext-1',
        sourceKey: 'sk-ext-1',
        slug: 'omw-castle-valley',
        version: 1,
        versionId: 'v1',
        status: 'published',
        url: cloudUrl,
        publishedAt: Date.now(),
        updatedAt: Date.now(),
        fileCount: 1,
        totalBytes: 2048,
        sourceRevision: 'rev1',
      },
      url: cloudUrl,
      updated: true,
    });
    mockUnpublish.mockResolvedValueOnce({
      status: 'stopped',
      publication: {
        id: 'pub-ext-1',
        targetKind: 'game',
        targetId: 'omw-castle-valley',
        projectId: 'omw-castle-valley',
        filePath: 'index.html',
        entryPath: 'index.html',
        name: 'omw: Castle Valley',
        workspaceId: 'ws-1',
        ownerMemberId: 'm-1',
        resourceId: 'res-ext-1',
        sourceFileId: 'sf-ext-1',
        sourceKey: 'sk-ext-1',
        slug: 'omw-castle-valley',
        version: 1,
        versionId: 'v1',
        status: 'stopped',
        url: null,
        publishedAt: Date.now(),
        updatedAt: Date.now(),
        fileCount: 1,
        totalBytes: 2048,
        sourceRevision: 'rev1',
      },
    });

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GameShareDialog
            open
            target={{
              ...sampleTarget,
              game: externalGame,
              title: 'omw: Castle Valley',
              publicUrl: externalUrl,
            }}
            onClose={vi.fn()}
          />
        </I18nProvider>,
      );
      await Promise.resolve();
    });

    // Must require OpenDesign Cloud deploy and never leak the third-party external URL as a share link.
    expect(document.body.querySelector('[data-testid="game-share-deploy-step"]')).toBeTruthy();
    expect(document.body.querySelector('[data-testid="game-share-link-row"]')).toBeNull();
    expect(document.body.textContent).not.toContain('omw-game.kimaki.dev');
    expect(mockGetStatus).toHaveBeenCalledWith('game', 'omw-castle-valley', {
      title: 'omw: Castle Valley',
      embedUrl: externalUrl,
    });

    const deployBtn = Array.from(document.body.querySelectorAll('button')).find(btn => btn.textContent?.includes('Deploy & get link'));
    expect(deployBtn).toBeTruthy();
    await act(async () => {
      deployBtn!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockPublish).toHaveBeenCalledWith('game', 'omw-castle-valley', {
      deployMode: 'publish',
      name: 'omw: Castle Valley',
      embedUrl: externalUrl,
    });
    expect(document.body.querySelector('[data-testid="game-share-link-row"]')?.textContent).toContain(cloudUrl);
    expect(document.body.querySelector('.om-social-share-grid[data-locked="true"]')).toBeNull();

    // Stop sharing pauses the live link and returns to Step 1 with Reopen / Publish new link.
    const stopBtn = Array.from(document.body.querySelectorAll('button')).find(btn => btn.textContent?.includes('Stop sharing'));
    expect(stopBtn).toBeTruthy();
    await act(async () => {
      stopBtn!.click();
      await Promise.resolve();
    });
    expect(mockUnpublish).toHaveBeenCalledWith('game', 'omw-castle-valley', { embedUrl: externalUrl });
    expect(document.body.querySelector('[data-testid="game-share-deploy-step"]')).toBeTruthy();
    expect(document.body.textContent).toContain('Reopen share link');
  });

  it('compresses pixel sprite rectangles horizontally without altering any filled coordinate', () => {
    for (const [id, spec] of Object.entries(PIXEL_SPRITES)) {
      const expectedCells = new Map<string, string>();
      spec.rows.forEach((row, y) => {
        [...row].forEach((cell, x) => {
          const fill = cell !== '.' ? spec.palette[cell] : undefined;
          if (fill) expectedCells.set(`${x},${y}`, fill);
        });
      });

      const rects = pixelSpriteRects(id as keyof typeof PIXEL_SPRITES);
      expect(rects.length).toBeLessThan(expectedCells.size * 0.55);

      const expandedCells = new Map<string, string>();
      for (const rect of rects) {
        for (let dx = 0; dx < rect.w; dx += 1) {
          const key = `${rect.x + dx},${rect.y}`;
          expect(expandedCells.has(key)).toBe(false);
          expandedCells.set(key, rect.fill);
        }
      }
      expect(expandedCells).toEqual(expectedCells);
    }
  });
});
