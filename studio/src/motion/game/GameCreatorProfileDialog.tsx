import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useRef } from 'react';
import { createPortal } from 'react-dom';
import type { GameCard } from '../../../../shared/game-contract';
import type { GameCreatorPersona } from '../../../../shared/game-persona-contract';
import { Tooltip } from '../../components/ui/Tooltip';
import { useDialogBehavior } from '../../components/ui/useDialogBehavior';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import { coverUrl, genreCovers, genreLabels } from './gameCatalog';
import { formatCommunityCount } from './gameCommunityFeedData';
import { displayGamePlays } from './gameFeedEngine';
import { GamePixelAvatar } from './gamePixelAvatars';
import './gamePersona.css';

export function GameCreatorProfileDialog({
  open,
  persona,
  myGames,
  likedCount,
  followingCount,
  getGameTitle,
  onClose,
  onEditPersona,
  onShareProfile,
  onPlayGame,
  onShareGame,
  onCreateWithPrompt,
  onBrowseTemplates,
}: {
  open: boolean;
  persona: GameCreatorPersona;
  myGames: GameCard[];
  likedCount: number;
  followingCount: number;
  getGameTitle: (game: GameCard) => string;
  onClose: () => void;
  onEditPersona: () => void;
  onShareProfile: () => void;
  onPlayGame: (game: GameCard) => void;
  onShareGame: (game: GameCard) => void;
  onCreateWithPrompt: () => void;
  onBrowseTemplates: () => void;
}) {
  const { t: translate, locale } = useI18n();
  const t = (key: string, vars?: Record<string, string | number>) => translate(key, vars, 'game for you');
  const dialogRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);

  useDialogBehavior({ open, onClose, containerRef: dialogRef });

  if (!open) return null;

  const totalPlays = myGames.reduce(
    (sum, game) => sum + displayGamePlays(game),
    0,
  );

  const modal = (
    <div
      ref={backdropRef}
      className="om-game-modal-backdrop"
      onClick={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="om-game-modal"
        data-wide="true"
        role="dialog"
        aria-modal="true"
        aria-labelledby="om-creator-profile-title"
        tabIndex={-1}
      >
        <div className="om-game-modal-head">
          <div className="om-game-modal-title-group">
            <h2 id="om-creator-profile-title">{t('Creator profile')}</h2>
            <p>{t('Your public pixel identity and created games.')}</p>
          </div>
          <Tooltip label={translate('Close')} portalContainer={backdropRef}>
            <IconButton
              variant="plain"
              type="button"
              className="om-game-modal-close"
              aria-label={translate('Close')}
              onClick={onClose}
              icon={<RemixIcon name="close-line" size={18} />}
            />
          </Tooltip>
        </div>

        <div className="om-game-modal-body">
          <div className="om-creator-profile-hero">
            <GamePixelAvatar
              avatarId={persona.avatarId}
              backdrop={persona.avatarBackdrop}
              size={64}
            />
            <div className="om-creator-profile-meta">
              <h3>{persona.displayName}</h3>
              {persona.bio && <p style={{ margin: 0, fontSize: 'var(--motion-text-sm)', color: 'var(--motion-muted)' }}>{persona.bio}</p>}
              <div className="om-creator-profile-stats">
                <span>{t('{count} games', { count: myGames.length })}</span>
                <span>{t('{count} plays', { count: formatCommunityCount(totalPlays, locale) })}</span>
                <span>{t('{count} following', { count: followingCount })}</span>
                <span>{t('{count} likes', { count: likedCount })}</span>
                {persona.creditRewardClaimedAt && (
                  <span className="om-persona-credit-badge">
                    <RemixIcon name="sparkling-fill" size={12} />
                    <span>{t('$0.10 credit')}</span>
                  </span>
                )}
              </div>
              {persona.genres.length > 0 && (
                <div className="om-persona-pill-wrap">
                  {persona.genres.map(genre => (
                    <span key={genre} className="om-game-modal-step-pill">
                      {translate(genreLabels[genre])}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="om-creator-profile-actions">
            <Button
              variant="plain"
              type="button"
              className="om-persona-btn-primary"
              onClick={onShareProfile}
            >
              <RemixIcon name="share-forward-line" size={15} />
              <span>{t('Share creator profile')}</span>
            </Button>
            <Button
              variant="plain"
              type="button"
              className="om-persona-btn-tonal"
              onClick={() => {
                onClose();
                onEditPersona();
              }}
            >
              <RemixIcon name="edit-line" size={15} />
              <span>{t('Edit persona')}</span>
            </Button>
          </div>

          <div className="om-persona-section">
            <span className="om-persona-section-label">
              {t('Published & workspace games ({count})', { count: myGames.length })}
            </span>
            {myGames.length === 0 ? (
              <div className="om-creator-profile-empty">
                <RemixIcon name="gamepad-line" size={24} />
                <span>{t('No created games yet. Start from a tailored AI idea or remix a template!')}</span>
                <div className="om-creator-profile-actions">
                  <Button
                    variant="plain"
                    type="button"
                    className="om-persona-btn-primary"
                    onClick={() => {
                      onClose();
                      onCreateWithPrompt();
                    }}
                  >
                    <RemixIcon name="sparkling-fill" size={14} />
                    <span>{t('Create with AI prompt')}</span>
                  </Button>
                  <Button
                    variant="plain"
                    type="button"
                    className="om-persona-btn-tonal"
                    onClick={() => {
                      onClose();
                      onBrowseTemplates();
                    }}
                  >
                    <span>{t('Browse templates')}</span>
                  </Button>
                </div>
              </div>
            ) : (
              <div className="om-creator-profile-games">
                {myGames.map(game => {
                  const img = coverUrl(game) ?? genreCovers[game.genre];
                  const title = getGameTitle(game);
                  return (
                    <article key={game.id} className="om-creator-profile-game-card">
                      <div className="om-creator-profile-game-cover">
                        {img && <img src={img} alt="" />}
                      </div>
                      <strong>{title}</strong>
                      <div className="om-creator-profile-game-foot">
                        <span style={{ fontSize: 'var(--motion-text-xs)', color: 'var(--motion-dim)' }}>
                          {formatCommunityCount(displayGamePlays(game), locale)}
                        </span>
                        <div style={{ display: 'inline-flex', gap: 'var(--motion-space-4)' }}>
                          <Tooltip label={t('Share')} portalContainer={backdropRef}>
                            <IconButton
                              variant="plain"
                              type="button"
                              className="om-persona-icon-btn"
                              aria-label={`${t('Share')}: ${title}`}
                              onClick={() => onShareGame(game)}
                              icon={<RemixIcon name="share-forward-line" size={14} />}
                            />
                          </Tooltip>
                          <Button
                            variant="plain"
                            type="button"
                            className="om-persona-btn-tonal"
                            onClick={() => {
                              onClose();
                              onPlayGame(game);
                            }}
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
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' && document.body ? createPortal(modal, document.body) : modal;
}
