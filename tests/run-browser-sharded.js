'use strict';

const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { DEFAULT_CHILD_TIMEOUT_MS, parsePositiveTimeout, runChildProcess } = require('./support/child-process');
const { DEFAULT_BROWSER_SHARD_COUNT } = require('./support/browser-order');

const root = path.resolve(__dirname, '..');
const browserTestFile = path.join('tests', 'integration', 'browser.test.js');
const shardCount = DEFAULT_BROWSER_SHARD_COUNT;
const defaultConcurrency = 1;

function parseConcurrency(value) {
  if (value === undefined || value === '') return defaultConcurrency;
  if (!/^\d+$/.test(String(value).trim())) {
    throw new Error('PAINT_TEST_SHARD_CONCURRENCY must be a positive integer.');
  }
  const concurrency = Number(value);
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > shardCount) {
    throw new Error(`PAINT_TEST_SHARD_CONCURRENCY must be between 1 and ${shardCount}.`);
  }
  return concurrency;
}

function runBrowserShard(label, environment, timeoutMs = DEFAULT_CHILD_TIMEOUT_MS) {
  process.stdout.write(`[${label}] started (timeout ${timeoutMs} ms)\n`);
  return runChildProcess(process.execPath, ['--test', browserTestFile], {
    cwd: root,
    env: environment,
    timeoutMs,
    onStdout: chunk => process.stdout.write(chunk),
    onStderr: chunk => process.stderr.write(chunk),
  }).then(result => ({
    label,
    status: result.code ?? 1,
    signal: result.signal,
    error: result.error,
    timedOut: result.timedOut,
    timeoutMs,
    stdout: result.stdout,
    stderr: result.stderr,
    streamed: true,
  }));
}

function printResult(result) {
  process.stdout.write(`\n=== ${result.label} ===\n`);
  if (!result.streamed && result.stdout) process.stdout.write(result.stdout);
  if (!result.streamed && result.stderr) process.stderr.write(result.stderr);
  if (result.error) process.stderr.write(`${result.label} could not start: ${result.error.message}\n`);
  if (result.timedOut) process.stderr.write(`${result.label} exceeded ${result.timeoutMs} ms and its process tree was terminated.\n`);
  if (result.signal) process.stderr.write(`${result.label} terminated by signal ${result.signal}.\n`);
  if (result.status === 0 && !result.error && !result.signal && !result.timedOut) {
    process.stdout.write(`[${result.label}] passed\n`);
  } else {
    process.stderr.write(`[${result.label}] failed (exit code ${result.status}).\n`);
  }
}

async function main() {
  const environment = { ...process.env };
  const timeoutMs = parsePositiveTimeout(environment.PAINT_TEST_SHARD_TIMEOUT_MS);

  if (process.env.PAINT_TEST_SHARD) {
    const result = await runBrowserShard(`browser shard ${process.env.PAINT_TEST_SHARD}`, environment, timeoutMs);
    printResult(result);
    if (result.status !== 0 || result.error || result.signal || result.timedOut) process.exitCode = 1;
    return;
  }

  const concurrency = parseConcurrency(process.env.PAINT_TEST_SHARD_CONCURRENCY);
  const orderMode = String(environment.PAINT_TEST_ORDER || 'alphabetical').trim().toLowerCase();
  if (orderMode === 'shuffle' && !environment.PAINT_TEST_SEED) {
    environment.PAINT_TEST_SEED = randomBytes(8).toString('hex');
  }

  process.stdout.write(
    `Running ${shardCount} Chromium test shards with concurrency ${concurrency}` +
    `${orderMode === 'shuffle' ? ` (seed ${environment.PAINT_TEST_SEED})` : ''}; shard timeout ${timeoutMs} ms.\n`,
  );

  const results = new Array(shardCount);
  let nextShard = 1;
  async function worker() {
    while (true) {
      const index = nextShard++;
      if (index > shardCount) return;
      const result = await runBrowserShard(`browser shard ${index}/${shardCount}`, {
        ...environment,
        PAINT_TEST_SHARD: `${index}/${shardCount}`,
      }, timeoutMs);
      results[index - 1] = result;
      printResult(result);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const failed = results.filter(result => result.status !== 0 || result.error || result.signal || result.timedOut);
  process.stdout.write(`\nBrowser test summary: ${shardCount - failed.length}/${shardCount} shards passed.\n`);
  if (failed.length) process.exitCode = 1;
}

if (require.main === module) {
  main().catch(error => {
    process.stderr.write(`${error.stack || error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { main, parseConcurrency, runBrowserShard, printResult };
