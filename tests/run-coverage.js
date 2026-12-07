'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { getCoveragePaths } = require('./support/coverage');
const { parsePositiveTimeout, runChildProcess } = require('./support/child-process');
const { DEFAULT_BROWSER_SHARD_COUNT } = require('./support/browser-order');

const root = path.resolve(__dirname, '..');
const paths = getCoveragePaths(root);
const seed = 'paint-coverage-v1';
const shardCount = DEFAULT_BROWSER_SHARD_COUNT;
const DEFAULT_CHILD_TIMEOUT_MS = 720000;


async function run(label, args, environment, timeoutMs) {
  process.stdout.write(`\n=== ${label} ===\n`);
  const result = await runChildProcess(process.execPath, args, {
    cwd: root,
    env: environment,
    timeoutMs,
    onStdout: chunk => process.stdout.write(chunk),
    onStderr: chunk => process.stderr.write(chunk),
  });

  if (result.error) throw new Error(`${label} could not start: ${result.error.message}`);
  if (result.timedOut) throw new Error(`${label} exceeded its ${timeoutMs} ms watchdog timeout; the complete process tree was terminated.`);
  if (result.signal) throw new Error(`${label} terminated by signal ${result.signal}.`);
  if (result.code !== 0) throw new Error(`${label} failed with exit code ${result.code ?? 1}.`);
}

async function main() {
  const timeoutMs = parsePositiveTimeout(process.env.PAINT_TEST_COVERAGE_CHILD_TIMEOUT_MS, DEFAULT_CHILD_TIMEOUT_MS, 'PAINT_TEST_COVERAGE_CHILD_TIMEOUT_MS');
  const environment = {
    ...process.env,
    PAINT_TEST_COVERAGE: '1',
    PAINT_TEST_ORDER: 'shuffle',
    PAINT_TEST_SEED: seed,
    // Coverage should measure each scenario from a clean application state;
    // the regular browser suite still exercises shuffled shared-state order.
    PAINT_TEST_ISOLATION: 'each',
  };

  fs.rmSync(paths.directory, { recursive: true, force: true });
  process.stdout.write(`Coverage run uses Chromium V8 Precise Coverage; browser order seed: ${seed}; scenario isolation: each; child timeout: ${timeoutMs} ms.\n`);

  for (let index = 1; index <= shardCount; index++) {
    await run(`browser coverage shard ${index}/${shardCount}`, [
      '--test',
      path.join('tests', 'integration', 'browser.test.js'),
    ], {
      ...environment,
      PAINT_TEST_SHARD: `${index}/${shardCount}`,
    }, timeoutMs);
  }

  await run('Canvas compatibility coverage', [
    path.join('tests', 'integration', 'canvas-compat.test.js'),
  ], environment, timeoutMs);

  await run('real file:// coverage (SKIP is expected when Chromium policy blocks file URLs)', [
    '--test',
    path.join('tests', 'integration', 'file-open.test.js'),
  ], environment, timeoutMs);

  await run('coverage report', [path.join('tests', 'coverage-report.mjs')], environment, timeoutMs);
}

main().catch(error => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
