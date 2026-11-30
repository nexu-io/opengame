import { Button } from 'open-design-ui/button';
import { useEffect } from 'react';
import { useI18n } from '../../i18n/I18n';
import { RemixIcon } from '../../icons/RemixIcons';
import {
  copyTextToClipboard,
  crazygamesProgressSaveOption,
  formatCrazyGamesListingText,
  type CrazyGamesLaunchMode,
  type CrazyGamesMediaFileEntry,
  type CrazyGamesPublishStatus,
} from './crazygamesClient';
import { formatBytes } from './gamePackage';
import { gamePublishActions, type GamePublishSession } from './gamePublishStore';
import { reportGamePublishClick } from './gamePublishTracking';
import { OpenDesignLinkStrip } from './PlatformStepControls';
import './gamePublish.css';

type Notify = (message: string, tone?: 'info' | 'error') => void;

const CRAZYGAMES_PANEL_STEPS = [
  { id: 'build', short: 'Build', title: 'Prepare upload files' },
  { id: 'qa', short: 'Upload & QA', title: 'Upload files & QA' },
  { id: 'submit', short: 'Details & Submit', title: 'Details, media & submit' },
] as const;

const CRAZYGAMES_TRACKS: ReadonlyArray<{
  mode: CrazyGamesLaunchMode;
  title: string;
  meta: string;
}> = [
  { mode: 'full', title: 'Full Launch (SDK v3)', meta: 'Up to 250 MB · global ad revenue' },
  { mode: 'basic', title: 'Basic Launch', meta: 'Up to 50 MB · 7–21 day soft launch' },
];

const MEDIA_FILE_LABELS: Record<CrazyGamesMediaFileEntry['kind'], string> = {
  cover_landscape: 'Landscape cover (16:9 · 1920×1080)',
  cover_portrait: 'Portrait cover (2:3 · 800×1200)',
  cover_square: 'Square cover (1:1 · 800×800)',
  video_landscape: 'Landscape video (16:9 · muted MP4)',
  video_portrait: 'Portrait video (2:3 · muted MP4)',
};

/**
 * Self-contained CrazyGames HTML5 publish workflow inside the right-hand publish panel.
 * Mirrors the real 4-step CrazyGames Developer Portal wizard (Upload → QA → Details → Submit)
 * across 3 local steps:
 *   1. Build: stages an unzipped upload folder (CrazyGames rejects .zip drag-and-drop) + ZIP backup + audit.
 *   2. Upload & QA: one-click Reveal upload folder + auto-detected Portal Step 1 answers + external Submit/QA links.
 *   3. Details & Submit: one-click 3 covers + 2 muted preview MP4 generator + 1:1 per-field English copy sheet.
 */
