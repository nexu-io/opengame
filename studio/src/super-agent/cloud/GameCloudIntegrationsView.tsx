import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useCallback, useEffect, useState } from 'react';
import type {
  GameCloudApiKeyMeta,
  GameCloudApiKeyScope,
  GameCloudSecretMeta,
} from '../../../../shared/game-contract';
import { CodeViewer } from '../../design/CodeViewer';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import { gameBackendApi, type GameBackendStatusResponse } from '../../motion/game/gameCatalog';
import { formatShortTime } from './cloudTypes';

const ALL_KEY_SCOPES: readonly GameCloudApiKeyScope[] = [
  'db',
  'users',
  'storage',
  'functions',
  'ai',
  'secrets',
  'os',
  'usage',
  'mcp',
];

export interface GameCloudIntegrationsViewProps {
  mode: 'agent-integrations' | 'secrets';
  gameId: string;
  status: GameBackendStatusResponse | null;
  onNotify?: (message: string, tone?: 'info' | 'error') => void;
  onCopy: (text: string) => void;
}

export function GameCloudIntegrationsView({
  mode,
  gameId,
  status,
  onNotify,
  onCopy,
}: GameCloudIntegrationsViewProps) {
  const { t } = useI18n();
  const [secrets, setSecrets] = useState<GameCloudSecretMeta[]>([]);
  const [apiKeys, setApiKeys] = useState<GameCloudApiKeyMeta[]>([]);
  const [mcpTools, setMcpTools] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const [secretName, setSecretName] = useState('');
  const [secretValue, setSecretValue] = useState('');
  const [revealSecretInput, setRevealSecretInput] = useState(false);

  const [newKeyLabel, setNewKeyLabel] = useState('');
  const [selectedScopes, setSelectedScopes] = useState<GameCloudApiKeyScope[]>([...ALL_KEY_SCOPES]);
  const [newlyCreatedKey, setNewlyCreatedKey] = useState<string | null>(null);
  const [mcpConfigTab, setMcpConfigTab] = useState<'http' | 'stdio'>('http');
  const [mcpTestOutput, setMcpTestOutput] = useState<string | null>(null);

  const origin = typeof window !== 'undefined' && window.location.origin !== 'null'
    ? window.location.origin
    : 'http://127.0.0.1:55234';
  const mcpHttpUrl = `${origin}${status?.binding?.mcpHttpPath ?? `/motion-api/games/${encodeURIComponent(gameId)}/backend/mcp`}`;
  const cliCommand = status?.binding?.cliCommand ?? `npm run cloud -- status --game ${gameId}`;

  const loadVaultData = useCallback(async () => {
    try {
      const [secRes, keysRes, mcpRes] = await Promise.allSettled([
        gameBackendApi.secrets(gameId),
        gameBackendApi.apiKeys(gameId),
        gameBackendApi.mcpInfo(gameId),
      ]);
      if (secRes.status === 'fulfilled') setSecrets(secRes.value.secrets ?? []);
      if (keysRes.status === 'fulfilled') setApiKeys(keysRes.value.keys ?? []);
      if (mcpRes.status === 'fulfilled') setMcpTools(mcpRes.value.tools ?? []);
    } catch {
      // Ignore partial availability in isolated tests.
    }
  }, [gameId]);

  useEffect(() => {
    void loadVaultData();
  }, [loadVaultData]);

  const handleSaveSecret = async () => {
    const cleanName = secretName.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
    const cleanVal = secretValue.trim();
    if (!cleanName || !cleanVal) return;
    setBusy(true);
    try {
      await gameBackendApi.setSecret(gameId, cleanName, cleanVal);
      setSecretName('');
      setSecretValue('');
      await loadVaultData();
      onNotify?.(t('Saved secret "{name}"', { name: cleanName }), 'info');
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('Failed to save secret'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSecret = async (name: string) => {
    setBusy(true);
    try {
      await gameBackendApi.deleteSecret(gameId, name);
      await loadVaultData();
      onNotify?.(t('Deleted secret "{name}"', { name }), 'info');
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('Failed to delete secret'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateApiKey = async () => {
    setBusy(true);
    try {
      const created = await gameBackendApi.createApiKey(
        gameId,
        newKeyLabel.trim() || 'External Service Key',
        selectedScopes,
      );
      setNewlyCreatedKey(created.rawKey);
      setNewKeyLabel('');
      await loadVaultData();
      onNotify?.(t('Project API key created'), 'info');
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('Could not create API key'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeKey = async (keyId: string) => {
    setBusy(true);
    try {
      await gameBackendApi.revokeApiKey(gameId, keyId);
      await loadVaultData();
      onNotify?.(t('API key revoked'), 'info');
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('Could not revoke API key'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleTestMcp = async () => {
    setBusy(true);
    try {
      const res = await gameBackendApi.mcpCall(gameId, {
        jsonrpc: '2.0',
        id: 'studio-test',
        method: 'tools/call',
        params: { name: 'cloud_status', arguments: {} },
      });
      setMcpTestOutput(JSON.stringify(res, null, 2));
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('MCP call failed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  if (mode === 'secrets') {
    return (
      <div className="om-sa-cloud-section">
        <div className="om-sa-cloud-page-head">
          <div>
            <h2>{t('Secrets')}</h2>
            <p className="om-muted">
              {t('Server-side environment secrets stored in an owner-only vault (0600) outside the game project. Never exposed in client bundles or publish exports.')}
            </p>
          </div>
        </div>

        <div className="om-sa-cloud-card">
          <div className="om-sa-cloud-card-head">
            <div className="om-sa-cloud-card-title-stack">
              <strong>{t('Add or Update Secret')}</strong>
              <small className="om-muted">{t('Names use uppercase letters, numbers, and underscores (e.g. OPENAI_API_KEY)')}</small>
            </div>
          </div>
          <div className="om-sa-cloud-card-body">
            <div className="om-sa-cloud-secret-draft-row">
              <input
                value={secretName}
                onChange={e => setSecretName(e.target.value)}
                placeholder="STRIPE_SECRET_KEY"
                aria-label={t('Secret name')}
              />
              <div className="om-sa-cloud-password-wrap">
                <input
                  data-panel-search-input
                  type={revealSecretInput ? 'text' : 'password'}
                  value={secretValue}
                  onChange={e => setSecretValue(e.target.value)}
                  placeholder={t('Secret value')}
                  aria-label={t('Secret value')}
                />
                <IconButton
                  variant="plain"
                  className="om-sa-cloud-password-toggle"
                  aria-label={revealSecretInput ? t('Hide secret') : t('Show secret')}
                  onClick={() => setRevealSecretInput(v => !v)}
                  icon={<RemixIcon name={revealSecretInput ? 'eye-off-line' : 'eye-line'} size={14} />}
                />
              </div>
              <Button
                variant="plain"
                type="button"
                className="om-sa-cloud-btn om-sa-cloud-btn-primary"
                disabled={busy || !secretName.trim() || !secretValue.trim()}
                onClick={() => void handleSaveSecret()}
              >
                <RemixIcon name="save-line" size={14} />
                <span>{t('Save secret')}</span>
              </Button>
            </div>
          </div>
        </div>

        <div className="om-sa-cloud-card">
          <div className="om-sa-cloud-card-head">
            <strong>{t('Configured Secrets')}</strong>
            <small className="om-muted">{t('{count} secrets', { count: secrets.length })}</small>
          </div>
          {secrets.length === 0 ? (
            <div className="om-sa-cloud-empty">
              <RemixIcon name="lock-line" size={22} />
              <strong>{t('No secrets configured yet')}</strong>
              <p className="om-muted">{t('Add third-party API keys or platform secrets above to bind them to this project.')}</p>
            </div>
          ) : (
            <div className="om-sa-cloud-flat-list">
              {secrets.map(secret => (
                <div key={secret.name} className="om-sa-cloud-flat-row">
                  <div className="om-sa-cloud-row-copy">
                    <div className="om-sa-cloud-fn-title">
                      <RemixIcon name="lock-line" size={14} />
                      <code>{secret.name}</code>
                      <code className="om-sa-cloud-col-type">{secret.maskedValue}</code>
                    </div>
                    <small>{t('Updated {time}', { time: formatShortTime(secret.updatedAt) })}</small>
                  </div>
                  <IconButton
                    variant="plain"
                    aria-label={t('Delete secret')}
                    disabled={busy}
                    onClick={() => void handleDeleteSecret(secret.name)}
                    icon={<RemixIcon name="delete-bin-line" size={14} />}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  const httpConfigSnippet = JSON.stringify({
    mcpServers: {
      [`openmotion-cloud-${gameId}`]: {
        type: 'http',
        url: mcpHttpUrl,
        headers: {
          Authorization: `Bearer ${newlyCreatedKey || '<YOUR_PROJECT_API_KEY>'}`,
        },
      },
    },
  }, null, 2);

  const stdioConfigSnippet = JSON.stringify({
    mcpServers: {
      [`openmotion-cloud-${gameId}`]: {
        command: 'npm',
        args: ['run', 'cloud:mcp', '--', '--game', gameId],
      },
    },
  }, null, 2);

  return (
    <div className="om-sa-cloud-section">
      <div className="om-sa-cloud-page-head">
        <div>
          <h2>{t('Agent integrations')}</h2>
          <p className="om-muted">
            {t('Invoke Database, Storage, AI, Edge Functions, Secrets, and OS tools via CLI or MCP bound to this project.')}
          </p>
        </div>
      </div>

      <div className="om-sa-cloud-card">
        <div className="om-sa-cloud-card-head">
          <div className="om-sa-cloud-card-title-stack">
            <strong>{t('Project Binding')}</strong>
            <small className="om-muted">{t('Bind external agents and commercial services to this project')}</small>
          </div>
        </div>
        <div className="om-sa-cloud-flat-list">
          <div className="om-sa-cloud-flat-row">
            <div className="om-sa-cloud-row-copy">
              <strong>{t('Project ID')}</strong>
              <small><code>{status?.projectRef || gameId}</code></small>
            </div>
            <Button variant="plain" type="button" className="om-sa-cloud-btn" onClick={() => onCopy(gameId)}>
              <RemixIcon name="file-copy-line" size={13} />
              <span>{t('Copy ID')}</span>
            </Button>
          </div>
          <div className="om-sa-cloud-flat-row">
            <div className="om-sa-cloud-row-copy">
              <strong>{t('MCP HTTP Endpoint')}</strong>
              <small><code>{mcpHttpUrl}</code></small>
            </div>
            <Button variant="plain" type="button" className="om-sa-cloud-btn" onClick={() => onCopy(mcpHttpUrl)}>
              <RemixIcon name="file-copy-line" size={13} />
              <span>{t('Copy URL')}</span>
            </Button>
          </div>
          <div className="om-sa-cloud-flat-row">
            <div className="om-sa-cloud-row-copy">
              <strong>{t('CLI Command')}</strong>
              <small><code>{cliCommand}</code></small>
            </div>
            <Button variant="plain" type="button" className="om-sa-cloud-btn" onClick={() => onCopy(cliCommand)}>
              <RemixIcon name="file-copy-line" size={13} />
              <span>{t('Copy CLI')}</span>
            </Button>
          </div>
        </div>
      </div>

      <div className="om-sa-cloud-card">
        <div className="om-sa-cloud-card-head">
          <div className="om-sa-cloud-card-title-stack">
            <strong>{t('Project API Keys')}</strong>
            <small className="om-muted">{t('Scoped Bearer keys for external MCP clients, CI pipelines, and commercial integrations')}</small>
          </div>
        </div>
        <div className="om-sa-cloud-card-body">
          <div className="om-sa-cloud-inline-form">
            <input
              value={newKeyLabel}
              onChange={e => setNewKeyLabel(e.target.value)}
              placeholder={t('Key label (e.g. Production Client)')}
              aria-label={t('API key label')}
            />
            <Button
              variant="plain"
              type="button"
              className="om-sa-cloud-btn om-sa-cloud-btn-primary"
              disabled={busy}
              onClick={() => void handleCreateApiKey()}
            >
              <RemixIcon name="add-line" size={14} />
              <span>{t('Create API Key')}</span>
            </Button>
          </div>

          <div className="om-sa-cloud-scope-group">
            <span className="om-sa-cloud-scope-label">{t('Scopes')}</span>
            <div className="om-sa-cloud-cap-row">
              {ALL_KEY_SCOPES.map(scope => {
                const active = selectedScopes.includes(scope);
                return (
                  <Button
                    key={scope}
                    variant="plain"
                    type="button"
                    className="om-sa-cloud-cap-pill"
                    data-active={active || undefined}
                    onClick={() => setSelectedScopes(prev =>
                      prev.includes(scope) ? prev.filter(s => s !== scope) : [...prev, scope],
                    )}
                  >
                    <span>{scope}</span>
                  </Button>
                );
              })}
            </div>
          </div>

          {newlyCreatedKey && (
            <div className="om-sa-cloud-key-banner">
              <div className="om-sa-cloud-row-copy">
                <strong>{t('Copy your new project API key now (shown once):')}</strong>
                <code>{newlyCreatedKey}</code>
              </div>
              <Button variant="plain" type="button" className="om-sa-cloud-btn" onClick={() => onCopy(newlyCreatedKey)}>
                <RemixIcon name="file-copy-line" size={13} />
                <span>{t('Copy Key')}</span>
              </Button>
            </div>
          )}
        </div>

        {apiKeys.length > 0 && (
          <div className="om-sa-cloud-flat-list om-sa-cloud-list-divider">
            {apiKeys.map(key => (
              <div key={key.id} className="om-sa-cloud-flat-row">
                <div className="om-sa-cloud-row-copy">
                  <div className="om-sa-cloud-fn-title">
                    <strong>{key.label}</strong>
                    <code>{key.prefix}••••</code>
                    <span className="om-sa-cloud-badge" data-tone={key.revokedAt ? 'fail' : 'ok'}>
                      {key.revokedAt ? t('Revoked') : t('Active')}
                    </span>
                  </div>
                  <small>
                    {key.scopes.join(', ')} · {key.lastUsedAt ? t('Last used {time}', { time: formatShortTime(key.lastUsedAt) }) : t('Never used')}
                  </small>
                </div>
                {!key.revokedAt && (
                  <Button
                    variant="plain"
                    type="button"
                    className="om-sa-cloud-btn"
                    disabled={busy}
                    onClick={() => void handleRevokeKey(key.id)}
                  >
                    <span>{t('Revoke')}</span>
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="om-sa-cloud-card">
        <div className="om-sa-cloud-card-head">
          <div className="om-sa-cloud-card-title-stack">
            <strong>{t('MCP Client Configuration')}</strong>
            <small className="om-muted">{t('{count} Cloud MCP tools ready', { count: mcpTools.length || 12 })}</small>
          </div>
          <div className="om-sa-cloud-actions-nowrap">
            <Button
              variant="plain"
              type="button"
              className="om-sa-cloud-btn"
              onClick={() => onCopy(mcpConfigTab === 'http' ? httpConfigSnippet : stdioConfigSnippet)}
            >
              <RemixIcon name="file-copy-line" size={13} />
              <span>{t('Copy')}</span>
            </Button>
            <Button
              variant="plain"
              type="button"
              className="om-sa-cloud-btn om-sa-cloud-btn-primary"
              disabled={busy}
              onClick={() => void handleTestMcp()}
            >
              <RemixIcon name="play-fill" size={13} />
              <span>{t('Test MCP')}</span>
            </Button>
          </div>
        </div>
        <div className="om-sa-cloud-card-body">
          <div className="om-sa-cloud-code-bar">
            <div className="om-sa-cloud-seg" role="group" aria-label={t('MCP transport')}>
              <Button
                variant="plain"
                type="button"
                className="om-sa-cloud-seg-btn"
                data-active={mcpConfigTab === 'http' || undefined}
                onClick={() => setMcpConfigTab('http')}
              >
                <span>HTTP</span>
              </Button>
              <Button
                variant="plain"
                type="button"
                className="om-sa-cloud-seg-btn"
                data-active={mcpConfigTab === 'stdio' || undefined}
                onClick={() => setMcpConfigTab('stdio')}
              >
                <span>Stdio</span>
              </Button>
            </div>
            <span className="om-sa-cloud-badge">JSON</span>
          </div>

          <div className="om-sa-cloud-code-frame">
            <CodeViewer
              content={mcpConfigTab === 'http' ? httpConfigSnippet : stdioConfigSnippet}
              language="json"
              compact
              maxHeight={240}
            />
          </div>

          {mcpTestOutput && (
            <div className="om-sa-cloud-code-frame">
              <CodeViewer
                content={mcpTestOutput}
                language="json"
                compact
                maxHeight={180}
              />
            </div>
          )}

          {mcpTools.length > 0 && (
            <details className="om-sa-cloud-tools-disclosure">
              <summary>{t('Available MCP tools ({count})', { count: mcpTools.length })}</summary>
              <div className="om-sa-cloud-cap-row">
                {mcpTools.map(tool => (
                  <span key={tool} className="om-sa-cloud-tool-tag">
                    <code>{tool}</code>
                  </span>
                ))}
              </div>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}
