'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const root = path.resolve(__dirname, '../..');
const historySource = fs.readFileSync(path.join(root, 'js/document/history.js'), 'utf8');

class TestCanvas {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.pixels = new Uint8ClampedArray(width * height * 4);
    this.context = new TestContext(this);
  }

  getContext() {
    return this.context;
  }
}

class TestSparseCanvas extends TestCanvas {
  constructor(width, height) {
    super(width, height);
    this.isSparseSurface = true;
    this.baseColor = null;
    this.tiles = new Map();
    this.revision = 0;
  }

  getTile(tx, ty, create = false) {
    if (!Number.isInteger(tx) || !Number.isInteger(ty) || tx < 0 || ty < 0) return null;
    const x = tx * 256;
    const y = ty * 256;
    if (x >= this.width || y >= this.height) return null;
    const key = `${tx}:${ty}`;
    let tile = this.tiles.get(key);
    if (!tile && create) {
      tile = { key, tx, ty, x, y, width: Math.min(256, this.width - x), height: Math.min(256, this.height - y), solidColor: null };
      this.tiles.set(key, tile);
    }
    return tile || null;
  }

  forEachTileInRange(left, top, right, bottom, callback) {
    const tx0 = Math.max(0, Math.floor(left / 256));
    const ty0 = Math.max(0, Math.floor(top / 256));
    const tx1 = Math.min(Math.ceil(this.width / 256) - 1, Math.floor((right - 1) / 256));
    const ty1 = Math.min(Math.ceil(this.height / 256) - 1, Math.floor((bottom - 1) / 256));
    let count = 0;
    for (const tile of this.tiles.values()) {
      if (tile.tx < tx0 || tile.tx > tx1 || tile.ty < ty0 || tile.ty > ty1) continue;
      callback(tile);
      count++;
    }
    return count;
  }

  removeTile(tx, ty) {
    const tile = this.getTile(tx, ty, false);
    if (!tile) return false;
    this.tiles.delete(tile.key);
    for (let row = tile.y; row < tile.y + tile.height; row++) {
      const start = (row * this.width + tile.x) * 4;
      this.pixels.fill(0, start, start + tile.width * 4);
    }
    return true;
  }

  removeTileIfEmpty(tx, ty) {
    const tile = this.getTile(tx, ty, false);
    if (!tile) return false;
    if (tile.solidColor) return tile.solidColor[3] === 0 && !this.baseColor ? this.removeTile(tx, ty) : false;
    for (let row = tile.y; row < tile.y + tile.height; row++) {
      let offset = (row * this.width + tile.x) * 4 + 3;
      for (let column = 0; column < tile.width; column++, offset += 4) {
        if (this.pixels[offset] !== 0) return false;
      }
    }
    return this.baseColor ? false : this.removeTile(tx, ty);
  }

  setSolidTile(tx, ty, color, touch = true) {
    const tile = this.getTile(tx, ty, true);
    tile.solidColor = Array.from(color);
    for (let row = tile.y; row < tile.y + tile.height; row++) {
      let offset = (row * this.width + tile.x) * 4;
      for (let column = 0; column < tile.width; column++, offset += 4) this.pixels.set(color, offset);
    }
    if (touch) this.touch();
    return tile;
  }

  touch() {
    this.revision++;
  }
}

class TestContext {
  constructor(canvas) {
    this.canvas = canvas;
  }

  getImageData(x, y, width, height) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let row = 0; row < height; row++) {
      const source = ((y + row) * this.canvas.width + x) * 4;
      data.set(this.canvas.pixels.subarray(source, source + width * 4), row * width * 4);
    }
    return { data, width, height };
  }

  createImageData(width, height) {
    return { data: new Uint8ClampedArray(width * height * 4), width, height };
  }

  putImageData(image, dx, dy, sourceX = 0, sourceY = 0, width = image.width, height = image.height) {
    for (let row = sourceY; row < sourceY + height; row++) {
      const targetY = dy + row - sourceY;
      if (targetY < 0 || targetY >= this.canvas.height) continue;
      const targetX = dx;
      const from = (row * image.width + sourceX) * 4;
      const to = (targetY * this.canvas.width + targetX) * 4;
      const length = Math.max(0, Math.min(width, this.canvas.width - targetX)) * 4;
      if (length) this.canvas.pixels.set(image.data.subarray(from, from + length), to);
    }
  }
}

function makeHistoryHarness(width = 300, height = 280, suppliedCanvas = null) {
  const canvas = suppliedCanvas || new TestCanvas(width, height);
  const state = {
    canvasW: width,
    canvasH: height,
    layers: [{ name: 'Layer 1', visible: true, canvas }],
    activeLayerIndex: 0,
    history: [],
    historyIndex: -1,
    selection: null,
    floating: null,
    lastFill: null,
    lastWand: null,
    view: { x: 0, y: 0, scale: 1 },
    primary: [0, 0, 0, 255],
    secondary: [255, 255, 255, 255],
    textStyle: {},
    textField: null,
  };
  const sandbox = {
    state,
    crypto: webcrypto,
    navigator: { storage: null },
    queueMicrotask,
    console: { error() {}, warn() {} },
    document: {},
    syncPressedAccessibility() {},
    resolveFontFamily(value) { return value; },
    fontFamilyCss(value) { return value; },
    invalidateCompositeRect() {},
    Map,
    WeakMap,
    Set,
    Uint8Array,
    Uint8ClampedArray,
    ArrayBuffer,
    Math,
    Number,
    BigInt,
    Error,
    RangeError,
    documentRecoveryRequired: false,
    historyRestorePending: false,
    savingProject: false,
    testRevision: 0,
    markDocumentRevision() {},
    layerSurfaceIs(canvas) { return canvas?.isSparseSurface === true; },
    lastCursorCanvas: null,
    $: () => ({ classList: { toggle() {} }, style: {}, textContent: '', setAttribute() {}, removeAttribute() {} }),
    $$: () => [],
    invalidateMaskCaches() {},
    invalidateComposite() {},
    invalidateFill() {},
    updateLayerList() {},
    updateSwatches() {},
    buildExtra() {},
    updateCursor() {},
    updateInfo() {},
    updateHistoryButtons() {},
    renderBase() {},
    renderOverlay() {},
    applyTextFieldDOM() {},
    removeTFHandles() {},
    showOperationError() {},
    hasActiveDocumentGesture() { return false; },
    rasterizeTextField() { return true; },
    clamp(value, min, max) { return Math.min(max, Math.max(min, value)); },
    invalidateLayerLayoutCache() {},
  };
  sandbox.setDocumentRecoveryRequired = value => {
    sandbox.documentRecoveryRequired = Boolean(value);
  };

  vm.createContext(sandbox);
  vm.runInContext(historySource, sandbox, { filename: 'js/document/history.js' });
  vm.runInContext(`
    state.history = [documentSnapshot(state.layers, state.canvasW, state.canvasH, 0, null, null)];
    state.historyIndex = 0;
    rebuildHistoryCanvasIndex();
  `, sandbox);
  return { sandbox, state, canvas, width, height };
}

test('OPFS session identifiers use the secure-context UUID API', () => {
  const { sandbox } = makeHistoryHarness();
  const id = vm.runInContext('createHistoryStorageSessionId()', sandbox);
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
});
test('OPFS session identifiers retain secure randomness without randomUUID', () => {
  const { sandbox } = makeHistoryHarness();
  sandbox.crypto = { getRandomValues: bytes => webcrypto.getRandomValues(bytes) };
  const id = vm.runInContext('createHistoryStorageSessionId()', sandbox);
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
});

function getPixel(canvas, x, y) {
  return Array.from(canvas.pixels.subarray((y * canvas.width + x) * 4, (y * canvas.width + x) * 4 + 4));
}

function mutatePixel(harness, x, y, rgba) {
  const { sandbox, canvas } = harness;
  sandbox.targetMutation = { x, y, rgba };
  vm.runInContext(`withDocumentMutation([{ layer: state.layers[0], rect: { x: targetMutation.x, y: targetMutation.y, w: 1, h: 1 } }], () => {
    const { x, y, rgba } = targetMutation;
    markLayerDirty(state.layers[0], { x, y, w: 1, h: 1 });
    const offset = (y * state.canvasW + x) * 4;
    state.layers[0].canvas.pixels.set(rgba, offset);
    pushHistory();
  });`, sandbox);
  return canvas;
}

test('history range primitives validate keys, use wide buckets and prune removed ranges', () => {
  const harness = makeHistoryHarness(1, 1);
  const { sandbox } = harness;
  const ImageDataStub = class {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      this.data = new Uint8ClampedArray(width * height * 4);
    }
  };
  sandbox.ImageData = ImageDataStub;
  const result = vm.runInContext(`(() => {
    const valid = parseHistoryTileKey('12:34');
    const invalid = [null, 4, '', ':2', '-1:0', '1:-2', '1:2:3', 'x:0', '9007199254740992:0']
      .map(parseHistoryTileKey);
    const small = { tx0: 0, ty0: 0, tx1: 2, ty1: 2 };
    const wide = { tx0: 0, ty0: 0, tx1: 40, ty1: 40 };
    const disjoint = { tx0: 80, ty0: 80, tx1: 81, ty1: 81 };
    const ranges = [small, wide, disjoint];
    const index = getHistoryRangeIndex(ranges);
    const localHits = findHistoryRangeOverlaps(index, { tx0: 1, ty0: 1, tx1: 3, ty1: 3 });
    const wideHits = findHistoryRangeOverlaps(index, { tx0: 20, ty0: 20, tx1: 21, ty1: 21 });
    const store = { ranges: [], startSnapshotId: 7 };
    const appendIndex = { length: 0, buckets: new Map(), wide: [] };
    const first = { tx0: 0, ty0: 0, tx1: 1, ty1: 1 };
    const second = { tx0: 40, ty0: 40, tx1: 80, ty1: 80 };
    appendHistoryRange(store, appendIndex, first);
    appendHistoryRange(store, appendIndex, second);
    const beforeRemoval = { length: appendIndex.length, wide: appendIndex.wide.length, buckets: appendIndex.buckets.size };
    const removed = removeHistoryRange(store, appendIndex, first);
    const missingRemoval = removeHistoryRange(store, appendIndex, first);
    const image = getEmptyHistoryTileImage(3, 5);
    const reusedImage = getEmptyHistoryTileImage(3, 5);
    const otherImage = getEmptyHistoryTileImage(5, 3);
    return {
      valid, invalid,
      localHits: localHits.length,
      wideHits: wideHits.length,
      wideIsIndexed: index.wide.includes(wide),
      intersect: historyRangesIntersect(small, { tx0: 2, ty0: 2, tx1: 4, ty1: 4 }),
      disjoint: historyRangesIntersect(small, disjoint),
      beforeRemoval,
      removed, missingRemoval,
      afterRemoval: { ranges: store.ranges.length, length: appendIndex.length, wide: appendIndex.wide.length },
      emptyImageReused: image === reusedImage,
      emptyImageDifferentShape: image !== otherImage,
      emptyDataMarked: isEmptyHistoryTileData(image.data),
      copiedDataMarked: isEmptyHistoryTileData(image.data.slice()),
      sparseSurface: historyLayerHasSparseTiles({ isSparseSurface: true }),
      normalCanvas: historyLayerHasSparseTiles({ isSparseSurface: false }),
    };
  })()`, sandbox);
  assert.equal(result.valid.tx, 12);
  assert.equal(result.valid.ty, 34);
  assert.ok(result.invalid.every(value => value === null));
  assert.equal(result.localHits, 2);
  assert.equal(result.wideHits, 1);
  assert.equal(result.wideIsIndexed, true);
  assert.equal(result.intersect, true);
  assert.equal(result.disjoint, false);
  assert.deepEqual(JSON.parse(JSON.stringify(result.beforeRemoval)), { length: 2, wide: 1, buckets: 1 });
  assert.equal(result.removed, true);
  assert.equal(result.missingRemoval, false);
  assert.deepEqual(JSON.parse(JSON.stringify(result.afterRemoval)), { ranges: 1, length: 1, wide: 1 });
  assert.equal(result.emptyImageReused, true);
  assert.equal(result.emptyImageDifferentShape, true);
  assert.equal(result.emptyDataMarked, true);
  assert.equal(result.copiedDataMarked, false);
  assert.equal(result.sparseSurface, true);
  assert.equal(result.normalCanvas, false);
});


