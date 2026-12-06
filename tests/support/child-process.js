'use strict';

const fs = require('node:fs');
const { spawn, spawnSync } = require('node:child_process');

const DEFAULT_CHILD_TIMEOUT_MS = 720000;
const FORCE_KILL_DELAY_MS = 2000;
const FINAL_EXIT_DELAY_MS = 2000;
const ORPHAN_FORCE_KILL_DELAY_MS = 250;
const ORPHAN_FINAL_EXIT_DELAY_MS = 500;

function parsePositiveTimeout(value, fallback = DEFAULT_CHILD_TIMEOUT_MS, environmentVariable = 'PAINT_TEST_SHARD_TIMEOUT_MS') {
  const label = typeof environmentVariable === 'string' && environmentVariable.trim()
    ? environmentVariable.trim()
    : 'PAINT_TEST_SHARD_TIMEOUT_MS';
  if (value === undefined || value === '') return fallback;
  if (!/^\d+$/.test(String(value).trim())) throw new Error(`${label} must be a positive integer.`);
  const timeout = Number(value);
  if (!Number.isSafeInteger(timeout) || timeout < 1000 || timeout > 3600000) {
    throw new Error(`${label} must be between 1000 and 3600000.`);
  }
  return timeout;
}

function readProcessSnapshot() {
  if (process.platform === 'win32') return [];
  try {
    const records = [];
    for (const entry of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(entry)) continue;
      try {
        const stat = fs.readFileSync(`/proc/${entry}/stat`, 'utf8');
        const end = stat.lastIndexOf(')');
        if (end < 0) continue;
        const fields = stat.slice(end + 1).trim().split(/\s+/);
        const pid = Number(entry);
        const ppid = Number(fields[1]);
        const pgid = Number(fields[2]);
        if (Number.isSafeInteger(pid) && Number.isSafeInteger(ppid) && Number.isSafeInteger(pgid)) {
          records.push({ pid, ppid, pgid, state: fields[0] || null, startTime: fields[19] || null });
        }
      } catch (_) {}
    }
    if (records.length) return records;
  } catch (_) {}

  const result = spawnSync('ps', ['-axo', 'pid=,ppid=,pgid=,state='], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 1500,
    windowsHide: true,
  });
  if (result.error || result.status !== 0 || !result.stdout) return [];
  return result.stdout.split(/\r?\n/).flatMap(line => {
    const parts = line.trim().split(/\s+/);
    if (parts.length !== 4) return [];
    const values = parts.slice(0, 3).map(Number);
    if (values.some(value => !Number.isSafeInteger(value))) return [];
    return [{ pid: values[0], ppid: values[1], pgid: values[2], state: parts[3], startTime: null }];
  });
}

function collectProcessTree(rootPid) {
  const snapshot = readProcessSnapshot();
  const childrenByParent = new Map();
  for (const entry of snapshot) {
    if (!childrenByParent.has(entry.ppid)) childrenByParent.set(entry.ppid, []);
    childrenByParent.get(entry.ppid).push(entry);
  }

  const descendants = [];
  const visited = new Set([rootPid]);
  const visit = parentPid => {
    for (const child of childrenByParent.get(parentPid) || []) {
      if (visited.has(child.pid)) continue;
      visited.add(child.pid);
      descendants.push(child);
      visit(child.pid);
    }
  };
  visit(rootPid);

  const groups = new Set(descendants.map(entry => entry.pgid).filter(group => Number.isSafeInteger(group) && group > 1));
  return { descendants, groups };
}


function mergeProcessTrees(...trees) {
  const descendants = new Map();
  const groups = new Set();
  for (const tree of trees) {
    if (!tree) continue;
    for (const entry of tree.descendants || []) descendants.set(entry.pid, entry);
    for (const group of tree.groups || []) groups.add(group);
  }
  return { descendants: [...descendants.values()], groups };
}

function liveKnownProcessTree(tree) {
  const snapshot = new Map(readProcessSnapshot().map(entry => [entry.pid, entry]));
  const descendants = [];
  const groups = new Set();
  for (const known of tree?.descendants || []) {
    const current = snapshot.get(known.pid);
    if (!current || current.state === 'Z' || current.state === 'X') continue;
    if (known.startTime && current.startTime && known.startTime !== current.startTime) continue;
    if (known.pgid && current.pgid !== known.pgid) continue;
    descendants.push(current);
    if (current.pgid > 1) groups.add(current.pgid);
  }
  return { descendants, groups };
}

