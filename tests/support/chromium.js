'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn, spawnSync } = require('node:child_process');
const { writeFailureArtifacts } = require('./failure-artifacts');

function findChromium() {
  const candidates = [...new Set([
    process.env.CHROMIUM_BIN,
    process.env.CHROME_BIN,
    'chromium',
    'chromium-browser',
    'google-chrome',
    'google-chrome-stable',
  ].filter(Boolean))];
  for (const candidate of candidates) {
    const result = spawnSync(candidate, ['--version'], {
      encoding: 'utf8',
      stdio: 'ignore',
      timeout: 5000,
      windowsHide: true,
    });
    if (!result.error && result.status === 0) return candidate;
  }
  return null;
}

function delay(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

const CDP_MOUSE_BUTTONS = Object.freeze({
  left: 1,
  right: 2,
  middle: 4,
  back: 8,
  forward: 16,
});

function validateMousePoint(x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new TypeError('Chromium mouse coordinates must be finite numbers.');
  }
}

function validateMouseButton(button) {
  if (!Object.prototype.hasOwnProperty.call(CDP_MOUSE_BUTTONS, button)) {
    throw new TypeError(`Unsupported Chromium mouse button: ${button}.`);
  }
}

async function waitForDevToolsPort(portFile, {
  attempts = 120,
  intervalMs = 50,
  readFile = filename => fs.readFileSync(filename, 'utf8'),
  sleep = delay,
  shouldAbort = () => false,
} = {}) {
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > 1000) {
    throw new RangeError('DevTools port polling attempts must be an integer between 1 and 1000.');
  }
  if (!Number.isFinite(intervalMs) || intervalMs < 0 || intervalMs > 5000) {
    throw new RangeError('DevTools port polling interval must be between 0 and 5000 milliseconds.');
  }

  for (let attempt = 0; attempt < attempts; attempt++) {
    if (shouldAbort()) return null;
    try {
      const firstLine = String(readFile(portFile)).split(/\r?\n/, 1)[0].trim();
      if (/^\d+$/.test(firstLine)) {
        const port = Number(firstLine);
        if (Number.isSafeInteger(port) && port > 0 && port <= 65535) return port;
      }
    } catch (_) {}

    if (attempt + 1 < attempts && !shouldAbort()) await sleep(intervalMs);
  }
  return null;
}

async function fetchDevToolsJson(url, { timeoutMs = 750, fetchImpl = fetch } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`DevTools endpoint returned HTTP ${response.status}.`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

class FileProtocolBlockedError extends Error {
  constructor(url, detail = 'Chromium policy blocked file:// navigation.') {
    super(`The real file:// browser test is unavailable: ${detail} (${url})`);
    this.name = 'FileProtocolBlockedError';
    this.code = 'ERR_FILE_PROTOCOL_BLOCKED';
  }
}

function signalProcess(child, signal) {
  if (!child) return;
  if (process.platform !== 'win32' && Number.isInteger(child.pid)) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch (_) {}
  }
  try {
    child.kill(signal);
  } catch (_) {}
}

function hasProcessExited(child) {
  return child.exitCode !== null || child.signalCode !== null;
}

function waitForProcessExit(child, timeout) {
  if (hasProcessExited(child)) return Promise.resolve(true);

  return new Promise(resolve => {
    let timer;
    const finish = exited => {
      if (timer) clearTimeout(timer);
      child.removeListener('exit', onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);

    child.once('exit', onExit);
    timer = setTimeout(() => finish(hasProcessExited(child)), timeout);
    // Close the small race between the initial state check and listener setup.
    if (hasProcessExited(child)) finish(true);
  });
}

function processGroupExists(child) {
  if (process.platform === 'win32' || !Number.isInteger(child?.pid)) return false;
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function signalProcessGroup(child, signal) {
  if (process.platform === 'win32' || !Number.isInteger(child?.pid)) return false;
  try {
    process.kill(-child.pid, signal);
    return true;
  } catch (_) {
    return false;
  }
}

async function terminateProcess(child, {
  platform = process.platform,
  runTaskkill = spawnSync,
} = {}) {
  if (!child) return;

  if (platform === 'win32' && Number.isInteger(child.pid)) {
    // child.kill() only targets the Chromium launcher on Windows. taskkill /T
    // is required to terminate renderer, GPU and utility descendants as well.
    // Chromium may have shut down normally before its test cleanup runs.
    if (hasProcessExited(child)) return;

    const result = runTaskkill('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      encoding: 'utf8',
      stdio: 'pipe',
      timeout: 7000,
      windowsHide: true,
    });
    if (result?.error || result?.status !== 0) {
      // The process can exit between the check above and taskkill starting.
      // Treat that race as successful cleanup instead of masking the test result.
      if (hasProcessExited(child)) return;
      const output = [result?.stdout, result?.stderr]
        .map(value => String(value ?? '').trim())
        .filter(Boolean)
        .join('\n')
        .slice(-2000);
      const detail = result?.error?.message ||
        `taskkill exited with status ${result?.status ?? 'unknown'}${output ? `:\\n${output}` : ''}`;
      throw new Error(`Unable to terminate the Chromium process tree on Windows: ${detail}.`);
    }
    if (!await waitForProcessExit(child, 5000)) {
      if (hasProcessExited(child)) return;
      throw new Error(`taskkill reported success but Chromium process ${child.pid} did not exit.`);
    }
    return;
  }

  const hasProcessGroup = platform !== 'win32' && Number.isInteger(child.pid);
  if (hasProcessExited(child)) {
    // Chromium can exit its launcher process before all renderer/utility
    // descendants. A completed leader does not imply an empty process group.
    if (hasProcessGroup && processGroupExists(child)) signalProcessGroup(child, 'SIGKILL');
    return;
  }

  signalProcess(child, 'SIGTERM');
  const exited = await waitForProcessExit(child, 1000);

  if (hasProcessGroup) {
    // Descendants inherit stderr, so kill any group members left after the
    // leader exits; otherwise they can keep Node's child-process pipe open.
    if (processGroupExists(child)) signalProcessGroup(child, 'SIGKILL');
    if (!exited && !hasProcessExited(child)) await waitForProcessExit(child, 5000);
    return;
  }

  if (!exited) {
    signalProcess(child, 'SIGKILL');
    await waitForProcessExit(child, 5000);
  }
}

function extractBody(html) {
  const match = html.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i);
  if (!match) throw new Error('Application HTML has no body element.');
  return match[1];
}

