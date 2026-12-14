/**
 * A conversation's outputs project in Shelf (OPEND-6755).
 *
 * In the cloud the Agent can only save a generated image, sound or video into a project mounted writable into its
 * Pilot session. A conversation without a game or another project the person may write has none, so each such
 * conversation gets its own outputs project, mounted at `/workspace/projects/_outputs/`. What the Agent writes there
 * is shown in the conversation and its file panel, and the media in it are listed in the workspace's library after
 * each turn without being copied.
 *
 * The project is created, or found again, by its create request ID, which Shelf keeps idempotent, and its ID is kept
 * with the conversation (`remote.outputsShelfProjectId`), so its files stay reachable after the conversation takes on
 * a game and the project is no longer mounted.
 */
import { projectMountPath } from '../../../shared/agent-projects.ts';
import { SUPER_AGENT_API, type SuperAgentChat } from '../../../shared/super-agent.ts';
import { listShelfFilesAt, type ShelfClient } from './client.ts';
import type { LibraryIndexer } from './library-index.ts';

/** The sandbox name of the outputs project. Project IDs never start with `_`. */
export const OUTPUTS_MOUNT = '_outputs';

/** The Shelf create request ID of one conversation's outputs project; a retried create never makes two. */
export function chatOutputsProjectRequestId(workspaceKey: string, chatId: string): string {
  return `og-chat-outputs:${workspaceKey}:${chatId}`;
}

/** Creates the conversation's outputs project, or returns the one an earlier call created. */
export async function createChatOutputsProject(client: Pick<ShelfClient, 'createProject'>, workspaceKey: string, chatId: string): Promise<string> {
  const created = await client.createProject({ requestId: chatOutputsProjectRequestId(workspaceKey, chatId), title: 'OpenGame conversation outputs' });
  return created.projectId;
}

/** The conversation's outputs project, when one was created. */
export function chatOutputsShelfProject(chat: Pick<SuperAgentChat, 'remote'> | null | undefined): string | undefined {
  return chat?.remote?.outputsShelfProjectId || undefined;
}

/** Index one coherent snapshot, leaving hidden project files out of the library. */
export async function indexChatOutputs(
  shelf: Pick<ShelfClient, 'list'>,
  projectId: string,
  index: LibraryIndexer,
  committed?: string,
): Promise<void> {
  const { revision, files } = await listShelfFilesAt(shelf, projectId, undefined, committed);
  const visible = files.filter(file => !file.path.split('/').some(part => part.startsWith('.')));
  if (visible.length) await index({ projectId, revision, files: visible, source: 'generated' });
}

/** The root key the file panel and file reads use for the outputs project: the conversation's own workspace. */
export function chatOutputsRootKey(chatId: string): string {
  return `workspace:${chatId}`;
}

/** The URL that reads a file of the conversation's outputs project, by its path there. */
export function chatOutputsFileUrl(chatId: string, path: string): string {
  const params = new URLSearchParams({ chatId, rootKey: chatOutputsRootKey(chatId), path, raw: '1' });
  return `${SUPER_AGENT_API}/file-content?${params.toString()}`;
}

/**
 * The path inside the outputs project of a sandbox path under its mount, such as
 * `/workspace/projects/_outputs/assets/tree.png`; undefined for any other path or one that leaves the mount.
 */
export function outputsRelativePath(sandboxPath: unknown): string | undefined {
  if (typeof sandboxPath !== 'string') return undefined;
  const mount = projectMountPath(OUTPUTS_MOUNT, 'rw');
  const normalized = sandboxPath.trim().replace(/\\/g, '/');
  if (!normalized.startsWith(mount)) return undefined;
  const relative = normalized.slice(mount.length).replace(/^\/+/, '');
  const parts = relative.split('/');
  if (!relative || relative.includes('\0') || parts.some(part => !part || part === '.' || part === '..')) return undefined;
  return relative;
}
