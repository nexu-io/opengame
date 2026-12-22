import { standaloneApiPrefix } from '../../../../../packages/opentv-shared/api-prefix.ts';
import { createHash } from 'node:crypto';
import type { WorkspaceActor } from '../../../../../packages/opentv-shared/cloud-contracts.ts';

export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export type Attribution = Pick<WorkspaceActor, 'workspaceId' | 'memberId' | 'role'>;
export type AmrMediaModality = 'video' | 'image' | 'audio' | 'text';
export class TransientAmrError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'TransientAmrError';
    this.status = status;
  }
}
const videoPath = standaloneApiPrefix + '/v1/media/videos/tasks';
const imageGenPath = standaloneApiPrefix + '/v1/media/images/generations';
const imageEditPath = standaloneApiPrefix + '/v1/media/images/edits';
const imageTaskPath = standaloneApiPrefix + '/v1/media/images/tasks';
const mediaUploadsPath = standaloneApiPrefix + '/v1/media/uploads';
const audioSpeechPath = standaloneApiPrefix + '/v1/media/audio/speech';
const audioMusicPath = standaloneApiPrefix + '/v1/media/audio/music';
const audioSoundEffectsPath = standaloneApiPrefix + '/v1/media/audio/sound-effects';
const audioTaskPath = standaloneApiPrefix + '/v1/media/audio/tasks';
const chatCompletionsPath = '/v1/chat/completions';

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
    timeoutMs = 30_000,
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

  async function fetchIdentity(authUserId: string, workspaceId?: string) {
    if (!/^[\w-]+$/.test(authUserId)) return null;
    if (workspaceId !== undefined && !/^[\w-]+$/.test(workspaceId)) return null;
    const url = new URL(standaloneApiPrefix + '/internal/identity/' + authUserId, base);
    if (workspaceId) url.searchParams.set('workspaceId', workspaceId);
    let response: Response;
    try {
      response = await request(url, {
        headers: { 'x-internal-token': token! }, redirect: 'error', signal: AbortSignal.timeout(8000),
      });
    } catch (err) {
      throw new TransientAmrError(err instanceof Error ? err.message : 'AMR identity request failed');
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429 || response.status >= 500) {
        throw new TransientAmrError(`AMR identity transient HTTP ${response.status}`, response.status);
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
    submit(actor: Attribution, key: string, body: string, modality: AmrMediaModality = 'video') {
      if (modality === 'image') {
        let hasReferenceImages = false;
        try {
          const parsed = JSON.parse(body) as { images?: unknown };
          hasReferenceImages = Array.isArray(parsed.images) && parsed.images.length > 0;
        } catch {
          hasReferenceImages = false;
        }
        return video(actor, hasReferenceImages ? imageEditPath : imageGenPath, key, body, base, 120_000);
      }
      if (modality === 'text') return video(actor, chatCompletionsPath, key, body, linkBase, 120_000);
      if (modality === 'audio') {
        let targetPath = audioSpeechPath;
        try {
          const parsed = JSON.parse(body) as Record<string, unknown>;
          const params = parsed.parameters && typeof parsed.parameters === 'object'
            ? (parsed.parameters as Record<string, unknown>)
            : undefined;
          const modelStr = typeof parsed.model === 'string' ? parsed.model : '';
          if (!parsed.voice && params) {
            if (/sfx|sound[-_]?effect/i.test(modelStr) || (typeof params.text === 'string' && typeof params.prompt !== 'string')) {
              targetPath = audioSoundEffectsPath;
            } else if (typeof params.prompt === 'string') {
              targetPath = audioMusicPath;
            }
          }
        } catch {
          // default speech
        }
        return video(actor, targetPath, key, body, base, 120_000);
      }
      return video(actor, videoPath, key, body, base, 30_000);
    },
    async uploadMedia(
      actor: Attribution,
      bytes: Uint8Array,
      mimeType: string,
      idempotencySeed: string,
    ): Promise<string> {
      const initKey = digest(JSON.stringify(['amr-upload-init', idempotencySeed]));
      const commitKey = digest(JSON.stringify(['amr-upload-commit', idempotencySeed]));
      const createRes = await video(
        actor,
        mediaUploadsPath,
        initKey,
        JSON.stringify({ size_bytes: bytes.byteLength, mime_type: mimeType }),
        base,
        30_000,
      );
      if (!createRes.ok) {
        const errText = await createRes.text().catch(() => '');
        if (createRes.status === 429 || createRes.status >= 500) {
          throw new TransientAmrError(`AMR media upload init transient HTTP ${createRes.status}`, createRes.status);
        }
        throw new Error(`AMR media upload init failed (HTTP ${createRes.status}): ${errText.slice(0, 200)}`);
      }
      const created = (await createRes.json()) as { asset_id?: string; upload_url?: string };
      if (!created.asset_id || !created.upload_url) {
        throw new Error('AMR media upload init returned invalid payload');
      }
      const putRes = await request(created.upload_url, {
        method: 'PUT',
        headers: { 'Content-Type': mimeType, 'Content-Length': String(bytes.byteLength) },
        body: bytes as unknown as BodyInit,
        signal: AbortSignal.timeout(60_000),
      });
      if (!putRes.ok) {
        await putRes.body?.cancel();
        if (putRes.status === 429 || putRes.status >= 500) {
          throw new TransientAmrError(`AMR media upload PUT transient HTTP ${putRes.status}`, putRes.status);
        }
        throw new Error(`AMR media upload PUT failed (HTTP ${putRes.status})`);
      }
      const commitRes = await video(
        actor,
        `${mediaUploadsPath}/${encodeURIComponent(created.asset_id)}/commit`,
        commitKey,
        '{}',
        base,
        30_000,
      );
      if (!commitRes.ok) {
        const errText = await commitRes.text().catch(() => '');
        if (commitRes.status === 429 || commitRes.status >= 500) {
          throw new TransientAmrError(`AMR media upload commit transient HTTP ${commitRes.status}`, commitRes.status);
        }
        throw new Error(`AMR media upload commit failed (HTTP ${commitRes.status}): ${errText.slice(0, 200)}`);
      }
      return created.asset_id;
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