function signalProcessTree(child, signal, knownTree = null) {
  if (!child || !child.pid) return false;
  const tree = liveKnownProcessTree(knownTree || collectProcessTree(child.pid));
  if (process.platform === 'win32') {
    const targets = [...(child.exitCode === null && child.signalCode === null ? [child.pid] : []), ...tree.descendants.map(entry => entry.pid)].reverse();
    for (const pid of targets) {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.once('error', error => {
        process.stderr.write(`Unable to launch taskkill for process ${pid}: ${error.message}\n`);
        if (child.exitCode === null && child.signalCode === null) {
          try { child.kill(signal); } catch (_) {}
        }
      });
      killer.unref();
    }
    return true;
  }

  let signalled = false;
  const rootActive = child.exitCode === null && child.signalCode === null;
  const groups = new Set(tree.groups);
  if (rootActive || tree.groups.has(child.pid)) groups.add(child.pid);
  for (const group of groups) {
    try {
      process.kill(-group, signal);
      signalled = true;
    } catch (_) {}
  }
  for (const entry of tree.descendants.slice().reverse()) {
    try {
      process.kill(entry.pid, signal);
      signalled = true;
    } catch (_) {}
  }
  if (rootActive || tree.groups.has(child.pid)) {
    try {
      process.kill(-child.pid, signal);
      signalled = true;
    } catch (_) {}
  }
  if (rootActive) {
    try {
      signalled = child.kill(signal) || signalled;
    } catch (_) {}
  }
  return signalled;
}

function runChildProcess(command, args, options = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CHILD_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new RangeError('Child process timeout must be a positive integer.');
  for (const key of ['onStdout', 'onStderr']) {
    if (options[key] !== undefined && typeof options[key] !== 'function') {
      throw new TypeError(`${key} must be a function when provided.`);
    }
  }
  let child;
  try {
    child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: options.stdio || ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
  } catch (error) {
    return Promise.resolve({ code: 1, signal: null, timedOut: false, error, stdout: '', stderr: '' });
  }

  return new Promise(resolve => {
    const stdout = [];
    const stderr = [];
    let timedOut = false;
    let settled = false;
    let forceKillTimer = null;
    let finalExitTimer = null;
    let orphanCleanupTimer = null;
    let orphanFinalTimer = null;
    let closeResult = null;
    let timedOutTree = null;
    let knownTree = { descendants: [], groups: new Set() };
    const captureProcessTree = () => {
      knownTree = mergeProcessTrees(knownTree, collectProcessTree(child.pid));
    };
    captureProcessTree();
    const processTreeMonitor = setInterval(captureProcessTree, 100);
    const finish = (code, signal, error = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearInterval(processTreeMonitor);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      if (finalExitTimer) clearTimeout(finalExitTimer);
      if (orphanCleanupTimer) clearTimeout(orphanCleanupTimer);
      if (orphanFinalTimer) clearTimeout(orphanFinalTimer);
      if (timedOut) {
        child.stdout?.destroy();
        child.stderr?.destroy();
      }
      resolve({
        code: timedOut && code === 0 ? 1 : (code ?? (timedOut ? 1 : 0)),
        signal,
        timedOut,
        error,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      });
    };
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      captureProcessTree();
      timedOutTree = mergeProcessTrees(knownTree, collectProcessTree(child.pid));
      stderr.push(Buffer.from(`Child process exceeded its ${timeoutMs} ms timeout.\n`));
      signalProcessTree(child, 'SIGTERM', timedOutTree);
      forceKillTimer = setTimeout(() => {
        const currentTree = collectProcessTree(child.pid);
        const combinedTree = mergeProcessTrees(timedOutTree, knownTree, currentTree);
        signalProcessTree(child, 'SIGKILL', combinedTree);
        forceKillTimer = null;
        if (closeResult) {
          finish(closeResult.code, closeResult.signal);
        } else {
          finalExitTimer = setTimeout(() => finish(1, 'SIGKILL'), FINAL_EXIT_DELAY_MS);
        }
      }, FORCE_KILL_DELAY_MS);
    }, timeoutMs);

    child.stdout?.on('data', chunk => {
      const output = Buffer.from(chunk);
      stdout.push(output);
      options.onStdout?.(output);
    });
    child.stderr?.on('data', chunk => {
      const output = Buffer.from(chunk);
      stderr.push(output);
      options.onStderr?.(output);
    });
    child.once('error', error => finish(1, null, error));
    child.once('close', (code, signal) => {
      if (timedOut && forceKillTimer) {
        closeResult = { code, signal };
        return;
      }
      const remainingTree = liveKnownProcessTree(knownTree);
      if (remainingTree.descendants.length) {
        const orphanedTree = mergeProcessTrees(remainingTree, collectProcessTree(child.pid));
        signalProcessTree(child, 'SIGTERM', orphanedTree);
        orphanCleanupTimer = setTimeout(() => {
          signalProcessTree(child, 'SIGKILL', mergeProcessTrees(orphanedTree, collectProcessTree(child.pid)));
          orphanCleanupTimer = null;
          orphanFinalTimer = setTimeout(() => {
            orphanFinalTimer = null;
            finish(1, signal, new Error(`Child process exited while ${remainingTree.descendants.length} descendant process(es) were still running.`));
          }, ORPHAN_FINAL_EXIT_DELAY_MS);
        }, ORPHAN_FORCE_KILL_DELAY_MS);
        return;
      }
      finish(code, signal);
    });
  });
}

module.exports = {
  DEFAULT_CHILD_TIMEOUT_MS,
  collectProcessTree,
  liveKnownProcessTree,
  mergeProcessTrees,
  parsePositiveTimeout,
  signalProcessTree,
  runChildProcess,
};