test('history tile-range lookup stays indexed across many disjoint rectangles', () => {
  const harness = makeHistoryHarness(1, 1);
  const record = vm.runInContext('historyCanvasIndex.get(state.layers[0].canvas)[0]', harness.sandbox);
  const entry = harness.state.history[0];
  harness.sandbox.rangeRecordForTest = record;
  harness.sandbox.rangeEntryForTest = entry;
  const ranges = 16000;
  harness.sandbox.rangeCountForTest = ranges;
  const result = vm.runInContext(`(() => {
    for (let index = 0; index < rangeCountForTest; index++) {
      const tx = index * 3;
      const ty = (index % 97) * 11;
      addHistoryTileRange(rangeRecordForTest, { tx0: tx, ty0: ty, tx1: tx + 1, ty1: ty + 1 }, index, 0);
    }
    const store = rangeRecordForTest.coverageStore;
    return {
      first: historyTileRangeCovers(rangeEntryForTest, rangeRecordForTest.canvas, 0, 0, rangeRecordForTest),
      middle: historyTileRangeCovers(rangeEntryForTest, rangeRecordForTest.canvas, 23997, (7999 % 97) * 11, rangeRecordForTest),
      last: historyTileRangeCovers(rangeEntryForTest, rangeRecordForTest.canvas, 47998, (15999 % 97) * 11, rangeRecordForTest),
      outside: historyTileRangeCovers(rangeEntryForTest, rangeRecordForTest.canvas, 47999, (15999 % 97) * 11, rangeRecordForTest),
      count: store.ranges.length,
    };
  })()`, harness.sandbox);
  assert.equal(result.first, true);
  assert.equal(result.middle, true);
  assert.equal(result.last, true);
  assert.equal(result.outside, false);
  assert.equal(result.count, ranges);
});

test('history tile coverage coalesces repeated edits and preserves exact overlaps', () => {
  const harness = makeHistoryHarness(1, 1);
  const record = vm.runInContext('historyCanvasIndex.get(state.layers[0].canvas)[0]', harness.sandbox);
  harness.sandbox.rangeRecordForTest = record;
  const initialId = harness.state.history[0].id;
  const result = vm.runInContext(`(() => {
    const record = rangeRecordForTest;
    const canvas = record.canvas;
    const firstId = ${initialId};
    for (let offset = 0; offset < 5000; offset++) {
      addHistoryTileRange(record, { tx0: 4, ty0: 7, tx1: 4, ty1: 7 }, offset, 0);
    }
    const repeatedCount = record.coverageStore.ranges.length;
    const repeatedEndGeneration = record.coverageStore.ranges[0].endGeneration;
    const repeatedEndIndex = record.coverageStore.ranges[0].endIndex;
    addHistoryTileRange(record, { tx0: 0, ty0: 0, tx1: 9, ty1: 9 }, 5001, 0);
    addHistoryTileRange(record, { tx0: 5, ty0: 5, tx1: 14, ty1: 14 }, 5002, 0);
    const oldSnapshot = { id: firstId + 5001 };
    const newSnapshot = { id: firstId + 5002 };
    return {
      repeatedCount,
      repeatedEndGeneration,
      repeatedEndIndex,
      disjointCount: record.coverageStore.ranges.length,
      oldTopLeft: historyTileRangeCovers(oldSnapshot, canvas, 1, 1, record, 5001),
      oldOverlap: historyTileRangeCovers(oldSnapshot, canvas, 7, 7, record, 5001),
      oldNewArea: historyTileRangeCovers(oldSnapshot, canvas, 12, 12, record, 5001),
      newTopLeft: historyTileRangeCovers(newSnapshot, canvas, 1, 1, record, 5002),
      newOverlap: historyTileRangeCovers(newSnapshot, canvas, 7, 7, record, 5002),
      newArea: historyTileRangeCovers(newSnapshot, canvas, 12, 12, record, 5002),
      uniqueCells: new Set(record.coverageStore.ranges.flatMap(range => {
        const cells = [];
        for (let y = range.ty0; y <= range.ty1; y++) for (let x = range.tx0; x <= range.tx1; x++) cells.push(x + ':' + y);
        return cells;
      })).size,
      representedCells: record.coverageStore.ranges.reduce((sum, range) => sum + (range.tx1 - range.tx0 + 1) * (range.ty1 - range.ty0 + 1), 0),
    };
  })()`, harness.sandbox);
  assert.equal(result.repeatedCount, 1);
  assert.equal(result.repeatedEndGeneration, 0);
  assert.equal(result.repeatedEndIndex, 4999);
  assert.equal(result.oldTopLeft, true);
  assert.equal(result.oldOverlap, true);
  assert.equal(result.oldNewArea, true);
  assert.equal(result.newTopLeft, false);
  assert.equal(result.newOverlap, true);
  assert.equal(result.newArea, true);
  assert.equal(result.uniqueCells, result.representedCells);
});

test('sparse tile coverage respects snapshot identity and position when the current snapshot is replaced ahead of a redo branch', () => {
  const harness = makeHistoryHarness(1, 1);
  const { sandbox, state, canvas } = harness;
  vm.runInContext(`state.history.push(documentSnapshot(state.layers, state.canvasW, state.canvasH, 0, null, null));
    state.history.push(documentSnapshot(state.layers, state.canvasW, state.canvasH, 0, null, null));
    state.historyIndex = 1;
    rebuildHistoryCanvasIndex();`, sandbox);
  const originalCurrent = state.history[1];
  const record = vm.runInContext('historyCanvasIndex.get(state.layers[0].canvas)[0]', sandbox);
  sandbox.recordForReplacementTest = record;
  sandbox.originalCurrentForReplacementTest = originalCurrent;
  sandbox.canvasForReplacementTest = canvas;
  const result = vm.runInContext(`(() => {
    addHistoryTileRange(recordForReplacementTest, { tx0: 0, ty0: 0, tx1: 0, ty1: 0 }, 1, 0);
    replaceTopHistory();
    const replaced = state.history[1];
    const future = state.history[2];
    const beforeSecondEdit = {
      previousCovered: historyTileRangeCovers(state.history[0], canvasForReplacementTest, 0, 0, recordForReplacementTest, 0),
      replacedCovered: historyTileRangeCovers(replaced, canvasForReplacementTest, 0, 0, recordForReplacementTest, 1),
      futureCovered: historyTileRangeCovers(future, canvasForReplacementTest, 0, 0, recordForReplacementTest, 2),
    };
    addHistoryTileRange(recordForReplacementTest, { tx0: 2, ty0: 0, tx1: 2, ty1: 0 }, 1, replaced.coverageGeneration);
    return {
      beforeSecondEdit,
      afterSecondEdit: {
        previousCovered: historyTileRangeCovers(state.history[0], canvasForReplacementTest, 2, 0, recordForReplacementTest, 0),
        replacedCovered: historyTileRangeCovers(replaced, canvasForReplacementTest, 2, 0, recordForReplacementTest, 1),
        futureCovered: historyTileRangeCovers(future, canvasForReplacementTest, 2, 0, recordForReplacementTest, 2),
      },
      rangeCount: recordForReplacementTest.coverageStore.ranges.length,
    };
  })()`, sandbox);
  assert.equal(result.beforeSecondEdit.previousCovered, true);
  assert.equal(result.beforeSecondEdit.replacedCovered, false);
  assert.equal(result.beforeSecondEdit.futureCovered, false);
  assert.equal(result.afterSecondEdit.previousCovered, true);
  assert.equal(result.afterSecondEdit.replacedCovered, true);
  assert.equal(result.afterSecondEdit.futureCovered, false);
  assert.equal(result.rangeCount, 2);
});

test('tile coverage keeps the newest temporal marker across partial overlaps', () => {
  const harness = makeHistoryHarness(1, 1);
  const record = vm.runInContext('historyCanvasIndex.get(state.layers[0].canvas)[0]', harness.sandbox);
  harness.sandbox.rangeRecordForTest = record;
  const result = vm.runInContext(`(() => {
    addHistoryTileRange(rangeRecordForTest, { tx0: 0, ty0: 0, tx1: 9, ty1: 9 }, 5, 0);
    addHistoryTileRange(rangeRecordForTest, { tx0: 5, ty0: 5, tx1: 14, ty1: 14 }, 3, 0);
    const ranges = rangeRecordForTest.coverageStore.ranges;
    return {
      overlapAtFour: historyTileRangeCovers({ coverageGeneration: 0 }, rangeRecordForTest.canvas, 7, 7, rangeRecordForTest, 4),
      extensionAtFour: historyTileRangeCovers({ coverageGeneration: 0 }, rangeRecordForTest.canvas, 12, 12, rangeRecordForTest, 4),
      extensionAtTwo: historyTileRangeCovers({ coverageGeneration: 0 }, rangeRecordForTest.canvas, 12, 12, rangeRecordForTest, 2),
      rangeCount: ranges.length,
      uniqueCells: new Set(ranges.flatMap(range => {
        const cells = [];
        for (let y = range.ty0; y <= range.ty1; y++) for (let x = range.tx0; x <= range.tx1; x++) cells.push(x + ':' + y);
        return cells;
      })).size,
      representedCells: ranges.reduce((sum, range) => sum + (range.tx1 - range.tx0 + 1) * (range.ty1 - range.ty0 + 1), 0),
      overlapMarker: ranges.find(range => range.tx0 <= 7 && range.tx1 >= 7 && range.ty0 <= 7 && range.ty1 >= 7)?.endIndex,
    };
  })()`, harness.sandbox);
  assert.equal(result.overlapAtFour, true);
  assert.equal(result.extensionAtFour, false);
  assert.equal(result.extensionAtTwo, true);
  assert.equal(result.uniqueCells, result.representedCells);
  assert.equal(result.overlapMarker, 5);
});

