import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { GameCard } from '../../../../shared/game-contract';
import {
  creatorProfilePublishId,
  isGamePersonaConfigured,
  normalizeCreatorUsername,
  normalizeGamePersona,
  type GameCreatorPersona,
} from '../../../../shared/game-persona-contract';
import type { SuperAgentHandoffPayload } from '../../../../shared/capability-hub';
import { StudioToastViewport } from '../../components/StudioToastViewport';
import { Tooltip } from '../../components/ui/Tooltip';
import { webPublishClient } from '../../components/webPublishClient';
import { useToast } from '../../hooks/useToast';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import { preloadWorkspacePage } from '../../router/lazyPages';
import { useOptionalWorkspaceChrome } from '../WorkspaceChromeContext';
import {
  bundledGames,
  coverUrl,
  gameApi,
  genreCovers,
  genreLabels,
} from './gameCatalog';
import { formatCommunityCount, readFollowedCommunities, readLikedCommunityItems } from './gameCommunityFeedData';
import { displayGamePlays } from './gameFeedEngine';
import { generatePersonaGamePrompt } from './gamePersonaPromptGenerator';
import { openGamePersonaModal } from './gamePersonaModalBus';
import {
  GAME_CREATORS_ENDPOINT,
  checkCreatorUsername,
  loadGamePersonaFromServer,
  saveGamePersonaChecked,
  useGamePersona,
} from './gamePersonaStore';
import { GamePixelAvatar } from './gamePixelAvatars';
import { GameShareDialog, type GameShareDialogTarget } from './GameShareDialog';
import { localizedGameTitle } from './gameSuperAgent';
import './gamePersona.css';

const REGION_DISPLAY_LABELS: Record<string, string> = {
  global: 'Global web & portals',
  cn: 'China (WeChat / Douyin / TapTap)',
  us: 'United States',
  'jp-kr': 'Japan & South Korea',
  sea: 'Southeast Asia',
  eu: 'Europe',
  latam: 'Latin America',
};

const AUDIENCE_DISPLAY_LABELS: Record<string, string> = {
  casual: 'Quick casual players',
  core: 'Core & indie gamers',
  social: 'Friends & party players',
  monetize: 'Ad & revenue focused',
};

const AUDIENCE_DISPLAY_ICONS: Record<string, string> = {
  casual: 'gamepad-fill',
  core: 'flashlight-fill',
  social: 'group-line',
  monetize: 'money-cny-circle-fill',
};

