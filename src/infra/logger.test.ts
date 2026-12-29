import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLogger, redactValue } from './logger.ts';

test('worker logs expose only exact error classifications', () => {
  const marker = 'PRIVATE_MARKER';
  let raw = '';
  const logger = createLogger({ sink: (_, line) => { raw = line; } });
  for (const code of ['provider_error', 'tier_limit_exceeded', 'rate_limited', 'insufficient_balance', 'STORAGE_ERROR']) {
    const error = {
      code, name: code === 'STORAGE_ERROR' ? 'CloudError' : marker,
      message: marker, stack: marker, cause: { prompt: marker, toolOutput: marker },
      authorization: 'Bearer ' + marker, details: [{ token: marker }],
    };
    logger.error('Job failure', { error });
    assert.deepEqual(JSON.parse(raw).error, code === 'STORAGE_ERROR' ? { name: 'CloudError', code } : { code });
    assert.ok(!raw.includes(marker));
  }
});

test('untrusted errors cannot supply additional fields or near matches', () => {
  for (const error of [
    'raw error', null, new Error('raw error'), { code: 'PROVIDER_ERROR' },
    { name: 'CloudError ', code: 'provider_error\n' }, { code: ['rate_limited'] },
    { get code() { throw new Error('must not evaluate getters'); } },
  ]) {
    assert.deepEqual(redactValue({ error }), { error: '[REDACTED]' });
  }
  const err = Object.assign(new Error('raw error'), { name: 'CloudError', code: 'private' });
  assert.deepEqual(redactValue({ nested: [{ err }] }), { nested: [{ err: { name: 'CloudError' } }] });
});