test('tile coverage generation distinguishes metadata replacement from pixel replacement', () => {
  const harness = makeHistoryHarness(1, 1);
  const { sandbox, canvas } = harness;
  vm.runInContext(`state.history.push(documentSnapshot(state.layers, state.canvasW, state.canvasH, 0, null, null));
    state.history.push(documentSnapshot(state.layers, state.canvasW, state.canvasH, 0, null, null));
    state.historyIndex = 1;
    rebuildHistoryCanvasIndex();`, sandbox);
  const record = vm.runInContext('historyCanvasIndex.get(state.layers[0].canvas)[0]', sandbox);
  sandbox.recordForGenerationTest = record;
  sandbox.canvasForGenerationTest = canvas;
  const result = vm.runInContext(`(() => {
    addHistoryTileRange(recordForGenerationTest, { tx0: 1, ty0: 1, tx1: 1, ty1: 1 }, 1, 0);
    replaceTopHistory({ preservePixelCoverage: true });
    const metadataReplacement = state.history[1];
    const metadataCovered = historyTileRangeCovers(metadataReplacement, canvasForGenerationTest, 1, 1, recordForGenerationTest, 1);
    replaceTopHistory();
    const pixelReplacement = state.history[1];
    const pixelCoveredBeforeRecapture = historyTileRangeCovers(pixelReplacement, canvasForGenerationTest, 1, 1, recordForGenerationTest, 1);
    const olderSnapshotCovered = historyTileRangeCovers(state.history[0], canvasForGenerationTest, 1, 1, recordForGenerationTest, 0);
    addHistoryTileRange(recordForGenerationTest, { tx0: 1, ty0: 1, tx1: 1, ty1: 1 }, 1, pixelReplacement.coverageGeneration);
    addHistoryTileRange(recordForGenerationTest, { tx0: 1, ty0: 1, tx1: 1, ty1: 1 }, 0, 0);
    return {
      metadataGeneration: metadataReplacement.coverageGeneration,
      metadataCovered,
      pixelGeneration: pixelReplacement.coverageGeneration,
      pixelCoveredBeforeRecapture,
      olderSnapshotCovered,
      pixelCoveredAfterRecapture: historyTileRangeCovers(pixelReplacement, canvasForGenerationTest, 1, 1, recordForGenerationTest, 1),
      rangeGeneration: recordForGenerationTest.coverageStore.ranges[0].endGeneration,
      rangeIndex: recordForGenerationTest.coverageStore.ranges[0].endIndex,
      futureCovered: historyTileRangeCovers(state.history[2], canvasForGenerationTest, 1, 1, recordForGenerationTest, 2),
    };
  })()`, sandbox);
  assert.equal(result.metadataGeneration, 0);
  assert.equal(result.metadataCovered, true);
  assert.equal(result.pixelGeneration, 1);
  assert.equal(result.pixelCoveredBeforeRecapture, false);
  assert.equal(result.olderSnapshotCovered, true);
  assert.equal(result.pixelCoveredAfterRecapture, false);
  assert.equal(result.rangeGeneration, 1);
  assert.equal(result.rangeIndex, 1);
  assert.equal(result.futureCovered, false);
});


test('history dirty-range tracking deduplicates many sparse edits with keyed storage', () => {
  const harness = makeHistoryHarness(32, 32);
  const result = vm.runInContext(`(() => {
    const mutation = { historyCoverageDirtyRanges: new Map() };
    const canvas = state.layers[0].canvas;
    for (let index = 0; index < 2048; index++) {
      const x = index % 256;
      const range = { tx0: x, ty0: 0, tx1: x, ty1: 0 };
      recordHistoryCoverageDirtyRange(mutation, canvas, range);
      recordHistoryCoverageDirtyRange(mutation, canvas, range);
    }
    const ranges = mutation.historyCoverageDirtyRanges.get(canvas);
    return {
      isMap: ranges instanceof Map,
      count: ranges.size,
      first: ranges.get('0:0:0:0'),
      last: ranges.get('255:0:255:0'),
    };
  })()`, harness.sandbox);
  assert.equal(result.isMap, true);
  assert.equal(result.count, 256);
  assert.equal(result.first.tx0, 0);
  assert.equal(result.first.tx1, 0);
  assert.equal(result.last.tx0, 255);
  assert.equal(result.last.tx1, 255);
});

test('pixel replacement excludes only the changed sparse tiles at its history position and keeps future coverage', () => {
  const canvas = new TestSparseCanvas(32, 32);
  const harness = makeHistoryHarness(32, 32, canvas);
  const { sandbox } = harness;
  vm.runInContext(`state.history.push(documentSnapshot(state.layers, state.canvasW, state.canvasH, 0, null, null));
    state.history.push(documentSnapshot(state.layers, state.canvasW, state.canvasH, 0, null, null));
    state.history.push(documentSnapshot(state.layers, state.canvasW, state.canvasH, 0, null, null));
    state.historyIndex = 1;
    rebuildHistoryCanvasIndex();`, sandbox);
  vm.runInContext(`addHistoryTileRange(historyCanvasIndex.get(state.layers[0].canvas)[0],
    { tx0: 0, ty0: 0, tx1: 1, ty1: 0 }, 3, 0);`, sandbox);
  const transaction = vm.runInContext('beginDocumentMutation()', sandbox);
  sandbox.transactionForCoverageHole = transaction;
  vm.runInContext(`runDocumentMutation(transactionForCoverageHole, () => {
    const layer = state.layers[0];
    markLayerDirty(layer, { x: 7, y: 9, w: 1, h: 1 });
    const tile = layer.canvas.getTile(0, 0, true);
    tile.solidColor = null;
    layer.canvas.pixels.set([180, 90, 45, 255], (9 * state.canvasW + 7) * 4);
    layer.canvas.touch();
    replaceTopHistory();
  });
  transactionForCoverageHole.commit();`, sandbox);
  const coverage = vm.runInContext(`(() => {
    const target = state.history[1];
    const canvas = state.layers[0].canvas;
    const record = historyCanvasIndex.get(canvas)[0];
    return {
      older: historyTileRangeCovers(state.history[0], canvas, 0, 0, record, 0),
      replaced: historyTileRangeCovers(target, canvas, 0, 0, record, 1),
      future: historyTileRangeCovers(state.history[2], canvas, 0, 0, record, 2),
      farTile: historyTileRangeCovers(target, canvas, 1, 0, record, 1),
      generation: target.coverageGeneration,
      holeCount: record.coverageStore.ranges.find(range => range.tx0 <= 0 && range.tx1 >= 0 && range.ty0 <= 0 && range.ty1 >= 0).holes.get(1).points.size,
    };
  })()`, sandbox);
  assert.equal(coverage.older, true);
  assert.equal(coverage.replaced, false);
  assert.equal(coverage.future, true);
  assert.equal(coverage.farTile, true);
  assert.equal(coverage.generation, 1);
  assert.equal(coverage.holeCount, 1);
  vm.runInContext('undo()', sandbox);
  assert.deepEqual(getPixel(canvas, 7, 9), [0, 0, 0, 0]);
  vm.runInContext('redo()', sandbox);
  assert.deepEqual(getPixel(canvas, 7, 9), [180, 90, 45, 255]);
  canvas.getTile(0, 0, true);
  vm.runInContext('redo()', sandbox);
  assert.deepEqual(getPixel(canvas, 7, 9), [0, 0, 0, 0]);
});

test('pixel replacement coverage holes roll back with a failed document mutation', () => {
  const canvas = new TestSparseCanvas(32, 32);
  const harness = makeHistoryHarness(32, 32, canvas);
  const { sandbox, state } = harness;
  vm.runInContext(`state.history.push(documentSnapshot(state.layers, state.canvasW, state.canvasH, 0, null, null));
    state.history.push(documentSnapshot(state.layers, state.canvasW, state.canvasH, 0, null, null));
    state.historyIndex = 1;
    rebuildHistoryCanvasIndex();`, sandbox);
  vm.runInContext(`addHistoryTileRange(historyCanvasIndex.get(state.layers[0].canvas)[0],
    { tx0: 0, ty0: 0, tx1: 0, ty1: 0 }, 2, 0);`, sandbox);
  const originalSnapshot = state.history[1];
  assert.throws(() => vm.runInContext(`withDocumentMutation([], transaction => {
    markLayerDirty(state.layers[0], { x: 3, y: 4, w: 1, h: 1 });
    replaceTopHistory();
    throw new Error('injected replacement rollback');
  });`, sandbox), /injected replacement rollback/);
  assert.strictEqual(state.history[1], originalSnapshot);
  const result = vm.runInContext(`(() => {
    const canvas = state.layers[0].canvas;
    const record = historyCanvasIndex.get(canvas)[0];
    return {
      coverage: historyTileRangeCovers(state.history[1], canvas, 0, 0, record, 1),
      holes: record.coverageStore.ranges[0].holes?.size || 0,
    };
  })()`, sandbox);
  assert.equal(result.coverage, true);
  assert.equal(result.holes, 0);
});

test('branching clips future tile coverage and restores the clip when a transaction rolls back', () => {
  const canvas = new TestSparseCanvas(32, 32);
  const harness = makeHistoryHarness(32, 32, canvas);
  const { sandbox, state } = harness;
  vm.runInContext(`state.history.push(documentSnapshot(state.layers, state.canvasW, state.canvasH, 0, null, null));
    state.history.push(documentSnapshot(state.layers, state.canvasW, state.canvasH, 0, null, null));
    state.historyIndex = 2;
    rebuildHistoryCanvasIndex();`, sandbox);
  const range = vm.runInContext(`(() => {
    const record = historyCanvasIndex.get(state.layers[0].canvas)[0];
    addHistoryTileRange(record, { tx0: 0, ty0: 0, tx1: 0, ty1: 0 }, 2, 0);
    addHistoryCoverageHole(record, { tx0: 0, ty0: 0, tx1: 0, ty1: 0 }, 2);
    return record.coverageStore.ranges[0];
  })()`, sandbox);
  state.historyIndex = 1;
  assert.equal(range.endIndex, 2);
  assert.equal(range.holes.get(2).points.size, 1);
  assert.throws(() => vm.runInContext(`(() => {
    const transaction = beginDocumentMutation();
    try {
      runDocumentMutation(transaction, () => {
        pushHistory();
        throw new Error('rollback after branch');
      });
    } catch (error) {
      transaction.rollback();
      throw error;
    }
  })()`, sandbox), /rollback after branch/);
  assert.equal(state.history.length, 3);
  assert.equal(state.historyIndex, 1);
  assert.equal(range.endIndex, 2);
  assert.equal(range.holes.get(2).points.size, 1);
  vm.runInContext('pushHistory()', sandbox);
  const currentRecord = vm.runInContext('historyCanvasIndex.get(state.layers[0].canvas)[0]', sandbox);
  assert.equal(state.history.length, 3);
  assert.equal(state.historyIndex, 2);
  assert.equal(currentRecord.coverageStore.ranges[0].endIndex, 1);
  assert.equal(currentRecord.coverageStore.ranges[0].holes?.has(2) || false, false);
  const covered = vm.runInContext(`({
    previous: historyTileRangeCovers(state.history[0], state.layers[0].canvas, 0, 0, historyCanvasIndex.get(state.layers[0].canvas)[0], 0),
    branchPoint: historyTileRangeCovers(state.history[1], state.layers[0].canvas, 0, 0, historyCanvasIndex.get(state.layers[0].canvas)[0], 1),
    branch: historyTileRangeCovers(state.history[2], state.layers[0].canvas, 0, 0, historyCanvasIndex.get(state.layers[0].canvas)[0], 2),
  })`, sandbox);
  assert.equal(covered.previous, true);
  assert.equal(covered.branchPoint, true);
  assert.equal(covered.branch, false);
});

