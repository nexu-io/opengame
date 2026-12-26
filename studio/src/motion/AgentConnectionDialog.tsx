import { IconButton } from 'open-design-ui-studio/icon-button';
import { Button } from 'open-design-ui-studio/button';
import { Tooltip, TooltipTrigger, TooltipContent } from 'open-design-ui-studio/tooltip';
import { copyTextToClipboard } from '../utils/clipboard';
import { useEffect, useRef, useState } from 'react';
import {
  integrationConfig,
  integrationHost,
  isStreamableHttpTransport,
  manualConnection,
  setupPrompt,
  setupGuideUrl,
  supportsChatgptCloud,
} from '../../../shared/integration';
import { useI18n } from '../i18n/I18n';
import { AssetChoice } from './AssetChoice';
import { RiRefreshLine, RiArrowRightLine, RiCheckLine, RiFileCopyLine, RiArrowDownSLine, RiExternalLinkLine } from 'open-design-ui-studio/icons';
import { useToast } from '../hooks/useToast';
import { StudioToastViewport } from '../components/StudioToastViewport';
import { McpClientAvatar } from './McpClientAvatar';
import { mcpClients, type McpClient } from './mcpClients';
import { useIntegrationInfo } from './useIntegrationInfo';
import { Modal } from 'open-design-ui-studio/modal';
import { McpLoading } from './McpLoadState';
import '../../../packages/design-system/studio/mcp.css';

