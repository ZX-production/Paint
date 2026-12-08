'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const {
  DEFAULT_CHILD_TIMEOUT_MS,
  parsePositiveTimeout,
  runChildProcess,
} = require('../support/child-process');

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH' || error.code === 'EINVAL') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

async function waitForProcessExit(pid, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return true;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return !isProcessAlive(pid);
}
test('child process timeout defaults to a bounded shard duration and validates overrides', () => {
  assert.equal(parsePositiveTimeout(undefined), DEFAULT_CHILD_TIMEOUT_MS);
  assert.equal(parsePositiveTimeout('300000'), 300000);
  assert.equal(parsePositiveTimeout(undefined, 720000, 'PAINT_TEST_COVERAGE_CHILD_TIMEOUT_MS'), 720000);
  assert.equal(parsePositiveTimeout('600000', 720000, 'PAINT_TEST_ISOLATED_TIMEOUT_MS'), 600000);
  for (const value of ['0', '-1', 'abc', '999', '3600001']) {
    assert.throws(() => parsePositiveTimeout(value), /PAINT_TEST_SHARD_TIMEOUT_MS/);
  }
  assert.throws(
    () => parsePositiveTimeout('bad', 720000, 'PAINT_TEST_COVERAGE_CHILD_TIMEOUT_MS'),
    /PAINT_TEST_COVERAGE_CHILD_TIMEOUT_MS/,
  );
});

test('child process runner captures output and does not mark a normal exit as timed out', async () => {
  const result = await runChildProcess(process.execPath, ['-e', 'process.stdout.write("ready"); process.stderr.write("diagnostic");'], {
    cwd: path.resolve(__dirname, '../..'),
    timeoutMs: 2000,
  });
  assert.equal(result.code, 0);
  assert.equal(result.signal, null);
  assert.equal(result.timedOut, false);
  assert.equal(result.stdout, 'ready');
  assert.equal(result.stderr, 'diagnostic');
});

test('child process runner streams output while retaining captured diagnostics', async () => {
  const streamed = { stdout: '', stderr: '' };
  const result = await runChildProcess(process.execPath, ['-e', 'process.stdout.write("first"); process.stderr.write("second");'], {
    cwd: path.resolve(__dirname, '../..'),
    timeoutMs: 2000,
    onStdout: chunk => { streamed.stdout += chunk.toString('utf8'); },
    onStderr: chunk => { streamed.stderr += chunk.toString('utf8'); },
  });
  assert.deepEqual(streamed, { stdout: 'first', stderr: 'second' });
  assert.equal(result.stdout, 'first');
  assert.equal(result.stderr, 'second');
  assert.equal(result.code, 0);
});

test('child process runner terminates a stalled process tree at its watchdog deadline', async t => {
  if (process.platform === 'win32') {
    t.skip('Process-group termination is validated on POSIX; Windows uses taskkill /T.');
    return;
  }
  const grandchildScript = 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)';
  const parentScript = [
    'const { spawn } = require("node:child_process");',
    `const child = spawn(process.execPath, ['-e', ${JSON.stringify(grandchildScript)}], { stdio: 'inherit', detached: process.platform !== 'win32' });`,
    'process.stdout.write(String(child.pid));',
    'setInterval(() => {}, 1000);',
  ].join('');
  const started = Date.now();
  const result = await runChildProcess(process.execPath, ['-e', parentScript], {
    cwd: path.resolve(__dirname, '../..'),
    timeoutMs: 60,
  });
  const elapsed = Date.now() - started;
  assert.equal(result.timedOut, true);
  assert.notEqual(result.code, 0);
  assert.ok(elapsed < 5000, `Timed process tree was not terminated promptly (${elapsed} ms)`);
  assert.match(result.stderr, /exceeded its 60 ms timeout/);
  const grandchildPid = Number(result.stdout);
  assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0);
  let stat = null;
  try {
    stat = fs.readFileSync(`/proc/${grandchildPid}/stat`, 'utf8');
  } catch (error) {
    // The process may exit completely between the watchdog check and this read.
    if (error.code !== 'ENOENT') throw error;
  }
  if (stat) {
    const state = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0];
    assert.ok(state === 'Z' || state === 'X', `The watchdog left a live Chromium descendant process ${grandchildPid}.`);
  }
});

