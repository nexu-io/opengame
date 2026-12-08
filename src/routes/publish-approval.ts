import { Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { publishApprovalId, type PublishApprovals } from '../../shared/publish-approval.ts';
import { isPublishApprovalSubmission, publishApprovalPage, publishApprovalPageHeaders } from '../../shared/publish-approval-page.ts';
import { getAuthContext, type AuthEnv } from '../auth/middleware.ts';
import type { CloudTrackingHandle } from '../cloud-tracking.ts';
import { cloudPublishIdentity, isCloudPublishBrowserActor } from '../services/publish-approval.ts';

export function publishApprovalRoutes(
  approvals: PublishApprovals,
  auth: MiddlewareHandler<AuthEnv>,
  origin: string,
  cloudTracking?: Pick<CloudTrackingHandle, 'trackMcpPublishApproval'>,
) {
  const router = new Hono<AuthEnv>();
  router.use('/:id', async (c, next) => {
    const response = await auth(c, next);
    const result = response instanceof Response ? response : c.res;
    return result.status === 401
      ? new Response(publishApprovalPage('signed_out'), { status: 401, headers: publishApprovalPageHeaders })
      : result;
  });
  router.post('/:id', bodyLimit({ maxSize: 1024, onError: () =>
    new Response(publishApprovalPage('unavailable'), { status: 413, headers: publishApprovalPageHeaders })
  }));
  router.on(['GET', 'POST'], '/:id', async c => {
    const id = c.req.param('id');
    const actor = getAuthContext(c);
    const respond = (status: number, state: Parameters<typeof publishApprovalPage>[0], record?: Parameters<typeof publishApprovalPage>[1]) =>
      new Response(publishApprovalPage(state, record), { status, headers: publishApprovalPageHeaders });
    if (!isCloudPublishBrowserActor(actor, c.req.header('Authorization'))) return respond(401, 'signed_out');
    if (!publishApprovalId.test(id)) return respond(404, 'unavailable');

    const identity = cloudPublishIdentity(actor);
    const record = await approvals.read(id, identity);
    if (!record) return respond(404, 'unavailable');
    const actorUserId = actor.appUserId ?? actor.userId;
    const approvalAction = record.parameters.action ?? record.action;
    if (c.req.method === 'GET') {
      cloudTracking?.trackMcpPublishApproval({
        stage: 'viewed',
        publishTarget: record.kind,
        action: approvalAction,
        decision: record.approved ? 'approved' : 'pending',
        projectId: record.project,
        userId: actorUserId,
      });
      return respond(200, record.approved ? 'approved' : 'pending', record);
    }
    if (!isPublishApprovalSubmission({
      origin: c.req.header('Origin'), site: c.req.header('Sec-Fetch-Site'), mode: c.req.header('Sec-Fetch-Mode'),
      destination: c.req.header('Sec-Fetch-Dest'), activation: c.req.header('Sec-Fetch-User'),
    }, origin)) return respond(403, 'unavailable');
    const decision = new URLSearchParams(await c.req.text()).get('decision');
    if (decision !== 'approve' && decision !== 'decline') return respond(400, 'unavailable');
    const decided = await approvals.decide(id, identity, decision === 'approve');
    cloudTracking?.trackMcpPublishApproval({
      stage: 'decided',
      publishTarget: record.kind,
      action: approvalAction,
      decision: decided ? (decision === 'approve' ? 'approved' : 'declined') : 'expired_or_conflict',
      projectId: record.project,
      userId: actorUserId,
    });
    if (!decided) return respond(409, 'unavailable');
    return respond(200, decision === 'approve' ? 'approved' : 'declined');
  });
  return router;
}
