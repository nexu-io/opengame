import { buildBrowserTrackingRuntimeConfig } from '../../../../shared/tracking-runtime-config.ts';

export function v2RuntimeConfig(overrides: Partial<Parameters<typeof buildBrowserTrackingRuntimeConfig>[0]> = {}) {
  return buildBrowserTrackingRuntimeConfig({
    posthogEnabled: true,
    allowlistEnabled: true,
    protocol: 'v2',
    env: 'test',
    surface: 'cloud_web',
    appVersion: '2.0.0',
    appCommit: '1234567',
    testRunId: '55555555-5555-4555-8555-555555555555',
    ...overrides,
  });
}
