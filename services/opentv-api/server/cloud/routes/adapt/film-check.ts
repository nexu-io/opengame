import type { Pool } from 'pg';
import type { WorkspaceActor } from '../../../../../../packages/opentv-shared/cloud-contracts.ts';
import { reviewProductionFilm } from './production-review.ts';
import type { FilmShot } from './direction/film-review.ts';

// A review is read-only with respect to video production. It cannot enqueue
// shots, update a price confirmation or change a canvas.
export async function checkFilm(db: Pool, env: NodeJS.ProcessEnv, actor: WorkspaceActor,
  projectId: string, assetId: string, shots: FilmShot[]) {
  const base = new URL(env.AMR_LINK_INTERNAL_URL || env.AMR_API_INTERNAL_URL!);
  if (!['https:', 'http:'].includes(base.protocol) || base.href !== base.origin + '/') throw new Error('Invalid AMR origin');
  const signal = AbortSignal.timeout(195000);
  return reviewProductionFilm({
    db, workspaceId: actor.workspaceId, projectId, assetId, shots, signal,
    generate: async ({ system, prompt, video }) => {
      const response = await fetch(new URL('/v1/chat/completions', base), {
        method: 'POST', redirect: 'error', signal, headers: {
          'x-internal-token': env.AMR_INTERNAL_TOKEN!, 'x-workspace-team-id': actor.workspaceId,
          'x-workspace-member-id': actor.memberId,
          'Idempotency-Key': 'film-review-' + assetId, 'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: env.OPENTV_ADAPT_FILM_MODEL?.trim() || 'google/gemini-4-neon',
          max_tokens: 8192, response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: 'Return JSON only. ' + system },
            { role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: video } }] },
          ],
        }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('Review unavailable');
      }
      const choice = (await response.json()).choices?.[0];
      if (choice?.finish_reason && choice.finish_reason !== 'stop') throw new Error('Incomplete review');
      return choice.message.content;
    },
  });
}
