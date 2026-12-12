import { captureReactBoundaryError, safeBrowserErrorType, setBrowserRouteResolver } from '@openmotion/observability/browser';
import { Button } from 'open-design-ui/button';
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { matchRoutes, type RouteObject } from 'react-router';
import { RecoveryScreen } from '../components/RecoveryScreen';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { useCommunityLink } from '../motion/CommunityLink';
import { DiagnosticExport } from '../motion/DiagnosticExport';
import { recordBrowserDiagnostic } from '../motion/diagnostics';
import { createAppRouteObjects } from './createAppRouter';

let appRoutes: RouteObject[] | null = null;

/**
 * The route pattern of a Studio pathname, such as `/agent/:chatId` or `/settings/:section`; `/*` when no page
 * matches. Sentry events name the page by this pattern only, never by its path or query (OPEND-6849).
 */
export function describeStudioRoute(pathname: string): string | null {
  appRoutes ??= createAppRouteObjects(null);
  const matches = matchRoutes(appRoutes, pathname);
  if (!matches?.length) return null;
  let pattern = '';
  for (const { route } of matches) {
    if (!route.path) continue;
    pattern = route.path.startsWith('/') ? route.path : `${pattern.replace(/\/$/, '')}/${route.path}`;
  }
  return pattern || '/';
}

setBrowserRouteResolver(describeStudioRoute);

/**
 * The error class name for a crash diagnostic, such as `TypeError`; names that are not a known class become `Error`.
 * The message is left out: diagnostics are sent to the server, and a message, or a custom `Error.name`, may quote
 * what the person typed or a credential (OPEND-6849).
 */
export function diagnosticErrorType(error: unknown): string {
  return safeBrowserErrorType((error as { name?: unknown } | null)?.name);
}

/**
 * Page-level boundary for workspace routes outside Settings. A render failure
 * in one page shows a generic recovery surface that fills the content area,
 * while the App Shell and the other mounted routes keep working.
 */
export class RouteErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: ErrorInfo) {
    // The component stack names components only; `error.stack` starts with the message, so it is not used.
    recordBrowserDiagnostic('route_error', diagnosticErrorType(error), info.componentStack ?? '');
    // React stops a caught error here, so the root handlers never see it (OPEND-6849).
    captureReactBoundaryError(error, info, 'RouteErrorBoundary', { strictPrivacy: true });
  }
  render() {
    if (!this.state.error) return this.props.children;
    return <RouteError error={this.state.error} retry={() => this.setState({ error: null })} />;
  }
}

function RouteError({ error, retry }: { error: Error; retry: () => void }) {
  const { t } = useI18n();
  // Same Discord community link as the sidebar link.
  const { href, platform } = useCommunityLink();
  const community = (
    <a className="om-button" data-route-error-community href={href} target="_blank" rel="noopener noreferrer">
      {t('Join us on {platform}', { platform })}<RemixIcon name="external-link-line" size={15} />
    </a>
  );
  const note = t('Logs are redacted and stay on your device. Still stuck? Send us the ZIP on {platform}.', { platform });
  return (
    <div className="om-route-error" data-route-error>
      <RecoveryScreen title={t('This page ran into a problem')} message={error.message}
        diagnostics={<DiagnosticExport action={community} note={note} />}>
        <Button variant="ghost" className="om-button h-auto" data-primary onClick={retry}>{t('Try again')}</Button>
        <Button variant="ghost" className="om-button h-auto" onClick={() => window.location.reload()}>{t('Reload Studio')}</Button>
      </RecoveryScreen>
    </div>
  );
}