test('watchdog terminates a detached descendant after its parent exits and the descendant is reparented', async t => {
  if (process.platform === 'win32') {
    t.skip('Detached process tracking is validated on POSIX.');
    return;
  }
  const grandchildScript = 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)';
  const parentScript = [
    'const { spawn } = require("node:child_process");',
    `const child = spawn(process.execPath, ['-e', ${JSON.stringify(grandchildScript)}], { stdio: 'inherit', detached: true });`,
    'process.stdout.write(String(child.pid));',
    'setTimeout(() => process.exit(0), 500);',
  ].join('');
  const started = Date.now();
  const result = await runChildProcess(process.execPath, ['-e', parentScript], {
    cwd: path.resolve(__dirname, '../..'),
    timeoutMs: 1000,
  });
  const elapsed = Date.now() - started;
  assert.equal(result.timedOut, true);
  assert.notEqual(result.code, 0);
  assert.ok(elapsed < 5000, `The watchdog did not close an orphaned descendant promptly (${elapsed} ms)`);
  const grandchildPid = Number(result.stdout);
  assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0);
  let stat = null;
  try {
    stat = fs.readFileSync(`/proc/${grandchildPid}/stat`, 'utf8');
  } catch (error) {
    // The process may exit between the existence check and this read. ENOENT
    // and ESRCH both mean it is already gone, which is a successful cleanup.
    if (!['ENOENT', 'ESRCH'].includes(error.code)) throw error;
  }
  if (stat !== null) {
    const state = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0];
    assert.ok(state === 'Z' || state === 'X', `The watchdog left a live orphaned descendant ${grandchildPid}.`);
  }
});

test('child process runner cleans up detached descendants when the parent exits normally', async t => {
  if (process.platform === 'win32') {
    t.skip('Detached process tracking is validated on POSIX.');
    return;
  }
  const grandchildScript = 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)';
  const parentScript = [
    'const { spawn } = require("node:child_process");',
    `const child = spawn(process.execPath, ['-e', ${JSON.stringify(grandchildScript)}], { stdio: 'ignore', detached: true });`,
    'process.stdout.write(String(child.pid));',
    'setTimeout(() => process.exit(0), 400);',
  ].join('');
  const started = Date.now();
  const result = await runChildProcess(process.execPath, ['-e', parentScript], {
    cwd: path.resolve(__dirname, '../..'),
    timeoutMs: 3000,
  });
  const elapsed = Date.now() - started;
  assert.equal(result.timedOut, false);
  assert.equal(result.code, 1);
  assert.match(result.error?.message || '', /descendant process/);
  assert.ok(elapsed < 2500, `Orphan cleanup took too long (${elapsed} ms)`);
  const grandchildPid = Number(result.stdout);
  assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0);
  if (fs.existsSync(`/proc/${grandchildPid}/stat`)) {
    const stat = fs.readFileSync(`/proc/${grandchildPid}/stat`, 'utf8');
    const state = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0];
    assert.ok(state === 'Z' || state === 'X', `The runner left a detached descendant ${grandchildPid}.`);
  }
});

if (process.platform === 'win32') {
  test('Windows watchdog terminates a child and its descendants with taskkill /T', {
    timeout: 15000,
  }, async t => {
    const descendantScript = 'setInterval(() => {}, 1000);';
    const parentScript = [
      'const { spawn } = require("node:child_process");',
      `const descendant = spawn(process.execPath, ['-e', ${JSON.stringify(descendantScript)}], { stdio: 'ignore', windowsHide: true });`,
      'process.stdout.write(String(process.pid) + "," + String(descendant.pid));',
      'setInterval(() => {}, 1000);',
    ].join('');
    let trackedPids = [];
    t.after(() => {
      for (const pid of trackedPids) {
        try {
          spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
            stdio: 'ignore',
            timeout: 3000,
            windowsHide: true,
          });
        } catch (_) {}
      }
    });

    const started = Date.now();
    const result = await runChildProcess(process.execPath, ['-e', parentScript], {
      cwd: path.resolve(__dirname, '../..'),
      timeoutMs: 750,
    });
    const elapsed = Date.now() - started;
    trackedPids = result.stdout.trim().split(',').map(Number);

    assert.equal(result.timedOut, true);
    assert.notEqual(result.code, 0);
    assert.equal(trackedPids.length, 2);
    assert.ok(trackedPids.every(pid => Number.isSafeInteger(pid) && pid > 0));
    assert.ok(elapsed < 8000, `Windows taskkill did not stop the process tree promptly (${elapsed} ms)`);
    for (const pid of trackedPids) {
      assert.equal(await waitForProcessExit(pid), true, `Windows taskkill left process ${pid} running.`);
    }
  });
}
