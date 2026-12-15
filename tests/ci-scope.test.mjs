import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyChanges, checkDocs, documentationContract } from '../.github/scripts/ci-scope.mjs';
import { evaluateBudget } from '../.github/scripts/ci-timing.mjs';

test('README installation instructions and executable examples retain their full gate', () => {
  const before = '# Overview\nOriginal copy\n## Install\nChoose your host.\n### Manual\nKeep the configuration.\n## Showcase\nA film.\n```sh\nnpm ci\n```\n';
  assert.equal(documentationContract(before), documentationContract(before.replace('Original copy', 'New copy')));
  for (const [from, to] of [['Choose your host.', 'Infer the host.'], ['Keep the configuration.', 'Remove the configuration.'], ['npm ci', 'npm install']]) {
    assert.notEqual(documentationContract(before), documentationContract(before.replace(from, to)));
  }
  assert.notEqual(documentationContract('[Guide](install.md)'), documentationContract('[Guide](other.md)'));
  assert.notEqual(documentationContract('~~~sh\nnode a.mjs\n~~~'), documentationContract('~~~sh\nnode b.mjs\n~~~'));
});

test('presentation documents and game template content skip product regressions', () => {
  assert.equal(classifyChanges(['README.md', 'docs/README.ja.md']).full, false);
  assert.equal(classifyChanges(['README.md']).maintainability, false);
  assert.deepEqual(classifyChanges(['templates/games/racer/game.js', 'README.md']), {
    full: false, maintainability: false, documents: ['README.md'], gameRules: true, dockerSmoke: false,
  });
  assert.deepEqual(classifyChanges(['templates/games/racer/game.js', 'templates/game-sdk-baseline.json']), {
    full: false, maintainability: false, documents: [], gameRules: true, dockerSmoke: false,
  });
  assert.equal(classifyChanges(['templates/games/racer/game.js', 'game-projects.ts']).full, true);
  assert.equal(classifyChanges(['studio/src/App.tsx']).dockerSmoke, false);
  assert.equal(classifyChanges(['src/routes/games.ts']).dockerSmoke, false);
  for (const file of ['deploy/Dockerfile', 'package.json', 'package-lock.json', 'server.ts', 'tests/compose-chromium-sandbox.sh', '.github/workflows/ci.yml']) {
    assert.equal(classifyChanges([file]).dockerSmoke, true, file);
  }
  assert.equal(classifyChanges([]).dockerSmoke, true, 'An unknown diff must retain dockerSmoke');
  assert.equal(classifyChanges(['templates/games/racer/cover.webp']).gameRules, false);
  assert.equal(classifyChanges(['templates/games/racer/index.html']).gameRules, true);
  for (const file of [
    'skills/openmotion-video/SKILL.md', 'skills/openmotion-video/references/shared/native.md',
    'install.md', 'docs/install.md', 'docs/npm-installation.md', 'AGENTS.md', 'CLAUDE.md',
    'docs/examples/product-launch.MOTION.md', 'examples/demo/README.md',
    'docs/readme/hero.png', 'library/templates/catalog/demo/guide.md', 'unknown.md',
  ]) assert.equal(classifyChanges(['README.md', file]).full, true, file);
  assert.equal(classifyChanges([]).full, true, 'An unknown diff must retain the full gate');
});

test('code, dependency and analysis configuration changes retain maintainability checks', () => {
  for (const file of ['server.ts', 'studio/src/App.tsx', 'scripts/runtime-assets.mjs',
    'package.json', 'package-lock.json', 'knip.json', 'studio/tsconfig.json',
    '.github/maintainability/jscpd.json', '.github/workflows/ci.yml']) {
    assert.equal(classifyChanges([file]).maintainability, true, file);
  }
  assert.equal(classifyChanges(['skills/openmotion-video/SKILL.md']).maintainability, false);
  assert.equal(classifyChanges(['docs/readme/live-product/manifest.json']).maintainability, false);
});

