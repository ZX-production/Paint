'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const {
  ChromiumSession,
  FileProtocolBlockedError,
  fetchDevToolsJson,
  waitForDevToolsPort,
  buildBrowserDocument,
  buildBrowserDocumentDetails,
  getLocalScriptFiles,
  terminateProcess,
} = require('../support/chromium');

const projectRoot = path.resolve(__dirname, '../..');

class FakeWebSocket {
  constructor() {
    this.listeners = new Map();
    this.sent = [];
    this.closed = false;
    this.onSend = null;
    this.sendError = null;
  }

  addEventListener(type, listener, options = {}) {
    const listeners = this.listeners.get(type) || [];
    listeners.push({ listener, once: options.once === true });
    this.listeners.set(type, listeners);
  }

  emit(type, event = {}) {
    const listeners = this.listeners.get(type) || [];
    const remaining = [];
    for (const entry of listeners) {
      entry.listener(event);
      if (!entry.once) remaining.push(entry);
    }
    this.listeners.set(type, remaining);
  }

  send(payload) {
    if (this.sendError) throw this.sendError;
    this.sent.push(payload);
    this.onSend?.(payload);
  }

  close() {
    this.closed = true;
    this.emit('close', {});
  }

  receive(message) {
    this.emit('message', { data: JSON.stringify(message) });
  }
}

class FakeChildProcess extends EventEmitter {
  constructor({ exitOnTerm = true } = {}) {
    super();
    this.exitCode = null;
    this.signalCode = null;
    this.signals = [];
    this.exitOnTerm = exitOnTerm;
  }

  kill(signal) {
    this.signals.push(signal);
    if (signal === 'SIGKILL' || this.exitOnTerm) {
      this.signalCode = signal;
      this.emit('exit', null, signal);
    }
    return true;
  }
}

function createSession(t) {
  const profileDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-chromium-unit-'));
  fs.writeFileSync(path.join(profileDirectory, 'profile-marker'), 'temporary');
  const websocket = new FakeWebSocket();
  const child = new FakeChildProcess();
  const session = new ChromiumSession(child, websocket, profileDirectory);
  t.after(async () => session.close());
  return { session, websocket, child, profileDirectory };
}

test('ChromiumSession.focusPage retries transient headless focus activation failures', async t => {
  const { session } = createSession(t);
  const commands = [];
  let focusChecks = 0;
  session.send = async method => {
    commands.push(method);
    return {};
  };
  session.waitFor = async (expression, timeout) => {
    assert.equal(expression, 'document.hasFocus() === true');
    assert.equal(timeout, 25);
    focusChecks++;
    if (focusChecks < 3) throw new Error('document is not focused yet');
    return true;
  };

  assert.equal(await session.focusPage({ attempts: 4, timeoutPerAttempt: 25, retryDelay: 0 }), true);
  assert.equal(focusChecks, 3);
  assert.deepEqual(commands, ['Page.bringToFront', 'Page.bringToFront', 'Page.bringToFront']);
});

test('ChromiumSession.focusPage reports persistent focus failures with page diagnostics', async t => {
  const { session } = createSession(t);
  let focusChecks = 0;
  session.send = async () => ({});
  session.waitFor = async () => {
    focusChecks++;
    throw new Error('focus denied');
  };
  session.evaluate = async () => ({ hasFocus: false, visibilityState: 'visible' });

  await assert.rejects(
    session.focusPage({ attempts: 2, timeoutPerAttempt: 25, retryDelay: 0 }),
    error => {
      assert.match(error.message, /did not receive focus after 2 attempts/);
      assert.match(error.message, /"hasFocus":false/);
      assert.match(error.cause?.message || '', /focus denied/);
      return true;
    },
  );
  assert.equal(focusChecks, 2);
});

test('waitForDevToolsPort backs off while DevToolsActivePort is empty or partially written', async () => {
  const contents = ['', 'not-ready', '41769\n/devtools/browser/abc123\n'];
  const waits = [];
  const port = await waitForDevToolsPort('/temporary/DevToolsActivePort', {
    attempts: 5,
    intervalMs: 40,
    readFile() { return contents.shift() ?? ''; },
    sleep: async milliseconds => { waits.push(milliseconds); },
  });

  assert.equal(port, 41769);
  assert.deepEqual(waits, [40, 40], 'Each unsuccessful read must wait before retrying instead of busy-spinning.');
});

