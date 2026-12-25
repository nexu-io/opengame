import { Button } from 'open-design-ui/button';
import { Checkbox } from 'open-design-ui/checkbox';
import { Input } from 'open-design-ui/input';
import { useId, useRef, type ChangeEvent, type DragEvent } from 'react';
import type { Model, ProviderState } from '../../../shared/gateway';
import type { activeSignupGrant } from '../../../shared/signup-grant';
import { MAX_BATCH_ITEMS, type DramaAdCostEstimate, type WorkflowAppRunMode } from '../../../shared/workflow-apps';
import { Select, type SelectOption } from '../components/ui/Select';
import { Tab, Tabs, TabsList } from '../components/ui/Tabs';
import { Tooltip } from '../components/ui/Tooltip';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import type { CloudAccountSummary } from '../motion/AccountSettings';
import { CreationModelPicker } from '../motion/GenerationModelPickers';
import { clipSummary, fmtUsd, type PlannedDraft } from './dramaAdHelpers';

interface DramaAdIntakePanelProps {
  readonly drafts: readonly PlannedDraft[];
  readonly activeDraft: PlannedDraft | null;
  readonly selectedDraftCount: number;
  readonly videoModelWarning?: string;
  readonly runMode: WorkflowAppRunMode;
  readonly modelPresetId: string;
  readonly modelSelectOptions: readonly SelectOption[];
  readonly pickerImageModels: readonly Model[];
  readonly pickerVideoModels: readonly Model[];
  readonly liveImageModels: readonly Model[];
  readonly liveVideoModels: readonly Model[];
  readonly selectedImageModel: Model | undefined;
  readonly selectedVideoModel: Model | undefined;
  readonly previewCatalogNeeded: boolean;
  readonly catalogProviders: readonly ProviderState[];
  readonly unifiedCloudOnly: boolean;
  readonly accountPrompt: 'sign-in' | 'upgrade' | undefined;
  readonly activeGrant: ReturnType<typeof activeSignupGrant>;
  readonly account: CloudAccountSummary | null;
  readonly modelProvidersEnabled: boolean;
  readonly adaptationNote: string;
  readonly showNoteBox: boolean;
  readonly liveEstimate: Pick<DramaAdCostEstimate, 'stageNowUsd' | 'remainingAfterApprovalUsd' | 'totalUsd' | 'unitShotUsd'> | null;
  readonly submitting: boolean;
  readonly onAddBlankDraft: () => void;
  readonly onSelectDraft: (id: string) => void;
  readonly onToggleDraftSelected: (id: string, selected: boolean) => void;
  readonly onUpdateActiveDraft: (patch: Partial<Pick<PlannedDraft, 'title' | 'script' | 'timingMode'>>) => void;
  readonly onRemoveActiveDraft: () => void;
  readonly onFilesSelected: (files: readonly File[] | FileList | null) => void;
  readonly onRunModeChange: (mode: WorkflowAppRunMode) => void;
  readonly onChooseImageModel: (id: string) => void;
  readonly onChooseVideoModel: (id: string) => void;
  readonly onChooseModelPreset: (presetId: string) => void;
  readonly onLockedModelClick: (model: Model, modality: 'image' | 'video') => void;
  readonly onOpenModelSettings?: () => void;
  readonly onConfigureProvider?: (providerId: string) => void;
  readonly onOpenPricing: () => void;
  readonly onToggleNoteBox: () => void;
  readonly onAdaptationNoteChange: (value: string) => void;
  readonly onSubmitBatch: () => void;
}

function ScriptTiming({ draft }: { draft: PlannedDraft }) {
  const { t } = useI18n();
  const { plan, sections, sec } = draft;
  const { shots, requestedSec, requestedSections } = plan;
  if (!shots.length) return <span>{t('The director will plan the clips and timing.')}</span>;

  const adjusted = requestedSec !== undefined && requestedSec !== sec && !plan.warnings.length;
  const formatSections = (times: number[]) => times.map((seconds) => `${seconds}s`).join(' + ');
  const original = requestedSections?.length === sections.length ? formatSections(requestedSections) : '';
  const planned = formatSections(sections);
  const timing = original && original !== planned ? `${original} → ${planned}` : planned;

  return (
    <>
      {adjusted ? (
        <span className="od-wa-planned-timing">
          {t('Original {from}s → recommended {to}s · Clips {count}', { from: requestedSec, to: sec, count: shots.length })}
        </span>
      ) : (
        <span className="od-wa-mono">{draft.timingMode !== 'original' && '≈ '}{clipSummary(shots, t)}</span>
      )}
      {sections.length > 1 && <span>{t('Script timing: {timing}', { timing })}</span>}
    </>
  );
}

