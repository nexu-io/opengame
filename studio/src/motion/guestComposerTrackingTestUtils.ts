import { onTestFinished, vi } from 'vitest';
import { buildBrowserTrackingRuntimeConfig } from '../../../shared/tracking-runtime-config';
import { configureTrackingV2, flushTrackingV2, resetTrackingV2ForTests, type V2ClientPacket } from './trackingV2';

/** Capture the serialized guest events after client validation, normalization and deduplication. */
export function captureGuestComposerEvents() {
  const endpoint = '/test/guest-composer-events';
  const packets: V2ClientPacket[] = [];
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (url !== endpoint) return Response.json({ state: 'signed-out' });
    const { events } = JSON.parse(String(init?.body)) as { events: V2ClientPacket[] };
    packets.push(...events);
    return Response.json({ accepted: true, acceptedCount: events.length });
  });
  onTestFinished(() => {
    resetTrackingV2ForTests();
    transport.mockRestore();
  });
  configureTrackingV2(buildBrowserTrackingRuntimeConfig({
    protocol: 'v2', env: 'test', surface: 'cloud_web', appVersion: '2.0.0', appCommit: '1234567',
    posthogEnabled: true, allowlistEnabled: true,
  }), { endpoint });
  return async () => {
    await flushTrackingV2();
    return packets.filter(packet => packet.properties.area === 'composer');
  };
}
