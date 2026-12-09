'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');

const root = path.resolve(__dirname, '../..');
const selectionMaskSource = fs.readFileSync(path.join(root, 'js/document/selection-mask.js'), 'utf8');
const source = fs.readFileSync(path.join(root, 'js/pixel-core.js'), 'utf8');
const context = vm.createContext({
  ArrayBuffer,
  Uint8Array,
  Uint8ClampedArray,
  Uint32Array,
  Number,
  Math,
  Map,
  RangeError,
  Error,
  setTimeout,
  performance,
});
vm.runInContext(selectionMaskSource, context, { filename: 'js/document/selection-mask.js' });
vm.runInContext(source, context, { filename: 'js/pixel-core.js' });
const PixelCore = context.PixelCore;

test('PixelCore shares mask storage code while preserving typed-array representation contracts', () => {
  const packedView = new Uint8Array([0b00000101]);
  assert.equal(PixelCore.maskHas(packedView, 0), true);
  assert.equal(PixelCore.maskHas(packedView, 1), false);
  assert.equal(PixelCore.maskHas(packedView, 2), true);

  const perPixelView = new Uint8Array([1, 0, 1]);
  assert.equal(context.maskHas(perPixelView, 0), true);
  assert.equal(context.maskHas(perPixelView, 1), false);
  assert.equal(context.maskHas(perPixelView, 2), true);

  const packedTarget = new Uint8Array([0]);
  PixelCore.maskSetRange(packedTarget, 3, 6);
  assert.equal(packedTarget[0], 0b00111000);
  const perPixelTarget = new Uint8Array([0, 0, 0]);
  context.maskSetRange(perPixelTarget, 1, 3);
  assert.deepEqual(Array.from(perPixelTarget), [0, 1, 1]);

  assert.doesNotThrow(() => PixelCore.maskSetRange(null, 0, 0));
  assert.doesNotThrow(() => PixelCore.maskSetRange(null, 2, 1));
  assert.throws(() => PixelCore.maskSetRange(null, 0, 1), { message: 'Missing packed mask data.' });
  assert.throws(() => PixelCore.maskSetRange({}, 0, 1), { message: 'Missing packed mask data.' });
  assert.throws(() => PixelCore.maskSetSpan({}, 0, 0, 1), { message: 'Missing packed mask data.' });
  assert.throws(() => context.maskSetRange({}, 0, 1), { message: 'Отсутствует буфер маски выделения.' });
  assert.throws(() => context.maskSetRange(null, 0, 0), { message: 'Отсутствует буфер маски выделения.' });

  const mask = PixelCore.createPackedMask(13, 1);
  PixelCore.maskSetRange(mask, 3, 6);
  PixelCore.maskSetSpan(mask, 0, 8, 11);
  for (let x = 0; x < 13; x++) {
    assert.equal(PixelCore.maskHasAt(mask, x, 0), (x >= 3 && x < 6) || (x >= 8 && x < 11), `pixel ${x}`);
  }
});

test('packed mask dimension checks share one predicate while retaining caller-specific behavior', () => {
  assert.throws(() => PixelCore.createPackedMask(0, 1), {
    name: 'RangeError',
    message: 'Invalid mask dimensions.',
  });
  assert.equal(PixelCore.isFullMask({ w: 0, h: 1, count: 0 }, 0, 1), false);

  const image = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
  assert.throws(() => PixelCore.floodMask(image, 0, 0, 0, null, 0, 1), {
    name: 'RangeError',
    message: 'Invalid flood dimensions.',
  });
});

function pixelAt(image, x, y) {
  const offset = (y * image.width + x) * 4;
  return Array.from(image.data.subarray(offset, offset + 4));
}

function sameColorAt(data, index, seed, tolerance) {
  const offset = index * 4;
  if (seed[3] === 0) return data[offset + 3] === 0;
  if (data[offset + 3] === 0) return false;
  return Math.max(
    Math.abs(data[offset] - seed[0]),
    Math.abs(data[offset + 1] - seed[1]),
    Math.abs(data[offset + 2] - seed[2]),
    Math.abs(data[offset + 3] - seed[3]),
  ) <= tolerance;
}

function referenceFlood(image, seedX, seedY, tolerance, clip = null) {
  const { width, height, data } = image;
  const seedOffset = (seedY * width + seedX) * 4;
  const seed = Array.from(data.subarray(seedOffset, seedOffset + 4));
  const visited = new Uint8Array(width * height);
  const queue = [seedY * width + seedX];
  let head = 0;
  let count = 0;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  const permitted = index => {
    if (clip?.rect) {
      const x = index % width;
      const y = Math.floor(index / width);
      if (x < clip.x || x >= clip.x + clip.w || y < clip.y || y >= clip.y + clip.h) return false;
    }
    if (clip && !clip.rect) {
      const byte = Math.floor(index / 8);
      if (!(clip.data[byte] & (1 << (index % 8)))) return false;
    }
    return sameColorAt(data, index, seed, tolerance);
  };

  while (head < queue.length) {
    const index = queue[head++];
    if (visited[index] || !permitted(index)) continue;
    visited[index] = 1;
    count++;
    const x = index % width;
    const y = Math.floor(index / width);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    if (x > 0) queue.push(index - 1);
    if (x + 1 < width) queue.push(index + 1);
    if (y > 0) queue.push(index - width);
    if (y + 1 < height) queue.push(index + width);
  }

  return {
    data: visited,
    count,
    bounds: count ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } : null,
  };
}

function makeRandom(seed) {
  let value = seed >>> 0;
  return () => {
    value ^= value << 13;
    value ^= value >>> 17;
    value ^= value << 5;
    return (value >>> 0) / 0x100000000;
  };
}

function assertMaskMatches(result, expected, width, height) {
  assert.equal(result.count, expected.count);
  assert.deepEqual(result.bounds ? JSON.parse(JSON.stringify(result.bounds)) : null, expected.bounds);
  assert.equal(result.mask.count, expected.count);
  assert.deepEqual(result.mask.bounds ? JSON.parse(JSON.stringify(result.mask.bounds)) : null, expected.bounds);
  for (let index = 0; index < width * height; index++) {
    assert.equal(PixelCore.maskHas(result.mask, index), expected.data[index] === 1, `mask pixel ${index}`);
  }
}

test('sparse uniform flood traverses full-default mask tiles but inspects partial mask tiles pixel-exactly', () => {
  const width = 768;
  const height = 256;
  const color = [220, 30, 40, 255];
  const source = {
    width,
    height,
    hasPixelTile() { return true; },
    getPixelTile(tx, ty) {
      return {
        x: tx * 256,
        y: ty * 256,
        width: Math.min(256, width - tx * 256),
        height: Math.min(256, height - ty * 256),
        uniformColor: color,
      };
    },
  };
  const holeX = 256 + 128;
  const holeY = 128;
  const partialTile = new Uint8Array(256 * 256 / 8);
  partialTile.fill(255);
  const localHole = (holeY * 256) + (holeX - 256);
  partialTile[localHole >>> 3] &= ~(1 << (localHole & 7));
  const clip = {
    sparse: true,
    full: true,
    tiles: new Map([['1:0', partialTile]]),
    packed: true,
    w: width,
    h: height,
    count: width * height - 1,
    bounds: { x: 0, y: 0, w: width, h: height },
  };

  const result = PixelCore.floodMask(source, 10, 10, 0, clip);
  assert.equal(result.count, width * height - 1);
  assert.equal(result.mask.count, width * height - 1);
  assert.deepEqual(JSON.parse(JSON.stringify(result.bounds)), { x: 0, y: 0, w: width, h: height });
  assert.equal(PixelCore.maskHasAt(result.mask, 10, 10), true);
  assert.equal(PixelCore.maskHasAt(result.mask, 256, 10), true, 'a selected pixel in the partial uniform tile must be reached');
  assert.equal(PixelCore.maskHasAt(result.mask, 511, 10), true);
  assert.equal(PixelCore.maskHasAt(result.mask, 512, 10), true, 'flood must continue into the next full-default tile');
  assert.equal(PixelCore.maskHasAt(result.mask, holeX, holeY), false, 'the clip exclusion must never be selected');

  // Missing sparse tiles represent fully transparent pixels. A partial mask
  // tile must still be traversable when the seed is transparent.
  const transparentSource = {
    width,
    height,
    hasPixelTile() { return false; },
    getPixelTile() { return null; },
  };
  const transparentClip = {
    sparse: true,
    full: true,
    tiles: new Map([['1:0', partialTile]]),
    packed: true,
    w: width,
    h: height,
    count: width * height - 1,
    bounds: { x: 0, y: 0, w: width, h: height },
  };
  const transparentResult = PixelCore.floodMask(transparentSource, 10, 10, 0, transparentClip);
  assert.equal(transparentResult.count, width * height - 1);
  assert.equal(PixelCore.maskHasAt(transparentResult.mask, 256, 10), true,
    'transparent flood must enter selected pixels in a partial tile');
  assert.equal(PixelCore.maskHasAt(transparentResult.mask, 512, 10), true,
    'transparent flood must continue beyond a partial tile');
  assert.equal(PixelCore.maskHasAt(transparentResult.mask, holeX, holeY), false,
    'transparent flood must not cross a mask exclusion');
});

