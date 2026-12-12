// "Draw a theme with AI" in the theme row of a template trial's remix panel. The player may describe the theme
// in one sentence; the request then goes to the Super Agent, which draws it inside the player's own copy of
// the game in a new conversation (GameRemixHost.onAgentDraw), so nothing is drawn in the panel itself.
import { useState } from 'react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { Popover } from '../components/ui/Popover';
import { RemixIcon } from '../icons/RemixIcons';
import { useI18n } from '../i18n/I18n';
import type { GameCard } from '../../../shared/game-contract';
import type { RemixAgentDraw } from '../motion/game/gameSkins';
import { reportGameRemixClick } from '../motion/game/gameTracking';

const EXAMPLES = ['Cyberpunk night market', 'Candy volcano island', 'Ancient Egyptian tomb', 'Snowy North Pole workshop'];

export function GameThemeAiPicker({ game, onAgentDraw }: {
  game: GameCard | null;
  /** Copies the template with the current pick and asks the Super Agent for the theme in a new conversation. */
  onAgentDraw?: (request: RemixAgentDraw) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState('');

  return (
    <Popover
      open={open}
      onOpenChange={next => {
        if (next && !open) reportGameRemixClick('theme_ai_open', game);
        setOpen(next);
      }}
      side="left"
      align="start"
      aria-label={t('Draw a theme with AI')}
      className="om-remix-hero-popover"
      trigger={(
        <Button
          variant="plain"
          type="button"
          className="om-remix-skin"
          data-action="ai"
          data-active={open || undefined}
          data-testid="remix-theme-ai"
          aria-expanded={open}
          aria-label={t('Draw a theme with AI')}
          title={t('Draw a theme with AI')}
        >
          <span className="om-remix-skin-thumb" data-ai>
            <RemixIcon name="sparkling-fill" size={20} />
          </span>
          <span className="om-remix-skin-name">{t('Draw with AI')}</span>
        </Button>
      )}
    >
      <div className="om-remix-hero-ai" data-testid="remix-theme-ai-panel">
        <div className="om-remix-hero-ai-head">
          <strong>{t('Draw a theme with AI')}</strong>
          <IconButton variant="plain" className="om-nav-item" aria-label={t('Close')} data-testid="remix-theme-ai-close" onClick={() => setOpen(false)} icon={<RemixIcon name="close-line" size={16} />} />
        </div>
        <input
          type="text"
          value={prompt}
          maxLength={80}
          placeholder={t('Describe a theme, e.g. cyberpunk night market')}
          aria-label={t('Describe a theme')}
          data-testid="remix-theme-prompt"
          onChange={event => setPrompt(event.target.value)}
        />
        <div className="om-remix-chips">
          {EXAMPLES.map(example => (
            <Button key={example} variant="plain" type="button" className="om-remix-chip" data-testid="remix-theme-example" onClick={() => setPrompt(t(example))}>
              {t(example)}
            </Button>
          ))}
        </div>
        <Button
          variant="ghost"
          className="om-button h-auto om-remix-primary"
          data-primary
          data-testid="remix-theme-generate"
          disabled={!onAgentDraw}
          onClick={() => {
            const description = prompt.trim();
            reportGameRemixClick('theme_ai_generate', game, description ? 'agent_described' : 'agent');
            setOpen(false);
            onAgentDraw?.({ kind: 'theme', description });
          }}
        >
          <RemixIcon name="sparkling-fill" size={15} /><span>{t('Have the Agent draw it')}</span>
        </Button>
        <p className="om-remix-hint" data-testid="remix-theme-agent-hint">
          {t('Makes this your own game first, then the Super Agent draws the theme in a new conversation. Leave it empty and the Agent picks one.')}
        </p>
      </div>
    </Popover>
  );
}
