import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { cloudPrefix } from '../../../../../../packages/opentv-shared/cloud-contracts.ts';
import { digest as hash } from '../../auth/amr.ts';
import { resolvePublicUrl } from '../../workers/media/url.ts';
import { digest, name } from '../projects/common.ts';

const samplesBase = 'https://raw.githubusercontent.com/nexu-io/opentv/d8864bf05e897e85b7be1308882c36206ff6cb0e/examples/';
export const samples = ([
  { id: 'sample-neon-rain', dir: 'short-drama-neon-rain', title: 'Neon Rain', aspectRatio: '9:16' },
  { id: 'sample-cyber-changan', dir: 'comic-drama-cyber-changan', title: 'Cyber Chang’an', aspectRatio: '16:9' },
] as const).map(({ dir, ...sample }) => ({
  ...sample, titleEn: sample.title, durationSec: 10.2,
  coverUrl: samplesBase + dir + '/thumb-1.webp', videoUrl: samplesBase + dir + '/final.mp4',
}));

export const reference = z.strictObject({
  blobSha256: digest.optional(), fileHash: digest.optional(), storyText: z.string().trim().min(1).max(15000).optional(),
  videoUrl: z.string().trim().min(1).max(8192).optional(), sampleId: name.optional(),
  title: name.optional(), aspectRatio: z.enum(['9:16','16:9','1:1']).optional(), force: z.boolean().optional(),
  startSec: z.number().nonnegative().optional(), endSec: z.number().positive().optional(),
}).refine(x => [x.storyText, x.videoUrl, x.sampleId, x.blobSha256 ?? x.fileHash].filter(Boolean).length === 1
  && (!x.blobSha256 || !x.fileHash || x.fileHash === x.blobSha256) && (!x.endSec || x.endSec > (x.startSec ?? 0)));

export async function source(input: z.infer<typeof reference>) {
  const sha = input.blobSha256 ?? input.fileHash;
  const sample = samples.find(s => s.id === input.sampleId);
  if (input.sampleId && !sample) return;
  let url = input.videoUrl;
  if (url) {
    if (!/\.(mp4|mov|webm)$/i.test(URL.parse(url)?.pathname ?? '')) return;
    try {
      const { url: safe } = await resolvePublicUrl(url);
      safe.hash = '';
      url = safe.href;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'UNSAFE_URL') return;
      throw error;
    }
  }
  const kind = sha ? 'upload' : sample ? 'sample' : url ? 'direct_url' : 'story_text';
  const key = hash(JSON.stringify([kind, sha ?? sample?.id ?? url ?? input.storyText, input.startSec ?? 0, input.endSec]));
  return { kind, key, sha, videoUrl: url ?? sample?.videoUrl, storyText: input.storyText,
    title: input.title ?? sample?.title ?? 'AdaptStudio', aspectRatio: input.aspectRatio ?? sample?.aspectRatio ?? '9:16' as const };
}

export type Reference = NonNullable<Awaited<ReturnType<typeof source>>>;
export const binding = z.object({ analysisId: name, runId: name.optional() });
export const draftSchema = z.looseObject({
  ...binding.shape, recommendedVideoModel: name.optional(), revision: z.int().positive().optional(), adaptedTitle: name.optional(),
  characters: z.array(z.looseObject({ libraryItemId: name.optional(), photoUrl: z.string().optional() })).max(8).optional(),
  aspectRatio: z.enum(['9:16','16:9','1:1']).optional(),
  shots: z.array(z.looseObject({
    index: z.int().positive(), title: name.optional(), durationSec: z.number().positive().optional(),
    visualPrompt: z.string().optional(), motionPrompt: z.string().optional(), dialogue: z.string().optional(),
  })).max(300).optional(),
});
export type Draft = z.infer<typeof draftSchema>;
type Run = { draft?: Draft; workflow?: Record<string, unknown> };

// 0008 has a single text payload and no draft/manifest columns. Keep one versioned
// document per source. Writers lock the source before merging a single run.
export interface Document {
  version: 1;
  storyText?: string;
  analysisJobId?: string;
  analysis: Record<string, unknown> & { id: string; sourceTitle: string; sourceKind: string; aspectRatio: '9:16' | '16:9' | '1:1' };
  media: Record<string, string>;
  runs: Record<string, Run>;
  updatedAt: string;
}

export function initial(id: string, ref: Reference): Document {
  const createdAt = new Date().toISOString();
  return {
    version: 1, storyText: ref.storyText, updatedAt: createdAt, media: {}, runs: {},
    analysis: {
      id,
      sourceKind: ref.kind === 'story_text' ? 'story' : ref.kind === 'direct_url' ? 'url' : ref.kind,
      sourceTitle: ref.title,
      aspectRatio: ref.aspectRatio,
      createdAt,
      modelUsed: '',
      logline: '',
      viralFormula: { openingHook: '', coreConflict: '', turningPoint: '', pacingNote: '' },
      characters: [],
      relationships: [],
      beats: [],
      suggestions: [],
    },
  };
}

