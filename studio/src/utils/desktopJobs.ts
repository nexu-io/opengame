export type State = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
export type Report = { jobId: string; state: State; seq: number; progress?: number };
type Bridge = { report(input: Report): Promise<{ ok: boolean; data?: null; error?: { retryable: boolean } }> };

export function desktopJobsBridge() {
  try {
    if (typeof window === 'undefined' || window.top !== window) return;
    const host = (window as Window & { odJobsV1?: Bridge }).odJobsV1;
    if (typeof host?.report === 'function') return host;
  } catch { /* Optional desktop capability. */ }
}

// Scripted user previews must not share the editor's origin when it has a desktop bridge.
export function previewSandbox(url: string | null | undefined, permissions: string) {
  if (!desktopJobsBridge()) return permissions;
  try {
    const target = new URL(url || 'about:blank', window.location.href);
    if (/^https?:$/.test(target.protocol) && target.origin !== window.location.origin) return permissions;
  } catch { /* Keep invalid or unresolved sources opaque. */ }
  return permissions.split(' ').filter(token => token !== 'allow-same-origin').join(' ');
}
