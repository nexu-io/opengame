import { z } from 'zod';
import { standaloneApiPrefix } from '../../../../../packages/opentv-shared/api-prefix.ts';
import type { WorkspaceActor } from '../../../../../packages/opentv-shared/cloud-contracts.ts';
import { Denied, id } from './access.ts';

export const node = z.looseObject({ id, data: z.record(z.string(), z.unknown()) });
export const edge = z.looseObject({ source: id, target: id });
export const graphSchema = z.looseObject({
  nodes: z.array(node).default([]),
  edges: z.array(edge).default([]),
});
const mediaInput = z.object({
  model: z.string().min(1).max(256),
  resolution: z.string().min(1).max(32).optional(),
  durationSec: z.number().int().positive().optional(),
  aspectRatio: z.string().optional(),
  generateAudio: z.boolean().optional(),
  batchCount: z.literal(1).optional(),
});

export function media(env: NodeJS.ProcessEnv, request = fetch) {
  async function call(actor: WorkspaceActor, path: string, body?: object) {
    const origin = new URL(env.AMR_API_INTERNAL_URL!);
    if (
      origin.href !== origin.origin + '/' ||
      !env.AMR_INTERNAL_TOKEN ||
      !['https:', 'http:'].includes(origin.protocol)
    )
      throw new Denied(503, 'INVALID_AMR');
    const response = await request(new URL(standaloneApiPrefix + '/v1/media/' + path, origin), {
      method: body ? 'POST' : 'GET',
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: {
        'x-internal-token': env.AMR_INTERNAL_TOKEN,
        'x-workspace-team-id': actor.workspaceId,
        'x-workspace-member-id': actor.memberId,
        'x-workspace-role': actor.role,
        'Content-Type': 'application/json',
      },
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new Denied(response.status === 403 ? 403 : 503, 'MEDIA_UNAVAILABLE');
    }
    return response.json();
  }
  return {
    async models(actor: WorkspaceActor) {
      const result = await call(actor, 'models');
      return z.array(z.object({ model: z.string(), kind: z.string() })).parse(result.models);
    },
    async estimate(actor: WorkspaceActor, data: unknown) {
      const spec = mediaInput.parse(data);
      const price = await call(actor, 'pricing/estimate', {
        mode: 'exact',
        model: spec.model.replace(/^opendesign:/, ''),
        operation: 'generations',
        ...(spec.resolution ? { resolution: spec.resolution } : {}),
        ratio: spec.aspectRatio,
        duration: spec.durationSec,
        size: spec.durationSec ? undefined : spec.resolution,
        audio: spec.generateAudio === undefined ? undefined : spec.generateAudio ? 'on' : 'off',
      });
      if (price?.exact !== true || price.range || !Number.isSafeInteger(price.credits) || price.credits <= 0) {
        throw new Denied(409, 'EXACT_PRICE_REQUIRED');
      }
      return BigInt(price.credits);
    },
  };
}
export type Media = ReturnType<typeof media>;