test('waitForDevToolsPort stops polling when Chromium exits and validates port bounds', async () => {
  let reads = 0;
  let waits = 0;
  const result = await waitForDevToolsPort('/temporary/DevToolsActivePort', {
    attempts: 10,
    readFile() { reads++; return '0\n'; },
    sleep: async () => { waits++; },
    shouldAbort: () => reads >= 2,
  });
  assert.equal(result, null);
  assert.equal(reads, 2);
  assert.equal(waits, 1);
});
test('fetchDevToolsJson aborts stalled local DevTools requests instead of hanging indefinitely', async () => {
  let receivedSignal;
  await assert.rejects(fetchDevToolsJson('http://127.0.0.1:9222/json/list', {
    timeoutMs: 15,
    fetchImpl: (_url, options) => {
      receivedSignal = options.signal;
      return new Promise((resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new Error('request aborted')), { once: true });
      });
    },
  }), /request aborted/);
  assert.equal(receivedSignal.aborted, true);
});

test('fetchDevToolsJson rejects non-success responses and parses successful JSON', async () => {
  await assert.rejects(fetchDevToolsJson('http://127.0.0.1:9222/json/list', {
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => [] }),
  }), /HTTP 503/);
  assert.deepEqual(await fetchDevToolsJson('http://127.0.0.1:9222/json/list', {
    fetchImpl: async (_url, { signal }) => ({ ok: true, json: async () => [{ type: 'page', signalAborted: signal.aborted }] }),
  }), [{ type: 'page', signalAborted: false }]);
});

test('getLocalScriptFiles preserves local script order and ignores inline scripts', () => {
  const html = `<!doctype html>
    <script>window.inline = true;</script>
    <script defer src="./js/start.js?v=2#entry"></script>
    <script SRC='js/%E2%98%83.js'></script>`;

  assert.deepEqual(getLocalScriptFiles(html), ['js/start.js', 'js/☃.js']);
});

test('getLocalScriptFiles rejects missing, duplicate, malformed and non-local script sources', () => {
  const invalidDocuments = [
    ['<html><script>window.inline = true;</script></html>', /no external JavaScript/],
    ['<script src="js/app.js"></script><script src="js/app.js"></script>', /duplicate/],
    ['<script src="../outside.js"></script>', /Invalid application script path/],
    ['<script src="%2e%2e/outside.js"></script>', /Invalid application script path/],
    ['<script src="js\\\\app.js"></script>', /Invalid application script path/],
    ['<script src="https://example.com/app.js"></script>', /external script/],
    ['<script src="//example.com/app.js"></script>', /Invalid application script path/],
    ['<script src="js/%ZZ.js"></script>', /URL encoding/],
  ];

  for (const [html, expectedError] of invalidDocuments) {
    assert.throws(() => getLocalScriptFiles(html), expectedError, html);
  }
});

test('buildBrowserDocument creates a self-contained test page from real project assets', () => {
  const document = buildBrowserDocument(projectRoot);
  const sourceHtml = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');
  const sourceCss = fs.readFileSync(path.join(projectRoot, 'styles.css'), 'utf8');
  const scriptFiles = getLocalScriptFiles(sourceHtml);

  assert.match(document, /^<!doctype html>/i);
  assert.ok(document.includes(sourceCss), 'The local stylesheet must be embedded in the test document.');
  assert.match(document, /<title>Paint<\/title>/, 'The application title must be preserved in the test document.');
  assert.ok(document.includes('window.__paintTestIconUrls'), 'The test document must provide local icon data URLs.');
  assert.ok(document.includes('data:image/svg+xml;base64,'), 'At least one real SVG icon must be embedded.');
  assert.doesNotMatch(document, /<script\b[^>]*\bsrc=/i, 'External application scripts must be removed from the blank-origin fixture because their inline replacements are inserted separately.');
  assert.ok(document.includes('Missing local icon resource'), 'The icon data proxy must fail clearly when a referenced SVG is missing.');
  assert.ok(document.includes('window.__paintTestSupport'), 'Browser-only test helpers must be installed.');
  const details = buildBrowserDocumentDetails(projectRoot);
  assert.deepEqual(Object.keys(details.coverageSources), scriptFiles.map(filename => `paint-app/${filename}`));
  for (const filename of scriptFiles) {
    assert.ok(details.document.includes(`//# sourceURL=paint-app/${filename}`), `The V8 coverage URL must identify ${filename}.`);
  }
  for (const filename of scriptFiles) {
    let source = fs.readFileSync(path.join(projectRoot, filename), 'utf8');
    if (filename === 'js/ui/accessibility.js') {
      source = source.replace(
        'const src = `./icons/${encodeURIComponent(name)}.svg`;',
        'const src = window.__paintTestIconUrls[name];',
      );
    }
    source = source.replace(/<\/script/gi, '<\\/script');
    assert.ok(document.includes(source), `Embedded script is missing or differs from its source: ${filename}`);
  }
});

