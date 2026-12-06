'use strict';

const path = require('node:path');
const { runChildProcess } = require('./support/child-process');

const root = path.resolve(__dirname, '..');
const browserTestFile = path.join('tests', 'integration', 'browser.test.js');
const DEFAULT_ISOLATED_TIMEOUT_MS = 2100000;

function parseIsolatedTimeout(value) {
  if (value === undefined || value === '') return DEFAULT_ISOLATED_TIMEOUT_MS;
  if (!/^\\d+$/.test(String(value).trim())) {
    throw new Error('PAINT_TEST_ISOLATED_TIMEOUT_MS must be a positive integer.');
  }
  const timeout = Number(value);
  if (!Number.isSafeInteger(timeout) || timeout < 1000 || timeout > 3600000) {
    throw new Error('PAINT_TEST_ISOLATED_TIMEOUT_MS must be between 1000 and 3600000.');
  }
  return timeout;
}

async function main() {
  const environment = {
    ...process.env,
    PAINT_TEST_ISOLATION: 'each',
  };
  const timeoutMs = parseIsolatedTimeout(environment.PAINT_TEST_ISOLATED_TIMEOUT_MS);
  process.stdout.write(`Running the complete Chromium suite with a fresh application page per scenario (watchdog: ${timeoutMs} ms).\\n`);

  const result = await runChildProcess(process.execPath, ['--test', browserTestFile], {
    cwd: root,
    env: environment,
    timeoutMs,
    onStdout: chunk => process.stdout.write(chunk),
    onStderr: chunk => process.stderr.write(chunk),
  });

  if (result.error) {
    process.stderr.write(`Unable to launch isolated browser tests: ${result.error.message}\\n`);
    process.exitCode = 1;
  } else if (result.timedOut) {
    process.stderr.write(`Isolated browser tests exceeded ${timeoutMs} ms; the complete child-process tree was terminated.\\n`);
    process.exitCode = 1;
  } else if (result.signal) {
    process.stderr.write(`Isolated browser tests terminated by signal ${result.signal}.\\n`);
    process.exitCode = 1;
  } else {
    process.exitCode = result.code ?? 1;
  }
}

main().catch(error => {
  process.stderr.write(`${error.stack || error.message}\\n`);
  process.exitCode = 1;
});
