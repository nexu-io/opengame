import { act } from 'react';
import { expect, onTestFinished, vi } from 'vitest';
import { buildBrowserTrackingRuntimeConfig } from '../../../shared/tracking-runtime-config';
import { setCachedCloudDisklessMode } from '../utils/cloudRuntime';
import { configureTrackingV2, flushTrackingV2, resetTrackingV2ForTests, setTrackingV2SessionIdentity, type V2ClientPacket } from './trackingV2';

export const assetId = 'feda6965-c6e1-447f-9544-13d07d275d0b';
export const versionId = 'd1bb2c0d-bf0f-4837-bddd-36bec5c6899f';
export const priorVersionId = 'a37df7e4-8f8c-424d-8fca-b36ac604ed88';

/** Real viewer -> Tracking v2 SDK -> in-memory transport. Layout, decoding and playback are simulated. */
export function captureExperiences() {
  const accountId = '9e3bed69-956a-473d-be7c-45d6159c2430';
  const workspaceId = '480f0564-bd7e-4227-a04b-d92da9b541cf';
  const testRunId = 'ec6ed15a-72f2-4247-b0e4-b3ce16245e91';
  const requests: Array<{ events: V2ClientPacket[] }> = [];
  const observers = new Map<Element, IntersectionObserverCallback>();
  class Observer {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(target: Element) { observers.set(target, this.callback); }
    unobserve(target: Element) { observers.delete(target); }
    disconnect() { for (const [element, cb] of observers) if (cb === this.callback) observers.delete(element); }
  }
  vi.stubGlobal('IntersectionObserver', Observer);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/motion-api/tracking') requests.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true, games: [] });
  });
  setCachedCloudDisklessMode(true);
  resetTrackingV2ForTests();
  configureTrackingV2(buildBrowserTrackingRuntimeConfig({
    posthogEnabled: true, allowlistEnabled: true, protocol: 'v2', env: 'test',
    surface: 'cloud_web', appVersion: '2.0.0', appCommit: '1234567', testRunId,
  }));
  setTrackingV2SessionIdentity({ signedIn: true, accountId, workspaceId });
  onTestFinished(() => {
    setCachedCloudDisklessMode(null);
    resetTrackingV2ForTests();
    vi.unstubAllGlobals();
  });
  function show(target: Element) {
    const callback = observers.get(target);
    expect(callback).toBeDefined();
    callback!([{ target, isIntersecting: true, intersectionRatio: .5 } as IntersectionObserverEntry], {} as IntersectionObserver);
  }
  return {
    show,
    async decode(image: HTMLImageElement) {
      show(image);
      Object.defineProperties(image, { decode: { value: async () => {} }, naturalWidth: { value: 640 } });
      await act(async () => { image.dispatchEvent(new Event('load')); });
    },
    play(media: HTMLMediaElement, manual = true) {
      let paused = true;
      let position = 0;
      Object.defineProperties(media, {
        paused: { configurable: true, get: () => paused },
        currentTime: { configurable: true, get: () => position },
      });
      media.dispatchEvent(new Event('pause'));
      if (manual) {
        const event = new Event('pointerdown');
        Object.defineProperty(event, 'isTrusted', { value: true });
        media.dispatchEvent(event);
      }
      paused = false;
      media.dispatchEvent(new Event('play'));
      media.dispatchEvent(new Event('playing'));
      position = .3;
      media.dispatchEvent(new Event('timeupdate'));
    },
    async read() {
      await flushTrackingV2();
      const reports = requests.flatMap(request => request.events.filter(event => event.event_name === 'artifact_experienced').map(event => {
        expect(request).toMatchObject({ expected_authenticated: true, expected_account_id: accountId, expected_workspace_id: workspaceId });
        expect(event).toMatchObject({ emitter: 'client', surface: 'cloud_web', test_run_id: testRunId });
        expect(Object.keys(event.properties).sort()).toEqual(['artifact_id', 'artifact_kind', 'evidence', 'experience_id', 'version_id']);
        return event.properties;
      }));
      return reports;
    },
  };
}
