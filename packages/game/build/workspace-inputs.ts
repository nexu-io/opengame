import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { normalizePath } from "vite";
import { isDisplayableCommunityItem, type CommunityFeedItem } from "../../../shared/game-community-feed.ts";
import { studioPreviewAssets } from "../../../scripts/studio-preview-assets.ts";

const root = resolve(import.meta.dirname, "../../..");
const motion = resolve(root, "studio/src/motion");
const previews = [...studioPreviewAssets(root)].filter(([name]) => !name.startsWith("hub-"));

const communityFeed: CommunityFeedItem[] = JSON.parse(readFileSync(resolve(root, "shared/game-community-feed.json"), "utf8"));

export const gameDefines = {
  __GAME_COMMUNITY_ITEM_IDS__: JSON.stringify(communityFeed.filter(isDisplayableCommunityItem).map(item => item.id)),
  __STUDIO_PREVIEW_URLS__: JSON.stringify(Object.fromEntries(previews.map(([name, entry]) => [name, entry.lock.url]))),
  __OM_BUILD_PRODUCT__: JSON.stringify("opengame"),
};

// Exact source files used by Game. Non-Game views can still be reached through
// lazy imports, so all imports of each reviewed file are checked separately.
export const workspaceInputs = new Set([
  "AssetHoverVideo.tsx", "HorizontalRail.tsx", "RouteSurfaceFallback.tsx", "settingsPrimitives.tsx",
  "creationModels.ts", "creativeStudios.ts", "generationLabels.ts", "imageMenuModels.ts",
  "modelHubMeta.ts", "studioDestinations.ts", "model-hubs/fableCollection.ts",
  "modelPreviewRenderer.ts", "modelPreviewMeshopt.js",
  "ModelAssetPreview.tsx", "modelThumbnail.ts", "modelPreviewSource.ts", "modelAssetPreview.css",
  "gameAssetPreview/index.ts", "gameAssetPreview/GameAssetPreview.tsx", "gameAssetPreview/InspectorControls.tsx",
  "gameAssetPreview/InterchangePreview.tsx", "gameAssetPreview/SpritePreview.tsx", "gameAssetPreview/TiledMap.ts",
  "gameAssetPreview/TiledMapPreview.tsx", "gameAssetPreview/atlas.ts", "gameAssetPreview/formats.ts",
  "gameAssetPreview/loadInterchange.js", "gameAssetPreview/modelStage.js", "gameAssetPreview/skeletonStage.js",
  "p2Deferred.ts", "useCoveredTemplates.ts", "templateCollectionRoutes.ts", "templateCollections.ts",
  "templateDiscovery.ts", "templateDiscoveryTaxonomy.ts", "templatePurposeAliases.json",
  "brandStoryData.ts", "brandStoryInsights.json", "brandStoryDates.json", "brandStoryPopularity.json",
  "cinemaTemplates.ts", "cinemaTemplatesData.ts", "cinemaVideoExamples.ts", "exploreModelStories.ts",
  "sceneShowcase.ts", "soundPresets.ts", "skillCatalog.ts", "skillCategories.ts", "skillCoverMedia.ts", "skill-prompts.json",
  // The two campaign-named images are prompt artwork imported by studioPromptStarters.
  "bf-upgrade-background.webp", "black-friday-modal/magi2-planet-poster.webp",
  "model-hubs/gpt-image-2-6/surreal-3d-poster.avif",
  ...[
    "apollo-11", "speaker-room", "speaker-studio", "ambient-piano", "studies-score", "wing-score",
    "komona-sunset", "sofa-relight", "pepper", "super-agent/audio", "super-agent/image", "super-agent/video",
    "babylon-js", "bubble-field", "chalk-blueprint", "color-pop-poster", "footage-to-handpainted", "light-shadow-product",
    "multi-clips-to-reels", "premium-halo", "retro-print-poster", "sale-carousel", "sale-countdown", "splash-float-product",
    "talking-head-recreation", "image-curated-fencers", "image-curated-powder", "video-vfx-liquid",
  ].map((name) => "scene-art/" + name + ".webp"),
  ...["reveal-cues", "flight-effects", "sfx-pad", "sfx-chime", "sfx-success", "sfx-click", "sfx-whoosh",
    "sfx-impact", "sfx-riser", "sfx-typing"].flatMap((name) => ["webp", "m4a"].map((ext) => "scene-art/" + name + "." + ext)),
].map((name) => normalizePath(resolve(motion, name))));
