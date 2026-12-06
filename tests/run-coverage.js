'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { getCoveragePaths } = require('./support/coverage');

const root = path.resolve(__dirname, '..');
const paths = getCoveragePaths(root);
const seed = 'paint-coverage-v1';
const shardCount = 6;
const environment = {
  ...process.env,
  PAINT_TEST_COVERAGE: '1',
  PAINT_TEST_ORDER: 'shuffle',
  PAINT_TEST_SEED: seed,
};

function run(label, args, env = environment) {
  process.stdout.write(`\n=== ${label} ===\n`);
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) throw new Error(`${label} could not start: ${result.error.message}`);
  if (result.signal) throw new Error(`${label} terminated by signal ${result.signal}.`);
  if (result.status !== 0) throw new Error(`${label} failed with exit code ${result.status ?? 1}.`);
}

try {
  fs.rmSync(paths.directory, { recursive: true, force: true });
  process.stdout.write(`Coverage run uses Chromium V8 Precise Coverage; browser order seed: ${seed}.\n`);
  for (let index = 1; index <= shardCount; index++) {
    run(`browser coverage shard ${index}/${shardCount}`, ['--test', path.join('tests', 'integration', 'browser.test.js')], {
      ...environment,
      PAINT_TEST_SHARD: `${index}/${shardCount}`,
    });
  }
  run('Canvas compatibility coverage', [path.join('tests', 'integration', 'canvas-compat.test.js')]);
  run('real file:// coverage (SKIP is expected when Chromium policy blocks file URLs)', ['--test', path.join('tests', 'integration', 'file-open.test.js')]);
  run('coverage report', [path.join('tests', 'coverage-report.mjs')]);
} catch (error) {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
}
