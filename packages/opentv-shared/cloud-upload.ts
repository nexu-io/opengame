import { smallUploadLimit, type InitUploadRequest } from './cloud-contracts.ts';

type Plan<T> = { deduplicated: true } & T | {
  deduplicated: false; uploadId: string; partSizeBytes: number;
  parts: { partNumber: number; putUrl: string }[];
};

// Share the TV upload protocol without importing the embedded studio's
// workspace state or sending its authorization headers to object storage.
export async function uploadCloudBlob<T extends { blobSha256: string }>(
  request: <Result>(path: string, init: RequestInit) => Promise<Result>,
  putPart: (url: string, body: Blob, signal: AbortSignal) => Promise<string>,
  signal: AbortSignal, file: Blob, projectId?: string,
): Promise<T> {
  if (!signal || !file.size) throw new Error('Invalid cloud upload');
  const input: InitUploadRequest = { projectId, sizeBytes: file.size };
  if (file.size < smallUploadLimit && globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    input.sha256 = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
  }
  signal.throwIfAborted();
  const path = '/assets/uploads/';
  const plan = await request<Plan<T>>(path + 'init', { method: 'POST', body: JSON.stringify(input), signal });
  if (plan.deduplicated) return plan;
  const { partSizeBytes: size } = plan;
  if (!Number.isSafeInteger(size) || size <= 0 || plan.parts.length !== Math.ceil(file.size / size)) {
    throw new Error('Invalid upload plan');
  }
  const parts = [];
  for (const [index, { putUrl, partNumber }] of plan.parts.entries()) {
    if (partNumber !== index + 1) throw new Error('Invalid upload order');
    const etag = await putPart(putUrl, file.slice(index * size, partNumber * size), signal);
    parts.push({ partNumber, etag });
  }
  signal.throwIfAborted();
  return request(path + encodeURIComponent(plan.uploadId) + '/commit', {
    method: 'POST', body: JSON.stringify({ parts }), signal,
  });
}
