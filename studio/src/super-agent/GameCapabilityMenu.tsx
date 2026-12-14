// Composer entry for game capabilities. A pick drafts one request into the message; the creator can
// edit or delete it before sending, and the Agent still judges what fits the game. Nothing else changes:
// no genre, screen layout or ads are implied by opening or using this menu.
import { useState } from 'react';
import { Button } from 'open-design-ui/button';
import { Popover } from '../components/ui/Popover';
import { RemixIcon } from '../icons/RemixIcons';
import { useI18n } from '../i18n/I18n';
import { GAME_CAPABILITIES, GAME_CAPABILITY_GROUPS, isPickableCapability } from './gameCapabilities';
import './gameCapabilities.css';

export function GameCapabilityMenu({ draftText, disabled, onPick }: {
  /** Current composer text, so requests already drafted show as added. */
  draftText: string;
  disabled?: boolean;
  onPick: (prompt: string) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="top"
      align="start"
      aria-label={t('Game capabilities')}
      className="om-sa-mode-popover om-game-cap-popover"
      trigger={
        <Button
          type="button"
          variant="plain"
          className="om-sa-inspire-btn om-game-cap-trigger"
          data-open={open || undefined}
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={disabled}
        >
          <RemixIcon name="apps-2-line" size={14} />
          <span>{t('Capabilities')}</span>
        </Button>
      }
    >
      <div className="om-game-cap-menu">
        <div className="om-game-cap-head">
          <strong>{t('Add a capability')}</strong>
          <span>{t('Drafts a request you can edit. The Agent decides how it fits your game.')}</span>
        </div>
        {GAME_CAPABILITY_GROUPS.map(group => {
          const items = GAME_CAPABILITIES.filter(item => item.group === group.id);
          return (
            <section key={group.id} className="om-game-cap-group" aria-label={t(group.label)}>
              <p className="om-game-cap-group-label">{t(group.label)}</p>
              <div className="om-game-cap-grid">
                {items.map(item => {
                  const pickable = isPickableCapability(item);
                  const added = pickable && draftText.includes(t(item.prompt));
                  return (
                    <Button
                      key={item.id}
                      type="button"
                      variant="plain"
                      className="om-game-cap-option"
                      data-capability={item.id}
                      data-added={added || undefined}
                      disabled={!pickable}
                      onClick={() => {
                        if (!pickable) return;
                        if (!added) onPick(t(item.prompt));
                        setOpen(false);
                      }}
                    >
                      <span className="om-game-cap-icon" aria-hidden="true"><RemixIcon name={item.icon} size={15} /></span>
                      <span className="om-game-cap-copy">
                        <span className="om-game-cap-title">{t(item.label)}</span>
                        <span className="om-game-cap-desc">{t(item.description)}</span>
                      </span>
                      {!pickable && <span className="om-game-cap-badge">{t('Coming soon')}</span>}
                      {added && <span className="om-game-cap-badge" data-tone="added"><RemixIcon name="check-line" size={12} />{t('In message')}</span>}
                    </Button>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </Popover>
  );
}
