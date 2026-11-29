import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { GameCloudStorageBucket, GameCloudStorageObject } from '../../shared/game-contract.ts';
import { GameCloudProviderError } from './contract.ts';
import { BACKEND_DIR, writeJsonAtomic } from './isolation.ts';

const STORAGE_DIR = 'storage';
const BUCKETS_INDEX = '.buckets.json';
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const BUCKET_NAME_RE = /^[a-z0-9][a-z0-9_-]{1,48}$/;

type BucketRegistryRecord = {
  public: boolean;
  createdAt: string;
  updatedAt: string;
  allowedMimeTypes?: string[];
  maxFileSizeMb?: number;
};

type BucketsFile = {
  buckets: Record<string, BucketRegistryRecord>;
};

export function storageRootDir(gameDir: string): string {
  return path.join(gameDir, BACKEND_DIR, STORAGE_DIR);
}

function bucketsFilePath(gameDir: string): string {
  return path.join(storageRootDir(gameDir), BUCKETS_INDEX);
}

export function assertValidBucketName(raw: string): string {
  const name = String(raw || '').trim().toLowerCase();
  if (!BUCKET_NAME_RE.test(name)) {
    throw new GameCloudProviderError(
      'Bucket name must be 2–49 characters using lowercase letters, digits, "-" or "_"',
      400,
      'INVALID_BUCKET_NAME',
    );
  }
  return name;
}

export function sanitizeObjectPath(raw: string): string {
  const trimmed = String(raw || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!trimmed || trimmed.includes('\0')) {
    throw new GameCloudProviderError('Invalid storage object path', 400, 'INVALID_OBJECT_PATH');
  }
  const normalized = path.posix.normalize(trimmed);
  if (
    normalized === '.'
    || normalized === '..'
    || normalized.startsWith('../')
    || normalized.startsWith('/')
    || normalized === BUCKETS_INDEX
    || normalized.split('/').some(seg => !seg || seg === '.' || seg === '..')
  ) {
    throw new GameCloudProviderError('Storage object path cannot traverse directories', 400, 'INVALID_OBJECT_PATH');
  }
  return normalized;
}

function resolveBucketFile(gameDir: string, bucket: string, relPath = ''): string {
  const safeBucket = assertValidBucketName(bucket);
  const bucketDir = path.resolve(storageRootDir(gameDir), safeBucket);
  if (!relPath) return bucketDir;
  const safeRel = sanitizeObjectPath(relPath);
  const resolved = path.resolve(bucketDir, safeRel);
  if (resolved !== bucketDir && !resolved.startsWith(bucketDir + path.sep)) {
    throw new GameCloudProviderError('Storage path escapes bucket sandbox', 400, 'INVALID_OBJECT_PATH');
  }
  return resolved;
}

async function readBucketsIndex(gameDir: string): Promise<BucketsFile> {
  try {
    const parsed = JSON.parse(await readFile(bucketsFilePath(gameDir), 'utf8')) as BucketsFile;
    if (parsed && typeof parsed === 'object' && parsed.buckets && typeof parsed.buckets === 'object') {
      return parsed;
    }
  } catch {
    // No buckets yet.
  }
  return { buckets: {} };
}

async function writeBucketsIndex(gameDir: string, index: BucketsFile): Promise<void> {
  await mkdir(storageRootDir(gameDir), { recursive: true });
  await writeJsonAtomic(bucketsFilePath(gameDir), index);
}

async function measureDirectory(dir: string): Promise<{ fileCount: number; totalBytes: number }> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  let fileCount = 0;
  let totalBytes = 0;
  for (const entry of entries) {
    if (entry.name === BUCKETS_INDEX) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const child = await measureDirectory(full);
      fileCount += child.fileCount;
      totalBytes += child.totalBytes;
    } else if (entry.isFile()) {
      const info = await stat(full).catch(() => null);
      if (info) {
        fileCount += 1;
        totalBytes += info.size;
      }
    }
  }
  return { fileCount, totalBytes };
}

export function inferMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.json') return 'application/json';
  if (ext === '.txt' || ext === '.md') return 'text/plain';
  if (ext === '.js' || ext === '.mjs') return 'text/javascript';
  if (ext === '.css') return 'text/css';
  if (ext === '.html') return 'text/html';
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.glb') return 'model/gltf-binary';
  return 'application/octet-stream';
}

export async function ensureStorageDir(gameDir: string): Promise<void> {
  await mkdir(storageRootDir(gameDir), { recursive: true });
}

