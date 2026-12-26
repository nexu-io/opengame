import {
  workflowAppsApiPath,
  type CloneVariantsInput,
  type CreateWorkflowAppBatchInput,
  type WorkflowAppBootstrapInfo,
  type WorkflowAppDefinition,
  type WorkflowAppQueueScope,
  type WorkflowAppRunRecord,
} from '../../../shared/workflow-apps';
import { studioApiFetch } from '../utils/studioApiFetch';

export interface WorkflowAppSessionOwner {
  readonly userId: string;
  readonly workspaceId: string;
}

interface WorkflowAppSessionConflictCurrent {
  readonly user?: string;
  readonly workspace?: string;
  readonly label?: string;
}

class WorkflowAppHttpError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly current?: WorkflowAppSessionConflictCurrent;

  constructor(message: string, status: number, code?: string, current?: WorkflowAppSessionConflictCurrent) {
    super(message);
    this.name = 'WorkflowAppHttpError';
    this.status = status;
    this.code = code;
    this.current = current;
  }
}

export function isWorkflowAppAuthError(error: unknown): boolean {
  return error instanceof WorkflowAppHttpError && (error.status === 401 || error.code === 'UNAUTHORIZED');
}

export function getWorkflowAppSessionMismatch(
  error: unknown,
): { readonly kind: 'account' | 'workspace'; readonly label?: string } | null {
  if (!(error instanceof WorkflowAppHttpError) || error.status !== 409) return null;
  const label = typeof error.current?.label === 'string' && error.current.label.trim()
    ? error.current.label.trim()
    : undefined;
  if (error.code === 'DRAFT_OWNER_MISMATCH') return { kind: 'account', label };
  if (error.code === 'DRAFT_WORKSPACE_MISMATCH') return { kind: 'workspace', label };
  return null;
}

function sessionOwnerHeaders(owner?: WorkflowAppSessionOwner): Record<string, string> {
  if (!owner?.userId || !owner?.workspaceId) return {};
  return {
    'x-studio-draft-state': 'owned',
    'x-studio-draft-user-id': owner.userId,
    'x-studio-draft-workspace-id': owner.workspaceId,
  };
}

async function requestJson<T>(suffix = '', init: RequestInit = {}): Promise<T> {
  const response = await studioApiFetch(workflowAppsApiPath(suffix), {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  });
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let code: string | undefined;
    let current: WorkflowAppSessionConflictCurrent | undefined;
    try {
      const payload = (await response.json()) as {
        code?: string;
        error?: string;
        message?: string;
        current?: WorkflowAppSessionConflictCurrent;
      };
      if (typeof payload.code === 'string' && payload.code) code = payload.code;
      if (typeof payload.error === 'string' && payload.error) message = payload.error;
      else if (typeof payload.message === 'string' && payload.message) message = payload.message;
      if (payload.current && typeof payload.current === 'object') current = payload.current;
    } catch {
      // fail-open: fall back to HTTP status when error payload is non-JSON.
    }
    throw new WorkflowAppHttpError(message, response.status, code, current);
  }
  return (await response.json()) as T;
}

export async function listWorkflowApps(): Promise<WorkflowAppDefinition[]> {
  const data = await requestJson<{ apps?: WorkflowAppDefinition[] }>('');
  return Array.isArray(data.apps) ? data.apps : [];
}

export async function getWorkflowAppBootstrap(slug: string): Promise<WorkflowAppBootstrapInfo> {
  const data = await requestJson<{ bootstrap: WorkflowAppBootstrapInfo }>(
    `/${encodeURIComponent(slug)}/bootstrap`,
  );
  return data.bootstrap;
}

export async function listWorkflowAppRuns(
  slug: string,
  options: { limit?: number; scope?: WorkflowAppQueueScope } = {},
): Promise<WorkflowAppRunRecord[]> {
  const limit = options.limit ?? 50;
  const scope = options.scope ?? 'team';
  const data = await requestJson<{ runs?: WorkflowAppRunRecord[] }>(
    `/${encodeURIComponent(slug)}/runs?limit=${encodeURIComponent(String(limit))}&scope=${encodeURIComponent(scope)}`,
  );
  return Array.isArray(data.runs) ? data.runs : [];
}

