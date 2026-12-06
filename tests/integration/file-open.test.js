'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { ChromiumSession, FileProtocolBlockedError } = require('../support/chromium');
const { writeFailureArtifacts } = require('../support/failure-artifacts');
const { clearCoverageCapture, saveCoverageCapture } = require('../support/coverage');

const root = path.resolve(__dirname, '../..');
const entryPoint = path.join(root, 'index.html');
const importFixture = path.join(__dirname, '../fixtures/file-open-import.png');
const expectedEntryUrl = pathToFileURL(entryPoint).href;
const collectCoverage = process.env.PAINT_TEST_COVERAGE === '1';

function isPathInside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function assertLocalFileRequests(browser) {
  const fileRequests = browser.networkRequests.filter(request => request.url.startsWith('file://'));
  assert.ok(fileRequests.some(request => request.url === expectedEntryUrl), 'Chromium must request the original index.html file.');
  assert.ok(fileRequests.some(request => new URL(request.url).pathname.endsWith('/styles.css')), 'Chromium must load styles.css as a real local resource.');
  assert.ok(fileRequests.some(request => new URL(request.url).pathname.endsWith('/icons/brush.svg') || new URL(request.url).pathname.endsWith('/icons/stylus.svg')), 'Chromium must load a real SVG icon from the icons directory.');

  for (const request of fileRequests) {
    const requestedPath = fileURLToPath(request.url);
    assert.ok(isPathInside(root, requestedPath), `A local browser request escaped the project directory: ${request.url}`);
    assert.ok(fs.existsSync(requestedPath), `Chromium requested a missing local resource: ${request.url}`);
  }

  const failedLocalRequests = browser.networkFailures.filter(failure => failure.url.startsWith('file://') && !failure.canceled);
  assert.deepEqual(failedLocalRequests, [], 'All local HTML, CSS, JavaScript and image resources must load successfully.');
}

async function installImageFile(browser) {
  const fixtureBase64 = fs.readFileSync(importFixture).toString('base64');
  const result = await browser.evaluate(`(() => {
    const input = document.querySelector('#fileOpen');
    window.__fileOpenChange = null;
    input.addEventListener('change', event => {
      const selectedFile = event.target.files?.[0] || null;
      window.__fileOpenChange = {
        fileCount: event.target.files?.length || 0,
        name: selectedFile?.name || null,
        type: selectedFile?.type || null,
        changeCount: (window.__fileOpenChange?.changeCount || 0) + 1,
      };
    }, true);
    const bytes = Uint8Array.from(atob(${JSON.stringify(fixtureBase64)}), character => character.charCodeAt(0));
    const file = new File([bytes], 'file-open-import.png', { type: 'image/png' });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return {
      ...(window.__fileOpenChange || {}),
      inputClearedAfterHandling: input.files.length === 0,
    };
  })()`);
  assert.deepEqual(result, {
    fileCount: 1,
    name: 'file-open-import.png',
    type: 'image/png',
    changeCount: 1,
    inputClearedAfterHandling: true,
  }, 'The change event must expose the selected File before the application clears the input for repeat opens.');
  await browser.waitFor('state.canvasW === 3 && state.canvasH === 2 && state.layers.length === 1 && drawing === null', 15000);
}

async function drawWithRealPointerInput(browser) {
  await browser.click('#toolsGroup [data-tool="stylus"]');
  const point = await browser.evaluate(`(() => {
    const documentRect = getDocumentClientRect().documentBounds;
    const viewRect = viewCanvas.getBoundingClientRect();
    const left = Math.max(documentRect.left, viewRect.left);
    const top = Math.max(documentRect.top, viewRect.top);
    const right = Math.min(documentRect.right, viewRect.right);
    const bottom = Math.min(documentRect.bottom, viewRect.bottom);
    if (right - left < 8 || bottom - top < 8) throw new Error('The document has no visible area for a real pointer stroke.');
    return {
      x: left + Math.min(16, (right - left) / 2),
      y: top + Math.min(16, (bottom - top) / 2),
      historyIndex: state.historyIndex,
      tool: state.tool,
    };
  })()`);
  assert.equal(point.tool, 'stylus');

  await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: point.x, y: point.y, button: 'left', buttons: 1, clickCount: 1,
  });
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved', x: point.x + 5, y: point.y + 4, button: 'left', buttons: 1,
  });
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x + 5, y: point.y + 4, button: 'left', buttons: 0, clickCount: 1,
  });
  await browser.waitFor(`drawing === null && state.historyIndex > ${point.historyIndex}`, 12000);
}

