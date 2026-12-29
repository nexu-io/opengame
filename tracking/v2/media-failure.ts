/** Keep AMR submission failures distinct from HTTP fallbacks in generation_finished. */
export function mediaSubmissionFailure(...codes: (string | undefined)[]) {
  for (const code of codes) {
    switch (code?.trim().toLowerCase()) {
      case 'request_state_unknown':
        return { failureCode: 'request_state_unknown', failureCategory: 'infra' } as const;
      case 'server_busy':
        return { failureCode: 'server_busy', failureCategory: 'upstream' } as const;
    }
  }
}
