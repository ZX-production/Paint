'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = relativePath => fs.readFileSync(path.join(root, relativePath), 'utf8');

test('required Blink APIs no longer carry older-browser compatibility branches', () => {
  const resourceLimits = read('js/document/resource-limits.js');
  const writer = read('js/io/project-writer.js');
  const serializer = read('js/io/project-serializer.js');
  const history = read('js/document/history.js');
  const core = read('js/core.js');
  const layers = read('js/document/layers.js');
  const project = read('js/io/project.js');
  const renderer = read('js/rendering/canvas-renderer.js');
  const pixelOperations = read('js/tools/pixel-operations.js');
  const fonts = read('js/tools/font-catalog.js');
  const clipboard = read('js/io/clipboard.js');

  for (const source of [resourceLimits, writer, serializer]) {
    assert.equal(source.includes("typeof globalThis === 'object' ? globalThis : this"), false);
  }
  assert.equal(writer.includes("typeof Blob !== 'undefined'"), false);
  assert.equal(serializer.includes("typeof Blob !== 'undefined'"), false);
  assert.equal(serializer.includes('root?.ProjectOutputWriter'), false);
  assert.equal(serializer.includes('root?.DocumentResourceLimits'), false);

  assert.equal(history.includes("typeof navigator !== 'undefined'"), false);
  assert.equal(history.includes("typeof queueMicrotask"), false);
  assert.equal(history.includes('Promise.resolve().then(run)'), false);
  assert.equal(history.includes('crypto.getRandomValues(bytes)'), true);
  assert.equal(history.includes('Math.random()'), false);
  assert.match(history, /crypto\.randomUUID\(\)/);
  assert.match(history, /queueMicrotask\(run\)/);

  assert.equal(core.includes("typeof closePasteConfirm === 'function'"), false);
  assert.equal(core.includes("typeof syncSaveControls === 'function'"), false);
  assert.equal(core.includes("typeof cancelAntsAnimationTimer === 'function'"), false);
  assert.equal(core.includes("typeof releaseRectangleScratch === 'function'"), false);
  assert.equal(layers.includes("typeof DOMException === 'function'"), false);
  assert.equal(layers.includes("typeof noteProjectSaveSurfaceMutation === 'function'"), false);
  assert.equal(project.includes('supportsDownload'), false);
  assert.equal(project.includes('SAVE_DOWNLOAD_UNAVAILABLE'), false);
  assert.equal(project.includes("typeof getLayerRenameSnapshotForProjectSave"), false);

  assert.equal(renderer.includes('typeof window.matchMedia'), false);
  assert.equal(renderer.includes('.addListener('), false);
  assert.equal(pixelOperations.includes("typeof performance !== 'undefined'"), false);
  assert.equal(pixelOperations.includes('Date.now()'), false);
  assert.equal(fonts.includes('status.onchange'), false);
  assert.equal(clipboard.includes("typeof ClipboardItem === 'undefined'"), false);
});

test('genuine optional-capability and resource-recovery fallbacks remain', () => {
  const core = read('js/core.js');
  const history = read('js/document/history.js');
  const project = read('js/io/project.js');
  const image = read('js/io/image.js');
  const clipboard = read('js/io/clipboard.js');
  const fonts = read('js/tools/font-catalog.js');

  assert.match(project, /typeof window\.showSaveFilePicker !== 'function'/);
  assert.match(project, /createDownloadSaveSink\('canvas\.paint'/);
  assert.match(image, /createDownloadSaveSink\('canvas\.png'/);
  assert.match(history, /historyStorageStatus = 'memory-only'/);
  assert.match(history, /write-failed-memory-fallback/);
  assert.match(history, /navigator\.storage/);
  assert.match(clipboard, /navigator\.clipboard\?\.write/);
  assert.match(clipboard, /internalClipboard/);
  assert.match(fonts, /typeof window\.queryLocalFonts !== 'function'/);
  assert.match(core, /releaseTransientCanvasCaches\(\)/);
  assert.match(core, /if \(!canvasAllocationRecoveryActive\)/);
  assert.match(history, /HISTORY_DEFAULT_MEMORY_BUDGET_BYTES/);
});
