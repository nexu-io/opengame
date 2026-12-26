import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { useMemo } from 'react';
import type { Model } from '../../../shared/gateway';
import {
  isWorkflowAppRunTerminal,
  type DramaAdModelPreset,
  type WorkflowAppRunRecord,
} from '../../../shared/workflow-apps';
import { Tab, Tabs, TabsList } from '../components/ui/Tabs';
import { Tooltip } from '../components/ui/Tooltip';
import { useI18n } from '../i18n/I18n';
import { RemixIcon } from '../icons/RemixIcons';
import {
  CAST_QUICK_CHIPS,
  clampPercent,
  fmtUsd,
  getRunStatusLabel,
  getRunStepLabel,
  mediaStageLabel,
  runProgressPercent,
  shotsAggregatePercent,
  statusTagClass,
  type DramaAdDeliverMode,
  type DramaAdStageTab,
} from './dramaAdHelpers';
import { workflowArtifactDownloadUrl } from './workflowAppsClient';

interface DramaAdStagePanelProps {
  readonly activeSlug: string;
  readonly selectedRun: WorkflowAppRunRecord | null;
  readonly selectedRunPreset: DramaAdModelPreset;
  readonly selectedVideoModel: Model | undefined;
  readonly stageTab: DramaAdStageTab;
  readonly deliverMode: DramaAdDeliverMode;
  readonly castAdjustNote: string;
  readonly viewingCastVersion: number | null;
  readonly runVideoModelLabel: (run: WorkflowAppRunRecord) => string;
  readonly onStageTabChange: (tab: DramaAdStageTab) => void;
  readonly onDeliverModeChange: (mode: DramaAdDeliverMode) => void;
  readonly onCastAdjustNoteChange: (value: string) => void;
  readonly onViewingCastVersionChange: (version: number | null) => void;
  readonly onOpenLightbox: (url: string | null) => void;
  readonly onOpenClone: () => void;
  readonly onOpenExport: () => void;
  readonly onCloseStage: () => void;
  readonly onConfirmRun: (run: WorkflowAppRunRecord) => void;
  readonly onRerollCast: (run: WorkflowAppRunRecord) => void;
  readonly onRerollShot: (run: WorkflowAppRunRecord, shotIndex: number, retryAllFailed?: boolean) => void;
  readonly onRetryStitch: (run: WorkflowAppRunRecord) => void;
  readonly onCancelRun: (run: WorkflowAppRunRecord) => void;
}