export async function submitWorkflowAppBatch(
  slug: string,
  input: CreateWorkflowAppBatchInput,
  sessionOwner?: WorkflowAppSessionOwner,
): Promise<{ batchId: string; runs: WorkflowAppRunRecord[] }> {
  return requestJson<{ batchId: string; runs: WorkflowAppRunRecord[] }>(`/${encodeURIComponent(slug)}/runs`, {
    method: 'POST',
    headers: sessionOwnerHeaders(sessionOwner),
    body: JSON.stringify(input),
  });
}

export async function confirmWorkflowAppRun(
  slug: string,
  runId: string,
  feedback?: string,
  sessionOwner?: WorkflowAppSessionOwner,
): Promise<WorkflowAppRunRecord> {
  const data = await requestJson<{ run: WorkflowAppRunRecord }>(
    `/${encodeURIComponent(slug)}/runs/${encodeURIComponent(runId)}/confirm`,
    {
      method: 'POST',
      headers: sessionOwnerHeaders(sessionOwner),
      body: JSON.stringify(feedback?.trim() ? { feedback: feedback.trim() } : {}),
    },
  );
  return data.run;
}

export async function approveWorkflowAppRunsBatch(
  slug: string,
  runIds?: readonly string[],
  sessionOwner?: WorkflowAppSessionOwner,
): Promise<{ approvedCount: number; runs: WorkflowAppRunRecord[] }> {
  return requestJson<{ approvedCount: number; runs: WorkflowAppRunRecord[] }>(
    `/${encodeURIComponent(slug)}/runs/approve-batch`,
    {
      method: 'POST',
      headers: sessionOwnerHeaders(sessionOwner),
      body: JSON.stringify(runIds && runIds.length > 0 ? { runIds } : {}),
    },
  );
}

export async function rerollWorkflowAppCast(
  slug: string,
  runId: string,
  adjustPrompt?: string,
  sessionOwner?: WorkflowAppSessionOwner,
): Promise<WorkflowAppRunRecord> {
  const data = await requestJson<{ run: WorkflowAppRunRecord }>(
    `/${encodeURIComponent(slug)}/runs/${encodeURIComponent(runId)}/reroll-cast`,
    {
      method: 'POST',
      headers: sessionOwnerHeaders(sessionOwner),
      body: JSON.stringify(adjustPrompt?.trim() ? { adjustPrompt: adjustPrompt.trim() } : {}),
    },
  );
  return data.run;
}

export async function rerollWorkflowAppShot(
  slug: string,
  runId: string,
  shotIndex: number,
  options?:
    | string
    | {
        readonly adjustPrompt?: string;
        readonly videoModel?: string;
        readonly retryAllFailed?: boolean;
      },
  sessionOwner?: WorkflowAppSessionOwner,
): Promise<WorkflowAppRunRecord> {
  const payload: Record<string, unknown> = {};
  if (typeof options === 'string') {
    if (options.trim()) payload.adjustPrompt = options.trim();
  } else if (options) {
    if (options.adjustPrompt?.trim()) payload.adjustPrompt = options.adjustPrompt.trim();
    if (options.videoModel?.trim()) payload.videoModel = options.videoModel.trim();
    if (options.retryAllFailed) payload.retryAllFailed = true;
  }
  const data = await requestJson<{ run: WorkflowAppRunRecord }>(
    `/${encodeURIComponent(slug)}/runs/${encodeURIComponent(runId)}/shots/${encodeURIComponent(String(shotIndex))}/reroll`,
    {
      method: 'POST',
      headers: sessionOwnerHeaders(sessionOwner),
      body: JSON.stringify(payload),
    },
  );
  return data.run;
}

export async function retryWorkflowAppStitch(
  slug: string,
  runId: string,
  sessionOwner?: WorkflowAppSessionOwner,
): Promise<WorkflowAppRunRecord> {
  const data = await requestJson<{ run: WorkflowAppRunRecord }>(
    `/${encodeURIComponent(slug)}/runs/${encodeURIComponent(runId)}/retry-stitch`,
    {
      method: 'POST',
      headers: sessionOwnerHeaders(sessionOwner),
      body: JSON.stringify({}),
    },
  );
  return data.run;
}

