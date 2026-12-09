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

test('number controls use standard appearance without engine-specific spinner overrides', () => {
  assert.equal(css.includes('input[type=number]{appearance:textfield}'), true);
  for (const selector of [
    '::-webkit-inner-spin-button',
    '::-webkit-outer-spin-button',
  ]) {
    assert.equal(css.includes(selector), false, `Number controls must not carry a WebKit-only spinner override: ${selector}`);
  }
  for (const property of [
    '-webkit-appearance:',
    '-moz-appearance:',
    '-webkit-user-select:',
    '-webkit-user-drag:',
    '-webkit-backdrop-filter:',
  ]) {
    assert.equal(css.includes(property), false, `Unexpected engine-specific CSS fallback: ${property}`);
  }
});

test('custom progress indicators retain Blink styling without Gecko-only rules', () => {
  for (const id of ['saveProgressValue', 'documentLoadProgress']) {
    const blinkBarStart = css.indexOf(`#${id}::-webkit-progress-bar{`);
    const blinkValueStart = css.indexOf(`#${id}::-webkit-progress-value{`);
    assert.notEqual(blinkBarStart, -1, `Missing Blink progress track for ${id}.`);
    assert.notEqual(blinkValueStart, -1, `Missing Blink progress fill for ${id}.`);
    const blinkValueRule = css.slice(blinkValueStart, css.indexOf('}', blinkValueStart));
    assert.equal(blinkValueRule.includes('background:var(--hov)'), true);
    assert.equal(css.includes(`#${id}::-moz-progress-bar{`), false, `Unexpected Gecko progress fill for ${id}.`);
    assert.equal(css.includes(`@media(prefers-reduced-motion:reduce){#${id}::-webkit-progress-value{transition:none}}`), true);
  }
  assert.equal(css.includes('::-moz-progress-bar'), false);
});

test('custom scrollbars use standardized properties supported by the Blink target', () => {
  for (const selector of ['#topPanel', '.paletteRight', '#layerList', '#fontsPanel']) {
    const start = css.indexOf(`${selector}{`);
    assert.notEqual(start, -1, `Missing scrollbar container rule for ${selector}.`);
    const rule = css.slice(start, css.indexOf('}', start));
    assert.equal(rule.includes('scrollbar-width:thin'), true);
    assert.equal(rule.includes('scrollbar-color:var(--active) var(--panel)'), true);
  }
  assert.equal(css.includes('::-webkit-scrollbar'), false, 'Modern Blink uses the standardized scrollbar properties; legacy WebKit pseudo-elements are unnecessary.');
});

test('removing touch-action preserves mouse hit-testing and canvas layer stacking', () => {
  assert.equal(css.includes('#view{') && css.includes('display:block;z-index:0'), true);
  assert.equal(css.includes('#overlay{') && css.includes('display:block;pointer-events:none;z-index:1'), true);
  assert.equal(css.includes('#ants{') && css.includes('display:none;pointer-events:none;z-index:2'), true);
});