test('sparse transparent flood fill reports full-document metadata without tile-key arrays', () => {
  const width = 1024;
  const height = 768;
  const source = {
    width,
    height,
    hasPixelTile() { return false; },
    getPixelTile() { return null; },
  };
  const result = PixelCore.floodMask(source, 0, 0, 0);
  assert.equal(result.count, width * height);
  assert.deepEqual(JSON.parse(JSON.stringify(result.bounds)), { x: 0, y: 0, w: width, h: height });
  assert.equal(result.fullDocument, true);
  assert.equal(result.tileIndices.length, 0);
  assert.equal(result.fullTileIndices.length, 0);
  assert.equal(result.mask.count, width * height);
});

test('sparse flood keeps a connected transparent region around an isolated nonmatching tile pixel', () => {
  const width = 9000;
  const height = 8000;
  const tileX = 5;
  const tileY = 5;
  const localObstacleX = 128;
  const localObstacleY = 128;
  const obstacleX = tileX * 256 + localObstacleX;
  const obstacleY = tileY * 256 + localObstacleY;
  const tileData = new Uint8ClampedArray(256 * 256 * 4);
  const obstacleOffset = (localObstacleY * 256 + localObstacleX) * 4;
  tileData.set([240, 30, 20, 255], obstacleOffset);
  const obstacleTile = { x: tileX * 256, y: tileY * 256, width: 256, height: 256, data: tileData };
  const source = {
    width,
    height,
    hasPixelTile(tx, ty) { return tx === tileX && ty === tileY; },
    getPixelTile(tx, ty) { return tx === tileX && ty === tileY ? obstacleTile : null; },
  };
  const clip = { rect: true, x: 1000, y: 1000, w: 1024, h: 1024 };

  const result = PixelCore.floodMask(source, clip.x, clip.y, 0, clip);
  const obstacleIndex = obstacleY * width + obstacleX;
  assert.equal(result.mask.sparse, true, 'the large document must exercise the sparse-mask path');
  assert.equal(result.count, clip.w * clip.h - 1);
  assert.equal(result.mask.count, clip.w * clip.h - 1);
  assert.equal(PixelCore.maskHas(result.mask, obstacleIndex), false);
  assert.equal(PixelCore.maskHas(result.mask, clip.y * width + clip.x), true);
  assert.deepEqual(JSON.parse(JSON.stringify(result.bounds)), { x: clip.x, y: clip.y, w: clip.w, h: clip.h });
});

test('sparse LayerSurface flood invalidates a cached missing mask tile after marking a span', async () => {
  const width = 270000;
  const height = 250;
  const tileWidth = 256;
  const tileHeight = 250;
  const data = new Uint8ClampedArray(tileWidth * tileHeight * 4);
  for (let offset = 0; offset < data.length; offset += 4) data.set([240, 40, 20, 255], offset);
  const seedX = 10;
  const seedY = 10;
  for (const y of [seedY, seedY + 1]) {
    const offset = (y * tileWidth + seedX) * 4;
    data.fill(0, offset, offset + 4);
  }

  const tile = {
    x: 0,
    y: 0,
    width: tileWidth,
    height: tileHeight,
    canvas: {
      getContext() {
        return { getImageData() { return { data }; } };
      },
    },
  };
  const tiles = new Map([['0:0', tile]]);
  const source = {
    width,
    height,
    tiles,
    baseColor: null,
    getTile(tx, ty) {
      return tiles.get(`${tx}:${ty}`) || null;
    },
  };

  let aborted = false;
  const abortTimer = setTimeout(() => { aborted = true; }, 100);
  let asyncResult;
  try {
    asyncResult = await PixelCore.floodMaskAsync(source, seedX, seedY, 0, null, width, height, 0, 0, {
      yieldEvery: 256,
      yieldsPerSlice: 1,
      shouldAbort: () => aborted,
    });
  } finally {
    clearTimeout(abortTimer);
  }

  assert.equal(asyncResult.count, 2);
  assert.equal(asyncResult.mask.count, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(asyncResult.bounds)), { x: seedX, y: seedY, w: 1, h: 2 });
  assert.equal(PixelCore.maskHasAt(asyncResult.mask, seedX, seedY), true);
  assert.equal(PixelCore.maskHasAt(asyncResult.mask, seedX, seedY + 1), true);
  assert.equal(PixelCore.maskHasAt(asyncResult.mask, seedX - 1, seedY), false);
  assert.equal(PixelCore.maskHasAt(asyncResult.mask, seedX, seedY + 2), false);

  const syncResult = PixelCore.floodMask(source, seedX, seedY, 0);
  assert.equal(syncResult.count, 2);
  assert.equal(syncResult.mask.count, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(syncResult.bounds)), { x: seedX, y: seedY, w: 1, h: 2 });
  assert.equal(PixelCore.maskHasAt(syncResult.mask, seedX, seedY), true);
  assert.equal(PixelCore.maskHasAt(syncResult.mask, seedX, seedY + 1), true);
});

test('sparse LayerSurface flood expands uniform tile runs across neighboring tile boundaries', async () => {
  const width = 270000;
  const height = 512;
  const localWidth = 768;
  const localHeight = 512;
  const makeTileData = tx => {
    const data = new Uint8ClampedArray(256 * 256 * 4);
    for (let offset = 0; offset < data.length; offset += 4) data.set([240, 40, 20, 255], offset);
    const row = 11;
    if (tx === 0) {
      for (let x = 128; x < 256; x++) {
        const offset = (row * 256 + x) * 4;
        data.fill(0, offset, offset + 4);
      }
    } else if (tx === 2) {
      for (let x = 0; x < 64; x++) {
        const offset = (row * 256 + x) * 4;
        data.fill(0, offset, offset + 4);
      }
    }
    return data;
  };
  const makeTile = (tx, ty, data) => ({
    x: tx * 256,
    y: ty * 256,
    width: 256,
    height: 256,
    canvas: {
      getContext() {
        return { getImageData() { return { data }; } };
      },
    },
  });
  const tiles = new Map();
  for (let ty = 0; ty < 2; ty++) {
    tiles.set(`0:${ty}`, makeTile(0, ty, makeTileData(0)));
    tiles.set(`2:${ty}`, makeTile(2, ty, makeTileData(2)));
  }
  const source = {
    width,
    height,
    tiles,
    baseColor: null,
    getTile(tx, ty) {
      return tiles.get(`${tx}:${ty}`) || null;
    },
  };

  const expectedData = new Uint8ClampedArray(localWidth * localHeight * 4);
  for (let y = 0; y < localHeight; y++) {
    for (let x = 0; x < localWidth; x++) {
      const offset = (y * localWidth + x) * 4;
      if (x < 256 || x >= 512) expectedData.set([240, 40, 20, 255], offset);
    }
  }
  for (const y of [11, 267]) {
    for (let x = 128; x < 256; x++) {
      const offset = (y * localWidth + x) * 4;
      expectedData.fill(0, offset, offset + 4);
    }
    for (let x = 512; x < 576; x++) {
      const offset = (y * localWidth + x) * 4;
      expectedData.fill(0, offset, offset + 4);
    }
  }
  const expected = referenceFlood({ width: localWidth, height: localHeight, data: expectedData }, 256, 255, 0);
  const clip = { rect: true, x: 0, y: 0, w: localWidth, h: localHeight };

  const assertResultMatchesExpected = result => {
    assert.equal(result.mask.sparse, true);
    assert.equal(result.count, expected.count);
    assert.equal(result.mask.count, expected.count);
    assert.deepEqual(JSON.parse(JSON.stringify(result.bounds)), expected.bounds);
    assert.deepEqual(JSON.parse(JSON.stringify(result.mask.bounds)), expected.bounds);
    for (let y = 0; y < localHeight; y++) {
      for (let x = 0; x < localWidth; x++) {
        const index = y * localWidth + x;
        assert.equal(
          PixelCore.maskHasAt(result.mask, x, y),
          expected.data[index] === 1,
          `mask pixel ${x},${y}`,
        );
      }
    }
  };

  const syncResult = PixelCore.floodMask(source, 256, 255, 0, clip);
  assertResultMatchesExpected(syncResult);

  const asyncResult = await PixelCore.floodMaskAsync(source, 256, 255, 0, clip, width, height, 0, 0, {
    yieldEvery: 64,
    yieldsPerSlice: 1,
  });
  assertResultMatchesExpected(asyncResult);
});

