'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../js/document/selection-mask.js'), 'utf8');
const context = vm.createContext({
  ArrayBuffer,
  Uint8Array,
  Uint8ClampedArray,
  Map,
  Number,
  Math,
  BigInt,
  RangeError,
  Error,
});
vm.runInContext(source, context, { filename: 'js/document/selection-mask.js' });
const maskApi = vm.runInContext(`({ createPackedMask, createEmptySelectionMask, maskUpdateRect, maskSetRect, maskSetSpan, maskSetRange, maskHas, maskHasAt, selectionHasPixels, countMask, cloneMask, forEachMaskRowSpan, intersectSparseMaskRect })`, context);

function bruteCount(mask) {
  let count = 0;
  for (let y = 0; y < mask.h; y++) {
    for (let x = 0; x < mask.w; x++) {
      if (maskApi.maskHasAt(mask, x, y)) count++;
    }
  }
  return count;
}

function runInvariantSequence(mask, seed) {
  let count = 0;
  let state = seed >>> 0;
  const random = max => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % max;
  };
  const modes = ['add', 'subtract', 'invert'];
  const operations = [
    { mode: 'add', rect: [0, 0, mask.w, mask.h] },
    { mode: 'subtract', rect: [17, 13, mask.w - 9, mask.h - 7] },
    { mode: 'invert', rect: [0, 0, mask.w, mask.h] },
    { mode: 'subtract', rect: [0, 0, mask.w, mask.h] },
  ];
  for (let index = 0; index < 32; index++) {
    const x0 = random(mask.w + 30) - 15;
    const y0 = random(mask.h + 30) - 15;
    const x1 = x0 + random(90) + 1;
    const y1 = y0 + random(90) + 1;
    operations.push({ mode: modes[random(modes.length)], rect: [x0, y0, x1, y1] });
  }

  for (const operation of operations) {
    const [x0, y0, x1, y1] = operation.rect;
    count += maskApi.maskUpdateRect(mask, x0, y0, x1, y1, operation.mode);
    mask.count = count;
    const reported = maskApi.countMask(mask, mask.w * mask.h);
    assert.equal(reported, count, `countMask disagreed after ${operation.mode} ${operation.rect.join(',')}`);
    assert.equal(bruteCount(mask), count, `pixel enumeration disagreed after ${operation.mode} ${operation.rect.join(',')}`);
  }

  const cloned = maskApi.cloneMask(mask);
  assert.notEqual(cloned, mask);
  assert.equal(maskApi.countMask(cloned, cloned.w * cloned.h), count);
  assert.equal(bruteCount(cloned), count);
  for (let y = 0; y < mask.h; y++) {
    for (let x = 0; x < mask.w; x++) {
      assert.equal(maskApi.maskHasAt(cloned, x, y), maskApi.maskHasAt(mask, x, y));
    }
  }
  return { count, cloned };
}

test('dense packed selection mask count stays exact through deterministic Add/Subtract/Invert edits and cloning', () => {
  const mask = maskApi.createPackedMask(43, 31);
  const { count } = runInvariantSequence(mask, 0x51ec710);
  assert.equal(mask.count, count);
});

test('sparse selection mask count stays exact through edits that switch its implicit default and cloning', () => {
  // Force the sparse representation at a test-sized area so every pixel can
  // also be independently enumerated after each edit.
  const mask = {
    sparse: true,
    full: false,
    tiles: new Map(),
    packed: true,
    w: 300,
    h: 270,
    count: 0,
    bounds: null,
  };
  const { count, cloned } = runInvariantSequence(mask, 0x6d61736b);
  assert.equal(mask.full, cloned.full);
  assert.equal(mask.tiles.size, cloned.tiles.size);
  assert.equal(mask.count, count);
});


