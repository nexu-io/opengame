// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCachedCloudDisklessMode, setCloudAuthHint } from '../utils/cloudRuntime';

vi.mock('../motion/game/heroDrawing', () => ({ heroDrawSetup: vi.fn() }));
vi.mock('../motion/gatewayClient', () => ({ gatewayRequest: vi.fn() }));

const { heroDrawSetup } = await import('../motion/game/heroDrawing');
const { gatewayRequest } = await import('../motion/gatewayClient');
const { remixDrawGate } = await import('./GameRemixGate');

describe('remixDrawGate', () => {
  beforeEach(() => {
    vi.mocked(heroDrawSetup).mockReset();
    vi.mocked(gatewayRequest).mockReset();
    setCachedCloudDisklessMode(false);
    setCloudAuthHint(null);
  });

  afterEach(() => {
    setCachedCloudDisklessMode(null);
    setCloudAuthHint(null);
  });

  it('reads cloud account/summary for signed-in upgrade gates and never hits settings/account', async () => {
    setCachedCloudDisklessMode(true);
    setCloudAuthHint('authenticated');
    vi.mocked(heroDrawSetup).mockResolvedValue({ account: 'upgrade' });
    vi.mocked(gatewayRequest).mockResolvedValueOnce({
      authenticated: true,
      user: { id: 'u1' },
      billing: { plan: 'Go' },
    } as never);

    expect(await remixDrawGate()).toEqual({ gate: 'upgrade_go' });
    expect(gatewayRequest).toHaveBeenCalledWith('account/summary', 'GET', undefined, { suppressAuthRecovery: true });
    expect(vi.mocked(gatewayRequest).mock.calls.some(([route]) => route.startsWith('settings/account'))).toBe(false);

    vi.mocked(gatewayRequest).mockResolvedValueOnce({
      authenticated: true,
      user: { id: 'u1' },
      billing: { plan: 'free' },
    } as never);
    expect(await remixDrawGate()).toEqual({ gate: 'upgrade_free' });
  });

  it('avoids account/summary and settings/account for known cloud guests', async () => {
    setCachedCloudDisklessMode(true);
    setCloudAuthHint('guest');
    vi.mocked(heroDrawSetup).mockResolvedValue({ account: 'upgrade' });

    expect(await remixDrawGate()).toEqual({ gate: 'upgrade_free' });
    expect(gatewayRequest).not.toHaveBeenCalled();
  });

  it('keeps local settings/account reads outside cloud mode', async () => {
    setCachedCloudDisklessMode(false);
    vi.mocked(heroDrawSetup).mockResolvedValue({ account: 'upgrade' });
    vi.mocked(gatewayRequest).mockResolvedValueOnce({ state: 'signed-in', plan: 'go' } as never);

    expect(await remixDrawGate()).toEqual({ gate: 'upgrade_go' });
    expect(gatewayRequest).toHaveBeenCalledWith('settings/account');
  });
});
