export { GAME_SDK_CONFIG, GAME_SDK_ALL_GLOBAL_NAMES } from './config.ts';
export {
  AD_PLACEMENT_ID_RE,
  MAX_AD_PLACEMENTS,
  MAX_AD_PLACEMENT_LABEL_LENGTH,
  MAX_INTERSTITIAL_INTERVAL_SEC,
  validateGameAdsManifest,
  normalizeGameAdsManifest,
  readGameAdsManifest,
  type AdKind,
  type GameAdPlacement,
  type GameAdsManifest,
  type GameAdsManifestValidationResult,
} from './schema.ts';
export {
  lintGameAds,
  type GameAdsLintCode,
  type GameAdsLintDiagnostic,
  type GameAdsLintInput,
  type GameAdsLintResult,
  type GameAdsLintSeverity,
  type GameAdsLintStats,
} from './lint.ts';
export {
  buildGameAdsMockScript,
  injectGameAdsMockHtml,
  type PreviewAdsMockOptions,
} from './preview-mock-script.ts';