test('ChromiumSession starts, collects and stops V8 precise coverage through CDP', async t => {
  const { session, websocket } = createSession(t);
  const sentMethods = [];
  websocket.onSend = payload => {
    const command = JSON.parse(payload);
    sentMethods.push(command.method);
    const result = command.method === 'Profiler.takePreciseCoverage'
      ? { result: [{ scriptId: '7', url: 'paint-app/js/example.js', functions: [] }] }
      : {};
    queueMicrotask(() => websocket.receive({ id: command.id, result }));
  };

  assert.equal(await session.startCoverage(), true);
  assert.equal(await session.startCoverage(), false, 'Starting coverage twice must not restart the profiler.');
  const first = await session.takeCoverage();
  assert.equal(first[0].url, 'paint-app/js/example.js');
  const capture = await session.stopCoverage();
  assert.equal(capture.scripts.length, 2, 'Coverage captured before stop must be retained with the final snapshot.');
  assert.equal(session.coverageStarted, false);
  assert.ok(sentMethods.includes('Profiler.enable'));
  assert.ok(sentMethods.includes('Profiler.startPreciseCoverage'));
  assert.ok(sentMethods.includes('Profiler.takePreciseCoverage'));
  assert.ok(sentMethods.includes('Profiler.stopPreciseCoverage'));
  assert.ok(sentMethods.includes('Profiler.disable'));
});

test('FileProtocolBlockedError exposes a stable skip code and includes navigation context', () => {
  const error = new FileProtocolBlockedError('file:///paint/index.html', 'ERR_BLOCKED_BY_ADMINISTRATOR');
  assert.ok(error instanceof Error);
  assert.equal(error.name, 'FileProtocolBlockedError');
  assert.equal(error.code, 'ERR_FILE_PROTOCOL_BLOCKED');
  assert.match(error.message, /file:\/\/\/paint\/index\.html/);
  assert.match(error.message, /ERR_BLOCKED_BY_ADMINISTRATOR/);
});

test('ChromiumSession.send serializes CDP commands and resolves the matching response', async t => {
  const { session, websocket } = createSession(t);
  const responsePromise = session.send('Page.enable', { includeCommandLineAPI: true });
  assert.equal(websocket.sent.length, 1);
  const command = JSON.parse(websocket.sent[0]);
  assert.deepEqual(command, {
    id: 1,
    method: 'Page.enable',
    params: { includeCommandLineAPI: true },
  });
  assert.equal(session.pending.size, 1);

  websocket.receive({ id: command.id, result: { enabled: true } });
  assert.deepEqual(await responsePromise, { enabled: true });
  assert.equal(session.pending.size, 0);
});

test('ChromiumSession.send rejects protocol errors and clears pending commands', async t => {
  const { session, websocket } = createSession(t);
  const responsePromise = session.send('Page.navigate', { url: 'about:blank' });
  const command = JSON.parse(websocket.sent[0]);

  websocket.receive({ id: command.id, error: { code: -32000, message: 'Navigation failed.' } });
  await assert.rejects(responsePromise, /Navigation failed/);
  assert.equal(session.pending.size, 0);
});

test('ChromiumSession.send handles synchronous socket errors without leaking timers or pending entries', async t => {
  const { session, websocket } = createSession(t);
  websocket.sendError = new Error('socket is not writable');

  await assert.rejects(session.send('Runtime.evaluate', { expression: '1 + 1' }), /socket is not writable/);
  assert.equal(session.pending.size, 0);
});

test('ChromiumSession.send times out and removes the pending command', async t => {
  const { session } = createSession(t);
  await assert.rejects(session.send('Page.enable', {}, 15), /Timed out waiting for DevTools command: Page.enable/);
  assert.equal(session.pending.size, 0);
});


test('ChromiumSession.waitFor bounds each DevTools evaluation by the remaining overall timeout', async t => {
  const { session, websocket } = createSession(t);
  const started = Date.now();
  await assert.rejects(session.waitFor('false', 40), /Browser condition was not met/);
  const elapsed = Date.now() - started;
  const command = JSON.parse(websocket.sent[0]);
  assert.equal(command.method, 'Runtime.evaluate');
  assert.ok(command.params.expression.includes('false'));
  assert.ok(elapsed < 250, `waitFor exceeded its 40 ms timeout by too much (${elapsed} ms)`);
  assert.equal(session.pending.size, 0);
});

test('ChromiumSession.waitFor accepts a zero timeout without issuing a DevTools command', async t => {
  const { session, websocket } = createSession(t);
  await assert.rejects(session.waitFor('true', 0), /Browser condition was not met/);
  assert.equal(websocket.sent.length, 0);
});