test('two-level sparse flood traverses a large uniform tile region without scanning its pixels', async () => {
  const width = 16384;
  const height = 16384;
  const obstacleTx = 32;
  const obstacleTy = 31;
  const obstacle = {
    tx: obstacleTx,
    ty: obstacleTy,
    x: obstacleTx * 256,
    y: obstacleTy * 256,
    width: 256,
    height: 256,
    solidColor: [220, 30, 40, 255],
  };
  const tiles = new Map([[`${obstacleTx}:${obstacleTy}`, obstacle]]);
  const source = {
    width,
    height,
    tiles,
    baseColor: null,
    getTile(tx, ty) { return tiles.get(`${tx}:${ty}`) || null; },
  };
  const started = Date.now();
  const result = PixelCore.floodMask(source, 0, 0, 0);
  const elapsed = Date.now() - started;
  const tileCount = (width / 256) * (height / 256);
  const expectedCount = width * height - 256 * 256;
  assert.equal(result.count, expectedCount);
  assert.equal(result.mask.count, expectedCount);
  assert.deepEqual(JSON.parse(JSON.stringify(result.bounds)), { x: 0, y: 0, w: width, h: height });
  assert.equal(result.tileIndices.length, tileCount - 1);
  assert.equal(result.fullTileIndices.length, tileCount - 1);
  assert.equal(result.mask.full, true, 'a nearly full sparse result should use an implicit-selected default');
  assert.equal(result.mask.tiles.size, 1, 'only the completely excluded tile should remain as an override');
  assert.equal(result.mask.tiles.get('0:0'), undefined, 'selected full tiles are represented by the implicit default');
  assert.equal(result.mask.tiles.get(`${obstacleTx}:${obstacleTy}`), false, 'an excluded tile is explicitly stored');
  assert.equal(PixelCore.isFullMask(result.mask, width, height), false, 'the implicit full default still has a real exclusion');
  assert.equal(PixelCore.maskHasAt(result.mask, obstacle.x, obstacle.y), false);
  assert.equal(PixelCore.maskHasAt(result.mask, obstacle.x - 1, obstacle.y), true);
  assert.ok(elapsed < 5000, `uniform tile traversal took ${elapsed}ms`);
  const cooperative = await PixelCore.floodMaskAsync(source, 0, 0, 0, null, width, height, 0, 0, {
    yieldEvery: 64,
    yieldsPerSlice: 1,
  });
  assert.equal(cooperative.count, expectedCount);
  assert.equal(cooperative.mask.count, expectedCount);
  assert.deepEqual(JSON.parse(JSON.stringify(cooperative.bounds)), { x: 0, y: 0, w: width, h: height });
  assert.equal(cooperative.tileIndices.length, tileCount - 1);
  assert.equal(cooperative.mask.full, true);
  assert.equal(cooperative.mask.tiles.size, 1);
  assert.equal(PixelCore.maskHasAt(cooperative.mask, obstacle.x, obstacle.y), false);
  let abortChecks = 0;
  await assert.rejects(
    PixelCore.floodMaskAsync(source, 0, 0, 0, null, width, height, 0, 0, {
      yieldEvery: 64,
      yieldsPerSlice: 1,
      shouldAbort: () => ++abortChecks > 2,
    }),
    error => error?.name === 'AbortError',
  );
});

test('sparse flood compacts a nearly full result with a one-pixel hole without changing coverage', () => {
  const width = 16384;
  const height = 16384;
  const tileX = 17;
  const tileY = 23;
  const holeX = tileX * 256 + 127;
  const holeY = tileY * 256 + 91;
  const tileData = new Uint8ClampedArray(256 * 256 * 4);
  const holeOffset = (91 * 256 + 127) * 4;
  tileData.set([220, 20, 30, 255], holeOffset);
  const obstacleTile = { x: tileX * 256, y: tileY * 256, width: 256, height: 256, data: tileData };
  const source = {
    width,
    height,
    hasPixelTile(tx, ty) { return tx === tileX && ty === tileY; },
    getPixelTile(tx, ty) { return tx === tileX && ty === tileY ? obstacleTile : null; },
  };
  const started = Date.now();
  const result = PixelCore.floodMask(source, 0, 0, 0);
  const elapsed = Date.now() - started;
  const total = width * height;
  const tileCount = (width / 256) * (height / 256);

  assert.equal(result.count, total - 1);
  assert.equal(result.mask.count, total - 1);
  assert.equal(result.mask.sparse, true);
  assert.equal(result.mask.full, true, 'the implicit default should be selected when only a tiny exception remains');
  assert.equal(result.mask.tiles.size, 1, 'the result should store only the one partial exception tile');
  assert.ok(result.mask.tiles.get(`${tileX}:${tileY}`) instanceof Uint8Array);
  assert.equal(result.tileIndices.length, tileCount);
  assert.equal(result.fullTileIndices.length, tileCount - 1);
  assert.equal(PixelCore.isFullMask(result.mask, width, height), false);
  assert.equal(PixelCore.maskHasAt(result.mask, holeX, holeY), false);
  assert.equal(PixelCore.maskHasAt(result.mask, holeX - 1, holeY), true);
  assert.equal(PixelCore.maskHasAt(result.mask, holeX + 1, holeY), true);
  assert.equal(PixelCore.maskHasAt(result.mask, 0, 0), true);
  assert.ok(elapsed < 5000, `near-full sparse flood took ${elapsed}ms`);
});

test('cooperative sparse flood yields during long uniform tile runs and remains cancellable', async () => {
  const tileCount = 1025;
  const width = tileCount * 256;
  const height = 256;
  const row = 10;
  const firstTileData = new Uint8ClampedArray(256 * 256 * 4);
  for (let offset = 0; offset < firstTileData.length; offset += 4) firstTileData.set([240, 40, 20, 255], offset);
  for (let x = 0; x < 256; x++) firstTileData.fill(0, (row * 256 + x) * 4, (row * 256 + x) * 4 + 4);
  const firstTile = {
    tx: 0,
    ty: 0,
    x: 0,
    y: 0,
    width: 256,
    height: 256,
    canvas: { getContext() { return { getImageData() { return { data: firstTileData }; } }; } },
  };
  const lastTile = {
    tx: tileCount - 1,
    ty: 0,
    x: (tileCount - 1) * 256,
    y: 0,
    width: 256,
    height: 256,
    solidColor: [240, 40, 20, 255],
  };
  const tiles = new Map([['0:0', firstTile], [`${tileCount - 1}:0`, lastTile]]);
  const source = {
    width,
    height,
    tiles,
    baseColor: [0, 0, 0, 0],
    getTile(tx, ty) { return tiles.get(`${tx}:${ty}`) || null; },
  };
  let timerRanBeforeCompletion = false;
  const timer = setTimeout(() => { timerRanBeforeCompletion = true; }, 0);
  const result = await PixelCore.floodMaskAsync(source, 10, row, 0, null, width, height, 0, 0, {
    yieldEvery: 4096,
    yieldEveryTiles: 32,
  });
  clearTimeout(timer);
  assert.equal(timerRanBeforeCompletion, true, 'the event loop must run before the long tile traversal completes');
  const expectedCount = (tileCount - 2) * 256 * 256 + 256;
  assert.equal(result.count, expectedCount);
  assert.equal(result.mask.count, expectedCount);
  assert.equal(result.bounds.x, 0);
  assert.equal(result.bounds.y, 0);
  assert.equal(result.bounds.w, width - 256);
  assert.equal(result.bounds.h, 256);
  assert.equal(PixelCore.maskHasAt(result.mask, width - 257, 100), true);
  assert.equal(PixelCore.maskHasAt(result.mask, width - 1, 100), false);

  let abortChecks = 0;
  await assert.rejects(
    PixelCore.floodMaskAsync(source, 10, row, 0, null, width, height, 0, 0, {
      yieldEvery: 4096,
      yieldEveryTiles: 32,
      shouldAbort: () => ++abortChecks > 2,
    }),
    error => error?.name === 'AbortError' && error?.code === 'ABORT',
  );
  assert.equal(abortChecks, 3);
});

test('sparse flood does not rescan already queued uniform runs along a non-uniform tile edge', async () => {
  const tileCount = 1025;
  const width = tileCount * 256;
  const height = 256;
  const obstacleData = new Uint8ClampedArray(256 * 256 * 4);
  obstacleData.set([240, 40, 20, 255], (128 * 256 + 128) * 4);
  const obstacleTile = {
    x: 0,
    y: 0,
    width: 256,
    height: 256,
    canvas: { getContext() { return { getImageData() { return { data: obstacleData }; } }; } },
  };
  const wallTile = {
    x: (tileCount - 1) * 256,
    y: 0,
    width: 256,
    height: 256,
    solidColor: [240, 40, 20, 255],
  };
  const tiles = new Map([['0:0', obstacleTile], [`${tileCount - 1}:0`, wallTile]]);
  const sparseSource = {
    width,
    height,
    tiles,
    baseColor: null,
    getTile(tx, ty) { return tiles.get(`${tx}:${ty}`) || null; },
  };
  const originalSetTimeout = context.setTimeout;
  let eventLoopYields = 0;
  context.setTimeout = (callback, delay, ...args) => {
    eventLoopYields++;
    return setTimeout(callback, delay, ...args);
  };
  let result;
  try {
    result = await PixelCore.floodMaskAsync(sparseSource, 10, 10, 0, null, width, height, 0, 0, {
      yieldEvery: 4096,
      yieldEveryTiles: 32,
      yieldsPerSlice: 8,
    });
  } finally {
    context.setTimeout = originalSetTimeout;
  }
  const expectedCount = (tileCount - 1) * 256 * 256 - 1;
  assert.equal(result.count, expectedCount);
  assert.equal(result.mask.count, expectedCount);
  assert.deepEqual(JSON.parse(JSON.stringify(result.bounds)), { x: 0, y: 0, w: (tileCount - 1) * 256, h: 256 });
  assert.equal(PixelCore.maskHasAt(result.mask, 128, 128), false);
  assert.equal(PixelCore.maskHasAt(result.mask, 127, 128), true);
  assert.equal(PixelCore.maskHasAt(result.mask, width - 257, 0), true);
  assert.equal(PixelCore.maskHasAt(result.mask, width - 1, 0), false);
  assert.ok(eventLoopYields < 400, `already queued uniform runs caused ${eventLoopYields} event-loop yields`);
});

