// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validProperties } from '../../../../tracking/core.ts';
import { studioEvents } from '../../../../tracking/events.ts';
import { I18nProvider } from '../../i18n/I18n';
import { crazygamesClient, type CrazyGamesExportResponse, type CrazyGamesListingDraft, type CrazyGamesPublishStatus } from './crazygamesClient';
import { buildCrazyGamesStoreArt, CRAZYGAMES_COVER_SPECS } from './crazygamesStoreArt';
import { GamePublishPanel } from './GamePublishPanel';
import { gamePublishActions, gamePublishSessionFor, resetGamePublishStore } from './gamePublishStore';
import { ENABLED_PUBLISH_PLATFORMS } from './platforms';
import type { Rasterize } from './taptapStoreArt';

const handoff = vi.fn();
vi.mock('../../motion/superAgentHandoff', () => ({ queueSuperAgentHandoff: (payload: unknown) => handoff(payload) }));

const startBgTask = vi.fn();
vi.mock('../backgroundSuperAgentTask', () => ({
  startBackgroundSuperAgentTask: (...args: unknown[]) => startBgTask(...args),
}));

const getChat = vi.fn();
const stopChat = vi.fn();
const deleteChat = vi.fn();
vi.mock('../superAgentClient', () => ({
  SILENT_PUBLISH_CHAT_PREFIX: '__opengame_publish_bg__:',
  trackSilentPublishChat: vi.fn(() => () => {}),
  getSuperAgentChat: (...args: unknown[]) => getChat(...args),
  stopSuperAgentChat: (...args: unknown[]) => stopChat(...args),
  deleteSuperAgentChat: (...args: unknown[]) => deleteChat(...args),
}));

vi.mock('../../motion/AccountSettings', () => ({
  useAccountSummary: () => ({ account: { state: 'signed-out' }, error: null }),
}));

