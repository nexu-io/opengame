import { createRequire } from 'node:module';
import { stampHfIdsInPlace } from '@hyperframes/parsers/hf-ids';
import { decodedUrlPath } from '@hyperframes/parsers/asset-paths';
import { createLogger } from '../../infra/logger.ts';
import { WindowedRateLimiter } from '../../infra/request-rate-limit.ts';
import { CloudError } from '../../contracts/errors.ts';
import { resolveCompositionReference, resolveVirtualPath, virtualDirname, type VirtualProjectReader } from '../virtual-project-store.ts';

export const MAX_COMPOSITION_DEPTH = 1_000;

type ReadEntry = 'info' | 'timeline' | 'detail' | 'preview' | 'lint' | 'export';

// Keep request bindings (including session IDs) out of this event.
const logger = createLogger();
const depthLogLimit = new WindowedRateLimiter({ maxLocalEntries: 1_024 });

async function logDepthRejection(projectId: string, entry: ReadEntry, root: boolean): Promise<void> {
  try {
    if (await depthLogLimit.allow('composition-depth', projectId, { perKeyLimit: 1, windowMs: 60_000 })) {
      await logger.warn('composition_depth_exceeded', {
        depth: '>' + MAX_COMPOSITION_DEPTH, limit: MAX_COMPOSITION_DEPTH,
        composition: root ? 'root' : 'child', entry, projectId,
      });
    }
  } catch {
    // fail-open: A telemetry failure must never replace the source error.
  }
}

// Use the same tree builder as parseHTMLContent, including its implied closes,
// raw text and template handling. Stop before Linkedom allocates the entire DOM.
const coreRequire = createRequire(createRequire(import.meta.url).resolve('@hyperframes/core/package.json'));
const { Parser } = createRequire(coreRequire.resolve('linkedom'))('htmlparser2') as typeof import('htmlparser2');

interface Shape {
  depth: number;
  mounts: Map<string, number>;
}

class CompositionParser extends Parser {
  constructor(shape: Shape, remaining: number, reject: () => never) {
    const parents: { tag: string; depth: number }[] = [];
    super({
      onopentag: (tag, attrs) => {
        const parent = parents.at(-1);
        const outer = parent?.depth ?? 0;
        // HTML, head and body are optional. A template counts as one container,
        // but its direct composition root, like the document's, is scaffolding.
        const shell = (!parent && tag === 'html') ||
          ((!parent || (parents.length === 1 && parent.tag === 'html')) && (tag === 'head' || tag === 'body'));
        const root = (!parent || parent.tag === 'template' ||
          (outer === 0 && (parent.tag === 'body' || parent.tag === 'html'))) && Object.hasOwn(attrs, 'data-composition-id');
        const src = attrs['data-composition-src']?.trim();
        const depth = outer + (shell || root || src || this.isVoidElement(tag) ? 0 : 1);
        if (depth > remaining) reject();
        shape.depth = Math.max(shape.depth, depth);
        parents.push({ tag, depth });
        // A mounted root occupies the host slot. Carry its enclosing containers.
        if (src) shape.mounts.set(src, Math.max(outer, shape.mounts.get(src) ?? 0));
      },
      onclosetag: () => { parents.pop(); },
    }, { lowerCaseAttributeNames: false });
  }
}

export function rejectCompositionDepth(read?: { projectId: string; entry: ReadEntry; file: string }): never {
  if (read) void logDepthRejection(read.projectId, read.entry, read.file === 'index.html');
  throw new CloudError('INVALID_ARGUMENT', 'The project HTML is nested too deeply. Reduce the nesting and try again.');
}

// Stamping parses only the edited document. Raw upload and repair paths skip it.
export function stampCompositionHtml(html: string): string {
  new CompositionParser({ depth: 0, mounts: new Map() }, MAX_COMPOSITION_DEPTH, rejectCompositionDepth).end(html);
  return stampHfIdsInPlace(html);
}

// Yield only missing sources so in-memory reads and asynchronous render snapshots
// share the same non-recursive walk. A deeper remount reuses the parsed shape.
export function* compositionDepthWalk(
  project: Pick<VirtualProjectReader, 'exists'>,
  entries: readonly string[],
  read?: { entry: ReadEntry; projectId: string },
): Generator<string, void, string | null> {
  const pending = entries.map(file => ({ file, offset: 0, leaving: false })).reverse();
  const active = new Set<string>();
  const seen = new Map<string, Shape & { offset: number; hops: number }>();
  while (pending.length) {
    const { file, offset, leaving } = pending.pop()!;
    if (leaving) {
      active.delete(file);
      continue;
    }
    if (active.has(file)) continue;
    const reject = (): never => rejectCompositionDepth(read && { ...read, file });
    // Lint and ZIP export follow the entire mount path to compute audio timing.
    // A direct mount adds a hop even when its enclosing container count is zero.
    // Count edges from the entry, after skipping back edges to active ancestors.
    const hops = read?.entry === 'lint' || read?.entry === 'export' ? active.size : 0;
    let shape = seen.get(file);
    if (shape) {
      if (offset <= shape.offset && hops <= shape.hops) continue;
      if (Math.max(shape.depth + offset, hops) > MAX_COMPOSITION_DEPTH) reject();
      shape.offset = Math.max(shape.offset, offset);
      shape.hops = Math.max(shape.hops, hops);
    } else {
      const html = yield file;
      if (html === null) continue;
      if (hops > MAX_COMPOSITION_DEPTH) reject();
      shape = { depth: 0, mounts: new Map(), offset, hops };
      new CompositionParser(shape, MAX_COMPOSITION_DEPTH - offset, reject).end(html);
      seen.set(file, shape);
    }
    active.add(file);
    pending.push({ file, offset, leaving: true });
    for (const [src, depth] of shape.mounts) {
      const decoded = decodedUrlPath(src);
      const path = resolveCompositionReference(project, file, decoded);
      if (path) pending.push({ file: path, offset: offset + depth, leaving: false });
      // Timeline reads literal filenames while preview and lint decode URLs.
      if (src !== decoded) {
        const literal = resolveVirtualPath(virtualDirname(file), src);
        if (literal) pending.push({ file: literal, offset: offset + depth, leaving: false });
      }
    }
  }
}

export function checkCompositionDepth(
  project: VirtualProjectReader,
  entries: readonly [string, ...string[]],
  entry?: ReadEntry,
): string | null {
  const source = project.readText(entries[0]);
  if (source === null) return null;
  const walk = compositionDepthWalk(project, entries, entry && { entry, projectId: project.projectId });
  let step = walk.next();
  while (!step.done) step = walk.next(step.value === entries[0] ? source : project.readText(step.value));
  return source;
}
