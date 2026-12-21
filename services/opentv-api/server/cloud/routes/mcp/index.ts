import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { Pool } from 'pg';
import { Denied, router, subject } from '../../pilot/access.ts';
import { kernel } from '../../pilot/kernel.ts';
import { media } from '../../pilot/media.ts';
import { credentials } from './credentials.ts';

function content(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] };
}

export function mcp(db: Pool, env: NodeJS.ProcessEnv) {
  return router()
    .route('/', credentials(db))
    .post('/mcp', async (c) => {
      const actor = await subject(db, c);
      const { tools, execute } = kernel(db, media(env), actor);
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      const server = new McpServer({ name: 'opentv', version: '1' });
      server.registerTool('project_scope', { description: 'Show the current project and write scope' }, () =>
        content({ projectId: actor.projectId, canWrite: actor.writable }),
      );
      let status = 200;
      for (const [name, inputSchema] of Object.entries(tools)) {
        server.registerTool(name, { inputSchema }, async (args: unknown) => {
          try {
            return content(await execute(name, args));
          } catch (error) {
            const failure = error instanceof Denied ? error : new Denied(503, 'TOOL_UNAVAILABLE');
            status = failure.status;
            return { ...content({ error: failure.message }), isError: true };
          }
        });
      }
      await server.connect(transport);
      try {
        const response = await transport.handleRequest(c.req.raw);
        return status === 200 ? response : new Response(response.body, { status, headers: response.headers });
      } finally {
        await server.close();
      }
    })
    .on(['GET', 'DELETE'], '/mcp', (c) => c.body(null, 405, { Allow: 'POST' }));
}