vi.mock('./useOpenDesignPublishSignIn', () => ({
  useOpenDesignPublishSignIn: () => ({
    account: { state: 'signed-out' },
    signedIn: false,
    authorizing: false,
    signingIn: false,
    startSignIn: vi.fn(),
  }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function settle() {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
}

/** Entry names from a stored zip's central directory. */
async function zipNames(blob: Blob): Promise<string[]> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const end = bytes.length - 22;
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const names: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const nameLength = view.getUint16(at + 28, true);
    names.push(new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength)));
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return names;
}

const SAMPLE_DRAFT: CrazyGamesListingDraft = {
  title: 'Embervale',
  shortDescription: 'Explore Embervale and survive the glowing dungeon.',
  description: 'Explore Embervale, collect relics, and master fast-paced combat.',
  controls: 'WASD or Arrow keys to move, Space to dash',
  suggestedCategory: 'Adventure',
  suggestedTags: ['1 Player', 'Adventure', 'Arcade'],
  portalAnswers: {
    gameEngine: 'HTML5',
    progressSave: 'none',
    supportsMobile: true,
    onlineMultiplayer: false,
    worksFullscreen: true,
    defaultLanguage: 'en',
    defaultLanguageIsEnglish: true,
  },
  requiredMedia: {
    landscapeCover: { ratio: '16:9', ready: true, path: 'assets/cover.png' },
    portraitCover: { ratio: '2:3', ready: false },
    squareCover: { ratio: '1:1', ready: false },
    previewVideo: { ratio: '16:9 & 2:3 MP4', ready: false },
  },
};

function sampleStatus(overrides: Partial<CrazyGamesPublishStatus> = {}): CrazyGamesPublishStatus {
  return {
    gameId: 'g-cg-1',
    mode: 'full',
    modeConfirmed: true,
    steps: [
      { key: 'track', status: 'done', detail: 'full' },
      { key: 'adapt', status: 'done' },
      { key: 'package', status: 'done', detail: 'embervale-crazygames.zip' },
      { key: 'qa_tool', status: 'todo' },
      { key: 'submit', status: 'todo' },
    ],
    current: 'qa_tool',
    lastAudit: {
      mode: 'full',
      readyForUpload: true,
      failedCount: 0,
      warningCount: 0,
      bridgeInjected: true,
      fileCount: 12,
      bytes: 256_000,
      limitBytes: 250 * 1024 * 1024,
      checks: [
        { id: 'size', label: 'Package size', value: '{size} of {limit} MB', vars: { size: '250.0 KB', limit: 250 }, tone: 'ok' },
        { id: 'sdk-v3', label: 'CrazyGames SDK v3', value: 'SDK v3 bridge bundled (lifecycle & audio mute wired)', tone: 'ok' },
      ],
      portalAnswers: SAMPLE_DRAFT.portalAnswers,
      at: '2026-11-30T08:00:00Z',
    },
    lastExport: {
      fileName: 'embervale-crazygames.zip',
      relativePath: 'publish/crazygames/embervale-crazygames.zip',
      uploadDirRelativePath: 'publish/crazygames/upload',
      bytes: 256_000,
      limitBytes: 250 * 1024 * 1024,
      fileCount: 12,
      mode: 'full',
      bridgeInjected: true,
      failedChecks: 0,
      warningChecks: 0,
      checks: [
        { id: 'size', label: 'Package size', value: '{size} of {limit} MB', vars: { size: '250.0 KB', limit: 250 }, tone: 'ok' },
        { id: 'sdk-v3', label: 'CrazyGames SDK v3', value: 'SDK v3 bridge bundled (lifecycle & audio mute wired)', tone: 'ok' },
      ],
      portalAnswers: SAMPLE_DRAFT.portalAnswers,
      at: '2026-11-30T08:00:00Z',
      downloadUrl: '/motion-api/publish/crazygames/download/g-cg-1',
    },
    mediaKit: null,
    listingDraft: SAMPLE_DRAFT,
    portalUrls: {
      qaTool: 'https://crazygames.com/preview',
      developerPortal: 'https://developer.crazygames.com/',
      submitPortal: 'https://developer.crazygames.com/submit',
      sdkDocs: 'https://docs.crazygames.com/sdk/html5/intro/',
    },
    ...overrides,
  };
}

function sampleExportResponse(overrides: Partial<CrazyGamesExportResponse> = {}): CrazyGamesExportResponse {
  const status = sampleStatus();
  return {
    ...status,
    fileName: 'embervale-crazygames.zip',
    bytes: 256_000,
    limitBytes: 250 * 1024 * 1024,
    fileCount: 12,
    maxFiles: 1500,
    bridgeInjected: true,
    readyForUpload: true,
    failedCount: 0,
    warningCount: 0,
    checks: status.lastExport!.checks,
    downloadUrl: '/motion-api/publish/crazygames/download/g-cg-1',
    savedPath: 'publish/crazygames/embervale-crazygames.zip',
    ...overrides,
  };
}

describe('CrazyGames store art & tracking', () => {
  it('builds 16:9, 2:3 and 1:1 covers plus English listing copy in one ZIP', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === '/motion-api/games/g-cg-1/play/assets/cover.png') return new Response(new Blob(['png']));
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;
    const sizes: string[] = [];
    const rasterize: Rasterize = async (_source, width, height, type) => {
      sizes.push(`${width}x${height} ${type}`);
      return new Blob([new Uint8Array(1200)], { type });
    };
    const result = await buildCrazyGamesStoreArt({
      gameId: 'g-cg-1',
      slug: 'embervale',
      listingDraft: SAMPLE_DRAFT,
      fetchImpl,
      rasterize,
      decode: async () => ({ width: 1280, height: 720, close() {} }) as ImageBitmap,
    });
    expect(sizes).toEqual(['1920x1080 image/jpeg', '800x1200 image/jpeg', '800x800 image/jpeg']);
    expect(result.fileName).toBe('embervale-crazygames-covers.zip');
    expect(await zipNames(result.blob)).toEqual([
      ...CRAZYGAMES_COVER_SPECS.map(s => s.fileName),
      'listing-copy-en.txt',
    ]);
    expect(result.checks.find(c => c.label === 'Source cover resolution')?.tone).toBe('warn');
    expect(result.checks.find(c => c.label === 'Preview video')?.tone).toBe('warn');
  });

  it('rejects cleanly when the game has no cover image', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 404 })) as unknown as typeof fetch;
    await expect(
      buildCrazyGamesStoreArt({
        gameId: 'g-missing',
        slug: 'missing',
        listingDraft: { ...SAMPLE_DRAFT, requiredMedia: { ...SAMPLE_DRAFT.requiredMedia, landscapeCover: { ratio: '16:9', ready: false, path: null } } },
        fetchImpl,
        decode: vi.fn(),
        rasterize: vi.fn(),
      }),
    ).rejects.toThrow('no cover');
  });

  it('exposes crazygames in enabled platforms and tracking schema', () => {
    expect(ENABLED_PUBLISH_PLATFORMS).toContain('crazygames');
    for (const element of ['choose_platform', 'download_package', 'open_platform_link']) {
      expect(validProperties(studioEvents, 'ui_click', {
        page_name: 'creative_studio',
        area: 'game_publish',
        element,
        studio_id: 'game',
        publish_platform: 'crazygames',
      })).toBe(true);
    }
  });
});

