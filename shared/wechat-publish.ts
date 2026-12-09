export type ConfirmStep = 'account' | 'testers' | 'category' | 'review' | 'filing' | 'release';
export type StepKey = ConfirmStep | 'appid' | 'key' | 'ip' | 'port' | 'preview' | 'upload';
export type PublishState = {
  appid?: string;
  confirmed: Partial<Record<ConfirmStep, string>>;
  ipCheck?: { allowed: boolean; ip?: string; checkedAt: string };
  preview?: { createdAt: string };
  upload?: { state: 'done' | 'failed' | 'unknown'; version: string; desc: string; at: string; error?: string };
  uploadedVersion?: string;
  /** WeChat refused the saved key (wrong file, or a key for another AppID). Cleared by a later success; a key saved after it also clears it. */
  keyRejected?: { at: string };
  updatedAt: string;
};
const confirmSteps: ConfirmStep[] = ['account', 'testers', 'category', 'review', 'filing', 'release'];
const stepKeys: StepKey[] = ['account', 'appid', 'key', 'ip', 'port', 'preview', 'upload', 'testers', 'category', 'review', 'filing', 'release'];
/** WeChat's answers when the key does not match the AppID or cannot be read (signature/decoding failures). */
export const keyRejection = /signature|private ?key|PEM|decod|asn1|bad key|key.*(invalid|mismatch)|(invalid|mismatch).*key|签名|密钥|私钥/i;
export const unknownUpload = /did not answer in time|ETIMEDOUT|ECONNRESET|socket hang up|socket closed|connection (?:closed|reset)|network timeout|timed? ?out|disconnect|EPIPE|ECONNABORTED|exited without a result|Invalid WeChat worker result/i;
/**
 * A newly uploaded package is a development version again: the trial-version choice, review and release confirmed
 * for the previous upload no longer apply. Category and filing belong to the Mini Game and stay.
 */
export function newVersionUploaded(state: PublishState, version: string) {
  // Any accepted upload is new code (even under the same version number), so these must be confirmed again.
  for (const step of ['testers', 'review', 'release'] as const) delete state.confirmed[step];
  state.uploadedVersion = version;
}

export class PublishError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
export const validAppid = /^wx[0-9a-f]{16}$/i;
export function appId(value: unknown): string {
  if (typeof value !== 'string' || !validAppid.test(value)) throw new PublishError(400, 'INVALID_APPID', 'Invalid WeChat appid');
  return value.toLowerCase();
}

export function previewUrl(id: string) {
  return `/motion-api/publish/wechat/preview-image/${encodeURIComponent(id)}`;
}

export type WechatAdUnitInput = {
  rewardedUnitId?: string;
  interstitialUnitId?: string;
  bannerUnitId?: string;
  adUnits?: Record<string, string>;
};

export interface WechatAdsConfigSummary {
  rewardedUnitId: string;
  interstitialUnitId: string;
  bannerUnitId: string;
  declaredPlacements: Array<{ id: string; kind: 'rewarded' | 'interstitial' | 'banner'; label?: string }>;
}

export function parseWechatAdUnits(input: any): WechatAdUnitInput {
  const out: WechatAdUnitInput = {};
  for (const field of ['rewardedUnitId', 'interstitialUnitId', 'bannerUnitId'] as const) {
    if (input?.[field] !== undefined) {
      if (typeof input[field] !== 'string' || input[field].length > 128) {
        throw new PublishError(400, 'INVALID_REQUEST', `${field} must be a string of at most 128 characters`);
      }
      const trimmed = input[field].trim();
      if (/\s/.test(trimmed)) {
        throw new PublishError(400, 'INVALID_REQUEST', 'Ad unit IDs cannot contain spaces.');
      }
      // Preserve explicit empty string so callers can clear a previously saved default ad unit ID.
      out[field] = trimmed;
    }
  }
  if (input?.adUnits !== undefined) {
    if (!input.adUnits || typeof input.adUnits !== 'object' || Array.isArray(input.adUnits)) {
      throw new PublishError(400, 'INVALID_REQUEST', 'adUnits must be an object mapping placement IDs to ad unit IDs');
    }
    const entries = Object.entries(input.adUnits);
    if (entries.length > 32) {
      throw new PublishError(400, 'INVALID_REQUEST', 'adUnits accepts at most 32 entries');
    }
    const cleaned: Record<string, string> = {};
    for (const [key, val] of entries) {
      if (!key || key.length > 64 || typeof val !== 'string' || val.length > 128) {
        throw new PublishError(400, 'INVALID_REQUEST', 'adUnits entries must map placement IDs (<=64 chars) to string ad unit IDs (<=128 chars)');
      }
      const trimmed = val.trim();
      if (/\s/.test(trimmed)) {
        throw new PublishError(400, 'INVALID_REQUEST', 'Ad unit IDs cannot contain spaces.');
      }
      cleaned[key] = trimmed;
    }
    out.adUnits = cleaned;
  }
  return out;
}

