import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { gameGenres, type GameCard, type GameGenre } from '../../../../shared/game-contract';
import {
  GAME_AVATAR_BACKDROPS,
  GAME_PIXEL_AVATAR_IDS,
  normalizeCreatorUsername,
  slugifyCreatorUsername,
  type GameAvatarBackdrop,
  type GameCreatorPersona,
  type GamePersonaAudience,
  type GamePersonaRegion,
  type GamePixelAvatarId,
} from '../../../../shared/game-persona-contract';
import { hydrateForYouSignals, scoreAndRankGames } from '../../../../shared/game-for-you-mixer';
import { PIXEL_CONFETTI_COLORS } from '../../../../shared/game-pixel-sprites';
import { planMediaEntitlement } from '../../../../shared/account-plan';
import type { AccountSummary } from '../../../../shared/provider-directory';
import { Tooltip } from '../../components/ui/Tooltip';
import { useDialogBehavior } from '../../components/ui/useDialogBehavior';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import { planLabel } from '../BalanceEntry';
import type { ModeComposerOptions } from '../../super-agent/ModeComposerControls';
import { coverUrl, genreCovers, genreLabels } from './gameCatalog';
import { generatePersonaGamePrompt } from './gamePersonaPromptGenerator';
import {
  checkCreatorUsername,
  completeGamePersonaOnboarding,
  dismissGamePersonaOnboarding,
  isStarterCreditEligible,
  recordGameForYouAction,
  resetGamePersona,
  resolveGamePersonaPlanTier,
  saveGamePersonaChecked,
} from './gamePersonaStore';
import { GamePixelAvatar, PIXEL_AVATAR_LABELS, generateFunGameHandle } from './gamePixelAvatars';
import './gamePersona.css';

const REGION_OPTIONS: readonly { id: GamePersonaRegion; label: string }[] = [
  { id: 'global', label: 'Global web & portals' },
  { id: 'cn', label: 'China (WeChat / Douyin / TapTap)' },
  { id: 'us', label: 'United States' },
  { id: 'jp-kr', label: 'Japan & South Korea' },
  { id: 'sea', label: 'Southeast Asia' },
  { id: 'eu', label: 'Europe' },
  { id: 'latam', label: 'Latin America' },
];

const AUDIENCE_OPTIONS: readonly { id: GamePersonaAudience; label: string; hint: string; icon: string }[] = [
  { id: 'casual', label: 'Quick casual players', hint: 'Bite-sized sessions & instant web or mobile play', icon: 'gamepad-line' },
  { id: 'core', label: 'Core & indie gamers', hint: 'Deeper mechanics, roguelites, Steam & TapTap', icon: 'flashlight-fill' },
  { id: 'social', label: 'Friends & party players', hint: 'Multiplayer, viral clips & high-score challenges', icon: 'group-line' },
  { id: 'monetize', label: 'Ad & revenue focused', hint: 'Playable ads, short loops & high-earning formats', icon: 'money-cny-circle-line' },
];

const GENRE_HINTS: Record<GameGenre, string> = {
  shooter: 'Arcade firefights, waves & precision aim',
  platformer: 'Jump, dodge traps & conquer boss stages',
  story: 'Branching stories, dialogue & choices',
  casual: 'One-tap loops & instant arcade fun',
  racing: 'High-speed drifts, boosts & lap records',
  horror: 'Tense atmosphere, survival & dark puzzles',
  strategy: 'Tower defense, squads & tactical builds',
};

const BACKDROP_LABELS: Record<GameAvatarBackdrop, string> = {
  mint: 'Mint',
  sky: 'Sky',
  amber: 'Amber',
  rose: 'Rose',
  violet: 'Violet',
  slate: 'Slate',
};

const TOTAL_STEPS = 5;
const EMPTY_MATCHED_GAMES: GameCard[] = [];

type LocalTranslator = (key: string, vars?: Record<string, string | number>) => string;

const PersonaAvatarPicker = memo(function PersonaAvatarPicker({
  avatarId,
  avatarBackdrop,
  onSelectAvatar,
  onShuffleAvatar,
  t,
}: {
  avatarId: GamePixelAvatarId;
  avatarBackdrop: GameAvatarBackdrop;
  onSelectAvatar: (id: GamePixelAvatarId) => void;
  onShuffleAvatar: () => void;
  t: LocalTranslator;
}) {
  return (
    <div className="om-persona-section">
      <div className="om-persona-section-head">
        <span className="om-persona-section-label">{t('Pixel avatar')}</span>
        <Button variant="plain" type="button" className="om-persona-btn-tonal" onClick={onShuffleAvatar}>
          <RemixIcon name="sparkling-line" size={14} />
          <span>{t('Surprise avatar')}</span>
        </Button>
      </div>
      <div className="om-persona-avatar-grid" role="radiogroup" aria-label={t('Pixel avatar')}>
        {GAME_PIXEL_AVATAR_IDS.map(id => (
          <Button
            key={id}
            variant="plain"
            type="button"
            role="radio"
            aria-checked={avatarId === id}
            data-selected={avatarId === id || undefined}
            className="om-persona-avatar-tile"
            onClick={() => onSelectAvatar(id)}
          >
            <GamePixelAvatar avatarId={id} backdrop={avatarBackdrop} size={36} />
            <span className="om-persona-avatar-tile-name">{t(PIXEL_AVATAR_LABELS[id])}</span>
          </Button>
        ))}
      </div>
    </div>
  );
});

