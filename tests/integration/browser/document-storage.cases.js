'use strict';

const assert = require('node:assert/strict');

module.exports = [
  {
    freshPage: true,
    name: 'history tile snapshots spill to OPFS and restore lazily without trimming undo steps',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        let mockStorage = false;
        if (!navigator.storage?.getDirectory) {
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
          try {
            Object.defineProperty(navigator, 'storage', {
              configurable: true,
              value: { getDirectory: async () => directory, estimate: async () => ({ usage: 0, quota: 32 * 1024 * 1024 }) },
            });
            mockStorage = true;
          } catch (_) {
            return { supported: false, reason: 'OPFS is unavailable and navigator.storage cannot be replaced in this browser context' };
          }
        }
        if (!navigator.storage?.getDirectory) return { supported: false, reason: 'OPFS is unavailable in this browser context' };
        initCanvas(256, 256, '00000000');
        const layer = activeLayer();
        const context = layer.canvas.getContext('2d');
        context.fillStyle = 'rgb(1, 0, 0)';
        context.fillRect(0, 0, 1, 1);
        for (let index = 1; index <= 8; index++) {
          withDocumentMutation([{ layer, rect: { x: 0, y: 0, w: 1, h: 1 } }], () => {
            markLayerDirty(layer, { x: 0, y: 0, w: 1, h: 1 });
            context.fillStyle = 'rgb(' + (index * 10) + ', 0, 0)';
            context.fillRect(0, 0, 1, 1);
            pushHistory();
          });
        }
        const before = getHistoryMemoryStats();
        const spill = await spillHistoryTilePayloads(true);
        const afterSpill = getHistoryMemoryStats();
        const undoResult = undo();
        const undoWasAsync = !!undoResult && typeof undoResult.then === 'function';
        if (undoWasAsync) await undoResult;
        const undoPixel = Array.from(context.getImageData(0, 0, 1, 1).data);
        const redoResult = redo();
        if (redoResult && typeof redoResult.then === 'function') await redoResult;
        const redoPixel = Array.from(context.getImageData(0, 0, 1, 1).data);
        return {
          supported: true,
          mockStorage,
          beforeSteps: before.steps,
          spilled: spill.spilledPayloads,
          residentBefore: before.residentPixelBytes,
          residentAfterSpill: afterSpill.residentPixelBytes,
          storedAfterSpill: afterSpill.spilledPayloads,
          undoWasAsync,
          undoPixel,
          redoPixel,
          finalSteps: state.history.length,
          finalIndex: state.historyIndex,
        };
      })()`);
      if (!result.supported) {
        // Some file:// contexts expose neither OPFS nor a configurable storage
        // property. The memory-only path is covered by the dedicated unit test.
        assert.match(result.reason, /OPFS is unavailable/);
        return;
      }
      assert.equal(typeof result.mockStorage, 'boolean');
      assert.equal(result.beforeSteps, 9);
      assert.ok(result.residentBefore > 0);
      assert.ok(result.spilled > 0);
      assert.equal(result.residentAfterSpill, 0);
      assert.ok(result.storedAfterSpill > 0);
      assert.equal(result.undoWasAsync, true);
      assert.deepEqual(result.undoPixel, [70, 0, 0, 255]);
      assert.deepEqual(result.redoPixel, [80, 0, 0, 255]);
      assert.equal(result.finalSteps, 9);
      assert.equal(result.finalIndex, 8);
    },
  },
  {
    freshPage: true,
    name: 'OPFS history storage removes abandoned spill files while preserving active tabs',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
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
        const handleFor = name => ({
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
            for (const name of files.keys()) yield [name, handleFor(name)];
          },
          async removeEntry(name) { files.delete(name); },
        };
        const activeWriter = await handleFor('paint-history-session-active-tab.lock').createWritable({ mode: 'exclusive' });
        const first = await cleanupHistoryStorageSessions(directory, 'current-tab');
        const firstState = {
          abandonedMarker: files.has('paint-history-session-abandoned-tab.lock'),
          abandonedData: files.has('paint-history-data-abandoned-tab-001.bin'),
          activeMarker: files.has('paint-history-session-active-tab.lock'),
          activeData: files.has('paint-history-data-active-tab-001.bin'),
          currentMarker: files.has('paint-history-session-current-tab.lock'),
          currentData: files.has('paint-history-data-current-tab-001.bin'),
          unrelated: files.has('unrelated-file.bin'),
        };
        await activeWriter.abort();
        const second = await cleanupHistoryStorageSessions(directory, 'current-tab');
        return { first, firstState, second, activeMarkerAfterClose: files.has('paint-history-session-active-tab.lock'), activeDataAfterClose: files.has('paint-history-data-active-tab-001.bin') };
      })()`);
      assert.deepEqual(result.first, { cleanedSessions: 1, cleanedFiles: 1, skippedActive: 1, failures: 0 });
      assert.deepEqual(result.firstState, {
        abandonedMarker: false,
        abandonedData: false,
        activeMarker: true,
        activeData: true,
        currentMarker: true,
        currentData: true,
        unrelated: true,
      });
      assert.deepEqual(result.second, { cleanedSessions: 1, cleanedFiles: 1, skippedActive: 0, failures: 0 });
      assert.equal(result.activeMarkerAfterClose, false);
      assert.equal(result.activeDataAfterClose, false);
    },
  },
  {
    name: 'memory pressure releases transient preview and text measurement canvases',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        getTextMeasureContext();
        const allocated = !!textMeasureCanvas;
        releaseTransientCanvasCaches();
        return { allocated, released: textMeasureCanvas === null };
      })()`);
      assert.equal(result.allocated, true);
      assert.equal(result.released, true);
    },
  },
  {
    name: 'virtual layer surfaces read and write pixels beyond signed 32-bit document coordinates',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const surface = new LayerSurface(2147483904, 256);
        const context = surface.getContext('2d');
        const source = new ImageData(new Uint8ClampedArray([17, 83, 149, 255]), 1, 1);
        context.putImageData(source, 2147483648, 0);
        const pixel = [...context.getImageData(2147483648, 0, 1, 1).data];
        return { pixel, tileCount: surface.tiles.size, tileX: surface.tileEntries()[0].tx };
      })()`);
      assert.deepEqual(result.pixel, [17, 83, 149, 255]);
      assert.equal(result.tileCount, 1);
      assert.equal(result.tileX, 8388608);
    },
  },
  {
    name: 'full-document clear removes a sparse surface without creating transparent tiles',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const surface = new LayerSurface(1000000, 1000000);
        surface.setBaseColor([12, 34, 56, 255], false);
        surface.getContext('2d').clearRect(0, 0, surface.width, surface.height);
        return { baseColor: surface.baseColor, tileCount: surface.tiles.size };
      })()`);
      assert.equal(result.baseColor, null);
      assert.equal(result.tileCount, 0);
    },
  },
  {
    freshPage: true,
    name: 'tile ordering is cached and invalidated only when tile membership changes',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const surface = new LayerSurface(2048, 2048);
        surface.setSolidTile(4, 3, [1, 2, 3, 255]);
        surface.setSolidTile(1, 1, [4, 5, 6, 255]);
        const first = surface.tileEntries();
        const second = surface.tileEntries();
        const firstKeys = first.map(tile => tile.key);
        surface.setSolidTile(2, 2, [7, 8, 9, 255]);
        const third = surface.tileEntries();
        return {
          reused: first === second,
          invalidated: second !== third,
          firstKeys,
          sortedKeys: third.map(tile => tile.key),
          rowKeys: [],
        };
      })()`);
      assert.equal(result.reused, true);
      assert.equal(result.invalidated, true);
      assert.deepEqual(result.firstKeys, ['1:1', '4:3']);
      assert.deepEqual(result.sortedKeys, ['1:1', '2:2', '4:3']);
    },
  },
  {
    name: 'large uniform virtual surfaces keep constant-size base state and sparse transparent exceptions',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const surface = new LayerSurface(1000000, 1000000);
        surface.setBaseColor([34, 68, 102, 255], false);
        const context = surface.getContext('2d');
        const corner = [...context.getImageData(999999, 999999, 1, 1).data];
        context.fillStyle = 'rgb(34, 68, 102)';
        context.fillRect(0, 0, 256, 256);
        const image = context.createImageData(256, 256);
        for (let offset = 0; offset < image.data.length; offset += 4) image.data.set([34, 68, 102, 255], offset);
        context.putImageData(image, 256, 0);
        const initialTiles = surface.tiles.size;
        const outside = [...context.getImageData(-1, 0, 2, 1).data];
        surface.setSolidTile(3906, 3906, [0, 0, 0, 0], false);
        const cleared = [...surface.getContext('2d').getImageData(999999, 999999, 1, 1).data];
        const preserved = [...surface.getContext('2d').getImageData(10, 10, 1, 1).data];
        surface.setSolidTile(3906, 3906, [34, 68, 102, 255], false);
        return { corner, initialTiles, outside, cleared, preserved, finalTiles: surface.tiles.size };
      })()`);
      assert.deepEqual(result.corner, [34, 68, 102, 255]);
      assert.equal(result.initialTiles, 0);
      assert.deepEqual(result.outside, [0, 0, 0, 0, 34, 68, 102, 255]);
      assert.deepEqual(result.cleared, [0, 0, 0, 0]);
      assert.deepEqual(result.preserved, [34, 68, 102, 255]);
      assert.equal(result.finalTiles, 0);
    },
  },
  {
    name: 'large base-color history capture stays sparse and rolls back newly materialized tiles',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(1000000, 1000000, '224466FF');
        const layer = activeLayer();
        const surface = layer.canvas;
        const transaction = beginDocumentMutation();
        transaction.captureRect(layer, { x: 0, y: 0, w: 1000000, h: 1000000 });
        const before = transaction.captureTile(layer, 999900, 999900, 100, 100);
        const context = surface.getContext('2d');
        context.fillStyle = 'rgb(240, 20, 30)';
        context.fillRect(999999, 999999, 1, 1);
        const materializedDuringEdit = surface.tiles.size;
        const rolledBack = transaction.rollback();
        const restored = [...context.getImageData(999999, 999999, 1, 1).data];
        return {
          beforeKind: before?.kind,
          beforeColor: before?.solidColor || null,
          materializedDuringEdit,
          rolledBack,
          restored,
          remainingTiles: surface.tiles.size,
        };
      })()`);
      assert.equal(result.beforeKind, 'solid');
      assert.deepEqual(result.beforeColor, [34, 68, 102, 255]);
      assert.equal(result.materializedDuringEdit, 1);
      assert.equal(result.rolledBack, true);
      assert.deepEqual(result.restored, [34, 68, 102, 255]);
      assert.equal(result.remainingTiles, 0);
    },
  },
  {
    name: 'brush tile metadata persists across incremental flushes and preserves native source-over pixels',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const surface = new LayerSurface(256, 256);
        const captured = { kind: 'empty' };
        const ctx = surface.getContext('2d');
        const referenceCanvas = document.createElement('canvas');
        referenceCanvas.width = 1;
        referenceCanvas.height = 1;
        const referenceContext = referenceCanvas.getContext('2d', { willReadFrequently: true });
        referenceContext.fillStyle = layerColorCss([31, 91, 151, 128]);
        referenceContext.fillRect(0, 0, 1, 1);
        const expected = [...referenceContext.getImageData(0, 0, 1, 1).data];
        const drawing = {
          layer: { canvas: surface },
          W: 256,
          H: 256,
          ctx,
          color: [31, 91, 151, 128],
          size: 1,
          tiles: new Map(),
          pendingTiles: new Set(),
          transaction: {
            captureTile: () => captured,
            markLayerDirty: () => {},
          },
          cancelled: false,
        };
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = layerColorCss(drawing.color);
        const first = drawingTile(drawing, 0, 0);
        for (const _ of brushStampTiled(drawing, 1, 1, 1)) {}
        flushPendingBrushTiles(drawing);
        const afterFirst = [...ctx.getImageData(1, 1, 1, 1).data];
        const second = drawingTile(drawing, 0, 0);
        for (const _ of brushStampTiled(drawing, 2, 1, 1)) {}
        flushPendingBrushTiles(drawing);
        const afterSecond = [...ctx.getImageData(2, 1, 1, 1).data];
        ctx.restore();
        return {
          afterFirst,
          afterSecond,
          expected,
          sameTile: first === second,
          beforePreserved: second.before === captured,
          pending: drawing.pendingTiles.size,
        };
      })()`);
      assert.deepEqual(result.afterFirst, result.expected);
      assert.deepEqual(result.afterSecond, result.expected);
      assert.equal(result.sameTile, true);
      assert.equal(result.beforePreserved, true);
      assert.equal(result.pending, 0);
    },
  },
  {
    name: 'brush flush invalidates and rebuilds the visible composite for partially completed tile work',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(256, 256, '00000000');
        const layer = activeLayer();
        const firstComposite = buildCompositeViewTiles(0, 0, 1, 256, 256, 0, 0, { x: 0, y: 0, w: 256, h: 256 });
        const beforePixel = [...firstComposite[0].canvas.getContext('2d').getImageData(10, 10, 1, 1).data];
        const ctx = layer.canvas.getContext('2d');
        const drawing = {
          layer,
          W: 256,
          H: 256,
          ctx,
          color: [210, 45, 70, 255],
          size: 1,
          clip: null,
          tiles: new Map(),
          pendingTiles: new Set(),
          transaction: {
            captureTile: () => ({ kind: 'empty' }),
            markLayerDirty: () => {},
          },
          cancelled: false,
        };
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = layerColorCss(drawing.color);
        for (const _ of brushStampTiled(drawing, 10, 10, 1)) {}
        const pendingBeforeFlush = drawing.pendingTiles.size;
        const flushed = flushPendingBrushTiles(drawing);
        const pendingInvalidations = pendingCompositeInvalidationRects.map(rect => ({ ...rect }));
        flushCompositeInvalidations();
        const nextComposite = buildCompositeViewTiles(0, 0, 1, 256, 256, 0, 0, { x: 0, y: 0, w: 256, h: 256 });
        const afterPixel = [...nextComposite[0].canvas.getContext('2d').getImageData(10, 10, 1, 1).data];
        ctx.restore();
        return {
          beforePixel,
          afterPixel,
          pendingBeforeFlush,
          pendingAfterFlush: drawing.pendingTiles.size,
          flushed,
          pendingInvalidations,
        };
      })()`);
      assert.deepEqual(result.beforePixel, [0, 0, 0, 0]);
      assert.deepEqual(result.afterPixel, [210, 45, 70, 255]);
      assert.equal(result.pendingBeforeFlush, 1);
      assert.equal(result.pendingAfterFlush, 0);
      assert.deepEqual(result.flushed, [{ x: 0, y: 0, w: 256, h: 256 }]);
      assert.deepEqual(result.pendingInvalidations, [{ x: 0, y: 0, w: 256, h: 256 }]);
    },
  },
  {
    name: 'brush coalesces many disjoint pending tiles without argument-spread limits',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const tiles = new Map();
        const pendingTiles = new Set();
        for (let tx = 0; tx < 65; tx++) {
          const tileX = tx * 2;
          const index = historyTileKey(tileX, 0);
          tiles.set(index, { x: tileX * HISTORY_TILE_SIZE, y: 0, w: HISTORY_TILE_SIZE, h: HISTORY_TILE_SIZE });
          pendingTiles.add(index);
        }
        return getPendingBrushTileRects({ tiles, pendingTiles });
      })()`);
      assert.deepEqual(result, [{ x: 0, y: 0, w: 33024, h: 256 }]);
    },
  },
  {
    name: 'brush skips selection-mask lookups for pixels already touched in the current stroke',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const mask = createPackedMask(16, 16);
        maskSetRange(mask, 0, 16 * 16, true);
        const surface = new LayerSurface(16, 16);
        const ctx = surface.getContext('2d');
        const drawing = {
          layer: { canvas: surface },
          W: 16,
          H: 16,
          ctx,
          color: [30, 80, 140, 180],
          size: 6,
          clip: mask,
          tiles: new Map(),
          pendingTiles: new Set(),
          transaction: { captureTile: () => ({ kind: 'empty' }), markLayerDirty: () => {} },
          cancelled: false,
        };
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = layerColorCss(drawing.color);
        const originalMaskHasAt = maskHasAt;
        let lookups = 0;
        maskHasAt = (...args) => {
          lookups++;
          return originalMaskHasAt(...args);
        };
        try {
          for (const _ of brushStampTiled(drawing, 4, 4, 6)) {}
          let firstStampLookups = lookups;
          lookups = 0;
          for (const _ of brushStampTiled(drawing, 5, 4, 6)) {}
          const secondStampLookups = lookups;
          return { firstStampLookups, secondStampLookups };
        } finally {
          maskHasAt = originalMaskHasAt;
          ctx.restore();
        }
      })()`);
      assert.ok(result.firstStampLookups > 0);
      assert.equal(result.secondStampLookups, 7,
        'Touched pixels must bypass mask lookup in both the preflight and paint passes.');
    },
  },
  {
    // Run this allocation-heavy raster test in a clean application realm.
    freshPage: true,
    name: 'large non-uniform connected regions preserve exact wand and fill results',
    coverageExclude: 'Большой flood-fill на сетке 2304×1536 создаёт чрезмерные накладные расходы V8 Precise Coverage; сценарий полностью выполняется в обычном браузерном наборе без профилирования.',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const width = 2304;
        const height = 1536;
        initCanvas(width, height, '00000000');
        const layer = activeLayer();
        const data = new Uint8ClampedArray(width * height * 4);
        let expectedCount = 0;
        for (let y = 0; y < height; y++) {
          const bridgeRow = y % 11 === 0;
          for (let x = 0; x < width; x++) {
            if (!bridgeRow && x % 9 === 4) continue;
            const offset = (y * width + x) * 4;
            const variation = (x * 17 + y * 31) & 1;
            data[offset] = 100 + variation;
            data[offset + 1] = 120;
            data[offset + 2] = 140 - variation;
            data[offset + 3] = 255;
            expectedCount++;
          }
        }
        layer.canvas.getContext('2d').putImageData(new ImageData(data, width, height), 0, 0);
        state.sensitivity = 1;
        const wandSuccess = await doWandAsync(0, 0, true);
        const wandCount = state.selection?.count;
        const wandBounds = state.selection?.bounds;
        state.primary = [30, 90, 170, 255];
        const fillSuccess = await performColorFill(layer, 0, 0, 0, null);
        const context = layer.canvas.getContext('2d');
        const filledPixel = Array.from(context.getImageData(0, 0, 1, 1).data);
        const transparentPixel = Array.from(context.getImageData(4, 1, 1, 1).data);
        const edgePixel = Array.from(context.getImageData(width - 1, height - 1, 1, 1).data);
        return {
          expectedCount,
          wandSuccess,
          wandCount,
          wandBounds,
          fillSuccess,
          filledPixel,
          transparentPixel,
          edgePixel,
          pending: pixelOperationPending,
        };
      })()`, { timeout: 240000 });
      assert.equal(result.wandSuccess, true);
      assert.equal(result.wandCount, result.expectedCount);
      assert.deepEqual(result.wandBounds, { x: 0, y: 0, w: 2304, h: 1536 });
      assert.equal(result.fillSuccess, true);
      assert.deepEqual(result.filledPixel, [30, 90, 170, 255]);
      assert.deepEqual(result.transparentPixel, [0, 0, 0, 0]);
      assert.deepEqual(result.edgePixel, [30, 90, 170, 255]);
      assert.equal(result.pending, false);
    },
  },
  {
    name: 'large transparent fill and wand process sparse regions and preserve undo and redo',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(6000, 5000, '00000000');
        const layer = activeLayer();
        const context = layer.canvas.getContext('2d');
        setTool('wand');
        const wandSuccess = await doWandAsync(0, 0, true);
        const wandCount = state.selection?.count;
        const wandBounds = state.selection?.bounds;
        state.primary = [31, 142, 219, 255];
        const fillSuccess = await performColorFill(layer, 0, 0, 0, null);
        const farPixel = Array.from(context.getImageData(5999, 4999, 1, 1).data);
        const tileCount = layer.canvas.tiles.size;
        const fillBounds = state.lastFill?.bounds;
        const afterFillIndex = state.historyIndex;
        undo();
        const afterUndoPixel = Array.from(context.getImageData(5999, 4999, 1, 1).data);
        redo();
        const afterRedoPixel = Array.from(context.getImageData(5999, 4999, 1, 1).data);
        return {
          wandSuccess,
          wandCount,
          wandBounds,
          fillSuccess,
          farPixel,
          tileCount,
          fillBounds,
          afterFillIndex,
          afterUndoPixel,
          afterRedoPixel,
          pending: pixelOperationPending,
        };
      })()`, { timeout: 60000 });
      assert.equal(result.wandSuccess, true);
      assert.equal(result.wandCount, 30000000);
      assert.deepEqual(result.wandBounds, { x: 0, y: 0, w: 6000, h: 5000 });
      assert.equal(result.fillSuccess, true);
      assert.deepEqual(result.fillBounds, { x: 0, y: 0, w: 6000, h: 5000 });
      assert.deepEqual(result.farPixel, [31, 142, 219, 255]);
      assert.equal(result.tileCount, 0);
      assert.deepEqual(result.afterUndoPixel, [0, 0, 0, 0]);
      assert.deepEqual(result.afterRedoPixel, [31, 142, 219, 255]);
      assert.equal(result.pending, false);
    },
  },
  {
    name: 'large transparent documents and empty layers allocate no pixel tiles',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(12000, 8000, '00000000');
        const layer = state.layers[0];
        const context = layer.canvas.getContext('2d');
        const initiallyAllocated = layer.canvas.tiles.size;
        context.fillStyle = 'rgba(20, 80, 240, 1)';
        context.fillRect(254, 254, 4, 4);
        const allocatedAfterPaint = layer.canvas.tiles.size;
        const pixels = Array.from(context.getImageData(255, 255, 2, 2).data);
        const source = document.createElement('canvas');
        source.width = 4;
        source.height = 4;
        drawLayerSurface(source.getContext('2d'), layer.canvas, 254, 254, 4, 4, 0, 0, 4, 4);
        const composed = Array.from(source.getContext('2d').getImageData(1, 1, 2, 2).data);
        context.clearRect(254, 254, 4, 4);
        const allocatedAfterClear = layer.canvas.tiles.size;
        for (let index = 0; index < 20; index++) layerAction('add');
        return {
          initiallyAllocated,
          allocatedAfterPaint,
          pixels,
          composed,
          allocatedAfterClear,
          layerCount: state.layers.length,
          allLayersSparse: state.layers.every(item => item.canvas.tiles.size === 0),
        };
      })()`);
      assert.equal(result.initiallyAllocated, 0);
      assert.equal(result.allocatedAfterPaint, 4);
      assert.deepEqual(result.pixels, [20, 80, 240, 255, 20, 80, 240, 255, 20, 80, 240, 255, 20, 80, 240, 255]);
      assert.deepEqual(result.composed, [20, 80, 240, 255, 20, 80, 240, 255, 20, 80, 240, 255, 20, 80, 240, 255]);
      assert.equal(result.allocatedAfterClear, 0);
      assert.equal(result.layerCount, 21);
      assert.equal(result.allLayersSparse, true);
    },
  },
  {
    name: 'scaled composition keeps adjacent sparse tiles visually continuous',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const source = document.createElement('canvas');
        source.width = 512;
        source.height = 256;
        const sourceContext = source.getContext('2d');
        const image = sourceContext.createImageData(source.width, source.height);
        for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
          const offset = (y * image.width + x) * 4;
          image.data[offset] = x & 255;
          image.data[offset + 1] = y & 255;
          image.data[offset + 2] = (x * 17 + y * 31) & 255;
          image.data[offset + 3] = 255;
        }
        sourceContext.putImageData(image, 0, 0);
        const surface = createLayerSurface(512, 256);
        surface.getContext('2d').drawImage(source, 0, 0);
        const actual = document.createElement('canvas');
        actual.width = 256;
        actual.height = 128;
        drawLayerSurface(actual.getContext('2d'), surface, 0, 0, 512, 256, 0, 0, 256, 128);
        const expected = document.createElement('canvas');
        expected.width = 256;
        expected.height = 128;
        expected.getContext('2d').drawImage(source, 0, 0, 512, 256, 0, 0, 256, 128);
        const a = actual.getContext('2d').getImageData(0, 0, 256, 128).data;
        const b = expected.getContext('2d').getImageData(0, 0, 256, 128).data;
        let differingChannels = 0;
        let maxDifference = 0;
        for (let i = 0; i < a.length; i++) {
          const difference = Math.abs(a[i] - b[i]);
          if (difference) differingChannels++;
          maxDifference = Math.max(maxDifference, difference);
        }
        return { tileCount: surface.tiles.size, differingChannels, maxDifference };
      })()`);
      assert.equal(result.tileCount, 2);
      assert.equal(result.differingChannels, 0);
    },
  },
  {
    name: 'large uniform tiles use summaries without materializing pixel canvases',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(6000, 5000, '00000000');
        const layer = activeLayer();
        const context = layer.canvas.getContext('2d');
        context.fillStyle = 'rgb(80, 120, 160)';
        context.fillRect(0, 0, 6000, 5000);
        const summarizedTiles = layer.canvas.tileEntries().filter(tile => tile.solidColor).length;
        const nativeCreateImageBitmap = window.createImageBitmap;
        let bitmapCreations = 0;
        window.createImageBitmap = (...args) => {
          bitmapCreations++;
          return nativeCreateImageBitmap(...args);
        };
        try {
          setTool('wand');
          const wandSuccess = await doWandAsync(0, 0, true);
          const wandCount = state.selection?.count;
          state.primary = [31, 142, 219, 255];
          const fillSuccess = await performColorFill(layer, 0, 0, 0, null);
          return {
            summarizedTiles,
            bitmapCreations,
            wandSuccess,
            wandCount,
              fillSuccess,
              farPixel: Array.from(context.getImageData(5999, 4999, 1, 1).data),
            baseColor: layer.canvas.baseColor?.slice() || null,
            tileCount: layer.canvas.tiles.size,
            pending: pixelOperationPending,
          };
        } finally {
          window.createImageBitmap = nativeCreateImageBitmap;
        }
      })()`, { timeout: 60000 });
      assert.equal(result.summarizedTiles, 480);
      assert.equal(result.bitmapCreations, 0);
      assert.equal(result.wandSuccess, true);
      assert.equal(result.wandCount, 30000000);
      assert.equal(result.fillSuccess, true);
      assert.deepEqual(result.farPixel, [31, 142, 219, 255]);
      assert.deepEqual(result.baseColor, [31, 142, 219, 255]);
      assert.equal(result.tileCount, 0);
      assert.equal(result.pending, false);
    },
  },
  {
    name: 'fully covered uniform tiles retain metadata storage for partial-alpha fills',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(512, 256, '00000000');
        const surface = activeLayer().canvas;
        const context = surface.getContext('2d');
        context.fillStyle = 'rgba(20, 40, 60, 0.5)';
        context.fillRect(0, 0, 512, 256);
        const firstState = surface.tileEntries().map(tile => ({ solid: tile.solidColor?.slice() || null, canvas: !!tile._canvas }));
        context.fillStyle = 'rgba(200, 100, 50, 0.5)';
        context.fillRect(0, 0, 256, 256);
        const actual = Array.from(context.getImageData(10, 10, 1, 1).data);
        const expectedCanvas = document.createElement('canvas');
        expectedCanvas.width = 1;
        expectedCanvas.height = 1;
        const expectedContext = expectedCanvas.getContext('2d');
        expectedContext.fillStyle = 'rgba(20, 40, 60, 0.5)';
        expectedContext.fillRect(0, 0, 1, 1);
        expectedContext.fillStyle = 'rgba(200, 100, 50, 0.5)';
        expectedContext.fillRect(0, 0, 1, 1);
        return {
          firstState,
          actual,
          expected: Array.from(expectedContext.getImageData(0, 0, 1, 1).data),
          afterState: surface.tileEntries().map(tile => ({ solid: tile.solidColor?.slice() || null, canvas: !!tile._canvas })),
        };
      })()`);
      assert.equal(result.firstState.length, 2);
      assert.ok(result.firstState.every(tile => tile.solid && tile.solid[3] > 0 && tile.solid[3] < 255 && !tile.canvas));
      assert.deepEqual(result.actual, result.expected);
      assert.ok(result.afterState[0].solid);
      assert.equal(result.afterState[0].canvas, false);
      assert.ok(result.afterState[1].solid);
      assert.equal(result.afterState[1].canvas, false);
    },
  },
  {
    name: 'color fill preserves partial alpha across full tiles, edge tiles, undo and redo',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const referenceCanvas = document.createElement('canvas');
        referenceCanvas.width = referenceCanvas.height = 1;
        const expectedContext = referenceCanvas.getContext('2d');
        expectedContext.fillStyle = layerColorCss([200, 100, 50, 128]);
        expectedContext.fillRect(0, 0, 1, 1);
        const expectedPixel = Array.from(expectedContext.getImageData(0, 0, 1, 1).data);
        const cases = [];
        for (const [width, height] of [[512, 256], [513, 257]]) {
          initCanvas(width, height, '00000000');
          const layer = activeLayer();
          state.primary = [200, 100, 50, 128];
          const filled = await performColorFill(layer, 0, 0, 0, null);
          const pixel = (x, y) => Array.from(layer.canvas.getContext('2d').getImageData(x, y, 1, 1).data);
          const afterFill = [pixel(0, 0), pixel(Math.min(255, width - 1), Math.min(255, height - 1)), pixel(width - 1, height - 1)];
          undo();
          const afterUndo = pixel(width - 1, height - 1);
          redo();
          const afterRedo = pixel(width - 1, height - 1);
          cases.push({ filled, afterFill, afterUndo, afterRedo });
        }
        initCanvas(512, 256, '00000000');
        const layer = activeLayer();
        layer.canvas.setBaseColor([20, 40, 60, 128], false);
        state.primary = [200, 100, 50, 128];
        const expectedCanvas = document.createElement('canvas');
        expectedCanvas.width = expectedCanvas.height = 1;
        const expectedOverContext = expectedCanvas.getContext('2d');
        expectedOverContext.fillStyle = layerColorCss([20, 40, 60, 128]);
        expectedOverContext.fillRect(0, 0, 1, 1);
        expectedOverContext.fillStyle = layerColorCss(state.primary);
        expectedOverContext.fillRect(0, 0, 1, 1);
        const expectedOverExisting = Array.from(expectedOverContext.getImageData(0, 0, 1, 1).data);
        const filledOverExisting = await performColorFill(layer, 0, 0, 0, null);
        const actualOverExisting = Array.from(layer.canvas.getContext('2d').getImageData(300, 200, 1, 1).data);
        return { cases, expectedPixel, filledOverExisting, expectedOverExisting, actualOverExisting };
      })()`);
      for (const entry of result.cases) {
        assert.equal(entry.filled, true);
        assert.ok(entry.afterFill.every(pixel => JSON.stringify(pixel) === JSON.stringify(result.expectedPixel)), JSON.stringify({ entry, expectedPixel: result.expectedPixel }));
        assert.deepEqual(entry.afterUndo, [0, 0, 0, 0]);
        assert.deepEqual(entry.afterRedo, result.expectedPixel);
      }
      assert.equal(result.filledOverExisting, true);
      assert.deepEqual(result.actualOverExisting, result.expectedOverExisting);
      assert.equal(result.actualOverExisting[3], 192);
    },
  },
  {
    name: 'initial transparent fill is a no-op while re-fill with transparent color restores the original image',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const cases = [];
        for (const [width, height] of [[32, 32], [512, 256]]) {
          initCanvas(width, height, '00000000');
          const layer = activeLayer();
          const beforeHistory = state.history;
          const beforeIndex = state.historyIndex;
          const marker = { marker: true };
          state.lastFill = marker;
          state.primary = [20, 40, 60, 0];
          const filled = await performColorFill(layer, 0, 0, 0, null);
          cases.push({
            filled,
            sameHistory: state.history === beforeHistory,
            historyIndex: state.historyIndex,
            expectedHistoryIndex: beforeIndex,
            lastFillPreserved: state.lastFill === marker,
            pending: pixelOperationPending,
            pixel: Array.from(layer.canvas.getContext('2d').getImageData(0, 0, 1, 1).data),
          });
        }
        initCanvas(32, 32, '00000000');
        const layer = activeLayer();
        state.primary = [20, 40, 60, 255];
        const initialFill = await performColorFill(layer, 0, 0, 0, null);
        const lastFill = state.lastFill;
        const history = state.history;
        const historyIndex = state.historyIndex;
        const beforePixel = Array.from(layer.canvas.getContext('2d').getImageData(0, 0, 1, 1).data);
        state.primary = [20, 40, 60, 0];
        const reapplied = await reapplyFill(0);
        const reapply = {
          initialFill,
          reapplied,
          lastFillRebased: state.lastFill !== lastFill && state.lastFill?.sourceSnapshot === lastFill.sourceSnapshot,
          historyPreserved: state.history === history && state.historyIndex === historyIndex,
          beforePixel,
          afterPixel: Array.from(layer.canvas.getContext('2d').getImageData(0, 0, 1, 1).data),
        };
        return { cases, reapply };
      })()`);
      for (const entry of result.cases) {
        assert.equal(entry.filled, false);
        assert.equal(entry.sameHistory, true);
        assert.equal(entry.historyIndex, entry.expectedHistoryIndex);
        assert.equal(entry.lastFillPreserved, true);
        assert.equal(entry.pending, false);
        assert.deepEqual(entry.pixel, [0, 0, 0, 0]);
      }
      assert.equal(result.reapply.initialFill, true);
      assert.equal(result.reapply.reapplied, true);
      assert.equal(result.reapply.lastFillRebased, true);
      assert.equal(result.reapply.historyPreserved, true);
      assert.notDeepEqual(result.reapply.afterPixel, result.reapply.beforePixel);
      assert.deepEqual(result.reapply.afterPixel, [0, 0, 0, 0]);
    },
  },
  {
    name: 'full-document fills larger than the dense-mask threshold use compact history ranges and remain reversible',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(9000, 8000, '00000000');
        const layer = activeLayer();
        state.primary = [45, 125, 205, 255];
        const filled = await performColorFill(layer, 17, 19, 0, null);
        const afterFill = {
          tiles: layer.canvas.tiles.size,
          solid: layer.canvas.tileEntries().filter(tile => tile.solidColor).length,
          materialized: layer.canvas.tileEntries().filter(tile => tile._canvas).length,
          pixel: Array.from(layer.canvas.getContext('2d').getImageData(8999, 7999, 1, 1).data),
          ranges: getHistoryTileCoverageRanges(state.history[state.historyIndex - 1], layer.canvas),
        };
        undo();
        const afterUndo = {
          tiles: layer.canvas.tiles.size,
          pixel: Array.from(layer.canvas.getContext('2d').getImageData(8999, 7999, 1, 1).data),
        };
        redo();
        const afterRedo = {
          tiles: layer.canvas.tiles.size,
          solid: layer.canvas.tileEntries().filter(tile => tile.solidColor).length,
          pixel: Array.from(layer.canvas.getContext('2d').getImageData(8999, 7999, 1, 1).data),
        };
        return { filled, afterFill, afterUndo, afterRedo, historyIndex: state.historyIndex };
      })()`, { timeout: 60000 });
      assert.equal(result.filled, true);
      assert.deepEqual(result.afterFill.pixel, [45, 125, 205, 255]);
      assert.equal(result.afterFill.tiles, 0);
      assert.equal(result.afterFill.solid, 0);
      assert.equal(result.afterFill.materialized, 0);
      assert.ok(result.afterFill.ranges.length > 0);
      assert.equal(result.afterUndo.tiles, 0);
      assert.deepEqual(result.afterUndo.pixel, [0, 0, 0, 0]);
      assert.equal(result.afterRedo.tiles, 0);
      assert.equal(result.afterRedo.solid, 0);
      assert.deepEqual(result.afterRedo.pixel, [45, 125, 205, 255]);
    },
  },
  {
    name: 'sparse history recipient indexes advance incrementally for untouched tiles',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(512, 256, '00000000');
        const layer = activeLayer();
        const canvas = layer.canvas;
        const tileKey = '1:0';
        canvas.getTile(1, 0, true);
        const initial = getHistoryTileRecipients(canvas, tileKey, canvas.width, canvas.height);
        const initialScan = initial.scannedThrough;
        markLayerDirty(layer, { x: 0, y: 0, w: 256, h: 256 });
        const context = canvas.getContext('2d');
        context.fillStyle = '#224466';
        context.fillRect(10, 10, 3, 3);
        pushHistory();
        const cached = historyTileRecipientCache.get(canvas).get(tileKey);
        const previousScan = cached.scannedThrough;
        const next = getHistoryTileRecipients(canvas, tileKey, canvas.width, canvas.height);
        return {
          initialScan,
          previousScan,
          nextScan: next.scannedThrough,
          currentIndex: state.historyIndex,
          recipients: next.entries.length,
          recipientIndexes: next.entries.map(({ entry }) => state.history.indexOf(entry)).sort((a, b) => a - b),
          tileStateWasNotMaterialized: !state.history[0].tiles.get(canvas)?.has(tileKey),
        };
      })()`);
      assert.equal(result.initialScan, 0);
      assert.equal(result.previousScan, 0);
      assert.equal(result.nextScan, result.currentIndex);
      assert.equal(result.currentIndex, 1);
      assert.equal(result.recipients, 2);
      assert.deepEqual(result.recipientIndexes, [0, 1]);
      assert.equal(result.tileStateWasNotMaterialized, true);
    },
  },
  {
    name: 'history recipient caches invalidate when a sparse edit records an empty tile range',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(512, 256, '00000000');
        const layer = activeLayer();
        const canvas = layer.canvas;
        const before = getHistoryTileRecipients(canvas, '0:0', canvas.width, canvas.height).entries.length;
        markLayerDirty(layer, { x: 0, y: 0, w: 256, h: 256 });
        const after = getHistoryTileRecipients(canvas, '0:0', canvas.width, canvas.height).entries.length;
        return { before, after, rangeRecorded: historyTileRangeCovers(state.history[0], canvas, 0, 0) };
      })()`);
      assert.equal(result.before, 1);
      assert.equal(result.after, 0);
      assert.equal(result.rangeRecorded, true);
    },
  },
  {
    name: 'history recipient cache stays bounded and recomputes evicted sparse tile keys',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(300 * 256, 256, '00000000');
        const canvas = activeLayer().canvas;
        for (let tx = 0; tx < 300; tx++) {
          canvas.getTile(tx, 0, true);
          getHistoryTileRecipients(canvas, String(tx) + ':0', canvas.width, canvas.height);
        }
        const cache = historyTileRecipientCache.get(canvas);
        const retained = cache.size;
        const keyWasEvicted = !cache.has('0:0');
        canvas.getTile(0, 0, true);
        canvas.removeTile(0, 0);
        const recomputedRecipients = getHistoryTileRecipients(canvas, '0:0', canvas.width, canvas.height)?.entries.length || 0;
        return { retained, keyWasEvicted, highestKeyRetained: cache.has('299:0'), recomputedRecipients };
      })()`);
      assert.equal(result.retained, 256);
      assert.equal(result.keyWasEvicted, true);
      assert.equal(result.highestKeyRetained, true);
      assert.equal(result.recomputedRecipients, 1);
    },
  },
  {
    name: 'partial edits invalidate uniform tile summaries before later pixel operations',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(512, 256, '00000000');
        const layer = activeLayer();
        const context = layer.canvas.getContext('2d');
        context.fillStyle = 'rgb(80, 120, 160)';
        context.fillRect(0, 0, 512, 256);
        const before = layer.canvas.tileEntries().map(tile => !!tile.solidColor);
        context.fillStyle = 'rgb(220, 30, 40)';
        context.fillRect(10, 10, 1, 1);
        const after = layer.canvas.tileEntries().map(tile => !!tile.solidColor);
        setTool('wand');
        state.sensitivity = 0;
        const success = await doWandAsync(0, 0, true);
        return {
          before,
          after,
          success,
          count: state.selection?.count,
          corner: Array.from(context.getImageData(511, 255, 1, 1).data),
          changed: Array.from(context.getImageData(10, 10, 1, 1).data),
        };
      })()`);
      assert.deepEqual(result.before, [true, true]);
      assert.deepEqual(result.after, [false, true]);
      assert.equal(result.success, true);
      assert.equal(result.count, 131071);
      assert.deepEqual(result.corner, [80, 120, 160, 255]);
      assert.deepEqual(result.changed, [220, 30, 40, 255]);
    },
  },
  {
    freshPage: true,
    name: 'large-document fill processes only the connected sparse region',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(6000, 5000, '00000000');
        const layer = activeLayer();
        const context = layer.canvas.getContext('2d');
        context.fillStyle = 'rgb(180, 40, 90)';
        context.fillRect(20, 30, 4, 4);
        state.primary = [12, 90, 210, 255];
        const filled = await performColorFill(layer, 21, 31, 0, null);
        return {
          filled,
          size: [layer.canvas.width, layer.canvas.height],
          tiles: layer.canvas.tiles.size,
          bounds: state.lastFill?.bounds,
          inside: Array.from(context.getImageData(20, 30, 4, 4).data),
          outside: Array.from(context.getImageData(19, 30, 1, 1).data),
          pending: pixelOperationPending,
        };
      })()`, { timeout: 60000 });
      assert.equal(result.filled, true);
      assert.deepEqual(result.size, [6000, 5000]);
      assert.equal(result.tiles, 1);
      assert.deepEqual(result.bounds, { x: 20, y: 30, w: 4, h: 4 });
      for (let index = 0; index < result.inside.length; index += 4) {
        assert.deepEqual(result.inside.slice(index, index + 4), [12, 90, 210, 255]);
      }
      assert.deepEqual(result.outside, [0, 0, 0, 0]);
      assert.equal(result.pending, false);
    },
  },
  {
    freshPage: true,
    name: 'history range helpers validate tile keys, wide indexes, generations and empty-tile cache entries',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const parsed = parseHistoryTileKey('12:34');
        const invalidKeys = [null, 4, '', ':2', '-1:0', '1:-2', '1:2:3', 'x:0', '9007199254740992:0']
          .map(parseHistoryTileKey);
        const small = { tx0: 0, ty0: 0, tx1: 2, ty1: 2 };
        const wide = { tx0: 0, ty0: 0, tx1: 40, ty1: 40 };
        const disjoint = { tx0: 80, ty0: 80, tx1: 81, ty1: 81 };
        const index = getHistoryRangeIndex([small, wide, disjoint]);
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

        const emptyImage = getEmptyHistoryTileImage(3, 5);
        const reusedImage = getEmptyHistoryTileImage(3, 5);
        const otherShape = getEmptyHistoryTileImage(5, 3);
        const holes = new Map([[3, {
          points: new Set(['2:4']),
          rectangles: new Map([['rect', { tx0: 6, ty0: 6, tx1: 8, ty1: 8 }]]),
        }]]);
        const range = { endIndex: 3, endGeneration: 2, holes };
        const clonedHoles = cloneHistoryCoverageHoles(holes);
        const snapshotCoversFutureIndex = historyRangeCoversSnapshot({ endIndex: 4 }, 3, { coverageGeneration: 0 });
        const exactGenerationMatches = historyRangeCoversSnapshot(range, 3, { coverageGeneration: 2 });
        const oldGenerationMisses = historyRangeCoversSnapshot(range, 3, { coverageGeneration: 3 });
        return {
          parsed, invalidKeys,
          localHits: localHits.length, wideHits: wideHits.length, wideIndexed: index.wide.includes(wide),
          intersects: historyRangesIntersect(small, { tx0: 2, ty0: 2, tx1: 4, ty1: 4 }),
          disjoint: historyRangesIntersect(small, disjoint),
          beforeRemoval, removed, missingRemoval,
          afterRemoval: { ranges: store.ranges.length, length: appendIndex.length, wide: appendIndex.wide.length },
          emptyImageReused: emptyImage === reusedImage,
          emptyImageDifferentShape: emptyImage !== otherShape,
          emptyImageMarked: isEmptyHistoryTileData(emptyImage.data),
          copiedDataMarked: isEmptyHistoryTileData(emptyImage.data.slice()),
          sparseSurface: historyLayerHasSparseTiles(new LayerSurface(300, 300)),
          canvasSurface: historyLayerHasSparseTiles(document.createElement('canvas')),
          snapshotCoversFutureIndex, exactGenerationMatches, oldGenerationMisses,
          holesAtIndex: historyRangeHasHolesAtIndex(range, 3),
          pointHole: historyCoverageHoleContains(holes.get(3), 2, 4),
          rectangleHole: historyCoverageHoleContains(holes.get(3), 7, 7),
          pointTileCovered: historyRangeCoversTile(range, 3, { coverageGeneration: 2 }, 2, 4),
          neighboringTileCovered: historyRangeCoversTile(range, 3, { coverageGeneration: 2 }, 4, 4),
          clonedPoints: clonedHoles.get(3).points !== holes.get(3).points,
          clonedRectangles: clonedHoles.get(3).rectangles !== holes.get(3).rectangles,
        };
      })()`);
      assert.equal(result.parsed.tx, 12);
      assert.equal(result.parsed.ty, 34);
      assert.ok(result.invalidKeys.every(value => value === null));
      assert.equal(result.localHits, 2);
      assert.equal(result.wideHits, 1);
      assert.equal(result.wideIndexed, true);
      assert.equal(result.intersects, true);
      assert.equal(result.disjoint, false);
      assert.deepEqual(result.beforeRemoval, { length: 2, wide: 1, buckets: 1 });
      assert.equal(result.removed, true);
      assert.equal(result.missingRemoval, false);
      assert.deepEqual(result.afterRemoval, { ranges: 1, length: 1, wide: 1 });
      assert.equal(result.emptyImageReused, true);
      assert.equal(result.emptyImageDifferentShape, true);
      assert.equal(result.emptyImageMarked, true);
      assert.equal(result.copiedDataMarked, false);
      assert.equal(result.sparseSurface, true);
      assert.equal(result.canvasSurface, false);
      assert.equal(result.snapshotCoversFutureIndex, true);
      assert.equal(result.exactGenerationMatches, true);
      assert.equal(result.oldGenerationMisses, false);
      assert.equal(result.holesAtIndex, true);
      assert.equal(result.pointHole, true);
      assert.equal(result.rectangleHole, true);
      assert.equal(result.pointTileCovered, false);
      assert.equal(result.neighboringTileCovered, true);
      assert.equal(result.clonedPoints, true);
      assert.equal(result.clonedRectangles, true);
    },
  },

];
