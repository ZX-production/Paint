'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildBrowserExecutionPlan,
  formatBrowserOrderDiagnostics,
  shuffleCases,
} = require('../support/browser-order');

const cases = Array.from({ length: 24 }, (_, index) => ({
  name: `scenario-${String(index + 1).padStart(2, '0')}`,
  index,
}));

function sortedNames(items) {
  return items.map(item => item.name).sort();
}

test('browser execution plan keeps alphabetical order by default without mutating source cases', () => {
  const unsorted = [cases[3], cases[0], cases[2], cases[1]];
  const original = unsorted.slice();
  const plan = buildBrowserExecutionPlan(unsorted, {});

  assert.equal(plan.mode, 'alphabetical');
  assert.equal(plan.seed, null);
  assert.deepEqual(plan.cases.map(item => item.name), [
    'scenario-01', 'scenario-02', 'scenario-03', 'scenario-04',
  ]);
  assert.deepEqual(unsorted, original);
});

test('alphabetical ordering is locale-independent and duplicate scenario names are rejected', () => {
  const plan = buildBrowserExecutionPlan([
    { name: 'beta' },
    { name: 'Alpha' },
    { name: 'alpha' },
    { name: 'zeta' },
  ], {});
  assert.deepEqual(plan.cases.map(item => item.name), ['Alpha', 'alpha', 'beta', 'zeta']);
  assert.throws(
    () => buildBrowserExecutionPlan([{ name: 'same' }, { name: 'same' }], {}),
    /names must be unique/,
  );
});

test('browser execution plan preserves the existing reverse-order mode', () => {
  const plan = buildBrowserExecutionPlan(cases.slice(0, 4).reverse(), { PAINT_TEST_ORDER: 'reverse' });
  assert.deepEqual(plan.cases.map(item => item.name), [
    'scenario-04', 'scenario-03', 'scenario-02', 'scenario-01',
  ]);
});

test('shuffle is deterministic for a supplied seed', () => {
  const first = buildBrowserExecutionPlan(cases, {
    PAINT_TEST_ORDER: 'shuffle',
    PAINT_TEST_SEED: 'regression-seed-2026',
  });
  const second = buildBrowserExecutionPlan(cases, {
    PAINT_TEST_ORDER: 'shuffle',
    PAINT_TEST_SEED: 'regression-seed-2026',
  });

  assert.equal(first.seed, 'regression-seed-2026');
  assert.deepEqual(first.cases, second.cases);
});

test('shuffle preserves every scenario exactly once and does not mutate the source', () => {
  const original = cases.slice();
  const shuffled = shuffleCases(cases, 'permutation-check');

  assert.equal(shuffled.length, cases.length);
  assert.deepEqual(sortedNames(shuffled), sortedNames(cases));
  assert.deepEqual(cases, original);
  assert.notDeepEqual(shuffled.map(item => item.name), cases.map(item => item.name));
});

test('different seeds produce different orders for the same scenario set', () => {
  const first = shuffleCases(cases, 'seed-alpha').map(item => item.name);
  const second = shuffleCases(cases, 'seed-beta').map(item => item.name);
  assert.notDeepEqual(first, second);
});

test('shuffle creates and exposes a replayable seed when none is supplied', () => {
  const plan = buildBrowserExecutionPlan(cases, { PAINT_TEST_ORDER: 'shuffle' });
  assert.match(plan.seed, /^[A-Fa-f0-9]{16}$/);
  const diagnostics = formatBrowserOrderDiagnostics(plan);
  assert.ok(diagnostics.some(line => line.includes(`seed=${plan.seed}`)));
  assert.ok(diagnostics.some(line => line.includes(`PAINT_TEST_SEED='${plan.seed}'`)));
  assert.ok(diagnostics.some(line => line.includes(`PAINT_TEST_SEED=${plan.seed}`)));
});

test('invalid order modes and unsafe seeds fail with actionable messages', () => {
  assert.throws(
    () => buildBrowserExecutionPlan(cases, { PAINT_TEST_ORDER: 'random-ish' }),
    /Unsupported PAINT_TEST_ORDER/,
  );
  assert.throws(
    () => buildBrowserExecutionPlan(cases, { PAINT_TEST_ORDER: 'shuffle', PAINT_TEST_SEED: '' }),
    /Browser test seed/,
  );
  assert.throws(
    () => buildBrowserExecutionPlan(cases, { PAINT_TEST_ORDER: 'shuffle', PAINT_TEST_SEED: 'unsafe seed' }),
    /Browser test seed/,
  );
  assert.throws(
    () => buildBrowserExecutionPlan(cases, { PAINT_TEST_SEED: 'seed-without-shuffle' }),
    /only valid when PAINT_TEST_ORDER=shuffle/,
  );
  assert.throws(
    () => buildBrowserExecutionPlan(cases, { PAINT_TEST_ORDER: 'reverse', PAINT_TEST_SEED: 'unused-seed' }),
    /only valid when PAINT_TEST_ORDER=shuffle/,
  );
});

