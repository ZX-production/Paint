'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '../..');
const css = fs.readFileSync(path.join(projectRoot, 'styles.css'), 'utf8');
const core = fs.readFileSync(path.join(projectRoot, 'js/core.js'), 'utf8');
const html = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');

function relativeLuminance(hex) {
  const value = hex.replace(/^#/, '').slice(0, 6);
  const channels = [0, 2, 4].map(offset => parseInt(value.slice(offset, offset + 2), 16) / 255);
  const linear = channels.map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

test('all dynamic viewport CSS sizes are initialized by the shared viewport sizing code', () => {
  const match = core.match(/const DVH_STEPS = \[([^\]]+)\];/);
  assert.ok(match, 'The viewport sizing steps must be declared in core.js.');
  const steps = match[1].split(',').map(value => Number(value.trim()));
  assert.ok(steps.every(Number.isFinite), 'Every viewport sizing step must be numeric.');
  assert.deepEqual(steps, [...steps].sort((a, b) => a - b), 'Viewport sizing steps must remain sorted.');
  assert.equal(new Set(steps).size, steps.length, 'Viewport sizing steps must not contain duplicates.');

  const configured = new Set(steps);
  const referenced = new Set([...css.matchAll(/var\(--dvh-(\d+(?:-\d+)?)(?=\s*[,\)])/g)]
    .map(([, value]) => Number(value.replace('-', '.'))));
  const missing = [...referenced].filter(value => !configured.has(value));
  assert.deepEqual(missing, [], 'Every --dvh-* variable referenced by styles.css must be initialized.');
});

test('document-load cancel hover preserves readable contrast for its white label', () => {
  assert.match(css, /#documentLoadCancel\s*\{[^}]*color:\s*var\(--fg\)/);
  const foreground = css.match(/--fg:\s*(#[\da-f]{6,8})/i)?.[1];
  const background = css.match(/#documentLoadCancel:hover:not\(:disabled\)\s*\{\s*background:\s*(#[\da-f]{6})\s*\}/i)?.[1];
  assert.ok(foreground, 'The foreground color must be available from the root theme.');
  assert.ok(background, 'The enabled hover state must define an explicit background color.');
  const foregroundLuminance = relativeLuminance(foreground);
  const backgroundLuminance = relativeLuminance(background);
  const lighter = Math.max(foregroundLuminance, backgroundLuminance);
  const darker = Math.min(foregroundLuminance, backgroundLuminance);
  const contrast = (lighter + 0.05) / (darker + 0.05);
  assert.ok(contrast >= 4.5, `The cancel label hover contrast must be at least 4.5:1; received ${contrast.toFixed(2)}:1.`);
});

test('desktop-only interaction does not declare touch gestures or mobile-only input hints', () => {
  assert.equal(css.includes('touch-action:'), false);
  assert.equal(css.includes('-webkit-tap-highlight-color:'), false);
  assert.equal(html.includes('name="viewport"'), false);
  assert.equal(html.includes('inputmode='), false);
});

test('target browsers hide number steppers without restoring unrelated legacy WebKit fallbacks', () => {
  const spinnerStart = css.indexOf('input[type=number]::-webkit-inner-spin-button,');
  assert.notEqual(spinnerStart, -1, 'Blink/WebKit number steppers must have an explicit hiding rule.');
  const spinnerEnd = css.indexOf('}', spinnerStart);
  assert.notEqual(spinnerEnd, -1, 'The number stepper rule must be complete.');
  const spinnerRule = css.slice(spinnerStart, spinnerEnd + 1);
  assert.equal(spinnerRule.includes('input[type=number]::-webkit-outer-spin-button'), true);
  assert.equal(spinnerRule.includes('-webkit-appearance:none'), true);
  assert.equal(spinnerRule.includes('margin:0'), true);

  const cssWithoutSpinnerRule = css.replace(spinnerRule, '');
  for (const property of [
    '-webkit-appearance:',
    '-webkit-user-select:',
    '-webkit-user-drag:',
    '-webkit-backdrop-filter:',
  ]) {
    assert.equal(cssWithoutSpinnerRule.includes(property), false, `Unexpected legacy declaration outside number steppers: ${property}`);
  }
  assert.equal(css.includes('::-webkit-outer-spin-button'), true);
  assert.equal(css.includes('::-webkit-inner-spin-button'), true);
  assert.equal(css.includes('input[type=number]{appearance:textfield}'), true);
});

test('custom progress indicators retain explicit Blink/WebKit and Gecko styling', () => {
  for (const id of ['saveProgressValue', 'documentLoadProgress']) {
    const webkitStart = css.indexOf(`#${id}::-webkit-progress-value{`);
    const geckoStart = css.indexOf(`#${id}::-moz-progress-bar{`);
    assert.notEqual(webkitStart, -1, `Missing Blink/WebKit fill for ${id}.`);
    assert.notEqual(geckoStart, -1, `Missing Gecko fill for ${id}.`);
    const webkitRule = css.slice(webkitStart, css.indexOf('}', webkitStart));
    const geckoRule = css.slice(geckoStart, css.indexOf('}', geckoStart));
    assert.equal(webkitRule.includes('background:var(--hov)'), true);
    assert.equal(geckoRule.includes('background:var(--hov)'), true);
  }
});

test('custom scrollbars keep standard color and thickness declarations for Gecko', () => {
  for (const selector of ['#topPanel', '.paletteRight', '#layerList', '#fontsPanel']) {
    const start = css.indexOf(`${selector}{`);
    assert.notEqual(start, -1, `Missing scrollbar container rule for ${selector}.`);
    const rule = css.slice(start, css.indexOf('}', start));
    assert.equal(rule.includes('scrollbar-width:thin'), true);
    assert.equal(rule.includes('scrollbar-color:var(--active) var(--panel)'), true);
  }
});

test('removing touch-action preserves mouse hit-testing and canvas layer stacking', () => {
  assert.equal(css.includes('#view{') && css.includes('display:block;z-index:0'), true);
  assert.equal(css.includes('#overlay{') && css.includes('display:block;pointer-events:none;z-index:1'), true);
  assert.equal(css.includes('#ants{') && css.includes('display:none;pointer-events:none;z-index:2'), true);
});
