// Host endpoints must remain at the origin root on a prefixed Studio deployment.
export const hostAccountPaths = {
  currentWorkspace: '/api/v1/workspaces/current',
  identity: '/api/internal/identity',
} as const;

export const accountPaths = {
  root: '/motion-api/account',
  signupOffer: '/motion-api/account/signup-grant-usage',
  summary: '/motion-api/account/summary',
  refreshSummary: '/motion-api/account/summary?refresh=true',
} as const;

export const phaseOneCallPath = '/motion-api/phase1/call';
export const modelsGeneratePath = '/motion-api/models/generate';

export const modelPaths = {
  root: '/motion-api/models',
  generate: modelsGeneratePath,
  jobs: '/motion-api/models/jobs',
  cancelJob: (jobId: string) => `/motion-api/models/jobs/${jobId}/cancel`,
  resumeJob: (jobId: string) => `/motion-api/models/jobs/${jobId}/resume`,
} as const;
