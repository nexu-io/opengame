import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function evaluateBudget({
  jobLabel,
  eventName,
  runnerOs = '',
  startEpochSeconds,
  nowEpochSeconds = Math.floor(Date.now() / 1000),
  prBudgetSeconds = 600,
}) {
  const start = Number(startEpochSeconds);
  const budget = Number(prBudgetSeconds);
  if (!Number.isFinite(start) || start <= 0) {
    return { skipped: true, elapsedSeconds: null, exceeded: false, summaryLine: '' };
  }
  const elapsedSeconds = Math.max(0, Math.floor(nowEpochSeconds - start));
  const enforced = eventName === 'pull_request' && Number.isFinite(budget) && budget > 0;
  const exceeded = enforced && elapsedSeconds > budget;
  const status = exceeded ? 'EXCEEDED' : enforced ? 'within budget' : 'informational';
  const formatDuration = seconds => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return mins > 0 ? `${mins}m ${secs}s (${seconds}s)` : `${seconds}s`;
  };
  const budgetLabel = Number.isFinite(budget) && budget > 0 ? formatDuration(budget) : 'n/a';
  const summaryLine = [
    '| Job | Event | Runner | Elapsed | PR Budget | Status |',
    '| --- | --- | --- | ---: | ---: | --- |',
    `| \`${jobLabel}\` | \`${eventName || 'unknown'}\` | \`${runnerOs || 'unknown'}\` | ${formatDuration(elapsedSeconds)} | ${budgetLabel} | ${status} |`,
    '',
  ].join('\n');
  return { skipped: false, elapsedSeconds, exceeded, summaryLine };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = evaluateBudget({
    jobLabel: process.env.JOB_LABEL || process.env.GITHUB_JOB || 'ci-job',
    eventName: process.env.GITHUB_EVENT_NAME || '',
    runnerOs: process.env.RUNNER_OS || '',
    startEpochSeconds: process.env.JOB_START_EPOCH,
    prBudgetSeconds: process.env.PR_BUDGET_SECONDS || '600',
  });
  if (!result.skipped) {
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${result.summaryLine}\n`);
    }
    console.log(`[ci-timing] ${process.env.JOB_LABEL || process.env.GITHUB_JOB}: ${result.elapsedSeconds}s`);
    if (result.exceeded) {
      const budget = Number(process.env.PR_BUDGET_SECONDS || '600');
      console.error(
        `::error::PR CI budget exceeded for "${process.env.JOB_LABEL || process.env.GITHUB_JOB}": `
        + `${result.elapsedSeconds}s > ${budget}s. Optimize slow tests or split work introduced by this PR before merging.`,
      );
      process.exitCode = 1;
    }
  }
}