test('two-level sparse flood enters non-uniform tiles only through matching four-connected edge pixels', () => {
  const width = 768;
  const height = 768;
  const obstacleTx = 1;
  const obstacleTy = 1;
  const data = new Uint8ClampedArray(256 * 256 * 4);
  for (let offset = 0; offset < data.length; offset += 4) data.set([220, 30, 40, 255], offset);
  for (let x = 0; x < 256; x++) data.fill(0, (100 * 256 + x) * 4, (100 * 256 + x) * 4 + 4);
  const obstacle = {
    tx: obstacleTx,
    ty: obstacleTy,
    x: 256,
    y: 256,
    width: 256,
    height: 256,
    canvas: { getContext() { return { getImageData() { return { data }; } }; } },
  };
  const tiles = new Map([[`${obstacleTx}:${obstacleTy}`, obstacle]]);
  const source = {
    width,
    height,
    tiles,
    baseColor: null,
    getTile(tx, ty) { return tiles.get(`${tx}:${ty}`) || null; },
  };
  const expectedData = new Uint8ClampedArray(width * height * 4);
  for (let y = obstacle.y; y < obstacle.y + 256; y++) {
    for (let x = obstacle.x; x < obstacle.x + 256; x++) {
      const offset = (y * width + x) * 4;
      expectedData.set([220, 30, 40, 255], offset);
    }
  }
  for (let x = obstacle.x; x < obstacle.x + 256; x++) {
    const offset = ((obstacle.y + 100) * width + x) * 4;
    expectedData.fill(0, offset, offset + 4);
  }
  const expected = referenceFlood({ width, height, data: expectedData }, 0, 0, 0);
  const result = PixelCore.floodMask(source, 0, 0, 0);
  assert.equal(result.count, expected.count);
  assert.equal(result.mask.count, expected.count);
  assert.deepEqual(JSON.parse(JSON.stringify(result.bounds)), expected.bounds);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      assert.equal(PixelCore.maskHasAt(result.mask, x, y), expected.data[index] === 1, `pixel ${x},${y}`);
    }
  }
});

test('two-level sparse flood respects a partial rectangular clip and edge connectivity', () => {
  const width = 1024;
  const height = 768;
  const obstacleTx = 1;
  const obstacleTy = 1;
  const data = new Uint8ClampedArray(256 * 256 * 4);
  for (let offset = 0; offset < data.length; offset += 4) data.set([20, 180, 90, 255], offset);
  for (let y = 40; y < 210; y++) {
    const offset = (y * 256 + 255) * 4;
    data.fill(0, offset, offset + 4);
  }
  const obstacle = {
    tx: obstacleTx,
    ty: obstacleTy,
    x: 256,
    y: 256,
    width: 256,
    height: 256,
    canvas: { getContext() { return { getImageData() { return { data }; } }; } },
  };
  const tiles = new Map([[`${obstacleTx}:${obstacleTy}`, obstacle]]);
  const source = {
    width,
    height,
    tiles,
    baseColor: null,
    getTile(tx, ty) { return tiles.get(`${tx}:${ty}`) || null; },
  };
  const clip = { rect: true, x: 128, y: 180, w: 640, h: 420 };
  const expectedData = new Uint8ClampedArray(width * height * 4);
  for (let y = obstacle.y; y < obstacle.y + 256; y++) {
    for (let x = obstacle.x; x < obstacle.x + 256; x++) {
      const offset = (y * width + x) * 4;
      expectedData.set([20, 180, 90, 255], offset);
    }
  }
  for (let y = 40; y < 210; y++) {
    const offset = ((obstacle.y + y) * width + obstacle.x + 255) * 4;
    expectedData.fill(0, offset, offset + 4);
  }
  const expected = referenceFlood({ width, height, data: expectedData }, 200, 200, 0, clip);
  const result = PixelCore.floodMask(source, 200, 200, 0, clip);
  assert.equal(result.count, expected.count);
  assert.equal(result.mask.count, expected.count);
  assert.deepEqual(JSON.parse(JSON.stringify(result.bounds)), expected.bounds);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      assert.equal(PixelCore.maskHasAt(result.mask, x, y), expected.data[index] === 1, `pixel ${x},${y}`);
    }
  }
});

test('two-level traversal matches the reference for randomized LayerSurface and pixel-tile sources', async () => {
  let state = 0x2f6e2b1;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  const width = 768;
  const height = 768;
  const imageData = new Uint8ClampedArray(width * height * 4);
  const tileEntries = new Map();
  const palette = [
    [0, 0, 0, 0],
    [30, 120, 210, 255],
    [30, 120, 210, 160],
    [220, 40, 50, 255],
  ];
  for (let ty = 0; ty < 3; ty++) {
    for (let tx = 0; tx < 3; tx++) {
      const tileData = new Uint8ClampedArray(256 * 256 * 4);
      const mode = Math.floor(random() * 5);
      for (let y = 0; y < 256; y++) {
        for (let x = 0; x < 256; x++) {
          const color = mode < 4 ? palette[mode] : palette[Math.floor(random() * palette.length)];
          const localOffset = (y * 256 + x) * 4;
          const globalOffset = ((ty * 256 + y) * width + tx * 256 + x) * 4;
          tileData.set(color, localOffset);
          imageData.set(color, globalOffset);
        }
      }
      let uniform = true;
      for (let offset = 4; offset < tileData.length; offset += 4) {
        if (tileData[offset] !== tileData[0] || tileData[offset + 1] !== tileData[1] ||
            tileData[offset + 2] !== tileData[2] || tileData[offset + 3] !== tileData[3]) {
          uniform = false;
          break;
        }
      }
      if (!uniform || tileData[3] !== 0) {
        const entry = {
          tx,
          ty,
          x: tx * 256,
          y: ty * 256,
          width: 256,
          height: 256,
        };
        if (uniform) entry.solidColor = Array.from(tileData.subarray(0, 4));
        else entry.data = tileData;
        tileEntries.set(`${tx}:${ty}`, entry);
      }
    }
  }
  const layerSource = {
    width,
    height,
    tiles: tileEntries,
    baseColor: null,
    getTile(tx, ty) {
      const entry = tileEntries.get(`${tx}:${ty}`);
      if (!entry) return null;
      if (entry.data) {
        return {
          x: entry.x,
          y: entry.y,
          width: entry.width,
          height: entry.height,
          canvas: { getContext() { return { getImageData() { return { data: entry.data }; } }; } },
        };
      }
      return entry;
    },
  };
  const pixelTileSource = {
    width,
    height,
    hasPixelTile(tx, ty) { return tileEntries.has(`${tx}:${ty}`); },
    getPixelTile(tx, ty) {
      const entry = tileEntries.get(`${tx}:${ty}`);
      if (!entry) return null;
      return entry.data
        ? { x: entry.x, y: entry.y, width: entry.width, height: entry.height, data: entry.data, uniformColor: null }
        : { x: entry.x, y: entry.y, width: entry.width, height: entry.height, data: null, uniformColor: entry.solidColor };
    },
  };
  for (const source of [layerSource, pixelTileSource]) {
    for (let index = 0; index < 8; index++) {
      const seedX = Math.floor(random() * width);
      const seedY = Math.floor(random() * height);
      const tolerance = [0, 12, 255][index % 3];
      const clip = index % 2
        ? { rect: true, x: 70, y: 55, w: 620, h: 650 }
        : null;
      if (clip && (seedX < clip.x || seedX >= clip.x + clip.w || seedY < clip.y || seedY >= clip.y + clip.h)) continue;
      const expected = referenceFlood({ width, height, data: imageData }, seedX, seedY, tolerance, clip);
      const actual = PixelCore.floodMask(source, seedX, seedY, tolerance, clip);
      assert.equal(actual.count, expected.count);
      assert.equal(actual.mask.count, expected.count);
      assert.deepEqual(JSON.parse(JSON.stringify(actual.bounds)), expected.bounds);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const index = y * width + x;
          assert.equal(PixelCore.maskHasAt(actual.mask, x, y), expected.data[index] === 1, `pixel ${x},${y}`);
        }
      }
      if (index === 0) {
        const cooperative = await PixelCore.floodMaskAsync(source, seedX, seedY, tolerance, clip, width, height, 0, 0, {
          yieldEvery: 256,
          yieldsPerSlice: 4,
        });
        assert.equal(cooperative.count, expected.count);
        assert.equal(cooperative.mask.count, expected.count);
        assert.deepEqual(JSON.parse(JSON.stringify(cooperative.bounds)), expected.bounds);
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const pixelIndex = y * width + x;
            assert.equal(PixelCore.maskHasAt(cooperative.mask, x, y), expected.data[pixelIndex] === 1, `async pixel ${x},${y}`);
          }
        }
      }
    }
  }
});

