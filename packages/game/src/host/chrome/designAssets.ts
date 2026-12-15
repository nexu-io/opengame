export { brand, platformIcons, providerIcons, modelBrandId } from "../../../../design-system/index.js";

// Keep dynamically selected platform and provider marks on the same release
// as the mounted product. The standalone /design-system route is not present.
const artwork = import.meta.glob<string>([
  "../../../../design-system/{providers,platforms,brand}/*.svg",
  "../../../../design-system/providers/models/*.svg",
], {
  query: "?url&no-inline", import: "default", eager: true,
});

export function designSystemAsset(name: string): string {
  const href = artwork["../../../../design-system/" + name];
  if (!href) throw new Error("Unknown Game artwork: " + name);
  return href;
}