test('discarded coverage stores are pruned on commit and transient branch stores are pruned on rollback', () => {
  const harness = makeHistoryHarness(8, 8);
  const { sandbox, state } = harness;
  sandbox.reusableBranchLayer = { name: 'Branch layer', visible: true, canvas: new TestCanvas(8, 8) };
  const addBranchLayer = () => vm.runInContext(`withDocumentMutation([], transaction => {
    const layer = reusableBranchLayer;
    transaction.insertLayer(state.layers.length, layer);
    pushHistory({ kind: 'insert', index: state.layers.length - 1, layer });
  });`, sandbox);

  addBranchLayer();
  const firstStore = vm.runInContext(`(() => {
    const canvas = reusableBranchLayer.canvas;
    const record = historyCanvasIndex.get(canvas)[0];
    addHistoryTileRange(record, { tx0: 0, ty0: 0, tx1: 0, ty1: 0 }, state.historyIndex, 0);
    return record.coverageStore;
  })()`, sandbox);
  const stores = vm.runInContext('historyCoverageStores.get(reusableBranchLayer.canvas)', sandbox);
  assert.equal(stores.size, 1);
  vm.runInContext('undo()', sandbox);

  const rollbackTransaction = vm.runInContext('beginDocumentMutation()', sandbox);
  sandbox.branchTransactionForTest = rollbackTransaction;
  vm.runInContext(`runDocumentMutation(branchTransactionForTest, () => {
    const layer = reusableBranchLayer;
    branchTransactionForTest.insertLayer(state.layers.length, layer);
    pushHistory({ kind: 'insert', index: state.layers.length - 1, layer });
  });`, sandbox);
  assert.equal(stores.size, 2);
  assert.equal(rollbackTransaction.historyCoverageStoreCleanupCanvases.has(sandbox.reusableBranchLayer.canvas), true);
  rollbackTransaction.rollback();

  assert.equal(state.history.length, 2);
  assert.equal(state.historyIndex, 0);
  assert.equal(state.layers.length, 1);
  assert.equal(stores.size, 1);
  assert.equal(stores.get(firstStore.startSnapshotId), firstStore);
  assert.equal(firstStore.ranges.length, 1);

  addBranchLayer();
  assert.equal(stores.size, 1);
  const currentRecord = vm.runInContext('historyCanvasIndex.get(reusableBranchLayer.canvas)[0]', sandbox);
  assert.notStrictEqual(currentRecord.coverageStore, firstStore);
  assert.equal(stores.get(currentRecord.startId), currentRecord.coverageStore);
  assert.equal(stores.size, 1);

  for (let index = 0; index < 12; index++) {
    vm.runInContext('undo()', sandbox);
    addBranchLayer();
    assert.equal(stores.size, 1);
  }
  vm.runInContext('undo(); redo()', sandbox);
  assert.equal(state.layers.length, 2);
  assert.equal(vm.runInContext('historyCoverageStores.get(reusableBranchLayer.canvas).size', sandbox), 1);
});

test('retained history coverage stores survive branch pruning until the retained branch is restored or released', () => {
  const harness = makeHistoryHarness(8, 8);
  const { sandbox, state } = harness;
  sandbox.reusableBranchLayer = { name: 'Retained layer', visible: true, canvas: new TestCanvas(8, 8) };
  vm.runInContext(`withDocumentMutation([], transaction => {
    const layer = reusableBranchLayer;
    transaction.insertLayer(state.layers.length, layer);
    pushHistory({ kind: 'insert', index: state.layers.length - 1, layer });
  });`, sandbox);
  const retainedStore = vm.runInContext('historyCanvasIndex.get(reusableBranchLayer.canvas)[0].coverageStore', sandbox);
  vm.runInContext('undo()', sandbox);
  const checkpointHistory = state.history;
  sandbox.checkpointHistoryForTest = checkpointHistory;
  const retention = vm.runInContext('retainHistoryCoverageStoresForRange(state.historyIndex, state.history.length - 1)', sandbox);
  sandbox.retentionForTest = retention;
  vm.runInContext(`withDocumentMutation([], transaction => {
    transaction.captureLayerProperty(state.layers[0], 'name');
    state.layers[0].name = 'Branched layer';
    pushHistory();
  });`, sandbox);
  const stores = vm.runInContext('historyCoverageStores.get(reusableBranchLayer.canvas)', sandbox);
  assert.equal(stores.get(retainedStore.startSnapshotId), retainedStore);
  assert.equal(stores.size, 1);

  vm.runInContext('state.history = checkpointHistoryForTest; state.historyIndex = 0; rebuildHistoryCanvasIndex(); releaseHistoryCoverageStoresRetention(retentionForTest)', sandbox);
  assert.equal(stores.get(retainedStore.startSnapshotId), retainedStore);
  assert.equal(stores.size, 1);
});

test('releasing a retained store after abandoning its redo branch prunes the stale storage', () => {
  const harness = makeHistoryHarness(8, 8);
  const { sandbox, state } = harness;
  sandbox.reusableBranchLayer = { name: 'Retained layer', visible: true, canvas: new TestCanvas(8, 8) };
  vm.runInContext(`withDocumentMutation([], transaction => {
    const layer = reusableBranchLayer;
    transaction.insertLayer(state.layers.length, layer);
    pushHistory({ kind: 'insert', index: state.layers.length - 1, layer });
  });`, sandbox);
  const retainedCanvas = sandbox.reusableBranchLayer.canvas;
  sandbox.retainedCanvasForTest = retainedCanvas;
  const retainedStore = vm.runInContext('historyCanvasIndex.get(reusableBranchLayer.canvas)[0].coverageStore', sandbox);
  vm.runInContext('undo()', sandbox);
  const retention = vm.runInContext('retainHistoryCoverageStoresForRange(state.historyIndex, state.history.length - 1)', sandbox);
  sandbox.retentionForTest = retention;

  sandbox.replacementBranchLayer = { name: 'Replacement layer', visible: true, canvas: new TestCanvas(8, 8) };
  vm.runInContext(`withDocumentMutation([], transaction => {
    const layer = replacementBranchLayer;
    transaction.insertLayer(state.layers.length, layer);
    pushHistory({ kind: 'insert', index: state.layers.length - 1, layer });
  });`, sandbox);
  const stores = vm.runInContext('historyCoverageStores.get(reusableBranchLayer.canvas)', sandbox);
  assert.equal(stores.get(retainedStore.startSnapshotId), retainedStore);
  assert.equal(stores.size, 1);

  assert.equal(vm.runInContext('releaseHistoryCoverageStoresRetention(retentionForTest)', sandbox), true);
  assert.equal(vm.runInContext('releaseHistoryCoverageStoresRetention(retentionForTest)', sandbox), false);
  assert.equal(vm.runInContext('historyCoverageStores.has(retainedCanvasForTest)', sandbox), false);
  assert.equal(state.layers.length, 2);
});

test('history tile-range changes roll back without rebuilding the complete spatial index', () => {
  const harness = makeHistoryHarness(1, 1);
  const record = vm.runInContext('historyCanvasIndex.get(state.layers[0].canvas)[0]', harness.sandbox);
  harness.sandbox.rangeRecordForTest = record;
  const id = harness.state.history[0].id;
  const result = vm.runInContext(`(() => {
    const record = rangeRecordForTest;
    const initial = addHistoryTileRange(record, { tx0: 1, ty0: 1, tx1: 3, ty1: 3 }, 0, 0);
    const aborted = addHistoryTileRange(record, { tx0: 2, ty0: 2, tx1: 4, ty1: 4 }, 1, 0);
    rollbackHistoryTileRange(aborted);
    const afterRollback = {
      count: record.coverageStore.ranges.length,
      oldCovered: historyTileRangeCovers({ id: ${id} }, record.canvas, 3, 3, record, 0),
      newAreaCovered: historyTileRangeCovers({ id: ${id + 1} }, record.canvas, 4, 4, record, 1),
    };
    const replacement = addHistoryTileRange(record, { tx0: 8, ty0: 8, tx1: 8, ty1: 8 }, 2, 0);
    rollbackHistoryTileRange(replacement);
    return {
      afterRollback,
      finalCount: record.coverageStore.ranges.length,
      originalCovered: historyTileRangeCovers({ id: ${id} }, record.canvas, 1, 1, record, 0),
      replacementCovered: historyTileRangeCovers({ id: ${id + 2} }, record.canvas, 8, 8, record, 2),
    };
  })()`, harness.sandbox);
  assert.equal(result.afterRollback.count, 1);
  assert.equal(result.afterRollback.oldCovered, true);
  assert.equal(result.afterRollback.newAreaCovered, false);
  assert.equal(result.finalCount, 1);
  assert.equal(result.originalCovered, true);
  assert.equal(result.replacementCovered, false);
});

test('history tile-range replacement restores its original index when a partial index update fails', () => {
  const harness = makeHistoryHarness(1, 1);
  const record = vm.runInContext('historyCanvasIndex.get(state.layers[0].canvas)[0]', harness.sandbox);
  harness.sandbox.rangeRecordForTest = record;
  const startId = harness.state.history[0].id;
  const result = vm.runInContext(`(() => {
    const record = rangeRecordForTest;
    addHistoryTileRange(record, { tx0: 0, ty0: 0, tx1: 10, ty1: 10 }, 0, 0);
    const originalAdd = addHistoryRangeToIndex;
    let calls = 0;
    addHistoryRangeToIndex = (index, range) => {
      originalAdd(index, range);
      if (++calls === 2) throw new Error('injected index failure');
    };
    let failed = false;
    try {
      addHistoryTileRange(record, { tx0: 3, ty0: 3, tx1: 6, ty1: 6 }, 1, 0);
    } catch (error) {
      failed = error.message === 'injected index failure';
    } finally {
      addHistoryRangeToIndex = originalAdd;
    }
    const index = getHistoryRangeIndex(record.coverageStore.ranges);
    const represented = record.coverageStore.ranges.reduce((sum, range) =>
      sum + (range.tx1 - range.tx0 + 1) * (range.ty1 - range.ty0 + 1), 0);
    return {
      failed,
      rangeCount: record.coverageStore.ranges.length,
      represented,
      covered: historyTileRangeCovers({ id: ${startId} }, record.canvas, 5, 5, record, 0),
      futureCovered: historyTileRangeCovers({ id: ${startId + 1} }, record.canvas, 5, 5, record, 1),
      indexedLength: index.length,
      buckets: index.buckets.size,
    };
  })()`, harness.sandbox);
  assert.equal(result.failed, true);
  assert.equal(result.rangeCount, 1);
  assert.equal(result.represented, 121);
  assert.equal(result.covered, true);
  assert.equal(result.futureCovered, false);
  assert.equal(result.indexedLength, 1);
  assert.ok(result.buckets > 0);
});

test('transaction capture coverage normalizes repeated and overlapping sparse rectangles', () => {
  const canvas = new TestSparseCanvas(1024, 1024);
  const harness = makeHistoryHarness(1024, 1024, canvas);
  const { sandbox, state } = harness;
  const result = vm.runInContext(`(() => {
    const layer = state.layers[0];
    const originalGet = getHistoryRangeIndex;
    const observed = [];
    getHistoryRangeIndex = ranges => {
      observed.push(ranges.length);
      return originalGet(ranges);
    };
    const transaction = beginDocumentMutation();
    try {
      for (let index = 0; index < 1500; index++) {
        transaction.captureRect(layer, { x: 0, y: 0, w: 512, h: 512 });
      }
      for (let index = 0; index < 500; index++) {
        transaction.captureRect(layer, { x: 256, y: 256, w: 512, h: 512 });
      }
    } finally {
      getHistoryRangeIndex = originalGet;
    }
    const rolledBack = transaction.rollback();
    return { maxRangeCount: Math.max(...observed), observedCount: observed.length, rolledBack };
  })()`, sandbox);
  assert.ok(result.maxRangeCount <= 5);
  assert.ok(result.observedCount > 0);
  assert.equal(result.rolledBack, true);
  assert.equal(canvas.tiles.size, 0);
  assert.equal(state.historyIndex, 0);
});