test('ChromiumSession.waitFor rejects invalid timeouts', async t => {
  const { session } = createSession(t);
  await assert.rejects(session.waitFor('true', -1), /non-negative finite number/);
  await assert.rejects(session.waitFor('true', Number.NaN), /non-negative finite number/);
});

test('ChromiumSession.evaluate returns values and surfaces JavaScript and protocol errors', async t => {
  const { session, websocket } = createSession(t);
  websocket.onSend = payload => {
    const command = JSON.parse(payload);
    if (command.method !== 'Runtime.evaluate') return;
    let result;
    if (command.params.expression === '1 + 1') {
      result = { result: { type: 'number', value: 2 } };
    } else if (command.params.expression === 'throw new Error("boom")') {
      result = { exceptionDetails: { text: 'Uncaught', exception: { description: 'Error: boom' } } };
    } else {
      result = { result: { type: 'error', subtype: 'error', description: 'TypeError: bad value' } };
    }
    queueMicrotask(() => websocket.receive({ id: command.id, result }));
  };

  assert.equal(await session.evaluate('1 + 1'), 2);
  await assert.rejects(session.evaluate('throw new Error("boom")'), /Error: boom/);
  await assert.rejects(session.evaluate('badValue'), /TypeError: bad value/);
  const command = JSON.parse(websocket.sent[0]);
  assert.equal(command.params.awaitPromise, true);
  assert.equal(command.params.returnByValue, true);
  assert.equal(command.params.userGesture, false);

  const sentBeforeRejectedGesture = websocket.sent.length;
  await assert.rejects(session.evaluate('1', { userGesture: true }), /Synthetic user activation is disabled/);
  assert.equal(websocket.sent.length, sentBeforeRejectedGesture, 'Rejected user activation must not send a CDP command.');
});

test('ChromiumSession captures runtime, console, network, dialog and download events', t => {
  const { session, websocket } = createSession(t);
  websocket.receive({
    method: 'Runtime.exceptionThrown',
    params: { exceptionDetails: { text: 'Uncaught TypeError', exception: { description: 'TypeError: broken' } } },
  });
  websocket.receive({
    method: 'Runtime.consoleAPICalled',
    params: { type: 'error', args: [{ value: 'paint failed' }, { description: 'at test.js:1' }] },
  });
  websocket.receive({
    method: 'Network.requestWillBeSent',
    params: {
      requestId: 'request-1',
      type: 'Image',
      request: { url: 'file:///paint/icons/brush.svg', method: 'GET' },
    },
  });
  websocket.receive({
    method: 'Network.loadingFailed',
    params: { requestId: 'request-1', errorText: 'ERR_FILE_NOT_FOUND', canceled: false },
  });
  websocket.receive({
    method: 'Page.javascriptDialogOpening',
    params: { type: 'confirm', message: 'Continue?' },
  });
  websocket.receive({
    method: 'Browser.downloadWillBegin',
    params: { guid: 'download-1', url: 'blob:file', suggestedFilename: 'canvas.png' },
  });
  websocket.receive({
    method: 'Browser.downloadProgress',
    params: { guid: 'download-1', state: 'completed', receivedBytes: 128, totalBytes: 128 },
  });

  assert.deepEqual(session.runtimeErrors, ['TypeError: broken']);
  assert.deepEqual(session.consoleErrors, ['paint failed at test.js:1']);
  assert.deepEqual(session.networkRequests, [{
    url: 'file:///paint/icons/brush.svg',
    method: 'GET',
    type: 'Image',
  }]);
  assert.deepEqual(session.networkFailures, [{
    url: 'file:///paint/icons/brush.svg',
    method: 'GET',
    type: 'Image',
    requestId: 'request-1',
    errorText: 'ERR_FILE_NOT_FOUND',
    canceled: false,
    blockedReason: null,
    corsErrorStatus: null,
  }]);
  assert.equal(session.requestUrls.size, 0);
  assert.deepEqual(session.dialogs, [{ type: 'confirm', message: 'Continue?' }]);
  assert.deepEqual(session.downloads, [{
    guid: 'download-1',
    url: 'blob:file',
    suggestedFilename: 'canvas.png',
    state: 'completed',
    receivedBytes: 128,
    totalBytes: 128,
  }]);
});

