import type { GenerationJob } from '../../../shared/gateway';

export function formatGenerationJobError(
  error: string | undefined,
  t: (key: string) => string,
): string | undefined {
  if (!error) return undefined;
  if (error.startsWith('SAVE_NOT_AVAILABLE:')) {
    return t('The retained files are missing, changed or unreadable. Saving cannot be retried. No new generation was requested.');
  }
  if (error.startsWith('CODEX_IMAGE_PROXY_AUTH_REQUIRED:')) {
    return t('The local Codex proxy requires its own authentication. In Codex settings, select the configured proxy provider and check its endpoint and credentials. Signing in again alone will not fix a missing proxy key. Your original asset is unchanged; no automatic retry was made.');
  }
  if (error.startsWith('CODEX_IMAGE_AUTH_REQUIRED:')) {
    return t('The configured Codex image service rejected authorization. Check the active provider, endpoint and authentication in Codex settings; sign in again only if your account session has expired. Your original asset is unchanged; no automatic retry was made.');
  }
  if (error.startsWith('ASSET_MEDIA_RUNTIME_NOT_READY:')) {
    return t('Local media components are unavailable. Prepare or repair this installation, then submit again. No model request was made; your original asset is unchanged.');
  }
  return t(error);
}

export function jobErrorCode(job: Pick<GenerationJob, 'errorCode' | 'result'>): string | undefined {
  if (typeof job.errorCode === 'string' && job.errorCode.trim()) return job.errorCode.trim().toLowerCase();
  const err = job.result && typeof job.result === 'object' && !Array.isArray(job.result)
    ? (job.result as { error?: unknown }).error
    : undefined;
  if (err && typeof err === 'object' && !Array.isArray(err)) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string' && code.trim()) return code.trim().toLowerCase();
  }
  return undefined;
}