describe('CrazyGames unified 3-step right-panel wizard', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    resetGamePublishStore();
    handoff.mockReset();
    startBgTask.mockReset().mockResolvedValue({ ok: false });
    getChat.mockReset();
    stopChat.mockReset().mockResolvedValue(undefined);
    deleteChat.mockReset().mockResolvedValue(undefined);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    resetGamePublishStore();
    vi.restoreAllMocks();
  });

  const findButton = (text: string) =>
    [...host.querySelectorAll('button')].find(btn => btn.textContent?.includes(text));
  const findLink = (text: string) =>
    [...host.querySelectorAll('a')].find(a => a.textContent?.includes(text));

  it('auto-builds the ZIP on first open, advances Build → QA Test → Submit, and opens portal links externally', async () => {
    const initialEmpty = sampleStatus({
      lastAudit: null,
      lastExport: null,
      steps: [
        { key: 'track', status: 'todo' },
        { key: 'adapt', status: 'todo' },
        { key: 'package', status: 'todo' },
        { key: 'qa_tool', status: 'todo' },
        { key: 'submit', status: 'todo' },
      ],
      current: 'track',
    });
    const afterExport = sampleExportResponse();
    const afterQa = sampleStatus({
      steps: [
        { key: 'track', status: 'done', detail: 'full' },
        { key: 'adapt', status: 'done' },
        { key: 'package', status: 'done', detail: 'embervale-crazygames.zip' },
        { key: 'qa_tool', status: 'done' },
        { key: 'submit', status: 'todo' },
      ],
      current: 'submit',
    });
    const afterSubmit = sampleStatus({
      steps: [
        { key: 'track', status: 'done', detail: 'full' },
        { key: 'adapt', status: 'done' },
        { key: 'package', status: 'done', detail: 'embervale-crazygames.zip' },
        { key: 'qa_tool', status: 'done' },
        { key: 'submit', status: 'done' },
      ],
      current: null,
    });

    const stateSpy = vi.spyOn(crazygamesClient, 'state').mockResolvedValue(initialEmpty);
    const exportSpy = vi.spyOn(crazygamesClient, 'exportPackage').mockResolvedValue(afterExport);
    const revealSpy = vi.spyOn(crazygamesClient, 'revealFolder').mockResolvedValue({
      ok: true,
      path: '/tmp/publish/crazygames/upload',
      relativePath: 'publish/crazygames/upload',
    });
    const mediaSpy = vi.spyOn(crazygamesClient, 'generateMedia').mockResolvedValue(sampleStatus({
      steps: afterQa.steps,
      current: 'submit',
      mediaKit: {
        directory: '/tmp/publish/crazygames/media',
        relativeDir: 'publish/crazygames/media',
        at: '2026-11-30T08:05:00Z',
        files: [
          { kind: 'cover_landscape', fileName: 'cover-landscape-1920x1080.jpg', bytes: 120_000, width: 1920, height: 1080 },
          { kind: 'cover_portrait', fileName: 'cover-portrait-800x1200.jpg', bytes: 98_000, width: 800, height: 1200 },
          { kind: 'cover_square', fileName: 'cover-square-800x800.jpg', bytes: 65_000, width: 800, height: 800 },
          { kind: 'video_landscape', fileName: 'preview-landscape-16x9.mp4', bytes: 1_500_000, width: 1920, height: 1080, durationSec: 10 },
          { kind: 'video_portrait', fileName: 'preview-portrait-2x3.mp4', bytes: 1_600_000, width: 800, height: 1200, durationSec: 10 },
        ],
      },
    }));
    const confirmSpy = vi.spyOn(crazygamesClient, 'confirm')
      .mockResolvedValueOnce(afterQa)
      .mockResolvedValueOnce(afterSubmit);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404 }));

    gamePublishActions.open({
      artifactId: 'art-cg-1',
      chatId: null,
      gameId: 'g-cg-1',
      gameTitle: 'Embervale',
      artifact: { kind: 'game-project', projectId: 'g-cg-1', title: 'Embervale' },
    });

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GamePublishPanel artifactId="art-cg-1" presentation="studio" />
        </I18nProvider>,
      );
    });

    // Click CrazyGames tile (ChoiceTiles renders @base-ui Radio.Root with role="radio")
    const cgTile = host.querySelector<HTMLElement>('[role="radio"][aria-label="CrazyGames"]');
    expect(cgTile).toBeTruthy();
    expect(cgTile!.querySelector('img')?.getAttribute('src')).toBe('/design-system/platforms/crazygames.svg');
    await act(async () => {
      cgTile!.click();
      await settle();
    });

    expect(stateSpy).toHaveBeenCalledWith('g-cg-1');
    expect(exportSpy).toHaveBeenCalledWith('g-cg-1', { mode: 'full' });
    expect(handoff).not.toHaveBeenCalled();
    expect(host.textContent).toContain('publish/crazygames/upload');

    // Open upload folder triggers local Finder/Explorer reveal
    const openUploadBtn = findButton('Open upload folder');
    expect(openUploadBtn).toBeTruthy();
    await act(async () => {
      openUploadBtn!.click();
      await settle();
    });
    expect(revealSpy).toHaveBeenCalledWith('g-cg-1', 'upload');

    // Advance from Step 1 (Build) to Step 2 (Upload & QA)
    const nextQaBtn = findButton('Next: Upload & QA');
    expect(nextQaBtn).toBeTruthy();
    await act(async () => {
      nextQaBtn!.click();
      await settle();
    });
    expect(host.textContent).toContain('Upload files & QA');
    expect(host.textContent).toContain('No, the game does not need progress save');

    // Submit & standalone QA Tool links open in regular external browser
    const submitPortalLink = findLink('Open CrazyGames Submit');
    expect(submitPortalLink?.getAttribute('href')).toBe('https://developer.crazygames.com/submit');
    expect(submitPortalLink?.getAttribute('target')).toBe('_blank');
    expect(submitPortalLink?.getAttribute('rel')).toContain('noopener');
    const qaLink = findLink('Open standalone QA Tool');
    expect(qaLink?.getAttribute('href')).toBe('https://crazygames.com/preview');
    expect(qaLink?.getAttribute('target')).toBe('_blank');

    // Confirm Upload & QA passed -> advances to Step 3 (Details & Submit)
    const qaPassedBtn = findButton('Upload & QA passed');
    expect(qaPassedBtn).toBeTruthy();
    await act(async () => {
      qaPassedBtn!.click();
      await settle();
    });
    expect(confirmSpy).toHaveBeenCalledWith('g-cg-1', 'qa_tool');
    expect(host.textContent).toContain('Details, media & submit');

    // One-click generate covers & muted MP4 preview videos updates the 5-file list
    const genMediaBtn = findButton('Generate covers & videos');
    expect(genMediaBtn).toBeTruthy();
    await act(async () => {
      genMediaBtn!.click();
      await settle();
    });
    expect(mediaSpy).toHaveBeenCalledWith('g-cg-1');
    expect(host.textContent).toContain('5/5 ready');
    expect(host.textContent).toContain('Open media folder');

    // Developer Portal link opens externally & per-field copy buttons render
    const portalLink = findLink('Open Developer Portal');
    expect(portalLink?.getAttribute('href')).toBe('https://developer.crazygames.com/submit');
    expect(portalLink?.getAttribute('target')).toBe('_blank');
    expect(portalLink?.getAttribute('rel')).toContain('noopener');
    expect(host.querySelector('button[aria-label="Copy Description"]')).toBeTruthy();
    expect(host.querySelector('button[aria-label="Copy Controls"]')).toBeTruthy();
    expect(host.textContent).toContain('Embervale');

    // Confirm submission marks crazygames as published
    const submitBtn = findButton('I submitted for review');
    expect(submitBtn).toBeTruthy();
    await act(async () => {
      submitBtn!.click();
      await settle();
    });
    expect(confirmSpy).toHaveBeenCalledWith('g-cg-1', 'submit');
    expect(gamePublishSessionFor('art-cg-1')?.published).toContain('crazygames');
  });

  it('runs silent background auto-fix when blockers appear and hands off standalone preview on Ask Agent', async () => {
    const blockedExport = sampleExportResponse({
      readyForUpload: false,
      failedCount: 1,
      checks: [
        { id: 'third-party-ads', label: 'Third-party ads', value: 'Forbidden SDK found: {found}', vars: { found: 'Poki SDK' }, tone: 'fail' },
      ],
      lastExport: {
        ...sampleStatus().lastExport!,
        failedChecks: 1,
        checks: [
          { id: 'third-party-ads', label: 'Third-party ads', value: 'Forbidden SDK found: {found}', vars: { found: 'Poki SDK' }, tone: 'fail' },
        ],
      },
      steps: [
        { key: 'track', status: 'done', detail: 'full' },
        { key: 'adapt', status: 'blocked', detail: '1 check(s) failed' },
        { key: 'package', status: 'blocked' },
        { key: 'qa_tool', status: 'todo' },
        { key: 'submit', status: 'todo' },
      ],
      current: 'adapt',
    });

    vi.spyOn(crazygamesClient, 'state').mockResolvedValue({ ...blockedExport, lastExport: null, lastAudit: null });
    vi.spyOn(crazygamesClient, 'exportPackage').mockResolvedValue(blockedExport);

    gamePublishActions.open({
      artifactId: 'art-cg-blocked',
      chatId: null,
      gameId: 'g-cg-1',
      gameTitle: 'Embervale',
      artifact: { kind: 'game-project', projectId: 'g-cg-1', title: 'Embervale' },
    });

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <GamePublishPanel artifactId="art-cg-blocked" presentation="studio" />
        </I18nProvider>,
      );
      gamePublishActions.choose('art-cg-blocked', 'crazygames', { signedIn: false });
      await settle();
    });

    // Silent background Agent task was attempted once automatically on blocking failure
    expect(startBgTask).toHaveBeenCalledTimes(1);
    expect((startBgTask.mock.calls[0][0] as { title: string }).title).toContain('__opengame_publish_bg__:crazygames-fix:g-cg-1');
    expect(host.textContent).toContain('CrazyGames compliance blockers');
    expect(host.textContent).toContain('Poki SDK');

    // Clicking Ask Agent to help fix preserves standalone preview artifact binding
    const askBtn = findButton('Ask Agent to help fix');
    expect(askBtn).toBeTruthy();
    await act(async () => {
      askBtn!.click();
      await settle();
    });
    expect(handoff).toHaveBeenCalledTimes(1);
    const payload = handoff.mock.calls[0][0] as { mode: string; initialArtifact?: { id: string }; hiddenInstructions: string };
    expect(payload.mode).toBe('game');
    expect(payload.initialArtifact?.id).toBe('art-cg-blocked');
    expect(payload.hiddenInstructions).toContain('Never open developer.crazygames.com');
  });
});
