import { createHash, randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { TvProjectAspectRatio } from '../../../../../../packages/opentv-contracts/canvas-nodes.ts';
import { BUILTIN_WORKFLOW_TEMPLATES } from '../../../../../../packages/opentv-shared/builtin-workflow-templates.ts';
import type { WorkspaceActor } from '../../../../../../packages/opentv-shared/cloud-contracts.ts';
import {
  adaptCanvasNodesForCloud,
  adaptWorkflowTemplateForCloud,
  type CloudCatalogModelEntry,
  type Media,
} from '../../pilot/media.ts';
import {
  DEFAULT_PRISM_OPENTV_RESOURCE_ID as resource, OPENTV_PRISM_PUBLIC_ORIGIN,
  mapPrismPublicationToTemplates, parsePrismTemplatePublication, prismChannelBaseUrl,
} from '../../../../../../packages/opentv-shared/prism-templates.ts';
import type { CanvasDocument, CanvasNode, WorkflowTemplate } from '../../../../../../packages/opentv-shared/types.ts';
import { archiveEntries, isSafeArchiveRelativePath, readDocument, withArchive } from '../../../projects/archive-reader.ts';
import { blobKey, type Storage } from '../../storage/index.ts';
import { stores } from '../assets/media.ts';
import {
  cloneCustomTemplateGraph,
  copyCustomTemplateProjectAssets,
  getWorkspaceCustomTemplate,
  listWorkspaceCustomTemplates,
  type WorkspaceCustomTemplate,
} from '../templates/index.ts';
import { body, name, router, transaction } from './common.ts';
import { canvasFields } from './canvases.ts';

export const projectFields =
  'project_id AS id, title, title AS name, created_at AS "createdAt", active_canvas_id AS "activeCanvasId", aspect_ratio AS "aspectRatio", kind';

const MAX_TEMPLATE_BUNDLE_BYTES = 128 * 1024 * 1024;
const MAX_IMPORT_ARCHIVE_BYTES = 64 * 1024 * 1024;
const MAX_IMPORT_UNCOMPRESSED_BYTES = 128 * 1024 * 1024;
const MAX_IMPORT_ENTRIES = 500;
const MAX_BUNDLE_ASSET_BYTES = 64 * 1024 * 1024;

class ArchiveSizeLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArchiveSizeLimitError';
  }
}

const assetMimeByExt: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg',
  '.srt': 'text/plain', '.vtt': 'text/vtt', '.glb': 'model/gltf-binary', '.json': 'application/json',
};

interface ExtractedBundleCanvas {
  name: string;
  nodes: CanvasNode[];
  edges: unknown[];
  viewport?: unknown;
  consistencyLock?: unknown;
}

interface ExtractedBundleAsset {
  relativePath: string;
  bytes: Buffer;
  sha256: string;
  contentType?: string;
}

interface ExtractedBundleRemoteAsset {
  relativePath: string;
  url: string;
}

interface ExtractedBundle {
  projectName?: string;
  canvases: ExtractedBundleCanvas[];
  assets: ExtractedBundleAsset[];
  remoteAssets: ExtractedBundleRemoteAsset[];
}

function splitPositions(nodes: CanvasNode[]) {
  const positions: Record<string, { x: number; y: number }> = {};
  const stripped = nodes.map(node => {
    if (node.position && Number.isFinite(node.position.x) && Number.isFinite(node.position.y)) {
      positions[node.id] = { x: node.position.x, y: node.position.y };
    }
    const { position: _pos, ...rest } = node;
    const data = { ...rest.data };
    delete data.lastJobId;
    delete data.errorMessage;
    delete data.uploadState;
    return { ...rest, data };
  });
  return { nodes: stripped, positions };
}

