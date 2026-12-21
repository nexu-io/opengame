import type { Pool, PoolClient } from 'pg';
import type { CanvasNode, CanvasEdge } from '../../../../../../packages/opentv-shared/types.ts';
import { digest, type AmrMediaModality } from '../../auth/amr.ts';
import { normalizeCloudMediaModel } from '../../pilot/media.ts';

export type StepModality = AmrMediaModality;

export interface Step {
  nodeId: string;
  parents: string[];
  body: string;
  modality?: StepModality;
}

export interface Plan {
  sessionHash: string;
  steps: Step[];
}

export class InvalidGraph extends Error {}

export async function transaction<T>(db: Pool, work: (cx: PoolClient) => Promise<T>) {
  const cx = await db.connect();
  try {
    await cx.query('BEGIN');
    const result = await work(cx);
    await cx.query('COMMIT');
    return result;
  } catch (error) {
    await cx.query('ROLLBACK');
    throw error;
  } finally {
    cx.release();
  }
}

export function orderKey(workspace: string, job: string, seq: string) {
  return digest(JSON.stringify([workspace, job, seq]));
}

// Freeze only provider inputs and dependency IDs. Never enqueue a cookie or arbitrary node metadata.
export function planSteps(graph: { nodes: CanvasNode[]; edges?: CanvasEdge[] }, target?: string): Step[] {
  if (!Array.isArray(graph?.nodes) || !Array.isArray(graph.edges ?? [])) throw new InvalidGraph();
  const nodes = new Map<string, CanvasNode>();
  const inputs = new Map<string, Set<string>>();
  for (const node of graph.nodes) {
    if (typeof node?.id !== 'string' || !node.id || nodes.has(node.id) || !node.data) throw new InvalidGraph();
    nodes.set(node.id, node);
    inputs.set(node.id, new Set());
  }
  for (const edge of graph.edges ?? []) {
    if (!nodes.has(edge?.source) || !nodes.has(edge.target)) throw new InvalidGraph();
    inputs.get(edge.target)!.add(edge.source);
  }

  const steps: Step[] = [];
  const visited = new Set<string>();
  const pending = new Set<string>();
  function visit(id: string) {
    if (visited.has(id)) return;
    const node = nodes.get(id);
    if (!node || pending.has(id)) throw new InvalidGraph();
    pending.add(id);
    const sources = [...inputs.get(id)!];
    if (!target) sources.forEach(visit);
    pending.delete(id);
    visited.add(id);
    const data = node.data as Record<string, unknown>;
    const rawKind = String(node.type ?? data.nodeType ?? '').trim().toLowerCase();
    const isTextLike = rawKind === 'text' || rawKind === 'script';
    const hasModel = typeof data.model === 'string' && data.model.trim().length > 0;
    // Unpriced text/script/editor/director nodes in a whole-canvas batch act as prompt/structure sources only.
    if (!target && !hasModel && (isTextLike || rawKind === 'editor' || rawKind === 'director' || rawKind === 'stage3d')) {
      return;
    }
    if (isTextLike && !target && !sources.length && !hasModel) return;
    if (!['video', 'image', 'audio', 'text', 'script'].includes(rawKind)) {
      throw new InvalidGraph();
    }
    if (!isTextLike && !hasModel) throw new InvalidGraph();

    const parents: string[] = [];
    const prompts: string[] = [];
    for (const source of sources) {
      const input = nodes.get(source)!;
      const srcData = input.data as Record<string, unknown>;
      const srcKind = String(input.type ?? srcData.nodeType ?? '').trim().toLowerCase();
      if (srcKind === 'text' || srcKind === 'script') {
        prompts.push(String(srcData.outputText ?? srcData.prompt ?? ''));
      } else if (!target && steps.some(s => s.nodeId === source)) {
        parents.push(source);
      }
    }
    prompts.push(typeof data.prompt === 'string' ? data.prompt : '');
    if (
      prompts.some(value => typeof value !== 'string')
      || (data.durationSec !== undefined && (typeof data.durationSec !== 'number' || !Number.isFinite(data.durationSec)))
      || (data.aspectRatio !== undefined && typeof data.aspectRatio !== 'string')
      || (data.resolution !== undefined && typeof data.resolution !== 'string')
      || (data.generateAudio !== undefined && typeof data.generateAudio !== 'boolean')
    ) {
      throw new InvalidGraph();
    }

    const joinedPrompt = prompts.filter(Boolean).join('\n');
    const bareModel = hasModel ? normalizeCloudMediaModel(String(data.model)) : 'google/gemini-3.8-flash';

    if (rawKind === 'image') {
      const aspectRatio = typeof data.aspectRatio === 'string' && data.aspectRatio.trim() ? data.aspectRatio.trim() : '9:16';
      const resolution = typeof data.resolution === 'string' && data.resolution.trim() ? data.resolution.trim() : '1K';
      const body = JSON.stringify({
        model: bareModel,
        prompt: joinedPrompt,
        output: { aspect_ratio: aspectRatio, resolution },
      });
      steps.push({ nodeId: id, parents, body, modality: 'image' });
      return;
    }

    if (rawKind === 'audio') {
      const mode = String(data.mode ?? '').trim().toLowerCase();
      const isMusic = mode === 'text-to-music' || /music/i.test(bareModel);
      const voice = typeof data.voiceId === 'string' && data.voiceId.trim() ? data.voiceId.trim() : 'zh_female_vv_uranus_bigtts';
      const body = isMusic
        ? JSON.stringify({ model: bareModel, parameters: { prompt: joinedPrompt } })
        : JSON.stringify({ model: bareModel, voice, parameters: { text: joinedPrompt } });
      steps.push({ nodeId: id, parents, body, modality: 'audio' });
      return;
    }

    if (isTextLike) {
      const body = JSON.stringify({
        model: bareModel,
        messages: [{ role: 'user', content: joinedPrompt }],
      });
      steps.push({ nodeId: id, parents, body, modality: 'text' });
      return;
    }

    const body = JSON.stringify({
      model: bareModel,
      prompt: joinedPrompt,
      duration: data.durationSec,
      ratio: data.aspectRatio,
      resolution: data.resolution,
      generate_audio: data.generateAudio,
    });
    steps.push({ nodeId: id, parents, body, modality: 'video' });
  }
  if (target) visit(target);
  else for (const id of nodes.keys()) visit(id);
  if (!steps.length) throw new InvalidGraph();
  return steps;
}