test('uniform sparse tiles can be selected as a complete document without per-pixel reads', () => {
  const width = 1024;
  const height = 768;
  const color = [80, 120, 160, 255];
  const source = {
    width,
    height,
    hasPixelTile() { return true; },
    getPixelTile(tx, ty) {
      return {
        x: tx * 256,
        y: ty * 256,
        width: Math.min(256, width - tx * 256),
        height: Math.min(256, height - ty * 256),
        uniformColor: color,
      };
    },
  };
  const result = PixelCore.floodMask(source, 13, 27, 0);
  assert.equal(result.count, width * height);
  assert.equal(result.fullDocument, true);
  assert.equal(result.tileIndices.length, 0);
  assert.equal(result.fullTileIndices.length, 0);
  assert.ok(Array.from(result.mask.data).every(value => value === 255));
});


test('sparse flood bounds its tile-match cache across wide documents without changing coverage', () => {
  const tileColumns = 700;
  const width = tileColumns * 256;
  const height = 64;
  const obstacleTx = tileColumns - 1;
  const color = [80, 120, 160, 255];
  let tileReads = 0;
  const source = {
    width,
    height,
    hasPixelTile() { return true; },
    getPixelTile(tx, ty) {
      tileReads++;
      return {
        x: tx * 256,
        y: ty * 256,
        width: Math.min(256, width - tx * 256),
        height: Math.min(256, height - ty * 256),
        uniformColor: tx === obstacleTx ? [220, 30, 40, 255] : color,
      };
    },
  };

  const result = PixelCore.floodMask(source, 0, 0, 0);
  const expectedCount = (tileColumns - 1) * 256 * height;
  assert.equal(result.count, expectedCount);
  assert.equal(result.mask.count, expectedCount);
  assert.equal(PixelCore.maskHasAt(result.mask, 0, 0), true);
  assert.equal(PixelCore.maskHasAt(result.mask, (obstacleTx * 256), 0), false);
  assert.equal(PixelCore.maskHasAt(result.mask, obstacleTx * 256 - 1, 0), true);
  assert.ok(tileReads > tileColumns,
    `old tile-match entries should be evicted and safely re-read (reads: ${tileReads})`);
});

test('large cropped sparse flood masks use crop-local tile coordinates', () => {
  const fullWidth = 8500;
  const fullHeight = 8400;
  const originX = 100;
  const originY = 70;
  const width = 8200;
  const height = 8200;
  const matchingColor = [40, 90, 130, 255];
  const otherColor = [180, 30, 50, 255];
  const source = {
    width,
    height,
    hasPixelTile() { return true; },
    getPixelTile(tx, ty) {
      const x = tx * 256;
      const y = ty * 256;
      return {
        x,
        y,
        width: Math.min(256, fullWidth - x),
        height: Math.min(256, fullHeight - y),
        uniformColor: tx < 2 && ty < 2 ? matchingColor : otherColor,
      };
    },
  };
  const result = PixelCore.floodMask(source, originX + 200, originY + 200, 0, null, fullWidth, fullHeight, originX, originY);
  assert.equal(result.mask.sparse, true);
  assert.equal(result.count, 412 * 442);
  assert.deepEqual(JSON.parse(JSON.stringify(result.bounds)), { x: originX, y: originY, w: 412, h: 442 });
  assert.equal(result.mask.tiles.get('0:0'), true);
  assert.equal(PixelCore.maskHas(result.mask, 200 * width + 200), true);
  assert.equal(PixelCore.maskHas(result.mask, 200 * width + 400), true);
  assert.equal(PixelCore.maskHas(result.mask, 200 * width + 500), false);
  assert.equal(PixelCore.maskHas(result.mask, 450 * width + 200), false);
});

test('full-mask detection requires matching dimensions and a complete selected-pixel count', () => {
  const fullSparse = PixelCore.createPackedMask(100000, 100000);
  fullSparse.full = true;
  fullSparse.count = 10000000000n;
  assert.equal(PixelCore.isFullMask(fullSparse, 100000, 100000), true);
  assert.equal(PixelCore.isFullMask(fullSparse, 100000, 99999), false);
  assert.equal(PixelCore.isFullMask({ sparse: true, full: true, tiles: new Map(), w: 5, h: 6 }, 5, 6), true);

  const excluded = PixelCore.createPackedMask(100000, 100000);
  excluded.full = true;
  excluded.count = 10000000000n - 1n;
  excluded.tiles.set('0:0', false);
  assert.equal(PixelCore.isFullMask(excluded, 100000, 100000), false);

  const dense = PixelCore.createPackedMask(4, 4);
  dense.data.fill(255);
  dense.count = 16;
  assert.equal(PixelCore.isFullMask(dense, 4, 4), true);
  dense.count = 15;
  assert.equal(PixelCore.isFullMask(dense, 4, 4), false);
});

test('very large sparse documents use a full-mask marker instead of allocating a dense bitset', () => {
  const width = 100000;
  const height = 100000;
  let enumerated = 0;
  const source = {
    width,
    height,
    hasPixelTile() { return false; },
    getPixelTile() { return null; },
    forEachPixelTile(_callback) { enumerated++; },
  };
  const result = PixelCore.floodMask(source, 0, 0, 0);
  assert.equal(enumerated, 1);
  assert.equal(result.count, width * height);
  assert.equal(result.fullDocument, true);
  assert.equal(result.mask.sparse, true);
  assert.equal(result.mask.full, true);
  assert.equal(result.mask.data, undefined);
  assert.equal(result.mask.tiles.size, 0);
  assert.equal(result.tileIndices.length, 0);
  assert.equal(result.fullTileIndices.length, 0);
  assert.equal(PixelCore.maskHas(result.mask, 0), true);
  assert.equal(PixelCore.maskHas(result.mask, width * height - 1), true);
  assert.equal(PixelCore.maskHas(result.mask, width * height), false);
});

test('sparse masks and flood counts support document areas beyond safe linear indexing', () => {
  const width = 100000000;
  const height = 100000000;
  let enumerated = 0;
  const source = {
    width,
    height,
    hasPixelTile() { return false; },
    getPixelTile() { return null; },
    forEachPixelTile() { enumerated++; },
  };
  const result = PixelCore.floodMask(source, 0, 0, 0);
  assert.equal(enumerated, 1);
  assert.equal(result.count, 10000000000000000n);
  assert.equal(result.mask.count, 10000000000000000n);
  assert.equal(result.mask.full, true);
  assert.equal(result.tileIndices.length, 0);
  assert.equal(result.fullTileIndices.length, 0);
  assert.equal(PixelCore.maskHasAt(result.mask, width - 1, height - 1), true);
  assert.equal(PixelCore.maskHasAt(result.mask, width, height - 1), false);
});

test('sparse mask application addresses far-away document coordinates without linear indices', () => {
  const width = 100000000;
  const height = 100000000;
  const mask = PixelCore.createPackedMask(width, height);
  PixelCore.maskSetSpan(mask, height - 1, width - 1, width);
  assert.equal(PixelCore.maskHasAt(mask, width - 2, height - 1), false);
  assert.equal(PixelCore.maskHasAt(mask, width - 1, height - 1), true);
  const image = { width: 2, height: 1, data: new Uint8ClampedArray(8) };
  PixelCore.applyMask(
    image,
    mask,
    [25, 80, 145, 255],
    { x: width - 2, y: height - 1, w: 2, h: 1 },
    width - 2,
    height - 1,
    width,
    0,
    0,
  );
  assert.deepEqual(pixelAt(image, 0, 0), [0, 0, 0, 0]);
  assert.deepEqual(pixelAt(image, 1, 0), [25, 80, 145, 255]);
});

test('sparse packed clipping masks preserve individual exceptions to a full selection', () => {
  const width = 4;
  const height = 4;
  const image = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  for (let index = 0; index < width * height; index++) image.data.set([90, 120, 150, 255], index * 4);
  const tile = new Uint8Array(2);
  tile.fill(255);
  tile[0] &= ~1;
  const clip = { sparse: true, full: true, tiles: new Map([['0:0', tile]]), packed: true, w: width, h: height };
  const result = PixelCore.floodMask(image, 1, 1, 0, clip);
  assert.equal(result.count, 15);
  assert.equal(PixelCore.maskHas(result.mask, 0), false);
  assert.equal(PixelCore.maskHas(result.mask, 1), true);
  PixelCore.applyMask(image, result.mask, [20, 40, 60, 255], result.bounds);
  assert.deepEqual(pixelAt(image, 0, 0), [90, 120, 150, 255]);
  assert.deepEqual(pixelAt(image, 1, 0), [20, 40, 60, 255]);
});

