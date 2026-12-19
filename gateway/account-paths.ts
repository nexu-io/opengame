export const accountPaths = {
  root: '/motion-api/account',
  signupOffer: '/motion-api/account/signup-grant-usage',
  summary: '/motion-api/account/summary',
  refreshSummary: '/motion-api/account/summary?refresh=true',
  settingsLogin: '/motion-api/settings/account/login',
  settingsSubscription: '/motion-api/settings/account/subscription',
} as const;

export const phaseOneCallPath = '/motion-api/phase1/call';
