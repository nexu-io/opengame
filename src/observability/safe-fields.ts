/**
 * What may go into logs, Lens and metrics about a failure without carrying what a person typed, a credential or a
 * signed address (OPEND-6849).
 *
 * Free text is never kept, not even redacted: an error's message can quote the conversation. An ID is kept when it
 * looks like an ID and holds no credential, e-mail address or URL; otherwise it becomes `redacted:` and the first 16
 * hex digits of its SHA-256, so the field still says one was there and lines that carry the same value can be matched,
 * without the value. A code is kept only when it is in a known set, or is one Node, undici or PostgreSQL set. A stack
 * frame is rebuilt from the frame's function name and code location, only from the part of the stack after the
 * error's message and only when where that message ends is certain, and only when it points at code on this machine.
 * Errors are reduced to their name and code.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ID_PATTERN = /^[\w.:/-]{1,256}$/;
const CODE_PATTERN = /^[a-z0-9_-]{1,64}$/;
const ERROR_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const MAX_FRAMES = 30;
/** Codes Node and undici set themselves on network, stream and file errors. */
const SYSTEM_ERROR_CODES: ReadonlySet<string> = new Set([
  'ABORT_ERR', 'EACCES', 'EADDRINUSE', 'EADDRNOTAVAIL', 'EAI_AGAIN', 'EBUSY', 'ECANCELED', 'ECONNABORTED',
  'ECONNREFUSED', 'ECONNRESET', 'EEXIST', 'EHOSTUNREACH', 'EISDIR', 'EMFILE', 'ENETDOWN', 'ENETUNREACH', 'ENFILE',
  'ENOENT', 'ENOSPC', 'ENOTDIR', 'ENOTEMPTY', 'ENOTFOUND', 'EPERM', 'EPIPE', 'EPROTO', 'ETIMEDOUT',
  'ERR_SOCKET_CLOSED', 'ERR_STREAM_DESTROYED', 'ERR_STREAM_PREMATURE_CLOSE', 'UND_ERR_ABORTED', 'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CLOSED', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_DESTROYED', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_SOCKET',
]);
/** PostgreSQL's five-character SQLSTATE codes (`23514`, `57P01`). */
const SQLSTATE_PATTERN = /^[0-9][0-9A-Z]{4}$/;
/** A V8 stack frame: `at [async |new ]<function> (<location>)` or `at <location>`. */
const FRAME_PATTERN = /^\s*at (?:((?:async |new )?[\w$.<>[\]]{1,200}(?: \[as [\w$]{1,100}\])?) \(([^()]+)\)|([^()\s]+))$/;
/** The start of the first line V8 writes for an error: its name, and the ` [CODE]` Node adds to its own errors. */
const STACK_NAME_PATTERN = /^[A-Za-z_$][\w$]{0,63}(?: \[[A-Z0-9_]{1,80}\])?/;
/** Where a frame points: a file, a `node:` module or an absolute path with line and column, or a V8 placeholder. */
const LOCATION_PATTERN = /^(?:(?:file:\/\/\/|node:|\/|[A-Za-z]:\\)[\w$@%+=,~./\\-]{1,500}:\d{1,9}:\d{1,9}|<anonymous>|native|index \d{1,6})$/;

/** Credential shapes: AMR grants and tickets, OpenMotion tokens, and common provider keys and JWTs. */
const CREDENTIAL_SOURCE = [
  'amr[-_](?:grant|tmp)[-_][a-z0-9_-]{6,}',
  'amr[-_][a-z]{2,12}[-_][a-z0-9_-]{16,}',
  'om_p(?:at|t|l)_[a-z0-9_.-]{6,}',
  '(?:sk|pk|rk|pat)[_-][a-z0-9_-]{6,}',
  '(?:ghp|gho|ghs|ghu|ghr)_[a-z0-9]{6,}',
  'github_pat_[a-z0-9_]{6,}',
  'ph[cx]_[a-z0-9]{12,}',
  'sntry[su]_[a-z0-9_-]{8,}',
  'xox[baprs]-[a-z0-9-]{6,}',
  'aiza[0-9a-z_-]{16,}',
  'akia[0-9a-z]{16}',
  'eyj[a-z0-9_-]{4,}\\.[a-z0-9_-]{4,}',
].map(source => `(?<![a-z0-9])(?:${source})`).join('|');
const CREDENTIAL_PATTERN = new RegExp(CREDENTIAL_SOURCE, 'i');
const EMAIL_PATTERN = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const URL_PATTERN = /[a-z][a-z0-9+.-]*:\/\//i;
const AUTHORIZATION_PATTERN = /\b(?:bearer|basic)\s/i;

