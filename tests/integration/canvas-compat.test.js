'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { ChromiumSession } = require('../support/chromium');
const { writeFailureArtifacts } = require('../support/failure-artifacts');
const { clearCoverageCapture, saveCoverageCapture } = require('../support/coverage');

const root = path.resolve(__dirname, '../..');
const collectCoverage = process.env.PAINT_TEST_COVERAGE === '1';

async function isolatedTest(t, browser, name, run) {
  await t.test(name, { timeout: 15000 }, async scenarioContext => {
    try {
      await browser.resetApplication();
      await run();
      browser.assertNoExternalRequests();
      browser.assertNoNetworkFailures();
      assert.deepEqual(browser.runtimeErrors, [], `Uncaught browser exceptions in: ${name}`);
      assert.deepEqual(browser.consoleErrors, [], `Console errors in: ${name}`);
    } catch (error) {
      try {
        const artifacts = await browser.captureFailureArtifacts(root, {
          testName: name,
          error,
          metadata: { suite: 'canvas-compatibility', orderMode: 'declared', isolation: 'each' },
        });
        error.message = `${error.message}\nFailure artifacts: ${artifacts.relativeDirectory}`;
        scenarioContext.diagnostic(`Failure artifacts saved to ${artifacts.relativeDirectory}`);
      } catch (captureError) {
        error.message = `${error.message}\nFailure artifact capture also failed: ${captureError.message}`;
      }
      throw error;
    }
  });
}

