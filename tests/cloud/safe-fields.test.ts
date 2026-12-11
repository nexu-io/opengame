// What may be logged or reported about a failure (OPEND-6849): plain IDs and known codes as they are, credentials,
// e-mail addresses, URLs and free text never.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseConfig } from '../../src/infra/config.ts';
import { createLogger } from '../../src/infra/logger.ts';
import { createCloudNodeLens, lensLogContextProvider } from '../../src/infra/node-lens.ts';
import {
  redactSensitiveId,
  redactedId,
  safeCode,
  safeCorrelationId,
  safeErrorSummary,
  safeLogDetail,
  safeStackFrames,
} from '../../src/observability/safe-fields.ts';
import { PILOT_LOG_CODES } from '../../src/observability/pilot-log-codes.ts';

const PROMPT = 'PRIVATE-PROMPT-6849 hide the key under level 3';
const GRANT = `amr-grant-${'g'.repeat(43)}`;
const TICKET = `amr-tmp-${'t'.repeat(40)}`;
const JWT = `eyJ${'a'.repeat(20)}.${'b'.repeat(20)}.${'c'.repeat(20)}`;
const SIGNATURE = 'SIG6849SIGNATUREVALUE';
const COOKIE = 'Cookie: session=QA_SESSION_MARKER';
/** Files that exist here, for frames that point at code; a pasted frame points at a file that does not. */
const GATEWAY_URL = new URL('../../gateway/super-agent.ts', import.meta.url).href;
const GATEWAY_PATH = fileURLToPath(GATEWAY_URL);
const PASTED_FRAME = '    at onClick (/srv/client/PASTED_FRAME_6849.js:10:20)';
const PLAIN_IDS = [
  'og-turn:7d1c2a90-4a0e-4b7c-9f1e-2c3d4e5f6a7b:req-1',
  '7d1c2a90-4a0e-4b7c-9f1e-2c3d4e5f6a7b',
  's-1',
  'req_turn_6849',
  'turn_0123456789abcdef',
  'task-123456789',
];

