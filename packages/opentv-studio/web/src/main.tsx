import { cloudScope, isCloud, standaloneWorkspace, switchWorkspace } from './api/cloud';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'open-design-ui/fonts.css';
import 'open-design-ui/styles.css';
import './styles/tokens.css';
import './styles/global.css';
import './styles/toast.css';
import './components/chrome/login-notice.css';
import './components/billing/billing.css';
import { App } from './App';
import { ConnectionStatus, useServiceOffline } from './components/chrome/ConnectionStatus';
import { initializeStore, useAppStore } from './store/useAppStore';
import { matchLanguage } from './i18n/locale';
import { localPreferences, tabStorage } from './store/preferences';
import { installVitePreloadErrorHandler } from './utils/lazyWithRetry';
import { installGlobalClientDiagnostics } from './diagnostics/clientDiagnostics';
import { isStudioEmbed } from './utils/studioEmbed';

installVitePreloadErrorHandler();
const initialUrl = new URL(window.location.href);
const initialWorkspace = standaloneWorkspace(initialUrl, tabStorage());
const studioEmbed = isStudioEmbed();
switchWorkspace(initialWorkspace);
if (!isCloud()) installGlobalClientDiagnostics();
const prefs = localPreferences();
if (studioEmbed) {
  const hostTheme = initialUrl.searchParams.get('theme');
  const hostLocale = matchLanguage(initialUrl.searchParams.get('locale'));
  initializeStore(prefs);
  if (hostLocale) {
    useAppStore.getState().setLocale(hostLocale);
  }
  if (hostTheme === 'light' || hostTheme === 'dark') {
    useAppStore.getState().setTheme(hostTheme);
  }
  window.addEventListener('message', (event) => {
    if (event.origin !== window.location.origin) return;
    const data = event.data as { type?: unknown; theme?: unknown; locale?: unknown; workspaceId?: unknown } | null;
    if (!data || data.type !== 'opentv:host-sync') return;
    if (data.theme === 'light' || data.theme === 'dark') {
      useAppStore.getState().setTheme(data.theme);
    }
    const nextLocale = typeof data.locale === 'string' ? matchLanguage(data.locale) : undefined;
    if (nextLocale) {
      useAppStore.getState().setLocale(nextLocale);
    }
    if (typeof data.workspaceId === 'string' && /^[\w-]+$/.test(data.workspaceId)) {
      tabStorage().setItem('opentv.cloud.workspace', data.workspaceId);
      if (cloudScope()?.id !== data.workspaceId) {
        switchWorkspace(data.workspaceId);
      }
    }
  });
} else {
  initializeStore(prefs);
}
window.addEventListener('opentv:service-offline', () => {
  useServiceOffline.setState(true);
});
window.addEventListener('opentv:service-recovered', () => {
  useServiceOffline.setState(false);
  void useAppStore.getState().refreshMcpConfig('recovered');
  const { locale, pushToast } = useAppStore.getState();
  pushToast(locale === 'zh-CN' ? '本地服务已恢复' : 'Local service restored');
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    {!isCloud() && <ConnectionStatus />}
  </StrictMode>,
);
