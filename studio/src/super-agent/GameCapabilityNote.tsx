// Conversation note under a finished game: the capabilities it already has and the ones the Agent
// suggests next. Adding sends one request to the Agent; "Not needed" hides that suggestion for this game.
// Studio never adds a capability by itself, and planned capabilities are never suggested.
import { useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { SuperAgentGameCapabilityReport } from '../../../shared/super-agent';
import { RemixIcon } from '../icons/RemixIcons';
import { useI18n } from '../i18n/I18n';
import {
  dismissCapability,
  gameCapability,
  integratedCapabilities,
  isPickableCapability,
  readDismissedCapabilities,
  visibleCapabilitySuggestions,
  type GameCapabilityId,
} from './gameCapabilities';
import './gameCapabilities.css';

export function GameCapabilityNote({ gameId, report, busy, onSend }: {
  gameId: string;
  report: SuperAgentGameCapabilityReport | undefined;
  /** The Agent is running; adding waits until the turn ends. */
  busy: boolean;
  onSend: (prompt: string) => void | Promise<unknown>;
}) {
  const { t } = useI18n();
  const [dismissed, setDismissed] = useState(() => readDismissedCapabilities(gameId));
  const [sent, setSent] = useState<ReadonlySet<GameCapabilityId>>(() => new Set());
  const integrated = integratedCapabilities(report);
  // Sent rows stay visible with their state until the game reports them as integrated.
  const suggestions = visibleCapabilitySuggestions(report, dismissed);
  if (!integrated.length && !suggestions.length) return null;

  return (
    <div className="om-game-cap-note" role="group" aria-label={t('Game capabilities')} data-testid="game-capability-note">
      {integrated.length > 0 && (
        <div className="om-game-cap-integrated">
          <span>{t('In this game')}</span>
          {integrated.map(item => (
            <span key={item.id} className="om-game-cap-chip">
              <RemixIcon name={item.icon} size={12} />{t(item.label)}
            </span>
          ))}
        </div>
      )}
      {suggestions.length > 0 && (
        <div className="om-game-cap-suggest">
          <div className="om-game-cap-suggest-head">
            <strong>{t('Suggested for this game')}</strong>
            <span>{t('Nothing changes until you add it.')}</span>
          </div>
          {suggestions.map(suggestion => {
            const item = gameCapability(suggestion.id);
            if (!item || !isPickableCapability(item)) return null;
            const wasSent = sent.has(item.id);
            return (
              <div key={item.id} className="om-game-cap-row" data-capability={item.id}>
                <span className="om-game-cap-icon" aria-hidden="true"><RemixIcon name={item.icon} size={15} /></span>
                <span className="om-game-cap-copy">
                  <span className="om-game-cap-title">{t(item.label)}</span>
                  {/* Agent reasons arrive in the creator's language; `t` returns unknown text unchanged. */}
                  <span className="om-game-cap-desc">{t(suggestion.reason)}</span>
                </span>
                {wasSent ? (
                  <span className="om-game-cap-badge" data-tone="added"><RemixIcon name="check-line" size={12} />{t('Sent to the Agent')}</span>
                ) : (
                  <span className="om-game-cap-actions">
                    <Button
                      type="button"
                      variant="ghost"
                      className="om-button h-auto"
                      onClick={() => {
                        dismissCapability(gameId, item.id);
                        setDismissed(readDismissedCapabilities(gameId));
                      }}
                    >
                      {t('Not needed')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className="om-button h-auto"
                      data-primary
                      disabled={busy}
                      onClick={() => {
                        setSent(prev => new Set(prev).add(item.id));
                        void Promise.resolve(onSend(t(item.prompt))).then(
                          result => {
                            if (result === false) setSent(prev => { const next = new Set(prev); next.delete(item.id); return next; });
                          },
                          () => setSent(prev => { const next = new Set(prev); next.delete(item.id); return next; }),
                        );
                      }}
                    >
                      {t('Add')}
                    </Button>
                  </span>
                )}
              </div>
            );
          })}
          <p className="om-game-cap-foot">{t('Coming-soon capabilities such as sign-in and cloud save are not suggested yet.')}</p>
        </div>
      )}
    </div>
  );
}
