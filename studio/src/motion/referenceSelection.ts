import type { AssetReference } from '../../../shared/asset-library';

type DraftItem = { name: string; reference: AssetReference };

// A transient, single-use selection. An identical item restored from storage,
// a template or job history does not inherit a previous pick.
const picks = new WeakMap<DraftItem, string>();

export function selectedReference(item: DraftItem): DraftItem {
  picks.set(item, item.reference.versionId);
  return item;
}

export function selectedVersions(items: DraftItem[], submitted: AssetReference[]) {
  return items.filter(item => picks.get(item) === item.reference.versionId && submitted.some(
    ref => ref.versionId === item.reference.versionId && ref.assetId === item.reference.assetId,
  )).map(item => item.reference.versionId);
}

export function consumeSelections(items: DraftItem[]) {
  items.forEach(item => picks.delete(item));
}