async function downloadBundle(
  template: WorkflowTemplate,
  request: typeof fetch,
): Promise<Buffer | undefined> {
  if (!template.bundleUrl) return undefined;
  const response = await request(template.bundleUrl, {
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok || !response.body) {
    throw new Error(`Template bundle unavailable (${response.status})`);
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.byteLength;
    if (total > MAX_TEMPLATE_BUNDLE_BYTES) throw new Error('Template bundle exceeds size limit');
    chunks.push(Buffer.from(chunk));
  }
  const bytes = Buffer.concat(chunks);
  if (template.bundleSha256) {
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (actual !== template.bundleSha256.toLowerCase()) {
      throw new Error('Template bundle checksum mismatch');
    }
  }
  return bytes;
}

async function extractTemplateBundle(
  zipBytes: Buffer,
  fallbackName: string,
  limits: { maxUncompressedBytes?: number; maxEntries?: number } = {},
): Promise<ExtractedBundle> {
  const maxUncompressed = limits.maxUncompressedBytes ?? MAX_IMPORT_UNCOMPRESSED_BYTES;
  const maxEntries = limits.maxEntries ?? MAX_IMPORT_ENTRIES;
  return withArchive(zipBytes, async zip => {
    const fileMap = await archiveEntries(zip);
    if (fileMap.size > maxEntries) {
      throw new ArchiveSizeLimitError(`Archive exceeds maximum entry count (${maxEntries})`);
    }
    let decodedBytes = 0;
    const readBoundedEntry = async (entry: Parameters<typeof readDocument>[1]): Promise<Buffer> => {
      if (entry.uncompressedSize > maxUncompressed || decodedBytes + entry.uncompressedSize > maxUncompressed) {
        throw new ArchiveSizeLimitError(`Archive decoded size exceeds ${maxUncompressed} bytes`);
      }
      const bytes = await readDocument(zip, entry);
      decodedBytes += bytes.length;
      if (decodedBytes > maxUncompressed) {
        throw new ArchiveSizeLimitError(`Archive decoded size exceeds ${maxUncompressed} bytes`);
      }
      return bytes;
    };

    const metaEntry = fileMap.get('project.json');
    if (!metaEntry) throw new Error('Invalid template archive: missing project.json');
    const meta = JSON.parse((await readBoundedEntry(metaEntry)).toString('utf8')) as {
      name?: string;
      canvases?: Array<{ file?: string; name?: string }>;
    };
    const projectName = typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim().slice(0, 256) : undefined;

    const orderedCanvasPaths: string[] = [];
    for (const ref of meta.canvases ?? []) {
      if (ref.file && isSafeArchiveRelativePath(ref.file) && fileMap.has(ref.file)) {
        orderedCanvasPaths.push(ref.file);
      }
    }
    for (const key of fileMap.keys()) {
      if (key.startsWith('canvases/') && key.endsWith('.canvas.json') && !orderedCanvasPaths.includes(key)) {
        orderedCanvasPaths.push(key);
      }
    }

    const canvases: ExtractedBundleCanvas[] = [];
    for (const canvasPath of orderedCanvasPaths) {
      const entry = fileMap.get(canvasPath);
      if (!entry) continue;
      const doc = JSON.parse((await readBoundedEntry(entry)).toString('utf8')) as Partial<CanvasDocument>;
      canvases.push({
        name: (typeof doc.name === 'string' && doc.name.trim()) ? doc.name.trim() : fallbackName,
        nodes: Array.isArray(doc.nodes) ? doc.nodes : [],
        edges: Array.isArray(doc.edges) ? doc.edges : [],
        ...(doc.viewport ? { viewport: doc.viewport } : {}),
        ...(doc.consistencyLock ? { consistencyLock: doc.consistencyLock } : {}),
      });
    }

    const assets: ExtractedBundleAsset[] = [];
    const bundledPaths = new Set<string>();
    for (const [relPath, entry] of fileMap) {
      if (!relPath.startsWith('assets/') || !isSafeArchiveRelativePath(relPath)) continue;
      if (entry.uncompressedSize > MAX_BUNDLE_ASSET_BYTES) continue;
      const bytes = await readBoundedEntry(entry);
      if (!bytes.length) continue;
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      bundledPaths.add(relPath);
      assets.push({
        relativePath: relPath,
        bytes,
        sha256,
        contentType: assetMimeByExt[extname(relPath).toLowerCase()],
      });
    }

    const remoteMap = new Map<string, string>();
    const collectRemote = (refs?: Array<{ relativePath?: string; url?: string; sourceUrl?: string }>) => {
      for (const ref of refs ?? []) {
        const rel = ref.relativePath?.trim();
        const rawUrl = (ref.url || ref.sourceUrl)?.trim();
        if (!rel || !rawUrl || bundledPaths.has(rel) || remoteMap.has(rel)) continue;
        if (rel.length > 256 || rel.includes('\0')) continue;
        const parsed = URL.parse(rawUrl);
        if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password) continue;
        remoteMap.set(rel, parsed.href);
      }
    };
    for (const doc of canvases) {
      for (const node of doc.nodes) {
        collectRemote(node.data?.inputAssets);
        collectRemote(node.data?.outputAssets);
        for (const take of node.data?.takeHistory ?? []) {
          collectRemote(take.outputAssets);
        }
      }
    }
    const remoteAssets = [...remoteMap.entries()].map(([relativePath, url]) => ({ relativePath, url }));

    return { ...(projectName ? { projectName } : {}), canvases, assets, remoteAssets };
  });
}

