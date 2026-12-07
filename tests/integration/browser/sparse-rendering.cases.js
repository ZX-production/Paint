'use strict';

const assert = require('node:assert/strict');

module.exports = [
  {
    name: 'sparse selection fill rasterizes only visible non-empty document tiles and reuses them while panning',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const mask = createPackedMask(60000, 60000);
        maskSetSpan(mask, 50, 50, 51, true);
        maskSetSpan(mask, 50000, 50000, 50001, true);
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewW);
        canvas.height = Math.ceil(viewH);
        const context = canvas.getContext('2d');
        const originalMaskHasAt = window.maskHasAt;
        let maskReads = 0;
        window.maskHasAt = (...args) => { maskReads++; return originalMaskHasAt(...args); };
        drawMaskSelectionFill(context, mask, 0, 0, 1);
        window.maskHasAt = originalMaskHasAt;
        const firstPixel = Array.from(context.getImageData(50, 50, 1, 1).data);
        const firstCache = maskFillCache.get(maskStorageIdentity(mask));
        const firstTileCount = firstCache.tiles.size;
        context.clearRect(0, 0, canvas.width, canvas.height);
        drawMaskSelectionFill(context, mask, -49900, -49900, 1);
        const secondPixel = Array.from(context.getImageData(100, 100, 1, 1).data);
        const secondCache = maskFillCache.get(maskStorageIdentity(mask));
        return {
          firstPixel,
          secondPixel,
          firstTileCount,
          maskReads,
          totalCachedTiles: secondCache.tiles.size,
          cachedBytes: secondCache.bytes,
          sparseTiles: mask.tiles.size,
        };
      })()`);
      assert.deepEqual(result.firstPixel, [126, 126, 126, 127]);
      assert.deepEqual(result.secondPixel, [126, 126, 126, 127]);
      assert.equal(result.firstTileCount, 1);
      assert.equal(result.maskReads, 0);
      assert.equal(result.totalCachedTiles, 2);
      assert.ok(result.cachedBytes <= 64 * 1024 * 1024);
      assert.equal(result.sparseTiles, 2);
    },
  },
  {
    name: 'full sparse selection fills the visible area and punches only cached excluded tile pixels',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const mask = createPackedMask(60000, 60000);
        mask.full = true;
        maskSetSpan(mask, 50, 50, 51, false);
        maskSetSpan(mask, 300, 300, 310, false);
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewW);
        canvas.height = Math.ceil(viewH);
        const context = canvas.getContext('2d');
        drawMaskSelectionFill(context, mask, 0, 0, 1);
        const pixels = [
          Array.from(context.getImageData(50, 50, 1, 1).data),
          Array.from(context.getImageData(49, 50, 1, 1).data),
          Array.from(context.getImageData(51, 50, 1, 1).data),
          Array.from(context.getImageData(300, 300, 1, 1).data),
        ];
        const cache = maskFillCache.get(maskStorageIdentity(mask));
        return { pixels, cachedTiles: cache.tiles.size, cachedBytes: cache.bytes };
      })()`);
      assert.deepEqual(result.pixels, [
        [0, 0, 0, 0],
        [126, 126, 126, 127],
        [126, 126, 126, 127],
        [0, 0, 0, 0],
      ]);
      assert.equal(result.cachedTiles, 2);
      assert.ok(result.cachedBytes <= 64 * 1024 * 1024);
    },
  },
  {
    name: 'floating mask fill transforms cached document tiles without gaps along rotated tile boundaries',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const mask = createPackedMask(512, 512);
        maskSetRect(mask, 0, 0, 512, 512);
        const floating = { x: 100, y: 100, w: 512, h: 512, angle: Math.PI / 4, mask };
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewW);
        canvas.height = Math.ceil(viewH);
        const context = canvas.getContext('2d');
        drawMaskFill(context, mask, 0, 0, 1, floating);
        const image = context.getImageData(0, 0, canvas.width, canvas.height).data;
        const center = { x: 356, y: 356 };
        const cos = Math.cos(floating.angle), sin = Math.sin(floating.angle);
        let interiorPixels = 0;
        let missingPixels = 0;
        for (let y = 0; y < canvas.height; y++) {
          for (let x = 0; x < canvas.width; x++) {
            const dx = x + 0.5 - center.x;
            const dy = y + 0.5 - center.y;
            const localX = dx * cos + dy * sin + 256;
            const localY = -dx * sin + dy * cos + 256;
            if (localX < 2 || localY < 2 || localX >= 510 || localY >= 510) continue;
            interiorPixels++;
            if (image[(y * canvas.width + x) * 4 + 3] === 0) missingPixels++;
          }
        }
        return { interiorPixels, missingPixels, cachedTiles: maskFillCache.get(maskStorageIdentity(mask)).tiles.size };
      })()`);
      assert.ok(result.interiorPixels > 100000);
      assert.equal(result.missingPixels, 0);
      assert.equal(result.cachedTiles, 4);
    },
  },
  {
    name: 'tile-cached selection fill matches the previous nearest-neighbor raster for fractional zoom and rotation',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const mask = createPackedMask(512, 512);
        for (let y = 17; y < 500; y += 29) {
          const left = (y * 7) % 260;
          maskSetSpan(mask, y, left, Math.min(512, left + 93), true);
        }
        for (let x = 20; x < 500; x += 41) maskSetSpan(mask, 255, x, x + 3, true);
        const width = Math.ceil(viewW), height = Math.ceil(viewH);
        const renderReference = (sx, sy, sc, floating = null) => {
          const bounds = floating ? { x: 0, y: 0, w: mask.w, h: mask.h } : getMaskBounds(mask);
          const angle = floating?.angle || 0;
          const cos = Math.cos(angle), sin = Math.sin(angle);
          let minX, minY, maxX, maxY;
          if (floating) {
            const cx = floating.x + floating.w / 2, cy = floating.y + floating.h / 2;
            const corners = [[bounds.x, bounds.y], [bounds.x + bounds.w, bounds.y], [bounds.x + bounds.w, bounds.y + bounds.h], [bounds.x, bounds.y + bounds.h]];
            const points = corners.map(([mx, my]) => {
              const lx = mx * floating.w / mask.w - floating.w / 2;
              const ly = my * floating.h / mask.h - floating.h / 2;
              return { x: sx + (cx + lx * cos - ly * sin) * sc, y: sy + (cy + lx * sin + ly * cos) * sc };
            });
            minX = Math.min(...points.map(point => point.x));
            minY = Math.min(...points.map(point => point.y));
            maxX = Math.max(...points.map(point => point.x));
            maxY = Math.max(...points.map(point => point.y));
          } else {
            minX = sx + bounds.x * sc;
            minY = sy + bounds.y * sc;
            maxX = sx + (bounds.x + bounds.w) * sc;
            maxY = sy + (bounds.y + bounds.h) * sc;
          }
          const x0 = clamp(Math.floor(minX) - 1, 0, width), y0 = clamp(Math.floor(minY) - 1, 0, height);
          const x1 = clamp(Math.ceil(maxX) + 1, 0, width), y1 = clamp(Math.ceil(maxY) + 1, 0, height);
          if (x1 <= x0 || y1 <= y0) return new Uint8ClampedArray(width * height * 4);
          const canvas = document.createElement('canvas');
          canvas.width = x1 - x0;
          canvas.height = y1 - y0;
          const context = canvas.getContext('2d');
          const image = context.createImageData(canvas.width, canvas.height);
          for (let row = 0; row < canvas.height; row++) {
            const py = y0 + row;
            const worldY = (py + 0.5 - sy) / sc;
            for (let column = 0; column < canvas.width; column++) {
              const px = x0 + column;
              const worldX = (px + 0.5 - sx) / sc;
              let mx = Math.floor(worldX), my = Math.floor(worldY);
              if (floating) {
                const dx = worldX - (floating.x + floating.w / 2);
                const dy = worldY - (floating.y + floating.h / 2);
                const localX = dx * cos + dy * sin + floating.w / 2;
                const localY = -dx * sin + dy * cos + floating.h / 2;
                if (localX < 0 || localY < 0 || localX >= floating.w || localY >= floating.h) continue;
                mx = Math.floor(localX * mask.w / floating.w);
                my = Math.floor(localY * mask.h / floating.h);
              }
              if (mx < bounds.x || my < bounds.y || mx >= bounds.x + bounds.w || my >= bounds.y + bounds.h || !maskHasAt(mask, mx, my)) continue;
              const offset = (row * canvas.width + column) * 4;
              image.data[offset] = 127;
              image.data[offset + 1] = 127;
              image.data[offset + 2] = 127;
              image.data[offset + 3] = 127;
            }
          }
          context.putImageData(image, 0, 0);
          const output = document.createElement('canvas');
          output.width = width;
          output.height = height;
          output.getContext('2d').drawImage(canvas, x0, y0);
          return output.getContext('2d').getImageData(0, 0, width, height).data;
        };
        const compare = (sx, sy, sc, floating = null) => {
          invalidateMaskCaches();
          const output = document.createElement('canvas');
          output.width = width;
          output.height = height;
          const context = output.getContext('2d');
          if (floating) drawMaskFill(context, mask, sx, sy, sc, floating);
          else drawMaskSelectionFill(context, mask, sx, sy, sc);
          const actual = context.getImageData(0, 0, width, height).data;
          const expected = renderReference(sx, sy, sc, floating);
          let mismatches = 0;
          let boundaryMismatchPixels = 0;
          let interiorMismatchPixels = 0;
          let maxDelta = 0;
          for (let pixel = 0; pixel < width * height; pixel++) {
            const offset = pixel * 4;
            let pixelMismatch = false;
            for (let channel = 0; channel < 4; channel++) {
              const delta = Math.abs(actual[offset + channel] - expected[offset + channel]);
              if (delta) pixelMismatch = true;
              if (delta > maxDelta) maxDelta = delta;
            }
            if (!pixelMismatch) continue;
            mismatches++;
            const x = pixel % width;
            const y = Math.floor(pixel / width);
            let boundary = false;
            for (let dy = -1; dy <= 1 && !boundary; dy++) {
              for (let dx = -1; dx <= 1; dx++) {
                if (!dx && !dy) continue;
                const nx = x + dx, ny = y + dy;
                if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
                if (expected[(ny * width + nx) * 4 + 3] !== expected[offset + 3]) {
                  boundary = true;
                  break;
                }
              }
            }
            if (boundary) boundaryMismatchPixels++;
            else interiorMismatchPixels++;
          }
          return { mismatches, boundaryMismatchPixels, interiorMismatchPixels, maxDelta };
        };
        const normal = [compare(12.35, 17.65, 0.23), compare(-34.2, 5.7, 0.73), compare(23.4, -91.8, 1.25)];
        const floating = compare(0, 0, 0.91, { x: 150.3, y: 90.6, w: 580.2, h: 470.8, angle: 0.413 });
        return { normal, floating };
      })()`);
      for (const [index, comparison] of [...result.normal, result.floating].entries()) {
        assert.equal(comparison.interiorMismatchPixels, 0, `Mask raster case ${index} has ${comparison.interiorMismatchPixels} interior mismatches.`);
      }
    },
  },
  {
    name: 'invalidating a changed mask discards cached fill tiles before the next render',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const mask = createPackedMask(512, 256);
        maskSetRect(mask, 0, 0, 512, 256);
        const canvas = document.createElement('canvas');
        canvas.width = 512;
        canvas.height = 256;
        const context = canvas.getContext('2d');
        drawMaskSelectionFill(context, mask, 0, 0, 1);
        const before = Array.from(context.getImageData(40, 40, 1, 1).data);
        maskSetSpan(mask, 40, 40, 41, false);
        invalidateMaskCaches();
        context.clearRect(0, 0, canvas.width, canvas.height);
        drawMaskSelectionFill(context, mask, 0, 0, 1);
        const after = Array.from(context.getImageData(40, 40, 1, 1).data);
        return { before, after };
      })()`);
      assert.deepEqual(result.before, [126, 126, 126, 127]);
      assert.deepEqual(result.after, [0, 0, 0, 0]);
    },
  },
  {
    name: 'full sparse selection holes remain continuous across adjacent mask tiles at fractional zoom',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const mask = createPackedMask(60000, 60000);
        mask.full = true;
        maskUpdateRect(mask, 250, 80, 262, 88, 'subtract');
        invalidateMaskCaches();
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewW);
        canvas.height = Math.ceil(viewH);
        const context = canvas.getContext('2d');
        drawMaskSelectionFill(context, mask, 10.33, 12.77, 0.73);
        const image = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let holePixels = 0;
        let filledHolePixels = 0;
        let selectedPixels = 0;
        for (let y = 0; y < canvas.height; y++) {
          for (let x = 0; x < canvas.width; x++) {
            const docX = (x + 0.5 - 10.33) / 0.73;
            const docY = (y + 0.5 - 12.77) / 0.73;
            const alpha = image[(y * canvas.width + x) * 4 + 3];
            if (docX >= 251 && docX < 261 && docY >= 81 && docY < 87) {
              holePixels++;
              if (alpha) filledHolePixels++;
            }
            if (docX >= 240 && docX < 245 && docY >= 81 && docY < 87 && alpha) selectedPixels++;
          }
        }
        return { holePixels, filledHolePixels, selectedPixels, cachedHoleTiles: maskFillCache.get(maskStorageIdentity(mask)).tiles.size };
      })()`);
      assert.ok(result.holePixels > 20);
      assert.equal(result.filledHolePixels, 0);
      assert.ok(result.selectedPixels > 10);
      assert.equal(result.cachedHoleTiles, 2);
    },
  },
  {
    name: 'full sparse selection compositing remains correct while the tile cache evicts older hole tiles',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const mask = createPackedMask(70000, 70000);
        mask.full = true;
        for (let tx = 0; tx < 257; tx++) mask.tiles.set(maskStorageKey(tx, 0), false);
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewW);
        canvas.height = Math.ceil(viewH);
        const context = canvas.getContext('2d');
        drawMaskSelectionFill(context, mask, 0, 0, 0.01);
        const sample = x => Array.from(context.getImageData(x, 1, 1, 1).data);
        const cache = maskFillCache.get(maskStorageIdentity(mask));
        return {
          firstHole: sample(1),
          middleHole: sample(328),
          lastHole: sample(657),
          selectedAfterHoles: sample(680),
          cachedBytes: cache.bytes,
          cachedTiles: cache.tiles.size,
          tileLimit: MASK_FILL_TILE_CACHE_BYTES,
        };
      })()`);
      assert.deepEqual(result.firstHole, [0, 0, 0, 0]);
      assert.deepEqual(result.middleHole, [0, 0, 0, 0]);
      assert.deepEqual(result.lastHole, [0, 0, 0, 0]);
      assert.deepEqual(result.selectedAfterHoles, [126, 126, 126, 127]);
      assert.ok(result.cachedBytes <= result.tileLimit);
      assert.ok(result.cachedTiles <= 257);
    },
  },
  {
    name: 'dense selection fill stays pixel-exact across adjacent storage tiles',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const mask = createPackedMask(512, 256);
        maskSetSpan(mask, 40, 250, 262, true);
        const canvas = document.createElement('canvas');
        canvas.width = 512;
        canvas.height = 256;
        const context = canvas.getContext('2d');
        drawMaskSelectionFill(context, mask, 0, 0, 1);
        return [249, 250, 255, 256, 261, 262].map(x => Array.from(context.getImageData(x, 40, 1, 1).data));
      })()`);
      assert.deepEqual(result, [
        [0, 0, 0, 0],
        [126, 126, 126, 127],
        [126, 126, 126, 127],
        [126, 126, 126, 127],
        [126, 126, 126, 127],
        [0, 0, 0, 0],
      ]);
    },
  },
  {
    name: 'sparse surface rendering visits existing tiles instead of scanning a huge virtual grid',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const surface = createLayerSurface(200000, 200000);
        const context = surface.getContext('2d');
        const tile = surface.getTile(500, 0, true);
        const tileContext = tile.canvas.getContext('2d');
        tileContext.fillStyle = '#ff0000';
        tileContext.fillRect(0, 0, tile.width, tile.height);
        const originalGetTile = surface.getTile.bind(surface);
        let lookups = 0;
        surface.getTile = (...args) => { lookups++; return originalGetTile(...args); };
        let visited = 0;
        surface.forEachTileInRange(0, 0, 200000, 200000, () => visited++);
        const row = context.getImageData(0, 0, 200000, 1);
        const sampledPixel = Array.from(row.data.subarray(500 * 256 * 4, 500 * 256 * 4 + 4));
        return { lookups, visited, tiles: surface.tiles.size, sampledPixel };
      })()`);
      assert.equal(result.lookups, 0);
      assert.equal(result.tiles, 1);
      assert.equal(result.visited, 1);
      assert.deepEqual(result.sampledPixel, [255, 0, 0, 255]);
    },
  },
  {
    name: 'batched selection clearing checks each affected tile only once',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const surface = createLayerSurface(256, 256);
        const context = surface.getContext('2d');
        context.fillStyle = '#1e90ff';
        context.fillRect(0, 0, 256, 256);
        const tile = surface.getTile(0, 0, false);
        const tileContext = tile.canvas.getContext('2d');
        const originalGetImageData = tileContext.getImageData.bind(tileContext);
        let reads = 0;
        tileContext.getImageData = (...args) => { reads++; return originalGetImageData(...args); };
        const revision = surface.revision;
        context.batch(() => {
          for (let y = 0; y < 128; y++) context.clearRect(0, y, 1, 1);
        });
        return { reads, remainingTiles: surface.tiles.size, revisionDelta: surface.revision - revision };
      })()`);
      assert.equal(result.reads, 1);
      assert.equal(result.remainingTiles, 1);
      assert.equal(result.revisionDelta, 1);
    },
  },
  {
    name: 'transparent source-over fills do not allocate empty tiles while other composite modes remain active',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const surface = createLayerSurface(32, 32);
        const context = surface.getContext('2d');
        const revision = surface.revision;
        context.fillStyle = 'rgba(255, 0, 0, 0)';
        context.fillRect(0, 0, 32, 32);
        const transparentSkipped = surface.tiles.size === 0 && surface.revision === revision;
        context.fillStyle = '#ff0000';
        context.fillRect(0, 0, 4, 4);
        context.globalCompositeOperation = 'destination-in';
        context.fillStyle = 'rgba(0, 0, 0, 0)';
        context.fillRect(0, 0, 4, 4);
        const pixel = Array.from(context.getImageData(0, 0, 1, 1).data);
        return { transparentSkipped, pixel };
      })()`);
      assert.equal(result.transparentSkipped, true);
      assert.deepEqual(result.pixel, [0, 0, 0, 0]);
    },
  },
  {
    name: 'destructive fill compositing removes fully transparent tiles without deleting partial tiles',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const surface = createLayerSurface(512, 256);
        const context = surface.getContext('2d');
        context.fillStyle = '#e02030';
        context.fillRect(0, 0, 512, 256);
        context.globalCompositeOperation = 'destination-in';
        context.fillStyle = 'rgba(0, 0, 0, 0)';
        context.fillRect(0, 0, 512, 256);
        const destinationInTiles = surface.tiles.size;
        context.globalCompositeOperation = 'source-over';
        context.fillStyle = '#2040e0';
        context.fillRect(0, 0, 256, 256);
        context.globalCompositeOperation = 'destination-out';
        context.fillStyle = '#000';
        context.fillRect(0, 0, 128, 256);
        const partialTile = surface.getTile(0, 0, false);
        const partialPixel = Array.from(context.getImageData(200, 80, 1, 1).data);
        context.fillRect(128, 0, 128, 256);
        const finalTiles = surface.tiles.size;
        return { destinationInTiles, hasPartialTile: !!partialTile, partialPixel, finalTiles };
      })()`);
      assert.equal(result.destinationInTiles, 0);
      assert.equal(result.hasPartialTile, true);
      assert.deepEqual(result.partialPixel, [32, 64, 224, 255]);
      assert.equal(result.finalTiles, 0);
    },
  },
  {
    name: 'sparse LayerSurface drawImage matches native Canvas for transparent-source compositing modes',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const modes = ['destination-in', 'source-in', 'source-out', 'destination-atop', 'copy'];
        const comparisons = modes.map(mode => {
          const target = createLayerSurface(512, 256);
          const source = createLayerSurface(512, 256);
          const targetContext = target.getContext('2d');
          const sourceContext = source.getContext('2d');
          targetContext.fillStyle = '#d02030';
          targetContext.fillRect(0, 0, 512, 256);
          sourceContext.fillStyle = '#2050e0';
          sourceContext.fillRect(0, 0, 256, 256);
          sourceContext.fillStyle = 'rgba(255, 255, 255, 0.4)';
          sourceContext.fillRect(64, 64, 64, 64);
          const nativeSource = source.toCanvas();
          const nativeTarget = document.createElement('canvas');
          nativeTarget.width = 512;
          nativeTarget.height = 256;
          const nativeContext = nativeTarget.getContext('2d');
          nativeContext.fillStyle = '#d02030';
          nativeContext.fillRect(0, 0, 512, 256);
          nativeContext.globalCompositeOperation = mode;
          nativeContext.drawImage(nativeSource, 0, 0);
          targetContext.globalCompositeOperation = mode;
          targetContext.drawImage(source, 0, 0);
          const actual = target.toCanvas().getContext('2d').getImageData(0, 0, 512, 256).data;
          const expected = nativeContext.getImageData(0, 0, 512, 256).data;
          let mismatches = 0;
          let maxDelta = 0;
          for (let index = 0; index < actual.length; index++) {
            const delta = Math.abs(actual[index] - expected[index]);
            if (delta) mismatches++;
            if (delta > maxDelta) maxDelta = delta;
          }
          return { mode, mismatches, maxDelta };
        });
        return comparisons;
      })()`);
      assert.deepEqual(result.map(item => item.mode), ['destination-in', 'source-in', 'source-out', 'destination-atop', 'copy']);
      for (const item of result) {
        assert.equal(item.mismatches, 0, `${item.mode} differs from native Canvas by up to ${item.maxDelta}`);
      }
    },
  },
  {
    name: 'self drawImage preserves source tile pixels while using a stable snapshot',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const surface = createLayerSurface(256, 256);
        const context = surface.getContext('2d');
        const image = context.createImageData(256, 256);
        for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
          const offset = (y * 256 + x) * 4;
          image.data[offset] = x;
          image.data[offset + 1] = y;
          image.data[offset + 2] = (x + y) & 255;
          image.data[offset + 3] = 255;
        }
        context.putImageData(image, 0, 0);
        context.globalCompositeOperation = 'copy';
        context.drawImage(surface, 0, 0);
        const actual = context.getImageData(0, 0, 256, 256).data;
        let mismatches = 0;
        for (let index = 0; index < actual.length; index++) if (actual[index] !== image.data[index]) mismatches++;
        return { mismatches, tiles: surface.tiles.size };
      })()`);
      assert.equal(result.mismatches, 0);
      assert.equal(result.tiles, 1);
    },
  },
  {
    name: 'PNG export streams sparse layer rows and produces a decodable composite image',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(513, 259, '00000000');
        const first = activeLayer();
        first.canvas.getContext('2d').fillStyle = '#f02030';
        first.canvas.getContext('2d').fillRect(0, 0, 257, 256);
        layerAction('add');
        const second = activeLayer();
        second.canvas.getContext('2d').fillStyle = 'rgba(20, 80, 240, 0.5)';
        second.canvas.getContext('2d').fillRect(256, 0, 257, 259);
        const blob = await window.__testWritePngBlob();
        const bitmap = await createImageBitmap(blob);
        const decoded = document.createElement('canvas');
        decoded.width = bitmap.width;
        decoded.height = bitmap.height;
        const context = decoded.getContext('2d');
        context.drawImage(bitmap, 0, 0);
        const pixels = [
          Array.from(context.getImageData(10, 10, 1, 1).data),
          Array.from(context.getImageData(300, 10, 1, 1).data),
          Array.from(context.getImageData(300, 258, 1, 1).data),
          Array.from(context.getImageData(10, 258, 1, 1).data),
        ];
        const width = bitmap.width;
        const height = bitmap.height;
        bitmap.close?.();
        decoded.width = 1;
        decoded.height = 1;
        return { type: blob.type, size: blob.size, width, height, pixels };
      })()`);
      assert.equal(result.type, 'image/png');
      assert.ok(result.size > 100);
      assert.equal(result.width, 513);
      assert.equal(result.height, 259);
      assert.deepEqual(result.pixels, [[240, 32, 48, 255], [20, 80, 239, 128], [20, 80, 239, 128], [0, 0, 0, 0]]);
    },
  },
  {
    name: 'clipboard PNG export reuses the tile list for each tile row',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const surface = createLayerSurface(300, 520);
        surface.getContext('2d').fillStyle = '#2456a8';
        surface.getContext('2d').fillRect(0, 0, 300, 520);
        const rows = Array.from(surface.tilesByRow.entries()).sort((a, b) => a[0] - b[0]);
        const firstBlob = await layerSurfaceToPngBlob(surface);
        const cachedRows = rows.map(([, row]) => row._orderedTiles);
        const secondBlob = await layerSurfaceToPngBlob(surface);
        return {
          rowCount: rows.length,
          sorted: rows.every(([, row]) => row._orderedTiles.every((tile, index, tiles) => index === 0 || tiles[index - 1].tx <= tile.tx)),
          cacheReused: rows.every(([, row], index) => row._orderedTiles === cachedRows[index]),
          firstType: firstBlob.type,
          secondType: secondBlob.type,
          size: secondBlob.size,
        };
      })()`);
      assert.equal(result.rowCount, 3);
      assert.equal(result.sorted, true);
      assert.equal(result.cacheReused, true);
      assert.equal(result.firstType, 'image/png');
      assert.equal(result.secondType, 'image/png');
      assert.ok(result.size > 100);
    },
  },
  {
    name: 'PNG export composites a sparse base color with transparent tile overrides',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(520, 260, '224466FF');
        activeLayer().canvas.setSolidTile(1, 0, [0, 0, 0, 0]);
        const blob = await window.__testWritePngBlob();
        const bitmap = await createImageBitmap(blob);
        const scratch = document.createElement('canvas');
        scratch.width = bitmap.width;
        scratch.height = bitmap.height;
        const context = scratch.getContext('2d');
        context.drawImage(bitmap, 0, 0);
        const base = [...context.getImageData(10, 10, 1, 1).data];
        const clear = [...context.getImageData(300, 10, 1, 1).data];
        const width = bitmap.width;
        const height = bitmap.height;
        bitmap.close?.();
        scratch.width = 1;
        scratch.height = 1;
        return { type: blob.type, width, height, base, clear };
      })()`);
      assert.equal(result.type, 'image/png');
      assert.equal(result.width, 520);
      assert.equal(result.height, 260);
      assert.deepEqual(result.base, [34, 68, 102, 255]);
      assert.deepEqual(result.clear, [0, 0, 0, 0]);
    },
  },
  {
    name: 'PNG export uses native CompressionStream and preserves exact pixels',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(300, 270, '00000000');
        const context = activeLayer().canvas.getContext('2d');
        context.fillStyle = '#4a90d8';
        context.fillRect(12, 17, 40, 30);
        if (typeof CompressionStream !== 'function') throw new Error('CompressionStream is required in current Chromium.');
        const blob = await window.__testWritePngBlob();
        const bitmap = await createImageBitmap(blob);
        const scratch = document.createElement('canvas');
        scratch.width = bitmap.width;
        scratch.height = bitmap.height;
        const scratchContext = scratch.getContext('2d');
        scratchContext.drawImage(bitmap, 0, 0);
        const painted = Array.from(scratchContext.getImageData(20, 20, 1, 1).data);
        const clear = Array.from(scratchContext.getImageData(100, 100, 1, 1).data);
        const width = bitmap.width;
        const height = bitmap.height;
        bitmap.close?.();
        scratch.width = 1;
        scratch.height = 1;
        return { type: blob.type, size: blob.size, width, height, painted, clear };
      })()`);
      assert.equal(result.type, 'image/png');
      assert.equal(result.width, 300);
      assert.equal(result.height, 270);
      assert.deepEqual(result.painted, [74, 144, 216, 255]);
      assert.deepEqual(result.clear, [0, 0, 0, 0]);
      assert.ok(result.size > 32);
    },
  },
  {
    freshPage: true,
    name: 'PNG save writes a valid flattened image through the native file picker stream',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(8, 8, '00000000');
        const context = activeLayer().canvas.getContext('2d');
        context.fillStyle = '#4a90d8';
        context.fillRect(1, 1, 3, 3);
        const originalOnTestFileSaved = onTestFileSaved;
        const originalError = showOperationError;
        let saved = null;
        const errors = [];
        onTestFileSaved = (blob, filename) => { saved = { blob, filename }; };
        showOperationError = message => errors.push(message);
        try { await saveCanvas(); }
        finally {
          onTestFileSaved = originalOnTestFileSaved;
          showOperationError = originalError;
        }
        const signature = saved ? Array.from(new Uint8Array(await saved.blob.slice(0, 8).arrayBuffer())) : null;
        const bitmap = saved ? await createImageBitmap(saved.blob) : null;
        const dimensions = bitmap ? [bitmap.width, bitmap.height] : null;
        const pixel = bitmap ? (() => {
          const canvas = document.createElement('canvas');
          canvas.width = bitmap.width; canvas.height = bitmap.height;
          const ctx = canvas.getContext('2d'); ctx.drawImage(bitmap, 0, 0);
          const data = Array.from(ctx.getImageData(2, 2, 1, 1).data);
          canvas.width = 1; canvas.height = 1;
          return data;
        })() : null;
        bitmap?.close?.();
        return { filename: saved?.filename || null, signature, dimensions, pixel, errors, saving: savingProject };
      })()`);
      assert.equal(result.filename, 'canvas.png');
      assert.deepEqual(result.signature, [137, 80, 78, 71, 13, 10, 26, 10]);
      assert.deepEqual(result.dimensions, [8, 8]);
      assert.deepEqual(result.pixel, [74, 144, 216, 255]);
      assert.deepEqual(result.errors, []);
      assert.equal(result.saving, false);
    },
  },
  {
    name: 'PNG adaptive scanline filters preserve pixels and encode smooth gradients efficiently',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(512, 128, '00000000');
        const source = document.createElement('canvas');
        source.width = 512; source.height = 128;
        const context = source.getContext('2d');
        const gradient = context.createLinearGradient(0, 0, 512, 128);
        gradient.addColorStop(0, '#102030');
        gradient.addColorStop(0.5, '#80a0c0');
        gradient.addColorStop(1, '#f0d0b0');
        context.fillStyle = gradient;
        context.fillRect(0, 0, 512, 128);
        activeLayer().canvas.getContext('2d').drawImage(source, 0, 0);
        source.width = 1; source.height = 1;
        const blob = await window.__testWritePngBlob();
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const idat = [];
        let offset = 8;
        while (offset + 12 <= bytes.length) {
          const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, false);
          const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
          if (type === 'IDAT') idat.push(bytes.slice(offset + 8, offset + 8 + length));
          offset += length + 12;
          if (type === 'IEND') break;
        }
        const compressed = new Blob(idat);
        const decompressed = new Uint8Array(await new Response(compressed.stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
        const scanlineLength = 512 * 4 + 1;
        const filters = Array.from({ length: 128 }, (_, y) => decompressed[y * scanlineLength]);
        const bitmap = await createImageBitmap(blob);
        const sample = document.createElement('canvas');
        sample.width = bitmap.width; sample.height = bitmap.height;
        const sampleContext = sample.getContext('2d'); sampleContext.drawImage(bitmap, 0, 0);
        const pixel = Array.from(sampleContext.getImageData(256, 64, 1, 1).data);
        bitmap.close?.(); sample.width = 1; sample.height = 1;
        return { filterTypes: [...new Set(filters)].sort(), invalidFilters: filters.filter(value => value > 4).length,
          rawLength: decompressed.length, expectedLength: scanlineLength * 128, pixel, size: blob.size };
      })()`);
      assert.deepEqual(result.filterTypes.length > 1, true);
      assert.equal(result.invalidFilters, 0);
      assert.equal(result.rawLength, result.expectedLength);
      assert.deepEqual(result.pixel, [128, 160, 191, 255]);
      assert.ok(result.size > 100);
    },
  },  {
    name: 'pagehide cancels an active pixel operation and pageshow releases its state',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const operation = beginPixelOperation();
        const wasActive = pixelOperationPending && activePixelOperation === operation;
        window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
        let cancellationName = null;
        try { operation.throwIfCancelled(); }
        catch (error) { cancellationName = error.name; }
        const remainsPendingUntilRestore = pixelOperationPending;
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        const cleared = !pixelOperationPending && activePixelOperation === null;
        const resumed = beginPixelOperation();
        endPixelOperation(resumed);
        return { wasActive, cancellationName, remainsPendingUntilRestore, cleared, pending: pixelOperationPending };
      })()`);
      assert.equal(result.wasActive, true);
      assert.equal(result.cancellationName, 'AbortError');
      assert.equal(result.remainsPendingUntilRestore, true);
      assert.equal(result.cleared, true);
      assert.equal(result.pending, false);
    },
  },
  {
    freshPage: true,
    name: 'tile coordinate keys remain exact near the safe-integer boundary',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const tx = Number.MAX_SAFE_INTEGER - 11;
        const ty = Number.MAX_SAFE_INTEGER - 29;
        const key = historyTileKey(tx, ty);
        return { key, parsed: parseHistoryTileKey(key) };
      })()`);
      assert.equal(result.key, '9007199254740980:9007199254740962');
      assert.deepEqual(result.parsed, { tx: 9007199254740980, ty: 9007199254740962 });
    },
  },
  {
    freshPage: true,
    name: 'layer stack virtualization maintains logical navigation beyond the physical scroll window',
    run: async browser => {
      const layersOpen = await browser.evaluate(`document.querySelector('#layersPanel').classList.contains('open')`);
      if (!layersOpen) await browser.click('[data-act="toggleLayers"]');
      const result = await browser.evaluate(`(() => {
        const originalLayers = state.layers;
        const originalActive = state.activeLayerIndex;
        const rowHeight = layerListRowHeight();
        const count = Math.ceil(9000000 / rowHeight) + 500;
        const shared = createLayerSurface(1, 1);
        state.layers = Array.from({ length: count }, (_, index) => ({ name: 'Layer ' + index, visible: true, canvas: shared }));
        state.activeLayerIndex = count - 1;
        updateLayerList();
        const targetIndex = Math.floor(count / 2);
        focusLayerItem(targetIndex);
        const list = document.querySelector('#layerList');
        const row = list.querySelector('[data-layer-index="' + targetIndex + '"]');
        const firstLogical = layerListLogicalScrollTop;
        const firstPhysical = list.scrollTop;
        list.scrollTop = Math.min(list.scrollHeight - list.clientHeight, list.scrollTop + 1500000);
        list.dispatchEvent(new Event('scroll'));
        const secondLogical = layerListLogicalScrollTop;
        const secondPhysical = list.scrollTop;
        const bounded = secondPhysical <= LAYER_LIST_PHYSICAL_HEIGHT && layerListLogicalScrollTop <= (count * rowHeight - list.clientHeight);
        state.layers = originalLayers;
        state.activeLayerIndex = originalActive;
        layerListLogicalScrollTop = 0;
        layerListLastPhysicalScrollTop = 0;
        updateLayerList();
        return { count, scrollHeight: list.scrollHeight, rowPresent: !!row, firstLogical, firstPhysical, secondLogical, secondPhysical, bounded, renderedRows: list.querySelectorAll('.layerItem').length };
      })()`);
      assert.ok(result.count * 1 > 300000);
      assert.ok(result.scrollHeight <= 8000000);
      assert.equal(result.rowPresent, true);
      assert.ok(result.firstLogical > 0);
      assert.ok(result.secondLogical > result.firstLogical);
      assert.ok(result.bounded);
      assert.ok(result.renderedRows < 100);
    },
  },
  {
    name: 'view transforms reject scales whose inverse screen coordinates overflow',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        state.view = { x: 0, y: 0, scale: 1 };
        return {
          unusable: isUsableViewTransform(Number.MIN_VALUE, 0, 0),
          usable: isUsableViewTransform(1, 0, 0),
          inverse: scrToCanvas(1, 1),
        };
      })()`);
      assert.equal(result.unusable, false);
      assert.equal(result.usable, true);
      assert.ok(Number.isFinite(result.inverse.x));
      assert.ok(Number.isFinite(result.inverse.y));
    },
  },
  {
    name: 'large rectangular mask operations stay proportional to their perimeter and preserve exact counts',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const mask = createPackedMask(100000, 100000);
        const selected = maskSetRect(mask, 1, 1, 99999, 99999);
        mask.count = selected;
        const interior = maskHas(mask, 50000 * 100000 + 50000);
        const edges = [maskHas(mask, 0), maskHas(mask, 99999), maskHas(mask, 99999 * 100000)];
        const afterSubtract = maskUpdateRect(mask, 0, 0, 100000, 100000, 'subtract');
        const empty = mask.full === false && mask.tiles.size === 0 && countMask(mask, 10000000000) === 0;
        const afterInvert = maskUpdateRect(mask, 0, 0, 100000, 100000, 'invert');
        const full = mask.full === true && mask.tiles.size === 0 && countMask(mask, 10000000000) === 10000000000;
        return { selected, tileOverrides: selected >= 0 ? mask.tiles.size : -1, interior, edges, afterSubtract, empty, afterInvert, full };
      })()`);
      assert.equal(result.selected, 99998 * 99998);
      assert.ok(result.tileOverrides < 2000);
      assert.equal(result.interior, true);
      assert.deepEqual(result.edges, [false, false, false]);
      assert.equal(result.afterSubtract, -99998 * 99998);
      assert.equal(result.empty, true);
      assert.equal(result.afterInvert, 10000000000);
      assert.equal(result.full, true);
    },
  },
  {
    name: 'partial rectangle updates calculate exact deltas against full sparse masks',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const mask = createPackedMask(100000, 100000);
        mask.count = maskSetRect(mask, 0, 0, 100000, 100000);
        const removeDelta = maskUpdateRect(mask, 256, 256, 512, 512, 'subtract');
        mask.count += removeDelta;
        const removed = [mask.count, maskHas(mask, 256 * 100000 + 256), maskHas(mask, 255 * 100000 + 255)];
        const addDelta = maskUpdateRect(mask, 256, 256, 512, 512, 'add');
        mask.count += addDelta;
        const added = [mask.count, maskHas(mask, 256 * 100000 + 256)];
        const invertDelta = maskUpdateRect(mask, 256, 256, 512, 512, 'invert');
        mask.count += invertDelta;
        return { removeDelta, removed, addDelta, added, invertDelta, inverted: [mask.count, maskHas(mask, 256 * 100000 + 256)] };
      })()`);
      assert.equal(result.removeDelta, -65536);
      assert.deepEqual(result.removed, [9999934464, false, true]);
      assert.equal(result.addDelta, 65536);
      assert.deepEqual(result.added, [10000000000, true]);
      assert.equal(result.invertDelta, -65536);
      assert.deepEqual(result.inverted, [9999934464, false]);
    },
  },
  {
    name: 'canvas and floating resize preserve full sparse masks without visiting every pixel',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const mask = createPackedMask(100000, 100000);
        mask.count = maskSetRect(mask, 0, 0, 100000, 100000);
        const selection = { type: 'mask', ...mask };
        const resizedCanvas = resizeCanvasSelection(selection, { w: 50000, h: 50000, offX: 0, offY: 0 });
        const resizedFloating = resizeFloatingMaskNearest(mask, 50000, 50000);
        return {
          source: [mask.sparse, mask.full, mask.tiles.size, mask.count],
          canvas: [resizedCanvas?.sparse, resizedCanvas?.full, resizedCanvas?.tiles?.size, resizedCanvas?.count],
          floating: [resizedFloating?.sparse, resizedFloating?.full, resizedFloating?.tiles?.size, resizedFloating?.count],
        };
      })()`);
      assert.deepEqual(result.source, [true, true, 0, 10000000000]);
      assert.deepEqual(result.canvas, [true, true, 0, 2500000000]);
      assert.deepEqual(result.floating, [true, true, 0, 2500000000]);
    },
  },
  {
    name: 'floating resize maps a single sparse pixel without scanning the document area',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const width = 100000;
        const height = 100000;
        const sourceX = 90000;
        const sourceY = 70002;
        const mask = createPackedMask(width, height);
        maskSetRange(mask, sourceY * width + sourceX, sourceY * width + sourceX + 1, true);
        mask.count = 1;
        mask.bounds = { x: sourceX, y: sourceY, w: 1, h: 1 };
        const resized = resizeFloatingMaskNearest(mask, 50000, 50000);
        const targetX = 45000;
        const targetY = 35001;
        return {
          sparse: resized?.sparse,
          count: resized?.count,
          tiles: resized?.tiles?.size,
          bounds: resized?.bounds,
          selected: maskHas(resized, targetY * 50000 + targetX),
          adjacent: maskHas(resized, targetY * 50000 + targetX + 1),
        };
      })()`);
      assert.equal(result.sparse, true);
      assert.equal(result.count, 1);
      assert.equal(result.tiles, 1);
      assert.deepEqual(result.bounds, { x: 45000, y: 35001, w: 1, h: 1 });
      assert.equal(result.selected, true);
      assert.equal(result.adjacent, false);
    },
  },
  {
    name: 'full sparse masks report exact bounds after excluding document edges',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const width = 100000;
        const height = 100000;
        const mask = createPackedMask(width, height);
        mask.full = true;
        mask.count = width * height;
        mask.count += maskUpdateRect(mask, 0, 0, width, 1, 'subtract');
        mask.count += maskUpdateRect(mask, 0, 0, 1, height, 'subtract');
        const bounds = getMaskBounds(mask);
        return {
          sparse: mask.sparse,
          count: mask.count,
          bounds,
          excludedTop: maskHas(mask, 0),
          excludedLeft: maskHas(mask, width),
          included: maskHas(mask, width + 1),
        };
      })()`);
      assert.equal(result.sparse, true);
      assert.equal(result.count, 9999800001);
      assert.deepEqual(result.bounds, { x: 1, y: 1, w: 99999, h: 99999 });
      assert.equal(result.excludedTop, false);
      assert.equal(result.excludedLeft, false);
      assert.equal(result.included, true);
    },
  },
  {
    freshPage: true,
    name: 'very large sparse wand selections use tiled masks and survive history snapshots',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(100000, 100000, '00000000');
        setTool('wand');
        const success = await doWandAsync(0, 0, true);
        const selection = state.selection;
        const clone = cloneMask(selection);
        const index = 50000 * 100000 + 50000;
        maskSetRange(clone, index, index + 1, false);
        clone.bounds = null;
        const spans = [];
        forEachMaskRowSpan(clone, 49999, 50000, 3, 1, true, (row, start, end) => spans.push([row, start, end]));
        const maskResult = {
          sparse: selection?.sparse === true,
          full: selection?.full === true,
          denseBytes: selection?.data?.byteLength || 0,
          tileOverrides: selection?.tiles?.size,
          count: selection?.count,
          changedPixel: maskHas(clone, index),
          adjacentPixel: maskHas(clone, index - 1),
          cloneCount: countMask(clone, 10000000000),
          cloneTileOverrides: clone.tiles.size,
          spans,
        };
        undo();
        const clearedByUndo = state.selection === null;
        redo();
        return {
          success,
          maskResult,
          clearedByUndo,
          restoredByRedo: state.selection?.sparse === true && state.selection?.full === true && state.selection?.count === 10000000000,
        };
      })()`);
      assert.equal(result.success, true);
      assert.deepEqual(result.maskResult, {
        sparse: true,
        full: true,
        denseBytes: 0,
        tileOverrides: 0,
        count: 10000000000,
        changedPixel: false,
        adjacentPixel: true,
        cloneCount: 9999999999,
        cloneTileOverrides: 1,
        spans: [[0, 0, 1], [0, 2, 3]],
      });
      assert.equal(result.clearedByUndo, true);
      assert.equal(result.restoredByRedo, true);
    },
  },
  {
    name: 'application selection helpers retain exact BigInt counts and sparse coordinates on enormous masks',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const width = 100000000;
        const height = 100000000;
        const mask = createPackedMask(width, height);
        const total = maskSetRect(mask, 0, 0, width, height);
        mask.count = total;
        mask.bounds = { x: 0, y: 0, w: width, h: height };
        const removed = maskUpdateRect(mask, width - 1, height - 1, width, height, 'subtract');
        mask.count = addMaskCounts(mask.count, removed);
        mask.bounds = null;
        const spans = [];
        forEachMaskRowSpan(mask, width - 2, height - 1, 2, 1, true, (row, start, end) => spans.push([row, start, end]));
        const clone = cloneMask(mask);
        return {
          totalType: typeof total,
          total: String(total),
          removed,
          countType: typeof mask.count,
          count: String(countMask(mask)),
          excluded: maskHasAt(mask, width - 1, height - 1),
          included: maskHasAt(mask, width - 2, height - 1),
          cloneCount: String(clone.count),
          cloneExcluded: maskHasAt(clone, width - 1, height - 1),
          spans,
          tileOverrides: mask.tiles.size,
        };
      })()`);
      assert.deepEqual(result, {
        totalType: 'bigint',
        total: '10000000000000000',
        removed: -1,
        countType: 'bigint',
        count: '9999999999999999',
        excluded: false,
        included: true,
        cloneCount: '9999999999999999',
        cloneExcluded: false,
        spans: [[0, 0, 1]],
        tileOverrides: 1,
      });
    },
  },
  {
    name: 'extreme zoom-out samples a continuous layer image without exposing internal tile boundaries',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const width = 8192;
        const height = 8192;
        const buildSurface = () => {
          const surface = createLayerSurface(width, height);
          for (let ty = 0; ty < height / 256; ty++) {
            for (let tx = 0; tx < width / 256; tx++) surface.setSolidTile(tx, ty, [224, 32, 32, 255], false);
          }
          return surface;
        };
        const samples = [];
        for (const layerCount of [1, 3]) {
          const red = buildSurface();
          const layers = [{ name: 'Red', visible: true, canvas: red }];
          for (let index = 1; index < layerCount; index++) {
            layers.push({ name: 'Empty ' + index, visible: true, canvas: createLayerSurface(width, height) });
          }
          state.canvasW = width;
          state.canvasH = height;
          state.layers = layers;
          state.activeLayerIndex = 0;
          state.selection = null;
          state.floating = null;
          state.gridEnabled = false;
          state.view = { x: 100, y: 100, scale: 0.0015 };
          invalidateCompositeCache();
          drawBase();
          const image = viewCtx.getImageData(0, 0, viewCanvas.width, viewCanvas.height);
          let wrong = 0;
          for (let y = 100; y < 112; y++) {
            for (let x = 100; x < 112; x++) {
              const offset = (y * image.width + x) * 4;
              if (image.data[offset] !== 224 || image.data[offset + 1] !== 32 || image.data[offset + 2] !== 32 || image.data[offset + 3] !== 255) wrong++;
            }
          }
          samples.push({ layerCount, wrong, cacheTiles: compositeViewTiles.size });
        }
        return samples;
      })()`);
      assert.equal(result.length, 2);
      for (const sample of result) {
        assert.equal(sample.wrong, 0, `internal seams appeared with ${sample.layerCount} visible layer(s)`);
        assert.ok(sample.cacheTiles > 0);
      }
    },
  },
  {
    freshPage: true,
    name: 'partial composite redraws evict least-recently-used offscreen tiles within a bounded cache',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const tileCount = 261;
        const width = tileCount * COMPOSITE_VIEW_TILE_SIZE;
        initCanvas(width, COMPOSITE_VIEW_TILE_SIZE, '204060FF');
        invalidateCompositeCache();
        const buildTile = tx => buildCompositeViewTiles(
          0, 0, 1, width, COMPOSITE_VIEW_TILE_SIZE, 0, 0,
          { x: tx * COMPOSITE_VIEW_TILE_SIZE, y: 0, w: COMPOSITE_VIEW_TILE_SIZE, h: COMPOSITE_VIEW_TILE_SIZE },
          true,
        );
        const getStats = () => ({
          tileCount: compositeViewTiles.size,
          bytes: compositeViewCacheBytes,
          maxBytes: COMPOSITE_VIEW_CACHE_MAX_BYTES,
          maxTiles: COMPOSITE_VIEW_CACHE_MAX_TILES,
        });
        for (let tx = 0; tx < 260; tx++) buildTile(tx);

        const initial = getStats();
        const firstLod = [...compositeViewTiles.keys()][0].split(':')[0];
        const cacheKey = tx => firstLod + ':' + tx + ':0';
        buildTile(4);
        buildTile(260);
        const afterEviction = getStats();
        const refreshedTileKept = compositeViewTiles.has(cacheKey(4));
        const leastRecentTileEvicted = !compositeViewTiles.has(cacheKey(5));

        buildTile(5);
        const afterReload = getStats();
        const reloadedTileKept = compositeViewTiles.has(cacheKey(5));
        const nextLeastRecentTileEvicted = !compositeViewTiles.has(cacheKey(6));
        const restoredPixel = [...compositeViewTiles.get(cacheKey(5)).getContext('2d').getImageData(0, 0, 1, 1).data];
        return {
          initial,
          afterEviction,
          afterReload,
          refreshedTileKept,
          leastRecentTileEvicted,
          reloadedTileKept,
          nextLeastRecentTileEvicted,
          restoredPixel,
        };
      })()`);
      assert.equal(result.initial.tileCount, 256);
      assert.equal(result.initial.bytes, result.initial.maxBytes);
      assert.equal(result.afterEviction.tileCount, 256);
      assert.ok(result.afterEviction.bytes <= result.afterEviction.maxBytes);
      assert.equal(result.refreshedTileKept, true);
      assert.equal(result.leastRecentTileEvicted, true);
      assert.equal(result.afterReload.tileCount, 256);
      assert.ok(result.afterReload.bytes <= result.afterReload.maxBytes);
      assert.equal(result.reloadedTileKept, true);
      assert.equal(result.nextLeastRecentTileEvicted, true);
      assert.deepEqual(result.restoredPixel, [32, 64, 96, 255]);
    },
  },
  {
    name: 'extreme zoom-out reads only bounded source scanlines from raster tiles',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const width = 2048;
        const height = 2048;
        const surface = createLayerSurface(width, height);
        const reads = [];
        for (let ty = 0; ty < height / 256; ty++) {
          for (let tx = 0; tx < width / 256; tx++) {
            const tile = surface.getTile(tx, ty, true);
            const context = tile.canvas.getContext('2d', { willReadFrequently: true });
            context.fillStyle = '#e02020';
            context.fillRect(0, 0, tile.width, tile.height);
            tile.solidColor = null;
            const original = context.getImageData.bind(context);
            context.getImageData = (...args) => {
              reads.push([args[2], args[3]]);
              return original(...args);
            };
          }
        }
        state.canvasW = width;
        state.canvasH = height;
        state.layers = [{ name: 'Raster', visible: true, canvas: surface }];
        state.activeLayerIndex = 0;
        state.selection = null;
        state.floating = null;
        state.gridEnabled = false;
        state.view = { x: 100, y: 100, scale: 0.0015 };
        invalidateCompositeCache();
        drawBase();
        const image = viewCtx.getImageData(0, 0, viewCanvas.width, viewCanvas.height);
        let wrong = 0;
        for (let y = 100; y < 103; y++) {
          for (let x = 100; x < 103; x++) {
            const offset = (y * image.width + x) * 4;
            if (image.data[offset] !== 224 || image.data[offset + 1] !== 32 || image.data[offset + 2] !== 32 || image.data[offset + 3] !== 255) wrong++;
          }
        }
        return { wrong, reads, readCount: reads.length };
      })()`);
      assert.equal(result.wrong, 0);
      assert.ok(result.readCount > 0);
      assert.ok(result.reads.every(([width, height]) => width === 256 && height === 1), 'raster tile sampling must retain only one source scanline per tile');
    },
  },
  {
    name: 'scaled tiled layers render without visible seams at fractional zoom and device scales',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const width = 1536;
        const height = 1024;
        const scales = [0.23, 0.37, 0.43, 0.73, 0.997, 1.003, 1.17, 1.65, 2.25];
        const deviceScales = [1, 1.25, 1.5, 2];
        const failures = [];
        const originalDpr = DPR;
        for (const deviceScale of deviceScales) {
          viewCanvas.width = Math.max(1, Math.round(viewW * deviceScale));
          viewCanvas.height = Math.max(1, Math.round(viewH * deviceScale));
          overlayCanvas.width = viewCanvas.width;
          overlayCanvas.height = viewCanvas.height;
          DPR = deviceScale;
          DPRX = viewCanvas.width / viewW;
          DPRY = viewCanvas.height / viewH;
          for (const mode of ['solid', 'canvas', 'two-layer', 'composite']) {
            for (const scale of scales) {
              const surface = createLayerSurface(width, height);
              const surfaceContext = surface.getContext('2d');
              surfaceContext.fillStyle = '#e02020';
              surfaceContext.fillRect(0, 0, width, height);
              if (mode !== 'solid') {
                for (const tile of surface.tileEntries()) {
                  const tileContext = tile.canvas.getContext('2d');
                  tileContext.fillStyle = '#e02020';
                  tileContext.fillRect(0, 0, tile.width, tile.height);
                  tile.solidColor = null;
                }
              }
              const layers = [{ name: 'Base', visible: true, canvas: surface }];
              if (mode === 'two-layer' || mode === 'composite') {
                layers.push({ name: 'Empty 1', visible: true, canvas: createLayerSurface(width, height) });
              }
              if (mode === 'composite') layers.push({ name: 'Empty 2', visible: true, canvas: createLayerSurface(width, height) });
              state.canvasW = width;
              state.canvasH = height;
              state.layers = layers;
              state.activeLayerIndex = 0;
              state.selection = null;
              state.floating = null;
              state.gridEnabled = false;
              canvasResizePreview = null;
              state.view = { x: 23.37, y: 13.19, scale };
              invalidateCompositeCache();
              drawBase();
              if (!compositeViewTiles.size) failures.push({ mode, scale, deviceScale, issue: 'viewport composite cache was bypassed' });
              const image = viewCtx.getImageData(0, 0, viewCanvas.width, viewCanvas.height);
              const pixel = (x, y) => {
                if (x < 0 || y < 0 || x >= image.width || y >= image.height) return null;
                const index = (y * image.width + x) * 4;
                return [image.data[index], image.data[index + 1], image.data[index + 2], image.data[index + 3]];
              };
              const isPaint = value => value && value[0] === 224 && value[1] === 32 && value[2] === 32 && value[3] === 255;
              for (let tileX = 1; tileX < width / 256; tileX++) {
                const edge = Math.round((state.view.x + tileX * 256 * scale) * DPRX);
                if (edge < 2 || edge >= image.width - 2) continue;
                for (let documentY = 40; documentY < Math.min(height - 40, (viewH - state.view.y) / scale - 20); documentY += 67) {
                  const screenY = Math.floor((state.view.y + documentY * scale) * DPRY);
                  for (let offset = -1; offset <= 1; offset++) {
                    if (!isPaint(pixel(edge + offset, screenY))) failures.push({ mode, scale, deviceScale, axis: 'x', edge, offset, screenY, pixel: pixel(edge + offset, screenY) });
                  }
                }
              }
              for (let tileY = 1; tileY < height / 256; tileY++) {
                const edge = Math.round((state.view.y + tileY * 256 * scale) * DPRY);
                if (edge < 2 || edge >= image.height - 2) continue;
                for (let documentX = 40; documentX < Math.min(width - 40, (viewW - state.view.x) / scale - 20); documentX += 67) {
                  const screenX = Math.floor((state.view.x + documentX * scale) * DPRX);
                  for (let offset = -1; offset <= 1; offset++) {
                    if (!isPaint(pixel(screenX, edge + offset))) failures.push({ mode, scale, deviceScale, axis: 'y', edge, offset, screenX, pixel: pixel(screenX, edge + offset) });
                  }
                }
              }
            }
          }
          const previewSurface = createLayerSurface(width, height);
          const previewContext = previewSurface.getContext('2d');
          previewContext.fillStyle = '#e02020';
          previewContext.fillRect(0, 0, width, height);
          state.canvasW = width;
          state.canvasH = height;
          state.layers = [{ name: 'Preview', visible: true, canvas: previewSurface }];
          state.activeLayerIndex = 0;
          state.selection = null;
          state.floating = null;
          state.gridEnabled = false;
          state.view = { x: 23.37, y: 13.19, scale: 0.73 };
          canvasResizePreview = { w: width, h: height, offX: 17, offY: 9 };
          invalidateCompositeCache();
          drawBase();
          if (!compositeViewTiles.size) failures.push({ deviceScale, issue: 'canvas resize preview bypassed viewport composition' });
          const previewImage = viewCtx.getImageData(0, 0, viewCanvas.width, viewCanvas.height);
          for (let tileX = 1; tileX < width / 256; tileX++) {
            const edge = Math.round((state.view.x + (tileX * 256 - 17) * state.view.scale) * DPRX);
            if (edge < 2 || edge >= previewImage.width - 2) continue;
            const sampleY = Math.floor((state.view.y + 300 * state.view.scale) * DPRY);
            for (let offset = -1; offset <= 1; offset++) {
              const index = (sampleY * previewImage.width + edge + offset) * 4;
              if (previewImage.data[index] !== 224 || previewImage.data[index + 1] !== 32 || previewImage.data[index + 2] !== 32 || previewImage.data[index + 3] !== 255) {
                failures.push({ deviceScale, issue: 'resize preview tile seam', edge, offset });
              }
            }
          }
          const expandedSurface = createLayerSurface(400, 200);
          const expandedContext = expandedSurface.getContext('2d');
          expandedContext.fillStyle = '#e02020';
          expandedContext.fillRect(0, 0, 400, 200);
          state.canvasW = 400;
          state.canvasH = 200;
          state.layers = [{ name: 'Expanded preview', visible: true, canvas: expandedSurface }];
          state.activeLayerIndex = 0;
          state.selection = null;
          state.floating = null;
          state.gridEnabled = false;
          state.view = { x: 20, y: 20, scale: 1 };
          canvasResizePreview = { w: 800, h: 200, offX: -400, offY: 0 };
          invalidateCompositeCache();
          drawBase();
          const westExpansionPixel = Array.from(viewCtx.getImageData(Math.round(620 * DPRX), Math.round(70 * DPRY), 1, 1).data);
          if (westExpansionPixel.join(',') !== '224,32,32,255') failures.push({ issue: 'left expansion clipped shifted source content', pixel: westExpansionPixel });
          canvasResizePreview = { w: 400, h: 400, offX: 0, offY: -200 };
          invalidateCompositeCache();
          drawBase();
          const northExpansionPixel = Array.from(viewCtx.getImageData(Math.round(70 * DPRX), Math.round(320 * DPRY), 1, 1).data);
          if (northExpansionPixel.join(',') !== '224,32,32,255') failures.push({ issue: 'top expansion clipped shifted source content', pixel: northExpansionPixel });
          canvasResizePreview = null;
        }
        DPR = originalDpr;
        resizeView();
        invalidateCompositeCache();
        return failures;
      })()`);
      assert.deepEqual(result, []);
    },
  },

  {
    name: 'composite viewport build abandons and releases in-progress tiles when transient caches are cleared during allocation or drawing',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const createSource = () => {
          const source = document.createElement('canvas');
          source.width = 512;
          source.height = 256;
          const context = source.getContext('2d');
          context.fillStyle = '#e02020';
          context.fillRect(0, 0, 256, 256);
          context.fillStyle = '#2040e0';
          context.fillRect(256, 0, 256, 256);
          return source;
        };
        const configure = source => {
          state.canvasW = 512;
          state.canvasH = 256;
          state.layers = [{ name: 'Composite source', visible: true, canvas: source }];
          state.activeLayerIndex = 0;
          state.selection = null;
          state.floating = null;
          state.gridEnabled = false;
          state.view = { x: 0, y: 0, scale: 1 };
          invalidateCompositeCache();
        };
        const build = () => buildCompositeViewTiles(
          0, 0, 1, 512, 256, 0, 0, { x: 0, y: 0, w: 512, h: 256 }, false,
        );
        const inspectRetry = () => {
          const tiles = build();
          return {
            count: tiles?.length ?? -1,
            cacheCount: compositeViewTiles.size,
            dimensions: tiles?.map(tile => [tile.canvas.width, tile.canvas.height]) ?? [],
            pixels: tiles?.map(tile => Array.from(tile.canvas.getContext('2d').getImageData(0, 0, 1, 1).data)) ?? [],
          };
        };

        configure(createSource());
        const nativeDrawImage = CanvasRenderingContext2D.prototype.drawImage;
        const drawCanvases = [];
        let drawCount = 0;
        let drawBuild;
        CanvasRenderingContext2D.prototype.drawImage = function(...args) {
          if (args[0] instanceof HTMLCanvasElement && args[0].width === 512 && args[0].height === 256) {
            drawCount++;
            drawCanvases.push(this.canvas);
          }
          const value = nativeDrawImage.apply(this, args);
          if (drawCount === 2) releaseTransientCanvasCaches();
          return value;
        };
        try {
          drawBuild = build();
        } finally {
          CanvasRenderingContext2D.prototype.drawImage = nativeDrawImage;
        }
        const afterDrawInvalidation = {
          returnedNull: drawBuild === null,
          drawCount,
          cacheCount: compositeViewTiles.size,
          dimensions: drawCanvases.map(canvas => [canvas.width, canvas.height]),
        };
        const drawRetry = inspectRetry();

        configure(createSource());
        const nativeCreateElement = document.createElement;
        const allocationCanvases = [];
        let allocationBuild;
        document.createElement = function(name, ...args) {
          const element = nativeCreateElement.call(this, name, ...args);
          if (String(name).toLowerCase() === 'canvas') {
            allocationCanvases.push(element);
            if (allocationCanvases.length === 2) releaseTransientCanvasCaches();
          }
          return element;
        };
        try {
          allocationBuild = build();
        } finally {
          document.createElement = nativeCreateElement;
        }
        const afterAllocationInvalidation = {
          returnedNull: allocationBuild === null,
          allocationCount: allocationCanvases.length,
          cacheCount: compositeViewTiles.size,
          dimensions: allocationCanvases.map(canvas => [canvas.width, canvas.height]),
        };
        const allocationRetry = inspectRetry();
        return { afterDrawInvalidation, drawRetry, afterAllocationInvalidation, allocationRetry };
      })()`);
      assert.deepEqual(result.afterDrawInvalidation, {
        returnedNull: true,
        drawCount: 2,
        cacheCount: 0,
        dimensions: [[1, 1], [1, 1]],
      });
      assert.deepEqual(result.drawRetry, {
        count: 2,
        cacheCount: 2,
        dimensions: [[256, 256], [256, 256]],
        pixels: [[224, 32, 32, 255], [32, 64, 224, 255]],
      });
      assert.deepEqual(result.afterAllocationInvalidation, {
        returnedNull: true,
        allocationCount: 2,
        cacheCount: 0,
        dimensions: [[1, 1], [1, 1]],
      });
      assert.deepEqual(result.allocationRetry, {
        count: 2,
        cacheCount: 2,
        dimensions: [[256, 256], [256, 256]],
        pixels: [[224, 32, 32, 255], [32, 64, 224, 255]],
      });
    },
  },
  {
    name: 'single-layer viewport cache invalidation updates edits that cross storage tile boundaries',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const width = 1024;
        const height = 768;
        const surface = createLayerSurface(width, height);
        const context = surface.getContext('2d');
        context.fillStyle = '#e02020';
        context.fillRect(0, 0, width, height);
        state.canvasW = width;
        state.canvasH = height;
        state.layers = [{ name: 'Base', visible: true, canvas: surface }];
        state.activeLayerIndex = 0;
        state.selection = null;
        state.floating = null;
        state.gridEnabled = false;
        canvasResizePreview = null;
        state.view = { x: 18.25, y: 12.75, scale: 0.83 };
        invalidateCompositeCache();
        drawBase();
        const cacheBefore = compositeViewTiles.size;
        context.fillStyle = '#20d060';
        context.fillRect(250, 240, 20, 32);
        invalidateCompositeRect({ x: 250, y: 240, w: 20, h: 32 });
        drawBase();
        const pixelAt = (x, y) => {
          const screenX = Math.floor((state.view.x + (x + 0.5) * state.view.scale) * DPRX);
          const screenY = Math.floor((state.view.y + (y + 0.5) * state.view.scale) * DPRY);
          return Array.from(viewCtx.getImageData(screenX, screenY, 1, 1).data);
        };
        return {
          cacheBefore,
          cacheAfter: compositeViewTiles.size,
          outside: pixelAt(240, 250),
          leftEdge: pixelAt(252, 250),
          beforeStorageEdge: pixelAt(255, 250),
          afterStorageEdge: pixelAt(256, 250),
          rightEdge: pixelAt(268, 250),
          outsideAfter: pixelAt(280, 250),
        };
      })()`);
      assert.ok(result.cacheBefore > 0);
      assert.ok(result.cacheAfter > 0);
      assert.deepEqual(result.outside, [224, 32, 32, 255]);
      for (const key of ['leftEdge', 'beforeStorageEdge', 'afterStorageEdge', 'rightEdge']) {
        assert.deepEqual(result[key], [32, 208, 96, 255], `${key} did not reflect the updated composite cache`);
      }
      assert.deepEqual(result.outsideAfter, [224, 32, 32, 255]);
    },
  },
  {
    name: 'large complex selection keeps its exact cached marching-ants contour without viewport rebuilds',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const mask = createPackedMask(600, 600);
        maskSetRect(mask, 50, 50, 550, 550);
        maskUpdateRect(mask, 250, 250, 350, 350, 'subtract');
        getMaskBounds(mask);
        state.selection = mask;
        state.floating = null;
        state.tool = 'wand';
        state.view = { x: 0, y: 0, scale: 1 };
        const draw = () => {
          overlayCtx.setTransform(DPRX, 0, 0, DPRY, 0, 0);
          overlayCtx.clearRect(0, 0, viewW, viewH);
          __paintTestSupport.drawSelection(overlayCtx);
        };
        draw();
        const cache = maskMarchingAntsCache;
        const started = performance.now();
        while (!cache?.ready && performance.now() - started < 15000) {
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
        draw();
        const image = overlayCtx.getImageData(0, 0, overlayCanvas.width, overlayCanvas.height);
        const alphaAt = (x, y) => {
          const px = Math.round(x * DPRX), py = Math.round(y * DPRY);
          if (px < 0 || py < 0 || px >= image.width || py >= image.height) return 0;
          return image.data[(py * image.width + px) * 4 + 3];
        };
        let holeEdgePixels = 0;
        let outerEdgePixels = 0;
        for (let y = 270; y < 330; y++) {
          for (let x = 249; x <= 251; x++) if (alphaAt(x, y)) holeEdgePixels++;
        }
        for (let y = 100; y < 500; y++) {
          for (let x = 49; x <= 51; x++) if (alphaAt(x, y)) outerEdgePixels++;
        }
        const sameCacheAfterPan = (() => {
          state.view.x = 1;
          state.view.scale = 0.5;
          draw();
          return maskMarchingAntsCache === cache;
        })();
        return {
          ready: !!cache?.ready,
          rowsProcessed: cache?.rowsProcessed || 0,
          segments: cache?.segments || 0,
          holeEdgePixels,
          outerEdgePixels,
          sameCacheAfterPan,
        };
      })() `);
      assert.equal(result.ready, true, 'the full outline must finish building asynchronously');
      assert.ok(result.rowsProcessed >= 500, 'the complete mask height must be processed');
      assert.ok(result.segments > 0, 'the outline cache must contain actual contour segments');
      assert.ok(result.holeEdgePixels > 20, 'the contour around an interior hole must be visible');
      assert.ok(result.outerEdgePixels > 20, 'the external selection contour must remain visible');
      assert.equal(result.sameCacheAfterPan, true, 'panning must reuse mask-space contour geometry');
    },
  },
  {
    name: 'sparse full-selection contours retain holes and do not scan the virtual document area',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const mask = createPackedMask(100000, 100000);
        mask.full = true;
        mask.bounds = { x: 0, y: 0, w: mask.w, h: mask.h };
        maskUpdateRect(mask, 250, 250, 350, 350, 'subtract');
        state.selection = mask;
        state.floating = null;
        state.tool = 'wand';
        state.view = { x: 0, y: 0, scale: 1 };
        __paintTestSupport.drawSelection(overlayCtx);
        const cache = maskMarchingAntsCache;
        const started = performance.now();
        while (!cache?.ready && performance.now() - started < 10000) {
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
        return {
          ready: !!cache?.ready,
          rowsProcessed: cache?.rowsProcessed || 0,
          segments: cache?.segments || 0,
          maskTiles: mask.tiles.size,
          bounds: mask.bounds,
        };
      })()`);
      assert.equal(result.ready, true);
      assert.ok(result.rowsProcessed <= 512, 'only override tile rows should be visited: ' + JSON.stringify(result));
      assert.ok(result.rowsProcessed > 0);
      assert.ok(result.segments > 0);
      assert.ok(result.maskTiles > 0);
      assert.deepEqual(result.bounds, { x: 0, y: 0, w: 100000, h: 100000 });
    },
  },
  {
    name: 'floating selection outline geometry is reused while translating and rotating the selection',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const mask = createPackedMask(600, 600);
        maskSetRect(mask, 50, 50, 550, 550);
        maskUpdateRect(mask, 250, 250, 350, 350, 'subtract');
        getMaskBounds(mask);
        const floating = { mask, x: 70, y: 80, w: 480, h: 420, angle: 0 };
        drawFloatingMaskEdges(overlayCtx, floating, 0, 0, 1);
        const cache = floatingMaskOutlineCache;
        const started = performance.now();
        while (!cache?.ready && performance.now() - started < 10000) {
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
        floating.x += 35;
        floating.y += 20;
        floating.angle = Math.PI / 7;
        drawFloatingMaskEdges(overlayCtx, floating, 0, 0, 1);
        return {
          ready: !!cache?.ready,
          sameCache: floatingMaskOutlineCache === cache,
          scaleX: cache?.scaleX,
          scaleY: cache?.scaleY,
        };
      })()`);
      assert.equal(result.ready, true);
      assert.equal(result.sameCache, true);
      assert.equal(result.scaleX, 0.8);
      assert.equal(result.scaleY, 0.7);
    },
  },

  {
    name: 'partial base redraw merges local changes and remains pixel-identical to a full viewport redraw',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(180, 160, '#cc2233');
        state.view.x = 80;
        state.view.y = 65;
        state.view.scale = 1.35;
        state.gridEnabled = true;
        state.gridSize = 10;
        renderBase();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

        const context = activeLayer().canvas.getContext('2d');
        context.fillStyle = '#00ff00';
        context.fillRect(0, 0, 7, 7);
        context.fillStyle = '#0000ff';
        context.fillRect(168, 148, 8, 8);
        context.fillStyle = '#ffff00';
        context.fillRect(40, 30, 12, 9);

        const drawCalls = [];
        const originalDrawBase = drawBase;
        drawBase = rect => {
          drawCalls.push(rect ? { ...rect } : null);
          return originalDrawBase(rect);
        };
        invalidateCompositeRect({ x: 0, y: 0, w: 7, h: 7 });
        invalidateCompositeRect({ x: 168, y: 148, w: 8, h: 8 });
        invalidateCompositeRect({ x: 40, y: 30, w: 12, h: 9 });
        invalidateCompositeRect({ x: 52, y: 30, w: 8, h: 9 });
        const queuedRects = pendingBaseRects.map(rect => ({ ...rect }));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        drawBase = originalDrawBase;
        const partialPixels = viewCtx.getImageData(0, 0, viewCanvas.width, viewCanvas.height).data;

        renderBase();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const fullPixels = viewCtx.getImageData(0, 0, viewCanvas.width, viewCanvas.height).data;
        let mismatches = 0;
        for (let index = 0; index < partialPixels.length; index++) {
          if (partialPixels[index] !== fullPixels[index]) mismatches++;
        }
        return {
          queuedRects,
          drawCalls,
          mismatches,
          viewportArea: viewW * viewH,
        };
      })()`);
      assert.deepEqual(result.queuedRects, [
        { x: 0, y: 0, w: 7, h: 7 },
        { x: 168, y: 148, w: 8, h: 8 },
        { x: 40, y: 30, w: 20, h: 9 },
      ]);
      assert.equal(result.drawCalls.length, 3);
      assert.ok(result.drawCalls.every(rect => rect && rect.w * rect.h < result.viewportArea * 0.1));
      assert.equal(result.mismatches, 0, 'Partial redraw must match the full viewport pixel-for-pixel.');
    },
  },
  {
    name: 'offscreen base invalidations skip viewport redraw but flush stale composite tiles before later panning',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        initCanvas(1024, 512, '#112233');
        state.view = { x: viewW - 20, y: 0, scale: 1 };
        renderBase();
        await nextFrame();
        if (!compositeViewTiles.size) buildCompositeViewTiles(
          state.view.x, state.view.y, state.view.scale, state.canvasW, state.canvasH, 0, 0,
          { x: 0, y: 0, w: viewW, h: viewH }, false,
        );
        const initialKeys = [...compositeViewTiles.keys()];
        const originalDrawBase = drawBase;
        let drawCalls = 0;
        drawBase = (...args) => { drawCalls++; return originalDrawBase(...args); };
        try {
          activeLayer().canvas.getContext('2d').fillStyle = '#00ff00';
          activeLayer().canvas.getContext('2d').fillRect(200, 10, 4, 4);
          invalidateCompositeRect({ x: 200, y: 10, w: 4, h: 4 });
          await nextFrame();
          const afterOffscreenInvalidation = {
            drawCalls,
            cacheKeys: [...compositeViewTiles.keys()],
            pendingInvalidations: pendingCompositeInvalidationRects.length,
            pendingBaseRects: pendingBaseRects.length,
          };
          state.view.x = -200;
          renderBase();
          await nextFrame();
          const revealedPixel = Array.from(viewCtx.getImageData(1, 11, 1, 1).data);
          return { initialKeys, afterOffscreenInvalidation, revealedPixel };
        } finally {
          drawBase = originalDrawBase;
        }
      })()`);
      assert.ok(result.initialKeys.includes('1:0:0'), `the visible composite tile should be cached: ${result.initialKeys.join(', ')}`);
      assert.equal(result.afterOffscreenInvalidation.drawCalls, 0, 'an entirely offscreen change must not redraw the viewport');
      assert.ok(!result.afterOffscreenInvalidation.cacheKeys.includes('1:0:0'), 'offscreen cache invalidation must still discard the affected composite tile');
      assert.equal(result.afterOffscreenInvalidation.pendingInvalidations, 0);
      assert.equal(result.afterOffscreenInvalidation.pendingBaseRects, 0);
      assert.deepEqual(result.revealedPixel, [0, 255, 0, 255], 'panning to the changed area must render the updated pixel instead of stale cached content');
    },
  },
  {
    name: 'marching ants backing dimensions are derived from integer physical bounds at fractional DPR',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const previous = {
          viewW, viewH, DPRX, DPRY, viewCanvasWidth: viewCanvas.width, viewCanvasHeight: viewCanvas.height,
          viewCanvasRect: viewCanvasRect, antsWidth: antsCanvas.width, antsHeight: antsCanvas.height,
          antsStyle: antsCanvas.getAttribute('style'), antsTransform: antsCtx.getTransform(),
          regions: getAnimatedSelectionOverlayRects,
          selection: state.selection, floating: state.floating, tool: state.tool, selecting,
          visible: antsOverlayVisible,
        };
        try {
          viewW = 1000;
          viewH = 800;
          viewCanvas.width = 1250;
          viewCanvas.height = 1000;
          DPRX = 1.25;
          DPRY = 1.25;
          viewCanvasRect = { left: 0, top: 0, width: viewW, height: viewH };
          state.selection = null;
          state.floating = null;
          state.tool = 'select';
          selecting = null;
          getAnimatedSelectionOverlayRects = () => [{ x: 688.8, y: 300.8, w: 203.2, h: 203.2 }];
          const visible = drawAntsOverlay();
          const transform = antsCtx.getTransform();
          return {
            visible,
            width: antsCanvas.width,
            height: antsCanvas.height,
            cssLeft: parseFloat(antsCanvas.style.left),
            cssTop: parseFloat(antsCanvas.style.top),
            cssWidth: parseFloat(antsCanvas.style.width),
            cssHeight: parseFloat(antsCanvas.style.height),
            transform: { a: transform.a, d: transform.d, e: transform.e, f: transform.f },
          };
        } finally {
          viewW = previous.viewW;
          viewH = previous.viewH;
          DPRX = previous.DPRX;
          DPRY = previous.DPRY;
          viewCanvas.width = previous.viewCanvasWidth;
          viewCanvas.height = previous.viewCanvasHeight;
          viewCanvasRect = previous.viewCanvasRect;
          antsCanvas.width = previous.antsWidth;
          antsCanvas.height = previous.antsHeight;
          if (previous.antsStyle === null) antsCanvas.removeAttribute('style');
          else antsCanvas.setAttribute('style', previous.antsStyle);
          antsCtx.setTransform(previous.antsTransform.a, previous.antsTransform.b, previous.antsTransform.c,
            previous.antsTransform.d, previous.antsTransform.e, previous.antsTransform.f);
          getAnimatedSelectionOverlayRects = previous.regions;
          state.selection = previous.selection;
          state.floating = previous.floating;
          state.tool = previous.tool;
          selecting = previous.selecting;
          antsOverlayVisible = previous.visible;
        }
      })()`);
      assert.equal(result.visible, true);
      assert.equal(result.width, 254, 'backing width must equal the difference between integer physical edges, without a floating-point extra pixel');
      assert.equal(result.height, 254, 'backing height must equal the difference between integer physical edges');
      assert.ok(Math.abs(result.cssLeft - 688.8) < 1e-9);
      assert.ok(Math.abs(result.cssTop - 300.8) < 1e-9);
      assert.ok(Math.abs(result.cssWidth - 203.2) < 1e-9);
      assert.ok(Math.abs(result.cssHeight - 203.2) < 1e-9);
      assert.deepEqual(result.transform, { a: 1.25, d: 1.25, e: -861, f: -376 });
    },
  },
  {
    name: 'selection overlay redraws only old and new bounds and marches at a throttled cadence',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        state.view = { x: 0, y: 0, scale: 1 };
        state.tool = 'select';
        state.selection = null;
        state.floating = null;
        selecting = null;
        cancelAntsAnimationTimer();
        renderOverlay();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

        const overlayClears = [];
        const antsClears = [];
        const originalOverlayClear = overlayCtx.clearRect.bind(overlayCtx);
        const originalAntsClear = antsCtx.clearRect.bind(antsCtx);
        overlayCtx.clearRect = (...args) => { overlayClears.push(args); return originalOverlayClear(...args); };
        antsCtx.clearRect = (...args) => { antsClears.push(args); return originalAntsClear(...args); };

        state.selection = { type: 'rect', x: 30, y: 30, w: 18, h: 14 };
        renderOverlay();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const previousAntsPosition = { left: antsCanvas.style.left, top: antsCanvas.style.top };
        overlayClears.length = 0;
        antsClears.length = 0;

        state.selection = { type: 'rect', x: 420, y: 300, w: 20, h: 16 };
        renderOverlay();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const firstViewportArea = viewW * viewH;
        const partial = {
          overlay: overlayClears.map(([x, y, w, h]) => ({ x, y, w, h })),
          ants: antsClears.map(([x, y, w, h]) => ({ x, y, w, h })),
          previousAntsPosition,
          currentAntsPosition: { left: antsCanvas.style.left, top: antsCanvas.style.top },
          antsCanvasSize: [antsCanvas.width, antsCanvas.height],
        };

        const originalDrawAntsOverlay = drawAntsOverlay;
        let animationDraws = 0;
        drawAntsOverlay = (...args) => { animationDraws++; return originalDrawAntsOverlay(...args); };
        const unrelatedRenderChurn = setInterval(() => renderBaseRect({ x: 0, y: 0, w: 1, h: 1 }), 8);
        await new Promise(resolve => setTimeout(resolve, 260));
        clearInterval(unrelatedRenderChurn);
        const drawsAfterIdleWindow = animationDraws;

        const hiddenDescriptor = Object.getOwnPropertyDescriptor(document, 'hidden');
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event('visibilitychange'));
        const beforeHiddenWait = animationDraws;
        await new Promise(resolve => setTimeout(resolve, 180));
        const hiddenDrawDelta = animationDraws - beforeHiddenWait;
        Object.defineProperty(document, 'hidden', { configurable: true, value: false });
        document.dispatchEvent(new Event('visibilitychange'));
        await new Promise(resolve => setTimeout(resolve, 100));
        cancelAntsAnimationTimer();
        if (hiddenDescriptor) Object.defineProperty(document, 'hidden', hiddenDescriptor);
        else delete document.hidden;
        drawAntsOverlay = originalDrawAntsOverlay;
        overlayCtx.clearRect = originalOverlayClear;
        antsCtx.clearRect = originalAntsClear;
        state.selection = null;
        state.floating = null;
        renderOverlay();
        return { partial, viewportArea: firstViewportArea, drawsAfterIdleWindow, hiddenDrawDelta };
      })()`);

      for (const layer of ['overlay', 'ants']) {
        assert.ok(result.partial[layer].length >= (layer === 'overlay' ? 2 : 1), `${layer} should clear the affected selection region(s)`);
        assert.ok(result.partial[layer].every(rect => rect.w * rect.h < result.viewportArea * 0.05), `${layer} should avoid clearing the full viewport`);
      }
      assert.notDeepEqual(result.partial.previousAntsPosition, result.partial.currentAntsPosition, 'The compact ants canvas should move with the selection instead of retaining a viewport-sized buffer.');
      assert.ok(result.partial.antsCanvasSize[0] * result.partial.antsCanvasSize[1] < result.viewportArea * 0.05, 'The animated canvas should allocate pixels only around the visible selection.');
      assert.ok(result.drawsAfterIdleWindow >= 5 && result.drawsAfterIdleWindow <= 10,
        `marching ants should render near 30 FPS, got ${result.drawsAfterIdleWindow} draws per 260 ms`);
      assert.equal(result.hiddenDrawDelta, 0, 'marching ants should stop rendering while the document is hidden');
    },
  },
  {
    name: 'full sparse mask bounds use tile exceptions instead of enumerating every document row',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const width = 100000;
        const height = 10000000;
        const mask = createPackedMask(width, height);
        mask.full = true;
        maskSetSpan(mask, 5000000, 50000, 50001, false);
        const original = window.forEachMaskRowSpan;
        let rowSpanCalls = 0;
        window.forEachMaskRowSpan = (...args) => {
          rowSpanCalls++;
          return original(...args);
        };
        let bounds;
        try {
          bounds = getMaskBounds(mask);
        } finally {
          window.forEachMaskRowSpan = original;
        }
        return { bounds, rowSpanCalls, tileCount: mask.tiles.size };
      })()`);
      assert.deepEqual(result.bounds, { x: 0, y: 0, w: 100000, h: 10000000 });
      assert.equal(result.rowSpanCalls, 0);
      assert.equal(result.tileCount, 1);
    },
  },
  {
    name: 'full sparse mask bounds remain exact across all edges and partial corner tiles',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const width = 9001;
        const height = 9003;
        const mask = createPackedMask(width, height);
        mask.full = true;
        maskUpdateRect(mask, 0, 0, width, 1, 'subtract');
        maskUpdateRect(mask, 0, height - 1, width, height, 'subtract');
        maskUpdateRect(mask, 0, 0, 1, height, 'subtract');
        maskUpdateRect(mask, width - 1, 0, width, height, 'subtract');
        const bounds = getMaskBounds(mask);
        const empty = {
          sparse: true,
          full: true,
          tiles: new Map([
            ['0:0', false], ['1:0', false],
            ['0:1', false], ['1:1', false],
          ]),
          packed: true,
          w: 270,
          h: 270,
          bounds: null,
        };
        return {
          bounds,
          cornerDimensions: maskTileDimensions(mask, 35, 35),
          topExcluded: !maskHasAt(mask, 4000, 0),
          bottomExcluded: !maskHasAt(mask, 4000, height - 1),
          leftExcluded: !maskHasAt(mask, 0, 4000),
          rightExcluded: !maskHasAt(mask, width - 1, 4000),
          interiorSelected: maskHasAt(mask, 1, 1),
          emptyBounds: getMaskBounds(empty),
        };
      })()`);
      assert.deepEqual(result.bounds, { x: 1, y: 1, w: 8999, h: 9001 });
      assert.deepEqual(result.cornerDimensions, { x: 8960, y: 8960, width: 41, height: 43 });
      assert.equal(result.topExcluded, true);
      assert.equal(result.bottomExcluded, true);
      assert.equal(result.leftExcluded, true);
      assert.equal(result.rightExcluded, true);
      assert.equal(result.interiorSelected, true);
      assert.equal(result.emptyBounds, null);
    },
  },
  {
    name: 'full-default sparse mask bounds match a pixel reference for randomized tile overrides',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        let seed = 94821;
        const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
        const mismatches = [];
        for (let sample = 0; sample < 36; sample++) {
          const width = 250 + Math.floor(random() * 520);
          const height = 250 + Math.floor(random() * 520);
          const mask = { sparse: true, full: true, tiles: new Map(), packed: true, w: width, h: height, bounds: null };
          const columns = Math.ceil(width / 256);
          const rows = Math.ceil(height / 256);
          for (let ty = 0; ty < rows; ty++) {
            for (let tx = 0; tx < columns; tx++) {
              const choice = random();
              if (choice < 0.24 && sample % 3 !== 0) continue;
              const dimensions = maskTileDimensions(mask, tx, ty);
              if (choice < 0.43) {
                mask.tiles.set(tx + ':' + ty, false);
              } else if (choice < 0.58) {
                mask.tiles.set(tx + ':' + ty, true);
              } else {
                const pixels = dimensions.width * dimensions.height;
                const data = new Uint8Array(Math.ceil(pixels / 8));
                const density = sample % 4 === 0 ? 0.025 : sample % 4 === 1 ? 0.5 : 0.12;
                for (let index = 0; index < pixels; index++) {
                  if (random() < density) data[index >>> 3] |= 1 << (index & 7);
                }
                mask.tiles.set(tx + ':' + ty, data);
              }
            }
          }
          const expected = { minX: width, minY: height, maxX: -1, maxY: -1 };
          for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
              if (!maskHasAt(mask, x, y)) continue;
              expected.minX = Math.min(expected.minX, x);
              expected.minY = Math.min(expected.minY, y);
              expected.maxX = Math.max(expected.maxX, x);
              expected.maxY = Math.max(expected.maxY, y);
            }
          }
          const expectedBounds = expected.maxX < 0 ? null : {
            x: expected.minX,
            y: expected.minY,
            w: expected.maxX - expected.minX + 1,
            h: expected.maxY - expected.minY + 1,
          };
          const actualBounds = getMaskBounds(mask);
          if (JSON.stringify(actualBounds) !== JSON.stringify(expectedBounds)) {
            mismatches.push({ sample, width, height, actualBounds, expectedBounds });
          }
        }
        return { mismatches };
      })()`);
      assert.deepEqual(result.mismatches, []);
    },
  },
  {
    name: 'static selection fill and animated outlines compose identically to the combined selection renderer',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        state.view = { x: 12.25, y: 18.5, scale: 1.25 };
        state.tool = 'select';
        const cases = [];
        const compare = (name, setup) => {
          state.selection = null;
          state.floating = null;
          setup();
          overlayCtx.setTransform(DPRX, 0, 0, DPRY, 0, 0);
          const antsReference = document.createElement('canvas');
          antsReference.width = viewCanvas.width;
          antsReference.height = viewCanvas.height;
          const antsReferenceContext = antsReference.getContext('2d');
          antsReferenceContext.setTransform(DPRX, 0, 0, DPRY, 0, 0);
          overlayCtx.clearRect(0, 0, viewW, viewH);
          antsReferenceContext.clearRect(0, 0, viewW, viewH);
          drawSelectionStatic(overlayCtx);
          drawSelectionAnts(antsReferenceContext);
          const actual = document.createElement('canvas');
          actual.width = overlayCanvas.width;
          actual.height = overlayCanvas.height;
          const actualContext = actual.getContext('2d');
          actualContext.drawImage(viewCanvas, 0, 0);
          actualContext.drawImage(overlayCanvas, 0, 0);
          actualContext.drawImage(antsReference, 0, 0);
          const expected = document.createElement('canvas');
          expected.width = overlayCanvas.width;
          expected.height = overlayCanvas.height;
          const expectedContext = expected.getContext('2d');
          expectedContext.drawImage(viewCanvas, 0, 0);
          expectedContext.setTransform(DPRX, 0, 0, DPRY, 0, 0);
          __paintTestSupport.drawSelection(expectedContext);
          const a = actualContext.getImageData(0, 0, actual.width, actual.height).data;
          const b = expectedContext.getImageData(0, 0, expected.width, expected.height).data;
          let mismatches = 0, maxDelta = 0;
          for (let i = 0; i < a.length; i++) {
            const delta = Math.abs(a[i] - b[i]);
            if (delta) mismatches++;
            if (delta > maxDelta) maxDelta = delta;
          }
          cases.push({ name, mismatches, maxDelta });
        };

        compare('rectangle', () => {
          state.selection = { type: 'rect', x: 20, y: 24, w: 44, h: 32 };
        });
        compare('mask', () => {
          const mask = createPackedMask(32, 28);
          mask.count = maskSetRect(mask, 3, 5, 19, 14);
          state.tool = 'wand';
          state.selection = { type: 'mask', ...mask, w: 32, h: 28, bounds: getMaskBounds(mask) };
        });
        compare('rotated floating mask', () => {
          const mask = createPackedMask(28, 24);
          mask.count = maskSetRect(mask, 2, 3, 18, 15);
          state.tool = 'select';
          state.floating = { x: 92, y: 76, w: 42, h: 36, angle: Math.PI / 7, mask, canvas: createLayerSurface(42, 36) };
          state.selection = { type: 'rect', x: 92, y: 76, w: 42, h: 36 };
        });
        return cases;
      })()`);
      assert.deepEqual(result.map(entry => entry.name), ['rectangle', 'mask', 'rotated floating mask']);
      assert.ok(result.every(entry => entry.maxDelta <= 2),
        `separate overlay layers should match the combined renderer within Canvas alpha-rounding tolerance: ${JSON.stringify(result)}`);
    },
  },
];
