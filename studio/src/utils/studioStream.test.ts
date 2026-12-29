import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { studioTraceInit } from '../../../packages/observability/studioTrace';
import { installStudioTrace, openStudioStream } from './studioStream';

const chat = '/cloud-api/super-agent/chats/c/events';
const render = '/api/render/j/progress?projectId=p';
const parent = '00-' + 'a'.repeat(32) + '-' + 'b'.repeat(16) + '-00';
let uninstall: (() => void) | undefined;
beforeEach(() => {
  vi.stubGlobal('location', new URL('https://studio.invalid/'));
  vi.stubGlobal('window', globalThis);
});
afterEach(() => {
  uninstall?.();
  vi.unstubAllGlobals();
});

it('preserves explicit parents and promotes only matching Sentry decisions', () => {
  for (const sentry of ['unrelated', parent.slice(3, -3) + '-0']) {
    const headers = new Headers({ traceparent: parent, 'sentry-trace': sentry, 'x-request-id': 'caller' });
    const result = new Headers(studioTraceInit('/cloud-api/super-agent/chats/c/turn', { headers })?.headers);
    expect(result.get('traceparent')).toBe(sentry === 'unrelated' ? parent : parent.slice(0, -1) + '1');
    expect(result.get('x-request-id')).toBe('caller');
    expect(result.get('sentry-trace')).toBe(sentry);
    expect(headers.get('traceparent')).toBe(parent);
  }
  for (const url of ['https://elsewhere.invalid' + chat, '/api/render/j/view', '/api/projects/p/preview', '/cloud-api/games/g/play']) {
    expect(studioTraceInit(url)).toBeUndefined();
  }
  expect(studioTraceInit(chat, {mode:'no-cors'})).toEqual({mode:'no-cors'});
});

it('isolates concurrent handshakes, decodes split UTF-8 and CRLF and stops mid-batch on close', async () => {
  const bytes = new TextEncoder().encode(': ping\r\nid: 17\r\nevent: chat\r\ndata: 你\r\ndata: 好\r\n\r\nevent: chat-patch\ndata: skip\n\n');
  const send = vi.fn(async () => new Response(new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }), {headers: {'content-type':'text/event-stream; charset=utf-8'}}));
  vi.stubGlobal('fetch', send);
  uninstall = installStudioTrace(() => true);
  const streams = [chat, render].map(openStudioStream);
  const calls = send.mock.calls as unknown as [string, RequestInit][];
  expect(calls.map(([url]) => url)).toEqual([chat, render]);
  for (const key of ['traceparent', 'x-request-id']) {
    const values = calls.map(([, init]) => new Headers(init.headers).get(key));
    expect(values[0]).toMatch(key === 'traceparent' ? /^00-[a-f0-9]{32}-[a-f0-9]{16}-01$/ : /^[a-f0-9]{32}$/);
    expect(values[0]).not.toBe(values[1]);
  }
  const error = vi.fn();
  const frames: string[] = [];
  for (const stream of streams) {
    stream.onerror = error;
    stream.addEventListener('chat', event => {
      frames.push(event.lastEventId + event.data);
      stream.close();
    });
    stream.addEventListener('chat-patch', () => frames.push('stale'));
  }
  await vi.waitFor(() => expect(frames).toEqual(['17你\n好', '17你\n好']));
  expect(calls.every(([, init]) => init.signal?.aborted)).toBe(true);
  expect(error).not.toHaveBeenCalled();
});

it('reports closed once on disconnect, permitting recovery with a fresh snapshot', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(new Response(null, {status:503}))
    .mockResolvedValueOnce(new Response('event: progress\ndata: 52\n\n', {headers:{'content-type':'text/event-stream'}})));
  uninstall = installStudioTrace(() => true);
  const progress = vi.fn();
  for (const url of [chat, render]) {
    const stream = openStudioStream(url);
    stream.addEventListener('progress', event => progress(event.data));
    const closed = vi.fn();
    stream.onerror = closed;
    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(stream.readyState).toBe(2);
  }
  expect(progress).toHaveBeenCalledWith('52');
});
