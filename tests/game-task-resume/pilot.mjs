import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';

// Synthetic Pilot deliberately ends SSE before the final event. The SDK must recover it from history.
export function pilotFixture() {
  const inputs = new Map();
  const sessions = new Map();
  const charges = [];
  const submitted = [];
  let historyReads = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://pilot.invalid');
    const reply = (data, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    };
    let body;
    if (req.method === 'POST') {
      let bytes = '';
      for await (const chunk of req) bytes += chunk;
      body = JSON.parse(bytes || '{}');
    }
    if (url.pathname === '/api/internal/pilot/authorizations') {
      return reply({ ...body, id: randomUUID(), expires: '2099-01-01T00:00:00Z',
        token: 'amr-grant-' + randomBytes(32).toString('base64url') }, 201);
    }
    if (req.method === 'DELETE') return reply({}, 204);
    if (url.pathname === '/v1/models') {
      return reply({ models: [{ provider: 'vela', id: 'claude-haiku-5.5', label: 'Fixture', default: true }] });
    }
    if (url.pathname === '/v1/sessions') {
      if (!sessions.has(body.requestId)) sessions.set(body.requestId, 'session-' + (sessions.size + 1));
      return reply({ sessionId: sessions.get(body.requestId) });
    }
    const [, , , sessionId, action, sub] = url.pathname.split('/');
    if (!action) return reply({ sessionId, state: 'idle', createdBy: null, reason: null, queuedInput: false, mounts: [] });
    const current = () => [...inputs.values()].findLast(item => item.sessionId === sessionId);
    if (action === 'events') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(': upstream closed before final frame\n\n');
      return;
    }
    if (action === 'history') {
      historyReads++;
      const item = current();
      const event = { v: 1, cursor: '1', entryId: 1, type: 'assistant', calls: [], outcome: 'stop',
        text: 'Synthetic final ✓', usage: { input: 1, output: 1, total: 2, cost: 0 } };
      return reply({ items: item?.complete && !Number(url.searchParams.get('after')) ? [event] : [], next: null });
    }
    if (action === 'cancel' || action === 'interrupt' || sub) {
      if (current()) current().cancelled = true;
      return reply({ commandId: 'cancel', cancelled: true });
    }
    if (body && (action === 'inputs' || action === 'controlled-inputs')) {
      const { requestId } = body;
      submitted.push(requestId);
      if (!inputs.has(requestId)) {
        charges.push({ requestId, units: 1 });
        inputs.set(requestId, { sessionId, complete: false });
        server.emit('accepted', requestId);
      }
      return reply({ commandId: 'cmd', requestId, runId: 'run', approvalsRevision: 0, consentRevision: 0,
        effectiveMediaPolicy: { version: 1, mode: 'ask', failFastOnApproval: false, approvalTimeoutMs: 300000 },
        scopeRevisions: { workspace: 0, actor: 0, session: 0 } });
    }
    const requestId = url.searchParams.get('requestId');
    const item = inputs.get(requestId);
    if (!item) return reply({ error: { code: 'not_found' } }, 404);
    return reply({ requestId, state: item.cancelled ? 'cancelled' : item.complete ? 'completed' : 'processing',
      finalCursor: item.complete ? '1' : null, reason: null });
  });
  return {
    server, submitted, charges, historyReads: () => historyReads,
    async waitForInput(key) {
      if (!inputs.has(key)) await once(server, 'accepted', { signal: AbortSignal.timeout(30000) });
      if (!inputs.has(key)) throw new Error('Missing synthetic input ' + key);
      return inputs.get(key);
    },
  };
}