async function uploadBundleBlobs(store: Storage, workspace: string, assets: ExtractedBundleAsset[]) {
  const seen = new Set<string>();
  const unique = assets.filter(asset => {
    if (seen.has(asset.sha256)) return false;
    seen.add(asset.sha256);
    return true;
  });
  // Upload deduplicated media blobs in small batches before starting the PG transaction.
  for (let i = 0; i < unique.length; i += 6) {
    await Promise.all(unique.slice(i, i + 6).map(async asset => {
      const key = blobKey(workspace, asset.sha256);
      if (!await store.exists(key)) {
        await store.put(key, asset.bytes, asset.contentType);
      }
    }));
  }
}

export interface CloudProjectMetadataInit {
  aspectRatio?: TvProjectAspectRatio;
  kind?: string;
  activeCanvasId?: string;
}

export async function createProject(
  client: PoolClient,
  workspace: string,
  member: string,
  title: string,
  metadata?: CloudProjectMetadataInit,
) {
  const { rows } = await client.query(
    `INSERT INTO tv_projects(workspace_id, project_id, owner_member_id, title, aspect_ratio, kind, active_canvas_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${projectFields}`,
    [
      workspace,
      randomUUID(),
      member,
      title,
      metadata?.aspectRatio ?? null,
      metadata?.kind ?? null,
      metadata?.activeCanvasId ?? null,
    ],
  );
  return rows[0];
}

export const INITIAL_BRIEF_NODE_ID = 'node-initial-prompt';

export function buildInitialBriefNode(initialPrompt: string, label?: string) {
  return {
    id: INITIAL_BRIEF_NODE_ID,
    type: 'text' as const,
    position: { x: 160, y: 160 },
    data: {
      label: label?.trim() || 'Initial Brief',
      prompt: initialPrompt.trim(),
    },
  };
}