test('Harness compares the checked-out merge with its first parent and cancels superseded PR runs', async () => {
  const workflow = await readFile(new URL('../.github/workflows/harness.yml', import.meta.url), 'utf8');
  assert.ok(workflow.includes('group: harness-pr-${{ github.event.pull_request.number }}'));
  assert.ok(workflow.includes('cancel-in-progress: true'));
  assert.ok(workflow.includes('base=$(git rev-parse HEAD^1)'));
  assert.ok(workflow.includes('npm run verify -- --ci --base "$base"'));
  assert.ok(!workflow.includes('github.event.pull_request.base.sha'));
});

test('documentation checks validate real local references and reject product inputs', async () => {
  await checkDocs(['README.md', 'README.zh-CN.md', 'docs/README.md', 'docs/README.ja.md', 'docs/README.zh-CN.md']);
  await assert.rejects(checkDocs(['install.md']), /Not a presentation document/);
});

test('Git selection covers all push commits, renames, missing history and manual runs', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'motion-ci-scope-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' }, stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
  const commit = () => { git('add', '.'); git('commit', '-m', 'fixture'); return git('rev-parse', 'HEAD'); };
  git('init', '--initial-branch=main');
  await writeFile(path.join(dir, 'README.md'), 'Initial\n');
  const base = commit();
  await writeFile(path.join(dir, 'README.md'), 'Updated\n');
  const docs = commit();
  const script = fileURLToPath(new URL('../.github/scripts/ci-scope.mjs', import.meta.url));
  const select = async (revision, event = 'push') => {
    const output = path.join(dir, '.git', 'ci-output');
    await writeFile(output, '');
    const result = JSON.parse(execFileSync(process.execPath, [script], { cwd: dir, encoding: 'utf8',
      env: { ...process.env, BASE_SHA: revision, GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: output },
    }));
    const emitted = await readFile(output, 'utf8');
    assert(emitted.includes(`full=${result.full}\n`));
    return result;
  };
  assert.equal((await select(base)).full, false);
  assert.equal((await select(base, 'workflow_dispatch')).full, true);
  assert.equal((await select('a'.repeat(40))).full, true);
  await mkdir(path.join(dir, 'skills'));
  await writeFile(path.join(dir, 'skills/SKILL.md'), 'Product guidance\n');
  commit();
  await writeFile(path.join(dir, 'README.md'), 'Another update\n');
  commit();
  assert.equal((await select(docs)).full, true, 'Earlier product changes in a push must not disappear');
  const beforeRename = git('rev-parse', 'HEAD');
  git('mv', 'skills/SKILL.md', 'README.zh-CN.md');
  commit();
  assert.equal((await select(beforeRename)).full, true, 'A rename out of product guidance includes its deletion');
  // PRs compare the actual merge result with its first parent, even if the event base is stale.
  git('checkout', '-b', 'feature');
  await writeFile(path.join(dir, 'README.md'), 'PR copy\n');
  commit();
  git('checkout', 'main');
  git('merge', '--no-ff', 'feature', '-m', 'merge fixture');
  assert.equal((await select(base, 'pull_request')).full, false);
  const beforeInstructions = git('rev-parse', 'HEAD');
  await writeFile(path.join(dir, 'README.md'), 'PR copy\n```sh\nnpm ci\n```\n');
  commit();
  assert.equal((await select(beforeInstructions)).full, true, 'README command changes keep the full gate');
});

const ciPath = new URL('../.github/workflows/ci.yml', import.meta.url);
const jobBody = (ci, job) => ci.split(`  ${job}:\n`)[1].split(/\n  [\w-]+:\n/)[0];
const stepBody = (job, name) => job.split(`      - name: ${name}\n`)[1].split('      - name:')[0];

test('Harness verifies pull requests into main and pilot/mfe', async () => {
  const harness = await readFile(new URL('harness.yml', ciPath), 'utf8');
  assert.match(harness, /^on:\n  pull_request:\n    branches: \[main, pilot\/mfe\]$/m);
});

