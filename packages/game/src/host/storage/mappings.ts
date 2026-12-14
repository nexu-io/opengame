import type { HostMapping } from "../../../build/resolve-host.ts";

export default [
  {
    from: "studio/src/utils/studioUiPreferences.ts",
    to: "./preferences.ts",
    exports: ["readStudioUiPreferences", "writeStudioUiPreferences"],
  },
  {
    from: "studio/src/gameHostBoundary/storage.ts",
    to: "./boundary.ts",
    exports: ["readStorage", "writeStorage", "storageKeys", "subscribeStorage", "notifyStorage", "hydrateStorage", "flushStorage", "storageLifetime", "captureStorageScope"],
  },
  {
    from: "studio/src/motion/swrCache.ts",
    to: "./swrCache.ts",
    exports: [
      "getPrivateCacheEpoch", "getPrivateSwrIdentity", "subscribePrivateCacheInvalidation",
      "subscribePrivateAccountChanged", "readSwrCache", "writeSwrCache",
    ],
  },
] satisfies HostMapping[];
