'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

function loadTextModule() {
  const measurementContext = {
    font: '',
    textBaseline: 'top',
    direction: 'ltr',
    fontKerning: 'auto',
    letterSpacing: '0px',
    wordSpacing: '0px',
    textRendering: 'auto',
    measureText(value) {
      return { width: Array.from(String(value)).length };
    },
  };
  const sandbox = vm.createContext({
    document: {
      createElement() {
        return {
          width: 1,
          height: 1,
          getContext() { return measurementContext; },
        };
      },
    },
    fontFamilyCss: family => String(family),
    performance,
    setTimeout,
  });
  const source = fs.readFileSync(path.resolve(__dirname, '../../js/tools/text.js'), 'utf8');
  vm.runInContext(source, sandbox, { filename: 'js/tools/text.js' });
  return { sandbox, measurementContext };
}

function makeTextField(width) {
  return {
    canvasW: width,
    fontFamily: 'Arial',
    fontSize: 18,
    style: { bold: false, italic: false, align: 'left' },
    latestTextLayout: null,
    textLayoutCache: null,
  };
}

test('sync and cooperative text layout preserve identical wrapping across whitespace and Unicode graphemes', async () => {
  const { sandbox } = loadTextModule();
  const cases = [
    { text: 'alpha  beta\tgamma delta\n\nfinal paragraph', width: 13 },
    { text: 'keep\u00a0these\u202fjoined words when possible', width: 12 },
    { text: '👨‍👩‍👧‍👦🇳🇱👍🏽e\u03011️⃣'.repeat(12), width: 8 },
    { text: '漢字仮名交じり文とEnglish123'.repeat(9), width: 10 },
    { text: 'W'.repeat(8193), width: 37 },
  ];

  for (const item of cases) {
    const synchronous = sandbox.getTextLayoutLines(makeTextField(item.width), item.text, item.width);
    let checkpoints = 0;
    const cooperative = await sandbox.getTextLayoutLinesAsync(
      makeTextField(item.width),
      item.text,
      item.width,
      async () => { checkpoints++; },
    );
    assert.deepEqual(Array.from(cooperative), Array.from(synchronous),
      'async output must match sync wrapping for ' + item.text.length + ' UTF-16 units');
    if (item.text.includes('W')) {
      assert.equal(cooperative.join(''), item.text, 'emergency wrapping must not drop or duplicate any graphemes');
      assert.ok(checkpoints > 100, 'long-token wrapping must remain cooperatively interruptible');
    }
  }
});

test('synchronous and cooperative wrapping drain the same generator-backed worker', () => {
  const { sandbox } = loadTextModule();
  assert.ok(sandbox.wrapText.toString().includes('drainTextLayoutWork(wrapTextLayoutWork'));
  assert.ok(sandbox.wrapTextAsync.toString().includes('drainTextLayoutWorkAsync(wrapTextLayoutWork'));
});

test('grapheme boundaries use UTF-16 offsets and never split joined emoji or combining sequences', () => {
  const { sandbox } = loadTextModule();
  const clusters = ['👨‍👩‍👧‍👦', '🇳🇱', '👍🏽', 'e\u0301', '1️⃣'];
  const text = clusters.join('');
  const boundaries = Array.from(sandbox.getTextGraphemeBoundaries(text));
  assert.equal(boundaries[0], 0);
  assert.equal(boundaries[boundaries.length - 1], text.length);
  const reconstructed = boundaries.slice(0, -1).map((start, index) =>
    text.slice(start, boundaries[index + 1]));
  assert.deepEqual(reconstructed, clusters);
  assert.deepEqual(Array.from(sandbox.splitTextGraphemes(text)), clusters);
});

test('cancelled cooperative text layout does not publish or cache a partial result', async () => {
  const { sandbox } = loadTextModule();
  const field = makeTextField(40);
  const text = 'W'.repeat(12000);
  let checkpoints = 0;
  await assert.rejects(
    sandbox.getTextLayoutLinesAsync(field, text, field.canvasW, async () => {
      checkpoints++;
      if (checkpoints === 5) throw new Error('test cancellation');
    }),
    /test cancellation/,
  );
  assert.equal(checkpoints, 5);
  assert.equal(field.latestTextLayout, null);
  assert.equal(field.textLayoutCache.size, 0);
});
