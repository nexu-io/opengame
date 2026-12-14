import { destructiveActionAnnotations, externalDestructiveActionAnnotations } from './mcp-tool-annotations.ts';

/** Hosted OpenGame project operations available to external MCP clients. */
const studio = { enum: ['game'] };
const projectId = { type: 'string', minLength: 1, maxLength: 128 };
const versionId = { type: 'string', minLength: 1, maxLength: 200, pattern: '^\\S+$' };
const requestId = { type: 'string', pattern: '^[\\w-]{1,100}$' };
const path = { type: 'string', minLength: 1, maxLength: 240 };
const read = { readOnlyHint: true, openWorldHint: false };
const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const approvalId = { type: 'string', format: 'uuid' };
const shareTarget = { enum: ['share'] };
const studioPreview = 'To preview the current saved game, open the returned studioUrl in the user’s local browser when supported, or give the user a clickable link. Studio opens the game on the right.';

function object(properties: Record<string, unknown>, required = Object.keys(properties)) {
  return { type: 'object', properties, required, additionalProperties: false };
}

export const externalGameTools = [
  {
    name: 'opendesign_project_read', title: 'OpenGame · Read Projects',
    description: `List your hosted games or get one by projectId for its versionId and studioUrl. ${studioPreview}`,
    inputSchema: {
      ...object({ studio, action: { enum: ['list', 'get'] }, projectId }, ['studio', 'action']),
      oneOf: [object({ studio, action: { enum: ['list'] } }), object({ studio, action: { enum: ['get'] }, projectId })],
    },
    annotations: read,
  },
  {
    name: 'opendesign_project_write', title: 'OpenGame · Create Project',
    description: `Create an owned game project with a title and a stable requestId. Reuse that requestId when retrying. ${studioPreview}`,
    inputSchema: object({ studio, action: { enum: ['create'] }, title: { type: 'string', minLength: 1, maxLength: 200 }, requestId }),
    annotations: write,
  },
  {
    name: 'opendesign_file_read', title: 'OpenGame · Read Files',
    description: 'List the files in a game or read one UTF-8 source file by relative path. Pass versionId to read a pinned version.',
    inputSchema: {
      ...object({ studio, action: { enum: ['list', 'read'] }, projectId, versionId, path }, ['studio', 'action', 'projectId']),
      oneOf: [
        object({ studio, action: { enum: ['list'] }, projectId, versionId }, ['studio', 'action', 'projectId']),
        object({ studio, action: { enum: ['read'] }, projectId, versionId, path }, ['studio', 'action', 'projectId', 'path']),
      ],
    },
    annotations: read,
  },
  {
    name: 'opendesign_file_write', title: 'OpenGame · Write Files',
    description: `Write a batch of UTF-8 game files atomically. Use the current version as expectedVersionId and reuse requestId on retry. ${studioPreview}`,
    inputSchema: object({ studio, action: { enum: ['write'] }, projectId, expectedVersionId: versionId, requestId,
      files: { type: 'array', minItems: 1, maxItems: 100, items: object({ path, content: { type: 'string' } }) },
    }),
    annotations: destructiveActionAnnotations,
  },
  {
    name: 'opendesign_present', title: 'OpenGame · Manage Public Share',
    description: 'Manage public sharing when the user explicitly requests it. Approve in Studio before publishing or stopping a public link. Publish the current saved versionId, check status, stop public access, or resume the last shared version. For a Studio preview, use the studioUrl from project get, create, or file write.',
    inputSchema: {
      ...object({ studio, target: shareTarget, projectId, action: { enum: ['publish', 'status', 'stop', 'resume'] }, versionId, approvalId }, ['studio', 'target', 'projectId', 'action']),
      oneOf: [
        object({ studio, target: shareTarget, projectId, action: { enum: ['publish'] }, versionId, approvalId }, ['studio', 'target', 'projectId', 'action', 'versionId']),
        ...['status', 'stop', 'resume'].map(action => object({ studio, target: shareTarget, projectId, action: { enum: [action] }, approvalId }, ['studio', 'target', 'projectId', 'action'])),
      ],
    },
    annotations: externalDestructiveActionAnnotations,
  },
] as const;

export type ExternalGameToolName = typeof externalGameTools[number]['name'];
