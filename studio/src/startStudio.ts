import { readLocale } from './i18n/localePreference';
import { importLocaleChunk } from './i18n/importLocaleChunk';
import { bindVitePreloadErrorReload, warmModule } from './utils/chunkLoadRecovery';
import { initialLandingPage } from './router/initialExplore';
import { loadExplorePage, loadSuperAgentPage } from './router/pageImports';

const unbindPreloadErrorReload = bindVitePreloadErrorReload();
import.meta.hot?.dispose(unbindPreloadErrorReload);

// Discover the shell, selected dictionary and confirmed landing route together.
// Mount still waits for localization; the page uses its normal Suspense boundary.
void import('./main');
const locale = readLocale();
if (locale !== 'en') void importLocaleChunk(locale).catch(() => {});
const landing = initialLandingPage(location);
if (landing) void warmModule(landing === 'agent' ? loadSuperAgentPage : loadExplorePage);
