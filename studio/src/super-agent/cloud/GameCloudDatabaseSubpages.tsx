import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { GameCloudUsageSummary } from '../../../../shared/game-contract';
import { Select } from '../../components/ui';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import {
  gameBackendApi,
  type GameBackendPoliciesResponse,
  type GameBackendSqlResult,
  type GameBackendStatusResponse,
  type GameBackendTablesResponse,
} from '../../motion/game/gameCatalog';
import { formatBytes, providerDisplayLabel } from './cloudTypes';

export type DatabaseSubPage = 'overview' | 'sql-editor' | 'policies' | 'db-settings';

function formatSqlQuery(raw: string): string {
  const keywords = [
    'select', 'from', 'where', 'order by', 'group by', 'limit', 'insert into',
    'values', 'update', 'set', 'delete from', 'create table', 'alter table',
    'create policy', 'drop policy', 'on', 'using', 'with check', 'returning',
  ];
  let formatted = raw.trim().replace(/\r\n/g, '\n');
  for (const kw of keywords) {
    const re = new RegExp(`\\b${kw.replace(/\s+/g, '\\s+')}\\b`, 'gi');
    formatted = formatted.replace(re, kw.toUpperCase());
  }
  return formatted;
}

export function GameCloudSqlEditorView({
  gameId,
  gameTitle,
  migrationSql,
  refreshing,
  onBack,
  onRefresh,
  onOpenSettings,
  onSendAgentPrompt,
  onCopy,
  onNotify,
}: {
  gameId: string;
  gameTitle: string;
  migrationSql?: string;
  refreshing: boolean;
  onBack: () => void;
  onRefresh: () => void;
  onOpenSettings: () => void;
  onSendAgentPrompt?: (prompt: string) => void;
  onCopy: (text: string) => void;
  onNotify?: (message: string, tone?: 'info' | 'error') => void;
}) {
  const { t } = useI18n();
  const [sql, setSql] = useState('SELECT id, nickname, best_score, updated_at\nFROM public.player_profiles\nORDER BY best_score DESC\nLIMIT 20;');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<GameBackendSqlResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleRun = useCallback(async () => {
    const trimmed = sql.trim();
    if (!trimmed || running) return;
    setRunning(true);
    setErrorMsg(null);
    try {
      const res = await gameBackendApi.executeSql(gameId, trimmed);
      setResult(res);
      onNotify?.(t('Query executed ({count} rows)', { count: res.rowCount }), 'info');
      onRefresh();
    } catch (err) {
      setResult(null);
      setErrorMsg(err instanceof Error ? err.message : t('SQL query failed'));
    } finally {
      setRunning(false);
    }
  }, [gameId, onNotify, onRefresh, running, sql, t]);

  return (
    <div className="om-sa-cloud-section">
      <div className="om-sa-cloud-subpage-top">
        <Button variant="plain" type="button" className="om-sa-cloud-back-btn" onClick={onBack}>
          <RemixIcon name="arrow-left-s-line" size={14} />
          <span>{t('Database')}</span>
        </Button>
      </div>

      <div className="om-sa-cloud-page-head">
        <div>
          <h2>{t('SQL editor')}</h2>
          <p className="om-muted">{t('Run SQL queries and commands against your Cloud database.')}</p>
        </div>
        <div className="om-sa-cloud-toolbar-right">
          <IconButton
            variant="ghost"
            className="motion-icon-button"
            aria-label={t('Refresh')}
            disabled={refreshing || running}
            onClick={onRefresh}
            icon={<RemixIcon name="refresh-line" size={15} />}
          />
        </div>
      </div>

      <div className="om-sa-cloud-card om-sa-cloud-sql-card">
        <textarea
          className="om-sa-cloud-sql-textarea"
          value={sql}
          onChange={e => setSql(e.target.value)}
          onKeyDown={e => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              void handleRun();
            }
          }}
          placeholder={t('-- Write SQL here — Tip: Press Cmd/Ctrl + Enter to run')}
          aria-label={t('SQL query editor')}
          spellCheck={false}
          rows={9}
        />
        <div className="om-sa-cloud-sql-actions">
          <div className="om-sa-cloud-toolbar-right">
            <Button
              variant="plain"
              type="button"
              className="om-sa-cloud-btn"
              disabled={!sql.trim() || running}
              onClick={() => setSql(prev => formatSqlQuery(prev))}
            >
              <span>{t('Format SQL')}</span>
            </Button>
            {migrationSql && (
              <Button
                variant="plain"
                type="button"
                className="om-sa-cloud-btn"
                disabled={running}
                onClick={() => setSql(migrationSql)}
              >
                <span>{t('Load schema SQL')}</span>
              </Button>
            )}
          </div>
          <div className="om-sa-cloud-toolbar-right">
            <Button
              variant="plain"
              type="button"
              className="om-sa-cloud-btn"
              disabled={!sql.trim() || running}
              onClick={() => {
                setSql('');
                setResult(null);
                setErrorMsg(null);
              }}
            >
              <span>{t('Clear')}</span>
            </Button>
            <Button
              variant="plain"
              type="button"
              className="om-sa-cloud-btn om-sa-cloud-btn-primary"
              disabled={!sql.trim() || running}
              onClick={() => void handleRun()}
            >
              <RemixIcon name="play-fill" size={13} />
              <span>{running ? t('Running…') : t('Run')}</span>
            </Button>
          </div>
        </div>
      </div>

      <div className="om-sa-cloud-card">
        <div className="om-sa-cloud-card-head">
          <div className="om-sa-cloud-card-title">
            <strong>{t('Results')}</strong>
            {result && (
              <small className="om-muted">
                {t('{count} rows', { count: result.rowCount })} · {result.durationMs} ms
              </small>
            )}
          </div>
          {result && (
            <Button
              variant="plain"
              type="button"
              className="om-sa-cloud-btn"
              onClick={() => onCopy(JSON.stringify(result.rows, null, 2))}
            >
              <RemixIcon name="file-copy-line" size={13} />
              <span>{t('Copy JSON')}</span>
            </Button>
          )}
        </div>

        {errorMsg ? (
          <div className="om-sa-cloud-sql-error">
            <div className="om-sa-cloud-row-copy">
              <strong>{t('Could not execute SQL')}</strong>
              <small>{errorMsg}</small>
            </div>
            <div className="om-sa-cloud-toolbar-right">
              <Button variant="plain" type="button" className="om-sa-cloud-btn" onClick={onOpenSettings}>
                <RemixIcon name="settings-3-line" size={13} />
                <span>{t('Open Settings')}</span>
              </Button>
              {onSendAgentPrompt && (
                <Button
                  variant="plain"
                  type="button"
                  className="om-sa-cloud-btn"
                  onClick={() => onSendAgentPrompt(`Help me run or fix this SQL for ${gameTitle}. Error: ${errorMsg}\n\n\`\`\`sql\n${sql}\n\`\`\``)}
                >
                  <RemixIcon name="sparkling-line" size={13} />
                  <span>{t('Ask Agent')}</span>
                </Button>
              )}
            </div>
          </div>
        ) : !result ? (
          <div className="om-sa-cloud-empty">
            <RemixIcon name="play-circle-line" size={22} />
            <strong>{t('No results yet')}</strong>
            <p className="om-muted">{t('Run a query to get started.')}</p>
          </div>
        ) : result.rows.length === 0 ? (
          <div className="om-sa-cloud-empty">
            <RemixIcon name="check-line" size={20} />
            <strong>{t('Query succeeded with 0 rows')}</strong>
          </div>
        ) : (
          <div className="om-sa-cloud-table-wrap">
            <table className="om-sa-cloud-table">
              <thead>
                <tr>
                  {result.columns.map(col => (
                    <th key={col}>{col}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.slice(0, 100).map((row, idx) => (
                  <tr key={idx}>
                    {result.columns.map(col => {
                      const val = row[col];
                      const display = val === null || val === undefined
                        ? 'NULL'
                        : typeof val === 'object'
                          ? JSON.stringify(val)
                          : String(val);
                      return <td key={col}><code>{display}</code></td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export function GameCloudPoliciesView({
  gameId,
  gameTitle,
  refreshing,
  onBack,
  onRefreshParent,
  onSendAgentPrompt,
}: {
  gameId: string;
  gameTitle: string;
  refreshing: boolean;
  onBack: () => void;
  onRefreshParent: () => void;
  onSendAgentPrompt?: (prompt: string) => void;
}) {
  const { t } = useI18n();
  const [data, setData] = useState<GameBackendPoliciesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [commandFilter, setCommandFilter] = useState('all');
  const [tableFilter, setTableFilter] = useState('all');

  const loadPolicies = useCallback(async () => {
    setLoading(true);
    try {
      const res = await gameBackendApi.policies(gameId);
      setData(res);
    } catch {
      setData({ source: 'migration', policies: [] });
    } finally {
      setLoading(false);
    }
  }, [gameId]);

  useEffect(() => {
    void loadPolicies();
  }, [loadPolicies]);

  const tableOptions = useMemo(() => {
    const names = [...new Set((data?.policies ?? []).map(p => p.table))].sort();
    return [
      { value: 'all', label: t('All tables') },
      ...names.map(name => ({ value: name, label: name })),
    ];
  }, [data?.policies, t]);

  const filtered = useMemo(() => {
    return (data?.policies ?? []).filter(p => {
      if (commandFilter !== 'all' && p.command.toUpperCase() !== commandFilter) return false;
      if (tableFilter !== 'all' && p.table !== tableFilter) return false;
      return true;
    });
  }, [commandFilter, data?.policies, tableFilter]);

  return (
    <div className="om-sa-cloud-section">
      <div className="om-sa-cloud-subpage-top">
        <Button variant="plain" type="button" className="om-sa-cloud-back-btn" onClick={onBack}>
          <RemixIcon name="arrow-left-s-line" size={14} />
          <span>{t('Database')}</span>
        </Button>
      </div>

      <div className="om-sa-cloud-page-head">
        <div>
          <h2>{t('RLS policies')}</h2>
          <p className="om-muted">
            {t('Row level security (RLS) controls which data users can access across your database, storage, and realtime.')}
          </p>
        </div>
        <div className="om-sa-cloud-toolbar-right">
          {data && (
            <span className="om-sa-cloud-badge" data-tone={data.source === 'live' ? 'ok' : 'neutral'}>
              {data.source === 'live' ? t('Live Postgres') : t('Migration Schema')}
            </span>
          )}
          <IconButton
            variant="ghost"
            className="motion-icon-button"
            aria-label={t('Refresh')}
            disabled={loading || refreshing}
            onClick={() => {
              void loadPolicies();
              onRefreshParent();
            }}
            icon={<RemixIcon name="refresh-line" size={15} />}
          />
        </div>
      </div>

      <div className="om-sa-cloud-policy-filters">
        <Select
          label={t('Filter policies')}
          value={commandFilter}
          onCommit={setCommandFilter}
          options={[
            { value: 'all', label: t('All policies') },
            { value: 'ALL', label: 'ALL' },
            { value: 'SELECT', label: 'SELECT' },
            { value: 'INSERT', label: 'INSERT' },
            { value: 'UPDATE', label: 'UPDATE' },
            { value: 'DELETE', label: 'DELETE' },
          ]}
        />
        <Select
          label={t('Filter tables')}
          value={tableFilter}
          onCommit={setTableFilter}
          options={tableOptions}
        />
      </div>

      {data?.notice && (
        <div className="om-sa-cloud-rls-banner">
          <RemixIcon name="information-line" size={14} />
          <p>{data.notice}</p>
        </div>
      )}

      <div className="om-sa-cloud-card">
        {loading ? (
          <div className="om-sa-cloud-empty">
            <p className="om-muted">{t('Loading RLS policies…')}</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="om-sa-cloud-empty">
            <RemixIcon name="shield-check-line" size={24} />
            <strong>{t('No RLS policies found')}</strong>
            <p className="om-muted">{t('Add row-level security policies to protect player data.')}</p>
            {onSendAgentPrompt && (
              <Button
                variant="plain"
                type="button"
                className="om-sa-cloud-btn"
                onClick={() => onSendAgentPrompt(`Review and add owner-isolated RLS policies for all tables in ${gameTitle}.`)}
              >
                <RemixIcon name="sparkling-line" size={13} />
                <span>{t('Ask Agent')}</span>
              </Button>
            )}
          </div>
        ) : (
          <div className="om-sa-cloud-table-wrap">
            <table className="om-sa-cloud-table">
              <thead>
                <tr>
                  <th>{t('Policy')}</th>
                  <th>{t('Table')}</th>
                  <th>{t('Command')}</th>
                  <th>{t('Rule Expression')}</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((policy, i) => (
                  <tr key={`${policy.table}:${policy.name}:${i}`}>
                    <td><strong>{policy.name}</strong></td>
                    <td><code>{policy.table}</code></td>
                    <td><span className="om-sa-cloud-badge" data-tone="ok">{policy.command}</span></td>
                    <td>
                      <code>
                        {[
                          policy.usingExpr ? `USING (${policy.usingExpr})` : '',
                          policy.checkExpr ? `CHECK (${policy.checkExpr})` : '',
                        ].filter(Boolean).join(' · ') || '—'}
                      </code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export function GameCloudDatabaseSettingsView({
  gameId,
  gameTitle,
  status,
  tables,
  usageSummary,
  busy,
  onBack,
  onRefresh,
  onOpenSettings,
  onResetDb,
  onSendAgentPrompt,
  onNotify,
}: {
  gameId: string;
  gameTitle: string;
  status: GameBackendStatusResponse | null;
  tables: GameBackendTablesResponse | null;
  usageSummary: GameCloudUsageSummary | null;
  busy: boolean;
  onBack: () => void;
  onRefresh: () => void;
  onOpenSettings: () => void;
  onResetDb: () => void;
  onSendAgentPrompt?: (prompt: string) => void;
  onNotify?: (message: string, tone?: 'info' | 'error') => void;
}) {
  const { t } = useI18n();

  const handleExportData = () => {
    const payload = {
      gameId,
      gameTitle,
      exportedAt: new Date().toISOString(),
      provider: status?.provider ?? 'none',
      tables: {
        player_profiles: tables?.player_profiles ?? [],
        game_saves: tables?.game_saves ?? [],
        leaderboard_scores: tables?.leaderboard_scores ?? [],
        game_runs: tables?.game_runs ?? [],
        ...(tables?.game_rooms ? { game_rooms: tables.game_rooms } : {}),
      },
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${gameId}-cloud-export.json`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify?.(t('Exported project database snapshot'), 'info');
  };

  return (
    <div className="om-sa-cloud-section">
      <div className="om-sa-cloud-subpage-top">
        <Button variant="plain" type="button" className="om-sa-cloud-back-btn" onClick={onBack}>
          <RemixIcon name="arrow-left-s-line" size={14} />
          <span>{t('Database')}</span>
        </Button>
      </div>

      <div className="om-sa-cloud-page-head">
        <div>
          <h2>{t('Database settings')}</h2>
          <p className="om-muted">{t('Inspect database status, export snapshots, or manage your cloud backend connection.')}</p>
        </div>
        <IconButton
          variant="ghost"
          className="motion-icon-button"
          aria-label={t('Refresh')}
          disabled={busy}
          onClick={onRefresh}
          icon={<RemixIcon name="refresh-line" size={15} />}
        />
      </div>

      <div className="om-sa-cloud-kpi-grid">
        <div className="om-sa-cloud-metric-card">
          <span className="om-sa-cloud-kpi-label">{t('Backend Engine')}</span>
          <strong className="om-sa-cloud-kpi-value om-sa-cloud-kpi-sm">{t(providerDisplayLabel(status?.provider))}</strong>
        </div>
        <div className="om-sa-cloud-metric-card">
          <span className="om-sa-cloud-kpi-label">{t('DB Requests')}</span>
          <strong className="om-sa-cloud-kpi-value">{usageSummary?.dbRequests ?? 0}</strong>
        </div>
        <div className="om-sa-cloud-metric-card">
          <span className="om-sa-cloud-kpi-label">{t('Database hours')}</span>
          <strong className="om-sa-cloud-kpi-value">{usageSummary?.dbHours ?? 0} h</strong>
        </div>
        <div className="om-sa-cloud-metric-card">
          <span className="om-sa-cloud-kpi-label">{t('Storage Used')}</span>
          <strong className="om-sa-cloud-kpi-value">{formatBytes(status?.storage?.totalBytes ?? usageSummary?.storageBytes ?? 0)}</strong>
        </div>
      </div>

      <div className="om-sa-cloud-card">
        <div className="om-sa-cloud-flat-list">
          <div className="om-sa-cloud-flat-row">
            <div className="om-sa-cloud-row-copy">
              <strong>{t('Supabase Connection & Credentials')}</strong>
              <small>
                {status?.projectUrl
                  ? status.projectUrl
                  : t('Connect your own Supabase project URL, anon key, and optional PAT to inspect live remote metadata.')}
              </small>
            </div>
            <div className="om-sa-cloud-toolbar-right">
              {onSendAgentPrompt && (
                <Button
                  variant="plain"
                  type="button"
                  className="om-sa-cloud-btn"
                  onClick={() => onSendAgentPrompt(`Guide me step-by-step (one step at a time) to connect and initialize Supabase for ${gameTitle}, telling me exactly which page to open, what to copy, and when to refresh.`)}
                >
                  <RemixIcon name="sparkling-line" size={13} />
                  <span>{t('Guide in Chat')}</span>
                </Button>
              )}
              <Button variant="plain" type="button" className="om-sa-cloud-btn" onClick={onOpenSettings}>
                <span>{t('Manage')}</span>
              </Button>
            </div>
          </div>

          <div className="om-sa-cloud-flat-row">
            <div className="om-sa-cloud-row-copy">
              <strong>{t('Export project data')}</strong>
              <small>{t('Download a JSON snapshot of your current game tables.')}</small>
            </div>
            <Button variant="plain" type="button" className="om-sa-cloud-btn" onClick={handleExportData}>
              <RemixIcon name="download-2-line" size={13} />
              <span>{t('Export data')}</span>
            </Button>
          </div>

          {status?.provider === 'supabase-local' && (
            <div className="om-sa-cloud-flat-row">
              <div className="om-sa-cloud-row-copy">
                <strong>{t('Reset database')}</strong>
                <small>{t('Reset the local database and reapply all SQL migrations from scratch.')}</small>
              </div>
              <Button variant="plain" type="button" className="om-sa-cloud-btn om-sa-cloud-btn-danger" disabled={busy} onClick={onResetDb}>
                <RemixIcon name="refresh-line" size={13} />
                <span>{t('Reset DB')}</span>
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
