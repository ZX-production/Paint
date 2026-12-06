'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../js/tools/pixel-operations.js'), 'utf8');
const context = vm.createContext({
  ArrayBuffer,
  Uint8Array,
  Uint8ClampedArray,
  Map,
  Set,
  WeakMap,
  Number,
  Math,
  BigInt,
  Date,
  Error,
  TypeError,
  RangeError,
  Promise,
  setTimeout,
  clearTimeout,
  navigator: { deviceMemory: 8 },
  window: { addEventListener() {} },
  performance: { now: () => 0, memory: { jsHeapSizeLimit: 512 * 1024 * 1024 } },
  state: { canvasW: 32, canvasH: 24 },
  console: { error() {}, warn() {}, log() {} },
  getMaskBounds(mask) { return mask?.bounds || null; },
  maskHasAt(mask, x, y) {
    if (!mask || x < 0 || y < 0 || x >= mask.w || y >= mask.h) return false;
    const index = y * mask.w + x;
    const data = mask.data;
    if (!data) return false;
    return mask.packed === true
      ? !!(data[index >>> 3] & (1 << (index & 7)))
      : data[index] === 1;
  },
  maskSetSpan(mask, y, left, right, selected) {
    for (let x = left; x < right; x++) {
      const index = y * mask.w + x;
      if (mask.packed === true) {
        const bit = 1 << (index & 7);
        if (selected) mask.data[index >>> 3] |= bit;
        else mask.data[index >>> 3] &= ~bit;
      } else {
        mask.data[index] = selected ? 1 : 0;
      }
    }
  },
  compositeSolidColors(sourceColor, destinationColor) {
    return [sourceColor[0] + destinationColor[0], sourceColor[1], destinationColor[2], 255];
  },
});
vm.runInContext(source, context, { filename: 'js/tools/pixel-operations.js' });
const pixelOps = vm.runInContext(`({
  pixelTransferBudgetBytes,
  shouldUseContiguousPixelBuffer,
  createPixelAbortError,
  isPixelAbortError,
  maskCountsEqual,
  maskBoundsEqual,
  maskStorageValuesEqual,
  selectionMaskDataEqual,
  selectionEquals,
  wandMaskHasFullDefault,
  wandSelectionIsCompletelyFull,
  combineWandTileBits,
  cloneWandTileBits,
  writeWandTileResult,
  findWandImplicitAxis,
  imageDataUniformColor,
  sameFillPixelColor,
  imageDataBytesEqual,
  imageDataRegionEquals,
  imageDataMatchesColor,
  imageDataAlreadyMatchesSourceOverFill,
  compositeFillColorOverPixel,
  unionRects,
})`, context);

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

test('pixel transfer budget is bounded and rejects buffers beyond the current heap budget', () => {
  const budget = pixelOps.pixelTransferBudgetBytes();
  assert.ok(budget >= 4 * 1024 * 1024);
  assert.ok(budget <= 64 * 1024 * 1024);
  assert.equal(pixelOps.shouldUseContiguousPixelBuffer(1, 1), true);
  assert.equal(pixelOps.shouldUseContiguousPixelBuffer(10000, 1000), false);
  assert.equal(pixelOps.shouldUseContiguousPixelBuffer(Number.MAX_SAFE_INTEGER, 2), false);
});

test('pixel-operation abort errors use a consistent name and code', () => {
  const error = pixelOps.createPixelAbortError();
  assert.equal(error.name, 'AbortError');
  assert.equal(error.code, 'ABORT');
  assert.equal(pixelOps.isPixelAbortError(error), true);
  assert.equal(pixelOps.isPixelAbortError(Object.assign(new Error('cancelled'), { code: 'ABORT' })), true);
  assert.equal(pixelOps.isPixelAbortError(new Error('ordinary failure')), false);
  assert.equal(pixelOps.isPixelAbortError(null), false);
});

