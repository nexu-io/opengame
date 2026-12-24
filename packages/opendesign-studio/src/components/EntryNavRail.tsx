// Workspace console URL helper used by CloudWorkspaceSwitcher.
export function teamConsoleUrl(base: string | null | undefined, path = ''): string | null {
  if (!base?.trim()) return null;
  try {
    const url = new URL(path, base.endsWith('/') ? base : `${base}/`);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}