export async function getStorageStats(
  gameDir: string,
): Promise<{ buckets: string[]; bucketCount: number; fileCount: number; totalBytes: number }> {
  const index = await readBucketsIndex(gameDir);
  const bucketNames = Object.keys(index.buckets).sort((a, b) => a.localeCompare(b));
  let fileCount = 0;
  let totalBytes = 0;
  for (const name of bucketNames) {
    const measured = await measureDirectory(resolveBucketFile(gameDir, name));
    fileCount += measured.fileCount;
    totalBytes += measured.totalBytes;
  }
  return {
    buckets: bucketNames,
    bucketCount: bucketNames.length,
    fileCount,
    totalBytes,
  };
}

export async function listStorageBuckets(gameDir: string): Promise<GameCloudStorageBucket[]> {
  const index = await readBucketsIndex(gameDir);
  const out: GameCloudStorageBucket[] = [];
  for (const [name, meta] of Object.entries(index.buckets)) {
    const measured = await measureDirectory(resolveBucketFile(gameDir, name));
    out.push({
      name,
      public: Boolean(meta.public),
      fileCount: measured.fileCount,
      totalBytes: measured.totalBytes,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      ...(meta.allowedMimeTypes ? { allowedMimeTypes: meta.allowedMimeTypes } : {}),
      ...(meta.maxFileSizeMb ? { maxFileSizeMb: meta.maxFileSizeMb } : {}),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function createStorageBucket(
  gameDir: string,
  input: { name: string; public?: boolean; maxFileSizeMb?: number; allowedMimeTypes?: string[] },
): Promise<GameCloudStorageBucket> {
  const name = assertValidBucketName(input.name);
  const index = await readBucketsIndex(gameDir);
  if (index.buckets[name]) {
    throw new GameCloudProviderError(`Bucket "${name}" already exists`, 409, 'BUCKET_EXISTS');
  }
  const now = new Date().toISOString();
  const record: BucketRegistryRecord = {
    public: Boolean(input.public ?? true),
    createdAt: now,
    updatedAt: now,
    ...(Array.isArray(input.allowedMimeTypes) && input.allowedMimeTypes.length
      ? { allowedMimeTypes: input.allowedMimeTypes }
      : {}),
    ...(typeof input.maxFileSizeMb === 'number' && Number.isFinite(input.maxFileSizeMb)
      ? { maxFileSizeMb: Math.max(1, Math.min(50, Math.floor(input.maxFileSizeMb))) }
      : {}),
  };
  index.buckets[name] = record;
  await mkdir(resolveBucketFile(gameDir, name), { recursive: true });
  await writeBucketsIndex(gameDir, index);
  return {
    name,
    public: record.public,
    fileCount: 0,
    totalBytes: 0,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.allowedMimeTypes ? { allowedMimeTypes: record.allowedMimeTypes } : {}),
    ...(record.maxFileSizeMb ? { maxFileSizeMb: record.maxFileSizeMb } : {}),
  };
}

export async function deleteStorageBucket(gameDir: string, rawName: string): Promise<{ deleted: string }> {
  const name = assertValidBucketName(rawName);
  const index = await readBucketsIndex(gameDir);
  if (!index.buckets[name]) {
    throw new GameCloudProviderError(`Bucket "${name}" not found`, 404, 'BUCKET_NOT_FOUND');
  }
  delete index.buckets[name];
  await rm(resolveBucketFile(gameDir, name), { recursive: true, force: true });
  await writeBucketsIndex(gameDir, index);
  return { deleted: name };
}

async function assertBucketExists(gameDir: string, rawBucket: string): Promise<string> {
  const name = assertValidBucketName(rawBucket);
  const index = await readBucketsIndex(gameDir);
  if (!index.buckets[name]) {
    throw new GameCloudProviderError(`Bucket "${name}" not found`, 404, 'BUCKET_NOT_FOUND');
  }
  return name;
}

export async function listStorageObjects(
  gameDir: string,
  rawBucket: string,
  prefix = '',
): Promise<{ bucket: string; prefix: string; objects: GameCloudStorageObject[]; totalBytes: number; fileCount: number }> {
  const bucket = await assertBucketExists(gameDir, rawBucket);
  const safePrefix = prefix.trim() ? sanitizeObjectPath(prefix) : '';
  const targetDir = safePrefix ? resolveBucketFile(gameDir, bucket, safePrefix) : resolveBucketFile(gameDir, bucket);
  const entries = await readdir(targetDir, { withFileTypes: true }).catch(() => []);
  const objects: GameCloudStorageObject[] = [];
  let totalBytes = 0;
  let fileCount = 0;

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const rel = safePrefix ? `${safePrefix}/${entry.name}` : entry.name;
    const full = path.join(targetDir, entry.name);
    const info = await stat(full).catch(() => null);
    if (!info) continue;
    if (entry.isDirectory()) {
      const measured = await measureDirectory(full);
      objects.push({
        path: rel,
        name: entry.name,
        kind: 'folder',
        size: measured.totalBytes,
        mimeType: 'inode/directory',
        updatedAt: info.mtime.toISOString(),
      });
      totalBytes += measured.totalBytes;
      fileCount += measured.fileCount;
    } else if (entry.isFile()) {
      objects.push({
        path: rel,
        name: entry.name,
        kind: 'file',
        size: info.size,
        mimeType: inferMimeType(entry.name),
        updatedAt: info.mtime.toISOString(),
      });
      totalBytes += info.size;
      fileCount += 1;
    }
  }

  objects.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return { bucket, prefix: safePrefix, objects, totalBytes, fileCount };
}

export async function createStorageFolder(
  gameDir: string,
  rawBucket: string,
  folderPath: string,
): Promise<GameCloudStorageObject> {
  const bucket = await assertBucketExists(gameDir, rawBucket);
  const clean = sanitizeObjectPath(folderPath);
  const target = resolveBucketFile(gameDir, bucket, clean);
  await mkdir(target, { recursive: true });
  const info = await stat(target);
  return {
    path: clean,
    name: path.posix.basename(clean),
    kind: 'folder',
    size: 0,
    mimeType: 'inode/directory',
    updatedAt: info.mtime.toISOString(),
  };
}

export async function uploadStorageObject(
  gameDir: string,
  rawBucket: string,
  input: { path: string; contentBase64?: string; contentText?: string; mimeType?: string },
): Promise<GameCloudStorageObject> {
  const bucket = await assertBucketExists(gameDir, rawBucket);
  const clean = sanitizeObjectPath(input.path);
  let buf: Buffer;
  if (typeof input.contentBase64 === 'string') {
    const cleanedB64 = input.contentBase64.replace(/^data:[^;]+;base64,/, '');
    buf = Buffer.from(cleanedB64, 'base64');
  } else if (typeof input.contentText === 'string') {
    buf = Buffer.from(input.contentText, 'utf8');
  } else {
    throw new GameCloudProviderError('Provide contentText or contentBase64 when uploading', 400, 'MISSING_CONTENT');
  }

  if (buf.byteLength > MAX_UPLOAD_BYTES) {
    throw new GameCloudProviderError(
      `File exceeds maximum size limit (${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB)`,
      413,
      'OBJECT_TOO_LARGE',
    );
  }

  const target = resolveBucketFile(gameDir, bucket, clean);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, buf);
  const info = await stat(target);
  return {
    path: clean,
    name: path.posix.basename(clean),
    kind: 'file',
    size: info.size,
    mimeType: input.mimeType?.trim() || inferMimeType(clean),
    updatedAt: info.mtime.toISOString(),
  };
}

export async function readStorageObject(
  gameDir: string,
  rawBucket: string,
  objectPath: string,
): Promise<{ path: string; mimeType: string; size: number; data: Buffer }> {
  const bucket = await assertBucketExists(gameDir, rawBucket);
  const clean = sanitizeObjectPath(objectPath);
  const target = resolveBucketFile(gameDir, bucket, clean);
  const info = await stat(target).catch(() => null);
  if (!info || !info.isFile()) {
    throw new GameCloudProviderError(`Object "${clean}" not found`, 404, 'OBJECT_NOT_FOUND');
  }
  const data = await readFile(target);
  return {
    path: clean,
    mimeType: inferMimeType(clean),
    size: data.byteLength,
    data,
  };
}

export async function deleteStorageObject(
  gameDir: string,
  rawBucket: string,
  objectPath: string,
): Promise<{ deleted: string }> {
  const bucket = await assertBucketExists(gameDir, rawBucket);
  const clean = sanitizeObjectPath(objectPath);
  const target = resolveBucketFile(gameDir, bucket, clean);
  const info = await stat(target).catch(() => null);
  if (!info) {
    throw new GameCloudProviderError(`Object "${clean}" not found`, 404, 'OBJECT_NOT_FOUND');
  }
  await rm(target, { recursive: true, force: true });
  return { deleted: clean };
}