/** Whether a value holds a credential, an e-mail address, a URL or an authorization header value. */
export function looksSensitive(value: string): boolean {
  return CREDENTIAL_PATTERN.test(value) || EMAIL_PATTERN.test(value) || URL_PATTERN.test(value)
    || AUTHORIZATION_PATTERN.test(value);
}

/** `redacted:` and the first 16 hex digits of the value's SHA-256. */
export function redactedId(value: string): string {
  return `redacted:${createHash('sha256').update(value).digest('hex').slice(0, 16)}`;
}

/**
 * A correlation ID from a request header (`x-request-id`, `X-Tracert-Session-Id`): as it is when it is a plain ID,
 * otherwise {@link redactedId}. A client can send anything there (a credential, a `Cookie:` line), and Lens only
 * checks its length and characters, so the same rule as {@link safeCorrelationId} applies.
 */
export function redactSensitiveId(value: string): string {
  return safeCorrelationId(value) ?? value;
}

/**
 * An ID as it is when it looks like an ID and holds nothing sensitive, {@link redactedId} when one was given but cannot
 * be kept, and nothing when none was given.
 */
export function safeCorrelationId(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return redactedId(String(value));
  return ID_PATTERN.test(value) && !looksSensitive(value) ? value : redactedId(value);
}

/**
 * A short lower-case code, or nothing. Only for values from OpenGame's own closed sets (Super Agent error codes and
 * attribution, runtimes); a value from another service goes through a known set instead.
 */
export function safeCode(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const code = value.trim().toLowerCase();
  return CODE_PATTERN.test(code) && !CREDENTIAL_PATTERN.test(code) ? code : undefined;
}

/**
 * An error's code: as it is when it is in `knownCodes`; in lower case when Node, undici or PostgreSQL set it
 * (`econnreset`, `57p01`); `other` when there is one but it is neither; nothing when there is none. Codes are never
 * kept for their shape: an error from a remote service carries whatever code the service answered.
 */
function safeErrorCode(code: unknown, knownCodes?: ReadonlySet<string>): string | undefined {
  if (code === undefined || code === null || code === '') return undefined;
  if (typeof code !== 'string') return 'other';
  if (knownCodes?.has(code)) return code;
  return SYSTEM_ERROR_CODES.has(code) || SQLSTATE_PATTERN.test(code) ? code.toLowerCase() : 'other';
}

/**
 * The name and code of an error; never its message. The code is kept when it is in `knownCodes` or is one Node,
 * undici or PostgreSQL set (see {@link safeErrorCode}).
 */
export function safeErrorSummary(error: unknown, knownCodes?: ReadonlySet<string>): { errorName?: string; errorCode?: string } {
  const name = error instanceof Error && ERROR_NAME_PATTERN.test(error.name) ? error.name : undefined;
  const code = error && typeof error === 'object' ? safeErrorCode((error as { code?: unknown }).code, knownCodes) : undefined;
  return { ...(name ? { errorName: name } : {}), ...(code ? { errorCode: code } : {}) };
}

/**
 * The lines of an error's stack after its first line, when that line is exactly the error's name and current message.
 * The message can span lines, some indented and starting with `at`, so it is never parsed. V8 writes the stack the
 * first time it is read: when the message changed after that, the first line still holds the old message and where
 * it ends cannot be known, so nothing of the stack is used.
 */