test('sparse tile history remains compact and restores pixels across undo, redo and branching', () => {
  const canvas = new TestSparseCanvas(768, 512);
  const harness = makeHistoryHarness(768, 512, canvas);
  harness.sandbox.sparseMutationForTest = { tx: 0, ty: 0, x: 7, y: 9, rgba: [255, 0, 0, 255] };
  const mutate = () => vm.runInContext(`(() => {
    const { tx, ty, x, y, rgba } = sparseMutationForTest;
    const layer = state.layers[0];
    const rect = { x, y, w: 1, h: 1 };
    withDocumentMutation([{ layer, rect }], () => {
      markLayerDirty(layer, rect);
      const tile = layer.canvas.getTile(tx, ty, true);
      tile.solidColor = null;
      layer.canvas.pixels.set(rgba, (y * state.canvasW + x) * 4);
      pushHistory();
    });
  })()`, harness.sandbox);

  mutate();
  harness.sandbox.sparseMutationForTest.rgba = [0, 255, 0, 255];
  mutate();
  harness.sandbox.sparseMutationForTest.rgba = [0, 0, 255, 255];
  mutate();
  let result = vm.runInContext(`({
    rangeCount: historyCanvasIndex.get(state.layers[0].canvas)[0].coverageStore.ranges.length,
    explicitCounts: state.history.map(entry => entry.tiles.get(state.layers[0].canvas)?.size || 0),
  })`, harness.sandbox);
  assert.equal(result.rangeCount, 1);
  assert.deepEqual(Array.from(result.explicitCounts), [0, 1, 1, 0]);

  vm.runInContext('undo(); undo(); undo()', harness.sandbox);
  assert.deepEqual(getPixel(canvas, 7, 9), [0, 0, 0, 0]);
  assert.equal(canvas.tiles.has('0:0'), false);
  vm.runInContext('redo(); redo(); redo()', harness.sandbox);
  assert.deepEqual(getPixel(canvas, 7, 9), [0, 0, 255, 255]);

  vm.runInContext('undo()', harness.sandbox);
  harness.sandbox.sparseMutationForTest.rgba = [255, 255, 0, 255];
  mutate();
  vm.runInContext('undo()', harness.sandbox);
  assert.deepEqual(getPixel(canvas, 7, 9), [0, 255, 0, 255]);
  vm.runInContext('undo()', harness.sandbox);
  assert.deepEqual(getPixel(canvas, 7, 9), [255, 0, 0, 255]);
  vm.runInContext('redo()', harness.sandbox);
  assert.deepEqual(getPixel(canvas, 7, 9), [0, 255, 0, 255]);
  vm.runInContext('redo()', harness.sandbox);
  assert.deepEqual(getPixel(canvas, 7, 9), [255, 255, 0, 255]);
});

test('repeated edits in one sparse tile keep a single temporal coverage range', () => {
  const canvas = new TestSparseCanvas(32, 32);
  const harness = makeHistoryHarness(32, 32, canvas);
  const { sandbox } = harness;
  sandbox.repeatedTileEditCount = 2000;
  vm.runInContext(`for (let index = 0; index < repeatedTileEditCount; index++) {
    withDocumentMutation([{ layer: state.layers[0], rect: { x: 7, y: 9, w: 1, h: 1 } }], () => {
      const layer = state.layers[0];
      markLayerDirty(layer, { x: 7, y: 9, w: 1, h: 1 });
      const tile = layer.canvas.getTile(0, 0, true);
      tile.solidColor = null;
      layer.canvas.pixels.set([index & 255, (index >>> 2) & 255, (index >>> 4) & 255, 255], (9 * state.canvasW + 7) * 4);
      layer.canvas.touch();
      pushHistory();
    });
  }`, sandbox);
  const rangeState = vm.runInContext(`(() => {
    const record = historyCanvasIndex.get(state.layers[0].canvas)[0];
    const ranges = record.coverageStore.ranges;
    return {
      rangeCount: ranges.length,
      endIndex: ranges[0]?.endIndex,
      endGeneration: ranges[0]?.endGeneration,
      previousCovered: historyTileRangeCovers(state.history[state.historyIndex - 1], state.layers[0].canvas, 0, 0, record, state.historyIndex - 1),
      currentCovered: historyTileRangeCovers(state.history[state.historyIndex], state.layers[0].canvas, 0, 0, record, state.historyIndex),
      historyLength: state.history.length,
    };
  })()`, sandbox);
  assert.equal(rangeState.rangeCount, 1);
  assert.equal(rangeState.endIndex, 1999);
  assert.equal(rangeState.endGeneration, 0);
  assert.equal(rangeState.previousCovered, true);
  assert.equal(rangeState.currentCovered, false);
  assert.equal(rangeState.historyLength, 2001);
  const finalPixel = getPixel(canvas, 7, 9);
  vm.runInContext('undo()', sandbox);
  assert.notDeepEqual(getPixel(canvas, 7, 9), finalPixel);
  vm.runInContext('redo()', sandbox);
  assert.deepEqual(getPixel(canvas, 7, 9), finalPixel);
});

test('tile history restores the same canvas through undo and redo', () => {
  const harness = makeHistoryHarness();
  const baseCanvas = harness.canvas;
  mutatePixel(harness, 4, 7, [10, 20, 30, 255]);
  assert.deepEqual(getPixel(baseCanvas, 4, 7), [10, 20, 30, 255]);

  vm.runInContext('undo()', harness.sandbox);
  assert.deepEqual(getPixel(baseCanvas, 4, 7), [0, 0, 0, 0]);
  vm.runInContext('redo()', harness.sandbox);
  assert.deepEqual(getPixel(baseCanvas, 4, 7), [10, 20, 30, 255]);
  assert.equal(harness.state.layers[0].canvas, baseCanvas);
});

test('a transaction rollback restores pixels, history index and document metadata', () => {
  const harness = makeHistoryHarness();
  const { sandbox, state, canvas, width } = harness;
  sandbox.transactionFailure = new Error('test operation failed');
  assert.throws(() => vm.runInContext(`(() => {
    const transaction = beginDocumentMutation();
    try {
      runDocumentMutation(transaction, () => {
        transaction.captureRect(state.layers[0], { x: 260, y: 260, w: 1, h: 1 });
        state.layers[0].canvas.pixels.set([90, 80, 70, 255], (260 * ${width} + 260) * 4);
        state.selection = { type: 'rect', x: 1, y: 2, w: 3, h: 4 };
        pushHistory();
        throw transactionFailure;
      });
    } catch (error) {
      transaction.rollback();
      throw error;
    }
  })()`, sandbox), /test operation failed/);

  assert.deepEqual(getPixel(canvas, 260, 260), [0, 0, 0, 0]);
  assert.equal(state.history.length, 1);
  assert.equal(state.historyIndex, 0);
  assert.equal(state.selection, null);
});

test('a new edit after undo drops the redo branch without losing the current canvas', () => {
  const harness = makeHistoryHarness();
  mutatePixel(harness, 2, 3, [1, 2, 3, 255]);
  vm.runInContext('undo()', harness.sandbox);
  mutatePixel(harness, 8, 9, [4, 5, 6, 255]);

  assert.equal(harness.state.history.length, 2);
  assert.equal(harness.state.historyIndex, 1);
  assert.deepEqual(getPixel(harness.canvas, 2, 3), [0, 0, 0, 0]);
  assert.deepEqual(getPixel(harness.canvas, 8, 9), [4, 5, 6, 255]);
  vm.runInContext('undo()', harness.sandbox);
  assert.deepEqual(getPixel(harness.canvas, 8, 9), [0, 0, 0, 0]);
  vm.runInContext('redo()', harness.sandbox);
  assert.deepEqual(getPixel(harness.canvas, 8, 9), [4, 5, 6, 255]);
});

test('a write crossing history tile boundaries is reversible in every affected tile', () => {
  const harness = makeHistoryHarness(520, 270);
  const points = [[255, 10], [256, 10], [511, 260], [512, 260]];
  const transaction = vm.runInContext('beginDocumentMutation()', harness.sandbox);
  Object.assign(harness.sandbox, { transactionForTest: transaction, pointsForTest: points });
  vm.runInContext(`runDocumentMutation(transactionForTest, () => {
    for (const [x, y] of pointsForTest) {
      transactionForTest.captureRect(state.layers[0], { x, y, w: 1, h: 1 });
      state.layers[0].canvas.pixels.set([x % 255, y % 255, 123, 255], (y * state.canvasW + x) * 4);
      markLayerDirty(state.layers[0], { x, y, w: 1, h: 1 });
    }
    pushHistory();
  });`, harness.sandbox);
  transaction.commit();

  for (const [x, y] of points) assert.deepEqual(getPixel(harness.canvas, x, y), [x % 255, y % 255, 123, 255]);
  vm.runInContext('undo()', harness.sandbox);
  for (const [x, y] of points) assert.deepEqual(getPixel(harness.canvas, x, y), [0, 0, 0, 0]);
  vm.runInContext('redo()', harness.sandbox);
  for (const [x, y] of points) assert.deepEqual(getPixel(harness.canvas, x, y), [x % 255, y % 255, 123, 255]);
});

test('failed history append rolls the document mutation back atomically', () => {
  const harness = makeHistoryHarness();
  const { sandbox, state, canvas } = harness;
  assert.throws(() => vm.runInContext(`withDocumentMutation([{ layer: state.layers[0], rect: { x: 20, y: 20, w: 1, h: 1 } }], () => {
    markLayerDirty(state.layers[0], { x: 20, y: 20, w: 1, h: 1 });
    state.layers[0].canvas.pixels.set([77, 66, 55, 255], (20 * state.canvasW + 20) * 4);
    state.history = new Proxy(state.history, {
      get(target, key, receiver) {
        if (key === 'push') return () => { throw new Error('injected history append failure'); };
        return Reflect.get(target, key, receiver);
      },
    });
    pushHistory();
  });`, sandbox), /injected history append failure/);
  assert.deepEqual(getPixel(canvas, 20, 20), [0, 0, 0, 0]);
  assert.equal(state.history.length, 1);
  assert.equal(state.historyIndex, 0);
});


test('a small edit stores only the affected history tile and reuses layer metadata', () => {
  const harness = makeHistoryHarness(520, 520);
  mutatePixel(harness, 4, 7, [10, 20, 30, 255]);
  const [before, after] = harness.state.history;
  const tileMap = before.tiles.get(harness.canvas);
  assert.equal(before.layers, after.layers);
  assert.equal(tileMap.size, 1);
  assert.equal(tileMap.has("0:0"), true);
  assert.equal(tileMap.has("1:0"), false);
  assert.equal(tileMap.has("0:1"), false);
});

test('a failed memory allocation rolls back the edit without discarding any undo history', () => {
  const harness = makeHistoryHarness(80, 40);
  for (let index = 0; index < 300; index++) {
    mutatePixel(harness, 14, 8, [index % 255, Math.floor(index / 255), 80, 255]);
  }
  const previousHistory = harness.state.history;
  const previousIndex = harness.state.historyIndex;
  const currentPixel = getPixel(harness.canvas, 14, 8);
  assert.throws(() => vm.runInContext(`withDocumentMutation([{ layer: state.layers[0], rect: { x: 30, y: 8, w: 1, h: 1 } }], () => {
    markLayerDirty(state.layers[0], { x: 30, y: 8, w: 1, h: 1 });
    state.layers[0].canvas.pixels.set([200, 100, 50, 255], (8 * state.canvasW + 30) * 4);
    const error = new Error('out of memory');
    error.name = 'OutOfMemoryError';
    throw error;
  });`, harness.sandbox), /out of memory/);
  assert.equal(harness.state.history, previousHistory);
  assert.equal(harness.state.history.length, 301);
  assert.equal(harness.state.historyIndex, previousIndex);
  assert.deepEqual(getPixel(harness.canvas, 14, 8), currentPixel);
  assert.deepEqual(getPixel(harness.canvas, 30, 8), [0, 0, 0, 0]);
  vm.runInContext('undo()', harness.sandbox);
  const undonePixel = getPixel(harness.canvas, 14, 8);
  assert.notDeepEqual(undonePixel, currentPixel);
  vm.runInContext('redo()', harness.sandbox);
  assert.deepEqual(getPixel(harness.canvas, 14, 8), currentPixel);
  assert.equal(harness.state.history, previousHistory);
});

