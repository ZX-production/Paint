'use strict';

const { randomBytes, createHash } = require('node:crypto');

const ORDER_MODES = new Set(['alphabetical', 'reverse', 'shuffle']);
const ISOLATION_MODES = new Set(['declared', 'each']);
const SAFE_SEED_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const DEFAULT_BROWSER_SHARD_COUNT = 6;

function seedToUint32(seed) {
  return createHash('sha256').update(seed, 'utf8').digest().readUInt32LE(0);
}

function createSeededRandom(seed) {
  let state = seedToUint32(seed);

  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleCases(cases, seed) {
  if (!Array.isArray(cases)) throw new TypeError('Browser test cases must be an array.');
  if (typeof seed !== 'string' || !SAFE_SEED_PATTERN.test(seed)) {
    throw new TypeError('Browser test seed must contain 1–128 letters, digits, dots, underscores or hyphens.');
  }

  const shuffled = cases.slice();
  const random = createSeededRandom(seed);

  for (let index = shuffled.length - 1; index > 0; index--) {
    const swapIndex = Math.floor(random() * (index + 1));
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
  }

  return shuffled;
}

function parseBrowserTestShard(value) {
  if (value === undefined) return null;
  const match = /^(\d{1,3})\/(\d{1,3})$/.exec(String(value).trim());
  if (!match) throw new Error('PAINT_TEST_SHARD must use the format <index>/<count>, for example 1/4.');
  const index = Number(match[1]);
  const count = Number(match[2]);
  if (count < 2 || index < 1 || index > count) {
    throw new Error('PAINT_TEST_SHARD index must be between 1 and count, and count must be between 2 and 999.');
  }
  return { index, count };
}

function buildBrowserExecutionPlan(cases, env = process.env) {
  if (!Array.isArray(cases)) throw new TypeError('Browser test cases must be an array.');
  if (!env || typeof env !== 'object') throw new TypeError('Browser test environment must be an object.');
  const caseNames = new Set();
  for (const testCase of cases) {
    if (!testCase || typeof testCase.name !== 'string' || testCase.name.length === 0) {
      throw new TypeError('Every browser test case must have a non-empty name.');
    }
    if (caseNames.has(testCase.name)) {
      throw new Error(`Browser test case names must be unique: ${testCase.name}`);
    }
    caseNames.add(testCase.name);
  }

  const requestedIsolation = env.PAINT_TEST_ISOLATION ?? 'declared';
  const isolation = String(requestedIsolation).trim().toLowerCase();
  if (!ISOLATION_MODES.has(isolation)) {
    throw new Error(`Unsupported PAINT_TEST_ISOLATION "${requestedIsolation}". Use declared or each.`);
  }

  const requestedMode = env.PAINT_TEST_ORDER ?? 'alphabetical';
  const mode = String(requestedMode).trim().toLowerCase();
  if (!ORDER_MODES.has(mode)) {
    throw new Error(`Unsupported PAINT_TEST_ORDER "${requestedMode}". Use alphabetical, reverse or shuffle.`);
  }
  if (mode !== 'shuffle' && env.PAINT_TEST_SEED !== undefined) {
    throw new Error('PAINT_TEST_SEED is only valid when PAINT_TEST_ORDER=shuffle.');
  }

  const shard = parseBrowserTestShard(env.PAINT_TEST_SHARD);
  // Use UTF-16 code-unit ordering so the baseline is identical across OS locales.
  const ordered = cases.slice().sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
  if (mode === 'reverse') ordered.reverse();
  const seed = mode === 'shuffle'
    ? (env.PAINT_TEST_SEED === undefined ? randomBytes(8).toString('hex') : String(env.PAINT_TEST_SEED))
    : null;
  const orderedCases = mode === 'shuffle' ? shuffleCases(ordered, seed) : ordered;
  if (shard && shard.count > orderedCases.length) {
    throw new Error(`PAINT_TEST_SHARD count (${shard.count}) cannot exceed the number of scenarios (${orderedCases.length}).`);
  }
  const selectedCases = shard
    ? orderedCases.filter((_, index) => index % shard.count === shard.index - 1)
    : orderedCases;

  return {
    cases: selectedCases,
    mode,
    seed,
    isolation,
    shard,
    totalCases: orderedCases.length,
  };
}

function shouldResetBrowserCase(testCase, isolation = 'declared') {
  if (!ISOLATION_MODES.has(isolation)) {
    throw new Error(`Unsupported browser test isolation mode \"${isolation}\".`);
  }
  return isolation === 'each' || testCase?.freshPage === true;
}

function formatBrowserOrderDiagnostics(plan, command = 'npm run test:browser') {
  const count = plan.cases.length;
  const isolation = plan.isolation || 'declared';
  const resetDescription = isolation === 'each'
    ? 'a new application page before every scenario'
    : 'a new application page only for scenarios marked freshPage';
  const shardSuffix = plan.shard ? `; shard=${plan.shard.index}/${plan.shard.count}; total=${plan.totalCases}` : '';
  const lines = [
    `Browser scenario order: ${plan.mode} (${count} scenarios${plan.mode === 'shuffle' ? `; seed=${plan.seed}` : ''}${shardSuffix}).`,
    `Browser scenario isolation: ${isolation} (${resetDescription}).`,
  ];
  const environment = [];
  if (plan.mode === 'shuffle') environment.push(`$env:PAINT_TEST_ORDER='shuffle'; $env:PAINT_TEST_SEED='${plan.seed}';`);
  if (isolation === 'each') environment.push(`$env:PAINT_TEST_ISOLATION='each';`);
  if (plan.shard) environment.push(`$env:PAINT_TEST_SHARD='${plan.shard.index}/${plan.shard.count}';`);
  if (plan.mode === 'shuffle' || isolation === 'each' || plan.shard) {
    const prefix = environment.join(' ');
    lines.push(`Replay in PowerShell: ${prefix} ${command}`);
    const cmdEnvironment = [];
    if (plan.mode === 'shuffle') cmdEnvironment.push('set "PAINT_TEST_ORDER=shuffle"', `set "PAINT_TEST_SEED=${plan.seed}"`);
    if (isolation === 'each') cmdEnvironment.push('set "PAINT_TEST_ISOLATION=each"');
    if (plan.shard) cmdEnvironment.push(`set "PAINT_TEST_SHARD=${plan.shard.index}/${plan.shard.count}"`);
    lines.push(`Replay in cmd.exe: ${cmdEnvironment.join(' && ')} && ${command}`);
  }
  return lines;
}

module.exports = {
  DEFAULT_BROWSER_SHARD_COUNT,
  buildBrowserExecutionPlan,
  formatBrowserOrderDiagnostics,
  parseBrowserTestShard,
  shuffleCases,
  shouldResetBrowserCase,
};