test('sparse row-span queries look up a small tile region without scanning distant tiles', () => {
  class LookupOnlyMap extends Map {
    constructor() {
      super();
      this.lookups = 0;
      this.iterations = 0;
    }

    get(key) {
      this.lookups++;
      return super.get(key);
    }

    [Symbol.iterator]() {
      this.iterations++;
      throw new Error('A small sparse row-span query must not scan every stored tile.');
    }
  }

  const tiles = new LookupOnlyMap();
  for (let tx = 0; tx < 12000; tx++) tiles.set(`${tx}:0`, true);
  const mask = {
    sparse: true,
    full: false,
    tiles,
    packed: true,
    w: 12000 * 256,
    h: 256,
    count: 12000 * 65536,
    bounds: null,
  };
  const spans = [];
  maskApi.forEachMaskRowSpan(mask, 10, 0, 1, 256, true, (row, left, right) => {
    spans.push([row, left, right]);
  });

  assert.equal(tiles.lookups, 1);
  assert.equal(tiles.iterations, 0);
  assert.equal(spans.length, 256);
  assert.deepEqual(spans[0], [0, 0, 1]);
  assert.deepEqual(spans.at(-1), [255, 0, 1]);
});

test('sparse row-span queries scan stored tiles when the query covers more tiles than the mask stores', () => {
  class IterationMap extends Map {
    constructor() {
      super();
      this.iterations = 0;
    }

    [Symbol.iterator]() {
      this.iterations++;
      return super[Symbol.iterator]();
    }
  }

  const tiles = new IterationMap();
  tiles.set('0:0', true);
  const mask = {
    sparse: true,
    full: false,
    tiles,
    packed: true,
    w: 1024,
    h: 1024,
    count: 65536,
    bounds: null,
  };
  const spans = [];
  maskApi.forEachMaskRowSpan(mask, 0, 0, 512, 512, true, (row, left, right) => {
    spans.push([row, left, right]);
  });

  assert.equal(tiles.iterations, 1);
  assert.equal(spans.length, 256);
  assert.deepEqual(spans[0], [0, 0, 256]);
  assert.deepEqual(spans.at(-1), [255, 0, 256]);
});

test('full sparse-mask intersection returns the selected rectangle minus sparse exclusions', () => {
  const source = maskApi.createPackedMask(100000, 100000);
  source.full = true;
  source.tiles.set('3:3', false);
  const partial = new Uint8Array(8192);
  partial.fill(255);
  const holeIndex = 20 * 256 + 10;
  partial[holeIndex >>> 3] &= ~(1 << (holeIndex & 7));
  source.tiles.set('4:3', partial);

  const result = maskApi.intersectSparseMaskRect(source, 700, 700, 1200, 1200);

  assert.equal(result.sparse, true);
  assert.equal(result.full, false);
  assert.equal(result.count, 184463);
  assert.equal(maskApi.countMask(result), 184463);
  assert.equal(maskApi.maskHasAt(result, 700, 700), true);
  assert.equal(maskApi.maskHasAt(result, 800, 800), false);
  assert.equal(maskApi.maskHasAt(result, 1034, 788), false);
  assert.equal(maskApi.maskHasAt(result, 1035, 788), true);
  assert.equal(maskApi.maskHasAt(result, 1200, 1200), false);
  assert.equal(result.bounds, null);
});

test('full sparse-mask intersection retains exact BigInt counts for enormous documents', () => {
  const source = maskApi.createPackedMask(100000000, 100000000);
  source.full = true;
  source.tiles.set('0:0', false);
  const result = maskApi.intersectSparseMaskRect(source, 0, 0, 100000000, 100000000);

  assert.equal(typeof result.count, 'bigint');
  assert.equal(result.count, 9999999999934464n);
  assert.equal(maskApi.countMask(result), 9999999999934464n);
  assert.equal(maskApi.maskHasAt(result, 0, 0), false);
  assert.equal(maskApi.maskHasAt(result, 255, 255), false);
  assert.equal(maskApi.maskHasAt(result, 256, 0), true);
});

