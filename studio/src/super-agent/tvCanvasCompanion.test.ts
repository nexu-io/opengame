// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OPENTV_WORKSPACE_HEADER } from '../../../packages/opentv-contracts';
import type { SuperAgentArtifact } from '../../../shared/super-agent';
import {
  buildTvProjectAssetFileUrl,
  collectTvAssetProjectCandidates,
  parseBareTvAssetPath,
  parseExplicitTvAssetUrl,
  resolveTvProjectAssetMedia,
} from './tvCanvasCompanion';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('tvCanvasCompanion OpenTV asset routing helpers', () => {
  const mp4Uuid = 'fed0f7b2-d02b-421a-8ce3-4907f99498e6';
  const pngUuid = '34d95145-c00f-43ff-afa6-3c7f5a2a4869';
  const mp3Uuid = '11111111-2222-3333-4444-555555555555';

  it('parses bare UUID OpenTV media filenames and rejects unsafe or non-UUID paths', () => {
    expect(parseBareTvAssetPath(`${mp4Uuid}.mp4`)).toEqual({
      assetKey: `${mp4Uuid}.mp4`,
      filename: `${mp4Uuid}.mp4`,
      kind: 'asset-video',
    });
    expect(parseBareTvAssetPath(`assets/${pngUuid}.png`)).toEqual({
      assetKey: `${pngUuid}.png`,
      filename: `${pngUuid}.png`,
      kind: 'asset-image',
    });
    expect(parseBareTvAssetPath(`./uploads/${mp3Uuid}.mp3`)).toEqual({
      assetKey: `${mp3Uuid}.mp3`,
      filename: `${mp3Uuid}.mp3`,
      kind: 'asset-audio',
    });
    expect(parseBareTvAssetPath(`file://${mp4Uuid}.mp4#t=2`)).toEqual({
      assetKey: `${mp4Uuid}.mp4`,
      filename: `${mp4Uuid}.mp4`,
      kind: 'asset-video',
    });
    expect(parseBareTvAssetPath(`file:///${mp4Uuid}.mp4`)).toEqual({
      assetKey: `${mp4Uuid}.mp4`,
      filename: `${mp4Uuid}.mp4`,
      kind: 'asset-video',
    });

    expect(parseBareTvAssetPath('trailer.mp4')).toBeNull();
    expect(parseBareTvAssetPath(`/tmp/${mp4Uuid}.mp4`)).toBeNull();
    expect(parseBareTvAssetPath(`../${mp4Uuid}.mp4`)).toBeNull();
    expect(parseBareTvAssetPath(`C:\\tmp\\${mp4Uuid}.mp4`)).toBeNull();
    expect(parseBareTvAssetPath(`${mp4Uuid}.md`)).toBeNull();
  });

  it('parses explicit OpenTV project asset API URLs (including /studio prefix and query path form)', () => {
    expect(parseExplicitTvAssetUrl(`/api/opentv/assets/proj-1/${mp4Uuid}.mp4/file`)).toEqual({
      projectId: 'proj-1',
      assetKey: `${mp4Uuid}.mp4`,
      inferredKind: 'asset-video',
    });
    expect(parseExplicitTvAssetUrl(`/studio/api/opentv/assets/proj-1/${mp4Uuid}/file`, new URLSearchParams('workspaceId=ws-team'))).toEqual({
      projectId: 'proj-1',
      assetKey: mp4Uuid,
      workspaceId: 'ws-team',
    });
    expect(parseExplicitTvAssetUrl(
      '/api/opentv/projects/proj-2/assets/file',
      new URLSearchParams(`path=${pngUuid}.png`),
    )).toEqual({
      projectId: 'proj-2',
      assetKey: `${pngUuid}.png`,
      inferredKind: 'asset-image',
    });
    expect(parseExplicitTvAssetUrl(
      '/api/opentv/projects/proj-2/assets/download-url',
      new URLSearchParams(`path=${mp3Uuid}.mp3`),
    )).toEqual({
      projectId: 'proj-2',
      assetKey: `${mp3Uuid}.mp3`,
      inferredKind: 'asset-audio',
    });
    expect(parseExplicitTvAssetUrl(`/api/opentv/projects/proj-3/assets/${mp4Uuid}.mp4/file`)).toEqual({
      projectId: 'proj-3',
      assetKey: `${mp4Uuid}.mp4`,
      inferredKind: 'asset-video',
    });

    expect(parseExplicitTvAssetUrl('/api/opentv/assets/uploads/init')).toBeNull();
    expect(parseExplicitTvAssetUrl('/api/opentv/assets/sign')).toBeNull();
    expect(parseExplicitTvAssetUrl('/api/opentv/assets/adapt-studio/abc/file')).toBeNull();
    expect(parseExplicitTvAssetUrl('/api/opentv/projects/proj-1/assets/copy')).toBeNull();
    expect(parseExplicitTvAssetUrl('/api/opentv/projects/proj-1/assets/file', new URLSearchParams('path=../escape.mp4'))).toBeNull();
  });

  it('collects TV Studio project candidates prioritizing the active TV artifact then recency', () => {
    const artifacts: SuperAgentArtifact[] = [
      {
        id: 'game:g1',
        kind: 'game-project',
        title: 'Game',
        projectId: 'g1',
        url: '/motion-api/games/g1/play/index.html',
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'tv:proj-old:c1',
        kind: 'web',
        title: 'Old Drama',
        url: '/opentv-app/projects/proj-old/canvas/c1?cloud=1&embed=studio&workspaceId=ws-old',
        createdAt: 2,
        updatedAt: 2,
      },
      {
        id: 'tv:proj-new:c2',
        kind: 'web',
        title: 'New Drama',
        url: '/opentv-app/projects/proj-new/canvas/c2?cloud=1&embed=studio',
        createdAt: 3,
        updatedAt: 3,
      },
    ];

    expect(collectTvAssetProjectCandidates(artifacts, 'tv:proj-old:c1', 'ws-fallback')).toEqual([
      { projectId: 'proj-old', workspaceId: 'ws-old' },
      { projectId: 'proj-new', workspaceId: 'ws-fallback' },
    ]);
    expect(collectTvAssetProjectCandidates(artifacts, null, 'ws-fallback')).toEqual([
      { projectId: 'proj-new', workspaceId: 'ws-fallback' },
      { projectId: 'proj-old', workspaceId: 'ws-old' },
    ]);
    expect(buildTvProjectAssetFileUrl('proj-new', `${mp4Uuid}.mp4`)).toBe(
      `/api/opentv/assets/proj-new/${mp4Uuid}.mp4/file`,
    );
  });

  it('resolves inline playback + attachment download URLs via sign and download-url endpoints (including read-only 403 fallback)', async () => {
    const calls: Array<{ url: string; method: string; wsHeader: string | null }> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const wsHeader = new Headers(init?.headers).get(OPENTV_WORKSPACE_HEADER);
      calls.push({ url, method, wsHeader });
      if (url.endsWith('/api/opentv/assets/sign') && method === 'POST') {
        return Response.json({
          urls: { [`${mp4Uuid}.mp4`]: { url: 'https://s3.example/inline-video.mp4?sig=1' } },
        });
      }
      if (url.includes('/api/opentv/projects/proj-1/assets/download-url')) {
        return Response.json({
          url: 'https://s3.example/download-video.mp4?sig=2',
          filename: 'ep2.mp4',
        });
      }
      return new Response(null, { status: 404 });
    }));

    const writable = await resolveTvProjectAssetMedia({
      projectId: 'proj-1',
      assetKey: `${mp4Uuid}.mp4`,
      filename: `${mp4Uuid}.mp4`,
      workspaceId: 'ws-team-1',
    });
    expect(writable).toEqual({
      url: 'https://s3.example/inline-video.mp4?sig=1',
      downloadUrl: 'https://s3.example/download-video.mp4?sig=2',
      filename: 'ep2.mp4',
    });
    expect(calls.every(c => c.wsHeader === 'ws-team-1')).toBe(true);

    // Read-only member: POST /sign returns 403 WORKSPACE_READ_ONLY, GET /download-url still succeeds.
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/opentv/assets/sign') && init?.method === 'POST') {
        return Response.json({ error: 'read_only', code: 'WORKSPACE_READ_ONLY' }, { status: 403 });
      }
      if (url.includes('/api/opentv/projects/proj-1/assets/download-url')) {
        return Response.json({
          url: 'https://s3.example/readonly-video.mp4?sig=3',
          filename: `${mp4Uuid}.mp4`,
        });
      }
      return new Response(null, { status: 404 });
    }));

    const readOnly = await resolveTvProjectAssetMedia({
      projectId: 'proj-1',
      assetKey: `${mp4Uuid}.mp4`,
      filename: `${mp4Uuid}.mp4`,
      workspaceId: 'ws-ro',
    });
    expect(readOnly).toEqual({
      url: 'https://s3.example/readonly-video.mp4?sig=3',
      downloadUrl: 'https://s3.example/readonly-video.mp4?sig=3',
      filename: `${mp4Uuid}.mp4`,
    });

    // Missing asset (404 on both) returns null so caller can try next project or fall back.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    const missing = await resolveTvProjectAssetMedia({
      projectId: 'proj-1',
      assetKey: `${mp4Uuid}.mp4`,
    });
    expect(missing).toBeNull();
  });
});
