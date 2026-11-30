/**
 * Calls to the local OpenMotion service for CrazyGames HTML5 publishing
 * (gateway/crazygames-publish.ts): persisted progress, track selection,
 * unzipped upload staging + ZIP export, 5-file media kit generation, folder reveal,
 * compliance inspection, and milestones.
 */
import type { GamePackageCheck } from './gamePackage';

const BASE = '/motion-api/publish/crazygames';

export type CrazyGamesLaunchMode = 'full' | 'basic';
export type CrazyGamesStepKey = 'track' | 'adapt' | 'package' | 'qa_tool' | 'submit';
export type CrazyGamesConfirmStep = 'qa_tool' | 'submit' | 'portal_upload' | 'submitted';
export type CrazyGamesProgressSaveMode = 'none' | 'local_storage' | 'sdk_data';
export type CrazyGamesRevealTarget = 'upload' | 'media' | 'root';

export type CrazyGamesMediaFileKind =
  | 'cover_landscape'
  | 'cover_portrait'
  | 'cover_square'
  | 'video_landscape'
  | 'video_portrait';

export interface CrazyGamesMediaFileEntry {
  kind: CrazyGamesMediaFileKind;
  fileName: string;
  bytes: number;
  width: number;
  height: number;
  durationSec?: number;
}

export interface CrazyGamesMediaKitSnapshot {
  directory: string;
  relativeDir: string;
  files: CrazyGamesMediaFileEntry[];
  at: string;
}

export interface CrazyGamesPortalAnswers {
  gameEngine: 'HTML5';
  progressSave: CrazyGamesProgressSaveMode;
  supportsMobile: boolean;
  onlineMultiplayer: boolean;
  worksFullscreen: boolean;
  defaultLanguage: string | null;
  defaultLanguageIsEnglish: boolean;
}

export interface CrazyGamesListingDraft {
  title: string;
  shortDescription: string;
  description: string;
  controls: string;
  suggestedCategory: string;
  suggestedTags: string[];
  portalAnswers?: CrazyGamesPortalAnswers;
  requiredMedia: {
    landscapeCover: { ratio: string; ready: boolean; path: string | null };
    portraitCover: { ratio: string; ready: boolean };
    squareCover: { ratio: string; ready: boolean };
    previewVideo: { ratio: string; ready: boolean };
  };
}

export interface CrazyGamesAuditSnapshot {
  mode: CrazyGamesLaunchMode;
  readyForUpload: boolean;
  failedCount: number;
  warningCount: number;
  bridgeInjected: boolean;
  fileCount: number;
  bytes: number;
  limitBytes: number;
  checks: Array<GamePackageCheck & { id: string }>;
  portalAnswers?: CrazyGamesPortalAnswers;
  at: string;
}

export interface CrazyGamesExportSnapshot {
  fileName: string;
  relativePath: string;
  uploadDirRelativePath?: string;
  uploadDirPath?: string;
  bytes: number;
  limitBytes: number;
  fileCount: number;
  mode: CrazyGamesLaunchMode;
  bridgeInjected: boolean;
  failedChecks: number;
  warningChecks: number;
  checks: Array<GamePackageCheck & { id: string }>;
  portalAnswers?: CrazyGamesPortalAnswers;
  at: string;
  downloadUrl: string;
}

/** Persisted CrazyGames publish progress kept per game in publish/crazygames.json. */
export interface CrazyGamesPublishStatus {
  gameId: string;
  mode: CrazyGamesLaunchMode;
  modeConfirmed: boolean;
  steps: Array<{ key: CrazyGamesStepKey; status: 'done' | 'todo' | 'blocked'; at?: string; detail?: string }>;
  current: CrazyGamesStepKey | null;
  lastAudit: CrazyGamesAuditSnapshot | null;
  lastExport: CrazyGamesExportSnapshot | null;
  mediaKit?: CrazyGamesMediaKitSnapshot | null;
  listingDraft: CrazyGamesListingDraft;
  portalUrls: {
    qaTool: string;
    developerPortal: string;
    submitPortal?: string;
    sdkDocs: string;
  };
}

export interface CrazyGamesInspectResponse {
  gameId: string;
  mode: CrazyGamesLaunchMode;
  fileName: string;
  bytes: number;
  limitBytes: number;
  fileCount: number;
  maxFiles: number;
  bridgeInjected: boolean;
  readyForUpload: boolean;
  failedCount: number;
  warningCount: number;
  checks: Array<GamePackageCheck & { id: string }>;
  portalAnswers?: CrazyGamesPortalAnswers;
  listingDraft: CrazyGamesListingDraft;
  downloadUrl: string;
  portalUrls: {
    qaTool: string;
    developerPortal: string;
    submitPortal?: string;
    sdkDocs: string;
  };
}

export type CrazyGamesExportResponse = CrazyGamesInspectResponse & CrazyGamesPublishStatus & {
  savedPath: string;
};

export interface CrazyGamesRevealResponse {
  ok: true;
  path: string;
  relativePath: string;
}

export class CrazyGamesPublishClientError extends Error {
  constructor(readonly code: string, message: string, readonly status: number) {
    super(message);
    this.name = 'CrazyGamesPublishClientError';
  }
}

