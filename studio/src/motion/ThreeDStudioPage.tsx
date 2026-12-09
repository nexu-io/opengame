import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type DragEvent } from 'react';
import { assetDownloadUrl, assetMediaUrl, type AssetReference, type LibraryAsset } from '../../../shared/asset-library';
import { creativeStudios } from '../../../shared/studio-catalog';
import { FieldTextarea } from '../components/ui/FormField';
import { Select } from '../components/ui/Select';
import { Skeleton } from '../components/ui/Skeleton';
import { StudioToastViewport } from '../components/StudioToastViewport';
import { useToast } from '../hooks/useToast';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import { uploadLibraryAsset } from './assetClient';
import { AssetUploadError } from './assetUploadError';
import { reportCreativeClick, reportCreativePageView } from './exploreTracking';
import { ModelAssetPreview } from './ModelAssetPreview';
import { StudioTemplateShelf } from './StudioTemplateShelf';
import { detectMonetizationGateFromError, openMonetizationGate } from './monetization/monetizationGateBus';
import { motionSkills } from './skillCatalog';
import {
  MAX_3D_REFERENCES, isTripoModel, listThreeDAssets, loadThreeDModels, motionAllowed, paidSteps, runThreeDGeneration,
  type ThreeDModel, type ThreeDMotion, type ThreeDQuality, type ThreeDRunRequest, type ThreeDRunResult,
} from './threeDStudioClient';
import { useOptionalWorkspaceChrome } from './WorkspaceChromeContext';
import './threeDStudio.css';

type Reference = { reference: AssetReference; name: string; previewUrl: string };
type Generated = { asset: LibraryAsset; versionId: string; triangles?: number; bytes?: number; animations?: number };
type RunState =
  | { kind: 'idle' }
  | { kind: 'running'; steps: number; startedAt: number }
  | { kind: 'failed'; message: string; signIn: boolean; connectionLost: boolean };

const qualities: { value: ThreeDQuality; label: string; hint: string }[] = [
  { value: 'prop-low', label: 'Prop', hint: 'Light, up to 5k faces' },
  { value: 'hero-balanced', label: 'Game character', hint: 'Balanced, up to 10k faces' },
  { value: 'hero-high', label: 'Main character', hint: 'Detailed, up to 18k faces' },
];
const motions: { value: ThreeDMotion; label: string; hint: string }[] = [
  { value: 'none', label: 'No motion', hint: 'A static model' },
  { value: 'mixamo-locomotion', label: 'Walk, run, jump', hint: 'Idle, walk, run and jump' },
  { value: 'mixamo-combat', label: 'Combat', hint: 'Idle, run, slash, hurt and fall' },
];
const examples: { title: string; prompt: string; quality: ThreeDQuality; motion: ThreeDMotion; icon: string }[] = [
  { title: 'Magic sword', prompt: 'A glowing magic sword with a blue crystal in the hilt, stylized game prop', quality: 'prop-low', motion: 'none', icon: 'sparkling-line' },
  { title: 'Cartoon knight', prompt: 'A cute cartoon knight in silver armor, standing in an A-pose with empty hands', quality: 'hero-balanced', motion: 'mixamo-combat', icon: 'user-3-line' },
  { title: 'Wooden cabin', prompt: 'A small low-poly wooden cabin with a chimney and a lantern by the door', quality: 'prop-low', motion: 'none', icon: 'home-4-line' },
];
/** The 3D backend uploads only these reference formats to Tripo. */
const SUPPORTED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const threeDSkillIds = creativeStudios.find(studio => studio.id === '3d')?.techniques ?? [];

const isConnectionLoss = (error: unknown) => error instanceof TypeError || [502, 503, 504].includes((error as { status?: number })?.status ?? 0);
const needsSignIn = (error: unknown) => (error as { status?: number })?.status === 401
  || /sign[\s-]?in|not signed|log ?in|unauthori[sz]ed|登录/i.test((error as Error)?.message ?? '');