test('ChromiumSession attaches source locations to runtime and console diagnostics when available', t => {
  const { session, websocket } = createSession(t);
  websocket.receive({
    method: 'Runtime.exceptionThrown',
    params: {
      exceptionDetails: {
        text: 'Uncaught',
        url: 'file:///paint/js/core.js',
        lineNumber: 8,
        columnNumber: 3,
        exception: { description: 'TypeError: invalid state' },
      },
    },
  });
  websocket.receive({
    method: 'Runtime.consoleAPICalled',
    params: {
      type: 'error',
      args: [{ value: 'icon load failed' }],
      stackTrace: { callFrames: [{ url: 'file:///paint/js/core.js', lineNumber: 19, columnNumber: 5 }] },
    },
  });

  assert.deepEqual(session.runtimeErrors, ['TypeError: invalid state (file:///paint/js/core.js:9:4)']);
  assert.deepEqual(session.consoleErrors, ['icon load failed (file:///paint/js/core.js:20:6)']);
  assert.match(session.diagnosticsSummary(), /core\.js:9:4/);
  assert.match(session.diagnosticsSummary(), /core\.js:20:6/);
});

test('ChromiumSession removes completed requests from its in-flight diagnostic map', t => {
  const { session, websocket } = createSession(t);
  websocket.receive({
    method: 'Network.requestWillBeSent',
    params: { requestId: 'finished-1', request: { url: 'file:///paint/styles.css' }, type: 'Stylesheet' },
  });
  websocket.receive({
    method: 'Network.requestWillBeSent',
    params: { requestId: 'failed-1', request: { url: 'file:///paint/missing.svg' }, type: 'Image' },
  });
  websocket.receive({ method: 'Network.loadingFinished', params: { requestId: 'finished-1' } });
  websocket.receive({
    method: 'Network.loadingFailed',
    params: { requestId: 'failed-1', errorText: 'ERR_FILE_NOT_FOUND', canceled: false },
  });

  assert.deepEqual([...session.requestUrls.keys()], []);
  assert.equal(session.networkFailures.length, 1);
  assert.equal(session.networkFailures[0].url, 'file:///paint/missing.svg');
});

test('ChromiumSession fails unexpected network errors but ignores explicitly canceled requests', t => {
  const { session, websocket } = createSession(t);
  for (const [requestId, url] of [
    ['aborted', 'file:///paint/aborted.svg'],
    ['canceled', 'file:///paint/replaced.svg'],
    ['missing', 'file:///paint/missing.svg'],
  ]) {
    websocket.receive({
      method: 'Network.requestWillBeSent',
      params: { requestId, request: { url }, type: 'Image' },
    });
  }
  websocket.receive({ method: 'Network.loadingFailed', params: { requestId: 'aborted', errorText: 'ERR_ABORTED', canceled: false } });
  websocket.receive({ method: 'Network.loadingFailed', params: { requestId: 'canceled', errorText: 'net::ERR_FAILED', canceled: true } });
  websocket.receive({
    method: 'Network.loadingFailed',
    params: { requestId: 'missing', errorText: 'ERR_FILE_NOT_FOUND', canceled: false, blockedReason: 'other' },
  });

  assert.equal(session.unexpectedNetworkFailures().length, 1);
  assert.throws(() => session.assertNoNetworkFailures(), /ERR_FILE_NOT_FOUND/);
  assert.throws(() => session.assertNoNetworkFailures({ includeCanceled: true }), /ERR_ABORTED/);
  assert.match(session.diagnosticsSummary(), /missing\.svg/);
  assert.match(session.diagnosticsSummary(), /ERR_FILE_NOT_FOUND/);
});

test('ChromiumSession captures WebSocket attempts and removes closed sockets from in-flight diagnostics', t => {
  const { session, websocket } = createSession(t);
  websocket.receive({
    method: 'Network.webSocketCreated',
    params: { requestId: 'socket-1', url: 'wss://example.com/live' },
  });

  assert.deepEqual(session.externalRequests(), [{
    url: 'wss://example.com/live',
    method: 'GET',
    type: 'WebSocket',
  }]);
  assert.throws(() => session.assertNoExternalRequests(), /wss:\/\/example\.com\/live/);
  assert.equal(session.requestUrls.size, 1);
  websocket.receive({ method: 'Network.webSocketClosed', params: { requestId: 'socket-1' } });
  assert.equal(session.requestUrls.size, 0);
});

test('ChromiumSession distinguishes external requests and clears diagnostic state', t => {
  const { session, websocket } = createSession(t);
  for (const [requestId, url] of [
    ['local', 'file:///paint/index.html'],
    ['data', 'data:image/png;base64,AAAA'],
    ['external', 'https://example.com/track'],
    ['socket', 'wss://example.com/socket'],
  ]) {
    websocket.receive({
      method: 'Network.requestWillBeSent',
      params: { requestId, request: { url }, type: 'Other' },
    });
  }

  assert.deepEqual(session.externalRequests().map(request => request.url), [
    'https://example.com/track',
    'wss://example.com/socket',
  ]);
  assert.throws(() => session.assertNoExternalRequests(), /attempted external network access/);

  session.clearDiagnostics();
  assert.deepEqual(session.runtimeErrors, []);
  assert.deepEqual(session.consoleErrors, []);
  assert.deepEqual(session.networkRequests, []);
  assert.deepEqual(session.networkFailures, []);
  assert.deepEqual(session.dialogs, []);
  assert.deepEqual(session.downloads, []);
  assert.equal(session.requestUrls.size, 0);
  assert.equal(session.assertNoExternalRequests(), true);
});

