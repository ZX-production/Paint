'use strict';

const path = require('node:path');
const { parsePositiveTimeout, runChildProcess } = require('./support/child-process');

const root = path.resolve(__dirname, '..');
const browserTestFile = path.join('tests', 'integration', 'browser.test.js');
const DEFAULT_ISOLATED_TIMEOUT_MS = 2100000;


async function main() {
  const environment = {
    ...process.env,
    PAINT_TEST_ISOLATION: 'each',
  };
  const timeoutMs = parsePositiveTimeout(environment.PAINT_TEST_ISOLATED_TIMEOUT_MS, DEFAULT_ISOLATED_TIMEOUT_MS, 'PAINT_TEST_ISOLATED_TIMEOUT_MS');
  process.stdout.write(`Running the complete Chromium suite with a fresh application page per scenario (watchdog: ${timeoutMs} ms).\n`);

  const result = await runChildProcess(process.execPath, ['--test', browserTestFile], {
    cwd: root,
    env: environment,
    timeoutMs,
    onStdout: chunk => process.stdout.write(chunk),
    onStderr: chunk => process.stderr.write(chunk),
  });

  if (result.error) {
    process.stderr.write(`Unable to launch isolated browser tests: ${result.error.message}\n`);
    process.exitCode = 1;
  } else if (result.timedOut) {
    process.stderr.write(`Isolated browser tests exceeded ${timeoutMs} ms; the complete child-process tree was terminated.\n`);
    process.exitCode = 1;
  } else if (result.signal) {
    process.stderr.write(`Isolated browser tests terminated by signal ${result.signal}.\n`);
    process.exitCode = 1;
  } else {
    process.exitCode = result.code ?? 1;
  }
}

main().catch(error => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
