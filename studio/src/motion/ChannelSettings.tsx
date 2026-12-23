import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type {
  ChannelCreateInput,
  ChannelCredentialsInput,
  ChannelPairingRecord,
  ChannelPlatform,
  ChannelSummary,
  ChannelTestResult,
  ChannelUpdateInput,
} from '../../../shared/channels';
import { gatewayRequest, type CloudApiError } from './gatewayClient';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { StudioToastViewport } from '../components/StudioToastViewport';
import { useToast } from '../hooks/useToast';
import { useVisibilityPolling } from '../hooks/useVisibilityPolling';
import { ChannelPlatformIcon, ChannelsHubIcon } from './ChannelPlatformIcon';
import { PersonalAgentPanel } from './PersonalAgentPanel';
import { ChannelEditorForm } from './channels/ChannelEditorForm';
import { ChannelSavedCard } from './channels/ChannelSavedCard';
import {
  CLOUD_PLATFORM_BY_ID,
  CLOUD_PLATFORM_SPECS,
  createEmptyForm,
  formFromChannel,
  isSupportedPlatform,
  type ChannelFormState,
  type ChannelsListResponse,
  type PairingsResponse,
} from './channels/channelSettingsConfig';
import './channelSettings.css';

export type ChannelSettingsProps = {
  view?: 'channels' | 'personal-agent';
  onNavigateView?: (nextView: 'channels' | 'personal-agent') => void;
};

type ErrorMeta = { code?: string; httpStatus?: number };

type PairingDeepLink = {
  channelId: string | null;
  pairingCode: string | null;
};

function readPairingDeepLink(): PairingDeepLink {
  if (typeof window === 'undefined') return { channelId: null, pairingCode: null };
  const params = new URLSearchParams(window.location.search);
  const channelId = params.get('channelId')?.trim() || null;
  const pairingCode = params.get('pairingCode')?.trim().toUpperCase() || null;
  return { channelId, pairingCode };
}

function extractErrorMeta(err: unknown): ErrorMeta | null {
  if (!err || typeof err !== 'object') return null;
  const apiErr = err as CloudApiError;
  const code = apiErr.errorCode ?? apiErr.code;
  const httpStatus = typeof apiErr.status === 'number' ? apiErr.status : undefined;
  if (!code && httpStatus === undefined) return null;
  return { ...(code ? { code } : {}), ...(httpStatus !== undefined ? { httpStatus } : {}) };
}

