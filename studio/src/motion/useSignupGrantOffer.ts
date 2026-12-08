import { useEffect, useState } from 'react';
import { parseSignupGrantOffer, type SignupGrantOffer } from '../../../shared/signup-grant';
import { gatewayRequest } from './gatewayClient';

let pendingOffer: Promise<SignupGrantOffer | undefined> | undefined;

export function useSignupGrantOffer(enabled: boolean) {
  const [offer, setOffer] = useState<SignupGrantOffer>();
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    const load = () => {
      pendingOffer ??= gatewayRequest<unknown>('settings/account/signup-grant-usage')
        .then(parseSignupGrantOffer, () => undefined)
        .finally(() => { pendingOffer = undefined; });
      void pendingOffer.then(value => { if (current) setOffer(value); });
    };
    load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [enabled]);
  return enabled ? offer : undefined;
}