export function GameCreatorProfilePage({
  requestedUsername = null,
  onBack,
  onPlayGame,
  onBrowseTemplates,
  onCreateWithPrompt,
}: {
  requestedUsername?: string | null;
  onBack: () => void;
  onPlayGame: (game: GameCard) => void;
  onBrowseTemplates: () => void;
  onCreateWithPrompt: (payload: SuperAgentHandoffPayload) => void;
}) {
  const { t: translate, locale } = useI18n();
  const chrome = useOptionalWorkspaceChrome();
  const toast = useToast();
  const t = (key: string, vars?: Record<string, string | number>) => translate(key, vars, 'game for you');
  const personaState = useGamePersona();
  const { persona: ownerPersona, configured } = personaState;
  const [catalogGames, setCatalogGames] = useState<GameCard[]>(bundledGames);
  const [shareTarget, setShareTarget] = useState<GameShareDialogTarget | null>(null);
  const [liveProfileUrl, setLiveProfileUrl] = useState<string | null>(null);

  // Remote creator lookup when visiting `/profile/<other-username>`
  const normalizedRequested = normalizeCreatorUsername(requestedUsername);
  const [remoteLookup, setRemoteLookup] = useState<{
    username: string;
    persona: GameCreatorPersona | null;
    isOwner: boolean;
    notFound: boolean;
  } | null>(null);

  // Inline username editor state
  const [editingUsername, setEditingUsername] = useState(false);
  const [usernameDraft, setUsernameDraft] = useState(ownerPersona.username);
  const [usernameStatus, setUsernameStatus] = useState<'idle' | 'checking' | 'available' | 'taken' | 'invalid'>('idle');
  const [usernameError, setUsernameError] = useState<string | null>(null);
  const [savingUsername, setSavingUsername] = useState(false);
  const usernameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void loadGamePersonaFromServer();
    let active = true;
    void gameApi
      .catalog()
      .then(result => {
        if (active && Array.isArray(result.games)) {
          setCatalogGames(result.games);
        }
      })
      .catch(() => {});

    // Idle-warm the lazy persona modal chunk so clicking "Edit persona" opens without chunk fetch latency.
    const win = typeof window !== 'undefined' ? window : null;
    if (win && typeof (win as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback === 'function') {
      const idleId = (win as Window & {
        requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback: (id: number) => void;
      }).requestIdleCallback(() => preloadWorkspacePage('gamePersonaModal'), { timeout: 600 });
      return () => {
        active = false;
        (win as Window & { cancelIdleCallback: (id: number) => void }).cancelIdleCallback(idleId);
      };
    }
    const timer = win ? win.setTimeout(() => preloadWorkspacePage('gamePersonaModal'), 350) : null;
    return () => {
      active = false;
      if (win && timer !== null) win.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (!normalizedRequested || normalizedRequested === ownerPersona.username) {
      setRemoteLookup(null);
      return;
    }
    let active = true;
    void fetch(`${GAME_CREATORS_ENDPOINT}/${encodeURIComponent(normalizedRequested)}`, {
      headers: { Accept: 'application/json' },
    })
      .then(async res => {
        if (!active) return;
        if (!res.ok) {
          setRemoteLookup({ username: normalizedRequested, persona: null, isOwner: false, notFound: true });
          return;
        }
        const data = await res.json();
        const found = normalizeGamePersona(data?.persona);
        setRemoteLookup({
          username: normalizedRequested,
          persona: found,
          isOwner: Boolean(data?.isOwner),
          notFound: !found,
        });
      })
      .catch(() => {
        if (active) setRemoteLookup({ username: normalizedRequested, persona: null, isOwner: false, notFound: true });
      });
    return () => {
      active = false;
    };
  }, [normalizedRequested, ownerPersona.username]);

  const isForeignNotFound = Boolean(
    normalizedRequested
    && normalizedRequested !== ownerPersona.username
    && remoteLookup?.username === normalizedRequested
    && remoteLookup.notFound,
  );
  const isOwner = !normalizedRequested
    || normalizedRequested === ownerPersona.username
    || Boolean(remoteLookup?.username === normalizedRequested && remoteLookup.isOwner);
  const persona = (!isOwner && remoteLookup?.persona) ? remoteLookup.persona : ownerPersona;
  const activeConfigured = !isOwner ? isGamePersonaConfigured(persona) : (configured || isGamePersonaConfigured(persona));

  const myGames = useMemo(
    () => (isOwner ? catalogGames.filter(game => game.source === 'mine') : []),
    [catalogGames, isOwner],
  );

  const followingCount = isOwner ? readFollowedCommunities().size : 0;
  const likedCount = isOwner ? readLikedCommunityItems().size : 0;
  const totalPlays = isOwner
    ? myGames.reduce((sum, game) => sum + displayGamePlays(game), 0)
    : 0;

  useEffect(() => {
    if (!isOwner) {
      setLiveProfileUrl(null);
      return;
    }
    let active = true;
    const targetId = creatorProfilePublishId(persona.username);
    void webPublishClient
      .getStatus('html', targetId, { title: `${persona.displayName} (@${persona.username})` })
      .then(status => {
        if (!active) return;
        const url = status?.active?.status === 'published' && status.active.url ? status.active.url : null;
        setLiveProfileUrl(url);
      })
      .catch(() => {
        if (active) setLiveProfileUrl(null);
      });
    return () => {
      active = false;
    };
  }, [isOwner, persona.username, persona.displayName, myGames.length]);

  useEffect(() => {
    if (!editingUsername) return;
    usernameInputRef.current?.focus();
    const cleaned = usernameDraft.trim().replace(/^@+/, '');
    if (!cleaned) {
      setUsernameStatus('invalid');
      return;
    }
    const normalized = normalizeCreatorUsername(cleaned);
    if (!normalized) {
      setUsernameStatus('invalid');
      return;
    }
    if (normalized === ownerPersona.username) {
      setUsernameStatus('available');
      return;
    }
    setUsernameStatus('checking');
    let active = true;
    const timer = window.setTimeout(() => {
      void checkCreatorUsername(normalized).then(res => {
        if (!active) return;
        setUsernameStatus(res.available ? 'available' : (res.reason ?? 'taken'));
      });
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [editingUsername, usernameDraft, ownerPersona.username]);

  const startEditingUsername = () => {
    setUsernameDraft(ownerPersona.username);
    setUsernameError(null);
    setUsernameStatus('available');
    setEditingUsername(true);
  };

  const cancelEditingUsername = () => {
    setEditingUsername(false);
    setUsernameDraft(ownerPersona.username);
    setUsernameError(null);
  };

  const commitUsername = async () => {
    if (savingUsername) return;
    const valid = normalizeCreatorUsername(usernameDraft);
    if (!valid) {
      setUsernameError(t('Use 3–30 lowercase letters, numbers, hyphens, or underscores.'));
      return;
    }
    if (valid === ownerPersona.username) {
      setEditingUsername(false);
      setUsernameError(null);
      return;
    }
    setSavingUsername(true);
    setUsernameError(null);
    const result = await saveGamePersonaChecked({ username: valid });
    setSavingUsername(false);
    if (!result.ok) {
      setUsernameError(
        result.code === 'USERNAME_TAKEN'
          ? t('That username is already taken. Try another one.')
          : t('Use 3–30 lowercase letters, numbers, hyphens, or underscores.'),
      );
      return;
    }
    setEditingUsername(false);
    setLiveProfileUrl(null);
    if (typeof window !== 'undefined' && window.location.pathname.startsWith('/profile')) {
      window.history.replaceState(window.history.state, '', `/profile/${encodeURIComponent(result.persona.username)}`);
    }
    toast.showToast(t('Username updated to @{username}', { username: result.persona.username }), 'info', 'feedback');
  };

  const openShareProfile = () => {
    setShareTarget({
      kind: 'creator-profile',
      persona,
      gamesCount: myGames.length,
      totalPlays,
      profileUrl: liveProfileUrl,
    });
  };

  const openShareGame = (game: GameCard) => {
    setShareTarget({
      kind: 'game',
      game,
      title: localizedGameTitle(game, locale),
      genreLabel: genreLabels[game.genre] ? translate(genreLabels[game.genre]) : undefined,
      creatorHandle: `@${persona.username}`,
      creatorAvatarId: persona.avatarId,
      creatorBackdrop: persona.avatarBackdrop,
      publicUrl: null,
    });
  };

  const handleCreatePrompt = () => {
    const generated = generatePersonaGamePrompt(persona, locale, 1);
    onCreateWithPrompt({ prompt: generated.prompt, mode: 'game' });
  };

  return (
    <div className="om-creator-profile-page" data-creator-profile-page>
      <header className="om-creator-profile-topbar">
        <div className="om-creator-profile-topbar-inner">
          <div className="om-creator-profile-topbar-left">
            {chrome?.collapsedNavLeading}
            <Button
              variant="plain"
              type="button"
              className="om-persona-btn-tonal"
              onClick={onBack}
            >
              <RemixIcon name="arrow-left-line" size={16} />
              <span>{t('Back')}</span>
            </Button>
            <span className="om-creator-profile-topbar-title">{t('Creator profile')}</span>
          </div>
          {chrome?.collapsedNavTrailing}
        </div>
      </header>

      <main className="om-creator-profile-shell">
        {isForeignNotFound ? (
          <section className="om-creator-profile-empty" aria-label={t('Creator profile')}>
            <RemixIcon name="user-3-line" size={28} />
            <strong>{t('Creator @{username} was not found', { username: normalizedRequested ?? '' })}</strong>
            <Button
              variant="plain"
              type="button"
              className="om-persona-btn-primary"
              onClick={onBack}
            >
              <span>{t('Back')}</span>
            </Button>
          </section>
        ) : (
          <>
            <section
              className="om-creator-profile-banner"
              data-backdrop={persona.avatarBackdrop}
              aria-label={t('Creator profile')}
            >
              <div className="om-creator-avatar-pedestal" data-backdrop={persona.avatarBackdrop}>
                <GamePixelAvatar
                  avatarId={persona.avatarId}
                  backdrop={persona.avatarBackdrop}
                  size={96}
                />
              </div>
              <div className="om-creator-profile-hero-info">
                <div className="om-creator-profile-name-row">
                  <h1>{persona.displayName}</h1>
                  {persona.creditRewardClaimedAt && (
                    <span className="om-persona-credit-badge">
                      <RemixIcon name="sparkling-fill" size={13} />
                      <span>{t('$0.10 credit')}</span>
                    </span>
                  )}
                  {isOwner && liveProfileUrl && (
                    <span className="om-creator-live-pill">
                      <span className="om-game-share-live-dot" aria-hidden="true" />
                      <span>{t('Public profile live')}</span>
                    </span>
                  )}
                </div>

                <div className="om-creator-username-row" data-testid="creator-username-row">
                  {editingUsername ? (
                    <div className="om-creator-username-edit">
                      <span className="om-persona-username-prefix" aria-hidden="true">@</span>
                      <input
                        ref={usernameInputRef}
                        type="text"
                        className="om-creator-username-input"
                        value={usernameDraft}
                        maxLength={30}
                        aria-label={t('Public username')}
                        onChange={event => {
                          setUsernameDraft(event.target.value.replace(/^@+/, '').toLowerCase());
                          setUsernameError(null);
                        }}
                        onKeyDown={event => {
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            void commitUsername();
                          } else if (event.key === 'Escape') {
                            event.preventDefault();
                            cancelEditingUsername();
                          }
                        }}
                      />
                      <Button
                        variant="plain"
                        type="button"
                        className="om-persona-btn-primary"
                        disabled={savingUsername || usernameStatus === 'invalid' || usernameStatus === 'taken'}
                        onClick={() => void commitUsername()}
                      >
                        <span>{savingUsername ? t('Saving…') : translate('Save')}</span>
                      </Button>
                      <Button
                        variant="plain"
                        type="button"
                        className="om-persona-btn-tonal"
                        disabled={savingUsername}
                        onClick={cancelEditingUsername}
                      >
                        <span>{translate('Cancel')}</span>
                      </Button>
                      {(usernameError || usernameStatus === 'invalid' || usernameStatus === 'taken') && (
                        <span className="om-creator-username-status" data-state="error">
                          {usernameError
                            ?? (usernameStatus === 'taken'
                              ? t('That username is already taken. Try another one.')
                              : t('Use 3–30 lowercase letters, numbers, hyphens, or underscores.'))}
                        </span>
                      )}
                    </div>
                  ) : (
                    <>
                      <span className="om-creator-username-pill" data-testid="creator-username-pill">
                        @{persona.username}
                      </span>
                      {isOwner && (
                        <Tooltip label={t('Edit username')}>
                          <IconButton
                            variant="plain"
                            type="button"
                            className="om-creator-username-edit-btn"
                            aria-label={t('Edit username')}
                            onClick={startEditingUsername}
                            icon={<RemixIcon name="edit-line" size={14} />}
                          />
                        </Tooltip>
                      )}
                    </>
                  )}
                </div>

                <p className="om-creator-profile-bio">
                  {persona.bio || t('Your public pixel identity and created games.')}
                </p>
                {isOwner && (
                <div className="om-creator-kpi-strip">
                  <div className="om-creator-kpi-card">
                    <span className="om-creator-kpi-icon" data-tone="accent" aria-hidden="true">
                      <RemixIcon name="gamepad-fill" size={14} />
                    </span>
                    <div className="om-creator-kpi-copy">
                      <strong>{formatCommunityCount(myGames.length, locale)}</strong>
                      <span>{t('Games')}</span>
                    </div>
                  </div>
                  <div className="om-creator-kpi-card">
                    <span className="om-creator-kpi-icon" data-tone="status" aria-hidden="true">
                      <RemixIcon name="play-fill" size={14} />
                    </span>
                    <div className="om-creator-kpi-copy">
                      <strong>{formatCommunityCount(totalPlays, locale)}</strong>
                      <span>{t('Plays')}</span>
                    </div>
                  </div>
                  <div className="om-creator-kpi-card">
                    <span className="om-creator-kpi-icon" data-tone="agent" aria-hidden="true">
                      <RemixIcon name="group-line" size={14} />
                    </span>
                    <div className="om-creator-kpi-copy">
                      <strong>{formatCommunityCount(followingCount, locale)}</strong>
                      <span>{t('Following')}</span>
                    </div>
                  </div>
                  <div className="om-creator-kpi-card">
                    <span className="om-creator-kpi-icon" data-tone="video" aria-hidden="true">
                      <RemixIcon name="thumb-up-fill" size={14} />
                    </span>
                    <div className="om-creator-kpi-copy">
                      <strong>{formatCommunityCount(likedCount, locale)}</strong>
                      <span>{t('Likes')}</span>
                    </div>
                  </div>
                </div>
                )}
                {isOwner && (
                  <div className="om-creator-profile-actions">
                    <Button
                      variant="plain"
                      type="button"
                      className="om-persona-btn-primary"
                      onClick={openShareProfile}
                    >
                      <RemixIcon name={liveProfileUrl ? 'share-forward-line' : 'upload-line'} size={15} />
                      <span>{liveProfileUrl ? t('Share creator profile') : t('Publish & share profile')}</span>
                    </Button>
                    {liveProfileUrl && (
                      <a
                        className="om-persona-btn-tonal om-creator-live-link"
                        href={liveProfileUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <RemixIcon name="external-link-line" size={14} />
                        <span>{t('Open public page')}</span>
                      </a>
                    )}
                    <Button
                      variant="plain"
                      type="button"
                      className="om-persona-btn-tonal"
                      onPointerEnter={() => preloadWorkspacePage('gamePersonaModal')}
                      onFocus={() => preloadWorkspacePage('gamePersonaModal')}
                      onClick={() => openGamePersonaModal(activeConfigured ? 'edit' : 'onboarding')}
                    >
                      <RemixIcon name="sparkling-line" size={15} />
                      <span>{activeConfigured ? t('Edit persona') : t('Customize game persona')}</span>
                    </Button>
                  </div>
                )}
              </div>
            </section>

            <section
              className="om-creator-profile-prefs"
              data-backdrop={persona.avatarBackdrop}
              aria-label={t('Game persona preferences')}
            >
              <div className="om-persona-section-head">
                <div className="om-creator-dna-heading">
                  <span className="om-persona-section-label">{t('Game persona preferences')}</span>
                  <span className="om-creator-dna-badge">
                    <RemixIcon name="sparkling-fill" size={11} />
                    <span>{t('Creator DNA')}</span>
                  </span>
                </div>
                {isOwner && (
                  <Button
                    variant="plain"
                    type="button"
                    className="om-persona-btn-tonal"
                    onPointerEnter={() => preloadWorkspacePage('gamePersonaModal')}
                    onFocus={() => preloadWorkspacePage('gamePersonaModal')}
                    onClick={() => openGamePersonaModal(activeConfigured ? 'edit' : 'onboarding')}
                  >
                    <RemixIcon name="edit-line" size={14} />
                    <span>{activeConfigured ? t('Edit persona') : t('Customize game persona')}</span>
                  </Button>
                )}
              </div>
              {activeConfigured || persona.genres.length > 0 || persona.regions.length > 0 || persona.audiences.length > 0 ? (
                <div className="om-creator-dna-grid">
                  <div className="om-creator-dna-group">
                    <div className="om-creator-dna-group-label" data-tone="accent">
                      <RemixIcon name="gamepad-fill" size={13} />
                      <span>{t('Game genres')}</span>
                    </div>
                    <div className="om-creator-dna-chips">
                      {persona.genres.length > 0 ? persona.genres.map(genre => (
                        <span key={`g-${genre}`} className="om-creator-genre-chip">
                          {genreCovers[genre] && (
                            <img
                              src={genreCovers[genre]!}
                              alt=""
                              width={24}
                              height={24}
                              decoding="async"
                            />
                          )}
                          <span>{translate(genreLabels[genre])}</span>
                        </span>
                      )) : (
                        <span className="om-creator-dna-empty">{t('Not set yet')}</span>
                      )}
                    </div>
                  </div>

                  <div className="om-creator-dna-group">
                    <div className="om-creator-dna-group-label" data-tone="agent">
                      <RemixIcon name="global-fill" size={13} />
                      <span>{t('Publish markets & regions')}</span>
                    </div>
                    <div className="om-creator-dna-chips">
                      {persona.regions.length > 0 ? persona.regions.map(region => (
                        <span key={`r-${region}`} className="om-creator-region-chip">
                          <RemixIcon name="global-line" size={13} />
                          <span>{t(REGION_DISPLAY_LABELS[region] ?? region)}</span>
                        </span>
                      )) : (
                        <span className="om-creator-dna-empty">{t('Not set yet')}</span>
                      )}
                    </div>
                  </div>

                  <div className="om-creator-dna-group">
                    <div className="om-creator-dna-group-label" data-tone="video">
                      <RemixIcon name="sparkling-fill" size={13} />
                      <span>{t('Target players')}</span>
                    </div>
                    <div className="om-creator-dna-chips">
                      {persona.audiences.length > 0 ? persona.audiences.map(audience => (
                        <span key={`a-${audience}`} className="om-creator-audience-chip">
                          <RemixIcon name={AUDIENCE_DISPLAY_ICONS[audience] ?? 'gamepad-fill'} size={13} />
                          <span>{t(AUDIENCE_DISPLAY_LABELS[audience] ?? audience)}</span>
                        </span>
                      )) : (
                        <span className="om-creator-dna-empty">{t('Not set yet')}</span>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="om-creator-profile-empty-prefs">
                  <span>{t('Pick a pixel avatar, genres & target market to get a $0.10 starter credit and tailored game picks.')}</span>
                  {isOwner && (
                    <Button
                      variant="plain"
                      type="button"
                      className="om-persona-btn-primary"
                      onPointerEnter={() => preloadWorkspacePage('gamePersonaModal')}
                      onFocus={() => preloadWorkspacePage('gamePersonaModal')}
                      onClick={() => openGamePersonaModal('onboarding')}
                    >
                      <RemixIcon name="sparkling-fill" size={14} />
                      <span>{t('Customize game persona')}</span>
                    </Button>
                  )}
                </div>
              )}
            </section>

            {isOwner && (
            <section className="om-persona-section" aria-label={t('Published & workspace games ({count})', { count: myGames.length })}>
              <div className="om-persona-section-head">
                <span className="om-persona-section-label">
                  {t('Published & workspace games ({count})', { count: myGames.length })}
                </span>
                {isOwner && myGames.length > 0 && (
                  <Button
                    variant="plain"
                    type="button"
                    className="om-persona-btn-tonal"
                    onClick={handleCreatePrompt}
                  >
                    <RemixIcon name="sparkling-line" size={14} />
                    <span>{t('Create with AI prompt')}</span>
                  </Button>
                )}
              </div>

              {myGames.length === 0 ? (
                <div className="om-creator-profile-empty">
                  <RemixIcon name="gamepad-line" size={28} />
                  <span>{t('No created games yet. Start from a tailored AI idea or remix a template!')}</span>
                  {isOwner && (
                    <div className="om-creator-profile-actions">
                      <Button
                        variant="plain"
                        type="button"
                        className="om-persona-btn-primary"
                        onClick={handleCreatePrompt}
                      >
                        <RemixIcon name="sparkling-fill" size={14} />
                        <span>{t('Create with AI prompt')}</span>
                      </Button>
                      <Button
                        variant="plain"
                        type="button"
                        className="om-persona-btn-tonal"
                        onClick={onBrowseTemplates}
                      >
                        <span>{t('Browse templates')}</span>
                      </Button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="om-creator-profile-page-grid">
                  {myGames.map((game, index) => {
                    const fallbackCover = genreCovers[game.genre];
                    const img = coverUrl(game) ?? fallbackCover;
                    const title = localizedGameTitle(game, locale);
                    return (
                      <article key={game.id} className="om-creator-profile-game-card">
                        <div className="om-creator-profile-game-cover">
                          {img && (
                            <img
                              src={img}
                              alt=""
                              loading={index < 6 ? 'eager' : 'lazy'}
                              decoding="async"
                              onError={event => {
                                const el = event.currentTarget;
                                if (fallbackCover && el.dataset.fallbackApplied !== '1' && el.src !== fallbackCover) {
                                  el.dataset.fallbackApplied = '1';
                                  el.src = fallbackCover;
                                }
                              }}
                            />
                          )}
                        </div>
                        <strong>{title}</strong>
                        <div className="om-creator-profile-game-foot">
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: 'var(--motion-text-xs)', color: 'var(--motion-dim)' }}>
                            <RemixIcon name="gamepad-line" size={13} />
                            <span>{formatCommunityCount(displayGamePlays(game), locale)}</span>
                          </span>
                          <div style={{ display: 'inline-flex', gap: 'var(--motion-space-4)' }}>
                            <Tooltip label={t('Share')}>
                              <IconButton
                                variant="plain"
                                type="button"
                                className="om-persona-icon-btn"
                                aria-label={`${t('Share')}: ${title}`}
                                onClick={() => openShareGame(game)}
                                icon={<RemixIcon name="share-forward-line" size={14} />}
                              />
                            </Tooltip>
                            <Button
                              variant="plain"
                              type="button"
                              className="om-persona-btn-tonal"
                              onClick={() => onPlayGame(game)}
                            >
                              <RemixIcon name="play-fill" size={13} />
                              <span>{t('Play')}</span>
                            </Button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
            )}
          </>
        )}
      </main>

      <GameShareDialog
        open={Boolean(shareTarget)}
        target={shareTarget}
        onClose={() => setShareTarget(null)}
        onPublishGame={game => {
          onPlayGame(game);
        }}
        onProfilePublished={url => {
          setLiveProfileUrl(url);
        }}
      />
      <StudioToastViewport {...toast} />
    </div>
  );
}

export default GameCreatorProfilePage;
