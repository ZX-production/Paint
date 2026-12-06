'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ChromiumSession } = require('../support/chromium');
const { describeError, safeFileSegment, writeFailureArtifacts } = require('../support/failure-artifacts');

function makeTempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-failure-artifacts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('failure artifact names are safe and bounded', () => {
  assert.equal(safeFileSegment('../../bad path\\name'), 'bad-path-name');
  assert.equal(safeFileSegment('   '), 'test');
  assert.ok(safeFileSegment('x'.repeat(200)).length <= 72);
});

test('failure artifact writer saves metadata, diagnostics, page HTML and screenshot', t => {
  const root = makeTempRoot(t);
  const result = writeFailureArtifacts(root, {
    testName: 'palette keyboard activation',
    error: new Error('Expected Enter to activate the selected swatch.'),
    metadata: { seed: 'repeatable-42', orderMode: 'shuffle', isolation: 'each', shard: { index: 2, count: 4 }, scenarioIndex: 7, scenarioCount: 40, replayCommands: ['set PAINT_TEST_ORDER=shuffle', 'set PAINT_TEST_SEED=repeatable-42'] },
    pageSnapshot: {
      url: 'about:blank',
      title: 'Paint',
      readyState: 'complete',
      bodyText: 'A small page snapshot.',
      html: '<html><body>failed state</body></html>',
    },
    screenshot: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    diagnostics: {
      runtimeErrors: ['ReferenceError: missingName'],
      consoleErrors: ['Unexpected console error'],
      networkFailures: [{ url: 'file:///Paint/styles.css', errorText: 'ERR_FILE_NOT_FOUND' }],
      externalRequests: [],
      inFlightRequests: [],
      dialogs: [],
    },
  });

  assert.ok(result.relativeDirectory.startsWith('test-results/failures/'));
  assert.deepEqual(result.files.sort(), ['diagnostics.md', 'failure.json', 'page.html', 'screenshot.png'].sort());
  assert.deepEqual(fs.readFileSync(path.join(result.directory, 'screenshot.png')), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  assert.equal(fs.readFileSync(path.join(result.directory, 'page.html'), 'utf8'), '<html><body>failed state</body></html>');
  const report = JSON.parse(fs.readFileSync(path.join(result.directory, 'failure.json'), 'utf8'));
  assert.equal(report.metadata.seed, 'repeatable-42');
  assert.equal(report.page.title, 'Paint');
  assert.equal(Object.hasOwn(report.page, 'html'), false, 'Large HTML is stored separately from the JSON metadata.');
  assert.deepEqual(report.diagnostics.runtimeErrors, ['ReferenceError: missingName']);
  assert.deepEqual(report.artifacts.sort(), ['diagnostics.md', 'failure.json', 'page.html', 'screenshot.png'].sort());
  const markdown = fs.readFileSync(path.join(result.directory, 'diagnostics.md'), 'utf8');
  assert.match(markdown, /palette keyboard activation/);
  assert.match(markdown, /ERR_FILE_NOT_FOUND/);
  assert.match(markdown, /PAINT_TEST_SEED=repeatable-42/);
  assert.match(markdown, /Scenario: 7\/40/);
});

test('failure artifact writer rejects output paths outside the project root', t => {
  const root = makeTempRoot(t);
  assert.throws(() => writeFailureArtifacts(root, {
    testName: 'invalid path',
    error: new Error('failure'),
    outputDirectory: '../outside',
  }), /inside the project root/);
});

test('ChromiumSession captures a screenshot and page diagnostics even after a browser assertion fails', async t => {
  const root = makeTempRoot(t);
  const session = Object.create(ChromiumSession.prototype);
  session.runtimeErrors = ['Uncaught TypeError: test failure'];
  session.consoleErrors = ['console.error from page'];
  session.networkRequests = [{ url: 'file:///Paint/styles.css', method: 'GET', type: 'Stylesheet' }];
  session.networkFailures = [{ url: 'file:///Paint/missing.svg', errorText: 'ERR_FILE_NOT_FOUND', canceled: false }];
  session.requestUrls = new Map([['request-1', { url: 'file:///Paint/pending.js', type: 'Script' }]]);
  session.dialogs = [];
  session.downloads = [];
  session.mouseButtons = new Set();
  session.mousePosition = { x: 32, y: 18 };
  session.applicationUrl = 'about:blank';
  session.openedFromFile = false;
  session.resetCount = 3;
  session.getChromiumStderr = () => '[chromium stderr]';
  session.send = async method => {
    if (method === 'Page.captureScreenshot') return { data: Buffer.from('png-data').toString('base64') };
    if (method === 'Browser.getVersion') return { product: 'Chrome/144.0.0.0', userAgent: 'Chrome test', jsVersion: 'V8 test' };
    throw new Error(`Unexpected CDP method: ${method}`);
  };
  session.evaluate = async () => ({
    url: 'about:blank',
    title: 'Paint',
    readyState: 'complete',
    viewport: { width: 1100, height: 820, devicePixelRatio: 1 },
    bodyText: 'Canvas editor',
    html: '<html><body>Canvas editor</body></html>',
    app: { layerCount: 1 },
  });

  const result = await session.captureFailureArtifacts(root, {
    testName: 'synthetic failing scenario',
    error: new Error('injected assertion failure'),
    metadata: { seed: 'failure-seed', scenarioIndex: 12 },
  });
  const report = JSON.parse(fs.readFileSync(path.join(result.directory, 'failure.json'), 'utf8'));

  assert.ok(fs.existsSync(path.join(result.directory, 'screenshot.png')));
  assert.ok(fs.existsSync(path.join(result.directory, 'page.html')));
  assert.equal(report.page.url, 'about:blank');
  assert.equal(report.page.app.layerCount, 1);
  assert.equal(report.metadata.seed, 'failure-seed');
  assert.equal(report.diagnostics.networkFailures[0].errorText, 'ERR_FILE_NOT_FOUND');
  assert.match(report.chromiumStderr, /chromium stderr/);
});


test('ChromiumSession still writes a failure report when screenshot and page capture are unavailable', async t => {
  const root = makeTempRoot(t);
  const session = Object.create(ChromiumSession.prototype);
  session.runtimeErrors = [];
  session.consoleErrors = [];
  session.networkRequests = [];
  session.networkFailures = [];
  session.requestUrls = new Map();
  session.dialogs = [];
  session.downloads = [];
  session.mouseButtons = new Set();
  session.mousePosition = null;
  session.applicationUrl = null;
  session.openedFromFile = false;
  session.resetCount = 0;
  session.getChromiumStderr = () => '';
  session.send = async method => { throw new Error(`${method} unavailable`); };
  session.evaluate = async () => { throw new Error('renderer is gone'); };

  const result = await session.captureFailureArtifacts(root, {
    testName: 'renderer disappeared during assertion',
    error: new Error('original scenario failure'),
  });
  const report = JSON.parse(fs.readFileSync(path.join(result.directory, 'failure.json'), 'utf8'));

  assert.equal(fs.existsSync(path.join(result.directory, 'screenshot.png')), false);
  assert.equal(fs.existsSync(path.join(result.directory, 'page.html')), false);
  assert.equal(report.captureErrors.length, 3, 'Screenshot, page state and browser version failures should be retained as warnings.');
  assert.match(report.captureErrors[0], /screenshot/i);
  assert.match(report.captureErrors[1], /page state/i);
  assert.match(report.captureErrors[2], /version/i);
});

test('error serialization handles non-Error thrown values', () => {
  assert.deepEqual(describeError('plain thrown value'), {
    name: 'ThrownValue',
    message: 'plain thrown value',
    stack: null,
    code: null,
  });
});
