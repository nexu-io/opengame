import { cloudPublicationDigest } from './publish-approval.ts';
import { randomUUID } from 'node:crypto';
import { cloudDataKey } from '../../shared/cloud-data-dir.ts';
import { isUuid } from '../../shared/project-validation.ts';
import type { WebPublishMode, WebPublishStatusResponse } from '../../shared/web-publish.ts';
import type { CloudTrackingHandle } from '../cloud-tracking.ts';
import { normalizeClientApp } from '../../tracking/v2/contract.ts';
import type { V2Caller } from '../../tracking/v2/enums.ts';
import { hasMinRole, hasScope, resolveAuthClientAppRaw, type AuthContext } from '../contracts/auth.ts';
import { CloudError } from '../contracts/errors.ts';
import type { GamePublication, GamePublicationStore } from './game-publication-store.ts';
import { publicationRecord } from './game-web-publish.ts';
import { buildMotionSnapshot, type MotionShareSource } from './motion-share-source.ts';
import type { MotionShareStorage } from './motion-share-storage.ts';

const forbidden = () => new CloudError('FORBIDDEN', 'Only the project owner can manage this preview.');
const missing = () => new CloudError('NOT_FOUND', 'Motion share was not found.');

const CLOUD_DATA_PROJECT_KEY_RE = /^ws\/[0-9a-f-]+\/u\/[0-9a-f-]+\/project$/i;

// The built-in disk project has the same local ID in every owner's directory.
function publicationKey(auth: AuthContext, id: string) {
  return id === 'project' ? cloudDataKey(auth) + '/project' : id.toLowerCase();
}

function publicMotionWorkId(storedKey: string): string {
  return CLOUD_DATA_PROJECT_KEY_RE.test(storedKey) ? 'project' : storedKey;
}

function checkOwner(row: GamePublication | null, auth: AuthContext) {
  if (row && (row.ownerId !== auth.userId || row.workspaceId !== auth.workspaceId || row.targetKind !== 'motion')) throw forbidden();
}

export class MotionWebPublishService {
  readonly origin: string;
  private readonly deps: {
    store: GamePublicationStore;
    storage: MotionShareStorage;
    source(auth: AuthContext, id: string): Promise<MotionShareSource>;
    cloudTracking?: CloudTrackingHandle;
  };

  constructor(options: MotionWebPublishService['deps'] & { origin: string }) {
    this.origin = new URL(options.origin).origin;
    this.deps = options;
  }

  private project(auth: AuthContext, id: string, write = false) {
    if (!auth) throw new CloudError('UNAUTHORIZED', 'Sign in to manage this preview.');
    if (auth.authMethod === 'preview_token' || auth.authMethod === 'pilot_turn' || !hasScope(auth, write ? 'projects:write' : 'projects:read')) throw forbidden();
    if (write && (!hasMinRole(auth, 'editor') || (auth.effectiveWriteAccess && auth.effectiveWriteAccess !== 'writable'))) throw forbidden();
    return this.deps.source(auth, isUuid(id) ? id.toLowerCase() : id);
  }

  async status(auth: AuthContext, id: string, _revision?: string): Promise<WebPublishStatusResponse> {
    const project = await this.project(auth, id);
    const row = await this.deps.store.byGame(publicationKey(auth, id));
    checkOwner(row, auth);
    const active = row && publicationRecord(row, 'motion', this.origin, id);
    const publications = active ? [active] : [];
    let freshness: WebPublishStatusResponse['freshness'] = 'unknown';
    let refreshFailed = false;
    if (row) {
      try {
        const bundle = await buildMotionSnapshot(id, project);
        freshness = bundle.contentFingerprint === row.frozenRevision ? 'current' : 'outdated';
      } catch (error) {
        // A removed entry or asset still leaves the frozen link available to manage.
        if (error instanceof CloudError && [401, 403].includes(error.status)) throw error;
        if (error instanceof CloudError && [400, 404].includes(error.status)) freshness = 'outdated';
        else refreshFailed = true;
      }
    }
    return {
      targetKind: 'motion', targetId: id, projectId: id, title: project.title, entryPath: 'index.html',
      accountState: 'signed-in', accountSignedIn: true, active, publications, deployments: publications,
      freshness, fileCount: row?.fileCount, totalBytes: row?.totalBytes,
      ...(refreshFailed && { refreshFailed, refreshError: 'Could not check the current Motion preview.' }),
    };
  }

