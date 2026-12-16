import { captureLandingAttribution } from '../../tracking/browser-attribution';
import { installTrackingContextFetch } from './utils/trackingContextFetch';
import { parseLocalizedModelHubPath } from '../../shared/localized-model-hub';
import { readLocale } from './i18n/localePreference';
import { importLocaleChunk } from './i18n/importLocaleChunk';
import { attemptChunkReload, bindVitePreloadErrorReload, isChunkLoadError, warmModule } from './utils/chunkLoadRecovery';
import { showStartupFailure } from './utils/startupFailure';
import { initialLandingPage } from './router/initialExplore';
import { loadExplorePage, loadSuperAgentPage } from './router/pageImports';
import { captureV2RegistrationAttribution } from './motion/trackingV2';

captureLandingAttribution();
captureV2RegistrationAttribution();
const uninstallTrackingContextFetch = installTrackingContextFetch();
import.meta.hot?.dispose(uninstallTrackingContextFetch);

let reloadInitiated = false;
const unbindPreloadErrorReload = bindVitePreloadErrorReload(window, undefined, () => { reloadInitiated = true; });
import.meta.hot?.dispose(unbindPreloadErrorReload);

// Discover the shell, selected dictionary and confirmed landing route together.
// Mount still waits for localization; the page uses its normal Suspense boundary.
const locale = parseLocalizedModelHubPath(location.pathname)?.locale ?? readLocale();
const initialShell = typeof document === 'undefined' ? null : document.querySelector<HTMLElement>('#root > .motion-loading');
void import('./main').catch(error => {
  // Vite attempts a bounded reload for vite:preloadError, and a speculative
  // warm import defers that decision to the next task. Let it run first; if
  // the required main chunk still failed without triggering a reload (for
  // example a native dynamic import failure), attempt a single bounded chunk
  // reload before exposing manual recovery (OPEND-6657).
  setTimeout(() => {
    if (reloadInitiated) return;
    if (isChunkLoadError(error) && attemptChunkReload()) {
      reloadInitiated = true;
      return;
    }
    showStartupFailure(initialShell, locale);
    console.error('[Studio] Startup failed:', error);
  }, 0);
});
if (locale !== 'en') void importLocaleChunk(locale).catch(() => {});
const landing = initialLandingPage(location);
if (landing) void warmModule(landing === 'agent' ? loadSuperAgentPage : loadExplorePage);
