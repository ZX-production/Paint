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


function collectJavaScriptFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap(entry => {
      const filename = path.join(directory, entry.name);
      return entry.isDirectory()
        ? collectJavaScriptFiles(filename)
        : entry.isFile() && /\.(?:c?js|mjs)$/.test(entry.name) ? [filename] : [];
    });
}

test('the whole application remains aligned with the mouse-only Blink support contract', () => {
  const scriptFiles = collectJavaScriptFiles(path.join(root, 'js'));
  const pointerTypeSites = [];

  assert.ok(scriptFiles.length >= 20, 'The source-wide contract scan must include the complete application JS tree.');

  for (const filename of scriptFiles) {
    const relativePath = path.relative(root, filename).split(path.sep).join('/');
    const source = fs.readFileSync(filename, 'utf8');

    assert.doesNotMatch(source, /\bnavigator\.userAgent(?:Data)?\b/,
      relativePath + ' must not select behavior by browser identity.');
    assert.doesNotMatch(source, /\.addListener\s*\(/,
      relativePath + ' must not restore the legacy MediaQueryList listener API.');

    for (const line of source.split('\n')) {
      if (!line.includes('pointerType')) continue;
      const normalizedLine = line.trim();
      assert.match(normalizedLine,
        /^bubbles: false, pointerId: pending(?:Resize)?\.pid, pointerType: 'mouse', isPrimary: true,$/,
        relativePath + ' may identify only the synthetic mouse completion event, not branch on device type.');
      pointerTypeSites.push(relativePath);
    }
  }

  assert.deepEqual(pointerTypeSites.sort(), [
    'js/rendering/viewport.js',
    'js/ui/canvas-interaction.js',
  ], 'Pointer type metadata is allowed only on the two synthetic mouse pointer-up completion events.');

  const workflow = read('.github/workflows/rectangle-tests.yml');
  assert.doesNotMatch(workflow, /\b(?:firefox|safari|geckodriver|safaridriver)\b/i,
    'The required CI workflow must stay limited to the supported Blink target.');
  assert.match(workflow, /runs-on:\s*windows-11-arm/);
  assert.match(workflow, /last-known-good-versions\.json/);
  assert.match(workflow, /steps\.stable\.outputs\.revision/);
  assert.match(workflow, /test:blink-smoke/);
  assert.match(workflow, /test:coverage/);
  assert.match(workflow, /CHROMEDRIVER_BIN/);
  assert.match(read('tests/blink-smoke.cjs'), /setChromeService/);
});

test('the supported keyboard and CI contract is Windows 11 with Ctrl-only shortcuts', () => {
  const scriptFiles = collectJavaScriptFiles(path.join(root, 'js'));
  for (const filename of scriptFiles) {
    const source = fs.readFileSync(filename, 'utf8');
    assert.doesNotMatch(source, /\bmetaKey\b/,
      path.relative(root, filename) + ' must not retain macOS modifier handling.');
    assert.doesNotMatch(source, /Ctrl\/Cmd|Meta\+(?:S|Z|Arrow)/,
      path.relative(root, filename) + ' must document only Windows keyboard shortcuts.');
  }

  const html = read('index.html');
  assert.doesNotMatch(html, /\bMeta\+/,
    'Canvas keyboard shortcut metadata must not advertise macOS bindings.');

  const workflow = read('.github/workflows/rectangle-tests.yml');
  assert.match(workflow, /runs-on:\s*windows-11-arm/,
    'CI must execute on a Windows 11 runner.');
  assert.match(workflow, /chrome-version:/,
    'CI must install a Chrome for Testing build.');
  assert.match(workflow, /last-known-good-versions\.json/,
    'CI must resolve the latest stable browser release at run time.');
  assert.doesNotMatch(workflow, /ubuntu-|windows-latest|macos-/,
    'CI must not spend resources on unsupported operating systems.');

  const packageJson = JSON.parse(read('package.json'));
  assert.equal(packageJson.engines.node, '>=26',
    'The single supported CI runtime must be Node 26 or newer.');
});
