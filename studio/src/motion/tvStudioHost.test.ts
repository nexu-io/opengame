import { describe, expect, it } from 'vitest';
import {
  buildTvCanvasArtifactUrl,
  isAllowedTvHandoffFile,
  isRemoteWebArtifact,
  isTvCanvasArtifact,
  parseTvStudioCanvasSubPath,
  parseTvSuperAgentLaunchMessage,
  tightenHandoffPermissionMode,
  TV_HANDOFF_MAX_TOTAL_BYTES,
  TV_HANDOFF_UPLOAD_TIMEOUT_MS,
  tvCanvasEmbedPath,
} from '../../../shared/tv-studio-host';

describe('tvStudioHost', () => {
  it('builds and recognizes TV canvas artifact URLs', () => {
    const url = buildTvCanvasArtifactUrl('proj-1', 'canvas-2');
    expect(tvCanvasEmbedPath(url)).toBe('/opentv-app/projects/proj-1/canvas/canvas-2?cloud=1&embed=studio');
    expect(isTvCanvasArtifact({ kind: 'web', url })).toBe(true);
    expect(isRemoteWebArtifact({ kind: 'web', url })).toBe(false);
  });

  it('recognizes absolute cloud URLs pointing at /opentv-app/ canvas paths', () => {
    const url = 'https://example.test/opentv-app/projects/p1/canvas/c1?cloud=1&embed=studio';
    expect(tvCanvasEmbedPath(url)).toBe('/opentv-app/projects/p1/canvas/c1?cloud=1&embed=studio');
    expect(isTvCanvasArtifact({ kind: 'web', url })).toBe(true);
  });

  it('distinguishes normal web URLs and non-web artifacts', () => {
    expect(isTvCanvasArtifact({ kind: 'web', url: 'https://example.com/' })).toBe(false);
    expect(isRemoteWebArtifact({ kind: 'web', url: 'https://example.com/' })).toBe(true);
    expect(isTvCanvasArtifact({ kind: 'game-project', url: '/opentv-app/projects/p1/canvas/c1' })).toBe(false);
    expect(tvCanvasEmbedPath('https://example.com/opentv-app/')).toBeNull();
  });

  it('allows standard .docx openxml MIME while blocking svg/xml/html/script uploads and enforcing tighten-only permissionMode', () => {
    expect(
      isAllowedTvHandoffFile({
        name: 'script.docx',
        size: 12_345,
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }),
    ).toEqual({ ok: true });
    expect(isAllowedTvHandoffFile({ name: 'evil.svg', size: 100, type: 'image/svg+xml' })).toEqual({ ok: false, reason: 'unsupported_type' });
    expect(isAllowedTvHandoffFile({ name: 'evil.xml', size: 100, type: 'application/xml' })).toEqual({ ok: false, reason: 'unsupported_type' });
    expect(isAllowedTvHandoffFile({ name: 'payload', size: 100, type: 'text/html' })).toEqual({ ok: false, reason: 'unsupported_type' });
    expect(isAllowedTvHandoffFile({ name: 'feed', size: 100, type: 'application/atom+xml' })).toEqual({ ok: false, reason: 'unsupported_type' });
    expect(tightenHandoffPermissionMode('on-request', 'auto')).toBe('on-request');
    expect(tightenHandoffPermissionMode('auto', 'on-request')).toBe('on-request');
    expect(TV_HANDOFF_MAX_TOTAL_BYTES).toBe(100 * 1024 * 1024);
    expect(TV_HANDOFF_UPLOAD_TIMEOUT_MS).toBeLessThan(60_000);
  });

  it('parses TV studio canvas/storyboard subpaths while ignoring hub, remake, and interactive routes', () => {
    expect(parseTvStudioCanvasSubPath('/projects/proj-1/canvas/canvas-2')).toEqual({
      projectId: 'proj-1',
      canvasId: 'canvas-2',
    });
    expect(parseTvStudioCanvasSubPath('/projects/proj%201/canvas/')).toEqual({
      projectId: 'proj 1',
    });
    expect(parseTvStudioCanvasSubPath('/projects/proj-1/storyboard/canvas-3?tab=1')).toEqual({
      projectId: 'proj-1',
      canvasId: 'canvas-3',
    });
    expect(parseTvStudioCanvasSubPath('/')).toBeNull();
    expect(parseTvStudioCanvasSubPath('/featured')).toBeNull();
    expect(parseTvStudioCanvasSubPath('/remake')).toBeNull();
    expect(parseTvStudioCanvasSubPath('/projects/proj-1/interactive/story-1')).toBeNull();
  });

  it('parses opentv:super-agent remix payloads with title and autoSend=false', () => {
    expect(
      parseTvSuperAgentLaunchMessage({
        type: 'opentv:super-agent',
        prompt: 'Remix this short drama',
        title: '霓虹雨夜短剧',
        autoSend: false,
        projectId: 'proj-1',
        canvasId: 'canvas-1',
        aspectRatio: '9:16',
      }),
    ).toEqual({
      prompt: 'Remix this short drama',
      title: '霓虹雨夜短剧',
      autoSend: false,
      projectId: 'proj-1',
      canvasId: 'canvas-1',
      aspectRatio: '9:16',
    });
    expect(
      parseTvSuperAgentLaunchMessage({
        type: 'opentv:super-agent',
        prompt: '',
        title: 'Blank Canvas',
        projectId: 'proj-2',
        canvasId: 'canvas-9',
      }),
    ).toEqual({
      prompt: '',
      title: 'Blank Canvas',
      projectId: 'proj-2',
      canvasId: 'canvas-9',
    });
  });
});
