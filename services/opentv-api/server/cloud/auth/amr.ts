import { standaloneApiPrefix } from '../../../../../packages/opentv-shared/api-prefix.ts';
import { createHash } from 'node:crypto';
import type { WorkspaceActor } from '../../../../../packages/opentv-shared/cloud-contracts.ts';

export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export type Attribution = Pick<WorkspaceActor, 'workspaceId' | 'memberId' | 'role'>;
export type AmrMediaModality = 'video' | 'image' | 'audio' | 'text';
const videoPath = standaloneApiPrefix + '/v1/media/videos/tasks';
const imageGenPath = standaloneApiPrefix + '/v1/media/images/generations';
const imageEditPath = standaloneApiPrefix + '/v1/media/images/edits';
const imageTaskPath = standaloneApiPrefix + '/v1/media/images/tasks';
const audioSpeechPath = standaloneApiPrefix + '/v1/media/audio/speech';
const audioMusicPath = standaloneApiPrefix + '/v1/media/audio/music';
const audioSfxPath = standaloneApiPrefix + '/v1/media/audio/sound-effects';
const audioTaskPath = standaloneApiPrefix + '/v1/media/audio/tasks';
const mediaUploadsPath = standaloneApiPrefix + '/v1/media/uploads';
const chatCompletionsPath = '/v1/chat/completions';

const VALID_REMOTE_ASSET_ID_RE = /^[a-zA-Z0-9_-]{1,180}$/;

export class TransientAmrError extends Error {
  readonly status?: number;
  readonly retryAfterSec?: number;
  constructor(message: string, opts?: { status?: number; retryAfterSec?: number }) {
    super(message);
    this.name = 'TransientAmrError';
    this.status = opts?.status;
    this.retryAfterSec = opts?.retryAfterSec;
  }
}