test('inverting all sparse tiles mutates the Map safely while deleting and rewriting entries', () => {
  const mask = {
    sparse: true,
    full: false,
    tiles: new Map(),
    packed: true,
    w: 512,
    h: 512,
    count: 0,
    bounds: null,
  };
  mask.tiles.set('0:0', true);
  mask.tiles.set('1:0', false);
  const partial = new Uint8Array(8192);
  partial[0] = 1;
  mask.tiles.set('0:1', partial);
  const previousCount = maskApi.countMask(mask);
  const delta = maskApi.maskUpdateRect(mask, 0, 0, mask.w, mask.h, 'invert');

  assert.equal(delta, mask.w * mask.h - previousCount * 2);
  assert.equal(mask.full, true);
  assert.equal(mask.tiles.has('1:0'), false);
  assert.equal(mask.tiles.get('0:0'), false);
  assert.equal(mask.tiles.get('0:1') instanceof Uint8Array, true);
  assert.equal(maskApi.countMask(mask), mask.w * mask.h - previousCount);
  assert.equal(maskApi.maskHasAt(mask, 0, 0), false);
  assert.equal(maskApi.maskHasAt(mask, 300, 0), true);
  assert.equal(maskApi.maskHasAt(mask, 0, 256), false);
  assert.equal(maskApi.maskHasAt(mask, 1, 256), true);
});

test('sparse row-span results match pixel-level membership for selected and unselected queries', () => {
  let state = 0x7d31ac45;
  const random = maximum => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % maximum;
  };

  for (const full of [false, true]) {
    const mask = {
      sparse: true,
      full,
      tiles: new Map(),
      packed: true,
      w: 800,
      h: 700,
      count: 0,
      bounds: null,
    };
    for (let ty = 0; ty < 3; ty++) {
      for (let tx = 0; tx < 4; tx++) {
        if (random(4) === 0) continue;
        const choice = random(3);
        if (choice === 0) {
          mask.tiles.set(`${tx}:${ty}`, !full);
          continue;
        }
        if (choice === 1) {
          mask.tiles.set(`${tx}:${ty}`, full);
          continue;
        }
        const width = Math.min(256, mask.w - tx * 256);
        const height = Math.min(256, mask.h - ty * 256);
        const bytes = new Uint8Array(Math.ceil(width * height / 8));
        for (let index = 0; index < bytes.length; index++) bytes[index] = random(256);
        mask.tiles.set(`${tx}:${ty}`, bytes);
      }
    }

    for (let queryIndex = 0; queryIndex < 24; queryIndex++) {
      const x = random(mask.w - 1);
      const y = random(mask.h - 1);
      const width = 1 + random(Math.min(330, mask.w - x));
      const height = 1 + random(Math.min(290, mask.h - y));
      for (const selected of [true, false]) {
        const rows = Array.from({ length: height }, () => new Uint8Array(width));
        maskApi.forEachMaskRowSpan(mask, x, y, width, height, selected, (row, left, right) => {
          rows[row].fill(1, left, right);
        });
        for (let row = 0; row < height; row++) {
          for (let column = 0; column < width; column++) {
            assert.equal(rows[row][column] === 1, maskApi.maskHasAt(mask, x + column, y + row) === selected,
              `membership mismatch at ${x + column},${y + row} for full=${full}, selected=${selected}`);
          }
        }
      }
    }
  }
});


test('dense packed mask range writes preserve unaligned byte boundaries and clipping', () => {
  const mask = maskApi.createPackedMask(19, 3);
  maskApi.maskSetRange(mask, 5, 20, true);
  assert.equal(maskApi.countMask(mask), 15);
  assert.equal(maskApi.maskHas(mask, 4), false);
  assert.equal(maskApi.maskHas(mask, 5), true);
  assert.equal(maskApi.maskHas(mask, 19), true);
  assert.equal(maskApi.maskHas(mask, 20), false);

  maskApi.maskSetRange(mask, 8, 12, false);
  assert.equal(maskApi.countMask(mask), 11);
  for (let index = 8; index < 12; index++) assert.equal(maskApi.maskHas(mask, index), false);
  assert.equal(maskApi.maskHas(mask, 12), true);
  assert.equal(maskApi.maskHas(mask, -1), false);
  assert.equal(maskApi.maskHas(mask, Number.MAX_SAFE_INTEGER), false);

  maskApi.maskSetRange(mask, -4, 2, true);
  maskApi.maskSetRange(mask, 57, 100, true);
  assert.equal(maskApi.countMask(mask), 13);
  assert.equal(maskApi.maskHasAt(mask, 0, 0), true);
  assert.equal(maskApi.maskHasAt(mask, 18, 0), true);
  assert.equal(maskApi.maskHasAt(mask, 0, 3), false);
});