async function runCanvasCompatibilityTests(t, browser) {
  browser.assertNoExternalRequests();
  browser.assertNoNetworkFailures();
  assert.deepEqual(browser.runtimeErrors, [], 'The application must initialize without uncaught browser exceptions.');
    assert.deepEqual(browser.consoleErrors, [], 'The application must initialize without console errors.');
    await isolatedTest(t, browser, 'clipboard PNG encodes with native CompressionStream', async () => {
      const result = await browser.evaluate(`(async () => {
        if (typeof CompressionStream !== 'function') throw new Error('CompressionStream is required in current Chromium.');
        const surface = createLayerSurface(5, 3);
        const context = surface.getContext('2d');
        context.fillStyle = '#d02040';
        context.fillRect(0, 0, 2, 2);
        context.fillStyle = '#2050d0';
        context.fillRect(4, 2, 1, 1);
        const blob = await layerSurfaceToPngBlob(surface);
        const bitmap = await createImageBitmap(blob);
        const target = document.createElement('canvas');
        target.width = bitmap.width;
        target.height = bitmap.height;
        const targetContext = target.getContext('2d', { willReadFrequently: true });
        targetContext.drawImage(bitmap, 0, 0);
        const pixels = [
          Array.from(targetContext.getImageData(0, 0, 1, 1).data),
          Array.from(targetContext.getImageData(2, 0, 1, 1).data),
          Array.from(targetContext.getImageData(4, 2, 1, 1).data),
        ];
        bitmap.close();
        return { type: blob.type, dimensions: [target.width, target.height], pixels, size: blob.size };
      })()`);
      assert.equal(result.type, 'image/png');
      assert.deepEqual(result.dimensions, [5, 3]);
      assert.deepEqual(result.pixels, [
        [208, 32, 64, 255],
        [0, 0, 0, 0],
        [32, 80, 208, 255],
      ]);
      assert.ok(result.size > 32);
    });

    await isolatedTest(t, browser, 'internal clipboard retains one raster snapshot while system PNG export remains lossless', async () => {
      const result = await browser.evaluate(`(async () => {
        const surface = createLayerSurface(7, 5);
        const context = surface.getContext('2d');
        context.fillStyle = 'rgba(200, 80, 40, 0.5)';
        context.fillRect(1, 1, 4, 3);
        const expectedInside = Array.from(context.getImageData(2, 2, 1, 1).data);
        const entry = createInternalClipboardEntry(surface);
        const blob = await layerSurfaceToPngBlob(surface);
        const bitmap = await createImageBitmap(blob);
        const target = document.createElement('canvas');
        target.width = bitmap.width;
        target.height = bitmap.height;
        const targetContext = target.getContext('2d', { willReadFrequently: true });
        targetContext.drawImage(bitmap, 0, 0);
        const inside = Array.from(targetContext.getImageData(2, 2, 1, 1).data);
        const outside = Array.from(targetContext.getImageData(0, 0, 1, 1).data);
        bitmap.close();
        return {
          surfaceRetained: entry.surface === surface,
          blobNotRetained: !('blob' in entry) && !('blobPromise' in entry),
          blobType: blob.type,
          expectedInside,
          inside,
          outside,
        };
      })()`);
      assert.equal(result.surfaceRetained, true);
      assert.equal(result.blobNotRetained, true);
      assert.equal(result.blobType, 'image/png');
      assert.deepEqual(result.inside, result.expectedInside);
      assert.deepEqual(result.outside, [0, 0, 0, 0]);
    });

    await isolatedTest(t, browser, 'transparent solid-tile removal updates revision only when the surface changes', async () => {
      const result = await browser.evaluate(`(() => {
        const surface = createLayerSurface(512, 512);
        surface.setSolidTile(0, 0, [20, 40, 60, 255]);
        const beforeRemoval = surface.revision;
        surface.setSolidTile(0, 0, [0, 0, 0, 0]);
        const afterTouchedRemoval = surface.revision;
        surface.setSolidTile(1, 1, [70, 80, 90, 255]);
        const beforeUntouchedRemoval = surface.revision;
        surface.setSolidTile(1, 1, [0, 0, 0, 0], false);
        const afterUntouchedRemoval = surface.revision;
        const beforeMissingRemoval = surface.revision;
        surface.setSolidTile(1, 0, [0, 0, 0, 0]);
        return {
          beforeRemoval,
          afterTouchedRemoval,
          afterUntouchedRemoval,
          beforeUntouchedRemoval,
          afterMissingRemoval: surface.revision,
          beforeMissingRemoval,
          remainingTiles: surface.tiles.size,
        };
      })()`);
      assert.equal(result.afterTouchedRemoval, result.beforeRemoval + 1);
      assert.equal(result.afterUntouchedRemoval, result.beforeUntouchedRemoval);
      assert.equal(result.afterMissingRemoval, result.beforeMissingRemoval);
      assert.equal(result.remainingTiles, 0);
    });

    await isolatedTest(t, browser, 'transparent-source compositing matches native Canvas for every sparse drawing path', async () => {
      const result = await browser.evaluate(`(() => {
        const operations = ['source-in', 'source-out', 'destination-in', 'destination-atop', 'copy'];
        const samePixels = (left, right) => {
          const a = left.getImageData(0, 0, left.canvas.width, left.canvas.height).data;
          const b = right.getImageData(0, 0, right.canvas.width, right.canvas.height).data;
          if (a.length !== b.length) return false;
          for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false;
          return true;
        };
        const output = {};
        for (const operation of operations) {
          const nativeFillCanvas = document.createElement('canvas');
          nativeFillCanvas.width = 512;
          nativeFillCanvas.height = 256;
          const nativeFill = nativeFillCanvas.getContext('2d');
          const sparseFill = createLayerSurface(512, 256);
          const sparseFillContext = sparseFill.getContext('2d');
          for (const context of [nativeFill, sparseFillContext]) {
            context.fillStyle = '#d02040';
            context.fillRect(8, 8, 4, 4);
            context.globalCompositeOperation = operation;
            context.fillStyle = '#2050d0';
            context.fillRect(300, 8, 4, 4);
          }
          output['fillRect:' + operation] = samePixels(nativeFill, sparseFillContext);
          const nativeOutsideCanvas = document.createElement('canvas');
          nativeOutsideCanvas.width = 512;
          nativeOutsideCanvas.height = 256;
          const nativeOutside = nativeOutsideCanvas.getContext('2d');
          const sparseOutside = createLayerSurface(512, 256);
          const sparseOutsideContext = sparseOutside.getContext('2d');
          for (const context of [nativeOutside, sparseOutsideContext]) {
            context.fillStyle = '#d02040';
            context.fillRect(8, 8, 4, 4);
            context.globalCompositeOperation = operation;
            context.fillStyle = '#2050d0';
            context.fillRect(900, 8, 4, 4);
          }
          output['fillRectOutside:' + operation] = samePixels(nativeOutside, sparseOutsideContext);

          const sourceCanvas = document.createElement('canvas');
          sourceCanvas.width = 4;
          sourceCanvas.height = 4;
          const sourceContext = sourceCanvas.getContext('2d');
          sourceContext.fillStyle = '#2050d0';
          sourceContext.fillRect(0, 0, 4, 4);
          const nativeImageCanvas = document.createElement('canvas');
          nativeImageCanvas.width = 512;
          nativeImageCanvas.height = 256;
          const nativeImage = nativeImageCanvas.getContext('2d');
          const sparseImage = createLayerSurface(512, 256);
          const sparseImageContext = sparseImage.getContext('2d');
          for (const context of [nativeImage, sparseImageContext]) {
            context.fillStyle = '#d02040';
            context.fillRect(8, 8, 4, 4);
            context.globalCompositeOperation = operation;
            context.drawImage(sourceCanvas, 300, 8);
          }
          output['drawImage:' + operation] = samePixels(nativeImage, sparseImageContext);

          const sourceSurface = createLayerSurface(512, 256);
          const sourceSurfaceContext = sourceSurface.getContext('2d');
          sourceSurfaceContext.fillStyle = '#2050d0';
          sourceSurfaceContext.fillRect(300, 8, 4, 4);
          const sourceBitmap = sourceSurface.toCanvas();
          const nativeLayerCanvas = document.createElement('canvas');
          nativeLayerCanvas.width = 512;
          nativeLayerCanvas.height = 256;
          const nativeLayer = nativeLayerCanvas.getContext('2d');
          const sparseLayer = createLayerSurface(512, 256);
          const sparseLayerContext = sparseLayer.getContext('2d');
          for (const context of [nativeLayer, sparseLayerContext]) {
            context.fillStyle = '#d02040';
            context.fillRect(8, 8, 4, 4);
            context.globalCompositeOperation = operation;
          }
          nativeLayer.drawImage(sourceBitmap, 0, 0);
          sparseLayerContext.drawImage(sourceSurface, 0, 0);
          output['surfaceToSurface:' + operation] = samePixels(nativeLayer, sparseLayerContext);

          const nativeOutputCanvas = document.createElement('canvas');
          nativeOutputCanvas.width = 512;
          nativeOutputCanvas.height = 256;
          const nativeOutput = nativeOutputCanvas.getContext('2d');
          const sparseOutputCanvas = document.createElement('canvas');
          sparseOutputCanvas.width = 512;
          sparseOutputCanvas.height = 256;
          const sparseOutput = sparseOutputCanvas.getContext('2d');
          for (const context of [nativeOutput, sparseOutput]) {
            context.fillStyle = '#d02040';
            context.fillRect(8, 8, 4, 4);
            context.globalCompositeOperation = operation;
          }
          nativeOutput.drawImage(sourceBitmap, 0, 0);
          drawLayerSurface(sparseOutput, sourceSurface, 0, 0);
          output['surfaceToNative:' + operation] = samePixels(nativeOutput, sparseOutput);
        }
        return output;
      })()`);
      for (const [path, matches] of Object.entries(result)) assert.equal(matches, true, path);
    });

    await isolatedTest(t, browser, 'sparse composite drawing into smaller Canvas targets uses target-sized scratch storage', async () => {
      const result = await browser.evaluate(`(() => {
        const operations = ['source-in', 'source-out', 'destination-in', 'destination-atop', 'copy'];
        const sourceCanvas = document.createElement('canvas');
        sourceCanvas.width = 512;
        sourceCanvas.height = 256;
        const sourceContext = sourceCanvas.getContext('2d');
        const sourceSurface = createLayerSurface(512, 256);
        const sparseSourceContext = sourceSurface.getContext('2d');
        for (const context of [sourceContext, sparseSourceContext]) {
          context.fillStyle = 'rgba(220, 40, 70, 0.8)';
          context.fillRect(248, 12, 24, 18);
          context.fillStyle = '#2050d0';
          context.fillRect(300, 180, 20, 24);
        }
        const output = {};
        for (const operation of operations) {
          const nativeCanvas = document.createElement('canvas');
          nativeCanvas.width = 32;
          nativeCanvas.height = 16;
          const native = nativeCanvas.getContext('2d');
          const sparseCanvas = document.createElement('canvas');
          sparseCanvas.width = 32;
          sparseCanvas.height = 16;
          const sparse = sparseCanvas.getContext('2d');
          for (const context of [native, sparse]) {
            context.imageSmoothingEnabled = true;
            context.fillStyle = '#e04020';
            context.fillRect(1, 1, 7, 7);
            context.fillStyle = 'rgba(30, 90, 180, 0.6)';
            context.fillRect(18, 8, 8, 6);
            context.globalAlpha = 0.65;
            context.globalCompositeOperation = operation;
            context.translate(0.35, 0.2);
            context.scale(1.1, 0.9);
          }
          native.drawImage(sourceCanvas, 0, 0, 512, 256, 0, 0, 32, 16);
          drawLayerSurface(sparse, sourceSurface, 0, 0, 512, 256, 0, 0, 32, 16);
          const a = native.getImageData(0, 0, 32, 16).data;
          const b = sparse.getImageData(0, 0, 32, 16).data;
          output[operation] = a.every((value, index) => value === b[index]);
        }
        return output;
      })()`);
      for (const [operation, matches] of Object.entries(result)) assert.equal(matches, true, operation);
    });

    await isolatedTest(t, browser, 'transparent compositing of a very large empty sparse source never materializes the source extent', async () => {
      const result = await browser.evaluate(`(() => {
        const source = createLayerSurface(1000000, 1000000);
        const targetCanvas = document.createElement('canvas');
        targetCanvas.width = 16;
        targetCanvas.height = 16;
        const target = targetCanvas.getContext('2d');
        target.fillStyle = '#d02040';
        target.fillRect(0, 0, 16, 16);
        target.globalCompositeOperation = 'copy';
        drawLayerSurface(target, source, 0, 0, 1000000, 1000000, 0, 0, 16, 16);
        const pixels = target.getImageData(0, 0, 16, 16).data;
        return { width: targetCanvas.width, height: targetCanvas.height, alpha: Array.from(pixels).filter((value, index) => index % 4 === 3).some(Boolean) };
      })()`);
      assert.deepEqual(result, { width: 16, height: 16, alpha: false });
    });

    await isolatedTest(t, browser, 'transparent-source compositing remains identical under transforms and partial alpha', async () => {
      const result = await browser.evaluate(`(() => {
        const operations = ['source-in', 'source-out', 'destination-in', 'destination-atop', 'copy'];
        const same = (left, right) => {
          const a = left.getImageData(0, 0, left.canvas.width, left.canvas.height).data;
          const b = right.getImageData(0, 0, right.canvas.width, right.canvas.height).data;
          return a.length === b.length && a.every((value, index) => value === b[index]);
        };
        const result = {};
        for (const operation of operations) {
          const nativeCanvas = document.createElement('canvas');
          nativeCanvas.width = 512;
          nativeCanvas.height = 512;
          const native = nativeCanvas.getContext('2d');
          const sparse = createLayerSurface(512, 512).getContext('2d');
          const sourceNativeCanvas = document.createElement('canvas');
          sourceNativeCanvas.width = 512;
          sourceNativeCanvas.height = 512;
          const sourceNative = sourceNativeCanvas.getContext('2d');
          const sourceSparse = createLayerSurface(512, 512);
          for (const context of [sourceNative, sourceSparse.getContext('2d')]) {
            context.fillStyle = 'rgba(30, 180, 90, 0.7)';
            context.fillRect(270, 24, 18, 18);
            context.fillStyle = '#8030d0';
            context.fillRect(25, 280, 12, 12);
          }
          native.imageSmoothingEnabled = sparse.imageSmoothingEnabled;
          for (const context of [native, sparse]) {
            context.fillStyle = '#e04020';
            context.fillRect(12, 12, 20, 20);
            context.fillStyle = 'rgba(40, 80, 210, 0.8)';
            context.fillRect(300, 300, 20, 20);
            context.globalAlpha = 0.45;
            context.globalCompositeOperation = operation;
            context.translate(9.25, 4.5);
            context.rotate(0.035);
          }
          native.drawImage(sourceNativeCanvas, 0, 0);
          sparse.drawImage(sourceSparse, 0, 0);
          result[operation] = same(native, sparse);
        }
        return result;
      })()`);
      for (const [operation, matches] of Object.entries(result)) assert.equal(matches, true, operation);
    });

    await isolatedTest(t, browser, 'negative drawImage dimensions preserve native orientation in sparse destinations', async () => {
      const result = await browser.evaluate(`(() => {
        const source = createLayerSurface(4, 3);
        const sourceContext = source.getContext('2d');
        const nativeSource = document.createElement('canvas');
        nativeSource.width = 4;
        nativeSource.height = 3;
        const nativeSourceContext = nativeSource.getContext('2d');
        const colors = ['#e02020', '#20d020', '#2020e0', '#e0d020'];
        for (let x = 0; x < 4; x++) {
          sourceContext.fillStyle = colors[x];
          sourceContext.fillRect(x, 0, 1, 3);
          nativeSourceContext.fillStyle = colors[x];
          nativeSourceContext.fillRect(x, 0, 1, 3);
        }
        const cases = [
          [4, 0, -4, 3, 0, 0, 4, 3],
          [3, 0, -2, 3, 0, 0, 2, 3],
          [-1, 0, 4, 3, 0, 0, 4, 3],
          [0, 0, 4, 3, 4, 3, -4, -3],
          [1, 0, 2, 3, 3, 0, -2, 3],
        ];
        return cases.map(args => {
          const expected = document.createElement('canvas');
          expected.width = 6;
          expected.height = 4;
          const expectedContext = expected.getContext('2d');
          const actual = createLayerSurface(6, 4);
          const actualContext = actual.getContext('2d');
          expectedContext.fillStyle = '#402010';
          expectedContext.fillRect(0, 0, 6, 4);
          actualContext.fillStyle = '#402010';
          actualContext.fillRect(0, 0, 6, 4);
          expectedContext.drawImage(nativeSource, ...args);
          actualContext.drawImage(source, ...args);
          const a = expectedContext.getImageData(0, 0, 6, 4).data;
          const b = actualContext.getImageData(0, 0, 6, 4).data;
          return a.every((value, index) => value === b[index]);
        });
      })()`);
      assert.ok(result.every(Boolean), JSON.stringify(result));
    });

    await isolatedTest(t, browser, 'LayerSurface drawing normalizes negative source and destination dimensions like native Canvas', async () => {
      const result = await browser.evaluate(`(() => {
        const surface = createLayerSurface(4, 3);
        const surfaceContext = surface.getContext('2d');
        const nativeSource = document.createElement('canvas');
        nativeSource.width = 4;
        nativeSource.height = 3;
        const nativeContext = nativeSource.getContext('2d');
        const colors = ['#e02020', '#20d020', '#2020e0', '#e0d020'];
        for (let x = 0; x < 4; x++) {
          surfaceContext.fillStyle = colors[x];
          surfaceContext.fillRect(x, 0, 1, 3);
          nativeContext.fillStyle = colors[x];
          nativeContext.fillRect(x, 0, 1, 3);
        }
        const cases = [
          [4, 0, -4, 3, 0, 0, 4, 3],
          [3, 0, -2, 3, 0, 0, 2, 3],
          [-1, 0, 4, 3, 0, 0, 4, 3],
          [0, 0, 4, 3, 4, 3, -4, -3],
          [1, 0, 2, 3, 3, 0, -2, 3],
        ];
        return cases.map(args => {
          const expected = document.createElement('canvas');
          expected.width = 6;
          expected.height = 4;
          expected.getContext('2d').drawImage(nativeSource, ...args);
          const actual = document.createElement('canvas');
          actual.width = 6;
          actual.height = 4;
          drawLayerSurface(actual.getContext('2d'), surface, ...args);
          const a = expected.getContext('2d').getImageData(0, 0, 6, 4).data;
          const b = actual.getContext('2d').getImageData(0, 0, 6, 4).data;
          return a.every((value, index) => value === b[index]);
        });
      })()`);
      assert.ok(result.every(Boolean), JSON.stringify(result));
    });

    await isolatedTest(t, browser, 'LayerSurface drawImage uses intrinsic image and video source dimensions', async () => {
      const result = await browser.evaluate(`(async () => {
        const source = document.createElement('canvas');
        source.width = 600;
        source.height = 300;
        const sourceContext = source.getContext('2d');
        sourceContext.fillStyle = '#d02040';
        sourceContext.fillRect(0, 0, 600, 300);
        sourceContext.fillStyle = '#2050d0';
        sourceContext.fillRect(540, 240, 60, 60);
        const image = new Image();
        image.width = 4;
        image.height = 3;
        image.src = source.toDataURL();
        await image.decode();
        const expected = document.createElement('canvas');
        expected.width = 600;
        expected.height = 300;
        expected.getContext('2d').drawImage(image, 0, 0);
        const surface = createLayerSurface(600, 300);
        surface.getContext('2d').drawImage(image, 0, 0);
        const expectedPixels = expected.getContext('2d').getImageData(0, 0, 600, 300).data;
        const actualPixels = surface.getContext('2d').getImageData(0, 0, 600, 300).data;
        let differingChannels = 0;
        for (let index = 0; index < expectedPixels.length; index++) {
          if (expectedPixels[index] !== actualPixels[index]) differingChannels++;
        }
        let frameResult = null;
        if (typeof VideoFrame === 'function') {
          const frame = new VideoFrame(source, { timestamp: 0 });
          try {
            const videoExpected = document.createElement('canvas');
            videoExpected.width = 600;
            videoExpected.height = 300;
            videoExpected.getContext('2d').drawImage(frame, 0, 0);
            const videoSurface = createLayerSurface(600, 300);
            videoSurface.getContext('2d').drawImage(frame, 0, 0);
            const a = videoExpected.getContext('2d').getImageData(0, 0, 600, 300).data;
            const b = videoSurface.getContext('2d').getImageData(0, 0, 600, 300).data;
            frameResult = a.every((value, index) => value === b[index]);
          } finally {
            frame.close();
          }
        }
        return {
          imageDimensions: [image.naturalWidth, image.naturalHeight, image.width, image.height],
          differingChannels,
          frameResult,
        };
      })()`);
      assert.deepEqual(result.imageDimensions, [600, 300, 4, 3]);
      assert.equal(result.differingChannels, 0, JSON.stringify(result));
      if (result.frameResult !== null) assert.equal(result.frameResult, true);
    });

    await isolatedTest(t, browser, 'LayerSurface scaled sparse drawing samples across tile boundaries without seams', async () => {
      const result = await browser.evaluate(`(() => {
        const width = 768;
        const height = 512;
        const sourceCanvas = document.createElement('canvas');
        sourceCanvas.width = width;
        sourceCanvas.height = height;
        const sourceContext = sourceCanvas.getContext('2d');
        const image = sourceContext.createImageData(width, height);
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          const offset = (y * width + x) * 4;
          image.data[offset] = (x * 29 + y * 11) & 255;
          image.data[offset + 1] = (x * 7 + y * 31) & 255;
          image.data[offset + 2] = (x * 13 + y * 17) & 255;
          image.data[offset + 3] = 64 + ((x * 19 + y * 23) % 192);
        }
        sourceContext.putImageData(image, 0, 0);
        const source = createLayerSurface(width, height);
        source.getContext('2d').putImageData(image, 0, 0);
        const drawWidth = 1152;
        const drawHeight = 768;
        const expected = document.createElement('canvas');
        expected.width = 440;
        expected.height = 440;
        expected.getContext('2d').imageSmoothingEnabled = true;
        expected.getContext('2d').imageSmoothingQuality = 'high';
        expected.getContext('2d').drawImage(sourceCanvas, 0, 0, width, height, 0, 0, drawWidth, drawHeight);
        const actual = document.createElement('canvas');
        actual.width = 440;
        actual.height = 440;
        const actualContext = actual.getContext('2d');
        actualContext.imageSmoothingEnabled = true;
        actualContext.imageSmoothingQuality = 'high';
        drawLayerSurface(actualContext, source, 0, 0, width, height, 0, 0, drawWidth, drawHeight);
        const expectedPixels = expected.getContext('2d').getImageData(0, 0, 440, 440).data;
        const actualPixels = actualContext.getImageData(0, 0, 440, 440).data;
        let differingChannels = 0;
        let maxDifference = 0;
        for (let index = 0; index < expectedPixels.length; index++) {
          const difference = Math.abs(expectedPixels[index] - actualPixels[index]);
          if (difference) differingChannels++;
          maxDifference = Math.max(maxDifference, difference);
        }
        const target = createLayerSurface(440, 440);
        target.getContext('2d').imageSmoothingEnabled = true;
        target.getContext('2d').imageSmoothingQuality = 'high';
        target.getContext('2d').drawImage(source, 0, 0, width, height, 0, 0, drawWidth, drawHeight);
        const targetPixels = target.getContext('2d').getImageData(0, 0, 440, 440).data;
        let targetDifferingChannels = 0;
        for (let index = 0; index < expectedPixels.length; index++) {
          if (expectedPixels[index] !== targetPixels[index]) targetDifferingChannels++;
        }
        return { tileCount: source.tiles.size, differingChannels, maxDifference, targetDifferingChannels };
      })()`);
      assert.ok(result.tileCount > 1);
      assert.ok(result.differingChannels < 100, JSON.stringify(result));
      assert.ok(result.maxDifference <= 3, JSON.stringify(result));
      assert.equal(result.targetDifferingChannels, 0);
    });

    await isolatedTest(t, browser, 'large tiled scaling preserves full coverage and filters across source and destination tile boundaries', async () => {
      const result = await browser.evaluate(`(() => {
        const sourceWidth = 3000;
        const sourceHeight = 3000;
        const targetWidth = 1024;
        const targetHeight = 1024;
        const source = createLayerSurface(sourceWidth, sourceHeight);
        const sourceContext = source.getContext('2d');
        sourceContext.fillStyle = 'rgba(200, 40, 80, 0.5)';
        sourceContext.fillRect(0, 0, sourceWidth, sourceHeight);
        const nativeSource = document.createElement('canvas');
        nativeSource.width = sourceWidth;
        nativeSource.height = sourceHeight;
        const nativeSourceContext = nativeSource.getContext('2d');
        nativeSourceContext.fillStyle = 'rgba(200, 40, 80, 0.5)';
        nativeSourceContext.fillRect(0, 0, sourceWidth, sourceHeight);
        const destination = { x: 9.3, y: 11.7, width: 1005.1, height: 997.3 };
        const expected = document.createElement('canvas');
        expected.width = targetWidth;
        expected.height = targetHeight;
        const expectedContext = expected.getContext('2d');
        expectedContext.imageSmoothingEnabled = true;
        expectedContext.imageSmoothingQuality = 'high';
        expectedContext.drawImage(nativeSource, 0, 0, sourceWidth, sourceHeight,
          destination.x, destination.y, destination.width, destination.height);
        const actual = document.createElement('canvas');
        actual.width = targetWidth;
        actual.height = targetHeight;
        const actualContext = actual.getContext('2d');
        actualContext.imageSmoothingEnabled = true;
        actualContext.imageSmoothingQuality = 'high';
        drawLayerSurface(actualContext, source, 0, 0, sourceWidth, sourceHeight,
          destination.x, destination.y, destination.width, destination.height);
        const expectedPixels = expectedContext.getImageData(0, 0, targetWidth, targetHeight).data;
        const actualPixels = actualContext.getImageData(0, 0, targetWidth, targetHeight).data;
        let canvasDifferences = 0;
        for (let index = 0; index < expectedPixels.length; index++) {
          if (expectedPixels[index] !== actualPixels[index]) canvasDifferences++;
        }
        const target = createLayerSurface(targetWidth, targetHeight);
        const targetContext = target.getContext('2d');
        targetContext.imageSmoothingEnabled = true;
        targetContext.imageSmoothingQuality = 'high';
        targetContext.drawImage(source, 0, 0, sourceWidth, sourceHeight,
          destination.x, destination.y, destination.width, destination.height);
        const targetPixels = targetContext.getImageData(0, 0, targetWidth, targetHeight).data;
        let interiorAlphaErrors = 0;
        let maxInteriorColorDifference = 0;
        for (let y = 20; y < 1000; y++) {
          for (let x = 20; x < 1010; x++) {
            const offset = (y * targetWidth + x) * 4;
            if (targetPixels[offset + 3] !== 128) interiorAlphaErrors++;
            for (let channel = 0; channel < 3; channel++) {
              maxInteriorColorDifference = Math.max(maxInteriorColorDifference,
                Math.abs(targetPixels[offset + channel] - expectedPixels[offset + channel]));
            }
          }
        }
        const seamSamples = [];
        for (const boundary of [256, 512, 768]) {
          for (let offset = -1; offset <= 1; offset++) {
            const x = boundary + offset;
            const y = 500;
            seamSamples.push(targetPixels[(y * targetWidth + x) * 4 + 3]);
          }
          for (let offset = -1; offset <= 1; offset++) {
            const x = 500;
            const y = boundary + offset;
            seamSamples.push(targetPixels[(y * targetWidth + x) * 4 + 3]);
          }
        }
        return {
          sourceTileCount: source.tiles.size,
          targetTileCount: target.tiles.size,
          canvasDifferences,
          interiorAlphaErrors,
          maxInteriorColorDifference,
          seamSamples,
        };
      })()`);
      assert.ok(result.sourceTileCount > 100);
      assert.ok(result.targetTileCount > 1);
      assert.equal(result.canvasDifferences, 0);
      assert.equal(result.interiorAlphaErrors, 0);
      assert.ok(result.maxInteriorColorDifference <= 1, JSON.stringify(result));
      assert.ok(result.seamSamples.every(alpha => alpha === 128), JSON.stringify(result.seamSamples));
    });

    await isolatedTest(t, browser, 'LayerSurface severe minification preserves opaque coverage for Canvas and sparse-layer destinations', async () => {
      const result = await browser.evaluate(`(() => {
        const width = 8192;
        const height = 8192;
        const source = createLayerSurface(width, height);
        const sourceContext = source.getContext('2d');
        sourceContext.fillStyle = 'rgba(200, 40, 80, 0.5)';
        sourceContext.fillRect(0, 0, width, height);
        const reference = document.createElement('canvas');
        reference.width = 1;
        reference.height = 1;
        const referenceContext = reference.getContext('2d');
        referenceContext.fillStyle = 'rgba(200, 40, 80, 0.5)';
        referenceContext.fillRect(0, 0, 1, 1);
        const expectedPixel = Array.from(referenceContext.getImageData(0, 0, 1, 1).data).join(',');
        const canvas = document.createElement('canvas');
        canvas.width = 16;
        canvas.height = 16;
        drawLayerSurface(canvas.getContext('2d'), source, 0, 0, width, height, 0, 0, 16, 16);
        const canvasPixels = canvas.getContext('2d').getImageData(0, 0, 16, 16).data;
        const target = createLayerSurface(16, 16);
        target.getContext('2d').drawImage(source, 0, 0, width, height, 0, 0, 16, 16);
        const targetPixels = target.getContext('2d').getImageData(0, 0, 16, 16).data;
        const coverageSource = createLayerSurface(width, height);
        const coverageSourceContext = coverageSource.getContext('2d');
        coverageSourceContext.fillStyle = 'rgba(200, 40, 80, 0.5)';
        coverageSourceContext.fillRect(0, 0, width / 2, height);
        const coverageTarget = createLayerSurface(16, 16);
        const coverageTargetContext = coverageTarget.getContext('2d');
        coverageTargetContext.fillStyle = '#20b060';
        coverageTargetContext.fillRect(0, 0, 16, 16);
        coverageTargetContext.globalCompositeOperation = 'copy';
        coverageTargetContext.drawImage(coverageSource, 0, 0, width, height, 0, 0, 16, 16);
        const coveragePixels = coverageTargetContext.getImageData(0, 0, 16, 16).data;
        const coverageLeft = Array.from(coveragePixels.slice(4 * (8 * 16 + 3), 4 * (8 * 16 + 4)));
        const coverageRight = Array.from(coveragePixels.slice(4 * (8 * 16 + 12), 4 * (8 * 16 + 13)));
        const unique = pixels => [...new Set(Array.from({ length: pixels.length / 4 }, (_, index) =>
          Array.from(pixels.subarray(index * 4, index * 4 + 4)).join(',')))];
        return {
          sourceTileCount: source.tiles.size,
          expectedPixel,
          coverageLeft,
          coverageRight,
          canvasUnique: unique(canvasPixels),
          targetUnique: unique(targetPixels),
        };
      })()`);
      assert.equal(result.sourceTileCount, 1024);
      assert.deepEqual(result.canvasUnique, [result.expectedPixel]);
      assert.deepEqual(result.targetUnique, [result.expectedPixel]);
      assert.deepEqual(result.coverageLeft, [199, 40, 80, 128]);
      assert.deepEqual(result.coverageRight, [0, 0, 0, 0]);
    });

    await isolatedTest(t, browser, 'LayerSurface transformation methods ignore non-finite matrices and normalize DOMMatrix2DInit', async () => {
      const result = await browser.evaluate(`(() => {
        const nativeCanvas = document.createElement('canvas');
        nativeCanvas.width = 32;
        nativeCanvas.height = 32;
        const native = nativeCanvas.getContext('2d');
        const sparse = createLayerSurface(32, 32).getContext('2d');
        const values = context => {
          const matrix = context.getTransform();
          return [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f];
        };
        native.setTransform(1, 0, 0, 1, 7, 8);
        sparse.setTransform(1, 0, 0, 1, 7, 8);
        const operations = [
          context => context.translate(NaN, 0),
          context => context.rotate(Infinity),
          context => context.scale(2, Infinity),
          context => context.transform(1, 0, 0, 1, 0, NaN),
          context => context.setTransform(1, 0, 0, 1, Infinity, 0),
        ];
        const transformResults = operations.map(operation => {
          operation(native);
          operation(sparse);
          return JSON.stringify(values(native)) === JSON.stringify(values(sparse));
        });
        for (const context of [native, sparse]) {
          context.setTransform({ a: 2, d: 3 });
        }
        const partial = JSON.stringify(values(native)) === JSON.stringify(values(sparse));
        for (const context of [native, sparse]) {
          context.setTransform({ m11: 3, m22: 4, m41: 5, m42: 6 });
        }
        const aliases = JSON.stringify(values(native)) === JSON.stringify(values(sparse));
        const beforeInvalidObject = values(native);
        for (const context of [native, sparse]) context.setTransform({ a: Infinity, d: 2 });
        const nonFiniteObjectIgnored = JSON.stringify(values(native)) === JSON.stringify(values(sparse)) &&
          JSON.stringify(values(native)) === JSON.stringify(beforeInvalidObject);
        const beforeNative = values(native);
        const beforeSparse = values(sparse);
        let nativeConflict = null;
        let sparseConflict = null;
        try { native.setTransform({ a: 2, m11: 4 }); } catch (error) { nativeConflict = error.name; }
        try { sparse.setTransform({ a: 2, m11: 4 }); } catch (error) { sparseConflict = error.name; }
        const conflictPreserved = JSON.stringify(values(native)) === JSON.stringify(values(sparse)) &&
          JSON.stringify(values(native)) === JSON.stringify(beforeNative) &&
          JSON.stringify(values(sparse)) === JSON.stringify(beforeSparse);
        native.setTransform(1, 0, 0, 1, 5, 6);
        sparse.setTransform(1, 0, 0, 1, 5, 6);
        for (const context of [native, sparse]) context.fillRect(1, 1, 2, 2);
        const nativePixels = native.getImageData(0, 0, 32, 32).data;
        const sparsePixels = sparse.getImageData(0, 0, 32, 32).data;
        const drawsMatch = nativePixels.every((value, index) => value === sparsePixels[index]);
        return { transformResults, partial, aliases, nonFiniteObjectIgnored, nativeConflict, sparseConflict, conflictPreserved, drawsMatch };
      })()`);
      assert.ok(result.transformResults.every(Boolean));
      assert.equal(result.partial, true);
      assert.equal(result.aliases, true);
      assert.equal(result.nonFiniteObjectIgnored, true);
      assert.equal(result.nativeConflict, 'TypeError');
      assert.equal(result.sparseConflict, 'TypeError');
      assert.equal(result.conflictPreserved, true);
      assert.equal(result.drawsMatch, true);
    });

    await isolatedTest(t, browser, 'LayerSurface readTile rejects invalid indices and retains partial edge-tile dimensions', async () => {
      const result = await browser.evaluate(`(() => {
        const surface = createLayerSurface(257, 259);
        const edge = surface.readTile(1, 1);
        return {
          invalid: [surface.readTile(-1, 0), surface.readTile(0, -1), surface.readTile(0.5, 0),
            surface.readTile(NaN, 0), surface.readTile(Infinity, 0), surface.readTile(Number.MAX_SAFE_INTEGER, 0)],
          outside: surface.readTile(2, 0),
          edgeSize: edge ? [edge.width, edge.height] : null,
        };
      })()`);
      assert.deepEqual(result.invalid, [null, null, null, null, null, null]);
      assert.equal(result.outside, null);
      assert.deepEqual(result.edgeSize, [1, 3]);
    });

    await isolatedTest(t, browser, 'LayerSurface context properties ignore invalid values and retain the last valid state', async () => {
      const result = await browser.evaluate(`(() => {
        const nativeCanvas = document.createElement('canvas');
        nativeCanvas.width = 2;
        nativeCanvas.height = 2;
        const native = nativeCanvas.getContext('2d');
        const sparse = createLayerSurface(2, 2).getContext('2d');
        native.globalAlpha = sparse.globalAlpha = 0.4;
        native.globalAlpha = sparse.globalAlpha = 2;
        native.globalAlpha = sparse.globalAlpha = NaN;
        native.globalCompositeOperation = sparse.globalCompositeOperation = 'copy';
        native.globalCompositeOperation = sparse.globalCompositeOperation = 'not-a-composite-operation';
        native.fillStyle = sparse.fillStyle = '#ff0000';
        native.fillStyle = sparse.fillStyle = 'not-a-css-color';
        return {
          nativeAlpha: native.globalAlpha,
          sparseAlpha: sparse.globalAlpha,
          nativeComposite: native.globalCompositeOperation,
          sparseComposite: sparse.globalCompositeOperation,
          nativeFill: native.fillStyle,
          sparseFill: sparse.fillStyle,
        };
      })()`);
      assert.deepEqual(result, {
        nativeAlpha: 0.4,
        sparseAlpha: 0.4,
        nativeComposite: 'copy',
        sparseComposite: 'copy',
        nativeFill: '#ff0000',
        sparseFill: '#ff0000',
      });
    });

    await isolatedTest(t, browser, 'extreme minification preserves native Canvas source-coverage compositing', async () => {
      const result = await browser.evaluate(`(() => {
        const width = 1024;
        const height = 768;
        const targetWidth = 100;
        const targetHeight = 80;
        const sparseCanvas = document.createElement('canvas');
        sparseCanvas.width = width;
        sparseCanvas.height = height;
        const sparseCanvasContext = sparseCanvas.getContext('2d');
        sparseCanvasContext.fillStyle = 'rgba(32, 96, 224, 0.6)';
        sparseCanvasContext.fillRect(400, 300, 100, 100);
        const sparseSurface = createLayerSurface(width, height);
        sparseSurface.getContext('2d').drawImage(sparseCanvas, 0, 0);
        const baseColorCanvas = document.createElement('canvas');
        baseColorCanvas.width = width;
        baseColorCanvas.height = height;
        const baseColorCanvasContext = baseColorCanvas.getContext('2d');
        baseColorCanvasContext.fillStyle = '#e02020';
        baseColorCanvasContext.fillRect(0, 0, width, height);
        baseColorCanvasContext.clearRect(256, 256, 256, 256);
        const baseColorSurface = createLayerSurface(width, height);
        baseColorSurface.setBaseColor([224, 32, 32, 255], false);
        baseColorSurface.getContext('2d').clearRect(256, 256, 256, 256);
        const sources = [
          { name: 'sparse', canvas: sparseCanvas, surface: sparseSurface },
          { name: 'baseColor', canvas: baseColorCanvas, surface: baseColorSurface },
        ];
        const operations = ['source-in', 'source-out', 'destination-in', 'destination-atop', 'copy'];
        const placements = [
          { name: 'minified', x: 20.2, y: 30.2, width: width * 0.0015, height: height * 0.0015 },
          { name: 'scaled', x: -80.25, y: -60.5, width: width * 1.5, height: height * 1.5 },
        ];
        const output = {};
        for (const source of sources) {
          for (const placement of placements) {
            for (const operation of operations) {
              const makeTarget = () => {
                const canvas = document.createElement('canvas');
                canvas.width = targetWidth;
                canvas.height = targetHeight;
                const context = canvas.getContext('2d');
                context.fillStyle = '#d02040';
                context.fillRect(0, 0, targetWidth, targetHeight);
                context.globalAlpha = 0.73;
                context.globalCompositeOperation = operation;
                context.imageSmoothingEnabled = false;
                return { canvas, context };
              };
              const native = makeTarget();
              const actual = makeTarget();
              native.context.drawImage(source.canvas, 0, 0, width, height,
                placement.x, placement.y, placement.width, placement.height);
              source.surface.drawToContext(actual.context, 0, 0, width, height,
                placement.x, placement.y, placement.width, placement.height);
              const expected = native.context.getImageData(0, 0, targetWidth, targetHeight).data;
              const received = actual.context.getImageData(0, 0, targetWidth, targetHeight).data;
              let differences = 0;
              let maximumDifference = 0;
              for (let index = 0; index < expected.length; index++) {
                const difference = Math.abs(expected[index] - received[index]);
                if (difference) differences++;
                maximumDifference = Math.max(maximumDifference, difference);
              }
              output[source.name + ':' + placement.name + ':' + operation] = { differences, maximumDifference };
            }
          }
        }
        return output;
      })()`);
      for (const [operation, comparison] of Object.entries(result)) {
        assert.deepEqual(comparison, { differences: 0, maximumDifference: 0 }, `${operation} must preserve native full-canvas source coverage`);
      }
    });

    await isolatedTest(t, browser, 'extreme minification respects image smoothing and does not add fractional edge clipping', async () => {
      const result = await browser.evaluate(`(() => {
        const width = 1024;
        const height = 768;
        const targetWidth = 48;
        const targetHeight = 40;
        const solidCanvas = document.createElement('canvas');
        solidCanvas.width = width;
        solidCanvas.height = height;
        const solidContext = solidCanvas.getContext('2d');
        solidContext.fillStyle = '#17395b';
        solidContext.fillRect(0, 0, width, height);
        const solidSurface = createLayerSurface(width, height);
        solidSurface.getContext('2d').drawImage(solidCanvas, 0, 0);
        const nativeEdgeCanvas = document.createElement('canvas');
        nativeEdgeCanvas.width = targetWidth;
        nativeEdgeCanvas.height = targetHeight;
        const sparseEdgeCanvas = document.createElement('canvas');
        sparseEdgeCanvas.width = targetWidth;
        sparseEdgeCanvas.height = targetHeight;
        const nativeEdge = nativeEdgeCanvas.getContext('2d');
        const sparseEdge = sparseEdgeCanvas.getContext('2d');
        nativeEdge.imageSmoothingEnabled = false;
        sparseEdge.imageSmoothingEnabled = false;
        nativeEdge.drawImage(solidCanvas, 0, 0, width, height, 20.2, 30.2, width * 0.0015, height * 0.0015);
        solidSurface.drawToContext(sparseEdge, 0, 0, width, height, 20.2, 30.2, width * 0.0015, height * 0.0015);
        const nativeEdgePixels = nativeEdge.getImageData(0, 0, targetWidth, targetHeight).data;
        const sparseEdgePixels = sparseEdge.getImageData(0, 0, targetWidth, targetHeight).data;
        let edgeDifferences = 0;
        for (let index = 0; index < nativeEdgePixels.length; index++) {
          if (nativeEdgePixels[index] !== sparseEdgePixels[index]) edgeDifferences++;
        }
        const patternCanvas = document.createElement('canvas');
        patternCanvas.width = width;
        patternCanvas.height = height;
        const patternContext = patternCanvas.getContext('2d');
        patternContext.fillStyle = '#ff0000';
        patternContext.fillRect(0, 0, 333, height);
        patternContext.fillStyle = '#0000ff';
        patternContext.fillRect(333, 0, width - 333, height);
        const patternSurface = createLayerSurface(width, height);
        patternSurface.getContext('2d').drawImage(patternCanvas, 0, 0);
        const nativePatternCanvas = document.createElement('canvas');
        nativePatternCanvas.width = targetWidth;
        nativePatternCanvas.height = targetHeight;
        const sparsePatternCanvas = document.createElement('canvas');
        sparsePatternCanvas.width = targetWidth;
        sparsePatternCanvas.height = targetHeight;
        const nativePattern = nativePatternCanvas.getContext('2d');
        const sparsePattern = sparsePatternCanvas.getContext('2d');
        nativePattern.imageSmoothingEnabled = true;
        sparsePattern.imageSmoothingEnabled = true;
        nativePattern.drawImage(patternCanvas, 0, 0, width, height, 10, 10.2, width * 0.0015, height * 0.0015);
        patternSurface.drawToContext(sparsePattern, 0, 0, width, height, 10, 10.2, width * 0.0015, height * 0.0015);
        const nativeSmoothPixels = nativePattern.getImageData(0, 0, targetWidth, targetHeight).data;
        const sparseSmoothPixels = sparsePattern.getImageData(0, 0, targetWidth, targetHeight).data;
        let smoothMaximumDifference = 0;
        for (let index = 0; index < nativeSmoothPixels.length; index++) {
          smoothMaximumDifference = Math.max(smoothMaximumDifference, Math.abs(nativeSmoothPixels[index] - sparseSmoothPixels[index]));
        }
        const nativeSample = Array.from(nativePattern.getImageData(10, 10, 1, 1).data);
        const sparseSample = Array.from(sparsePattern.getImageData(10, 10, 1, 1).data);
        return { edgeDifferences, smoothMaximumDifference, nativeSample, sparseSample };
      })()`);
      assert.equal(result.edgeDifferences, 0, 'fractional destination bounds must not add an extra antialiased clip');
      assert.ok(result.smoothMaximumDifference <= 6, `smoothed samples diverged from native Canvas by ${result.smoothMaximumDifference}`);
      assert.ok(result.nativeSample[0] > 0 && result.nativeSample[0] < 255 && result.nativeSample[2] > 0 && result.nativeSample[2] < 255);
      assert.ok(result.sparseSample[0] > 0 && result.sparseSample[0] < 255 && result.sparseSample[2] > 0 && result.sparseSample[2] < 255);
      assert.equal(result.sparseSample[3], 255);
    });

    await isolatedTest(t, browser, 'LayerSurface pixel methods match native Canvas integer and dirty-rectangle semantics', async () => {
      const result = await browser.evaluate(`(() => {
        const nativeCanvas = document.createElement('canvas');
        nativeCanvas.width = 6;
        nativeCanvas.height = 5;
        const native = nativeCanvas.getContext('2d', { willReadFrequently: true });
        const surface = createLayerSurface(6, 5);
        const custom = surface.getContext('2d');
        const image = native.createImageData(4, 3);
        for (let y = 0; y < image.height; y++) {
          for (let x = 0; x < image.width; x++) {
            const offset = (y * image.width + x) * 4;
            image.data.set([x * 40 + 10, y * 60 + 20, x + y, 255], offset);
          }
        }
        native.putImageData(image, -0.5, 0.5);
        custom.putImageData(image, -0.5, 0.5);
        native.putImageData(image, 2, 1, 3, 2, -2, -2);
        custom.putImageData(image, 2, 1, 3, 2, -2, -2);
        const nativePixels = Array.from(native.getImageData(0, 0, 6, 5).data);
        const customPixels = Array.from(custom.getImageData(0, 0, 6, 5).data);
        const nativeRead = Array.from(native.getImageData(-0.5, -0.5, 3, 2).data);
        const customRead = Array.from(custom.getImageData(-0.5, -0.5, 3, 2).data);
        const nativeNegativeRead = Array.from(native.getImageData(2.5, 1.5, -2.5, -1.5).data);
        const customNegativeRead = Array.from(custom.getImageData(2.5, 1.5, -2.5, -1.5).data);
        let zeroSizeError = null;
        try { custom.getImageData(0, 0, 0, 1); } catch (error) { zeroSizeError = error.name; }
        return {
          nativePixels,
          customPixels,
          nativeRead,
          customRead,
          nativeNegativeRead,
          customNegativeRead,
          zeroSizeError,
        };
      })()`);
      assert.deepEqual(result.customPixels, result.nativePixels);
      assert.deepEqual(result.customRead, result.nativeRead);
      assert.deepEqual(result.customNegativeRead, result.nativeNegativeRead);
      assert.equal(result.zeroSizeError, 'IndexSizeError');
    });

}

