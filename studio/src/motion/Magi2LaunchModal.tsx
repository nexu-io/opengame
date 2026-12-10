import { useEffect } from 'react';
import type { CreativePage } from './exploreTracking';
import { setMagi2ModalOpenSignal } from './magi2LaunchModalConfig';

/**
 * The legacy Black Friday MAGI-2 / 7-day launch popup is retired so it never
 * clashes with the Year-End 60% off / 365-day campaign touchpoints.
 */
export const MAGI2_LAUNCH_MODAL_RETIRED = true;

export function Magi2LaunchModal({
  trackingPage: _trackingPage,
  suppressed: _suppressed = false,
}: {
  trackingPage: CreativePage;
  suppressed?: boolean;
}) {
  useEffect(() => {
    setMagi2ModalOpenSignal(false);
  }, []);
  return null;
}
