'use strict';

const assert = require('node:assert/strict');

module.exports = [
  {
    name: 'fill and wand use cooperative main-thread processing without constructing a Worker',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        let workerConstructions = 0;
        const NativeWorker = window.Worker;
        window.Worker = class {
          constructor() {
            workerConstructions++;
            throw new DOMException('Worker construction is disabled.', 'SecurityError');
          }
        };
        try {
          initCanvas(400, 400, '000000FF');
          state.primary = [15, 170, 230, 255];
          const fillSuccess = await performColorFill(activeLayer(), 20, 20, 0, null);
          const fillPixel = Array.from(activeLayer().canvas.getContext('2d').getImageData(399, 399, 1, 1).data);
          const pendingAfterFill = pixelOperationPending;
          const wandSuccess = await doWandAsync(20, 20, true);
          return {
            fillSuccess,
            fillPixel,
            pendingAfterFill,
            wandSuccess,
            selectionCount: state.selection?.count,
            pendingAfterWand: pixelOperationPending,
            historyIndex: state.historyIndex,
            workerConstructions,
          };
        } finally {
          window.Worker = NativeWorker;
        }
      })()`);
      assert.equal(result.fillSuccess, true);
      assert.deepEqual(result.fillPixel, [15, 170, 230, 255]);
      assert.equal(result.pendingAfterFill, false);
      assert.equal(result.wandSuccess, true);
      assert.equal(result.selectionCount, 160000);
      assert.equal(result.pendingAfterWand, false);
      assert.ok(result.historyIndex > 0);
      assert.equal(result.workerConstructions, 0);
    },
  },
  {
    name: 'flood fill and sensitivity re-fill preserve masks cropped from a nonzero selection origin',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(40, 24, '000000FF');
        const layer = activeLayer();
        const clip = { rect: true, x: 10, y: 7, w: 8, h: 6 };
        state.sensitivity = 0;
        state.primary = [230, 20, 40, 255];
        const initialFill = await performColorFill(layer, 12, 9, 0, clip);
        const initialInside = Array.from(layer.canvas.getContext('2d').getImageData(10, 7, 1, 1).data);
        const initialOutside = Array.from(layer.canvas.getContext('2d').getImageData(9, 7, 1, 1).data);
        const fillBounds = state.lastFill?.bounds || null;
        const historyIndex = state.historyIndex;
        state.primary = [20, 80, 230, 255];
        const reapplySuccess = await reapplyFill(0);
        const reappliedInside = Array.from(layer.canvas.getContext('2d').getImageData(10, 7, 1, 1).data);
        const reappliedOutside = Array.from(layer.canvas.getContext('2d').getImageData(9, 7, 1, 1).data);
        return {
          initialFill,
          initialInside,
          initialOutside,
          fillBounds,
          reapplySuccess,
          reappliedInside,
          reappliedOutside,
          historyIndex,
          historyIndexAfterReapply: state.historyIndex,
          pending: pixelOperationPending,
        };
      })()`);
      assert.equal(result.initialFill, true);
      assert.deepEqual(result.initialInside, [230, 20, 40, 255]);
      assert.deepEqual(result.initialOutside, [0, 0, 0, 255]);
      assert.deepEqual(result.fillBounds, { x: 10, y: 7, w: 8, h: 6 });
      assert.equal(result.reapplySuccess, true);
      assert.deepEqual(result.reappliedInside, [20, 80, 230, 255]);
      assert.deepEqual(result.reappliedOutside, [0, 0, 0, 255]);
      assert.equal(result.historyIndexAfterReapply, result.historyIndex);
      assert.equal(result.pending, false);
    },
  },
  {
    name: 'large sparse fill yields to the browser during flood and mask application',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const width = 2048;
        const height = 2048;
        initCanvas(width, height, '00000000');
        const layer = activeLayer();
        const context = layer.canvas.getContext('2d');
        context.fillStyle = '#e02030';
        for (let ty = 0; ty < 8; ty++) {
          for (let tx = 0; tx < 8; tx++) context.fillRect(tx * 256 + 100, ty * 256 + 100, 1, 1);
        }
        state.sensitivity = 0;
        state.primary = [100, 110, 120, 255];
        const longTasks = [];
        const observer = new PerformanceObserver(entries => {
          for (const entry of entries.getEntries()) longTasks.push(entry.duration);
        });
        observer.observe({ type: 'longtask' });
        let heartbeats = 0;
        const timer = setInterval(() => heartbeats++, 0);
        let filled = false;
        try {
          filled = await performColorFill(layer, 0, 0, 0, null);
        } finally {
          clearInterval(timer);
        }
        await new Promise(resolve => setTimeout(resolve, 30));
        observer.disconnect();
        return {
          filled,
          heartbeats,
          maxLongTask: longTasks.length ? Math.max(...longTasks) : 0,
          bottomRight: Array.from(context.getImageData(width - 1, height - 1, 1, 1).data),
          obstacle: Array.from(context.getImageData(100, 100, 1, 1).data),
          pending: pixelOperationPending,
        };
      })()`, { timeout: 90000 });
      assert.equal(result.filled, true);
      assert.ok(result.heartbeats > 10, `expected multiple event-loop turns, received ${result.heartbeats}`);
      assert.ok(result.maxLongTask < 100, `longest main-thread task was ${result.maxLongTask}ms`);
      assert.deepEqual(result.bottomRight, [100, 110, 120, 255]);
      assert.deepEqual(result.obstacle, [224, 32, 48, 255]);
      assert.equal(result.pending, false);
    },
  },
  {
    name: 'two-level flood visits complete uniform LayerSurface tiles across a large document',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const width = 16384;
        const height = 16384;
        const surface = new LayerSurface(width, height);
        surface.setSolidTile(32, 31, [220, 30, 40, 255], false);
        const started = performance.now();
        const fill = PixelCore.floodMask(surface, 0, 0, 0);
        return {
          count: fill.count,
          maskCount: fill.mask.count,
          bounds: fill.bounds,
          tileCount: fill.tileIndices.length,
          fullTileCount: fill.fullTileIndices.length,
          fullDocument: fill.fullDocument,
          maskTileCount: fill.mask.tiles.size,
          maskDefaultFull: fill.mask.full === true,
          obstacleSelected: PixelCore.maskHasAt(fill.mask, 32 * 256, 31 * 256),
          neighborSelected: PixelCore.maskHasAt(fill.mask, 32 * 256 - 1, 31 * 256),
          elapsed: performance.now() - started,
        };
      })()`);
      const totalTiles = 64 * 64;
      const expectedCount = 16384 * 16384 - 256 * 256;
      assert.equal(result.count, expectedCount);
      assert.equal(result.maskCount, expectedCount);
      assert.deepEqual(result.bounds, { x: 0, y: 0, w: 16384, h: 16384 });
      assert.equal(result.tileCount, totalTiles - 1);
      assert.equal(result.fullTileCount, totalTiles - 1);
      assert.notEqual(result.fullDocument, true, 'a result with one excluded tile is not a full-document fill');
      assert.equal(result.maskTileCount, 1, 'only the excluded tile should be stored as a full-default exception');
      assert.equal(result.maskDefaultFull, true);
      assert.equal(result.obstacleSelected, false);
      assert.equal(result.neighborSelected, true);
      assert.ok(result.elapsed < 3000, `two-level LayerSurface flood took ${result.elapsed}ms`);
    },
  },
  {
    name: 'complete sparse document fills omit redundant tile index arrays',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const width = 16384;
        const height = 16384;
        const surface = new LayerSurface(width, height);
        const started = performance.now();
        const fill = PixelCore.floodMask(surface, 0, 0, 0);
        const elapsed = performance.now() - started;

        initCanvas(400, 400, '000000FF');
        state.primary = [15, 170, 230, 255];
        const applied = await performColorFill(activeLayer(), 20, 20, 0, null);
        const context = activeLayer().canvas.getContext('2d', { willReadFrequently: true });
        const corner = Array.from(context.getImageData(399, 399, 1, 1).data);
        return {
          count: fill.count,
          fullDocument: fill.fullDocument,
          tileIndices: fill.tileIndices.length,
          fullTileIndices: fill.fullTileIndices.length,
          elapsed,
          applied,
          corner,
          historyIndex: state.historyIndex,
          pending: pixelOperationPending,
        };
      })()`);
      assert.equal(result.count, 16384 * 16384);
      assert.equal(result.fullDocument, true);
      assert.equal(result.tileIndices, 0);
      assert.equal(result.fullTileIndices, 0);
      assert.ok(result.elapsed < 3000, `full-document sparse flood took ${result.elapsed}ms`);
      assert.equal(result.applied, true);
      assert.deepEqual(result.corner, [15, 170, 230, 255]);
      assert.ok(result.historyIndex > 0);
      assert.equal(result.pending, false);
    },
  },
  {
    name: 'near-full sparse mask clips preserve tile traversal and exclude rare holes exactly',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const width = 16384;
        const height = 16384;
        const surface = new LayerSurface(width, height);
        surface.setBaseColor([220, 30, 40, 255], false);
        const partialTile = new Uint8Array(256 * 256 / 8);
        partialTile.fill(255);
        const holeX = 256 + 128;
        const holeY = 128;
        const holeIndex = holeY * 256 + (holeX - 256);
        partialTile[holeIndex >>> 3] &= ~(1 << (holeIndex & 7));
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
        const started = performance.now();
        const result = PixelCore.floodMask(surface, 10, 10, 0, clip);
        return {
          elapsed: performance.now() - started,
          count: result.count,
          sparse: result.mask.sparse === true,
          tileCount: result.mask.tiles?.size ?? 0,
          fullDefault: result.mask.full === true,
          firstTile: PixelCore.maskHasAt(result.mask, 10, 10),
          partialTile: PixelCore.maskHasAt(result.mask, 256, 10),
          farTile: PixelCore.maskHasAt(result.mask, width - 1, height - 1),
          hole: PixelCore.maskHasAt(result.mask, holeX, holeY),
        };
      })()`);
      assert.ok(result.elapsed < 5000,
        `near-full sparse clip scanned the document pixel by pixel (${result.elapsed.toFixed(1)} ms)`);
      assert.equal(result.count, 16384 * 16384 - 1);
      assert.equal(result.sparse, true);
      assert.equal(result.tileCount, 1, 'a near-full result should retain only the partial exclusion tile');
      assert.equal(result.fullDefault, true);
      assert.equal(result.firstTile, true);
      assert.equal(result.partialTile, true);
      assert.equal(result.farTile, true);
      assert.equal(result.hole, false);
    },
  },
  {
    name: 'full-canvas rectangular and sparse-mask clips preserve uniform-tile flood acceleration',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const width = 16384;
        const height = 16384;
        const total = width * height;
        const surface = new LayerSurface(width, height);
        surface.setSolidTile(32, 31, [220, 30, 40, 255], false);
        const fullMask = PixelCore.createPackedMask(width, height);
        fullMask.full = true;
        fullMask.count = total;
        fullMask.bounds = { x: 0, y: 0, w: width, h: height };
        const clip = {
          sparse: true, full: true, tiles: fullMask.tiles, packed: true,
          w: width, h: height, count: total, bounds: fullMask.bounds,
        };
        const previous = { width: state.canvasW, height: state.canvasH, selection: state.selection };
        state.canvasW = width;
        state.canvasH = height;
        state.selection = { type: 'rect', x: 0, y: 0, w: width, h: height };
        const fullRectClip = makeClip();
        state.selection = { type: 'mask', ...fullMask };
        const fullMaskClip = makeClip();
        state.canvasW = previous.width;
        state.canvasH = previous.height;
        state.selection = previous.selection;
        const started = performance.now();
        const flood = await PixelCore.floodMaskAsync(surface, 0, 0, 0, clip, width, height, 0, 0, {
          yieldEvery: 4096, yieldEveryTiles: 64, yieldsPerSlice: 8,
        });
        return {
          fullRectClipIsNull: fullRectClip === null,
          fullMaskClipIsNull: fullMaskClip === null,
          elapsed: performance.now() - started,
          count: flood.count,
          maskTileCount: flood.mask.tiles.size,
          maskDefaultFull: flood.mask.full === true,
          obstacleSelected: PixelCore.maskHasAt(flood.mask, 32 * 256, 31 * 256),
          neighborSelected: PixelCore.maskHasAt(flood.mask, 32 * 256 - 1, 31 * 256),
        };
      })()`);
      const expectedCount = 16384 * 16384 - 256 * 256;
      assert.equal(result.fullRectClipIsNull, true);
      assert.equal(result.fullMaskClipIsNull, true);
      assert.equal(result.count, expectedCount);
      assert.equal(result.maskTileCount, 1, 'the excluded tile should be the only explicit override');
      assert.equal(result.maskDefaultFull, true);
      assert.equal(result.obstacleSelected, false);
      assert.equal(result.neighborSelected, true);
      assert.ok(result.elapsed < 8000, `full-selection clip disabled sparse tile traversal (${result.elapsed}ms)`);
    },
  },
  {
    name: 'near-full sparse mask clips retain uniform-tile acceleration without crossing exclusions',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const width = 768;
        const height = 256;
        const surface = new LayerSurface(width, height);
        surface.setBaseColor([220, 30, 40, 255], false);
        const clip = {
          sparse: true,
          full: true,
          tiles: new Map(),
          packed: true,
          w: width,
          h: height,
          count: width * height,
          bounds: { x: 0, y: 0, w: width, h: height },
        };
        const partialTile = new Uint8Array(256 * 256 / 8);
        partialTile.fill(255);
        const holeX = 256 + 128;
        const holeY = 128;
        const localHole = holeY * 256 + (holeX - 256);
        partialTile[localHole >>> 3] &= ~(1 << (localHole & 7));
        clip.tiles.set('1:0', partialTile);
        clip.count--;
        const started = performance.now();
        const flood = await PixelCore.floodMaskAsync(surface, 10, 10, 0, clip, width, height, 0, 0, {
          yieldEvery: 4096, yieldEveryTiles: 16, yieldsPerSlice: 8,
        });
        const elapsed = performance.now() - started;

        const barrier = {
          ...clip,
          tiles: new Map([['1:0', false]]),
          count: width * height - 256 * 256,
        };
        const blocked = PixelCore.floodMask(surface, 10, 10, 0, barrier, width, height, 0, 0);
        return {
          elapsed,
          count: flood.count,
          maskCount: flood.mask.count,
          bounds: flood.bounds,
          holeSelected: PixelCore.maskHasAt(flood.mask, holeX, holeY),
          selectedInPartialTile: PixelCore.maskHasAt(flood.mask, 256, 10),
          selectedBeyondPartialTile: PixelCore.maskHasAt(flood.mask, 512, 10),
          barrierCount: blocked.count,
          blockedTileSelected: PixelCore.maskHasAt(blocked.mask, 256, 10),
          beyondBarrierSelected: PixelCore.maskHasAt(blocked.mask, 512, 10),
        };
      })()`);
      assert.equal(result.count, 768 * 256 - 1);
      assert.equal(result.maskCount, 768 * 256 - 1);
      assert.deepEqual(result.bounds, { x: 0, y: 0, w: 768, h: 256 });
      assert.equal(result.holeSelected, false);
      assert.equal(result.selectedInPartialTile, true);
      assert.equal(result.selectedBeyondPartialTile, true);
      assert.equal(result.barrierCount, 256 * 256);
      assert.equal(result.blockedTileSelected, false);
      assert.equal(result.beyondBarrierSelected, false);
      assert.ok(result.elapsed < 1500, `near-full selection mask forced a per-pixel document scan (${result.elapsed.toFixed(1)} ms)`);
    },
  },
  {
    name: 'asynchronous two-level LayerSurface flood yields and can be cancelled during long uniform tile runs',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const tileCount = 1025;
        const width = tileCount * 256;
        const height = 256;
        const row = 10;
        const surface = new LayerSurface(width, height);
        const sourceCanvas = document.createElement('canvas');
        sourceCanvas.width = 256;
        sourceCanvas.height = 256;
        const sourceContext = sourceCanvas.getContext('2d');
        sourceContext.fillStyle = 'rgb(240, 40, 20)';
        sourceContext.fillRect(0, 0, 256, 256);
        sourceContext.clearRect(0, row, 256, 1);
        surface.setTileCanvas(0, 0, sourceCanvas);
        surface.setSolidTile(tileCount - 1, 0, [240, 40, 20, 255], false);
        let timerRanBeforeCompletion = false;
        const timer = setTimeout(() => { timerRanBeforeCompletion = true; }, 0);
        const result = await PixelCore.floodMaskAsync(surface, 10, row, 0, null, width, height, 0, 0, {
          shouldAbort: () => false,
          yieldEvery: 4096,
          yieldEveryTiles: 32,
          yieldsPerSlice: 8,
          sliceBudgetMs: 1,
        });
        clearTimeout(timer);
        let abortChecks = 0;
        let cancelName = null;
        try {
          await PixelCore.floodMaskAsync(surface, 10, row, 0, null, width, height, 0, 0, {
            shouldAbort: () => ++abortChecks > 2,
            yieldEvery: 4096,
            yieldEveryTiles: 32,
            yieldsPerSlice: 8,
          sliceBudgetMs: 1,
          });
        } catch (error) {
          cancelName = error.name;
        }
        return {
          timerRanBeforeCompletion,
          count: result.count,
          maskCount: result.mask.count,
          bounds: result.bounds,
          selectedMiddle: PixelCore.maskHasAt(result.mask, width / 2, 20),
          selectedLastBeforeWall: PixelCore.maskHasAt(result.mask, width - 257, 20),
          selectedWall: PixelCore.maskHasAt(result.mask, width - 1, 20),
          cancelName,
          abortChecks,
        };
      })()`);
      const expectedCount = (1025 - 2) * 256 * 256 + 256;
      assert.equal(result.timerRanBeforeCompletion, true);
      assert.equal(result.count, expectedCount);
      assert.equal(result.maskCount, expectedCount);
      assert.deepEqual(result.bounds, { x: 0, y: 0, w: 1024 * 256, h: 256 });
      assert.equal(result.selectedMiddle, true);
      assert.equal(result.selectedLastBeforeWall, true);
      assert.equal(result.selectedWall, false);
      assert.equal(result.cancelName, 'AbortError');
      assert.equal(result.abortChecks, 3);
    },
  },
  {
    name: 'two-level flood does not rescan queued uniform tile runs for every row of an adjacent non-uniform tile',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const tileCount = 1025;
        const width = tileCount * 256;
        const height = 256;
        const surface = new LayerSurface(width, height);
        const obstacleCanvas = document.createElement('canvas');
        obstacleCanvas.width = 256;
        obstacleCanvas.height = 256;
        const obstacleContext = obstacleCanvas.getContext('2d');
        obstacleContext.clearRect(0, 0, 256, 256);
        obstacleContext.fillStyle = 'rgb(240, 40, 20)';
        obstacleContext.fillRect(128, 128, 1, 1);
        surface.setTileCanvas(0, 0, obstacleCanvas);
        surface.setSolidTile(tileCount - 1, 0, [240, 40, 20, 255], false);
        let timerTicks = 0;
        const timer = setInterval(() => timerTicks++, 0);
        const started = performance.now();
        const result = await PixelCore.floodMaskAsync(surface, 10, 10, 0, null, width, height, 0, 0, {
          yieldEvery: 4096,
          yieldEveryTiles: 32,
          yieldsPerSlice: 8,
        });
        const elapsed = performance.now() - started;
        clearInterval(timer);
        return {
          count: String(result.count),
          maskCount: String(result.mask.count),
          bounds: result.bounds,
          timerTicks,
          elapsed,
          obstacleSelected: PixelCore.maskHasAt(result.mask, 128, 128),
          neighborSelected: PixelCore.maskHasAt(result.mask, 127, 128),
          lastOpenSelected: PixelCore.maskHasAt(result.mask, width - 257, 0),
          wallSelected: PixelCore.maskHasAt(result.mask, width - 1, 0),
        };
      })()`);
      const expectedCount = String((1024 * 256 * 256) - 1);
      assert.equal(result.count, expectedCount);
      assert.equal(result.maskCount, expectedCount);
      assert.deepEqual(result.bounds, { x: 0, y: 0, w: 1024 * 256, h: 256 });
      assert.ok(result.timerTicks > 0, 'the browser event loop must run during the operation');
      assert.ok(result.timerTicks < 500, `already queued uniform tile runs triggered ${result.timerTicks} timer ticks`);
      assert.ok(result.elapsed < 3000, `queued uniform tile run was rescanned for too long (${result.elapsed}ms)`);
      assert.equal(result.obstacleSelected, false);
      assert.equal(result.neighborSelected, true);
      assert.equal(result.lastOpenSelected, true);
      assert.equal(result.wallSelected, false);
    },
  },
  {
    name: 'two-level flood crosses non-uniform LayerSurface tiles only through connected matching boundary pixels',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const width = 768;
        const height = 768;
        const surface = new LayerSurface(width, height);
        const tileCanvas = document.createElement('canvas');
        tileCanvas.width = 256;
        tileCanvas.height = 256;
        const tileContext = tileCanvas.getContext('2d');
        tileContext.fillStyle = 'rgb(220, 30, 40)';
        tileContext.fillRect(0, 0, 256, 256);
        tileContext.clearRect(0, 100, 256, 1);
        surface.setTileCanvas(1, 1, tileCanvas);
        const fill = PixelCore.floodMask(surface, 0, 0, 0);
        return {
          count: fill.count,
          maskCount: fill.mask.count,
          bounds: fill.bounds,
          corridorSelected: PixelCore.maskHasAt(fill.mask, 256, 356),
          redPixelSelected: PixelCore.maskHasAt(fill.mask, 300, 300),
          adjacentTileSelected: PixelCore.maskHasAt(fill.mask, 512, 356),
        };
      })()`);
      assert.equal(result.count, 8 * 256 * 256 + 256);
      assert.equal(result.maskCount, result.count);
      assert.deepEqual(result.bounds, { x: 0, y: 0, w: 768, h: 768 });
      assert.equal(result.corridorSelected, true);
      assert.equal(result.redPixelSelected, false);
      assert.equal(result.adjacentTileSelected, true);
    },
  },
  {
    name: 'sensitivity re-fill reads historical sparse tiles without materializing the layer canvas',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const width = 3072;
        const height = 3072;
        initCanvas(width, height, '204060FF');
        const layer = activeLayer();
        const surface = layer.canvas;
        const context = surface.getContext('2d');
        const exceptionRect = { x: 100, y: 100, w: 1, h: 1 };
        const exception = context.createImageData(1, 1);
        exception.data.set([240, 220, 10, 255]);
        withDocumentMutation([{ layer, rect: exceptionRect }], () => {
          markLayerDirty(layer, exceptionRect);
          context.putImageData(exception, exceptionRect.x, exceptionRect.y);
          pushHistory();
        });

        state.sensitivity = 0;
        state.primary = [200, 30, 50, 255];
        const initialFill = await performColorFill(layer, 0, 0, 0, null);
        const initialFillIndex = state.historyIndex;
        const initialFillLength = state.history.length;
        const beforeReapplyBaseColor = surface.baseColor?.slice() || null;
        const beforeReapplyTileCount = surface.tiles.size;

        const sourceContext = surface.getContext('2d');
        const originalGetImageData = sourceContext.getImageData.bind(sourceContext);
        const readRequests = [];
        sourceContext.getImageData = (x, y, w, h) => {
          readRequests.push({ x, y, w, h });
          return originalGetImageData(x, y, w, h);
        };

        state.sensitivity = 0;
        state.primary = [30, 100, 210, 255];
        const reapplied = await reapplyFill(0);
        const readsDuringReapply = readRequests.slice();
        sourceContext.getImageData = originalGetImageData;

        const sampleContext = surface.getContext('2d');
        const farPixel = Array.from(sampleContext.getImageData(width - 1, height - 1, 1, 1).data);
        const formerExceptionPixel = Array.from(sampleContext.getImageData(exceptionRect.x, exceptionRect.y, 1, 1).data);
        const result = {
          initialFill,
          reapplied,
          initialFillIndex,
          initialFillLength,
          historyIndex: state.historyIndex,
          historyLength: state.history.length,
          lastFillIndex: state.lastFill?.historyIndex ?? null,
          beforeReapplyBaseColor,
          beforeReapplyTileCount,
          readsDuringReapply,
          farPixel,
          formerExceptionPixel,
          baseColorAfter: surface.baseColor?.slice() || null,
          tileCountAfter: surface.tiles.size,
        };
        undo();
        result.afterUndoIndex = state.historyIndex;
        result.afterUndoBaseColor = surface.baseColor?.slice() || null;
        result.afterUndoExceptionPixel = Array.from(surface.getContext('2d').getImageData(exceptionRect.x, exceptionRect.y, 1, 1).data);
        redo();
        result.afterRedoIndex = state.historyIndex;
        result.afterRedoFarPixel = Array.from(surface.getContext('2d').getImageData(width - 1, height - 1, 1, 1).data);
        return result;
      })()`, { timeout: 90000 });

      assert.equal(result.initialFill, true);
      assert.equal(result.reapplied, true);
      assert.equal(result.historyIndex, result.initialFillIndex);
      assert.equal(result.historyLength, result.initialFillLength);
      assert.equal(result.lastFillIndex, result.initialFillIndex);
      assert.ok(result.beforeReapplyTileCount > 0);
      assert.ok(result.readsDuringReapply.length <= 2,
        `historical sparse re-fill materialized too many layer tiles: ${result.readsDuringReapply.length}`);
      assert.ok(result.readsDuringReapply.every(request => request.w <= 256 && request.h <= 256),
        'historical sparse re-fill must not read full-width canvas strips');
      assert.deepEqual(result.farPixel, [30, 100, 210, 255]);
      assert.deepEqual(result.formerExceptionPixel, [240, 220, 10, 255],
        'historical non-uniform tile data must remain the source of truth during re-fill');
      assert.equal(result.afterUndoIndex, result.initialFillIndex - 1);
      assert.deepEqual(result.afterUndoExceptionPixel, [240, 220, 10, 255]);
      assert.equal(result.afterRedoIndex, result.initialFillIndex);
      assert.deepEqual(result.afterRedoFarPixel, [30, 100, 210, 255]);
    },
  },
  {
    name: 'partial-alpha sensitivity re-fill composites over the historical tile instead of the previous fill',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(512, 256, '000000FF');
        const layer = activeLayer();
        const clip = { rect: true, x: 0, y: 0, w: 256, h: 256 };
        state.sensitivity = 0;
        state.primary = [255, 0, 0, 128];
        const initialFill = await performColorFill(layer, 10, 10, 0, clip);
        const initialPixel = Array.from(layer.canvas.getContext('2d').getImageData(10, 10, 1, 1).data);
        const initialHistoryIndex = state.historyIndex;
        state.primary = [0, 0, 255, 128];
        const reapplied = await reapplyFill(0);
        const reappliedPixel = Array.from(layer.canvas.getContext('2d').getImageData(10, 10, 1, 1).data);
        const outsidePixel = Array.from(layer.canvas.getContext('2d').getImageData(300, 10, 1, 1).data);
        const historyIndexAfterReapply = state.historyIndex;
        undo();
        const undoPixel = Array.from(layer.canvas.getContext('2d').getImageData(10, 10, 1, 1).data);
        redo();
        const redoPixel = Array.from(layer.canvas.getContext('2d').getImageData(10, 10, 1, 1).data);
        return { initialFill, initialPixel, reapplied, reappliedPixel, outsidePixel,
          initialHistoryIndex, historyIndexAfterReapply, undoPixel, redoPixel };
      })()`);
      assert.equal(result.initialFill, true);
      assert.deepEqual(result.initialPixel, [128, 0, 0, 255]);
      assert.equal(result.reapplied, true);
      assert.deepEqual(result.reappliedPixel, [0, 0, 128, 255],
        're-fill must composite the new semi-transparent color over the original black tile');
      assert.deepEqual(result.outsidePixel, [0, 0, 0, 255], 'pixels outside the fill clip must remain unchanged');
      assert.equal(result.historyIndexAfterReapply, result.initialHistoryIndex, 'sensitivity re-fill replaces the original fill history entry');
      assert.deepEqual(result.undoPixel, [0, 0, 0, 255]);
      assert.deepEqual(result.redoPixel, [0, 0, 128, 255]);
    },
  },
  {
    name: 'zero-alpha sensitivity re-fill restores the historical image and permits another re-fill',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(256, 256, '203040FF');
        const layer = activeLayer();
        state.sensitivity = 0;
        state.primary = [240, 20, 30, 255];
        const initialFill = await performColorFill(layer, 10, 10, 0, null);
        const initialHistoryIndex = state.historyIndex;
        state.primary = [20, 80, 240, 0];
        const transparentReapply = await reapplyFill(0);
        const restoredPixel = Array.from(layer.canvas.getContext('2d').getImageData(10, 10, 1, 1).data);
        const restoredBaseColor = layer.canvas.baseColor?.slice() || null;
        const historyIndexAfterTransparent = state.historyIndex;
        state.primary = [20, 80, 240, 255];
        const subsequentReapply = await reapplyFill(0);
        const subsequentPixel = Array.from(layer.canvas.getContext('2d').getImageData(10, 10, 1, 1).data);
        return { initialFill, transparentReapply, restoredPixel, restoredBaseColor,
          initialHistoryIndex, historyIndexAfterTransparent, subsequentReapply, subsequentPixel };
      })()`);
      assert.equal(result.initialFill, true);
      assert.equal(result.transparentReapply, true, 'transparent re-fill must restore the pre-fill state');
      assert.deepEqual(result.restoredPixel, [32, 48, 64, 255]);
      assert.deepEqual(result.restoredBaseColor, [32, 48, 64, 255]);
      assert.equal(result.historyIndexAfterTransparent, result.initialHistoryIndex);
      assert.equal(result.subsequentReapply, true, 'the retained source snapshot must allow a later non-transparent re-fill');
      assert.deepEqual(result.subsequentPixel, [20, 80, 240, 255]);
    },
  },
  {
    name: 'full-document sparse re-fill preserves the base color and only historical exception tiles',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const width = 3072;
        const height = 3072;
        initCanvas(width, height, '204060FF');
        const layer = activeLayer();
        const surface = layer.canvas;
        surface.setSolidTile(1, 1, [240, 220, 10, 255], false);
        surface.touch();
        pushHistory();
        state.sensitivity = 255;
        state.primary = [255, 0, 0, 255];
        const initialTileCount = surface.tiles.size;
        const initialFill = await performColorFill(layer, 0, 0, 0, null);
        const tileCountAfterInitialFill = surface.tiles.size;
        state.primary = [0, 0, 255, 128];
        const context = surface.getContext('2d');
        const originalGetImageData = context.getImageData.bind(context);
        let canvasReads = 0;
        context.getImageData = (...args) => { canvasReads++; return originalGetImageData(...args); };
        const reapplied = await reapplyFill(0);
        const readsDuringReapply = canvasReads;
        context.getImageData = originalGetImageData;
        const basePixel = Array.from(context.getImageData(10, 10, 1, 1).data);
        const exceptionPixel = Array.from(context.getImageData(300, 300, 1, 1).data);
        const tileCountAfterReapply = surface.tiles.size;
        const indexAfterReapply = state.historyIndex;
        undo();
        const undoBase = Array.from(context.getImageData(10, 10, 1, 1).data);
        const undoException = Array.from(context.getImageData(300, 300, 1, 1).data);
        redo();
        const redoBase = Array.from(context.getImageData(10, 10, 1, 1).data);
        const redoException = Array.from(context.getImageData(300, 300, 1, 1).data);
        return { initialTileCount, initialFill, tileCountAfterInitialFill, reapplied,
          readsDuringReapply, basePixel, exceptionPixel, tileCountAfterReapply,
          indexAfterReapply, undoBase, undoException, redoBase, redoException };
      })()`, { timeout: 90000 });
      assert.equal(result.initialTileCount, 1);
      assert.equal(result.initialFill, true);
      assert.equal(result.tileCountAfterInitialFill, 0, 'opaque full-document fill should collapse to the sparse base color');
      assert.equal(result.reapplied, true);
      assert.equal(result.readsDuringReapply, 0, 'uniform base plus solid historical exceptions should not read materialized canvas pixels');
      assert.deepEqual(result.basePixel, [16, 32, 176, 255]);
      assert.deepEqual(result.exceptionPixel, [120, 110, 133, 255]);
      assert.equal(result.tileCountAfterReapply, 1, 'only the historical exception tile should remain stored');
      assert.deepEqual(result.undoBase, [32, 64, 96, 255]);
      assert.deepEqual(result.undoException, [240, 220, 10, 255]);
      assert.deepEqual(result.redoBase, [16, 32, 176, 255]);
      assert.deepEqual(result.redoException, [120, 110, 133, 255]);
    },
  },
  {
    name: 'wand mask boolean operations process occupied tiles instead of the rectangle between distant selections',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const width = 16000;
        const height = 16000;
        initCanvas(width, height, '000000FF');
        const operation = { cancelled: false, throwIfCancelled() { if (this.cancelled) throw new DOMException('Cancelled', 'AbortError'); } };
        const makeMask = (rect) => {
          const mask = createPackedMask(width, height);
          let count = 0;
          for (let y = rect.y; y < rect.y + rect.h; y++) {
            maskSetSpan(mask, y, rect.x, rect.x + rect.w, true);
            count += rect.w;
          }
          mask.count = count;
          mask.bounds = { ...rect };
          return mask;
        };
        const leftRect = { x: 100, y: 200, w: 2, h: 2 };
        const rightRect = { x: 15800, y: 15700, w: 3, h: 2 };
        const left = makeMask(leftRect);
        const right = makeMask(rightRect);
        const started = performance.now();
        const added = await combineWandSelectionAsync({ type: 'mask', ...left }, right, 'add', operation);
        const addElapsed = performance.now() - started;
        const subtracted = await combineWandSelectionAsync({ type: 'mask', ...left }, right, 'subtract', operation);
        const disjointIntersection = await combineWandSelectionAsync({ type: 'mask', ...left }, right, 'intersect', operation);

        const overlapBase = makeMask({ x: 500, y: 600, w: 4, h: 4 });
        const overlapIncoming = makeMask({ x: 502, y: 602, w: 4, h: 4 });
        const overlapAdd = await combineWandSelectionAsync({ type: 'mask', ...overlapBase }, overlapIncoming, 'add', operation);
        const overlapSubtract = await combineWandSelectionAsync({ type: 'mask', ...overlapBase }, overlapIncoming, 'subtract', operation);
        const overlapIntersect = await combineWandSelectionAsync({ type: 'mask', ...overlapBase }, overlapIncoming, 'intersect', operation);

        const full = createPackedMask(width, height);
        full.full = true;
        full.count = width * height;
        full.bounds = { x: 0, y: 0, w: width, h: height };
        const fullMinusRight = await combineWandSelectionAsync({ type: 'mask', ...full }, right, 'subtract', operation);
        const fullIntersectRight = await combineWandSelectionAsync({ type: 'mask', ...full }, right, 'intersect', operation);
        const fullMaskSelection = { type: 'mask', ...full };
        const fullAddRight = await combineWandSelectionAsync(fullMaskSelection, right, 'add', operation);
        const mismatchedFullMask = { ...fullMaskSelection, w: width - 1 };
        const mismatchedHeightMask = { ...fullMaskSelection, h: height - 1 };
        const mismatchUsesFullDefault = wandMaskHasFullDefault(mismatchedFullMask, width, height);
        const mismatchHeightUsesFullDefault = wandMaskHasFullDefault(mismatchedHeightMask, width, height);

        const fullWithHole = createPackedMask(width, height);
        fullWithHole.full = true;
        fullWithHole.tiles.set('0:0', false);
        fullWithHole.count = width * height - 256 * 256;
        fullWithHole.bounds = { x: 256, y: 0, w: width - 256, h: height };
        const incomingIntoHole = makeMask({ x: 10, y: 10, w: 1, h: 1 });
        const fullWithHoleAdd = await combineWandSelectionAsync({ type: 'mask', ...fullWithHole }, incomingIntoHole, 'add', operation);

        const rectAdd = await combineWandSelectionAsync({ type: 'rect', ...leftRect }, right, 'add', operation);
        const fullRect = { type: 'rect', x: 0, y: 0, w: width, h: height };
        const fullRectAddStarted = performance.now();
        const fullRectAdd = await combineWandSelectionAsync(fullRect, right, 'add', operation);
        const fullRectAddElapsed = performance.now() - fullRectAddStarted;
        const fullRectSubtractStarted = performance.now();
        const fullRectSubtract = await combineWandSelectionAsync(fullRect, right, 'subtract', operation);
        const fullRectSubtractElapsed = performance.now() - fullRectSubtractStarted;
        const fullRectIntersect = await combineWandSelectionAsync(fullRect, right, 'intersect', operation);
        const hugeRect = { type: 'rect', x: 1000, y: 1000, w: 25000, h: 25000 };
        const outsideMask = makeMask({ x: 28000, y: 28000, w: 1, h: 1 });
        const noOpStarted = performance.now();
        const hugeRectSubtract = await combineWandSelectionAsync(hugeRect, outsideMask, 'subtract', operation);
        const noOpElapsed = performance.now() - noOpStarted;
        const containedMask = makeMask({ x: 2000, y: 2000, w: 2, h: 2 });
        const containedAddStarted = performance.now();
        const hugeRectAdd = await combineWandSelectionAsync(hugeRect, containedMask, 'add', operation);
        const containedAddElapsed = performance.now() - containedAddStarted;
        const selected = (mask, x, y) => !!mask && (mask.type === 'rect'
          ? x >= mask.x && y >= mask.y && x < mask.x + mask.w && y < mask.y + mask.h
          : maskHasAt(mask, x, y));
        return {
          addElapsed,
          add: { sparse: added?.sparse === true, full: added?.full === true, count: added?.count, tileCount: added?.tiles?.size,
            bounds: added?.bounds, left: selected(added, 100, 200), right: selected(added, 15802, 15701), gap: selected(added, 8000, 8000) },
          subtract: { count: subtracted?.count, tileCount: subtracted?.tiles?.size, left: selected(subtracted, 100, 200), right: selected(subtracted, 15800, 15700) },
          disjointIntersection: { empty: disjointIntersection?.count === 0, distinctFromNull: disjointIntersection !== null, selected: selected(disjointIntersection, 100, 200) },
          overlap: {
            addCount: overlapAdd?.count,
            subtractCount: overlapSubtract?.count,
            intersectCount: overlapIntersect?.count,
            addOverlap: selected(overlapAdd, 502, 602),
            subtractOverlap: selected(overlapSubtract, 502, 602),
            intersectOverlap: selected(overlapIntersect, 502, 602),
            intersectOutside: selected(overlapIntersect, 501, 601),
          },
          fullMinusRight: { sparse: fullMinusRight?.sparse === true, full: fullMinusRight?.full === true,
            count: fullMinusRight?.count, tileCount: fullMinusRight?.tiles?.size,
            excluded: selected(fullMinusRight, 15800, 15700), included: selected(fullMinusRight, 100, 100) },
          fullIntersectRight: { count: fullIntersectRight?.count, tileCount: fullIntersectRight?.tiles?.size,
            included: selected(fullIntersectRight, 15800, 15700), excluded: selected(fullIntersectRight, 100, 100) },
          fullAddRight: { full: fullAddRight?.full === true, count: fullAddRight?.count, tileCount: fullAddRight?.tiles?.size,
            sameReference: fullAddRight === fullMaskSelection, mismatchUsesFullDefault, mismatchHeightUsesFullDefault },
          fullWithHoleAdd: { full: fullWithHoleAdd?.full === true, count: fullWithHoleAdd?.count,
            tileCount: fullWithHoleAdd?.tiles?.size, sameReference: fullWithHoleAdd === fullWithHole,
            restoredPixel: selected(fullWithHoleAdd, 10, 10), remainingHole: selected(fullWithHoleAdd, 20, 20),
            defaultPixel: selected(fullWithHoleAdd, 1000, 1000) },
          rectAdd: { count: rectAdd?.count, left: selected(rectAdd, 100, 200), right: selected(rectAdd, 15800, 15700) },
          fullRectAddElapsed,
          fullRectAdd: { type: fullRectAdd?.type, sameReference: fullRectAdd === fullRect,
            included: selected(fullRectAdd, 100, 100) },
          fullRectSubtractElapsed,
          fullRectSubtract: { sparse: fullRectSubtract?.sparse === true, full: fullRectSubtract?.full === true,
            count: fullRectSubtract?.count, tileCount: fullRectSubtract?.tiles?.size,
            excluded: selected(fullRectSubtract, 15800, 15700), included: selected(fullRectSubtract, 100, 100) },
          fullRectIntersect: { count: fullRectIntersect?.count, tileCount: fullRectIntersect?.tiles?.size,
            included: selected(fullRectIntersect, 15800, 15700), excluded: selected(fullRectIntersect, 100, 100) },
          hugeRectSubtract: { elapsed: noOpElapsed, sameReference: hugeRectSubtract === hugeRect },
          hugeRectAdd: { elapsed: containedAddElapsed, sameReference: hugeRectAdd === hugeRect },
        };
      })()` , { timeout: 90000 });

      assert.ok(result.addElapsed < 5000, `distant sparse selection combine scanned the bounding rectangle (${result.addElapsed.toFixed(1)} ms)`);
      assert.deepEqual(result.add, {
        sparse: true, full: false, count: 10, tileCount: 2,
        bounds: { x: 100, y: 200, w: 15703, h: 15502 }, left: true, right: true, gap: false,
      });
      assert.deepEqual(result.subtract, { count: 4, tileCount: 1, left: true, right: false });
      assert.deepEqual(result.disjointIntersection, { empty: true, distinctFromNull: true, selected: false });
      assert.deepEqual(result.overlap, {
        addCount: 28, subtractCount: 12, intersectCount: 4,
        addOverlap: true, subtractOverlap: false, intersectOverlap: true, intersectOutside: false,
      });
      assert.deepEqual(result.fullMinusRight, {
        sparse: true, full: true, count: 256000000 - 6, tileCount: 1, excluded: false, included: true,
      });
      assert.deepEqual(result.fullIntersectRight, { count: 6, tileCount: 1, included: true, excluded: false });
      assert.deepEqual(result.fullAddRight, {
        full: true, count: 256000000, tileCount: 0, sameReference: true,
        mismatchUsesFullDefault: false, mismatchHeightUsesFullDefault: false,
      });
      assert.deepEqual(result.fullWithHoleAdd, {
        full: true, count: 256000000 - 256 * 256 + 1, tileCount: 1,
        sameReference: false, restoredPixel: true, remainingHole: false, defaultPixel: true,
      });
      assert.deepEqual(result.rectAdd, { count: 10, left: true, right: true });
      assert.ok(result.fullRectAddElapsed < 1500,
        `adding a wand mask to a full-canvas rectangle enumerated unrelated tiles (${result.fullRectAddElapsed}ms)`);
      assert.deepEqual(result.fullRectAdd, { type: 'rect', sameReference: true, included: true });
      assert.ok(result.fullRectSubtractElapsed < 1500,
        `subtracting a wand mask from a full-canvas rectangle enumerated unrelated tiles (${result.fullRectSubtractElapsed}ms)`);
      assert.deepEqual(result.fullRectSubtract, {
        sparse: true, full: true, count: 16000 * 16000 - 6, tileCount: 1,
        excluded: false, included: true,
      });
      assert.deepEqual(result.fullRectIntersect, {
        count: 6, tileCount: 1, included: true, excluded: false,
      });
    },
  },
  {
    name: 'wand tile-based mask combination matches a pixel reference for dense and full-default sparse masks',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const width = 37, height = 29, total = width * height;
        initCanvas(width, height, '000000FF');
        let seed = 0x5A17;
        const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000);
        const createMaskFromGrid = (grid, sparse, defaultSelected) => {
          const storageDefault = sparse ? defaultSelected : false;
          const mask = sparse
            ? { sparse: true, full: storageDefault, tiles: new Map(), packed: true, w: width, h: height, count: 0, bounds: null }
            : createPackedMask(width, height);
          let count = 0, minX = width, minY = height, maxX = -1, maxY = -1;
          for (let y = 0; y < height; y++) {
            let runStart = -1;
            for (let x = 0; x <= width; x++) {
              const selected = x < width ? grid[y * width + x] : !defaultSelected;
              if (x < width && selected) {
                count++;
                minX = Math.min(minX, x); minY = Math.min(minY, y);
                maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
              }
              const differs = x < width && selected !== storageDefault;
              if (differs && runStart < 0) runStart = x;
              else if (!differs && runStart >= 0) {
                maskSetSpan(mask, y, runStart, x, !storageDefault);
                runStart = -1;
              }
            }
          }
          mask.count = count;
          mask.bounds = maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
          return mask;
        };
        const operation = { throwIfCancelled() {} };
        const cases = [];
        for (let trial = 0; trial < 24; trial++) {
          const leftGrid = Array.from({ length: total }, () => random() < 0.28);
          const rightGrid = Array.from({ length: total }, () => random() < 0.24);
          const leftDefault = trial % 3 === 0;
          const rightDefault = trial % 4 === 0;
          const leftSparse = trial % 2 === 0;
          const rightSparse = trial % 3 !== 0;
          const left = createMaskFromGrid(leftGrid, leftSparse, leftDefault);
          const right = createMaskFromGrid(rightGrid, rightSparse, rightDefault);
          for (const mode of ['add', 'subtract', 'intersect']) {
            const actual = await combineWandSelectionAsync({ type: 'mask', ...left }, right, mode, operation);
            const expected = leftGrid.map((selected, index) => mode === 'add'
              ? selected || rightGrid[index]
              : mode === 'subtract'
                ? selected && !rightGrid[index]
                : selected && rightGrid[index]);
            const actualPixels = [];
            let minX = width, minY = height, maxX = -1, maxY = -1;
            for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
              const selected = !!actual && maskHasAt(actual, x, y);
              const index = y * width + x;
              if (selected !== expected[index]) throw new Error('Mask mismatch trial=' + trial + ' mode=' + mode + ' at ' + x + ',' + y + ' expected=' + expected[index] + ' actual=' + selected + ' left=' + maskHasAt(left, x, y) + ' right=' + maskHasAt(right, x, y) + ' leftGrid=' + leftGrid[index] + ' rightGrid=' + rightGrid[index]);
              if (selected) {
                actualPixels.push(index);
                minX = Math.min(minX, x); minY = Math.min(minY, y);
                maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
              }
            }
            const expectedBounds = maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
            if ((actual?.count ?? 0) !== actualPixels.length) throw new Error('Count mismatch trial=' + trial + ' mode=' + mode);
            if (JSON.stringify(actual?.bounds ?? null) !== JSON.stringify(expectedBounds)) throw new Error('Bounds mismatch trial=' + trial + ' mode=' + mode);
            cases.push({ trial, mode, count: actualPixels.length, outputSparse: actual?.sparse === true });
          }
        }
        return { caseCount: cases.length, sparseOutputs: cases.filter(item => item.outputSparse).length };
      })()`);
      assert.deepEqual(result, { caseCount: 72, sparseOutputs: 0 });
    },
  },
  {
    freshPage: true,
    name: 'wand Subtract and Intersect without a base are no-ops while Add still creates a selection',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(48, 36, 'D05040FF');
        state.selection = null;
        const futureSelection = { type: 'rect', x: 3, y: 4, w: 8, h: 7 };
        state.selection = futureSelection;
        pushHistory();
        undo();
        const branch = {
          history: state.history,
          index: state.historyIndex,
          length: state.history.length,
          future: state.history[state.historyIndex + 1],
          lastWand: state.lastWand,
        };
        const subtract = await doWandAsync(5, 5, true, { mode: 'subtract' });
        const subtractState = {
          selection: state.selection,
          historySame: state.history === branch.history,
          index: state.historyIndex,
          length: state.history.length,
          futureSame: state.history[state.historyIndex + 1] === branch.future,
          lastWandSame: state.lastWand === branch.lastWand,
          pending: pixelOperationPending,
        };
        const intersect = await doWandAsync(5, 5, true, { mode: 'intersect' });
        const intersectState = {
          selection: state.selection,
          historySame: state.history === branch.history,
          index: state.historyIndex,
          length: state.history.length,
          futureSame: state.history[state.historyIndex + 1] === branch.future,
          lastWandSame: state.lastWand === branch.lastWand,
          pending: pixelOperationPending,
        };
        const branchPreserved = [subtractState, intersectState].every(item =>
          item.selection === null && item.historySame && item.index === branch.index &&
          item.length === branch.length && item.futureSame && item.lastWandSame && !item.pending);
        const add = await doWandAsync(5, 5, true, { mode: 'add' });
        return {
          subtract,
          subtractState,
          intersect,
          intersectState,
          branchPreserved,
          redoAvailableBeforeAdd: branch.index < branch.length - 1,
          add,
          addCount: state.selection?.count ?? 0,
          expectedAddCount: 48 * 36,
          pendingAfterAdd: pixelOperationPending,
        };
      })()`);
      assert.equal(result.subtract, true);
      assert.equal(result.intersect, true);
      assert.equal(result.branchPreserved, true,
        'Empty-base Subtract and Intersect must not run a flood, alter selection metadata, or touch history.');
      assert.equal(result.redoAvailableBeforeAdd, true);
      assert.equal(result.add, true);
      assert.equal(result.addCount, result.expectedAddCount,
        'Add against an empty base is equivalent to creating the incoming wand selection.');
      assert.equal(result.pendingAfterAdd, false);
    },
  },
  {
    name: 'wand always samples only the active layer and exposes no alternate source or color model',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(8, 4, '00000000');
        const background = activeLayer();
        const backgroundContext = background.canvas.getContext('2d');
        backgroundContext.fillStyle = 'rgb(200, 20, 30)';
        backgroundContext.fillRect(0, 0, 4, 4);
        const active = { name: 'Active transparent', visible: true, canvas: createLayerSurface(8, 4) };
        const hidden = { name: 'Hidden blue', visible: false, canvas: createLayerSurface(8, 4) };
        hidden.canvas.getContext('2d').fillStyle = 'rgb(20, 40, 220)';
        hidden.canvas.getContext('2d').fillRect(4, 0, 4, 4);
        state.layers.push(active, hidden);
        state.activeLayerIndex = 1;
        pushHistory();
        updateLayerList();
        setTool('wand');
        state.sensitivity = 0;
        const selected = await doWandAsync(0, 0, true);
        return {
          selected,
          count: state.selection?.count ?? 0,
          activeSourceOnly: state.selection?.count === 32,
          hasMetricSetting: Object.hasOwn(state, 'sensitivityMetric'),
          hasSourceSetting: Object.hasOwn(state, 'wandSourceMode'),
          metricControl: !!document.querySelector('#sensitivityMetric'),
          sourceControl: !!document.querySelector('#wandSourceMode'),
          activeLayerIndex: state.activeLayerIndex,
          historyIndex: state.historyIndex,
        };
      })()`);
      assert.equal(result.selected, true);
      assert.equal(result.count, 32);
      assert.equal(result.activeSourceOnly, true);
      assert.equal(result.hasMetricSetting, false);
      assert.equal(result.hasSourceSetting, false);
      assert.equal(result.metricControl, false);
      assert.equal(result.sourceControl, false);
      assert.equal(result.activeLayerIndex, 1);
      assert.ok(result.historyIndex > 0);
    },
  },

  {
    // Keep this multi-million-pixel stress case independent of allocations from prior scenarios.
    freshPage: true,
    name: 'large fill and wand yield, cancel atomically and recover on the main thread',
    coverageExclude: 'Профилирование V8 существенно замедляет многократную обработку миллионов пикселей; сценарий остаётся обязательным в обычном браузерном наборе.',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const width = 2048;
        const height = 1200;
        initCanvas(width, height, '00000000');
        const layer = activeLayer();
        const pixels = new Uint8ClampedArray(width * height * 4);
        let expectedCount = 0;
        for (let y = 0; y < height; y++) {
          const bridgeRow = y % 11 === 0;
          for (let x = 0; x < width; x++) {
            if (!bridgeRow && x % 9 === 4) continue;
            const offset = (y * width + x) * 4;
            const variation = (x * 17 + y * 31) & 1;
            pixels[offset] = 100 + variation;
            pixels[offset + 1] = 120;
            pixels[offset + 2] = 140 - variation;
            pixels[offset + 3] = 255;
            expectedCount++;
          }
        }
        layer.canvas.getContext('2d').putImageData(new ImageData(pixels, width, height), 0, 0);
        state.sensitivity = 1;
        const NativeWorker = window.Worker;
        let workerConstructions = 0;
        window.Worker = class {
          constructor() {
            workerConstructions++;
            throw new DOMException('Worker construction is disabled.', 'SecurityError');
          }
        };
        let heartbeats = 0;
        const timer = setInterval(() => heartbeats++, 0);
        try {
          const wand = await doWandAsync(0, 0, true);
          const wandCount = state.selection?.count;
          const wandHistory = state.historyIndex;
          state.primary = [30, 90, 170, 255];
          const fill = await performColorFill(layer, 0, 0, 0, null);
          const context = layer.canvas.getContext('2d');
          const filledPixel = Array.from(context.getImageData(width - 1, height - 1, 1, 1).data);
          const gapPixel = Array.from(context.getImageData(4, 1, 1, 1).data);
          const selectionBeforeCancel = state.selection;
          const historyBeforeCancel = state.historyIndex;
          const pendingOperation = doWandAsync(0, 0, true);
          await new Promise(resolve => setTimeout(resolve, 0));
          const cancellationRequested = cancelActivePixelOperation();
          const cancelledResult = await pendingOperation;
          const cancellationPreservedState = state.selection === selectionBeforeCancel && state.historyIndex === historyBeforeCancel;
          const pendingAfterCancel = pixelOperationPending;
          const activeAfterCancel = !!activePixelOperation;
          const recovered = await doWandAsync(0, 0, false);
          return {
            expectedCount,
            wand,
            wandCount,
            wandHistory,
            fill,
            filledPixel,
            gapPixel,
            historyIndex: state.historyIndex,
            cancellationRequested,
            cancelledResult,
            cancellationPreservedState,
            pendingAfterCancel,
            activeAfterCancel,
            recovered,
            workerConstructions,
            heartbeats,
          };
        } finally {
          clearInterval(timer);
          window.Worker = NativeWorker;
        }
      })()`, { timeout: 240000 });
      assert.equal(result.wand, true);
      assert.equal(result.wandCount, result.expectedCount);
      assert.ok(result.wandHistory > 0);
      assert.equal(result.fill, true);
      assert.deepEqual(result.filledPixel, [30, 90, 170, 255]);
      assert.deepEqual(result.gapPixel, [0, 0, 0, 0]);
      assert.ok(result.historyIndex > result.wandHistory);
      assert.equal(result.cancellationRequested, true);
      assert.equal(result.cancelledResult, false);
      assert.equal(result.cancellationPreservedState, true);
      assert.equal(result.pendingAfterCancel, false);
      assert.equal(result.activeAfterCancel, false);
      assert.equal(result.recovered, true);
      assert.equal(result.workerConstructions, 0);
      assert.ok(result.heartbeats > 0);
    },
  },

  {
    name: 'no-op fill leaves history untouched but retains a sensitivity-reapplicable operation',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(4, 1, '00000000');
        const layer = activeLayer();
        const context = layer.canvas.getContext('2d');
        const initial = context.createImageData(4, 1);
        initial.data.set([255, 0, 0, 255], 0);
        initial.data.set([250, 0, 0, 255], 4);
        initial.data.set([0, 180, 0, 255], 8);
        initial.data.set([0, 0, 180, 255], 12);
        context.putImageData(initial, 0, 0);
        markLayerDirty(layer, { x: 0, y: 0, w: 4, h: 1 });
        pushHistory();
        state.sensitivity = 0;
        state.primary = [255, 0, 0, 255];
        const baseIndex = state.historyIndex;
        const baseLength = state.history.length;
        const initialResult = await performColorFill(layer, 0, 0, 0, null);
        const afterInitial = {
          historyIndex: state.historyIndex,
          historyLength: state.history.length,
          lastFill: !!state.lastFill,
          historyEntryCreated: state.lastFill?.historyEntryCreated ?? null,
          pixels: Array.from(context.getImageData(0, 0, 4, 1).data),
        };
        state.sensitivity = 5;
        const reapplied = await reapplyFill(0);
        const afterReapply = {
          historyIndex: state.historyIndex,
          historyLength: state.history.length,
          historyEntryCreated: state.lastFill?.historyEntryCreated ?? null,
          pixels: Array.from(context.getImageData(0, 0, 4, 1).data),
        };
        undo();
        const afterUndo = Array.from(activeLayer().canvas.getContext('2d').getImageData(0, 0, 4, 1).data);
        redo();
        const afterRedo = Array.from(activeLayer().canvas.getContext('2d').getImageData(0, 0, 4, 1).data);

        return {
          baseIndex, baseLength, initialResult, afterInitial, reapplied, afterReapply, afterUndo, afterRedo,
        };
      })()`);
      assert.equal(result.initialResult, false);
      assert.equal(result.afterInitial.historyIndex, result.baseIndex);
      assert.equal(result.afterInitial.historyLength, result.baseLength);
      assert.equal(result.afterInitial.lastFill, true);
      assert.equal(result.afterInitial.historyEntryCreated, false);
      assert.deepEqual(result.afterInitial.pixels.slice(0, 8), [255, 0, 0, 255, 250, 0, 0, 255]);
      assert.equal(result.reapplied, true);
      assert.equal(result.afterReapply.historyIndex, result.baseIndex + 1);
      assert.equal(result.afterReapply.historyLength, result.baseLength + 1);
      assert.equal(result.afterReapply.historyEntryCreated, true);
      assert.deepEqual(result.afterReapply.pixels.slice(0, 8), [255, 0, 0, 255, 255, 0, 0, 255]);
      assert.deepEqual(result.afterUndo, [255, 0, 0, 255, 250, 0, 0, 255, 0, 180, 0, 255, 0, 0, 180, 255]);
      assert.deepEqual(result.afterRedo, result.afterReapply.pixels);
    },
  },
  {
    name: 'wand sensitivity reapply never replaces a different click history entry',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(3, 1, '00000000');
        const layer = activeLayer();
        const context = layer.canvas.getContext('2d');
        const image = context.createImageData(3, 1);
        image.data.set([255, 0, 0, 255], 0);
        image.data.set([255, 0, 0, 255], 4);
        image.data.set([250, 0, 0, 255], 8);
        context.putImageData(image, 0, 0);
        markLayerDirty(layer, { x: 0, y: 0, w: 3, h: 1 });
        state.selection = null;
        state.sensitivity = 0;
        const first = await doWandAsync(0, 0, true);
        const firstIndex = state.historyIndex;
        const firstCount = state.selection?.count ?? 0;
        const second = await doWandAsync(2, 0, true, { mode: 'subtract' });
        const secondHistoryEntry = state.lastWand?.historyEntryCreated;
        const secondIndex = state.historyIndex;
        state.sensitivity = 5;
        const reapplied = await reapplyLastWandSelection();
        const reapplyIndex = state.historyIndex;
        const reapplyCount = state.selection?.count ?? null;
        const reapplyIsEmptyMask = state.selection?.type === 'mask' && state.selection?.count === 0;
        const reapplyAllowsPixel = isInSelection(0, 0);
        undo();
        const undoCount = state.selection?.count ?? null;
        const undoIndex = state.historyIndex;
        redo();
        const redoCount = state.selection?.count ?? null;
        return { first, firstIndex, firstCount, second, secondHistoryEntry, secondIndex,
          reapplied, reapplyIndex, reapplyCount, reapplyIsEmptyMask, reapplyAllowsPixel, undoCount, undoIndex, redoCount };
      })()`);
      assert.equal(result.first, true);
      assert.equal(result.firstCount, 2);
      assert.equal(result.second, true);
      assert.equal(result.secondHistoryEntry, false);
      assert.equal(result.secondIndex, result.firstIndex);
      assert.equal(result.reapplied, true);
      assert.equal(result.reapplyIndex, result.firstIndex + 1);
      assert.equal(result.reapplyCount, 0);
      assert.equal(result.reapplyIsEmptyMask, true);
      assert.equal(result.reapplyAllowsPixel, false);
      assert.equal(result.undoCount, 2);
      assert.equal(result.undoIndex, result.firstIndex);
      assert.equal(result.redoCount, 0);
    },
  },
  {
    name: 'wand selection equality avoids duplicate history and promotes a no-op selection when sensitivity expands it',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(3, 1, '00000000');
        const layer = activeLayer();
        const context = layer.canvas.getContext('2d');
        const image = context.createImageData(3, 1);
        image.data.set([255, 0, 0, 255], 0);
        image.data.set([255, 0, 0, 255], 4);
        image.data.set([250, 0, 0, 255], 8);
        context.putImageData(image, 0, 0);
        markLayerDirty(layer, { x: 0, y: 0, w: 3, h: 1 });
        state.selection = { type: 'rect', x: 0, y: 0, w: 2, h: 1 };
        pushHistory();
        state.sensitivity = 0;
        const baseIndex = state.historyIndex;
        const baseLength = state.history.length;
        const sameFirst = await doWandAsync(0, 0, true);
        const afterFirst = {
          historyIndex: state.historyIndex,
          historyLength: state.history.length,
          historyEntryCreated: state.lastWand?.historyEntryCreated ?? null,
          selectionCount: state.selection?.count ?? null,
          selection: state.selection ? { type: state.selection.type, x: state.selection.x, y: state.selection.y, w: state.selection.w, h: state.selection.h } : null,
        };
        const sameSecond = await doWandAsync(1, 0, true);
        const afterSecond = { historyIndex: state.historyIndex, historyLength: state.history.length };
        state.sensitivity = 5;
        const expanded = await reapplyLastWandSelection();
        const afterExpanded = {
          historyIndex: state.historyIndex,
          historyLength: state.history.length,
          historyEntryCreated: state.lastWand?.historyEntryCreated ?? null,
          selectionCount: state.selection?.count ?? null,
        };
        const repeatedAfterExpansion = await doWandAsync(0, 0, true);
        const afterRepeatedExpansion = { historyIndex: state.historyIndex, historyLength: state.history.length };
        undo();
        const afterUndoSelection = state.selection ? { type: state.selection.type, x: state.selection.x, y: state.selection.y, w: state.selection.w, h: state.selection.h, count: state.selection.count ?? null } : null;
        redo();
        const afterRedoCount = state.selection?.count ?? null;
        return {
          baseIndex, baseLength, sameFirst, afterFirst, sameSecond, afterSecond,
          expanded, afterExpanded, repeatedAfterExpansion, afterRepeatedExpansion, afterUndoSelection, afterRedoCount,
        };
      })()`);
      assert.equal(result.sameFirst, true);
      assert.equal(result.afterFirst.historyIndex, result.baseIndex);
      assert.equal(result.afterFirst.historyLength, result.baseLength);
      assert.equal(result.afterFirst.historyEntryCreated, false);
      assert.equal(result.afterFirst.selectionCount, null);
      assert.deepEqual(result.afterFirst.selection, { type: 'rect', x: 0, y: 0, w: 2, h: 1 });
      assert.equal(result.sameSecond, true);
      assert.deepEqual(result.afterSecond, { historyIndex: result.baseIndex, historyLength: result.baseLength });
      assert.equal(result.expanded, true);
      assert.equal(result.afterExpanded.historyIndex, result.baseIndex + 1);
      assert.equal(result.afterExpanded.historyLength, result.baseLength + 1);
      assert.equal(result.afterExpanded.historyEntryCreated, true);
      assert.equal(result.afterExpanded.selectionCount, 3);
      assert.equal(result.repeatedAfterExpansion, true);
      assert.deepEqual(result.afterRepeatedExpansion, { historyIndex: result.baseIndex + 1, historyLength: result.baseLength + 1 });
      assert.deepEqual(result.afterUndoSelection, { type: 'rect', x: 0, y: 0, w: 2, h: 1, count: null });
      assert.equal(result.afterRedoCount, 3);
    },
  },

  {
    name: 'near-full implicit sparse flood masks preserve excluded pixels when applied to a layer',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(512, 512, '00000000');
        const layer = activeLayer();
        const maskTile = new Uint8Array(256 * 256 / 8);
        maskTile.fill(255);
        maskTile[0] &= ~1;
        const mask = {
          sparse: true,
          full: true,
          tiles: new Map([['0:0', maskTile]]),
          packed: true,
          w: 512,
          h: 512,
          count: 512 * 512 - 1,
          bounds: { x: 0, y: 0, w: 512, h: 512 },
        };
        const allTiles = ['0:0', '1:0', '0:1', '1:1'];
        const fullTiles = ['1:0', '0:1', '1:1'];
        const operation = { throwIfCancelled() {} };
        const applied = await applyLayerFillMask(layer, mask, [22, 44, 66, 255],
          { x: 0, y: 0, w: 512, h: 512 }, operation, null, null, allTiles, fullTiles);
        runDocumentMutation(applied.transaction, () => pushHistory());
        applied.transaction.commit();
        const context = layer.canvas.getContext('2d');
        const afterApply = {
          excluded: Array.from(context.getImageData(0, 0, 1, 1).data),
          selected: Array.from(context.getImageData(1, 0, 1, 1).data),
          farSelected: Array.from(context.getImageData(511, 511, 1, 1).data),
        };
        undo();
        const afterUndo = {
          excluded: Array.from(context.getImageData(0, 0, 1, 1).data),
          selected: Array.from(context.getImageData(1, 0, 1, 1).data),
          farSelected: Array.from(context.getImageData(511, 511, 1, 1).data),
        };
        redo();
        const afterRedo = {
          excluded: Array.from(context.getImageData(0, 0, 1, 1).data),
          selected: Array.from(context.getImageData(1, 0, 1, 1).data),
          farSelected: Array.from(context.getImageData(511, 511, 1, 1).data),
        };
        return {
          changed: applied.changed,
          afterApply,
          afterUndo,
          afterRedo,
          maskIsActuallyFull: PixelCore.isFullMask(mask, 512, 512),
        };
      })()`);
      assert.equal(result.changed, true);
      assert.deepEqual(result.afterApply, {
        excluded: [0, 0, 0, 0],
        selected: [22, 44, 66, 255],
        farSelected: [22, 44, 66, 255],
      }, 'the one excluded pixel must remain excluded while the selected area is filled');
      assert.deepEqual(result.afterUndo, {
        excluded: [0, 0, 0, 0],
        selected: [0, 0, 0, 0],
        farSelected: [0, 0, 0, 0],
      }, 'undo must restore the entire pre-fill layer');
      assert.deepEqual(result.afterRedo, result.afterApply,
        'redo must restore the compact-mask fill without filling excluded pixels');
      assert.equal(result.maskIsActuallyFull, false,
        'a sparse full-default mask with overrides is not a full-document selection');
    },
  },

  {
    name: 'fill eyedropper changes the selected color without mutating the existing fill or its history entry',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const results = [];
        for (const item of [
          { button: 0, fillColor: [10, 220, 30, 255], modifier: 'ctrlKey', sampleTarget: 'primary' },
          { button: 2, fillColor: [210, 20, 40, 255], modifier: 'ctrlKey', sampleTarget: 'secondary' },
        ]) {
          initCanvas(4, 2, '00000000');
          state.view = { x: 180, y: 130, scale: 1 };
          state.sensitivity = 0;
          const layer = activeLayer();
          const context = layer.canvas.getContext('2d');
          context.fillStyle = '#e02030';
          context.fillRect(0, 0, 2, 2);
          context.fillStyle = '#2040e0';
          context.fillRect(2, 0, 2, 2);
          pushHistory();
          state.primary = [1, 2, 3, 255];
          state.secondary = [4, 5, 6, 255];
          if (item.button === 0) state.primary = item.fillColor.slice();
          else state.secondary = item.fillColor.slice();
          updateSwatches();
          setTool('colors');
          const filled = await performColorFill(layer, 0, 0, item.button, null);
          const historyIndex = state.historyIndex;
          const historyLength = state.history.length;
          const fillMetadata = state.lastFill;
          const beforePick = Array.from(context.getImageData(0, 0, 2, 2).data);
          const bounds = getDocumentClientRect().documentBounds;
          const modifiers = { [item.modifier]: true };
          __sendPointer(viewCanvas, 'pointerdown', bounds.left + 3.5, bounds.top + 0.5, 7800 + item.button, item.button, modifiers);
          const selected = (item.sampleTarget === 'primary' ? state.primary : state.secondary).slice();
          __sendPointer(document, 'pointerup', bounds.left + 3.5, bounds.top + 0.5, 7800 + item.button, item.button, modifiers);
          const afterPick = Array.from(context.getImageData(0, 0, 2, 2).data);
          const stateAfterPick = {
            historyIndex: state.historyIndex,
            historyLength: state.history.length,
            lastFillSame: state.lastFill === fillMetadata,
            pixelOperationPending,
            queuePending: pendingColorFillReapplyButton,
          };
          if (item.button === 0) setPrimary([250, 190, 20, 255]);
          else setSecondary([250, 190, 20, 255]);
          const started = performance.now();
          while (colorFillReapplyQueueActive || pixelOperationPending || pendingColorFillReapplyButton !== null) {
            if (performance.now() - started > 5000) throw new Error('Intentional palette color change did not finish reapplying the fill.');
            await new Promise(resolve => setTimeout(resolve, 1));
          }
          results.push({
            filled,
            beforePick,
            afterPick,
            selected,
            stateAfterPick,
            afterIntentionalPaletteChange: Array.from(context.getImageData(0, 0, 2, 2).data),
            historyIndexAfterIntentionalChange: state.historyIndex,
            historyIndex,
            historyLength,
          });
        }
        return results;
      })()`);
      assert.equal(result.length, 2);
      for (const item of result) {
        assert.equal(item.filled, true);
        assert.deepEqual(item.selected, [32, 64, 224, 255]);
        assert.deepEqual(item.afterPick, item.beforePick,
          'sampling a color must not repaint pixels from the previous fill');
        assert.equal(item.stateAfterPick.historyIndex, item.historyIndex,
          'sampling a color must not replace or append a history entry');
        assert.equal(item.stateAfterPick.historyLength, item.historyLength);
        assert.equal(item.stateAfterPick.lastFillSame, true,
          'sampling must preserve the prior fill metadata for an intentional future color change');
        assert.equal(item.stateAfterPick.pixelOperationPending, false);
        assert.equal(item.stateAfterPick.queuePending, null);
        assert.equal(item.historyIndexAfterIntentionalChange, item.historyIndex,
          'intentional color changes should continue to replace the existing fill history entry');
        assert.notDeepEqual(item.afterIntentionalPaletteChange, item.beforePick,
          'a deliberate palette color change must still reapply the previous fill');
      }
    },
  },
  {
    name: 'fill eyedropper matches the exact Canvas composite for translucent layers and floating content',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const makePixelCanvas = (pixel) => {
          const canvas = document.createElement('canvas');
          canvas.width = 1;
          canvas.height = 1;
          const context = canvas.getContext('2d', { willReadFrequently: true });
          const image = context.createImageData(1, 1);
          image.data.set(pixel);
          context.putImageData(image, 0, 0);
          return canvas;
        };
        const sample = (pixels, hiddenPixels = [], floatingPixel = null) => {
          initCanvas(2, 1, '00000000');
          state.layers = pixels.map((pixel, index) => ({
            name: 'Visible ' + index,
            visible: true,
            canvas: makePixelCanvas(pixel),
          }));
          for (let index = 0; index < hiddenPixels.length; index++) {
            state.layers.push({
              name: 'Hidden ' + index,
              visible: false,
              canvas: makePixelCanvas(hiddenPixels[index]),
            });
          }
          state.activeLayerIndex = 0;
          state.floating = floatingPixel ? {
            x: 0,
            y: 0,
            w: 1,
            h: 1,
            angle: 0,
            canvas: makePixelCanvas(floatingPixel),
          } : null;
          const reference = document.createElement('canvas');
          reference.width = 2;
          reference.height = 1;
          const referenceContext = reference.getContext('2d', { willReadFrequently: true });
          for (const layer of state.layers) {
            if (layer.visible) drawLayerSurface(referenceContext, layer.canvas, 0, 0);
          }
          if (state.floating) drawLayerSurface(referenceContext, state.floating.canvas, 0, 0);
          const expected = Array.from(referenceContext.getImageData(0, 0, 1, 1).data);
          const expectedOutsideFloating = Array.from(referenceContext.getImageData(1, 0, 1, 1).data);
          pickColor(0, 0, 0);
          const actual = state.primary.slice();
          state.floating = null;
          pickColor(1, 0, 0);
          const actualOutsideFloating = state.primary.slice();
          return { expected, actual, expectedOutsideFloating, actualOutsideFloating };
        };
        const cases = [
          sample(
            [[167, 25, 180, 11], [34, 208, 92, 1], [239, 7, 211, 63]],
            [[20, 240, 40, 255]],
          ),
          sample(
            [[201, 43, 77, 127], [17, 83, 149, 1], [3, 6, 9, 244]],
            [[255, 255, 0, 255]],
            [12, 230, 41, 23],
          ),
          sample(
            [[255, 0, 127, 0], [42, 89, 170, 131]],
            [[240, 120, 60, 255]],
            [255, 255, 255, 0],
          ),
          sample(
            [[0, 0, 0, 0], [0, 0, 0, 0]],
            [[255, 0, 0, 255]],
          ),
        ];
        return cases;
      })()`);
      for (const item of result) {
        assert.deepEqual(item.actual, item.expected,
          'the eyedropper must return the exact RGBA value produced by native Canvas source-over composition');
        assert.deepEqual(item.actualOutsideFloating, item.expectedOutsideFloating,
          'floating content must affect only pixels covered by its transformed bounds');
      }
    },
  },
  {
    name: 'rapid RGB channel edits during fill recalculation retain the latest value and coalesce follow-up fills',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(24, 16, '#e02030');
        setTool('colors');
        state.sensitivity = 0;
        state.primary = [10, 20, 30, 255];
        updateSwatches();
        const layer = activeLayer();
        const filled = await performColorFill(layer, 0, 0, 0, null);
        const historyIndex = state.historyIndex;
        const historyLength = state.history.length;
        const originalCompute = computeLayerFloodMask;
        const appliedColors = [];
        computeLayerFloodMask = async (...args) => {
          appliedColors.push(state.primary.slice());
          await new Promise(resolve => setTimeout(resolve, 70));
          return originalCompute(...args);
        };
        try {
          const red = document.querySelector('#prInput');
          red.focus();
          red.value = '2';
          red.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise(resolve => setTimeout(resolve, 8));
          const operationActiveDuringTyping = activePixelOperation?.kind === 'fill-reapply-color';
          red.value = '25';
          red.dispatchEvent(new Event('input', { bubbles: true }));
          red.value = '255';
          red.dispatchEvent(new Event('input', { bubbles: true }));
          const acceptedDuringOperation = state.primary[0] === 255;
          const started = performance.now();
          while (colorFillReapplyQueueActive || pixelOperationPending || pendingColorFillReapplyButton !== null) {
            if (performance.now() - started > 5000) throw new Error('Coalesced RGB fill recalculations did not finish.');
            await new Promise(resolve => setTimeout(resolve, 1));
          }
          red.blur();
          return {
            filled,
            operationActiveDuringTyping,
            acceptedDuringOperation,
            primary: state.primary.slice(),
            redValue: red.value,
            hexValue: document.querySelector('#phexInput').value,
            appliedColors,
            historyIndex,
            historyIndexAfter: state.historyIndex,
            historyLength,
            historyLengthAfter: state.history.length,
            pixel: Array.from(layer.canvas.getContext('2d').getImageData(0, 0, 1, 1).data),
            lastFillIndex: state.lastFill?.historyIndex ?? null,
            pending: pixelOperationPending,
            queuePending: pendingColorFillReapplyButton,
            queueActive: colorFillReapplyQueueActive,
          };
        } finally {
          computeLayerFloodMask = originalCompute;
        }
      })()`);
      assert.equal(result.filled, true);
      assert.equal(result.operationActiveDuringTyping, true);
      assert.equal(result.acceptedDuringOperation, true);
      assert.deepEqual(result.primary, [255, 20, 30, 255]);
      assert.equal(result.redValue, '255');
      assert.equal(result.hexValue, 'FF141E');
      assert.deepEqual(result.appliedColors, [[2, 20, 30, 255], [255, 20, 30, 255]],
        'intermediate edits during one active fill should collapse to the latest requested color');
      assert.equal(result.historyIndexAfter, result.historyIndex);
      assert.equal(result.historyLengthAfter, result.historyLength);
      assert.deepEqual(result.pixel, [255, 20, 30, 255]);
      assert.equal(result.lastFillIndex, result.historyIndex);
      assert.equal(result.pending, false);
      assert.equal(result.queuePending, null);
      assert.equal(result.queueActive, false);
    },
  },
  {
    name: 'rapid HEX edits during fill recalculation retain the latest value and synchronize RGB controls',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(24, 16, '#e02030');
        setTool('colors');
        state.sensitivity = 0;
        state.primary = [10, 20, 30, 255];
        updateSwatches();
        const layer = activeLayer();
        const filled = await performColorFill(layer, 0, 0, 0, null);
        const historyIndex = state.historyIndex;
        const historyLength = state.history.length;
        const originalCompute = computeLayerFloodMask;
        const appliedColors = [];
        computeLayerFloodMask = async (...args) => {
          appliedColors.push(state.primary.slice());
          await new Promise(resolve => setTimeout(resolve, 70));
          return originalCompute(...args);
        };
        try {
          const hex = document.querySelector('#phexInput');
          hex.focus();
          hex.value = '02141E';
          hex.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise(resolve => setTimeout(resolve, 8));
          const operationActiveDuringTyping = activePixelOperation?.kind === 'fill-reapply-color';
          hex.value = '19141E';
          hex.dispatchEvent(new Event('input', { bubbles: true }));
          hex.value = 'FF141E';
          hex.dispatchEvent(new Event('input', { bubbles: true }));
          const acceptedDuringOperation = state.primary[0] === 255;
          const started = performance.now();
          while (colorFillReapplyQueueActive || pixelOperationPending || pendingColorFillReapplyButton !== null) {
            if (performance.now() - started > 5000) throw new Error('Coalesced HEX fill recalculations did not finish.');
            await new Promise(resolve => setTimeout(resolve, 1));
          }
          hex.blur();
          return {
            filled,
            operationActiveDuringTyping,
            acceptedDuringOperation,
            primary: state.primary.slice(),
            hexValue: hex.value,
            rgbValues: ['prInput', 'pgInput', 'pbInput', 'paInput'].map(id => document.getElementById(id).value),
            appliedColors,
            historyIndex,
            historyIndexAfter: state.historyIndex,
            historyLength,
            historyLengthAfter: state.history.length,
            pixel: Array.from(layer.canvas.getContext('2d').getImageData(0, 0, 1, 1).data),
            lastFillIndex: state.lastFill?.historyIndex ?? null,
            pending: pixelOperationPending,
            queuePending: pendingColorFillReapplyButton,
            queueActive: colorFillReapplyQueueActive,
          };
        } finally {
          computeLayerFloodMask = originalCompute;
        }
      })()`);
      assert.equal(result.filled, true);
      assert.equal(result.operationActiveDuringTyping, true);
      assert.equal(result.acceptedDuringOperation, true);
      assert.deepEqual(result.primary, [255, 20, 30, 255]);
      assert.equal(result.hexValue, 'FF141E');
      assert.deepEqual(result.rgbValues, ['255', '20', '30', '255']);
      assert.deepEqual(result.appliedColors, [[2, 20, 30, 255], [255, 20, 30, 255]],
        'intermediate HEX edits during one active fill should collapse to the latest requested color');
      assert.equal(result.historyIndexAfter, result.historyIndex);
      assert.equal(result.historyLengthAfter, result.historyLength);
      assert.deepEqual(result.pixel, [255, 20, 30, 255]);
      assert.equal(result.lastFillIndex, result.historyIndex);
      assert.equal(result.pending, false);
      assert.equal(result.queuePending, null);
      assert.equal(result.queueActive, false);
    },
  },

  {
    name: 'cancelling a color-triggered fill recalculation discards coalesced follow-up requests',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(24, 16, '#e02030');
        setTool('colors');
        state.sensitivity = 0;
        state.primary = [10, 20, 30, 255];
        updateSwatches();
        const layer = activeLayer();
        const filled = await performColorFill(layer, 0, 0, 0, null);
        const historyIndex = state.historyIndex;
        const beforeCancel = Array.from(layer.canvas.getContext('2d').getImageData(0, 0, 1, 1).data);
        const originalCompute = computeLayerFloodMask;
        const appliedColors = [];
        computeLayerFloodMask = async (...args) => {
          appliedColors.push(state.primary.slice());
          await new Promise(resolve => setTimeout(resolve, 100));
          return originalCompute(...args);
        };
        try {
          setPrimary([2, 20, 30, 255]);
          await new Promise(resolve => setTimeout(resolve, 8));
          const operationWasActive = activePixelOperation?.kind === 'fill-reapply-color';
          setPrimary([255, 20, 30, 255]);
          const cancellationRequested = cancelActivePixelOperation();
          const started = performance.now();
          while (colorFillReapplyQueueActive || pixelOperationPending || pendingColorFillReapplyButton !== null) {
            if (performance.now() - started > 5000) throw new Error('Cancelled fill recalculation did not settle.');
            await new Promise(resolve => setTimeout(resolve, 1));
          }
          return {
            filled,
            operationWasActive,
            cancellationRequested,
            appliedColors,
            primary: state.primary.slice(),
            pixel: Array.from(layer.canvas.getContext('2d').getImageData(0, 0, 1, 1).data),
            beforeCancel,
            historyIndex,
            historyIndexAfter: state.historyIndex,
            queuePending: pendingColorFillReapplyButton,
            queueActive: colorFillReapplyQueueActive,
            operationPending: pixelOperationPending,
          };
        } finally {
          computeLayerFloodMask = originalCompute;
        }
      })()`);
      assert.equal(result.filled, true);
      assert.equal(result.operationWasActive, true);
      assert.equal(result.cancellationRequested, true);
      assert.deepEqual(result.appliedColors, [[2, 20, 30, 255]]);
      assert.deepEqual(result.primary, [255, 20, 30, 255]);
      assert.deepEqual(result.pixel, result.beforeCancel);
      assert.equal(result.historyIndexAfter, result.historyIndex);
      assert.equal(result.queuePending, null);
      assert.equal(result.queueActive, false);
      assert.equal(result.operationPending, false);
    },
  },
  {
    freshPage: true,
    name: 'wand mask combination yields according to elapsed slice time rather than a fixed tile count',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const width = 8200;
        const height = 8200;
        const originalWidth = state.canvasW;
        const originalHeight = state.canvasH;
        state.canvasW = width;
        state.canvasH = height;
        const incoming = createPackedMask(width, height);
        let incomingCount = 0;
        for (let tx = 0; tx < 12; tx++) {
          incoming.tiles.set(tx + ':0', true);
          incomingCount += 256 * 256;
        }
        incoming.count = incomingCount;
        incoming.bounds = { x: 0, y: 0, w: 12 * 256, h: 256 };
        const base = { type: 'rect', x: 0, y: 0, w: width, h: height };
        const operation = { throwIfCancelled() {} };
        const originalNow = Object.getOwnPropertyDescriptor(performance, 'now');
        const originalYield = yieldPixelTask;
        let virtualTime = 0;
        let yields = 0;
        Object.defineProperty(performance, 'now', {
          configurable: true,
          value: () => { virtualTime += 5; return virtualTime; },
        });
        yieldPixelTask = async () => { yields++; await originalYield(); };
        try {
          const combined = await combineWandSelectionAsync(base, incoming, 'subtract', operation);
          return {
            yields,
            virtualTime,
            sparse: combined?.sparse === true,
            full: combined?.full === true,
            count: combined?.count,
            tileCount: combined?.tiles?.size,
            expectedCount: width * height - incomingCount,
          };
        } finally {
          yieldPixelTask = originalYield;
          if (originalNow) Object.defineProperty(performance, 'now', originalNow);
          else delete performance.now;
          state.canvasW = originalWidth;
          state.canvasH = originalHeight;
        }
      })()`);
      assert.equal(result.sparse, true);
      assert.equal(result.full, true);
      assert.equal(result.count, result.expectedCount);
      assert.equal(result.tileCount, 12);
      assert.equal(result.yields, 6, 'A simulated 5 ms per tile must trigger a yield after approximately two tiles, not after a fixed batch of eight.');
    },
  },
  {
    freshPage: true,
    name: 'selection masks preserve packed byte boundaries and sparse tile-edge overrides',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(520, 270, '00000000');
        const dense = createPackedMask(19, 3);
        const added = maskUpdateRect(dense, 3, 0, 13, 3, 'add');
        const removed = maskUpdateRect(dense, 6, 1, 9, 2, 'subtract');
        dense.count = countMask(dense);
        const denseSpans = [];
        forEachMaskRowSpan(dense, 0, 0, 19, 3, true, (row, left, right) => {
          denseSpans.push([row, left, right]);
        });

        const sparse = createEmptySelectionMask(520, 270);
        maskSetSpan(sparse, 255, 250, 520, true);
        maskSetSpan(sparse, 256, 250, 520, true);
        maskSetSpan(sparse, 256, 250, 260, false);
        sparse.count = countMask(sparse);
        const sparseSpans = [];
        forEachMaskRowSpan(sparse, 250, 255, 270, 2, true, (row, left, right) => {
          sparseSpans.push([row, left, right]);
        });
        const clone = cloneMask(sparse);
        maskSetSpan(clone, 255, 250, 251, false);
        clone.count = countMask(clone);

        const huge = createPackedMask(100000000, 100000000);
        const hugeAdded = maskUpdateRect(huge, 0, 0, huge.w, huge.h, 'add');
        maskSetSpan(huge, 0, 0, 1, false);
        return {
          added, removed, denseCount: countMask(dense), denseSpans,
          sparseCount: countMask(sparse), sparseSpans,
          edgePixels: [maskHasAt(sparse, 255, 255), maskHasAt(sparse, 256, 255),
            maskHasAt(sparse, 250, 256), maskHasAt(sparse, 260, 256), maskHasAt(sparse, 519, 256)],
          cloneCount: countMask(clone), originalCountAfterCloneEdit: countMask(sparse),
          denseCloneEqual: selectionHasPixels(dense) && countMask(cloneMask(dense)) === countMask(dense),
          hugeSparse: huge.sparse === true,
          hugeAdded: String(hugeAdded),
          hugeCount: String(countMask(huge)),
        };
      })()`);
      assert.equal(result.added, 30);
      assert.equal(result.removed, -3);
      assert.equal(result.denseCount, 27);
      assert.deepEqual(result.denseSpans, [[0, 3, 13], [1, 3, 6], [1, 9, 13], [2, 3, 13]]);
      assert.equal(result.sparseCount, 530);
      assert.deepEqual(result.sparseSpans, [[0, 0, 6], [0, 6, 262], [0, 262, 270], [1, 10, 262], [1, 262, 270]]);
      assert.deepEqual(result.edgePixels, [true, true, false, true, true]);
      assert.equal(result.cloneCount, 529);
      assert.equal(result.originalCountAfterCloneEdit, 530);
      assert.equal(result.denseCloneEqual, true);
      assert.equal(result.hugeSparse, true);
      assert.equal(result.hugeAdded, '10000000000000000');
      assert.equal(result.hugeCount, '9999999999999999');
    },
  },
  {
    freshPage: true,
    name: 'pixel-operation helpers preserve selection equality, wand algebra and image-region semantics',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(32, 24, '00000000');
        const mask = createPackedMask(32, 24);
        maskUpdateRect(mask, 2, 3, 5, 5, 'add');
        mask.count = countMask(mask);
        mask.bounds = { x: 2, y: 3, w: 3, h: 2 };
        const clone = cloneMask(mask);
        const rectEqualsMask = selectionEquals({ type: 'rect', x: 2, y: 3, w: 3, h: 2 }, mask);
        const cloneEqual = selectionEquals(mask, clone);
        clone.data[0] ^= 1;
        const changedCloneEqual = selectionEquals(mask, clone);

        const left = new Uint8Array([0b10101010, 0b00000001]);
        const right = new Uint8Array([0b11001100, 0b00000010]);
        const added = Array.from(combineWandTileBits(left, right, 'add', 10));
        const subtracted = Array.from(combineWandTileBits(left, right, 'subtract', 10));
        const intersected = Array.from(combineWandTileBits(left, right, 'intersect', 10));
        const wandFullRect = wandSelectionIsCompletelyFull({ type: 'rect', x: 0, y: 0, w: 32, h: 24 }, 32, 24);
        const sparseFull = { sparse: true, full: true, w: 32, h: 24, tiles: new Map() };
        const sparseFullCanonical = wandSelectionIsCompletelyFull(sparseFull, 32, 24);
        sparseFull.tiles.set('0:0', false);
        const sparseFullWithException = wandSelectionIsCompletelyFull(sparseFull, 32, 24);
        const output = createPackedMask(4, 3);
        const tileWrite = writeWandTileResult(output, 0, 0, 4, 3,
          new Uint8Array([0b01001101, 0b00000110]), false);

        const image = new ImageData(new Uint8ClampedArray([
          10, 20, 30, 255, 10, 20, 30, 255,
          10, 20, 30, 255, 10, 20, 30, 255,
        ]), 2, 2);
        const same = new ImageData(new Uint8ClampedArray(image.data), 2, 2);
        const changedOutside = new ImageData(new Uint8ClampedArray(image.data), 2, 2);
        changedOutside.data[0] = 99;
        const changedInside = new ImageData(new Uint8ClampedArray(image.data), 2, 2);
        changedInside.data[4] = 99;
        return {
          rectEqualsMask, cloneEqual, changedCloneEqual,
          added, subtracted, intersected,
          wandFullRect, sparseFullCanonical, sparseFullWithException,
          tileWriteCount: tileWrite.count, tileWriteBounds: tileWrite.bounds,
          writtenPixelCount: countMask(output),
          uniformColor: imageDataUniformColor(image),
          bytesEqual: imageDataBytesEqual(image, same),
          regionOutsideEqual: imageDataRegionEquals(image, changedOutside, { x: 1, y: 0, w: 1, h: 2 }, { x: 0, y: 0 }),
          regionInsideEqual: imageDataRegionEquals(image, changedInside, { x: 1, y: 0, w: 1, h: 2 }, { x: 0, y: 0 }),
          allPixelsMatch: imageDataMatchesColor(image, [10, 20, 30, 255]),
          alreadySourceOver: imageDataAlreadyMatchesSourceOverFill(image, [10, 20, 30, 128]),
          implicitForward: findWandImplicitAxis([0, 2], new Map([[0, 3], [2, 2]]), 4, 3, false),
          implicitReverse: findWandImplicitAxis([0, 2], new Map([[0, 3], [2, 2]]), 4, 3, true),
          union: unionRects({ x: 4, y: 5, w: 2, h: 2 }, { x: 1, y: 3, w: 5, h: 6 }),
        };
      })()`);
      assert.equal(result.rectEqualsMask, true);
      assert.equal(result.cloneEqual, true);
      assert.equal(result.changedCloneEqual, false);
      assert.deepEqual(result.added, [0b11101110, 0b00000011]);
      assert.deepEqual(result.subtracted, [0b00100010, 0b00000001]);
      assert.deepEqual(result.intersected, [0b10001000, 0]);
      assert.equal(result.wandFullRect, true);
      assert.equal(result.sparseFullCanonical, true);
      assert.equal(result.sparseFullWithException, false);
      assert.equal(result.tileWriteCount, 6);
      assert.deepEqual(result.tileWriteBounds, { x: 0, y: 0, w: 4, h: 3 });
      assert.equal(result.writtenPixelCount, 6);
      assert.deepEqual(result.uniformColor, [10, 20, 30, 255]);
      assert.equal(result.bytesEqual, true);
      assert.equal(result.regionOutsideEqual, true);
      assert.equal(result.regionInsideEqual, false);
      assert.equal(result.allPixelsMatch, true);
      assert.equal(result.alreadySourceOver, true);
      assert.equal(result.implicitForward, 1);
      assert.equal(result.implicitReverse, 3);
      assert.deepEqual(result.union, { x: 1, y: 3, w: 5, h: 6 });
    },
  },


  {
    freshPage: true,
    name: 'sparse selection rectangle intersection preserves full defaults, tile-grid pruning and partial byte spans',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const full = createEmptySelectionMask(520, 270);
        full.full = true;
        full.tiles.set('1:0', false);
        const fullResult = intersectSparseMaskRect(full, 250, 250, 520, 270);

        const empty = createEmptySelectionMask(520, 270);
        const emptyResult = intersectSparseMaskRect(empty, 10, 10, 40, 40);
        const dense = createPackedMask(520, 270);
        const denseResult = intersectSparseMaskRect(dense, 10, 10, 40, 40);
        const invalidResult = intersectSparseMaskRect(full, 400, 200, 300, 240);

        const completeGrid = createEmptySelectionMask(8192, 8193);
        for (let ty = 0; ty < 33; ty++) {
          for (let tx = 0; tx < 32; tx++) completeGrid.tiles.set(tx + ':' + ty, true);
        }
        const gridResult = intersectSparseMaskRect(completeGrid, 0, 0, 7680, 8193);

        const indexed = createEmptySelectionMask(300, 300);
        indexed.tiles.set('0:0', true);
        const partial = new Uint8Array(Math.ceil(44 * 44 / 8));
        for (const index of [0, 1, 45]) partial[index >>> 3] |= 1 << (index & 7);
        indexed.tiles.set('1:1', partial);
        const indexedResult = intersectSparseMaskRect(indexed, 0, 0, 300, 300);

        const rectangleScan = createEmptySelectionMask(300, 300);
        for (const key of ['0:0', '1:0', '0:1', '1:1']) rectangleScan.tiles.set(key, true);
        const rectangleResult = intersectSparseMaskRect(rectangleScan, 10, 10, 100, 100);

        const huge = createEmptySelectionMask(100000000, 100000000);
        huge.full = true;
        const hugeResult = intersectSparseMaskRect(huge, 0, 0, 10, 10);

        return {
          fullCount: String(fullResult.count),
          fullBounds: fullResult.bounds,
          fullPixels: [
            maskHasAt(fullResult, 255, 250),
            maskHasAt(fullResult, 256, 250),
            maskHasAt(fullResult, 512, 250),
            maskHasAt(fullResult, 300, 256),
          ],
          empty: [emptyResult.count, emptyResult.bounds, emptyResult.sparse],
          dense: [denseResult.count, denseResult.bounds],
          invalid: [invalidResult.count, invalidResult.bounds],
          grid: {
            sparse: gridResult.sparse,
            full: gridResult.full,
            tileCount: gridResult.tiles.size,
            count: String(gridResult.count),
            bounds: gridResult.bounds,
          },
          indexed: {
            count: indexedResult.count,
            bounds: indexedResult.bounds,
            firstTile: maskHasAt(indexedResult, 0, 0),
            lastPartialPixel: maskHasAt(indexedResult, 257, 257),
            missingPartialPixel: maskHasAt(indexedResult, 258, 257),
          },
          rectangle: {
            count: rectangleResult.count,
            bounds: rectangleResult.bounds,
            selected: maskHasAt(rectangleResult, 50, 50),
            excluded: maskHasAt(rectangleResult, 150, 150),
          },
          huge: [typeof hugeResult.count, String(hugeResult.count), hugeResult.sparse],
        };
      })()`);
      assert.equal(result.fullCount, '3864');
      assert.equal(result.fullBounds, null);
      assert.deepEqual(result.fullPixels, [true, false, true, true]);
      assert.deepEqual(result.empty, [0, null, null]);
      assert.deepEqual(result.dense, [0, null]);
      assert.deepEqual(result.invalid, [0, null]);
      assert.deepEqual(result.grid, {
        sparse: true,
        full: false,
        tileCount: 990,
        count: String(7680 * 8193),
        bounds: { x: 0, y: 0, w: 7680, h: 8193 },
      });
      assert.deepEqual(result.indexed, {
        count: 65539,
        bounds: { x: 0, y: 0, w: 258, h: 258 },
        firstTile: true,
        lastPartialPixel: true,
        missingPartialPixel: false,
      });
      assert.deepEqual(result.rectangle, {
        count: 8100,
        bounds: { x: 10, y: 10, w: 90, h: 90 },
        selected: true,
        excluded: false,
      });
      assert.deepEqual(result.huge, ['number', '100', true]);
    },
  },
  {
    freshPage: true,
    name: 'PixelCore dense, Canvas and sparse floods preserve exact clip, seed and application semantics',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const width = 4;
        const height = 3;
        const bytes = new Uint8ClampedArray(width * height * 4);
        const setPixel = (x, y, color) => bytes.set(color, (y * width + x) * 4);
        for (const pair of [[0, 0], [1, 0], [0, 1]]) setPixel(pair[0], pair[1], [220, 30, 40, 255]);
        for (const y of [0, 1, 2]) setPixel(2, y, [20, 80, 210, 255]);
        const source = { width, height, data: bytes };
        const redFlood = PixelCore.floodMask(source, 0, 0, 0);
        const blueFlood = PixelCore.floodMask(source, 2, 0, 0);
        const transparentFlood = PixelCore.floodMask(source, 3, 0, 0);
        const outsideFlood = PixelCore.floodMask(source, -1, 0, 0);
        const clip = PixelCore.createPackedMask(width, height);
        PixelCore.maskSetRange(clip, 0, 1);
        PixelCore.maskSetRange(clip, 4, 5);
        const clippedFlood = PixelCore.floodMask(source, 0, 0, 0, clip);

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d').putImageData(new ImageData(bytes.slice(), width, height), 0, 0);
        const canvasFlood = PixelCore.floodMask(canvas, 0, 0, 0);

        const sparse = new LayerSurface(520, 260);
        sparse.setBaseColor([10, 20, 30, 255], false);
        sparse.setSolidTile(1, 0, [100, 110, 120, 255], false);
        const sparseFlood = PixelCore.floodMask(sparse, 0, 0, 0);

        let incompleteSourceError = '';
        try {
          PixelCore.floodMask({ width: 2, height: 2, data: new Uint8ClampedArray(4) }, 0, 0, 0);
        } catch (error) {
          incompleteSourceError = error.name;
        }
        let invalidDimensionsError = '';
        try {
          PixelCore.floodMask(source, 0, 0, 0, null, 0, height);
        } catch (error) {
          invalidDimensionsError = error.name;
        }

        const applyImage = new ImageData(new Uint8ClampedArray(width * height * 4), width, height);
        const applyMask = PixelCore.createPackedMask(width, height);
        PixelCore.maskSetRange(applyMask, 0, 2);
        const changed = PixelCore.applyMask(applyImage, applyMask, [200, 10, 20, 255], { x: 0, y: 0, w: 2, h: 1 }, 0, 0, width);
        const unchanged = PixelCore.applyMask(applyImage, applyMask, [200, 10, 20, 255], { x: 0, y: 0, w: 2, h: 1 }, 0, 0, width);
        const partialImage = new ImageData(new Uint8ClampedArray(width * height * 4), width, height);
        const partialMask = PixelCore.createPackedMask(width, height);
        PixelCore.maskSetRange(partialMask, 0, 1);
        const partialChanged = PixelCore.applyMask(partialImage, partialMask, [10, 20, 30, 128], { x: 0, y: 0, w: 1, h: 1 }, 0, 0, width);
        const invalidMaskChange = PixelCore.applyMask(applyImage, { w: 0 }, [1, 2, 3, 255], { x: 0, y: 0, w: 1, h: 1 });

        const asyncImage = new ImageData(new Uint8ClampedArray(512 * 2 * 4), 512, 2);
        const asyncMask = PixelCore.createPackedMask(512, 2);
        PixelCore.maskSetRange(asyncMask, 0, 1024);
        const asyncChanged = await PixelCore.applyMaskAsync(asyncImage, asyncMask, [5, 15, 25, 255], null, 0, 0, 512, {
          chunkWidth: 256, slicePixels: 256, sliceBudgetMs: 1,
        });
        const abortImage = new ImageData(new Uint8ClampedArray(512 * 2 * 4), 512, 2);
        let abortChecks = 0;
        let abortResult = null;
        try {
          await PixelCore.applyMaskAsync(abortImage, asyncMask, [5, 15, 25, 255], null, 0, 0, 512, {
            chunkWidth: 256,
            slicePixels: 256,
            sliceBudgetMs: 1,
            shouldAbort: () => ++abortChecks > 1,
          });
        } catch (error) {
          abortResult = { name: error.name, code: error.code };
        }

        const asyncFloodSource = {
          width: 32,
          height: 32,
          data: new Uint8ClampedArray(32 * 32 * 4),
        };
        for (let index = 0; index < 32 * 32; index++) {
          asyncFloodSource.data.set([40, 50, 60, 255], index * 4);
        }
        const asyncFlood = await PixelCore.floodMaskAsync(asyncFloodSource, 0, 0, 0, null, 32, 32, 0, 0, {
          yieldEvery: 256, yieldEveryTiles: 1, sliceBudgetMs: 1,
        });
        let floodAbort = null;
        try {
          await PixelCore.floodMaskAsync(asyncFloodSource, 0, 0, 0, null, 32, 32, 0, 0, {
            shouldAbort: () => true,
          });
        } catch (error) {
          floodAbort = { name: error.name, code: error.code };
        }

        return {
          red: [redFlood.count, redFlood.bounds, PixelCore.maskHasAt(redFlood.mask, 1, 0), PixelCore.maskHasAt(redFlood.mask, 2, 0)],
          blue: [blueFlood.count, blueFlood.bounds],
          transparent: [transparentFlood.count, PixelCore.maskHasAt(transparentFlood.mask, 3, 2)],
          outside: [outsideFlood.count, outsideFlood.bounds],
          clipped: [clippedFlood.count, clippedFlood.bounds, PixelCore.maskHasAt(clippedFlood.mask, 0, 1)],
          canvas: [canvasFlood.count, canvasFlood.bounds],
          sparse: [sparseFlood.count, PixelCore.maskHasAt(sparseFlood.mask, 300, 10), PixelCore.maskHasAt(sparseFlood.mask, 20, 10)],
          incompleteSourceError,
          invalidDimensionsError,
          applied: {
            changed, unchanged,
            pixels: [
              Array.from(applyImage.data.slice(0, 4)),
              Array.from(applyImage.data.slice(4, 8)),
              Array.from(applyImage.data.slice(8, 12)),
            ],
            partialChanged,
            partialPixel: Array.from(partialImage.data.slice(0, 4)),
            invalidMaskChange,
          },
          asyncChanged,
          asyncPixel: Array.from(asyncImage.data.slice(0, 4)),
          abortResult,
          abortChecks,
          asyncFloodCount: asyncFlood.count,
          floodAbort,
        };
      })()`);
      assert.deepEqual(result.red, [3, { x: 0, y: 0, w: 2, h: 2 }, true, false]);
      assert.deepEqual(result.blue, [3, { x: 2, y: 0, w: 1, h: 3 }]);
      assert.deepEqual(result.transparent, [3, true]);
      assert.deepEqual(result.outside, [0, null]);
      assert.deepEqual(result.clipped, [2, { x: 0, y: 0, w: 1, h: 2 }, true]);
      assert.deepEqual(result.canvas, [3, { x: 0, y: 0, w: 2, h: 2 }]);
      assert.deepEqual(result.sparse, [520 * 260 - 256 * 256, false, true]);
      assert.equal(result.incompleteSourceError, 'RangeError');
      assert.equal(result.invalidDimensionsError, 'RangeError');
      assert.deepEqual(result.applied.pixels, [[200, 10, 20, 255], [200, 10, 20, 255], [0, 0, 0, 0]]);
      assert.equal(result.applied.changed, true);
      assert.equal(result.applied.unchanged, false);
      assert.equal(result.applied.partialChanged, true);
      assert.deepEqual(result.applied.partialPixel, [10, 20, 30, 128]);
      assert.equal(result.applied.invalidMaskChange, undefined);
      assert.equal(result.asyncChanged, true);
      assert.deepEqual(result.asyncPixel, [5, 15, 25, 255]);
      assert.deepEqual(result.abortResult, { name: 'AbortError', code: 'ABORT' });
      assert.ok(result.abortChecks >= 2);
      assert.equal(result.asyncFloodCount, 1024);
      assert.deepEqual(result.floodAbort, { name: 'AbortError', code: 'ABORT' });
    },
  },

  {
    freshPage: true,
    name: 'selection masks cover sparse linear ranges, dense row spans and majority rectangles across tile boundaries',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const sparse = createEmptySelectionMask(520, 270);
        maskSetRange(sparse, 254 * 520 + 250, 257 * 520 + 10, true);
        const afterSparseAdd = countMask(sparse);
        maskSetRange(sparse, 255 * 520 + 250, 256 * 520 + 10, false);
        const sparseSpans = [];
        forEachMaskRowSpan(sparse, 0, 254, 520, 4, true,
          (row, left, right) => sparseSpans.push([row, left, right]));

        const dense = createPackedMask(19, 3);
        maskSetSpan(dense, 0, 1, 18, true);
        maskSetSpan(dense, 0, 5, 8, false);
        const denseSpans = [];
        forEachMaskRowSpan(dense, 0, 0, 19, 3, true,
          (row, left, right) => denseSpans.push([row, left, right]));

        const plain = { w: 4, h: 2, packed: false, data: new Uint8Array([0, 1, 1, 0, 1, 0, 0, 1]) };
        const plainSpans = [];
        forEachMaskRowSpan(plain, 0, 0, 4, 2, true,
          (row, left, right) => plainSpans.push([row, left, right]));
        const raw = new Uint8Array([0, 0, 0, 0]);
        maskSetRange(raw, 0, 4, true);
        maskSetRange(raw, 1, 3, false);

        const majority = createEmptySelectionMask(520, 270);
        const majorityDelta = maskUpdateRect(majority, 10, 10, 510, 260, 'add');
        const majoritySpans = [];
        forEachMaskRowSpan(majority, 0, 10, 520, 1, true,
          (row, left, right) => majoritySpans.push([row, left, right]));

        const huge = createPackedMask(100000000, 100000000);
        let hugeRangeError = '';
        try { maskSetRange(huge, 0, 1, true); } catch (error) { hugeRangeError = error.name; }

        const packed = { w: 8, h: 1, packed: true, data: new Uint8Array([0b10000101]) };
        return {
          sparse: {
            afterAdd: String(afterSparseAdd),
            count: String(countMask(sparse)),
            pixels: [
              maskHasAt(sparse, 250, 254), maskHasAt(sparse, 519, 254),
              maskHasAt(sparse, 0, 255), maskHasAt(sparse, 255, 255),
              maskHasAt(sparse, 256, 255), maskHasAt(sparse, 0, 256),
              maskHasAt(sparse, 10, 256), maskHasAt(sparse, 0, 257),
              maskHasAt(sparse, 10, 257),
            ],
            spans: sparseSpans,
          },
          dense: { count: countMask(dense), spans: denseSpans },
          plain: {
            count: countMask(plain, 8),
            has: [maskHas(plain, 0), maskHas(plain, 1), maskHas(plain, 7)],
            spans: plainSpans,
          },
          raw: { count: countMask(raw, raw.length), has: [maskHas(raw, 0), maskHas(raw, 1), maskHas(raw, 3)] },
          packed: [maskHas(packed, 0), maskHas(packed, 1), maskHas(packed, 2), maskHas(packed, 7)],
          majority: {
            delta: String(majorityDelta),
            count: String(countMask(majority)),
            full: majority.full,
            pixels: [
              maskHasAt(majority, 10, 10), maskHasAt(majority, 509, 259),
              maskHasAt(majority, 9, 10), maskHasAt(majority, 510, 10),
              maskHasAt(majority, 10, 9), maskHasAt(majority, 10, 260),
            ],
            spans: majoritySpans,
          },
          huge: { sparse: huge.sparse, count: String(countMask(huge)), rangeError: hugeRangeError },
          invalidRangeThrows: (() => { try { maskSetRange(null, 0, 1, true); return false; } catch (error) { return error.name === 'Error'; } })(),
        };
      })()`);
      assert.equal(result.sparse.afterAdd, '1320');
      assert.equal(result.sparse.count, '1040');
      assert.deepEqual(result.sparse.pixels, [true, true, true, false, false, false, true, true, false]);
      assert.deepEqual(result.sparse.spans, [
        [0, 250, 256], [0, 256, 512], [0, 512, 520],
        [1, 0, 250],
        [2, 10, 256], [2, 256, 512], [2, 512, 520],
        [3, 0, 10],
      ]);
      assert.deepEqual(result.dense, {
        count: 14,
        spans: [[0, 1, 5], [0, 8, 18]],
      });
      assert.deepEqual(result.plain, {
        count: 4,
        has: [false, true, true],
        spans: [[0, 1, 3], [1, 0, 1], [1, 3, 4]],
      });
      assert.deepEqual(result.raw, { count: 2, has: [true, false, true] });
      assert.deepEqual(result.packed, [true, false, true, true]);
      assert.deepEqual(result.majority, {
        delta: '125000',
        count: '125000',
        full: true,
        pixels: [true, true, false, false, false, false],
        spans: [[0, 10, 510]],
      });
      assert.deepEqual(result.huge, { sparse: true, count: '0', rangeError: 'RangeError' });
      assert.equal(result.invalidRangeThrows, true);
    },
  },

  {
    freshPage: true,
    name: 'sparse mask updates cover dense packed rows, full-document inversion, tile compression and both traversal strategies',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const sparse = createEmptySelectionMask(520, 270);
        const tileAdd = maskUpdateRect(sparse, 0, 0, 256, 256, 'add');
        const tileValueAfterAdd = sparse.tiles.get('0:0');
        const tileInvert = maskUpdateRect(sparse, 0, 0, 256, 256, 'invert');
        const tileRemovedAfterInvert = !sparse.tiles.has('0:0');
        const partialAdd = maskUpdateRect(sparse, 254, 10, 258, 12, 'add');
        const partialCount = countMask(sparse);
        const partialInvert = maskUpdateRect(sparse, 254, 10, 258, 12, 'invert');
        const partialTilesRemoved = sparse.tiles.size === 0;

        const dense = createPackedMask(520, 270);
        const denseAdd = maskUpdateRect(dense, 250, 0, 260, 2, 'add');
        const denseSubtract = maskUpdateRect(dense, 254, 1, 258, 2, 'subtract');
        const denseInvert = maskUpdateRect(dense, 254, 0, 256, 2, 'invert');
        const denseSpans = [];
        forEachMaskRowSpan(dense, 250, 0, 10, 2, true,
          (row, left, right) => denseSpans.push([row, left, right]));

        const document = createEmptySelectionMask(520, 270);
        const documentAdd = maskUpdateRect(document, 0, 0, 520, 270, 'add');
        const documentSubtract = maskUpdateRect(document, 0, 0, 520, 270, 'subtract');
        const documentInvert = maskUpdateRect(document, 0, 0, 520, 270, 'invert');
        document.tiles.set('0:0', false);
        const exceptionSubtract = maskUpdateRect(document, 260, 257, 262, 259, 'subtract');
        const beforeFlip = countMask(document);
        const wholeInvert = maskUpdateRect(document, 0, 0, 520, 270, 'invert');
        const afterFlip = countMask(document);
        const tileFill = maskUpdateRect(document, 256, 256, 520, 270, 'add');
        const afterTileFill = countMask(document);

        const spansMask = createEmptySelectionMask(520, 270);
        spansMask.full = true;
        spansMask.tiles.set('1:0', false);
        maskUpdateRect(spansMask, 10, 256, 13, 258, 'subtract');
        const selectedSpans = [];
        forEachMaskRowSpan(spansMask, 0, 255, 520, 3, true,
          (row, left, right) => selectedSpans.push([row, left, right]));
        const unselectedSpans = [];
        forEachMaskRowSpan(spansMask, 0, 255, 520, 3, false,
          (row, left, right) => unselectedSpans.push([row, left, right]));
        const narrowSpans = [];
        forEachMaskRowSpan(spansMask, 0, 256, 10, 2, true,
          (row, left, right) => narrowSpans.push([row, left, right]));

        const intersectionSource = createEmptySelectionMask(520, 270);
        intersectionSource.tiles.set('0:0', true);
        const partialTile = sparseMaskTileBuffer(intersectionSource, 0, 1, true);
        for (const x of [10, 11, 12]) partialTile[x >>> 3] |= 1 << (x & 7);
        compressSparseMaskTile(intersectionSource, 0, 1, partialTile);
        intersectionSource.tiles.set('1:0', false);
        intersectionSource.tiles.set('invalid-key', true);
        intersectionSource.tiles.set('9:9', true);
        const oneTileIntersection = intersectSparseMaskRect(intersectionSource, 0, 0, 256, 256);
        const partialIntersection = intersectSparseMaskRect(intersectionSource, 0, 256, 256, 270);
        const mapIntersection = intersectSparseMaskRect(intersectionSource, 0, 255, 520, 270);

        const large = createEmptySelectionMask(100000000, 100000000);
        const largeAdd = maskUpdateRect(large, 0, 0, 100000000, 100000000, 'add');
        const largeCount = countMask(large);
        const largeSubtract = maskUpdateRect(large, 2, 2, 3, 3, 'subtract');
        const hugeRangeError = (() => {
          try { maskSetRange(createPackedMask(100000000, 100000000), 0, 1, true); return null; }
          catch (error) { return error.name; }
        })();

        return {
          sparse: {
            tileAdd, tileValueAfterAdd, tileInvert, tileRemovedAfterInvert,
            partialAdd, partialCount, partialInvert, partialTilesRemoved,
          },
          dense: {
            denseAdd, denseSubtract, denseInvert, count: countMask(dense),
            pixels: [maskHasAt(dense, 250, 0), maskHasAt(dense, 254, 0), maskHasAt(dense, 254, 1), maskHasAt(dense, 258, 1)],
            spans: denseSpans,
          },
          document: {
            documentAdd: String(documentAdd), documentSubtract: String(documentSubtract),
            documentInvert: String(documentInvert), exceptionSubtract,
            beforeFlip: String(beforeFlip), wholeInvert: String(wholeInvert),
            afterFlip: String(afterFlip), tileFill, afterTileFill: String(afterTileFill),
            tiles: [...document.tiles.entries()].map(([key, value]) => [key, typeof value === 'boolean' ? value : 'bitmap']),
          },
          spans: {
            selected: selectedSpans, unselected: unselectedSpans, narrow: narrowSpans,
            count: String(countMask(spansMask)),
          },
          intersections: {
            oneTile: { count: oneTileIntersection.count, bounds: oneTileIntersection.bounds,
              pixels: [maskHasAt(oneTileIntersection, 0, 0), maskHasAt(oneTileIntersection, 255, 255)] },
            partial: { count: partialIntersection.count, bounds: partialIntersection.bounds,
              pixels: [maskHasAt(partialIntersection, 10, 256), maskHasAt(partialIntersection, 12, 256), maskHasAt(partialIntersection, 13, 256)] },
            map: { count: mapIntersection.count, bounds: mapIntersection.bounds,
              pixels: [maskHasAt(mapIntersection, 0, 255), maskHasAt(mapIntersection, 10, 256), maskHasAt(mapIntersection, 13, 256), maskHasAt(mapIntersection, 256, 255)] },
          },
          large: {
            addType: typeof largeAdd, countType: typeof largeCount, count: String(largeCount),
            subtractType: typeof largeSubtract, afterSubtract: String(countMask(large)),
            hugeRangeError,
          },
        };
      })()`);
      assert.deepEqual(result.sparse, {
        tileAdd: 65536, tileValueAfterAdd: true, tileInvert: -65536, tileRemovedAfterInvert: true,
        partialAdd: 8, partialCount: 8, partialInvert: -8, partialTilesRemoved: true,
      });
      assert.deepEqual(result.dense, {
        denseAdd: 20, denseSubtract: -4, denseInvert: 0, count: 16,
        pixels: [true, false, true, true],
        spans: [[0, 0, 4], [0, 6, 10], [1, 0, 6], [1, 8, 10]],
      });
      const { tiles: documentTiles, ...documentMetrics } = result.document;
      assert.deepEqual(documentMetrics, {
        documentAdd: '140400', documentSubtract: '-140400', documentInvert: '140400',
        exceptionSubtract: -4, beforeFlip: '74860', wholeInvert: '-9320', afterFlip: '65540',
        tileFill: 3692, afterTileFill: '69232',
      });
      assert.ok(documentTiles.some(([key, value]) => key === '0:0' && value === true));
      assert.ok(documentTiles.some(([key, value]) => key === '1:1' && value === true));
      assert.deepEqual(result.spans, {
        selected: [[0, 0, 256], [0, 512, 520], [1, 0, 10], [1, 13, 520], [2, 0, 10], [2, 13, 520]],
        unselected: [[0, 256, 512], [1, 10, 13], [2, 10, 13]],
        narrow: [[0, 0, 10], [1, 0, 10]],
        count: '74858',
      });
      assert.deepEqual(result.intersections, {
        oneTile: { count: 65536, bounds: { x: 0, y: 0, w: 256, h: 256 }, pixels: [true, true] },
        partial: { count: 3, bounds: { x: 10, y: 256, w: 3, h: 1 }, pixels: [true, true, false] },
        map: { count: 259, bounds: { x: 0, y: 255, w: 256, h: 2 },
          pixels: [true, true, false, false] },
      });
      assert.deepEqual(result.large, {
        addType: 'bigint', countType: 'bigint',
        count: '10000000000000000', subtractType: 'number',
        afterSubtract: '9999999999999999', hugeRangeError: 'RangeError',
      });
    },
  },

  {
    freshPage: true,
    name: 'selection and wand helpers preserve dense, packed and sparse tile edge semantics',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(520, 520, '00000000');
        const bounds = { x: 0, y: 0, w: 2, h: 1 };
        const sparseA = {
          w: 2, h: 2, count: 2, bounds, sparse: true, full: false,
          tiles: new Map([['0:0', new Uint8Array([0b00000011])]]),
        };
        const sparseB = {
          ...sparseA,
          bounds: { ...bounds },
          tiles: new Map([['0:0', new Uint8Array([0b00000011])]]),
        };
        const sparseMismatch = {
          ...sparseA,
          tiles: new Map([['0:0', new Uint8Array([0b00000101])]]),
        };
        const fallbackLeft = {
          w: 2, h: 2, count: 2, bounds: { x: 0, y: 0, w: 2, h: 2 },
          packed: false, data: new Uint8Array([1, 0, 0, 1]),
        };
        const fallbackRight = {
          ...fallbackLeft, packed: true, data: new Uint8Array([0b00001001]),
        };
        const fallbackMismatch = {
          ...fallbackRight, data: new Uint8Array([0b00000101]),
        };
        const emptyA = { w: 2, h: 2, count: 0, bounds: null };
        const emptyB = { w: 2, h: 2, count: '0', bounds: null };
        const oversizedA = {
          w: 1001, h: 1000, count: 1,
          bounds: { x: 0, y: 0, w: 1001, h: 1000 },
        };
        const oversizedB = { ...oversizedA, bounds: { ...oversizedA.bounds } };
        const invalidCount = { ...emptyA, count: 'not-a-count' };
        const rect = { type: 'rect', x: 1, y: 1, w: 2, h: 2 };
        const rectMask = {
          w: 520, h: 520, count: 4,
          bounds: { x: 1, y: 1, w: 2, h: 2 },
        };

        const fullRect = { type: 'rect', x: -1, y: -1, w: 6, h: 6 };
        const invalidRect = { type: 'rect', x: 0, y: 0, w: 0, h: 6 };
        const sparseFull = { sparse: true, full: true, w: 4, h: 4, tiles: new Map() };
        const sparseWrongSize = { ...sparseFull, w: 3 };
        const denseFull = { w: 4, h: 4, count: '16' };
        const sparseWithException = { ...sparseFull, tiles: new Map([['0:0', false]]) };

        const rectCandidates = new Set();
        await collectWandMaskTileCandidates(
          { type: 'rect', x: 250, y: 250, w: 20, h: 20 },
          rectCandidates, 520, 520,
          { throwIfCancelled() {} },
        );
        const sparseCandidates = new Set();
        await collectWandMaskTileCandidates({
          sparse: true, full: false, w: 520, h: 520,
          tiles: new Map([['0:0', true], ['1:0', false], ['bad-key', true], ['-1:0', true], ['99:0', true], ['0:1', true]]),
        }, sparseCandidates, 520, 520, { throwIfCancelled() {} });
        const denseData = new Uint8Array(16);
        denseData[1] = 1;
        denseData[14] = 1;
        const denseCandidates = new Set();
        await collectWandMaskTileCandidates({
          w: 4, h: 4, count: 2, packed: false, data: denseData,
        }, denseCandidates, 4, 4, { throwIfCancelled() {} });
        const packedData = new Uint8Array(65);
        packedData.fill(255, 0, 32);
        packedData[32] = 1;
        const packedCandidates = new Set();
        await collectWandMaskTileCandidates({
          w: 520, h: 1, count: 257, packed: true, data: packedData,
        }, packedCandidates, 520, 1, { throwIfCancelled() {} });

        const cancelTiles = new Map();
        for (let index = 0; index < 4096; index++) {
          const tx = index % 64;
          const ty = Math.floor(index / 64);
          cancelTiles.set(tx + ':' + ty, true);
        }
        let candidateCancel = null;
        try {
          await collectWandMaskTileCandidates({
            sparse: true, full: false, w: 64 * 256, h: 64 * 256, tiles: cancelTiles,
          }, new Set(), 64 * 256, 64 * 256, {
            throwIfCancelled() { throw createPixelAbortError(); },
          });
        } catch (error) {
          candidateCancel = { name: error.name, code: error.code };
        }

        const rectTile = readWandMaskTile({ type: 'rect', x: 0, y: 0, w: 2, h: 2 }, 0, 0, 2, 2, 2);
        const partialRectTile = readWandMaskTile({ type: 'rect', x: 1, y: 0, w: 1, h: 2 }, 0, 0, 2, 2, 2);
        const emptyRectTile = readWandMaskTile({ type: 'rect', x: 4, y: 4, w: 1, h: 1 }, 0, 0, 2, 2, 2);
        const sparseMissingTile = readWandMaskTile({
          sparse: true, full: true, w: 2, h: 2, tiles: new Map(),
        }, 0, 0, 2, 2, 2);
        const sparseFalseTile = readWandMaskTile({
          sparse: true, full: true, w: 2, h: 2, tiles: new Map([['0:0', false]]),
        }, 0, 0, 2, 2, 2);
        const sparseBits = new Uint8Array([0b00001001]);
        const sparseBitTile = readWandMaskTile({
          sparse: true, full: false, w: 2, h: 2, tiles: new Map([['0:0', sparseBits]]),
        }, 0, 0, 2, 2, 2);
        const densePackedTile = readWandMaskTile({
          w: 2, h: 2, count: 2, packed: true, data: new Uint8Array([0b00001001]),
        }, 0, 0, 2, 2, 2);
        const denseRawTile = readWandMaskTile({
          w: 2, h: 2, count: 2, packed: false, data: new Uint8Array([1, 0, 0, 1]),
        }, 0, 0, 2, 2, 2);

        const leftBits = new Uint8Array([0b00101101]);
        const rightBits = new Uint8Array([0b00010110]);
        const addBits = combineWandTileBits(leftBits, rightBits, 'add', 5);
        const subtractBits = combineWandTileBits(leftBits, rightBits, 'subtract', 5);
        const intersectBits = combineWandTileBits(leftBits, rightBits, 'intersect', 5);
        const inverseTail = combineWandTileBits(true, rightBits, 'subtract', 5);
        const addFalseClone = combineWandTileBits(false, rightBits, 'add', 5);
        const intersectTrueClone = combineWandTileBits(true, rightBits, 'intersect', 5);

        const sparseTrueOutput = { sparse: true, tiles: new Map() };
        const sparseTrueMetrics = writeWandTileResult(sparseTrueOutput, 0, 0, 2, 2, true, false);
        const sparseFalseOutput = { sparse: true, tiles: new Map() };
        const sparseFalseMetrics = writeWandTileResult(sparseFalseOutput, 1, 0, 2, 2, false, true);
        const sparsePartialOutput = { sparse: true, tiles: new Map() };
        const partialBits = new Uint8Array([0b00001001]);
        const sparsePartialMetrics = writeWandTileResult(sparsePartialOutput, 0, 0, 2, 2, partialBits, false);
        const denseOutput = PixelCore.createPackedMask(2, 2);
        const denseMetrics = writeWandTileResult(denseOutput, 0, 0, 2, 2, true, false);

        const axisCounts = new Map([[0, 3], [1, 2], [2, 3]]);
        return {
          equality: {
            sparse: selectionMaskDataEqual(sparseA, sparseB),
            sparseMismatch: selectionMaskDataEqual(sparseA, sparseMismatch),
            fallbackPackedVsRaw: selectionMaskDataEqual(fallbackLeft, fallbackRight),
            fallbackMismatch: selectionMaskDataEqual(fallbackLeft, fallbackMismatch),
            emptyWithoutStorage: selectionMaskDataEqual(emptyA, emptyB),
            areaGuard: selectionMaskDataEqual(oversizedA, oversizedB),
            invalidCount: selectionMaskDataEqual(invalidCount, emptyB),
            rectForward: selectionEquals(rect, rectMask),
            rectReverse: selectionEquals(rectMask, rect),
            invalidRect: selectionEquals({ ...rect, x: 1.5 }, rectMask),
          },
          fullDefaults: {
            extendedRect: wandMaskHasFullDefault(fullRect, 4, 4),
            invalidRect: wandMaskHasFullDefault(invalidRect, 4, 4),
            sparse: wandMaskHasFullDefault(sparseFull, 4, 4),
            sparseWrongSize: wandMaskHasFullDefault(sparseWrongSize, 4, 4),
            dense: wandMaskHasFullDefault(denseFull, 4, 4),
            canonical: wandSelectionIsCompletelyFull(sparseFull, 4, 4),
            exception: wandSelectionIsCompletelyFull(sparseWithException, 4, 4),
          },
          candidates: {
            rect: [...rectCandidates].sort(),
            sparse: [...sparseCandidates].sort(),
            dense: [...denseCandidates].sort(),
            packed: [...packedCandidates].sort(),
            cancelled: candidateCancel,
          },
          reads: {
            rectFull: rectTile,
            rectPartial: Array.from(partialRectTile),
            rectEmpty: emptyRectTile,
            sparseMissing: sparseMissingTile,
            sparseFalse: sparseFalseTile,
            sparseBits: sparseBitTile === sparseBits,
            densePacked: Array.from(densePackedTile),
            denseRaw: Array.from(denseRawTile),
          },
          combined: {
            add: Array.from(addBits),
            subtract: Array.from(subtractBits),
            intersect: Array.from(intersectBits),
            inverseTail: Array.from(inverseTail),
            addFalseClone: addFalseClone !== rightBits && Array.from(addFalseClone).join(',') === Array.from(rightBits).join(','),
            intersectTrueClone: intersectTrueClone !== rightBits && Array.from(intersectTrueClone).join(',') === Array.from(rightBits).join(','),
          },
          writes: {
            sparseTrue: [sparseTrueMetrics.count, sparseTrueMetrics.bounds, sparseTrueOutput.tiles.get('0:0')],
            sparseFalse: [sparseFalseMetrics.count, sparseFalseMetrics.bounds, sparseFalseOutput.tiles.get('1:0')],
            sparsePartial: [sparsePartialMetrics.count, sparsePartialMetrics.bounds, sparsePartialOutput.tiles.get('0:0') === partialBits],
            dense: [denseMetrics.count, denseMetrics.bounds,
              PixelCore.maskHasAt(denseOutput, 0, 0), PixelCore.maskHasAt(denseOutput, 1, 1)],
          },
          implicitAxes: {
            emptyForward: findWandImplicitAxis([], new Map(), 4, 3, false),
            emptyReverse: findWandImplicitAxis([], new Map(), 4, 3, true),
            firstForward: findWandImplicitAxis([0, 1, 2], axisCounts, 4, 3, false),
            firstReverse: findWandImplicitAxis([0, 1, 2], axisCounts, 4, 3, true),
            fullyOccupied: findWandImplicitAxis([0, 1, 2, 3], new Map([[0, 3], [1, 3], [2, 3], [3, 3]]), 4, 3, false),
          },
        };
      })()`);
      assert.deepEqual(result.equality, {
        sparse: true, sparseMismatch: false,
        fallbackPackedVsRaw: true, fallbackMismatch: false,
        emptyWithoutStorage: true, areaGuard: false, invalidCount: false,
        rectForward: true, rectReverse: true, invalidRect: false,
      });
      assert.deepEqual(result.fullDefaults, {
        extendedRect: true, invalidRect: false, sparse: true,
        sparseWrongSize: false, dense: true, canonical: true, exception: false,
      });
      assert.deepEqual(result.candidates.rect, ['0:0', '0:1', '1:0', '1:1']);
      assert.deepEqual(result.candidates.sparse, ['0:0', '0:1', '1:0']);
      assert.deepEqual(result.candidates.dense, ['0:0']);
      assert.deepEqual(result.candidates.packed, ['0:0', '1:0']);
      assert.deepEqual(result.candidates.cancelled, { name: 'AbortError', code: 'ABORT' });
      assert.deepEqual(result.reads, {
        rectFull: true, rectPartial: [10], rectEmpty: false,
        sparseMissing: true, sparseFalse: false, sparseBits: true,
        densePacked: [9], denseRaw: [9],
      });
      assert.deepEqual(result.combined, {
        add: [31], subtract: [9], intersect: [4], inverseTail: [9],
        addFalseClone: true, intersectTrueClone: true,
      });
      assert.deepEqual(result.writes, {
        sparseTrue: [4, { x: 0, y: 0, w: 2, h: 2 }, true],
        sparseFalse: [0, null, false],
        sparsePartial: [2, { x: 0, y: 0, w: 2, h: 2 }, true],
        dense: [4, { x: 0, y: 0, w: 2, h: 2 }, true, true],
      });
      assert.deepEqual(result.implicitAxes, {
        emptyForward: 0, emptyReverse: 3,
        firstForward: 1, firstReverse: 3,
        fullyOccupied: null,
      });
    },
  },

  {
    freshPage: true,
    name: 'PixelCore mask primitives preserve dense packed and sparse storage boundaries',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const dense = PixelCore.createPackedMask(10, 3);
        PixelCore.maskSetRange(dense, -2.8, 10.9);
        PixelCore.maskSetSpan(dense, 1, 2.2, 6.1);
        PixelCore.maskSetRange(dense, 0, 0);
        const denseReads = [
          PixelCore.maskHasAt(dense, 0, 0),
          PixelCore.maskHasAt(dense, 9, 0),
          PixelCore.maskHasAt(dense, 1, 1),
          PixelCore.maskHasAt(dense, 2, 1),
          PixelCore.maskHasAt(dense, 6, 1),
          PixelCore.maskHasAt(dense, 0, 2),
          PixelCore.maskHasAt(dense, -1, 0),
          PixelCore.maskHasAt(dense, 10, 0),
          PixelCore.maskHasAt(dense, 0.5, 0),
          PixelCore.maskHas(dense, 0),
          PixelCore.maskHas(dense.data, 2),
          PixelCore.maskHas(new Uint8Array([0b00000101]), 2),
          PixelCore.maskHas({ w: 4, h: 2, packed: false, data: new Uint8Array([0, 1, 1, 0, 0, 0, 0, 0]) }, 1),
          PixelCore.maskHas({ w: 4, h: 2, packed: false, data: new Uint8Array([0, 1, 1, 0, 0, 0, 0, 0]) }, 0),
          PixelCore.maskHas({ w: 4, h: 2, packed: true, data: new Uint8Array([0b00000110]) }, 2),
          PixelCore.maskHas(null, 0),
          PixelCore.maskHas(dense, -1),
          PixelCore.maskHas(dense, 1000),
        ];

        const sparse = PixelCore.createPackedMask(8193, 8192);
        PixelCore.maskSetSpan(sparse, 0, 254.8, 259.2);
        const sparseBits = [
          PixelCore.maskHasAt(sparse, 253, 0),
          PixelCore.maskHasAt(sparse, 254, 0),
          PixelCore.maskHasAt(sparse, 255, 0),
          PixelCore.maskHasAt(sparse, 256, 0),
          PixelCore.maskHasAt(sparse, 258, 0),
          PixelCore.maskHasAt(sparse, 259, 0),
          PixelCore.maskHasAt(sparse, 8192, 8191),
        ];
        const sparseKeys = [...sparse.tiles.keys()].sort();
        const sparseRange = PixelCore.createPackedMask(8193, 8192);
        PixelCore.maskSetRange(sparseRange, 254, 259);
        const sparseRangeBits = [254, 255, 256, 257, 258, 259].map(x => PixelCore.maskHasAt(sparseRange, x, 0));

        const sparseFull = {
          sparse: true, full: true, w: 520, h: 300, tiles: new Map(),
        };
        PixelCore.maskSetRange(sparseFull, 0, 520 * 300);
        PixelCore.maskSetSpan(sparseFull, 1, 0, 520);
        sparseFull.tiles.set('0:0', false);
        sparseFull.tiles.set('1:0', new Uint8Array([1]));
        const sparseDefaultReads = [
          PixelCore.maskHasAt(sparseFull, 0, 0),
          PixelCore.maskHasAt(sparseFull, 256, 0),
          PixelCore.maskHasAt(sparseFull, 300, 0),
          PixelCore.maskHasAt(sparseFull, 0, 1),
          PixelCore.maskHasAt(sparseFull, 256, 1),
          PixelCore.maskHasAt({ sparse: true, full: false, w: 4, h: 2, tiles: new Map() }, 0, 0),
        ];

        const huge = PixelCore.createPackedMask(100000000, 100000000);
        huge.full = true;
        const hugeChecks = [
          huge.sparse,
          PixelCore.isFullMask(huge, 100000000, 100000000),
          PixelCore.maskHas(huge, Number.MAX_SAFE_INTEGER),
          PixelCore.maskHasAt(huge, 99999999, 99999999),
        ];
        let hugeRangeError = null;
        try { PixelCore.maskSetRange(huge, 0, 1); }
        catch (error) { hugeRangeError = error.name; }

        const fullCount = PixelCore.createPackedMask(4, 3);
        PixelCore.maskSetRange(fullCount, 0, 12);
        const fullCountMask = { ...fullCount, count: 12 };
        const emptySparseFull = { sparse: true, full: true, w: 4, h: 3, tiles: new Map() };
        const isFullResults = [
          PixelCore.isFullMask(fullCountMask),
          PixelCore.isFullMask(emptySparseFull),
          PixelCore.isFullMask({ ...emptySparseFull, tiles: new Map([['0:0', false]]) }),
          PixelCore.isFullMask({ ...fullCountMask, w: 3 }),
          PixelCore.isFullMask({ ...fullCountMask, rect: true }),
          PixelCore.isFullMask({ ...fullCountMask, count: 'not-a-count', sparse: true, full: true, tiles: new Map() }),
          PixelCore.isFullMask(null),
          PixelCore.isFullMask({ ...fullCountMask, w: 0 }),
        ];

        const invalidSpan = PixelCore.createPackedMask(4, 2);
        PixelCore.maskSetSpan(invalidSpan, -1, 0, 4);
        PixelCore.maskSetSpan(invalidSpan, 2, 0, 4);
        PixelCore.maskSetSpan(invalidSpan, 0, 3, 1);
        PixelCore.maskSetSpan(invalidSpan, 0, -2.5, 2.2);
        const invalidSpanBits = [0, 1, 2, 3].map(x => PixelCore.maskHasAt(invalidSpan, x, 0));

        let invalidDimensions = 0;
        for (const [width, height] of [[0, 1], [1, 0], [-1, 3], [1.5, 2]]) {
          try { PixelCore.createPackedMask(width, height); } catch (error) { if (error.name === 'RangeError') invalidDimensions++; }
        }
        let missingMaskData = null;
        try { PixelCore.maskSetRange({}, 0, 1); }
        catch (error) { missingMaskData = error.message; }
        return {
          denseReads,
          denseBytes: Array.from(dense.data),
          sparseBits,
          sparseKeys,
          sparseRangeBits,
          sparseRangeKeys: [...sparseRange.tiles.keys()].sort(),
          sparseDefaultReads,
          sparseFullKeys: [...sparseFull.tiles.keys()].sort(),
          hugeChecks,
          hugeRangeError,
          isFullResults,
          invalidSpanBits,
          invalidDimensions,
          missingMaskData,
        };
      })()`);
      assert.deepEqual(result.denseReads, [
        true, true, false, true, true, false, false, false, false,
        true, true, true, true, false, true, false, false, false,
      ]);
      assert.deepEqual(result.denseBytes, [255, 243, 1, 0]);
      assert.deepEqual(result.sparseBits, [false, true, true, true, true, true, false]);
      assert.deepEqual(result.sparseKeys, ['0:0', '1:0']);
      assert.deepEqual(result.sparseRangeBits, [true, true, true, true, true, false]);
      assert.deepEqual(result.sparseRangeKeys, ['0:0', '1:0']);
      assert.deepEqual(result.sparseDefaultReads, [false, true, false, false, false, false]);
      assert.deepEqual(result.sparseFullKeys, ['0:0', '1:0']);
      assert.deepEqual(result.hugeChecks, [true, true, true, true]);
      assert.equal(result.hugeRangeError, 'RangeError');
      assert.deepEqual(result.isFullResults, [true, true, false, false, false, true, false, false]);
      assert.deepEqual(result.invalidSpanBits, [true, true, true, false]);
      assert.equal(result.invalidDimensions, 4);
      assert.equal(result.missingMaskData, 'Missing packed mask data.');
    },
  },

];