if (require.main === module) {
  test('LayerSurface and clipboard retain native Canvas and PNG behavior', {
    timeout: 60000,
  }, async t => {
    if (collectCoverage) clearCoverageCapture('canvas-primary', root);
    let browser;
    try {
      browser = await ChromiumSession.launch(root, { width: 900, height: 700, deviceScaleFactor: 1, coverage: collectCoverage });
    } catch (error) {
      const artifacts = writeFailureArtifacts(root, {
        testName: 'canvas-compatibility-browser-launch',
        error,
        metadata: { suite: 'canvas-compatibility', phase: 'browser-launch', deviceScaleFactor: 1 },
        captureErrors: ['Chromium did not produce an active page session; screenshot and page state are unavailable.'],
      });
      error.message = `${error.message}\nFailure artifacts: ${artifacts.relativeDirectory}`;
      t.diagnostic(`Failure artifacts saved to ${artifacts.relativeDirectory}`);
      throw error;
    }
    try {
      await runCanvasCompatibilityTests(t, browser);
    } catch (error) {
      try {
        const artifacts = await browser.captureFailureArtifacts(root, {
          testName: 'canvas-compatibility-suite',
          error,
          metadata: { suite: 'canvas-compatibility', phase: 'suite', deviceScaleFactor: 1 },
        });
        error.message = `${error.message}\nFailure artifacts: ${artifacts.relativeDirectory}`;
        t.diagnostic(`Failure artifacts saved to ${artifacts.relativeDirectory}`);
      } catch (captureError) {
        error.message = `${error.message}\nFailure artifact capture also failed: ${captureError.message}`;
      }
      throw error;
    } finally {
      try {
        if (collectCoverage) saveCoverageCapture('canvas-primary', await browser.stopCoverage(), root);
      } finally {
        await browser.close();
      }
    }
  });

  test('partial viewport redraw remains pixel-identical at DPR 2 and fractional zoom levels', {
    timeout: 30000,
  }, async t => {
    if (collectCoverage) clearCoverageCapture('canvas-dpr2', root);
    let browser;
    try {
      browser = await ChromiumSession.launch(root, { width: 1100, height: 820, deviceScaleFactor: 2, coverage: collectCoverage });
    } catch (error) {
      const artifacts = writeFailureArtifacts(root, {
        testName: 'canvas-dpr2-browser-launch',
        error,
        metadata: { suite: 'canvas-compatibility', phase: 'browser-launch', deviceScaleFactor: 2 },
        captureErrors: ['Chromium did not produce an active page session; screenshot and page state are unavailable.'],
      });
      error.message = `${error.message}\nFailure artifacts: ${artifacts.relativeDirectory}`;
      t.diagnostic(`Failure artifacts saved to ${artifacts.relativeDirectory}`);
      throw error;
    }
    try {
      const result = await browser.evaluate(`(async () => {
        initCanvas(270, 210, '#c34725');
        state.gridEnabled = true;
        state.gridSize = 7;
        const cases = [];
        for (const scale of [0.23, 0.73, 1.35, 2.4]) {
          state.view = { x: 74.25, y: 58.5, scale };
          renderBase();
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const context = activeLayer().canvas.getContext('2d');
          context.fillStyle = '#159dff';
          context.fillRect(12, 10, 26, 19);
          invalidateCompositeRect({ x: 12, y: 10, w: 26, h: 19 });
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const partial = viewCtx.getImageData(0, 0, viewCanvas.width, viewCanvas.height).data;
          renderBase();
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const full = viewCtx.getImageData(0, 0, viewCanvas.width, viewCanvas.height).data;
          let mismatches = 0;
          for (let index = 0; index < partial.length; index++) if (partial[index] !== full[index]) mismatches++;
          cases.push({ scale, mismatches });
        }
        return { dpr: DPRX, cases };
      })()`);
      assert.equal(result.dpr, 2);
      assert.deepEqual(result.cases, [
        { scale: 0.23, mismatches: 0 },
        { scale: 0.73, mismatches: 0 },
        { scale: 1.35, mismatches: 0 },
        { scale: 2.4, mismatches: 0 },
      ]);
      browser.assertNoExternalRequests();
      browser.assertNoNetworkFailures();
      assert.deepEqual(browser.runtimeErrors, []);
      assert.deepEqual(browser.consoleErrors, []);
    } catch (error) {
      try {
        const artifacts = await browser.captureFailureArtifacts(root, {
          testName: 'partial viewport redraw remains pixel-identical at DPR 2 and fractional zoom levels',
          error,
          metadata: { suite: 'canvas-compatibility', phase: 'dpr2', deviceScaleFactor: 2 },
        });
        error.message = `${error.message}\nFailure artifacts: ${artifacts.relativeDirectory}`;
        t.diagnostic(`Failure artifacts saved to ${artifacts.relativeDirectory}`);
      } catch (captureError) {
        error.message = `${error.message}\nFailure artifact capture also failed: ${captureError.message}`;
      }
      throw error;
    } finally {
      try {
        if (collectCoverage) saveCoverageCapture('canvas-dpr2', await browser.stopCoverage(), root);
      } finally {
        await browser.close();
      }
    }
  });
}

module.exports = { runCanvasCompatibilityTests };