test('selection equality compares rectangles, packed masks and sparse overrides exactly', () => {
  assert.equal(pixelOps.selectionEquals(null, null), true);
  assert.equal(pixelOps.selectionEquals(null, { type: 'rect' }), false);
  assert.equal(pixelOps.selectionEquals(
    { type: 'rect', x: 2, y: 3, w: 4, h: 5 },
    { type: 'rect', x: 2, y: 3, w: 4, h: 5 },
  ), true);
  assert.equal(pixelOps.selectionEquals(
    { type: 'rect', x: 2, y: 3, w: 4, h: 5 },
    { type: 'rect', x: 2, y: 3, w: 4, h: 6 },
  ), false);

  const packedA = {
    w: 4, h: 2, packed: true, data: new Uint8Array([0b00001101]),
    count: 3, bounds: { x: 0, y: 0, w: 4, h: 1 },
  };
  const packedB = { ...packedA, data: packedA.data.slice(), bounds: { ...packedA.bounds } };
  assert.equal(pixelOps.selectionMaskDataEqual(packedA, packedB), true);
  assert.equal(pixelOps.selectionEquals(packedA, packedB), true);
  packedB.data[0] ^= 1;
  assert.equal(pixelOps.selectionMaskDataEqual(packedA, packedB), false);
  assert.equal(pixelOps.maskCountsEqual({ count: '3' }, { count: 3n }), true);
  assert.equal(pixelOps.maskCountsEqual({ count: 'not-a-count' }, { count: 3 }), false);
  assert.equal(pixelOps.maskBoundsEqual(null, null), true);
  assert.equal(pixelOps.maskBoundsEqual({ x: 0, y: 0, w: 2, h: 2 }, { x: 0, y: 0, w: 2, h: 2 }), true);
  assert.equal(pixelOps.maskBoundsEqual({ x: 0, y: 0, w: 2, h: 2 }, { x: 0, y: 0, w: 1, h: 2 }), false);

  const sparseA = { sparse: true, full: true, w: 4, h: 2, count: 7, bounds: null, tiles: new Map([['0:0', new Uint8Array([0x7f])]]) };
  const sparseB = { ...sparseA, tiles: new Map([['0:0', new Uint8Array([0x7f])]]) };
  assert.equal(pixelOps.selectionMaskDataEqual(sparseA, sparseB), true);
  sparseB.tiles.set('0:0', new Uint8Array([0x3f]));
  assert.equal(pixelOps.selectionMaskDataEqual(sparseA, sparseB), false);
  sparseB.tiles = new Map([['0:0', new Uint8Array([0x7f])], ['1:0', true]]);
  assert.equal(pixelOps.selectionMaskDataEqual(sparseA, sparseB), false);

  const rect = { type: 'rect', x: 2, y: 3, w: 2, h: 2 };
  const matchingMask = { w: 32, h: 24, count: 4, bounds: { x: 2, y: 3, w: 2, h: 2 } };
  assert.equal(pixelOps.selectionEquals(rect, matchingMask), true);
  assert.equal(pixelOps.selectionEquals({ ...rect, x: -1 }, matchingMask), false);

  const differentStorage = {
    w: 4, h: 2, packed: false, data: new Uint8Array([1, 0, 1, 0, 0, 0, 0, 0]),
    count: 2, bounds: { x: 0, y: 0, w: 3, h: 1 },
  };
  const equivalentStorage = {
    w: 4, h: 2, packed: true, data: new Uint8Array([0b00000101]),
    count: 2, bounds: { x: 0, y: 0, w: 3, h: 1 },
  };
  assert.equal(pixelOps.selectionMaskDataEqual(differentStorage, equivalentStorage), true);
  differentStorage.data[2] = 0;
  assert.equal(pixelOps.selectionMaskDataEqual(differentStorage, equivalentStorage), false);
});

