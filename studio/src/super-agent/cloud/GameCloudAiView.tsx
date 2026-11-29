import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useCallback, useEffect, useState } from 'react';
import type {
  GameAiProvider,
  GameBackendConfigPatch,
  GameCloudUsageRange,
  GameCloudUsageSummary,
} from '../../../../shared/game-contract';
import { Popover, Select } from '../../components/ui';
import { CodeViewer } from '../../design/CodeViewer';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import { gameBackendApi, type GameBackendStatusResponse } from '../../motion/game/gameCatalog';
import { aiProviderLabel, formatShortTime } from './cloudTypes';

export interface GameCloudAiViewProps {
  gameId: string;
  status: GameBackendStatusResponse | null;
  busy: boolean;
  onNotify?: (message: string, tone?: 'info' | 'error') => void;
  onSendAgentPrompt?: (prompt: string) => void;
  onUpdateConfig: (patch: GameBackendConfigPatch) => Promise<void>;
  onOpenIntegrations?: () => void;
}

export function GameCloudAiView({
  gameId,
  status,
  busy,
  onNotify,
  onSendAgentPrompt,
  onUpdateConfig,
  onOpenIntegrations,
}: GameCloudAiViewProps) {
  const { t } = useI18n();
  const [range, setRange] = useState<GameCloudUsageRange>('24h');
  const [usage, setUsage] = useState<GameCloudUsageSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [modelsOpen, setModelsOpen] = useState(false);

  const [aiEnabledDraft, setAiEnabledDraft] = useState(Boolean(status?.ai?.enabled));
  const [aiProviderDraft, setAiProviderDraft] = useState<GameAiProvider>(
    status?.ai?.provider && status.ai.provider !== 'none' ? status.ai.provider : 'openmotion-managed',
  );
  const [gatewayUrlDraft, setGatewayUrlDraft] = useState(status?.ai?.gatewayUrl ?? '');
  const [modelsDraft, setModelsDraft] = useState((status?.ai?.allowedModels ?? ['gemini-2.5-flash']).join(', '));
  const [creditLimitDraft, setCreditLimitDraft] = useState(String(status?.ai?.quota?.monthlyCreditCap ?? 1000));
  const [editingLimit, setEditingLimit] = useState(false);

  const [testPrompt, setTestPrompt] = useState('');
  const [invoking, setInvoking] = useState(false);
  const [lastOutput, setLastOutput] = useState<string | null>(null);

  useEffect(() => {
    setAiEnabledDraft(Boolean(status?.ai?.enabled));
    setAiProviderDraft(status?.ai?.provider && status.ai.provider !== 'none' ? status.ai.provider : 'openmotion-managed');
    setGatewayUrlDraft(status?.ai?.gatewayUrl ?? '');
    setModelsDraft((status?.ai?.allowedModels ?? ['gemini-2.5-flash']).join(', '));
    setCreditLimitDraft(String(status?.ai?.quota?.monthlyCreditCap ?? 1000));
  }, [status?.ai]);

  const loadUsage = useCallback(async (selectedRange = range) => {
    setLoading(true);
    try {
      const res = await gameBackendApi.usage(gameId, selectedRange);
      setUsage(res);
    } catch {
      setUsage(null);
    } finally {
      setLoading(false);
    }
  }, [gameId, range]);

  useEffect(() => {
    void loadUsage(range);
  }, [loadUsage, range]);

  const handleSaveModels = async () => {
    const allowedModels = modelsDraft.split(',').map(s => s.trim()).filter(Boolean);
    const limit = Math.max(0, Number(creditLimitDraft) || 0);
    await onUpdateConfig({
      ai: {
        enabled: aiEnabledDraft,
        provider: aiEnabledDraft ? (aiProviderDraft === 'none' ? 'openmotion-managed' : aiProviderDraft) : 'none',
        ...(aiProviderDraft === 'custom' && gatewayUrlDraft.trim() ? { gatewayUrl: gatewayUrlDraft.trim() } : {}),
        ...(allowedModels.length ? { allowedModels } : {}),
      },
      aiCreditLimit: limit,
    });
    setModelsOpen(false);
    await loadUsage(range);
  };

  const handleSaveCreditLimit = async () => {
    const limit = Math.max(0, Number(creditLimitDraft) || 0);
    await onUpdateConfig({ aiCreditLimit: limit });
    setEditingLimit(false);
    await loadUsage(range);
  };

  const handleInvokeAi = async () => {
    const prompt = testPrompt.trim();
    if (!prompt) return;
    setInvoking(true);
    try {
      const res = await gameBackendApi.invokeAi(gameId, {
        prompt,
        runName: 'studio-playground',
      });
      setLastOutput(res.output);
      setTestPrompt('');
      await loadUsage(range);
      onNotify?.(t('AI call completed ({credits} credits)', { credits: res.credits }), 'info');
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('AI invocation failed'), 'error');
    } finally {
      setInvoking(false);
    }
  };

  return (
    <div className="om-sa-cloud-section">
      <div className="om-sa-cloud-page-head">
        <div>
          <h2>{t('AI')}</h2>
          <p className="om-muted">{t("Monitor your app's AI activity: what's running, its performance and cost.")}</p>
        </div>
        <div className="om-sa-cloud-toolbar-right">
          <IconButton
            variant="ghost"
            className="motion-icon-button"
            aria-label={t('Refresh')}
            disabled={loading || busy}
            onClick={() => void loadUsage(range)}
            icon={<RemixIcon name="refresh-line" size={15} />}
          />
          {onOpenIntegrations && (
            <Button variant="plain" type="button" className="om-sa-cloud-btn" onClick={onOpenIntegrations}>
              <RemixIcon name="plug-line" size={14} />
              <span>{t('Agent integrations')}</span>
            </Button>
          )}
          <Popover
            open={modelsOpen}
            onOpenChange={setModelsOpen}
            side="bottom"
            align="end"
            initialFocus={false}
            aria-label={t('All AI models')}
            tooltip={t('All AI models')}
            className="om-sa-cloud-popover"
            trigger={
              <Button variant="plain" type="button" className="om-sa-cloud-btn">
                <RemixIcon name="sparkling-line" size={14} />
                <span>{t('All AI models')}</span>
              </Button>
            }
          >
            <div className="om-sa-cloud-popover-body">
              <div className="om-sa-cloud-form">
                <div className="om-sa-cloud-field">
                  <span>{t('AI Gateway Status')}</span>
                  <Button
                    variant="plain"
                    type="button"
                    className="om-sa-cloud-cap-pill"
                    data-active={aiEnabledDraft || undefined}
                    onClick={() => setAiEnabledDraft(v => !v)}
                  >
                    <span>{aiEnabledDraft ? t('Enabled') : t('Disabled')}</span>
                  </Button>
                </div>
                <div className="om-sa-cloud-field">
                  <span>{t('AI Provider')}</span>
                  <Select
                    label={t('AI Provider')}
                    value={aiProviderDraft}
                    onCommit={v => setAiProviderDraft(v as GameAiProvider)}
                    options={[
                      { value: 'openmotion-managed', label: t('OpenMotion Managed') },
                      { value: 'edge-proxy', label: t('Edge Function Proxy (BYOK)') },
                      { value: 'custom', label: t('Custom AI Gateway') },
                    ]}
                  />
                </div>
                {aiProviderDraft === 'custom' && (
                  <label className="om-sa-cloud-field">
                    <span>{t('AI Gateway URL')}</span>
                    <input
                      type="url"
                      value={gatewayUrlDraft}
                      onChange={e => setGatewayUrlDraft(e.target.value)}
                      placeholder="https://api.openai.com"
                    />
                  </label>
                )}
                <label className="om-sa-cloud-field">
                  <span>{t('Allowed models')}</span>
                  <input
                    value={modelsDraft}
                    onChange={e => setModelsDraft(e.target.value)}
                    placeholder="gemini-2.5-flash, gpt-4o-mini"
                  />
                </label>
                <div className="om-sa-cloud-popover-actions">
                  <Button
                    variant="plain"
                    type="button"
                    className="om-sa-cloud-btn om-sa-cloud-btn-primary"
                    disabled={busy}
                    onClick={() => void handleSaveModels()}
                  >
                    <span>{t('Save AI Config')}</span>
                  </Button>
                </div>
              </div>
            </div>
          </Popover>
        </div>
      </div>

      <div className="om-sa-cloud-ai-controls">
        <Select
          label={t('Time range')}
          value={range}
          onCommit={v => setRange(v as GameCloudUsageRange)}
          options={[
            { value: '24h', label: t('Last 24 hours') },
            { value: '7d', label: t('Last 7 days') },
            { value: '30d', label: t('Last 30 days') },
          ]}
        />
        <span className="om-sa-cloud-pill">
          <RemixIcon name="robot-line" size={13} />
          <span>{status?.ai?.enabled ? t(aiProviderLabel(status.ai.provider)) : t('AI Disabled')}</span>
        </span>
        <IconButton
          variant="ghost"
          className="motion-icon-button"
          aria-label={t('Refresh')}
          disabled={loading}
          onClick={() => void loadUsage(range)}
          icon={<RemixIcon name="refresh-line" size={14} />}
        />
      </div>

      <div className="om-sa-cloud-kpi-grid">
        <div className="om-sa-cloud-metric-card">
          <span className="om-sa-cloud-kpi-label">{t('Credits used')}</span>
          <strong className="om-sa-cloud-kpi-value">{usage ? usage.aiCreditsUsed : 0}</strong>
        </div>
        <div className="om-sa-cloud-metric-card">
          <span className="om-sa-cloud-kpi-label">{t('AI requests')}</span>
          <strong className="om-sa-cloud-kpi-value">{usage ? usage.aiRequests : 0}</strong>
        </div>
        <div className="om-sa-cloud-metric-card">
          <span className="om-sa-cloud-kpi-label">{t('Success rate')}</span>
          <strong className="om-sa-cloud-kpi-value">
            {usage?.aiSuccessRate != null ? `${usage.aiSuccessRate}%` : '—'}
          </strong>
        </div>
        <div className="om-sa-cloud-metric-card">
          <span className="om-sa-cloud-kpi-label">{t('Avg. time')}</span>
          <strong className="om-sa-cloud-kpi-value">
            {usage?.aiAvgLatencyMs != null ? `${usage.aiAvgLatencyMs}ms` : '—'}
          </strong>
        </div>
      </div>

      <div className="om-sa-cloud-card">
        <div className="om-sa-cloud-card-head">
          <div className="om-sa-cloud-card-title-stack">
            <strong>{t('Test AI Gateway')}</strong>
            <small className="om-muted">{t('Invoke a metered prompt using this project AI gateway binding')}</small>
          </div>
          {!status?.ai?.enabled && (
            <Button
              variant="plain"
              type="button"
              className="om-sa-cloud-btn"
              disabled={busy}
              onClick={() => void onUpdateConfig({ ai: { enabled: true, provider: 'openmotion-managed' } })}
            >
              <RemixIcon name="sparkling-line" size={14} />
              <span>{t('Enable AI Gateway')}</span>
            </Button>
          )}
        </div>
        <div className="om-sa-cloud-card-body">
          <div className="om-sa-cloud-inline-form">
            <input
              value={testPrompt}
              onChange={e => setTestPrompt(e.target.value)}
              placeholder={t('Generate a boss dialogue line or wave hint...')}
              aria-label={t('AI test prompt')}
            />
            <Button
              variant="plain"
              type="button"
              className="om-sa-cloud-btn om-sa-cloud-btn-primary"
              disabled={invoking || !testPrompt.trim()}
              onClick={() => void handleInvokeAi()}
            >
              <RemixIcon name="play-fill" size={13} />
              <span>{t('Run prompt')}</span>
            </Button>
          </div>
          {lastOutput && (
            <div className="om-sa-cloud-code-frame">
              <CodeViewer content={lastOutput} language="auto" compact maxHeight={200} />
            </div>
          )}
        </div>
      </div>

      <div className="om-sa-cloud-card">
        <div className="om-sa-cloud-card-head">
          <strong>{t('AI activity')}</strong>
          <small className="om-muted">{t('{count} runs', { count: usage?.aiActivity.length ?? 0 })}</small>
        </div>
        {!usage || usage.aiActivity.length === 0 ? (
          <div className="om-sa-cloud-empty">
            <RemixIcon name="bar-chart-box-line" size={22} />
            <strong>{t('No activity')}</strong>
            <p className="om-muted">{t('Nothing happened in this time range.')}</p>
            {onSendAgentPrompt && (
              <Button
                variant="plain"
                type="button"
                className="om-sa-cloud-btn"
                onClick={() => onSendAgentPrompt(
                  'Wire GameBridge AI features (dynamic hints, procedural quests or NPC dialogue) using this project AI Gateway.',
                )}
              >
                <RemixIcon name="sparkling-line" size={14} />
                <span>{t('Ask Agent')}</span>
              </Button>
            )}
          </div>
        ) : (
          <div className="om-sa-cloud-table-wrap">
            <table className="om-sa-cloud-table">
              <thead>
                <tr>
                  <th>{t('Run name')}</th>
                  <th>{t('Model')}</th>
                  <th>{t('Credits')}</th>
                  <th>{t('Time')}</th>
                  <th>{t('Requests')}</th>
                </tr>
              </thead>
              <tbody>
                {usage.aiActivity.map(item => (
                  <tr key={item.id}>
                    <td><strong>{item.runName}</strong></td>
                    <td><code>{item.model}</code></td>
                    <td>{item.credits}</td>
                    <td>{item.latencyMs}ms · {formatShortTime(item.createdAt)}</td>
                    <td>
                      <span className="om-sa-cloud-badge" data-tone={item.status === 'ok' ? 'ok' : 'fail'}>
                        {item.status === 'ok' ? 'OK' : t('Error')}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="om-sa-cloud-limit-row">
        {editingLimit ? (
          <div className="om-sa-cloud-inline-form">
            <input
              type="number"
              min={0}
              value={creditLimitDraft}
              onChange={e => setCreditLimitDraft(e.target.value)}
              aria-label={t('Monthly AI credit limit')}
            />
            <Button
              variant="plain"
              type="button"
              className="om-sa-cloud-btn om-sa-cloud-btn-primary"
              disabled={busy}
              onClick={() => void handleSaveCreditLimit()}
            >
              <span>{t('Save limit')}</span>
            </Button>
            <IconButton
              variant="plain"
              aria-label={t('Cancel')}
              onClick={() => setEditingLimit(false)}
              icon={<RemixIcon name="close-line" size={14} />}
            />
          </div>
        ) : (
          <Button
            variant="plain"
            type="button"
            className="om-sa-cloud-limit-trigger"
            onClick={() => setEditingLimit(true)}
          >
            <span>{t('Set a limit for your AI credits')}</span>
            <small className="om-muted">{t('Current cap: {limit}', { limit: usage?.aiCreditLimit ?? status?.ai?.quota?.monthlyCreditCap ?? 1000 })}</small>
            <RemixIcon name="arrow-right-up-line" size={14} />
          </Button>
        )}
      </div>
    </div>
  );
}
