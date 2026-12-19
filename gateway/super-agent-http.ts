import type { IncomingMessage, ServerResponse } from 'node:http';
import { attachmentDisposition } from '../shared/http-header.ts';
import { CloudTurnError } from './cloud/pilot/models.ts';
import type { SuperAgentConversations, SuperAgentRuntimeContext } from './super-agent.ts';

export async function handleChatAction(
  req: IncomingMessage, res: ServerResponse, url: URL, saChat: RegExpMatchArray,
  superAgent: SuperAgentConversations, runtime: () => SuperAgentRuntimeContext, taskResume: boolean,
  input: (request: IncomingMessage, maxBytes: number) => Promise<any>,
  json: (response: ServerResponse, status: number, data: unknown) => void,
) {
  const [, id, action] = saChat;
  const resume = () => superAgent.resumePilot(id, runtime());
  const task = url.searchParams.get('taskId');
  const cursor = req.headers['last-event-id'];
  if (req.method === 'GET' && task !== null && (!action || (action === 'events' && typeof cursor === 'string'))) {
    try {
      if (await superAgent.taskStreams.serve(id, task, action ? String(cursor) : undefined, res, resume)) return;
    } catch (error) {
      if (error instanceof CloudTurnError || (error instanceof Error &&
        ['CONVERSATION_NOT_FOUND', 'UNAUTHORIZED', 'UNAUTHORIZED_FILE_ROOT'].includes(error.message))) throw error;
      // A transient read failure must not look like a permanent client error or expose a database error.
      if (res.headersSent || res.destroyed) return res.destroy();
      return json(res, 503, { code: 'TASK_UNAVAILABLE' });
    }
  }
  await resume();
  if (!action) {
    if (req.method === 'GET') return json(res, 200, { conversation: await superAgent.get(id) });
    if (req.method === 'PATCH') return json(res, 200, { conversation: await superAgent.update(id, await input(req, 64 * 1024)) });
    if (req.method === 'DELETE') { await superAgent.remove(id, runtime().pilotAccess); return json(res, 200, { deleted: true }); }
  }
  if (action === 'events' && req.method === 'GET') { await superAgent.subscribe(id, res); return; }
  if (action === 'export' && req.method === 'GET') {
    const exported = await superAgent.exportLogZip(id);
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Length': exported.data.length,
      'Content-Disposition': attachmentDisposition(exported.filename, exported.filename),
      'Cache-Control': 'no-store',
    });
    res.end(exported.data);
    return;
  }
  if (req.method === 'POST') {
    const data = req.headers['content-type']?.includes('application/json') ? await input(req, 512 * 1024) : {};
    if (action === 'turn') {
      const conversation = await superAgent.start(id, data, runtime());
      return json(res, 200, {
        conversation, ...(taskResume ? await superAgent.taskStreams.metadata(id, data.requestId) : {}),
      });
    }
    if (action === 'model') {
      return json(res, 200, {
        conversation: await superAgent.switchModel(id, data, runtime()),
      });
    }
    if (action === 'stop') return json(res, 200, { conversation: await superAgent.stop(id, undefined, 'cancelled', { userCancelled: true }) });
    if (action === 'approve') return json(res, 200, { conversation: await superAgent.answer(id, data.approvalId, data.accepted, Boolean(data.alwaysAllow)) });
    if (action === 'compact') return json(res, 200, await superAgent.compact(id));
  }
  return json(res, 405, { error: 'Unsupported Super Agent request' });
}