test('flood fill selects only the 4-connected region and reports exact bounds', () => {
  const width = 7;
  const height = 5;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index++) data.set([12, 34, 56, 255], index * 4);
  for (const [x, y] of [[3, 0], [3, 1], [3, 2], [3, 3], [3, 4]]) data.set([200, 10, 10, 255], (y * width + x) * 4);
  for (const [x, y] of [[1, 1], [2, 1], [1, 2]]) data.set([12, 34, 56, 255], (y * width + x) * 4);
  const image = { data, width, height };
  const result = PixelCore.floodMask(image, 0, 0, 0);
  const expected = referenceFlood(image, 0, 0, 0);
  assertMaskMatches(result, expected, width, height);
  assert.equal(result.count, 15);
  assert.deepEqual(JSON.parse(JSON.stringify(result.bounds)), { x: 0, y: 0, w: 3, h: 5 });
});

test('flood fill honors rectangular and packed-mask clips', () => {
  const width = 9;
  const height = 6;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index++) data.set([80, 90, 100, 255], index * 4);
  const image = { data, width, height };
  const rectClip = { rect: true, x: 2, y: 1, w: 4, h: 3 };
  const rectResult = PixelCore.floodMask(image, 3, 2, 0, rectClip);
  assert.equal(rectResult.count, 12);
  assert.deepEqual(JSON.parse(JSON.stringify(rectResult.bounds)), { x: 2, y: 1, w: 4, h: 3 });

  const clip = PixelCore.createPackedMask(width, height);
  for (let y = 0; y < height; y++) {
    PixelCore.maskSetRange(clip, y * width + 1, y * width + 4);
  }
  const maskResult = PixelCore.floodMask(image, 2, 2, 0, clip);
  assert.equal(maskResult.count, 18);
  assert.deepEqual(JSON.parse(JSON.stringify(maskResult.bounds)), { x: 1, y: 0, w: 3, h: 6 });
  const excludedSeed = PixelCore.floodMask(image, 7, 2, 0, clip);
  assert.equal(excludedSeed.count, 0);
  assert.equal(excludedSeed.bounds, null);
});

test('random rectangular and packed clipping masks match an independent flood-fill reference', () => {
  const random = makeRandom(0x5eedc0de);
  for (let run = 0; run < 280; run++) {
    const width = 1 + Math.floor(random() * 16);
    const height = 1 + Math.floor(random() * 13);
    const data = new Uint8ClampedArray(width * height * 4);
    const palette = [[0, 0, 0, 0], [20, 50, 80, 255], [20, 50, 80, 180], [200, 90, 10, 255]];
    for (let index = 0; index < width * height; index++) data.set(palette[Math.floor(random() * palette.length)], index * 4);
    const image = { data, width, height };
    const seedX = Math.floor(random() * width);
    const seedY = Math.floor(random() * height);
    const tolerance = Math.floor(random() * 80);
    let clip;
    if (random() < 0.5) {
      const x = Math.floor(random() * width);
      const y = Math.floor(random() * height);
      clip = { rect: true, x, y, w: 1 + Math.floor(random() * width), h: 1 + Math.floor(random() * height) };
    } else {
      const packed = PixelCore.createPackedMask(width, height);
      for (let index = 0; index < width * height; index++) {
        if (random() < 0.55) packed.data[Math.floor(index / 8)] |= 1 << (index % 8);
      }
      clip = packed;
    }
    const actual = PixelCore.floodMask(image, seedX, seedY, tolerance, clip);
    const expected = referenceFlood(image, seedX, seedY, tolerance, clip);
    assertMaskMatches(actual, expected, width, height);
  }
});

test('packed range writes preserve exact half-open bit intervals across byte boundaries', () => {
  const random = makeRandom(0x8badf00d);
  for (let run = 0; run < 500; run++) {
    const length = 1 + Math.floor(random() * 700);
    const start = Math.floor(random() * length);
    const end = start + Math.floor(random() * (length - start + 1));
    const mask = PixelCore.createPackedMask(length, 1);
    PixelCore.maskSetRange(mask, start, end);
    for (let index = 0; index < length; index++) {
      assert.equal(PixelCore.maskHas(mask, index), index >= start && index < end, `range ${start}:${end}, bit ${index}`);
    }
  }
});

test('transparent seed fills transparent pixels but does not cross opaque pixels', () => {
  const width = 5;
  const height = 3;
  const data = new Uint8ClampedArray(width * height * 4);
  data.set([200, 100, 50, 255], (1 * width + 2) * 4);
  data.set([200, 100, 50, 255], (1 * width + 3) * 4);
  const image = { data, width, height };
  const result = PixelCore.floodMask(image, 0, 0, 100);
  assert.equal(result.count, 13);
  assert.equal(PixelCore.maskHas(result.mask, 7), false);
  assert.equal(PixelCore.maskHas(result.mask, 8), false);
});

test('flood fill supports a cropped source region with document-space offsets', () => {
  const fullWidth = 12;
  const fullHeight = 9;
  const originX = 4;
  const originY = 2;
  const width = 5;
  const height = 4;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index++) data.set([10, 20, 30, 255], index * 4);
  const image = { data, width, height };
  const result = PixelCore.floodMask(image, 5, 3, 0, null, fullWidth, fullHeight, originX, originY);
  assert.equal(result.count, width * height);
  assert.deepEqual(JSON.parse(JSON.stringify(result.bounds)), { x: originX, y: originY, w: width, h: height });
  const outside = PixelCore.floodMask(image, 3, 3, 0, null, fullWidth, fullHeight, originX, originY);
  assert.equal(outside.count, 0);
});

test('randomized flood-fill results match an independent breadth-first reference', () => {
  const random = makeRandom(0x71c0ffee);
  for (let run = 0; run < 350; run++) {
    const width = 1 + Math.floor(random() * 18);
    const height = 1 + Math.floor(random() * 15);
    const tolerance = Math.floor(random() * 96);
    const data = new Uint8ClampedArray(width * height * 4);
    const palette = [
      [12, 20, 40, 255],
      [20, 20, 40, 255],
      [90, 80, 10, 255],
      [90, 80, 10, 180],
      [0, 0, 0, 0],
    ];
    for (let index = 0; index < width * height; index++) {
      data.set(palette[Math.floor(random() * palette.length)], index * 4);
    }
    const image = { data, width, height };
    const seedX = Math.floor(random() * width);
    const seedY = Math.floor(random() * height);
    const actual = PixelCore.floodMask(image, seedX, seedY, tolerance);
    const expected = referenceFlood(image, seedX, seedY, tolerance);
    assertMaskMatches(actual, expected, width, height);
  }
});

test('Canvas-backed flood fill reads pixels through tiled getImageData access', () => {
  const width = 280;
  const height = 270;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index++) data.set([31, 41, 51, 255], index * 4);
  let readCount = 0;
  const canvas = {
    width,
    height,
    getContext() {
      return {
        getImageData(x, y, w, h) {
          readCount++;
          const pixels = new Uint8ClampedArray(w * h * 4);
          for (let row = 0; row < h; row++) {
            const from = ((y + row) * width + x) * 4;
            pixels.set(data.subarray(from, from + w * 4), row * w * 4);
          }
          return { data: pixels, width: w, height: h };
        },
      };
    },
  };
  const result = PixelCore.floodMask(canvas, 1, 1, 0);
  assert.equal(result.count, width * height);
  assert.deepEqual(JSON.parse(JSON.stringify(result.bounds)), { x: 0, y: 0, w: width, h: height });
  assert.ok(readCount >= 2 && readCount <= 8, `unexpected number of tile reads: ${readCount}`);
});

test('mask application changes selected pixels only and composites partial alpha correctly', () => {
  const width = 5;
  const height = 3;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index++) data.set([20, 40, 60, 255], index * 4);
  data.set([0, 100, 200, 0], (1 * width + 2) * 4);
  const image = { data, width, height };
  const mask = PixelCore.createPackedMask(width, height);
  for (const index of [0, 7, 8, 14]) PixelCore.maskSetRange(mask, index, index + 1);
  const before = new Uint8ClampedArray(data);
  PixelCore.applyMask(image, mask, [220, 10, 30, 128], { x: 0, y: 0, w: width, h: height });

  for (let index = 0; index < width * height; index++) {
    const actual = pixelAt(image, index % width, Math.floor(index / width));
    if (![0, 7, 8, 14].includes(index)) {
      assert.deepEqual(actual, Array.from(before.subarray(index * 4, index * 4 + 4)));
    }
  }
  assert.deepEqual(pixelAt(image, 2, 1), [220, 10, 30, 128]);
  const opaqueDestination = pixelAt(image, 0, 0);
  assert.deepEqual(opaqueDestination, [120, 25, 45, 255]);
});

test('mask application respects cropped image origins and document-space bounds', () => {
  const width = 4;
  const height = 3;
  const originX = 2;
  const originY = 1;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index++) data.set([10, 20, 30, 255], index * 4);
  const image = { data, width, height };
  const mask = PixelCore.createPackedMask(width, height);
  for (const index of [0, 2, 5, 7, 11]) PixelCore.maskSetRange(mask, index, index + 1);
  const before = new Uint8ClampedArray(data);
  PixelCore.applyMask(image, mask, [200, 100, 50, 255], { x: 3, y: 1, w: 3, h: 2 }, originX, originY, 9);
  const changed = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const index = y * width + x;
    const globalX = x + originX;
    const globalY = y + originY;
    const selectedAndInside = [0, 2, 5, 7, 11].includes(index) && globalX >= 3 && globalX < 6 && globalY >= 1 && globalY < 3;
    const pixel = Array.from(data.subarray(index * 4, index * 4 + 4));
    if (selectedAndInside) {
      assert.deepEqual(pixel, [200, 100, 50, 255]);
      changed.push(index);
    } else {
      assert.deepEqual(pixel, Array.from(before.subarray(index * 4, index * 4 + 4)));
    }
  }
  assert.deepEqual(changed, [2, 5, 7]);
});