export function CrazyGamesProgress({ session, onNotify }: {
  session: GamePublishSession;
  onNotify?: Notify;
}) {
  const { t } = useI18n();
  const cg = session.crazygames;
  const status = cg?.status;

  const byKey = status ? new Map(status.steps.map(step => [step.key, step])) : null;
  const buildDone = Boolean(status?.lastExport && status.lastExport.failedChecks === 0);
  const qaDone = byKey?.get('qa_tool')?.status === 'done';
  const submitDone = byKey?.get('submit')?.status === 'done';

  const completedFlags = [buildDone, qaDone, submitDone];
  const maxUnlocked = !buildDone ? 0 : !qaDone ? 1 : 2;
  const autoStep = qaDone || submitDone ? 2 : 0;
  const activeStep = cg?.selectedStep !== undefined && cg.selectedStep <= maxUnlocked
    ? cg.selectedStep
    : autoStep;

  useEffect(() => {
    if (status && activeStep === 2 && !status.mediaKit && !cg?.covers) {
      void gamePublishActions.buildCrazyGamesCovers(session.artifactId);
    }
  }, [activeStep, cg?.covers, session.artifactId, status]);

  if (!status) {
    return (
      <div className="om-gp-flow">
        <OpenDesignLinkStrip session={session} onNotify={onNotify} />
        <div className="om-gp-step-card">
          {cg?.error ? (
            <div className="om-gp-pkg-body">
              <div className="om-gp-error-card" role="alert">
                <div className="om-gp-error-card-head">
                  <RemixIcon name="alert-fill" size={15} />
                  <strong>{t('Could not read CrazyGames status')}</strong>
                </div>
                <p className="om-gp-error-card-detail">
                  {t('Could not read the progress from OpenDesign on this computer. Make sure OpenDesign is running. ({message})', { message: cg.error })}
                </p>
              </div>
              <Button
                variant="plain"
                type="button"
                className="om-gp-secondary om-gp-btn-full"
                onClick={() => void gamePublishActions.refreshCrazyGames(session.artifactId, { autoExport: true })}
              >
                <RemixIcon name="refresh-line" size={14} />
                <span>{t('Try again')}</span>
              </Button>
            </div>
          ) : (
            <div className="om-gp-pkg-building" role="status">
              <RemixIcon name="loader-4-line" size={16} className="om-gp-spin" />
              <span>{t('Reading the progress')}</span>
            </div>
          )}
        </div>
      </div>
    );
  }

  const busy = Boolean(cg?.busyAction);
  const progressCaption = t('Step {current} of {total} · {name}', {
    current: activeStep + 1,
    total: CRAZYGAMES_PANEL_STEPS.length,
    name: t(CRAZYGAMES_PANEL_STEPS[activeStep].title),
  });

  return (
    <div className="om-gp-flow">
      <ol className="om-gp-stepper" role="status" aria-label={progressCaption}>
        {CRAZYGAMES_PANEL_STEPS.map((step, index) => {
          const isCurrent = index === activeStep;
          const isDone = completedFlags[index];
          const isUnlocked = index <= maxUnlocked;
          const state = isCurrent ? 'current' : isDone ? 'done' : isUnlocked ? 'unlocked' : 'todo';
          const leftDone = index > 0 && completedFlags[index - 1];
          const rightDone = index < CRAZYGAMES_PANEL_STEPS.length - 1 && isDone;
          const canNavigate = !isCurrent && isUnlocked && !busy;
          return (
            <li
              key={step.id}
              className="om-gp-stepper-item"
              data-state={state}
              aria-current={isCurrent ? 'step' : undefined}
            >
              {index > 0 && (
                <span
                  className="om-gp-stepper-line"
                  data-side="left"
                  data-done={leftDone || undefined}
                  aria-hidden="true"
                />
              )}
              {index < CRAZYGAMES_PANEL_STEPS.length - 1 && (
                <span
                  className="om-gp-stepper-line"
                  data-side="right"
                  data-done={rightDone || undefined}
                  aria-hidden="true"
                />
              )}
              {canNavigate ? (
                <Button
                  variant="plain"
                  type="button"
                  className="om-gp-stepper-btn"
                  title={t(step.title)}
                  onClick={() => gamePublishActions.setCrazyGamesStep(session.artifactId, index)}
                >
                  <span className="om-gp-stepper-node" aria-hidden="true">
                    {isDone ? <RemixIcon name="check-line" size={13} /> : index + 1}
                  </span>
                  <span className="om-gp-stepper-label">{t(step.short)}</span>
                </Button>
              ) : (
                <div className="om-gp-stepper-static">
                  <span className="om-gp-stepper-node" aria-hidden="true">
                    {isDone && !isCurrent ? <RemixIcon name="check-line" size={13} /> : index + 1}
                  </span>
                  <span className="om-gp-stepper-label">{t(step.short)}</span>
                </div>
              )}
            </li>
          );
        })}
      </ol>

      <OpenDesignLinkStrip session={session} onNotify={onNotify} />

      <div className="om-gp-step-card">
        {activeStep === 0 && (
          <CrazyGamesBuildCard session={session} status={status} buildDone={buildDone} onNotify={onNotify} />
        )}
        {activeStep === 1 && (
          <CrazyGamesQaCard session={session} status={status} qaDone={qaDone} onNotify={onNotify} />
        )}
        {activeStep === 2 && (
          <CrazyGamesSubmitCard session={session} status={status} submitDone={submitDone} onNotify={onNotify} />
        )}
      </div>
    </div>
  );
}

