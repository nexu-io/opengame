import { imageResolutionCapForPlan } from '../../../shared/image-resolution-cap';
import { exceedsResolutionCap, imageResolutionCap } from './AccountSettings';
import './studioProjects.css';
import { RiLockLine } from 'open-design-ui/icons';

type ResolutionAccount = Parameters<typeof imageResolutionCap>[0];

export function defaultProfileResolution(allowed: string[], preferred: unknown) {
  return typeof preferred === 'string' && allowed.includes(preferred) ? preferred : allowed[0];
}

export function normalizeBareModelId(modelId?: string): string | undefined {
  if (!modelId) return undefined;
  const colon = modelId.indexOf(':');
  return colon >= 0 ? modelId.slice(colon + 1) : modelId;
}

export function isResolutionLockedForComposer(
  value: string,
  modality: string,
  account: ResolutionAccount,
  modelId: string | undefined,
  accountPlan: string | undefined,
  accountNotIncluded: boolean,
  highResLockedForPlan: boolean,
): boolean {
  const bareModelId = normalizeBareModelId(modelId);
  const imageCap = modality === 'image'
    ? (imageResolutionCap(account, bareModelId) ?? (!accountNotIncluded && accountPlan ? imageResolutionCapForPlan(accountPlan, bareModelId) : undefined))
    : undefined;
  if (imageCap) return exceedsResolutionCap(value, imageCap);
  return highResLockedForPlan && /^(2k|4k|2160p|1440p)$/i.test(value.trim());
}

function lockedTierLabel(fieldKey: string, val: unknown): string | null {
  if (fieldKey !== 'resolution' || typeof val !== 'string') return null;
  if (/^(4k|2160p)$/i.test(val.trim())) return 'Max';
  if (/^(2k|1440p)$/i.test(val.trim())) return 'Pro';
  return null;
}

export function LockedTierBadge({
  fieldKey,
  value,
  iconSize = 12,
}: {
  fieldKey: string;
  value: unknown;
  iconSize?: number;
}) {
  return (
    <span className="om-locked-tier-badge">
      {lockedTierLabel(fieldKey, value)}
      <RiLockLine size={iconSize} />
    </span>
  );
}