test('Windows installs only the locked public connector for forks and integration targets', async () => {
  const workflow = await readFile(new URL('connector-windows.yml', ciPath), 'utf8');
  assert.doesNotMatch(workflow, /\benvironment\s*:|\bsecrets\b/);
  const steps = jobBody(workflow, 'connector').split(/^      - /m);
  const installs = steps.filter(step => step.includes('cloud-npm-ci.sh') || step.includes('npm install --prefix'));
  assert.equal(installs.length, 2);
  const [privateInstall, publicInstall] = installs;
  const head = 'github.event.pull_request.head.repo.full_name';
  const targets = ['main', 'cloud/main', 'pilot/mfe'];
  const privateGuard = [`${head} == github.repository`, ...targets.map(ref => `github.base_ref != '${ref}'`)].join(' && ');
  const publicGuard = [`${head} != github.repository`, ...targets.map(ref => `github.base_ref == '${ref}'`)].join(' || ');
  const guard = step => step.match(/^ *if: (.+)$/m)?.[1];
  assert.equal(guard(privateInstall), privateGuard);
  assert.match(jobCommands(privateInstall), /^sh scripts\/cloud-npm-ci\.sh --include=optional$/m);
  assert.equal(guard(publicInstall), publicGuard);
  assert.ok(publicInstall.includes("require('./package-lock.json').packages['node_modules/@powerformer/vela-cli'].version"));
  assert.ok(jobCommands(publicInstall).includes('"@powerformer/vela-cli@$version"'));
  assert.doesNotMatch(publicInstall, /OPENGAME_NPM_REGISTRY/);
});

test('CI uses the locked Studio and Game installs for the Game contract tests', async () => {
  const ci = await readFile(ciPath, 'utf8');
  assert.ok(ci.includes('\n  game:\n'), 'Missing Game package CI job');
  const game = jobBody(ci, 'game');
  assert.equal(classifyChanges(['packages/game/src/App.tsx']).full, true);
  assert.match(game, /^    needs: policy$/m);
  assert.ok(game.includes("\n    if: needs.policy.outputs.full == 'true'\n"));
  assert.match(game, /^    runs-on: ubuntu-24\.04$/m);
  assert.ok(game.includes("node-version: '26.11.1'") && game.includes('persist-credentials: false'));
  assert.doesNotMatch(game, /secrets\./);
  assert.match(game, /environment: \*ci-environment[\s\S]*- \*warp-tarballs[\s\S]*env: \*ci-install-env\n        run: \*ci-install\n      - name: Install locked Game dependencies/);
  assert.match(jobCommands(game), /^npm ci --prefix packages\/game\nnpm run test:game\nnpm run build:game:hosted\nnode --test packages\/game\/hosted\.test\.mjs$/m);
});

