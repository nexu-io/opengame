import { describe, expect, it } from 'vitest';
import {
  buildTvCanvasArtifactUrl,
  isRemoteWebArtifact,
  isTvCanvasArtifact,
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
});
