// Built-in WebAudio sound & BGM pack picker and AI music generation
// (matching PR #419's `GameThemeAiPicker` account-gate, 3 s popover auto-close, and retry-safe job flow).
// Follows each template's original audio structure automatically (only replaces BGM if the template
// itself plays native background music, or when the player generates BGM with AI).
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { Popover } from '../components/ui/Popover';
import { RemixIcon } from '../icons/RemixIcons';
import { useI18n } from '../i18n/I18n';
import type { AssetReference } from '../../../shared/asset-library';
import type { SuperAgentActionCard } from '../../../shared/super-agent';
import {
  GAME_AUDIO_PACKS,
  ORIGINAL_SOUND_ID,
  matchSoundPackForPrompt,
  normalizeSoundId,
  recommendedSoundPackForSkin,
  type BuiltInSoundPackId,
} from '../../../shared/game-audio-packs';
import {
  AUDIO_AI_DURATION_SEC,
  AUDIO_AI_SECONDS,
  audioTrackName,
  generateGameBgm,
} from '../motion/game/audioGeneration';
import { HeroDrawError } from '../motion/game/heroDrawing';
import type { GameSkinSelection } from '../motion/game/gameSkins';
import { detectMonetizationGateFromError } from '../motion/monetization/monetizationGateBus';
import { RemixGateCard, remixAudioGate, type RemixGate } from './GameRemixGate';

/** How long the AI audio popover stays open after generation starts; progress then moves inline. */
export const AUDIO_POPOVER_AUTO_CLOSE_MS = 3000;

const AUDIO_EXAMPLES = [
  'Cyberpunk neon synthwave',
  'Kyoto tea house guzheng',
  'Retro arcade 8-bit adventure',
  'Cozy cafe music box',
];

type AudioAiFailure = 'failed' | 'timeout' | 'no_model' | 'concurrency' | 'too_large';