/** Step 1: Track selection + automatic SDK v3 bridge/audit + unzipped upload folder & ZIP staging. */
function CrazyGamesBuildCard({ session, status, buildDone, onNotify }: {
  session: GamePublishSession;
  status: CrazyGamesPublishStatus;
  buildDone: boolean;
  onNotify?: Notify;
}) {
  const { t } = useI18n();
  const cg = session.crazygames;
  const exporting = cg?.busyAction === 'export' || cg?.busyAction === 'mode';
  const adapting = cg?.busyAction === 'autofix' || cg?.busyAction === 'native-sdk';
  const busy = exporting || adapting;
  const exported = status.lastExport;
  const auditChecks = exported?.checks ?? status.lastAudit?.checks ?? [];
  const failedChecks = auditChecks.filter(check => check.tone === 'fail');
  const warnChecks = auditChecks.filter(check => check.tone === 'warn');
  const okChecks = auditChecks.filter(check => check.tone === 'ok');

  const handleOpenUploadFolder = async () => {
    reportGamePublishClick('download_package', 'crazygames');
    await gamePublishActions.revealCrazyGamesFolder(session.artifactId, 'upload', onNotify);
  };

  const handleDownload = async () => {
    reportGamePublishClick('download_package', 'crazygames');
    await gamePublishActions.downloadCrazyGamesZip(session.artifactId, onNotify);
  };

  return (
    <>
      <div className="om-gp-step-head">
        <strong>{t('Prepare upload files')}</strong>
      </div>

      <p className="om-gp-step-note">
        {t('Pick a launch track. OpenDesign audits the game, bundles the HTML5 SDK v3 bridge, and prepares an unzipped upload folder ready to drag into CrazyGames.')}
      </p>

      <div className="om-gp-cg-tracks" role="radiogroup" aria-label={t('Launch track')}>
        {CRAZYGAMES_TRACKS.map(track => {
          const active = status.mode === track.mode;
          return (
            <Button
              key={track.mode}
              variant="plain"
              type="button"
              role="radio"
              aria-checked={active}
              className="om-gp-cg-track"
              data-active={active || undefined}
              disabled={busy}
              onClick={() => {
                if (!active) void gamePublishActions.setCrazyGamesMode(session.artifactId, track.mode);
              }}
            >
              <span className="om-gp-cg-track-head">
                <strong>{t(track.title)}</strong>
                {active && <RemixIcon name="checkbox-circle-fill" size={14} className="om-gp-cg-track-check" />}
              </span>
              <span>{t(track.meta)}</span>
            </Button>
          );
        })}
      </div>

      {adapting ? (
        <div className="om-gp-pkg-adapting" role="status">
          <div className="om-gp-pkg-adapting-head">
            <RemixIcon name="loader-4-line" size={16} className="om-gp-spin" />
            <strong>
              {cg?.busyAction === 'native-sdk'
                ? t('Wiring native CrazyGames SDK v3')
                : t('Adapting the game for CrazyGames')}
            </strong>
            <Button
              variant="plain"
              type="button"
              className="om-gp-text-btn om-gp-adapting-cancel"
              onClick={() => gamePublishActions.cancelCrazyGamesAutoFix(session.artifactId)}
            >
              {t('Cancel')}
            </Button>
          </div>
          {cg?.autoFixStatusKey && (
            <p className="om-gp-step-note">{t(cg.autoFixStatusKey, cg.autoFixStatusVars)}</p>
          )}
        </div>
      ) : exporting ? (
        <div className="om-gp-pkg-building" role="status">
          <RemixIcon name="loader-4-line" size={16} className="om-gp-spin" />
          <span>{t('Preparing and auditing CrazyGames upload files…')}</span>
        </div>
      ) : buildDone && exported ? (
        <div className="om-gp-pkg-body">
          <div className="om-gp-file-card">
            <RemixIcon name="folder-open-line" size={16} className="om-gp-file-icon" />
            <span className="om-gp-file-name" title={exported.uploadDirRelativePath ?? exported.fileName}>
              {exported.uploadDirRelativePath ?? exported.fileName}
            </span>
            <span className="om-gp-file-size">{formatBytes(exported.bytes)}</span>
            <RemixIcon name="checkbox-circle-fill" size={14} className="om-gp-file-ok" />
          </div>

          <p className="om-gp-cg-meta">
            <span>{t('{count} files', { count: exported.fileCount })}</span>
            <span>·</span>
            <span>
              {status.mode === 'basic'
                ? t('Basic Launch')
                : exported.bridgeInjected
                  ? t('Auto SDK v3 bridge included')
                  : t('Native SDK v3 detected')}
            </span>
          </p>

          {warnChecks.length > 0 && (
            <ul className="om-gp-pkg-notes">
              {warnChecks.map(check => (
                <li key={`${check.id}:${check.value}`} data-tone="warn">
                  <RemixIcon name="error-warning-line" size={14} />
                  <span>
                    <strong>{t(check.label)}:</strong> {t(check.value, check.vars)}
                  </span>
                </li>
              ))}
            </ul>
          )}

          {okChecks.length > 0 && (
            <details className="om-gp-wx-golive">
              <summary>
                <span>{t('Compliance checks')}</span>
                <span className="om-gp-wx-golive-count">
                  {t('{passed}/{total} passed', { passed: okChecks.length, total: okChecks.length + failedChecks.length })}
                </span>
              </summary>
              <ul className="om-gp-pkg-notes om-gp-cg-checks-list">
                {okChecks.map(check => (
                  <li key={`${check.id}:${check.value}`}>
                    <RemixIcon name="checkbox-circle-fill" size={14} className="om-gp-file-ok" />
                    <span>
                      <strong>{t(check.label)}:</strong> {t(check.value, check.vars)}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}

          {cg?.actionError && (
            <div className="om-gp-error-card" role="alert">
              <p className="om-gp-error-card-detail">{cg.actionError}</p>
            </div>
          )}

          <div className="om-gp-step-actions">
            <div className="om-gp-step-actions-row">
              <Button
                variant="plain"
                type="button"
                className="om-gp-secondary om-gp-btn-full"
                disabled={cg?.revealingTarget === 'upload'}
                onClick={() => void handleOpenUploadFolder()}
              >
                <RemixIcon name={cg?.revealingTarget === 'upload' ? 'loader-4-line' : 'folder-open-line'} size={14} className={cg?.revealingTarget === 'upload' ? 'om-gp-spin' : undefined} />
                <span>{t('Open upload folder')}</span>
              </Button>
              <Button
                variant="plain"
                type="button"
                className="om-gp-primary om-gp-btn-full"
                onClick={() => gamePublishActions.setCrazyGamesStep(session.artifactId, 1)}
              >
                <span>{t('Next: Upload & QA')}</span>
              </Button>
            </div>
            <div className="om-gp-cg-subactions">
              <Button
                variant="plain"
                type="button"
                className="om-gp-help-btn"
                disabled={cg?.downloading}
                onClick={() => void handleDownload()}
              >
                <RemixIcon name="download-2-line" size={13} />
                <span>{t('Download ZIP')}</span>
              </Button>
              <Button
                variant="plain"
                type="button"
                className="om-gp-help-btn"
                onClick={() => void gamePublishActions.exportCrazyGamesPackage(session.artifactId, { mode: status.mode, allowAutoFix: false, resetCovers: true })}
              >
                <RemixIcon name="refresh-line" size={13} />
                <span>{t('Rebuild')}</span>
              </Button>
              {status.mode === 'full' && exported.bridgeInjected && (
                <Button
                  variant="plain"
                  type="button"
                  className="om-gp-help-btn"
                  onClick={() => void gamePublishActions.runCrazyGamesBackgroundAgent(session.artifactId, 'native-sdk')}
                >
                  <RemixIcon name="sparkling-line" size={13} />
                  <span>{t('Wire native SDK & ads')}</span>
                </Button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="om-gp-pkg-body">
          {(failedChecks.length > 0 || cg?.autoFixFailure || cg?.actionError) && (
            <div className="om-gp-error-card" role="alert">
              <div className="om-gp-error-card-head">
                <RemixIcon name="alert-fill" size={15} />
                <strong>{t('CrazyGames compliance blockers')}</strong>
              </div>
              {cg?.autoFixFailure && (
                <p className="om-gp-error-card-detail">{t(cg.autoFixFailure.reasonKey, cg.autoFixFailure.reasonVars)}</p>
              )}
              {cg?.actionError && (
                <p className="om-gp-error-card-detail">{cg.actionError}</p>
              )}
              {failedChecks.length > 0 && (
                <ul className="om-gp-error-list">
                  {failedChecks.map(check => (
                    <li key={`${check.id}:${check.value}`} className="om-gp-error-item">
                      <span className="om-gp-error-item-msg">
                        <strong>{t(check.label)}:</strong> {t(check.value, check.vars)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {cg?.autoFixFailure?.fixKey && (
                <p className="om-gp-error-card-fix">{t(cg.autoFixFailure.fixKey)}</p>
              )}
            </div>
          )}

          <div className="om-gp-step-actions">
            {failedChecks.length > 0 || cg?.autoFixFailure ? (
              <div className="om-gp-step-actions-row">
                <Button
                  variant="plain"
                  type="button"
                  className="om-gp-primary om-gp-btn-full"
                  onClick={() => gamePublishActions.askCrazyGamesHelp(session.artifactId, 'fix')}
                >
                  <RemixIcon name="sparkling-line" size={14} />
                  <span>{t('Ask Agent to help fix')}</span>
                </Button>
                <Button
                  variant="plain"
                  type="button"
                  className="om-gp-secondary om-gp-btn-full"
                  onClick={() => void gamePublishActions.exportCrazyGamesPackage(session.artifactId, { mode: status.mode, allowAutoFix: false })}
                >
                  <RemixIcon name="refresh-line" size={14} />
                  <span>{t('Rebuild')}</span>
                </Button>
              </div>
            ) : (
              <Button
                variant="plain"
                type="button"
                className="om-gp-primary om-gp-btn-full"
                onClick={() => void gamePublishActions.exportCrazyGamesPackage(session.artifactId, { mode: status.mode, allowAutoFix: true })}
              >
                <span>{t('Build & check files')}</span>
              </Button>
            )}
          </div>
        </div>
      )}
    </>
  );
}

/** Step 2: Upload extracted files to developer.crazygames.com/submit + match Step 1 form options + run Portal QA. */
function CrazyGamesQaCard({ session, status, qaDone, onNotify }: {
  session: GamePublishSession;
  status: CrazyGamesPublishStatus;
  qaDone: boolean;
  onNotify?: Notify;
}) {
  const { t } = useI18n();
  const cg = session.crazygames;
  const exported = status.lastExport;
  const answers = status.listingDraft.portalAnswers ?? exported?.portalAnswers;
  const submitUrl = status.portalUrls.submitPortal ?? status.portalUrls.developerPortal;
  const busy = Boolean(cg?.busyAction);

  const handleOpenUploadFolder = async () => {
    reportGamePublishClick('download_package', 'crazygames');
    await gamePublishActions.revealCrazyGamesFolder(session.artifactId, 'upload', onNotify);
  };

  const handleDownloadZip = async () => {
    reportGamePublishClick('download_package', 'crazygames');
    await gamePublishActions.downloadCrazyGamesZip(session.artifactId, onNotify);
  };

  return (
    <>
      <div className="om-gp-step-head">
        <strong>{t('Upload files & QA')}</strong>
      </div>

      {exported && (
        <div className="om-gp-file-card">
          <RemixIcon name="folder-open-line" size={16} className="om-gp-file-icon" />
          <span className="om-gp-file-name" title={exported.uploadDirRelativePath ?? exported.fileName}>
            {exported.uploadDirRelativePath ?? exported.fileName}
          </span>
          <span className="om-gp-file-size">{t('{count} files', { count: exported.fileCount })}</span>
          <Button
            variant="plain"
            type="button"
            className="om-gp-secondary om-gp-btn-sm"
            disabled={cg?.revealingTarget === 'upload'}
            onClick={() => void handleOpenUploadFolder()}
          >
            <RemixIcon name={cg?.revealingTarget === 'upload' ? 'loader-4-line' : 'folder-open-line'} size={13} className={cg?.revealingTarget === 'upload' ? 'om-gp-spin' : undefined} />
            <span>{t('Open folder')}</span>
          </Button>
        </div>
      )}

      <ol className="om-gp-step-todo">
        <li>{t('Click Open folder above, select all files and subfolders inside (index.html at top level) — do not drag a .zip archive')}</li>
        <li>{t('Open CrazyGames Submit, keep Game engine set to HTML5, and drag the selected files into Upload files')}</li>
        <li>{t('Match the auto-detected options below, then click Preview to finish CrazyGames QA')}</li>
      </ol>

      <div className="om-gp-surface-box">
        <div className="om-gp-cg-box-head">
          <RemixIcon name="checkbox-circle-fill" size={14} className="om-gp-file-ok" />
          <strong>{t('Recommended Portal Step 1 answers')}</strong>
        </div>
        <div className="om-gp-cg-answers">
          <div className="om-gp-cg-listing-row">
            <span className="om-gp-cg-listing-key">{t('Game engine')}</span>
            <span>HTML5</span>
          </div>
          <div className="om-gp-cg-listing-row">
            <span className="om-gp-cg-listing-key">{t('Save progress')}</span>
            <span>{crazygamesProgressSaveOption(answers?.progressSave)}</span>
          </div>
          <div className="om-gp-cg-listing-row">
            <span className="om-gp-cg-listing-key">{t('Mobile devices')}</span>
            <span>{answers?.supportsMobile ? t('Check "The game supports mobile devices"') : t('Leave unchecked')}</span>
          </div>
          <div className="om-gp-cg-listing-row">
            <span className="om-gp-cg-listing-key">{t('Multiplayer')}</span>
            <span>{answers?.onlineMultiplayer ? t('Check "The game is an online multiplayer game"') : t('Leave unchecked')}</span>
          </div>
        </div>
      </div>

      {cg?.actionError && (
        <div className="om-gp-error-card" role="alert">
          <p className="om-gp-error-card-detail">{cg.actionError}</p>
        </div>
      )}

      <div className="om-gp-step-actions">
        <div className="om-gp-step-actions-row">
          <a
            className="om-gp-primary om-gp-btn-full"
            href={submitUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => reportGamePublishClick('open_platform_link', 'crazygames')}
          >
            <span>{t('Open CrazyGames Submit')}</span>
            <RemixIcon name="external-link-line" size={14} />
          </a>
          <Button
            variant="plain"
            type="button"
            className="om-gp-secondary om-gp-btn-full"
            disabled={busy}
            onClick={() => {
              if (qaDone) gamePublishActions.setCrazyGamesStep(session.artifactId, 2);
              else void gamePublishActions.confirmCrazyGamesStep(session.artifactId, 'qa_tool');
            }}
          >
            {cg?.busyAction === 'confirm' && <RemixIcon name="loader-4-line" size={14} className="om-gp-spin" />}
            <span>{qaDone ? t('Next: Details & Submit') : t('Upload & QA passed')}</span>
          </Button>
        </div>

        <div className="om-gp-cg-subactions">
          <a
            className="om-gp-help-btn"
            href={status.portalUrls.qaTool}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => reportGamePublishClick('open_platform_link', 'crazygames')}
          >
            <RemixIcon name="external-link-line" size={13} />
            <span>{t('Open standalone QA Tool')}</span>
          </a>
          <Button
            variant="plain"
            type="button"
            className="om-gp-help-btn"
            disabled={cg?.downloading}
            onClick={() => void handleDownloadZip()}
          >
            <RemixIcon name="download-2-line" size={13} />
            <span>{t('Download ZIP')}</span>
          </Button>
          <Button
            variant="plain"
            type="button"
            className="om-gp-help-btn"
            onClick={() => gamePublishActions.askCrazyGamesHelp(session.artifactId, 'qa')}
          >
            <RemixIcon name="sparkling-line" size={13} />
            <span>{t('Found a QA issue? Ask Agent to fix')}</span>
          </Button>
        </div>
      </div>
    </>
  );
}

/** Step 3: One-click 5-file Media Kit (3 covers + 2 muted MP4s) + 1:1 per-field English copy sheet + Submit confirmation. */
function CrazyGamesSubmitCard({ session, status, submitDone, onNotify }: {
  session: GamePublishSession;
  status: CrazyGamesPublishStatus;
  submitDone: boolean;
  onNotify?: Notify;
}) {
  const { t } = useI18n();
  const cg = session.crazygames;
  const covers = cg?.covers;
  const mediaKit = status.mediaKit ?? null;
  const draft = status.listingDraft;
  const submitUrl = status.portalUrls.submitPortal ?? status.portalUrls.developerPortal;
  const busy = Boolean(cg?.busyAction);
  const generatingMedia = cg?.busyAction === 'media';

  const copyField = async (label: string, value: string) => {
    const ok = await copyTextToClipboard(value);
    if (ok) onNotify?.(t('{field} copied', { field: label }));
    else onNotify?.(t('Could not copy listing'), 'error');
  };

  const handleCopyAll = async () => {
    const ok = await copyTextToClipboard(formatCrazyGamesListingText(draft));
    if (ok) onNotify?.(t('Listing copy copied'));
    else onNotify?.(t('Could not copy listing'), 'error');
  };

  const handleGenerateMedia = async () => {
    reportGamePublishClick('download_package', 'crazygames');
    await gamePublishActions.generateCrazyGamesMedia(session.artifactId, onNotify);
  };

  const handleOpenMediaFolder = async () => {
    reportGamePublishClick('download_package', 'crazygames');
    await gamePublishActions.revealCrazyGamesFolder(session.artifactId, 'media', onNotify);
  };

  const handleDownloadMediaZip = async () => {
    reportGamePublishClick('download_package', 'crazygames');
    await gamePublishActions.downloadCrazyGamesMediaZip(session.artifactId, onNotify);
  };

  const handleDownloadCoversFallback = async () => {
    reportGamePublishClick('download_package', 'crazygames');
    await gamePublishActions.buildCrazyGamesCovers(session.artifactId, { download: true, onNotify });
  };

  const copyRows: ReadonlyArray<{ key: string; label: string; value: string; multiline?: boolean }> = [
    { key: 'title', label: t('Title'), value: draft.title },
    { key: 'category', label: t('Category'), value: draft.suggestedCategory },
    { key: 'tags', label: t('Tags (max 5)'), value: draft.suggestedTags.slice(0, 5).join(', ') },
    { key: 'description', label: t('Description'), value: draft.description, multiline: true },
    { key: 'controls', label: t('Controls'), value: draft.controls, multiline: true },
  ];

  return (
    <>
      <div className="om-gp-step-head">
        <strong>{t('Details, media & submit')}</strong>
      </div>

      {submitDone && (
        <div className="om-gp-surface-row" data-state="done">
          <RemixIcon name="checkbox-circle-fill" size={14} className="om-gp-file-ok" />
          <span className="om-gp-surface-row-label">{t('Submitted to CrazyGames')}</span>
        </div>
      )}

      {/* 5-file mandatory Store Media Kit (3 Covers + 2 Muted MP4 Preview Videos) */}
      <div className="om-gp-surface-box">
        <div className="om-gp-cg-box-head">
          <RemixIcon name="film-line" size={15} className="om-gp-file-icon" />
          <strong>{t('Covers & preview videos (5 files)')}</strong>
          {mediaKit && (
            <span className="om-gp-file-size">{t('{count}/5 ready', { count: mediaKit.files.length })}</span>
          )}
        </div>

        {generatingMedia ? (
          <div className="om-gp-pkg-building" role="status">
            <RemixIcon name="loader-4-line" size={15} className="om-gp-spin" />
            <span>{t('Recording live English gameplay and building 3 covers + 2 muted MP4 videos…')}</span>
          </div>
        ) : mediaKit ? (
          <>
            <ul className="om-gp-cg-media-list">
              {mediaKit.files.map(file => (
                <li key={file.fileName} className="om-gp-cg-media-row">
                  <RemixIcon name={file.kind.startsWith('video_') ? 'file-video-line' : 'file-image-line'} size={13} className="om-gp-file-icon" />
                  <span className="om-gp-cg-media-name" title={file.fileName}>{t(MEDIA_FILE_LABELS[file.kind])}</span>
                  <span className="om-gp-file-size">{formatBytes(file.bytes)}</span>
                  <RemixIcon name="checkbox-circle-fill" size={13} className="om-gp-file-ok" />
                </li>
              ))}
            </ul>
            <div className="om-gp-cg-box-actions">
              <Button
                variant="plain"
                type="button"
                className="om-gp-primary om-gp-btn-sm"
                disabled={cg?.revealingTarget === 'media'}
                onClick={() => void handleOpenMediaFolder()}
              >
                <RemixIcon name={cg?.revealingTarget === 'media' ? 'loader-4-line' : 'folder-open-line'} size={13} className={cg?.revealingTarget === 'media' ? 'om-gp-spin' : undefined} />
                <span>{t('Open media folder')}</span>
              </Button>
              <Button
                variant="plain"
                type="button"
                className="om-gp-secondary om-gp-btn-sm"
                disabled={cg?.downloadingMedia}
                onClick={() => void handleDownloadMediaZip()}
              >
                <RemixIcon name={cg?.downloadingMedia ? 'loader-4-line' : 'download-2-line'} size={13} className={cg?.downloadingMedia ? 'om-gp-spin' : undefined} />
                <span>{t('Media ZIP')}</span>
              </Button>
              <Button
                variant="plain"
                type="button"
                className="om-gp-help-btn"
                disabled={busy}
                onClick={() => void handleGenerateMedia()}
              >
                <RemixIcon name="refresh-line" size={12} />
                <span>{t('Rebuild media')}</span>
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="om-gp-step-note">
              {t('CrazyGames Step 3 requires 3 covers (1920×1080, 800×1200, 800×800) plus 2 muted MP4 preview videos (16:9 & 2:3). Generate all 5 automatically in one click.')}
            </p>
            {cg?.mediaError && (
              <div className="om-gp-error-card" role="alert">
                <p className="om-gp-error-card-detail">{cg.mediaError}</p>
              </div>
            )}
            <div className="om-gp-cg-box-actions">
              <Button
                variant="plain"
                type="button"
                className="om-gp-primary om-gp-btn-sm"
                disabled={busy}
                onClick={() => void handleGenerateMedia()}
              >
                <RemixIcon name="film-line" size={13} />
                <span>{t('Generate covers & videos')}</span>
              </Button>
              <Button
                variant="plain"
                type="button"
                className="om-gp-secondary om-gp-btn-sm"
                disabled={covers?.state === 'building'}
                onClick={() => void handleDownloadCoversFallback()}
              >
                <RemixIcon name={covers?.state === 'building' ? 'loader-4-line' : 'download-2-line'} size={13} className={covers?.state === 'building' ? 'om-gp-spin' : undefined} />
                <span>{t('Covers only ZIP')}</span>
              </Button>
            </div>
          </>
        )}
      </div>

      {/* 1:1 Per-Field English Copy Sheet matching CrazyGames Step 3 (Game details) */}
      <details className="om-gp-wx-golive" open>
        <summary>
          <span>{t('Game details copy (English)')}</span>
          <Button
            variant="plain"
            type="button"
            className="om-gp-text-btn"
            onClick={event => {
              event.preventDefault();
              event.stopPropagation();
              void handleCopyAll();
            }}
          >
            <RemixIcon name="file-copy-line" size={13} />
            <span>{t('Copy all')}</span>
          </Button>
        </summary>
        <div className="om-gp-cg-listing">
          {copyRows.map(row => (
            <div key={row.key} className="om-gp-cg-copy-row">
              <span className="om-gp-cg-listing-key">{row.label}</span>
              <span className={row.multiline ? 'om-gp-cg-copy-value om-gp-cg-copy-multiline' : 'om-gp-cg-copy-value'}>
                {row.value}
              </span>
              <Button
                variant="plain"
                type="button"
                className="om-gp-cg-copy-btn"
                title={t('Copy {field}', { field: row.label })}
                aria-label={t('Copy {field}', { field: row.label })}
                onClick={() => void copyField(row.label, row.value)}
              >
                <RemixIcon name="file-copy-line" size={13} />
              </Button>
            </div>
          ))}
          <div className="om-gp-cg-listing-row">
            <span className="om-gp-cg-listing-key">{t('Tools used')}</span>
            <span>{t('Choose HTML5 / Custom (or Other)')}</span>
          </div>
          <div className="om-gp-cg-listing-row">
            <span className="om-gp-cg-listing-key">{t('Store links')}</span>
            <span>{t('Optional — leave blank')}</span>
          </div>
          <div className="om-gp-cg-listing-row">
            <span className="om-gp-cg-listing-key">{t('Fullscreen')}</span>
            <span>{t('Keep "The game works well in fullscreen" checked')}</span>
          </div>
        </div>
      </details>

      {cg?.actionError && (
        <div className="om-gp-error-card" role="alert">
          <p className="om-gp-error-card-detail">{cg.actionError}</p>
        </div>
      )}

      <div className="om-gp-step-actions">
        <div className="om-gp-step-actions-row">
          <a
            className="om-gp-primary om-gp-btn-full"
            href={submitUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => reportGamePublishClick('open_platform_link', 'crazygames')}
          >
            <span>{t('Open Developer Portal')}</span>
            <RemixIcon name="external-link-line" size={14} />
          </a>
          {!submitDone && (
            <Button
              variant="plain"
              type="button"
              className="om-gp-secondary om-gp-btn-full"
              disabled={busy}
              onClick={() => void gamePublishActions.confirmCrazyGamesStep(session.artifactId, 'submit')}
            >
              {cg?.busyAction === 'confirm' && <RemixIcon name="loader-4-line" size={14} className="om-gp-spin" />}
              <span>{t('I submitted for review')}</span>
            </Button>
          )}
        </div>
        {submitDone && (
          <Button
            variant="plain"
            type="button"
            className="om-gp-help-btn"
            onClick={() => gamePublishActions.setCrazyGamesStep(session.artifactId, 0)}
          >
            <RemixIcon name="refresh-line" size={13} />
            <span>{t('Build a new version')}</span>
          </Button>
        )}
      </div>
    </>
  );
}