test('ChromiumSession.close rejects pending commands, terminates Chromium and removes its profile', async t => {
  const { session, websocket, child, profileDirectory } = createSession(t);
  const pendingCommand = assert.rejects(
    session.send('Page.enable', {}, 10000),
    /Chromium session closed/,
  );
  assert.equal(session.pending.size, 1);

  await session.close();
  await pendingCommand;

  assert.equal(session.closed, true);
  assert.equal(websocket.closed, true);
  assert.deepEqual(child.signals, ['SIGTERM']);
  assert.equal(fs.existsSync(profileDirectory), false, 'The temporary Chromium profile must be deleted.');
  assert.equal(session.pending.size, 0);

  await session.close();
  assert.deepEqual(child.signals, ['SIGTERM'], 'Closing an already closed session must be idempotent.');
});

test('ChromiumSession.close escalates to SIGKILL only when Chromium ignores SIGTERM', async t => {
  const profileDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-chromium-unit-'));
  const websocket = new FakeWebSocket();
  const child = new FakeChildProcess({ exitOnTerm: false });
  const session = new ChromiumSession(child, websocket, profileDirectory);
  t.after(async () => session.close());

  await session.close();
  assert.deepEqual(child.signals, ['SIGTERM', 'SIGKILL']);
  assert.equal(fs.existsSync(profileDirectory), false);
});



test('Windows Chromium cleanup terminates the complete process tree with taskkill', async () => {
  const child = new FakeChildProcess();
  child.pid = 81234;
  let invocation = null;

  await terminateProcess(child, {
    platform: 'win32',
    runTaskkill(command, args, options) {
      invocation = { command, args, options };
      child.exitCode = 0;
      child.emit('exit', 0, null);
      return { status: 0, error: null };
    },
  });

  assert.equal(invocation.command, 'taskkill');
  assert.deepEqual(invocation.args, ['/PID', '81234', '/T', '/F']);
  assert.equal(invocation.options.windowsHide, true);
  assert.equal(invocation.options.stdio, 'pipe', 'taskkill output must be captured for cleanup diagnostics.');
  assert.deepEqual(child.signals, [], 'Windows cleanup must not rely on child.kill(), which leaves descendants alive.');
});

test('Windows Chromium cleanup is a no-op after the launcher has already exited', async () => {
  const child = new FakeChildProcess();
  child.pid = 81235;
  child.exitCode = 0;
  let taskkillCalls = 0;

  await terminateProcess(child, {
    platform: 'win32',
    runTaskkill() {
      taskkillCalls++;
      return { status: 255, error: null };
    },
  });

  assert.equal(taskkillCalls, 0, 'An already-exited Chromium launcher must not produce a spurious taskkill failure.');
});

test('Windows Chromium cleanup tolerates the launcher exiting while taskkill starts', async () => {
  const child = new FakeChildProcess();
  child.pid = 81236;

  await terminateProcess(child, {
    platform: 'win32',
    runTaskkill() {
      child.exitCode = 0;
      child.emit('exit', 0, null);
      return { status: 255, error: null, stderr: 'The process could not be found.' };
    },
  });

  assert.equal(child.exitCode, 0);
});

test('Windows Chromium cleanup reports taskkill diagnostics if the process remains alive', async () => {
  const child = new FakeChildProcess();
  child.pid = 81237;
  await assert.rejects(terminateProcess(child, {
    platform: 'win32',
    runTaskkill: () => ({ status: 128, error: null, stdout: 'ERROR: Access is denied.' }),
  }), error => {
    assert.match(error.message, /Unable to terminate the Chromium process tree on Windows/);
    assert.match(error.message, /ERROR: Access is denied/);
    return true;
  });
  assert.deepEqual(child.signals, []);
});