test('CI computes scope once without credentials and gates each full job before environment selection', async () => {
  const ci = await readFile(ciPath, 'utf8');
  const policy = jobBody(ci, 'policy');
  assert.equal(ci.match(/run: node \.github\/scripts\/ci-scope\.mjs$/gm)?.length, 1);
  assert(policy.includes('run: node .github/scripts/ci-scope.mjs\n'));
  assert(policy.includes('full: ${{ steps.scope.outputs.full }}'));
  assert(policy.includes('fetch-depth: 0') && policy.includes('persist-credentials: false'));
  assert.doesNotMatch(policy, /^    (if|needs):|environment:|secrets\.|warp-tarballs|ci-install|Install locked dependencies/m);

  const validation = stepBody(policy, 'Validate scope outputs');
  assert(validation.includes('FULL: ${{ steps.scope.outputs.full }}'));
  assert(validation.includes('DOCUMENTS: ${{ steps.scope.outputs.documents }}'));
  const validate = (full, documents) => spawnSync(process.execPath, ['-e', validation.split('        run: |\n')[1]], {
    env: { FULL: full, DOCUMENTS: documents }, encoding: 'utf8',
  }).status;
  assert.equal(validate('true', '[]'), 0);
  assert.equal(validate('false', '["README.md"]'), 0);
  for (const [full, docs] of [['', '[]'], ['TRUE', '[]'], ['invalid', '[]'], ['false', ''], ['true', 'null'], ['false', '[123]']]) {
    assert.equal(validate(full, docs), 1, `${full}, ${docs}`);
  }

  for (const job of ['checks', 'game', 'windows-agent-launch', 'platform-reliability', 'studio', 'distribution']) {
    const lane = jobBody(ci, job);
    assert.match(lane, /^    needs: policy$/m, job);
    const platform = job === 'platform-reliability' ? "github.event_name != 'pull_request' && " : '';
    const templateRules = job === 'checks' ? " || needs.policy.outputs.game_rules == 'true'" : '';
    assert(lane.includes(`\n    if: ${platform}needs.policy.outputs.full == 'true'${templateRules}\n`), job);
    assert(!lane.includes('steps.scope.'), job);
  }
  const checks = jobBody(ci, 'checks');
  const installEnv = checks.split('env: &ci-install-env\n')[1].split('        run: &ci-install')[0];
  assert.deepEqual(installEnv.match(/OPENGAME_NPM_REGISTRY: .+/g), [
    "OPENGAME_NPM_REGISTRY: ${{ (github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository) && vars.OPENGAME_NPM_REGISTRY || '' }}",
  ]);
  const trusted = "(github.event_name == 'push' && (github.ref == 'refs/heads/main' || github.ref == 'refs/heads/cloud/main')) || (github.event_name == 'pull_request' && (github.event.pull_request.base.ref == 'main' || github.event.pull_request.base.ref == 'cloud/main' || github.event.pull_request.base.ref == 'feat/opendesign-2-0-strategy') && github.event.pull_request.head.repo.full_name == github.repository)";
  assert(checks.includes(`environment: &ci-environment\n      name: \${{ (${trusted}) && 'opengame-ci-npm' || 'opengame-ci-public' }}\n      deployment: false\n`));
  assert(checks.includes(`id: warp\n        if: ${trusted}\n`));
  for (const job of ['cloud', 'cloud-unit', 'studio', 'distribution']) {
    const lane = jobBody(ci, job);
    assert(lane.includes('environment: *ci-environment') && lane.includes('- *warp-tarballs'), job);
  }
  const cloud = jobBody(ci, 'cloud');
  assert.match(cloud, /^    needs: policy$/m);
  assert(cloud.includes('postgres:16-alpine'));
  assert(cloud.includes('npm run db:migrate'));
  assert(cloud.includes('npm run test:cloud'));
  const cloudUnit = jobBody(ci, 'cloud-unit');
  assert.match(cloudUnit, /^    needs: policy$/m);
  assert(!cloudUnit.includes('postgres:16-alpine'), 'cloud-unit must not start a PostgreSQL service container');
  assert(!cloudUnit.includes('npm run build:studio'), 'cloud-unit must not run Studio build');
  assert(!cloudUnit.includes('apt-get'), 'cloud-unit must not install apt packages');
  assert(!cloudUnit.includes('tests/cloud/'), 'cloud-unit must not duplicate tests/cloud/*.test.ts already run by npm run test:cloud');
});