export async function cloneWorkflowAppVariants(
  slug: string,
  runId: string,
  input: CloneVariantsInput,
  sessionOwner?: WorkflowAppSessionOwner,
): Promise<{ batchId: string; runs: WorkflowAppRunRecord[] }> {
  return requestJson<{ batchId: string; runs: WorkflowAppRunRecord[] }>(
    `/${encodeURIComponent(slug)}/runs/${encodeURIComponent(runId)}/clone-variants`,
    {
      method: 'POST',
      headers: sessionOwnerHeaders(sessionOwner),
      body: JSON.stringify(input),
    },
  );
}

export async function cancelWorkflowAppRun(
  slug: string,
  runId: string,
  sessionOwner?: WorkflowAppSessionOwner,
): Promise<WorkflowAppRunRecord> {
  const data = await requestJson<{ run: WorkflowAppRunRecord }>(
    `/${encodeURIComponent(slug)}/runs/${encodeURIComponent(runId)}/cancel`,
    {
      method: 'POST',
      headers: sessionOwnerHeaders(sessionOwner),
      body: JSON.stringify({}),
    },
  );
  return data.run;
}

export function workflowArtifactDownloadUrl(slug: string, runId: string, slot: string, download = false): string {
  const base = workflowAppsApiPath(
    `/${encodeURIComponent(slug)}/runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(slot)}`,
  );
  return download ? `${base}?download=1` : base;
}

export function workflowExportZipUrl(slug: string, runId: string, include: readonly string[]): string {
  const base = workflowAppsApiPath(
    `/${encodeURIComponent(slug)}/runs/${encodeURIComponent(runId)}/export.zip`,
  );
  if (include.length === 0) return base;
  return `${base}?include=${encodeURIComponent(include.join(','))}`;
}

async function inflateRawBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser does not support built-in DOCX decompression; please upload TXT instead.');
  }
  const stream = new DecompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  await writer.write(new Uint8Array(compressed));
  await writer.close();
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractTextFromWordXml(xml: string): string {
  const paragraphs = xml.split(/<\/w:p>/i);
  const lines: string[] = [];
  for (const para of paragraphs) {
    const runs = Array.from(para.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/gi)).map((m) => decodeXmlEntities(m[1]));
    const line = runs.join('').trim();
    if (line) lines.push(line);
  }
  return lines.join('\n\n');
}

/**
 * Extracts plain text from an uploaded `.txt`, `.md`, or `.docx` file locally in the browser
 * using ZIP central-directory scanning + Web `DecompressionStream('deflate-raw')`.
 */
export async function parseScriptFileLocally(file: File): Promise<{ title: string; script: string }> {
  const maxBytes = 8 * 1024 * 1024;
  if (file.size > maxBytes) {
    throw new Error(`File "${file.name}" exceeds the 8 MB limit.`);
  }
  const baseTitle = file.name.replace(/\.(?:docx|txt|md)$/i, '').trim() || 'Untitled Script';
  if (!/\.docx$/i.test(file.name)) {
    const text = (await file.text()).trim();
    return { title: baseTitle, script: text };
  }

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error(`Could not parse DOCX "${file.name}": invalid archive header.`);
  }

  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder('utf-8');
  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;

  while (cursor + 46 <= cdEnd && cursor + 46 <= bytes.length) {
    if (view.getUint32(cursor, true) !== 0x02014b50) break;
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);
    const entryName = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));

    if (entryName === 'word/document.xml') {
      const localNameLen = view.getUint16(localHeaderOffset + 26, true);
      const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const slice = bytes.subarray(dataStart, dataStart + compressedSize);
      const rawXmlBytes = method === 0 ? slice : method === 8 ? await inflateRawBytes(slice) : null;
      if (!rawXmlBytes) {
        throw new Error(`DOCX "${file.name}" uses an unsupported compression method (${method}).`);
      }
      const xml = decoder.decode(rawXmlBytes);
      return { title: baseTitle, script: extractTextFromWordXml(xml) };
    }
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  throw new Error(`DOCX "${file.name}" does not contain word/document.xml.`);
}
