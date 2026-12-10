import { Button } from 'open-design-ui/button';
import { useEffect, useState } from 'react';
import {
  bundledGameToolbox,
  type GameToolboxCatalog,
  type GameToolboxEntry,
} from '../../../shared/game-toolbox';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { reportGameToolboxClick, reportGameToolboxShown } from '../motion/game/gameTracking';
import { motionApi } from '../motion/useWorkspace';

// Thumbnails are looked up by the file name the registry gives; a missing file falls back to the icon.
const thumbnailUrls = Object.fromEntries(
  Object.entries(import.meta.glob('./art/game-toolbox/*.{svg,webp}', { eager: true, query: '?url', import: 'default' }) as Record<string, string>)
    .map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1), url]),
);

function isCatalog(value: unknown): value is GameToolboxCatalog {
  return Boolean(value && Array.isArray((value as GameToolboxCatalog).services));
}

/** Live toolbox from the local game service; falls back to the bundled snapshot. */
export function useGameToolbox(active: boolean) {
  const [catalog, setCatalog] = useState<GameToolboxCatalog>(bundledGameToolbox);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    motionApi<GameToolboxCatalog>('/game-toolbox')
      .then(next => { if (!cancelled && isCatalog(next)) setCatalog(next); })
      .catch(() => { /* keep the bundled snapshot */ });
    return () => { cancelled = true; };
  }, [active]);
  return catalog;
}

export function GameToolbox({
  catalog,
  targetTitle,
  attachmentsFull = false,
  onTry,
}: {
  catalog: GameToolboxCatalog;
  /**
   * Title of the user's game the service acts on (attached to the composer by `onTry`), or null
   * when there is none yet: a first game-mode message with no attached game would create a new
   * game instead of running the service, so Try it stays disabled until a game exists.
   */
  targetTitle: string | null;
  /** The composer cannot take the target game: it already holds the maximum number of attachments. */
  attachmentsFull?: boolean;
  /** Attach the target game and put the service prompt in the composer. */
  onTry: (prompt: string) => void;
}) {
  const { t } = useI18n();
  const services = catalog.services;

  useEffect(() => {
    reportGameToolboxShown(services.length);
    // One view each time the tab opens, not per catalog refresh.
  }, []);

  return (
    <section className="om-sa-toolbox" aria-label={t('Game Toolbox')}>
      <p className="om-sa-toolbox-intro">
        {t('Services the Agent can run for your game. Pick one to start, or just say it in the conversation.')}
        {' '}
        {!targetTitle
          ? t('Make a game above first; these services work on a game you made.')
          : attachmentsFull
            ? t('Remove an attachment from the composer first to use Try it.')
            : t('Try it works on your latest game: {title}.', { title: targetTitle })}
      </p>
      <ul className="om-sa-toolbox-grid">
        {services.map((service, index) => (
          <ToolboxCard
            key={service.id}
            service={service}
            hasTarget={Boolean(targetTitle)}
            attachmentsFull={attachmentsFull}
            onTry={() => {
              reportGameToolboxClick(service.id, index + 1);
              onTry(t(service.prompt));
            }}
          />
        ))}
      </ul>
    </section>
  );
}

function ToolboxCard({ service, hasTarget, attachmentsFull, onTry }: { service: GameToolboxEntry; hasTarget: boolean; attachmentsFull: boolean; onTry: () => void }) {
  const { t } = useI18n();
  const available = service.availability === 'available';
  const ready = available && hasTarget && !attachmentsFull;
  const blockedLabel = !available ? t('Coming soon') : !hasTarget ? t('Make a game first') : t('Attachments full');
  const thumbnail = service.thumbnail ? thumbnailUrls[service.thumbnail] : undefined;
  return (
    <li className="om-sa-toolbox-card" data-service={service.id} data-availability={service.availability}>
      {thumbnail && <img className="om-sa-toolbox-thumb" src={thumbnail} alt="" loading="lazy" decoding="async" />}
      <div className="om-sa-toolbox-card-head">
        {!thumbnail && (
          <span className="om-sa-toolbox-icon" aria-hidden="true">
            <RemixIcon name={service.icon} size={20} />
          </span>
        )}
        <h3 className="om-sa-toolbox-title">{t(service.title)}</h3>
        {service.badge === 'official' && <span className="om-sa-toolbox-badge" data-tone="official">{t('Official')}</span>}
        {!available && <span className="om-sa-toolbox-badge" data-tone="soon">{t('Coming soon')}</span>}
      </div>
      <p className="om-sa-toolbox-summary">{t(service.summary)}</p>
      <dl className="om-sa-toolbox-facts">
        <div>
          <dt>{t('When to use')}</dt>
          <dd>{t(service.scenario)}</dd>
        </div>
        <div>
          <dt>{t('How to use')}</dt>
          <dd>{t('Say “{phrase}” in the conversation', { phrase: t(service.invoke) })}</dd>
        </div>
      </dl>
      <Button
        variant={ready ? 'primary' : 'plain'}
        size="sm"
        type="button"
        className={ready ? 'om-sa-toolbox-try' : 'om-sa-toolbox-try om-sa-toolbox-try-blocked'}
        disabled={!ready}
        data-composer-source
        onClick={onTry}
      >
        <RemixIcon name={ready ? 'arrow-right-line' : available ? 'gamepad-line' : 'time-line'} size={14} />
        <span>{ready ? t('Try it') : blockedLabel}</span>
      </Button>
    </li>
  );
}