test('initial hidden layer visibility is retained when its first history snapshot is created', () => {
  const harness = makeHistoryHarness(24, 24);
  const { sandbox, state, canvas } = harness;
  vm.runInContext(`layerVisibilityByCanvas = new WeakMap();
    historyLayerDescriptorCache = new WeakMap();
    invalidateLayerLayoutCache();
    state.layers[0].visible = false;
    state.history = [documentSnapshot(state.layers, state.canvasW, state.canvasH, 0, null, null)];
    state.historyIndex = 0;
    rebuildHistoryCanvasIndex();`, sandbox);
  mutatePixel(harness, 3, 5, [20, 40, 60, 255]);
  vm.runInContext('undo()', sandbox);
  assert.equal(state.layers[0].canvas, canvas);
  assert.equal(state.layers[0].visible, false);
});

test('layer visibility is excluded from history and remains unchanged across undo and redo', () => {
  const harness = makeHistoryHarness(24, 24);
  const { sandbox, state } = harness;

  vm.runInContext('setLayerVisibility(state.layers[0], false)', sandbox);
  assert.equal(state.layers[0].visible, false);
  assert.equal(state.history.length, 1);
  assert.equal(state.historyIndex, 0);
  assert.equal(Object.hasOwn(state.history[0].layers[0], 'visible'), false);

  vm.runInContext(`withDocumentMutation([], transaction => {
    transaction.captureLayerProperty(state.layers[0], 'name');
    state.layers[0].name = 'Layer renamed';
    pushHistory();
  });`, sandbox);
  assert.equal(state.history.length, 2);
  vm.runInContext('setLayerVisibility(state.layers[0], true)', sandbox);
  assert.equal(state.history.length, 2);

  vm.runInContext('undo()', sandbox);
  assert.equal(state.layers[0].name, 'Layer 1');
  assert.equal(state.layers[0].visible, true);
  vm.runInContext('redo()', sandbox);
  assert.equal(state.layers[0].name, 'Layer renamed');
  assert.equal(state.layers[0].visible, true);

  vm.runInContext('setLayerVisibility(state.layers[0], false)', sandbox);
  vm.runInContext('undo()', sandbox);
  assert.equal(state.layers[0].visible, false);
  vm.runInContext('redo()', sandbox);
  assert.equal(state.layers[0].visible, false);
  assert.equal(state.history.length, 2);
});

test('layer history stores structural deltas and keeps canvas-index growth linear', () => {
  const harness = makeHistoryHarness(1, 1);
  harness.sandbox.layerCountForTest = 1000;
  const result = vm.runInContext(`(() => {
    for (let index = 0; index < layerCountForTest; index++) {
      const layer = { name: 'Layer ' + (index + 2), visible: true, canvas: { width: 1, height: 1 } };
      withDocumentMutation([], transaction => {
        const layerIndex = state.layers.length;
        transaction.insertLayer(layerIndex, layer);
        pushHistory({ kind: 'insert', index: layerIndex, layer });
      });
    }
    let indexRecords = 0;
    for (const records of historyCanvasIndex.values()) indexRecords += records.length;
    let deltaNodes = 0;
    let resetNodes = 0;
    const uniqueTreeNodes = new Set();
    for (const entry of state.history) {
      const layout = entry.layoutRef;
      if (layout.change.kind === 'reset') resetNodes++;
      else deltaNodes++;
      const pending = layout.root ? [layout.root] : [];
      while (pending.length) {
        const node = pending.pop();
        if (uniqueTreeNodes.has(node)) continue;
        uniqueTreeNodes.add(node);
        if (node.left) pending.push(node.left);
        if (node.right) pending.push(node.right);
      }
    }
    const materialized = state.history[state.historyIndex].layers;
    let treeHeight = 0;
    const heightStack = state.history[state.historyIndex].layoutRef.root ? [[state.history[state.historyIndex].layoutRef.root, 1]] : [];
    while (heightStack.length) {
      const [node, height] = heightStack.pop();
      treeHeight = Math.max(treeHeight, height);
      if (node.left) heightStack.push([node.left, height + 1]);
      if (node.right) heightStack.push([node.right, height + 1]);
    }
    return {
      layerCount: state.layers.length,
      historyLength: state.history.length,
      canvasIndexSize: historyCanvasIndex.size,
      indexRecords,
      activeCanvasRecords: activeHistoryCanvasRecords.size,
      deltaNodes,
      resetNodes,
      uniqueTreeNodes: uniqueTreeNodes.size,
      treeSize: state.history[state.historyIndex].layoutRef.root.size,
      treeHeight,
      materializedCount: materialized.length,
      materializedIsFrozen: Object.isFrozen(materialized),
    };
  })()`, harness.sandbox);
  assert.equal(result.layerCount, 1001);
  assert.equal(result.historyLength, 1001);
  assert.equal(result.canvasIndexSize, 1001);
  assert.equal(result.indexRecords, 1001);
  assert.equal(result.activeCanvasRecords, 1001);
  assert.equal(result.deltaNodes, 1000);
  assert.equal(result.resetNodes, 1);
  assert.ok(result.uniqueTreeNodes < 80000);
  assert.equal(result.treeSize, 1001);
  assert.ok(result.treeHeight < 64);
  assert.equal(result.materializedCount, 1001);
  assert.equal(result.materializedIsFrozen, true);
});

test('layer stack transactions mutate the original array and roll back only journaled operations', () => {
  const harness = makeHistoryHarness(8, 8);
  const { sandbox, state } = harness;
  const originalArray = state.layers;
  sandbox.secondCanvasForTest = new TestCanvas(8, 8);
  const result = vm.runInContext(`(() => {
    const transaction = beginDocumentMutation();
    const first = state.layers[0];
    const second = { name: 'Layer 2', visible: true, canvas: secondCanvasForTest };
    transaction.insertLayer(1, second);
    transaction.moveLayerStackItem(1, 0);
    transaction.moveLayerStackItem(0, 1);
    const removed = transaction.removeLayer(1);
    transaction.insertLayer(1, removed);
    const sameArray = state.layers === transaction.layerStackJournal[0].array;
    const journalLength = transaction.layerStackJournal.length;
    transaction.rollback();
    return { sameArray, journalLength, layers: state.layers.map(layer => layer.name), sameFirst: state.layers[0] === first };
  })()`, sandbox);
  assert.equal(result.sameArray, true);
  assert.equal(result.layers.length, 1);
  assert.deepEqual(result.layers, ['Layer 1']);
  assert.equal(result.sameFirst, true);
  assert.strictEqual(state.layers, originalArray);
});

test('persistent layer layouts share unchanged nodes and preserve long undo-redo branches', () => {
  const harness = makeHistoryHarness(1, 1);
  const { sandbox, state } = harness;
  sandbox.layersForCheckpointTest = Array.from({ length: 8 }, (_, index) => ({
    name: `Layer ${index + 1}`, visible: true, canvas: new TestCanvas(1, 1),
  }));
  vm.runInContext(`withDocumentMutation([], transaction => {
    transaction.replaceLayerStack(layersForCheckpointTest);
    state.activeLayerIndex = 0;
    pushHistory({ kind: 'reset' });
  });`, sandbox);
  const initialOrder = Array.from(state.layers, layer => [layer.name, layer.canvas]);
  sandbox.moveCountForCheckpointTest = 3000;
  vm.runInContext(`for (let index = 0; index < moveCountForCheckpointTest; index++) {
    withDocumentMutation([], transaction => {
      const from = index % state.layers.length;
      const to = (from + 1 + (index % 3)) % state.layers.length;
      const layer = transaction.moveLayerStackItem(from, to);
      if (layer) pushHistory({ kind: 'move', from, to, layer });
    });
  }`, sandbox);
  const finalOrder = Array.from(state.layers, layer => [layer.name, layer.canvas]);
  const treeStats = vm.runInContext(`(() => {
    const first = state.history[1].layoutRef.root;
    const last = state.history[2].layoutRef.root;
    const firstNodes = new Set();
    const pending = [first];
    while (pending.length) {
      const node = pending.pop();
      if (!node || firstNodes.has(node)) continue;
      firstNodes.add(node);
      pending.push(node.left, node.right);
    }
    let sharedNodes = 0;
    const lastPending = [last];
    const seen = new Set();
    while (lastPending.length) {
      const node = lastPending.pop();
      if (!node || seen.has(node)) continue;
      seen.add(node);
      if (firstNodes.has(node)) sharedNodes++;
      lastPending.push(node.left, node.right);
    }
    return { sharedNodes, treeSize: last.size };
  })()`, sandbox);
  assert.ok(treeStats.sharedNodes > 0);
  assert.equal(treeStats.treeSize, 8);
  for (let index = 0; index < 1500; index++) vm.runInContext('undo()', sandbox);
  for (let index = 0; index < 1500; index++) vm.runInContext('redo()', sandbox);
  assert.deepEqual(Array.from(state.layers, layer => [layer.name, layer.canvas]), finalOrder);
  for (let index = 0; index < 2000; index++) vm.runInContext('undo()', sandbox);
  const branchOrder = Array.from(state.layers, layer => [layer.name, layer.canvas]);
  vm.runInContext(`withDocumentMutation([], transaction => {
    const from = 0;
    const to = state.layers.length - 1;
    const layer = transaction.moveLayerStackItem(from, to);
    pushHistory({ kind: 'move', from, to, layer });
  });`, sandbox);
  const branchedOrder = Array.from(state.layers, layer => [layer.name, layer.canvas]);
  vm.runInContext('undo()', sandbox);
  assert.deepEqual(Array.from(state.layers, layer => [layer.name, layer.canvas]), branchOrder);
  vm.runInContext('redo()', sandbox);
  assert.deepEqual(Array.from(state.layers, layer => [layer.name, layer.canvas]), branchedOrder);
  assert.notDeepEqual(branchOrder, initialOrder);
});

test('incremental layer layout history preserves add, rename, move, remove, undo and redo', () => {
  const harness = makeHistoryHarness(24, 24);
  const { sandbox, state, canvas } = harness;
  sandbox.secondLayerCanvas = new TestCanvas(24, 24);
  vm.runInContext(`withDocumentMutation([], transaction => {
    const layer = { name: 'Layer 2', visible: true, canvas: secondLayerCanvas };
    transaction.insertLayer(state.layers.length, layer);
    pushHistory({ kind: 'insert', index: 1, layer });
  });
  withDocumentMutation([], transaction => {
    const layer = state.layers[1];
    transaction.captureLayerProperty(layer, 'name');
    layer.name = 'Renamed';
    pushHistory({ kind: 'replace', index: 1, layer });
  });
  withDocumentMutation([], transaction => {
    const layer = transaction.moveLayerStackItem(1, 0);
    pushHistory({ kind: 'move', from: 1, to: 0, layer });
  });
  withDocumentMutation([], transaction => {
    const layer = transaction.removeLayer(0);
    pushHistory({ kind: 'remove', index: 0, layer });
  });`, sandbox);

  const layouts = Array.from(state.history, entry => Array.from(entry.layers, layer => layer.name));
  assert.deepEqual(Array.from(layouts, item => Array.from(item)), [['Layer 1'], ['Layer 1', 'Layer 2'], ['Layer 1', 'Renamed'], ['Renamed', 'Layer 1'], ['Layer 1']]);
  const secondRecords = vm.runInContext('historyCanvasIndex.get(secondLayerCanvas)', sandbox);
  assert.equal(secondRecords.length, 1);
  assert.equal(secondRecords[0].range.start, 1);
  assert.equal(secondRecords[0].range.end, 3);

  vm.runInContext('undo(); undo(); undo(); undo()', sandbox);
  assert.equal(state.historyIndex, 0);
  assert.equal(state.layers.length, 1);
  assert.equal(state.layers[0].canvas, canvas);
  vm.runInContext('redo(); redo(); redo(); redo()', sandbox);
  assert.equal(state.historyIndex, 4);
  assert.deepEqual(Array.from(state.layers, layer => layer.name), ['Layer 1']);
  assert.equal(state.activeLayerIndex, 0);
});