async function exportPngThroughNativeFilePicker(browser) {
  const result = await browser.evaluate(`(async () => {
    const pickerDescriptor = Object.getOwnPropertyDescriptor(window, 'showSaveFilePicker');
    const savedCallbackDescriptor = Object.getOwnPropertyDescriptor(window, 'onTestFileSaved');
    let saved = null;
    window.onTestFileSaved = (blob, filename, options) => { saved = { blob, filename, options }; };
    window.showSaveFilePicker = async options => ({
      name: options?.suggestedName || 'canvas.png',
      createWritable: async () => {
        const chunks = [];
        return {
          async write(chunk) { chunks.push(chunk.slice()); },
          async close() { saved = { blob: new Blob(chunks, { type: 'image/png' }), filename: options.suggestedName, options }; },
          async abort() { chunks.length = 0; },
        };
      },
    });
    try {
      await saveCanvas();
    } finally {
      if (pickerDescriptor) Object.defineProperty(window, 'showSaveFilePicker', pickerDescriptor);
      else delete window.showSaveFilePicker;
      if (savedCallbackDescriptor) Object.defineProperty(window, 'onTestFileSaved', savedCallbackDescriptor);
      else delete window.onTestFileSaved;
    }
    if (!saved?.blob) throw new Error('The PNG export did not write to the native file stream.');
    const signature = Array.from(new Uint8Array(await saved.blob.slice(0, 8).arrayBuffer()));
    const bitmap = await createImageBitmap(saved.blob);
    const dimensions = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return { filename: saved.filename, type: saved.blob.type, size: saved.blob.size, signature, ...dimensions };
  })()`);

  assert.equal(result.filename, 'canvas.png');
  assert.equal(result.type, 'image/png');
  assert.ok(result.size > 40, 'The exported PNG must contain image data.');
  assert.deepEqual(result.signature, [137, 80, 78, 71, 13, 10, 26, 10], 'The export must have a valid PNG signature.');
  assert.deepEqual({ width: result.width, height: result.height }, { width: 3, height: 2 });
}


