import type { CloudCanvas } from '../../../../../packages/opentv-shared/cloud-contracts.ts';
import type { CanvasDocument, ProjectMetadata } from '../../../../../packages/opentv-shared/types.ts';
import { cloudSignal } from './cloud.ts';

export type CloudRequest = <T>(path: string, init?: RequestInit) => Promise<T>;
export type CanvasRow = CloudCanvas & { id: string };
type ProjectRow = Pick<ProjectMetadata, 'id' | 'name' | 'createdAt'>;

export function projectDocument(row: ProjectRow, docs: CanvasDocument[] = []): ProjectMetadata {
  return {
    kind: 'short-drama', rootDir: '', aspectRatio: '9:16', totalCostUsd: 0, updatedAt: row.createdAt,
    ...row, activeCanvasId: docs[0]?.id ?? '',
    canvases: docs.map(({ id, name, updatedAt, nodes }, order) =>
      ({ id, name, updatedAt, order, nodeCount: nodes.length, file: '' })),
  };
}

export function canvasDocument(projectId: string, row: CanvasRow): CanvasDocument {
  const graph = row.graph as Partial<CanvasDocument>;
  const now = new Date().toISOString();
  return {
    ...graph, id: row.id, projectId, revision: row.revision,
    name: graph.name || row.id, createdAt: graph.createdAt ?? now, updatedAt: now,
    edges: graph.edges ?? [],
    nodes: (graph.nodes ?? []).map(node => ({
      ...node, position: row.nodePositions[node.id] ?? node.position ?? { x: 0, y: 0 },
    })),
  };
}

export function createdProject(data: { project: ProjectRow; canvas: CanvasRow }) {
  const canvas = canvasDocument(data.project.id, data.canvas);
  return { project: projectDocument(data.project, [canvas]), canvas, draftScope: undefined };
}

// Never let a whole-graph write put stale drag coordinates back into the database.
function structure(doc: CanvasDocument) {
  const { id: _id, revision: _revision, projectId: _project, createdAt: _created,
    updatedAt: _updated, nodes, viewport: _viewport, ...fields } = doc;
  return { ...fields, nodes: nodes.map(({ position: _position, ...node }) => node) };
}

export async function writeCloudCanvas(request: CloudRequest, doc: CanvasDocument, base?: CanvasDocument) {
  const path = '/projects/' + encodeURIComponent(doc.projectId) + '/canvases/' + encodeURIComponent(doc.id);
  const signal = cloudSignal();
  const graph = structure(doc);
  const before = new Map(base?.nodes.map(node => [node.id, node.position]));
  const positions = Object.fromEntries(doc.nodes.flatMap(({ id, position }) => {
    const old = before.get(id);
    return old?.x === position.x && old.y === position.y ? [] : [[id, position]];
  }));
  let revision = doc.revision;
  if (!base || JSON.stringify(structure(base)) !== JSON.stringify(graph)) {
    const saved = await request<CanvasRow>(path, {
      method: 'PUT', body: JSON.stringify({ revision, graph }), signal,
    });
    revision = saved.revision;
  }
  if (Object.keys(positions).length) {
    signal?.throwIfAborted();
    // PATCH acknowledges positions only. A different returned revision belongs
    // to a concurrent structural editor and must not become our next PUT base.
    await request(path + '/positions', { method: 'PATCH', body: JSON.stringify({ positions }), signal });
  }
  return { ...doc, revision };
}