test('undo and redo preserve later states across an existing redo branch', () => {
  const harness = makeHistoryHarness(24, 24);
  mutatePixel(harness, 7, 9, [20, 40, 60, 255]);
  mutatePixel(harness, 7, 9, [80, 100, 120, 255]);
  vm.runInContext('undo()', harness.sandbox);
  assert.deepEqual(getPixel(harness.canvas, 7, 9), [20, 40, 60, 255]);
  vm.runInContext('undo()', harness.sandbox);
  assert.deepEqual(getPixel(harness.canvas, 7, 9), [0, 0, 0, 0]);
  vm.runInContext('redo()', harness.sandbox);
  assert.deepEqual(getPixel(harness.canvas, 7, 9), [20, 40, 60, 255]);
  vm.runInContext('redo()', harness.sandbox);
  assert.deepEqual(getPixel(harness.canvas, 7, 9), [80, 100, 120, 255]);
});

test('layer ordering changes remain undoable independently of visibility', () => {
  const harness = makeHistoryHarness(24, 24);
  const { sandbox, state, canvas } = harness;
  const second = new TestCanvas(24, 24);
  sandbox.secondLayerCanvas = second;
  vm.runInContext(`withDocumentMutation([], transaction => {
    transaction.insertLayer(state.layers.length, { name: 'Layer 2', visible: true, canvas: secondLayerCanvas });
    state.activeLayerIndex = 1;
    invalidateLayerLayoutCache();
    pushHistory();
  });`, sandbox);

  assert.equal(state.layers.length, 2);
  vm.runInContext('undo()', sandbox);
  assert.equal(state.layers.length, 1);
  assert.equal(state.layers[0].canvas, canvas);
  vm.runInContext('redo()', sandbox);
  assert.equal(state.layers.length, 2);
  assert.equal(state.layers[1].canvas, second);
});


test('history snapshots reuse base-color maps until the base color or layer layout changes', () => {
  const harness = makeHistoryHarness();
  const surface = {
    width: 520,
    height: 280,
    baseColor: [12, 34, 56, 255],
    isSparseSurface: true,
  };
  const layer = { name: 'Sparse layer', visible: true, canvas: surface };
  const layers = [layer];
  harness.sandbox.snapshotLayersForTest = layers;
  const first = vm.runInContext('documentSnapshot(snapshotLayersForTest, 520, 280, 0)', harness.sandbox);
  const second = vm.runInContext('documentSnapshot(snapshotLayersForTest, 520, 280, 0)', harness.sandbox);

  assert.strictEqual(first.layers, second.layers);
  assert.strictEqual(first.baseColors, second.baseColors);
  assert.deepEqual(Array.from(first.baseColors.get(surface)), [12, 34, 56, 255]);

  surface.baseColor = [90, 80, 70, 255];
  vm.runInContext('invalidateHistoryBaseColorCache()', harness.sandbox);
  const third = vm.runInContext('documentSnapshot(snapshotLayersForTest, 520, 280, 0)', harness.sandbox);

  assert.notStrictEqual(third.baseColors, second.baseColors);
  assert.deepEqual(Array.from(first.baseColors.get(surface)), [12, 34, 56, 255]);
  assert.deepEqual(Array.from(third.baseColors.get(surface)), [90, 80, 70, 255]);

  layer.name = 'Renamed sparse layer';
  vm.runInContext('invalidateLayerLayoutCache()', harness.sandbox);
  const fourth = vm.runInContext('documentSnapshot(snapshotLayersForTest, 520, 280, 0)', harness.sandbox);
  assert.notStrictEqual(fourth.layers, third.layers);
  assert.notStrictEqual(fourth.baseColors, third.baseColors);
  assert.deepEqual(Array.from(fourth.baseColors.get(surface)), [90, 80, 70, 255]);
});


test('undo and redo keep the history index aligned when restored-document UI refresh fails', () => {
  const harness = makeHistoryHarness();
  mutatePixel(harness, 5, 6, [180, 40, 70, 255]);
  const { sandbox, state, canvas } = harness;
  sandbox.updateLayerList = () => { throw new Error('injected layer list refresh failure'); };

  vm.runInContext('undo()', sandbox);
  assert.equal(state.historyIndex, 0);
  assert.deepEqual(getPixel(canvas, 5, 6), [0, 0, 0, 0]);

  sandbox.updateLayerList = () => {};
  sandbox.updateInfo = () => { throw new Error('injected document info refresh failure'); };
  vm.runInContext('redo()', sandbox);
  assert.equal(state.historyIndex, 1);
  assert.deepEqual(getPixel(canvas, 5, 6), [180, 40, 70, 255]);
});

test('history restores canvas-origin view compensation without reverting later navigation', () => {
  const harness = makeHistoryHarness();
  const { sandbox, state } = harness;
  state.historyViewCompensationX = -5;
  state.historyViewCompensationY = 3;
  state.view = { x: 95, y: 106, scale: 1 };
  vm.runInContext('pushHistory()', sandbox);

  state.view = { x: 300, y: 240, scale: 2 };
  vm.runInContext('undo()', sandbox);
  assert.equal(state.historyIndex, 0);
  assert.equal(state.historyViewCompensationX, 0);
  assert.equal(state.historyViewCompensationY, 0);
  assert.deepEqual(state.view, { x: 310, y: 234, scale: 2 });

  vm.runInContext('redo()', sandbox);
  assert.equal(state.historyIndex, 1);
  assert.equal(state.historyViewCompensationX, -5);
  assert.equal(state.historyViewCompensationY, 3);
  assert.deepEqual(state.view, { x: 300, y: 240, scale: 2 });
});


test('unavailable undo and redo leave an active text field untouched', () => {
  const harness = makeHistoryHarness();
  const { sandbox, state } = harness;
  const textField = {};
  let rasterizeCalls = 0;
  state.textField = textField;
  sandbox.rasterizeTextField = () => {
    rasterizeCalls++;
    state.textField = null;
    return true;
  };

  vm.runInContext('undo(); redo()', sandbox);

  assert.strictEqual(state.textField, textField);
  assert.equal(state.historyIndex, 0);
  assert.equal(state.history.length, 1);
  assert.equal(rasterizeCalls, 0);
});

test('history availability includes recovery and save locks', () => {
  const harness = makeHistoryHarness();
  const { sandbox, state } = harness;
  const classes = new Map();
  const attributes = new Map();
  const makeButton = key => ({
    classList: {
      toggle(name, enabled) {
        const values = classes.get(key) || new Set();
        if (enabled) values.add(name);
        else values.delete(name);
        classes.set(key, values);
      },
    },
    setAttribute(name, value) {
      const values = attributes.get(key) || new Map();
      values.set(name, value);
      attributes.set(key, values);
    },
  });
  const buttons = {
    '[data-act="undo"]': makeButton('undo'),
    '[data-act="redo"]': makeButton('redo'),
  };
  sandbox.$ = selector => buttons[selector];
  mutatePixel(harness, 3, 4, [90, 80, 70, 255]);

  sandbox.documentRecoveryRequired = true;
  vm.runInContext('updateHistoryButtons()', sandbox);
  assert.equal(classes.get('undo').has('disabled'), true);
  assert.equal(classes.get('redo').has('disabled'), true);
  assert.equal(attributes.get('undo').get('aria-disabled'), 'true');
  assert.equal(attributes.get('redo').get('aria-disabled'), 'true');

  sandbox.documentRecoveryRequired = false;
  sandbox.savingProject = true;
  vm.runInContext('updateHistoryButtons()', sandbox);
  assert.equal(classes.get('undo').has('disabled'), true);
  assert.equal(classes.get('redo').has('disabled'), true);

  sandbox.savingProject = false;
  vm.runInContext('updateHistoryButtons()', sandbox);
  assert.equal(classes.get('undo').has('disabled'), false);
  assert.equal(classes.get('redo').has('disabled'), true);
  assert.equal(attributes.get('undo').get('aria-disabled'), 'false');
  assert.equal(attributes.get('redo').get('aria-disabled'), 'true');
  assert.equal(state.historyIndex, 1);
});

test('sparse tile coverage survives a redo-branch rebuild when the first capture had no allocated tile', () => {
  const canvas = new TestSparseCanvas(768, 256);
  const harness = makeHistoryHarness(768, 256, canvas);
  const { sandbox, state } = harness;
  const mutateSparsePixel = (x, y, rgba, captureRange = true) => {
    sandbox.sparseBranchMutation = { x, y, rgba };
    sandbox.captureRangeForTest = captureRange;
    vm.runInContext(`(() => {
      const { x, y, rgba } = sparseBranchMutation;
      const layer = state.layers[0];
      const rect = { x, y, w: 1, h: 1 };
      withDocumentMutation([{ layer, rect }], transaction => {
        if (captureRangeForTest) markLayerDirty(layer, rect);
        const tx = Math.floor(x / 256), ty = Math.floor(y / 256);
        const tile = layer.canvas.getTile(tx, ty, true);
        tile.solidColor = null;
        layer.canvas.pixels.set(rgba, (y * state.canvasW + x) * 4);
        pushHistory();
      });
    })()`, sandbox);
  };

  sandbox.sparseBranchMutation = { x: 8, y: 8, rgba: [255, 0, 0, 255] };
  vm.runInContext(`(() => {
    const layer = state.layers[0];
    const rect = { x: 0, y: 0, w: 256, h: 256 };
    withDocumentMutation([{ layer, rect }], transaction => {
      markLayerDirty(layer, rect);
      const tile = layer.canvas.getTile(0, 0, true);
      tile.solidColor = null;
      layer.canvas.pixels.set(sparseBranchMutation.rgba, (8 * state.canvasW + 8) * 4);
      pushHistory();
    });
  })()`, sandbox);
  assert.deepEqual(getPixel(canvas, 8, 8), [255, 0, 0, 255]);
  mutateSparsePixel(300, 8, [0, 255, 0, 255]);
  vm.runInContext('undo()', sandbox);
  assert.equal(state.historyIndex, 1);
  mutateSparsePixel(520, 8, [0, 0, 255, 255]);
  vm.runInContext('undo()', sandbox);
  assert.deepEqual(getPixel(canvas, 520, 8), [0, 0, 0, 0]);
  vm.runInContext('undo()', sandbox);
  assert.deepEqual(getPixel(canvas, 8, 8), [0, 0, 0, 0]);
  assert.equal(canvas.tiles.has('0:0'), false);
});


test('history retains every step beyond one thousand actions without trimming the undo stack', () => {
  const harness = makeHistoryHarness();
  const { sandbox, state } = harness;
  sandbox.appendCount = 1500;
  vm.runInContext('for (let index = 0; index < appendCount; index++) pushHistory()', sandbox);
  assert.equal(state.history.length, 1501);
  assert.equal(state.historyIndex, 1500);
  vm.runInContext('undo()', sandbox);
  assert.equal(state.historyIndex, 1499);
  vm.runInContext('redo()', sandbox);
  assert.equal(state.historyIndex, 1500);
});