async function readError(res: Response): Promise<CrazyGamesPublishClientError> {
  let code = 'REQUEST_FAILED';
  let message = `Request failed (${res.status})`;
  try {
    const payload = await res.json();
    if (payload?.error?.code) code = String(payload.error.code);
    if (payload?.error?.message) message = String(payload.error.message);
    else if (typeof payload?.error === 'string') message = payload.error;
  } catch {
    // Response was not JSON.
  }
  return new CrazyGamesPublishClientError(code, message, res.status);
}

/** Exact radio label shown under "Does your game save progress?" on developer.crazygames.com/submit. */
export function crazygamesProgressSaveOption(mode: CrazyGamesProgressSaveMode | undefined): string {
  if (mode === 'sdk_data') return 'Yes, using the Data Module from the CrazyGames SDK';
  if (mode === 'local_storage') return 'Yes, using LocalStorage';
  return 'No, the game does not need progress save';
}

export function formatCrazyGamesListingText(draft: CrazyGamesListingDraft): string {
  return [
    `Title: ${draft.title}`,
    `Category: ${draft.suggestedCategory}`,
    `Tags: ${draft.suggestedTags.join(', ')}`,
    '',
    'Description:',
    draft.description,
    '',
    'Controls:',
    draft.controls,
  ].join('\n');
}

/**
 * Copies text to the clipboard using the async Clipboard API first, falling back to a temporary
 * textarea + `document.execCommand('copy')` so copying also works on non-HTTPS LAN origins and
 * unfocused embedded frames.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to synchronous execCommand('copy') within the active user gesture.
    }
  }
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.top = '0';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    textarea.remove();
    previousFocus?.focus?.({ preventScroll: true });
  }
}

export const crazygamesClient = {
  async state(gameId: string, fetchImpl: typeof fetch = fetch): Promise<CrazyGamesPublishStatus> {
    const res = await fetchImpl(`${BASE}/state/${encodeURIComponent(gameId)}`, { cache: 'no-store' });
    if (!res.ok) throw await readError(res);
    return res.json() as Promise<CrazyGamesPublishStatus>;
  },

  async setMode(gameId: string, mode: CrazyGamesLaunchMode, fetchImpl: typeof fetch = fetch): Promise<CrazyGamesPublishStatus> {
    const res = await fetchImpl(`${BASE}/mode/${encodeURIComponent(gameId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    });
    if (!res.ok) throw await readError(res);
    return res.json() as Promise<CrazyGamesPublishStatus>;
  },

  async inspect(gameId: string, mode: CrazyGamesLaunchMode, bridge: boolean, fetchImpl: typeof fetch = fetch): Promise<CrazyGamesInspectResponse> {
    const res = await fetchImpl(
      `${BASE}/inspect/${encodeURIComponent(gameId)}?mode=${mode}&bridge=${bridge ? '1' : '0'}`,
      { cache: 'no-store' },
    );
    if (!res.ok) throw await readError(res);
    return res.json() as Promise<CrazyGamesInspectResponse>;
  },

  async exportPackage(
    gameId: string,
    options: { mode?: CrazyGamesLaunchMode; injectSdkBridge?: boolean } = {},
    fetchImpl: typeof fetch = fetch,
  ): Promise<CrazyGamesExportResponse> {
    const res = await fetchImpl(`${BASE}/export/${encodeURIComponent(gameId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options),
    });
    if (!res.ok) throw await readError(res);
    return res.json() as Promise<CrazyGamesExportResponse>;
  },

  async downloadZip(gameId: string, fetchImpl: typeof fetch = fetch): Promise<Blob> {
    const res = await fetchImpl(`${BASE}/download/${encodeURIComponent(gameId)}`, { cache: 'no-store' });
    if (!res.ok) throw await readError(res);
    return res.blob();
  },

  async revealFolder(
    gameId: string,
    target: CrazyGamesRevealTarget = 'upload',
    fetchImpl: typeof fetch = fetch,
  ): Promise<CrazyGamesRevealResponse> {
    const res = await fetchImpl(`${BASE}/reveal/${encodeURIComponent(gameId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target }),
    });
    if (!res.ok) throw await readError(res);
    return res.json() as Promise<CrazyGamesRevealResponse>;
  },

  async generateMedia(gameId: string, fetchImpl: typeof fetch = fetch): Promise<CrazyGamesPublishStatus> {
    const res = await fetchImpl(`${BASE}/media/${encodeURIComponent(gameId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    if (!res.ok) throw await readError(res);
    return res.json() as Promise<CrazyGamesPublishStatus>;
  },

  async downloadMediaZip(gameId: string, fetchImpl: typeof fetch = fetch): Promise<Blob> {
    const res = await fetchImpl(`${BASE}/media-zip/${encodeURIComponent(gameId)}`, { cache: 'no-store' });
    if (!res.ok) throw await readError(res);
    return res.blob();
  },

  async confirm(gameId: string, step: CrazyGamesConfirmStep, fetchImpl: typeof fetch = fetch): Promise<CrazyGamesPublishStatus> {
    const res = await fetchImpl(`${BASE}/confirm/${encodeURIComponent(gameId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ step }),
    });
    if (!res.ok) throw await readError(res);
    return res.json() as Promise<CrazyGamesPublishStatus>;
  },
};
