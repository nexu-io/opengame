import type { PublishApprovals } from '../../../shared/publish-approval.ts';
import { isCloudPublishBrowserActor, requireCloudPublishApproval } from '../../services/publish-approval.ts';
import { Hono, type MiddlewareHandler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { ShelfError } from '@powerformer-internal/shelf-sdk';
import { withGameRequestHeaders } from '../../../gateway/cloud/shelf/request-context.ts';
import { getAuthContext, type AuthEnv } from '../../auth/middleware.ts';
import type { CloudTrackingHandle } from '../../cloud-tracking.ts';
import { CloudError } from '../../contracts/errors.ts';
import { gameMimeForPath, normalizeGamePlayAssetPath } from '../../services/game-play-service.ts';
import { getMimeType } from '../../studio/etag.ts';
import type { MotionWebPublishService } from '../../services/motion-web-publish.ts';
import type { GameWebPublishService } from '../../services/game-web-publish.ts';
import { auditGameRevision, channelExportOptions, exportGameChannel, resolveReleaseRevision } from '../../services/game-release-tools.ts';
import { GAME_CDN_ORIGINS } from '../../../shared/game-preview-policy.ts';

export const gameRequestContext: MiddlewareHandler<AuthEnv> = (c, next) =>
  withGameRequestHeaders(c.req.raw.headers, next);

function publicationRouter() {
  const router = new Hono<AuthEnv>();
  router.onError((error, c) => {
    if (error instanceof ShelfError) {
      error = error.code === 'not_found' ? new CloudError('NOT_FOUND', 'Game file or revision was not found.')
        : new CloudError('STORAGE_ERROR', 'Game storage could not complete the request.');
    }
    if (!(error instanceof CloudError)) throw error;
    if (error.status === 423) c.header('Retry-After', String(error.details?.retryAfterSeconds ?? 3));
    return c.json(error.toJSON(), error.status as ContentfulStatusCode, { 'Cache-Control': 'no-store' });
  });
  return router;
}

export function gameFileRoutes(service: GameWebPublishService, auth?: MiddlewareHandler<AuthEnv>) {
  const router = publicationRouter();
  if (auth) router.use('/:id/files', auth).use('/:id/export', auth).use('/:id/compliance-audit', auth).use('/:id/playtests/:file', auth);
  router.get('/:id/files', async c => {
    const game = await service.project(getAuthContext(c), c.req.param('id'));
    const files = await service.files.list(game, c.req.query('revision'));
    return c.json({ files }, 200, { 'Cache-Control': 'no-store' });
  });
  router.get('/:id/playtests/:file', async c => {
    const game = await service.project(getAuthContext(c), c.req.param('id'));
    const filename = c.req.param('file');
    if (!/^[A-Za-z0-9_-]+\.(?:png|jpe?g|webp)$/i.test(filename)) throw new CloudError('NOT_FOUND', 'Playtest image was not found.');
    const image = await service.files.playtestImage(game, filename);
    if (!image) throw new CloudError('NOT_FOUND', 'Playtest image was not found.');
    return new Response(new Uint8Array(image), { headers: { 'Content-Type': gameMimeForPath(filename), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  });
  router.get('/:id/compliance-audit', async c => {
    const game = await service.project(getAuthContext(c), c.req.param('id'));
    const revision = await resolveReleaseRevision(service.files, game, c.req.query('revision'));
    const chinaStore = ['1', 'true'].includes(c.req.query('chinaStore') ?? '');
    return c.json(await auditGameRevision(service.files, game, revision, chinaStore), 200, { 'Cache-Control': 'no-store' });
  });
  router.get('/:id/export', async c => {
    const actor = getAuthContext(c);
    const game = await service.project(actor, c.req.param('id'));
    const url = new URL(c.req.url);
    if (url.searchParams.has('format') && url.searchParams.get('format') !== 'zip') {
      const options = channelExportOptions(url.searchParams, game.title || game.id);
      const { data, ...report } = await exportGameChannel(service.files, actor, game, c.req.query('revision'), options);
      if (url.searchParams.get('report') === '1') {
        url.searchParams.delete('report');
        url.searchParams.set('revision', report.revision);
        return c.json({ ...report, downloadUrl: url.pathname + url.search }, 200, { 'Cache-Control': 'no-store' });
      }
      return new Response(new Uint8Array(data), { headers: {
        'Content-Type': report.mimeType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': 'attachment; filename="' + encodeURIComponent(report.fileName) + '"',
        'X-OpenMotion-Export-Passed': String(report.passed),
        'Content-Security-Policy': "sandbox; default-src 'none'",
      } });
    }
    const mode = url.searchParams.get('bundle') ?? 'default';
    if (mode !== 'default' && mode !== 'es2017') throw new CloudError('INVALID_ARGUMENT', 'Unsupported bundle mode.');
    const data = await service.files.export(actor, game, c.req.query('revision'), mode);
    return new Response(data, { headers: {
      'Content-Type': 'application/zip', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'attachment; filename="' + encodeURIComponent(game.id) + '.zip"',
    } });
  });
  return router;
}

export function webPublicationRoutes(
  service: GameWebPublishService | MotionWebPublishService, auth: MiddlewareHandler<AuthEnv>,
  gate?: { approvals: PublishApprovals; origin: string; kind: 'motion' | 'game'; cloudTracking?: Pick<CloudTrackingHandle, 'trackMcpPublishApproval'> },
) {
  const router = publicationRouter();
  router.use('/:id', gameRequestContext, auth);
  router.get('/:id', async c => c.json(await service.status(getAuthContext(c), c.req.param('id')), 200, { 'Cache-Control': 'no-store' }));
  router.post('/:id', async c => {
    const payload = await c.req.text();
    let body;
    try { body = JSON.parse(payload || '{}'); }
    catch { throw new CloudError('INVALID_ARGUMENT', 'Expected a JSON publication request.'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new CloudError('INVALID_ARGUMENT', 'Expected a publication object.');
    const actor = getAuthContext(c);
    if (body.workspaceId && body.workspaceId !== actor.workspaceId) throw new CloudError('FORBIDDEN', 'Workspace does not match the signed-in user.');
    const mode = body.deployMode ?? 'publish';
    if (!['publish', 'resume', 'new_link'].includes(mode)) throw new CloudError('INVALID_ARGUMENT', 'Unknown publication mode.');
    if (body.revision !== undefined && (typeof body.revision !== 'string' || !body.revision)) {
      throw new CloudError('INVALID_ARGUMENT', 'Expected a non-empty revision.');
    }
    const id = c.req.param('id');
    let expectedRevision = body.revision as string | undefined;
    let expectedPublication: string | undefined;
    if (gate && !isCloudPublishBrowserActor(actor, c.req.header('Authorization'))) {
      const approval = await requireCloudPublishApproval(gate.approvals, gate.origin, actor, gate.kind, id, mode, body.revision, body.approvalId,
        () => service.approvalSelection(actor, id, mode),
        gate.cloudTracking ? { cloudTracking: gate.cloudTracking } : undefined);
      if (approval.required) return c.json(approval.required, 409, { 'Cache-Control': 'no-store' });
      expectedPublication = approval.expectedPublication;
      expectedRevision = approval.expectedRevision;
    }
    return c.json(await service.change(actor, id, mode, expectedRevision, expectedPublication));
  });
  router.delete('/:id', async c => {
    const actor = getAuthContext(c);
    const id = c.req.param('id');
    let expectedPublication: string | undefined;
    if (gate && !isCloudPublishBrowserActor(actor, c.req.header('Authorization'))) {
      const approval = await requireCloudPublishApproval(gate.approvals, gate.origin, actor, gate.kind, id, 'stop', undefined, c.req.header('X-Publish-Approval-Id'),
        () => service.approvalSelection(actor, id, 'stop'),
        gate.cloudTracking ? { cloudTracking: gate.cloudTracking } : undefined);
      if (approval.required) return c.json(approval.required, 409, { 'Cache-Control': 'no-store' });
      expectedPublication = approval.expectedPublication;
    }
    return c.json(await service.change(actor, id, 'stop', undefined, expectedPublication));
  });
  return router;
}

/** Mounted before session resolution. Shared documents have an opaque origin even on localhost. */
export function publicPreviewRoutes(
  kind: 'game' | 'motion',
  service: {
    origin: string;
    readShare(slug: string, name: string): Promise<Buffer>;
    readShareWithMeta?(slug: string, name: string): Promise<{ data: Buffer; projectId?: string }>;
  },
  appOrigin: string,
  cloudTracking?: Pick<CloudTrackingHandle, 'trackWebShareView'>,
) {
  const router = publicationRouter();
  if (kind === 'game') router.use('*', gameRequestContext);
  router.use('*', async (c, next) => {
    c.header('Origin-Agent-Cluster', '?1');
    c.header('Content-Security-Policy', "sandbox; default-src 'none'");
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    await next();
  });
  router.get('/:slug/*', async c => {
    const slug = c.req.param('slug');
    const prefix = '/share/' + kind + '/' + slug + '/';
    let relative: string;
    try { relative = decodeURIComponent(new URL(c.req.url).pathname.slice(prefix.length)); }
    catch { throw new CloudError('INVALID_PATH', 'Invalid game asset path.'); }
    if (kind === 'motion' && relative && relative.split('/').some(part =>
      !part || part.startsWith('.') || /[\\:\x00-\x1f]/.test(part),
    )) throw new CloudError('INVALID_PATH', 'Invalid Motion preview path.');
    const name = kind === 'motion' ? relative || 'index.html' : normalizeGamePlayAssetPath(relative);
    const loaded = service.readShareWithMeta
      ? await service.readShareWithMeta(slug, name)
      : { data: await service.readShare(slug, name) };
    const { data, projectId } = loaded;
    if (c.req.method === 'GET' && name === 'index.html') {
      try {
        cloudTracking?.trackWebShareView({
          publishTarget: kind,
          shareId: slug,
          projectId,
        });
      } catch {
        // Public share telemetry must never disrupt share serving.
      }
    }
    const assets = service.origin + prefix;
    const scopedScripts = kind === 'motion' ? assets : assets + ' ' + GAME_CDN_ORIGINS;
    const csp = [
      kind === 'motion' ? 'sandbox allow-scripts' : 'sandbox allow-scripts allow-pointer-lock', "default-src 'none'",
      `script-src 'unsafe-inline' 'unsafe-eval' ${scopedScripts}`,
      `style-src 'unsafe-inline' ${assets}`, `img-src data: blob: ${assets}`, `media-src blob: data: ${assets}`,
      `font-src data: ${assets}`, `connect-src blob: data: ${scopedScripts}`,
      ...(kind === 'motion' ? ['frame-src about: blob:', `worker-src blob: ${assets}`] : []),
      "base-uri 'none'", "form-action 'none'", `frame-ancestors 'self' ${appOrigin}`,
    ].join('; ');
    return new Response(new Uint8Array(data), { headers: {
      'Content-Type': kind === 'motion' ? getMimeType(name) : gameMimeForPath(name), 'Content-Security-Policy': csp, 'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer', 'Origin-Agent-Cluster': '?1',
    } });
  });
  router.all('*', c => c.notFound());
  return router;
}
