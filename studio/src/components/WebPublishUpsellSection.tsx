import type { AccountSummary } from '../../../shared/provider-directory';
import type { WebPublishTargetKind } from '../../../shared/web-publish';
import { FirstExportUpsellBar, isFirstExportUpsellVisible } from '../motion/monetization/FirstExportUpsellBar';

type PublishStudio = 'game' | 'motion' | 'design' | 'super_agent';
type PublishWorkType = 'game' | 'motion' | 'design' | 'prototype';

/**
 * Returns true when WebPublishUpsellSection will render a commercial monetization prompt
 * (Free/Go FirstExportUpsellBar after publish), so sibling team-invite prompts in the same
 * popover stay hidden and never stack on monetization UI.
 */
export function isWebPublishCommercialUpsellVisible({
  signedIn,
  account,
  targetKind,
  isPublished,
  publishedUrl,
}: {
  signedIn: boolean;
  account: AccountSummary | null | undefined;
  targetKind: WebPublishTargetKind;
  isPublished: boolean;
  publishedUrl?: string | null;
}): boolean {
  if (!signedIn || targetKind === 'game') return false;
  return Boolean(isPublished && publishedUrl && isFirstExportUpsellVisible(account));
}

export function WebPublishUpsellSection({
  signedIn,
  targetKind,
  isPublished,
  publishedUrl,
  publishStudio,
}: {
  open: boolean;
  signedIn: boolean;
  account: AccountSummary | null;
  targetKind: WebPublishTargetKind;
  isPublished: boolean;
  publishedUrl?: string | null;
  publishStudio: PublishStudio;
  publishWorkType: PublishWorkType;
  validWorkId?: string;
}) {
  if (!signedIn || !isPublished || !publishedUrl || targetKind === 'game') return null;
  return <FirstExportUpsellBar studioId={publishStudio} pageName="creative_studio" suppressCollabInvite />;
}