export function DramaAdStagePanel({
  activeSlug,
  selectedRun,
  selectedRunPreset,
  selectedVideoModel,
  stageTab,
  deliverMode,
  castAdjustNote,
  viewingCastVersion,
  runVideoModelLabel,
  onStageTabChange,
  onDeliverModeChange,
  onCastAdjustNoteChange,
  onViewingCastVersionChange,
  onOpenLightbox,
  onOpenClone,
  onOpenExport,
  onCloseStage,
  onConfirmRun,
  onRerollCast,
  onRerollShot,
  onRetryStitch,
  onCancelRun,
}: DramaAdStagePanelProps) {
  const { t } = useI18n();

  const availableDownloadSlots = useMemo(() => {
    if (!selectedRun) return [];
    const outputs = selectedRun.state.outputs ?? {};
    const orderedKeys = [
      'final',
      'clean',
      'rough_cut',
      'turnaround',
      'subtitles',
      'storyboard',
      ...Object.keys(outputs).filter(
        (key) => !['final', 'clean', 'rough_cut', 'turnaround', 'subtitles', 'storyboard'].includes(key),
      ),
    ];
    return orderedKeys
      .map((key) => outputs[key])
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
  }, [selectedRun]);

  const activeCastVersions = useMemo(
    () => selectedRun?.state.turnaround?.versions ?? [],
    [selectedRun?.state.turnaround?.versions],
  );

  const activeCastDisplayUrl = useMemo(() => {
    if (!selectedRun?.state.turnaround) return null;
    if (viewingCastVersion !== null) {
      const matched = activeCastVersions.find((v) => v.version === viewingCastVersion);
      if (matched?.url) return matched.url;
    }
    return selectedRun.state.turnaround.url ?? null;
  }, [selectedRun, viewingCastVersion, activeCastVersions]);

  const deliveryArtifact = useMemo(() => {
    if (!selectedRun) return null;
    const outputs = selectedRun.state.outputs ?? {};
    return outputs[deliverMode] ?? null;
  }, [selectedRun, deliverMode]);

  const selectedRunAllShotsReady = useMemo(() => {
    const shots = selectedRun?.state.shots ?? [];
    return shots.length > 0 && shots.every((s) => s.status === 'succeeded');
  }, [selectedRun]);

  const allShots = selectedRun?.state.shots ?? [];
  const doneCount = allShots.filter((s) => s.status === 'succeeded').length;
  const busyCount = allShots.filter((s) => s.status === 'running' || s.status === 'pending').length;
  const errCount = allShots.filter((s) => s.status === 'failed').length;
  const shotsPct = shotsAggregatePercent(allShots);
  const showShotsBanner =
    allShots.length > 0 && (busyCount > 0 || errCount > 0 || selectedRun?.status === 'failed');
  const firstFailedShot = allShots.find((s) => s.status === 'failed');
  const switchedVideoModel =
    selectedRun && selectedVideoModel && selectedVideoModel.modelId !== selectedRun.input.videoModel
      ? selectedVideoModel
      : null;

  const turnaroundPct = clampPercent(selectedRun?.state.turnaround?.progress);
  const hasRealTurnaroundPct = turnaroundPct !== null && turnaroundPct > 0;

  return (
    <section className="od-wa-pane od-wa-stage" aria-label={t('Stage & Delivery')}>
      <div className="od-wa-pane-head">
        <div className="od-wa-pane-title">
          <span className="od-wa-step-num od-wa-mono">3</span>
          <span className="od-wa-pane-title-text">
            {selectedRun ? selectedRun.title : t('Hero Cinema Stage')}
          </span>
          {selectedRun && (
            <span className={statusTagClass(selectedRun.status)}>{getRunStatusLabel(selectedRun.status, t)}</span>
          )}
        </div>

        <Tabs
          value={stageTab}
          onValueChange={(next) => {
            if (next === 'delivery' || next === 'cast' || next === 'shots') onStageTabChange(next);
          }}
        >
          <TabsList aria-label={t('Stage & Delivery')} className="od-wa-tabs-list">
            <Tab value="delivery" className="od-wa-tab">{t('Delivery')}</Tab>
            <Tab value="cast" className="od-wa-tab">
              {t('Turnaround')}
              {selectedRun?.status === 'awaiting_confirmation' && <span className="od-wa-dot-warn" />}
            </Tab>
            <Tab value="shots" className="od-wa-tab">{t('Shots')}</Tab>
          </TabsList>
        </Tabs>

        <div className="od-wa-head-actions">
          <Tooltip label={t('Clone variants')} side="bottom">
            <Button
              variant="secondary"
              size="sm"
              type="button"
              icon={<RemixIcon name="file-copy-line" size={13} />}
              disabled={!selectedRun || selectedRun.status !== 'succeeded'}
              onClick={onOpenClone}
            >
              {t('Clone')}
            </Button>
          </Tooltip>
          <Button
            variant="primary"
            size="sm"
            type="button"
            icon={<RemixIcon name="download-2-line" size={13} />}
            disabled={!selectedRun || selectedRun.status !== 'succeeded'}
            onClick={onOpenExport}
          >
            {t('Export ZIP')}
          </Button>
          <IconButton
            variant="ghost"
            size="sm"
            type="button"
            aria-label={t('Close')}
            icon={<RemixIcon name="close-line" size={16} />}
            onClick={onCloseStage}
          />
        </div>
      </div>

      <div className="od-wa-stage-body" key={`${selectedRun?.runId}-${stageTab}-${selectedRun?.status === 'succeeded'}`}>
        {!selectedRun ? (
          <div className="od-wa-cinema-card">
            <div className="od-wa-cinema-viewport">
              <div className="od-wa-stage-empty">
                <div className="od-wa-stage-phone" aria-hidden="true">
                  <RemixIcon name="play-circle-line" size={24} />
                  <span className="od-wa-mono">9:16</span>
                </div>
                <div className="od-wa-stage-empty-title">{t('Ready for 24h Batch Production')}</div>
                <div className="od-wa-stage-empty-desc">
                  {t('Add or import scripts and queue a batch. Turnarounds, 6 concurrent clips, and clean cuts for editors will appear here.')}
                </div>
                <div className="od-wa-flow-pills">
                  <span className="od-wa-flow-pill">{t('Step 1 · Drop DOCX/TXT')}</span>
                  <span className="od-wa-flow-pill">{t('Step 2 · Approve 3:2 Cast')}</span>
                  <span className="od-wa-flow-pill">{t('Step 3 · 6 Clips & Clean Cut')}</span>
                </div>
              </div>
            </div>
          </div>
        ) : stageTab === 'delivery' ? (
          <>
            <div className="od-wa-cinema-card">
              <div className="od-wa-cinema-top">
                <Tabs
                  value={deliverMode}
                  onValueChange={(next) => {
                    if (next === 'final' || next === 'clean' || next === 'rough_cut' || next === 'turnaround') {
                      onDeliverModeChange(next);
                    }
                  }}
                >
                  <TabsList aria-label={t('Delivery')} className="od-wa-tabs-list">
                    <Tab value="final" className="od-wa-tab">{t('Final Video')}</Tab>
                    <Tab value="clean" className="od-wa-tab">{t('Clean Cut (Editors)')}</Tab>
                    <Tab value="rough_cut" className="od-wa-tab">{t('Rough Cut')}</Tab>
                    <Tab value="turnaround" className="od-wa-tab">{t('Turnaround')}</Tab>
                  </TabsList>
                </Tabs>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                  {selectedRunAllShotsReady &&
                    selectedRun.status !== 'running' &&
                    selectedRun.status !== 'queued' && (
                      <Button
                        variant="secondary"
                        size="sm"
                        type="button"
                        icon={<RemixIcon name="refresh-line" size={12} />}
                        onClick={() => onRetryStitch(selectedRun)}
                      >
                        {t('Re-stitch (free)')}
                      </Button>
                    )}
                  <span className="od-wa-stage-meta od-wa-mono">
                    {`9:16 · ${runVideoModelLabel(selectedRun)}`}
                  </span>
                </div>
              </div>

              <div className="od-wa-cinema-viewport">
                {deliveryArtifact && deliveryArtifact.kind === 'video' && deliveryArtifact.url ? (
                  <video
                    key={deliveryArtifact.url}
                    src={deliveryArtifact.url}
                    controls
                    playsInline
                    preload="auto"
                    className="od-wa-media-el"
                  />
                ) : deliveryArtifact && deliveryArtifact.kind === 'image' && deliveryArtifact.url ? (
                  <img
                    src={deliveryArtifact.url}
                    alt={deliveryArtifact.label}
                    className="od-wa-cast-img"
                    onClick={() => onOpenLightbox(deliveryArtifact.url ?? null)}
                  />
                ) : (
                  <div className="od-wa-stage-empty">
                    <span className={statusTagClass(selectedRun.status)}>
                      {getRunStatusLabel(selectedRun.status, t)}
                    </span>
                    <div className="od-wa-stage-empty-desc">
                      {selectedRun.errorMessage
                        ? selectedRun.errorMessage
                        : t('Current step: {step}. Persisted on server; closing this page will not interrupt the run.', {
                            step: getRunStepLabel(selectedRun.currentStep, t),
                          })}
                    </div>
                    {(selectedRun.status === 'running' || selectedRun.status === 'queued') && (
                      <div className="od-wa-stage-progress">
                        <div className="od-wa-shot-progress-row">
                          <span className="od-wa-shot-progress-label">
                            <RemixIcon name="loader-4-line" size={13} className="od-wa-spin" />
                            <span>{getRunStepLabel(selectedRun.currentStep, t)}</span>
                          </span>
                          <span className="od-wa-shot-progress-pct od-wa-mono">
                            {`${runProgressPercent(selectedRun)}%`}
                          </span>
                        </div>
                        <div className="od-wa-q-bar">
                          <div
                            className="od-wa-q-bar-fill od-wa-q-bar-run"
                            style={{ width: `${Math.max(8, runProgressPercent(selectedRun))}%` }}
                          />
                        </div>
                      </div>
                    )}
                    <div className="od-wa-head-actions">
                      {selectedRun.status === 'failed' && selectedRunAllShotsReady && (
                        <Button
                          variant="primary"
                          size="sm"
                          type="button"
                          icon={<RemixIcon name="refresh-line" size={14} />}
                          onClick={() => onRetryStitch(selectedRun)}
                        >
                          {t('Retry stitch (free)')}
                        </Button>
                      )}
                      {selectedRunAllShotsReady && (
                        <Button
                          variant="secondary"
                          size="sm"
                          type="button"
                          icon={<RemixIcon name="film-line" size={14} />}
                          onClick={() => onStageTabChange('shots')}
                        >
                          {t('View completed clips')}
                        </Button>
                      )}
                      {selectedRun.status === 'awaiting_confirmation' && (
                        <Button
                          variant="primary"
                          size="sm"
                          type="button"
                          icon={<RemixIcon name="arrow-right-line" size={14} />}
                          onClick={() => onStageTabChange('cast')}
                        >
                          {t('Review 3:2 turnaround')}
                        </Button>
                      )}
                      {!isWorkflowAppRunTerminal(selectedRun.status) && (
                        <Button
                          variant="secondary"
                          size="sm"
                          type="button"
                          onClick={() => onCancelRun(selectedRun)}
                        >
                          {t('Cancel run')}
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="od-wa-tray-grid">
              <div className="od-wa-tray-card">
                <div className="od-wa-tray-hd">
                  <span>{t('80-Point Commercial Ad QC')}</span>
                  <span className="od-wa-tag od-wa-tag-done">{t('Locked')}</span>
                </div>
                <div className="od-wa-qc-grid">
                  {[
                    t('2s visual conflict hook'),
                    t('Expressive close-ups'),
                    t('Hero product macro'),
                    t('0% dialogue alteration'),
                  ].map((label) => (
                    <div key={label} className="od-wa-qc-item">
                      <span className="od-wa-qc-icon" aria-hidden="true">
                        <RemixIcon name="checkbox-circle-line" size={14} />
                      </span>
                      <span>{label}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="od-wa-tray-card">
                <div className="od-wa-tray-hd">
                  <span>{t('Editor Handoff Downloads')}</span>
                  <span className="od-wa-mono od-wa-field-dim">
                    {fmtUsd(selectedRun.state.spentUsd ?? 0)}
                  </span>
                </div>
                <div className="od-wa-dl-row">
                  {availableDownloadSlots.map((artifact) => (
                    <a
                      key={artifact.slot}
                      href={workflowArtifactDownloadUrl(activeSlug, selectedRun.runId, artifact.slot, true)}
                      className="od-wa-dl-link"
                      download
                    >
                      <RemixIcon name="download-2-line" size={13} />
                      <span>{t(artifact.label)}</span>
                    </a>
                  ))}
                </div>
              </div>
            </div>
          </>
        ) : stageTab === 'cast' ? (
          <>
            <div className="od-wa-cinema-card">
              <div className="od-wa-cinema-top">
                <span className="od-wa-stage-meta">
                  {t('3:2 Character + Product Turnaround Sheet (click to zoom)')}
                </span>
                {activeCastVersions.length > 1 ? (
                  <Tabs
                    value={String(viewingCastVersion ?? selectedRun.state.turnaround?.version ?? 1)}
                    onValueChange={(next) => {
                      const parsed = Number(next);
                      if (Number.isFinite(parsed)) onViewingCastVersionChange(parsed);
                    }}
                  >
                    <TabsList aria-label={t('Turnaround')} className="od-wa-tabs-list">
                      {activeCastVersions.map((ver) => (
                        <Tab key={ver.version} value={String(ver.version)} className="od-wa-tab">
                          {`V${ver.version}`}
                        </Tab>
                      ))}
                    </TabsList>
                  </Tabs>
                ) : (
                  <span className="od-wa-stage-meta od-wa-mono">
                    {`V${selectedRun.state.turnaround?.version ?? 1}`}
                  </span>
                )}
              </div>

              <div className="od-wa-cinema-viewport">
                {activeCastDisplayUrl ? (
                  <img
                    src={activeCastDisplayUrl}
                    alt={t('Character turnaround')}
                    className="od-wa-cast-img"
                    onClick={() => onOpenLightbox(activeCastDisplayUrl)}
                  />
                ) : selectedRun.status === 'failed' || selectedRun.status === 'cancelled' ? (
                  <div className="od-wa-stage-empty">
                    <span className={statusTagClass(selectedRun.status)}>
                      {getRunStatusLabel(selectedRun.status, t)}
                    </span>
                    <div className="od-wa-stage-empty-desc">
                      {selectedRun.errorMessage ||
                        selectedRun.state.turnaround?.error ||
                        t('Current step: {step}. Persisted on server; closing this page will not interrupt the run.', {
                          step: getRunStepLabel(selectedRun.currentStep, t),
                        })}
                    </div>
                  </div>
                ) : (
                  <div className="od-wa-stage-empty">
                    <RemixIcon name="loader-4-line" size={22} className="od-wa-spin" />
                    <div className="od-wa-stage-empty-desc">
                      {t('Generating 3:2 character & product turnaround sheet...')}
                    </div>
                    <div className="od-wa-stage-progress">
                      <div className="od-wa-shot-progress-row">
                        <span className="od-wa-shot-progress-label">
                          <span>{mediaStageLabel(selectedRun.state.turnaround?.stage, 'image', t)}</span>
                        </span>
                        {hasRealTurnaroundPct && (
                          <span className="od-wa-shot-progress-pct od-wa-mono">{`${turnaroundPct}%`}</span>
                        )}
                      </div>
                      <div className="od-wa-q-bar">
                        {hasRealTurnaroundPct ? (
                          <div
                            className="od-wa-q-bar-fill od-wa-q-bar-run"
                            style={{ width: `${Math.max(8, Math.min(99, turnaroundPct))}%` }}
                          />
                        ) : (
                          <div className="od-wa-q-bar-fill od-wa-q-bar-run od-wa-bar-indeterminate" />
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="od-wa-tray-grid">
              <div className="od-wa-tray-card">
                <div className="od-wa-tray-hd">
                  <span>{t('Continuity & Locked Script Terms')}</span>
                </div>
                <div className="od-wa-shot-line">
                  {selectedRun.state.plan?.continuityNote || t('Extracting character continuity sheet...')}
                </div>
                {(selectedRun.state.plan?.lockedKeywords?.length ?? 0) > 0 && (
                  <div className="od-wa-chip-wrap">
                    {selectedRun.state.plan!.lockedKeywords!.map((kw) => (
                      <span key={kw} className="od-wa-tag od-wa-tag-queue">
                        {`${t('Locked')}: ${kw}`}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="od-wa-tray-card">
                <div className="od-wa-tray-hd">
                  <span>{t('Refine & Reroll Turnaround')}</span>
                  <span className="od-wa-mono od-wa-field-dim">
                    {t('{usd} / reroll', { usd: fmtUsd(selectedRunPreset.castUsd) })}
                  </span>
                </div>
                <div className="od-wa-chip-wrap">
                  {CAST_QUICK_CHIPS.map((chip) => (
                    <Button
                      key={chip}
                      variant="plain"
                      type="button"
                      className="od-wa-chip-opt"
                      onClick={() =>
                        onCastAdjustNoteChange(
                          castAdjustNote.trim() ? `${castAdjustNote.trim()}, ${t(chip)}` : t(chip),
                        )
                      }
                    >
                      <RemixIcon name="add-line" size={12} />
                      <span>{t(chip)}</span>
                    </Button>
                  ))}
                </div>
                <div className="od-wa-inline-row">
                  <input
                    type="text"
                    className="od-wa-input-text"
                    value={castAdjustNote}
                    onChange={(e) => onCastAdjustNoteChange(e.target.value)}
                    placeholder={t('Optional refinement note for turnaround...')}
                  />
                  <Button
                    variant="secondary"
                    size="md"
                    type="button"
                    icon={<RemixIcon name="refresh-line" size={13} />}
                    onClick={() => onRerollCast(selectedRun)}
                  >
                    {t('Reroll ({usd})', { usd: fmtUsd(selectedRunPreset.castUsd) })}
                  </Button>
                </div>
                {selectedRun.status === 'awaiting_confirmation' && (
                  <Button
                    variant="primary"
                    size="lg"
                    type="button"
                    className="od-wa-cta-full"
                    icon={<RemixIcon name="check-line" size={15} />}
                    onClick={() => onConfirmRun(selectedRun)}
                  >
                    {t('Confirm turnaround & render 6 videos (+{usd})', {
                      usd: fmtUsd(selectedRunPreset.videoUsd),
                    })}
                  </Button>
                )}
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="od-wa-foot-row">
              <span className="od-wa-field-dim">
                {t('Reroll any single clip without regenerating the whole ad; auto re-stitches on completion.')}
              </span>
              <strong className="od-wa-mono">
                {t('Single-clip reroll {usd}', { usd: fmtUsd(selectedRunPreset.shotUsd) })}
              </strong>
            </div>

            {showShotsBanner && (
              <div className="od-wa-shots-progress">
                <div className="od-wa-shots-progress-head">
                  <span>
                    {t('{done}/{total} clips ready', { done: doneCount, total: allShots.length })}
                    {busyCount > 0 ? ` · ${t('{count} rendering', { count: busyCount })}` : ''}
                    {errCount > 0 ? ` · ${t('{count} failed', { count: errCount })}` : ''}
                  </span>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                    {selectedRun.status === 'failed' && doneCount === allShots.length && allShots.length > 0 && (
                      <Button
                        variant="primary"
                        size="sm"
                        type="button"
                        icon={<RemixIcon name="refresh-line" size={12} />}
                        onClick={() => onRetryStitch(selectedRun)}
                      >
                        {t('Retry stitch (free)')}
                      </Button>
                    )}
                    {errCount > 0 && firstFailedShot && (
                      <Button
                        variant="secondary"
                        size="sm"
                        type="button"
                        icon={<RemixIcon name="refresh-line" size={12} />}
                        disabled={busyCount > 0 || selectedRun.status === 'queued'}
                        onClick={() => onRerollShot(selectedRun, firstFailedShot.index, true)}
                      >
                        {switchedVideoModel
                          ? t('Retry failed with {model} ({count})', {
                              model: switchedVideoModel.label,
                              count: errCount,
                            })
                          : t('Retry all failed ({count})', { count: errCount })}
                      </Button>
                    )}
                    <span className="od-wa-mono">{`${shotsPct}%`}</span>
                  </div>
                </div>
                <div className="od-wa-q-bar">
                  <div
                    className={
                      errCount > 0 && busyCount === 0
                        ? 'od-wa-q-bar-fill od-wa-q-bar-err'
                        : busyCount > 0
                          ? 'od-wa-q-bar-fill od-wa-q-bar-run'
                          : 'od-wa-q-bar-fill od-wa-q-bar-done'
                    }
                    style={{ width: `${Math.max(shotsPct, busyCount > 0 ? 12 : errCount > 0 ? 100 : 0)}%` }}
                  />
                </div>
                {selectedRun.errorMessage && (selectedRun.status === 'failed' || errCount > 0) && (
                  <div className="od-wa-shot-banner-err">
                    <RemixIcon name="error-warning-line" size={14} />
                    <span>{selectedRun.errorMessage}</span>
                  </div>
                )}
              </div>
            )}

            <div className="od-wa-shots-grid">
              {allShots.map((shot) => {
                const isErr = shot.status === 'failed';
                const isBusy = shot.status === 'running';
                const isPendingActive =
                  shot.status === 'pending' &&
                  (selectedRun.status === 'running' || selectedRun.status === 'queued') &&
                  selectedRun.currentStep === 'shots';
                const shotPct = clampPercent(shot.progress);
                const hasRealShotPct = isBusy && shotPct !== null && shotPct > 0;
                const shotError = shot.error || (isErr ? selectedRun.errorMessage : null);
                const shotStatusText = getRunStatusLabel(
                  shot.status === 'succeeded'
                    ? 'succeeded'
                    : isErr
                      ? 'failed'
                      : isBusy
                        ? 'running'
                        : 'queued',
                  t,
                );
                return (
                  <div
                    key={shot.slot}
                    className={isErr ? 'od-wa-shot-card od-wa-shot-card-err' : 'od-wa-shot-card'}
                  >
                    <div className="od-wa-shot-head">
                      <span className="od-wa-shot-title">
                        {`${shot.label} · ${shot.durationSec}s`}
                      </span>
                      <span
                        className={
                          shot.status === 'succeeded'
                            ? 'od-wa-tag od-wa-tag-done'
                            : isErr
                              ? 'od-wa-tag od-wa-tag-err'
                              : isBusy
                                ? 'od-wa-tag od-wa-tag-run'
                                : 'od-wa-tag od-wa-tag-queue'
                        }
                      >
                        {shot.version > 1 ? `v${shot.version} · ${shotStatusText}` : shotStatusText}
                      </span>
                    </div>
                    {shot.camera && <div className="od-wa-shot-camera">{shot.camera}</div>}
                    {shot.status === 'succeeded' && shot.url && (
                      <div className="od-wa-shot-preview">
                        <video
                          key={shot.url}
                          src={shot.url}
                          controls
                          playsInline
                          preload="metadata"
                          className="od-wa-shot-video"
                        />
                      </div>
                    )}
                    <div className="od-wa-shot-line">{shot.dialogue}</div>
                    {(isBusy || isPendingActive) && (
                      <div className="od-wa-shot-progress">
                        <div className="od-wa-shot-progress-row">
                          <span className="od-wa-shot-progress-label">
                            <RemixIcon name="loader-4-line" size={12} className="od-wa-spin" />
                            <span>
                              {isPendingActive
                                ? t('Queued for submission...')
                                : mediaStageLabel(shot.stage, 'video', t)}
                            </span>
                          </span>
                          <span className="od-wa-shot-progress-pct od-wa-mono">
                            {hasRealShotPct ? `${Math.min(99, shotPct)}%` : t('Queued')}
                          </span>
                        </div>
                        <div className="od-wa-q-bar">
                          {hasRealShotPct ? (
                            <div
                              className="od-wa-q-bar-fill od-wa-q-bar-run"
                              style={{ width: `${Math.max(8, Math.min(99, shotPct))}%` }}
                            />
                          ) : (
                            <div className="od-wa-q-bar-fill od-wa-q-bar-run od-wa-bar-indeterminate" />
                          )}
                        </div>
                      </div>
                    )}
                    {isErr && (
                      <div className="od-wa-shot-err" role="alert">
                        <RemixIcon name="error-warning-line" size={13} />
                        <span>{shotError || t('Video generation failed')}</span>
                      </div>
                    )}
                    <div className="od-wa-shot-foot">
                      {shot.url ? (
                        <a
                          href={workflowArtifactDownloadUrl(activeSlug, selectedRun.runId, shot.slot, true)}
                          className="od-wa-dl-link"
                          download
                        >
                          <RemixIcon name="download-2-line" size={12} />
                          <span>{shot.label}</span>
                        </a>
                      ) : (
                        <span className="od-wa-field-dim od-wa-mono">{shot.slot}</span>
                      )}
                      <Button
                        variant="secondary"
                        size="sm"
                        type="button"
                        icon={<RemixIcon name="refresh-line" size={12} />}
                        disabled={isBusy || selectedRun.status === 'queued'}
                        onClick={() => onRerollShot(selectedRun, shot.index)}
                      >
                        {isErr
                          ? t('Resume (free)')
                          : t('Reroll ({usd})', { usd: fmtUsd(selectedRunPreset.shotUsd) })}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