export function hasWechatAdUnitInput(adInput: WechatAdUnitInput): boolean {
  return (
    adInput.rewardedUnitId !== undefined
    || adInput.interstitialUnitId !== undefined
    || adInput.bannerUnitId !== undefined
    || adInput.adUnits !== undefined
  );
}

export type WechatAction = {
  id: string; action: 'status' | 'set_appid' | 'confirm' | 'confirm_upload' | 'ip_check' | 'preview' | 'upload';
  appid?: string; step?: ConfirmStep; present?: boolean; version?: string; desc?: string; confirmMissing?: boolean;
  rewardedUnitId?: string; interstitialUnitId?: string; bannerUnitId?: string; adUnits?: Record<string, string>;
};

const NON_CONFIRM_STEP_HINTS: Readonly<Record<Exclude<StepKey, ConfirmStep>, string>> = {
  appid: 'Step "appid" cannot be confirmed with action="confirm"; use action="set_appid" with appid="wx...".',
  key: 'Step "key" cannot be confirmed manually; the user must choose the .key file in Studio\'s right-hand Publish → WeChat Mini Game panel (never request key text or paths).',
  ip: 'Step "ip" is verified by action="ip_check", not action="confirm".',
  port: 'Step "port" is completed by writing the Mini Game project under wechat-minigame/ and passing its smoke test, not action="confirm".',
  preview: 'Step "preview" is completed by action="preview", not action="confirm".',
  upload: 'Step "upload" is completed by authorized action="upload" (or action="confirm_upload" for an uncertain upload), not action="confirm".',
};

/** Allowlist-only recovery error so untrusted step input is never echoed into logs or responses. */
function invalidStepError(step: unknown): PublishError {
  const hint = typeof step === 'string' && Object.hasOwn(NON_CONFIRM_STEP_HINTS, step)
    ? NON_CONFIRM_STEP_HINTS[step as Exclude<StepKey, ConfirmStep>]
    : 'Invalid confirmation step.';
  return new PublishError(400, 'INVALID_STEP', `${hint} Confirmable steps: ${confirmSteps.join(', ')}.`);
}

export function validateWechatAction(input: any): asserts input is WechatAction {
  const actions = ['status', 'set_appid', 'confirm', 'confirm_upload', 'ip_check', 'preview', 'upload'];
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some(key => !['id', 'action', 'appid', 'step', 'version', 'desc', 'confirmMissing', 'present', 'rewardedUnitId', 'interstitialUnitId', 'bannerUnitId', 'adUnits'].includes(key))
    || !actions.includes(input.action)
    || typeof input.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/.test(input.id)) {
    throw new PublishError(400, 'INVALID_REQUEST', 'A game id and valid WeChat action are required');
  }
  parseWechatAdUnits(input);
  if (input.appid !== undefined) appId(input.appid);
  if (input.version !== undefined && (typeof input.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(input.version))) throw new PublishError(400, 'INVALID_VERSION', 'Version must have the form 1.0.0');
  if (input.desc !== undefined && (typeof input.desc !== 'string' || input.desc.length > 200)) throw new PublishError(400, 'INVALID_DESC', 'Description must be at most 200 characters');
  if (input.step !== undefined && !confirmSteps.includes(input.step)) throw invalidStepError(input.step);
  for (const field of ['present', 'confirmMissing']) if (input[field] !== undefined && typeof input[field] !== 'boolean') throw new PublishError(400, 'INVALID_REQUEST', `${field} must be a boolean`);
}

export function updateManualSteps(state: PublishState, input: WechatAction, now: string) {
  if (input.action === 'set_appid') {
    const appid = appId(input.appid);
    if (appid !== state.appid) {
      state.appid = appid;
      delete state.ipCheck; delete state.preview; delete state.upload; delete state.uploadedVersion; delete state.keyRejected;
      // A different AppID is a different Mini Game: steps confirmed for the old one (testers, review, filing…) do not carry over.
      // The account itself stays confirmed, since the user has one.
      state.confirmed = state.confirmed.account ? { account: state.confirmed.account } : {};
    }
  } else if (input.action === 'confirm') {
    if (!input.step || !confirmSteps.includes(input.step)) throw invalidStepError(input.step);
    if (['testers', 'review', 'release'].includes(input.step) && state.upload?.state !== 'done') throw new PublishError(409, 'UPLOAD_REQUIRED', 'Confirm a successful upload before this step');
    state.confirmed[input.step] = now;
  } else if (input.action === 'confirm_upload') {
    if (typeof input.present !== 'boolean') throw new PublishError(400, 'INVALID_REQUEST', 'present must be a boolean');
    if (state.upload?.state !== 'unknown') throw new PublishError(409, 'UPLOAD_NOT_UNKNOWN', 'There is no uncertain upload to confirm');
    state.upload.state = input.present ? 'done' : 'failed';
    if (input.present) { newVersionUploaded(state, state.upload.version); delete state.upload.error; }
    else state.upload.error = 'Not in Version management';
    return { outcome: state.upload.state, version: state.upload.version };
  }
}

