import type { ComponentProps } from 'react';
import { CommunityLink } from './CommunityLink';
import { FeedbackPopover } from './FeedbackPopover';
import { GitHubLink } from './GitHubLink';
import { PricingEntry } from './PricingEntry';
import { SiteExitLinks } from './SiteExitLinks';

/** Feedback, community and GitHub links at the foot of the workspace sidebar. */
export function SidebarFootLinks() {
  return (
    <div className="om-app-sidebar-links">
      <FeedbackPopover tooltipSide="top" triggerVariant="icon" />
      <CommunityLink />
      <GitHubLink />
    </div>
  );
}

/** The sidebar foot is full, so the website and download links get their own labeled row above it. */
export function SidebarSiteExits() {
  return <SiteExitLinks area="sidebar" variant="row" />;
}

/** The same links, plus pricing and the website exits, in the collapsed or narrow workspace top bar. */
export function CollapsedBarLinks({ trackingPage }: { trackingPage: ComponentProps<typeof PricingEntry>['trackingPage'] }) {
  return (
    <div className="om-app-header-links">
      <FeedbackPopover />
      <CommunityLink />
      <PricingEntry trackingPage={trackingPage} layout="header" />
      <GitHubLink />
      <SiteExitLinks area="header" />
    </div>
  );
}
