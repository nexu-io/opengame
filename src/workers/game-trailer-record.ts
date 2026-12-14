import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { RenderExportPayloadMap } from '../contracts/jobs.ts';
import type { StoragePort } from '../contracts/storage.ts';
import type { Database } from '../db/client.ts';
import type { Logger } from '../infra/logger.ts';
import { gameTrailerRecordChannel, type RedisEventBus } from '../infra/redis.ts';
import { gameTrailerStagingPrefix } from '../infra/storage.ts';
import { finishGameTrailerRecording } from '../services/game-trailer-store.ts';

/** A staged game revision is at most this large; the api checked it against the game export limit before staging. */
const MAX_STAGED_FILE_BYTES = 64 * 1024 * 1024;

/** What one recording leaves on the worker's disk. */
export interface RecordedGameTrailer {
  /** Clip paths relative to `root`, such as `trailer/clips/<runId>-1.mp4`. */
  readonly clips: readonly string[];
  readonly root: string;
  readonly hasAudio: boolean;
  /** The cover image file and its path in the trailer project. */
  readonly cover: { readonly file: string; readonly path: string };
  dispose(): Promise<void>;
}

export type RecordGameTrailerFn = (input: {
  gameId: string;
  runId: string;
  mode: 'default' | 'playable_fail_close';
  metadata: Record<string, unknown>;
  files: readonly { path: string }[];
  read: (relative: string) => Promise<Buffer>;
  tmpDir: string;
  runtimeRoot?: string;
}) => Promise<RecordedGameTrailer>;

/** The game service as this worker uses it; loaded at run time so the strict cloud type check never reads it. */
interface GameProjectsModule {
  copyGameRevision(options: Parameters<RecordGameTrailerFn>[0] & { runtimeRoot?: string }): Promise<{
    service: {
      recordTrailerClips(id: string, runId: string, mode: 'default' | 'playable_fail_close'): Promise<{
        root: string; clips: string[]; hasAudio: boolean; cover: { file: string; path: string };
      }>;
    };
    dispose(): Promise<void>;
  }>;
}

/** Copies the staged revision into a temporary workspace and records it with the same code as the desktop. */
export const recordGameTrailerWithGameProjects: RecordGameTrailerFn = async (input) => {
  const moduleUrl = new URL('../../game-projects.ts', import.meta.url).href;
  const games = (await import(moduleUrl)) as GameProjectsModule;
  const copy = await games.copyGameRevision(input);
  try {
    const recorded = await copy.service.recordTrailerClips(input.gameId, input.runId, input.mode);
    return { ...recorded, dispose: () => copy.dispose() };
  } catch (error) {
    await copy.dispose();
    throw error;
  }
};

export interface GameTrailerRecordDeps {
  readonly db: Database;
  readonly storage: StoragePort;
  readonly logger: Logger;
  readonly runtimeRoot?: string;
  readonly tmpBaseDir?: string;
  readonly recordGameTrailerFn?: RecordGameTrailerFn;
  readonly finishRecording?: typeof finishGameTrailerRecording;
  /** Tells the api replica that follows the run that its recording ended. */
  readonly eventBus?: Pick<RedisEventBus, 'publish'>;
}

/** The recording a worker leaves beside the staged game for the api to compose (OPEND-6533). */
export interface GameTrailerRecording {
  readonly clips: readonly string[];
  readonly hasAudio: boolean;
  readonly cover: { readonly name: string; readonly path: string };
}

export const GAME_TRAILER_RECORDING_FILE = 'recording.json';

/**
 * Executes a `game_trailer_record` job on `worker-render`: records the game revision the api staged under the run's
 * S3 prefix, uploads the clips and cover beside it with a `recording.json` manifest, and moves the run on to
 * composing. A failure fails the run. The worker never reads Shelf or holds the person's credentials.
 */
export async function processGameTrailerRecordJob(
  deps: GameTrailerRecordDeps,
  payload: RenderExportPayloadMap['game_trailer_record'],
): Promise<{ clips: number }> {
  const prefix = gameTrailerStagingPrefix(payload.workspaceId, payload.runId);
  const gamePrefix = `${prefix}game/`;
  const run = { workspaceId: payload.workspaceId, runId: payload.runId };
  const finish = deps.finishRecording ?? finishGameTrailerRecording;
  let recorded: RecordedGameTrailer | undefined;
  const announce = (state: 'completed' | 'failed') =>
    deps.eventBus?.publish(gameTrailerRecordChannel(payload.runId), { state }).catch(() => 0);
  let clips: number;
  try {
    if (!deps.storage.listKeys) throw new Error('Object storage cannot list the staged game');
    const keys = await deps.storage.listKeys(gamePrefix);
    const metadata = JSON.parse((await deps.storage.getObjectBuffer(`${gamePrefix}game.json`, MAX_STAGED_FILE_BYTES)).toString('utf8'));
    recorded = await (deps.recordGameTrailerFn ?? recordGameTrailerWithGameProjects)({
      gameId: payload.gameId,
      runId: payload.runId,
      mode: payload.mode,
      metadata,
      files: keys.map((key) => ({ path: key.slice(gamePrefix.length) })).filter((file) => file.path !== 'game.json'),
      read: (relative) => deps.storage.getObjectBuffer(`${gamePrefix}${relative}`, MAX_STAGED_FILE_BYTES),
      tmpDir: deps.tmpBaseDir ?? os.tmpdir(),
      runtimeRoot: deps.runtimeRoot,
    });
    for (const clip of recorded.clips) {
      const bytes = await readFile(path.join(recorded.root, ...clip.split('/')));
      await deps.storage.putObject(`${prefix}${clip}`, bytes, 'video/mp4', bytes.byteLength);
    }
    const coverName = `cover${path.extname(recorded.cover.file).toLowerCase()}`;
    const coverBytes = await readFile(recorded.cover.file);
    await deps.storage.putObject(`${prefix}${coverName}`, coverBytes, coverName.endsWith('.png') ? 'image/png' : 'application/octet-stream', coverBytes.byteLength);
    const recording: GameTrailerRecording = { clips: recorded.clips, hasAudio: recorded.hasAudio, cover: { name: coverName, path: recorded.cover.path } };
    const manifest = Buffer.from(JSON.stringify(recording));
    await deps.storage.putObject(`${prefix}${GAME_TRAILER_RECORDING_FILE}`, manifest, 'application/json', manifest.byteLength);
    clips = recorded.clips.length;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.logger.warn('Game trailer recording failed', { runId: payload.runId, error: message });
    // A failed run is never composed, so its staged copy goes now.
    await finish(deps.db, run, { error: `Recording failed: ${message}` }).catch(() => false);
    await deps.storage.deletePrefix(prefix).catch(() => 0);
    await announce('failed');
    throw error;
  } finally {
    await recorded?.dispose().catch(() => {});
  }
  let moved: boolean;
  try {
    moved = await finish(deps.db, run, {});
  } catch (error) {
    // The write may have committed, so the recording stays: once this job ends, the api composes a run that moved on
    // and fails one still recording, removing its staged copy.
    deps.logger.warn('Game trailer recording could not be marked complete', { runId: payload.runId, error: error instanceof Error ? error.message : String(error) });
    await announce('completed');
    throw error;
  }
  // A run that is no longer recording (failed meanwhile, or replaced) is never composed; its staged copy goes now.
  if (!moved) await deps.storage.deletePrefix(prefix).catch(() => 0);
  await announce('completed');
  return { clips };
}