test('OpenGame CI covers source and runtime regressions independently of OpenMotion releases', async () => {
  const ci = await readFile(ciPath, 'utf8');
  const policy = jobBody(ci, 'policy');
  const checks = jobBody(ci, 'checks');
  const studio = jobBody(ci, 'studio');
  const distribution = jobBody(ci, 'distribution');
  const motionRelease = await readFile(new URL('../.github/workflows/motion-release-checks.yml', import.meta.url), 'utf8');
  const dshIntegration = await readFile(new URL('../.github/workflows/dsh-integration.yml', import.meta.url), 'utf8');
  assert(jobBody(motionRelease, 'controls').includes("if: github.repository == 'nexu-io/openmotion'"));
  assert(jobBody(dshIntegration, 'plugin').includes("if: github.repository == 'nexu-io/openmotion'"));
  assert(!ci.includes('\n  maintainability:\n'), 'Advisory maintainability job should not consume a PR runner');
  assert(!ci.includes('\n  distribution-browser:\n'), 'Workspace browser regression shares setup with distribution');
  assert(!ci.includes('\n  template-library:\n'), 'Template policy checks share the policy runner');
  for (const name of ['Check the final merge tree and media policy', 'Install scanner',
    'Scan tracked source without publication credentials', 'Check template publication and source scanning']) {
    assert(!stepBody(policy, name).includes('        if:'), name);
  }
  assert(!policy.includes('lfs pull') && !checks.includes('lfs pull'), 'Source checks must not download LFS media');
  const mediaStep = stepBody(distribution, 'Download regression media');
  assert(!mediaStep.includes('templates/games'), 'Runtime CI must not pull all on-demand game template LFS assets');
  assert(mediaStep.includes('--include="docs/readme/**,library/**,examples/**"'), 'LFS pull must stay aligned with the cached media-key trees');
  for (const command of ['scripts/package-npm.mjs', 'scripts/test-package.mjs', 'tests/npm-package.test.ts',
    'tests/packaged-game-download.mjs', 'tests/npm-installer.test.ts', 'tests/install-guide.test.ts', 'tests/stable-release.test.mjs']) {
    assert(!runCommands(ci).includes(command), `OpenGame CI must not validate the OpenMotion installer: ${command}`);
  }
  assert(!distribution.includes('npm run test:studio'));
  const docs = stepBody(policy, 'Check presentation documentation');
  assert(docs.includes("if: steps.scope.outputs.full == 'false' && steps.scope.outputs.documents != '[]'"));
  assert(docs.includes('ci-scope.mjs --check-docs'));
  assert(stepBody(policy, 'Check the final merge tree and media policy').includes('tests/ci-scope.test.mjs'));
  const sourceStep = stepBody(checks, 'Check source and Studio types');
  assert(sourceStep.includes('npm run check'));
  assert(sourceStep.includes('npm run design:test'));
  assert(sourceStep.includes('npm run typecheck:studio'));
  assert(sourceStep.includes('npm run typecheck:backend'));
  assert(!distribution.includes('npm run typecheck:backend'));
  assert(stepBody(distribution, 'OpenGame runtime regression').includes('tests/inline-video.test.ts'));
  assert(stepBody(distribution, 'Validate two-round inline rendering').includes('tests/inline-video-runtime.test.ts'));
  assert(!distribution.includes('npm run design:test'));
  for (const [suite, names] of Object.entries({
    runtime: ['Related template preview browser regression', 'Repository template runtime regression',
      'Workspace, wrapper and session regression', 'Built-in template playback and export regression'],
    transcript: ['Transcript workflow browser regression', 'Brand Kit capture, package and showcase regression'],
    export: ['Video review comments and annotation regression', 'Platform export Studio and MCP end-to-end regression'],
  })) {
    for (const name of names) assert(stepBody(distribution, name).includes(`if: matrix.suite == '${suite}'`), name);
  }
  const regressionBuild = stepBody(distribution, 'Build regression inputs');
  assert(regressionBuild.includes('npm run build:studio') && regressionBuild.includes('npm run build:tracking'));
  assert(stepBody(distribution, 'Validate tracking').includes('tests/design-system.test.ts'));
  const matrix = distribution.match(/suite: \$\{\{ fromJSON\(github\.event_name == 'pull_request' && '([^']+)' \|\| '([^']+)'\) \}\}/);
  const prSuites = JSON.parse(matrix[1]);
  const fullSuites = JSON.parse(matrix[2]);
  assert.deepEqual(prSuites, ['runtime', 'runtime-core']);
  assert.deepEqual(fullSuites, ['runtime', 'rendering', 'transcript', 'export']);
  const suites = new Set([...prSuites, ...fullSuites]);
  for (const [, suite] of distribution.matchAll(/matrix\.suite == '([\w-]+)'/g)) assert(suites.has(suite), `Unknown suite: ${suite}`);
  assert(stepBody(distribution, 'OpenGame runtime regression').includes(
    "if: matrix.suite == 'runtime-core' || (github.event_name != 'pull_request' && matrix.suite == 'runtime')",
  ));
  assert(distribution.includes('fail-fast: false'));
  assert(stepBody(distribution, 'Super Agent regression').includes("matrix.suite == 'runtime'"));
  assert(stepBody(distribution, 'Workspace, wrapper and session regression').includes("matrix.suite == 'runtime'"));
  assert(studio.includes('shard: [1, 2]'));
  assert(studio.includes('fail-fast: false'));
  const studioStep = stepBody(studio, 'Studio regression');
  assert(studioStep.includes('npm run test:studio -- --maxWorkers=3 --shard=${{ matrix.shard }}/2'));
  assert(!studio.includes('lfs pull'));
  assert(!studio.includes('apt-get'));
  // Enforce the 10-minute PR budget guardrail across every PR validation lane (job timeout sits 2m above the PR budget so ci-timing can report the overrun).
  assert(policy.includes('timeout-minutes: 7'));
  assert(policy.includes("PR_BUDGET_SECONDS: '300'"));
  assert(policy.includes('node .github/scripts/ci-timing.mjs'));
  for (const job of ['checks', 'studio', 'distribution', 'cloud', 'cloud-unit']) {
    const lane = jobBody(ci, job);
    assert(lane.includes("timeout-minutes: ${{ github.event_name == 'pull_request' && 12 || "), `${job} missing 12m PR timeout safety cap`);
    assert(lane.includes("PR_BUDGET_SECONDS: '600'"), `${job} missing 600s PR budget`);
    assert(lane.includes('node .github/scripts/ci-timing.mjs'), `${job} missing ci-timing budget check`);
  }
  assert(!checks.includes('fetch-depth: 0'), 'checks only compares HEAD^1 and HEAD^2');
  assert(!studio.includes('docker build'), 'studio regression must not build docker images');
  assert(!jobBody(ci, 'cloud').includes('docker build'), 'cloud backend job must not build docker images');
  assert(!jobBody(ci, 'cloud-unit').includes('docker build'), 'cloud-unit job must not build docker images');
  assert(!distribution.includes('docker build'), 'distribution runtime keeps docker smoke in checks');
});