/** Connect an external client to this workspace over Streamable HTTP MCP; never grants access itself. */
export function AgentConnectionDialog({ onClose, returnFocus, initialClient, onOpenFullGuide }: {
  onClose: () => void;
  returnFocus?: HTMLElement | null;
  initialClient?: McpClient;
  onOpenFullGuide?: (client: McpClient) => void;
}) {
  const { t, locale } = useI18n(), toast = useToast();
  const initialClientMeta = initialClient
    ? mcpClients.find(item => item.id === initialClient)
    : mcpClients.find(item => item.id === new URLSearchParams(location.search).get('host'))
      ?? mcpClients.find(item => item.host === integrationHost(new URLSearchParams(location.search).get('host')));
  const [selectedClientId, setSelectedClientId] = useState<McpClient>(initialClientMeta?.id ?? 'codex');
  const [promptExpanded, setPromptExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }
    setCopied(false);
  }, [selectedClientId]);

  useEffect(() => () => {
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
    }
  }, []);
  const activeClientMeta = mcpClients.find(item => item.id === selectedClientId) ?? mcpClients[0];
  const host = activeClientMeta.host;
  const { info, setupHelpUrl, failed, retry } = useIntegrationInfo();
  const language = locale === 'zh-CN' ? 'zh-CN' : 'en';
  const agentName = activeClientMeta.id === 'mcp' ? t('MCP / CLI') : t(activeClientMeta.name);
  const prompt = setupPrompt(info, host, language, t, { setupHelpUrl }).replaceAll('MCP / CLI', agentName);
  const manual = info ? manualConnection(info, host, language) : '';
  const supported = host !== 'chatgpt' || supportsChatgptCloud(info);
  const isHttp = isStreamableHttpTransport(info?.transport);
  const downloadConfig = (() => {
    if (!info || !supported) return null;
    if (isStreamableHttpTransport(info.transport)) {
      const cfg = integrationConfig(info, host);
      return { href: `data:${cfg.contentType},${encodeURIComponent(cfg.text)}`, filename: cfg.filename };
    }
    return { href: `/connect/config?host=${host}`, filename: undefined as string | undefined };
  })();

  async function copy(value: string, markPrimary = false) {
    try {
      if (!(await copyTextToClipboard(value))) throw new Error('Clipboard copy failed');
      toast.showToast(t('Copied to clipboard'), 'info', 'feedback');
      if (markPrimary) {
        if (copiedTimerRef.current !== null) {
          window.clearTimeout(copiedTimerRef.current);
        }
        setCopied(true);
        copiedTimerRef.current = window.setTimeout(() => {
          copiedTimerRef.current = null;
          setCopied(false);
        }, 1800);
      }
    } catch { toast.showToast(t('Could not copy. Select and copy the text manually.'), 'error', 'feedback'); }
  }

  useEffect(() => () => {
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  }, [returnFocus]);

  return <Modal open title={t('Connect Agent')} footer={null} labels={{ close: t('Close') }}
    className="om-studio-modal" onOpenChange={open => { if (!open) onClose(); }}>
    <div className="om-agent-connection" data-odui-surface="mcp">
      <div className="om-conn-hero">
        {activeClientMeta && <McpClientAvatar size={40} client={activeClientMeta} />}
        <div className="om-conn-hero-meta">
          <div className="flex items-center">
            <strong>{t(activeClientMeta.name)}</strong>
          </div>
          {info ? (
            <div className="om-conn-status-inline">
              <span className="om-conn-status-dot" aria-hidden="true" />
              <span>{t('Workspace reachable')} · v{info.version}</span>
              <Tooltip>
                <TooltipTrigger render={<IconButton variant="ghost" size="sm" aria-label={t('Refresh status')} onClick={retry} icon={<RiRefreshLine size={14} />} />} />
                <TooltipContent positionerClassName="z-200">{t('Refresh status')}</TooltipContent>
              </Tooltip>
            </div>
          ) : (
            <span className="om-conn-subtitle">
              {t('Choose your Agent, then paste the Streamable HTTP MCP connection instruction into its conversation.')}
            </span>
          )}
        </div>
        {activeClientMeta && onOpenFullGuide && (
          <Button variant="ghost" size="sm" onClick={() => onOpenFullGuide(activeClientMeta.id)}>
            <span>{t('Full MCP guide')}</span>
            <RiArrowRightLine size={14} />
          </Button>
        )}
      </div>

      {info && isHttp && info.transport.type === 'streamable-http' && (
        <div data-mcp-endpoint>
          <span className="text-(--od-muted) break-all">{info.transport.url}</span>
        </div>
      )}

      <div className="om-conn-client-row">
        <span className="text-(--od-muted)">{t('Agent client')}</span>
        <div className="min-w-0">
          <AssetChoice
            label={t('Agent client')}
            value={activeClientMeta.id}
            onCommit={value => {
              const matched = mcpClients.find(item => item.id === value);
              if (matched) setSelectedClientId(matched.id);
            }}
            options={mcpClients.map(item => ({ value: item.id, label: t(item.name) }))}
          />
        </div>
      </div>

      <div className="om-conn-action-panel">
        <div className="min-w-0">
          <h3 className="om-conn-action-title">{t(!supported ? 'HTTPS required for ChatGPT Cloud' : 'Connect from your Agent')}</h3>
          <p className="om-conn-action-desc">
            {t(!supported
              ? 'ChatGPT Cloud requires a public HTTPS Streamable HTTP /mcp endpoint with OAuth 2.1 enabled. Choose another Agent above or deploy behind HTTPS.'
              : 'Send this instruction to your Agent to register the Streamable HTTP /mcp server and verify your workspace.')}
          </p>
        </div>

        {supported && (
          <Button variant="primary" type="button" className="w-full" onClick={() => void copy(prompt, true)}>
            {copied ? <RiCheckLine size={16} /> : <RiFileCopyLine size={16} />}
            <span>{copied ? t('Copied to clipboard') : t('Copy connection instruction')}</span>
          </Button>
        )}

        <div className="om-conn-action-links">
          {supported && (
            <Button
              variant="ghost" size="sm"
              type="button"
              aria-expanded={promptExpanded}
              onClick={() => setPromptExpanded(prev => !prev)}
            >
              <span>{promptExpanded ? t('Hide instruction') : t('View instruction')}</span>
              <span className="om-conn-prompt-chevron" data-open={promptExpanded || undefined} aria-hidden="true">
                <RiArrowDownSLine size={15} />
              </span>
            </Button>
          )}
          <a className="om-conn-ext-link" href={setupGuideUrl(info)} target="_blank" rel="noreferrer">
            <span>{t('Connection guide')}</span>
            <RiExternalLinkLine size={13} />
          </a>
        </div>

        {supported && (
          <pre className="om-conn-code-preview" hidden={!promptExpanded}>{prompt}</pre>
        )}
      </div>

      {supported && (
        <details className="om-conn-manual" key={host}>
          <summary>{t('Manual setup')}</summary>
          <div className="om-conn-manual-body">
            {failed ? (
              <div className="om-conn-manual-error" role="alert">
                <strong>{t('Could not reach this workspace')}</strong>
                <p>{t('Check your connection and try again.')}</p>
                <Button variant="ghost" onClick={retry}>{t('Retry')}</Button>
              </div>
            ) : !info ? <McpLoading /> : (
              <>
                <pre className="om-conn-code-preview">{manual}</pre>
                <div className="om-conn-manual-actions">
                  <Button variant="ghost" size="sm" onClick={() => void copy(manual)}>{t('Copy configuration')}</Button>
                  {downloadConfig && <a className="om-conn-ext-link" href={downloadConfig.href} download={downloadConfig.filename ?? true}>{t('Download configuration')}</a>}
                  <a className="om-conn-ext-link" href={setupGuideUrl(info)} target="_blank" rel="noreferrer">
                    <span>{t('Connection guide')}</span>
                    <RiExternalLinkLine size={13} />
                  </a>
                </div>
              </>
            )}
          </div>
        </details>
      )}
      <p className="om-conn-footnote">{t('Workspace status confirms this app is reachable. Your Agent verifies its connection after setup.')}</p>
    </div>
    <StudioToastViewport {...toast} />
  </Modal>;
}
