// Which page the Community feed is mounted on, for Tracking v2 `page`. The feed provides it once so its
// detail view and reaction buttons report the same page without each host passing it down.
import { createContext, useContext } from 'react';
import type { CommunityPage } from './gameTracking';

export const CommunityTrackingPageContext = createContext<CommunityPage>('explore');
export const useCommunityTrackingPage = () => useContext(CommunityTrackingPageContext);
