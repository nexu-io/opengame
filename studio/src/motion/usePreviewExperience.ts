import { useEffect, useRef, type RefObject } from 'react';
import type { V2Studio, V2WorkType } from '../../../tracking/v2/enums';
import { observeForegroundVisibility } from './artifactExperience';
import { trackV2ArtifactExperienced } from './trackingV2';

export interface VersionedPreview {
  kind: 'game' | 'design';
  id: string;
  revision: string;
  token: string;
  studio: V2Studio;
  workType: V2WorkType;
}

/** A loaded iframe and an input alone are insufficient. The pinned document has to respond. */
export function observePreviewExperience(frame: HTMLIFrameElement, target: VersionedPreview, report: () => void) {
  let visible = false;
  let observed = false;
  const unobserve = observeForegroundVisibility(frame, value => { visible = value; });
  const origin = frame.sandbox.contains('allow-same-origin') ? new URL(frame.src, location.href).origin : 'null';
  const onMessage = (event: MessageEvent) => {
    if (observed || !visible || !event.isTrusted || !frame.isConnected || document.activeElement !== frame ||
        !navigator.userActivation?.isActive || document.visibilityState !== 'visible') return;
    if (!event.source || event.source !== frame.contentWindow || event.origin !== origin) return;
    const data = event.data;
    if (data?.type !== 'om:preview-responded' || data.token !== target.token || data.revision !== target.revision) return;
    observed = true;
    report();
  };
  window.addEventListener('message', onMessage);
  return () => {
    window.removeEventListener('message', onMessage);
    unobserve();
  };
}

export function usePreviewExperience(
  frameRef: RefObject<HTMLIFrameElement | null>, identity: string, target?: VersionedPreview,
) {
  const { id, kind, revision, token, studio, workType } = target ?? {};
  const reported = useRef<HTMLIFrameElement | null>(null);
  useEffect(() => {
    const frame = frameRef.current;
    if (!id || !kind || !revision || !token || !studio || !workType || !frame || !frame.hasAttribute('src') ||
        frame === reported.current || !globalThis.crypto?.randomUUID) return;
    return observePreviewExperience(frame, { id, kind, revision, token, studio, workType }, () => {
      if (frame !== frameRef.current) return;
      reported.current = frame;
      trackV2ArtifactExperienced({
        experience_id: crypto.randomUUID(), artifact_kind: kind, artifact_id: id, version_id: revision, evidence: 'interacted',
      }, { studio, workType });
    });
  }, [frameRef, identity, id, kind, revision, token, studio, workType]);
}
