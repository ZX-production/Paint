'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const environment = {
  ...process.env,
  PAINT_TEST_ISOLATION: 'each',
};

const result = spawnSync(
  process.execPath,
  ['--test', path.join('tests', 'integration', 'browser.test.js')],
  { cwd: root, env: environment, stdio: 'inherit' },
);

if (result.error) {
  process.stderr.write(`Unable to launch isolated browser tests: ${result.error.message}\n`);
  process.exitCode = 1;
} else if (result.signal) {
  process.stderr.write(`Isolated browser tests terminated by signal ${result.signal}.\n`);
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}
