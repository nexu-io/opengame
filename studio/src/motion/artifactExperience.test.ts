// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { assetMediaUrl } from '../../../shared/asset-library';
import { agentMediaExperience, libraryMediaExperience, observeForegroundVisibility, observeMediaExperience } from './artifactExperience';
import { trackV2ArtifactExperienced } from './trackingV2';

vi.mock('./trackingV2', () => ({ trackV2ArtifactExperienced: vi.fn() }));
const artifactId = 'c403ccfa-4f98-4a86-a1b7-1e89c78db082';
const versionId = '161f1c24-f52d-444e-8ad3-f2fa815eb237';
const src = assetMediaUrl(artifactId, versionId);
let intersect: (fraction: number) => void;
let hidden = false;
let cleanup: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  hidden = false;
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => hidden ? 'hidden' : 'visible');
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {}
    observe(target: Element) {
      intersect = intersectionRatio => this.callback([{ target, intersectionRatio, isIntersecting: intersectionRatio > 0 }]);
    }
    disconnect() {}
  });
});
afterEach(() => {
  cleanup?.();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function setHidden(next: boolean) {
  hidden = next;
  document.dispatchEvent(new Event('visibilitychange'));
}

it('resets foreground visibility on hide and disconnects on cleanup', () => {
  const node = document.createElement('iframe');
  document.body.append(node);
  const change = vi.fn();
  cleanup = observeForegroundVisibility(node, change);
  intersect(0.49);
  expect(change).not.toHaveBeenCalledWith(true);
  intersect(0.5);
  expect(change).toHaveBeenLastCalledWith(true);
  setHidden(true);
  expect(change).toHaveBeenLastCalledWith(false);
  setHidden(false);
  intersect(1);
  expect(change).toHaveBeenLastCalledWith(true);
  cleanup();
  intersect(1);
  expect(change).toHaveBeenLastCalledWith(false);
});

function observeImage(decode: () => Promise<void>) {
  const image = document.createElement('img');
  image.setAttribute('src', src);
  Object.defineProperties(image, { decode: { value: decode }, naturalWidth: { value: 200 }, complete: { value: true } });
  document.body.append(image);
  cleanup = observeMediaExperience(image, agentMediaExperience({ kind: 'asset-image', assetId: artifactId, versionId })!);
  intersect(1);
  return image;
}

it('requires successful decode and one continuous second at 50% in the foreground, once per view', async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  observeImage(() => promise);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(trackV2ArtifactExperienced).not.toHaveBeenCalled();
  resolve();
  await vi.advanceTimersByTimeAsync(999);
  intersect(.49);
  await vi.advanceTimersByTimeAsync(1000);
  intersect(.5);
  await vi.advanceTimersByTimeAsync(999);
  setHidden(true);
  await vi.advanceTimersByTimeAsync(1_000);
  setHidden(false);
  intersect(.5);
  await vi.advanceTimersByTimeAsync(999);
  expect(trackV2ArtifactExperienced).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(trackV2ArtifactExperienced).toHaveBeenCalledWith({
    experience_id: expect.stringMatching(/^[0-9a-f-]{36}$/), artifact_kind: 'image', artifact_id: artifactId, version_id: versionId, evidence: 'visible',
  }, { studio: 'super_agent', workType: 'design' });
  intersect(0);
  intersect(1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(trackV2ArtifactExperienced).toHaveBeenCalledTimes(1);
});

it('drops failed decodes, stale promises, removed images and replaced versions', async () => {
  observeImage(async () => { throw Error(); });
  await vi.advanceTimersByTimeAsync(1_500);
  cleanup();
  const { promise, resolve } = Promise.withResolvers<void>();
  observeImage(() => promise);
  cleanup();
  resolve();
  const image = observeImage(async () => {});
  image.setAttribute('src', '/other');
  await vi.advanceTimersByTimeAsync(1_500);
  cleanup();
  observeImage(async () => {}).remove();
  await vi.advanceTimersByTimeAsync(1_500);
  expect(trackV2ArtifactExperienced).not.toHaveBeenCalled();
});

function playback(kind: 'audio' | 'video') {
  const el = document.createElement(kind);
  el.controls = true;
  el.style.display = 'block'; // happy-dom hides audio controls by default.
  el.setAttribute('src', src);
  document.body.append(el);
  let paused = true;
  let position = 0;
  Object.defineProperties(el, { paused: { get: () => paused }, currentTime: { get: () => position } });
  cleanup = observeMediaExperience(el, agentMediaExperience({ kind: kind === 'video' ? 'asset-video' : 'asset-audio', assetId: artifactId, versionId })!);
  intersect(1);
  return {
    el,
    start(trusted: boolean, event = 'pointerdown') {
      paused = true;
      el.dispatchEvent(new Event('pause'));
      const pointer = new Event(event);
      Object.defineProperty(pointer, 'isTrusted', { value: trusted });
      el.dispatchEvent(pointer);
      paused = false;
      el.dispatchEvent(new Event('play'));
      el.dispatchEvent(new Event('playing'));
    },
    advance(delta: number) {
      position += delta;
      el.dispatchEvent(new Event('timeupdate'));
    },
  };
}

it('excludes autoplay, stationary and seek-only video, then counts manual playback once', () => {
  const { el, start, advance } = playback('video');
  start(false);
  advance(.2);
  start(true);
  advance(0);
  el.dispatchEvent(new Event('seeking'));
  advance(10);
  el.dispatchEvent(new Event('seeked'));
  advance(0);
  expect(trackV2ArtifactExperienced).not.toHaveBeenCalled();
  advance(.2);
  advance(.2);
  expect(trackV2ArtifactExperienced).toHaveBeenCalledTimes(1);
  expect(trackV2ArtifactExperienced).toHaveBeenCalledWith(expect.objectContaining({ evidence: 'played', artifact_kind: 'video' }), expect.anything());
});

it('excludes muted, zero volume, hidden and stalled playback', () => {
  const { el, start, advance } = playback('audio');
  start(true);
  el.muted = true;
  advance(.2);
  el.muted = false;
  el.volume = 0;
  advance(.2);
  el.volume = 1;
  advance(0);
  setHidden(true);
  advance(.2);
  expect(trackV2ArtifactExperienced).not.toHaveBeenCalled();
  setHidden(false);
  intersect(1);
  start(true);
  advance(.2);
  expect(trackV2ArtifactExperienced).toHaveBeenCalledTimes(1);
});

it('maps only generated media or a versioned Motion render to ledger keys', () => {
  const project = { id: artifactId, versionId: 'editor', exportJobId: versionId };
  const asset = { id: 'asset', modality: 'video' } as const;
  expect(libraryMediaExperience(asset, { id: 'version', source: 'upload' })).toBeUndefined();
  expect(libraryMediaExperience(asset, { id: 'version', source: 'render' })).toBeUndefined();
  expect(libraryMediaExperience(asset, { id: 'version', source: 'render', project })).toMatchObject({
    kind: 'motion', id: artifactId, version: versionId, src: assetMediaUrl('asset', 'version'),
  });
  expect(agentMediaExperience({ kind: 'motion-export', jobId: versionId })).toBeUndefined();
  expect(agentMediaExperience({ kind: 'motion-export', projectId: artifactId, jobId: versionId })).toMatchObject({
    kind: 'motion', id: artifactId, version: versionId, src: '/motion-api/exports/' + versionId + '/view',
  });
  expect(agentMediaExperience({ kind: 'asset-video', assetId: artifactId })).toBeUndefined();
  expect(agentMediaExperience({ kind: 'workspace-file' })).toBeUndefined();
});

it.each(['video', 'audio'] as const)('recognizes a real %s native button press hidden in a closed control tree, but not autofocus', kind => {
  const { el, start, advance } = playback(kind);
  let pressed = false;
  vi.spyOn(document, 'activeElement', 'get').mockReturnValue(el);
  vi.spyOn(el, 'matches').mockImplementation(selector => selector === ':active' && pressed);
  Object.defineProperty(navigator, 'userActivation', { configurable: true, value: { isActive: true } });
  try {
    start(true, 'focusin');
    advance(.5);
    expect(trackV2ArtifactExperienced).not.toHaveBeenCalled();
    pressed = true;
    start(true, 'focusin');
    advance(.5);
    expect(trackV2ArtifactExperienced).toHaveBeenCalledTimes(1);
  } finally {
    Reflect.deleteProperty(navigator, 'userActivation');
  }
});

it('starts a fresh dwell interval after a lightbox fades in without another intersection callback', async () => {
  let opaque = false;
  vi.spyOn(Element.prototype, 'checkVisibility').mockImplementation(() => opaque);
  observeImage(async () => {});
  await vi.advanceTimersByTimeAsync(1_200);
  expect(trackV2ArtifactExperienced).not.toHaveBeenCalled();
  opaque = true;
  await vi.advanceTimersByTimeAsync(999);
  expect(trackV2ArtifactExperienced).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(201);
  expect(trackV2ArtifactExperienced).toHaveBeenCalledTimes(1);
  cleanup();
  expect(vi.getTimerCount()).toBe(0);
});