test('execution planning rejects malformed test cases', () => {
  assert.throws(() => buildBrowserExecutionPlan(null, {}), /must be an array/);
  assert.throws(() => buildBrowserExecutionPlan([{}], {}), /non-empty name/);
});

test('declared isolation resets only scenarios explicitly marked freshPage', () => {
  const { shouldResetBrowserCase } = require('../support/browser-order');
  assert.equal(shouldResetBrowserCase({ name: 'shared' }, 'declared'), false);
  assert.equal(shouldResetBrowserCase({ name: 'fresh', freshPage: true }, 'declared'), true);
  assert.equal(shouldResetBrowserCase({ name: 'explicit-false', freshPage: false }, 'declared'), false);
});

test('each isolation resets every scenario regardless of its metadata', () => {
  const { shouldResetBrowserCase } = require('../support/browser-order');
  assert.equal(shouldResetBrowserCase({ name: 'shared' }, 'each'), true);
  assert.equal(shouldResetBrowserCase({ name: 'already-fresh', freshPage: true }, 'each'), true);
});

test('execution plan exposes and validates isolation mode', () => {
  const defaultPlan = buildBrowserExecutionPlan(cases, {});
  const isolatedPlan = buildBrowserExecutionPlan(cases, { PAINT_TEST_ISOLATION: 'each' });
  assert.equal(defaultPlan.isolation, 'declared');
  assert.equal(isolatedPlan.isolation, 'each');
  assert.throws(
    () => buildBrowserExecutionPlan(cases, { PAINT_TEST_ISOLATION: 'sometimes' }),
    /Unsupported PAINT_TEST_ISOLATION/,
  );
});

test('isolation diagnostics include portable replay commands', () => {
  const plan = buildBrowserExecutionPlan(cases, {
    PAINT_TEST_ORDER: 'shuffle',
    PAINT_TEST_SEED: 'isolation-seed',
    PAINT_TEST_ISOLATION: 'each',
  });
  const diagnostics = formatBrowserOrderDiagnostics(plan);
  assert.ok(diagnostics.some(line => line.includes('isolation: each')));
  assert.ok(diagnostics.some(line => line.includes("PAINT_TEST_ISOLATION='each'")));
  assert.ok(diagnostics.some(line => line.includes('set "PAINT_TEST_ISOLATION=each"')));
});

test('browser test shards partition the ordered scenarios without omissions or duplicates', () => {
  const shards = Array.from({ length: 4 }, (_, index) => buildBrowserExecutionPlan(cases, {
    PAINT_TEST_ORDER: 'shuffle',
    PAINT_TEST_SEED: 'stable-shards',
    PAINT_TEST_SHARD: `${index + 1}/4`,
  }));
  const selected = shards.flatMap(plan => plan.cases.map(item => item.name));
  assert.equal(selected.length, cases.length);
  assert.deepEqual(selected.slice().sort(), sortedNames(cases));
  assert.equal(new Set(selected).size, cases.length);
  for (const plan of shards) {
    assert.equal(plan.totalCases, cases.length);
    assert.equal(plan.shard.count, 4);
  }
});

test('browser test shard parser rejects invalid ranges', () => {
  const { parseBrowserTestShard } = require('../support/browser-order');
  assert.equal(parseBrowserTestShard(undefined), null);
  assert.deepEqual(parseBrowserTestShard('2/5'), { index: 2, count: 5 });
  for (const value of ['0/4', '4/3', '1/1', '1/0', 'abc', '1 / 4', '1000/1000']) {
    assert.throws(() => parseBrowserTestShard(value), /PAINT_TEST_SHARD/);
  }
  assert.throws(
    () => buildBrowserExecutionPlan(cases.slice(0, 3), { PAINT_TEST_SHARD: '1/4' }),
    /cannot exceed the number of scenarios/);
});

test('shard diagnostics provide exact replay commands for both Windows shells', () => {
  const plan = buildBrowserExecutionPlan(cases, {
    PAINT_TEST_ORDER: 'shuffle',
    PAINT_TEST_SEED: 'shard-seed',
    PAINT_TEST_ISOLATION: 'each',
    PAINT_TEST_SHARD: '2/4',
  });
  const diagnostics = formatBrowserOrderDiagnostics(plan);
  assert.ok(diagnostics.some(line => line.includes('shard=2/4')));
  assert.ok(diagnostics.some(line => line.includes("PAINT_TEST_SHARD='2/4'")));
  assert.ok(diagnostics.some(line => line.includes('set "PAINT_TEST_SHARD=2/4"')));
});
