// The hero row of a template trial's remix panel: the look's own hero, two ready-made ones, an upload, and "draw
// one with AI". Ready-made and uploaded heroes swap in at once without an account. "Draw with AI" hands the
// request to the Super Agent, which draws the hero inside the player's own copy of the game in a new
// conversation (GameRemixHost.onAgentDraw); nothing is drawn in the panel itself.
import { useCallback, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { Popover } from '../components/ui/Popover';
import { RemixIcon } from '../icons/RemixIcons';
import { useI18n } from '../i18n/I18n';
import { addHeroToLibrary, heroDataUrl, heroPreviewUrl, lookFor, useRemixState, type GameSkinSelection, type GameSkinTemplate, type RemixAgentDraw } from '../motion/game/gameSkins';
import { reportGameRemixClick } from '../motion/game/gameTracking';
import type { GameCard } from '../../../shared/game-contract';

const EXAMPLES = ['A corgi driving a tiny excavator', 'A robot miner with a glowing helmet', 'A panda in a hot-air balloon'];

export function GameHeroPicker({ gameId, template, selection, onChange, game, onAgentDraw }: {
  /** The game whose bundle the hero pictures are read from. */
  gameId: string;
  template: GameSkinTemplate;
  selection: GameSkinSelection;
  onChange: (next: GameSkinSelection) => void;
  game: GameCard | null;
  /** Copies the template with the current pick and asks the Super Agent for the hero in a new conversation. */
  onAgentDraw?: (request: RemixAgentDraw) => void;
}) {
  const { t } = useI18n();
  const remix = useRemixState();
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploadFailed, setUploadFailed] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [prompt, setPrompt] = useState('');
  // The latest pick, so a slow upload only changes the hero and keeps everything chosen meanwhile.
  const latest = useRef({ selection, onChange, gameId });
  latest.current = { selection, onChange, gameId };
  // `forGame`: a result that arrives after the player moved to another game is dropped.
  const setHero = useCallback((hero: string | undefined, forGame?: string) => {
    const { selection: current, onChange: change, gameId: shown } = latest.current;
    if (forGame && forGame !== shown) return;
    change({ skinId: current.skinId, params: current.params, ...(hero ? { hero } : {}) });
  }, []);

  const look = lookFor(template, selection.skinId, remix.aiThemes, gameId);
  const skin = template.skins.find(item => item.id === selection.skinId);
  const library = remix.heroLibrary[template.id] ?? [];
  const ai = template.heroAi;

  const options: Array<{ key: string; hero?: string; label: string; kind: 'default' | 'preset' | 'upload' | 'ai' }> = [
    { key: 'default', label: t('Original hero'), kind: 'default' },
    ...(skin?.heroes ?? []).map(item => ({ key: item.id, hero: item.src, label: t(item.name), kind: 'preset' as const })),
    ...library.map(item => ({ key: item.id, hero: item.src, label: t(item.kind === 'ai' ? 'Drawn with AI' : 'Your picture'), kind: item.kind })),
  ];
  if (selection.hero && !options.some(item => item.hero === selection.hero)) {
    options.push({ key: 'saved-hero', hero: selection.hero, label: t('Your picture'), kind: 'upload' });
  }

  // A game whose replaceable picture is not a hero names it ("Put your own block in" / 换成我的方块).
  const sectionTitle = template.heroNoun ? t('Put your own {noun} in', { noun: t(template.heroNoun) }) : t('Put your own hero in');

  return (
    <section className="om-remix-section" data-testid="remix-hero">
      <header>
        <RemixIcon name="user-3-line" size={15} />
        <strong>{sectionTitle}</strong>
      </header>
      <p className="om-remix-hint">{template.heroNoun
        ? t('Tap a {noun} and it swaps in right away. Upload your own, or have one drawn.', { noun: t(template.heroNoun) })
        : t('Tap a hero and it swaps in right away. Upload your own, or have one drawn.')}</p>
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        data-testid="remix-hero-file"
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file) return;
          setUploadFailed(false);
          const askedFor = gameId;
          void heroDataUrl(file).then(hero => {
            reportGameRemixClick('swap_hero', game, 'picture');
            addHeroToLibrary(template.id, hero, 'upload');
            setHero(hero, askedFor);
          }).catch(() => setUploadFailed(true));
        }}
      />
      <div className="om-remix-heroes" role="radiogroup" aria-label={sectionTitle}>
        {options.map((option, index) => {
          const active = (selection.hero ?? undefined) === option.hero;
          const src = option.hero ? heroPreviewUrl(gameId, option.hero) : look.hero ? heroPreviewUrl(gameId, look.hero) : null;
          return (
            <Button
              key={option.key}
              variant="plain"
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={option.label}
              title={option.label}
              className="om-remix-hero"
              data-active={active || undefined}
              data-hero={option.key}
              data-kind={option.kind}
              onClick={() => {
                if (active) return;
                reportGameRemixClick('hero_option', game, option.kind, index + 1);
                setHero(option.hero);
              }}
            >
              {src ? <img src={src} alt="" decoding="async" /> : <RemixIcon name="user-3-line" size={18} />}
            </Button>
          );
        })}
        <Button variant="plain" type="button" className="om-remix-hero" data-action="upload" data-testid="remix-hero-upload" aria-label={t('Upload a picture')} title={t('Upload a picture')} onClick={() => fileRef.current?.click()}>
          <RemixIcon name="upload-2-line" size={18} />
          <small>{t('Upload')}</small>
        </Button>
        {ai && (
          <Popover
            open={aiOpen}
            onOpenChange={next => {
              if (next && !aiOpen) reportGameRemixClick('hero_ai_open', game);
              setAiOpen(next);
            }}
            side="left"
            align="start"
            aria-label={t('Draw with AI')}
            className="om-remix-hero-popover"
            trigger={(
            <Button
              variant="plain"
              type="button"
              className="om-remix-hero"
              data-action="ai"
              data-active={aiOpen || undefined}
              data-testid="remix-hero-ai"
              aria-expanded={aiOpen}
              aria-label={t('Draw with AI')}
              title={t('Draw with AI')}
            >
              <RemixIcon name="sparkling-fill" size={18} />
              <small>{t('Draw with AI')}</small>
            </Button>
            )}
          >
            <div className="om-remix-hero-ai" data-testid="remix-hero-ai-panel">
              <div className="om-remix-hero-ai-head">
                <strong>{t('Draw with AI')}</strong>
                <IconButton variant="plain" className="om-nav-item" aria-label={t('Close')} data-testid="remix-hero-ai-close" onClick={() => setAiOpen(false)} icon={<RemixIcon name="close-line" size={16} />} />
              </div>
              <input
                type="text"
                value={prompt}
                maxLength={120}
                placeholder={t('Describe your hero')}
                aria-label={t('Describe your hero')}
                data-testid="remix-hero-prompt"
                onChange={event => setPrompt(event.target.value)}
              />
              <div className="om-remix-chips">
                {EXAMPLES.map(example => (
                  <Button key={example} variant="plain" type="button" className="om-remix-chip" data-testid="remix-hero-example" onClick={() => setPrompt(t(example))}>
                    {t(example)}
                  </Button>
                ))}
              </div>
              <Button
                variant="ghost"
                className="om-button h-auto om-remix-primary"
                data-primary
                data-testid="remix-hero-generate"
                disabled={!onAgentDraw}
                onClick={() => {
                  const description = prompt.trim();
                  reportGameRemixClick('hero_ai_generate', game, description ? 'agent_described' : 'agent');
                  setAiOpen(false);
                  onAgentDraw?.({ kind: 'hero', description });
                }}
              >
                <RemixIcon name="sparkling-fill" size={15} /><span>{t('Have the Agent draw it')}</span>
              </Button>
              <p className="om-remix-hint" data-testid="remix-hero-agent-hint">{t('Makes this your own game first, then the Super Agent draws the hero in a new conversation. Leave it empty and the Agent picks one.')}</p>
            </div>
          </Popover>
        )}
      </div>
      {uploadFailed && <p className="om-remix-notice" data-tone="error" role="alert">{t('Could not read this picture. Try a PNG or JPG.')}</p>}

    </section>
  );
}