test('mask application clips negative mask origins to the actual mask rectangle', async () => {
  const mask = PixelCore.createPackedMask(4, 1);
  PixelCore.maskSetRange(mask, 0, 1);
  PixelCore.maskSetRange(mask, 3, 4);
  const image = {
    width: 8,
    height: 3,
    data: new Uint8ClampedArray(8 * 3 * 4),
  };
  for (let index = 0; index < image.width * image.height; index++) {
    image.data.set([5, 6, 7, 255], index * 4);
  }
  const changed = await PixelCore.applyMaskAsync(
    image,
    mask,
    [200, 100, 50, 255],
    { x: 0, y: 0, w: 8, h: 3 },
    0,
    0,
    8,
    { maskOriginX: 2, maskOriginY: 1 },
  );
  assert.equal(changed, true);
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const expected = y === 1 && (x === 2 || x === 5)
        ? [200, 100, 50, 255]
        : [5, 6, 7, 255];
      assert.deepEqual(pixelAt(image, x, y), expected, `pixel ${x},${y}`);
    }
  }
});

test('out-of-range sparse mask coordinates terminate without changing the image', () => {
  const script = `
    const fs = require('node:fs');
    const vm = require('node:vm');
    const { performance } = require('node:perf_hooks');
    const context = vm.createContext({ ArrayBuffer, Uint8Array, Uint8ClampedArray, Uint32Array, Number, Math, Map, RangeError, Error, setTimeout, performance });
    vm.runInContext(fs.readFileSync(${JSON.stringify(path.join(root, 'js/document/selection-mask.js'))}, 'utf8'), context);
    vm.runInContext(fs.readFileSync(${JSON.stringify(path.join(root, 'js/pixel-core.js'))}, 'utf8'), context);
    const PixelCore = context.PixelCore;
    (async () => {
      const mask = PixelCore.createPackedMask(9000, 9000);
      if (mask.sparse !== true) throw new Error('Expected a sparse mask.');
      const rightImage = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
      const belowImage = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
      const rightSyncImage = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
      const belowSyncImage = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
      const color = [1, 2, 3, 255];
      const rightChanged = await PixelCore.applyMaskAsync(
        rightImage, mask, color, { x: 9001, y: 0, w: 1, h: 1 }, 9001, 0, 10000,
        { maskOriginX: 0, maskOriginY: 0 },
      );
      const belowChanged = await PixelCore.applyMaskAsync(
        belowImage, mask, color, { x: 0, y: 9001, w: 1, h: 1 }, 0, 9001, 1,
        { maskOriginX: 0, maskOriginY: 0 },
      );
      const rightSyncChanged = PixelCore.applyMask(
        rightSyncImage, mask, color, { x: 9001, y: 0, w: 1, h: 1 }, 9001, 0, 10000, 0, 0,
      );
      const belowSyncChanged = PixelCore.applyMask(
        belowSyncImage, mask, color, { x: 0, y: 9001, w: 1, h: 1 }, 0, 9001, 1, 0, 0,
      );
      process.stdout.write(JSON.stringify({
        rightChanged, belowChanged, rightSyncChanged, belowSyncChanged,
        rightPixel: [...rightImage.data], belowPixel: [...belowImage.data],
        rightSyncPixel: [...rightSyncImage.data], belowSyncPixel: [...belowSyncImage.data],
      }));
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  const output = execFileSync(process.execPath, ['-e', script], {
    cwd: root,
    encoding: 'utf8',
    timeout: 3000,
  });
  assert.deepEqual(JSON.parse(output), {
    rightChanged: false,
    belowChanged: false,
    rightSyncChanged: false,
    belowSyncChanged: false,
    rightPixel: [0, 0, 0, 0],
    belowPixel: [0, 0, 0, 0],
    rightSyncPixel: [0, 0, 0, 0],
    belowSyncPixel: [0, 0, 0, 0],
  });
});

test('packed-mask helpers reject invalid dimensions and preserve safe byte indexing', () => {
  assert.throws(() => PixelCore.createPackedMask(0, 10), RangeError);
  assert.throws(() => PixelCore.createPackedMask(1.5, 10), RangeError);
  assert.equal(PixelCore.packedMaskByteIndex(0), 0);
  assert.equal(PixelCore.packedMaskByteIndex(7), 0);
  assert.equal(PixelCore.packedMaskByteIndex(8), 1);
  assert.equal(PixelCore.packedMaskByteIndex(2 ** 31), 2 ** 28);
  assert.equal(PixelCore.packedMaskByteIndex(Number.MAX_SAFE_INTEGER), Math.floor(Number.MAX_SAFE_INTEGER / 8));
  assert.equal(PixelCore.packedMaskByteIndex(Number.MAX_SAFE_INTEGER + 1), -1);
  assert.equal(PixelCore.packedMaskByteIndex(-1), -1);
});

test('cooperative flood fill matches synchronous results while yielding to the event loop', async () => {
  const width = 384;
  const height = 320;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const color = x < 250 && y < 270 ? [30, 80, 130, 255] : [210, 40, 70, 255];
      data.set(color, offset);
    }
  }
  const image = { width, height, data };
  const expected = PixelCore.floodMask(image, 10, 10, 0);
  let timerRan = false;
  const timer = new Promise(resolve => setTimeout(() => { timerRan = true; resolve(); }, 0));
  const actualPromise = PixelCore.floodMaskAsync(image, 10, 10, 0, null, width, height, 0, 0, {
    yieldEvery: 512,
    yieldsPerSlice: 2,
  });
  const actual = await actualPromise;
  await timer;
  assert.equal(timerRan, true);
  assertMaskMatches(actual, {
    count: expected.count,
    bounds: expected.bounds ? JSON.parse(JSON.stringify(expected.bounds)) : null,
    data: Uint8Array.from({ length: width * height }, (_, index) => PixelCore.maskHas(expected.mask, index) ? 1 : 0),
  }, width, height);
});

test('flood fill yields according to elapsed time rather than a fixed number of checkpoints', async () => {
  const width = 128;
  const height = 128;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let offset = 0; offset < data.length; offset += 4) data.set([40, 80, 120, 255], offset);
  const originalPerformance = context.performance;
  const originalSetTimeout = context.setTimeout;
  let now = 0;
  let taskYields = 0;
  context.performance = { now: () => ++now };
  context.setTimeout = (callback, delay, ...args) => {
    taskYields++;
    return setTimeout(callback, delay, ...args);
  };
  try {
    const result = await PixelCore.floodMaskAsync({ width, height, data }, 0, 0, 0, null, width, height, 0, 0, {
      yieldEvery: 256,
      yieldEveryTiles: 1,
      sliceBudgetMs: 2,
    });
    assert.equal(result.count, width * height);
    assert.ok(taskYields > 1, `expected elapsed-time yields, received ${taskYields}`);
  } finally {
    context.performance = originalPerformance;
    context.setTimeout = originalSetTimeout;
  }
});

test('cooperative flood fill cancels at a deterministic progress checkpoint without returning a partial mask', async () => {
  const width = 512;
  const height = 512;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index++) data.set([18, 28, 38, 255], index * 4);
  let abortChecks = 0;
  const pending = PixelCore.floodMaskAsync({ width, height, data }, 0, 0, 0, null, width, height, 0, 0, {
    yieldEvery: 256,
    yieldsPerSlice: 1,
    shouldAbort: () => ++abortChecks > 2,
  });
  await assert.rejects(pending, error => error.name === 'AbortError' && error.code === 'ABORT');
  assert.equal(abortChecks, 3);
});

test('cooperative mask application is pixel-identical to synchronous compositing', async () => {
  const width = 137;
  const height = 91;
  const original = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index++) {
    original.set([index % 251, index * 3 % 251, index * 7 % 251, index % 5 === 0 ? 90 : 255], index * 4);
  }
  const mask = PixelCore.createPackedMask(width, height);
  for (let y = 3; y < height - 2; y += 3) {
    for (let x = y % 7; x < width - 4; x += 5) PixelCore.maskSetRange(mask, y * width + x, y * width + x + 2);
  }
  const bounds = { x: 0, y: 0, w: width, h: height };
  const syncImage = { width, height, data: new Uint8ClampedArray(original) };
  const asyncImage = { width, height, data: new Uint8ClampedArray(original) };
  const color = [230, 120, 40, 144];
  PixelCore.applyMask(syncImage, mask, color, bounds);
  await PixelCore.applyMaskAsync(asyncImage, mask, color, bounds, 0, 0, width, { chunkWidth: 17, slicePixels: 31 });
  assert.deepEqual(asyncImage.data, syncImage.data);
});

test('cooperative mask application maps full-document mask coordinates onto cropped image tiles', async () => {
  const width = 64;
  const height = 48;
  const mask = PixelCore.createPackedMask(width, height);
  PixelCore.maskSetRange(mask, 23 * width + 41, 23 * width + 42);
  const image = { width: 1, height: 1, data: new Uint8ClampedArray([1, 2, 3, 255]) };
  const changed = await PixelCore.applyMaskAsync(
    image,
    mask,
    [20, 210, 80, 255],
    { x: 41, y: 23, w: 1, h: 1 },
    41,
    23,
    width,
    { maskOriginX: 0, maskOriginY: 0 },
  );
  assert.equal(changed, true);
  assert.deepEqual(Array.from(image.data), [20, 210, 80, 255]);
});

test('cooperative mask application cancels at a deterministic chunk boundary', async () => {
  const width = 256;
  const height = 128;
  const mask = PixelCore.createPackedMask(width, height);
  for (let y = 0; y < height; y++) PixelCore.maskSetRange(mask, y * width, (y + 1) * width);
  let abortChecks = 0;
  const image = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  const pending = PixelCore.applyMaskAsync(image, mask, [10, 20, 30, 255], null, 0, 0, width, {
    chunkWidth: 256,
    slicePixels: 256,
    shouldAbort: () => ++abortChecks > 1,
  });
  await assert.rejects(pending, error => error.name === 'AbortError' && error.code === 'ABORT');
  assert.equal(abortChecks, 2);
});

test('opaque mask application does not rewrite a later span that already matches the color', async () => {
  const width = 3;
  const height = 1;
  const color = [10, 20, 30, 255];
  const createCase = () => {
    const image = { width, height, data: new Uint8ClampedArray(12) };
    image.data.set([1, 2, 3, 255], 0);
    image.data.set(color, 8);
    const mask = PixelCore.createPackedMask(width, height);
    PixelCore.maskSetRange(mask, 0, 1);
    PixelCore.maskSetRange(mask, 2, 3);
    return { image, mask };
  };
  const originalFill = Uint32Array.prototype.fill;
  const syncCase = createCase();
  const syncFills = [];
  try {
    Uint32Array.prototype.fill = function(value, start, end) {
      if (this.buffer === syncCase.image.data.buffer) syncFills.push([start, end]);
      return originalFill.call(this, value, start, end);
    };
    assert.equal(PixelCore.applyMask(syncCase.image, syncCase.mask, color), true);
  } finally {
    Uint32Array.prototype.fill = originalFill;
  }
  assert.deepEqual(syncFills, [[0, 1]]);
  assert.deepEqual(Array.from(syncCase.image.data), [10, 20, 30, 255, 0, 0, 0, 0, 10, 20, 30, 255]);

  const asyncCase = createCase();
  const asyncFills = [];
  try {
    Uint32Array.prototype.fill = function(value, start, end) {
      if (this.buffer === asyncCase.image.data.buffer) asyncFills.push([start, end]);
      return originalFill.call(this, value, start, end);
    };
    assert.equal(await PixelCore.applyMaskAsync(asyncCase.image, asyncCase.mask, color), true);
  } finally {
    Uint32Array.prototype.fill = originalFill;
  }
  assert.deepEqual(asyncFills, [[0, 1]]);
  assert.deepEqual(asyncCase.image.data, syncCase.image.data);
});

test('mask application yields according to elapsed time and remains pixel-identical', async () => {
  const width = 512;
  const height = 24;
  const mask = PixelCore.createPackedMask(width, height);
  for (let y = 0; y < height; y++) PixelCore.maskSetRange(mask, y * width, (y + 1) * width);
  const syncImage = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  const asyncImage = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  const color = [30, 90, 150, 255];
  PixelCore.applyMask(syncImage, mask, color);
  const originalPerformance = context.performance;
  const originalSetTimeout = context.setTimeout;
  let now = 0;
  let taskYields = 0;
  context.performance = { now: () => ++now };
  context.setTimeout = (callback, delay, ...args) => {
    taskYields++;
    return setTimeout(callback, delay, ...args);
  };
  try {
    const changed = await PixelCore.applyMaskAsync(asyncImage, mask, color, null, 0, 0, width, {
      chunkWidth: 256,
      slicePixels: 10000000,
      sliceBudgetMs: 2,
    });
    assert.equal(changed, true);
    assert.ok(taskYields > 1, `expected elapsed-time yields, received ${taskYields}`);
  } finally {
    context.performance = originalPerformance;
    context.setTimeout = originalSetTimeout;
  }
  assert.deepEqual(asyncImage.data, syncImage.data);
});

test('flood tolerance uses independent RGB channel bounds and a separate alpha bound', async () => {
  const width = 3;
  const height = 2;
  const data = new Uint8ClampedArray([
    80, 80, 80, 255, 110, 80, 80, 255, 80, 80, 80, 225,
    80, 111, 80, 255, 80, 80, 80, 224, 80, 80, 80, 224,
  ]);
  const image = { width, height, data };
  const sync = PixelCore.floodMask(image, 0, 0, 30);
  const asyncResult = await PixelCore.floodMaskAsync(image, 0, 0, 30, null, width, height, 0, 0, {
    yieldEvery: 256, yieldsPerSlice: 1,
  });

  assert.equal(sync.count, 3, 'red and alpha differences of exactly 30 are included, green difference of 31 is excluded');
  assert.equal(PixelCore.maskHas(sync.mask, 1), true, 'red channel may differ by the full tolerance');
  assert.equal(PixelCore.maskHas(sync.mask, 2), true, 'alpha is compared independently using the same tolerance');
  assert.equal(PixelCore.maskHas(sync.mask, 3), false, 'green channel difference above tolerance is excluded');
  assert.equal(PixelCore.maskHas(sync.mask, 4), false, 'alpha difference above tolerance is excluded');
  assert.equal(asyncResult.count, sync.count);
  for (let index = 0; index < width * height; index++) {
    assert.equal(PixelCore.maskHas(asyncResult.mask, index), PixelCore.maskHas(sync.mask, index));
  }
});

test('synchronous and cooperative mask application report whether selected pixels actually changed', async () => {
  const width = 4;
  const height = 2;
  const mask = PixelCore.createPackedMask(width, height);
  PixelCore.maskSetRange(mask, 1, 4);
  PixelCore.maskSetRange(mask, width + 1, width + 4);
  const color = [30, 80, 120, 255];
  const original = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index++) original.set(color, index * 4);

  const syncNoop = { width, height, data: new Uint8ClampedArray(original) };
  const asyncNoop = { width, height, data: new Uint8ClampedArray(original) };
  assert.equal(PixelCore.applyMask(syncNoop, mask, color), false);
  assert.equal(await PixelCore.applyMaskAsync(asyncNoop, mask, color), false);
  assert.deepEqual(syncNoop.data, original);
  assert.deepEqual(asyncNoop.data, original);

  const syncChanged = { width, height, data: new Uint8ClampedArray(original) };
  const asyncChanged = { width, height, data: new Uint8ClampedArray(original) };
  assert.equal(PixelCore.applyMask(syncChanged, mask, [220, 10, 40, 255]), true);
  assert.equal(await PixelCore.applyMaskAsync(asyncChanged, mask, [220, 10, 40, 255]), true);
  assert.deepEqual(asyncChanged.data, syncChanged.data);
});


test('synchronous and cooperative mask compositing share exact alpha and coordinate behavior', async () => {
  const width = 17;
  const height = 6;
  const originX = 4;
  const originY = 2;
  const fullWidth = 25;
  const maskOriginX = 1;
  const maskOriginY = 1;
  const mask = PixelCore.createPackedMask(24, 12);
  for (let documentY = originY; documentY < originY + height; documentY++) {
    const maskY = documentY - maskOriginY;
    PixelCore.maskSetRange(mask, maskY * mask.w + (5 - maskOriginX), maskY * mask.w + (18 - maskOriginX));
  }
  const bounds = { x: 2, y: 1, w: 20, h: 9 };
  const makeImage = () => {
    const byteLength = width * height * 4;
    const backing = new Uint8Array(byteLength + 3);
    const data = new Uint8ClampedArray(backing.buffer, 1, byteLength);
    for (let index = 0; index < width * height; index++) {
      data.set([index * 13 % 256, index * 29 % 256, index * 47 % 256, index % 4 === 0 ? 0 : index % 3 === 0 ? 96 : 255], index * 4);
    }
    return { width, height, data };
  };

  for (const alpha of [0, 1, 128, 255]) {
    const syncImage = makeImage();
    const asyncImage = makeImage();
    const color = [197, 43, 91, alpha];
    const syncChanged = PixelCore.applyMask(
      syncImage, mask, color, bounds, originX, originY, fullWidth, maskOriginX, maskOriginY,
    );
    const asyncChanged = await PixelCore.applyMaskAsync(
      asyncImage, mask, color, bounds, originX, originY, fullWidth,
      { maskOriginX, maskOriginY, chunkWidth: 256, slicePixels: 256 },
    );
    assert.equal(asyncChanged, syncChanged, 'changed result must match at source alpha ' + alpha);
    assert.deepEqual(asyncImage.data, syncImage.data, 'RGBA output must match at source alpha ' + alpha);
  }
});