export function amr(env: NodeJS.ProcessEnv, request = fetch) {
  const base = new URL(env.AMR_API_INTERNAL_URL ?? '');
  const linkBase = env.AMR_LINK_INTERNAL_URL ? new URL(env.AMR_LINK_INTERNAL_URL) : base;
  const token = env.AMR_INTERNAL_TOKEN;
  if (
    !['https:', 'http:'].includes(base.protocol)
    || base.href !== base.origin + '/'
    || !['https:', 'http:'].includes(linkBase.protocol)
    || linkBase.href !== linkBase.origin + '/'
    || !token?.trim()
  ) {
    throw new Error('Invalid AMR configuration');
  }

  function video(
    actor: Attribution,
    path: string,
    key?: string,
    body?: string,
    origin: URL = base,
    timeoutMs = 15000,
  ) {
    return request(new URL(path, origin), {
      method: body ? 'POST' : 'GET', body, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'x-internal-token': token!,
        'x-workspace-team-id': actor.workspaceId,
        'x-workspace-member-id': actor.memberId,
        'x-workspace-role': actor.role,
        ...(key && { 'Idempotency-Key': key }),
        ...(body && { 'Content-Type': 'application/json' }),
      },
    });
  }

  function parseWorkspace(data: any, expectedWorkspaceId?: string): WorkspaceActor | null {
    const ws = data?.workspace;
    if (!ws || typeof ws.workspaceId !== 'string' || !ws.workspaceId.trim()) return null;
    if (expectedWorkspaceId && ws.workspaceId !== expectedWorkspaceId) return null;
    if (![data.appUserId, ws.workspaceMemberId, ws.role].every(v => typeof v === 'string' && v.trim()) ||
        !['active', 'billing_past_due', 'locked'].includes(ws.lifecycleState)) return null;
    return {
      workspaceId: ws.workspaceId,
      appUserId: data.appUserId,
      memberId: ws.workspaceMemberId,
      role: ws.role,
      writable: ws.lifecycleState !== 'locked' && ws.effectiveWriteAccess === 'writable',
    };
  }

  async function fetchIdentity(authUserId: string, workspaceId?: string, throwOnTransient = false) {
    if (!/^[\w-]+$/.test(authUserId)) return null;
    if (workspaceId !== undefined && !/^[\w-]+$/.test(workspaceId)) return null;
    const url = new URL(standaloneApiPrefix + '/internal/identity/' + authUserId, base);
    if (workspaceId) url.searchParams.set('workspaceId', workspaceId);
    let response: Response;
    try {
      response = await request(url, {
        headers: { 'x-internal-token': token! }, redirect: 'error', signal: AbortSignal.timeout(5000),
      });
    } catch (error) {
      if (throwOnTransient) {
        throw new TransientAmrError(error instanceof Error ? error.message : 'Identity request failed');
      }
      throw error;
    }
    if (!response.ok) {
      const retryAfter = Number(response.headers.get('retry-after') ?? '');
      await response.body?.cancel();
      if (throwOnTransient && (response.status === 429 || response.status >= 500 || response.status === 408)) {
        throw new TransientAmrError(`Identity lookup HTTP ${response.status}`, {
          status: response.status,
          retryAfterSec: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
        });
      }
      return null;
    }
    const data = await response.json();
    if (data?.active !== true || data.status !== 'active' || data.accessRevokedAt != null ||
        data.authUserId !== authUserId || typeof data.appUserId !== 'string' || !data.appUserId.trim()) {
      return null;
    }
    return data;
  }

  return {
    async identity(authUserId: string, workspaceId?: string): Promise<{ appUserId: string; actor: WorkspaceActor | null } | null> {
      const data = await fetchIdentity(authUserId, workspaceId);
      if (!data) return null;
      return { appUserId: data.appUserId, actor: parseWorkspace(data, workspaceId) };
    },
    async membership(authUserId: string, workspaceId: string): Promise<WorkspaceActor | null> {
      const data = await fetchIdentity(authUserId, workspaceId);
      return data ? parseWorkspace(data, workspaceId) : null;
    },
    async membershipStrict(authUserId: string, workspaceId: string): Promise<WorkspaceActor | null> {
      const data = await fetchIdentity(authUserId, workspaceId, true);
      return data ? parseWorkspace(data, workspaceId) : null;
    },
    async uploadImage(actor: Attribution, key: string, bytes: Uint8Array, mimeType: string): Promise<string> {
      if (!bytes.byteLength) throw new Error('Empty reference image');
      const createRes = await video(
        actor,
        mediaUploadsPath,
        `${key}-create`,
        JSON.stringify({ size_bytes: bytes.byteLength, mime_type: mimeType }),
        base,
        30000,
      );
      if (!createRes.ok) {
        const status = createRes.status;
        await createRes.body?.cancel();
        if (status === 429 || status >= 500) {
          throw new TransientAmrError(`AMR reference upload init HTTP ${status}`, { status });
        }
        throw new Error(`AMR reference upload init HTTP ${status}`);
      }
      const created = (await createRes.json()) as { asset_id?: unknown; upload_url?: unknown };
      const assetId = created?.asset_id;
      const uploadUrl = created?.upload_url;
      if (
        typeof assetId !== 'string'
        || !VALID_REMOTE_ASSET_ID_RE.test(assetId)
        || typeof uploadUrl !== 'string'
        || !/^https?:\/\//i.test(uploadUrl)
      ) {
        throw new Error('AMR did not return a valid reference upload target');
      }
      // Presigned object storage PUT must not carry AMR internal auth headers.
      const putRes = await request(uploadUrl, {
        method: 'PUT',
        redirect: 'error',
        signal: AbortSignal.timeout(60000),
        headers: {
          'Content-Type': mimeType,
          'Content-Length': String(bytes.byteLength),
        },
        body: bytes as unknown as BodyInit,
      });
      if (!putRes.ok) {
        const status = putRes.status;
        await putRes.body?.cancel();
        if (status === 429 || status >= 500) {
          throw new TransientAmrError(`AMR reference storage PUT HTTP ${status}`, { status });
        }
        throw new Error(`AMR reference storage PUT HTTP ${status}`);
      }
      await putRes.body?.cancel();
      const commitRes = await video(
        actor,
        `${mediaUploadsPath}/${encodeURIComponent(assetId)}/commit`,
        `${key}-commit`,
        JSON.stringify({}),
        base,
        30000,
      );
      if (!commitRes.ok) {
        const status = commitRes.status;
        await commitRes.body?.cancel();
        if (status === 429 || status >= 500) {
          throw new TransientAmrError(`AMR reference upload commit HTTP ${status}`, { status });
        }
        throw new Error(`AMR reference upload commit HTTP ${status}`);
      }
      await commitRes.body?.cancel();
      return assetId;
    },
    submit(actor: Attribution, key: string, body: string, modality: AmrMediaModality = 'video') {
      if (modality === 'image') {
        let isEdit = false;
        try {
          const parsed = JSON.parse(body) as Record<string, unknown>;
          if (Array.isArray(parsed.images) && parsed.images.length > 0) {
            isEdit = true;
          }
        } catch {
          // fall back to text-to-image generation endpoint
        }
        return video(actor, isEdit ? imageEditPath : imageGenPath, key, body, base, 60000);
      }
      if (modality === 'text') return video(actor, chatCompletionsPath, key, body, linkBase, 60000);
      if (modality === 'audio') {
        let targetPath = audioSpeechPath;
        try {
          const parsed = JSON.parse(body) as Record<string, unknown>;
          const params = (parsed.parameters && typeof parsed.parameters === 'object')
            ? (parsed.parameters as Record<string, unknown>)
            : undefined;
          const modelStr = typeof parsed.model === 'string' ? parsed.model : '';
          if (!parsed.voice) {
            if (/sfx|sound[-_]?effects/i.test(modelStr) || (params && typeof params.text === 'string' && typeof params.prompt !== 'string')) {
              targetPath = audioSfxPath;
            } else if (params && typeof params.prompt === 'string') {
              targetPath = audioMusicPath;
            }
          }
        } catch {
          // default speech
        }
        return video(actor, targetPath, key, body, base, 60000);
      }
      return video(actor, videoPath, key, body, base, 30000);
    },
    receipt(actor: Attribution, key: string, fingerprint: string, modality: AmrMediaModality = 'video') {
      if (!/^[a-f0-9]{64}$/.test(fingerprint)) throw new Error('Invalid fingerprint');
      const basePath = modality === 'image' ? imageTaskPath : modality === 'audio' ? audioTaskPath : videoPath;
      return video(actor, basePath + '?fingerprint=' + fingerprint, key);
    },
    inspect(actor: Attribution, taskId: string, modality: AmrMediaModality = 'video') {
      const basePath = modality === 'image' ? imageTaskPath : modality === 'audio' ? audioTaskPath : videoPath;
      return video(actor, basePath + '/' + encodeURIComponent(taskId));
    },
    async pilot(actor: WorkspaceActor) {
      const secret = env.OPENTV_PILOT_SERVICE_TOKEN;
      if (!secret || secret.length < 32 || secret === token || secret === env.OPENDESIGN_PILOT_SERVICE_TOKEN) {
        throw new Error('Dedicated Pilot credential required');
      }
      const response = await request(new URL(standaloneApiPrefix + '/internal/pilot/authorizations', base), {
        method: 'POST', signal: AbortSignal.timeout(5000), redirect: 'error',
        headers: { 'x-opentv-pilot-service-token': secret, 'Content-Type': 'application/json' },
        body: JSON.stringify({ actor: actor.appUserId, workspace: actor.workspaceId }),
      });
      if (!response.ok) throw new Error('Pilot authorization rejected');
      const grant = await response.json();
      if (!grant.id?.startsWith('otv_') || grant.actor !== actor.appUserId || grant.workspace !== actor.workspaceId) {
        throw new Error('Invalid Pilot issuer or scope');
      }
      return grant;
    },
  };
}
export type Amr = ReturnType<typeof amr>;