export function ThreeDStudioPage({ hasProject = false, onOpenSkill }: { hasProject?: boolean; onOpenSkill?: (skillId: string) => void }) {
  const { t, formatNumber, locale } = useI18n();
  const toast = useToast();
  const chrome = useOptionalWorkspaceChrome();
  const promptId = useId();
  const upload = useRef<HTMLInputElement>(null);
  const stage = useRef<HTMLElement>(null);
  const [prompt, setPrompt] = useState('');
  const [references, setReferences] = useState<Reference[]>([]);
  const [uploading, setUploading] = useState(false);
  const uploadingRef = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [quality, setQuality] = useState<ThreeDQuality>('hero-balanced');
  const [motion, setMotion] = useState<ThreeDMotion>('none');
  const [models, setModels] = useState<ThreeDModel[]>();
  const [modelsFailed, setModelsFailed] = useState(false);
  const [modelId, setModelId] = useState('');
  const [run, setRun] = useState<RunState>({ kind: 'idle' });
  const [current, setCurrent] = useState<Generated>();
  const [history, setHistory] = useState<LibraryAsset[]>();
  const [tab, setTab] = useState<'guide' | 'history'>('guide');
  // One request id per set of inputs: retrying the same inputs resumes the paid run instead of starting another.
  const requestId = useRef<string>(crypto.randomUUID());
  const lastRequest = useRef<ThreeDRunRequest | undefined>(undefined);
  const inputsKey = JSON.stringify([prompt.trim(), references.map(item => item.reference.versionId), quality, motion, modelId]);
  const lastInputsKey = useRef(inputsKey);
  if (lastInputsKey.current !== inputsKey) { lastInputsKey.current = inputsKey; requestId.current = crypto.randomUUID(); }

  const selectedModel = models?.find(model => model.id === modelId);
  // Rigging presets are Tripo-only on the server; other 3D models return static meshes.
  const modelCanRig = !selectedModel || isTripoModel(selectedModel);
  const canRig = motionAllowed(references.length) && modelCanRig;
  const effectiveMotion = canRig ? motion : 'none';
  const running = run.kind === 'running';
  const ready = Boolean(prompt.trim() || references.length) && !uploading && !running && Boolean(models?.length);

  useEffect(() => { reportCreativePageView('creative_studio', hasProject, { studio: '3d' }); }, [hasProject]);

  const loadModels = useCallback(() => {
    setModelsFailed(false);
    setModels(undefined);
    loadThreeDModels().then(({ models: live }) => {
      setModels(live);
      setModelId(previous => live.some(model => model.id === previous) ? previous : (live.find(isTripoModel) ?? live[0])?.id ?? '');
    }).catch(() => { setModels([]); setModelsFailed(true); });
  }, []);
  useEffect(loadModels, [loadModels]);

  const refreshHistory = useCallback(() => {
    listThreeDAssets().then(setHistory).catch(() => setHistory([]));
  }, []);
  useEffect(refreshHistory, [refreshHistory]);

  const addFiles = async (files: File[]) => {
    // One batch at a time: a second drop mid-upload would re-enable Generate before its images arrive.
    if (uploadingRef.current) return;
    const images = files.filter(file => SUPPORTED_IMAGE_TYPES.includes(file.type));
    if (!images.length) { toast.showToast(t(files.some(file => file.type.startsWith('image/')) ? 'Use PNG, JPEG or WebP images.' : 'Choose an image file.')); return; }
    const room = MAX_3D_REFERENCES - references.length;
    if (room <= 0) { toast.showToast(t('Up to {count} images.', { count: MAX_3D_REFERENCES })); return; }
    uploadingRef.current = true;
    setUploading(true);
    try {
      const added: Reference[] = [];
      for (const file of images.slice(0, room)) {
        try {
          const asset = await uploadLibraryAsset(file);
          added.push({ reference: { assetId: asset.id, versionId: asset.currentVersionId }, name: asset.name, previewUrl: assetMediaUrl(asset.id, asset.currentVersionId) });
        } catch (error) {
          toast.showToast(error instanceof AssetUploadError && error.reason === 'size' ? t('This image is too large.') : t('Image upload failed. Please try again.'));
        }
      }
      if (added.length) {
        setReferences(previous => [...previous, ...added].slice(0, MAX_3D_REFERENCES));
        reportCreativeClick('creative_studio', 'asset_create', 'add_reference', { studio: '3d' });
      }
      if (images.length > room) toast.showToast(t('Up to {count} images.', { count: MAX_3D_REFERENCES }));
    } finally {
      uploadingRef.current = false;
      setUploading(false);
    }
  };

  const generate = async (retry?: ThreeDRunRequest) => {
    if (!retry && !ready) return;
    const request: ThreeDRunRequest = retry ?? {
      requestId: requestId.current, prompt: prompt.trim(), references: references.map(item => item.reference),
      model: selectedModel?.id, quality, motion: effectiveMotion,
    };
    // A retry replays this exact request (same id and inputs), so the server resumes it instead of charging again.
    lastRequest.current = request;
    setRun({ kind: 'running', steps: paidSteps(request.motion), startedAt: Date.now() });
    if (!retry) reportCreativeClick('creative_studio', 'asset_create', 'create_asset', { studio: '3d', model: selectedModel?.modelId });
    try {
      const response: ThreeDRunResult = await runThreeDGeneration(request);
      setCurrent({
        asset: response.asset, versionId: response.version.id,
        triangles: response.result?.triangles, bytes: response.result?.bytes, animations: response.result?.animationNames?.length,
      });
      setRun({ kind: 'idle' });
      setTab('history');
      // The next press with unchanged inputs is a fresh model, not a replay of this one.
      requestId.current = crypto.randomUUID();
      lastRequest.current = undefined;
      refreshHistory();
    } catch (error) {
      const gate = detectMonetizationGateFromError(error as { status?: number; code?: string; message?: string });
      if (gate) openMonetizationGate({ ...gate, pageName: 'creative_studio', studioId: '3d' });
      const connectionLost = isConnectionLoss(error);
      // Only a dropped connection can still be resumed; a run that failed on the server cannot reuse its id.
      if (!connectionLost) {
        requestId.current = crypto.randomUUID();
        lastRequest.current = { ...request, requestId: requestId.current };
      }
      setRun({
        kind: 'failed',
        message: error instanceof Error && error.message ? error.message : t('3D generation failed.'),
        signIn: needsSignIn(error),
        connectionLost,
      });
    }
  };

  const useInGame = (item: Generated) => {
    if (!chrome?.openInSuperAgent) return;
    reportCreativeClick('creative_studio', 'asset_create', 'continue_in_agent', { studio: '3d' });
    const mediaPath = `/motion-api/assets/${encodeURIComponent(item.asset.id)}/versions/${encodeURIComponent(item.versionId)}/media`;
    chrome.openInSuperAgent({
      prompt: t('Use this 3D model in my game: '),
      attachments: [{ kind: 'asset', id: item.asset.id, versionId: item.versionId, modality: '3d', title: item.asset.name, previewUrl: assetMediaUrl(item.asset.id, item.versionId) }],
      hiddenInstructions: `The attached library asset "${item.asset.name}" (assetId="${item.asset.id}", versionId="${item.versionId}") is a ready-made GLB generated in the 3D Studio. Load it in the game with Three.js GLTFLoader from its literal URL ${mediaPath}; play its embedded animation clips when present instead of generating a new model.`,
      mode: 'game', newChat: true, autoSend: false,
    });
  };

  const choose = (example: typeof examples[number]) => {
    setPrompt(t(example.prompt));
    setQuality(example.quality);
    setMotion(example.motion);
    reportCreativeClick('creative_studio', 'asset_create', 'try_prompt', { studio: '3d' });
  };

  const onDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragging(false);
    void addFiles([...event.dataTransfer.files]);
  };

  const modelOptions = useMemo(() => (models ?? []).map(model => ({ value: model.id, label: model.label })), [models]);
  const skills = useMemo(() => threeDSkillIds.map(id => motionSkills.find(skill => skill.id === id)).filter(Boolean), []);
  const sizeLabel = (bytes?: number) => bytes ? `${formatNumber(Math.round(bytes / 1024 / 102.4) / 10)} MB` : undefined;
  const historyItems = (history ?? []).filter(asset => asset.id !== current?.asset.id);

  const resultCard = (item: Generated, featured: boolean) => {
    const facts = [
      item.triangles ? t('{count} faces', { count: formatNumber(item.triangles) }) : undefined,
      sizeLabel(item.bytes),
      item.animations ? t('{count} motions', { count: item.animations }) : undefined,
    ].filter(Boolean);
    return <article className="om-3d-result" data-featured={featured || undefined} key={`${item.asset.id}/${item.versionId}`}>
      <div className="om-3d-result-stage">
        <ModelAssetPreview src={assetMediaUrl(item.asset.id, item.versionId)} title={item.asset.name} autoRotate />
      </div>
      <div className="om-3d-result-body">
        <div className="om-3d-result-text">
          <h3 className="om-3d-result-title" title={item.asset.name}>{item.asset.name}</h3>
          {facts.length > 0 && <p className="om-muted om-3d-result-facts">{facts.join(' · ')}</p>}
        </div>
        <div className="om-3d-result-actions">
          {chrome?.openInSuperAgent && <Button variant="plain" className="om-button" data-primary onClick={() => useInGame(item)}>
            <RemixIcon name="gamepad-line" size={16} />{t('Use in my game')}
          </Button>}
          <a className="om-button" href={assetDownloadUrl(item.asset.id, item.versionId, item.asset.name)} download={`${item.asset.name}.glb`}
            onClick={() => reportCreativeClick('creative_studio', 'asset_create', 'download_asset', { studio: '3d' })}>
            <RemixIcon name="download-2-line" size={16} />{t('Download GLB')}
          </a>
          {chrome?.openAssets && <Button variant="ghost" className="om-button h-auto" onClick={() => { reportCreativeClick('creative_studio', 'asset_create', 'open_assets', { studio: '3d' }); chrome.openAssets(); }}>
            <RemixIcon name="folder-open-line" size={16} />{t('View in library')}
          </Button>}
        </div>
      </div>
    </article>;
  };

  return <div className="om-3d-studio">
    <aside className="om-3d-form" aria-label={t('3D Studio')}>
      <header className="om-3d-heading">
        <h1 className="om-title"><RemixIcon name="box-3-line" size={20} />{t('3D Studio')}</h1>
        <p className="om-muted">{t('Turn a sentence or an image into a 3D model you can use in your game.')}</p>
      </header>

      <section className="om-3d-section om-3d-upload" data-dragging={dragging || undefined}
        onDragOver={event => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
        <div className="om-3d-section-header">
          <h2 className="om-eyebrow">{t('Upload')}</h2>
          <span className="om-eyebrow om-3d-count">{references.length} / {MAX_3D_REFERENCES}</span>
        </div>
        {references.length > 0 && <div className="om-3d-thumbs">
          {references.map((item, index) => <div className="om-3d-thumb" key={item.reference.versionId} title={item.name}>
            <img src={item.previewUrl} alt={item.name} />
            <IconButton variant="plain" className="om-3d-thumb-remove" aria-label={t('Remove image {index}', { index: index + 1 })}
              icon={<RemixIcon name="close-line" size={14} />} onClick={() => setReferences(previous => previous.filter(other => other !== item))} />
          </div>)}
        </div>}
        {references.length < MAX_3D_REFERENCES && <Button variant="ghost" className="om-button h-auto om-3d-upload-button" disabled={uploading} aria-busy={uploading || undefined} onClick={() => upload.current?.click()}>
          <RemixIcon name={uploading ? 'loader-4-line' : 'upload-line'} size={18} className={uploading ? 'animate-spin motion-reduce:animate-none' : undefined} />
          {t(uploading ? 'Uploading…' : 'Upload images')}
        </Button>}
        <p className="om-muted om-3d-hint">{t('Best with one clear object or character on a plain background. 2–4 images of the same object from different angles also work.')}</p>
        <input ref={upload} type="file" accept={SUPPORTED_IMAGE_TYPES.join(',')} multiple hidden
          onChange={event => { const files = [...(event.target.files ?? [])]; event.target.value = ''; void addFiles(files); }} />
      </section>

      <section className="om-3d-section">
        <label className="om-eyebrow" htmlFor={promptId}>{t('Detailed description')}</label>
        <div className="om-field" data-form-field="intrinsic">
          <FieldTextarea id={promptId} appearance="embedded" className="om-media-prompt" rows={4} maxLength={1000} value={prompt}
            placeholder={t('Describe an object or character, e.g. a glowing magic sword')} onChange={event => setPrompt(event.target.value)} />
        </div>
      </section>

      <section className="om-3d-section" aria-labelledby={`${promptId}-use`}>
        <h2 className="om-eyebrow" id={`${promptId}-use`}>{t('Use for')}</h2>
        <div className="om-3d-choices" role="radiogroup" aria-labelledby={`${promptId}-use`}>
          {qualities.map(item => <Button variant="plain" type="button" role="radio" aria-checked={quality === item.value} key={item.value} className="om-3d-choice" onClick={() => setQuality(item.value)}>
            <span className="om-3d-choice-label">{t(item.label)}</span><span className="om-3d-choice-hint">{t(item.hint)}</span>
          </Button>)}
        </div>
      </section>

      <section className="om-3d-section" aria-labelledby={`${promptId}-motion`}>
        <h2 className="om-eyebrow" id={`${promptId}-motion`}>{t('Character motions')}</h2>
        <div className="om-3d-choices" role="radiogroup" aria-labelledby={`${promptId}-motion`}>
          {motions.map(item => {
            const disabled = !canRig && item.value !== 'none';
            return <Button variant="plain" type="button" role="radio" aria-checked={effectiveMotion === item.value} aria-disabled={disabled || undefined} disabled={disabled} key={item.value} className="om-3d-choice" onClick={() => setMotion(item.value)}>
              <span className="om-3d-choice-label">{t(item.label)}</span><span className="om-3d-choice-hint">{t(item.hint)}</span>
            </Button>;
          })}
        </div>
        {!canRig ? <p className="om-muted om-3d-hint" role="status">{t(modelCanRig ? 'Motions work with at most 1 image. Remove images to add motions.' : 'Motions need a Tripo model.')}</p>
          : effectiveMotion !== 'none' && <p className="om-muted om-3d-hint">{t('For humanoid characters. Best with a front view, empty hands and arms away from the body.')}</p>}
      </section>

      <section className="om-3d-section">
        <h2 className="om-eyebrow">{t('Generation model')}</h2>
        {models === undefined ? <Skeleton className="om-3d-model-skeleton" />
          : models.length ? <Select appearance="boxed" label={t('Generation model')} value={modelId} options={modelOptions} onCommit={setModelId} />
            : <div className="om-3d-setup" role="status">
              <p className="om-muted">{t(modelsFailed ? 'Could not load 3D models.' : '3D models are not available yet. Sign in with OpenDesign to use Tripo.')}</p>
              {modelsFailed ? <Button variant="ghost" className="om-button h-auto" onClick={loadModels}><RemixIcon name="refresh-line" size={16} />{t('Retry')}</Button>
                : chrome?.openAccountSettings && <Button variant="ghost" className="om-button h-auto" onClick={chrome.openAccountSettings}>{t('Sign in with OpenDesign')}</Button>}
            </div>}
      </section>

      <footer className="om-3d-submit">
        <Button variant="plain" className="om-button om-creation-submit-button" data-primary disabled={!ready} aria-busy={running || undefined} onClick={() => void generate()}>
          <RemixIcon name={running ? 'loader-4-line' : 'box-3-line'} size={16} className={running ? 'animate-spin motion-reduce:animate-none' : undefined} />
          {t(running ? 'Generating…' : 'Generate 3D model')}
        </Button>
        <p className="om-muted om-3d-hint">{t(effectiveMotion === 'none'
          ? 'Takes a few minutes and uses credits.'
          : 'Takes a few minutes. Adding motions runs 2 more steps and uses more credits.')}</p>
      </footer>
    </aside>

    <main ref={stage} className="om-3d-stage">
      <div className="om-choice-tabs om-3d-tabs" role="tablist" aria-label={t('3D Studio')}>
        {(['guide', 'history'] as const).map(value => <Button variant="plain" key={value} role="tab" aria-selected={tab === value} className="om-nav-item" onClick={() => { setTab(value); if (value === 'history') refreshHistory(); }}>
          {t(value === 'guide' ? 'Creation guide' : 'Generation history')}
        </Button>)}
      </div>

      {running && <div className="om-3d-pending" role="status" aria-live="polite">
        <RemixIcon name="loader-4-line" size={22} className="animate-spin motion-reduce:animate-none" />
        <div>
          <p className="om-3d-pending-title">{t('Generating your 3D model. This takes a few minutes.')}</p>
          <p className="om-muted">{run.steps > 1 ? t('Model → skeleton → motions') : t('You can leave this page. The model is saved to your library when it is ready.')}</p>
        </div>
      </div>}

      {run.kind === 'failed' && <div className="om-3d-error" role="alert">
        <RemixIcon name="error-warning-line" size={20} />
        <div className="om-3d-error-text">
          <p>{run.connectionLost ? t('The connection was interrupted. Retry to keep waiting for the same model; you will not be charged twice.') : run.message}</p>
          <div className="om-3d-error-actions">
            {run.signIn && chrome?.openAccountSettings
              ? <Button variant="plain" className="om-button" data-primary onClick={chrome.openAccountSettings}>{t('Sign in with OpenDesign')}</Button>
              : <Button variant="plain" className="om-button" data-primary onClick={() => void generate(lastRequest.current)}><RemixIcon name="refresh-line" size={16} />{t('Retry')}</Button>}
            <Button variant="ghost" className="om-button h-auto" onClick={() => setRun({ kind: 'idle' })}>{t('Dismiss')}</Button>
          </div>
        </div>
      </div>}

      {tab === 'guide' ? <div className="om-3d-guide">
        {current && resultCard(current, true)}
        <section>
          <h2 className="om-eyebrow">{t('Try an example')}</h2>
          <div className="om-3d-examples">
            {examples.map(example => <Button variant="plain" type="button" key={example.title} className="om-3d-example" onClick={() => choose(example)}>
              <span className="om-3d-example-icon"><RemixIcon name={example.icon} size={20} /></span>
              <span className="om-3d-example-title">{t(example.title)}</span>
              <span className="om-muted om-3d-example-prompt">{t(example.prompt)}</span>
            </Button>)}
          </div>
        </section>
        <section className="om-3d-flow">
          <h2 className="om-eyebrow">{t('How it works')}</h2>
          <ol>
            <li>{t('Write a sentence or upload an image.')}</li>
            <li>{t('Pick a use and, for characters, a motion pack.')}</li>
            <li>{t('Turn the model around, then use it in your game or download the GLB.')}</li>
          </ol>
        </section>
        {skills.length > 0 && onOpenSkill && <section>
          <h2 className="om-eyebrow">{t('Make 3D videos with Skills')}</h2>
          <div className="om-3d-skills">
            {skills.map(skill => <Button variant="ghost" key={skill!.id} className="om-button h-auto" onClick={() => onOpenSkill(skill!.id)}>{t(skill!.title)}</Button>)}
          </div>
        </section>}
        {chrome && <StudioTemplateShelf key={locale} studio="3d" root={stage} active={tab === 'guide'} />}
      </div> : <div className="om-3d-history">
        {current && resultCard(current, true)}
        {history === undefined ? <Skeleton className="om-3d-history-skeleton" />
          : historyItems.length || current ? <div className="om-3d-history-grid">{historyItems.map(asset => resultCard({ asset, versionId: asset.currentVersionId, bytes: asset.versions.find(version => version.id === asset.currentVersionId)?.bytes }, false))}</div>
            : <p className="om-muted om-3d-empty">{t('Your 3D models will appear here.')}</p>}
      </div>}
    </main>
    <StudioToastViewport {...toast} />
  </div>;
}
