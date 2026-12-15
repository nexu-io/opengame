import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { assetMediaUrl, type AssetVersion, type LibraryAsset } from '../../../shared/asset-library';
import type { SuperAgentArtifact } from '../../../shared/super-agent';
import type { V2Studio } from '../../../tracking/v2/enums';
import { trackV2ArtifactExperienced } from './trackingV2';

export function observeForegroundVisibility(element: Element, onChange: (visible: boolean) => void): () => void {
  if (typeof IntersectionObserver === 'undefined') return () => {};
  let active = true;
  let inView = false;
  let visible = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const update = () => {
    clearTimeout(retry);
    const foreground = active && inView && element.isConnected && document.visibilityState === 'visible';
    const next = foreground && (element.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? true);
    // A lightbox can intersect while still transparent. Opacity changes alone do not
    // trigger another intersection. Start the dwell only after a visible sample.
    if (foreground && !next) retry = setTimeout(update, 200);
    if (visible !== next) {
      visible = next;
      onChange(next);
    }
  };
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.target !== element) continue;
      inView = entry.isIntersecting && entry.intersectionRatio >= .5;
      update();
    }
  }, { threshold: [0, .5] });
  observer.observe(element);
  document.addEventListener('visibilitychange', update);
  return () => {
    active = false;
    observer.disconnect();
    document.removeEventListener('visibilitychange', update);
    update();
  };
}

export interface MediaExperience {
  kind: 'image' | 'video' | 'audio' | 'motion';
  experienceId?: string;
  id: string;
  version: string;
  studio: V2Studio;
  /** Compared with the player source locally. Never sent to analytics. */
  src: string;
}

export function libraryMediaExperience(
  asset: Pick<LibraryAsset, 'id' | 'modality'>,
  version: Pick<AssetVersion, 'id' | 'source' | 'project'>,
  studio: V2Studio = 'none',
): MediaExperience | undefined {
  if (!asset.id || !version.id || asset.modality === '3d') return;
  const src = assetMediaUrl(asset.id, version.id);
  if (version.source === 'generated') return { kind: asset.modality, id: asset.id, version: version.id, studio, src };
  // Motion milestones are keyed by project and completed export job, not asset version or edit revision.
  if (asset.modality === 'video' && version.source === 'render' && version.project?.id && version.project.exportJobId) {
    return { kind: 'motion', id: version.project.id, version: version.project.exportJobId, studio, src };
  }
}

export function agentMediaExperience(
  artifact: Pick<SuperAgentArtifact, 'kind' | 'assetId' | 'versionId' | 'projectId' | 'jobId'>,
): MediaExperience | undefined {
  const { kind, assetId, versionId, projectId, jobId } = artifact;
  if (kind === 'motion-export' && projectId && jobId) {
    return { kind: 'motion', id: projectId, version: jobId, studio: 'super_agent', src: `/motion-api/exports/${encodeURIComponent(jobId)}/view` };
  }
  if (!assetId || !versionId) return;
  const modality = kind === 'asset-image' ? 'image' : kind === 'asset-video' ? 'video' : kind === 'asset-audio' ? 'audio' : undefined;
  if (modality) return { kind: modality, id: assetId, version: versionId, studio: 'super_agent', src: assetMediaUrl(assetId, versionId) };
}

type Viewer = HTMLImageElement | HTMLMediaElement;