test('wand full-default detection validates dimensions and sparse exceptions', () => {
  const fullRect = { type: 'rect', x: 0, y: 0, w: 32, h: 24 };
  assert.equal(pixelOps.wandMaskHasFullDefault(fullRect, 32, 24), true);
  assert.equal(pixelOps.wandMaskHasFullDefault(fullRect, 31, 24), true, 'A rectangle extending beyond the document still covers every document pixel.');
  assert.equal(pixelOps.wandMaskHasFullDefault({ type: 'rect', x: 1, y: 0, w: 31, h: 24 }, 32, 24), false);
  assert.equal(pixelOps.wandMaskHasFullDefault({ type: 'rect', x: 0, y: 0, w: 0, h: 24 }, 32, 24), false);
  const sparse = { sparse: true, full: true, w: 32, h: 24, tiles: new Map() };
  assert.equal(pixelOps.wandMaskHasFullDefault(sparse, 32, 24), true);
  assert.equal(pixelOps.wandSelectionIsCompletelyFull(sparse, 32, 24), true);
  sparse.tiles.set('0:0', false);
  assert.equal(pixelOps.wandMaskHasFullDefault(sparse, 32, 24), true);
  assert.equal(pixelOps.wandSelectionIsCompletelyFull(sparse, 32, 24), false);
  assert.equal(pixelOps.wandMaskHasFullDefault({ w: 32, h: 24, count: 768 }, 32, 24), true);
  assert.equal(pixelOps.wandMaskHasFullDefault({ w: 32, h: 24, count: 'bad' }, 32, 24), false);
  assert.equal(pixelOps.wandMaskHasFullDefault({ sparse: true, full: true, w: 31, h: 24, tiles: new Map() }, 32, 24), false);
});

test('wand tile combination covers Add, Subtract and Intersect truth tables including tail bits', () => {
  const left = new Uint8Array([0b10101010, 0b00000001]);
  const right = new Uint8Array([0b11001100, 0b00000010]);
  assert.deepEqual(Array.from(pixelOps.combineWandTileBits(left, right, 'add', 10)), [0b11101110, 0b00000011]);
  assert.deepEqual(Array.from(pixelOps.combineWandTileBits(left, right, 'subtract', 10)), [0b00100010, 0b00000001]);
  assert.deepEqual(Array.from(pixelOps.combineWandTileBits(left, right, 'intersect', 10)), [0b10001000, 0]);
  assert.equal(pixelOps.combineWandTileBits(true, true, 'add', 10), true);
  assert.equal(pixelOps.combineWandTileBits(false, true, 'subtract', 10), false);
  assert.equal(pixelOps.combineWandTileBits(true, false, 'subtract', 10), true);
  assert.equal(pixelOps.combineWandTileBits(true, false, 'intersect', 10), false);
  assert.equal(pixelOps.combineWandTileBits(false, true, 'intersect', 10), false);
  const inverse = pixelOps.combineWandTileBits(true, right, 'subtract', 10);
  assert.deepEqual(Array.from(inverse), [0b00110011, 0b00000001]);
  const copied = pixelOps.cloneWandTileBits(right);
  assert.notEqual(copied, right);
  assert.deepEqual(Array.from(copied), Array.from(right));
});

test('wand result writer records sparse overrides, exact counts and half-open bounds', () => {
  const output = { sparse: true, full: false, tiles: new Map() };
  const bits = new Uint8Array([0b01001101, 0b00000110]);
  const result = pixelOps.writeWandTileResult(output, 0, 0, 4, 3, bits, false);
  assert.equal(result.count, 6);
  assert.deepEqual(plain(result.bounds), { x: 0, y: 0, w: 4, h: 3 });
  assert.equal(output.tiles.get('0:0'), bits);

  const selectedOutput = { sparse: true, full: false, tiles: new Map() };
  const selected = pixelOps.writeWandTileResult(selectedOutput, 0, 0, 4, 3, true, false);
  assert.equal(selected.count, 12);
  assert.equal(selectedOutput.tiles.get('0:0'), true);
  const emptyOutput = { sparse: true, full: true, tiles: new Map() };
  const empty = pixelOps.writeWandTileResult(emptyOutput, 1, 0, 4, 3, false, true);
  assert.equal(empty.count, 0);
  assert.equal(emptyOutput.tiles.get('1:0'), false);
  assert.equal(empty.bounds, null);
});

test('wand implicit-axis search handles forward, reverse and fully occupied axes', () => {
  const counts = new Map([[0, 3], [2, 2]]);
  assert.equal(pixelOps.findWandImplicitAxis([0, 2], counts, 4, 3, false), 1);
  assert.equal(pixelOps.findWandImplicitAxis([0, 2], counts, 4, 3, true), 3);
  assert.equal(pixelOps.findWandImplicitAxis([], new Map(), 4, 3, false), 0);
  assert.equal(pixelOps.findWandImplicitAxis([], new Map(), 4, 3, true), 3);
  assert.equal(pixelOps.findWandImplicitAxis([0, 1, 2, 3], new Map([[0, 3], [1, 3], [2, 3], [3, 3]]), 4, 3, false), null);
  assert.equal(pixelOps.findWandImplicitAxis([0, 1, 2, 3], new Map([[0, 3], [1, 3], [2, 3], [3, 3]]), 4, 3, true), null);
});