function stripExternalScriptElements(body) {
  return body.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, element => {
    const openingTag = element.match(/^<script\b[^>]*>/i)?.[0] || '';
    return parseAttributes(openingTag).has('src') ? '' : element;
  });
}

function escapeScript(source) {
  return source.replace(/<\/script/gi, '<\\/script');
}

function escapeHtmlText(source) {
  return String(source).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function parseAttributes(tag) {
  const attributes = new Map();
  const attributePattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  const content = tag.replace(/^<[a-z][a-z0-9:-]*/i, '').replace(/\/?\s*>$/, '');
  let match;
  while ((match = attributePattern.exec(content))) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    attributes.set(name, value);
  }
  return attributes;
}

function getLocalScriptFiles(html) {
  const files = [];
  for (const match of html.matchAll(/<script\b[^>]*>/gi)) {
    const attributes = parseAttributes(match[0]);
    const source = attributes.get('src');
    if (!source) continue;
    let decodedPath;
    try {
      decodedPath = decodeURIComponent(source.split(/[?#]/, 1)[0]);
    } catch (_) {
      throw new Error(`Invalid application script URL encoding: ${source}`);
    }
    if (!decodedPath || decodedPath.startsWith('/') || decodedPath.includes('\\') || decodedPath.split('/').some(segment => segment === '..')) {
      throw new Error(`Invalid application script path: ${source}`);
    }
    const url = new URL(source, 'http://paint.local/index.html');
    if (url.origin !== 'http://paint.local' || !url.pathname.startsWith('/')) {
      throw new Error(`Browser test document cannot load an external script: ${source}`);
    }
    const filename = decodeURIComponent(url.pathname.slice(1));
    if (!filename || filename.split('/').some(segment => segment === '.' || segment === '..' || segment.includes('\\'))) {
      throw new Error(`Invalid application script path: ${source}`);
    }
    files.push(filename);
  }
  if (!files.length) throw new Error('Application HTML has no external JavaScript entry points.');
  if (new Set(files).size !== files.length) throw new Error('Application HTML contains duplicate external JavaScript entry points.');
  return files;
}

function replaceExactlyOnce(source, search, replacement, label) {
  const first = source.indexOf(search);
  if (first < 0) throw new Error(`Browser test setup could not locate the expected ${label} source expression.`);
  if (source.indexOf(search, first + search.length) >= 0) {
    throw new Error(`Browser test setup found more than one ${label} source expression.`);
  }
  return source.slice(0, first) + replacement + source.slice(first + search.length);
}

function buildBrowserDocumentDetails(root) {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  const title = titleMatch ? escapeHtmlText(titleMatch[1].replace(/\s+/g, ' ').trim()) : 'Paint';
  const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
  const iconDirectory = path.join(root, 'icons');
  const iconDataUrls = {};
  for (const filename of fs.readdirSync(iconDirectory).sort()) {
    if (!filename.endsWith('.svg')) continue;
    const name = filename.slice(0, -4);
    iconDataUrls[name] = `data:image/svg+xml;base64,${fs.readFileSync(path.join(iconDirectory, filename)).toString('base64')}`;
  }

  const scriptFiles = getLocalScriptFiles(html);
  const coverageSources = {};
  const scripts = scriptFiles.map(filename => {
    const absolutePath = path.resolve(root, filename);
    const relativePath = path.relative(root, absolutePath);
    if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) throw new Error(`Application script escapes the project root: ${filename}`);
    let source = fs.readFileSync(absolutePath, 'utf8');
    if (filename === 'js/ui/accessibility.js') {
      source = replaceExactlyOnce(
        source,
        'const src = `./icons/${encodeURIComponent(name)}.svg`;',
        'const src = window.__paintTestIconUrls[name];',
        'icon resource lookup',
      );
    }
    const escapedSource = escapeScript(source);
    const coverageUrl = `paint-app/${filename.replace(/\\/g, '/')}`;
    coverageSources[coverageUrl] = source;
    // Keep one classic script element per source file, matching index.html's
    // actual execution model and giving V8 a stable per-module coverage URL.
    return `<script>\n${escapedSource}\n//# sourceURL=${coverageUrl}\n</script>`;
  }).join('\n');

  const body = stripExternalScriptElements(extractBody(html));
  const document = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${css}</style>
</head>
<body>
${body}
<script>
window.__paintTestIconUrls = new Proxy(${JSON.stringify(iconDataUrls)}, {
  get(target, name) {
    if (typeof name === 'string' && !Object.prototype.hasOwnProperty.call(target, name)) throw new Error('Missing local icon resource: ' + name);
    return Reflect.get(target, name);
  }
});
</script>
${scripts}
<script>
window.__paintTestSupport = Object.freeze({
  drawSelection(ctx) {
    drawSelectionStatic(ctx);
    drawSelectionAnts(ctx);
  },
});
</script>
</body>
</html>`;
  return { document, coverageSources, scriptFiles };
}

function buildBrowserDocument(root) {
  return buildBrowserDocumentDetails(root).document;
}

class ChromiumSession {
  constructor(child, websocket, profileDirectory) {
    this.process = child;
    this.websocket = websocket;
    this.profileDirectory = profileDirectory;
    this.nextId = 0;
    this.pending = new Map();
    this.runtimeErrors = [];
    this.consoleErrors = [];
    this.networkRequests = [];
    this.networkFailures = [];
    this.requestUrls = new Map();
    this.applicationDocument = null;
    this.resetCount = 0;
    this.downloads = [];
    this.acceptDialogs = false;
    this.dialogs = [];
    this.closed = false;
    this.mouseButtons = new Set();
    this.mousePosition = null;
    this.coverageStarted = false;
    this.coverageSnapshots = [];
    this.coverageSources = {};

    websocket.addEventListener('message', event => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch (_) {
        return;
      }
      if (message.id && this.pending.has(message.id)) {
        const pending = this.pending.get(message.id);
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(message.error.message || 'Chrome DevTools command failed.'));
        else pending.resolve(message.result || {});
        return;
      }
      if (message.method === 'Runtime.exceptionThrown') {
        const details = message.params.exceptionDetails || {};
        const description = details.exception?.description || details.text || 'Uncaught browser exception.';
        const location = details.url
          ? `${details.url}:${(details.lineNumber ?? 0) + 1}:${(details.columnNumber ?? 0) + 1}`
          : '';
        this.runtimeErrors.push(location ? `${description} (${location})` : description);
      }
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
        const text = (message.params.args || []).map(argument => argument.value ?? argument.description ?? '').join(' ');
        const frame = message.params.stackTrace?.callFrames?.[0];
        const location = frame?.url
          ? `${frame.url}:${(frame.lineNumber ?? 0) + 1}:${(frame.columnNumber ?? 0) + 1}`
          : '';
        const description = text || 'console.error called';
        this.consoleErrors.push(location ? `${description} (${location})` : description);
      }
      if (message.method === 'Network.requestWillBeSent') {
        const request = message.params.request || {};
        const entry = {
          url: request.url || '',
          method: request.method || 'GET',
          type: message.params.type || 'Other',
        };
        this.networkRequests.push(entry);
        this.requestUrls.set(message.params.requestId, entry);
      }
      if (message.method === 'Network.webSocketCreated') {
        const entry = {
          url: message.params.url || '',
          method: 'GET',
          type: 'WebSocket',
        };
        this.networkRequests.push(entry);
        this.requestUrls.set(message.params.requestId, entry);
      }
      if (message.method === 'Network.loadingFinished') {
        this.requestUrls.delete(message.params.requestId);
      }
      if (message.method === 'Network.webSocketClosed') {
        this.requestUrls.delete(message.params.requestId);
      }
      if (message.method === 'Network.loadingFailed') {
        const requestId = message.params.requestId;
        const request = this.requestUrls.get(requestId);
        this.networkFailures.push({
          ...(request || { url: '', method: 'GET', type: 'Other' }),
          requestId,
          errorText: message.params.errorText || 'Network request failed.',
          canceled: message.params.canceled === true,
          blockedReason: message.params.blockedReason || null,
          corsErrorStatus: message.params.corsErrorStatus || null,
        });
        this.requestUrls.delete(requestId);
      }
      if (message.method === 'Page.javascriptDialogOpening') {
        this.dialogs.push(message.params);
        if (this.acceptDialogs) this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      }
      if (message.method === 'Browser.downloadWillBegin') this.downloads.push({ ...message.params, state: 'inProgress' });
      if (message.method === 'Browser.downloadProgress') {
        const download = this.downloads.find(item => item.guid === message.params.guid);
        if (download) Object.assign(download, message.params);
      }
    });

    websocket.addEventListener('close', () => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error('Chromium DevTools connection closed.'));
      }
      this.pending.clear();
    });
  }

  static async launch(root, options = {}) {
    const executable = findChromium();
    if (!executable) throw new Error('Chromium is required for browser integration tests. Install Chromium or set CHROMIUM_BIN to its executable.');

    const profileDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-browser-tests-'));
    let child = null;
    let spawnError = null;
    let websocket = null;
    let chromiumStderr = '';

    try {
      child = spawn(executable, [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        '--disable-background-networking',
        '--disable-extensions',
        '--no-first-run',
        '--no-default-browser-check',
        '--remote-debugging-address=127.0.0.1',
        '--remote-debugging-port=0',
        '--remote-allow-origins=*',
        `--user-data-dir=${profileDirectory}`,
        // Start from a blank target so CDP can be attached before the real
        // file:// navigation and can report managed-policy blocks precisely.
        'about:blank',
      ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
      child.once('error', error => {
        spawnError = error;
      });
      child.stderr?.on('data', chunk => {
        chromiumStderr = (chromiumStderr + chunk.toString()).slice(-12000);
      });

      const portFile = path.join(profileDirectory, 'DevToolsActivePort');
      const port = await waitForDevToolsPort(portFile, {
        shouldAbort: () => Boolean(spawnError) || child.exitCode !== null,
      });
      if (!port) {
        if (spawnError) throw new Error(`Unable to start Chromium: ${spawnError.message}`);
        if (child.exitCode !== null) throw new Error(`Chromium exited with code ${child.exitCode}.${chromiumStderr ? `\n${chromiumStderr}` : ''}`);
        throw new Error(`Chromium did not expose its DevTools endpoint.${chromiumStderr ? `\n${chromiumStderr}` : ''}`);
      }
      let targets;
      let lastTargetError = null;
      for (let attempt = 0; attempt < 40; attempt++) {
        try {
          targets = await fetchDevToolsJson(`http://127.0.0.1:${port}/json/list`, { timeoutMs: 300 });
          if (targets?.some(target => target.type === 'page')) break;
        } catch (error) {
          lastTargetError = error;
        }
        await delay(50);
      }
      const page = targets?.find(target => target.type === 'page');
      if (!page?.webSocketDebuggerUrl) {
        const targetError = lastTargetError ? `\nLast DevTools endpoint error: ${lastTargetError.message}` : '';
        throw new Error(`Chromium did not create a page target.${targetError}${chromiumStderr ? `\n${chromiumStderr}` : ''}`);
      }

      websocket = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out connecting to Chromium DevTools.${chromiumStderr ? `\n${chromiumStderr}` : ''}`)), 7000);
        websocket.addEventListener('open', () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
        websocket.addEventListener('error', () => {
          clearTimeout(timer);
          reject(new Error(`Unable to connect to Chromium DevTools.${chromiumStderr ? `\n${chromiumStderr}` : ''}`));
        }, { once: true });
      });

      const session = new ChromiumSession(child, websocket, profileDirectory);
      session.getChromiumStderr = () => chromiumStderr;
      await session.send('Page.enable');
      await session.send('Runtime.enable');
      await session.send('Network.enable');
      await session.send('Network.setBlockedURLs', {
        urls: ['http://*', 'https://*', 'ws://*', 'wss://*'],
      });
      await session.send('Emulation.setDeviceMetricsOverride', {
        width: options.width || 1100,
        height: options.height || 820,
        deviceScaleFactor: options.deviceScaleFactor || 1,
        mobile: false,
      });

      if (options.coverage === true) await session.startCoverage();

      if (options.openFile === true) {
        const fileUrl = pathToFileURL(path.resolve(root, 'index.html')).href;
        session.applicationUrl = fileUrl;
        const sourceHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
        for (const filename of getLocalScriptFiles(sourceHtml)) {
          const absolutePath = path.resolve(root, filename);
          session.coverageSources[pathToFileURL(absolutePath).href] = fs.readFileSync(absolutePath, 'utf8');
        }
        const navigation = await session.send('Page.navigate', { url: fileUrl }, 20000);
        if (/ERR_BLOCKED_BY_ADMINISTRATOR/i.test(navigation.errorText || '')) {
          throw new FileProtocolBlockedError(fileUrl, navigation.errorText);
        }
        try {
          await session.waitFor(`location.href === ${JSON.stringify(fileUrl)} && document.readyState === "complete"`, 15000);
        } catch (error) {
          const page = await session.evaluate(`({ href: location.href, title: document.title, text: document.body?.innerText || '' })`).catch(() => null);
          const policyMessage = /file links are blocked|organization.*doesn.t allow you to view this site/i.test(page?.text || '');
          if (policyMessage || /ERR_BLOCKED_BY_ADMINISTRATOR/i.test(navigation.errorText || '')) {
            throw new FileProtocolBlockedError(fileUrl, page?.text?.replace(/\s+/g, ' ').trim() || navigation.errorText || 'Chromium policy blocked file:// navigation.');
          }
          throw new Error(`Chromium could not load the real application file ${fileUrl}.${navigation.errorText ? `\nNavigation error: ${navigation.errorText}` : ''}\n${error.message}`);
        }
        session.openedFromFile = true;
      } else {
        const browserDocument = buildBrowserDocumentDetails(root);
        session.applicationDocument = browserDocument.document;
        session.coverageSources = browserDocument.coverageSources;
        const result = await session.evaluate(`(() => {
          document.open();
          document.write(${JSON.stringify(session.applicationDocument)});
          document.close();
          return true;
        })()`, { timeout: 20000 });
        if (result !== true) throw new Error('Application document did not initialize.');
      }
      await session.waitFor('typeof state === "object" && state.layers.length === 1 && viewCanvas.width > 0', 20000);
      await session.focusPage();
      await delay(100);
      return session;
    } catch (error) {
      if (websocket) {
        try {
          websocket.close();
        } catch (_) {}
      }
      const cleanupErrors = [];
      try {
        await terminateProcess(child);
      } catch (cleanupError) {
        cleanupErrors.push(`Chromium process cleanup failed: ${cleanupError.message}`);
      }
      try {
        fs.rmSync(profileDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch (cleanupError) {
        cleanupErrors.push(`Temporary profile cleanup failed: ${cleanupError.message}`);
      }
      if (cleanupErrors.length) error.message = `${error.message}\n${cleanupErrors.join('\n')}`;
      throw error;
    }
  }

  send(method, params = {}, timeout = 10000) {
    if (this.closed) return Promise.reject(new Error('Chromium session is closed.'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for DevTools command: ${method}`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.websocket.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  async evaluate(expression, options = {}) {
    const { timeout = 35000, ...protocolOptions } = options;
    if (Object.prototype.hasOwnProperty.call(protocolOptions, 'userGesture')) {
      throw new Error('Synthetic user activation is disabled. Use browser.click() or browser.press().');
    }
    const response = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      ...protocolOptions,
      userGesture: false,
    }, timeout);
    if (response.exceptionDetails) {
      const description = response.exceptionDetails.exception?.description || response.exceptionDetails.text;
      throw new Error(description || 'Browser evaluation failed.');
    }
    const result = response.result;
    if (result?.subtype === 'error') throw new Error(result.description || 'Browser returned an error.');
    return result?.value;
  }

  clearDiagnostics() {
    this.runtimeErrors.length = 0;
    this.consoleErrors.length = 0;
    this.networkRequests.length = 0;
    this.networkFailures.length = 0;
    this.dialogs.length = 0;
    this.downloads.length = 0;
    this.requestUrls.clear();
  }

  externalRequests() {
    return this.networkRequests.filter(request => /^(?:https?|wss?|ftp):\/\//i.test(request.url));
  }

  unexpectedNetworkFailures({ since = 0, includeCanceled = false } = {}) {
    return this.networkFailures.slice(since).filter(failure => {
      if (includeCanceled) return true;
      return !failure.canceled && !/^ERR_(?:ABORTED|CANCELED)$/i.test(failure.errorText || '');
    });
  }

  assertNoExternalRequests() {
    const requests = this.externalRequests();
    if (requests.length) {
      throw new Error(`The offline application attempted external network access (${requests.length} request(s)):\n${JSON.stringify(requests, null, 2)}`);
    }
    return true;
  }

  assertNoNetworkFailures(options = {}) {
    const failures = this.unexpectedNetworkFailures(options);
    if (failures.length) {
      throw new Error(`The browser reported ${failures.length} unexpected network failure(s):\n${JSON.stringify(failures, null, 2)}`);
    }
    return true;
  }

  async captureFailureArtifacts(projectRoot, {
    testName,
    error,
    metadata = {},
    outputDirectory = path.join('test-results', 'failures'),
  }) {
    const captureErrors = [];
    let screenshot = null;
    let pageSnapshot = null;
    let browserVersion = null;

    try {
      const response = await this.send('Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: false,
      }, 8000);
      if (typeof response.data === 'string' && response.data.length) screenshot = Buffer.from(response.data, 'base64');
      else captureErrors.push('Chromium returned an empty screenshot.');
    } catch (captureError) {
      captureErrors.push(`Screenshot capture failed: ${captureError.message}`);
    }

    try {
      pageSnapshot = await this.evaluate(`(() => {
        const active = document.activeElement;
        let app = null;
        try {
          if (typeof state === 'object' && state) {
            app = {
              canvasWidth: state.canvasW ?? null,
              canvasHeight: state.canvasH ?? null,
              layerCount: Array.isArray(state.layers) ? state.layers.length : null,
              activeLayerId: state.activeLayerId ?? null,
              tool: state.tool ?? null,
              historyIndex: state.historyIndex ?? null,
            };
          }
        } catch (_) {}
        const html = document.documentElement?.outerHTML || '';
        return {
          url: location.href,
          title: document.title,
          readyState: document.readyState,
          viewport: {
            width: innerWidth,
            height: innerHeight,
            devicePixelRatio,
          },
          scroll: { x: scrollX, y: scrollY },
          activeElement: active ? {
            tagName: active.tagName,
            id: active.id || null,
            role: active.getAttribute('role'),
            ariaLabel: active.getAttribute('aria-label'),
            name: active.getAttribute('name'),
            text: (active.innerText || active.textContent || '').trim().slice(0, 500),
          } : null,
          bodyText: (document.body?.innerText || '').slice(0, 30000),
          html: html.slice(0, 750000),
          htmlTruncated: html.length > 750000,
          app,
        };
      })()`, { timeout: 7000 });
    } catch (captureError) {
      captureErrors.push(`Page state capture failed: ${captureError.message}`);
    }

    try {
      browserVersion = await this.send('Browser.getVersion', {}, 3000);
    } catch (captureError) {
      captureErrors.push(`Browser version lookup failed: ${captureError.message}`);
    }

    const diagnostics = {
      runtimeErrors: this.runtimeErrors.slice(-100),
      consoleErrors: this.consoleErrors.slice(-100),
      networkRequests: this.networkRequests.slice(-200),
      networkFailures: this.networkFailures.slice(-200),
      externalRequests: this.externalRequests().slice(-100),
      inFlightRequests: [...this.requestUrls.entries()].slice(-100).map(([requestId, request]) => ({ requestId, ...request })),
      dialogs: this.dialogs.slice(-50),
      downloads: this.downloads.slice(-50),
      mouseButtonsPressed: [...this.mouseButtons],
      mousePosition: this.mousePosition,
      browserVersion,
    };

    return writeFailureArtifacts(projectRoot, {
      testName,
      error,
      metadata: {
        nodeVersion: process.version,
        platform: process.platform,
        architecture: process.arch,
        applicationUrl: this.applicationUrl || null,
        openedFromFile: this.openedFromFile === true,
        resetCount: this.resetCount,
        ...metadata,
      },
      pageSnapshot,
      screenshot,
      diagnostics,
      captureErrors,
      chromiumStderr: this.getChromiumStderr?.() || '',
      outputDirectory,
    });
  }

  diagnosticsSummary() {
    const sections = [];
    if (this.runtimeErrors.length) sections.push(`Uncaught exceptions:\n${this.runtimeErrors.join('\n')}`);
    if (this.consoleErrors.length) sections.push(`Console errors:\n${this.consoleErrors.join('\n')}`);
    const external = this.externalRequests();
    if (external.length) sections.push(`External requests:\n${JSON.stringify(external, null, 2)}`);
    const failures = this.unexpectedNetworkFailures();
    if (failures.length) sections.push(`Network failures:\n${JSON.stringify(failures, null, 2)}`);
    if (this.requestUrls.size) {
      sections.push(`Requests still in flight:\n${JSON.stringify([...this.requestUrls.entries()].map(([requestId, request]) => ({ requestId, ...request })), null, 2)}`);
    }
    if (this.dialogs.length) sections.push(`JavaScript dialogs:\n${JSON.stringify(this.dialogs, null, 2)}`);
    return sections.join('\n\n');
  }

  async startCoverage() {
    if (this.coverageStarted) return false;
    await this.send('Profiler.enable');
    await this.send('Profiler.startPreciseCoverage', {
      callCount: false,
      detailed: true,
      allowTriggeredUpdates: false,
    });
    this.coverageStarted = true;
    return true;
  }

  async takeCoverage() {
    if (!this.coverageStarted) return [];
    const response = await this.send('Profiler.takePreciseCoverage', {}, 15000);
    const scripts = Array.isArray(response.result) ? response.result : [];
    this.coverageSnapshots.push(...scripts);
    return scripts;
  }

  async stopCoverage() {
    if (!this.coverageStarted) {
      return { scripts: this.coverageSnapshots.slice(), sources: { ...this.coverageSources } };
    }
    let stopError = null;
    try {
      await this.takeCoverage();
    } catch (error) {
      stopError = error;
    }
    try {
      await this.send('Profiler.stopPreciseCoverage');
    } catch (error) {
      stopError ||= error;
    }
    try {
      await this.send('Profiler.disable');
    } catch (error) {
      stopError ||= error;
    }
    this.coverageStarted = false;
    if (stopError) throw stopError;
    return { scripts: this.coverageSnapshots.slice(), sources: { ...this.coverageSources } };
  }

  async focusPage({ attempts = 4, timeoutPerAttempt = 1500, retryDelay = 50 } = {}) {
    if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > 10) {
      throw new RangeError('Chromium focus attempts must be an integer between 1 and 10.');
    }
    if (!Number.isFinite(timeoutPerAttempt) || timeoutPerAttempt < 1 || timeoutPerAttempt > 10000) {
      throw new RangeError('Chromium focus timeout must be between 1 and 10000 milliseconds.');
    }
    if (!Number.isFinite(retryDelay) || retryDelay < 0 || retryDelay > 1000) {
      throw new RangeError('Chromium focus retry delay must be between 0 and 1000 milliseconds.');
    }

    let lastError = null;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        await this.send('Page.bringToFront');
        await this.waitFor('document.hasFocus() === true', timeoutPerAttempt);
        return true;
      } catch (error) {
        lastError = error;
        if (attempt < attempts && retryDelay > 0) await delay(retryDelay * attempt);
      }
    }

    const pageState = await this.evaluate(
      '({ hasFocus: document.hasFocus(), visibilityState: document.visibilityState })',
    ).catch(() => null);
    const detail = pageState
      ? ` Final page state: ${JSON.stringify(pageState)}.`
      : '';
    throw new Error(
      `Chromium application page did not receive focus after ${attempts} attempts.${detail}`,
      lastError ? { cause: lastError } : undefined,
    );
  }

  async resetApplication() {
    if (this.coverageStarted) await this.takeCoverage();
    if (!this.applicationDocument) throw new Error('This Chromium session has no application document to reset.');
    await this.releaseAllMouseButtons();
    const resetUrl = `about:blank?paint-test-reset=${++this.resetCount}`;
    this.acceptDialogs = true;
    try {
      await this.send('Page.navigate', { url: resetUrl });
      // Precise V8 coverage can leave Chromium's renderer temporarily busy after a
      // large sparse operation. Keep the reset bounded, but allow that renderer to
      // finish before declaring the DevTools session unresponsive.
      await this.waitFor(`location.href === ${JSON.stringify(resetUrl)} && document.readyState === "complete"`, 30000);
    } finally {
      this.acceptDialogs = false;
    }
    this.clearDiagnostics();
    const storageCleared = await this.evaluate(`(() => {
      for (const name of ['localStorage', 'sessionStorage']) {
        try { window[name]?.clear(); } catch (_) {}
      }
      return true;
    })()`);
    if (storageCleared !== true) throw new Error('The isolated application storage could not be cleared.');
    const written = await this.evaluate(`(() => {
      document.open();
      document.write(${JSON.stringify(this.applicationDocument)});
      document.close();
      return true;
    })()`, { timeout: 20000 });
    if (written !== true) throw new Error('The isolated application document could not be restored.');
    await this.waitFor('typeof state === "object" && state.layers.length === 1 && viewCanvas.width > 0', 20000);
    await this.focusPage();
    await delay(30);
  }

  async waitFor(expression, timeout = 5000) {
    if (!Number.isFinite(timeout) || timeout < 0) throw new RangeError('Browser wait timeout must be a non-negative finite number.');
    const deadline = Date.now() + timeout;
    let lastError = null;
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      try {
        if (await this.evaluate(expression, { timeout: Math.max(1, Math.min(15000, Math.ceil(remaining))) })) return true;
      } catch (error) {
        lastError = error;
      }
      const sleepFor = deadline - Date.now();
      if (sleepFor <= 0) break;
      await delay(Math.min(30, sleepFor));
    }
    const diagnostics = [
      this.diagnosticsSummary(),
      lastError ? `Last evaluation error: ${lastError.message}` : '',
    ].filter(Boolean).join('\n\n');
    throw new Error(`Browser condition was not met: ${expression}${diagnostics ? `\n${diagnostics}` : ''}`);
  }

  async elementPoint(selector, { xRatio = 0.5, yRatio = 0.5 } = {}) {
    if (typeof selector !== 'string' || !selector.trim()) throw new TypeError('A non-empty CSS selector is required.');
    if (![xRatio, yRatio].every(Number.isFinite) || xRatio < 0 || xRatio > 1 || yRatio < 0 || yRatio > 1) {
      throw new TypeError('Element point ratios must be finite values between 0 and 1.');
    }
    return this.evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) throw new Error('Element not found: ' + ${JSON.stringify(selector)});
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) throw new Error('Element has no visible area: ' + ${JSON.stringify(selector)});
      return { x: rect.left + rect.width * ${xRatio}, y: rect.top + rect.height * ${yRatio} };
    })()`);
  }

  mouseButtonsMask() {
    let mask = 0;
    for (const button of this.mouseButtons) mask |= CDP_MOUSE_BUTTONS[button];
    return mask;
  }

  async mouseMove(x, y, { steps = 1, intervalMs = 0, modifiers = 0 } = {}) {
    validateMousePoint(x, y);
    if (!Number.isInteger(steps) || steps < 1 || steps > 500) {
      throw new RangeError('Chromium mouse movement steps must be an integer between 1 and 500.');
    }
    if (!Number.isFinite(intervalMs) || intervalMs < 0 || intervalMs > 1000) {
      throw new RangeError('Chromium mouse movement interval must be between 0 and 1000 milliseconds.');
    }
    if (!Number.isInteger(modifiers) || modifiers < 0) throw new TypeError('Chromium mouse modifiers must be a non-negative integer bitmask.');
    const start = this.mousePosition || { x, y };
    for (let index = 1; index <= steps; index++) {
      const progress = index / steps;
      const point = {
        x: start.x + (x - start.x) * progress,
        y: start.y + (y - start.y) * progress,
      };
      await this.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        ...point,
        button: this.mouseButtons.values().next().value || 'none',
        buttons: this.mouseButtonsMask(),
        modifiers,
      });
      this.mousePosition = point;
      if (intervalMs > 0 && index < steps) await delay(intervalMs);
    }
  }

  async mouseDown(x, y, { button = 'left', clickCount = 1, modifiers = 0 } = {}) {
    validateMousePoint(x, y);
    validateMouseButton(button);
    if (!Number.isInteger(clickCount) || clickCount < 1) throw new TypeError('Mouse clickCount must be a positive integer.');
    if (this.mouseButtons.has(button)) throw new Error(`Mouse button ${button} is already pressed.`);
    if (!Number.isInteger(modifiers) || modifiers < 0) throw new TypeError('Chromium mouse modifiers must be a non-negative integer bitmask.');
    await this.mouseMove(x, y, { modifiers });
    const nextMask = this.mouseButtonsMask() | CDP_MOUSE_BUTTONS[button];
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed', x, y, button, buttons: nextMask, clickCount, modifiers,
    });
    this.mouseButtons.add(button);
    this.mousePosition = { x, y };
  }

  async mouseUp(x = this.mousePosition?.x, y = this.mousePosition?.y, { button = 'left', clickCount = 1, modifiers = 0 } = {}) {
    validateMousePoint(x, y);
    validateMouseButton(button);
    if (!this.mouseButtons.has(button)) throw new Error(`Mouse button ${button} is not currently pressed.`);
    if (!Number.isInteger(clickCount) || clickCount < 1) throw new TypeError('Mouse clickCount must be a positive integer.');
    if (!Number.isInteger(modifiers) || modifiers < 0) throw new TypeError('Chromium mouse modifiers must be a non-negative integer bitmask.');
    const nextMask = this.mouseButtonsMask() & ~CDP_MOUSE_BUTTONS[button];
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased', x, y, button, buttons: nextMask, clickCount, modifiers,
    });
    this.mouseButtons.delete(button);
    this.mousePosition = { x, y };
  }

  async mouseClick(x, y, { button = 'left', clickCount = 1, modifiers = 0 } = {}) {
    await this.mouseDown(x, y, { button, clickCount, modifiers });
    try {
      await this.mouseUp(x, y, { button, clickCount, modifiers });
    } catch (error) {
      if (this.mouseButtons.has(button)) {
        try { await this.mouseUp(x, y, { button, clickCount, modifiers }); } catch (_) {}
      }
      throw error;
    }
    await delay(30);
  }

  async releaseAllMouseButtons() {
    const point = this.mousePosition || { x: 0, y: 0 };
    const buttons = [...this.mouseButtons].reverse();
    const errors = [];
    for (const button of buttons) {
      try {
        await this.mouseUp(point.x, point.y, { button });
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) {
      throw new AggregateError(errors, 'Unable to release every pressed Chromium mouse button.');
    }
    return true;
  }

  async mouseDrag(start, end, { button = 'left', steps = 8, intervalMs = 8, modifiers = 0 } = {}) {
    validateMousePoint(start?.x, start?.y);
    validateMousePoint(end?.x, end?.y);
    validateMouseButton(button);
    if (!Number.isInteger(steps) || steps < 1 || steps > 500) {
      throw new RangeError('Chromium mouse drag steps must be an integer between 1 and 500.');
    }
    await this.mouseDown(start.x, start.y, { button, modifiers });
    try {
      await this.mouseMove(end.x, end.y, { steps, intervalMs, modifiers });
    } finally {
      if (this.mouseButtons.has(button)) {
        await this.mouseUp(this.mousePosition?.x ?? start.x, this.mousePosition?.y ?? start.y, { button, modifiers });
      }
    }
    await delay(30);
  }

  async move(selector) {
    const point = await this.elementPoint(selector);
    await this.mouseMove(point.x, point.y);
    await delay(30);
  }

  async click(selector) {
    const point = await this.elementPoint(selector);
    await this.mouseClick(point.x, point.y);
    await delay(10);
  }

  async press(key, code, virtualKeyCode, modifiers = 0) {
    const parameters = { key, code, windowsVirtualKeyCode: virtualKeyCode, nativeVirtualKeyCode: virtualKeyCode, modifiers };
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', ...parameters });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...parameters });
    await delay(30);
  }

  async insertText(text) {
    await this.send('Input.insertText', { text });
    await delay(30);
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Chromium session closed.'));
    }
    this.pending.clear();
    try {
      this.websocket.close();
    } catch (_) {}

    let closeError = null;
    try {
      await terminateProcess(this.process);
    } catch (error) {
      closeError = error;
    } finally {
      await delay(80);
      try {
        fs.rmSync(this.profileDirectory, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 100,
        });
      } catch (error) {
        closeError ||= new Error(`Unable to remove temporary Chromium profile ${this.profileDirectory}: ${error.message}`);
      }
      this.requestUrls.clear();
    }
    if (closeError) throw closeError;
  }
}

module.exports = { ChromiumSession, FileProtocolBlockedError, findChromium, fetchDevToolsJson, waitForDevToolsPort, terminateProcess, buildBrowserDocument, buildBrowserDocumentDetails, getLocalScriptFiles };