export async function createCanvas(
  client: PoolClient,
  workspace: string,
  project: string,
  template?: WorkflowTemplate,
  extracted?: ExtractedBundle,
  options?: {
    aspectRatio?: TvProjectAspectRatio;
    kind?: string;
    initialPrompt?: string;
    initialBriefLabel?: string;
  },
) {
  if (extracted && extracted.canvases.length > 0) {
    const persistedAssets: Array<{ assetId: string; kind: string }> = [];
    for (const asset of extracted.assets) {
      await client.query(
        `INSERT INTO tv_workspace_blobs(workspace_id, sha256, s3_key, size_bytes)
         VALUES ($1, $2, $3, $4) ON CONFLICT (workspace_id, sha256) DO NOTHING`,
        [workspace, asset.sha256, blobKey(workspace, asset.sha256), asset.bytes.length],
      );
      await client.query(
        `INSERT INTO tv_project_assets(workspace_id, project_id, asset_id, blob_sha256)
         VALUES ($1, $2, $3, $4) ON CONFLICT (workspace_id, project_id, asset_id) DO NOTHING`,
        [workspace, project, asset.relativePath, asset.sha256],
      );
      persistedAssets.push({ assetId: asset.relativePath, kind: 'media' });
    }
    for (const remote of extracted.remoteAssets) {
      await client.query(
        `INSERT INTO tv_project_assets(workspace_id, project_id, asset_id, remote_cdn_url)
         VALUES ($1, $2, $3, $4) ON CONFLICT (workspace_id, project_id, asset_id) DO NOTHING`,
        [workspace, project, remote.relativePath, remote.url],
      );
      persistedAssets.push({ assetId: remote.relativePath, kind: 'remote' });
    }

    let firstCanvas;
    for (const doc of extracted.canvases) {
      const { nodes, positions } = splitPositions(doc.nodes);
      const graph = {
        name: doc.name,
        nodes,
        edges: doc.edges,
        ...(doc.viewport ? { viewport: doc.viewport } : {}),
        ...(doc.consistencyLock ? { consistencyLock: doc.consistencyLock } : {}),
        ...(template ? { templateId: template.id } : {}),
      };
      const { rows } = await client.query(
        `INSERT INTO tv_canvases(workspace_id, project_id, canvas_id, graph, node_positions)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${canvasFields}`,
        [workspace, project, randomUUID(), graph, positions],
      );
      firstCanvas ??= rows[0];
    }
    if (firstCanvas?.id) {
      await client.query(
        `UPDATE tv_projects SET active_canvas_id = $3 WHERE workspace_id = $1 AND project_id = $2`,
        [workspace, project, firstCanvas.id],
      );
    }
    return { canvas: firstCanvas, assets: persistedAssets };
  }

  const isCustom = template?.source === 'custom';
  const copiedCustomAssets = isCustom
    ? await copyCustomTemplateProjectAssets(
        client,
        workspace,
        project,
        template as WorkspaceCustomTemplate,
        template.nodes,
      )
    : [];
  const remapped = isCustom
    ? cloneCustomTemplateGraph(template, {
        copiedAssetIds: new Set(copiedCustomAssets.map((a) => a.assetId)),
      })
    : undefined;
  const templateNodes = remapped ? remapped.nodes : template?.nodes;
  const templateEdges = remapped ? remapped.edges : template?.edges;
  const trimmedInitialPrompt = options?.initialPrompt?.trim() || '';
  const fallbackTemplatePrompt =
    template && (!templateNodes || templateNodes.length === 0) && typeof template.creationPrompt === 'string'
      ? template.creationPrompt.trim()
      : '';
  const starterNodes =
    templateNodes && templateNodes.length > 0
      ? templateNodes
      : fallbackTemplatePrompt
        ? [buildInitialBriefNode(fallbackTemplatePrompt, template?.name)]
        : !template && trimmedInitialPrompt
          ? [buildInitialBriefNode(trimmedInitialPrompt, options?.initialBriefLabel)]
          : undefined;
  const { nodes, positions } = starterNodes
    ? splitPositions(starterNodes as CanvasNode[])
    : { nodes: [], positions: {} };
  const graph = template
    ? {
        name: template.name,
        ...(template.aspectRatio ? { aspectRatio: template.aspectRatio } : {}),
        nodes,
        edges: templateEdges ?? [],
        templateId: template.id,
      }
    : {
        name: 'Canvas 1',
        ...(options?.aspectRatio ? { aspectRatio: options.aspectRatio } : {}),
        ...(options?.kind ? { projectKind: options.kind } : {}),
        ...(nodes.length > 0 ? { nodes, edges: [] } : {}),
      };
  const { rows } = await client.query(
    `INSERT INTO tv_canvases(workspace_id, project_id, canvas_id, graph, node_positions)
     VALUES ($1, $2, $3, $4, $5) RETURNING ${canvasFields}`,
    [workspace, project, randomUUID(), graph, positions],
  );
  const canvas = rows[0];
  // Only trusted publication URLs survive the shared mapper. Never fetch media in the API
  // when instantiating lightweight CDN-only catalog entries without a zip bundle.
  const assets = [...copiedCustomAssets];
  for (const [kind, url] of Object.entries({
    cover: template?.coverImageUrl, preview: template?.previewVideoUrl, bundle: template?.bundleUrl,
  })) {
    if (!url) continue;
    const assetId = canvas.id + '-' + kind;
    await client.query(`INSERT INTO tv_project_assets(workspace_id, project_id, asset_id, remote_cdn_url)
      VALUES ($1, $2, $3, $4)`, [workspace, project, assetId, url]);
    assets.push({ assetId, kind });
  }
  if (canvas?.id) {
    await client.query(
      `UPDATE tv_projects SET active_canvas_id = $3 WHERE workspace_id = $1 AND project_id = $2`,
      [workspace, project, canvas.id],
    );
  }
  return { canvas, assets };
}

async function publication(request: typeof fetch) {
  const response = await request(prismChannelBaseUrl(OPENTV_PRISM_PUBLIC_ORIGIN, resource) + 'main.json', {
    redirect: 'error', signal: AbortSignal.timeout(10000),
  });
  if (!response.ok || !response.body) throw new Error('Template catalog unavailable');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > 16 * 1024 * 1024) throw new Error('Template catalog too large');
    chunks.push(chunk);
  }
  return parsePrismTemplatePublication(JSON.parse(Buffer.concat(chunks).toString()), 'prod', resource);
}

function normalizedBuiltinWorkflowTemplates(liveCatalog?: readonly CloudCatalogModelEntry[]): WorkflowTemplate[] {
  return BUILTIN_WORKFLOW_TEMPLATES.map(template => {
    const adapted = adaptWorkflowTemplateForCloud(template, liveCatalog);
    return {
      ...adapted,
      builtin: true,
      source: 'builtin' as const,
      nodeCount: adapted.nodeCount ?? adapted.nodes.length,
      canvasCount: adapted.canvasCount ?? 1,
    };
  });
}