const PersonaBackdropPicker = memo(function PersonaBackdropPicker({
  avatarBackdrop,
  onSelectBackdrop,
  t,
}: {
  avatarBackdrop: GameAvatarBackdrop;
  onSelectBackdrop: (tone: GameAvatarBackdrop) => void;
  t: LocalTranslator;
}) {
  return (
    <div className="om-persona-section">
      <span className="om-persona-section-label">{t('Avatar color')}</span>
      <div className="om-persona-backdrop-row" role="radiogroup" aria-label={t('Avatar color')}>
        {GAME_AVATAR_BACKDROPS.map(tone => (
          <Button
            key={tone}
            variant="plain"
            type="button"
            role="radio"
            aria-checked={avatarBackdrop === tone}
            data-selected={avatarBackdrop === tone || undefined}
            className="om-persona-backdrop-btn"
            onClick={() => onSelectBackdrop(tone)}
          >
            <span className="om-persona-backdrop-swatch" data-backdrop={tone} aria-hidden="true" />
            <span>{t(BACKDROP_LABELS[tone])}</span>
          </Button>
        ))}
      </div>
    </div>
  );
});

const PersonaGenrePicker = memo(function PersonaGenrePicker({
  genres,
  onToggleGenre,
  t,
  translate,
}: {
  genres: readonly GameGenre[];
  onToggleGenre: (genre: GameGenre) => void;
  t: LocalTranslator;
  translate: LocalTranslator;
}) {
  return (
    <div className="om-persona-section">
      <div className="om-persona-section-head">
        <span className="om-persona-section-label">{t('Game genres')}</span>
        <span className="om-persona-count-pill" data-active={genres.length > 0 ? 'true' : undefined}>
          {genres.length > 0
            ? t('{count} selected', { count: genres.length })
            : t('Select 1 or more')}
        </span>
      </div>
      <div className="om-persona-genre-grid">
        {gameGenres.map(genre => {
          const selected = genres.includes(genre);
          return (
            <Button
              key={genre}
              variant="plain"
              type="button"
              aria-pressed={selected}
              data-selected={selected || undefined}
              className="om-persona-genre-card"
              onClick={() => onToggleGenre(genre)}
            >
              {genreCovers[genre] && (
                <span className="om-persona-genre-art" aria-hidden="true">
                  <img
                    className="om-persona-genre-thumb"
                    src={genreCovers[genre]!}
                    alt=""
                    width={44}
                    height={44}
                    loading="lazy"
                    decoding="async"
                  />
                </span>
              )}
              <span className="om-persona-choice-copy">
                <strong>{translate(genreLabels[genre])}</strong>
                <span>{t(GENRE_HINTS[genre])}</span>
              </span>
              <span className="om-persona-check-dot" data-selected={selected || undefined} aria-hidden="true">
                {selected && <RemixIcon name="check-line" size={13} />}
              </span>
            </Button>
          );
        })}
      </div>
    </div>
  );
});

const PersonaRegionAudiencePicker = memo(function PersonaRegionAudiencePicker({
  regions,
  audiences,
  onToggleRegion,
  onToggleAudience,
  t,
}: {
  regions: readonly GamePersonaRegion[];
  audiences: readonly GamePersonaAudience[];
  onToggleRegion: (region: GamePersonaRegion) => void;
  onToggleAudience: (audience: GamePersonaAudience) => void;
  t: LocalTranslator;
}) {
  return (
    <>
      <div className="om-persona-section">
        <div className="om-persona-section-head">
          <span className="om-persona-section-label">{t('Publish markets & regions')}</span>
          {regions.length > 0 && (
            <span className="om-persona-count-pill" data-active="true">
              {t('{count} selected', { count: regions.length })}
            </span>
          )}
        </div>
        <div className="om-persona-pill-wrap">
          {REGION_OPTIONS.map(option => {
            const selected = regions.includes(option.id);
            return (
              <Button
                key={option.id}
                variant="plain"
                type="button"
                aria-pressed={selected}
                data-selected={selected || undefined}
                className="om-persona-pill"
                onClick={() => onToggleRegion(option.id)}
              >
                {selected && <RemixIcon name="check-line" size={14} />}
                <span>{t(option.label)}</span>
              </Button>
            );
          })}
        </div>
      </div>

      <div className="om-persona-section">
        <div className="om-persona-section-head">
          <span className="om-persona-section-label">{t('Target players')}</span>
          {audiences.length > 0 && (
            <span className="om-persona-count-pill" data-active="true">
              {t('{count} selected', { count: audiences.length })}
            </span>
          )}
        </div>
        <div className="om-persona-audience-grid">
          {AUDIENCE_OPTIONS.map(option => {
            const selected = audiences.includes(option.id);
            return (
              <Button
                key={option.id}
                variant="plain"
                type="button"
                aria-pressed={selected}
                data-selected={selected || undefined}
                className="om-persona-audience-card"
                onClick={() => onToggleAudience(option.id)}
              >
                <span className="om-persona-audience-icon" aria-hidden="true">
                  <RemixIcon name={option.icon} size={18} />
                </span>
                <span className="om-persona-choice-copy">
                  <strong>{t(option.label)}</strong>
                  <span>{t(option.hint)}</span>
                </span>
                <span className="om-persona-check-dot" data-selected={selected || undefined} aria-hidden="true">
                  {selected && <RemixIcon name="check-line" size={13} />}
                </span>
              </Button>
            );
          })}
        </div>
      </div>
    </>
  );
});

function reducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function launchConfetti(canvas: HTMLCanvasElement | null): () => void {
  if (!canvas || reducedMotion()) return () => {};
  const ctx = canvas.getContext?.('2d');
  if (!ctx) return () => {};
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(320, Math.round(rect.width || 600));
  const height = Math.max(240, Math.round(rect.height || 540));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const colors = PIXEL_CONFETTI_COLORS;
  type ConfettiShape = 'rect' | 'ribbon' | 'circle' | 'star';
  type Particle = {
    x: number;
    y: number;
    vx: number;
    vy: number;
    size: number;
    rot: number;
    vRot: number;
    tilt: number;
    vTilt: number;
    swayAmp: number;
    swayFreq: number;
    color: string;
    shape: ConfettiShape;
    alpha: number;
    life: number;
    maxLife: number;
  };

  const shapes: ConfettiShape[] = ['rect', 'ribbon', 'circle', 'star'];
  const particles: Particle[] = [];

  const spawnBurst = (originX: number, originY: number, baseAngle: number, spread: number, count: number, minSpeed: number, maxSpeed: number) => {
    for (let i = 0; i < count; i += 1) {
      const angle = baseAngle + (Math.random() - 0.5) * spread;
      const speed = minSpeed + Math.random() * (maxSpeed - minSpeed);
      particles.push({
        x: originX + (Math.random() - 0.5) * 24,
        y: originY + (Math.random() - 0.5) * 16,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        size: 5 + Math.random() * 5,
        rot: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * 0.22,
        tilt: Math.random() * Math.PI * 2,
        vTilt: 0.08 + Math.random() * 0.14,
        swayAmp: 0.25 + Math.random() * 0.55,
        swayFreq: 0.05 + Math.random() * 0.06,
        color: colors[(particles.length + i) % colors.length],
        shape: shapes[(particles.length + i) % shapes.length],
        alpha: 1,
        life: 0,
        maxLife: 120 + Math.floor(Math.random() * 65),
      });
    }
  };

  // Wave 1: center fan + dual side party cannons
  spawnBurst(width * 0.5, height * 0.34, -Math.PI / 2, 1.9, 52, 4.2, 10.5);
  spawnBurst(width * 0.14, height * 0.48, -Math.PI * 0.32, 0.72, 24, 5.2, 10.8);
  spawnBurst(width * 0.86, height * 0.48, -Math.PI * 0.68, 0.72, 24, 5.2, 10.8);

  const drawStar = (radius: number) => {
    ctx.beginPath();
    for (let i = 0; i < 8; i += 1) {
      const r = i % 2 === 0 ? radius : radius * 0.42;
      const a = (i * Math.PI) / 4;
      const sx = Math.cos(a) * r;
      const sy = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.closePath();
    ctx.fill();
  };

  let raf = 0;
  let frame = 0;
  const step = () => {
    frame += 1;
    // Wave 2: joyous follow-up shimmer burst around 320ms
    if (frame === 20) {
      spawnBurst(width * 0.3, height * 0.36, -Math.PI * 0.42, 1.0, 18, 3.6, 8.2);
      spawnBurst(width * 0.7, height * 0.36, -Math.PI * 0.58, 1.0, 18, 3.6, 8.2);
    }

    ctx.clearRect(0, 0, width, height);
    let alive = false;
    for (const p of particles) {
      p.life += 1;
      if (p.life > p.maxLife) continue;
      p.x += p.vx + Math.sin(p.life * p.swayFreq + p.tilt) * p.swayAmp;
      p.y += p.vy;
      p.vy = p.vy * 0.985 + 0.14;
      p.vx *= 0.975;
      p.rot += p.vRot;
      p.tilt += p.vTilt;
      const fadeStart = p.maxLife - 38;
      if (p.life > fadeStart) {
        p.alpha = Math.max(0, 1 - (p.life - fadeStart) / 38);
      }
      if (p.alpha <= 0.01 || p.y > height + 24) continue;
      alive = true;

      ctx.save();
      ctx.globalAlpha = p.alpha;
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.scale(1, Math.max(0.28, Math.abs(Math.cos(p.tilt))));
      ctx.fillStyle = p.color;
      if (p.shape === 'circle') {
        ctx.beginPath();
        ctx.arc(0, 0, p.size * 0.42, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.shape === 'star') {
        drawStar(p.size * 0.65);
      } else if (p.shape === 'ribbon') {
        ctx.fillRect(-p.size * 0.72, -p.size * 0.22, p.size * 1.44, p.size * 0.44);
      } else {
        ctx.fillRect(-p.size * 0.5, -p.size * 0.36, p.size, p.size * 0.72);
      }
      ctx.restore();
    }
    if (alive && frame < 230) {
      raf = window.requestAnimationFrame(step);
    } else {
      ctx.clearRect(0, 0, width, height);
    }
  };
  raf = window.requestAnimationFrame(step);
  return () => {
    if (raf) window.cancelAnimationFrame(raf);
  };
}

export function GamePersonaOnboardingDialog({
  open,
  mode,
  fullscreen = false,
  persona,
  account,
  games,
  getGameTitle,
  onClose,
  onDismissOnboarding,
  onRemixGame,
  onFillPrompt,
  onPlayGame,
  onExploreForYou,
  onUpgradeMax,
}: {
  open: boolean;
  mode: 'onboarding' | 'edit';
  fullscreen?: boolean;
  persona: GameCreatorPersona;
  account?: AccountSummary | null;
  games: GameCard[];
  getGameTitle: (game: GameCard) => string;
  onClose: () => void;
  onDismissOnboarding?: () => void;
  onRemixGame: (game: GameCard) => void;
  onFillPrompt: (prompt: string, optionsPatch?: Partial<ModeComposerOptions>) => void;
  onPlayGame: (game: GameCard) => void;
  onExploreForYou: () => void;
  onUpgradeMax: () => void;
}) {
  const { t: translate, locale } = useI18n();
  const t = useCallback<LocalTranslator>(
    (key, vars) => translate(key, vars, 'game for you'),
    [translate],
  );
  const dialogRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const confettiRef = useRef<HTMLCanvasElement>(null);
  const wasOpenRef = useRef(false);

  const [step, setStep] = useState(1);
  const [displayName, setDisplayName] = useState(persona.displayName);
  const [username, setUsername] = useState(persona.username);
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [usernameError, setUsernameError] = useState<string | null>(null);
  const [usernameCheck, setUsernameCheck] = useState<'idle' | 'checking' | 'available' | 'taken' | 'invalid'>('idle');
  const [avatarId, setAvatarId] = useState<GamePixelAvatarId>(persona.avatarId);
  const [avatarBackdrop, setAvatarBackdrop] = useState<GameAvatarBackdrop>(persona.avatarBackdrop);
  const [genres, setGenres] = useState<GameGenre[]>(persona.genres);
  const [regions, setRegions] = useState<GamePersonaRegion[]>(persona.regions);
  const [audiences, setAudiences] = useState<GamePersonaAudience[]>(persona.audiences);
  const [bio, setBio] = useState(persona.bio ?? '');
  const [promptSeed, setPromptSeed] = useState(0);
  const [confettiBurstKey, setConfettiBurstKey] = useState(0);
  const [rewardJustGranted, setRewardJustGranted] = useState(false);

  const handleClose = () => {
    if (mode === 'onboarding' && step < 4) {
      dismissGamePersonaOnboarding(account);
      onDismissOnboarding?.();
    }
    onClose();
  };

  useDialogBehavior({ open, onClose: handleClose, containerRef: dialogRef });

  // Focus the dialog surface on open so the header Close button's tooltip does not pop up unsolicited.
  useEffect(() => {
    if (!open) return;
    dialogRef.current?.focus({ preventScroll: true });
  }, [open]);

  // Sync fresh draft state only on the closed -> open transition so Step 4 store saves never reset step back to 1.
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    const accountName = account?.state === 'signed-in' ? account.user?.name?.trim() : '';
    const shouldSeedFun = !persona.onboardingCompletedAt
      && (!persona.displayName || persona.displayName === 'PixelMaker')
      && !accountName;
    const nextDisplay = accountName && (!persona.onboardingCompletedAt || persona.displayName === 'PixelMaker')
      ? accountName
      : shouldSeedFun
        ? generateFunGameHandle(locale)
        : persona.displayName;
    const usingAutoSeed = nextDisplay !== persona.displayName
      && (!persona.onboardingCompletedAt || persona.username === 'pixelmaker');
    const nextHandle = usingAutoSeed
      ? slugifyCreatorUsername(nextDisplay)
      : (normalizeCreatorUsername(persona.username) ?? slugifyCreatorUsername(nextDisplay));
    setStep(1);
    setDisplayName(nextDisplay);
    setUsername(nextHandle);
    setUsernameTouched(Boolean(persona.onboardingCompletedAt));
    setUsernameError(null);
    setUsernameCheck('idle');
    setAvatarId(persona.avatarId);
    setAvatarBackdrop(persona.avatarBackdrop);
    setGenres(persona.genres);
    setRegions(persona.regions);
    setAudiences(persona.audiences);
    setBio(persona.bio ?? '');
    setRewardJustGranted(false);
    setPromptSeed(0);
  }, [open, account?.state, account?.user?.name, persona, locale]);

  useEffect(() => {
    if (!open || (mode === 'onboarding' && step !== 1)) return;
    const trimmed = username.trim().replace(/^@+/, '');
    if (!trimmed) {
      setUsernameCheck('invalid');
      return;
    }
    const normalized = normalizeCreatorUsername(trimmed);
    if (!normalized) {
      setUsernameCheck('invalid');
      return;
    }
    if (normalized === persona.username) {
      setUsernameCheck('available');
      return;
    }
    setUsernameCheck('checking');
    let active = true;
    const timer = window.setTimeout(() => {
      void checkCreatorUsername(normalized).then(res => {
        if (!active) return;
        setUsernameCheck(res.available ? 'available' : (res.reason ?? 'taken'));
      });
    }, 220);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [open, mode, step, username, persona.username]);

  const draftPersona: GameCreatorPersona = useMemo(() => ({
    ...persona,
    username: normalizeCreatorUsername(username) ?? slugifyCreatorUsername(displayName.trim() || 'PixelMaker'),
    displayName: displayName.trim() || 'PixelMaker',
    avatarId,
    avatarBackdrop,
    genres,
    regions,
    audiences,
    ...(bio.trim() ? { bio: bio.trim() } : { bio: undefined }),
  }), [persona, username, displayName, avatarId, avatarBackdrop, genres, regions, audiences, bio]);

  const planTier = resolveGamePersonaPlanTier(account);
  const starterCreditEligible = isStarterCreditEligible(account);
  const isMaxPlan = planTier === 'max';
  const isPaidPlan = planTier === 'paid';
  const isFreePlan = planTier === 'free';
  const rawPlanName = account?.state === 'signed-in' && !account.billingUnavailable && account.plan?.trim()
    ? account.plan.trim()
    : '';
  const normalizedPlanName = rawPlanName.toLowerCase();
  const displayPlanName = rawPlanName ? planLabel(rawPlanName, translate) : '';
  const hasMediaIncluded = isMaxPlan || planMediaEntitlement(rawPlanName) === 'included';

  // Step 4: complete onboarding and only claim the $0.10 starter test credit for confirmed Free-plan accounts.
  useEffect(() => {
    if (!open || mode !== 'onboarding' || step !== 4) return;
    let active = true;
    void completeGamePersonaOnboarding(
      {
        username: draftPersona.username,
        displayName: draftPersona.displayName,
        avatarId: draftPersona.avatarId,
        avatarBackdrop: draftPersona.avatarBackdrop,
        genres: draftPersona.genres,
        regions: draftPersona.regions,
        audiences: draftPersona.audiences,
      },
      { claimCreditReward: starterCreditEligible },
    ).then(result => {
      if (active) setRewardJustGranted(result.rewardGrantedNow);
    });
    return () => {
      active = false;
    };
  }, [open, mode, step, starterCreditEligible]);

  // Step 4: trigger multi-wave celebratory confetti on entry or replay click.
  useEffect(() => {
    if (!open || mode !== 'onboarding' || step !== 4) return;
    return launchConfetti(confettiRef.current);
  }, [open, mode, step, confettiBurstKey]);

  const matchedGames = useMemo(() => {
    if (mode !== 'onboarding' || step !== 5) return EMPTY_MATCHED_GAMES;
    const signals = hydrateForYouSignals({ persona: draftPersona });
    return scoreAndRankGames(
      games.map(g => ({
        ...g,
        creatorKey: g.external?.author ?? g.genre,
      })),
      signals,
    ).map(entry => entry.item);
  }, [mode, step, games, draftPersona]);

  const generatedPrompt = useMemo(
    () => (mode === 'onboarding' && step === 5 ? generatePersonaGamePrompt(draftPersona, locale, promptSeed) : null),
    [mode, step, draftPersona, locale, promptSeed],
  );

  const onToggleGenre = useCallback((genre: GameGenre) => {
    setGenres(prev => (prev.includes(genre) ? prev.filter(item => item !== genre) : [...prev, genre]));
  }, []);

  const onToggleRegion = useCallback((region: GamePersonaRegion) => {
    setRegions(prev => (prev.includes(region) ? prev.filter(item => item !== region) : [...prev, region]));
  }, []);

  const onToggleAudience = useCallback((audience: GamePersonaAudience) => {
    setAudiences(prev => (prev.includes(audience) ? prev.filter(item => item !== audience) : [...prev, audience]));
  }, []);

  const shuffleAvatar = useCallback(() => {
    const nextAvatar = GAME_PIXEL_AVATAR_IDS[Math.floor(Math.random() * GAME_PIXEL_AVATAR_IDS.length)];
    const nextBackdrop = GAME_AVATAR_BACKDROPS[Math.floor(Math.random() * GAME_AVATAR_BACKDROPS.length)];
    setAvatarId(nextAvatar);
    setAvatarBackdrop(nextBackdrop);
  }, []);

  if (!open) return null;

  const handleSaveEdit = async () => {
    const validHandle = normalizeCreatorUsername(username);
    if (!validHandle) {
      setUsernameError(t('Use 3–30 lowercase letters, numbers, hyphens, or underscores.'));
      return;
    }
    setUsernameError(null);
    const result = await saveGamePersonaChecked({
      username: validHandle,
      displayName: draftPersona.displayName,
      avatarId: draftPersona.avatarId,
      avatarBackdrop: draftPersona.avatarBackdrop,
      genres: draftPersona.genres,
      regions: draftPersona.regions,
      audiences: draftPersona.audiences,
      bio: draftPersona.bio,
    });
    if (!result.ok) {
      setUsernameError(
        result.code === 'USERNAME_TAKEN'
          ? t('That username is already taken. Try another one.')
          : t('Use 3–30 lowercase letters, numbers, hyphens, or underscores.'),
      );
      return;
    }
    onClose();
  };

  const stepHeaders = [
    { title: t('Pick your game persona'), subtitle: t('Choose a playful creator name and retro pixel avatar. You can change this anytime.') },
    { title: t('What kinds of games do you want to make?'), subtitle: t('Pick one or more genres to personalize your templates and inspiration feed.') },
    { title: t('Target regions & players'), subtitle: t('We will tailor market trends, platform news, and game picks for your audience.') },
    {
      title: t('Your persona is ready!'),
      subtitle: isMaxPlan
        ? (normalizedPlanName === 'max'
          ? t('Your Max creative studio is personalized and ready to launch.')
          : t('Your {plan} workspace is personalized and ready — pick how you want to begin.', { plan: displayPlanName }))
        : isPaidPlan
          ? t('Your {plan} workspace is personalized and ready — pick how you want to begin.', { plan: displayPlanName })
          : isFreePlan
            ? t('Enjoy your starter test credit and pick how you want to begin.')
            : t('Your personalized game studio is ready — pick how you want to begin.'),
    },
    { title: t('Your personalized launchpad'), subtitle: t('Jump straight into building or playing based on your game persona.') },
  ];

  const headerCopy = mode === 'edit'
    ? { title: t('Edit game persona'), subtitle: t('Update your pixel identity and preferences to tune "For you".') }
    : stepHeaders[step - 1];

  const updateDisplayName = (value: string) => {
    setDisplayName(value);
    if (!usernameTouched) {
      setUsername(slugifyCreatorUsername(value));
      setUsernameError(null);
    }
  };

  const renderIdentityFields = () => (
    <>
      <div className="om-persona-identity-preview">
        <GamePixelAvatar avatarId={avatarId} backdrop={avatarBackdrop} size={52} />
        <div className="om-persona-name-row">
          <input
            type="text"
            className="om-persona-name-input"
            value={displayName}
            maxLength={48}
            aria-label={t('Creator name')}
            placeholder={t('Enter your game studio name…')}
            onChange={event => updateDisplayName(event.target.value)}
          />
          <Button
            variant="plain"
            type="button"
            className="om-persona-btn-tonal"
            onClick={() => updateDisplayName(generateFunGameHandle(locale, Math.floor(Math.random() * 100)))}
          >
            <RemixIcon name="refresh-line" size={14} />
            <span>{t('Random name')}</span>
          </Button>
        </div>
      </div>

      <div className="om-persona-section">
        <div className="om-persona-section-head">
          <span className="om-persona-section-label">{t('Public username')}</span>
          <span className="om-creator-username-status" data-state={usernameError || usernameCheck === 'invalid' || usernameCheck === 'taken' ? 'error' : usernameCheck === 'available' ? 'ok' : undefined}>
            {usernameError
              ? usernameError
              : usernameCheck === 'invalid'
                ? t('Use 3–30 lowercase letters, numbers, hyphens, or underscores.')
                : usernameCheck === 'taken'
                  ? t('That username is already taken. Try another one.')
                  : usernameCheck === 'available'
                    ? t('Username available')
                    : t('Used for your public creator profile link')}
          </span>
        </div>
        <div className="om-persona-name-row">
          <div className="om-persona-username-wrap">
            <span className="om-persona-username-prefix" aria-hidden="true">@</span>
            <input
              type="text"
              className="om-persona-username-input"
              value={username}
              maxLength={30}
              aria-label={t('Public username')}
              placeholder={t('your-username')}
              onChange={event => {
                setUsernameTouched(true);
                setUsernameError(null);
                setUsername(event.target.value.replace(/^@+/, '').toLowerCase());
              }}
            />
          </div>
          <Button
            variant="plain"
            type="button"
            className="om-persona-btn-tonal"
            onClick={() => {
              const salt = Math.random().toString(36).slice(2, 6);
              setUsernameTouched(true);
              setUsernameError(null);
              setUsername(slugifyCreatorUsername(displayName || 'maker', salt));
            }}
          >
            <RemixIcon name="refresh-line" size={14} />
            <span>{t('Random handle')}</span>
          </Button>
        </div>
      </div>

      <PersonaAvatarPicker
        avatarId={avatarId}
        avatarBackdrop={avatarBackdrop}
        onSelectAvatar={setAvatarId}
        onShuffleAvatar={shuffleAvatar}
        t={t}
      />

      <PersonaBackdropPicker
        avatarBackdrop={avatarBackdrop}
        onSelectBackdrop={setAvatarBackdrop}
        t={t}
      />
    </>
  );

  const renderGenreFields = () => (
    <PersonaGenrePicker
      genres={genres}
      onToggleGenre={onToggleGenre}
      t={t}
      translate={translate}
    />
  );

  const renderRegionAndAudienceFields = () => (
    <PersonaRegionAudiencePicker
      regions={regions}
      audiences={audiences}
      onToggleRegion={onToggleRegion}
      onToggleAudience={onToggleAudience}
      t={t}
    />
  );

  const modal = (
    <div
      ref={backdropRef}
      className="om-game-modal-backdrop"
      data-fullscreen={fullscreen ? 'true' : undefined}
      onClick={event => {
        if (event.target === event.currentTarget) handleClose();
      }}
    >
      <div
        ref={dialogRef}
        className="om-game-modal"
        data-fullscreen={fullscreen ? 'true' : undefined}
        data-wide={mode === 'onboarding' && step === 5 ? 'true' : undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby="om-persona-modal-title"
        tabIndex={-1}
      >
        {mode === 'onboarding' && step === 4 && (
          <canvas ref={confettiRef} className="om-game-modal-confetti" aria-hidden="true" />
        )}

        <div className="om-game-modal-head">
          <div className="om-game-modal-title-group">
            {mode === 'onboarding' && (
              <div className="om-game-modal-meta-row">
                <span className="om-game-modal-step-pill">
                  <RemixIcon name="sparkling-line" size={12} />
                  <span>{t('Step {current} of {total}', { current: step, total: TOTAL_STEPS })}</span>
                </span>
                {account?.state === 'signed-in' && planTier !== 'unknown' && (
                  <span
                    className="om-persona-plan-pill"
                    data-tier={planTier}
                    data-testid="persona-plan-pill"
                  >
                    <RemixIcon
                      name={isMaxPlan ? 'shield-check-fill' : isPaidPlan ? 'flashlight-fill' : 'sparkling-fill'}
                      size={12}
                    />
                    <span>
                      {isMaxPlan
                        ? (normalizedPlanName === 'max'
                          ? t('Max plan active')
                          : t('{plan} active', { plan: displayPlanName }))
                        : isPaidPlan
                          ? t('{plan} active', { plan: displayPlanName })
                          : t('{plan} · $0.10 starter bonus', { plan: displayPlanName })}
                    </span>
                  </span>
                )}
              </div>
            )}
            <h2 id="om-persona-modal-title">{headerCopy.title}</h2>
            <p>{headerCopy.subtitle}</p>
          </div>
          <Tooltip label={translate('Close')} portalContainer={backdropRef}>
            <IconButton
              variant="plain"
              type="button"
              className="om-game-modal-close"
              aria-label={translate('Close')}
              onClick={handleClose}
              icon={<RemixIcon name="close-line" size={18} />}
            />
          </Tooltip>
        </div>

        {mode === 'onboarding' && (
          <div className="om-game-modal-progress" aria-hidden="true">
            {Array.from({ length: TOTAL_STEPS }, (_, idx) => (
              <span
                key={idx}
                className="om-game-modal-progress-bar"
                data-done={idx + 1 <= step ? 'true' : undefined}
              />
            ))}
          </div>
        )}

        <div className="om-game-modal-body">
          {mode === 'edit' ? (
            <>
              {renderIdentityFields()}
              <div className="om-persona-section">
                <span className="om-persona-section-label">{t('Creator bio')}</span>
                <textarea
                  className="om-persona-bio-input"
                  value={bio}
                  maxLength={160}
                  placeholder={t('Tell players what kind of games you love making…')}
                  onChange={event => setBio(event.target.value)}
                />
              </div>
              {renderGenreFields()}
              {renderRegionAndAudienceFields()}
            </>
          ) : step === 1 ? (
            <>
              {account?.state === 'signed-in' && planTier !== 'unknown' && (
                <div
                  className="om-persona-plan-banner"
                  data-tier={planTier}
                  data-testid="persona-plan-banner"
                >
                  <div className="om-persona-plan-banner-icon" aria-hidden="true">
                    <RemixIcon
                      name={isMaxPlan ? 'shield-check-fill' : isPaidPlan ? 'flashlight-fill' : 'sparkling-fill'}
                      size={16}
                    />
                  </div>
                  <div className="om-persona-plan-banner-copy">
                    <strong>
                      {isMaxPlan
                        ? (normalizedPlanName === 'max'
                          ? t('Max plan active · All creative perks unlocked')
                          : t('{plan} active · All creative perks unlocked', { plan: displayPlanName }))
                        : isPaidPlan
                          ? t('{plan} active · Personalize your studio', { plan: displayPlanName })
                          : t('{plan} · Complete setup to unlock $0.10 starter credit', { plan: displayPlanName })}
                    </strong>
                    <p>
                      {isMaxPlan || (isPaidPlan && hasMediaIncluded)
                        ? t('Set your game persona in 3 quick steps to tailor templates, market trends, and AI prompts for your studio.')
                        : isPaidPlan
                          ? t('Finish 3 quick steps to tailor game templates, trends, and prompts. Upgrade to Plus or Max anytime for custom AI art, 3D, and audio.')
                          : t('Finish 3 quick steps to get personalized templates, trends, and $0.10 starter test credit. Upgrade anytime for custom AI art, 3D, and audio.')}
                    </p>
                  </div>
                </div>
              )}
              {renderIdentityFields()}
            </>
          ) : step === 2 ? (
            renderGenreFields()
          ) : step === 3 ? (
            renderRegionAndAudienceFields()
          ) : step === 4 ? (
            <>
              <div className="om-persona-celebrate-card" data-backdrop={avatarBackdrop}>
                <span className="om-persona-celebrate-spark om-persona-celebrate-spark-1" aria-hidden="true" />
                <span className="om-persona-celebrate-spark om-persona-celebrate-spark-2" aria-hidden="true" />
                <span className="om-persona-celebrate-spark om-persona-celebrate-spark-3" aria-hidden="true" />
                <span className="om-persona-celebrate-spark om-persona-celebrate-spark-4" aria-hidden="true" />
                <Button
                  variant="plain"
                  type="button"
                  className="om-persona-celebrate-avatar-ring"
                  aria-label={t('Celebrate again')}
                  onClick={() => setConfettiBurstKey(count => count + 1)}
                >
                  <GamePixelAvatar avatarId={avatarId} backdrop={avatarBackdrop} size={64} />
                </Button>
                <span className="om-persona-credit-badge" data-testid="persona-credit-reward">
                  <RemixIcon
                    name={isMaxPlan ? 'shield-check-fill' : isPaidPlan ? 'flashlight-fill' : 'sparkling-fill'}
                    size={15}
                  />
                  <span>
                    {isMaxPlan
                      ? (normalizedPlanName === 'max'
                        ? t('Max creative perks active')
                        : t('{plan} active', { plan: displayPlanName }))
                      : isPaidPlan
                        ? t('{plan} active', { plan: displayPlanName })
                        : isFreePlan
                          ? t('+$0.10 test credit unlocked')
                          : t('Game persona ready')}
                  </span>
                </span>
                <h3>{t('Welcome, {name}!', { name: draftPersona.displayName })}</h3>
                <p>
                  {isMaxPlan
                    ? (normalizedPlanName === 'max'
                      ? t('Your Max workspace and game persona are synced. Templates, trends, and prompts now match your creative style.')
                      : t('Your {plan} workspace and game persona are synced. Templates, trends, and prompts now match your creative style.', { plan: displayPlanName }))
                    : isPaidPlan
                      ? t('Your {plan} workspace and game persona are synced. Templates, trends, and prompts now match your creative style.', { plan: displayPlanName })
                      : isFreePlan
                        ? (rewardJustGranted
                          ? t('We added $0.10 in starter test credits for your game persona so you can try building right away.')
                          : t('Your game persona and $0.10 starter test credit are ready to use across your workspace.'))
                        : t('Your game persona is synced. Templates, trends, and prompts now match your creative style.')}
                </p>
              </div>

              {!isMaxPlan ? (
                <div className="om-persona-upgrade-card">
                  <div className="om-persona-upgrade-head">
                    <strong>
                      {isPaidPlan && hasMediaIncluded
                        ? t('Step up to Max for higher creative limits')
                        : t('Unlock advanced game creation with Max')}
                    </strong>
                    <span className="om-persona-upgrade-tier">{isPaidPlan && hasMediaIncluded ? 'Max' : 'Plus / Max'}</span>
                  </div>
                  <ul className="om-persona-upgrade-perks">
                    <li>
                      <span className="om-persona-upgrade-perk-icon" data-tone="brand" aria-hidden="true">
                        <RemixIcon name="palette-line" size={14} />
                      </span>
                      <span>{t('Generate custom game artwork, sprites & covers with top image models')}</span>
                    </li>
                    <li>
                      <span className="om-persona-upgrade-perk-icon" data-tone="agent" aria-hidden="true">
                        <RemixIcon name="gamepad-line" size={14} />
                      </span>
                      <span>{t('Create playable 3D worlds, characters & interactive props')}</span>
                    </li>
                    <li>
                      <span className="om-persona-upgrade-perk-icon" data-tone="video" aria-hidden="true">
                        <RemixIcon name="sparkling-line" size={14} />
                      </span>
                      <span>{t('Produce voiceovers, sound effects & launch trailers right inside OpenGame')}</span>
                    </li>
                  </ul>
                  <div className="om-persona-upgrade-actions">
                    <Button
                      variant="plain"
                      type="button"
                      className="om-persona-btn-primary"
                      onClick={() => {
                        onClose();
                        onUpgradeMax();
                      }}
                    >
                      {t('Upgrade to Max')}
                    </Button>
                    <Button
                      variant="plain"
                      type="button"
                      className="om-persona-btn-tonal"
                      onClick={() => setStep(5)}
                    >
                      {starterCreditEligible ? t('Continue with $0.10 credit') : t('Continue to launchpad')}
                    </Button>
                    <Button
                      variant="plain"
                      type="button"
                      className="om-persona-btn-tonal"
                      onClick={() => {
                        onClose();
                        onExploreForYou();
                      }}
                    >
                      {t('Not now, explore "For you"')}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="om-persona-upgrade-card">
                  <div className="om-persona-upgrade-head">
                    <strong>
                      {normalizedPlanName === 'max'
                        ? t('Max creative perks active')
                        : t('{plan} active · All creative perks unlocked', { plan: displayPlanName })}
                    </strong>
                    <Button
                      variant="plain"
                      type="button"
                      className="om-persona-btn-primary"
                      onClick={() => setStep(5)}
                    >
                      {t('Pick your first move')}
                    </Button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="om-persona-launchpad">
              <div className="om-persona-launch-block">
                <div className="om-persona-launch-head">
                  <strong>
                    <RemixIcon name="layout-grid-line" size={16} />
                    <span>{t('1. Remix a matched template')}</span>
                  </strong>
                </div>
                <div className="om-persona-launch-templates">
                  {matchedGames.slice(0, 3).map(game => {
                    const img = coverUrl(game) ?? genreCovers[game.genre];
                    const title = getGameTitle(game);
                    return (
                      <Button
                        key={game.id}
                        variant="plain"
                        type="button"
                        className="om-persona-launch-template"
                        onClick={() => {
                          recordGameForYouAction({
                            itemId: game.id,
                            kind: 'game',
                            action: 'remix',
                            tags: { genres: [game.genre] },
                          });
                          onClose();
                          onRemixGame(game);
                        }}
                      >
                        {img && <img src={img} alt="" />}
                        <span>{title}</span>
                      </Button>
                    );
                  })}
                </div>
              </div>

              <div className="om-persona-launch-block">
                <div className="om-persona-launch-head">
                  <strong>
                    <RemixIcon name="robot-line" size={16} />
                    <span>{t('2. Build from a tailored AI prompt')}</span>
                  </strong>
                  <Button
                    variant="plain"
                    type="button"
                    className="om-persona-btn-tonal"
                    onClick={() => setPromptSeed(value => value + 1)}
                  >
                    <RemixIcon name="refresh-line" size={14} />
                    <span>{t('Shuffle idea')}</span>
                  </Button>
                </div>
                <div className="om-persona-prompt-preview">{generatedPrompt?.prompt}</div>
                <div className="om-persona-launch-row">
                  <p>{t('Fills the Super Agent prompt box with your genre & audience settings.')}</p>
                  <Button
                    variant="plain"
                    type="button"
                    className="om-persona-btn-primary"
                    onClick={() => {
                      onClose();
                      if (generatedPrompt) {
                        onFillPrompt(generatedPrompt.prompt, generatedPrompt.optionsPatch);
                      }
                    }}
                  >
                    <RemixIcon name="sparkling-fill" size={14} />
                    <span>{t('Fill into Agent')}</span>
                  </Button>
                </div>
              </div>

              {matchedGames[0] && (
                <div className="om-persona-launch-block">
                  <div className="om-persona-launch-head">
                    <strong>
                      <RemixIcon name="play-circle-line" size={16} />
                      <span>{t('3. Play matched games right away')}</span>
                    </strong>
                    <Button
                      variant="plain"
                      type="button"
                      className="om-persona-btn-tonal"
                      onClick={() => {
                        onClose();
                        onPlayGame(matchedGames[0]);
                      }}
                    >
                      <RemixIcon name="play-fill" size={14} />
                      <span>{t('Play now')}</span>
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="om-game-modal-foot">
          {mode === 'edit' ? (
            <>
              <Button variant="plain" type="button" className="om-persona-btn-tonal" onClick={onClose}>
                {translate('Cancel')}
              </Button>
              <div className="om-game-modal-foot-actions">
                <Button
                  variant="plain"
                  type="button"
                  className="om-persona-btn-tonal"
                  onClick={() => void resetGamePersona().then(onClose)}
                >
                  <RemixIcon name="refresh-line" size={14} />
                  <span>{t('Reset persona')}</span>
                </Button>
                <Button variant="plain" type="button" className="om-persona-btn-primary" onClick={() => void handleSaveEdit()}>
                  {t('Save persona')}
                </Button>
              </div>
            </>
          ) : step <= 3 ? (
            <>
              {step > 1 ? (
                <Button variant="plain" type="button" className="om-persona-btn-tonal" onClick={() => setStep(step - 1)}>
                  <RemixIcon name="arrow-left-line" size={14} />
                  <span>{t('Back')}</span>
                </Button>
              ) : (
                <Button variant="plain" type="button" className="om-persona-btn-tonal" onClick={handleClose}>
                  {t('Skip for now')}
                </Button>
              )}
              <div className="om-game-modal-foot-actions">
                <Button
                  variant="plain"
                  type="button"
                  className="om-persona-btn-primary"
                  onClick={() => {
                    if (step === 1) {
                      const normalized = normalizeCreatorUsername(username);
                      if (!normalized) {
                        setUsernameError(t('Use 3–30 lowercase letters, numbers, hyphens, or underscores.'));
                        return;
                      }
                      if (usernameCheck === 'taken') {
                        setUsernameError(t('That username is already taken. Try another one.'));
                        return;
                      }
                    }
                    setStep(step + 1);
                  }}
                >
                  <span>{step === 3 ? (starterCreditEligible ? t('Finish & claim $0.10') : t('Finish setup')) : t('Next')}</span>
                  <RemixIcon name="arrow-right-line" size={14} />
                </Button>
              </div>
            </>
          ) : step === 4 ? (
            <>
              <Button variant="plain" type="button" className="om-persona-btn-tonal" onClick={() => setStep(3)}>
                <RemixIcon name="arrow-left-line" size={14} />
                <span>{t('Back')}</span>
              </Button>
              <div className="om-game-modal-foot-actions">
                <Button variant="plain" type="button" className="om-persona-btn-primary" onClick={() => setStep(5)}>
                  <span>{t('Choose what to do next')}</span>
                  <RemixIcon name="arrow-right-line" size={14} />
                </Button>
              </div>
            </>
          ) : (
            <>
              <Button variant="plain" type="button" className="om-persona-btn-tonal" onClick={() => setStep(4)}>
                <RemixIcon name="arrow-left-line" size={14} />
                <span>{t('Back')}</span>
              </Button>
              <div className="om-game-modal-foot-actions">
                <Button
                  variant="plain"
                  type="button"
                  className="om-persona-btn-primary"
                  onClick={() => {
                    onClose();
                    onExploreForYou();
                  }}
                >
                  <span>{t('Browse "For you" feed')}</span>
                  <RemixIcon name="arrow-right-line" size={14} />
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' && document.body ? createPortal(modal, document.body) : modal;
}
