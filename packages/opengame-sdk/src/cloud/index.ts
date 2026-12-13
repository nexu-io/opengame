/**
 * Public entry point for `@opendesignai/game-sdk/cloud` (OPEND-6750 Phase 1).
 * Tree-shakeable, zero Node or DOM build dependencies (`sideEffects: false`).
 */
export { createCloudClient } from './cloud-client.ts';
export { createScopedLocalStore, type ScopedLocalStore } from './local-store.ts';
export {
  createPreviewSelfCheckBridge,
  type PreviewSelfCheckBridgeOptions,
  type PreviewSelfCheckController,
} from './preview-bridge.ts';
export {
  createRuntimeClient,
  type RuntimeAuthResponse,
  type RuntimeClient,
  type RuntimeErrorResponse,
  type RuntimeKvPutConflict,
  type RuntimeKvPutSuccess,
  type RuntimeMergeConflictResponse,
} from './runtime-client.ts';
export {
  DEFAULT_DEBOUNCE_MS,
  DEFAULT_MAX_ENTRY_BYTES,
  DEFAULT_MAX_KEYS_PER_PLAYER,
  MAX_CUSTOM_METRICS_PER_GAME,
  MAX_SUMMARY_CHARS,
  normalizeRuntimeOrigin,
  sanitizePlainText,
  sanitizeSlotKey,
  utf8ByteLength,
  validateCustomMetricDeclarations,
  type CustomMetricValidationResult,
} from './sanitize.ts';
export type {
  CloudAuthProvider,
  CloudClientOptions,
  CloudFetchLike,
  CloudFetchResponseLike,
  CloudPlayerType,
  CloudSaveSnapshotEntry,
  CloudSaveVisibility,
  CloudSignInResult,
  CloudStorageExtensions,
  CloudStorageSaveOptions,
  CloudStorageSetResult,
  CustomMetricChartType,
  CustomMetricDeclaration,
  EntitlementStatus,
  GameBridgeAuth,
  GameCloudClient,
  GamePlayerProfile,
  MergeConflictContext,
  MergeConflictHandler,
  MergeConflictResolution,
  OpenGameRuntimeInjectedConfig,
  PreviewMetricEvent,
  PreviewSelfCheckBridge,
  PreviewSelfCheckMode,
  RuntimeBootstrapPayload,
  RuntimeDegradeCode,
  ShellAuthBridge,
} from './types.ts';