export function mergeBuiltinWithPrismTemplates(
  prismTemplates: readonly WorkflowTemplate[],
  liveCatalog?: readonly CloudCatalogModelEntry[],
): WorkflowTemplate[] {
  const merged: WorkflowTemplate[] = [];
  const seen = new Set<string>();
  for (const item of normalizedBuiltinWorkflowTemplates(liveCatalog)) {
    if (!item?.id || seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  for (const item of prismTemplates) {
    if (!item?.id || seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(adaptWorkflowTemplateForCloud(item, liveCatalog, process.env, { fallbackUnknownModels: true }));
  }
  return merged;
}

export function createCloudTemplateCatalog(request = fetch, cloudMedia?: Pick<Media, 'catalog'>) {
  let cached: ReturnType<typeof publication> | undefined;
  let refreshAt = 0;
  return async function catalog(locale?: string, actor?: WorkspaceActor): Promise<WorkflowTemplate[]> {
    if (!cached || Date.now() >= refreshAt) {
      refreshAt = Date.now() + 300000;
      cached = publication(request).catch(error => {
        cached = undefined;
        throw error;
      });
    }
    let prismTemplates: WorkflowTemplate[] = [];
    try {
      prismTemplates = mapPrismPublicationToTemplates(await cached, locale);
    } catch {
      // fail-open: preserve built-in workflow templates when Prism catalog is unavailable
      prismTemplates = [];
    }
    let liveCatalog: CloudCatalogModelEntry[] | undefined;
    if (cloudMedia && actor) {
      try {
        liveCatalog = await cloudMedia.catalog(actor);
      } catch {
        // fail-open: fall back to deterministic cloud model aliases when live catalog is unavailable
        liveCatalog = undefined;
      }
    }
    return mergeBuiltinWithPrismTemplates(prismTemplates, liveCatalog);
  };
}

export async function extractCloudTemplateBundle(
  template: WorkflowTemplate,
  fallbackName: string,
  request = fetch,
): Promise<ExtractedBundle | undefined> {
  if (!template.bundleUrl) return undefined;
  const zipBytes = await downloadBundle(template, request);
  if (!zipBytes) return undefined;
  return extractTemplateBundle(zipBytes, fallbackName);
}

export function templates(db: Pool, request = fetch, cloudMedia?: Pick<Media, 'catalog'>) {
  const app = router();
  const catalog = createCloudTemplateCatalog(request, cloudMedia);

  app.post('/import', async c => {
    const contentLength = Number(c.req.header('content-length') ?? 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_IMPORT_ARCHIVE_BYTES) {
      return c.json({ error: 'archive_too_large' }, 413);
    }
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    let zipBytes: Buffer;
    let formName: string | undefined;
    if (contentType.includes('multipart/form-data')) {
      const form = await c.req.formData().catch(() => null);
      const uploaded = form?.get('file');
      if (!uploaded || typeof uploaded === 'string') {
        return c.json({ error: 'empty_archive', message: 'Missing multipart file field' }, 400);
      }
      if (uploaded.size > MAX_IMPORT_ARCHIVE_BYTES) {
        return c.json({ error: 'archive_too_large' }, 413);
      }
      zipBytes = Buffer.from(await uploaded.arrayBuffer());
      const rawFormName = form?.get('name');
      if (typeof rawFormName === 'string' && rawFormName.trim()) {
        formName = rawFormName.trim();
      }
    } else {
      const rawStream = c.req.raw.body;
      if (rawStream) {
        const chunks: Buffer[] = [];
        let total = 0;
        for await (const chunk of rawStream) {
          total += chunk.byteLength;
          if (total > MAX_IMPORT_ARCHIVE_BYTES) {
            return c.json({ error: 'archive_too_large' }, 413);
          }
          chunks.push(Buffer.from(chunk));
        }
        zipBytes = Buffer.concat(chunks);
      } else {
        zipBytes = Buffer.from(await c.req.arrayBuffer());
        if (zipBytes.length > MAX_IMPORT_ARCHIVE_BYTES) {
          return c.json({ error: 'archive_too_large' }, 413);
        }
      }
    }
    if (!zipBytes.length) {
      return c.json({ error: 'empty_archive' }, 400);
    }
    const queryName = c.req.query('name')?.trim() || formName;
    const parsedName = queryName ? name.parse(queryName) : undefined;
    let extracted: ExtractedBundle;
    try {
      extracted = await extractTemplateBundle(zipBytes, parsedName ?? 'Imported TV Project');
    } catch (err) {
      if (err instanceof ArchiveSizeLimitError) {
        return c.json({ error: 'archive_too_large', message: err.message }, 413);
      }
      const message = err instanceof Error ? err.message : 'invalid_archive';
      return c.json({ error: 'invalid_archive', message }, 400);
    }
    if (!extracted.canvases.length) {
      return c.json({ error: 'invalid_archive', message: 'Archive contains no canvas documents' }, 400);
    }
    const { workspaceId, memberId } = c.get('actor');
    let liveCatalog: CloudCatalogModelEntry[] | undefined;
    if (cloudMedia) {
      try {
        liveCatalog = await cloudMedia.catalog(c.get('actor'));
      } catch {
        // fail-open: fall back to deterministic cloud model mappings when live catalog is unavailable
        liveCatalog = undefined;
      }
    }
    extracted = {
      ...extracted,
      canvases: extracted.canvases.map((doc) => ({
        ...doc,
        nodes: adaptCanvasNodesForCloud(doc.nodes, liveCatalog, process.env, { fallbackUnknownModels: true }),
      })),
    };
    const store = stores.get(db);
    if (extracted.assets.length > 0) {
      if (!store) return c.json({ error: 'storage_unavailable' }, 503);
      await uploadBundleBlobs(store, workspaceId, extracted.assets);
    }
    const title = parsedName ?? extracted.projectName ?? 'Imported TV Project';
    return transaction(db, async client => {
      const project = await createProject(client, workspaceId, memberId, title);
      return c.json({ project, ...await createCanvas(client, workspaceId, project.id, undefined, extracted) }, 201);
    });
  });

  app.get('/templates', async c => {
    const actor = c.get('actor');
    const [custom, published] = await Promise.all([
      listWorkspaceCustomTemplates(db, actor.workspaceId),
      catalog(c.req.query('locale'), actor),
    ]);
    const seen = new Set(custom.map(t => t.id));
    const templates = [...custom, ...published.filter(t => !seen.has(t.id))];
    return c.json({ templates });
  });
  app.on('POST', ['/from-template', '/:project/canvases/from-template'], async c => {
    const input = await body(c, z.object({ templateId: name, name: name.optional(), locale: name.optional() }));
    const actor = c.get('actor');
    const { workspaceId, memberId } = actor;
    const customTemplate = await getWorkspaceCustomTemplate(db, workspaceId, input.templateId);
    const template = customTemplate ?? (await catalog(input.locale, actor)).find(t => t.id === input.templateId);
    if (!template) return c.notFound();

    const store = stores.get(db);
    let extracted: ExtractedBundle | undefined;
    if (template.bundleUrl && store) {
      const zipBytes = await downloadBundle(template, request);
      if (zipBytes) {
        let liveCatalog: CloudCatalogModelEntry[] | undefined;
        if (cloudMedia) {
          try {
            liveCatalog = await cloudMedia.catalog(actor);
          } catch {
            liveCatalog = undefined;
          }
        }
        const rawExtracted = await extractTemplateBundle(zipBytes, input.name ?? template.name);
        extracted = {
          ...rawExtracted,
          canvases: rawExtracted.canvases.map((doc) => ({
            ...doc,
            nodes: adaptCanvasNodesForCloud(doc.nodes, liveCatalog, process.env, { fallbackUnknownModels: true }),
          })),
        };
        await uploadBundleBlobs(store, workspaceId, extracted.assets);
      }
    }

    const id = c.req.param('project');
    return transaction(db, async client => {
      const templateRatio =
        template.aspectRatio && ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9'].includes(template.aspectRatio)
          ? (template.aspectRatio as TvProjectAspectRatio)
          : undefined;
      const project = id
        ? (await client.query(`SELECT ${projectFields} FROM tv_projects
            WHERE workspace_id = $1 AND project_id = $2 FOR KEY SHARE`, [workspaceId, id])).rows[0]
        : await createProject(client, workspaceId, memberId, input.name ?? template.name, {
            aspectRatio: templateRatio,
          });
      if (!project) return c.notFound();
      const created = await createCanvas(client, workspaceId, project.id, template, extracted);
      return c.json({
        project: {
          ...project,
          ...(created.canvas?.id ? { activeCanvasId: created.canvas.id } : {}),
        },
        ...created,
      }, 201);
    });
  });
  return app;
}
