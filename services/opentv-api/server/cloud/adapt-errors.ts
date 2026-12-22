// BullMQ carries the error message across workers, not custom error properties.
// Never store or disclose upstream text, URLs, response bodies or stderr.
const downloads = new Set([
  'DOWNLOAD_FAILED', 'DOWNLOAD_TIMEOUT', 'VIDEO_RESTRICTED', 'VIDEO_GONE', 'VIDEO_UNSUPPORTED',
  'MEDIA_TOO_LARGE', 'UNSAFE_URL', 'YT_DLP_REQUIRED', 'INVALID_MEDIA',
]);

export function downloadCode(error: unknown, signal: AbortSignal) {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  if (typeof code === 'string' && downloads.has(code)) return code;
  if (signal.reason?.name === 'TimeoutError' || code === 'ETIMEDOUT' ||
      (error instanceof Error && error.name === 'TimeoutError')) return 'DOWNLOAD_TIMEOUT';
  if (error instanceof Error) {
    if (error.message === 'EXTERNAL_SITE_UNSUPPORTED') return 'VIDEO_UNSUPPORTED';
    if (error.message === 'Media too large') return 'MEDIA_TOO_LARGE';
    if (error.message === 'UNSAFE_URL') return 'UNSAFE_URL';
  }
  return 'DOWNLOAD_FAILED';
}

const ADAPT_FAILURE_MESSAGES = new Set([
  'Adapt generation rejected',
  'Adapt output truncated',
  'Invalid adaptation completion stream',
  'Incomplete adaptation completion stream',
  'Adapt completion stream too large',
  'Invalid adaptation JSON output',
  'Invalid suggestions',
]);

export function adaptErrorCode(value: unknown) {
  if (typeof value !== 'string') return undefined;
  if (value === 'MODEL_TIMEOUT' || value === 'INSUFFICIENT_BALANCE' || value === 'ADAPT_ANALYSIS_FAILED' || downloads.has(value)) {
    return value;
  }
  if (ADAPT_FAILURE_MESSAGES.has(value)) return 'ADAPT_ANALYSIS_FAILED';
  return undefined;
}

export const adaptErrorKey = (workspace: string, job: string) => 'tv:adapt:error:' + JSON.stringify([workspace, job]);

// PG owns the terminal state. A missing, unavailable or slow hint store must
// never prevent the transition or prevent a client from seeing that state.
export async function tryHint<T>(request: () => Promise<T>) {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([request(), new Promise<undefined>(resolve => {
      timer = setTimeout(() => resolve(undefined), 250);
    })]);
  } catch { return undefined; }
  finally { clearTimeout(timer); }
}