test('ChromiumSession.close kills surviving Chromium process-group descendants after the browser exits', {
  skip: process.platform === 'win32',
}, async t => {
  const profileDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-chromium-unit-'));
  const websocket = new FakeWebSocket();
  const child = new FakeChildProcess();
  child.pid = 424242;
  const session = new ChromiumSession(child, websocket, profileDirectory);
  t.after(async () => session.close());

  const originalKill = process.kill;
  const calls = [];
  let groupExists = true;
  process.kill = (pid, signal) => {
    assert.equal(pid, -child.pid, 'Chromium process-group operations must target the detached group.');
    calls.push(signal);
    if (signal === 'SIGTERM') {
      child.signalCode = 'SIGTERM';
      child.emit('exit', null, 'SIGTERM');
      return true;
    }
    if (signal === 0) {
      if (groupExists) return true;
      const error = new Error('No such process group.');
      error.code = 'ESRCH';
      throw error;
    }
    if (signal === 'SIGKILL') {
      groupExists = false;
      return true;
    }
    throw new Error(`Unexpected process signal: ${signal}`);
  };

  try {
    await session.close();
  } finally {
    process.kill = originalKill;
  }

  assert.deepEqual(calls, ['SIGTERM', 0, 'SIGKILL']);
  assert.equal(groupExists, false);
  assert.equal(fs.existsSync(profileDirectory), false);
});


test('ChromiumSession.close cleans surviving process-group descendants when its browser leader already exited', {
  skip: process.platform === 'win32',
}, async t => {
  const profileDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-chromium-unit-'));
  const websocket = new FakeWebSocket();
  const child = new FakeChildProcess();
  child.pid = 424243;
  child.exitCode = 0;
  const session = new ChromiumSession(child, websocket, profileDirectory);
  t.after(async () => session.close());

  const originalKill = process.kill;
  const calls = [];
  let groupExists = true;
  process.kill = (pid, signal) => {
    assert.equal(pid, -child.pid);
    calls.push(signal);
    if (signal === 0) {
      if (groupExists) return true;
      const error = new Error('No such process group.');
      error.code = 'ESRCH';
      throw error;
    }
    if (signal === 'SIGKILL') {
      groupExists = false;
      return true;
    }
    throw new Error(`Unexpected process signal: ${signal}`);
  };

  try {
    await session.close();
  } finally {
    process.kill = originalKill;
  }

  assert.deepEqual(calls, [0, 'SIGKILL']);
  assert.equal(groupExists, false);
  assert.equal(fs.existsSync(profileDirectory), false);
});

test('ChromiumSession rejects all outstanding CDP commands when the DevTools socket closes unexpectedly', async t => {
  const { session, websocket } = createSession(t);
  const first = assert.rejects(session.send('Page.enable', {}, 10000), /DevTools connection closed/);
  const second = assert.rejects(session.send('Runtime.enable', {}, 10000), /DevTools connection closed/);
  assert.equal(session.pending.size, 2);

  websocket.emit('close', {});
  await Promise.all([first, second]);
  assert.equal(session.pending.size, 0);
});

test('ChromiumSession.resetApplication restores the test page and accepts expected reset dialogs', async t => {
  const { session, websocket } = createSession(t);
  session.applicationDocument = '<!doctype html><html><body>paint test page</body></html>';
  session.runtimeErrors.push('stale runtime error');
  session.consoleErrors.push('stale console error');
  session.networkRequests.push({ url: 'https://example.com/stale', method: 'GET', type: 'Other' });
  session.mouseButtons.add('left');
  session.mousePosition = { x: 17, y: 23 };

  websocket.onSend = payload => {
    const command = JSON.parse(payload);
    if (command.method === 'Page.navigate') {
      queueMicrotask(() => {
        websocket.receive({
          method: 'Page.javascriptDialogOpening',
          params: { type: 'confirm', message: 'Discard changes?' },
        });
        websocket.receive({ id: command.id, result: {} });
      });
      return;
    }
    const result = command.method === 'Runtime.evaluate'
      ? { result: { type: 'boolean', value: true } }
      : {};
    queueMicrotask(() => websocket.receive({ id: command.id, result }));
  };

  await session.resetApplication();

  const commands = websocket.sent.map(payload => JSON.parse(payload));
  assert.ok(commands.some(command => command.method === 'Input.dispatchMouseEvent' && command.params.type === 'mouseReleased' && command.params.x === 17 && command.params.y === 23));
  const navigation = commands.find(command => command.method === 'Page.navigate');
  assert.deepEqual(navigation.params, { url: 'about:blank?paint-test-reset=1' });
  assert.ok(commands.some(command => command.method === 'Page.handleJavaScriptDialog' && command.params.accept === true));
  assert.ok(commands.some(command => command.method === 'Runtime.evaluate' && command.params.expression.includes("['localStorage', 'sessionStorage']") && command.params.expression.includes('.clear()')));
  assert.ok(commands.some(command => command.method === 'Runtime.evaluate' && command.params.expression.includes('document.open()')));
  assert.equal(session.resetCount, 1);
  assert.equal(session.acceptDialogs, false);
  assert.equal(session.mouseButtons.size, 0, 'A reset must not carry a pressed mouse button into the next scenario.');
  assert.equal(session.applicationDocument, '<!doctype html><html><body>paint test page</body></html>');
  assert.deepEqual(session.runtimeErrors, []);
  assert.deepEqual(session.consoleErrors, []);
  assert.deepEqual(session.networkRequests, []);
  assert.deepEqual(session.dialogs, []);
});