test('CI timing budget fails pull_request jobs over 10 minutes and stays informational on push', () => {
  const within = evaluateBudget({ jobLabel: 'Studio regression (1/2)', eventName: 'pull_request', runnerOs: 'Linux', startEpochSeconds: 1000, nowEpochSeconds: 1600, prBudgetSeconds: 600 });
  assert.equal(within.exceeded, false);
  assert.equal(within.elapsedSeconds, 600);
  assert(within.summaryLine.includes('within budget'));

  const exceeded = evaluateBudget({ jobLabel: 'OpenGame regression (runtime)', eventName: 'pull_request', runnerOs: 'Linux', startEpochSeconds: 1000, nowEpochSeconds: 1601, prBudgetSeconds: 600 });
  assert.equal(exceeded.exceeded, true);
  assert.equal(exceeded.elapsedSeconds, 601);
  assert(exceeded.summaryLine.includes('EXCEEDED'));

  const pushSlow = evaluateBudget({ jobLabel: 'OpenGame regression (runtime)', eventName: 'push', runnerOs: 'Linux', startEpochSeconds: 1000, nowEpochSeconds: 2500, prBudgetSeconds: 600 });
  assert.equal(pushSlow.exceeded, false);
  assert(pushSlow.summaryLine.includes('informational'));

  const missing = evaluateBudget({ jobLabel: 'Source checks', eventName: 'pull_request', startEpochSeconds: '' });
  assert.equal(missing.skipped, true);
  assert.equal(missing.exceeded, false);
});

