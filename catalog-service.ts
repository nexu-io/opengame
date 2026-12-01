/**
 * Unified CatalogRegistry service powering opendesign_catalog.
 * Covers templates, skills, design_systems, models_2d, models_3d, and L2 workflow docs
 * (enabling workflow discovery even for MCP hosts without resources/read).
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { WorkspaceStore } from './workspace.ts';
import type { OmTracking } from './shared/tracking.ts';
import type { CatalogKind } from './shared/registries/types.ts';
import { ToolInputError } from './shared/tool-input-error.ts';
import { templateCatalogFor } from './prism-templates.ts';
import { designCatalog } from './shared/design-catalog.ts';
import { gameProjectsFor } from './game-projects.ts';
import { assetManage } from './gateway/capability-center.ts';
import { getWorkflow, phase1WorkflowNames, readWorkflowResource, workflowRegistry } from './shared/workflow.ts';

export type CatalogQueryInput = {
  kind: CatalogKind;
  action: 'list' | 'search' | 'get';
  studio?: 'game' | 'design' | 'motion';
  id?: string;
  query?: string;
  scenario?: string;
  category?: string;
  referencePath?: string;
  limit?: number;
  cursor?: string;
};

function matchesQuery(fields: Array<string | undefined>, query?: string): boolean {
  if (!query || !query.trim()) return true;
  const q = query.trim().toLowerCase();
  return fields.some(f => typeof f === 'string' && f.toLowerCase().includes(q));
}

export async function dispatchCatalogQuery(
  store: WorkspaceStore,
  input: CatalogQueryInput,
  options: {
    origin: string;
    tracking?: OmTracking;
    importAssets: (args: any, opts?: any) => Promise<any>;
  },
): Promise<unknown> {
  const { kind, action, studio, id, query, scenario, category, referencePath, limit, cursor } = input;

  if (kind === 'workflows') {
    if (action === 'get') {
      if (!id) throw new ToolInputError('id (workflow URI or domain/section) is required for workflows get', 'id', 'missing');
      if (id.includes('://')) {
        const res = await readWorkflowResource(id, store.directory);
        if (res.mimeType === 'application/json') {
          return { uri: res.uri, ...JSON.parse(res.text) };
        }
        return { uri: res.uri, mimeType: res.mimeType, content: res.text };
      }
      const parts = id.split('/');
      const domain = parts[0];
      const section = parts[1] ?? 'start';
      const uri = `opendesign://workflow/${domain}/${section}`;
      const res = await readWorkflowResource(uri, store.directory);
      if (res.mimeType === 'application/json') {
        return { uri: res.uri, ...JSON.parse(res.text) };
      }
      return { uri: res.uri, mimeType: res.mimeType, content: res.text };
    }
    const registryItems = Object.entries(workflowRegistry)
      .filter(([wf]) => phase1WorkflowNames.includes(wf))
      .filter(([wf]) => !studio || (studio === 'motion' ? ['production', 'video', 'director', 'template', 'recreate', 'video-to-template'].includes(wf) : wf === studio))
      .flatMap(([workflow, def]) =>
        Object.keys(def.sections).map(section => ({
          id: `${workflow}/${section}`,
          workflow,
          section,
          uri: `opendesign://workflow/${workflow}/${section}`,
          documentId: (def.sections as Record<string, string>)[section],
        })),
      );
    const motionEntry = (!studio || studio === 'motion')
      ? [{
          id: 'motion/start',
          workflow: 'motion',
          section: 'start',
          uri: 'opendesign://workflow/motion/start',
          documentId: 'skills/opendesign/references/motion/start.md',
        }]
      : [];
    const items = [...motionEntry, ...registryItems]
      .filter(item => matchesQuery([item.id, item.workflow, item.section, item.uri, item.documentId], query));
    return {
      kind: 'workflows',
      total: items.length,
      items: typeof limit === 'number' ? items.slice(0, limit) : items,
    };
  }

  if (kind === 'design_systems') {
    const catalog = designCatalog();
    if (action === 'get') {
      if (!id) throw new ToolInputError('id is required for design_systems get', 'id', 'missing');
      const detail = catalog.system(id);
      if (!detail) throw new Error(`NOT_FOUND: Design system ${id} not found`);
      return { system: detail };
    }
    return { kind: 'design_systems', systems: catalog.systems({ q: query, category }) };
  }

  if (kind === 'models_2d' || kind === 'models_3d') {
    const dimension = kind === 'models_2d' ? '2d' : '3d';
    if (action === 'get') {
      throw new ToolInputError('Use opendesign_asset_write(action="acquire_catalog") to adopt a catalog model', 'action', 'invalid_combination');
    }
    const manageAction = action === 'search' || query ? 'search_models' : 'browse_models';
    return assetManage(
      store,
      {
        action: manageAction,
        dimension,
        ...(query ? { query } : {}),
        ...(cursor ? { cursor } : {}),
      },
      options.importAssets,
      options.origin,
      options.tracking,
    );
  }

  if (kind === 'skills') {
    if (studio === 'design') {
      const catalog = designCatalog();
      if (action === 'get') {
        if (!id) throw new ToolInputError('id is required for design skill get', 'id', 'missing');
        if (referencePath) {
          const ref = catalog.skillReference(id, referencePath);
          if (ref === null) throw new Error(`NOT_FOUND: Skill reference ${id}/${referencePath} not found`);
          return { id, referencePath, content: ref };
        }
        const detail = catalog.skill(id);
        if (!detail) throw new Error(`NOT_FOUND: Design skill ${id} not found`);
        return { skill: detail };
      }
      return { kind: 'skills', studio: 'design', skills: catalog.skills({ scenario, q: query }) };
    }
    if (action === 'get') {
      if (!id) throw new ToolInputError('id is required for skills get', 'id', 'missing');
      const designDetail = designCatalog().skill(id);
      if (designDetail && studio !== 'motion') return { studio: 'design', skill: designDetail };
      return templateCatalogFor(store.directory).skillDetail(id);
    }
    const [motionIndex, designSkills] = await Promise.all([
      templateCatalogFor(store.directory).skillIndex(),
      studio === 'motion' ? Promise.resolve([]) : Promise.resolve(designCatalog().skills({ scenario, q: query })),
    ]);
    return {
      kind: 'skills',
      ...(motionIndex ? { motion: motionIndex } : {}),
      ...(studio !== 'motion' ? { design: designSkills } : {}),
    };
  }

  // kind === 'templates'
  if (action === 'get') {
    if (!id) throw new ToolInputError('id is required for templates get', 'id', 'missing');
    if (studio === 'design') {
      const detail = designCatalog().template(id);
      if (!detail) throw new Error(`NOT_FOUND: Design template ${id} not found`);
      const entryContent = await readFile(path.join(detail.dir, detail.entry), 'utf8').catch(() => null);
      return { studio: 'design', template: detail, entryContent };
    }
    if (studio === 'game') {
      const game = await gameProjectsFor(store.directory).get(id);
      return { studio: 'game', template: game };
    }
    if (studio === 'motion') {
      return templateCatalogFor(store.directory).detail(id);
    }
    // Auto-detect across design -> game -> motion
    const designDetail = designCatalog().template(id);
    if (designDetail) {
      const entryContent = await readFile(path.join(designDetail.dir, designDetail.entry), 'utf8').catch(() => null);
      return { studio: 'design', template: designDetail, entryContent };
    }
    try {
      const game = await gameProjectsFor(store.directory).get(id);
      if (game?.source === 'template') return { studio: 'game', template: game };
    } catch { /* fall through to motion templates */ }
    return templateCatalogFor(store.directory).detail(id);
  }

  if (studio === 'design') {
    return { kind: 'templates', studio: 'design', ...designCatalog().templates({ scenario, q: query, limit, cursor }) };
  }
  if (studio === 'game') {
    const catalog = await gameProjectsFor(store.directory).catalog();
    const templates = (catalog.games ?? [])
      .filter((g: any) => g.source === 'template')
      .filter((g: any) => matchesQuery([g.id, g.title, g.description, g.genre, g.style], query));
    return { kind: 'templates', studio: 'game', total: templates.length, templates: typeof limit === 'number' ? templates.slice(0, limit) : templates };
  }
  if (studio === 'motion') {
    return { kind: 'templates', studio: 'motion', ...(await templateCatalogFor(store.directory).index()) };
  }
  const [motionIndex, designTemplates, gameCatalog] = await Promise.all([
    templateCatalogFor(store.directory).index(),
    Promise.resolve(designCatalog().templates({ scenario, q: query, limit: limit ?? 20, cursor })),
    gameProjectsFor(store.directory).catalog(),
  ]);
  const gameTemplates = (gameCatalog.games ?? [])
    .filter((g: any) => g.source === 'template')
    .filter((g: any) => matchesQuery([g.id, g.title, g.description, g.genre], query));
  return {
    kind: 'templates',
    motion: motionIndex,
    design: designTemplates,
    game: { total: gameTemplates.length, templates: gameTemplates.slice(0, limit ?? 20) },
  };
}