export type WechatProjectStatus = {
  exists: boolean; hasGameJs: boolean; hasGameJson: boolean; totalBytes: number; mainPackageLimitBytes: number; portReady: boolean;
};

export function wechatPublishStatus(id: string, state: PublishState, project: WechatProjectStatus,
  game: { title: string; description: string; controls?: string }, hasKey: boolean, keyRejected: boolean,
  adsConfig?: WechatAdsConfigSummary) {
  const steps = stepKeys.map(key => {
    let status: 'done' | 'todo' | 'blocked' | 'unknown' = 'todo';
    let at: string | undefined, detail: string | undefined;
    if (key === 'appid' && state.appid || key === 'key' && hasKey || key === 'port' && project.portReady) status = 'done';
    if (key === 'key' && keyRejected) status = 'blocked';
    if (confirmSteps.includes(key as ConfirmStep)) {
      at = state.confirmed[key as ConfirmStep];
      if (at || key === 'account' && state.appid) status = 'done';
    }
    if (key === 'ip' && state.ipCheck) {
      status = state.ipCheck.allowed ? 'done' : 'blocked'; at = state.ipCheck.checkedAt;
      if (!state.ipCheck.allowed) detail = state.ipCheck.ip;
    }
    if (key === 'preview' && state.preview) { status = 'done'; at = state.preview.createdAt; }
    if (key === 'upload' && state.upload) {
      status = state.upload.state === 'failed' ? 'blocked' : state.upload.state; at = state.upload.at;
      if (state.upload.state === 'failed') detail = state.upload.error;
    }
    return { key, status, later: ['category', 'review', 'filing', 'release'].includes(key), ...(at ? { at } : {}), ...(detail ? { detail } : {}) };
  });
  const version = state.uploadedVersion?.split('.');
  const nextVersion = version ? `${version[0]}.${version[1]}.${BigInt(version[2]) + 1n}` : '1.0.0';
  const current = state.upload?.state === 'unknown' ? 'upload' : keyRejected ? 'key'
    : steps.find(step => !step.later && step.status !== 'done')?.key ?? steps.find(step => step.later && step.status !== 'done')?.key ?? null;
  return {
    guidance: deriveWechatGuidance({ gameId: id, current, keyRejected, ipCheck: state.ipCheck, upload: state.upload, nextVersion }),
    gameId: id, appid: state.appid ?? null, hasKey, keyRejected,
    project: { exists: project.exists, hasGameJs: project.hasGameJs, hasGameJson: project.hasGameJson,
      totalBytes: project.totalBytes, mainPackageLimitBytes: project.mainPackageLimitBytes, portReady: project.portReady },
    steps, current, ...(adsConfig ? { adsConfig } : {}),
    ipCheck: state.ipCheck ?? null, preview: state.preview ? { createdAt: state.preview.createdAt, qrcodeUrl: previewUrl(id) } : null,
    upload: state.upload ?? null, uploadedVersion: state.uploadedVersion ?? null, nextVersion,
    game: { title: game.title, description: game.description, controls: game.controls },
  };
}

export type WechatGuidanceOwner = 'user_wechat_console' | 'user_studio_panel' | 'agent' | 'done';
export type WechatCallableAction = 'set_appid' | 'confirm' | 'confirm_upload' | 'ip_check' | 'preview' | 'upload';
export interface WechatPublishGuidance {
  nextStep: StepKey | null;
  owner: WechatGuidanceOwner;
  nextToolAction: WechatCallableAction | null;
  requiresUserAuthorization: boolean;
  keyUploadSurface: 'studio_publish_panel';
  workspaceRelativePaths: {
    gameDir: string;
    wechatProjectDir: string;
  };
  summary: string;
}