describe('safe log and report fields (OPEND-6849)', () => {
  it('keeps plain IDs, with colons, as they are and replaces anything sensitive or malformed by a stable hash', () => {
    for (const id of PLAIN_IDS) {
      assert.equal(safeCorrelationId(id), id, id);
      assert.equal(redactSensitiveId(id), id, id);
    }
    assert.equal(safeCorrelationId(42), '42');
    assert.equal(safeCorrelationId(undefined), undefined);
    assert.equal(safeCorrelationId(''), undefined);

    const sensitive = [
      GRANT, TICKET, JWT, `og-turn:chat-1:${GRANT}`, 'someone@example.com', 'https://example.com/x', 'sk-live_abcdefgh123',
      `ghp_${'x'.repeat(30)}`, `AKIA${'A'.repeat(16)}`,
    ];
    for (const value of sensitive) {
      assert.match(String(safeCorrelationId(value)), /^redacted:[0-9a-f]{16}$/, value);
      assert.equal(safeCorrelationId(value), redactedId(value), 'the same value always gives the same hash');
      assert.equal(redactSensitiveId(value), redactedId(value), value);
    }
    assert.notEqual(redactedId(GRANT), redactedId(TICKET));
    for (const malformed of [`chat with ${PROMPT}`, 'x'.repeat(300), 'a\nb']) {
      assert.match(String(safeCorrelationId(malformed)), /^redacted:[0-9a-f]{16}$/);
    }
    // A header can hold anything: whatever is not a plain ID is only a hash.
    for (const value of [COOKIE, 'has spaces but no secret', 'a=b;c=d']) {
      assert.equal(redactSensitiveId(value), redactedId(value), value);
    }
  });

  it('keeps short lower-case codes and drops free text and credentials', () => {
    assert.equal(safeCode('MODEL_ERROR'), 'model_error');
    assert.equal(safeCode('57P01'), '57p01');
    assert.equal(safeCode('upstream_unavailable'), 'upstream_unavailable');
    for (const value of [PROMPT, `${PROMPT} ${GRANT}`, GRANT.replaceAll('-', '_'), 'sk_live_abcdefgh', 'x'.repeat(65), 42]) {
      assert.equal(safeCode(value), undefined, String(value));
    }
  });

  it('reduces an error to its name and code, and its stack to frames that point at code here', () => {
    const error = Object.assign(new Error(`Failing row contains (${PROMPT}, ${GRANT})\nCookie: session=COOKIE-6849`), { code: '23505' });
    error.stack = [
      `Error: Failing row contains (${PROMPT}, ${GRANT})`,
      'Cookie: session=COOKIE-6849',
      `    at saveChat (${GATEWAY_URL}?v=QUERY6849:10:5)`,
      `    at uploadObject (https://bucket.example.test/object?X-Amz-Signature=${SIGNATURE}:1:2)`,
      `    at withGrant (${GATEWAY_PATH}:3:4) ${GRANT}`,
      '    at node:internal/process/task_queues:95:5',
      `    at async persist (${GATEWAY_PATH}:20:7)`,
      PASTED_FRAME,
      '    at async Promise.all (index 0)',
    ].join('\n');
    assert.deepEqual(safeErrorSummary(error), { errorName: 'Error', errorCode: '23505' });
    assert.deepEqual(safeErrorSummary('just text'), {});
    assert.deepEqual(safeStackFrames(error), [
      `    at saveChat (${GATEWAY_URL}:10:5)`,
      '    at node:internal/process/task_queues:95:5',
      `    at async persist (${GATEWAY_PATH}:20:7)`,
      '    at async Promise.all (index 0)',
    ], 'a frame at a file that is not here is left out');
    assert.deepEqual(safeStackFrames('not an error'), []);
  });

  it('keeps an error code only from a known set or when Node or PostgreSQL set it', () => {
    const coded = (code: unknown, name = 'Error') => Object.assign(new Error('x'), { code, name });
    assert.equal(safeErrorSummary(coded('ECONNRESET')).errorCode, 'econnreset');
    assert.equal(safeErrorSummary(coded('UND_ERR_SOCKET')).errorCode, 'und_err_socket');
    assert.equal(safeErrorSummary(coded('57P01')).errorCode, '57p01');
    assert.equal(safeErrorSummary(coded('rate_limited', 'SdkError'), PILOT_LOG_CODES).errorCode, 'rate_limited');
    assert.deepEqual(safeErrorSummary(coded('transport', 'SdkError'), PILOT_LOG_CODES), { errorName: 'SdkError', errorCode: 'transport' });
    // A code is never kept for its shape: a remote service can answer any code.
    for (const code of ['lilac_lighthouse', 'ELILAC', 'ERR_LILAC_LIGHTHOUSE', 'rate_limited', PROMPT, GRANT, 42]) {
      assert.equal(safeErrorSummary(coded(code)).errorCode, 'other', String(code));
    }
    assert.equal(safeErrorSummary(coded('lilac_lighthouse', 'SdkError'), PILOT_LOG_CODES).errorCode, 'other');
    assert.equal(safeErrorSummary(new Error('no code')).errorCode, undefined);
  });

  it('never takes a frame from the error message, even one that spans lines and starts with at', () => {
    // The message's last line is a well-formed frame: only cutting the message off keeps it out.
    const prompt = 'Build a space game\n  at dawn the silver comet rises\n    at fake (/app/PRIVATE-FRAME.ts:1:2)';
    const native = new Error(`Failing row contains:\n${prompt}`);
    const frames = safeStackFrames(native);
    assert.ok(frames.length > 0, 'the frames of the code are kept');
    assert.ok(frames.every(frame => /^ {4}at /.test(frame)));
    assert.ok(frames.some(frame => frame.includes('safe-fields.test.ts')), 'the frame that built the error is kept');
    for (const text of ['silver comet', 'PRIVATE-FRAME', 'space game']) {
      assert.ok(!frames.join('\n').includes(text), text);
    }

    // The name was set after the stack was taken.
    class StoreError extends Error {
      constructor(message: string) { super(message); this.name = 'StoreError'; }
    }
    const renamed = new StoreError(`Failing row contains:\n${prompt}`);
    for (const text of ['silver comet', 'PRIVATE-FRAME']) assert.ok(!safeStackFrames(renamed).join('\n').includes(text), text);

    // The stack was read, then the message changed: where the old message ends cannot be known, so no frame is kept.
    const rewritten = new Error(`Failing row contains:\n${prompt}\n${PASTED_FRAME}`);
    void rewritten.stack;
    rewritten.message = 'store unavailable';
    assert.deepEqual(safeStackFrames(rewritten), []);
    rewritten.message = '';
    assert.deepEqual(safeStackFrames(rewritten), []);

    // The message changed before the stack was first read: V8 writes the new one, and the frames are kept.
    const unread = new Error(`Failing row contains:\n${prompt}`);
    unread.message = 'store unavailable';
    assert.ok(safeStackFrames(unread).some(frame => frame.includes('safe-fields.test.ts')));

    // The stack was read, then the message was cut to its first line: the rest of the old message looks like frames,
    // but a frame pasted from elsewhere points at a file that is not here.
    const cut = new Error(`store unavailable\n${PASTED_FRAME}`);
    void cut.stack;
    cut.message = 'store unavailable';
    const cutFrames = safeStackFrames(cut);
    assert.ok(cutFrames.some(frame => frame.includes('safe-fields.test.ts')), 'the frames of the code are kept');
    assert.ok(!cutFrames.join('\n').includes('PASTED_FRAME'));

    // A frame V8 does not write is left out.
    const odd = new Error('x');
    odd.stack = ['Error: x', '    at dawn the silver comet rises', '    at f (relative/path.ts:1:2)', `    at g (${GATEWAY_PATH}:1:2) trailing`].join('\n');
    assert.deepEqual(safeStackFrames(odd), []);
  });

  it('reduces a service log line to IDs, known codes, error names and codes, never error text', () => {
    const detail = safeLogDetail({
      chatId: 'chat-1',
      requestId: `og-turn:chat-1:${GRANT}`,
      sessionId: 's-1',
      reason: `${PROMPT} ${GRANT}`,
      state: 'failed',
      code: 'not_found',
      cancel: 'gone',
      error: `stream failed with Cookie: session=COOKIE-6849 at https://pilot.example.test/v1/x?sig=${SIGNATURE} for ${GRANT}`,
      after: '12',
      attempt: 2,
      retried: true,
      nested: { prompt: PROMPT },
      missing: undefined,
    }, PILOT_LOG_CODES);
    assert.equal(detail.chatId, 'chat-1');
    assert.equal(detail.requestId, redactedId(`og-turn:chat-1:${GRANT}`));
    assert.equal(detail.sessionId, 's-1');
    assert.deepEqual([detail.reason, detail.state, detail.code, detail.cancel], ['other', 'failed', 'not_found', 'gone']);
    assert.deepEqual([detail.after, detail.attempt, detail.retried], ['12', 2, true]);
    assert.equal('nested' in detail, false);
    assert.equal('missing' in detail, false);
    assert.match(String(detail.error), /^redacted:[0-9a-f]{16}$/, 'error text is only a hash');
    const text = JSON.stringify(detail);
    for (const secret of [PROMPT, GRANT, 'COOKIE-6849', SIGNATURE, 'stream failed']) assert.ok(!text.includes(secret), secret);

    // A reason is kept only when Pilot is known to send it, whatever it looks like.
    assert.equal(safeLogDetail({ reason: 'model_not_found' }, PILOT_LOG_CODES).reason, 'model_not_found');
    assert.equal(safeLogDetail({ reason: 'lilac_lighthouse' }, PILOT_LOG_CODES).reason, 'other');
    assert.equal(safeLogDetail({ code: 'lilac_lighthouse', state: 'lilac', cancel: 'lilac' }, PILOT_LOG_CODES).code, 'other');

    // An error is logged as its name and code.
    const streamError = Object.assign(new Error(`stream broke while answering ${PROMPT}`), { code: 'transport', name: 'SdkError' });
    assert.deepEqual(safeLogDetail({ sessionId: 's-1', error: streamError }, PILOT_LOG_CODES), { sessionId: 's-1', errorName: 'SdkError', errorCode: 'transport' });
    assert.deepEqual(safeLogDetail({ error: new TypeError(PROMPT) }, PILOT_LOG_CODES), { errorName: 'TypeError' });
    assert.deepEqual(safeLogDetail(undefined, PILOT_LOG_CODES), {});
  });

  it('logs request and session IDs from Lens as they are when they are plain IDs, and only as a hash otherwise (API and workers)', () => {
    const config = parseConfig({
      NODE_ENV: 'test',
      WORKER_ROLE: 'api',
      AUTH_MODE: 'dev',
      MODEL_GATEWAY_MODE: 'mock',
      DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5432/openmotion',
      REDIS_URL: 'redis://127.0.0.1:6379',
      S3_ENDPOINT: 'http://127.0.0.1:9000',
      S3_BUCKET: 'openmotion',
    });
    const plain = 'og-turn:7d1c2a90-4a0e-4b7c-9f1e-2c3d4e5f6a7b:req-1';
    const cases: Array<[string, string, string, string]> = [
      // request ID, session ID, what is logged for each
      [plain, 'sess_6849', plain, 'sess_6849'],
      [GRANT, JWT, redactedId(GRANT), redactedId(JWT)],
      [COOKIE, COOKIE, redactedId(COOKIE), redactedId(COOKIE)],
    ];
    for (const role of ['api', 'worker-media', 'worker-render'] as const) {
      const lens = createCloudNodeLens({ role, config, version: 'test' });
      const lines: string[] = [];
      const logger = createLogger({ contextProvider: lensLogContextProvider(lens), sink: (_level, line) => { lines.push(line); } });
      for (const [requestId, sessionId, loggedRequest, loggedSession] of cases) {
        lens.withContext({ requestId, sessionId }, () => logger.info('worker step', { jobId: 'job-1' }));
        const line = JSON.parse(lines.at(-1)!);
        assert.deepEqual([line.request_id, line.session_id], [loggedRequest, loggedSession], `${role}: ${requestId}`);
        assert.ok(line.trace_id, `${role}: the trace is still there`);
      }
      const text = lines.join('\n');
      for (const secret of ['QA_SESSION_MARKER', 'Cookie', GRANT, JWT]) assert.ok(!text.includes(secret), `${role}: ${secret.slice(0, 16)}…`);
      assert.ok(text.includes(plain), `${role}: a plain og-turn ID is logged as it is`);
    }
  });
});