test('standalone accepts exactly the expected outcomes for each scope and event', async () => {
  const gate = jobBody(await readFile(ciPath, 'utf8'), 'standalone');
  const jobs = ['policy', 'checks', 'game', 'cloud', 'cloud-unit', 'platform-reliability', 'studio', 'distribution'];
  assert(gate.includes('if: ${{ always() }}'));
  assert(gate.includes(`needs: [${jobs.join(', ')}]`));
  assert(gate.includes('VALIDATION_RESULTS: ${{ toJSON(needs) }}'));
  const script = gate.split("node --input-type=module <<'NODE'\n")[1].split('          NODE')[0];
  const run = (results, event, target = { ref: 'refs/heads/main', baseRef: 'main' }) => spawnSync(process.execPath, ['--input-type=module'], {
    input: script, encoding: 'utf8',
    env: {
      ...process.env,
      VALIDATION_RESULTS: JSON.stringify(results),
      GITHUB_EVENT_NAME: event,
      GITHUB_REF: target.ref ?? '',
      PR_BASE_REF: target.baseRef ?? '',
    },
  });
  for (const target of [
    { label: 'main', ref: 'refs/heads/main', baseRef: 'main', cloud: true },
    { label: 'cloud/main', ref: 'refs/heads/cloud/main', baseRef: 'cloud/main', cloud: true },
    { label: 'other', ref: 'refs/heads/release/other', baseRef: 'release/other', cloud: false },
  ]) {
    for (const [event, full, gameRules = 'false'] of [['push', 'true'], ['pull_request', 'true'], ['workflow_dispatch', 'true'],
      ['push', 'false'], ['pull_request', 'false'], ['pull_request', 'false', 'true']]) {
      const results = Object.fromEntries(jobs.map(job => [job, { result: full === 'true' ? 'success' : 'skipped' }]));
      results.policy = { result: 'success', outputs: { full, game_rules: gameRules } };
      if (gameRules === 'true') results.checks.result = 'success';
      if (event === 'pull_request') results['platform-reliability'].result = 'skipped';
      if (!target.cloud || event === 'workflow_dispatch') {
        results.cloud.result = 'skipped';
        results['cloud-unit'].result = 'skipped';
      }
      assert.equal(run(results, event, target).status, 0, `${target.label} ${event}, full=${full}`);
      for (const job of jobs) {
        for (const result of ['failure', 'cancelled', 'skipped', 'success', undefined]) {
          if (result === results[job].result) continue;
          const invalid = { ...results, [job]: result === undefined ? undefined : { ...results[job], result } };
          const rejected = run(invalid, event, target);
          assert.equal(rejected.status, 1, `${target.label} ${event}, full=${full}, ${job}: ${result}`);
          assert(rejected.stderr.includes(job));
        }
      }
      for (const invalid of [undefined, '', 'FALSE', 'invalid']) {
        assert.equal(run({ ...results, policy: { result: 'success', outputs: { full: invalid, game_rules: gameRules } } }, event, target).status, 1);
        assert.equal(run({ ...results, policy: { result: 'success', outputs: { full, game_rules: invalid } } }, event, target).status, 1);
      }
    }
  }
});

