import { campaignPricingHref, campaignPricingUrl, type CampaignEntrySource } from '../motion/campaignAttribution';
import type { CloudAccountSummary } from '../motion/cloudAccountTypes';
import { isDesktopApp } from '../utils/platformHost';

export function pickerPricingHref({ locale, source, entryId, studioId, account, cloudWeb, persistAuthContext }: {
  locale: string;
  source: CampaignEntrySource;
  entryId: string;
  studioId: string;
  account: CloudAccountSummary | null;
  cloudWeb: boolean;
  persistAuthContext: boolean;
}) {
  const binding = account?.state === 'signed-in' ? {
    requireAuth: true,
    expectedAppUserId: account.appUserId,
    expectedExternalWorkspaceId: account.activeWorkspace?.externalWorkspaceId,
  } : undefined;
  const href = cloudWeb && !isDesktopApp() && account?.authMode !== 'dev'
    ? campaignPricingHref(locale, source, entryId, true, { ...binding, studioId, persistAuthContext })
    : campaignPricingUrl(locale, source, entryId, { studioId, modality: 'all', account, persistAuthContext });
  const url = new URL(href);
  url.searchParams.set('studio_id', studioId);
  return url.href;
}
