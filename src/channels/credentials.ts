import { CloudError } from '../contracts/errors.ts';
import { getChannelAdapter } from './adapters/index.ts';
import { CREDENTIAL_ERROR, type DecryptedChannel } from './types.ts';

export function validCredentialFormat({ platform, credentials }: DecryptedChannel): boolean {
  const { appId, appSecret, botToken, appToken } = credentials;
  const valid = (value?: string): value is string => typeof value === 'string' && value.length > 0
    && value.length <= 4096 && !/\s/.test(value);
  if (platform === 'feishu') {
    // App IDs have a prefix, but their suffix is not necessarily a fixed-length hex string.
    return valid(appId) && /^cli_[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(appId) && valid(appSecret);
  }
  return valid(botToken) && (platform !== 'slack' || valid(appToken));
}

export async function verifyChannelCredentials(channel: DecryptedChannel, fetchImpl: typeof fetch) {
  if (!validCredentialFormat(channel)) {
    throw new CloudError('INVALID_ARGUMENT', CREDENTIAL_ERROR, { status: 400 });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const probe = getChannelAdapter(channel.platform).testConnection(channel, (url, init) =>
      fetchImpl(url, { ...init, redirect: 'error', signal: controller.signal }));
    const result = await Promise.race([
      probe,
      new Promise<null>((resolve) => controller.signal.addEventListener('abort', () => resolve(null), { once: true })),
    ]).catch(() => {
      throw new CloudError('SERVICE_UNAVAILABLE', 'Channel verification failed.', { status: 503 });
    });
    if (result?.ok) return result.botIdentity ?? null;
    if (result?.errorCode && [
      'FEISHU_INVALID_CREDENTIALS', 'DISCORD_INVALID_TOKEN', 'SLACK_BOT_TOKEN_INVALID', 'SLACK_APP_TOKEN_INVALID',
    ].includes(result.errorCode)) {
      throw new CloudError('INVALID_ARGUMENT', CREDENTIAL_ERROR, { status: 400 });
    }
    throw new CloudError('SERVICE_UNAVAILABLE', 'Channel verification failed.', { status: 503 });
  } finally {
    clearTimeout(timeout);
  }
}
