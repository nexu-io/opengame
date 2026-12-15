import type { HostMapping } from "../../../build/resolve-host.ts";

export default [
  { from: "packages/design-system/index.js", to: "./designAssets.ts", exports: ["designSystemAsset", "brand", "platformIcons", "providerIcons", "modelBrandId"] },
  { from: "shared/community-game-briefs.json", to: "./briefs.ts", exports: ["default"] },
  { from: "studio/src/motion/game/gameBundledCatalog.ts", to: "./catalog.ts", exports: ["bundledGames", "loadBundledGameHtml"] },
  { from: "studio/src/utils/chunkReload.ts", to: "./chunks.ts", exports: ["lazyWithChunkReload", "preloadableLazyWithChunkReload"] },
  { from: "studio/src/components/StudioToastLayer.tsx", to: "./feedback.tsx", exports: ["StudioToastLayer"] },
  { from: "studio/src/motion/AssetCreationVisuals.tsx", to: "./feedback.tsx", exports: ["WorkingIndicator"] },
  { from: "studio/src/motion/githubRepository.ts", to: "./media.ts", exports: ["OPENDESIGN_GITHUB_REPOSITORY", "peekRepositoryStars", "readRepositoryStars", "STARS_REFRESH_MS"] },
  { from: "studio/src/motion/useSkillPreview.ts", to: "./media.ts", exports: ["useSkillPreview"] },
  { from: "studio/src/utils/platformHost.ts", to: "./platformHost.ts", exports: ["isDesktopApp", "getDesktopBridge"] },
  { from: "studio/src/motion/WorkspaceChromeContext.ts", to: "./workspace.tsx", exports: ["useOptionalWorkspaceChrome"] },
  { from: "studio/src/motion/WorkspaceBack.tsx", to: "./workspace.tsx", exports: ["WorkspaceBack"] },
  {
    from: "studio/src/gameHostBoundary/chrome.ts",
    to: "./boundary.ts",
    exports: ["getGameRoot", "gamePortalRoot", "gameStageAnchor", "focusRunningTask", "currentGameUrl",
      "replaceGameUrl", "gameArtifactPath", "notifyGameBuild", "gameKeyframe"],
  },
] as const satisfies readonly HostMapping[];
