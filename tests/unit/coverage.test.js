'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  getCoveragePaths,
  clearCoverageCapture,
  saveCoverageCapture,
  buildCoverageSummary,
  renderCoverageMarkdown,
  isOffsetCovered,
} = require('../support/coverage');

function makeTemporaryRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-coverage-test-'));
  fs.mkdirSync(path.join(root, 'js'), { recursive: true });
  return root;
}

test('statement coverage selects the innermost V8 block range', () => {
  const ranges = [
    { startOffset: 0, endOffset: 100, count: 1 },
    { startOffset: 20, endOffset: 70, count: 0 },
    { startOffset: 30, endOffset: 45, count: 2 },
  ];
  assert.equal(isOffsetCovered(10, ranges), true);
  assert.equal(isOffsetCovered(25, ranges), false);
  assert.equal(isOffsetCovered(35, ranges), true);
  assert.equal(isOffsetCovered(101, ranges), false);
});

test('coverage report maps V8 ranges to executable statements and includes unexecuted modules', async t => {
  const root = makeTemporaryRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = [
    'const flag = true;',
    'if (flag) {',
    '  run();',
    '} else {',
    '  miss();',
    '}',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(root, 'js', 'sample.js'), source);
  fs.writeFileSync(path.join(root, 'js', 'untouched.js'), 'const untouched = 1;\n');
  clearCoverageCapture('unit', root);
  saveCoverageCapture('unit', {
    sources: { 'paint-app/js/sample.js': source },
    scripts: [{
      url: 'paint-app/js/sample.js',
      functions: [{
        functionName: '',
        isBlockCoverage: true,
        ranges: [
          { startOffset: 0, endOffset: source.length, count: 1 },
          { startOffset: source.indexOf('run()'), endOffset: source.indexOf('run()') + 'run();'.length, count: 1 },
          { startOffset: source.indexOf('miss()'), endOffset: source.indexOf('miss()') + 'miss();'.length, count: 0 },
        ],
      }],
    }],
  }, root);

  const summary = await buildCoverageSummary(root);
  const sample = summary.modules.find(module => module.file === 'js/sample.js');
  const untouched = summary.modules.find(module => module.file === 'js/untouched.js');
  assert.deepEqual(sample.statements, { covered: 3, total: 4, percent: 75 });
  assert.deepEqual(sample.uncoveredLines, [5]);
  assert.deepEqual(untouched.statements, { covered: 0, total: 1, percent: 0 });
  assert.equal(summary.totals.totalStatements, 5);
  assert.equal(summary.totals.coveredStatements, 3);
  assert.equal(Object.hasOwn(summary.totals, 'capturedScripts'), false, 'A count of repeated script observations is not a meaningful module or coverage metric.');
  assert.equal(Object.hasOwn(sample, 'executableStatements'), false, 'The compact JSON summary must not duplicate every AST node; uncoveredLines and statement totals are sufficient.');
});

test('coverage capture names are validated consistently before clearing or saving files', t => {
  const root = makeTemporaryRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const validCapture = { scripts: [], sources: {} };

  for (const unsafeName of ['../outside', 'nested/child', '..\\outside', '', '.hidden', 'a'.repeat(65)]) {
    assert.throws(() => clearCoverageCapture(unsafeName, root), /Coverage capture name/, `clear must reject ${JSON.stringify(unsafeName)}`);
    assert.throws(() => saveCoverageCapture(unsafeName, validCapture, root), /Coverage capture name/, `save must reject ${JSON.stringify(unsafeName)}`);
  }

  assert.throws(() => saveCoverageCapture('bad', { scripts: [] }, root), /scripts and source text maps/);
  assert.equal(fs.existsSync(getCoveragePaths(root).captures), false, 'Rejected names and payloads must not create capture directories.');

  const filename = saveCoverageCapture('valid_capture-1', validCapture, root);
  assert.equal(path.basename(filename), 'valid_capture-1.json');
  assert.equal(JSON.parse(fs.readFileSync(filename, 'utf8')).name, 'valid_capture-1');
});

test('coverage Markdown explains the measured metric and lists per-module totals', async t => {
  const root = makeTemporaryRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = 'run();\n';
  fs.writeFileSync(path.join(root, 'js', 'one.js'), source);
  clearCoverageCapture('only', root);
  saveCoverageCapture('only', {
    sources: { 'paint-app/js/one.js': source },
    scripts: [{ url: 'paint-app/js/one.js', functions: [{ functionName: '', ranges: [{ startOffset: 0, endOffset: source.length, count: 1 }] }] }],
    excludedScenarios: [{ name: 'large stress case', reason: 'Profiler overhead.' }],
  }, root);
  const summary = await buildCoverageSummary(root);
  const markdown = renderCoverageMarkdown(summary);
  assert.match(markdown, /Покрытие операторов: 1\/1 \(100%\)/);
  assert.match(markdown, /js\/one\.js/);
  assert.match(markdown, /Исключения из профилирования/);
  assert.match(markdown, /large stress case/);
  assert.match(markdown, /это не branch coverage/);
});
