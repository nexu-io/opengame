import { useEffect, useState } from 'react';
import { parseSignupGrantOffer, type SignupGrantOffer } from '../../../shared/signup-grant';
import { gatewayRequest } from './gatewayClient';

let pendingOffer: Promise<SignupGrantOffer | undefined> | undefined;

export function useSignupGrantOfferState(enabled: boolean) {
  const [result, setResult] = useState<{ offer: SignupGrantOffer | undefined }>();
  useEffect(() => {
    if (!enabled) {
      setResult(undefined);
      return;
    }
    let current = true;
    const load = () => {
      pendingOffer ??= gatewayRequest<unknown>('account/signup-grant-usage', 'GET', undefined, { suppressAuthRecovery: true })
        .then(parseSignupGrantOffer, () => undefined)
        .finally(() => { pendingOffer = undefined; });
      void pendingOffer.then(value => { if (current) setResult({ offer: value }); });
    };
    load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [enabled]);
  return {
    offer: enabled ? result?.offer : undefined,
    loading: enabled && result === undefined,
  };
}

export function useSignupGrantOffer(enabled: boolean) {
  return useSignupGrantOfferState(enabled).offer;
}