test('pixel image helpers compare uniform colors, exact bytes and cropped regions', () => {
  const uniform = { width: 3, height: 2, data: new Uint8ClampedArray(Array(6).fill([10, 20, 30, 255]).flat()) };
  assert.deepEqual(Array.from(pixelOps.imageDataUniformColor(uniform)), [10, 20, 30, 255]);
  assert.equal(pixelOps.imageDataUniformColor({ data: new Uint8ClampedArray(0) }), null);
  const mixed = { width: 3, height: 2, data: new Uint8ClampedArray(uniform.data) };
  mixed.data[4] = 11;
  assert.equal(pixelOps.imageDataUniformColor(mixed), null);
  assert.equal(pixelOps.sameFillPixelColor([1, 2, 3, 4], [1, 2, 3, 4]), true);
  assert.equal(pixelOps.sameFillPixelColor([1, 2, 3, 4], [1, 2, 3, 5]), false);
  assert.equal(pixelOps.sameFillPixelColor(null, [1, 2, 3, 4]), false);
  assert.equal(pixelOps.imageDataBytesEqual(uniform, { ...uniform, data: uniform.data.slice() }), true);
  assert.equal(pixelOps.imageDataBytesEqual(uniform, mixed), false);
  assert.equal(pixelOps.imageDataBytesEqual(uniform, { width: 2, height: 2, data: uniform.data }), false);
  assert.equal(pixelOps.imageDataMatchesColor(uniform, [10, 20, 30, 255]), true);
  assert.equal(pixelOps.imageDataMatchesColor(uniform, [0, 0, 0, 255]), false);

  const equalRegion = { ...uniform, data: uniform.data.slice() };
  equalRegion.data[0] = 0;
  assert.equal(pixelOps.imageDataRegionEquals(uniform, equalRegion, { x: 1, y: 0, w: 2, h: 2 }, { x: 0, y: 0 }), true);
  equalRegion.data[4] = 0;
  assert.equal(pixelOps.imageDataRegionEquals(uniform, equalRegion, { x: 1, y: 0, w: 2, h: 2 }, { x: 0, y: 0 }), false);
  assert.equal(pixelOps.imageDataRegionEquals(uniform, mixed, { x: 20, y: 20, w: 2, h: 2 }, { x: 0, y: 0 }), true);
  assert.equal(pixelOps.imageDataRegionEquals(uniform, mixed, { x: 1, y: 0, w: 1, h: 1 }, { x: 0, y: 0 }), false);
});

test('source-over no-op checks and rectangle unions preserve exact fill semantics', () => {
  const opaque = { width: 2, height: 1, data: new Uint8ClampedArray([10, 20, 30, 255, 10, 20, 30, 255]) };
  assert.equal(pixelOps.imageDataAlreadyMatchesSourceOverFill(opaque, [10, 20, 30, 255]), true);
  assert.equal(pixelOps.imageDataAlreadyMatchesSourceOverFill(opaque, [10, 20, 30, 128]), true);
  assert.equal(pixelOps.imageDataAlreadyMatchesSourceOverFill(opaque, [10, 20, 31, 128]), false);
  assert.equal(pixelOps.imageDataAlreadyMatchesSourceOverFill(opaque, [10, 20, 30, 0]), false);
  assert.deepEqual(pixelOps.compositeFillColorOverPixel([2, 3, 4, 255], [5, 6, 7, 255]), [7, 3, 7, 255]);
  assert.deepEqual(plain(pixelOps.unionRects(null, { x: 1, y: 2, w: 3, h: 4 })), { x: 1, y: 2, w: 3, h: 4 });
  assert.deepEqual(plain(pixelOps.unionRects({ x: 1, y: 2, w: 3, h: 4 }, null)), { x: 1, y: 2, w: 3, h: 4 });
  assert.equal(pixelOps.unionRects(null, null), null);
  assert.deepEqual(plain(pixelOps.unionRects({ x: 4, y: 5, w: 2, h: 2 }, { x: 1, y: 3, w: 5, h: 6 })), { x: 1, y: 3, w: 5, h: 6 });
});