test('ChromiumSession.mouseDrag sends trusted CDP mouse events with consistent button masks', async t => {
  const { session } = createSession(t);
  const commands = [];
  session.send = async (method, params) => {
    commands.push({ method, params });
    return {};
  };

  await session.mouseDrag({ x: 10, y: 20 }, { x: 30, y: 40 }, { steps: 2, intervalMs: 0 });

  const mouseEvents = commands.map(command => command.params);
  assert.deepEqual(mouseEvents.map(event => event.type), [
    'mouseMoved', 'mousePressed', 'mouseMoved', 'mouseMoved', 'mouseReleased',
  ]);
  assert.deepEqual(mouseEvents.map(event => [event.x, event.y]), [
    [10, 20], [10, 20], [20, 30], [30, 40], [30, 40],
  ]);
  assert.equal(mouseEvents[1].button, 'left');
  assert.equal(mouseEvents[1].buttons, 1);
  assert.equal(mouseEvents[2].button, 'left');
  assert.equal(mouseEvents[3].button, 'left');
  assert.equal(mouseEvents[2].buttons, 1);
  assert.equal(mouseEvents[3].buttons, 1);
  assert.equal(mouseEvents[4].buttons, 0);
  assert.equal(session.mouseButtons.size, 0);
  assert.deepEqual(session.mousePosition, { x: 30, y: 40 });
});

test('ChromiumSession.mouseMove reports the initiating button while buttons remain held', async t => {
  const { session } = createSession(t);
  const commands = [];
  session.send = async (method, params) => {
    commands.push({ method, params });
    return {};
  };

  await session.mouseMove(10, 20);
  session.mouseButtons.add('middle');
  await session.mouseMove(20, 30);
  session.mouseButtons.add('left');
  await session.mouseMove(30, 40);

  const events = commands.map(command => command.params);
  assert.deepEqual(events.map(event => [event.button, event.buttons]), [
    ['none', 0],
    ['middle', 4],
    ['middle', 5],
  ]);
});

test('ChromiumSession.mouseDrag releases the held button when movement fails', async t => {
  const { session } = createSession(t);
  const commands = [];
  let moveCount = 0;
  session.send = async (_method, params) => {
    commands.push(params);
    if (params.type === 'mouseMoved' && ++moveCount === 2) throw new Error('simulated CDP input failure');
    return {};
  };

  await assert.rejects(
    session.mouseDrag({ x: 1, y: 2 }, { x: 20, y: 30 }, { steps: 3, intervalMs: 0 }),
    /simulated CDP input failure/,
  );
  assert.ok(commands.some(event => event.type === 'mousePressed'));
  assert.equal(commands.at(-1).type, 'mouseReleased', 'The helper must release the mouse in its finally path.');
  assert.equal(commands.at(-1).buttons, 0);
  assert.equal(session.mouseButtons.size, 0);
});

test('ChromiumSession mouse helpers validate coordinates, buttons and movement options', async t => {
  const { session } = createSession(t);
  let commandCount = 0;
  session.send = async () => { commandCount++; return {}; };

  await assert.rejects(session.mouseMove(Number.NaN, 10), /coordinates must be finite/);
  await assert.rejects(session.mouseMove(10, 10, { steps: 0 }), /steps must be an integer/);
  await assert.rejects(session.mouseDown(10, 10, { button: 'eraser' }), /Unsupported Chromium mouse button/);
  await assert.rejects(session.mouseDrag({ x: 0, y: 0 }, { x: 1, y: 1 }, { steps: 501 }), /steps must be an integer/);
  assert.equal(commandCount, 0, 'Invalid mouse input must be rejected before any CDP commands are sent.');
});

test('ChromiumSession.elementPoint returns an element coordinate based on visible bounds and validates selectors', async t => {
  const { session } = createSession(t);
  const expressions = [];
  session.evaluate = async expression => {
    expressions.push(expression);
    return { x: 25, y: 50 };
  };

  assert.deepEqual(await session.elementPoint('#paint-canvas', { xRatio: 0.25, yRatio: 0.75 }), { x: 25, y: 50 });
  assert.match(expressions[0], /getBoundingClientRect/);
  assert.match(expressions[0], /0\.25/);
  assert.match(expressions[0], /0\.75/);
  await assert.rejects(session.elementPoint(''), /non-empty CSS selector/);
  await assert.rejects(session.elementPoint('#x', { xRatio: 2 }), /between 0 and 1/);
});