export function ChannelSettings({ view = 'channels', onNavigateView }: ChannelSettingsProps = {}) {
  const { t } = useI18n();
  const toast = useToast();

  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<ChannelFormState>(() => createEmptyForm('feishu'));
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, boolean>>({});
  const [testingDraft, setTestingDraft] = useState(false);
  const [testResult, setTestResult] = useState<ChannelTestResult | null>(null);
  const [testErrorMeta, setTestErrorMeta] = useState<ErrorMeta | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formErrorMeta, setFormErrorMeta] = useState<ErrorMeta | null>(null);
  const [savedTestErrors, setSavedTestErrors] = useState<
    Record<string, { message: string; code?: string; httpStatus?: number }>
  >({});

  const [busyChannelId, setBusyChannelId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [pairingsChannelId, setPairingsChannelId] = useState<string | null>(null);
  const [pairings, setPairings] = useState<ChannelPairingRecord[]>([]);
  const [pairingsLoading, setPairingsLoading] = useState(false);
  const [pairingsError, setPairingsError] = useState<string | null>(null);
  const [decidingPairingId, setDecidingPairingId] = useState<string | null>(null);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [lastInviteCode, setLastInviteCode] = useState<string | null>(null);
  const [pairingDeepLink, setPairingDeepLink] = useState<PairingDeepLink>(readPairingDeepLink);
  const deepLinkHandledRef = useRef(false);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadChannels = useCallback(
    async (opts?: { silent?: boolean; signal?: AbortSignal; throwOnError?: boolean }) => {
      if (!opts?.silent) {
        setLoading(true);
        setLoadError(null);
      }
      try {
        const data = await gatewayRequest<ChannelsListResponse>(
          'channels',
          'GET',
          undefined,
          opts?.signal ? { signal: opts.signal } : undefined,
        );
        if (!mountedRef.current || opts?.signal?.aborted) return;
        const list = Array.isArray(data?.channels)
          ? data.channels.filter((item) => isSupportedPlatform(item.platform))
          : [];
        setChannels(list);
        setLoadError(null);
      } catch (err) {
        if (!mountedRef.current || opts?.signal?.aborted) return;
        if (!opts?.silent) {
          setLoadError(err instanceof Error ? err.message : t('Could not load channels.'));
        }
        if (opts?.throwOnError) {
          throw err;
        }
      } finally {
        if (mountedRef.current && !opts?.silent) setLoading(false);
      }
    },
    [t],
  );

  useEffect(() => {
    void loadChannels();
  }, [loadChannels]);

  const hasEnabledChannel = useMemo(() => channels.some((item) => item.enabled), [channels]);
  const pollChannels = useCallback(
    (signal: AbortSignal) => loadChannels({ silent: true, signal, throwOnError: true }),
    [loadChannels],
  );
  useVisibilityPolling(pollChannels, {
    intervalMs: 15_000,
    enabled: hasEnabledChannel && view === 'channels',
    immediate: false,
  });

  const loadPairings = useCallback(async (channelId: string) => {
    setPairingsLoading(true);
    setPairingsError(null);
    try {
      const res = await gatewayRequest<PairingsResponse>(`channels/${encodeURIComponent(channelId)}/pairings`, 'GET');
      if (!mountedRef.current) return;
      setPairings(Array.isArray(res?.pairings) ? res.pairings : []);
    } catch (err) {
      if (!mountedRef.current) return;
      setPairingsError(err instanceof Error ? err.message : t('Could not load pairing requests.'));
    } finally {
      if (mountedRef.current) setPairingsLoading(false);
    }
  }, [t]);

  const matchedDeepLinkChannel = useMemo(() => {
    if (!pairingDeepLink.channelId && !pairingDeepLink.pairingCode) return null;
    if (pairingDeepLink.channelId) {
      return channels.find((item) => item.id === pairingDeepLink.channelId) ?? null;
    }
    return channels.length === 1 ? channels[0] ?? null : null;
  }, [channels, pairingDeepLink.channelId, pairingDeepLink.pairingCode]);

  useEffect(() => {
    if (loading || loadError || view !== 'channels' || deepLinkHandledRef.current) return;
    if (!pairingDeepLink.channelId && !pairingDeepLink.pairingCode) return;
    deepLinkHandledRef.current = true;
    if (matchedDeepLinkChannel) {
      setPairingsChannelId(matchedDeepLinkChannel.id);
      setLastInviteCode(null);
      void loadPairings(matchedDeepLinkChannel.id);
    }
  }, [loading, loadError, view, pairingDeepLink, matchedDeepLinkChannel, loadPairings]);

  const dismissPairingDeepLink = useCallback(() => {
    setPairingDeepLink({ channelId: null, pairingCode: null });
  }, []);

  const openCreateForm = useCallback((platform: ChannelPlatform) => {
    setForm(createEmptyForm(platform));
    setRevealedSecrets({});
    setTestResult(null);
    setTestErrorMeta(null);
    setFormError(null);
    setFormErrorMeta(null);
    setFormOpen(true);
  }, []);

  const openEditForm = useCallback((channel: ChannelSummary) => {
    setForm(formFromChannel(channel));
    setRevealedSecrets({});
    setTestResult(null);
    setTestErrorMeta(null);
    setFormError(null);
    setFormErrorMeta(null);
    setFormOpen(true);
  }, []);

  const closeForm = useCallback(() => {
    setFormOpen(false);
    setFormError(null);
    setFormErrorMeta(null);
    setTestResult(null);
    setTestErrorMeta(null);
  }, []);

  const activeSpec = CLOUD_PLATFORM_BY_ID[form.platform];
  const editingChannel = useMemo(
    () => (form.editingId ? channels.find((item) => item.id === form.editingId) ?? null : null),
    [channels, form.editingId],
  );

  const buildCleanedCredentials = useCallback((): ChannelCredentialsInput => {
    const out: ChannelCredentialsInput = {};
    for (const field of activeSpec.fields) {
      const value = (form.credentials[field.key] ?? '').trim();
      if (value) out[field.key] = value;
    }
    return out;
  }, [activeSpec.fields, form.credentials]);

  const buildConfigPayload = useCallback(() => ({
    ...(form.platform === 'feishu' ? { domain: form.feishuDomain } : {}),
    accessPolicy: form.accessPolicy,
    groupRequireMention: form.groupRequireMention,
    allowWebDeploy: form.allowWebDeploy,
  }), [form.platform, form.feishuDomain, form.accessPolicy, form.groupRequireMention, form.allowWebDeploy]);

  const handleTestDraft = async () => {
    setTestingDraft(true);
    setTestResult(null);
    setTestErrorMeta(null);
    setFormError(null);
    setFormErrorMeta(null);
    try {
      const result = await gatewayRequest<ChannelTestResult>('channels/test', 'POST', {
        platform: form.platform,
        name: form.name.trim() || activeSpec.name,
        transport: activeSpec.transport,
        config: buildConfigPayload(),
        credentials: buildCleanedCredentials(),
        ...(form.editingId ? { channelId: form.editingId } : {}),
      });
      if (!mountedRef.current) return;
      setTestResult(result);
      if (result.ok) {
        toast.showToast(result.message || t('Connection verified'), 'info');
      } else if (result.errorCode) {
        setTestErrorMeta({ code: result.errorCode });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setTestErrorMeta(extractErrorMeta(err));
      setTestResult({
        ok: false,
        error: err instanceof Error ? err.message : t('Connection test failed.'),
      });
    } finally {
      if (mountedRef.current) setTestingDraft(false);
    }
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setFormError(null);
    setFormErrorMeta(null);
    try {
      const credentials = buildCleanedCredentials();
      const config = buildConfigPayload();
      if (form.editingId) {
        const patch: ChannelUpdateInput = {
          name: form.name.trim() || activeSpec.name,
          enabled: form.enabled,
          transport: activeSpec.transport,
          ...(Object.keys(credentials).length > 0 ? { credentials } : {}),
          config,
        };
        await gatewayRequest<{ channel?: ChannelSummary }>(
          `channels/${encodeURIComponent(form.editingId)}`,
          'PATCH',
          patch,
        );
      } else {
        const missing = activeSpec.fields.filter((field) => !credentials[field.key]);
        if (missing.length > 0) {
          setFormError(t('Please enter all required credentials.'));
          setSaving(false);
          return;
        }
        const payload: ChannelCreateInput = {
          platform: form.platform,
          name: form.name.trim() || activeSpec.name,
          enabled: form.enabled,
          transport: activeSpec.transport,
          credentials,
          config,
        };
        await gatewayRequest<{ channel?: ChannelSummary }>('channels', 'POST', payload);
      }
      if (!mountedRef.current) return;
      toast.showToast(t('Channel saved'), 'info');
      setFormOpen(false);
      await loadChannels({ silent: true });
    } catch (err) {
      if (!mountedRef.current) return;
      setFormErrorMeta(extractErrorMeta(err));
      setFormError(err instanceof Error ? err.message : t('Could not save channel.'));
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const handleToggleEnabled = async (channel: ChannelSummary, enabled: boolean) => {
    setBusyChannelId(channel.id);
    try {
      const res = await gatewayRequest<{ channel?: ChannelSummary } | ChannelSummary>(
        `channels/${encodeURIComponent(channel.id)}`,
        'PATCH',
        { enabled },
      );
      if (!mountedRef.current) return;
      const updated = 'channel' in res && res.channel ? res.channel : (res as ChannelSummary);
      if (updated && typeof updated.id === 'string') {
        setChannels((prev) => prev.map((item) => (item.id === channel.id ? updated : item)));
      } else {
        await loadChannels({ silent: true });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      toast.showToast(err instanceof Error ? err.message : t('Could not update channel.'), 'error');
    } finally {
      if (mountedRef.current) setBusyChannelId(null);
    }
  };

  const handleTestSaved = async (channel: ChannelSummary) => {
    setBusyChannelId(channel.id);
    try {
      const result = await gatewayRequest<ChannelTestResult>(
        `channels/${encodeURIComponent(channel.id)}/test`,
        'POST',
        {},
      );
      if (!mountedRef.current) return;
      if (result.ok) {
        setSavedTestErrors((prev) => {
          if (!prev[channel.id]) return prev;
          const next = { ...prev };
          delete next[channel.id];
          return next;
        });
      } else {
        setSavedTestErrors((prev) => ({
          ...prev,
          [channel.id]: {
            message: result.error || result.message || t('Connection test failed.'),
            ...(result.errorCode ? { code: result.errorCode } : {}),
          },
        }));
      }
      toast.showToast(
        result.ok
          ? (result.message || t('Connection verified'))
          : (result.error || result.message || t('Connection test failed.')),
        result.ok ? 'info' : 'error',
      );
      await loadChannels({ silent: true });
    } catch (err) {
      if (!mountedRef.current) return;
      const message = err instanceof Error ? err.message : t('Connection test failed.');
      const meta = extractErrorMeta(err);
      setSavedTestErrors((prev) => ({
        ...prev,
        [channel.id]: { message, ...meta },
      }));
      toast.showToast(message, 'error');
    } finally {
      if (mountedRef.current) setBusyChannelId(null);
    }
  };

  const handleConfirmDelete = async (channel: ChannelSummary) => {
    setBusyChannelId(channel.id);
    try {
      await gatewayRequest(`channels/${encodeURIComponent(channel.id)}`, 'DELETE');
      if (!mountedRef.current) return;
      setChannels((prev) => prev.filter((item) => item.id !== channel.id));
      setConfirmDeleteId(null);
      if (pairingsChannelId === channel.id) {
        setPairingsChannelId(null);
        setPairings([]);
      }
      if (form.editingId === channel.id) {
        setFormOpen(false);
      }
      toast.showToast(t('Channel removed'), 'info');
    } catch (err) {
      if (!mountedRef.current) return;
      toast.showToast(err instanceof Error ? err.message : t('Could not remove channel.'), 'error');
    } finally {
      if (mountedRef.current) setBusyChannelId(null);
    }
  };

  const handleTogglePairings = async (channelId: string) => {
    if (pairingsChannelId === channelId) {
      setPairingsChannelId(null);
      setPairings([]);
      setLastInviteCode(null);
      return;
    }
    setPairingsChannelId(channelId);
    setLastInviteCode(null);
    await loadPairings(channelId);
  };

  const handleCreateInvite = async (channelId: string) => {
    setCreatingInvite(true);
    try {
      const created = await gatewayRequest<{ pairing?: ChannelPairingRecord; joinCommand?: string; code?: string }>(
        `channels/${encodeURIComponent(channelId)}/pairings/invite`,
        'POST',
        {},
      );
      if (!mountedRef.current) return;
      const command = created.joinCommand
        || (created.pairing?.code ? `/claim ${created.pairing.code}` : (created.code ? `/claim ${created.code}` : null));
      setLastInviteCode(command);
      toast.showToast(t('Invite code created'), 'info');
      await loadPairings(channelId);
    } catch (err) {
      if (!mountedRef.current) return;
      toast.showToast(err instanceof Error ? err.message : t('Could not create invite code.'), 'error');
    } finally {
      if (mountedRef.current) setCreatingInvite(false);
    }
  };

  const handleDecidePairing = async (channelId: string, pairingId: string, approved: boolean) => {
    setDecidingPairingId(pairingId);
    try {
      await gatewayRequest<ChannelPairingRecord>(
        `channels/${encodeURIComponent(channelId)}/pairings/${encodeURIComponent(pairingId)}/decide`,
        'POST',
        { approved },
      );
      if (!mountedRef.current) return;
      toast.showToast(approved ? t('Pairing approved') : t('Pairing rejected'), 'info');
      const decided = pairings.find((item) => item.id === pairingId);
      if (
        decided
        && pairingDeepLink.pairingCode
        && decided.code.toUpperCase() === pairingDeepLink.pairingCode
      ) {
        setPairingDeepLink({ channelId: null, pairingCode: null });
      }
      await Promise.all([loadPairings(channelId), loadChannels({ silent: true })]);
    } catch (err) {
      if (!mountedRef.current) return;
      toast.showToast(err instanceof Error ? err.message : t('Could not update request.'), 'error');
    } finally {
      if (mountedRef.current) setDecidingPairingId(null);
    }
  };

  const handleCopyText = async (text: string, feedback: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.showToast(feedback, 'info');
    } catch {
      toast.showToast(t('Copy failed'), 'error');
    }
  };

  if (view === 'personal-agent') {
    return (
      <div className="om-channels-page" data-view="personal-agent">
        <PersonalAgentPanel
          channels={channels}
          onOpenChannels={() => onNavigateView?.('channels')}
          onConnectPlatform={(platform) => {
            openCreateForm(platform);
            onNavigateView?.('channels');
          }}
        />
        <StudioToastViewport {...toast} />
      </div>
    );
  }

  return (
    <div className="om-settings-page om-channels-page" data-view="channels">
      <header className="om-channels-header">
        <div className="om-channels-header-lead">
          <span className="om-channels-hub-badge" aria-hidden="true">
            <ChannelsHubIcon size={20} />
          </span>
          <div className="om-channels-header-copy">
            <h1 className="om-title">{t('Channels')}</h1>
            <p className="om-muted">
              {t('Connect Feishu, Discord, or Slack bots over cloud long connections — no public webhook URL required.')}
            </p>
          </div>
        </div>
        <div className="om-channels-header-actions">
          <Button
            variant="plain"
            type="button"
            className="om-channels-tonal-btn"
            disabled={loading}
            onClick={() => void loadChannels()}
          >
            <RemixIcon name="refresh-line" size={14} />
            <span>{t('Refresh now')}</span>
          </Button>
        </div>
      </header>

      {!loading && !loadError && pairingDeepLink.pairingCode && (
        <section
          className="om-channels-pairing-handoff"
          role="status"
          data-matched={matchedDeepLinkChannel ? 'true' : 'false'}
          aria-label={t('Pairing code guidance')}
        >
          <div className="om-channels-guide-item">
            <span className="om-channels-guide-icon" aria-hidden="true">
              <RemixIcon name={matchedDeepLinkChannel ? 'key-2-line' : 'information-line'} size={15} />
            </span>
            <div className="om-channels-guide-copy">
              <strong>
                {matchedDeepLinkChannel
                  ? t('Ready to approve pairing code {code}', { code: pairingDeepLink.pairingCode })
                  : t('Pairing code {code} belongs to another workspace', { code: pairingDeepLink.pairingCode })}
              </strong>
              <p>
                {matchedDeepLinkChannel
                  ? t('Opened Pairings for "{name}" below. Match code {code} and click Approve to unlock chat.', {
                      name: matchedDeepLinkChannel.name,
                      code: pairingDeepLink.pairingCode,
                    })
                  : t('Ask the admin who configured this bot to approve {code}, or connect your own bot below to set up your own Odi.', {
                      code: pairingDeepLink.pairingCode,
                    })}
              </p>
            </div>
            <Button
              variant="plain"
              type="button"
              className="om-channels-tonal-btn om-channels-handoff-dismiss"
              onClick={dismissPairingDeepLink}
            >
              {t('Dismiss')}
            </Button>
          </div>
        </section>
      )}

      <section className="om-channels-guide-banner" aria-label={t('Pairing & workspace binding')}>
        <div className="om-channels-guide-item">
          <span className="om-channels-guide-icon" aria-hidden="true">
            <RemixIcon name="shield-check-line" size={15} />
          </span>
          <div className="om-channels-guide-copy">
            <strong>{t('First DM pairing (/claim)')}</strong>
            <p>
              {t('Approve the first DM pairing code with /claim. In group chats, mention @Bot to bind the workspace and charge its quota.')}
            </p>
          </div>
        </div>
      </section>

      <section className="om-channels-section" aria-label={t('Add channel')}>
        <div className="om-channels-section-head">
          <h2 className="om-subtitle">{t('Supported cloud channels')}</h2>
        </div>
        <div className="om-channel-catalog-grid">
          {CLOUD_PLATFORM_SPECS.map((spec) => {
            const existingCount = channels.filter((item) => item.platform === spec.id).length;
            return (
              <article key={spec.id} className="om-channel-catalog-card" data-platform={spec.id}>
                <div className="om-channel-catalog-head">
                  <ChannelPlatformIcon platform={spec.id} size={20} badge badgeSize={36} />
                  <div className="om-channel-catalog-title">
                    <h3>{spec.name}</h3>
                    <span className="om-channel-transport-pill">{t(spec.transportLabel)}</span>
                  </div>
                </div>
                <p className="om-channel-catalog-desc">{t(spec.summary)}</p>
                <div className="om-channel-catalog-foot">
                  <span className="om-channel-count-meta">
                    {existingCount > 0
                      ? t('{count} connected', { count: existingCount })
                      : t('Not connected')}
                  </span>
                  <Button
                    variant="plain"
                    type="button"
                    className="om-channels-primary-btn"
                    onClick={() => openCreateForm(spec.id)}
                  >
                    <RemixIcon name="add-line" size={14} />
                    <span>{t('Connect {name}', { name: spec.name })}</span>
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {formOpen && (
        <ChannelEditorForm
          form={form}
          setForm={setForm}
          activeSpec={activeSpec}
          editingChannel={editingChannel}
          revealedSecrets={revealedSecrets}
          setRevealedSecrets={setRevealedSecrets}
          testingDraft={testingDraft}
          testResult={testResult}
          setTestResult={setTestResult}
          saving={saving}
          formError={formError}
          formErrorMeta={formErrorMeta}
          testErrorMeta={testErrorMeta}
          setFormError={setFormError}
          onClose={closeForm}
          onSave={handleSave}
          onTestDraft={handleTestDraft}
          onCopyText={handleCopyText}
        />
      )}

      <section className="om-channels-section" aria-label={t('Connected channels')}>
        <div className="om-channels-section-head">
          <h2 className="om-subtitle">{t('Connected channels')}</h2>
          {channels.length > 0 && <span className="om-channel-count-meta">{channels.length}</span>}
        </div>

        {loading && channels.length === 0 ? (
          <div className="om-channels-empty" role="status">
            <span>{t('Loading channels…')}</span>
          </div>
        ) : loadError ? (
          <div className="om-channel-feedback" role="alert" data-tone="error">
            <RemixIcon name="error-warning-line" size={15} />
            <p>{loadError}</p>
            <Button variant="plain" type="button" className="om-channels-tonal-btn" onClick={() => void loadChannels()}>
              {t('Retry')}
            </Button>
          </div>
        ) : channels.length === 0 ? (
          <div className="om-channels-empty">
            <p>{t('No channels connected yet. Pick Feishu, Discord, or Slack above to get started.')}</p>
          </div>
        ) : (
          <div className="om-channel-saved-list">
            {channels.map((channel) => (
              <ChannelSavedCard
                key={channel.id}
                channel={channel}
                busy={busyChannelId === channel.id}
                savedTestError={savedTestErrors[channel.id] ?? null}
                pairingsOpen={pairingsChannelId === channel.id}
                highlightedPairingCode={
                  pairingsChannelId === channel.id ? pairingDeepLink.pairingCode : null
                }
                confirmingDelete={confirmDeleteId === channel.id}
                pairings={pairings}
                pairingsLoading={pairingsLoading}
                pairingsError={pairingsError}
                decidingPairingId={decidingPairingId}
                creatingInvite={creatingInvite}
                lastInviteCode={lastInviteCode}
                onToggleEnabled={handleToggleEnabled}
                onTestSaved={handleTestSaved}
                onTogglePairings={handleTogglePairings}
                onOpenEdit={openEditForm}
                onRequestDelete={setConfirmDeleteId}
                onCancelDelete={() => setConfirmDeleteId(null)}
                onConfirmDelete={handleConfirmDelete}
                onCreateInvite={handleCreateInvite}
                onDecidePairing={handleDecidePairing}
                onCopyText={handleCopyText}
              />
            ))}
          </div>
        )}
      </section>

      <StudioToastViewport {...toast} />
    </div>
  );
}