export function GameAudioPicker({
  gameId,
  selection,
  onChange,
  onOpenAccount,
  onOpenSettings,
}: {
  gameId: string;
  selection: GameSkinSelection;
  onChange: (next: GameSkinSelection) => void;
  onOpenAccount?: () => void;
  onOpenSettings?: (card: SuperAgentActionCard, target: 'account' | 'api_key') => void;
}) {
  const { t } = useI18n();

  // AI BGM generation state (mirrors GameThemeAiPicker / PR #419).
  const [aiOpen, setAiOpen] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [status, setStatus] = useState<'idle' | 'checking' | 'busy'>('idle');
  const [failure, setFailure] = useState<AudioAiFailure | null>(null);
  const [gate, setGate] = useState<RemixGate | null>(null);
  const [gateRound, setGateRound] = useState('');
  const [justGenerated, setJustGenerated] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const startedAtRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const runRef = useRef(0);
  const shownGameRef = useRef(gameId);
  // Keep any in-flight/unsaved/saved job so a retry recovers it without charging twice.
  const recoveryRef = useRef<{ prompt: string; saved?: AssetReference; unsavedJobId?: string; runningJobId?: string } | null>(null);
  const latest = useRef({ selection, onChange, gameId });
  latest.current = { selection, onChange, gameId };

  useEffect(() => () => {
    runRef.current += 1;
    abortRef.current?.abort();
  }, []);
  useEffect(() => {
    if (shownGameRef.current === gameId) return;
    shownGameRef.current = gameId;
    runRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    recoveryRef.current = null;
    setStatus('idle');
    setGate(null);
    setFailure(null);
    setJustGenerated(null);
  }, [gameId]);
  useEffect(() => {
    if (status !== 'busy' || !aiOpen) return;
    const timer = window.setTimeout(() => setAiOpen(false), AUDIO_POPOVER_AUTO_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [status, aiOpen]);
  useEffect(() => {
    if (status !== 'busy') return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [status]);

  const startAiBgm = useCallback(async (sentence: string) => {
    const clean = sentence.trim();
    if (!clean) return;
    setGate(null);
    setFailure(null);
    setJustGenerated(null);
    setStatus('checking');
    const askedFor = gameId;
    const run = ++runRef.current;
    const stale = () => runRef.current !== run;
    let setup: Awaited<ReturnType<typeof remixAudioGate>>;
    try {
      setup = await remixAudioGate();
    } catch {
      if (!stale()) { setStatus('idle'); setFailure('failed'); }
      return;
    }
    if (stale()) return;
    if (setup.gate) {
      setStatus('idle');
      setGateRound(`${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
      setGate(setup.gate);
      setAiOpen(true);
      return;
    }
    if (!setup.model) {
      setStatus('idle');
      setFailure('no_model');
      return;
    }
    const model = setup.model;
    if (recoveryRef.current?.prompt !== clean) recoveryRef.current = { prompt: clean };
    const recovery = recoveryRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    startedAtRef.current = Date.now();
    setNow(Date.now());
    setStatus('busy');
    try {
      const result = await generateGameBgm(model, clean, {
        signal: controller.signal,
        title: audioTrackName(clean),
        saved: recovery.saved,
        unsavedJobId: recovery.unsavedJobId,
        runningJobId: recovery.runningJobId,
      });
      if (controller.signal.aborted || stale()) return;
      recoveryRef.current = null;
      const label = audioTrackName(clean);
      const { selection: current, onChange: change, gameId: shown } = latest.current;
      if (shown === askedFor) {
        const curSound = normalizeSoundId(current.soundId);
        const autoSfx = curSound === ORIGINAL_SOUND_ID ? matchSoundPackForPrompt(clean) : null;
        change({
          ...current,
          ...(autoSfx ? { soundId: autoSfx } : {}),
          bgm: result.dataUrl,
          bgmName: label,
          soundBgm: true,
        });
      }
      setJustGenerated(label);
    } catch (error) {
      if (error instanceof HeroDrawError && recoveryRef.current === recovery) {
        if (error.saved) recovery.saved = error.saved;
        if (error.unsavedJobId) recovery.unsavedJobId = error.unsavedJobId;
        if (error.runningJobId) recovery.runningJobId = error.runningJobId;
        if (error.retrySafe) recoveryRef.current = null;
      }
      const reason = error instanceof HeroDrawError ? error.reason : 'failed';
      const stopped = reason === 'cancelled' || controller.signal.aborted;
      if (stale()) return;
      if (stopped) return;
      const refusal = detectMonetizationGateFromError(error as { status?: number; code?: string; message?: string });
      if (refusal?.kind === 'balance' && model.provider === 'account') {
        setGateRound(`${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
        setGate('top_up');
        setAiOpen(true);
        return;
      }
      if (error instanceof HeroDrawError && error.message === 'too_large') {
        setFailure('too_large');
        return;
      }
      setFailure(refusal?.kind === 'concurrency' ? 'concurrency' : reason === 'timeout' ? 'timeout' : 'failed');
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (!stale()) setStatus(current => (current === 'busy' ? 'idle' : current));
    }
  }, [gameId]);

  const activeSoundId = normalizeSoundId(selection.soundId);
  const hasCustomBgm = Boolean(selection.bgm);
  const recommended = recommendedSoundPackForSkin(selection.skinId);
  const showRecommendation = Boolean(recommended && recommended.id !== activeSoundId);

  const pickSound = (nextId: BuiltInSoundPackId) => {
    if (nextId === activeSoundId) return;
    const next: GameSkinSelection = { ...selection };
    if (nextId === ORIGINAL_SOUND_ID) {
      delete next.soundId;
      if (!next.bgm) delete next.soundBgm;
    } else {
      next.soundId = nextId;
    }
    onChange(next);
  };

  const clearCustomBgm = () => {
    setJustGenerated(null);
    const next: GameSkinSelection = { ...selection };
    delete next.bgm;
    delete next.bgmName;
    // Return to auto-follow original template structure once custom BGM is removed.
    delete next.soundBgm;
    onChange(next);
  };

  const aiFailureText = failure && t(
    failure === 'timeout' ? 'This is taking too long. Try again in a moment.'
      : failure === 'no_model' ? 'No music model is available. Check your account or model settings.'
        : failure === 'concurrency' ? 'Another track is still being generated. Try again when it finishes.'
          : failure === 'too_large' ? 'The generated audio exceeds the 3 MB limit. Try a shorter style.'
            : 'Could not generate the music track.',
  );
  const waited = t('Waited {seconds} s', { seconds: Math.max(0, Math.round((now - startedAtRef.current) / 1000)) });
  const retryAi = () => { void startAiBgm((recoveryRef.current?.prompt ?? prompt).trim()); };

  return (
    <section className="om-remix-section" data-testid="remix-audio">
      <header>
        <RemixIcon name="music-2-line" size={15} />
        <strong>{t('Sound & BGM')}</strong>
      </header>

      {showRecommendation && recommended && (
        <div className="om-remix-audio-rec" data-testid="remix-audio-rec">
          <span>
            <RemixIcon name="sparkling-line" size={13} />
            <span>{t('Recommended match: {pack}', { pack: t(recommended.name) })}</span>
          </span>
          <Button
            variant="plain"
            type="button"
            className="om-remix-audio-rec-btn"
            data-testid="remix-audio-rec-apply"
            onClick={() => pickSound(recommended.id)}
          >
            {t('Apply')}
          </Button>
        </div>
      )}

      <div className="om-remix-audio-grid" role="radiogroup" aria-label={t('Sound & BGM')}>
        {GAME_AUDIO_PACKS.map(pack => {
          const active = activeSoundId === pack.id;
          return (
            <Button
              key={pack.id}
              variant="plain"
              type="button"
              role="radio"
              aria-checked={active}
              className="om-remix-audio-card"
              data-sound={pack.id}
              data-active={active || undefined}
              data-testid={`remix-sound-${pack.id}`}
              onClick={() => pickSound(pack.id)}
            >
              <span className="om-remix-audio-name">{t(pack.name)}</span>
              <small className="om-remix-audio-sub">{t(pack.subtitle)}</small>
            </Button>
          );
        })}
      </div>

      <div className="om-remix-audio-actions">
        <Popover
          open={aiOpen}
          onOpenChange={setAiOpen}
          side="left"
          align="start"
          aria-label={t('Generate music with AI')}
          className="om-remix-hero-popover"
          trigger={(
            <Button
              variant="plain"
              type="button"
              className="om-remix-audio-ai-btn"
              data-action="ai"
              data-active={aiOpen || undefined}
              data-busy={status === 'busy' || undefined}
              data-testid="remix-audio-ai"
              aria-expanded={aiOpen}
              aria-label={t('Generate music with AI')}
              title={t('Generate music with AI')}
            >
              <RemixIcon name={status === 'busy' ? 'loader-4-line' : 'sparkling-fill'} size={13} />
              <span>{t(status === 'busy' ? 'Generating…' : 'Draw with AI')}</span>
            </Button>
          )}
        >
          <div className="om-remix-hero-ai" data-testid="remix-audio-ai-panel">
            <div className="om-remix-hero-ai-head">
              <strong>{t('Generate music with AI')}</strong>
              <IconButton
                variant="plain"
                className="om-nav-item"
                aria-label={t('Close')}
                data-testid="remix-audio-ai-close"
                onClick={() => setAiOpen(false)}
                icon={<RemixIcon name="close-line" size={16} />}
              />
            </div>
            {gate ? (
              <div className="om-remix-hero-gate" data-testid="remix-audio-gate" data-gate={gate}>
                <blockquote>{(recoveryRef.current?.prompt ?? prompt).trim()}</blockquote>
                <RemixGateCard
                  key={`${gate}:${gateRound}`}
                  gate={gate}
                  cardId={`game-remix-audio-${gate}`}
                  handoffKey={`game-remix-audio:${gameId}:${gate}:${gateRound}`}
                  onResume={() => { void startAiBgm((recoveryRef.current?.prompt ?? prompt).trim()); }}
                  onOpenSettings={onOpenSettings}
                  onOpenAccount={onOpenAccount}
                  copy={gate === 'sign_in'
                    ? {
                        title: t('Sign in to generate music with AI'),
                        description: t('Generating uses your account credits. It starts by itself once you are signed in.'),
                      }
                    : {
                        description: t(gate === 'upgrade_go'
                          ? 'The Go plan does not include AI music generation. Upgrade to Plus and your track is generated right after.'
                          : 'The Free plan does not include AI music generation. Upgrade to Plus and your track is generated right after.'),
                      }}
                />
                <Button
                  variant="plain"
                  type="button"
                  className="om-remix-link"
                  data-testid="remix-audio-keep-current"
                  onClick={() => { setGate(null); setAiOpen(false); }}
                >
                  <span>{t('Carry on with the sounds I have')}</span>
                </Button>
              </div>
            ) : status === 'busy' ? (
              <div className="om-remix-hero-progress" data-testid="remix-audio-generating" role="status">
                <p className="om-remix-notice">
                  <RemixIcon name="loader-4-line" size={14} />
                  <span>{t('Generating background music. Keep playing meanwhile.')}</span>
                </p>
                <p className="om-remix-hint">{waited}</p>
                <Button
                  variant="plain"
                  type="button"
                  className="om-remix-link"
                  data-testid="remix-audio-cancel"
                  onClick={() => abortRef.current?.abort()}
                >
                  <span>{t('Stop generating')}</span>
                </Button>
              </div>
            ) : (
              <>
                <input
                  type="text"
                  value={prompt}
                  maxLength={80}
                  placeholder={t('Describe a music mood, e.g. cozy Kyoto tea house')}
                  aria-label={t('Describe a music mood')}
                  data-testid="remix-audio-prompt"
                  onChange={event => setPrompt(event.target.value)}
                />
                <div className="om-remix-chips">
                  {AUDIO_EXAMPLES.map(example => (
                    <Button
                      key={example}
                      variant="plain"
                      type="button"
                      className="om-remix-chip"
                      data-testid="remix-audio-example"
                      onClick={() => setPrompt(t(example))}
                    >
                      {t(example)}
                    </Button>
                  ))}
                </div>
                <Button
                  variant="ghost"
                  className="om-button h-auto om-remix-primary"
                  data-primary
                  data-testid="remix-audio-generate"
                  disabled={!prompt.trim() || status !== 'idle'}
                  onClick={() => { void startAiBgm(prompt.trim()); }}
                >
                  <RemixIcon name="sparkling-fill" size={15} />
                  <span>{t('Generate this music')}</span>
                </Button>
                <p className="om-remix-hint" data-testid="remix-audio-cost">
                  {t("Uses your account's AI credits: 1 looping track (~{duration} s), about {seconds} seconds. Needs sign-in and a plan with AI media.", {
                    duration: AUDIO_AI_DURATION_SEC,
                    seconds: AUDIO_AI_SECONDS,
                  })}
                </p>
                {failure && (
                  <div className="om-remix-notice" data-tone="error" role="alert" data-testid="remix-audio-failed">
                    <span>{aiFailureText}</span>
                    {prompt.trim() && (
                      <Button variant="plain" type="button" className="om-remix-link" data-testid="remix-audio-retry-popover" onClick={retryAi}>
                        <RemixIcon name="refresh-line" size={13} />
                        <span>{t('Retry')}</span>
                      </Button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </Popover>
      </div>

      {hasCustomBgm && selection.bgm && (
        <div className="om-remix-audio-bgm-chip" data-testid="remix-bgm-active">
          <RemixIcon name="music-2-line" size={13} />
          <span className="om-remix-audio-bgm-name" title={selection.bgmName || t('Custom BGM')}>
            {selection.bgmName || t('Custom BGM')}
          </span>
          <Button
            variant="plain"
            type="button"
            className="om-remix-audio-chip-btn"
            data-testid="remix-bgm-clear"
            aria-label={t('Remove custom BGM')}
            title={t('Remove custom BGM')}
            onClick={clearCustomBgm}
          >
            <RemixIcon name="close-line" size={12} />
          </Button>
        </div>
      )}

      {/* Inline AI generation status when popover auto-closes after 3 s (matches GameThemeAiPicker). */}
      {status === 'busy' && !aiOpen && (
        <p className="om-remix-notice om-remix-audio-note" data-testid="remix-audio-generating-inline" role="status">
          <RemixIcon name="loader-4-line" size={14} />
          <span>{t('Generating background music. Keep playing meanwhile.')} {waited}</span>
        </p>
      )}
      {failure && status === 'idle' && !aiOpen && (
        <div className="om-remix-notice om-remix-audio-note" data-tone="error" role="alert" data-testid="remix-audio-failed-inline">
          <RemixIcon name="error-warning-line" size={14} />
          <span>{aiFailureText}</span>
          <Button variant="plain" type="button" className="om-remix-link" data-testid="remix-audio-retry" onClick={retryAi}>
            <RemixIcon name="refresh-line" size={13} />
            <span>{t('Retry')}</span>
          </Button>
        </div>
      )}
      {gate && !aiOpen && (
        <p className="om-remix-notice om-remix-audio-note" role="alert" data-testid="remix-audio-missed">
          <RemixIcon name="information-line" size={14} />
          <span>{t('One more step before your music is generated. Open Draw with AI to continue.')}</span>
        </p>
      )}
      {justGenerated && status === 'idle' && !failure && (
        <p className="om-remix-notice om-remix-audio-note" data-tone="success" data-testid="remix-audio-generated">
          <RemixIcon name="check-line" size={14} />
          <span>{t("“{name}” is now playing as the game's background music.", { name: justGenerated })}</span>
        </p>
      )}
    </section>
  );
}
