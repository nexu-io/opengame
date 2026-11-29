import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { UIEvent } from 'react';
import type {
  GameAuthProvider,
  GameBackendCheckReport,
  GameBackendConfigPatch,
  GameBackendProvider,
  GameCloudOsStatus,
  GameCloudUsageSummary,
  GameMultiplayerTransport,
} from '../../../shared/game-contract';
import { Popover, Select, Toggle } from '../components/ui';
import { OpenDesignLoadingMark } from '../components/ui/OpenDesignLoadingMark';
import { CodeViewer } from '../design/CodeViewer';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import {
  gameBackendApi,
  type GameBackendInvokeResponse,
  type GameBackendStatusResponse,
  type GameBackendTablesResponse,
} from '../motion/game/gameCatalog';
import {
  AUTH_PROVIDER_ITEMS,
  buildSupabaseConsoleUrls,
  formatBytes,
  formatRunDuration,
  formatShortTime,
  parseSupabaseEnvSnippet,
  providerDisplayLabel,
  SERVER_FUNCTIONS,
  summarizePayloadEntries,
  TABLE_METADATA,
  type AuthPlayerFilter,
  type DatabaseSubView,
  type TableName,
} from './cloud/cloudTypes';
import { GameCloudAiView } from './cloud/GameCloudAiView';
import {
  GameCloudDatabaseSettingsView,
  GameCloudPoliciesView,
  GameCloudSqlEditorView,
  type DatabaseSubPage,
} from './cloud/GameCloudDatabaseSubpages';
import { GameCloudEnableWizard } from './cloud/GameCloudEnableWizard';
import { GameCloudIntegrationsView } from './cloud/GameCloudIntegrationsView';
import { GameCloudStorageView } from './cloud/GameCloudStorageView';
import {
  GAME_CLOUD_SECTIONS,
  searchCloudSections,
  type GameCloudSectionId,
} from './cloudSections';

export interface GameCloudPanelProps {
  gameId: string;
  gameTitle: string;
  playableAd?: boolean;
  activeSection?: GameCloudSectionId;
  navigationTarget?: { table?: string; view?: DatabaseSubView; subpage?: DatabaseSubPage; seq: number } | null;
  onSectionChange?: (section: GameCloudSectionId) => void;
  onNotify?: (message: string, tone?: 'info' | 'error') => void;
  onOpenCodeFile?: (filePath: string) => void;
  onSendAgentPrompt?: (prompt: string) => void;
  onBackendUpdated?: () => void;
}

const VALID_TABLE_NAMES = new Set<TableName>([
  'player_profiles',
  'game_saves',
  'leaderboard_scores',
  'game_runs',
  'game_rooms',
]);

const VALID_DATABASE_VIEWS = new Set<DatabaseSubView>(['table', 'schema', 'json']);