  async approvalSelection(auth: AuthContext, id: string, mode: WebPublishMode | 'stop', _pinnedRevision?: string) {
    const project = await this.project(auth, id, true);
    const row = await this.deps.store.byGame(publicationKey(auth, id));
    checkOwner(row, auth);
    const revision = mode === 'publish' || mode === 'new_link' ? (await buildMotionSnapshot(id, project)).contentFingerprint : undefined;
    return { digest: cloudPublicationDigest(row), revision, publication: row ? publicationRecord({ ...row, status: 'published' }, 'motion', this.origin, id).url ?? undefined : undefined };
  }

  async change(auth: AuthContext, id: string, mode: WebPublishMode | 'stop', expectedRevision?: string, expectedPublication?: string, _options?: { pinRevision?: boolean }) {
    const project = await this.project(auth, id, true);
    const key = publicationKey(auth, id);
    const freeze = mode === 'publish' || mode === 'new_link';
    const before = freeze ? await this.deps.store.byGame(key) : null;
    checkOwner(before, auth);
    const bundle = freeze ? await buildMotionSnapshot(id, project) : null;
    if (bundle) {
      if (expectedRevision && expectedRevision !== bundle.contentFingerprint) {
        throw new CloudError('REVISION_CONFLICT', 'The Motion preview changed before publication.');
      }
      await this.deps.storage.save(bundle);
    }
    let updated = false;
    const row = await this.deps.store.mutate(key, async previous => {
      checkOwner(previous, auth);
      if (expectedPublication && expectedPublication !== cloudPublicationDigest(previous)) {
        throw new CloudError('REVISION_CONFLICT', 'The public link changed. Request another approval.', { applied: false });
      }
      // Compilation and storage happen outside the database lock. A slow publish cannot undo a later stop or update.
      if (bundle && (
        previous?.version !== before?.version || previous?.status !== before?.status
        || previous?.updatedAt.getTime() !== before?.updatedAt.getTime()
      )) {
        throw new CloudError('REVISION_CONFLICT', 'The share link changed during publication. Refresh and try again.');
      }
      updated = Boolean(previous);
      const now = new Date();
      if (!bundle) {
        if (!previous) throw missing();
        return { ...previous, status: mode === 'stop' ? 'stopped' : 'published', updatedAt: now };
      }
      return {
        id: previous?.id ?? randomUUID(), targetKind: 'motion', gameId: key, title: project.title,
        workspaceId: auth.workspaceId, ownerId: auth.userId, shelfProjectId: null, webSdkFallback: null,
        slug: mode === 'new_link' ? randomUUID() : previous?.slug ?? randomUUID(),
        status: 'published', frozenRevision: bundle.contentFingerprint, version: (previous?.version ?? 0) + 1,
        fileCount: bundle.fileCount, totalBytes: bundle.totalBytes, publishedAt: now, updatedAt: now,
      };
    });
    const publication = publicationRecord(row, 'motion', this.origin, id);
    if ((mode === 'publish' && !updated) || mode === 'new_link') {
      const caller: V2Caller =
        auth.authMethod === 'pilot_turn'
          ? 'own_agent'
          : auth.entry === 'mcp' || auth.authMethod === 'oauth_bearer'
            ? 'external_client'
            : 'user';
      const clientApp =
        caller === 'external_client'
          ? normalizeClientApp(resolveAuthClientAppRaw(auth)).clientApp
          : undefined;
      this.deps.cloudTracking?.trackShareCreated(
        {
          accountId: auth.appUserId ?? auth.userId,
          workspaceId: auth.externalWorkspaceId ?? null,
          workspaceType: auth.workspaceType ?? 'personal',
          email: auth.email ?? null,
          studio: 'motion',
          workType: 'motion',
          surface: caller === 'external_client' ? 'external_mcp' : 'cloud_web',
          traceId: row.id,
        },
        {
          share_id: row.slug,
          work_id: id,
          share_target: 'cloud_link',
          is_regenerated: mode === 'new_link',
          caller,
          ...(clientApp ? { client_app: clientApp } : {}),
        },
      );
    }
    return { publication, deployment: publication, url: publication.url, updated };
  }

  async readShare(slug: string, name: string) {
    const row = isUuid(slug) ? await this.deps.store.bySlug(slug) : null;
    if (row?.targetKind !== 'motion' || row.status !== 'published') throw missing();
    return this.deps.storage.read(row.frozenRevision, name);
  }

  async getShareTrackingMeta(slug: string): Promise<{ workId: string; ownerId: string } | null> {
    const row = isUuid(slug) ? await this.deps.store.bySlug(slug) : null;
    if (row?.targetKind !== 'motion' || row.status !== 'published') return null;
    return { workId: publicMotionWorkId(row.gameId), ownerId: row.ownerId };
  }
}
