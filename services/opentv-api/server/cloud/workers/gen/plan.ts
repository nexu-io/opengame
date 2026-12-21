import type { Pool, PoolClient } from 'pg';
import type { CanvasNode, CanvasEdge } from '../../../../../../packages/opentv-shared/types.ts';
import { digest } from '../../auth/amr.ts';

export interface Step {
  nodeId: string;
  parents: string[];
  body: string;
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
    const data = node.data;
    const kind = node.type ?? data.nodeType;
    if (kind === 'text' && !target && !sources.length) return;
    if (kind !== 'video' || typeof data.model !== 'string' || !data.model.trim()) throw new InvalidGraph();
    const parents: string[] = [];
    const prompts: string[] = [];
    for (const source of sources) {
      const input = nodes.get(source)!;
      if ((input.type ?? input.data.nodeType) === 'text') prompts.push(input.data.outputText ?? input.data.prompt ?? '');
      else if (!target) parents.push(source);
    }
    prompts.push(data.prompt ?? '');
    if (prompts.some(value => typeof value !== 'string') ||
        (data.durationSec !== undefined && !Number.isFinite(data.durationSec)) ||
        (data.aspectRatio !== undefined && typeof data.aspectRatio !== 'string') ||
        (data.resolution !== undefined && typeof data.resolution !== 'string') ||
        (data.generateAudio !== undefined && typeof data.generateAudio !== 'boolean')) throw new InvalidGraph();
    const body = JSON.stringify({
      model: data.model, prompt: prompts.filter(Boolean).join('\n'),
      duration: data.durationSec, ratio: data.aspectRatio, resolution: data.resolution,
      generate_audio: data.generateAudio,
    });
    steps.push({ nodeId: id, parents, body });
  }
  if (target) visit(target);
  else for (const id of nodes.keys()) visit(id);
  if (!steps.length) throw new InvalidGraph();
  return steps;
}
