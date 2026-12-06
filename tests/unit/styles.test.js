'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '../..');
const css = fs.readFileSync(path.join(projectRoot, 'styles.css'), 'utf8');
const core = fs.readFileSync(path.join(projectRoot, 'js/core.js'), 'utf8');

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
