export function shouldShowReturnAssessment(
  url: Pick<Location, 'hostname' | 'search'>,
  state: { active: boolean; inImageDock: boolean; cloudWeb: boolean; closed: boolean },
) {
  return (
    state.active &&
    state.inImageDock &&
    !state.cloudWeb &&
    !state.closed &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
    new URLSearchParams(url.search).get('previewGate') === 'journey'
  );
}