export async function save(tx: PoolClient, ws: string, doc: Document) {
  doc.updatedAt = new Date().toISOString();
  await tx.query('UPDATE tv_adapt_sources SET source_text=$3 WHERE workspace_id=$1 AND source_id=$2',
    [ws, doc.analysis.id, JSON.stringify(doc)]);
}

type Row = { source_id: string; source_kind: string; source_text: string | null; blob_sha256: string | null;
  run_id: string; status: string; project_id: string | null; created_at: Date };

const fields = `s.source_id,s.source_kind,s.source_text,s.blob_sha256,r.run_id,r.status,r.project_id,r.created_at
  FROM tv_adapt_sources s JOIN tv_adapt_runs r USING(workspace_id,source_id)
  WHERE s.workspace_id=$1`;

function read(row: Row) {
  // Prior rows can contain plain story text or only a blob.
  if (row.source_text?.startsWith('{"version":1,')) {
    try {
      const doc: Document = JSON.parse(row.source_text);
      if (doc.analysis?.id === row.source_id && doc.media && doc.runs) return doc;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return initial(row.source_id, { kind: row.source_kind, title: 'AdaptStudio', aspectRatio: '9:16',
    key: '', sha: row.blob_sha256 ?? undefined, storyText: row.source_text ?? undefined, videoUrl: undefined });
}

export async function session(db: Pool | PoolClient, ws: string, id: string, run?: string, lock = false) {
  const { rows } = await db.query<Row>('SELECT ' + fields + ' AND s.source_id=$2 ORDER BY r.created_at DESC,r.run_id'
    + (lock ? ' FOR UPDATE OF s,r' : ''), [ws, id]);
  const row = run ? rows.find(r => r.run_id === run) : rows[0];
  if (!row) return;
  const doc = read(row);
  const current = doc.runs[row.run_id] ?? {};
  const runs = rows.map(r => ({
    runId: r.run_id, projectId: r.project_id, status: r.status, createdAt: r.created_at,
    adaptedTitle: doc.runs[r.run_id]?.draft?.adaptedTitle ?? '', shotCount: doc.runs[r.run_id]?.draft?.shots?.length ?? 0,
  }));
  return { doc, row, detail: { analysis: doc.analysis, activeRunId: row.run_id, runs,
    draft: current.draft ?? null, workflow: current.workflow ?? null, status: row.status, projectId: row.project_id } };
}

export async function sessions(db: Pool | PoolClient, ws: string, key?: string) {
  const { rows } = await db.query<Row>(`SELECT DISTINCT ON (s.source_id) ${fields}
    AND ($2::text IS NULL OR s.source_key=$2) ORDER BY s.source_id,r.created_at DESC,r.run_id`, [ws, key]);
  return rows.map(row => {
    const doc = read(row);
    const run = doc.runs[row.run_id];
    return { analysisId: row.source_id, latestRunId: row.run_id, sourceTitle: doc.analysis.sourceTitle,
      sourceKind: doc.analysis.sourceKind, aspectRatio: doc.analysis.aspectRatio, projectId: row.project_id,
      adaptedTitle: run?.draft?.adaptedTitle, canvasId: run?.workflow?.canvasId, status: row.status,
      runCount: Object.keys(doc.runs).length, updatedAt: doc.updatedAt,
      stage: run?.workflow ? 'ready' : run?.draft ? 'drafted' : 'analyzed' };
  }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function addRun(tx: PoolClient, ws: string, doc: Document, draft?: Draft) {
  const runId = randomUUID();
  doc.runs[runId] = draft ? { draft: { ...draft, runId, revision: 1 } } : {};
  await tx.query(`INSERT INTO tv_adapt_runs(workspace_id,source_id,run_id,status) VALUES ($1,$2,$3,$4)`,
    [ws, doc.analysis.id, runId, draft ? 'drafted' : 'queued']);
  await save(tx, ws, doc);
  return runId;
}

export const mediaUrl = (id: string, filename: string) =>
  cloudPrefix + '/remake/adapt/' + encodeURIComponent(id) + '/media/' + encodeURIComponent(filename);

export async function validDraft(tx: PoolClient, ws: string, doc: Document, run: string, draft: Draft) {
  if (draft.analysisId !== doc.analysis.id || (draft.runId && draft.runId !== run)) return false;
  for (const { libraryItemId, photoUrl } of draft.characters ?? []) {
    if (libraryItemId) {
      const result = await tx.query(`SELECT 1 FROM tv_materials WHERE workspace_id=$1 AND material_id=$2
        AND material_id LIKE 'cast-%'`, [ws, libraryItemId]);
      if (!result.rowCount) return false;
    }
    if (photoUrl && !Object.keys(doc.media).some(file => mediaUrl(doc.analysis.id, file) === photoUrl)
      && !(libraryItemId && photoUrl === cloudPrefix + '/remake/library/' + libraryItemId + '/image')) return false;
  }
  return true;
}