export function GameCloudPanel({
  gameId,
  gameTitle,
  playableAd,
  activeSection: controlledSection,
  navigationTarget,
  onSectionChange,
  onNotify,
  onOpenCodeFile,
  onSendAgentPrompt,
  onBackendUpdated,
}: GameCloudPanelProps) {
  const { t } = useI18n();
  const [uncontrolledSection, setUncontrolledSection] = useState<GameCloudSectionId>('overview');
  const activeSection = controlledSection ?? uncontrolledSection;
  const setActiveSection = useCallback((next: GameCloudSectionId) => {
    setUncontrolledSection(next);
    onSectionChange?.(next);
  }, [onSectionChange]);

  const scrollTimersRef = useRef<WeakMap<HTMLElement, number>>(new WeakMap());
  const handleRevealScroll = useCallback((event: UIEvent<HTMLElement>) => {
    const el = event.currentTarget;
    el.dataset.scrolling = 'true';
    const prev = scrollTimersRef.current.get(el);
    if (prev !== undefined) window.clearTimeout(prev);
    const timer = window.setTimeout(() => {
      scrollTimersRef.current.delete(el);
      delete el.dataset.scrolling;
    }, 750);
    scrollTimersRef.current.set(el, timer);
  }, []);

  const [navSearch, setNavSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<GameBackendStatusResponse | null>(null);
  const [tables, setTables] = useState<GameBackendTablesResponse | null>(null);
  const [checkReport, setCheckReport] = useState<GameBackendCheckReport | null>(null);
  const [usageSummary, setUsageSummary] = useState<GameCloudUsageSummary | null>(null);
  const [osStatus, setOsStatus] = useState<GameCloudOsStatus | null>(null);

  const [manageOpen, setManageOpen] = useState(false);
  const [databaseSubPage, setDatabaseSubPage] = useState<DatabaseSubPage>('overview');
  const [enablingModule, setEnablingModule] = useState<string | null>(null);
  const [playerSearch, setPlayerSearch] = useState('');
  const [playerFilter, setPlayerFilter] = useState<AuthPlayerFilter>('all');
  const [selectedTable, setSelectedTable] = useState<TableName>('leaderboard_scores');
  const [databaseSubView, setDatabaseSubView] = useState<DatabaseSubView>('table');
  const [tableSearch, setTableSearch] = useState('');

  useEffect(() => {
    if (!navigationTarget) return;
    setDatabaseSubPage(navigationTarget.subpage ?? 'overview');
    if (navigationTarget.table && VALID_TABLE_NAMES.has(navigationTarget.table as TableName)) {
      setSelectedTable(navigationTarget.table as TableName);
    }
    if (navigationTarget.view && VALID_DATABASE_VIEWS.has(navigationTarget.view)) {
      setDatabaseSubView(navigationTarget.view);
    }
  }, [navigationTarget?.seq]);

  const [providerDraft, setProviderDraft] = useState<GameBackendProvider>('supabase-local');
  const [projectUrlDraft, setProjectUrlDraft] = useState('');
  const [anonKeyDraft, setAnonKeyDraft] = useState('');
  const [patDraft, setPatDraft] = useState('');
  const [envPasteDraft, setEnvPasteDraft] = useState('');
  const [customApiUrlDraft, setCustomApiUrlDraft] = useState('');
  const [customRealtimeUrlDraft, setCustomRealtimeUrlDraft] = useState('');
  const [customApiKeyDraft, setCustomApiKeyDraft] = useState('');
  const [multiplayerEnabledDraft, setMultiplayerEnabledDraft] = useState(false);
  const [multiplayerTransportDraft, setMultiplayerTransportDraft] = useState<GameMultiplayerTransport>('none');
  const [multiplayerMaxPlayersDraft, setMultiplayerMaxPlayersDraft] = useState('4');
  const [multiplayerRoomUrlDraft, setMultiplayerRoomUrlDraft] = useState('');

  const [minDurationDraft, setMinDurationDraft] = useState('500');
  const [maxRateDraft, setMaxRateDraft] = useState('250');
  const [maxScoreDraft, setMaxScoreDraft] = useState('100000');

  const [testScoreDraft, setTestScoreDraft] = useState('420');
  const [invokingSlug, setInvokingSlug] = useState<string | null>(null);
  const [invokeResult, setInvokeResult] = useState<GameBackendInvokeResponse | null>(null);

  const notifyCopied = useCallback(() => {
    onNotify?.(t('Copied to clipboard'), 'info');
  }, [onNotify, t]);

  const refresh = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError(null);
    try {
      const [nextStatus, nextTables, nextCheck] = await Promise.all([
        gameBackendApi.status(gameId),
        gameBackendApi.tables(gameId),
        gameBackendApi.check(gameId),
      ]);
      setStatus(nextStatus);
      setTables(nextTables);
      setCheckReport(nextCheck);

      setProviderDraft(nextStatus.provider === 'none' ? 'supabase-local' : nextStatus.provider);
      setProjectUrlDraft(nextStatus.projectUrl ?? '');
      setCustomApiUrlDraft(nextStatus.custom?.apiUrl ?? '');
      setCustomRealtimeUrlDraft(nextStatus.custom?.realtimeUrl ?? '');
      setMultiplayerEnabledDraft(Boolean(nextStatus.multiplayer?.enabled));
      setMultiplayerTransportDraft(nextStatus.multiplayer?.transport ?? 'none');
      setMultiplayerMaxPlayersDraft(String(nextStatus.multiplayer?.maxPlayers ?? 4));
      setMultiplayerRoomUrlDraft(nextStatus.multiplayer?.roomServerUrl ?? '');
      setMinDurationDraft(String(nextStatus.antiCheat?.minRunDurationMs ?? 500));
      setMaxRateDraft(String(nextStatus.antiCheat?.maxScorePerSecond ?? 250));
      setMaxScoreDraft(String(nextStatus.antiCheat?.maxScore ?? 100000));

      if (nextStatus.provider !== 'none' || nextStatus.ai?.enabled) {
        void Promise.allSettled([
          gameBackendApi.usage(gameId, '24h'),
          gameBackendApi.osStatus(gameId),
        ]).then(([usageRes, osRes]) => {
          if (usageRes.status === 'fulfilled') setUsageSummary(usageRes.value);
          if (osRes.status === 'fulfilled') setOsStatus(osRes.value);
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Failed to load cloud backend state'));
    } finally {
      setLoading(false);
    }
  }, [gameId, t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    setManageOpen(false);
    setDatabaseSubPage('overview');
  }, [activeSection, gameId]);

  const playerById = useMemo(() => {
    const map = new Map<string, GameBackendTablesResponse['player_profiles'][number]>();
    for (const p of tables?.player_profiles ?? []) map.set(p.id, p);
    return map;
  }, [tables?.player_profiles]);

  const filteredPlayers = useMemo(() => {
    const q = playerSearch.trim().toLowerCase();
    return (tables?.player_profiles ?? []).filter(p => {
      if (playerFilter === 'guest' && !p.isAnonymous) return false;
      if (playerFilter === 'registered' && p.isAnonymous) return false;
      if (!q) return true;
      return `${p.nickname} ${p.email ?? ''} ${p.platform} ${p.id}`.toLowerCase().includes(q);
    });
  }, [tables?.player_profiles, playerSearch, playerFilter]);

  const activeRawRows = useMemo(() => {
    if (!tables) return [];
    if (selectedTable === 'player_profiles') return tables.player_profiles;
    if (selectedTable === 'game_saves') return tables.game_saves;
    if (selectedTable === 'leaderboard_scores') return tables.leaderboard_scores;
    if (selectedTable === 'game_rooms') return tables.game_rooms ?? [];
    return tables.game_runs;
  }, [tables, selectedTable]);

  const filteredTableRows = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    if (!q) return activeRawRows;
    return activeRawRows.filter(row => {
      const uid = 'userId' in row ? row.userId : ('hostUserId' in row ? row.hostUserId : ('id' in row && typeof row.id === 'string' ? row.id : ''));
      const owner = uid ? playerById.get(uid)?.nickname ?? '' : '';
      return `${owner} ${JSON.stringify(row)}`.toLowerCase().includes(q);
    });
  }, [activeRawRows, tableSearch, playerById]);

  const visibleNavSections = useMemo(() => {
    const q = navSearch.trim();
    if (!q) return GAME_CLOUD_SECTIONS;
    return searchCloudSections(q, t);
  }, [navSearch, t]);

  const supabaseConsoleUrls = useMemo(
    () => buildSupabaseConsoleUrls(projectUrlDraft || status?.projectUrl),
    [projectUrlDraft, status?.projectUrl],
  );

  const handleEnableCloud = async (patch: GameBackendConfigPatch) => {
    setBusy(true);
    try {
      await gameBackendApi.enable(gameId, patch);
      onNotify?.(t('Isolated Local Supabase enabled'), 'info');
      onBackendUpdated?.();
      await refresh(true);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('Could not enable Local Supabase'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateConfig = async (patch: GameBackendConfigPatch) => {
    setBusy(true);
    try {
      await gameBackendApi.updateConfig(gameId, patch);
      onNotify?.(t('Cloud configuration updated'), 'info');
      onBackendUpdated?.();
      await refresh(true);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('Could not update Cloud configuration'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleRuntimeAction = async (action: 'start' | 'stop' | 'reset') => {
    setBusy(true);
    try {
      if (action === 'start') {
        await gameBackendApi.startRuntime(gameId);
        onNotify?.(t('Local Supabase stack started'), 'info');
      } else if (action === 'stop') {
        await gameBackendApi.stopRuntime(gameId);
        onNotify?.(t('Local Supabase stack stopped'), 'info');
      } else {
        await gameBackendApi.resetRuntime(gameId);
        onNotify?.(t('Local database reset and migrations reapplied'), 'info');
      }
      onBackendUpdated?.();
      await refresh(true);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('Local Supabase runtime operation failed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleAuthProvider = async (authId: GameAuthProvider, enabled: boolean) => {
    if (!status) return;
    const current = new Set(status.authProviders);
    if (enabled) current.add(authId);
    else current.delete(authId);
    const next = [...current];
    if (!next.length) {
      onNotify?.(t('Keep at least one auth provider enabled'), 'error');
      return;
    }
    await handleUpdateConfig({ authProviders: next });
  };

  const handleSaveAntiCheat = async () => {
    await handleUpdateConfig({
      antiCheat: {
        minRunDurationMs: Number(minDurationDraft) || 500,
        maxScorePerSecond: Number(maxRateDraft) || 250,
        maxScore: Number(maxScoreDraft) || 100000,
      },
    });
  };

  const handleTestInvoke = async (slug: string) => {
    setInvokingSlug(slug);
    try {
      const payload = slug === 'submit-score-verify'
        ? { score: Math.max(0, Math.floor(Number(testScoreDraft) || 420)) }
        : slug === 'auth-platform-exchange'
          ? { platform: 'wechat' }
          : undefined;
      const result = await gameBackendApi.invokeFunction(gameId, slug, payload);
      setInvokeResult(result);
      await refresh(true);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('Function invocation failed'), 'error');
    } finally {
      setInvokingSlug(null);
    }
  };

  const handleSaveConnection = async () => {
    setBusy(true);
    try {
      await gameBackendApi.updateConfig(gameId, {
        provider: providerDraft,
        ...(providerDraft === 'supabase' ? {
          projectUrl: projectUrlDraft.trim(),
          ...(anonKeyDraft.trim() ? { anonKey: anonKeyDraft.trim() } : {}),
          ...(patDraft.trim() ? { managementToken: patDraft.trim() } : {}),
        } : {}),
        ...(providerDraft === 'custom' ? {
          custom: {
            apiUrl: customApiUrlDraft.trim(),
            ...(customApiKeyDraft.trim() ? { apiKey: customApiKeyDraft.trim() } : {}),
            ...(customRealtimeUrlDraft.trim() ? { realtimeUrl: customRealtimeUrlDraft.trim() } : {}),
          },
        } : {}),
      });
      setAnonKeyDraft('');
      setPatDraft('');
      setCustomApiKeyDraft('');
      onNotify?.(t('Backend connection saved'), 'info');
      onBackendUpdated?.();
      await refresh(true);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('Could not save backend connection'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveMultiplayer = async () => {
    setBusy(true);
    try {
      const nextTransport: GameMultiplayerTransport = multiplayerEnabledDraft && multiplayerTransportDraft === 'none'
        ? 'supabase-realtime'
        : multiplayerTransportDraft;
      await gameBackendApi.updateConfig(gameId, {
        capabilities: {
          multiplayer: multiplayerEnabledDraft,
          realtime: multiplayerEnabledDraft && nextTransport === 'supabase-realtime',
        },
        multiplayer: {
          enabled: multiplayerEnabledDraft,
          transport: multiplayerEnabledDraft ? nextTransport : 'none',
          maxPlayers: Math.max(2, Math.min(32, Math.floor(Number(multiplayerMaxPlayersDraft) || 4))),
          ...(multiplayerRoomUrlDraft.trim() ? { roomServerUrl: multiplayerRoomUrlDraft.trim() } : {}),
        },
      });
      onNotify?.(t('Multiplayer config updated'), 'info');
      onBackendUpdated?.();
      await refresh(true);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('Could not update multiplayer config'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handlePushSupabase = async () => {
    setBusy(true);
    try {
      const res = await gameBackendApi.pushRemote(gameId);
      onNotify?.(t('Pushed schema and {count} functions to Supabase', { count: res.deployedFunctions.length }), 'info');
      await refresh(true);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t('Supabase push failed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCopyText = async (textToCopy: string) => {
    try {
      await navigator.clipboard.writeText(textToCopy);
      notifyCopied();
    } catch {
      onNotify?.(t('Could not copy to clipboard'), 'error');
    }
  };

  const applySupabaseEnvPaste = (raw: string, quietIfEmpty = false) => {
    const parsed = parseSupabaseEnvSnippet(raw);
    if (parsed.rejectedSecret) {
      onNotify?.(t('Secret / service_role keys cannot be used here. Copy NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY or Legacy anon key instead.'), 'error');
    }
    const filled = Boolean(parsed.projectUrl || parsed.publicKey || parsed.pat);
    if (parsed.projectUrl) setProjectUrlDraft(parsed.projectUrl);
    if (parsed.publicKey) setAnonKeyDraft(parsed.publicKey);
    if (parsed.pat) setPatDraft(parsed.pat);
    if (filled) {
      setEnvPasteDraft('');
      onNotify?.(t('Auto-filled Supabase connection fields from snippet'), 'info');
      return true;
    }
    if (!quietIfEmpty && !parsed.rejectedSecret) {
      onNotify?.(t('No Supabase URL or public key found in snippet'), 'error');
    }
    return false;
  };

  if (playableAd) {
    return (
      <div className="om-sa-cloud-stage">
        <div className="om-sa-cloud-onboarding">
          <span className="om-sa-cloud-hero-icon" data-tone="warn">
            <RemixIcon name="lock-line" size={22} />
          </span>
          <h3>{t('Playable Ads run 100% offline')}</h3>
          <p className="om-muted">
            {t('Ad networks prohibit external network requests and account logins inside playable ads. Disable Ad-revenue mode to build a full-stack game with Auth and Cloud Saves.')}
          </p>
        </div>
      </div>
    );
  }

  if (loading && !status) {
    return (
      <div className="om-sa-cloud-stage">
        <div className="om-sa-cloud-onboarding">
          <OpenDesignLoadingMark height={24} />
          <p className="om-muted">{t('Loading cloud backend…')}</p>
        </div>
      </div>
    );
  }

  if (error && !status) {
    return (
      <div className="om-sa-cloud-stage">
        <div className="om-sa-cloud-onboarding">
          <RemixIcon name="error-warning-line" size={24} />
          <strong>{error}</strong>
          <Button variant="plain" className="om-sa-cloud-btn" onClick={() => void refresh()}>
            <RemixIcon name="refresh-line" size={14} />
            <span>{t('Retry')}</span>
          </Button>
        </div>
      </div>
    );
  }

  const enabled = Boolean(status && (status.provider !== 'none' || status.ai?.enabled));
  if (!enabled) {
    return (
      <GameCloudEnableWizard
        gameId={gameId}
        gameTitle={gameTitle}
        busy={busy}
        onEnable={handleEnableCloud}
        onSendAgentPrompt={onSendAgentPrompt}
      />
    );
  }

  const showRoomsTable = Boolean(status?.multiplayer?.enabled || status?.capabilities?.multiplayer || (tables?.game_rooms?.length ?? 0) > 0);
  const tableTabs: Array<{ key: TableName; rowsCount: number }> = [
    { key: 'player_profiles', rowsCount: tables?.player_profiles?.length ?? 0 },
    { key: 'game_saves', rowsCount: tables?.game_saves?.length ?? 0 },
    { key: 'leaderboard_scores', rowsCount: tables?.leaderboard_scores?.length ?? 0 },
    { key: 'game_runs', rowsCount: tables?.game_runs?.length ?? 0 },
    ...(showRoomsTable ? [{ key: 'game_rooms' as const, rowsCount: tables?.game_rooms?.length ?? 0 }] : []),
  ];

  const activeSchema = TABLE_METADATA[selectedTable];
  const runtime = status?.runtime;
  const migrationPath = selectedTable === 'game_rooms'
    ? 'backend/supabase/migrations/002_om_game_multiplayer.sql'
    : 'backend/supabase/migrations/001_om_game_core.sql';

  const coreNavItems = visibleNavSections.filter(s => s.group === 'core');
  const platformNavItems = visibleNavSections.filter(s => s.group === 'platform');

  const runtimeBanner = status?.provider === 'supabase-local' && runtime ? (
    <div className="om-sa-cloud-runtime-bar" data-state={runtime.state}>
      <div className="om-sa-cloud-runtime-head">
        <div className="om-sa-cloud-runtime-info">
          <span
            className="om-sa-cloud-badge"
            data-tone={runtime.state === 'running' ? 'ok' : runtime.state === 'prerequisites_missing' ? 'warn' : 'neutral'}
          >
            {runtime.state === 'running'
              ? t('Stack Running')
              : runtime.state === 'prerequisites_missing'
                ? t('Setup Required')
                : t('Stack Stopped')}
          </span>
          <code className="om-sa-cloud-col-type">{runtime.projectId || status.projectRef}</code>
          {runtime.apiUrl && <code className="om-sa-cloud-col-type">{runtime.apiUrl}</code>}
        </div>
        <div className="om-sa-cloud-runtime-actions">
          {runtime.state === 'running' ? (
            <>
              <Button variant="plain" type="button" className="om-sa-cloud-btn" disabled={busy} onClick={() => void handleRuntimeAction('stop')}>
                <RemixIcon name="stop-fill" size={13} />
                <span>{t('Stop Stack')}</span>
              </Button>
              <Button variant="plain" type="button" className="om-sa-cloud-btn" disabled={busy} onClick={() => void handleRuntimeAction('reset')}>
                <RemixIcon name="refresh-line" size={13} />
                <span>{t('Reset DB')}</span>
              </Button>
            </>
          ) : runtime.state === 'stopped' ? (
            <>
              <Button variant="plain" type="button" className="om-sa-cloud-btn om-sa-cloud-btn-primary" disabled={busy} onClick={() => void handleRuntimeAction('start')}>
                <RemixIcon name="play-fill" size={13} />
                <span>{t('Start Stack')}</span>
              </Button>
              <Button variant="plain" type="button" className="om-sa-cloud-btn" disabled={busy} onClick={() => void handleRuntimeAction('reset')}>
                <RemixIcon name="refresh-line" size={13} />
                <span>{t('Reset DB')}</span>
              </Button>
            </>
          ) : (
            <Button
              variant="plain"
              type="button"
              className="om-sa-cloud-btn om-sa-cloud-btn-primary"
              onClick={() => {
                setProviderDraft('supabase');
                setActiveSection('settings');
              }}
            >
              <RemixIcon name="plug-line" size={13} />
              <span>{t('Connect Remote Cloud')}</span>
            </Button>
          )}
        </div>
      </div>
      {runtime.state === 'prerequisites_missing' && (
        <p className="om-sa-cloud-runtime-note">
          {t('No local install needed to use free Supabase Cloud — click Connect Remote Cloud. Local Docker/CLI is optional for offline sandbox only.')}
        </p>
      )}
      {runtime.state === 'prerequisites_missing' && (runtime.setupCommands?.length ?? 0) > 0 && (
        <details className="om-sa-cloud-setup-details">
          <summary className="om-sa-cloud-setup-summary">
            <RemixIcon name="arrow-right-s-line" size={14} className="om-sa-cloud-setup-chevron" />
            <span>{t('Optional: install local sandbox tools')}</span>
            {(runtime.missingPrerequisites?.length ?? 0) > 0 && (
              <span className="om-sa-cloud-setup-count">{runtime.missingPrerequisites!.length}</span>
            )}
          </summary>
          <div className="om-sa-cloud-setup-box">
            <small>
              {t('Optional for offline local Postgres only ({tools}). To use remote Supabase Cloud without installing anything locally, click Connect Remote Cloud (Cloud → Settings):', {
                tools: (runtime.missingPrerequisites ?? []).join(', '),
              })}
            </small>
            <div className="om-sa-cloud-setup-cmds">
              {runtime.setupCommands?.map(cmd => (
                <Button
                  key={cmd}
                  variant="plain"
                  type="button"
                  className="om-sa-cloud-cmd-btn"
                  onClick={() => void handleCopyText(cmd)}
                >
                  <code>{cmd}</code>
                  <RemixIcon name="file-copy-line" size={13} />
                </Button>
              ))}
            </div>
          </div>
        </details>
      )}
    </div>
  ) : null;

  const handleEnableModule = (
    moduleKey: 'database' | 'auth' | 'storage' | 'functions',
    prompt: string,
    fallbackPatch: GameBackendConfigPatch,
  ) => {
    setEnablingModule(moduleKey);
    if (onSendAgentPrompt) {
      onSendAgentPrompt(prompt);
      onNotify?.(t('Sent setup request to chat'), 'info');
      window.setTimeout(() => {
        setEnablingModule(prev => (prev === moduleKey ? null : prev));
      }, 1500);
      return;
    }
    void handleUpdateConfig(fallbackPatch).finally(() => {
      setEnablingModule(prev => (prev === moduleKey ? null : prev));
    });
  };

  const renderModuleEnableGate = (opts: {
    moduleKey: 'database' | 'auth' | 'storage' | 'functions';
    icon: string;
    title: string;
    subtitle: string;
    details: string;
    prompt: string;
    fallbackPatch: GameBackendConfigPatch;
  }) => {
    const isEnabling = enablingModule === opts.moduleKey || busy;
    return (
      <div className="om-sa-cloud-section">
        <div className="om-sa-cloud-page-head">
          <div />
          <div className="om-sa-cloud-toolbar-right">
            <IconButton
              variant="ghost"
              className="motion-icon-button"
              aria-label={t('Refresh')}
              disabled={busy}
              onClick={() => void refresh(true)}
              icon={<RemixIcon name="refresh-line" size={15} />}
            />
          </div>
        </div>
        <div className="om-sa-cloud-module-gate">
          <span className="om-sa-cloud-hero-icon">
            <RemixIcon name={opts.icon} size={22} />
          </span>
          <h3>{t(opts.title)}</h3>
          <p className="om-muted">{t(opts.subtitle)}</p>
          <Button
            variant="plain"
            type="button"
            className="om-sa-cloud-btn om-sa-cloud-btn-primary om-sa-cloud-gate-cta"
            disabled={isEnabling}
            onClick={() => handleEnableModule(opts.moduleKey, opts.prompt, opts.fallbackPatch)}
          >
            <RemixIcon name="sparkling-line" size={14} />
            <span>{isEnabling ? t('Enabling…') : t('Enable')}</span>
          </Button>
          <details className="om-sa-cloud-gate-details">
            <summary>{t('See more details')}</summary>
            <p className="om-muted">{t(opts.details)}</p>
          </details>
        </div>
      </div>
    );
  };

  return (
    <div className="om-sa-cloud-stage om-sa-cloud-shell">
      <nav className="om-sa-cloud-nav" aria-label={t('Cloud navigation')}>
        <div className="om-sa-cloud-nav-search">
          <RemixIcon name="search-line" size={13} />
          <input
            data-panel-search-input
            value={navSearch}
            onChange={e => setNavSearch(e.target.value)}
            placeholder={t('Search Cloud...')}
            aria-label={t('Search Cloud modules')}
          />
          {navSearch && (
            <IconButton
              variant="plain"
              aria-label={t('Clear')}
              onClick={() => setNavSearch('')}
              icon={<RemixIcon name="close-line" size={12} />}
            />
          )}
        </div>

        <div
          className="om-sa-cloud-nav-scroll"
          role="tablist"
          aria-label={t('Cloud modules')}
          data-scroll-reveal=""
          onScroll={handleRevealScroll}
        >
          <div className="om-sa-cloud-nav-group">
            {coreNavItems.map(item => (
              <Button
                key={item.id}
                variant="plain"
                type="button"
                role="tab"
                aria-selected={activeSection === item.id}
                className="om-sa-cloud-nav-item"
                data-active={activeSection === item.id || undefined}
                onClick={() => setActiveSection(item.id)}
              >
                <RemixIcon name={item.icon} size={15} />
                <span>{t(item.label)}</span>
              </Button>
            ))}
          </div>

          {platformNavItems.length > 0 && <div className="om-sa-cloud-nav-sep" role="separator" />}

          <div className="om-sa-cloud-nav-group">
            {platformNavItems.map(item => (
              <Button
                key={item.id}
                variant="plain"
                type="button"
                role="tab"
                aria-selected={activeSection === item.id}
                className="om-sa-cloud-nav-item"
                data-active={activeSection === item.id || undefined}
                onClick={() => setActiveSection(item.id)}
              >
                <RemixIcon name={item.icon} size={15} />
                <span>{t(item.label)}</span>
                {item.id === 'runtime' && runtime?.state === 'prerequisites_missing' && (
                  <i className="om-sa-cloud-nav-dot" data-tone="warn" aria-hidden="true" />
                )}
              </Button>
            ))}
          </div>
        </div>

        <div className="om-sa-cloud-nav-footer">
          <Button
            variant="plain"
            type="button"
            className="om-sa-cloud-footer-status"
            data-tone={status?.provider === 'supabase-local' && runtime?.state === 'prerequisites_missing' ? 'warn' : 'ok'}
            title={status?.provider === 'supabase-local' && runtime?.state === 'prerequisites_missing' ? t('Setup Required') : t(providerDisplayLabel(status?.provider))}
            onClick={() => setActiveSection(status?.provider === 'supabase-local' && runtime?.state === 'prerequisites_missing' ? 'runtime' : 'settings')}
          >
            <i
              className="om-sa-cloud-nav-dot"
              data-tone={status?.provider === 'supabase-local' && runtime?.state === 'prerequisites_missing' ? 'warn' : 'ok'}
              aria-hidden="true"
            />
            <span className="om-sa-cloud-footer-label">{t(providerDisplayLabel(status?.provider))}</span>
            {status?.provider === 'supabase-local' && runtime?.state === 'prerequisites_missing' && (
              <span className="om-sa-cloud-footer-hint">{t('Setup Required')}</span>
            )}
          </Button>
        </div>
      </nav>

      <div className="om-sa-cloud-main">
        <div className="om-sa-cloud-scroll" data-scroll-reveal="" onScroll={handleRevealScroll}>
          {(activeSection === 'overview' || activeSection === 'runtime') && runtimeBanner}

          {activeSection === 'overview' && (
            <div className="om-sa-cloud-section">
              <div className="om-sa-cloud-page-head">
                <div>
                  <h2>{t('Overview')}</h2>
                  <p className="om-muted">{t('Health, bindings, and quick AI-native Cloud setup for this project.')}</p>
                </div>
                <IconButton
                  variant="ghost"
                  className="motion-icon-button"
                  aria-label={t('Refresh')}
                  disabled={busy}
                  onClick={() => void refresh(true)}
                  icon={<RemixIcon name="refresh-line" size={15} />}
                />
              </div>

              <div className="om-sa-cloud-kpi-grid">
                <Button variant="plain" type="button" className="om-sa-cloud-kpi" onClick={() => setActiveSection('users')}>
                  <span className="om-sa-cloud-kpi-label">{t('Player Accounts')}</span>
                  <strong className="om-sa-cloud-kpi-value">{status?.counts?.players ?? tables?.player_profiles?.length ?? 0}</strong>
                </Button>
                <Button variant="plain" type="button" className="om-sa-cloud-kpi" onClick={() => { setSelectedTable('game_saves'); setActiveSection('database'); }}>
                  <span className="om-sa-cloud-kpi-label">{t('Cloud Saves')}</span>
                  <strong className="om-sa-cloud-kpi-value">{status?.counts?.saves ?? tables?.game_saves?.length ?? 0}</strong>
                </Button>
                <Button variant="plain" type="button" className="om-sa-cloud-kpi" onClick={() => setActiveSection('storage')}>
                  <span className="om-sa-cloud-kpi-label">{t('Storage')}</span>
                  <strong className="om-sa-cloud-kpi-value">{formatBytes(status?.storage?.totalBytes ?? usageSummary?.storageBytes ?? 0)}</strong>
                </Button>
                <Button variant="plain" type="button" className="om-sa-cloud-kpi" onClick={() => setActiveSection('ai')}>
                  <span className="om-sa-cloud-kpi-label">{t('AI requests')}</span>
                  <strong className="om-sa-cloud-kpi-value">{usageSummary?.aiRequests ?? 0}</strong>
                </Button>
              </div>

              <div className="om-sa-cloud-card">
                <div className="om-sa-cloud-card-head om-sa-cloud-card-head-plain">
                  <div className="om-sa-cloud-card-title-stack">
                    <div className="om-sa-cloud-fn-title">
                      <strong>{t('Project Binding')}</strong>
                      <span className="om-sa-cloud-badge" data-tone={status?.rlsEnabled ? 'ok' : 'warn'}>
                        {status?.rlsEnabled ? t('RLS Active') : t('RLS Off')}
                      </span>
                    </div>
                    <small className="om-sa-cloud-binding-id">
                      {status?.projectRef || gameId}{status?.isolationDir ? ` · ${status.isolationDir}/` : ''}
                    </small>
                  </div>
                  <Button variant="plain" type="button" className="om-sa-cloud-btn" onClick={() => setActiveSection('agent-integrations')}>
                    <RemixIcon name="plug-line" size={14} />
                    <span>{t('CLI & MCP')}</span>
                  </Button>
                </div>
              </div>

              {onSendAgentPrompt && (
                <div className="om-sa-cloud-cap-row">
                  <Button
                    variant="plain"
                    type="button"
                    className="om-sa-cloud-btn"
                    onClick={() => onSendAgentPrompt(`Add player login, cloud saves and verified leaderboard to ${gameTitle} via GameBridge.`)}
                  >
                    <RemixIcon name="sparkling-line" size={13} />
                    <span>{t('Add auth & leaderboard')}</span>
                  </Button>
                  <Button
                    variant="plain"
                    type="button"
                    className="om-sa-cloud-btn"
                    onClick={() => onSendAgentPrompt(`Create a storage bucket and let players upload custom avatars or screenshots in ${gameTitle}.`)}
                  >
                    <RemixIcon name="folder-3-line" size={13} />
                    <span>{t('Add file storage')}</span>
                  </Button>
                  <Button
                    variant="plain"
                    type="button"
                    className="om-sa-cloud-btn"
                    onClick={() => onSendAgentPrompt(`Add AI dynamic hints or NPC reactions to ${gameTitle} using project AI Gateway.`)}
                  >
                    <RemixIcon name="robot-line" size={13} />
                    <span>{t('Add AI features')}</span>
                  </Button>
                </div>
              )}

              {(tables?.player_profiles?.length ?? 0) > 0 && (
                <div className="om-sa-cloud-card">
                  <div className="om-sa-cloud-card-head">
                    <strong>{t('Players')}</strong>
                    <Button variant="plain" type="button" className="om-sa-cloud-link-btn" onClick={() => setActiveSection('users')}>
                      <span>{t('View all')}</span>
                    </Button>
                  </div>
                  <div className="om-sa-cloud-flat-list">
                    {tables!.player_profiles.slice(0, 4).map(player => (
                      <div key={player.id} className="om-sa-cloud-flat-row">
                        <div className="om-sa-cloud-row-copy">
                          <strong>{player.nickname}</strong>
                          <small>{player.isAnonymous ? t('Guest') : player.email} · {player.platform}</small>
                        </div>
                        <span className="om-sa-cloud-badge">{t('Best {score}', { score: player.bestScore })}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {activeSection === 'database' && status?.capabilities?.database === false && renderModuleEnableGate({
            moduleKey: 'database',
            icon: 'stack-line',
            title: "Save your app's data",
            subtitle: 'Player profiles, saves, and leaderboards — stored and ready to show back.',
            details: 'Enabling Database asks Super Agent to configure tables, row-level security policies, and GameBridge read/write sync via Cloud CLI & MCP. You can also connect your own Supabase project step by step in chat.',
            prompt: `Enable Database for ${gameTitle}: update Cloud configuration with database enabled via Cloud CLI/MCP, verify tables and RLS policies, and guide me step by step if external Supabase credentials are needed.`,
            fallbackPatch: { capabilities: { database: true, leaderboard: true } },
          })}

          {activeSection === 'database' && status?.capabilities?.database !== false && databaseSubPage === 'sql-editor' && (
            <GameCloudSqlEditorView
              gameId={gameId}
              gameTitle={gameTitle}
              migrationSql={selectedTable === 'game_rooms' && tables?.multiplayerMigrationSql ? tables.multiplayerMigrationSql : tables?.migrationSql}
              refreshing={busy}
              onBack={() => setDatabaseSubPage('overview')}
              onRefresh={() => void refresh(true)}
              onOpenSettings={() => {
                setProviderDraft('supabase');
                setActiveSection('settings');
              }}
              onSendAgentPrompt={onSendAgentPrompt}
              onCopy={textToCopy => void handleCopyText(textToCopy)}
              onNotify={onNotify}
            />
          )}

          {activeSection === 'database' && status?.capabilities?.database !== false && databaseSubPage === 'policies' && (
            <GameCloudPoliciesView
              gameId={gameId}
              gameTitle={gameTitle}
              refreshing={busy}
              onBack={() => setDatabaseSubPage('overview')}
              onRefreshParent={() => void refresh(true)}
              onSendAgentPrompt={onSendAgentPrompt}
            />
          )}

          {activeSection === 'database' && status?.capabilities?.database !== false && databaseSubPage === 'db-settings' && (
            <GameCloudDatabaseSettingsView
              gameId={gameId}
              gameTitle={gameTitle}
              status={status}
              tables={tables}
              usageSummary={usageSummary}
              busy={busy}
              onBack={() => setDatabaseSubPage('overview')}
              onRefresh={() => void refresh(true)}
              onOpenSettings={() => {
                setProviderDraft('supabase');
                setActiveSection('settings');
              }}
              onResetDb={() => void handleRuntimeAction('reset')}
              onSendAgentPrompt={onSendAgentPrompt}
              onNotify={onNotify}
            />
          )}

          {activeSection === 'database' && status?.capabilities?.database !== false && databaseSubPage === 'overview' && (
            <div className="om-sa-cloud-section">
              <div className="om-sa-cloud-page-head">
                <div>
                  <h2>{t('Database')}</h2>
                  <p className="om-muted">{t('View and manage the data stored in your app.')}</p>
                </div>
                <div className="om-sa-cloud-toolbar-right">
                  <IconButton
                    variant="ghost"
                    className="motion-icon-button"
                    aria-label={t('Refresh')}
                    disabled={busy}
                    onClick={() => void refresh(true)}
                    icon={<RemixIcon name="refresh-line" size={15} />}
                  />
                  {onSendAgentPrompt && (
                    <Button
                      variant="plain"
                      type="button"
                      className="om-sa-cloud-btn"
                      onClick={() => onSendAgentPrompt(`Review database schema and indexes for ${gameTitle} (${selectedTable}) and suggest optimizations.`)}
                    >
                      <RemixIcon name="sparkling-line" size={14} />
                      <span>{t('Optimize')}</span>
                    </Button>
                  )}
                  <Popover
                    open={manageOpen}
                    onOpenChange={setManageOpen}
                    side="bottom"
                    align="end"
                    initialFocus={false}
                    aria-label={t('Manage')}
                    tooltip={t('Manage')}
                    className="om-sa-cloud-popover"
                    trigger={
                      <Button variant="plain" type="button" className="om-sa-cloud-btn">
                        <span>{t('Manage')}</span>
                        <RemixIcon name="arrow-down-s-line" size={13} />
                      </Button>
                    }
                  >
                    <div className="om-sa-cloud-manage-menu" role="menu">
                      <Button variant="plain" type="button" role="menuitem" className="om-sa-cloud-manage-item" onClick={() => { setManageOpen(false); setDatabaseSubPage('sql-editor'); }}>
                        <RemixIcon name="code-s-slash-line" size={14} />
                        <span>{t('SQL editor')}</span>
                      </Button>
                      <Button variant="plain" type="button" role="menuitem" className="om-sa-cloud-manage-item" onClick={() => { setManageOpen(false); setActiveSection('functions'); }}>
                        <RemixIcon name="flashlight-line" size={14} />
                        <span>{t('Edge functions')}</span>
                      </Button>
                      <Button variant="plain" type="button" role="menuitem" className="om-sa-cloud-manage-item" onClick={() => { setManageOpen(false); setDatabaseSubPage('policies'); }}>
                        <RemixIcon name="shield-check-line" size={14} />
                        <span>{t('Policies')}</span>
                      </Button>
                      {status?.provider === 'supabase-local' && (
                        <Button variant="plain" type="button" role="menuitem" className="om-sa-cloud-manage-item" onClick={() => { setManageOpen(false); void handleRuntimeAction('reset'); }}>
                          <RemixIcon name="refresh-line" size={14} />
                          <span>{t('Reset DB')}</span>
                        </Button>
                      )}
                      <Button variant="plain" type="button" role="menuitem" className="om-sa-cloud-manage-item" onClick={() => { setManageOpen(false); setDatabaseSubPage('db-settings'); }}>
                        <RemixIcon name="settings-3-line" size={14} />
                        <span>{t('Database settings')}</span>
                      </Button>
                    </div>
                  </Popover>
                </div>
              </div>

              {status?.provider === 'supabase' && tables && !tables.liveConnected && (
                <div className="om-sa-cloud-hitl-banner">
                  <div className="om-sa-cloud-row-copy">
                    <strong>{t('Finish connecting Supabase to load live data')}</strong>
                    <small>{t('Add your Project URL & Anon Key in Settings, push schema or run SQL, then click Refresh to inspect live tables.')}</small>
                  </div>
                  <div className="om-sa-cloud-toolbar-right">
                    {onSendAgentPrompt && (
                      <Button
                        variant="plain"
                        type="button"
                        className="om-sa-cloud-btn om-sa-cloud-btn-primary"
                        onClick={() => onSendAgentPrompt(`Guide me step by step (one step at a time) to connect my Supabase project to ${gameTitle}, initialize the database tables, and refresh live data here.`)}
                      >
                        <RemixIcon name="sparkling-line" size={13} />
                        <span>{t('Guide me in Chat')}</span>
                      </Button>
                    )}
                    <Button
                      variant="plain"
                      type="button"
                      className="om-sa-cloud-btn"
                      onClick={() => {
                        setProviderDraft('supabase');
                        setActiveSection('settings');
                      }}
                    >
                      <span>{t('Open Settings')}</span>
                    </Button>
                  </div>
                </div>
              )}

              <div className="om-sa-cloud-summary-band">
                <div className="om-sa-cloud-summary-stat">
                  <span>{t('Number of requests')}</span>
                  <strong>{usageSummary?.dbRequests ?? 0}</strong>
                </div>
                <div className="om-sa-cloud-summary-stat">
                  <span>{t('Database hours')}</span>
                  <strong>{usageSummary?.dbHours ?? 0} h</strong>
                </div>
              </div>

              <div className="om-sa-cloud-table-pills" role="tablist" aria-label={t('Database tables')}>
                {tableTabs.map(tbl => (
                  <Button
                    key={tbl.key}
                    variant="plain"
                    type="button"
                    role="tab"
                    aria-selected={selectedTable === tbl.key}
                    className="om-sa-cloud-table-pill"
                    data-active={selectedTable === tbl.key || undefined}
                    onClick={() => setSelectedTable(tbl.key)}
                  >
                    <code>{tbl.key}</code>
                    <span>{tbl.rowsCount}</span>
                  </Button>
                ))}
              </div>

              <div className="om-sa-cloud-card">
                <div className="om-sa-cloud-card-head om-sa-cloud-card-head-wrap">
                  <div className="om-sa-cloud-card-title">
                    <strong>{t(activeSchema.label)}</strong>
                    <small>{selectedTable}</small>
                  </div>
                  <div className="om-sa-cloud-toolbar-right">
                    <div className="om-sa-cloud-seg" role="group" aria-label={t('Database inspection mode')}>
                      <Button variant="plain" type="button" className="om-sa-cloud-seg-btn" data-active={databaseSubView === 'table' || undefined} onClick={() => setDatabaseSubView('table')}>
                        <span>{t('Table')}</span>
                      </Button>
                      <Button variant="plain" type="button" className="om-sa-cloud-seg-btn" data-active={databaseSubView === 'schema' || undefined} onClick={() => setDatabaseSubView('schema')}>
                        <span>{t('Schema')}</span>
                      </Button>
                      <Button variant="plain" type="button" className="om-sa-cloud-seg-btn" data-active={databaseSubView === 'json' || undefined} onClick={() => setDatabaseSubView('json')}>
                        <span>{t('JSON')}</span>
                      </Button>
                    </div>
                    {onOpenCodeFile && (
                      <Button variant="plain" type="button" className="om-sa-cloud-btn" onClick={() => onOpenCodeFile(migrationPath)}>
                        <RemixIcon name="code-s-slash-line" size={13} />
                        <span>{t('View SQL')}</span>
                      </Button>
                    )}
                  </div>
                </div>

                {databaseSubView === 'table' && (
                  <>
                    {(activeRawRows.length > 0 || tableSearch.length > 0) && (
                      <div className="om-sa-cloud-search">
                        <RemixIcon name="search-line" size={14} />
                        <input
                          data-panel-search-input
                          value={tableSearch}
                          onChange={e => setTableSearch(e.target.value)}
                          placeholder={t('Filter rows in {table}…', { table: selectedTable })}
                          aria-label={t('Filter table rows')}
                        />
                      </div>
                    )}
                    {filteredTableRows.length === 0 ? (
                      <div className="om-sa-cloud-empty">
                        <RemixIcon name="stack-line" size={22} />
                        <strong>{tableSearch ? t('No matching rows') : t('No rows yet')}</strong>
                        <p className="om-muted">
                          {tableSearch
                            ? t('Try a different filter keyword.')
                            : t('Rows appear as soon as your app writes to this table.')}
                        </p>
                        {!tableSearch && onSendAgentPrompt && (
                          <Button
                            variant="plain"
                            type="button"
                            className="om-sa-cloud-btn"
                            onClick={() => onSendAgentPrompt(`Seed sample records and wire ${selectedTable} read/write flows in ${gameTitle}.`)}
                          >
                            <RemixIcon name="sparkling-line" size={14} />
                            <span>{t('Ask Agent')}</span>
                          </Button>
                        )}
                      </div>
                    ) : (
                      <div className="om-sa-cloud-table-wrap">
                        {selectedTable === 'player_profiles' && (
                          <table className="om-sa-cloud-table">
                            <thead>
                              <tr>
                                <th>{t('Nickname')}</th>
                                <th>{t('Email / Guest ID')}</th>
                                <th>{t('Platform')}</th>
                                <th>{t('Best')}</th>
                                <th>{t('Updated')}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {(filteredTableRows as GameBackendTablesResponse['player_profiles']).map(row => (
                                <tr key={row.id}>
                                  <td><strong>{row.nickname}</strong></td>
                                  <td><code>{row.email || row.id.slice(0, 8)}</code></td>
                                  <td><span className="om-sa-cloud-badge">{row.platform}</span></td>
                                  <td><strong>{row.bestScore}</strong></td>
                                  <td>{formatShortTime(row.updatedAt)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                        {selectedTable === 'game_saves' && (
                          <table className="om-sa-cloud-table">
                            <thead>
                              <tr>
                                <th>{t('Player')}</th>
                                <th>{t('Slot')}</th>
                                <th>{t('Rev')}</th>
                                <th>{t('Progress')}</th>
                                <th>{t('State Fields')}</th>
                                <th>{t('Updated')}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {(filteredTableRows as GameBackendTablesResponse['game_saves']).map(row => {
                                const player = playerById.get(row.userId);
                                const kvPairs = summarizePayloadEntries(row.payload ?? {});
                                return (
                                  <tr key={`${row.userId}:${row.slot}`}>
                                    <td><strong>{player?.nickname ?? row.userId.slice(0, 8)}</strong></td>
                                    <td><code>{row.slot}</code></td>
                                    <td>v{row.revision}</td>
                                    <td>Lv.{row.level} · {row.coins}</td>
                                    <td>
                                      <div className="om-sa-cloud-kv-list">
                                        {kvPairs.length === 0 ? <span className="om-muted">—</span> : kvPairs.map(([k, v]) => (
                                          <span key={k} className="om-sa-cloud-kv-pill"><b>{k}</b>={v}</span>
                                        ))}
                                      </div>
                                    </td>
                                    <td>{formatShortTime(row.updatedAt)}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        )}
                        {selectedTable === 'leaderboard_scores' && (
                          <table className="om-sa-cloud-table">
                            <thead>
                              <tr>
                                <th>#</th>
                                <th>{t('Player')}</th>
                                <th>{t('Score')}</th>
                                <th>{t('Platform')}</th>
                                <th>{t('Submitted')}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {(filteredTableRows as GameBackendTablesResponse['leaderboard_scores']).map(row => (
                                <tr key={row.id}>
                                  <td><strong>#{row.rank}</strong></td>
                                  <td>{row.nickname}</td>
                                  <td><strong>{row.score}</strong></td>
                                  <td><span className="om-sa-cloud-badge">{row.platform}</span></td>
                                  <td>{formatShortTime(row.createdAt)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                        {selectedTable === 'game_runs' && (
                          <table className="om-sa-cloud-table">
                            <thead>
                              <tr>
                                <th>{t('Run ID')}</th>
                                <th>{t('Player')}</th>
                                <th>{t('Status')}</th>
                                <th>{t('Score')}</th>
                                <th>{t('Duration')}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {(filteredTableRows as GameBackendTablesResponse['game_runs']).map(row => (
                                <tr key={row.id}>
                                  <td><code>{row.id.slice(0, 8)}</code></td>
                                  <td>{playerById.get(row.userId)?.nickname ?? row.userId.slice(0, 8)}</td>
                                  <td><span className="om-sa-cloud-badge" data-tone={row.consumedAt ? 'ok' : 'warn'}>{row.consumedAt ? t('Verified') : t('Active')}</span></td>
                                  <td><strong>{row.verifiedScore ?? '—'}</strong></td>
                                  <td>{formatRunDuration(row.startedAt, row.consumedAt)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                        {selectedTable === 'game_rooms' && (
                          <table className="om-sa-cloud-table">
                            <thead>
                              <tr>
                                <th>{t('Room Code')}</th>
                                <th>{t('Host')}</th>
                                <th>{t('Status')}</th>
                                <th>{t('Max Players')}</th>
                                <th>{t('Updated')}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {(filteredTableRows as NonNullable<GameBackendTablesResponse['game_rooms']>).map(row => (
                                <tr key={row.id}>
                                  <td><code>{row.code}</code></td>
                                  <td>{playerById.get(row.hostUserId)?.nickname ?? row.hostUserId.slice(0, 8)}</td>
                                  <td><span className="om-sa-cloud-badge" data-tone={row.status === 'playing' ? 'ok' : 'neutral'}>{row.status}</span></td>
                                  <td>{row.maxPlayers}</td>
                                  <td>{formatShortTime(row.updatedAt)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </div>
                    )}
                  </>
                )}

                {databaseSubView === 'schema' && (
                  <div className="om-sa-cloud-schema-view">
                    <div className="om-sa-cloud-rls-banner">
                      <RemixIcon name="shield-check-line" size={14} />
                      <div>
                        <strong>{t('Row-Level Security Policy')}</strong>
                        <p>{activeSchema.rlsPolicy}</p>
                      </div>
                    </div>
                    <div className="om-sa-cloud-table-wrap">
                      <table className="om-sa-cloud-table">
                        <thead>
                          <tr>
                            <th>{t('Column')}</th>
                            <th>{t('Type')}</th>
                            <th>{t('Constraints')}</th>
                            <th>{t('Purpose')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {activeSchema.columns.map(col => (
                            <tr key={col.name}>
                              <td><code>{col.name}</code></td>
                              <td><code className="om-sa-cloud-col-type">{col.sqlType}</code></td>
                              <td><small>{col.constraint}</small></td>
                              <td>{t(col.purpose)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {tables?.migrationSql && (
                      <div className="om-sa-cloud-sql-block">
                        <div className="om-sa-cloud-sql-head">
                          <small>{migrationPath}</small>
                          <Button variant="plain" type="button" className="om-sa-cloud-btn" onClick={() => void handleCopyText(selectedTable === 'game_rooms' && tables.multiplayerMigrationSql ? tables.multiplayerMigrationSql : tables.migrationSql!)}>
                            <RemixIcon name="file-copy-line" size={13} />
                            <span>{t('Copy SQL')}</span>
                          </Button>
                        </div>
                        <div className="om-sa-cloud-code-frame">
                          <CodeViewer content={selectedTable === 'game_rooms' && tables.multiplayerMigrationSql ? tables.multiplayerMigrationSql : tables.migrationSql} language="sql" compact maxHeight={260} />
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {databaseSubView === 'json' && (
                  <div className="om-sa-cloud-json-view">
                    <div className="om-sa-cloud-code-frame">
                      <CodeViewer content={JSON.stringify(filteredTableRows, null, 2)} language="json" compact maxHeight={320} />
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {activeSection === 'users' && status?.capabilities?.auth === false && renderModuleEnableGate({
            moduleKey: 'auth',
            icon: 'group-line',
            title: 'Add user accounts',
            subtitle: 'Let players sign in with guest, email, or platform login, with a profile for each person.',
            details: 'Enabling Users asks Super Agent to turn on auth in Cloud config via CLI/MCP and wire guest-first login plus lossless account upgrade in GameBridge.',
            prompt: `Enable User Accounts & Auth for ${gameTitle}: update Cloud configuration with auth enabled via Cloud CLI/MCP and wire guest-first sign-in and account upgrade UI.`,
            fallbackPatch: { capabilities: { auth: true } },
          })}

          {activeSection === 'users' && status?.capabilities?.auth !== false && (
            <div className="om-sa-cloud-section">
              <div className="om-sa-cloud-page-head">
                <div>
                  <h2>{t('Users')}</h2>
                  <p className="om-muted">{t('Guest-first lossless upgrade & player directory.')}</p>
                </div>
                <div className="om-sa-cloud-toolbar-right">
                  <IconButton
                    variant="ghost"
                    className="motion-icon-button"
                    aria-label={t('Refresh')}
                    disabled={busy}
                    onClick={() => void refresh(true)}
                    icon={<RemixIcon name="refresh-line" size={15} />}
                  />
                </div>
              </div>

              <div className="om-sa-cloud-card">
                <div className="om-sa-cloud-card-head">
                  <strong>{t('Auth Providers')}</strong>
                  <small className="om-muted">{t('Guest-first lossless upgrade supported')}</small>
                </div>
                <div className="om-sa-cloud-flat-list">
                  {AUTH_PROVIDER_ITEMS.map(item => {
                    const active = status?.authProviders.includes(item.id) ?? false;
                    return (
                      <div key={item.id} className="om-sa-cloud-flat-row">
                        <div className="om-sa-cloud-row-copy">
                          <strong>{t(item.label)}</strong>
                          <small>{t(item.description)}</small>
                        </div>
                        <Toggle
                          label={t(item.label)}
                          checked={active}
                          disabled={busy}
                          onCommit={checked => void handleToggleAuthProvider(item.id, checked)}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="om-sa-cloud-card">
                <div className="om-sa-cloud-card-head om-sa-cloud-card-head-wrap">
                  <strong>{t('Players ({count})', { count: filteredPlayers.length })}</strong>
                  <div className="om-sa-cloud-seg" role="group" aria-label={t('Filter players')}>
                    {(['all', 'guest', 'registered'] as const).map(filterKey => (
                      <Button
                        key={filterKey}
                        variant="plain"
                        type="button"
                        className="om-sa-cloud-seg-btn"
                        data-active={playerFilter === filterKey || undefined}
                        onClick={() => setPlayerFilter(filterKey)}
                      >
                        <span>{t(filterKey === 'all' ? 'All' : filterKey === 'guest' ? 'Guests' : 'Registered')}</span>
                      </Button>
                    ))}
                  </div>
                </div>
                {((tables?.player_profiles?.length ?? 0) > 0 || playerSearch.length > 0) && (
                  <div className="om-sa-cloud-search">
                    <RemixIcon name="search-line" size={14} />
                    <input
                      data-panel-search-input
                      value={playerSearch}
                      onChange={e => setPlayerSearch(e.target.value)}
                      placeholder={t('Search player nickname, email or ID…')}
                      aria-label={t('Search players')}
                    />
                  </div>
                )}
                {filteredPlayers.length === 0 ? (
                  <div className="om-sa-cloud-empty">
                    <RemixIcon name="group-line" size={22} />
                    <strong>{t('No matching players yet.')}</strong>
                    <p className="om-muted">{t('Players appear as soon as someone signs in or starts a guest session.')}</p>
                    {onSendAgentPrompt && (
                      <Button variant="plain" type="button" className="om-sa-cloud-btn" onClick={() => onSendAgentPrompt(`Add sign-up and sign-in modal UI wired to GameBridge auth in ${gameTitle}.`)}>
                        <RemixIcon name="sparkling-line" size={14} />
                        <span>{t('Ask Agent')}</span>
                      </Button>
                    )}
                  </div>
                ) : (
                  <div className="om-sa-cloud-flat-list">
                    {filteredPlayers.map(player => (
                      <div key={player.id} className="om-sa-cloud-flat-row">
                        <div className="om-sa-cloud-row-copy">
                          <strong>{player.nickname}</strong>
                          <small>{player.isAnonymous ? `${t('Guest')} · ${player.id.slice(0, 8)}` : `${player.email} · ${player.id.slice(0, 8)}`}</small>
                        </div>
                        <span className="om-sa-cloud-badge">{t('Best {score}', { score: player.bestScore })}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeSection === 'storage' && status?.capabilities?.storage === false && renderModuleEnableGate({
            moduleKey: 'storage',
            icon: 'folder-3-line',
            title: 'Store files & media',
            subtitle: 'Player avatars, replays, and user-uploaded assets — organized in buckets.',
            details: 'Enabling Storage asks Super Agent to enable Cloud storage buckets via CLI/MCP and wire upload/download helpers.',
            prompt: `Enable Cloud Storage for ${gameTitle}: update Cloud configuration with storage enabled via Cloud CLI/MCP and create an initial assets bucket.`,
            fallbackPatch: { capabilities: { storage: true } },
          })}

          {activeSection === 'storage' && status?.capabilities?.storage !== false && (
            <GameCloudStorageView
              gameId={gameId}
              gameTitle={gameTitle}
              onNotify={onNotify}
              onSendAgentPrompt={onSendAgentPrompt}
              onOpenSecurity={() => setActiveSection('security')}
              onOpenSettings={() => setActiveSection('settings')}
            />
          )}

          {activeSection === 'ai' && (
            <GameCloudAiView
              gameId={gameId}
              status={status}
              busy={busy}
              onNotify={onNotify}
              onSendAgentPrompt={onSendAgentPrompt}
              onUpdateConfig={handleUpdateConfig}
              onOpenIntegrations={() => setActiveSection('agent-integrations')}
            />
          )}

          {(activeSection === 'agent-integrations' || activeSection === 'secrets') && (
            <GameCloudIntegrationsView
              mode={activeSection}
              gameId={gameId}
              status={status}
              onNotify={onNotify}
              onCopy={textToCopy => void handleCopyText(textToCopy)}
            />
          )}

          {activeSection === 'functions' && status?.capabilities?.functions === false && renderModuleEnableGate({
            moduleKey: 'functions',
            icon: 'flashlight-line',
            title: 'Run server-side logic',
            subtitle: 'Verify scores, exchange platform logins, and keep secret logic off the client.',
            details: 'Enabling Edge Functions asks Super Agent to enable server functions via Cloud CLI/MCP and wire verified endpoints.',
            prompt: `Enable Edge Functions for ${gameTitle}: update Cloud configuration with functions enabled via Cloud CLI/MCP and wire server-side score verification.`,
            fallbackPatch: { capabilities: { functions: true } },
          })}

          {activeSection === 'functions' && status?.capabilities?.functions !== false && (
            <div className="om-sa-cloud-section">
              <div className="om-sa-cloud-page-head">
                <div>
                  <h2>{t('Edge functions')}</h2>
                  <p className="om-muted">{t('Deploy edge functions to handle complex business logic with real-time verification.')}</p>
                </div>
                <div className="om-sa-cloud-toolbar-right">
                  <IconButton
                    variant="ghost"
                    className="motion-icon-button"
                    aria-label={t('Refresh')}
                    disabled={busy}
                    onClick={() => void refresh(true)}
                    icon={<RemixIcon name="refresh-line" size={15} />}
                  />
                </div>
              </div>

              <div className="om-sa-cloud-card">
                <div className="om-sa-cloud-card-head">
                  <strong>{t('Server Functions')}</strong>
                  <small className="om-muted">{t('Isolated Edge Functions')}</small>
                </div>
                <div className="om-sa-cloud-flat-list">
                  {SERVER_FUNCTIONS.map(fn => (
                    <div key={fn.slug} className="om-sa-cloud-flat-row">
                      <div className="om-sa-cloud-row-copy">
                        <div className="om-sa-cloud-fn-title">
                          <strong>{fn.slug}</strong>
                          <span className="om-sa-cloud-badge" data-tone={fn.verifyJwt ? 'ok' : 'warn'}>
                            {fn.verifyJwt ? 'JWT' : t('Bridge')}
                          </span>
                        </div>
                        <small>{t(fn.description)}</small>
                      </div>
                      <div className="om-sa-cloud-fn-actions">
                        {fn.slug === 'submit-score-verify' && (
                          <input
                            className="om-sa-cloud-mini-input"
                            type="number"
                            value={testScoreDraft}
                            onChange={e => setTestScoreDraft(e.target.value)}
                            aria-label={t('Test score')}
                          />
                        )}
                        {onOpenCodeFile && (
                          <Button variant="plain" type="button" className="om-sa-cloud-btn" onClick={() => onOpenCodeFile(`backend/supabase/functions/${fn.slug}/index.ts`)}>
                            <span>{t('Code')}</span>
                          </Button>
                        )}
                        <Button variant="plain" type="button" className="om-sa-cloud-btn om-sa-cloud-btn-primary" disabled={invokingSlug === fn.slug} onClick={() => void handleTestInvoke(fn.slug)}>
                          <span>{invokingSlug === fn.slug ? t('Running…') : t('Test Invoke')}</span>
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
                {invokeResult && (
                  <div className="om-sa-cloud-invoke-result">
                    <div className="om-sa-cloud-sql-head">
                      <small>{invokeResult.slug} · HTTP {invokeResult.status} · {invokeResult.durationMs}ms</small>
                    </div>
                    <div className="om-sa-cloud-code-frame">
                      <CodeViewer content={JSON.stringify(invokeResult.result, null, 2)} language="json" compact maxHeight={240} />
                    </div>
                  </div>
                )}
              </div>

              <div className="om-sa-cloud-card">
                <div className="om-sa-cloud-card-head">
                  <strong>{t('Anti-Cheat Verification Rules')}</strong>
                  <Button variant="plain" type="button" className="om-sa-cloud-btn om-sa-cloud-btn-primary" disabled={busy} onClick={() => void handleSaveAntiCheat()}>
                    <span>{t('Update Rules')}</span>
                  </Button>
                </div>
                <div className="om-sa-cloud-card-body">
                  <div className="om-sa-cloud-anti-grid">
                    <label className="om-sa-cloud-field">
                      <span>{t('Min Run Duration (ms)')}</span>
                      <input type="number" min={0} value={minDurationDraft} onChange={e => setMinDurationDraft(e.target.value)} />
                    </label>
                    <label className="om-sa-cloud-field">
                      <span>{t('Max Score / Sec')}</span>
                      <input type="number" min={1} value={maxRateDraft} onChange={e => setMaxRateDraft(e.target.value)} />
                    </label>
                    <label className="om-sa-cloud-field">
                      <span>{t('Max Single Score')}</span>
                      <input type="number" min={1} value={maxScoreDraft} onChange={e => setMaxScoreDraft(e.target.value)} />
                    </label>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeSection === 'security' && (
            <div className="om-sa-cloud-section">
              <div className="om-sa-cloud-page-head">
                <div>
                  <h2>{t('Security')}</h2>
                  <p className="om-muted">{t('Row-level security policies, secret leak scans, and compliance checks.')}</p>
                </div>
                <div className="om-sa-cloud-toolbar-right">
                  <IconButton
                    variant="ghost"
                    className="motion-icon-button"
                    aria-label={t('Refresh')}
                    disabled={busy}
                    onClick={() => void refresh(true)}
                    icon={<RemixIcon name="refresh-line" size={15} />}
                  />
                </div>
              </div>

              {checkReport && (
                <div className="om-sa-cloud-card">
                  <div className="om-sa-cloud-card-head">
                    <strong>{t('Compliance & Security Checks')}</strong>
                    <span className="om-sa-cloud-badge" data-tone={checkReport.ok ? 'ok' : 'warn'}>
                      {checkReport.ok ? t('Ready') : t('Review')}
                    </span>
                  </div>
                  <div className="om-sa-cloud-flat-list">
                    {checkReport.checks.map(chk => (
                      <div key={chk.id} className="om-sa-cloud-flat-row">
                        <div className="om-sa-cloud-row-copy">
                          <div className="om-sa-cloud-check-title">
                            <span className="om-sa-cloud-badge" data-tone={chk.status}>
                              {chk.status === 'pass' ? t('Pass') : chk.status === 'warn' ? t('Warn') : t('Fail')}
                            </span>
                            <strong>{t(chk.label)}</strong>
                          </div>
                          <small>{chk.detail}</small>
                        </div>
                        {chk.fixPrompt && onSendAgentPrompt && (
                          <Button variant="plain" type="button" className="om-sa-cloud-btn" onClick={() => onSendAgentPrompt(chk.fixPrompt!)}>
                            <span>{t('Fix with Agent')}</span>
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {activeSection === 'runtime' && (
            <div className="om-sa-cloud-section">
              <div className="om-sa-cloud-page-head">
                <div>
                  <h2>{t('OS & Runtime')}</h2>
                  <p className="om-muted">{t('Isolated backend workspace, local stack lifecycle, ports, and diagnostics.')}</p>
                </div>
                <div className="om-sa-cloud-toolbar-right">
                  <IconButton
                    variant="ghost"
                    className="motion-icon-button"
                    aria-label={t('Refresh')}
                    disabled={busy}
                    onClick={() => void refresh(true)}
                    icon={<RemixIcon name="refresh-line" size={15} />}
                  />
                </div>
              </div>

              <div className="om-sa-cloud-card">
                <div className="om-sa-cloud-card-head">
                  <strong>{t('Isolated Environment')}</strong>
                  {(() => {
                    const effectiveState = osStatus?.runtimeState ?? status?.runtime?.state ?? 'stopped';
                    const tone = effectiveState === 'running' ? 'ok' : effectiveState === 'prerequisites_missing' ? 'warn' : 'neutral';
                    const label = effectiveState === 'running'
                      ? t('Stack Running')
                      : effectiveState === 'prerequisites_missing'
                        ? t('Setup Required')
                        : t('Stack Stopped');
                    return (
                      <span className="om-sa-cloud-badge" data-tone={tone}>
                        {label}
                      </span>
                    );
                  })()}
                </div>
                <div className="om-sa-cloud-flat-list">
                  <div className="om-sa-cloud-flat-row om-sa-cloud-kv-row">
                    <strong>{t('Project Slug & Workdir')}</strong>
                    <small><code>{osStatus?.projectSlug || status?.projectRef}</code> · <code>{osStatus?.isolationDir || status?.isolationDir || 'backend'}/</code></small>
                  </div>
                  <div className="om-sa-cloud-flat-row om-sa-cloud-kv-row">
                    <strong>{t('Host Runtime')}</strong>
                    <small>Node {osStatus?.nodeVersion ?? '—'} · {osStatus?.platform ?? '—'} ({osStatus?.arch ?? '—'})</small>
                  </div>
                  {osStatus?.ports && (
                    <div className="om-sa-cloud-flat-row om-sa-cloud-kv-row">
                      <strong>{t('Isolated Ports')}</strong>
                      <small>API {osStatus.ports.api} · Postgres {osStatus.ports.db} · Studio {osStatus.ports.studio}</small>
                    </div>
                  )}
                  <div className="om-sa-cloud-flat-row om-sa-cloud-kv-row">
                    <strong>{t('Prerequisites')}</strong>
                    <small>
                      Supabase CLI: {osStatus?.cliInstalled ? t('Installed') : t('Missing')} · Docker: {osStatus?.dockerRunning ? t('Running') : t('Stopped')}
                    </small>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeSection === 'usage' && (
            <div className="om-sa-cloud-section">
              <div className="om-sa-cloud-page-head">
                <div>
                  <h2>{t('Usage')}</h2>
                  <p className="om-muted">{t('Metered requests, storage capacity, Edge calls, MCP invocations, and AI credits.')}</p>
                </div>
                <div className="om-sa-cloud-toolbar-right">
                  <IconButton
                    variant="ghost"
                    className="motion-icon-button"
                    aria-label={t('Refresh')}
                    disabled={busy}
                    onClick={() => void refresh(true)}
                    icon={<RemixIcon name="refresh-line" size={15} />}
                  />
                </div>
              </div>

              <div className="om-sa-cloud-kpi-grid">
                <div className="om-sa-cloud-metric-card">
                  <span className="om-sa-cloud-kpi-label">{t('DB Requests')}</span>
                  <strong className="om-sa-cloud-kpi-value">{usageSummary?.dbRequests ?? 0}</strong>
                </div>
                <div className="om-sa-cloud-metric-card">
                  <span className="om-sa-cloud-kpi-label">{t('Storage Used')}</span>
                  <strong className="om-sa-cloud-kpi-value">{formatBytes(usageSummary?.storageBytes ?? 0)}</strong>
                </div>
                <div className="om-sa-cloud-metric-card">
                  <span className="om-sa-cloud-kpi-label">{t('Function Calls')}</span>
                  <strong className="om-sa-cloud-kpi-value">{usageSummary?.functionCalls ?? 0}</strong>
                </div>
                <div className="om-sa-cloud-metric-card">
                  <span className="om-sa-cloud-kpi-label">{t('MCP Calls')}</span>
                  <strong className="om-sa-cloud-kpi-value">{usageSummary?.mcpCalls ?? 0}</strong>
                </div>
              </div>
            </div>
          )}

          {activeSection === 'settings' && (
            <div className="om-sa-cloud-section">
              <div className="om-sa-cloud-page-head">
                <div>
                  <h2>{t('Settings')}</h2>
                  <p className="om-muted">{t('Provider connections, Supabase BYOK, custom endpoints, and multiplayer transport.')}</p>
                </div>
                <div className="om-sa-cloud-toolbar-right">
                  <IconButton
                    variant="ghost"
                    className="motion-icon-button"
                    aria-label={t('Refresh')}
                    disabled={busy}
                    onClick={() => void refresh(true)}
                    icon={<RemixIcon name="refresh-line" size={15} />}
                  />
                </div>
              </div>

              <div className="om-sa-cloud-card">
                <div className="om-sa-cloud-card-head">
                  <div className="om-sa-cloud-card-title-stack">
                    <strong>{t('Cloud Provider & Connection')}</strong>
                    <small className="om-muted">{t('Switch cleanly between Local Supabase, Remote Supabase BYOK, or your own Custom Cloud.')}</small>
                  </div>
                </div>
                <div className="om-sa-cloud-form">
                  <div className="om-sa-cloud-field">
                    <span>{t('Backend Engine')}</span>
                    <Select
                      label={t('Backend Engine')}
                      value={providerDraft}
                      onCommit={value => setProviderDraft(value as GameBackendProvider)}
                      options={[
                        { value: 'supabase-local', label: t('Local Supabase (Isolated per game)') },
                        { value: 'supabase', label: t('Supabase (Remote BYOK)') },
                        { value: 'custom', label: t('Custom Cloud / Self-Hosted') },
                      ]}
                    />
                  </div>
                  {providerDraft === 'supabase' && (
                    <>
                      <div className="om-sa-cloud-guide" aria-label={t('3-Step Guided Supabase Setup')}>
                        <div className="om-sa-cloud-guide-step" data-done={Boolean(projectUrlDraft.trim() || status?.projectUrl) || undefined}>
                          <span className="om-sa-cloud-guide-num">1</span>
                          <div className="om-sa-cloud-guide-body">
                            <strong>{t('Open your project & click green "Connect" (or Copy URL below the title)')}</strong>
                            <small>{t('In Supabase Project Home, copy the URL shown under your project name, or click the top green Connect → Framework → Step 2 .env.local tab.')}</small>
                            <div className="om-sa-cloud-guide-links">
                              <a className="om-sa-cloud-ext-link" href={supabaseConsoleUrls.projects} target="_blank" rel="noreferrer">
                                <span>{t('Open Supabase Console')}</span>
                                <RemixIcon name="arrow-right-up-line" size={12} />
                              </a>
                              <a className="om-sa-cloud-ext-link" href={supabaseConsoleUrls.newProject} target="_blank" rel="noreferrer">
                                <span>{t('Create New Project')}</span>
                                <RemixIcon name="arrow-right-up-line" size={12} />
                              </a>
                              {supabaseConsoleUrls.projectRef && (
                                <a className="om-sa-cloud-ext-link" href={supabaseConsoleUrls.connectDrawer} target="_blank" rel="noreferrer">
                                  <span>{t('Open Connect Drawer')}</span>
                                  <RemixIcon name="arrow-right-up-line" size={12} />
                                </a>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="om-sa-cloud-guide-step" data-done={Boolean(status?.projectUrl && status?.anonKeyConfigured) || undefined}>
                          <span className="om-sa-cloud-guide-num">2</span>
                          <div className="om-sa-cloud-guide-body">
                            <strong>{t('Paste .env.local snippet once (or fill URL & key below), then Save Connection')}</strong>
                            <small>{t('Accepts Publishable key (NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY / sb_publishable_...) or Legacy anon key (eyJ...). Left sidebar bottom gear ⚙️ opens Project Settings.')}</small>
                            <div className="om-sa-cloud-env-paste-box">
                              <textarea
                                className="om-sa-cloud-env-paste"
                                rows={2}
                                spellCheck={false}
                                aria-label={t('Quick paste Supabase .env.local snippet')}
                                value={envPasteDraft}
                                onChange={e => {
                                  const next = e.target.value;
                                  setEnvPasteDraft(next);
                                  const parsed = parseSupabaseEnvSnippet(next);
                                  if ((parsed.projectUrl && parsed.publicKey) || parsed.rejectedSecret) {
                                    applySupabaseEnvPaste(next, true);
                                  }
                                }}
                                placeholder={'NEXT_PUBLIC_SUPABASE_URL=https://xxxxx.supabase.co\nNEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...'}
                              />
                              <Button
                                variant="plain"
                                type="button"
                                className="om-sa-cloud-btn"
                                disabled={!envPasteDraft.trim()}
                                onClick={() => applySupabaseEnvPaste(envPasteDraft)}
                              >
                                <RemixIcon name="sparkling-line" size={12} />
                                <span>{t('Auto-fill')}</span>
                              </Button>
                            </div>
                          </div>
                        </div>

                        <div className="om-sa-cloud-guide-step" data-done={Boolean(tables?.liveConnected) || undefined}>
                          <span className="om-sa-cloud-guide-num">3</span>
                          <div className="om-sa-cloud-guide-body">
                            <strong>{t('Initialize database tables & verify live data')}</strong>
                            <small>
                              {status?.hasManagementToken
                                ? t('Access Token detected: click Push to Supabase below, then Refresh & Verify.')
                                : t('Run SQL in left sidebar >_ SQL Editor (3rd icon from top) with Copy Schema SQL, or generate a sbp_ token via top-right Avatar → Access Tokens for 1-click push.')}
                            </small>
                            <div className="om-sa-cloud-guide-links">
                              {!status?.hasManagementToken && tables?.migrationSql && (
                                <>
                                  <Button
                                    variant="plain"
                                    type="button"
                                    className="om-sa-cloud-ext-link"
                                    onClick={() => void handleCopyText(tables.migrationSql!)}
                                  >
                                    <RemixIcon name="file-copy-line" size={12} />
                                    <span>{t('Copy Schema SQL')}</span>
                                  </Button>
                                  <a className="om-sa-cloud-ext-link" href={supabaseConsoleUrls.sqlEditor} target="_blank" rel="noreferrer">
                                    <span>{t('Open Supabase SQL Editor')}</span>
                                    <RemixIcon name="arrow-right-up-line" size={12} />
                                  </a>
                                </>
                              )}
                              <Button
                                variant="plain"
                                type="button"
                                className="om-sa-cloud-ext-link"
                                onClick={() => {
                                  setActiveSection('database');
                                  setDatabaseSubPage('sql-editor');
                                }}
                              >
                                <RemixIcon name="code-s-slash-line" size={12} />
                                <span>{t('Open Built-in SQL Editor')}</span>
                              </Button>
                              <Button
                                variant="plain"
                                type="button"
                                className="om-sa-cloud-ext-link"
                                disabled={busy}
                                onClick={() => {
                                  setActiveSection('database');
                                  setDatabaseSubPage('overview');
                                  void refresh(true);
                                }}
                              >
                                <RemixIcon name="refresh-line" size={12} />
                                <span>{t('Refresh & Verify')}</span>
                              </Button>
                            </div>
                          </div>
                        </div>
                      </div>

                      <div className="om-sa-cloud-field">
                        <div className="om-sa-cloud-field-head">
                          <label htmlFor={`cloud-supabase-url-${gameId}`}>{t('Supabase Project URL')}</label>
                          <a className="om-sa-cloud-ext-link" href={supabaseConsoleUrls.connectDrawer} target="_blank" rel="noreferrer">
                            <span>{t('Connect / Data API')}</span>
                            <RemixIcon name="arrow-right-up-line" size={12} />
                          </a>
                        </div>
                        <input
                          id={`cloud-supabase-url-${gameId}`}
                          type="url"
                          value={projectUrlDraft}
                          onChange={e => setProjectUrlDraft(e.target.value)}
                          onPaste={e => {
                            const pasted = e.clipboardData.getData('text');
                            const parsed = parseSupabaseEnvSnippet(pasted);
                            if (pasted.includes('\n') || parsed.publicKey || parsed.rejectedSecret) {
                              e.preventDefault();
                              applySupabaseEnvPaste(pasted, true);
                            }
                          }}
                          placeholder="https://xxxxx.supabase.co"
                        />
                      </div>

                      <div className="om-sa-cloud-field">
                        <div className="om-sa-cloud-field-head">
                          <label htmlFor={`cloud-supabase-key-${gameId}`}>{t('Supabase Publishable / Anon Key')}</label>
                          <a className="om-sa-cloud-ext-link" href={supabaseConsoleUrls.apiKeys} target="_blank" rel="noreferrer">
                            <span>{t('Open API Keys')}</span>
                            <RemixIcon name="arrow-right-up-line" size={12} />
                          </a>
                        </div>
                        <input
                          id={`cloud-supabase-key-${gameId}`}
                          type="password"
                          value={anonKeyDraft}
                          onChange={e => setAnonKeyDraft(e.target.value)}
                          placeholder={status?.anonKeyConfigured ? '•••••••• (configured)' : 'sb_publishable_... or eyJ...'}
                        />
                      </div>

                      <div className="om-sa-cloud-field">
                        <div className="om-sa-cloud-field-head">
                          <label htmlFor={`cloud-supabase-pat-${gameId}`}>{t('Supabase Personal Access Token (optional)')}</label>
                          <a className="om-sa-cloud-ext-link" href={supabaseConsoleUrls.accessTokens} target="_blank" rel="noreferrer">
                            <span>{t('Generate Token')}</span>
                            <RemixIcon name="arrow-right-up-line" size={12} />
                          </a>
                        </div>
                        <input
                          id={`cloud-supabase-pat-${gameId}`}
                          type="password"
                          value={patDraft}
                          onChange={e => setPatDraft(e.target.value)}
                          placeholder={status?.hasManagementToken ? '•••••••• (configured)' : 'sbp_...'}
                        />
                        <small>{t('Recommended: unlocks 1-click schema push, built-in SQL Editor, and live RLS inspection (starts with sbp_).')}</small>
                      </div>
                    </>
                  )}
                  {providerDraft === 'custom' && (
                    <>
                      <label className="om-sa-cloud-field">
                        <span>{t('Custom Cloud API URL')}</span>
                        <input type="url" value={customApiUrlDraft} onChange={e => setCustomApiUrlDraft(e.target.value)} placeholder="https://api.example.com" />
                      </label>
                      <label className="om-sa-cloud-field">
                        <span>{t('Custom Realtime / WebSocket URL (optional)')}</span>
                        <input type="url" value={customRealtimeUrlDraft} onChange={e => setCustomRealtimeUrlDraft(e.target.value)} placeholder="wss://realtime.example.com" />
                      </label>
                      <label className="om-sa-cloud-field">
                        <span>{t('Custom Cloud API Key (optional)')}</span>
                        <input type="password" value={customApiKeyDraft} onChange={e => setCustomApiKeyDraft(e.target.value)} placeholder={status?.custom?.apiKey ? '•••••••• (configured)' : 'token...'} />
                      </label>
                    </>
                  )}
                </div>
                <div className="om-sa-cloud-conn-actions">
                  <Button variant="plain" type="button" className="om-sa-cloud-btn om-sa-cloud-btn-primary" disabled={busy} onClick={() => void handleSaveConnection()}>
                    <span>{t('Save Connection')}</span>
                  </Button>
                  {providerDraft === 'supabase' && (
                    <Button variant="plain" type="button" className="om-sa-cloud-btn" disabled={busy || !status?.projectUrl} onClick={() => void handlePushSupabase()}>
                      <span>{t('Push to Supabase')}</span>
                    </Button>
                  )}
                  {providerDraft === 'supabase' && onSendAgentPrompt && (
                    <Button
                      variant="plain"
                      type="button"
                      className="om-sa-cloud-btn"
                      disabled={busy}
                      onClick={() => onSendAgentPrompt(`Read docs/supabase-cloud-setup.md, open https://supabase.com/dashboard/projects in Studio's Browser tab if helpful, and guide me one foolproof step at a time using Supabase's green Connect → Framework → .env.local flow (plus Quick Paste auto-fill) to connect and initialize ${gameTitle}.`)}
                    >
                      <RemixIcon name="sparkling-line" size={13} />
                      <span>{t('Guide me in Chat')}</span>
                    </Button>
                  )}
                </div>
              </div>

              <div className="om-sa-cloud-card">
                <div className="om-sa-cloud-card-head">
                  <div className="om-sa-cloud-card-title-stack">
                    <strong>{t('Multiplayer Room Transport')}</strong>
                    <small className="om-muted">{t('Matchmaking rooms, presence sync & authoritative state channel')}</small>
                  </div>
                  <Toggle
                    label={t('Enable Multiplayer Transport')}
                    checked={multiplayerEnabledDraft}
                    disabled={busy}
                    onCommit={checked => setMultiplayerEnabledDraft(checked)}
                  />
                </div>
                <div className="om-sa-cloud-form">
                  <div className="om-sa-cloud-two-col-asymmetric">
                    <div className="om-sa-cloud-field">
                      <span>{t('Transport Mode')}</span>
                      <Select
                        label={t('Multiplayer Transport')}
                        value={multiplayerTransportDraft}
                        onCommit={value => setMultiplayerTransportDraft(value as GameMultiplayerTransport)}
                        options={[
                          { value: 'none', label: t('Disabled') },
                          { value: 'supabase-realtime', label: t('Supabase Realtime (Phoenix Channels + game_rooms)') },
                          { value: 'openmotion-ws', label: t('OpenMotion Room WebSocket (/rooms/:id)') },
                          { value: 'custom-ws', label: t('Custom WebSocket Server') },
                        ]}
                      />
                    </div>
                    <label className="om-sa-cloud-field">
                      <span>{t('Max Players per Room')}</span>
                      <input type="number" min={2} max={32} value={multiplayerMaxPlayersDraft} onChange={e => setMultiplayerMaxPlayersDraft(e.target.value)} />
                    </label>
                  </div>
                  {multiplayerTransportDraft === 'custom-ws' && (
                    <label className="om-sa-cloud-field">
                      <span>{t('Custom WebSocket URL')}</span>
                      <input type="url" value={multiplayerRoomUrlDraft} onChange={e => setMultiplayerRoomUrlDraft(e.target.value)} placeholder="wss://rooms.example.com" />
                    </label>
                  )}
                </div>
                <div className="om-sa-cloud-conn-actions">
                  <Button variant="plain" type="button" className="om-sa-cloud-btn om-sa-cloud-btn-primary" disabled={busy} onClick={() => void handleSaveMultiplayer()}>
                    <span>{t('Save Multiplayer Config')}</span>
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