export function DramaAdIntakePanel({
  drafts,
  activeDraft,
  selectedDraftCount,
  videoModelWarning,
  runMode,
  modelPresetId,
  modelSelectOptions,
  pickerImageModels,
  pickerVideoModels,
  liveImageModels,
  liveVideoModels,
  selectedImageModel,
  selectedVideoModel,
  previewCatalogNeeded,
  catalogProviders,
  unifiedCloudOnly,
  accountPrompt,
  activeGrant,
  account,
  modelProvidersEnabled,
  adaptationNote,
  showNoteBox,
  liveEstimate,
  submitting,
  onAddBlankDraft,
  onSelectDraft,
  onToggleDraftSelected,
  onUpdateActiveDraft,
  onRemoveActiveDraft,
  onFilesSelected,
  onRunModeChange,
  onChooseImageModel,
  onChooseVideoModel,
  onChooseModelPreset,
  onLockedModelClick,
  onOpenModelSettings,
  onConfigureProvider,
  onOpenPricing,
  onToggleNoteBox,
  onAdaptationNoteChange,
  onSubmitBatch,
}: DramaAdIntakePanelProps) {
  const { t } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const noteAreaRef = useRef<HTMLTextAreaElement | null>(null);

  const summaryId = useId();
  const plan = activeDraft?.plan;
  const tooManyScripts = selectedDraftCount > MAX_BATCH_ITEMS;
  const draftTitle = (draft: PlannedDraft) =>
    draft.title.trim() || t('Script {num}', { num: drafts.indexOf(draft) + 1 });

  const renderDraftCheckbox = (draft: PlannedDraft) => (
    <Checkbox
      className="shrink-0"
      checked={draft.selected}
      aria-checked={draft.selected}
      aria-label={t('Select script {title}', { title: draftTitle(draft) })}
      onChange={(event) => onToggleDraftSelected(draft.id, event.target.checked)}
    />
  );

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    // Snapshot the live FileList BEFORE resetting input.value so browsers never clear files mid-read.
    const selectedFiles = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = '';
    if (selectedFiles.length > 0) {
      onFilesSelected(selectedFiles);
    }
  };

  const handleDrop = (event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const droppedFiles = event.dataTransfer.files ? Array.from(event.dataTransfer.files) : [];
    if (droppedFiles.length > 0) {
      onFilesSelected(droppedFiles);
    }
  };

  return (
    <section className="od-wa-pane od-wa-intake" aria-label={t('Script Intake')}>
      <div className="od-wa-pane-head">
        <span className="od-wa-pane-title">
          <span className="od-wa-step-num od-wa-mono">1</span>
          <span className="od-wa-pane-title-text">{t('Script Intake')}</span>
        </span>
        <div className="od-wa-head-actions">
          <Button
            variant="ghost"
            size="sm"
            type="button"
            icon={<RemixIcon name="add-line" size={13} />}
            onClick={onAddBlankDraft}
          >
            {t('New script')}
          </Button>
        </div>
      </div>

      <div className="od-wa-pane-scroll">
        <input
          ref={fileInputRef}
          type="file"
          accept=".docx,.txt,.md,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          multiple
          className="od-wa-file-input"
          onChange={handleFileInputChange}
        />
        <Button
          variant="plain"
          type="button"
          className="od-wa-drop-strip"
          onClick={() => fileInputRef.current?.click()}
          onDragOver={(e) => e.preventDefault()}
          onDrop={handleDrop}
        >
          <RemixIcon name="upload-2-line" size={14} />
          <span>{t('Drop DOCX / TXT · Auto-split batch')}</span>
        </Button>

        {drafts.length > 1 && (
          <div className="od-wa-draft-list">
            {drafts.map((item) => (
              <div key={item.id} className="od-wa-draft-row" data-active={item.id === activeDraft?.id}>
                {renderDraftCheckbox(item)}
                <Button
                  variant="plain"
                  type="button"
                  className="od-wa-draft-select"
                  aria-pressed={item.id === activeDraft?.id}
                  onClick={() => onSelectDraft(item.id)}
                >
                  <span className="od-wa-draft-name">{draftTitle(item)}</span>
                  {item.plan.warnings.length > 0 && <RemixIcon name="error-warning-line" size={13} />}
                  {item.sec > 0 && <span className="od-wa-draft-dur od-wa-mono">{`≈${item.sec}s`}</span>}
                </Button>
              </div>
            ))}
          </div>
        )}

        {activeDraft && (
          <div className="od-wa-editor">
            <div className="od-wa-editor-head">
              {drafts.length === 1 && renderDraftCheckbox(activeDraft)}
              <Input
                type="text"
                className="h-auto min-w-0 flex-1 rounded-none border-0 bg-transparent ring-0 focus-within:ring-0"
                inputClassName="od-wa-editor-title px-0"
                value={activeDraft.title}
                onChange={(e) => onUpdateActiveDraft({ title: e.target.value })}
                aria-label={t('Script title')}
                placeholder={t('Script title')}
              />
              <Tooltip label={t('Remove')} side="left">
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  aria-label={t('Remove')}
                  icon={<RemixIcon name="delete-bin-line" size={13} />}
                  onClick={onRemoveActiveDraft}
                />
              </Tooltip>
            </div>
            <textarea
              className="od-wa-editor-body"
              value={activeDraft.script}
              onChange={(e) => onUpdateActiveDraft({ script: e.target.value })}
              aria-label={t('Script Intake')}
              aria-describedby={activeDraft.script.trim() ? summaryId : undefined}
              placeholder={t('One line per dialogue turn: Character: Line...')}
            />
            {activeDraft.script.trim() && plan && (
              <div className="od-wa-editor-foot" id={summaryId}>
                {plan.roles.length > 0 && <span>{t('Cast: {roles}', { roles: plan.roles.join(', ') })}</span>}
                {plan.turns > 0 && <span>{t('Dialogue turns: {turns}', { turns: plan.turns })}</span>}
                <ScriptTiming draft={activeDraft} />
                {activeDraft.canUseOriginal && (
                  <Checkbox
                    className="text-step-12"
                    checked={activeDraft.timingMode === 'original'}
                    disabled={submitting}
                    onChange={(event) => onUpdateActiveDraft({ timingMode: event.target.checked ? 'original' : 'smart' })}
                  >
                    {t('Use original timing')}
                  </Checkbox>
                )}
                {plan.warnings.map((warning) => (
                  <span key={warning} className="od-wa-script-warning">
                    <RemixIcon name="error-warning-line" size={13} />
                    {warning === 'dense'
                      ? activeDraft.timingMode === 'original'
                        ? t('Dialogue may sound rushed. Uncheck “{option}” to adjust timing automatically.', { option: t('Use original timing') })
                        : t('Dialogue may sound rushed. Split the script or shorten the lines.')
                      : warning === 'timing'
                        ? t('Some timing marks could not be used. Check the section breaks.')
                        : t('Too many clips. Timing was adjusted to fit the clip limit.')}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="od-wa-settings">
          <div className="od-wa-field-group">
            <div className="od-wa-field-lbl">
              <span>{t('Execution mode')}</span>
            </div>
            <Tabs
              value={runMode}
              onValueChange={(next) => {
                if (next === 'confirm_turnaround' || next === 'auto') onRunModeChange(next);
              }}
            >
              <TabsList aria-label={t('Execution mode')} className="od-wa-tabs-list od-wa-tabs-full">
                <Tab value="confirm_turnaround" className="od-wa-tab">{t('Review cast first')}</Tab>
                <Tab value="auto" className="od-wa-tab">{t('Full auto 24h')}</Tab>
              </TabsList>
            </Tabs>
          </div>

          {pickerImageModels.length > 0 && (
            <div className="od-wa-field-group od-wa-model-picker">
              <CreationModelPicker
                models={[...pickerImageModels]}
                providers={[...catalogProviders]}
                selected={selectedImageModel}
                runnableModels={previewCatalogNeeded ? [...liveImageModels] : undefined}
                signupOffer={activeGrant}
                account={account}
                appearance="boxed"
                hideProvider={unifiedCloudOnly}
                suppressCampaign
                accountPrompt={accountPrompt}
                modelHeading={
                  <div className="od-wa-field-lbl">
                    <span>{t('Turnaround image model')}</span>
                  </div>
                }
                disabled={submitting}
                onChoose={onChooseImageModel}
                onLockedModelClick={(model) => onLockedModelClick(model, 'image')}
                onManageProviders={modelProvidersEnabled ? onOpenModelSettings : undefined}
                onConfigureProvider={onConfigureProvider}
              />
            </div>
          )}

          <div className="od-wa-field-group od-wa-model-picker">
            {pickerVideoModels.length > 0 ? (
              <CreationModelPicker
                models={[...pickerVideoModels]}
                providers={[...catalogProviders]}
                selected={selectedVideoModel}
                runnableModels={previewCatalogNeeded ? [...liveVideoModels] : undefined}
                account={account}
                appearance="boxed"
                hideProvider={unifiedCloudOnly}
                suppressCampaign
                accountPrompt={accountPrompt}
                modelHeading={
                  <div className="od-wa-field-lbl">
                    <span>{t('Video model engine')}</span>
                    <Button
                      variant="plain"
                      type="button"
                      className="od-wa-link-accent"
                      onClick={onOpenPricing}
                    >
                      {t('Compare pricing')}
                    </Button>
                  </div>
                }
                disabled={submitting}
                onChoose={onChooseVideoModel}
                onLockedModelClick={(model) => onLockedModelClick(model, 'video')}
                onManageProviders={modelProvidersEnabled ? onOpenModelSettings : undefined}
                onConfigureProvider={onConfigureProvider}
              />
            ) : (
              <>
                <div className="od-wa-field-lbl">
                  <span>{t('Video model engine')}</span>
                  <Button
                    variant="plain"
                    type="button"
                    className="od-wa-link-accent"
                    onClick={onOpenPricing}
                  >
                    {t('Compare pricing')}
                  </Button>
                </div>
                <Select
                  label={t('Video model engine')}
                  value={modelPresetId}
                  options={[...modelSelectOptions]}
                  onCommit={onChooseModelPreset}
                />
              </>
            )}
          </div>
        </div>

        <div className="od-wa-note-box">
          <Button
            variant="plain"
            type="button"
            className="od-wa-note-toggle"
            aria-expanded={showNoteBox}
            onClick={() => {
              const willOpen = !showNoteBox;
              onToggleNoteBox();
              if (willOpen) {
                window.requestAnimationFrame(() => {
                  noteAreaRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                });
              }
            }}
          >
            <span>{t('Adaptation note (optional)')}</span>
            <RemixIcon name={showNoteBox ? 'arrow-down-s-line' : 'arrow-right-s-line'} size={14} />
          </Button>
          {showNoteBox && (
            <textarea
              ref={noteAreaRef}
              className="od-wa-textarea-sm"
              value={adaptationNote}
              onChange={(e) => onAdaptationNoteChange(e.target.value)}
              placeholder={t('Example: late-night convenience store, crisp warm food macro')}
            />
          )}
        </div>
      </div>

      <div className="od-wa-pane-foot">
        <div className="od-wa-est-box">
          <span className="od-wa-field-dim">
            {runMode === 'confirm_turnaround'
              ? t('Stage 1 est. (turnaround · {count})', { count: selectedDraftCount })
              : t('Full run est. (24h auto · {count})', { count: selectedDraftCount })}
          </span>
          <span className="od-wa-est-usd od-wa-mono">
            {!tooManyScripts && !videoModelWarning && liveEstimate ? fmtUsd(liveEstimate.stageNowUsd) : t('Estimate unavailable')}
          </span>
        </div>
        <div className="od-wa-est-sub">
          {tooManyScripts && (
            <span className="od-wa-script-warning" role="alert">
              <RemixIcon name="error-warning-line" size={13} />
              {t('Select up to {limit} scripts per batch.', { limit: MAX_BATCH_ITEMS })}
            </span>
          )}
          {!tooManyScripts && videoModelWarning && (
            <span className="od-wa-script-warning" role="alert">
              <RemixIcon name="error-warning-line" size={13} />
              {videoModelWarning}
            </span>
          )}
          {!tooManyScripts && !videoModelWarning && liveEstimate && selectedDraftCount > 0 && (
            <>
              {t('Est. per clip: {usd}', { usd: fmtUsd(liveEstimate.unitShotUsd) })}
              {runMode === 'confirm_turnaround' && ` · ${t('Est. video: {video} · Total: {total}', {
                video: fmtUsd(liveEstimate.remainingAfterApprovalUsd),
                total: fmtUsd(liveEstimate.totalUsd),
              })}`}
              {` · ${t('Actual charges may vary.')}`}
            </>
          )}
        </div>
        <Button
          variant="primary"
          size="lg"
          type="button"
          className="od-wa-cta-full"
          loading={submitting}
          icon={<RemixIcon name="sparkling-line" size={15} />}
          disabled={submitting || selectedDraftCount === 0 || tooManyScripts || Boolean(videoModelWarning)}
          onClick={onSubmitBatch}
        >
          {submitting
            ? t('Queueing cloud batch...')
            : runMode === 'confirm_turnaround'
              ? t('Generate turnarounds & queue ({count})', { count: selectedDraftCount })
              : t('Submit to 24h auto queue ({count})', { count: selectedDraftCount })}
        </Button>
      </div>
    </section>
  );
}
