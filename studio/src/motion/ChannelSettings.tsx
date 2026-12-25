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
import { isOdSilentSignInPending, useOdSilentSignInPending } from './odSilentSignIn';
import { isPrivateAccountSignOutDispatch, subscribePrivateAccountChanged } from './swrCache';
import { StudioToastViewport } from '../components/StudioToastViewport';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { useDialogBehavior } from '../components/ui/useDialogBehavior';
import { useToast } from '../hooks/useToast';
import { useVisibilityPolling } from '../hooks/useVisibilityPolling';
import { isKnownCloudGuest } from '../utils/cloudRuntime';
import { ChannelSettingsLayout } from './ChannelSettingsLayout';
import { ChannelPlatformIcon } from './ChannelPlatformIcon';
import { ChannelEditorForm } from './channels/ChannelEditorForm';
import { ChannelSavedCard } from './channels/ChannelSavedCard';
import {
  CLOUD_PLATFORM_BY_ID,
  CLOUD_PLATFORM_SPECS,
  createEmptyForm,
  extractChannelErrorMeta,
  formatChannelErrorToastMessage,
  formatChannelTestSuccessMessage,
  formFromChannel,
  isChannelAuthRequiredError,
  isSupportedPlatform,
  pruneRecoveredSavedTestErrors,
  startChannelSignIn,
  type ChannelErrorMeta,
  type ChannelFormState,
  type ChannelsListResponse,
  type PairingsResponse,
  type SavedTestErrorEntry,
} from './channels/channelSettingsConfig';
import './channelSettings.css';
export type ChannelSettingsProps = {
  view?: 'channels' | 'personal-agent';
  onNavigateView?: (nextView: 'channels' | 'personal-agent') => void;
  onSignIn?: () => void;
};
export function ChannelSettings({ view = 'channels', onSignIn }: ChannelSettingsProps = {}) {
  const { t, locale } = useI18n();
  const toast = useToast();
  const silentSignInPending = useOdSilentSignInPending();
  const initialGuest = isKnownCloudGuest() && !isOdSilentSignInPending();
  const [channelsModalOpen, setChannelsModalOpen] = useState(false);
  const [selectedPlatform, setSelectedPlatform] = useState<ChannelPlatform>('feishu');
  const channelsModalRef = useRef<HTMLDivElement | null>(null);
  const editorContainerRef = useRef<HTMLDivElement | null>(null);
  const [editorScrollSeq, setEditorScrollSeq] = useState(0);
  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const [loading, setLoading] = useState(!initialGuest);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [authRequired, setAuthRequired] = useState(initialGuest);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<ChannelFormState>(() => createEmptyForm('feishu'));
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, boolean>>({});
  const [testingDraft, setTestingDraft] = useState(false);
  const [testResult, setTestResult] = useState<ChannelTestResult | null>(null);
  const [testErrorMeta, setTestErrorMeta] = useState<ChannelErrorMeta | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formErrorMeta, setFormErrorMeta] = useState<ChannelErrorMeta | null>(null);
  const [savedTestErrors, setSavedTestErrors] = useState<Record<string, SavedTestErrorEntry>>({});
  const [busyChannelId, setBusyChannelId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [pairingsChannelId, setPairingsChannelId] = useState<string | null>(null);
  const [pairings, setPairings] = useState<ChannelPairingRecord[]>([]);
  const [pairingsLoading, setPairingsLoading] = useState(false);
  const [pairingsError, setPairingsError] = useState<string | null>(null);
  const [decidingPairingId, setDecidingPairingId] = useState<string | null>(null);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [lastInviteCode, setLastInviteCode] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const editingIdRef = useRef<string | undefined>(form.editingId);
  editingIdRef.current = form.editingId;
  const abortInflightLoad = useCallback(() => {
    loadSeqRef.current += 1;
    if (loadAbortRef.current) {
      loadAbortRef.current.abort();
      loadAbortRef.current = null;
    }
  }, []);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortInflightLoad();
    };
  }, [abortInflightLoad]);
  const clearSavedTestError = useCallback((channelId: string) => {
    setSavedTestErrors((prev) => {
      if (!prev[channelId]) return prev;
      const next = { ...prev };
      delete next[channelId];
      return next;
    });
  }, []);
  const reportSavedTestFailure = useCallback(
    (channel: ChannelSummary, message: string, meta?: ChannelErrorMeta | null) => {
      setSavedTestErrors((prev) => ({
        ...prev,
        [channel.id]: { message, ...meta, channelStatus: channel.status, channelUpdatedAt: channel.updatedAt, channelLastConnectedAt: channel.lastConnectedAt },
      }));
      toast.showToast(
        formatChannelErrorToastMessage({ platform: channel.platform, locale, rawMessage: message, code: meta?.code, httpStatus: meta?.httpStatus, fallback: t('Connection test failed.') }),
        'error',
        'feedback',
      );
    },
    [locale, t, toast],
  );
  useEffect(() => {
    if (!formOpen || editorScrollSeq === 0) return;
    const scroll = () => editorContainerRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      const frame = window.requestAnimationFrame(scroll);
      return () => window.cancelAnimationFrame(frame);
    }
    scroll();
    return undefined;
  }, [formOpen, editorScrollSeq]);
  const handleSignIn = useCallback(() => {
    startChannelSignIn(onSignIn);
  }, [onSignIn]);
  const handleAuthRequired = useCallback(() => {
    setAuthRequired(true);
    setChannels([]);
    setLoadError(null);
    setFormError(null);
    setFormErrorMeta(null);
    setTestResult(null);
    setTestErrorMeta(null);
    setSavedTestErrors({});
    setBusyChannelId(null);
    setConfirmDeleteId(null);
    setPairingsChannelId(null);
    setPairings([]);
    setPairingsError(null);
    setDecidingPairingId(null);
    setCreatingInvite(false);
    setLastInviteCode(null);
  }, []);
  const loadChannels = useCallback(
    async (opts?: { silent?: boolean; signal?: AbortSignal; throwOnError?: boolean }) => {
      abortInflightLoad();
      const seq = loadSeqRef.current;
      const controller = new AbortController();
      loadAbortRef.current = controller;
      const onExternalAbort = () => controller.abort();
      if (opts?.signal) {
        if (opts.signal.aborted) {
          controller.abort();
          return;
        }
        opts.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
      let deferredForSilentAuth = false;
      if (!opts?.silent) {
        setLoading(true);
        setLoadError(null);
      }
      try {
        const data = await gatewayRequest<ChannelsListResponse>(
          'channels',
          'GET',
          undefined,
          { signal: controller.signal, suppressAuthRecovery: true },
        );
        if (!mountedRef.current || seq !== loadSeqRef.current || controller.signal.aborted) return;
        const list = Array.isArray(data?.channels)
          ? data.channels.filter((item) => isSupportedPlatform(item.platform))
          : [];
        setChannels(list);
        setSavedTestErrors((prev) => pruneRecoveredSavedTestErrors(prev, list));
        setAuthRequired(false);
        setLoadError(null);
      } catch (err) {
        if (!mountedRef.current || seq !== loadSeqRef.current || controller.signal.aborted) return;
        const rawStatus = (err as CloudApiError)?.status;
        const status = typeof rawStatus === 'number' ? rawStatus : null;
        // Hold off surfacing a 401 error while silent sign-in is still in flight on cold start.
        if (status === 401 && isOdSilentSignInPending()) {
          deferredForSilentAuth = true;
          if (!opts?.silent) setLoadError(null);
          return;
        }
        if (isChannelAuthRequiredError(err)) {
          handleAuthRequired();
        } else if (!opts?.silent) {
          setAuthRequired(false);
          setLoadError(err instanceof Error ? err.message : t('Could not load channels.'));
        }
        if (opts?.throwOnError) {
          throw err;
        }
      } finally {
        opts?.signal?.removeEventListener('abort', onExternalAbort);
        if (loadAbortRef.current === controller) {
          loadAbortRef.current = null;
        }
        if (mountedRef.current && !opts?.silent && seq === loadSeqRef.current && !deferredForSilentAuth) {
          setLoading(false);
        }
      }
    },
    [abortInflightLoad, handleAuthRequired, t],
  );
  useEffect(() => {
    if (silentSignInPending) return;
    if (isKnownCloudGuest()) {
      abortInflightLoad();
      handleAuthRequired();
      setLoading(false);
      return;
    }
    void loadChannels();
  }, [abortInflightLoad, handleAuthRequired, loadChannels, silentSignInPending]);
  useEffect(() => {
    return subscribePrivateAccountChanged(() => {
      if (!mountedRef.current) return;
      if (isPrivateAccountSignOutDispatch()) {
        abortInflightLoad();
        handleAuthRequired();
        setFormOpen(false);
        setForm(createEmptyForm('feishu'));
        setRevealedSecrets({});
        setLoading(false);
        return;
      }
      if (editingIdRef.current) {
        setFormOpen(false);
        setForm(createEmptyForm('feishu'));
        setRevealedSecrets({});
      }
      void loadChannels();
    });
  }, [abortInflightLoad, handleAuthRequired, loadChannels]);
  const hasEnabledChannel = useMemo(() => channels.some((item) => item.enabled), [channels]);
  const initialAuthPending = (loading && channels.length === 0 && !authRequired) || silentSignInPending;
  const pollChannels = useCallback(
    (signal: AbortSignal) => loadChannels({ silent: true, signal, throwOnError: true }),
    [loadChannels],
  );
  useVisibilityPolling(pollChannels, {
    intervalMs: 15_000,
    enabled: !authRequired && hasEnabledChannel && view === 'channels',
    immediate: false,
  });
  const loadPairings = useCallback(async (channelId: string): Promise<ChannelPairingRecord[]> => {
    setPairingsLoading(true);
    setPairingsError(null);
    try {
      const res = await gatewayRequest<PairingsResponse>(
        `channels/${encodeURIComponent(channelId)}/pairings`,
        'GET',
        undefined,
        { suppressAuthRecovery: true },
      );
      if (!mountedRef.current) return [];
      const next = Array.isArray(res?.pairings) ? res.pairings : [];
      setPairings(next);
      return next;
    } catch (err) {
      if (!mountedRef.current) return [];
      if (isChannelAuthRequiredError(err)) {
        handleAuthRequired();
        return [];
      }
      setPairingsError(err instanceof Error ? err.message : t('Could not load pairing requests.'));
      return [];
    } finally {
      if (mountedRef.current) setPairingsLoading(false);
    }
  }, [handleAuthRequired, t]);
  const openCreateForm = useCallback((platform: ChannelPlatform): boolean => {
    if (silentSignInPending) return false;
    if (authRequired) {
      handleSignIn();
      return false;
    }
    setSelectedPlatform(platform);
    setForm(createEmptyForm(platform));
    setRevealedSecrets({});
    setTestResult(null);
    setTestErrorMeta(null);
    setFormError(null);
    setFormErrorMeta(null);
    setFormOpen(true);
    setEditorScrollSeq((prev) => prev + 1);
    return true;
  }, [authRequired, handleSignIn, silentSignInPending]);
  const openEditForm = useCallback((channel: ChannelSummary) => {
    setSelectedPlatform(channel.platform);
    setForm(formFromChannel(channel));
    setRevealedSecrets({});
    setTestResult(null);
    setTestErrorMeta(null);
    setFormError(null);
    setFormErrorMeta(null);
    setFormOpen(true);
    setEditorScrollSeq((prev) => prev + 1);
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
    if (authRequired) {
      handleSignIn();
      return;
    }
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
      }, { suppressAuthRecovery: true });
      if (!mountedRef.current) return;
      setTestResult(result);
      if (result.ok) {
        toast.showToast(formatChannelTestSuccessMessage(result, t), 'info');
      } else if (result.errorCode) {
        setTestErrorMeta({ code: result.errorCode });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (isChannelAuthRequiredError(err)) {
        handleAuthRequired();
        return;
      }
      setTestErrorMeta(extractChannelErrorMeta(err));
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
    if (authRequired) {
      handleSignIn();
      return;
    }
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
          { suppressAuthRecovery: true },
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
        await gatewayRequest<{ channel?: ChannelSummary }>('channels', 'POST', payload, {
          suppressAuthRecovery: true,
        });
      }
      if (!mountedRef.current) return;
      if (form.editingId) {
        clearSavedTestError(form.editingId);
      }
      toast.showToast(t('Channel saved'), 'info');
      setFormOpen(false);
      await loadChannels({ silent: true });
    } catch (err) {
      if (!mountedRef.current) return;
      if (isChannelAuthRequiredError(err)) {
        handleAuthRequired();
        return;
      }
      setFormErrorMeta(extractChannelErrorMeta(err));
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
        { suppressAuthRecovery: true },
      );
      if (!mountedRef.current) return;
      const updated = 'channel' in res && res.channel ? res.channel : (res as ChannelSummary);
      if (!enabled || !(updated && typeof updated.id === 'string' && updated.lastError)) {
        clearSavedTestError(channel.id);
      }
      if (updated && typeof updated.id === 'string') {
        setChannels((prev) => prev.map((item) => (item.id === channel.id ? updated : item)));
      } else {
        await loadChannels({ silent: true });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (isChannelAuthRequiredError(err)) {
        handleAuthRequired();
        toast.showToast(t('Sign in to configure messaging channels.'), 'error');
        return;
      }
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
        { suppressAuthRecovery: true },
      );
      if (!mountedRef.current) return;
      if (result.ok) {
        clearSavedTestError(channel.id);
        toast.showToast(formatChannelTestSuccessMessage(result, t), 'info');
      } else {
        reportSavedTestFailure(
          channel,
          result.error || result.message || t('Connection test failed.'),
          result.errorCode ? { code: result.errorCode } : null,
        );
      }
      await loadChannels({ silent: true });
    } catch (err) {
      if (!mountedRef.current) return;
      if (isChannelAuthRequiredError(err)) {
        handleAuthRequired();
        toast.showToast(t('Sign in to configure messaging channels.'), 'error');
        return;
      }
      reportSavedTestFailure(channel, err instanceof Error ? err.message : t('Connection test failed.'), extractChannelErrorMeta(err));
    } finally {
      if (mountedRef.current) setBusyChannelId(null);
    }
  };
  const handleConfirmDelete = async (channel: ChannelSummary) => {
    setBusyChannelId(channel.id);
    try {
      await gatewayRequest(`channels/${encodeURIComponent(channel.id)}`, 'DELETE', undefined, {
        suppressAuthRecovery: true,
      });
      if (!mountedRef.current) return;
      setChannels((prev) => prev.filter((item) => item.id !== channel.id));
      clearSavedTestError(channel.id);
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
      if (isChannelAuthRequiredError(err)) {
        handleAuthRequired();
        toast.showToast(t('Sign in to configure messaging channels.'), 'error');
        return;
      }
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
        { suppressAuthRecovery: true },
      );
      if (!mountedRef.current) return;
      // Prefer the bare pairing/invite code so users can paste it directly into DM (including Slack without `/` interception).
      const inviteToken = created.pairing?.code || created.code || created.joinCommand || null;
      setLastInviteCode(inviteToken);
      toast.showToast(t('Invite code created'), 'info');
      const loaded = await loadPairings(channelId);
      if (
        mountedRef.current
        && created.pairing
        && !loaded.some((item) => item.id === created.pairing!.id || item.code === created.pairing!.code)
      ) {
        setPairings([created.pairing, ...loaded]);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (isChannelAuthRequiredError(err)) {
        handleAuthRequired();
        toast.showToast(t('Sign in to configure messaging channels.'), 'error');
        return;
      }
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
        { suppressAuthRecovery: true },
      );
      if (!mountedRef.current) return;
      toast.showToast(approved ? t('Pairing approved') : t('Pairing rejected'), 'info');
      await Promise.all([loadPairings(channelId), loadChannels({ silent: true })]);
    } catch (err) {
      if (!mountedRef.current) return;
      if (isChannelAuthRequiredError(err)) {
        handleAuthRequired();
        toast.showToast(t('Sign in to configure messaging channels.'), 'error');
        return;
      }
      toast.showToast(err instanceof Error ? err.message : t('Could not update request.'), 'error');
    } finally {
      if (mountedRef.current) setDecidingPairingId(null);
    }
  };
  const handleFeishuQuickConnected = useCallback(
    (created: ChannelSummary, autoBoundOwner: boolean) => {
      setChannels((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
      setFormOpen(false);
      setFormError(null);
      setFormErrorMeta(null);
      setTestResult(null);
      setTestErrorMeta(null);
      toast.showToast(
        autoBoundOwner
          ? (created.config.domain === 'lark'
              ? t('Lark connected and linked to your account')
              : t('Feishu connected and linked to your account'))
          : t('Channel saved'),
        'info',
      );
      void loadChannels({ silent: true });
    },
    [loadChannels, t, toast],
  );
  const handleCopyText = async (text: string, feedback: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.showToast(feedback, 'info');
    } catch {
      toast.showToast(t('Copy failed'), 'error');
    }
  };
  const closeChannelsModal = useCallback(() => {
    setChannelsModalOpen(false);
    setConfirmDeleteId(null);
  }, []);
  useDialogBehavior({
    open: view === 'personal-agent' && channelsModalOpen,
    onClose: closeChannelsModal,
    containerRef: channelsModalRef,
  });
  const selectModalPlatform = (platform: ChannelPlatform) => {
    setSelectedPlatform(platform);
    if (channels.some((item) => item.platform === platform)) {
      closeForm();
    } else {
      openCreateForm(platform);
    }
  };
  const openChannelsModal = (platform?: ChannelPlatform) => {
    if (platform && silentSignInPending) return;
    if (platform && authRequired) {
      handleSignIn();
      return;
    }
    const target = platform ?? channels[0]?.platform ?? 'feishu';
    selectModalPlatform(target);
    setChannelsModalOpen(true);
    void loadChannels({ silent: channels.length > 0 });
  };
  const selectedPlatformChannels = useMemo(
    () => channels.filter((item) => item.platform === selectedPlatform),
    [channels, selectedPlatform],
  );
  const renderPlatformTiles = (mode: 'modal' | 'page') => (
    <div className="om-channel-catalog-list">
      {CLOUD_PLATFORM_SPECS.map((spec) => {
        const existingCount = channels.filter((item) => item.platform === spec.id).length;
        const isConnected = existingCount > 0;
        const isSelected = mode === 'modal'
          ? selectedPlatform === spec.id
          : formOpen && !form.editingId && form.platform === spec.id;
        return (
          <article key={spec.id} className="om-channel-catalog-card" data-platform={spec.id}>
            <Button
              variant="plain"
              type="button"
              className="om-card om-channel-catalog-tile"
              data-interactive=""
              data-selected={isSelected ? 'true' : undefined}
              data-connected={isConnected ? 'true' : undefined}
              disabled={initialAuthPending}
              aria-label={t('Connect {name}', { name: t(spec.name) })}
              onClick={() => (mode === 'modal' ? selectModalPlatform(spec.id) : openCreateForm(spec.id))}
            >
              <span className="om-channel-catalog-head">
                <ChannelPlatformIcon platform={spec.id} size={18} badge badgeSize={32} />
                <span className="om-channel-catalog-title">
                  <span className="om-channel-catalog-name">{t(spec.name)}</span>
                </span>
              </span>
              {isConnected ? (
                <span className="om-channel-catalog-status" data-connected="true" aria-label={t('{count} connected', { count: existingCount })}>
                  <RemixIcon name="check-line" size={14} />
                  {existingCount > 1 && <span>{existingCount}</span>}
                </span>
              ) : (
                <RemixIcon name="add-line" size={16} className="om-channel-catalog-plus" />
              )}
            </Button>
          </article>
        );
      })}
    </div>
  );
  const renderSavedCard = (channel: ChannelSummary) => (
    <ChannelSavedCard
      key={channel.id}
      channel={channel}
      busy={busyChannelId === channel.id}
      savedTestError={savedTestErrors[channel.id] ?? null}
      pairingsOpen={pairingsChannelId === channel.id}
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
  );
  const editorElement = formOpen && (
    <div ref={editorContainerRef}>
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
        authRequired={authRequired}
        onSignIn={handleSignIn}
        onAuthRequired={handleAuthRequired}
        onClose={closeForm}
        onSave={handleSave}
        onTestDraft={handleTestDraft}
        onCopyText={handleCopyText}
        onFeishuQuickConnected={handleFeishuQuickConnected}
      />
    </div>
  );
  return <ChannelSettingsLayout
    t={t}
    view={view}
    channels={channels}
    selectedPlatform={selectedPlatform}
    selectedPlatformChannels={selectedPlatformChannels}
    channelsModalOpen={channelsModalOpen}
    channelsModalRef={channelsModalRef}
    loading={loading}
    authRequired={authRequired}
    loadError={loadError}
    formOpen={formOpen}
    toastViewport={<StudioToastViewport {...toast} />}
    renderPlatformTiles={renderPlatformTiles}
    renderSavedCard={renderSavedCard}
    editorElement={editorElement}
    openChannelsModal={openChannelsModal}
    closeChannelsModal={closeChannelsModal}
    loadChannels={() => void loadChannels()}
    handleSignIn={handleSignIn}
    openCreateForm={openCreateForm}
  />;
}