test('dense row-span queries return exact half-open selected runs and ignore invalid rectangles', () => {
  const mask = maskApi.createPackedMask(19, 3);
  assert.equal(maskApi.maskUpdateRect(mask, 3, 0, 13, 3, 'add'), 30);
  assert.equal(maskApi.maskUpdateRect(mask, 6, 1, 9, 2, 'subtract'), -3);
  const spans = [];
  maskApi.forEachMaskRowSpan(mask, 0, 0, 19, 3, true, (row, left, right) => spans.push([row, left, right]));
  assert.deepEqual(spans, [
    [0, 3, 13],
    [1, 3, 6],
    [1, 9, 13],
    [2, 3, 13],
  ]);
  let calls = 0;
  maskApi.forEachMaskRowSpan(mask, 18, 0, 2, 1, true, () => calls++);
  maskApi.forEachMaskRowSpan(mask, -1, 0, 2, 1, true, () => calls++);
  maskApi.forEachMaskRowSpan(mask, 0, 0, 0, 1, true, () => calls++);
  assert.equal(calls, 0);
  assert.equal(maskApi.countMask(mask), 27);
  assert.equal(maskApi.maskUpdateRect(mask, 0, 0, 2, 2, 'unknown'), 0);
});

test('sparse row spans and clones preserve tile-edge edits without sharing packed storage', () => {
  const mask = maskApi.createEmptySelectionMask(520, 270);
  maskApi.maskSetSpan(mask, 255, 250, 520, true);
  maskApi.maskSetSpan(mask, 256, 250, 520, true);
  maskApi.maskSetSpan(mask, 256, 250, 260, false);
  mask.count = maskApi.countMask(mask);
  assert.equal(mask.count, 530);
  assert.equal(maskApi.maskHasAt(mask, 255, 255), true);
  assert.equal(maskApi.maskHasAt(mask, 256, 255), true);
  assert.equal(maskApi.maskHasAt(mask, 250, 256), false);
  assert.equal(maskApi.maskHasAt(mask, 260, 256), true);

  const spans = [];
  maskApi.forEachMaskRowSpan(mask, 250, 255, 270, 2, true,
    (row, left, right) => spans.push([row, left, right]));
  assert.deepEqual(spans, [[0, 0, 6], [0, 6, 262], [0, 262, 270], [1, 10, 262], [1, 262, 270]]);

  const clone = maskApi.cloneMask(mask);
  assert.equal(maskApi.countMask(clone), 530);
  maskApi.maskSetSpan(clone, 255, 250, 251, false);
  assert.equal(maskApi.countMask(clone), 529);
  assert.equal(maskApi.countMask(mask), 530);
  const originalTile = mask.tiles.get('0:0');
  const clonedTile = clone.tiles.get('0:0');
  assert.notEqual(originalTile, clonedTile);
});

test('empty mask construction, selection presence and dimension guards are consistent', () => {
  const empty = maskApi.createEmptySelectionMask(13, 7);
  assert.equal(maskApi.selectionHasPixels(null), false);
  assert.equal(maskApi.selectionHasPixels(empty), false);
  assert.equal(maskApi.selectionHasPixels({ type: 'rect', x: 0, y: 0, w: 0, h: 3 }), false);
  assert.equal(maskApi.selectionHasPixels({ type: 'rect', x: 0, y: 0, w: 2, h: 3 }), true);

  maskApi.maskSetRect(empty, 1, 1, 4, 3);
  empty.count = maskApi.countMask(empty);
  assert.equal(empty.count, 6);
  assert.equal(maskApi.selectionHasPixels(empty), true);
  assert.equal(maskApi.maskSetRect(null, 0, 0, 1, 1), 0);
  assert.equal(maskApi.maskUpdateRect(empty, 0, 0, 1, 1, 'replace'), 0);
  assert.throws(() => maskApi.createPackedMask(0, 10), RangeError);
  assert.throws(() => maskApi.createPackedMask(10, Number.MAX_SAFE_INTEGER + 1), RangeError);
  assert.throws(() => maskApi.createEmptySelectionMask(1.5, 2), RangeError);

  const large = maskApi.createPackedMask(100000000, 100000000);
  assert.equal(large.sparse, true);
  assert.equal(large.full, false);
  assert.equal(maskApi.countMask(large), 0n);
});