test('the unmodified application opens from file:// with local resources and remains usable offline', {
  timeout: 60000,
}, async t => {
  if (collectCoverage) clearCoverageCapture('file-open', root);
  let browser;
  try {
    browser = await ChromiumSession.launch(root, { openFile: true, width: 1100, height: 820, deviceScaleFactor: 1, coverage: collectCoverage });
  } catch (error) {
    if (error instanceof FileProtocolBlockedError || error.code === 'ERR_FILE_PROTOCOL_BLOCKED') {
      if (process.env.PAINT_TEST_REQUIRE_FILE_PROTOCOL === '1') {
        throw new Error(`This run requires real file:// support, but Chromium blocked it: ${error.message}`);
      }
      t.skip(error.message);
      return;
    }
    const artifacts = writeFailureArtifacts(root, {
      testName: 'file-open-browser-launch',
      error,
      metadata: { suite: 'file-open', phase: 'browser-launch', applicationUrl: expectedEntryUrl },
      diagnostics: {},
      captureErrors: ['A Chromium session was not available; screenshot and page state could not be captured.'],
    });
    error.message = `${error.message}\nFailure artifacts: ${artifacts.relativeDirectory}`;
    t.diagnostic(`Failure artifacts saved to ${artifacts.relativeDirectory}`);
    throw error;
  }

  try {
    await browser.waitFor(`Array.from(document.querySelectorAll('[data-icon]')).every(element => {
      const image = element.querySelector(':scope > img.icon-image');
      return image?.complete && image.naturalWidth > 0;
    })`, 8000);
    const initialPage = await browser.evaluate(`(() => ({
      href: location.href,
      protocol: location.protocol,
      readyState: document.readyState,
      title: document.title,
      stylesheetUrls: Array.from(document.styleSheets, sheet => sheet.href).filter(Boolean),
      scriptUrls: Array.from(document.scripts, script => script.src).filter(Boolean),
      iconCount: document.querySelectorAll('[data-icon]').length,
      loadedIconCount: Array.from(document.querySelectorAll('[data-icon]')).filter(element => {
        const image = element.querySelector(':scope > img.icon-image');
        return image?.complete && image.naturalWidth > 0 && image.src.startsWith('file:');
      }).length,
      canvasReady: viewCanvas.width > 0 && viewCanvas.height > 0,
      canvasCssDisplay: getComputedStyle(viewCanvas).display,
      layerCount: state.layers.length,
    }))()`);

    assert.equal(initialPage.href, expectedEntryUrl, 'Chromium must display the original index.html, not an about:blank test document.');
    assert.equal(initialPage.protocol, 'file:');
    assert.equal(initialPage.readyState, 'complete');
    assert.equal(initialPage.title, 'Paint');
    assert.ok(initialPage.stylesheetUrls.some(url => new URL(url).pathname.endsWith('/styles.css')), 'The original styles.css must be loaded by the browser.');
    assert.ok(initialPage.scriptUrls.length >= 20, 'The original page must load its separate local JavaScript files.');
    assert.ok(initialPage.scriptUrls.every(url => url.startsWith('file:')), 'Every application script must load from the local file system.');
    assert.ok(initialPage.iconCount > 0);
    assert.equal(initialPage.loadedIconCount, initialPage.iconCount, 'Every referenced SVG icon must load successfully from disk.');
    assert.equal(initialPage.canvasReady, true);
    assert.equal(initialPage.layerCount, 1);
    assert.notEqual(initialPage.canvasCssDisplay, 'none', 'The real stylesheet must visibly render the canvas.');

    assert.deepEqual(browser.runtimeErrors, [], 'The original page must initialize without uncaught JavaScript exceptions.');
    assert.deepEqual(browser.consoleErrors, [], 'The original page must initialize without console errors.');
    browser.assertNoExternalRequests();
    browser.assertNoNetworkFailures();
    assertLocalFileRequests(browser);

    await drawWithRealPointerInput(browser);
    await installImageFile(browser);
    await exportPngThroughNativeFilePicker(browser);

    browser.assertNoExternalRequests();
    browser.assertNoNetworkFailures();
    assertLocalFileRequests(browser);
    assert.deepEqual(browser.runtimeErrors, [], 'Real file:// interactions must not cause uncaught JavaScript exceptions.');
    assert.deepEqual(browser.consoleErrors, [], 'Real file:// interactions must not cause console errors.');
  } catch (error) {
    try {
      const artifacts = await browser.captureFailureArtifacts(root, {
        testName: 'the unmodified application opens from file:// with local resources and remains usable offline',
        error,
        metadata: { suite: 'file-open', phase: 'real-file-protocol', applicationUrl: expectedEntryUrl, openedFromFile: true },
      });
      error.message = `${error.message}\nFailure artifacts: ${artifacts.relativeDirectory}`;
      t.diagnostic(`Failure artifacts saved to ${artifacts.relativeDirectory}`);
    } catch (captureError) {
      error.message = `${error.message}\nFailure artifact capture also failed: ${captureError.message}`;
    }
    throw error;
  } finally {
    try {
      if (collectCoverage) saveCoverageCapture('file-open', await browser.stopCoverage(), root);
    } finally {
      await browser.close();
    }
  }
});