export function observeMediaExperience(
  element: Viewer,
  target: MediaExperience,
  dock?: { surface: Element; consumePlayRequest: () => boolean },
): () => void {
  const surface = dock?.surface ?? element;
  const { kind, id, version, studio, src } = target;
  let reported = false;
  let visible = false;
  const matches = () => element.isConnected && element.getAttribute('src') === src;
  const report = () => {
    if (reported || !visible || !matches() || document.visibilityState !== 'visible' || !globalThis.crypto?.randomUUID) return;
    if (surface.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) return;
    reported = true;
    trackV2ArtifactExperienced({
      experience_id: target.experienceId ?? crypto.randomUUID(), artifact_kind: kind, artifact_id: id, version_id: version,
      evidence: kind === 'image' ? 'visible' : 'played',
    }, { studio, workType: kind === 'image' ? 'design' : kind === 'audio' ? 'other' : 'motion' });
  };
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  if (element instanceof HTMLImageElement) {
    if (kind !== 'image' || !element.decode) return () => {};
    let decoded = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      if (decoded && visible && !reported) timer = setTimeout(report, 1000);
    };
    const decode = async () => {
      if (!matches() || !element.naturalWidth) return;
      try { await element.decode(); } catch { return; }
      if (!listeners.signal.aborted && matches()) {
        decoded = true;
        schedule();
      }
    };
    element.addEventListener('load', decode, options);
    element.addEventListener('error', () => { decoded = false; schedule(); }, options);
    if (element.complete) void decode();
    const detach = observeForegroundVisibility(surface, next => { visible = next; schedule(); });
    return () => { listeners.abort(); detach(); clearTimeout(timer); };
  }

  // The native controls may autoplay on mount. Only a fresh interaction with the paused
  // player can arm the next play event. The sound dock has separate explicit controls.
  let gestureAt = -Infinity;
  let manual = false;
  let playing = false;
  let last = NaN;
  const gesture = (event: Event) => {
    if (!event.isTrusted || !element.paused || !visible) return;
    // Chromium keeps pointer events inside native controls. A trusted focus transfer
    // while the media control is physically pressed excludes modal autofocus.
    if (event.type === 'focusin' && !(element.controls && document.activeElement === element
      && navigator.userActivation?.isActive && element.matches(':active'))) return;
    if (event instanceof KeyboardEvent && ![' ', 'Enter', 'k', 'K'].includes(event.key)) return;
    gestureAt = performance.now();
  };
  const reset = () => { gestureAt = -Infinity; manual = false; playing = false; last = NaN; };
  const sample = () => { last = element.currentTime; };
  if (!dock) {
    element.addEventListener('focusin', gesture, options);
    element.addEventListener('pointerdown', gesture, { ...options, capture: true });
    element.addEventListener('keydown', gesture, { ...options, capture: true });
  }
  element.addEventListener('play', () => {
    manual = dock ? dock.consumePlayRequest() : performance.now() - gestureAt <= 1000;
    gestureAt = -Infinity;
  }, options);
  element.addEventListener('playing', () => { playing = true; sample(); }, options);
  element.addEventListener('seeking', () => {
    if (element.paused) gestureAt = -Infinity;
    last = NaN;
  }, options);
  element.addEventListener('seeked', sample, options);
  element.addEventListener('volumechange', () => {
    gestureAt = -Infinity;
    sample();
  }, options);
  for (const event of ['pause', 'error', 'emptied', 'ended']) element.addEventListener(event, reset, options);
  element.addEventListener('timeupdate', () => {
    if (manual && playing && visible && !element.paused && !element.seeking && element.currentTime > last
      && (kind !== 'audio' || (!element.muted && element.volume > 0))) report();
    sample();
  }, options);
  const detach = observeForegroundVisibility(surface, next => {
    visible = next;
    if (!next) reset();
    else sample();
  });
  return () => { listeners.abort(); detach(); };
}

/** Stable across unrelated renders, including incremental Agent output and audio time updates. */
export function useMediaExperience(target?: MediaExperience, experienceId?: string) {
  const { kind, id, version, src, studio } = target ?? {};
  return useCallback((node: Viewer | null) => {
    if (node && kind && id && version && src && studio) return observeMediaExperience(node, { kind, id, version, src, studio, experienceId });
  }, [kind, id, version, src, studio, experienceId]);
}


/** Custom players hide their audio element and issue play() from separate buttons. A play
 * request is valid only for the chosen source, and never for automatic mount playback. */
export function useManualAudioExperience(audioRef: RefObject<HTMLAudioElement | null>, target?: MediaExperience) {
  const requestedSrc = useRef('');
  const { kind, id, version, src, studio } = target ?? {};
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio?.parentElement || kind !== 'audio' || !id || !version || !src || !studio) return;
    return observeMediaExperience(audio, { kind, id, version, src, studio }, {
      surface: audio.parentElement,
      consumePlayRequest: () => {
        const requested = requestedSrc.current;
        requestedSrc.current = '';
        return requested === src;
      },
    });
  }, [audioRef, kind, id, version, src, studio]);
  return useCallback((source: string) => {
    requestedSrc.current = navigator.userActivation?.isActive ? source : '';
  }, []);
}