// Root test files without an OpenGame workflow command.
const unscheduledSuites = [
  'asset-routing.test.ts', 'assets-use.test.ts', 'brand-story-tracking.test.ts', 'bundled-npm-runtime.test.ts',
  'codex-host-handoff.test.ts', 'cold-start.test.ts', 'dsh-distribution.test.ts', 'dsh-integration.test.ts',
  'dsh-release.test.ts', 'dsh-template-cards.test.ts', 'final-video-delivery.test.ts', 'final-video-ui.test.ts',
  'game-3d-vendor-kits.test.ts', 'game-harness-generalization.test.ts', 'game-projects.test.ts',
  'inline-video-preview.test.ts', 'inline-video-result.test.ts', 'install-guide.test.ts', 'install-public-skill.test.ts', 'integration.test.ts',
  'legacy.test.ts', 'library-skill-catalog.test.ts', 'lint.test.ts', 'mcp-client.test.ts', 'mcp-config.test.ts', 'mcp.test.ts', 'media-save.test.ts',
  'npm-distribution-selection.test.ts', 'npm-installer.test.ts', 'npm-package.test.ts', 'onboarding-recovery.test.ts',
  'package.test.ts', 'page-metadata.test.ts', 'phase1-runtime.test.ts', 'phase1-shared.test.ts',
  'prebuilt-bootstrap.test.ts', 'recreate-rendering.test.ts', 'registry-download.test.mjs', 'registry-material-compat.test.ts', 'registry.test.ts',
  'release-notes.test.mjs', 'release-workflows.test.mjs', 'shared-editor.test.ts', 'slacking-and-fruit-gym.test.ts',
  'source-native-runtime.test.ts',
  'stable-release.test.mjs', 'studio-history-availability.test.ts',
  'template-metadata.test.ts', 'template-playback.test.ts', 'template-registry-consumer.test.mjs',
  'templates.test.ts', 'test-package.test.ts', 'tracking-task-ledger.test.ts',
  'verify-export.test.ts', 'video-compare.test.ts', 'vision-runtime-native.test.mjs', 'vision-runtime.test.mjs',
  'welcome-template.test.ts', 'work-generation.test.ts', 'workflow-layering.test.ts',
];

// Only shell bodies execute. A suite mentioned in a comment, a `paths:` filter or a
// job name is documentation, not a scheduled run, so the scan reads `run:` bodies only.
function runCommands(workflow) {
  const jobs = workflow.split(/^jobs:\s*$/m)[1] ?? '';
  return jobs.split(/^  [\w-]+:\s*$/m).filter(job => {
    const gate = job.match(/^    if:\s*(?:\$\{\{\s*)?github\.repository\s*==\s*'([^']+)'\s*(?:&&|\}\}|$)/m);
    return !gate || gate[1] === 'nexu-io/opengame';
  }).map(jobCommands).join('\n');
}

function jobCommands(job) {
  const commands = [];
  let blockIndent = null;
  for (const raw of job.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, '');
    if (!line.trim()) continue;
    const indent = line.match(/^\s*/)[0].length;
    if (blockIndent !== null) {
      if (indent > blockIndent) { commands.push(line.trim()); continue; }
      blockIndent = null;
    }
    const block = line.match(/^\s*(?:-\s+)?run:\s*\|\s*$/);
    if (block) { blockIndent = indent; continue; }
    const inline = line.match(/^\s*(?:-\s+)?run:\s*(\S.*)$/);
    if (inline) commands.push(inline[1].trim());
  }
  return commands.join('\n');
}

test('root test suites are either scheduled by a workflow or recorded as unscheduled', async () => {
  const suites = (await readdir(fileURLToPath(new URL('../tests/', import.meta.url))))
    .filter(file => /\.(test|spec)\.(ts|mjs|js)$/.test(file)).sort();
  const directory = fileURLToPath(new URL('../.github/workflows/', import.meta.url));
  const workflows = await Promise.all((await readdir(directory)).filter(file => /\.ya?ml$/.test(file))
    .map(file => readFile(path.join(directory, file), 'utf8')));
  const corpus = workflows.map(runCommands).join('\n');
  const unscheduled = suites.filter(file => !corpus.includes('tests/' + file));
  assert.deepEqual(unscheduled, unscheduledSuites,
    'Every root suite must be named by a workflow or listed in unscheduledSuites');
  assert.ok(suites.length > unscheduled.length, 'Expected scheduled suites to exist');
});