function stackLinesAfterMessage(error: Error): string[] {
  const stack = String(error.stack);
  const message = typeof error.message === 'string' ? error.message : '';
  const name = STACK_NAME_PATTERN.exec(stack)?.[0];
  if (!name) return [];
  const header = message ? `${name}: ${message}` : name;
  if (!stack.startsWith(header) || (stack.length > header.length && stack[header.length] !== '\n')) return [];
  return stack.slice(header.length + 1).split('\n');
}

const MAX_CHECKED_FILES = 1000;
const checkedFiles = new Map<string, boolean>();

/**
 * Whether a frame's location is code on this machine: a `node:` module, a V8 placeholder, or a file that exists.
 * A frame someone pasted from elsewhere (a browser, another server) points at a file that is not here.
 */
function isLocalCode(location: string): boolean {
  if (location.startsWith('node:') || !/:\d+:\d+$/.test(location)) return true;
  const path = location.replace(/:\d+:\d+$/, '');
  let exists = checkedFiles.get(path);
  if (exists === undefined) {
    try {
      exists = existsSync(path.startsWith('file:') ? fileURLToPath(path) : path);
    } catch {
      exists = false;
    }
    if (checkedFiles.size >= MAX_CHECKED_FILES) checkedFiles.clear();
    checkedFiles.set(path, exists);
  }
  return exists;
}

/**
 * The frames of an error's stack that point at code on this machine, rebuilt from their function name and location:
 * query strings are cut, and frames at a remote URL or a file that is not here, in a form V8 does not write, or
 * holding a credential or e-mail address are left out. Nothing is taken from the error's message, and nothing at all
 * when where the message ends is not certain (see {@link stackLinesAfterMessage}).
 */
export function safeStackFrames(error: unknown): string[] {
  if (!(error instanceof Error) || typeof error.stack !== 'string') return [];
  const frames: string[] = [];
  for (const line of stackLinesAfterMessage(error)) {
    const match = FRAME_PATTERN.exec(line.replace(/\?[^\s():]*/g, ''));
    if (!match) continue;
    const [, fn, wrapped, bare] = match;
    const location = wrapped ?? bare;
    if (!LOCATION_PATTERN.test(location) || !isLocalCode(location)) continue;
    const frame = fn ? `    at ${fn} (${location})` : `    at ${location}`;
    if (CREDENTIAL_PATTERN.test(frame) || EMAIL_PATTERN.test(frame) || AUTHORIZATION_PATTERN.test(frame)) continue;
    frames.push(frame);
    if (frames.length >= MAX_FRAMES) break;
  }
  return frames;
}

const LOG_CODE_FIELDS = new Set(['reason', 'code', 'state', 'cancel', 'phase']);
const LOG_ERROR_FIELDS = new Set(['error', 'message']);

/**
 * The detail of a service log line with every field reduced to what may be logged: reasons, codes, states and stop
 * outcomes as they are when they are in `knownCodes` and `other` otherwise; an error as its name and code (`errorName`,
 * `errorCode`, the code checked against `knownCodes`); error text only as {@link redactedId}, never as text; IDs,
 * cursors and any other text through {@link safeCorrelationId}. Numbers and booleans are kept; other objects are left
 * out.
 */
export function safeLogDetail(detail: Record<string, unknown> | undefined, knownCodes: ReadonlySet<string>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(detail ?? {})) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) safe[key] = value;
    else if (LOG_ERROR_FIELDS.has(key)) {
      if (typeof value === 'object') Object.assign(safe, safeErrorSummary(value, knownCodes));
      else if (value !== '') safe[key] = redactedId(String(value));
    } else if (typeof value === 'object') continue;
    else if (LOG_CODE_FIELDS.has(key)) safe[key] = typeof value === 'string' && knownCodes.has(value) ? value : 'other';
    else safe[key] = safeCorrelationId(value);
  }
  return safe;
}