/** Pure deterministic guidance derived from current WeChat publish state (Single Source of Truth for Agents). */
export function deriveWechatGuidance(input: {
  gameId: string;
  current: StepKey | null;
  keyRejected: boolean;
  ipCheck?: PublishState['ipCheck'];
  upload?: PublishState['upload'];
  nextVersion: string;
}): WechatPublishGuidance {
  const workspaceRelativePaths = {
    gameDir: `games/${input.gameId}`,
    wechatProjectDir: `games/${input.gameId}/wechat-minigame`,
  };
  const base = {
    keyUploadSurface: 'studio_publish_panel' as const,
    workspaceRelativePaths,
    requiresUserAuthorization: false,
  };

  if (input.upload?.state === 'unknown') {
    return {
      ...base,
      nextStep: 'upload',
      owner: 'user_wechat_console',
      nextToolAction: 'confirm_upload',
      summary: `Upload outcome for version ${input.upload.version} is uncertain. Ask the user to check WeChat Console → Management → Version management → Development versions, then call confirm_upload(present) before retrying.`,
    };
  }
  if (input.keyRejected) {
    return {
      ...base,
      nextStep: 'key',
      owner: 'user_studio_panel',
      nextToolAction: null,
      summary: 'WeChat rejected the saved upload key. Ask the user to download the key for this AppID and select the .key file in Studio\'s right-hand Publish → WeChat Mini Game panel (open the game in Studio first if running in an external MCP host). Never ask for key text or paths.',
    };
  }
  switch (input.current) {
    case 'account':
      return {
        ...base,
        nextStep: 'account',
        owner: 'user_wechat_console',
        nextToolAction: 'confirm',
        summary: 'Ask the user to confirm they have a WeChat Mini Game account (Games category) or provide its AppID, then call confirm(step="account") or set_appid.',
      };
    case 'appid':
      return {
        ...base,
        nextStep: 'appid',
        owner: 'user_wechat_console',
        nextToolAction: 'set_appid',
        summary: 'Ask the user for the Mini Game AppID (starts with wx, 18 characters) from WeChat Console → Development settings, then call set_appid.',
      };
    case 'key':
      return {
        ...base,
        nextStep: 'key',
        owner: 'user_studio_panel',
        nextToolAction: null,
        summary: 'Ask the user to select the downloaded .key file in Studio\'s right-hand Publish → WeChat Mini Game panel (open the game in Studio first if running in an external MCP host). Never ask for key text or paths.',
      };
    case 'ip':
      if (input.ipCheck && !input.ipCheck.allowed && input.ipCheck.ip) {
        return {
          ...base,
          nextStep: 'ip',
          owner: 'user_wechat_console',
          nextToolAction: 'ip_check',
          summary: `WeChat blocked egress IP ${input.ipCheck.ip}. Ask the user to add ${input.ipCheck.ip} on its own line under WeChat Console → Development settings → IP allowlist, then call ip_check again.`,
        };
      }
      return {
        ...base,
        nextStep: 'ip',
        owner: 'agent',
        nextToolAction: 'ip_check',
        summary: 'Call ip_check to verify whether this machine\'s egress IP is on WeChat\'s upload allowlist.',
      };
    case 'port':
      return {
        ...base,
        nextStep: 'port',
        owner: 'agent',
        nextToolAction: null,
        summary: 'Port the web game into wechat-minigame/ (game.js, game.json, project.config.json, mock-wx-test.js), pass the Node smoke test, write port-report.json, and restore game status to ready.',
      };
    case 'preview':
      return {
        ...base,
        nextStep: 'preview',
        owner: 'agent',
        nextToolAction: 'preview',
        summary: 'Call preview to generate a WeChat preview QR code; Studio displays it in the right-hand Publish → WeChat Mini Game panel.',
      };
    case 'upload':
      return {
        ...base,
        nextStep: 'upload',
        owner: 'agent',
        nextToolAction: 'upload',
        requiresUserAuthorization: true,
        summary: `Propose version ${input.nextVersion} and a one-line description, and obtain explicit user authorization before calling upload.`,
      };
    case 'testers':
      return {
        ...base,
        nextStep: 'testers',
        owner: 'user_wechat_console',
        nextToolAction: 'confirm',
        summary: 'Guide the user to set the uploaded version as the trial version and add testers in WeChat Console, then call confirm(step="testers").',
      };
    case 'category':
    case 'review':
    case 'filing':
    case 'release':
      return {
        ...base,
        nextStep: input.current,
        owner: 'user_wechat_console',
        nextToolAction: 'confirm',
        summary: `Guide the user through the WeChat Console going-live step "${input.current}", then call confirm(step="${input.current}").`,
      };
    default:
      return {
        ...base,
        nextStep: null,
        owner: 'done',
        nextToolAction: null,
        summary: `All WeChat Mini Game publish steps are complete. For a future update, propose version ${input.nextVersion} and obtain user authorization before uploading.`,
      };
  }
}