test('history pixel payloads spill to OPFS and load lazily for undo and redo', async () => {
  const harness = makeHistoryHarness();
  const { sandbox, state, canvas } = harness;
  const files = new Map();
  const exclusiveLocks = new Set();
  const createHandle = name => ({
    async createWritable(options = {}) {
      const exclusive = options.mode === 'exclusive';
      if (exclusive && exclusiveLocks.has(name)) {
        throw Object.assign(new Error('File is locked'), { name: 'NoModificationAllowedError' });
      }
      if (exclusive) exclusiveLocks.add(name);
      const chunks = [];
      let released = false;
      const release = () => {
        if (exclusive && !released) exclusiveLocks.delete(name);
        released = true;
      };
      return {
        async write(value) {
          chunks.push(new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice());
        },
        async close() {
          const size = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
          const merged = new Uint8Array(size);
          let offset = 0;
          for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength; }
          files.set(name, merged);
          release();
        },
        async abort() { release(); },
      };
    },
    async getFile() {
      const bytes = files.get(name);
      return {
        size: bytes.byteLength,
        slice(start, end) {
          const part = bytes.slice(start, end);
          return { async arrayBuffer() { return part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength); } };
        },
      };
    },
  });
  const directory = {
    async getFileHandle(name, options = {}) {
      if (!files.has(name) && options.create) files.set(name, new Uint8Array(0));
      if (!files.has(name)) throw Object.assign(new Error('Missing file'), { name: 'NotFoundError' });
      return createHandle(name);
    },
    async *entries() {
      for (const name of files.keys()) yield [name, createHandle(name)];
    },
    async removeEntry(name) { files.delete(name); },
  };
  sandbox.navigator = {
    storage: {
      getDirectory: async () => directory,
      estimate: async () => ({ usage: 0, quota: 1024 * 1024 * 32 }),
    },
  };
  for (let index = 1; index <= 8; index++) mutatePixel(harness, 0, 0, [index * 10, 0, 0, 255]);

  const before = vm.runInContext('getHistoryMemoryStats()', sandbox);
  assert.equal(before.steps, 9);
  assert.ok(before.residentPayloads > 0);
  assert.ok(before.residentPixelBytes > 0);

  const spill = await vm.runInContext('spillHistoryTilePayloads(true)', sandbox);
  const afterSpill = vm.runInContext('getHistoryMemoryStats()', sandbox);
  assert.ok(spill.spilledPayloads > 0);
  assert.equal(afterSpill.residentPixelBytes, 0);
  assert.ok(afterSpill.spilledPixelBytes > 0);
  assert.ok(afterSpill.spillFiles > 0);
  assert.equal(getPixel(canvas, 0, 0)[0], 80);

  const undoResult = vm.runInContext('undo()', sandbox);
  assert.equal(typeof undoResult?.then, 'function');
  await undoResult;
  assert.equal(state.historyIndex, 7);
  assert.equal(getPixel(canvas, 0, 0)[0], 70);
  assert.equal(sandbox.historyRestorePending, false);

  const redoResult = vm.runInContext('redo()', sandbox);
  if (redoResult?.then) await redoResult;
  assert.equal(state.historyIndex, 8);
  assert.equal(getPixel(canvas, 0, 0)[0], 80);
  assert.equal(state.history.length, 9);
});

test('OPFS history cleanup reclaims abandoned sessions but preserves active and current tabs', async () => {
  const harness = makeHistoryHarness();
  const { sandbox } = harness;
  const files = new Map([
    ['paint-history-session-abandoned-tab.lock', new Uint8Array(0)],
    ['paint-history-data-abandoned-tab-001.bin', new Uint8Array([1])],
    ['paint-history-session-active-tab.lock', new Uint8Array(0)],
    ['paint-history-data-active-tab-001.bin', new Uint8Array([2])],
    ['paint-history-session-current-tab.lock', new Uint8Array(0)],
    ['paint-history-data-current-tab-001.bin', new Uint8Array([3])],
    ['unrelated-file.bin', new Uint8Array([4])],
  ]);
  const locks = new Set();
  const createHandle = name => ({
    async createWritable(options = {}) {
      if (options.mode === 'exclusive' && locks.has(name)) {
        throw Object.assign(new Error('File is locked'), { name: 'NoModificationAllowedError' });
      }
      const exclusive = options.mode === 'exclusive';
      if (exclusive) locks.add(name);
      let released = false;
      return {
        async abort() {
          if (exclusive && !released) locks.delete(name);
          released = true;
        },
      };
    },
  });
  const directory = {
    async *entries() {
      for (const name of files.keys()) yield [name, createHandle(name)];
    },
    async removeEntry(name) { files.delete(name); },
  };
  const activeWriter = await createHandle('paint-history-session-active-tab.lock').createWritable({ mode: 'exclusive' });
  sandbox.cleanupDirectory = directory;
  sandbox.currentSessionId = 'current-tab';
  const first = await vm.runInContext('cleanupHistoryStorageSessions(cleanupDirectory, currentSessionId)', sandbox);
  assert.deepEqual(JSON.parse(JSON.stringify(first)), { cleanedSessions: 1, cleanedFiles: 1, skippedActive: 1, failures: 0 });
  assert.equal(files.has('paint-history-session-abandoned-tab.lock'), false);
  assert.equal(files.has('paint-history-data-abandoned-tab-001.bin'), false);
  assert.equal(files.has('paint-history-session-active-tab.lock'), true);
  assert.equal(files.has('paint-history-data-active-tab-001.bin'), true);
  assert.equal(files.has('paint-history-session-current-tab.lock'), true);
  assert.equal(files.has('paint-history-data-current-tab-001.bin'), true);
  assert.equal(files.has('unrelated-file.bin'), true);
  await activeWriter.abort();
  const second = await vm.runInContext('cleanupHistoryStorageSessions(cleanupDirectory, currentSessionId)', sandbox);
  assert.deepEqual(JSON.parse(JSON.stringify(second)), { cleanedSessions: 1, cleanedFiles: 1, skippedActive: 0, failures: 0 });
  assert.equal(files.has('paint-history-session-active-tab.lock'), false);
  assert.equal(files.has('paint-history-data-active-tab-001.bin'), false);
  assert.equal(files.has('paint-history-data-current-tab-001.bin'), true);
});
test('history remains complete in memory when OPFS quota is insufficient', async () => {
  const harness = makeHistoryHarness();
  const { sandbox, state, canvas } = harness;
  let markerName = null;
  const markerHandle = {
    async createWritable(options = {}) {
      if (options.mode === 'exclusive') return { async abort() {} };
      throw new Error('A history payload write should not start when quota is exhausted.');
    },
  };
  const directory = {
    async *entries() {
      if (markerName) yield [markerName, markerHandle];
    },
    async getFileHandle(name) {
      markerName = name;
      return markerHandle;
    },
    async removeEntry() {},
  };
  sandbox.injectedNavigator = {
    storage: {
      getDirectory: async () => directory,
      estimate: async () => ({ usage: 100, quota: 100 }),
    },
  };
  vm.runInContext(
    'Object.defineProperty(globalThis, "navigator", { configurable: true, writable: true, value: injectedNavigator })',
    sandbox,
  );
  assert.equal(vm.runInContext('typeof navigator.storage.getDirectory', sandbox), 'function');
  for (let index = 1; index <= 4; index++) mutatePixel(harness, 0, 0, [index * 20, 0, 0, 255]);
  const before = vm.runInContext('getHistoryMemoryStats()', sandbox);
  const result = await vm.runInContext('spillHistoryTilePayloads(true)', sandbox);
  const after = vm.runInContext('getHistoryMemoryStats()', sandbox);
  assert.equal(result.spilledPayloads, 0);
  assert.equal(after.steps, 5);
  assert.equal(after.residentPixelBytes, before.residentPixelBytes);
  assert.equal(after.spilledPayloads, 0);
  assert.equal(after.storageStatus, 'quota-limited');
  vm.runInContext('undo()', sandbox);
  assert.equal(state.historyIndex, 3);
  assert.equal(getPixel(canvas, 0, 0)[0], 60);
});

test('history remains complete in memory when OPFS is unavailable', async () => {
  const harness = makeHistoryHarness();
  const { sandbox, state, canvas } = harness;
  for (let index = 1; index <= 4; index++) mutatePixel(harness, 0, 0, [index * 20, 0, 0, 255]);
  const before = vm.runInContext('getHistoryMemoryStats()', sandbox);
  const result = await vm.runInContext('spillHistoryTilePayloads(true)', sandbox);
  const after = vm.runInContext('getHistoryMemoryStats()', sandbox);
  assert.equal(result.spilledPayloads, 0);
  assert.equal(after.steps, 5);
  assert.equal(after.residentPixelBytes, before.residentPixelBytes);
  assert.equal(after.spilledPayloads, 0);
  vm.runInContext('undo()', sandbox);
  assert.equal(state.historyIndex, 3);
  assert.equal(getPixel(canvas, 0, 0)[0], 60);
});


test('history stays in memory when OPFS cannot provide an exclusive session marker', async () => {
  const harness = makeHistoryHarness();
  const { sandbox, state, canvas } = harness;
  const directory = {
    async *entries() {},
    async getFileHandle() {
      return {
        async createWritable() {
          throw Object.assign(new Error('Exclusive locks are unavailable'), { name: 'NotSupportedError' });
        },
      };
    },
    async removeEntry() {},
  };
  sandbox.navigator = { storage: { getDirectory: async () => directory } };
  for (let index = 1; index <= 4; index++) mutatePixel(harness, 0, 0, [index * 20, 0, 0, 255]);
  const before = vm.runInContext('getHistoryMemoryStats()', sandbox);
  const result = await vm.runInContext('spillHistoryTilePayloads(true)', sandbox);
  const after = vm.runInContext('getHistoryMemoryStats()', sandbox);
  assert.equal(result.spilledPayloads, 0);
  assert.equal(after.steps, 5);
  assert.equal(after.residentPixelBytes, before.residentPixelBytes);
  assert.equal(after.spilledPayloads, 0);
  assert.equal(vm.runInContext('historyStorageStatus', sandbox), 'memory-only');
  vm.runInContext('undo()', sandbox);
  assert.equal(state.historyIndex, 3);
  assert.equal(getPixel(canvas, 0, 0)[0], 60);
});
test('historical source snapshots retained outside the undo array survive pruning', () => {
  const harness = makeHistoryHarness();
  const { sandbox, state, canvas } = harness;
  mutatePixel(harness, 0, 0, [90, 0, 0, 255]);
  const sourceSnapshot = state.history[0];
  const payload = sourceSnapshot.tiles.get(canvas)?.get('0:0');
  assert.ok(payload);
  state.lastFill = { sourceSnapshot };
  state.history = state.history.slice(1);
  state.historyIndex = 0;
  vm.runInContext('pruneHistoryStorageReferences()', sandbox);
  assert.equal(sourceSnapshot.tiles.get(canvas)?.get('0:0'), payload);
  assert.ok(vm.runInContext('getHistoryMemoryStats().residentPixelBytes', sandbox) > 0);
  state.lastFill = null;
  vm.runInContext('pruneHistoryStorageReferences()', sandbox);
  assert.equal(sourceSnapshot.tiles.get(canvas)?.size || 0, 0);
});

test('sensitivity checkpoints explicitly retain history snapshots from a replaced branch', () => {
  const harness = makeHistoryHarness();
  const { sandbox, state, canvas } = harness;
  mutatePixel(harness, 0, 0, [40, 0, 0, 255]);
  mutatePixel(harness, 1, 0, [80, 0, 0, 255]);
  const retainedEntry = state.history[1];
  const retention = vm.runInContext('retainHistorySnapshots([state.history[1]])', sandbox);
  state.history = [state.history[0], state.history[2]];
  state.historyIndex = 1;
  vm.runInContext('pruneHistoryStorageReferences()', sandbox);
  assert.ok(retainedEntry.tiles.get(canvas)?.size > 0);
  sandbox.testRetention = retention;
  assert.equal(vm.runInContext('releaseHistorySnapshotsRetention(testRetention)', sandbox), true);
  vm.runInContext('pruneHistoryStorageReferences()', sandbox);
  assert.equal(retainedEntry.tiles.get(canvas)?.size || 0, 0);
});
