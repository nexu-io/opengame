import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useState } from 'react';
import type {
  GameAiProvider,
  GameBackendConfigPatch,
  GameBackendProvider,
} from '../../../../shared/game-contract';
import { Select } from '../../components/ui';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import { buildSupabaseConsoleUrls, parseSupabaseEnvSnippet } from './cloudTypes';

export interface GameCloudEnableWizardProps {
  gameId: string;
  gameTitle: string;
  busy: boolean;
  onEnable: (patch: GameBackendConfigPatch) => Promise<void>;
  onSendAgentPrompt?: (prompt: string) => void;
}

type WizardSecretDraft = {
  id: string;
  name: string;
  value: string;
};

export function GameCloudEnableWizard({
  gameId,
  gameTitle,
  busy,
  onEnable,
  onSendAgentPrompt,
}: GameCloudEnableWizardProps) {
  const { t } = useI18n();
  const [provider, setProvider] = useState<Exclude<GameBackendProvider, 'none'>>('supabase-local');
  const [enableDbAuth, setEnableDbAuth] = useState(true);
  const [enableStorage, setEnableStorage] = useState(true);
  const [enableAi, setEnableAi] = useState(false);
  const [enableMultiplayer, setEnableMultiplayer] = useState(false);

  const [projectUrl, setProjectUrl] = useState('');
  const [anonKey, setAnonKey] = useState('');
  const [managementToken, setManagementToken] = useState('');
  const [envPaste, setEnvPaste] = useState('');
  const [customApiUrl, setCustomApiUrl] = useState('');
  const [customApiKey, setCustomApiKey] = useState('');
  const [aiProvider, setAiProvider] = useState<Exclude<GameAiProvider, 'none'>>('openmotion-managed');
  const [aiGatewayUrl, setAiGatewayUrl] = useState('');
  const [secrets, setSecrets] = useState<WizardSecretDraft[]>([]);
  const [secretNameInput, setSecretNameInput] = useState('');
  const [secretValueInput, setSecretValueInput] = useState('');
  const [showAdvancedKeys, setShowAdvancedKeys] = useState(false);

  const isDefaultLocal =
    provider === 'supabase-local'
    && enableDbAuth
    && enableStorage
    && !enableAi
    && !enableMultiplayer
    && secrets.length === 0
    && !secretNameInput.trim()
    && !managementToken.trim();

  const handleAddSecretDraft = () => {
    const cleanName = secretNameInput.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
    const cleanVal = secretValueInput.trim();
    if (!cleanName || !cleanVal) return;
    setSecrets(prev => [...prev.filter(item => item.name !== cleanName), {
      id: `${cleanName}-${Date.now()}`,
      name: cleanName,
      value: cleanVal,
    }]);
    setSecretNameInput('');
    setSecretValueInput('');
  };

  const handleSubmit = async () => {
    if (isDefaultLocal) {
      await onEnable({ provider: 'supabase-local' });
      return;
    }

    const secretMap: Record<string, string> = {};
    for (const entry of secrets) {
      secretMap[entry.name] = entry.value;
    }
    if (secretNameInput.trim() && secretValueInput.trim()) {
      const cleanName = secretNameInput.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
      secretMap[cleanName] = secretValueInput.trim();
    }

    await onEnable({
      provider,
      ...(provider === 'supabase' ? {
        ...(projectUrl.trim() ? { projectUrl: projectUrl.trim() } : {}),
        ...(anonKey.trim() ? { anonKey: anonKey.trim() } : {}),
        ...(managementToken.trim() ? { managementToken: managementToken.trim() } : {}),
      } : {}),
      ...(provider === 'custom' ? {
        custom: {
          ...(customApiUrl.trim() ? { apiUrl: customApiUrl.trim() } : {}),
          ...(customApiKey.trim() ? { apiKey: customApiKey.trim() } : {}),
        },
      } : {}),
      capabilities: {
        auth: enableDbAuth,
        database: enableDbAuth,
        functions: true,
        leaderboard: enableDbAuth,
        storage: enableStorage,
        multiplayer: enableMultiplayer,
        realtime: enableMultiplayer,
        ai: enableAi,
      },
      ...(enableMultiplayer ? {
        multiplayer: {
          enabled: true,
          transport: provider === 'custom' ? 'custom-ws' : 'supabase-realtime',
          maxPlayers: 4,
        },
      } : {}),
      ...(enableAi ? {
        ai: {
          enabled: true,
          provider: aiProvider,
          ...(aiProvider === 'custom' && aiGatewayUrl.trim() ? { gatewayUrl: aiGatewayUrl.trim() } : {}),
        },
      } : {}),
      ...(Object.keys(secretMap).length ? { initialSecrets: secretMap } : {}),
    });
  };

  const engineOptions: Array<{ id: Exclude<GameBackendProvider, 'none'>; title: string; subtitle: string; icon: string; recommended?: boolean }> = [
    {
      id: 'supabase-local',
      title: 'Local Supabase',
      subtitle: 'Zero-config isolated Postgres, Auth, Storage & Edge Functions bound to this project.',
      icon: 'stack-line',
      recommended: true,
    },
    {
      id: 'supabase',
      title: 'Supabase BYOK',
      subtitle: 'Connect your own remote Supabase project URL, Anon Key & Management token.',
      icon: 'cloud-line',
    },
    {
      id: 'custom',
      title: 'Custom HTTP Cloud',
      subtitle: 'Point GameBridge & Storage to your own API endpoint and credentials.',
      icon: 'plug-line',
    },
  ];

  const capabilityItems: Array<{
    id: string;
    label: string;
    icon: string;
    active: boolean;
    toggle: () => void;
  }> = [
    { id: 'db', label: 'Database & Auth', icon: 'stack-line', active: enableDbAuth, toggle: () => setEnableDbAuth(v => !v) },
    { id: 'storage', label: 'Storage Buckets', icon: 'folder-3-line', active: enableStorage, toggle: () => setEnableStorage(v => !v) },
    { id: 'ai', label: 'AI Gateway', icon: 'sparkling-line', active: enableAi, toggle: () => setEnableAi(v => !v) },
    { id: 'mp', label: 'Multiplayer', icon: 'group-line', active: enableMultiplayer, toggle: () => setEnableMultiplayer(v => !v) },
  ];

  return (
    <div className="om-sa-cloud-stage">
      <div className="om-sa-cloud-wizard">
        <div className="om-sa-cloud-wizard-head">
          <span className="om-sa-cloud-hero-icon">
            <RemixIcon name="cloud-line" size={22} />
          </span>
          <div className="om-sa-cloud-wizard-title">
            <h3>{t('Full-Stack Cloud for {title}', { title: gameTitle })}</h3>
            <p className="om-muted">
              {t('Provision an isolated per-game local Supabase stack (Postgres, Auth, RLS, Realtime, Edge Functions), or connect remote Supabase or a Custom Cloud anytime.')}
            </p>
          </div>
          <span className="om-sa-cloud-pill">
            <RemixIcon name="plug-line" size={12} />
            <span>{gameId}</span>
          </span>
        </div>

        <div className="om-sa-cloud-wizard-section">
          <div className="om-sa-cloud-wizard-label">
            <span>{t('1. Choose Cloud Engine')}</span>
          </div>
          <div className="om-sa-cloud-engine-grid">
            {engineOptions.map(opt => {
              const selected = provider === opt.id;
              return (
                <Button
                  key={opt.id}
                  variant="plain"
                  type="button"
                  className="om-sa-cloud-engine-card"
                  data-active={selected || undefined}
                  onClick={() => setProvider(opt.id)}
                >
                  <div className="om-sa-cloud-engine-card-head">
                    <RemixIcon name={opt.icon} size={15} />
                    <strong>{t(opt.title)}</strong>
                    {opt.recommended && (
                      <span className="om-sa-cloud-badge" data-tone="ok">{t('Recommended')}</span>
                    )}
                  </div>
                  <small>{t(opt.subtitle)}</small>
                </Button>
              );
            })}
          </div>
        </div>

        <div className="om-sa-cloud-wizard-section">
          <div className="om-sa-cloud-wizard-label">
            <span>{t('2. Modules & Capabilities')}</span>
          </div>
          <div className="om-sa-cloud-cap-row">
            {capabilityItems.map(cap => (
              <Button
                key={cap.id}
                variant="plain"
                type="button"
                className="om-sa-cloud-cap-pill"
                data-active={cap.active || undefined}
                onClick={cap.toggle}
              >
                <RemixIcon name={cap.icon} size={13} />
                <span>{t(cap.label)}</span>
                {cap.active && <RemixIcon name="check-line" size={12} />}
              </Button>
            ))}
          </div>
        </div>

        {(provider !== 'supabase-local' || enableAi || showAdvancedKeys) && (
          <div className="om-sa-cloud-wizard-section">
            <div className="om-sa-cloud-wizard-label">
              <span>{t('3. Credentials & Project Secrets')}</span>
              <small className="om-muted">{t('Stored outside repository')}</small>
            </div>
            <div className="om-sa-cloud-form">
              {provider === 'supabase' && (() => {
                const consoleUrls = buildSupabaseConsoleUrls(projectUrl);
                return (
                  <>
                    <div className="om-sa-cloud-guide-links">
                      <a className="om-sa-cloud-ext-link" href={consoleUrls.projects} target="_blank" rel="noreferrer">
                        <span>{t('Open Supabase Console')}</span>
                        <RemixIcon name="arrow-right-up-line" size={12} />
                      </a>
                      <a className="om-sa-cloud-ext-link" href={consoleUrls.newProject} target="_blank" rel="noreferrer">
                        <span>{t('Create New Project')}</span>
                        <RemixIcon name="arrow-right-up-line" size={12} />
                      </a>
                    </div>
                    <div className="om-sa-cloud-env-paste-box">
                      <textarea
                        className="om-sa-cloud-env-paste"
                        rows={2}
                        spellCheck={false}
                        aria-label={t('Quick paste Supabase .env.local snippet')}
                        value={envPaste}
                        onChange={e => {
                          const next = e.target.value;
                          setEnvPaste(next);
                          const parsed = parseSupabaseEnvSnippet(next);
                          if (parsed.projectUrl && parsed.publicKey) {
                            setProjectUrl(parsed.projectUrl);
                            setAnonKey(parsed.publicKey);
                            if (parsed.pat) setManagementToken(parsed.pat);
                            setEnvPaste('');
                          }
                        }}
                        placeholder={'NEXT_PUBLIC_SUPABASE_URL=https://xxxxx.supabase.co\nNEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...'}
                      />
                      <Button
                        variant="plain"
                        type="button"
                        className="om-sa-cloud-btn"
                        disabled={!envPaste.trim()}
                        onClick={() => {
                          const parsed = parseSupabaseEnvSnippet(envPaste);
                          if (parsed.projectUrl) setProjectUrl(parsed.projectUrl);
                          if (parsed.publicKey) setAnonKey(parsed.publicKey);
                          if (parsed.pat) setManagementToken(parsed.pat);
                          if (parsed.projectUrl || parsed.publicKey || parsed.pat) setEnvPaste('');
                        }}
                      >
                        <RemixIcon name="sparkling-line" size={12} />
                        <span>{t('Auto-fill')}</span>
                      </Button>
                    </div>
                    <div className="om-sa-cloud-field">
                      <div className="om-sa-cloud-field-head">
                        <label htmlFor={`wiz-supabase-url-${gameId}`}>{t('Supabase Project URL')}</label>
                        <a className="om-sa-cloud-ext-link" href={consoleUrls.connectDrawer} target="_blank" rel="noreferrer">
                          <span>{t('Connect / Data API')}</span>
                          <RemixIcon name="arrow-right-up-line" size={12} />
                        </a>
                      </div>
                      <input
                        id={`wiz-supabase-url-${gameId}`}
                        type="url"
                        value={projectUrl}
                        onChange={e => setProjectUrl(e.target.value)}
                        placeholder="https://xxxxx.supabase.co"
                      />
                    </div>
                    <div className="om-sa-cloud-field">
                      <div className="om-sa-cloud-field-head">
                        <label htmlFor={`wiz-supabase-key-${gameId}`}>{t('Supabase Publishable / Anon Key')}</label>
                        <a className="om-sa-cloud-ext-link" href={consoleUrls.apiKeys} target="_blank" rel="noreferrer">
                          <span>{t('Open API Keys')}</span>
                          <RemixIcon name="arrow-right-up-line" size={12} />
                        </a>
                      </div>
                      <input
                        id={`wiz-supabase-key-${gameId}`}
                        type="password"
                        value={anonKey}
                        onChange={e => setAnonKey(e.target.value)}
                        placeholder="sb_publishable_... or eyJ..."
                      />
                    </div>
                    <div className="om-sa-cloud-field">
                      <div className="om-sa-cloud-field-head">
                        <label htmlFor={`wiz-supabase-pat-${gameId}`}>{t('Supabase Personal Access Token (optional)')}</label>
                        <a className="om-sa-cloud-ext-link" href={consoleUrls.accessTokens} target="_blank" rel="noreferrer">
                          <span>{t('Generate Token')}</span>
                          <RemixIcon name="arrow-right-up-line" size={12} />
                        </a>
                      </div>
                      <input
                        id={`wiz-supabase-pat-${gameId}`}
                        type="password"
                        value={managementToken}
                        onChange={e => setManagementToken(e.target.value)}
                        placeholder="sbp_..."
                      />
                    </div>
                  </>
                );
              })()}
              {provider === 'custom' && (
                <>
                  <label className="om-sa-cloud-field">
                    <span>{t('Custom Cloud API URL')}</span>
                    <input
                      type="url"
                      value={customApiUrl}
                      onChange={e => setCustomApiUrl(e.target.value)}
                      placeholder="https://api.example.com"
                    />
                  </label>
                  <label className="om-sa-cloud-field">
                    <span>{t('API Key / Bearer Token (optional)')}</span>
                    <input
                      type="password"
                      value={customApiKey}
                      onChange={e => setCustomApiKey(e.target.value)}
                      placeholder="token..."
                    />
                  </label>
                </>
              )}
              {enableAi && (
                <>
                  <div className="om-sa-cloud-field">
                    <span>{t('AI Provider')}</span>
                    <Select
                      label={t('AI Provider')}
                      value={aiProvider}
                      onCommit={v => setAiProvider(v as Exclude<GameAiProvider, 'none'>)}
                      options={[
                        { value: 'openmotion-managed', label: t('OpenMotion Managed') },
                        { value: 'edge-proxy', label: t('Edge Function Proxy (BYOK)') },
                        { value: 'custom', label: t('Custom AI Gateway') },
                      ]}
                    />
                  </div>
                  {aiProvider === 'custom' && (
                    <label className="om-sa-cloud-field">
                      <span>{t('AI Gateway URL')}</span>
                      <input
                        type="url"
                        value={aiGatewayUrl}
                        onChange={e => setAiGatewayUrl(e.target.value)}
                        placeholder="https://api.openai.com"
                      />
                    </label>
                  )}
                </>
              )}
              <div className="om-sa-cloud-secret-draft-row">
                <input
                  value={secretNameInput}
                  onChange={e => setSecretNameInput(e.target.value)}
                  placeholder="OPENAI_API_KEY"
                  aria-label={t('Secret name')}
                />
                <input
                  type="password"
                  value={secretValueInput}
                  onChange={e => setSecretValueInput(e.target.value)}
                  placeholder={t('Secret value')}
                  aria-label={t('Secret value')}
                />
                <Button
                  variant="plain"
                  type="button"
                  className="om-sa-cloud-btn"
                  disabled={!secretNameInput.trim() || !secretValueInput.trim()}
                  onClick={handleAddSecretDraft}
                >
                  <RemixIcon name="add-line" size={14} />
                  <span>{t('Add secret')}</span>
                </Button>
              </div>
              {secrets.length > 0 && (
                <div className="om-sa-cloud-secret-chips">
                  {secrets.map(s => (
                    <span key={s.id} className="om-sa-cloud-pill">
                      <RemixIcon name="lock-line" size={12} />
                      <span>{s.name}</span>
                      <IconButton
                        variant="plain"
                        aria-label={t('Remove secret')}
                        onClick={() => setSecrets(prev => prev.filter(item => item.id !== s.id))}
                        icon={<RemixIcon name="close-line" size={12} />}
                      />
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        <div className="om-sa-cloud-wizard-footer">
          <div className="om-sa-cloud-wizard-actions">
            <Button
              variant="plain"
              type="button"
              className="om-sa-cloud-btn om-sa-cloud-btn-primary"
              disabled={busy}
              onClick={() => void handleSubmit()}
            >
              <RemixIcon name="cloud-line" size={14} />
              <span>{isDefaultLocal ? t('Enable Local Supabase') : t('Enable & Initialize Cloud')}</span>
            </Button>
            {onSendAgentPrompt && (
              <Button
                variant="plain"
                type="button"
                className="om-sa-cloud-btn"
                disabled={busy}
                onClick={() => onSendAgentPrompt(
                  `Enable isolated Supabase cloud capabilities via Cloud CLI/MCP (sdk/game-bridge.js guest-first auth, cloud saves, verified leaderboard, and backend/supabase migrations) for this game (${gameTitle}), and guide me one step at a time if external Supabase credentials are needed.`,
                )}
              >
                <RemixIcon name="sparkling-line" size={14} />
                <span>{t('Ask Agent to wire SDK')}</span>
              </Button>
            )}
          </div>
          {provider === 'supabase-local' && !showAdvancedKeys && !enableAi && (
            <Button
              variant="plain"
              type="button"
              className="om-sa-cloud-link-btn"
              onClick={() => setShowAdvancedKeys(true)}
            >
              <RemixIcon name="lock-line" size={13} />
              <span>{t('Configure initial secrets')}</span>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
