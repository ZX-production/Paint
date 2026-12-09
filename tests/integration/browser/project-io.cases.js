'use strict';

const assert = require('node:assert/strict');
const { verifyProjectFileRoundTrip } = require('./project-roundtrip.helper');

function pngCrc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, payload) {
  const typeBytes = Buffer.from(type, 'ascii');
  const chunk = Buffer.alloc(payload.length + 12);
  chunk.writeUInt32BE(payload.length, 0);
  typeBytes.copy(chunk, 4);
  payload.copy(chunk, 8);
  chunk.writeUInt32BE(pngCrc32(chunk.subarray(4, 8 + payload.length)), 8 + payload.length);
  return chunk;
}

function makePngFixture({ colorType, pixels, palette = null, transparency = null }) {
  const channels = ({ 0: 1, 2: 3, 3: 1, 6: 4 })[colorType];
  if (!channels || pixels.length !== 2 * channels) throw new Error('Invalid PNG fixture pixel data.');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  const scanline = Buffer.from([0, ...pixels]);
  const chunks = [makePngChunk('IHDR', ihdr)];
  if (palette) chunks.push(makePngChunk('PLTE', Buffer.from(palette)));
  if (transparency) chunks.push(makePngChunk('tRNS', Buffer.from(transparency)));
  chunks.push(makePngChunk('IDAT', require('node:zlib').deflateSync(scanline)));
  chunks.push(makePngChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ...chunks]);
}

function makeBmpFixture({ bitsPerPixel, compression = 0, dibSize = 40 }) {
  const width = 2;
  const height = 1;
  const maskBytes = dibSize === 40 && compression === 3 ? 12 : 0;
  const pixelOffset = 14 + dibSize + maskBytes;
  const rowStride = Math.ceil(width * bitsPerPixel / 32) * 4;
  const pixelBytes = Buffer.alloc(rowStride);
  if (bitsPerPixel === 24) {
    pixelBytes.set([0, 0, 255, 0, 255, 0], 0);
  } else if (bitsPerPixel === 32) {
    pixelBytes.set([0, 0, 255, 0, 0, 255, 0, 128], 0);
  }
  const file = Buffer.alloc(pixelOffset + pixelBytes.length);
  file.writeUInt16LE(0x4d42, 0);
  file.writeUInt32LE(file.length, 2);
  file.writeUInt32LE(pixelOffset, 10);
  file.writeUInt32LE(dibSize, 14);
  file.writeInt32LE(width, 18);
  file.writeInt32LE(height, 22);
  file.writeUInt16LE(1, 26);
  file.writeUInt16LE(bitsPerPixel, 28);
  file.writeUInt32LE(compression, 30);
  file.writeUInt32LE(pixelBytes.length, 34);
  if (dibSize >= 56) {
    file.writeUInt32LE(0x00ff0000, 54);
    file.writeUInt32LE(0x0000ff00, 58);
    file.writeUInt32LE(0x000000ff, 62);
    file.writeUInt32LE(0xff000000, 66);
  } else if (maskBytes) {
    file.writeUInt32LE(0x00ff0000, 54);
    file.writeUInt32LE(0x0000ff00, 58);
    file.writeUInt32LE(0x000000ff, 62);
  }
  pixelBytes.copy(file, pixelOffset);
  return file;
}

module.exports = [
  {
    freshPage: true,
    name: 'project import rejects numerically unsafe dimensions and accepts more than 512 layers',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(7, 5, '345678FF');
        const originalLayers = state.layers;
        const originalCanvas = state.layers[0].canvas;
        const buildFile = metadata => {
          const bytes = new TextEncoder().encode(JSON.stringify(metadata));
          const footer = new Uint8Array(12);
          new DataView(footer.buffer).setBigUint64(0, BigInt(bytes.length), true);
          footer.set([0x53, 0x46, 0x54, 0x35], 8);
          return new File([new Uint8Array([0x53, 0x46, 0x50, 0x35]), bytes, footer], 'resource-limit.paint');
        };
        const base = {
          format: 'SingleFilePaint', version: 5, width: 1, height: 1, activeLayerIndex: 0, tileSize: LAYER_TILE_SIZE,
          layers: [{ name: 'Layer', visible: true, baseColor: null, tiles: [] }],
        };
        let dimensionError = null;
        try { await openProjectFile(buildFile({ ...base, width: Number.MAX_SAFE_INTEGER + 1 })); }
        catch (error) { dimensionError = error; }
        const dimensionRejected = !!dimensionError && state.layers === originalLayers &&
          state.layers[0].canvas === originalCanvas && state.canvasW === 7 && state.canvasH === 5;
        const manyLayers = Array.from({ length: 513 }, (_, index) => ({
          name: 'Layer ' + (index + 1), visible: true, baseColor: null, tiles: [],
        }));
        await openProjectFile(buildFile({ ...base, layers: manyLayers }));
        return {
          dimensionRejected,
          dimensionMessage: dimensionError?.message || '',
          importedLayerCount: state.layers.length,
          importedDimensions: [state.canvasW, state.canvasH],
        };
      })()`);
      assert.equal(result.dimensionRejected, true);
      assert.match(result.dimensionMessage, /некоррект|цел|безопас|числ|размер/i);
      assert.equal(result.importedLayerCount, 513);
      assert.deepEqual(result.importedDimensions, [1, 1]);
    },
  },

  {
    freshPage: true,
    name: 'raster tile import accepts a side longer than the former application ceiling',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const source = document.createElement('canvas');
        source.width = 32769;
        source.height = 1;
        const context = source.getContext('2d');
        context.fillStyle = '#2468AC';
        context.fillRect(0, 0, source.width, 1);
        const token = beginDocumentLoadToken();
        const surface = await importRasterSourceToLayerSurface(source, source.width, source.height, token, true);
        const lastTile = surface.getTile(128, 0, false);
        const lastPixel = lastTile.canvas.getContext('2d').getImageData(0, 0, 1, 1).data;
        const result = {
          width: surface.width,
          height: surface.height,
          tileCount: surface.tiles.size,
          lastTileWidth: lastTile.width,
          lastPixel: Array.from(lastPixel),
        };
        releaseImportedImageSurface(surface);
        return result;
      })()`);
      assert.equal(result.width, 32769);
      assert.equal(result.height, 1);
      assert.equal(result.tileCount, 129);
      assert.equal(result.lastTileWidth, 1);
      assert.deepEqual(result.lastPixel, [36, 104, 172, 255]);
    },
  },
  {
    name: 'PNG opacity probing matches decoded alpha for RGB, grayscale, indexed and RGBA files',
    freshPage: true,
    run: async browser => {
      const fixtures = [
        { name: 'rgb-opaque.png', bytes: makePngFixture({ colorType: 2, pixels: [240, 20, 30, 10, 220, 40] }), expectedOpaque: true, expectedAlpha: [255, 255] },
        { name: 'rgb-trns.png', bytes: makePngFixture({ colorType: 2, pixels: [240, 20, 30, 10, 220, 40], transparency: [0, 240, 0, 20, 0, 30] }), expectedOpaque: false, expectedAlpha: [0, 255] },
        { name: 'gray-opaque.png', bytes: makePngFixture({ colorType: 0, pixels: [32, 200] }), expectedOpaque: true, expectedAlpha: [255, 255] },
        { name: 'gray-trns.png', bytes: makePngFixture({ colorType: 0, pixels: [128, 200], transparency: [0, 128] }), expectedOpaque: false, expectedAlpha: [0, 255] },
        { name: 'indexed-opaque.png', bytes: makePngFixture({ colorType: 3, pixels: [0, 1], palette: [240, 20, 30, 10, 220, 40] }), expectedOpaque: true, expectedAlpha: [255, 255] },
        { name: 'indexed-trns.png', bytes: makePngFixture({ colorType: 3, pixels: [0, 1], palette: [240, 20, 30, 10, 220, 40], transparency: [0, 255] }), expectedOpaque: false, expectedAlpha: [0, 255] },
        { name: 'rgba.png', bytes: makePngFixture({ colorType: 6, pixels: [240, 20, 30, 0, 10, 220, 40, 128] }), expectedOpaque: false, expectedAlpha: [0, 128] },
      ];
      const encodedFixtures = fixtures.map(fixture => ({ ...fixture, bytes: fixture.bytes.toString('base64') }));
      const result = await browser.evaluate(`(async () => {
        const fixtures = ${JSON.stringify(encodedFixtures.map(({ name, bytes, expectedOpaque, expectedAlpha }) => ({ name, bytes, expectedOpaque, expectedAlpha })))};
        const decodeAlpha = async file => {
          const bitmap = await createImageBitmap(file);
          try {
            const canvas = document.createElement('canvas');
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            const context = canvas.getContext('2d', { willReadFrequently: true });
            context.drawImage(bitmap, 0, 0);
            const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
            return Array.from({ length: bitmap.width * bitmap.height }, (_, index) => pixels[index * 4 + 3]);
          } finally { bitmap.close(); }
        };
        const results = [];
        for (const fixture of fixtures) {
          const binary = atob(fixture.bytes);
          const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
          const file = new File([bytes], fixture.name, { type: 'image/png' });
          const detectedOpaque = await isOpaquePngFile(file);
          const dispatchedOpaque = await isKnownOpaqueRasterSource(file, bytes.subarray(0, 12));
          const decodedAlpha = await decodeAlpha(file);
          results.push({ name: fixture.name, detectedOpaque, dispatchedOpaque, decodedAlpha, expectedOpaque: fixture.expectedOpaque, expectedAlpha: fixture.expectedAlpha });
        }
        const signature = [137, 80, 78, 71, 13, 10, 26, 10];
        const makeHeader = (length = 13, colorType = 2) => {
          const bytes = new Uint8Array(29);
          bytes.set(signature, 0);
          new DataView(bytes.buffer).setUint32(8, length, false);
          bytes.set([73, 72, 68, 82], 12);
          bytes[25] = colorType;
          return bytes;
        };
        const shortFile = new File([new Uint8Array(10)], 'short.png', { type: 'image/png' });
        const invalidSignature = makeHeader();
        invalidSignature[0] = 0;
        const invalidIhdrLength = makeHeader(12);
        const invalidColorType = makeHeader(13, 4);
        const oversizedChunk = new Uint8Array(41);
        oversizedChunk.set(makeHeader());
        new DataView(oversizedChunk.buffer).setUint32(33, 200, false);
        oversizedChunk.set([73, 68, 65, 84], 37);
        const endChunk = new Uint8Array(45);
        endChunk.set(makeHeader());
        endChunk.set([0, 0, 0, 0, 73, 69, 78, 68], 33);
        const malformed = await Promise.all([
          isOpaquePngFile(shortFile),
          isOpaquePngFile(new File([invalidSignature], 'bad-signature.png')),
          isOpaquePngFile(new File([invalidIhdrLength], 'bad-length.png')),
          isOpaquePngFile(new File([invalidColorType], 'bad-color.png')),
          isOpaquePngFile(new File([oversizedChunk], 'bad-chunk.png')),
          isOpaquePngFile(new File([endChunk], 'empty-end.png')),
        ]);
        const abortController = new AbortController();
        abortController.abort(new DOMException('probe cancelled', 'AbortError'));
        let abortedProbeName = '';
        try {
          await isOpaquePngFile(new File([fixtures[0].bytes], 'aborted.png'), abortController.signal);
        } catch (error) {
          abortedProbeName = error.name;
        }
        const jpegSignature = new Uint8Array([0xff, 0xd8, 0xff, 0x00]);
        const jpegOpaque = await isKnownOpaqueRasterSource(new File([jpegSignature], 'opaque.jpg'), jpegSignature);
        const unknownSignature = new Uint8Array([0x00, 0x01, 0x02, 0x03]);
        const unknownOpaque = await isKnownOpaqueRasterSource(new File([unknownSignature], 'unknown.bin'), unknownSignature);
        const cycle = new Error('ordinary image failure');
        cycle.cause = cycle;
        const imageMessages = {
          conflict: imageOpenErrorMessage({ code: 'DOCUMENT_LOAD_CONFLICT' }, 'decode'),
          rollback: imageOpenErrorMessage({ code: 'IMAGE_OPEN_ROLLBACK_FAILED' }, 'commit'),
          memoryName: imageOpenErrorMessage(new DOMException('memory pressure', 'QuotaExceededError'), 'decode'),
          memoryMessage: imageOpenErrorMessage(new Error('failed to allocate canvas memory'), 'import'),
          memoryCause: imageOpenErrorMessage(new Error('wrapper', { cause: new DOMException('context unavailable', 'CanvasContextUnavailableError') }), 'prepare'),
          cycleFallback: imageOpenErrorMessage(cycle, 'read'),
          decode: imageOpenErrorMessage(new Error('decode'), 'decode'),
          commit: imageOpenErrorMessage(new Error('commit'), 'commit'),
          import: imageOpenErrorMessage(new Error('import'), 'import'),
          fallback: imageOpenErrorMessage(new Error('generic'), 'prepare'),
        };
        const importSource = document.createElement('canvas');
        importSource.width = 300;
        importSource.height = 300;
        importSource.getContext('2d').fillRect(0, 0, 300, 300);
        const importToken = beginDocumentLoadToken();
        const importProgress = [];
        let importFailure = '';
        try {
          await importRasterSourceToLayerSurface(importSource, 300, 300, importToken, false, (processed, total) => {
            importProgress.push([processed, total]);
            if (processed === 1) throw new Error('intentional tile import failure');
          });
        } catch (error) {
          importFailure = error.message;
        }
        results.push({ diagnostics: { malformed, abortedProbeName, jpegOpaque, unknownOpaque, imageMessages, importProgress, importFailure } });
        return results;
      })()`);
      assert.equal(result.length, fixtures.length + 1);
      const diagnostics = result[fixtures.length].diagnostics;
      assert.deepEqual(diagnostics.malformed, [false, false, false, false, false, false]);
      assert.equal(diagnostics.abortedProbeName, 'AbortError');
      assert.equal(diagnostics.jpegOpaque, true);
      assert.equal(diagnostics.unknownOpaque, false);
      assert.match(diagnostics.imageMessages.conflict, /документ изменился/i);
      assert.match(diagnostics.imageMessages.rollback, /восстановить предыдущий документ/i);
      assert.match(diagnostics.imageMessages.memoryName, /не хватило памяти/i);
      assert.match(diagnostics.imageMessages.memoryMessage, /не хватило памяти/i);
      assert.match(diagnostics.imageMessages.memoryCause, /не хватило памяти/i);
      assert.match(diagnostics.imageMessages.cycleFallback, /не удалось подготовить изображение/i);
      assert.match(diagnostics.imageMessages.decode, /декодировать изображение/i);
      assert.match(diagnostics.imageMessages.commit, /применить его не удалось/i);
      assert.match(diagnostics.imageMessages.import, /подготовить пиксели/i);
      assert.match(diagnostics.imageMessages.fallback, /не удалось подготовить изображение/i);
      assert.deepEqual(diagnostics.importProgress, [[1, 4]]);
      assert.match(diagnostics.importFailure, /intentional tile import failure/);
      for (const item of result.slice(0, fixtures.length)) {
        assert.equal(item.detectedOpaque, item.expectedOpaque, `${item.name}: opacity probe result`);
        assert.equal(item.dispatchedOpaque, item.expectedOpaque, `${item.name}: raster format dispatch result`);
        assert.deepEqual(item.decodedAlpha, item.expectedAlpha, `${item.name}: decoded alpha values`);
        assert.equal(item.detectedOpaque, item.decodedAlpha.every(alpha => alpha === 255), `${item.name}: probe must only classify fully opaque images as opaque`);
      }
    },
  },
  {
    name: 'WebP opacity probing matches decoded alpha and validates VP8, VP8L and VP8X feature flags',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const encode = async pixels => {
          const canvas = document.createElement('canvas');
          canvas.width = 2;
          canvas.height = 1;
          const context = canvas.getContext('2d');
          const imageData = context.createImageData(2, 1);
          imageData.data.set(pixels);
          context.putImageData(imageData, 0, 0);
          const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.95));
          if (!blob) throw new Error('Chromium did not encode WebP.');
          const file = new File([blob], 'probe.webp', { type: 'image/webp' });
          const bitmap = await createImageBitmap(file);
          try {
            const output = document.createElement('canvas');
            output.width = bitmap.width;
            output.height = bitmap.height;
            const outputContext = output.getContext('2d', { willReadFrequently: true });
            outputContext.drawImage(bitmap, 0, 0);
            const data = outputContext.getImageData(0, 0, bitmap.width, bitmap.height).data;
            return {
              detectedOpaque: await isOpaqueWebPFile(file),
              dispatchedOpaque: await isKnownOpaqueRasterSource(file, new Uint8Array(await file.slice(0, 12).arrayBuffer())),
              alpha: Array.from({ length: bitmap.width * bitmap.height }, (_, index) => data[index * 4 + 3]),
              firstChunk: String.fromCharCode(...new Uint8Array(await file.slice(12, 16).arrayBuffer())),
            };
          } finally { bitmap.close(); }
        };
        const makeWebpHeader = (type, payload) => {
          const bytes = new Uint8Array(20 + payload.length + (payload.length & 1));
          const view = new DataView(bytes.buffer);
          const ascii = (text, offset) => { for (let index = 0; index < text.length; index++) bytes[offset + index] = text.charCodeAt(index); };
          ascii('RIFF', 0);
          view.setUint32(4, bytes.length - 8, true);
          ascii('WEBP', 8);
          ascii(type, 12);
          view.setUint32(16, payload.length, true);
          bytes.set(payload, 20);
          return new File([bytes], 'header.webp', { type: 'image/webp' });
        };
        const synthetic = [];
        synthetic.push({ type: 'VP8 ', opaque: await isOpaqueWebPFile(makeWebpHeader('VP8 ', new Uint8Array(10))) });
        synthetic.push({ type: 'VP8X-no-alpha', opaque: await isOpaqueWebPFile(makeWebpHeader('VP8X', new Uint8Array(10))) });
        const vp8xAlpha = new Uint8Array(10);
        vp8xAlpha[0] = 0x10;
        synthetic.push({ type: 'VP8X-alpha', opaque: await isOpaqueWebPFile(makeWebpHeader('VP8X', vp8xAlpha)) });
        const vp8lOpaque = new Uint8Array([0x2f, 0, 0, 0, 0]);
        synthetic.push({ type: 'VP8L-no-alpha', opaque: await isOpaqueWebPFile(makeWebpHeader('VP8L', vp8lOpaque)) });
        const vp8lAlpha = new Uint8Array([0x2f, 0, 0, 0, 0x10]);
        synthetic.push({ type: 'VP8L-alpha', opaque: await isOpaqueWebPFile(makeWebpHeader('VP8L', vp8lAlpha)) });
        synthetic.push({ type: 'ALPH', opaque: await isOpaqueWebPFile(makeWebpHeader('ALPH', new Uint8Array(5))) });
        const opaque = await encode([240, 20, 30, 255, 10, 220, 40, 255]);
        const transparent = await encode([240, 20, 30, 0, 10, 220, 40, 128]);
        return { synthetic, opaque, transparent };
      })()`);
      assert.deepEqual(result.synthetic, [
        { type: 'VP8 ', opaque: true },
        { type: 'VP8X-no-alpha', opaque: true },
        { type: 'VP8X-alpha', opaque: false },
        { type: 'VP8L-no-alpha', opaque: true },
        { type: 'VP8L-alpha', opaque: false },
        { type: 'ALPH', opaque: false },
      ]);
      assert.equal(result.opaque.detectedOpaque, true, `Opaque WebP (${result.opaque.firstChunk}) must be classified as opaque.`);
      assert.equal(result.opaque.dispatchedOpaque, true);
      assert.ok(result.opaque.alpha.every(alpha => alpha === 255));
      assert.equal(result.transparent.detectedOpaque, false, `Transparent WebP (${result.transparent.firstChunk}) must not be classified as opaque.`);
      assert.equal(result.transparent.dispatchedOpaque, false);
      assert.ok(result.transparent.alpha.some(alpha => alpha < 255));
      assert.equal(result.opaque.detectedOpaque, result.opaque.alpha.every(alpha => alpha === 255));
      assert.equal(result.transparent.detectedOpaque, result.transparent.alpha.every(alpha => alpha === 255));
    },
  },
  {
    name: 'BMP opacity probing only skips pixel checks for supported opaque 24-bit BI_RGB files',
    freshPage: true,
    run: async browser => {
      const fixtures = [
        { name: '24bit-rgb.bmp', bytes: makeBmpFixture({ bitsPerPixel: 24 }), expectedOpaque: true, expectedAlpha: [255, 255], decode: true },
        { name: '32bit-rgb.bmp', bytes: makeBmpFixture({ bitsPerPixel: 32 }), expectedOpaque: false, expectedAlpha: [255, 255], decode: true },
        { name: '32bit-bitfields-alpha.bmp', bytes: makeBmpFixture({ bitsPerPixel: 32, compression: 3, dibSize: 56 }), expectedOpaque: false, expectedAlpha: [0, 128], decode: true },
        { name: '24bit-compressed.bmp', bytes: makeBmpFixture({ bitsPerPixel: 24, compression: 1 }), expectedOpaque: false, expectedAlpha: null, decode: false },
      ];
      const encodedFixtures = fixtures.map(fixture => ({ ...fixture, bytes: fixture.bytes.toString('base64') }));
      const result = await browser.evaluate(`(async () => {
        const fixtures = ${JSON.stringify(encodedFixtures.map(({ name, bytes, expectedOpaque, expectedAlpha, decode }) => ({ name, bytes, expectedOpaque, expectedAlpha, decode })))};
        const results = [];
        for (const fixture of fixtures) {
          const binary = atob(fixture.bytes);
          const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
          const file = new File([bytes], fixture.name, { type: 'image/bmp' });
          const detectedOpaque = await isOpaqueBmpFile(file);
          const dispatchedOpaque = await isKnownOpaqueRasterSource(file, bytes.subarray(0, 12));
          let alpha = null;
          if (fixture.decode) {
            try {
              const bitmap = await createImageBitmap(file);
              try {
                const canvas = document.createElement('canvas');
                canvas.width = bitmap.width;
                canvas.height = bitmap.height;
                const context = canvas.getContext('2d', { willReadFrequently: true });
                context.drawImage(bitmap, 0, 0);
                const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
                alpha = Array.from({ length: bitmap.width * bitmap.height }, (_, index) => pixels[index * 4 + 3]);
              } finally { bitmap.close(); }
            } catch (error) {
              return { decodeError: fixture.name + ': ' + error.message };
            }
          }
          results.push({ name: fixture.name, detectedOpaque, dispatchedOpaque, expectedOpaque: fixture.expectedOpaque, expectedAlpha: fixture.expectedAlpha, alpha, decode: fixture.decode });
        }
        return { results };
      })()`);
      assert.equal(result.decodeError, undefined, result.decodeError);
      assert.equal(result.results.length, fixtures.length);
      for (const item of result.results) {
        assert.equal(item.detectedOpaque, item.expectedOpaque, `${item.name}: opacity probe result`);
        assert.equal(item.dispatchedOpaque, item.expectedOpaque, `${item.name}: raster format dispatch result`);
        if (item.decode) assert.deepEqual(item.alpha, item.expectedAlpha, `${item.name}: decoded alpha values`);
      }
    },
  },
  {
    name: 'native project save and reopen preserve dimensions, layers, settings and actual pixels',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(18, 12, '000000FF');
        const first = state.layers[0];
        first.name = 'Background';
        first.visible = false;
        first.canvas.getContext('2d').fillStyle = 'rgb(220, 30, 40)';
        first.canvas.getContext('2d').fillRect(2, 3, 2, 2);
        layerAction('add');
        const second = activeLayer();
        second.name = 'Artwork';
        second.canvas.getContext('2d').fillStyle = 'rgb(15, 120, 230)';
        second.canvas.getContext('2d').fillRect(9, 5, 3, 2);
        state.primary = [12, 34, 56, 255];
        state.gridEnabled = true;
        state.gridSize = 13;
        state.fontSize = 27.5;
        state.sensitivity = 37;
        state.rectangleThickness = 5;
        setRectangleCornerDegree(135);
        setTool('rectangle');
        state.activeLayerIndex = 1;
        window.__savedProjectBlob = null;
        const originalOnTestFileSaved = onTestFileSaved;
        onTestFileSaved = (blob, filename) => {
          if (filename === 'canvas.paint') window.__savedProjectBlob = blob;
        };
        try {
          await saveProject();
        } finally {
          onTestFileSaved = originalOnTestFileSaved;
        }
        const blobSize = window.__savedProjectBlob?.size || 0;
        if (!blobSize) throw new Error('Project save did not produce a Blob.');
        const serializedBytes = new Uint8Array(await window.__savedProjectBlob.arrayBuffer());
        const serializedFooterOffset = serializedBytes.length - 16;
        const serializedFooter = new DataView(serializedBytes.buffer, serializedBytes.byteOffset + serializedFooterOffset, 16);
        const serializedMetadataLength = Number(serializedFooter.getBigUint64(0, true));
        const serializedMetadataStart = serializedFooterOffset - serializedMetadataLength;
        const serializedMetadata = JSON.parse(new TextDecoder().decode(serializedBytes.subarray(serializedMetadataStart, serializedFooterOffset)));
        initCanvas(5, 5, 'FFFFFFFF');
        await openProjectFile(new File([window.__savedProjectBlob], 'roundtrip.paint', { type: 'application/x-single-file-paint' }));
        const topPixel = Array.from(state.layers[1].canvas.getContext('2d').getImageData(10, 6, 1, 1).data);
        const bottomPixel = Array.from(state.layers[0].canvas.getContext('2d').getImageData(2, 3, 1, 1).data);
        return {
          blobSize,
          width: state.canvasW,
          height: state.canvasH,
          layers: state.layers.map(layer => ({ name: layer.name, visible: layer.visible })),
          activeLayerIndex: state.activeLayerIndex,
          primary: state.primary,
          gridEnabled: state.gridEnabled,
          gridSize: state.gridSize,
          fontSize: state.fontSize,
          sensitivity: state.sensitivity,
          tool: state.tool,
          rectangleThickness: state.rectangleThickness,
          rectangleCornerDegree: state.rectangleCornerDegree,
          rectangleControlThickness: document.querySelector('#extraGroup input[type="number"]')?.value ?? null,
          rectangleControlCorner: $('#rectangleCornerDegree')?.getAttribute('aria-valuenow') ?? null,
          serializedSensitivity: serializedMetadata.settings.sensitivity,
          serializedSensitivityScale: serializedMetadata.settings.sensitivityScale,
          serializedHasMetricSetting: Object.hasOwn(serializedMetadata.settings, 'sensitivityMetric'),
          serializedHasSourceSetting: Object.hasOwn(serializedMetadata.settings, 'wandSourceMode'),
          topPixel,
          bottomPixel,
          historyLength: state.history.length,
          historyIndex: state.historyIndex,
        };
      })()`);

      assert.ok(result.blobSize > 16);
      assert.equal(result.width, 18);
      assert.equal(result.height, 12);
      assert.deepEqual(result.layers, [
        { name: 'Background', visible: false },
        { name: 'Artwork', visible: true },
      ]);
      assert.equal(result.activeLayerIndex, 1);
      assert.deepEqual(result.primary, [12, 34, 56, 255]);
      assert.equal(result.gridEnabled, true);
      assert.equal(result.gridSize, 13);
      assert.equal(result.fontSize, 27.5);
      assert.equal(result.sensitivity, 37);
      assert.equal(result.tool, 'rectangle');
      assert.equal(result.rectangleThickness, 5);
      assert.equal(result.rectangleCornerDegree, 135);
      assert.equal(result.rectangleControlThickness, '5');
      assert.equal(result.rectangleControlCorner, '135');
      assert.equal(result.serializedSensitivity, 37);
      assert.equal(result.serializedSensitivityScale, 255);
      assert.equal(result.serializedHasMetricSetting, false);
      assert.equal(result.serializedHasSourceSetting, false);
      assert.deepEqual(result.topPixel, [15, 120, 230, 255]);
      assert.deepEqual(result.bottomPixel, [220, 30, 40, 255]);
      assert.equal(result.historyLength, 1);
      assert.equal(result.historyIndex, 0);
    },
  },
  {
    name: 'legacy project sensitivity percentages migrate to integer channel tolerance',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const writer = window.__testCreateProjectMemoryWriter();
        await ProjectSerializer.writeProject(writer, {
          width: 4,
          height: 3,
          activeLayerIndex: 0,
          tileSize: LAYER_TILE_SIZE,
          layers: [{ name: 'Legacy', visible: true, baseColor: [20, 40, 60, 255], tiles: [] }],
          settings: { sensitivity: 37, sensitivityMetric: 'weighted', wandSourceMode: 'merged' },
        }, { encodeTile: async () => { throw new Error('No tile payload expected.'); } });
        await writer.close();
        const blob = writer.getBlob();
        await openProjectFile(new File([blob], 'legacy-sensitivity.paint', { type: ProjectOutputWriter.MIME_TYPE }));
        return {
          sensitivity: state.sensitivity,
          hasMetricSetting: Object.hasOwn(state, 'sensitivityMetric'),
          hasSourceSetting: Object.hasOwn(state, 'wandSourceMode'),
          pixels: Array.from(activeLayer().canvas.getContext('2d').getImageData(0, 0, 1, 1).data),
        };
      })()`);
      assert.equal(result.sensitivity, 94, 'legacy 37% must migrate to the nearest integer channel tolerance');
      assert.equal(result.hasMetricSetting, false);
      assert.equal(result.hasSourceSetting, false);
      assert.deepEqual(result.pixels, [20, 40, 60, 255]);
    },
  },
  {
    name: 'history snapshots share base-color maps and invalidate them when a surface base color changes',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(520, 280, '123456FF');
        const surface = activeLayer().canvas;
        surface.setBaseColor([12, 34, 56, 255], false);
        const first = documentSnapshot(state.layers, state.canvasW, state.canvasH, state.activeLayerIndex);
        const second = documentSnapshot(state.layers, state.canvasW, state.canvasH, state.activeLayerIndex);
        const sharedBeforeChange = first.baseColors === second.baseColors;
        const oldColor = first.baseColors.get(surface).slice();
        surface.setBaseColor([90, 80, 70, 255], false);
        const third = documentSnapshot(state.layers, state.canvasW, state.canvasH, state.activeLayerIndex);
        return {
          sharedBeforeChange,
          invalidatedAfterChange: third.baseColors !== second.baseColors,
          oldColor,
          newColor: third.baseColors.get(surface) || null,
          newSnapshotReused: documentSnapshot(state.layers, state.canvasW, state.canvasH, state.activeLayerIndex).baseColors === third.baseColors,
        };
      })()`);
      assert.equal(result.sharedBeforeChange, true);
      assert.equal(result.invalidatedAfterChange, true);
      assert.deepEqual(result.oldColor, [12, 34, 56, 255]);
      assert.deepEqual(result.newColor, [90, 80, 70, 255]);
      assert.equal(result.newSnapshotReused, true);
    },
  },
  {
    freshPage: true,
    name: 'project save uses Blob download when the native file picker is unavailable',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(1024, 512, '00000000');
        const pickerDescriptor = Object.getOwnPropertyDescriptor(window, 'showSaveFilePicker');
        const clickDescriptor = Object.getOwnPropertyDescriptor(HTMLAnchorElement.prototype, 'click');
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        const errors = [];
        const downloads = [];
        showOperationError = message => errors.push(message);
        console.error = () => {};
        window.showSaveFilePicker = undefined;
        HTMLAnchorElement.prototype.click = function() {
          if (this.download) downloads.push({ name: this.download, href: this.href });
        };
        try { await saveProject(); }
        finally {
          showOperationError = originalError;
          console.error = originalConsoleError;
          if (pickerDescriptor) Object.defineProperty(window, 'showSaveFilePicker', pickerDescriptor);
          else delete window.showSaveFilePicker;
          if (clickDescriptor) Object.defineProperty(HTMLAnchorElement.prototype, 'click', clickDescriptor);
          else delete HTMLAnchorElement.prototype.click;
        }
        return { errors, downloads, saving: savingProject };
      })()`);
      assert.equal(result.saving, false);
      assert.deepEqual(result.errors, []);
      assert.equal(result.downloads.length, 1);
      assert.equal(result.downloads[0].name, 'canvas.paint');
      assert.match(result.downloads[0].href, /^blob:/);
    },
  },
  {
    name: 'project save does not complete a partial file if a source layer changes during encoding',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(256, 256, '00000000');
        const context = activeLayer().canvas.getContext('2d');
        context.fillStyle = 'rgb(70, 80, 90)';
        context.fillRect(4, 5, 2, 2);
        const originalCanvasToBlob = canvasToBlob;
        const originalSavedFileObserver = onTestFileSaved;
        const originalShowError = showOperationError;
        const originalConsoleError = console.error;
        let savedFileBlob = null;
        let changed = false;
        const errors = [];
        onTestFileSaved = blob => { savedFileBlob = blob; };
        showOperationError = message => errors.push(message);
        console.error = () => {};
        canvasToBlob = async canvas => {
          const blob = await originalCanvasToBlob(canvas);
          if (!changed) {
            changed = true;
            activeLayer().canvas.touch();
          }
          return blob;
        };
        try { await saveProject(); }
        finally {
          canvasToBlob = originalCanvasToBlob;
          onTestFileSaved = originalSavedFileObserver;
          showOperationError = originalShowError;
          console.error = originalConsoleError;
        }
        return { savedFileBlob: !!savedFileBlob, changed, errors, saving: savingProject };
      })()`);
      assert.equal(result.changed, true);
      assert.equal(result.savedFileBlob, false);
      assert.equal(result.saving, false);
      assert.ok(result.errors.some(message => /изменился во время сохранения/i.test(message)));
    },
  },
  {
    name: 'project save detects settings shape changes during encoding',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const runAttempt = async mutate => {
          initCanvas(256, 256, '00000000');
          const context = activeLayer().canvas.getContext('2d');
          context.fillStyle = 'rgb(40, 50, 60)';
          context.fillRect(4, 5, 2, 2);
          const originalCanvasToBlob = canvasToBlob;
          const originalSavedFileObserver = onTestFileSaved;
          const originalError = showOperationError;
          const originalConsoleError = console.error;
          let savedFileBlob = null;
          let changed = false;
          const errors = [];
          onTestFileSaved = blob => { savedFileBlob = blob; };
          showOperationError = message => errors.push(message);
          console.error = () => {};
          canvasToBlob = async canvas => {
            const blob = await originalCanvasToBlob(canvas);
            if (!changed) {
              changed = true;
              mutate();
            }
            return blob;
          };
          try { await saveProject(); }
          finally {
            canvasToBlob = originalCanvasToBlob;
            onTestFileSaved = originalSavedFileObserver;
            showOperationError = originalError;
            console.error = originalConsoleError;
          }
          return { savedFileBlob: !!savedFileBlob, changed, errors, saving: savingProject };
        };
        const arrayResult = await runAttempt(() => state.primary.push(17));
        const objectResult = await runAttempt(() => { state.textStyle.extraProperty = true; });
        return { arrayResult, objectResult };
      })()`);
      for (const attempt of [result.arrayResult, result.objectResult]) {
        assert.equal(attempt.changed, true);
        assert.equal(attempt.savedFileBlob, false);
        assert.equal(attempt.saving, false);
        assert.ok(attempt.errors.some(message => /изменился во время сохранения/i.test(message)));
      }
    },
  },


  {
    name: 'project save rejects direct layer metadata changes during export instead of writing stale metadata',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(24, 16, '00000000');
        const context = activeLayer().canvas.getContext('2d');
        context.fillStyle = 'rgb(30, 80, 140)';
        context.fillRect(2, 2, 4, 4);
        const layer = activeLayer();
        layer.name = 'Snapshot name';
        const originalCanvasToBlob = canvasToBlob;
        const originalSavedFileObserver = onTestFileSaved;
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        let savedFileReported = false;
        let mutated = false;
        const errors = [];
        canvasToBlob = async canvas => {
          const blob = await originalCanvasToBlob(canvas);
          if (!mutated) {
            mutated = true;
            layer.name = 'Unexpected direct mutation';
          }
          return blob;
        };
        onTestFileSaved = () => { savedFileReported = true; };
        showOperationError = message => errors.push(message);
        console.error = () => {};
        try { await saveProject(); }
        finally {
          canvasToBlob = originalCanvasToBlob;
          onTestFileSaved = originalSavedFileObserver;
          showOperationError = originalError;
          console.error = originalConsoleError;
        }
        return { savedFileReported, mutated, errors, saving: savingProject };
      })()`);
      assert.equal(result.mutated, true);
      assert.equal(result.savedFileReported, false);
      assert.equal(result.saving, false);
      assert.ok(result.errors.some(message => /изменился во время сохранения/i.test(message)));
    },
  },
  {
    name: 'project toolbar save opens the picker without committing an active layer rename',
    coverageExclude: 'The picker-backed project save and reopen flow is fully exercised in the regular Chromium suite; V8 Precise Coverage instrumentation can stall this end-to-end file stream beyond the suite timing window.',
    run: async browser => {
      await browser.evaluate(`(async () => {
        initCanvas(18, 12, '00000000');
        const layer = state.layers[0];
        layer.name = 'Before picker';
        updateLayerList();
        const nameElement = document.querySelector('#layerList .layerItem .name');
        if (!beginRename(layer, nameElement) || !renaming?.input) throw new Error('Could not start layer rename.');
        renaming.input.value = 'Committed after picker';
        const originalPicker = window.showSaveFilePicker;
        const originalObserver = onTestFileSaved;
        window.__renameSaveTest = { pickerSawActiveRename: false, savedBlob: null, originalPicker, originalObserver };
        window.showSaveFilePicker = async options => {
          window.__renameSaveTest.pickerSawActiveRename = !!renaming?.input?.isConnected && layer.name === 'Before picker';
          return originalPicker(options);
        };
        onTestFileSaved = blob => { window.__renameSaveTest.savedBlob = blob; };
      })()`);
      await browser.click('[data-act="saveProject"]');
      await browser.waitFor('!savingProject && __renameSaveTest.savedBlob !== null', 30000);
      const result = await browser.evaluate(`(async () => {
        const test = window.__renameSaveTest;
        window.showSaveFilePicker = test.originalPicker;
        onTestFileSaved = test.originalObserver;
        const layer = state.layers[0];
        const liveName = layer.name;
        const renameStillActive = !!renaming?.input?.isConnected;
        const renameDraft = renaming?.input?.value || null;
        renaming?.finish(false);
        await openProjectFile(new File([test.savedBlob], 'after-picker.paint', { type: test.savedBlob.type }));
        return { pickerSawActiveRename: test.pickerSawActiveRename, liveName, renameStillActive, renameDraft, reopened: state.layers[0].name, saving: savingProject };
      })()`);
      assert.equal(result.pickerSawActiveRename, true);
      assert.equal(result.liveName, 'Before picker');
      assert.equal(result.renameStillActive, true);
      assert.equal(result.renameDraft, 'Committed after picker');
      assert.equal(result.reopened, 'Committed after picker');
      assert.equal(result.saving, false);
    },
  },
  {
    name: 'canceling the project picker leaves an active layer rename uncommitted',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(18, 12, '00000000');
        const layer = state.layers[0];
        layer.name = 'Before cancel';
        updateLayerList();
        const nameElement = document.querySelector('#layerList .layerItem .name');
        if (!beginRename(layer, nameElement) || !renaming?.input) throw new Error('Could not start layer rename.');
        renaming.input.value = 'Must remain an edit';
        const originalPicker = window.showSaveFilePicker;
        window.showSaveFilePicker = async () => { throw new DOMException('User cancelled', 'AbortError'); };
        try { await saveProject(); }
        finally { window.showSaveFilePicker = originalPicker; }
        const result = {
          layerName: layer.name,
          renameStillActive: !!renaming?.input?.isConnected,
          saving: savingProject,
        };
        if (renaming) renaming.finish(false);
        return result;
      })()`);
      assert.equal(result.layerName, 'Before cancel');
      assert.equal(result.renameStillActive, true);
      assert.equal(result.saving, false);
    },
  },
  {
    freshPage: true,
    name: 'save picker security failures explain browser access restrictions for both formats',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const originalPicker = window.showSaveFilePicker;
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        const errors = [];
        window.showSaveFilePicker = async () => { throw new DOMException('blocked by policy', 'SecurityError'); };
        showOperationError = message => errors.push(message);
        console.error = () => {};
        try {
          await saveCanvas();
          const pngReleased = !savingProject;
          await saveProject();
          window.showSaveFilePicker = async () => { throw new TypeError('Invalid picker options'); };
          await saveCanvas();
          await saveProject();
          return { errors, pngReleased, saving: savingProject };
        } finally {
          window.showSaveFilePicker = originalPicker;
          showOperationError = originalError;
          console.error = originalConsoleError;
        }
      })()`);
      assert.equal(result.errors.length, 4);
      assert.match(result.errors[0], /Chromium заблокировал системный диалог/i);
      assert.match(result.errors[1], /Chromium заблокировал системный диалог/i);
      assert.match(result.errors[2], /отклонил параметры системного диалога/i);
      assert.match(result.errors[3], /отклонил параметры системного диалога/i);
      assert.equal(result.errors.some(message => /документ не изменён/i.test(message)), false);
      assert.equal(result.pngReleased, true);
      assert.equal(result.saving, false);
    },
  },
  {
    name: 'project save serializes a pending layer rename without mutating the live document or history',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(18, 12, '00000000');
        const layer = state.layers[0];
        layer.name = 'Before save';
        updateLayerList();
        const nameElement = document.querySelector('#layerList .layerItem .name');
        if (!beginRename(layer, nameElement) || !renaming?.input) throw new Error('Could not start layer rename.');
        renaming.input.value = 'Committed by save';
        const historyLengthBefore = state.history.length;
        const historyIndexBefore = state.historyIndex;
        const revisionBefore = documentRevision;
        const originalSavedFileObserver = onTestFileSaved;
        let savedFileBlob = null;
        onTestFileSaved = blob => { savedFileBlob = blob; };
        try { await saveProject(); }
        finally { onTestFileSaved = originalSavedFileObserver; }
        const liveName = layer.name;
        const renameStillActive = !!renaming?.input?.isConnected;
        const renameDraft = renaming?.input?.value || null;
        const historyPreserved = state.history.length === historyLengthBefore && state.historyIndex === historyIndexBefore;
        const revisionPreserved = documentRevision === revisionBefore;
        if (!savedFileBlob) throw new Error('Project export did not produce a file.');
        renaming?.finish(false);
        initCanvas(4, 4, 'FFFFFFFF');
        await openProjectFile(new File([savedFileBlob], 'renamed.paint', { type: savedFileBlob.type }));
        return {
          liveName,
          renameStillActive,
          renameDraft,
          historyPreserved,
          revisionPreserved,
          reopenedName: state.layers[0].name,
          saving: savingProject,
        };
      })()`);
      assert.equal(result.liveName, 'Before save');
      assert.equal(result.renameStillActive, true);
      assert.equal(result.renameDraft, 'Committed by save');
      assert.equal(result.historyPreserved, true);
      assert.equal(result.revisionPreserved, true);
      assert.equal(result.reopenedName, 'Committed by save');
      assert.equal(result.saving, false);
    },
  },
  {
    name: 'project toolbar save cancellation preserves an active text editor and its history',
    freshPage: true,
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(40, 24, '00000000');
        createTextField(3, 4, 'primary');
        const textField = state.textField;
        textField.el.textContent = 'Keep project draft';
        textField.el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'Keep project draft' }));
        textField.el.focus();
        window.__projectPickerCancelTest = {
          textField,
          historyLength: state.history.length,
          historyIndex: state.historyIndex,
          revision: documentRevision,
          originalPicker: window.showSaveFilePicker,
        };
        window.showSaveFilePicker = async () => { throw new DOMException('User cancelled', 'AbortError'); };
      })()`);
      await browser.click('[data-act="saveProject"]');
      await browser.waitFor('!savingProject', 5000);
      const result = await browser.evaluate(`(() => {
        const test = window.__projectPickerCancelTest;
        window.showSaveFilePicker = test.originalPicker;
        return {
          textFieldPreserved: state.textField === test.textField && test.textField.el.isConnected,
          text: getTextFieldText(test.textField),
          historyPreserved: state.history.length === test.historyLength && state.historyIndex === test.historyIndex,
          revisionPreserved: documentRevision === test.revision,
          focusRestored: document.activeElement === test.textField.el,
          saving: savingProject,
        };
      })()`);
      assert.equal(result.textFieldPreserved, true);
      assert.equal(result.text, 'Keep project draft');
      assert.equal(result.historyPreserved, true);
      assert.equal(result.revisionPreserved, true);
      assert.equal(result.focusRestored, true);
      assert.equal(result.saving, false);
    },
  },
  {
    name: 'project snapshot includes active text and floating pixels without mutating layers or history',
    freshPage: true,
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(100, 64, '00000000');
        state.primary = [231, 47, 83, 255];
        createTextField(6, 8, 'primary');
        const textField = state.textField;
        textField.rotation = 23;
        applyTextFieldDOM(textField);
        textField.el.textContent = 'Project snapshot';
        textField.el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'Project snapshot' }));
        textField.el.focus();
        const floatingCanvas = document.createElement('canvas');
        floatingCanvas.width = 4;
        floatingCanvas.height = 3;
        const floatingContext = floatingCanvas.getContext('2d');
        floatingContext.fillStyle = 'rgb(24, 190, 120)';
        floatingContext.fillRect(0, 0, 4, 3);
        const floating = { canvas: floatingCanvas, x: 74.25, y: 39.5, w: 4, h: 3, angle: 13, layerIndex: 0, mask: null };
        state.floating = floating;
        const expected = document.createElement('canvas');
        expected.width = state.canvasW;
        expected.height = state.canvasH;
        const expectedContext = expected.getContext('2d');
        const rendered = renderTextCanvas(textField, getTextFieldText(textField), false);
        expectedContext.drawImage(rendered.canvas, Math.round(textField.canvasX) + rendered.x, Math.round(textField.canvasY) + rendered.y);
        expectedContext.save();
        expectedContext.translate(floating.x + floating.w / 2, floating.y + floating.h / 2);
        expectedContext.rotate(floating.angle);
        expectedContext.drawImage(floating.canvas, -floating.w / 2, -floating.h / 2);
        expectedContext.restore();
        window.__projectSnapshotTest = {
          textField,
          text: getTextFieldText(textField),
          floating,
          expected,
          historyLength: state.history.length,
          historyIndex: state.historyIndex,
          revision: documentRevision,
          layer: state.layers[0],
          layerCount: state.layers.length,
        };
        window.__projectSnapshotTest.originalObserver = onTestFileSaved;
        onTestFileSaved = blob => { window.__projectSnapshotTest.savedBlob = blob; };
      })()`);
      await browser.click('[data-act="saveProject"]');
      await browser.waitFor('!savingProject && __projectSnapshotTest.savedBlob !== null', 15000);
      const result = await browser.evaluate(`(async () => {
        const test = window.__projectSnapshotTest;
        onTestFileSaved = test.originalObserver;
        const sourcePreserved = state.textField === test.textField && test.textField.el.isConnected &&
          getTextFieldText(test.textField) === test.text && state.floating === test.floating;
        const historyPreserved = state.history.length === test.historyLength && state.historyIndex === test.historyIndex;
        const revisionPreserved = documentRevision === test.revision;
        const sameLayer = state.layers[0] === test.layer && state.layers.length === test.layerCount;
        const focusRestored = document.activeElement === test.textField.el;
        await openProjectFile(new File([test.savedBlob], 'project-snapshot.paint', { type: test.savedBlob.type }));
        const actual = state.layers[0].canvas.getContext('2d').getImageData(0, 0, 100, 64).data;
        const expected = test.expected.getContext('2d').getImageData(0, 0, 100, 64).data;
        let mismatches = 0;
        for (let index = 0; index < actual.length; index++) if (actual[index] !== expected[index]) mismatches++;
        test.expected.width = 1;
        test.expected.height = 1;
        test.floating.canvas.width = 1;
        test.floating.canvas.height = 1;
        return { sourcePreserved, historyPreserved, revisionPreserved, sameLayer, focusRestored, mismatches, reopenedLayerCount: state.layers.length };
      })()`);
      assert.equal(result.sourcePreserved, true);
      assert.equal(result.historyPreserved, true);
      assert.equal(result.revisionPreserved, true);
      assert.equal(result.sameLayer, true);
      assert.equal(result.focusRestored, true);
      assert.equal(result.mismatches, 0);
      assert.equal(result.reopenedLayerCount, 1);
    },
  },
  {
    name: 'project snapshot preparation errors report once and preserve text, floating selection and history',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(40, 24, '00000000');
        createTextField(3, 4, 'primary');
        const textField = state.textField;
        textField.el.textContent = 'Still editable';
        textField.el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'Still editable' }));
        textField.el.focus();
        const floatingCanvas = document.createElement('canvas');
        floatingCanvas.width = 2;
        floatingCanvas.height = 2;
        floatingCanvas.getContext('2d').fillRect(0, 0, 2, 2);
        const floating = { canvas: floatingCanvas, x: 20, y: 10, w: 2, h: 2, angle: 0, layerIndex: 0 };
        state.floating = floating;
        const historyLength = state.history.length;
        const historyIndex = state.historyIndex;
        const revision = documentRevision;
        const originalLayout = getTextLayoutLines;
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        const errors = [];
        getTextLayoutLines = () => { throw new Error('simulated project text snapshot failure'); };
        showOperationError = message => errors.push(message);
        console.error = () => {};
        try { await saveProject(); }
        finally {
          getTextLayoutLines = originalLayout;
          showOperationError = originalError;
          console.error = originalConsoleError;
        }
        return {
          errors,
          textFieldPreserved: state.textField === textField && textField.el.isConnected,
          text: getTextFieldText(textField),
          floatingPreserved: state.floating === floating,
          historyPreserved: state.history.length === historyLength && state.historyIndex === historyIndex,
          revisionPreserved: documentRevision === revision,
          saving: savingProject,
          overlayVisible: document.getElementById('saveProgressOverlay').classList.contains('open'),
          output: __testFileSaveOutputs.at(-1) ? { writableRequested: Boolean(__testFileSaveOutputs.at(-1).writeOptions), chunks: __testFileSaveOutputs.at(-1).chunks.length } : null,
        };
      })()`);
      assert.equal(result.errors.length, 1);
      assert.match(result.errors[0], /подготовить снимок документа/i);
      assert.equal(result.textFieldPreserved, true);
      assert.equal(result.text, 'Still editable');
      assert.equal(result.floatingPreserved, true);
      assert.equal(result.historyPreserved, true);
      assert.equal(result.revisionPreserved, true);
      assert.equal(result.saving, false);
      assert.equal(result.overlayVisible, false);
      assert.equal(result.output?.writableRequested, false);
    },
  },
  {
    name: 'project save can be cancelled while waiting for an active gesture',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(64, 64, '00000000');
        setTool('stylus');
        state.stylusSize = 5;
        const bounds = getDocumentClientRect().documentBounds;
        __sendPointer(viewCanvas, 'pointerdown', bounds.left + 12, bounds.top + 14, 2511, 0);
        if (!drawing) throw new Error('Brush stroke did not become active.');
        const originalPicker = window.showSaveFilePicker;
        window.__gestureSaveCancel = { originalPicker };
        const saving = saveProject();
        await new Promise((resolve, reject) => {
          const started = performance.now();
          const poll = () => {
            if (saveProgressUiActive && /Ожидание завершения текущего действия/.test(document.getElementById('saveProgressMessage').textContent)) return resolve();
            if (performance.now() - started > 10000) return reject(new Error('Save did not enter gesture wait.'));
            setTimeout(poll, 5);
          };
          poll();
        });
        const overlayVisibleDuringWait = document.getElementById('saveProgressOverlay').classList.contains('open');
        document.getElementById('saveProgressCancel').click();
        await saving;
        const released = !savingProject && !saveProgressUiActive;
        const output = __testFileSaveOutputs.at(-1) || null;
        __sendPointer(document, 'pointerup', bounds.left + 12, bounds.top + 14, 2511, 0);
        return {
          overlayVisibleDuringWait,
          released,
          outputAcquired: Boolean(output?.writeOptions),
          chunksWritten: output?.chunks.length || 0,
          outputClosed: output?.closed || false,
          outputAborted: output?.aborted || false,
          status: document.getElementById('saveStatus').textContent,
          drawing: Boolean(drawing),
        };
      })()`);
      assert.equal(result.overlayVisibleDuringWait, true);
      assert.equal(result.released, true);
      assert.equal(result.outputAcquired, false);
      assert.equal(result.chunksWritten, 0);
      assert.equal(result.outputClosed, false);
      assert.equal(result.outputAborted, false);
      assert.match(result.status, /Сохранение проекта отменено/);
      assert.equal(result.drawing, false);
    },
  },
  {
    name: 'project finalization disables cancellation while the destination file is closing',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(12, 10, '00000000');
        let resolveClose;
        let closeStartedResolve;
        const closeStarted = new Promise(resolve => { closeStartedResolve = resolve; });
        const closeGate = new Promise(resolve => { resolveClose = resolve; });
        let closeCalls = 0;
        let abortCalls = 0;
        const originalPicker = window.showSaveFilePicker;
        window.showSaveFilePicker = async () => ({
          name: 'finalize.paint',
          async createWritable() {
            return {
              async write() {},
              async close() { closeCalls++; closeStartedResolve(); await closeGate; },
              async abort() { abortCalls++; },
            };
          },
        });
        const saving = saveProject();
        try {
          await Promise.race([closeStarted, new Promise((_, reject) => setTimeout(() => reject(new Error('Project did not reach close.')), 10000))]);
          const cancelButton = document.getElementById('saveProgressCancel');
          const buttonDisabled = cancelButton.disabled;
          const cancelable = activeSaveCancelable;
          const cancelResult = cancelActiveDocumentSave();
          const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
          window.dispatchEvent(escape);
          const abortedDuringClose = activeSaveController?.signal.aborted || false;
          resolveClose();
          await saving;
          return {
            buttonDisabled,
            cancelable,
            cancelResult,
            escapePrevented: escape.defaultPrevented,
            abortedDuringClose,
            closeCalls,
            abortCalls,
            saving: savingProject,
            overlayVisible: document.getElementById('saveProgressOverlay').classList.contains('open'),
            status: document.getElementById('saveStatus').textContent,
          };
        } finally {
          resolveClose?.();
          window.showSaveFilePicker = originalPicker;
        }
      })()`);
      assert.equal(result.buttonDisabled, true);
      assert.equal(result.cancelable, false);
      assert.equal(result.cancelResult, false);
      assert.equal(result.escapePrevented, true);
      assert.equal(result.abortedDuringClose, false);
      assert.equal(result.closeCalls, 1);
      assert.equal(result.abortCalls, 0);
      assert.equal(result.saving, false);
      assert.equal(result.overlayVisible, false);
      assert.match(result.status, /Проект .paint сохранён/);
    },
  },
  {
    freshPage: true,
    name: 'project save waits for an active brush stroke to finish before snapshotting',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(64, 64, '00000000');
        state.gridEnabled = false;
        state.gridSize = 1;
        setTool('stylus');
        refreshCanvasRect();
        state.stylusSize = 5;
        const bounds = getDocumentClientRect().documentBounds;
        const startX = bounds.left + 12;
        const startY = bounds.top + 14;
        __sendPointer(viewCanvas, 'pointerdown', startX, startY, 2401, 0);
        if (!drawing) throw new Error('Brush stroke did not become active.');
        const originalSavedFileObserver = onTestFileSaved;
        let savedFileBlob = null;
        onTestFileSaved = blob => { savedFileBlob = blob; };
        const savePromise = saveProject();
        const lockedWhileWaiting = savingProject;
        __sendPointer(document, 'pointermove', startX + 9, startY + 4, 2401, 0);
        __sendPointer(document, 'pointerup', startX + 9, startY + 4, 2401, 0);
        try { await savePromise; }
        finally { onTestFileSaved = originalSavedFileObserver; }
        const strokeCommitted = !drawing && state.history.length >= 2;
        if (!savedFileBlob) throw new Error('Project export did not produce a file.');
        initCanvas(4, 4, 'FFFFFFFF');
        await openProjectFile(new File([savedFileBlob], 'stroke.paint', { type: savedFileBlob.type }));
        const pixels = activeLayer().canvas.getContext('2d').getImageData(0, 0, 64, 64).data;
        let paintedPixels = 0;
        for (let index = 3; index < pixels.length; index += 4) if (pixels[index]) paintedPixels++;
        return { lockedWhileWaiting, strokeCommitted, paintedPixels, saving: savingProject };
      })()`);
      assert.equal(result.lockedWhileWaiting, true);
      assert.equal(result.strokeCommitted, true, JSON.stringify(result));
      assert.ok(result.paintedPixels > 0);
      assert.equal(result.saving, false);
    },
  },
  {
    name: 'project export locks new edits until completion and releases the lock after errors',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(32, 32, '00000000');
        state.view = { x: 180, y: 140, scale: 1 };
        const context = activeLayer().canvas.getContext('2d');
        context.fillStyle = 'rgb(120, 30, 60)';
        context.fillRect(3, 4, 4, 4);
        const originalCanvasToBlob = canvasToBlob;
        const originalSavedFileObserver = onTestFileSaved;
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        let enteredResolve;
        let releaseResolve;
        const entered = new Promise(resolve => { enteredResolve = resolve; });
        const gate = new Promise(resolve => { releaseResolve = resolve; });
        let savedFileBlob = null;
        let savePromise = null;
        canvasToBlob = async (...args) => {
          enteredResolve();
          await gate;
          return originalCanvasToBlob(...args);
        };
        onTestFileSaved = blob => { savedFileBlob = blob; };
        showOperationError = () => {};
        console.error = () => {};
        try {
          savePromise = saveProject();
          await entered;
          const historyLength = state.history.length;
          const layerCount = state.layers.length;
          const nameElement = document.querySelector('#layerList .layerItem .name');
          const renameStarted = beginRename(activeLayer(), nameElement);
          layerAction('add');
          refreshCanvasRect();
          const documentRect = getDocumentClientRect();
          if (!documentRect?.documentBounds) {
            throw new Error('The canvas viewport has no usable document bounds while project export is locked.');
          }
          const bounds = documentRect.documentBounds;
          __sendPointer(viewCanvas, 'pointerdown', bounds.left + 10, bounds.top + 10, 2402, 0);
          __sendPointer(document, 'pointerup', bounds.left + 10, bounds.top + 10, 2402, 0);
          const editBlocked = !renameStarted && !drawing && state.layers.length === layerCount && state.history.length === historyLength;
          releaseResolve();
          await savePromise;
          const successReleased = !savingProject && !!savedFileBlob;

          canvasToBlob = async () => { throw new Error('Injected encoding failure'); };
          savedFileBlob = null;
          await saveProject();
          const failureReleased = !savingProject;
          const layerCountBeforeNewEdit = state.layers.length;
          layerAction('add');
          const editingResumed = state.layers.length === layerCountBeforeNewEdit + 1;
          return { editBlocked, successReleased, failureReleased, editingResumed };
        } finally {
          releaseResolve();
          if (savePromise) {
            try { await savePromise; } catch (_) {}
          }
          canvasToBlob = originalCanvasToBlob;
          onTestFileSaved = originalSavedFileObserver;
          showOperationError = originalError;
          console.error = originalConsoleError;
        }
      })()`);
      assert.equal(result.editBlocked, true);
      assert.equal(result.successReleased, true);
      assert.equal(result.failureReleased, true);
      assert.equal(result.editingResumed, true);
    },
  },
  {
    name: 'SFP6 native file save preserves pixels and can be reopened as a project',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(12, 9, '00000000');
        const context = activeLayer().canvas.getContext('2d');
        context.fillStyle = 'rgb(70, 140, 210)';
        context.fillRect(3, 4, 2, 2);
        const originalSavedFileObserver = onTestFileSaved;
        let savedFileBlob = null;
        let filename = null;
        onTestFileSaved = (blob, name) => { savedFileBlob = blob; filename = name; };
        try { await saveProject(); }
        finally { onTestFileSaved = originalSavedFileObserver; }
        if (!savedFileBlob) throw new Error('Project save did not create a saved file output.');
        const signature = new TextDecoder().decode(new Uint8Array(await savedFileBlob.slice(0, 4).arrayBuffer()));
        const fileSize = savedFileBlob.size;
        initCanvas(4, 4, 'FFFFFFFF');
        await openProjectFile(new File([savedFileBlob], 'direct.paint', { type: savedFileBlob.type }));
        return {
          signature,
          filename,
          fileSize,
          pixel: Array.from(activeLayer().canvas.getContext('2d').getImageData(3, 4, 1, 1).data),
          dimensions: [state.canvasW, state.canvasH],
          saving: savingProject,
        };
      })()`);
      assert.equal(result.signature, 'SFP6');
      assert.equal(result.filename, 'canvas.paint');
      assert.ok(result.fileSize > 16);
      assert.deepEqual(result.pixel, [70, 140, 210, 255]);
      assert.deepEqual(result.dimensions, [12, 9]);
      assert.equal(result.saving, false);
    },
  },
  {
    name: 'SFP6 stores uniform tiles as metadata and reopens them without allocating pixel canvases',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(512, 512, '00000000');
        activeLayer().canvas.setSolidTile(1, 1, [17, 88, 199, 255]);
        const originalSavedFileObserver = onTestFileSaved;
        let savedFileBlob = null;
        onTestFileSaved = blob => { savedFileBlob = blob; };
        try { await saveProject(); }
        finally { onTestFileSaved = originalSavedFileObserver; }
        if (!savedFileBlob) throw new Error('Project file stream did not produce output.');
        const saved = new File([savedFileBlob], 'solid.paint');
        await openProjectFile(saved);
        const tile = activeLayer().canvas.getTile(1, 1, false);
        const pixel = Array.from(activeLayer().canvas.getContext('2d').getImageData(300, 300, 1, 1).data);
        return {
          signature: new TextDecoder().decode(new Uint8Array(await savedFileBlob.slice(0, 4).arrayBuffer())),
          tilePresent: !!tile,
          solidColor: tile?.solidColor || null,
          canvasUnallocated: tile?._canvas === null,
          pixel,
          fileSize: savedFileBlob.size,
        };
      })()`);
      assert.equal(result.signature, 'SFP6');
      assert.equal(result.tilePresent, true);
      assert.deepEqual(result.solidColor, [17, 88, 199, 255]);
      assert.equal(result.canvasUnallocated, true);
      assert.deepEqual(result.pixel, [17, 88, 199, 255]);
      assert.ok(result.fileSize > 32);
    },
  },
  {
    name: 'SFP6 native file save preserves sparse base colors and transparent tile overrides',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(520, 260, '224466FF');
        const surface = activeLayer().canvas;
        const initialTiles = surface.tiles.size;
        surface.setSolidTile(1, 0, [0, 0, 0, 0]);
        const beforeBase = [...surface.getContext('2d').getImageData(10, 10, 1, 1).data];
        const beforeClear = [...surface.getContext('2d').getImageData(300, 10, 1, 1).data];
        const originalSavedFileObserver = onTestFileSaved;
        let savedFileBlob = null;
        onTestFileSaved = blob => { savedFileBlob = blob; };
        try { await saveProject(); }
        finally { onTestFileSaved = originalSavedFileObserver; }
        if (!savedFileBlob) throw new Error('Project file stream did not produce output.');
        const bytes = new Uint8Array(await savedFileBlob.arrayBuffer());
        const footer = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 16, 16);
        const headerLength = Number(footer.getBigUint64(0, true));
        const headerStart = bytes.length - 16 - headerLength;
        const metadata = JSON.parse(new TextDecoder().decode(bytes.subarray(headerStart, bytes.length - 16)));
        await openProjectFile(new File([savedFileBlob], 'base-color.paint'));
        const restored = activeLayer().canvas;
        return {
          signature: new TextDecoder().decode(bytes.subarray(0, 4)),
          initialTiles,
          beforeBase,
          beforeClear,
          metadataBaseColor: metadata.layers[0].baseColor,
          restoredBaseColor: restored.baseColor,
          restoredTiles: restored.tiles.size,
          restoredBase: [...restored.getContext('2d').getImageData(10, 10, 1, 1).data],
          restoredClear: [...restored.getContext('2d').getImageData(300, 10, 1, 1).data],
          overrideColor: restored.getTile(1, 0, false)?.solidColor || null,
        };
      })()`);
      assert.equal(result.signature, 'SFP6');
      assert.equal(result.initialTiles, 0);
      assert.deepEqual(result.beforeBase, [34, 68, 102, 255]);
      assert.deepEqual(result.beforeClear, [0, 0, 0, 0]);
      assert.deepEqual(result.metadataBaseColor, [34, 68, 102, 255]);
      assert.deepEqual(result.restoredBaseColor, [34, 68, 102, 255]);
      assert.equal(result.restoredTiles, 1);
      assert.deepEqual(result.restoredBase, [34, 68, 102, 255]);
      assert.deepEqual(result.restoredClear, [0, 0, 0, 0]);
      assert.deepEqual(result.overrideColor, [0, 0, 0, 0]);
    },
  },
  {
    freshPage: true,
    name: 'raster image import populates sparse tiles incrementally and omits transparent tiles',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const source = newCanvas(300, 260);
        const context = source.getContext('2d');
        context.fillStyle = '#e02030';
        context.fillRect(10, 10, 1, 1);
        context.fillStyle = '#20c060';
        context.fillRect(270, 10, 1, 1);
        context.fillStyle = '#2050e0';
        context.fillRect(10, 258, 1, 1);
        const blob = await canvasToBlob(source, 'image/png');
        const url = URL.createObjectURL(blob);
        const image = new Image();
        image.src = url;
        await image.decode();
        const token = beginDocumentLoadToken();
        const surface = await importRasterSourceToLayerSurface(image, 300, 260, token);
        image.src = '';
        URL.revokeObjectURL(url);
        const pixel = (x, y) => Array.from(surface.getContext('2d').getImageData(x, y, 1, 1).data);
        return {
          dimensions: [surface.width, surface.height],
          tileKeys: [...surface.tiles.keys()].sort(),
          pixels: [pixel(10, 10), pixel(270, 10), pixel(10, 258), pixel(270, 258)],
          revision: surface.revision,
        };
      })()`);
      assert.deepEqual(result.dimensions, [300, 260]);
      assert.deepEqual(result.tileKeys, ['0:0', '0:1', '1:0']);
      assert.deepEqual(result.pixels, [
        [224, 32, 48, 255],
        [32, 192, 96, 255],
        [32, 80, 224, 255],
        [0, 0, 0, 0],
      ]);
      assert.equal(result.revision, 1);
    },
  },
  {
    freshPage: true,
    name: 'raster file opening commits the sparse document without retaining its source file',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(24, 18, '123456FF');
        const source = newCanvas(270, 258);
        const context = source.getContext('2d');
        context.fillStyle = '#e02030';
        context.fillRect(2, 2, 1, 1);
        context.fillStyle = '#20c060';
        context.fillRect(260, 2, 1, 1);
        context.fillStyle = '#2050e0';
        context.fillRect(2, 257, 1, 1);
        const blob = await canvasToBlob(source, 'image/png');
        const file = new File([blob], 'import-test.png', { type: 'image/png' });
        const input = document.querySelector('#fileOpen');
        const transfer = new DataTransfer();
        transfer.items.add(file);
        input.files = transfer.files;
        const originalCreateImageBitmap = window.createImageBitmap;
        const originalCreateObjectURL = URL.createObjectURL.bind(URL);
        const originalRevokeObjectURL = URL.revokeObjectURL.bind(URL);
        let createdObjectURL = null;
        let revokedObjectURL = null;
        let createdFromOriginalFile = false;
        let bitmapCalls = 0;
        try {
          window.createImageBitmap = async (...args) => {
            bitmapCalls++;
            return originalCreateImageBitmap(...args);
          };
          URL.createObjectURL = source => {
            createdFromOriginalFile = source === file;
            createdObjectURL = originalCreateObjectURL(source);
            return createdObjectURL;
          };
          URL.revokeObjectURL = url => {
            revokedObjectURL = url;
            return originalRevokeObjectURL(url);
          };
          input.dispatchEvent(new Event('change', { bubbles: true }));
          const previousTool = state.tool;
          const originalSaveCanvas = window.saveCanvas;
          const originalSaveProject = window.saveProject;
          let saveShortcutCalls = 0;
          window.saveCanvas = () => { saveShortcutCalls++; };
          window.saveProject = () => { saveShortcutCalls++; };
          const keyboardEvent = new KeyboardEvent('keydown', { key: '3', bubbles: true, cancelable: true });
          document.dispatchEvent(keyboardEvent);
          const saveShortcutEvent = new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true });
          document.dispatchEvent(saveShortcutEvent);
          window.saveCanvas = originalSaveCanvas;
          window.saveProject = originalSaveProject;
          const overlay = document.querySelector('#documentLoadOverlay');
          const pointerEvent = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
          overlay.dispatchEvent(pointerEvent);
          const wheelEvent = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 });
          overlay.dispatchEvent(wheelEvent);
          const loadingUiStarted = {
            active: documentLoadingUiActive,
            visible: overlay.classList.contains('open'),
            ariaHidden: overlay.getAttribute('aria-hidden'),
            focused: document.activeElement === document.querySelector('#documentLoadCancel'),
            keyboardBlocked: keyboardEvent.defaultPrevented,
            saveShortcutBlocked: saveShortcutEvent.defaultPrevented && saveShortcutCalls === 0,
            pointerBlocked: pointerEvent.defaultPrevented,
            wheelBlocked: wheelEvent.defaultPrevented,
            toolUnchanged: state.tool === previousTool,
          };
          const started = performance.now();
          while (state.canvasW !== 270 || state.canvasH !== 258 || !revokedObjectURL || documentLoadingUiActive) {
            if (performance.now() - started > 30000) throw new Error('Raster import did not finish and release its source file.');
            await new Promise(resolve => setTimeout(resolve, 5));
          }
          const containsReference = (value, target, seen = new WeakSet()) => {
            if (value === target) return true;
            if (!value || typeof value !== 'object' || seen.has(value)) return false;
            seen.add(value);
            if (ArrayBuffer.isView(value) || value instanceof Blob) return false;
            if (value instanceof Map) return [...value].some(([key, item]) => containsReference(key, target, seen) || containsReference(item, target, seen));
            if (value instanceof Set) return [...value].some(item => containsReference(item, target, seen));
            return Object.values(value).some(item => containsReference(item, target, seen));
          };
          const pixel = (x, y) => Array.from(activeLayer().canvas.getContext('2d').getImageData(x, y, 1, 1).data);
          return {
            dimensions: [state.canvasW, state.canvasH],
            tileKeys: [...activeLayer().canvas.tiles.keys()].sort(),
            pixels: [pixel(2, 2), pixel(260, 2), pixel(2, 257)],
            loadingUiStarted,
            loadingUiEnded: !document.querySelector('#documentLoadOverlay').classList.contains('open') &&
              document.querySelector('#documentLoadOverlay').getAttribute('aria-hidden') === 'true',
            loadingProgress: document.querySelector('#documentLoadProgress').value,
            bitmapCalls,
            inputFilesAfterImport: input.files.length,
            createdFromOriginalFile,
            objectURLRevoked: revokedObjectURL === createdObjectURL,
            originalFileInState: containsReference(state, file),
          };
        } finally {
          window.createImageBitmap = originalCreateImageBitmap;
          URL.createObjectURL = originalCreateObjectURL;
          URL.revokeObjectURL = originalRevokeObjectURL;
        }
      })()`);
      assert.deepEqual(result.dimensions, [270, 258]);
      assert.deepEqual(result.loadingUiStarted, {
        active: true,
        visible: true,
        ariaHidden: 'false',
        focused: true,
        keyboardBlocked: true,
        saveShortcutBlocked: true,
        pointerBlocked: true,
        wheelBlocked: true,
        toolUnchanged: true,
      });
      assert.equal(result.loadingUiEnded, true);
      assert.equal(result.loadingProgress, 100);
      assert.deepEqual(result.tileKeys, ['0:0', '0:1', '1:0']);
      assert.deepEqual(result.pixels, [
        [224, 32, 48, 255],
        [32, 192, 96, 255],
        [32, 80, 224, 255],
      ]);
      assert.equal(result.bitmapCalls, 0);
      assert.equal(result.inputFilesAfterImport, 0);
      assert.equal(result.createdFromOriginalFile, true);
      assert.equal(result.objectURLRevoked, true);
      assert.equal(result.originalFileInState, false);
      assert.equal(browser.dialogs.length, 0, 'Opening an image must not show a destructive confirmation dialog.');
    },
  },
  {
    name: 'opening a project does not retain its source file or filename in the document',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(13, 9, '000000FF');
        activeLayer().canvas.getContext('2d').fillRect(2, 2, 1, 1);
        const originalSavedFileObserver = onTestFileSaved;
        let savedBlob = null;
        onTestFileSaved = blob => { savedBlob = blob; };
        try { await saveProject(); }
        finally { onTestFileSaved = originalSavedFileObserver; }
        const sourceFile = new File([savedBlob], 'private-source-name.paint', { type: 'application/x-single-file-paint' });
        initCanvas(17, 11, '000000FF');
        const input = document.querySelector('#fileOpen');
        const transfer = new DataTransfer();
        transfer.items.add(sourceFile);
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        const started = performance.now();
        while (state.canvasW !== 13 || state.canvasH !== 9 || input.files.length !== 0) {
          if (performance.now() - started > 30000) throw new Error('Project import did not finish and release its input.');
          await new Promise(resolve => setTimeout(resolve, 5));
        }
        const originalSavedFileObserverAfterOpen = onTestFileSaved;
        let reexportedBlob = null;
        onTestFileSaved = blob => { reexportedBlob = blob; };
        try { await saveProject(); }
        finally { onTestFileSaved = originalSavedFileObserverAfterOpen; }
        const reexportedText = new TextDecoder().decode(await reexportedBlob.arrayBuffer());
        const containsReference = (value, target, seen = new WeakSet()) => {
          if (value === target) return true;
          if (!value || typeof value !== 'object' || seen.has(value)) return false;
          seen.add(value);
          if (ArrayBuffer.isView(value) || value instanceof Blob) return false;
          if (value instanceof Map) return [...value].some(([key, item]) => containsReference(key, target, seen) || containsReference(item, target, seen));
          if (value instanceof Set) return [...value].some(item => containsReference(item, target, seen));
          return Object.values(value).some(item => containsReference(item, target, seen));
        };
        return {
          dimensions: [state.canvasW, state.canvasH],
          inputFilesAfterImport: input.files.length,
          originalFileInState: containsReference(state, sourceFile),
          originalFilenameInReexport: reexportedText.includes(sourceFile.name),
          pixel: Array.from(activeLayer().canvas.getContext('2d').getImageData(2, 2, 1, 1).data),
        };
      })()`);
      assert.deepEqual(result.dimensions, [13, 9]);
      assert.equal(result.inputFilesAfterImport, 0);
      assert.equal(result.originalFileInState, false);
      assert.equal(result.originalFilenameInReexport, false);
      assert.deepEqual(result.pixel, [0, 0, 0, 255]);
    },
  },
  {
    name: 'project metadata is parsed from small stream chunks without materializing a full buffer',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const metadata = '\\n\\t' + JSON.stringify({
          format: 'SingleFilePaint',
          version: 5,
          width: 4,
          height: 4,
          activeLayerIndex: 0,
          tileSize: LAYER_TILE_SIZE,
          layers: [{ name: 'Слой 😀 "Paint" / проект', visible: true, baseColor: [12, 34, 56, 255], tiles: [] }],
          settings: { primary: [1, 2, 3, 255], secondary: [4, 5, 6, 255], fontFamily: 'Emoji 😀 / text' }
        }, null, 2) + '\\r\\n \\t';
        const metadataBytes = new TextEncoder().encode(metadata);
        const footer = new Uint8Array(12);
        new DataView(footer.buffer).setBigUint64(0, BigInt(metadataBytes.length), true);
        footer.set([0x53, 0x46, 0x54, 0x35], 8);
        const file = new File([new Uint8Array([0x53, 0x46, 0x50, 0x35]), metadataBytes, footer], 'chunked.paint');
        const nativeSlice = file.slice.bind(file);
        let streamCalls = 0;
        let prohibitedBufferCalls = 0;
        Object.defineProperty(file, 'slice', { configurable: true, value: (start, end, type) => {
          const part = nativeSlice(start, end, type);
          if (start !== 4 || end !== file.size - 12) return part;
          return {
            stream() {
              streamCalls++;
              return new ReadableStream({
                async start(controller) {
                  const bytes = new Uint8Array(await part.arrayBuffer());
                  for (let offset = 0; offset < bytes.length; offset += 3) controller.enqueue(bytes.slice(offset, offset + 3));
                  controller.close();
                }
              });
            },
            arrayBuffer() { prohibitedBufferCalls++; throw new Error('Full metadata ArrayBuffer must not be requested.'); }
          };
        }});
        await openProjectFile(file);
        return {
          streamCalls,
          prohibitedBufferCalls,
          name: activeLayer().name,
          dimensions: [state.canvasW, state.canvasH],
          baseColor: activeLayer().canvas.baseColor,
          primary: state.primary,
          fontFamily: state.fontFamily
        };
      })()`);
      assert.equal(result.streamCalls, 2);
      assert.equal(result.prohibitedBufferCalls, 0);
      assert.equal(result.name, 'Слой 😀 "Paint" / проект');
      assert.deepEqual(result.dimensions, [4, 4]);
      assert.deepEqual(result.baseColor, [12, 34, 56, 255]);
      assert.deepEqual(result.primary, [1, 2, 3, 255]);
      assert.equal(result.fontFamily, 'Emoji 😀 / text');
    },
  },
  {
    name: 'project import is independent of JSON property order and validates metadata before tile decoding',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const metadata = '{"layers":[{"tiles":[],"visible":true,"name":"Reordered","baseColor":[191,245,145,131]}],"settings":{"gridEnabled":true},"height":3,"tileSize":256,"version":5,"activeLayerIndex":0,"width":4,"format":"SingleFilePaint"}';
        const bytes = new TextEncoder().encode(metadata);
        const footer = new Uint8Array(12);
        new DataView(footer.buffer).setBigUint64(0, BigInt(bytes.length), true);
        footer.set([0x53, 0x46, 0x54, 0x35], 8);
        const file = new File([new Uint8Array([0x53, 0x46, 0x50, 0x35]), bytes, footer], 'reordered.paint');
        const nativeSlice = file.slice.bind(file);
        let streamCalls = 0;
        Object.defineProperty(file, 'slice', { configurable: true, value: (start, end, type) => {
          const part = nativeSlice(start, end, type);
          if (start !== 4 || end !== file.size - 12) return part;
          return { stream() { streamCalls++; return part.stream(); } };
        }});
        initCanvas(2, 2, 'FFFFFFFF');
        await openProjectFile(file);
        const pixel = Array.from(activeLayer().canvas.getContext('2d').getImageData(3, 2, 1, 1).data);
        const activeButton = document.querySelector('#toolsGroup [data-tool="stylus"]');
        const initialResult = {
          name: activeLayer().name,
          baseColor: activeLayer().canvas.baseColor,
          pixel,
          dimensions: [state.canvasW, state.canvasH],
          grid: state.gridEnabled,
          gridAria: document.querySelector('[data-act="toggleGrid"]').getAttribute('aria-pressed'),
          activeToolAria: activeButton.getAttribute('aria-pressed'),
          activeToolClass: activeButton.classList.contains('active'),
        };
        const beforeInvalidSettings = { layers: state.layers, canvas: state.layers[0].canvas, dimensions: [state.canvasW, state.canvasH] };
        const tileSource = newCanvas(4, 3);
        tileSource.getContext('2d').fillRect(1, 1, 1, 1);
        const tileBlob = await canvasToBlob(tileSource, 'image/png');
        const nativeCreateImageBitmap = window.createImageBitmap;
        let imageDecodeCalls = 0;
        window.createImageBitmap = async (...args) => {
          imageDecodeCalls++;
          return nativeCreateImageBitmap(...args);
        };
        const rejectedSettings = [];
        try {
          for (const settings of [null, [], 'invalid', 7]) {
            const invalidMetadata = new TextEncoder().encode(JSON.stringify({
              format: 'SingleFilePaint', version: 4, width: 4, height: 3,
              activeLayerIndex: 0, tileSize: LAYER_TILE_SIZE,
              layers: [{ name: 'Invalid settings', visible: true, tiles: [{ tx: 0, ty: 0, width: 4, height: 3, bytes: tileBlob.size }] }],
              settings,
            }));
            const invalidFooter = new Uint8Array(8);
            new DataView(invalidFooter.buffer).setUint32(0, invalidMetadata.length, true);
            invalidFooter.set([0x53, 0x46, 0x54, 0x34], 4);
            const invalidFile = new File([new Uint8Array([0x53, 0x46, 0x50, 0x34]), tileBlob, invalidMetadata, invalidFooter], 'invalid-settings.paint');
            let errorMessage = '';
            try { await openProjectFile(invalidFile); }
            catch (error) { errorMessage = error.message; }
            rejectedSettings.push({
              errorMessage,
              stateUnchanged: state.layers === beforeInvalidSettings.layers &&
                state.layers[0].canvas === beforeInvalidSettings.canvas &&
                state.canvasW === beforeInvalidSettings.dimensions[0] && state.canvasH === beforeInvalidSettings.dimensions[1],
            });
          }
        } finally {
          window.createImageBitmap = nativeCreateImageBitmap;
        }
        const noSettingsMetadata = new TextEncoder().encode(JSON.stringify({
          format: 'SingleFilePaint', version: 5, width: 4, height: 3,
          activeLayerIndex: 0, tileSize: LAYER_TILE_SIZE,
          layers: [{ name: 'Legacy without settings', visible: true, baseColor: [9, 8, 7, 255], tiles: [] }],
        }));
        const noSettingsFooter = new Uint8Array(12);
        new DataView(noSettingsFooter.buffer).setBigUint64(0, BigInt(noSettingsMetadata.length), true);
        noSettingsFooter.set([0x53, 0x46, 0x54, 0x35], 8);
        let missingSettingsAccepted = false;
        try {
          await openProjectFile(new File([new Uint8Array([0x53, 0x46, 0x50, 0x35]), noSettingsMetadata, noSettingsFooter], 'legacy-no-settings.paint'));
          missingSettingsAccepted = activeLayer().name === 'Legacy without settings';
        } catch (_) {}
        const currentDocument = { layers: state.layers, dimensions: [state.canvasW, state.canvasH] };
        const fileInput = document.querySelector('#fileOpen');
        const brokenFile = new File([new Uint8Array([0x53, 0x46, 0x50, 0x36])], 'broken.sfp', { type: ProjectOutputWriter.MIME_TYPE });
        const transfer = new DataTransfer();
        transfer.items.add(brokenFile);
        fileInput.files = transfer.files;
        const originalShowOperationError = showOperationError;
        const originalConsoleError = console.error;
        const openErrors = [];
        showOperationError = message => openErrors.push(message);
        console.error = () => {};
        let errorUiAppeared = false;
        try {
          fileInput.dispatchEvent(new Event('change', { bubbles: true }));
          errorUiAppeared = documentLoadingUiActive;
          const started = performance.now();
          while (documentLoadingUiActive) {
            if (performance.now() - started > 5000) throw new Error('The loading overlay was not dismissed after a project open error.');
            await new Promise(resolve => setTimeout(resolve, 0));
          }
        } finally {
          showOperationError = originalShowOperationError;
          console.error = originalConsoleError;
        }
        const failedOpenUi = {
          errorUiAppeared,
          overlayHidden: !document.querySelector('#documentLoadOverlay').classList.contains('open') &&
            document.querySelector('#documentLoadOverlay').getAttribute('aria-hidden') === 'true',
          errorCount: openErrors.length,
          documentUnchanged: state.layers === currentDocument.layers &&
            state.canvasW === currentDocument.dimensions[0] && state.canvasH === currentDocument.dimensions[1],
          alternateExtensionAccepted: fileInput.accept.includes('.sfp'),
        };
        return {
          streamCalls,
          ...initialResult,
          rejectedSettings,
          imageDecodeCalls,
          missingSettingsAccepted,
          failedOpenUi,
        };
      })()`);
      assert.equal(result.streamCalls, 2);
      assert.equal(result.name, 'Reordered');
      assert.deepEqual(result.baseColor, [191, 245, 145, 131]);
      assert.deepEqual(result.pixel, [191, 245, 145, 131]);
      assert.deepEqual(result.dimensions, [4, 3]);
      assert.equal(result.grid, true);
      assert.equal(result.gridAria, 'true');
      assert.equal(result.activeToolAria, String(result.activeToolClass));
      assert.equal(result.rejectedSettings.length, 4);
      for (const rejected of result.rejectedSettings) {
        assert.match(rejected.errorMessage, /метаданные/i);
        assert.equal(rejected.stateUnchanged, true);
      }
      assert.equal(result.imageDecodeCalls, 0);
      assert.equal(result.missingSettingsAccepted, true);
      assert.deepEqual(result.failedOpenUi, {
        errorUiAppeared: true,
        overlayHidden: true,
        errorCount: 1,
        documentUnchanged: true,
        alternateExtensionAccepted: true,
      });
    },
  },
  {
    name: 'legacy SFP4 uniform-tile projects remain readable after the SFP6 format update',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const metadata = new TextEncoder().encode(JSON.stringify({
          format: 'SingleFilePaint',
          version: 4,
          width: 8,
          height: 8,
          activeLayerIndex: 0,
          tileSize: 256,
          layers: [{ name: 'Legacy SFP4', visible: true, tiles: [{ tx: 0, ty: 0, width: 8, height: 8, bytes: 0, solidColor: [99, 50, 10, 255] }] }],
          settings: {},
        }));
        const footer = new Uint8Array(8);
        new DataView(footer.buffer).setUint32(0, metadata.length, true);
        footer.set([0x53, 0x46, 0x54, 0x34], 4);
        const file = new File([new Uint8Array([0x53, 0x46, 0x50, 0x34]), metadata, footer], 'legacy-sfp4.paint');
        await openProjectFile(file);
        return {
          dimensions: [state.canvasW, state.canvasH],
          name: state.layers[0].name,
          pixel: [...state.layers[0].canvas.getContext('2d').getImageData(3, 4, 1, 1).data],
          canvasUnallocated: state.layers[0].canvas.getTile(0, 0, false)?._canvas === null,
        };
      })()`);
      assert.deepEqual(result.dimensions, [8, 8]);
      assert.equal(result.name, 'Legacy SFP4');
      assert.deepEqual(result.pixel, [99, 50, 10, 255]);
      assert.equal(result.canvasUnallocated, true);
    },
  },
  {
    name: 'legacy SFP3 and SFP5 projects remain readable with binary tiles and base colors',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const source = document.createElement('canvas');
        source.width = 8;
        source.height = 8;
        const sourceContext = source.getContext('2d');
        sourceContext.fillStyle = 'rgb(220, 30, 40)';
        sourceContext.fillRect(2, 3, 2, 2);
        const png = await new Promise((resolve, reject) => source.toBlob(blob => blob ? resolve(blob) : reject(new Error('tile PNG encode failed')), 'image/png'));
        const results = [];

        for (const version of [3, 5]) {
          const metadata = new TextEncoder().encode(JSON.stringify({
            format: 'SingleFilePaint',
            version,
            width: 8,
            height: 8,
            activeLayerIndex: 0,
            tileSize: LAYER_TILE_SIZE,
            layers: [{
              name: 'Legacy SFP' + version,
              visible: true,
              ...(version === 5 ? { baseColor: [21, 42, 63, 255] } : {}),
              tiles: [{ tx: 0, ty: 0, width: 8, height: 8, bytes: png.size }],
            }],
            settings: {},
          }));
          const footer = new Uint8Array(version === 5 ? 12 : 8);
          const footerView = new DataView(footer.buffer);
          if (version === 5) footerView.setBigUint64(0, BigInt(metadata.length), true);
          else footerView.setUint32(0, metadata.length, true);
          footer.set([0x53, 0x46, 0x54, 0x30 + version], footer.length - 4);
          const signature = new Uint8Array([0x53, 0x46, 0x50, 0x30 + version]);
          const file = new File([signature, png, metadata, footer], 'legacy-sfp' + version + '.paint');
          await openProjectFile(file);
          const context = activeLayer().canvas.getContext('2d');
          results.push({
            version,
            dimensions: [state.canvasW, state.canvasH],
            name: activeLayer().name,
            paintedPixel: [...context.getImageData(2, 3, 1, 1).data],
            baseColor: activeLayer().canvas.baseColor,
          });
        }
        return results;
      })()`);

      assert.deepEqual(result[0], {
        version: 3,
        dimensions: [8, 8],
        name: 'Legacy SFP3',
        paintedPixel: [220, 30, 40, 255],
        baseColor: null,
      });
      assert.deepEqual(result[1], {
        version: 5,
        dimensions: [8, 8],
        name: 'Legacy SFP5',
        paintedPixel: [220, 30, 40, 255],
        baseColor: [21, 42, 63, 255],
      });
    },
  },
  {
    name: 'legacy SFP1 and SFP2 projects are imported into sparse layer surfaces',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const source = newCanvas(5, 4);
        const sourceContext = source.getContext('2d');
        sourceContext.fillStyle = 'rgb(33, 144, 201)';
        sourceContext.fillRect(2, 1, 2, 2);
        const png = await canvasToBlob(source, 'image/png');
        const createMetadata = version => new TextEncoder().encode(JSON.stringify({
          format: 'SingleFilePaint',
          version,
          width: 5,
          height: 4,
          activeLayerIndex: 0,
          layers: [{ name: 'Legacy', visible: true, bytes: png.size }],
          settings: {},
        }));
        const signatures = [];
        const pixels = [];
        for (const version of [1, 2]) {
          const header = createMetadata(version);
          let parts;
          if (version === 1) {
            const preamble = new Uint8Array(8);
            preamble.set([0x53, 0x46, 0x50, 0x31]);
            new DataView(preamble.buffer).setUint32(4, header.length, true);
            parts = [preamble, header, png];
          } else {
            const preamble = new Uint8Array([0x53, 0x46, 0x50, 0x32]);
            const footer = new Uint8Array(8);
            new DataView(footer.buffer).setUint32(0, header.length, true);
            footer.set([0x53, 0x46, 0x54, 0x32], 4);
            parts = [preamble, png, header, footer];
          }
          await openProjectFile(new File(parts, 'legacy.paint', { type: 'application/x-single-file-paint' }));
          signatures.push(layerSurfaceIs(activeLayer().canvas) && activeLayer().canvas.tiles.size === 1);
          pixels.push(Array.from(activeLayer().canvas.getContext('2d').getImageData(2, 1, 1, 1).data));
        }
        return { signatures, pixels, dimensions: [state.canvasW, state.canvasH] };
      })()`);
      assert.deepEqual(result.signatures, [true, true]);
      assert.deepEqual(result.pixels, [[33, 144, 201, 255], [33, 144, 201, 255]]);
      assert.deepEqual(result.dimensions, [5, 4]);
    },
  },
  {
    name: 'project tile PNG dimensions are validated before image decoding',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(27, 19, '123456FF');
        const before = { width: state.canvasW, height: state.canvasH, canvas: state.layers[0].canvas };
        const meta = {
          format: 'SingleFilePaint',
          version: 4,
          width: 256,
          height: 256,
          activeLayerIndex: 0,
          tileSize: 256,
          layers: [{ name: 'Layer 1', visible: true, tiles: [{ tx: 0, ty: 0, width: 256, height: 256, bytes: 24 }] }],
          settings: {},
        };
        const header = new TextEncoder().encode(JSON.stringify(meta));
        const png = new Uint8Array(24);
        png.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
        new DataView(png.buffer).setUint32(16, 0x7fffffff, false);
        new DataView(png.buffer).setUint32(20, 256, false);
        const footer = new Uint8Array(8);
        new DataView(footer.buffer).setUint32(0, header.length, true);
        footer.set([0x53, 0x46, 0x54, 0x34], 4);
        const file = new File([new Uint8Array([0x53, 0x46, 0x50, 0x34]), png, header, footer], 'large-tile.paint');
        const nativeDecode = window.createImageBitmap;
        let decodeCalls = 0;
        window.createImageBitmap = async () => {
          decodeCalls++;
          throw new Error('The decoder should not be called.');
        };
        let message = '';
        try { await openProjectFile(file); }
        catch (error) { message = error.message; }
        finally { window.createImageBitmap = nativeDecode; }
        return {
          message,
          decodeCalls,
          stateRestored: state.canvasW === before.width && state.canvasH === before.height && state.layers[0].canvas === before.canvas,
        };
      })()`);
      assert.match(result.message, /PNG тайла|размер/i);
      assert.equal(result.decodeCalls, 0);
      assert.equal(result.stateRestored, true);
    },
  },
  {
    name: 'a malformed project is rejected without replacing the current document',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(27, 19, '123456FF');
        const before = { width: state.canvasW, height: state.canvasH, canvas: state.layers[0].canvas };
        let message = '';
        try {
          await openProjectFile(new File([new Uint8Array([0x53, 0x46, 0x50, 0x32, 0, 0, 0, 0])], 'broken.paint'));
        } catch (error) {
          message = error.message;
        }
        return {
          message,
          sameDimensions: state.canvasW === before.width && state.canvasH === before.height,
          sameCanvas: state.layers[0].canvas === before.canvas,
          pixel: Array.from(state.layers[0].canvas.getContext('2d').getImageData(0, 0, 1, 1).data),
        };
      })()`);
      assert.match(result.message, /повреждён|короткий|неизвестный/i);
      assert.equal(result.sameDimensions, true);
      assert.equal(result.sameCanvas, true);
      assert.deepEqual(result.pixel, [18, 52, 86, 255]);
    },
  },
  {
    name: 'new-canvas settings create the requested document without a warning prompt',
    run: async browser => {
      await browser.click('[data-act="new"]');
      await browser.evaluate(`document.querySelector('#confW').value = '73'; document.querySelector('#confH').value = '41';`);
      await browser.click('#confCheck');
      const result = await browser.evaluate(`({
        width: state.canvasW,
        height: state.canvasH,
        layers: state.layers.length,
        historyLength: state.history.length,
        index: state.historyIndex,
        dialogClosed: !document.querySelector('#canvasSetupPanel').classList.contains('open'),
      })`);
      assert.deepEqual(result, { width: 73, height: 41, layers: 1, historyLength: 1, index: 0, dialogClosed: true });
      assert.equal(browser.dialogs.length, 0, 'Creating a new canvas must not show a destructive confirmation dialog.');
    },
  },
  {
    name: 'outside selection is discarded when the pointer is released before entering the document',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(40, 30, '000000FF');
        state.view = { x: 220, y: 170, scale: 1 };
        state.selection = { type: 'rect', x: 4, y: 5, w: 6, h: 7 };
        setTool('select');
        const bounds = getDocumentClientRect().documentBounds;
        const x = bounds.left - 20;
        const y = bounds.top - 20;
        __sendPointer(viewCanvas, 'pointerdown', x, y, 956);
        __sendPointer(document, 'pointermove', x - 5, y - 5, 956);
        __sendPointer(document, 'pointerup', x - 5, y - 5, 956);
        return {
          pending: pendingSelectionStart,
          selecting: selecting,
          selection: state.selection ? [state.selection.x, state.selection.y, state.selection.w, state.selection.h] : null,
        };
      })()`);
      assert.equal(result.pending, null);
      assert.equal(result.selecting, null);
      assert.deepEqual(result.selection, [4, 5, 6, 7]);
    },
  },

  {
    name: 'the save and open controls round-trip a real project file through the file input',
    run: async browser => {
      const result = await verifyProjectFileRoundTrip(browser);
      assert.equal(browser.dialogs.length, 0, 'Opening another image or project must not show a destructive confirmation dialog.');
      assert.equal(result.signature, 'SFP6');
      assert.deepEqual(result.loadingUiDuringOpen, {
        active: true,
        visible: true,
        ariaHidden: 'false',
        focused: true,
        keyboardBlocked: true,
        saveShortcutBlocked: true,
        pointerBlocked: true,
        wheelBlocked: true,
        toolUnchanged: true,
      });
      assert.deepEqual(result.loadingUiAfterOpen, { hidden: true, ariaHidden: 'true', progress: 100 });
      assert.equal(result.width, 24);
      assert.equal(result.height, 16);
      assert.equal(result.layers.length, 2);
      assert.equal(result.layers[0].name, 'Фон');
      assert.equal(result.layers[1].name, 'Рисунок');
      assert.deepEqual(result.layers[0].pixel, [18, 52, 86, 255]);
      assert.deepEqual(result.layers[1].pixel, [230, 120, 40, 255]);
      assert.equal(result.activeLayerIndex, 1);
    },
  },

  {
    freshPage: true,
    name: 'project metadata parses each tile incrementally and applies base color independent of property order',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const metadata = {
          format: 'SingleFilePaint', version: 5, width: 4, height: 3,
          activeLayerIndex: 0, tileSize: LAYER_TILE_SIZE,
          layers: [{ tiles: [], baseColor: [17, 34, 51, 255], name: 'Out-of-order metadata', visible: true }],
          settings: {},
        };
        const metadataBytes = new TextEncoder().encode(JSON.stringify(metadata));
        const footer = new Uint8Array(12);
        const footerView = new DataView(footer.buffer);
        footerView.setBigUint64(0, BigInt(metadataBytes.length), true);
        footer.set([0x53, 0x46, 0x54, 0x35], 8);
        const file = new File([new Uint8Array([0x53, 0x46, 0x50, 0x35]), metadataBytes, footer], 'order.paint', {
          type: ProjectOutputWriter.MIME_TYPE,
        });
        await openProjectFile(file);
        return {
          dimensions: [state.canvasW, state.canvasH],
          layerName: state.layers[0].name,
          pixel: Array.from(activeLayer().canvas.getContext('2d').getImageData(2, 1, 1, 1).data),
          tileCount: activeLayer().canvas.tiles.size,
        };
      })()`);
      assert.deepEqual(result.dimensions, [4, 3]);
      assert.equal(result.layerName, 'Out-of-order metadata');
      assert.deepEqual(result.pixel, [17, 34, 51, 255]);
      assert.equal(result.tileCount, 0);
    },
  },
  {
    freshPage: true,
    name: 'the toolbar exposes two save actions and streams them through the native file picker',
    run: async browser => {
      const setup = await browser.evaluate(`(() => {
        initCanvas(7, 5, '00000000');
        const context = activeLayer().canvas.getContext('2d');
        context.fillStyle = 'rgb(29, 83, 147)';
        context.fillRect(2, 1, 2, 3);

        const pickerDescriptor = Object.getOwnPropertyDescriptor(window, 'showSaveFilePicker');
        const originalSavedFileObserver = onTestFileSaved;
        const originalShowOperationError = showOperationError;
        window.__twoSaveButtonTest = {
          pickerDescriptor,
          originalSavedFileObserver,
          originalShowOperationError,
          outputs: [],
          savedFileObserverCalls: 0,
          errors: [],
        };
        onTestFileSaved = () => { window.__twoSaveButtonTest.savedFileObserverCalls++; };
        showOperationError = message => window.__twoSaveButtonTest.errors.push(message);
        window.showSaveFilePicker = async options => {
          const sink = {
            chunks: [], closed: false, aborted: false,
            async write(chunk) { this.chunks.push(chunk instanceof Blob ? chunk : chunk.slice()); },
            async close() { this.closed = true; },
            async abort() { this.aborted = true; },
          };
          const output = {
            suggestedName: options.suggestedName,
            types: options.types,
            pickerOptions: options,
            writeOptions: null,
            userActivation: navigator.userActivation?.isActive === true,
            sink,
          };
          window.__twoSaveButtonTest.outputs.push(output);
          return { name: options?.suggestedName || '', createWritable: async writeOptions => { output.writeOptions = writeOptions; return sink; } };
        };
        const saveActions = [...document.querySelectorAll('#topPanel [data-act]')]
          .map(element => element.dataset.act)
          .filter(action => action.startsWith('save'));
        return { saveActions };
      })()`);
      assert.deepEqual(setup.saveActions, ['save', 'saveProject']);

      try {
        await browser.click('[data-act="save"]');
        await browser.waitFor('!savingProject && window.__twoSaveButtonTest.outputs.length === 1 && window.__twoSaveButtonTest.outputs[0].sink.closed', 15000);
        await browser.click('[data-act="saveProject"]');
        await browser.waitFor('!savingProject && window.__twoSaveButtonTest.outputs.length === 2 && window.__twoSaveButtonTest.outputs[1].sink.closed', 20000);
        await browser.press('s', 'KeyS', 83, 2);
        await browser.waitFor('!savingProject && window.__twoSaveButtonTest.outputs.length === 3 && window.__twoSaveButtonTest.outputs[2].sink.closed', 20000);
        await browser.press('s', 'KeyS', 83, 10);
        await browser.waitFor('!savingProject && window.__twoSaveButtonTest.outputs.length === 4 && window.__twoSaveButtonTest.outputs[3].sink.closed', 20000);

        const result = await browser.evaluate(`(async () => {
          const test = window.__twoSaveButtonTest;
          const pngOutput = test.outputs[0];
          const projectOutput = test.outputs[1];
          const pngBlob = new Blob(pngOutput.sink.chunks, { type: 'image/png' });
          const pngBytes = new Uint8Array(await pngBlob.slice(0, 8).arrayBuffer());
          const bitmap = await createImageBitmap(pngBlob);
          const surface = document.createElement('canvas');
          surface.width = bitmap.width; surface.height = bitmap.height;
          const context = surface.getContext('2d');
          context.drawImage(bitmap, 0, 0);
          const pixel = Array.from(context.getImageData(2, 2, 1, 1).data);
          bitmap.close();
          surface.width = 1; surface.height = 1;

          const projectBlob = new Blob(projectOutput.sink.chunks, { type: ProjectOutputWriter.MIME_TYPE });
          const projectBytes = new Uint8Array(await projectBlob.slice(0, 4).arrayBuffer());
          return {
            outputs: test.outputs.map(output => ({
              suggestedName: output.suggestedName,
              userActivation: output.userActivation,
              closed: output.sink.closed,
              aborted: output.sink.aborted,
              accept: output.types?.[0]?.accept,
              excludeAcceptAllOption: output.pickerOptions?.excludeAcceptAllOption,
              writeMode: output.writeOptions?.mode,
            })),
            pngSignature: Array.from(pngBytes),
            pngPixel: pixel,
            projectSignature: new TextDecoder().decode(projectBytes),
            savedFileObserverCalls: test.savedFileObserverCalls,
            errors: test.errors,
          };
        })()`);
        assert.deepEqual(result.outputs.map(output => output.suggestedName), ['canvas.png', 'canvas.paint', 'canvas.png', 'canvas.paint'], 'Ctrl+S saves PNG; Ctrl+Shift+S saves the editable project.');
        assert.ok(result.outputs.every(output => output.userActivation), 'Native pickers must be opened during the trusted save-button interaction.');
        assert.ok(result.outputs.every(output => output.closed && !output.aborted));
        assert.ok(result.outputs.every(output => output.excludeAcceptAllOption === true));
        assert.ok(result.outputs.every(output => output.writeMode === 'exclusive'));
        assert.deepEqual(result.outputs[0].accept['image/png'], ['.png']);
        assert.deepEqual(result.outputs[1].accept['application/x-single-file-paint'], ['.paint']);
        assert.deepEqual(result.pngSignature, [137, 80, 78, 71, 13, 10, 26, 10]);
        assert.deepEqual(result.pngPixel, [29, 83, 147, 255]);
        assert.equal(result.projectSignature, 'SFP6');
        assert.equal(result.savedFileObserverCalls, 0, 'Native file writes must not invoke the test-only saved-file observer except on stream close.');
        assert.deepEqual(result.errors, []);
      } finally {
        await browser.evaluate(`(() => {
          const test = window.__twoSaveButtonTest;
          if (!test) return;
          onTestFileSaved = test.originalSavedFileObserver;
          showOperationError = test.originalShowOperationError;
          if (test.pickerDescriptor) Object.defineProperty(window, 'showSaveFilePicker', test.pickerDescriptor);
          else delete window.showSaveFilePicker;
          delete window.__twoSaveButtonTest;
        })()`).catch(() => {});
      }
    },
  },
  {
    freshPage: true,
    name: 'both save actions fall back to Blob downloads when File System Access API is unavailable',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(12, 10, 'FFFFFFFF');
        const context = activeLayer().canvas.getContext('2d');
        context.fillStyle = 'rgb(29, 83, 147)';
        context.fillRect(2, 2, 1, 1);
        const pickerDescriptor = Object.getOwnPropertyDescriptor(window, 'showSaveFilePicker');
        const createDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
        const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
        const clickDescriptor = Object.getOwnPropertyDescriptor(HTMLAnchorElement.prototype, 'click');
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        const errors = [];
        const downloads = [];
        const clicks = [];
        const nativeCreate = URL.createObjectURL;
        URL.createObjectURL = blob => {
          const url = nativeCreate.call(URL, blob);
          downloads.push({ blob, url });
          return url;
        };
        URL.revokeObjectURL = url => {
          try { return revokeDescriptor?.value?.call(URL, url); } catch (_) { return undefined; }
        };
        HTMLAnchorElement.prototype.click = function() {
          if (this.download) clicks.push({ filename: this.download, href: this.href, connected: this.isConnected });
          else if (clickDescriptor?.value) clickDescriptor.value.call(this);
        };
        showOperationError = message => errors.push(message);
        console.error = () => {};
        window.showSaveFilePicker = undefined;
        try {
          await saveCanvas();
          await saveProject();
          const pngBlob = downloads[0]?.blob;
          const projectBlob = downloads[1]?.blob;
          if (!pngBlob || !projectBlob) throw new Error('Both fallback downloads must produce Blob objects.');
          const pngSignature = Array.from(new Uint8Array(await pngBlob.slice(0, 8).arrayBuffer()));
          const pngBitmap = await createImageBitmap(pngBlob);
          const pngCanvas = document.createElement('canvas');
          pngCanvas.width = pngBitmap.width;
          pngCanvas.height = pngBitmap.height;
          const pngContext = pngCanvas.getContext('2d');
          pngContext.drawImage(pngBitmap, 0, 0);
          const pngPixel = Array.from(pngContext.getImageData(2, 2, 1, 1).data);
          pngBitmap.close();
          pngCanvas.width = 1;
          pngCanvas.height = 1;
          const projectSignature = new TextDecoder().decode(await projectBlob.slice(0, 4).arrayBuffer());
          await openProjectFile(new File([projectBlob], 'fallback.paint', { type: ProjectOutputWriter.MIME_TYPE }));
          const projectPixel = Array.from(state.layers[0].canvas.getContext('2d').getImageData(2, 2, 1, 1).data);
          return {
            downloads: downloads.map(item => ({ size: item.blob.size, type: item.blob.type })),
            clicks,
            pngSignature,
            pngPixel,
            projectSignature,
            projectPixel,
            errors,
            saving: savingProject,
          };
        } finally {
          showOperationError = originalError;
          console.error = originalConsoleError;
          if (pickerDescriptor) Object.defineProperty(window, 'showSaveFilePicker', pickerDescriptor);
          else delete window.showSaveFilePicker;
          if (createDescriptor) Object.defineProperty(URL, 'createObjectURL', createDescriptor);
          else delete URL.createObjectURL;
          if (revokeDescriptor) Object.defineProperty(URL, 'revokeObjectURL', revokeDescriptor);
          else delete URL.revokeObjectURL;
          if (clickDescriptor) Object.defineProperty(HTMLAnchorElement.prototype, 'click', clickDescriptor);
          else delete HTMLAnchorElement.prototype.click;
        }
      })()`);
      assert.deepEqual(result.downloads.map(item => item.type), ['image/png', 'application/x-single-file-paint']);
      assert.ok(result.downloads.every(item => item.size > 0));
      assert.deepEqual(result.clicks.map(item => item.filename), ['canvas.png', 'canvas.paint']);
      assert.ok(result.clicks.every(item => item.connected), 'Download links must be attached while clicked.');
      assert.deepEqual(result.pngSignature, [137, 80, 78, 71, 13, 10, 26, 10]);
      assert.deepEqual(result.pngPixel, [29, 83, 147, 255]);
      assert.equal(result.projectSignature, 'SFP6');
      assert.deepEqual(result.projectPixel, [29, 83, 147, 255]);
      assert.deepEqual(result.errors, []);
      assert.equal(result.saving, false);
    },
  },
  {
    freshPage: true,
    name: 'aborting a Blob-download sink releases queued chunks without creating a download',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        let objectUrlCalls = 0;
        const originalCreate = URL.createObjectURL;
        URL.createObjectURL = (...args) => { objectUrlCalls++; return originalCreate.apply(URL, args); };
        try {
          const sink = createDownloadSaveSink('cancelled.paint', ProjectOutputWriter.MIME_TYPE);
          await sink.write(new Uint8Array([1, 2, 3, 4]));
          await sink.write(new Blob([new Uint8Array([5, 6, 7])]));
          await sink.abort(new DOMException('cancelled', 'AbortError'));
          return { state: sink.getState(), objectUrlCalls };
        } finally {
          URL.createObjectURL = originalCreate;
        }
      })()`);
      assert.equal(result.state, 'aborted');
      assert.equal(result.objectUrlCalls, 0);
    },
  },
  {
    freshPage: true,
    name: 'save controls show progress, disable duplicate saves and preserve project backup during recovery mode',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const pngButton = document.querySelector('#topPanel [data-act="save"]');
        const projectButton = document.querySelector('#topPanel [data-act="saveProject"]');
        const originalSaveCanvas = saveCanvas;
        const originalSaveProject = saveProject;
        let pngCalls = 0;
        let projectCalls = 0;
        try {
          saveCanvas = () => { pngCalls++; };
          saveProject = () => { projectCalls++; };
          setDocumentRecoveryRequired(true);
          const recoveryState = {
            saveButtonCount: document.querySelectorAll('#topPanel [data-act="save"], #topPanel [data-act="saveProject"]').length,
            pngDisabled: pngButton.getAttribute('aria-disabled') === 'true' && pngButton.classList.contains('disabled'),
            pngTitle: pngButton.title,
            projectEnabled: pngButton.getAttribute('aria-disabled') !== 'false' &&
              projectButton.getAttribute('aria-disabled') !== 'true' && !projectButton.classList.contains('disabled'),
          };

          pngButton.click();
          projectButton.click();
          const pngShortcut = new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true });
          const projectShortcut = new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
          window.dispatchEvent(pngShortcut);
          window.dispatchEvent(projectShortcut);
          const recoveryActions = { pngCalls, projectCalls, pngShortcutPrevented: pngShortcut.defaultPrevented, projectShortcutPrevented: projectShortcut.defaultPrevented };

          // Verify the real serializer, not only the click/shortcut routing:
          // a damaged document must still be exportable as an editable backup.
          saveProject = originalSaveProject;
          const originalSavedFileObserver = onTestFileSaved;
          let recoveryBackup = null;
          onTestFileSaved = (blob, filename) => { recoveryBackup = { blob, filename }; };
          await saveProject();
          onTestFileSaved = originalSavedFileObserver;
          saveProject = () => { projectCalls++; };
          const recoveryBackupBytes = recoveryBackup?.blob ? new Uint8Array(await recoveryBackup.blob.slice(0, 4).arrayBuffer()) : null;
          const recoveryBackupState = {
            filename: recoveryBackup?.filename || null,
            type: recoveryBackup?.blob?.type || null,
            size: recoveryBackup?.blob?.size || 0,
            header: recoveryBackupBytes ? String.fromCharCode(...recoveryBackupBytes) : null,
            recoveryStillRequired: documentRecoveryRequired,
          };

          setDocumentSaving(true, 'saveProject');
          const busyState = {
            pngDisabled: pngButton.getAttribute('aria-disabled') === 'true',
            projectDisabled: projectButton.getAttribute('aria-disabled') === 'true',
            projectBusy: projectButton.getAttribute('aria-busy') === 'true' && projectButton.classList.contains('save-busy'),
            projectLabel: projectButton.getAttribute('aria-label'),
            status: document.getElementById('saveStatus')?.textContent || '',
          };
          setDocumentSaving(false, null, 'Проект .paint сохранён.');
          const completedState = {
            pngBusy: pngButton.hasAttribute('aria-busy'),
            projectBusy: projectButton.hasAttribute('aria-busy') || projectButton.classList.contains('save-busy'),
            status: document.getElementById('saveStatus')?.textContent || '',
          };
          setDocumentRecoveryRequired(false);
          return { recoveryState, recoveryActions, recoveryBackupState, busyState, completedState, saving: savingProject, recoveryRequired: documentRecoveryRequired };
        } finally {
          setDocumentSaving(false);
          setDocumentRecoveryRequired(false);
          saveCanvas = originalSaveCanvas;
          saveProject = originalSaveProject;
        }
      })()`);

      assert.equal(result.recoveryState.saveButtonCount, 2);
      assert.equal(result.recoveryState.pngDisabled, true);
      assert.match(result.recoveryState.pngTitle, /недоступно.*восстановления/i);
      assert.equal(result.recoveryState.projectEnabled, true);
      assert.equal(result.recoveryActions.pngCalls, 0, 'PNG must not be invoked while the document requires recovery.');
      assert.equal(result.recoveryActions.projectCalls, 2, 'The project button and Ctrl+Shift+S must remain available.');
      assert.equal(result.recoveryActions.pngShortcutPrevented, true, 'Ctrl+S must not open the browser Save Page dialog.');
      assert.equal(result.recoveryActions.projectShortcutPrevented, true);
      assert.equal(result.recoveryBackupState.filename, 'canvas.paint');
      assert.equal(result.recoveryBackupState.type, 'application/x-single-file-paint');
      assert.ok(result.recoveryBackupState.size > 16);
      assert.equal(result.recoveryBackupState.header, 'SFP6');
      assert.equal(result.recoveryBackupState.recoveryStillRequired, true);
      assert.equal(result.busyState.pngDisabled, true);
      assert.equal(result.busyState.projectDisabled, true);
      assert.equal(result.busyState.projectBusy, true);
      assert.match(result.busyState.projectLabel, /Сохранение проекта/i);
      assert.match(result.busyState.status, /Сохранение проекта/i);
      assert.equal(result.completedState.pngBusy, false);
      assert.equal(result.completedState.projectBusy, false);
      assert.match(result.completedState.status, /Проект.*сохранён/i);
      assert.equal(result.saving, false);
      assert.equal(result.recoveryRequired, false);
    },
  },
  {
    freshPage: true,
    name: 'PNG save requested during a pending pixel operation waits and then writes the selected file',
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(8, 6, '00000000');
        window.__pngSaveResult = null;
        window.__originalSavedFileObserver = onTestFileSaved;
        onTestFileSaved = (blob, filename) => { window.__pngSaveResult = { blob, filename }; };
        pixelOperationPending = true;
        document.querySelector('[data-act="save"]').focus();
        setTimeout(() => { pixelOperationPending = false; }, 80);
      })()`);
      await browser.press('Enter', 'Enter', 13);
      const result = await browser.evaluate(`(async () => {
        const deadline = Date.now() + 4000;
        while (savingProject && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
        const saved = window.__pngSaveResult;
        onTestFileSaved = window.__originalSavedFileObserver;
        delete window.__pngSaveResult;
        delete window.__originalSavedFileObserver;
        return {
          saved: !!saved,
          filename: saved?.filename || null,
          type: saved?.blob?.type || null,
          pending: pixelOperationPending,
          saving: savingProject,
        };
      })()`);
      assert.equal(result.saved, true, 'The PNG action must not silently return while a pixel operation is active.');
      assert.equal(result.filename, 'canvas.png');
      assert.equal(result.type, 'image/png');
      assert.equal(result.pending, false);
      assert.equal(result.saving, false);
    },
  },
  {
    name: 'SFP6 tile checksum failures are observed immediately while image decoding is pending',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const originalCreateImageBitmap = window.createImageBitmap;
        const originalConsoleError = console.error;
        const unhandled = [];
        const onUnhandled = event => {
          unhandled.push(String(event.reason?.message || event.reason));
          event.preventDefault();
        };
        let resolveBitmap;
        let bitmapClosed = false;
        window.addEventListener('unhandledrejection', onUnhandled);
        window.createImageBitmap = () => new Promise(resolve => { resolveBitmap = resolve; });
        console.error = () => {};
        try {
          const brokenBlob = {
            stream() {
              return new ReadableStream({
                start(controller) { controller.error(new Error('simulated checksum stream failure')); },
              });
            },
          };
          const pending = decodeProjectTileBlob(brokenBlob, ProjectOutputWriter.createChecksum(), beginDocumentLoadToken());
          await new Promise(resolve => setTimeout(resolve, 40));
          const unhandledBeforeDecode = unhandled.length;
          resolveBitmap({ close() { bitmapClosed = true; } });
          let error = '';
          try { await pending; } catch (caught) { error = String(caught?.message || caught); }
          await new Promise(resolve => setTimeout(resolve, 0));
          return { unhandledBeforeDecode, unhandledAfterDecode: unhandled.length, error, bitmapClosed };
        } finally {
          window.removeEventListener('unhandledrejection', onUnhandled);
          window.createImageBitmap = originalCreateImageBitmap;
          console.error = originalConsoleError;
        }
      })()`);
      assert.equal(result.unhandledBeforeDecode, 0,
        'A rejected checksum task must have a rejection handler while image decoding is still pending.');
      assert.equal(result.unhandledAfterDecode, 0);
      assert.match(result.error, /simulated checksum stream failure/);
      assert.equal(result.bitmapClosed, true, 'A bitmap decoded before checksum failure must be closed.');
    },
  },
  {
    freshPage: true,
    name: 'streaming PNG and SFP6 saves write sequentially, round-trip and detect file corruption',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const pickerDescriptor = Object.getOwnPropertyDescriptor(window, 'showSaveFilePicker');
        const originalSavedFileObserver = onTestFileSaved;
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        const outputs = [];
        let savedFileObserverCalls = 0;
        const errors = [];
        window.showSaveFilePicker = async options => {
          const output = {
            suggestedName: options.suggestedName,
            chunks: [],
            closed: false,
            aborted: false,
            async write(chunk) { this.chunks.push(chunk instanceof Blob ? chunk : chunk.slice()); },
            async close() { this.closed = true; },
            async abort() { this.aborted = true; },
          };
          outputs.push(output);
          return { name: options?.suggestedName || '', createWritable: async () => output };
        };
        onTestFileSaved = () => { savedFileObserverCalls++; };
        showOperationError = message => errors.push(message);
        console.error = () => {};
        try {
          initCanvas(13, 9, '00000000');
          // This round-trip test asserts numeric settings; initialize the
          // setting explicitly instead of depending on a previous scenario.
          state.fontSize = 16;
          const context = activeLayer().canvas.getContext('2d');
          context.fillStyle = 'rgb(41, 123, 207)';
          context.fillRect(4, 3, 3, 2);
          await saveCanvas();
          await saveProject();

          const pngBlob = new Blob(outputs[0].chunks, { type: 'image/png' });
          const bitmap = await createImageBitmap(pngBlob);
          const pngCanvas = newCanvas(bitmap.width, bitmap.height);
          const pngContext = pngCanvas.getContext('2d');
          pngContext.drawImage(bitmap, 0, 0);
          const pngPixel = Array.from(pngContext.getImageData(5, 4, 1, 1).data);
          bitmap.close();

          const projectBlob = new Blob(outputs[1].chunks, { type: ProjectOutputWriter.MIME_TYPE });
          const projectBytes = new Uint8Array(await projectBlob.arrayBuffer());
          const footerOffset = projectBytes.length - 16;
          const footer = new DataView(projectBytes.buffer, projectBytes.byteOffset + footerOffset, 16);
          const metadataLength = Number(footer.getBigUint64(0, true));
          const payloadEnd = footerOffset - metadataLength;
          const checksum = ProjectOutputWriter.createChecksum();
          checksum.update(projectBytes.subarray(0, footerOffset));
          const checksumMatches = footer.getUint32(8, true) === checksum.digest();

          const originalBlobStream = Blob.prototype.stream;
          const checksumStreamSizes = [];
          Blob.prototype.stream = function() {
            checksumStreamSizes.push(this.size);
            return originalBlobStream.call(this);
          };
          try {
            await openProjectFile(new File([projectBlob], 'streamed.paint', { type: projectBlob.type }));
          } finally {
            Blob.prototype.stream = originalBlobStream;
          }
          const projectPixel = Array.from(activeLayer().canvas.getContext('2d').getImageData(5, 4, 1, 1).data);

          const damagedBytes = projectBytes.slice();
          const metadataBytes = damagedBytes.subarray(payloadEnd, footerOffset);
          const fontSizeMarkerBytes = new TextEncoder().encode('"fontSize":');
          let fontSizeMarker = -1;
          for (let offset = 0; offset <= metadataBytes.length - fontSizeMarkerBytes.length; offset++) {
            let matches = true;
            for (let index = 0; index < fontSizeMarkerBytes.length; index++) {
              if (metadataBytes[offset + index] !== fontSizeMarkerBytes[index]) { matches = false; break; }
            }
            if (matches) { fontSizeMarker = offset; break; }
          }
          if (fontSizeMarker < 0) throw new Error('The SFP6 test metadata does not contain fontSize.');
          const fontSizeDigitOffset = payloadEnd + fontSizeMarker + fontSizeMarkerBytes.length;
          const originalDigit = damagedBytes[fontSizeDigitOffset];
          if (originalDigit < 0x30 || originalDigit > 0x39) throw new Error('The SFP6 fontSize value is not numeric.');
          damagedBytes[fontSizeDigitOffset] = originalDigit === 0x39 ? 0x38 : originalDigit + 1;
          let integrityError = '';
          try {
            await openProjectFile(new File([damagedBytes], 'damaged.paint', { type: projectBlob.type }));
          } catch (error) {
            integrityError = String(error?.message || error);
          }
          return {
            pngName: outputs[0]?.suggestedName,
            projectName: outputs[1]?.suggestedName,
            pngClosed: outputs[0]?.closed,
            projectClosed: outputs[1]?.closed,
            pngAborted: outputs[0]?.aborted,
            projectAborted: outputs[1]?.aborted,
            pngBytes: pngBlob.size,
            projectBytes: projectBlob.size,
            projectSignature: new TextDecoder().decode(projectBytes.subarray(0, 4)),
            metadataLength,
            payloadBytes: payloadEnd - 4,
            checksumPrefixLength: footerOffset,
            checksumStreamSizes,
            pngPixel,
            projectPixel,
            checksumMatches,
            integrityError,
            savedFileObserverCalls,
            errors,
            saving: savingProject,
          };
        } finally {
          onTestFileSaved = originalSavedFileObserver;
          showOperationError = originalError;
          console.error = originalConsoleError;
          if (pickerDescriptor) Object.defineProperty(window, 'showSaveFilePicker', pickerDescriptor);
          else delete window.showSaveFilePicker;
        }
      })()`);
      assert.equal(result.pngName, 'canvas.png');
      assert.equal(result.projectName, 'canvas.paint');
      assert.equal(result.pngClosed, true);
      assert.equal(result.projectClosed, true);
      assert.equal(result.pngAborted, false);
      assert.equal(result.projectAborted, false);
      assert.ok(result.pngBytes > 40);
      assert.ok(result.projectBytes > 40);
      assert.equal(result.projectSignature, 'SFP6');
      assert.deepEqual(result.pngPixel, [41, 123, 207, 255]);
      assert.deepEqual(result.projectPixel, [41, 123, 207, 255]);
      assert.equal(result.checksumMatches, true);
      assert.match(result.integrityError, /Контрольная сумма проекта/);
      assert.equal(result.checksumStreamSizes.filter(size => size === result.metadataLength).length, 2,
        'Metadata checksum bytes must be collected during the existing root/layer parses.');
      assert.ok(result.checksumStreamSizes.includes(result.payloadBytes),
        'Tile payload checksums must be collected from the same Blob slices used for decoding.');
      assert.equal(result.checksumStreamSizes.includes(result.checksumPrefixLength), false,
        'Opening SFP6 must not perform a separate full-file checksum scan.');
      assert.equal(result.savedFileObserverCalls, 0, 'Streaming writes must not materialize the complete project output as a Blob.');
      assert.deepEqual(result.errors, []);
      assert.equal(result.saving, false);
    },
  },
  {
    freshPage: true,
    name: 'project file-write failure reports an error and releases the saving lock',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const pickerDescriptor = Object.getOwnPropertyDescriptor(window, 'showSaveFilePicker');
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        const errors = [];
        const startedWithSavingLock = savingProject;
        let abortCalls = 0;
        window.showSaveFilePicker = async () => ({
          name: 'canvas.paint',
          createWritable: async () => ({
            async write() { throw new Error('simulated disk write failure'); },
            async close() { throw new Error('close must not be called after a failed write'); },
            async abort() { abortCalls++; },
          }),
        });
        showOperationError = message => errors.push(message);
        console.error = () => {};
        try { await saveProject(); }
        finally {
          showOperationError = originalError;
          console.error = originalConsoleError;
          if (pickerDescriptor) Object.defineProperty(window, 'showSaveFilePicker', pickerDescriptor);
          else delete window.showSaveFilePicker;
        }
        return { errors, saving: savingProject, abortCalls, startedWithSavingLock };
      })()`);
      assert.equal(result.startedWithSavingLock, false, `The save-failure test must start unlocked: ${JSON.stringify(result)}`);
      assert.equal(result.errors.length, 1, `The simulated disk failure must be reported: ${JSON.stringify(result)}`);
      assert.equal(result.abortCalls, 1);
      assert.match(result.errors[0], /Не удалось передать данные проекта \.paint в выбранный файл/);
      assert.equal(result.saving, false);
    },
  },
  {
    freshPage: true,
    name: 'project metadata serialization preserves document-change errors and aborts the incomplete file',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(12, 10, '00000000');
        const originalUpdate = updateDocumentSaveProgress;
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        const errors = [];
        let changed = false;
        updateDocumentSaveProgress = (message, value, force) => {
          const result = originalUpdate(message, value, force);
          if (!changed && String(message).startsWith('Запись структуры проекта:')) {
            changed = true;
            state.primary[0] = (state.primary[0] + 1) % 256;
          }
          return result;
        };
        showOperationError = message => errors.push(message);
        console.error = () => {};
        try { await saveProject(); }
        finally {
          updateDocumentSaveProgress = originalUpdate;
          showOperationError = originalError;
          console.error = originalConsoleError;
        }
        const output = __testFileSaveOutputs.at(-1) || null;
        return {
          changed,
          errors,
          output: output ? { closed: output.closed, aborted: output.aborted, chunks: output.chunks.length } : null,
          saving: savingProject,
          overlayVisible: document.getElementById('saveProgressOverlay').classList.contains('open'),
        };
      })()`);
      assert.equal(result.changed, true);
      assert.equal(result.errors.length, 1);
      assert.match(result.errors[0], /Документ изменился во время сохранения/);
      assert.deepEqual(result.output, { closed: false, aborted: true, chunks: 0 });
      assert.equal(result.saving, false);
      assert.equal(result.overlayVisible, false);
    },
  },
  {
    freshPage: true,
    name: 'save picker cancellation stays quiet while file stream NotFoundError and AbortError are explained for both formats',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const pickerDescriptor = Object.getOwnPropertyDescriptor(window, 'showSaveFilePicker');
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        const errors = [];
        const operationStates = [];
        showOperationError = message => errors.push(message);
        console.error = () => {};
        try {
          window.showSaveFilePicker = async () => { throw new DOMException('user cancelled', 'AbortError'); };
          await saveCanvas();
          operationStates.push(!savingProject);
          const pngPickerCancelWasQuiet = errors.length === 0;
          await saveProject();
          operationStates.push(!savingProject);
          const projectPickerCancelWasQuiet = errors.length === 0;

          window.showSaveFilePicker = async options => ({
            name: options?.suggestedName || '',
            createWritable: async () => { throw new DOMException('destination rejected', 'AbortError'); },
          });
          await saveCanvas();
          operationStates.push(!savingProject);
          await saveProject();
          operationStates.push(!savingProject);
          const abortErrors = errors.slice();

          window.showSaveFilePicker = async options => ({
            name: options?.suggestedName || '',
            createWritable: async () => { throw new DOMException('selected destination disappeared', 'NotFoundError'); },
          });
          await saveCanvas();
          operationStates.push(!savingProject);
          await saveProject();
          operationStates.push(!savingProject);
          const notFoundErrors = errors.slice(2);

          const writeAbortMessage = nativeFileSaveErrorMessage(new DOMException('write interrupted', 'AbortError'), 'project', 'write');
          const finalizeAbortMessage = nativeFileSaveErrorMessage(new DOMException('finalize interrupted', 'AbortError'), 'project', 'finalize');
          const writeNotFoundMessage = nativeFileSaveErrorMessage(new DOMException('destination disappeared', 'NotFoundError'), 'png', 'write');
          return {
            pngPickerCancelWasQuiet,
            projectPickerCancelWasQuiet,
            abortErrors,
            notFoundErrors,
            writeAbortMessage,
            finalizeAbortMessage,
            writeNotFoundMessage,
            operationStates,
            saving: savingProject,
          };
        } finally {
          showOperationError = originalError;
          console.error = originalConsoleError;
          if (pickerDescriptor) Object.defineProperty(window, 'showSaveFilePicker', pickerDescriptor);
          else delete window.showSaveFilePicker;
        }
      })()`);
      assert.equal(result.pngPickerCancelWasQuiet, true);
      assert.equal(result.projectPickerCancelWasQuiet, true);
      assert.equal(result.abortErrors.length, 2);
      assert.match(result.abortErrors[0], /Не удалось начать запись изображения PNG.*прервали подготовку файла/i);
      assert.match(result.abortErrors[1], /Не удалось начать запись проекта \.paint.*прервали подготовку файла/i);
      assert.equal(result.notFoundErrors.length, 2);
      assert.match(result.notFoundErrors[0], /место для сохранения изображения PNG.*файл или папка больше недоступны/i);
      assert.match(result.notFoundErrors[1], /место для сохранения проекта \.paint.*файл или папка больше недоступны/i);
      assert.match(result.writeAbortMessage, /Запись проекта \.paint была прервана.*до завершения/i);
      assert.match(result.finalizeAbortMessage, /Запись проекта \.paint была прервана.*до завершения/i);
      assert.match(result.writeNotFoundMessage, /файл или папка.*больше недоступны/i);
      assert.deepEqual(result.operationStates, [true, true, true, true, true, true]);
      assert.equal(result.saving, false);
    },
  },
  {
    freshPage: true,
    name: 'native save rejects a selected filename with the wrong extension before opening a file stream',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const pickerDescriptor = Object.getOwnPropertyDescriptor(window, 'showSaveFilePicker');
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        const errors = [];
        let createWritableCalls = 0;
        window.showSaveFilePicker = async options => ({
          name: options?.suggestedName === 'canvas.png' ? 'wrong.paint' : 'wrong.png',
          async createWritable() { createWritableCalls++; throw new Error('A stream must not be opened for a mismatched extension.'); },
        });
        showOperationError = message => errors.push(message);
        console.error = () => {};
        try {
          initCanvas(12, 8, '00000000');
          await saveCanvas();
          const pngReleased = !savingProject;
          await saveProject();
          return { errors, createWritableCalls, pngReleased, saving: savingProject };
        } finally {
          showOperationError = originalError;
          console.error = originalConsoleError;
          if (pickerDescriptor) Object.defineProperty(window, 'showSaveFilePicker', pickerDescriptor);
          else delete window.showSaveFilePicker;
        }
      })()`);
      assert.equal(result.createWritableCalls, 0);
      assert.equal(result.errors.length, 2);
      assert.match(result.errors[0], /PNG.*\.png/i);
      assert.match(result.errors[1], /\.paint/i);
      assert.equal(result.pngReleased, true);
      assert.equal(result.saving, false);
    },
  },
  {
    freshPage: true,
    name: 'native save accepts uppercase matching file extensions for both formats',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const pickerDescriptor = Object.getOwnPropertyDescriptor(window, 'showSaveFilePicker');
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        const errors = [];
        const names = [];
        window.showSaveFilePicker = async options => ({
          name: options?.suggestedName === 'canvas.png' ? 'Artwork.PNG' : 'Project.PAINT',
          async createWritable(writeOptions) {
            names.push({ suggestedName: options?.suggestedName, mode: writeOptions?.mode });
            return {
              async write() {},
              async close() {},
              async abort() {},
            };
          },
        });
        showOperationError = message => errors.push(message);
        console.error = () => {};
        try {
          initCanvas(12, 8, '00000000');
          await saveCanvas();
          const pngReleased = !savingProject;
          await saveProject();
          return { names, errors, pngReleased, saving: savingProject };
        } finally {
          showOperationError = originalError;
          console.error = originalConsoleError;
          if (pickerDescriptor) Object.defineProperty(window, 'showSaveFilePicker', pickerDescriptor);
          else delete window.showSaveFilePicker;
        }
      })()`);
      assert.deepEqual(result.names, [
        { suggestedName: 'canvas.png', mode: 'exclusive' },
        { suggestedName: 'canvas.paint', mode: 'exclusive' },
      ]);
      assert.deepEqual(result.errors, []);
      assert.equal(result.pngReleased, true);
      assert.equal(result.saving, false);
    },
  },
  {
    freshPage: true,
    name: 'exclusive native writers report a clear conflict when another File System Access API writer holds the selected file',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const pickerDescriptor = Object.getOwnPropertyDescriptor(window, 'showSaveFilePicker');
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        const errors = [];
        const writerModes = [];
        window.showSaveFilePicker = async options => ({
          name: options?.suggestedName || '',
          createWritable: async options => {
            writerModes.push(options?.mode || null);
            throw new DOMException('The file is already locked.', 'NoModificationAllowedError');
          },
        });
        showOperationError = message => errors.push(message);
        console.error = () => {};
        try {
          initCanvas(12, 8, '00000000');
          await saveCanvas();
          const pngReleased = !savingProject;
          await saveProject();
          return { errors, writerModes, pngReleased, saving: savingProject };
        } finally {
          showOperationError = originalError;
          console.error = originalConsoleError;
          if (pickerDescriptor) Object.defineProperty(window, 'showSaveFilePicker', pickerDescriptor);
          else delete window.showSaveFilePicker;
        }
      })()`);
      assert.deepEqual(result.writerModes, ['exclusive', 'exclusive']);
      assert.equal(result.errors.length, 2);
      assert.match(result.errors[0], /уже используется другим потоком записи через File System Access API/i);
      assert.match(result.errors[1], /уже используется другим потоком записи через File System Access API/i);
      assert.equal(result.pngReleased, true);
      assert.equal(result.saving, false);
    },
  },
  {
    freshPage: true,
    name: 'PNG preparation and PAINT serializer validation finish before an exclusive file stream is opened',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const pickerDescriptor = Object.getOwnPropertyDescriptor(window, 'showSaveFilePicker');
        const originalPreparePng = PngStreamExport.prepareFlattenedPng;
        const originalTileSnapshot = collectProjectTileEntries;
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        const events = [];
        let pngPrepared = false;
        let tileEntriesCalled = false;
        const outputs = [];
        showOperationError = message => events.push('error:' + message);
        console.error = () => {};
        PngStreamExport.prepareFlattenedPng = async snapshot => {
          const prepared = await originalPreparePng(snapshot);
          pngPrepared = true;
          events.push('png-prepared');
          return prepared;
        };
        collectProjectTileEntries = async (...args) => {
          const entries = await originalTileSnapshot(...args);
          tileEntriesCalled = true;
          return entries;
        };
        window.showSaveFilePicker = async options => ({
          name: options?.suggestedName || '',
          async createWritable(writeOptions) {
            const isPng = options.suggestedName === 'canvas.png';
            events.push((isPng ? 'png' : 'paint') + '-open:' + writeOptions?.mode);
            if (isPng && !pngPrepared) throw new Error('PNG stream opened before export preparation.');
            if (!isPng && !tileEntriesCalled) throw new Error('PAINT stream opened before tile snapshot preparation.');
            const output = { chunks: [], closed: false, aborted: false };
            outputs.push(output);
            return {
              async write(chunk) { output.chunks.push(chunk instanceof Blob ? chunk : chunk.slice()); },
              async close() { output.closed = true; },
              async abort() { output.aborted = true; output.chunks.length = 0; },
            };
          },
        });
        try {
          initCanvas(16, 10, '00000000');
          await saveCanvas();
          const pngReleased = !savingProject;
          pngPrepared = false;
          tileEntriesCalled = false;
          await saveProject();
          return {
            events,
            outputs: outputs.map(output => ({ closed: output.closed, aborted: output.aborted })),
            pngReleased,
            saving: savingProject,
          };
        } finally {
          PngStreamExport.prepareFlattenedPng = originalPreparePng;
          collectProjectTileEntries = originalTileSnapshot;
          showOperationError = originalError;
          console.error = originalConsoleError;
          if (pickerDescriptor) Object.defineProperty(window, 'showSaveFilePicker', pickerDescriptor);
          else delete window.showSaveFilePicker;
        }
      })()`);
      assert.deepEqual(result.events.filter(event => event.includes('-open:')), ['png-open:exclusive', 'paint-open:exclusive']);
      assert.equal(result.outputs.length, 2);
      assert.ok(result.outputs.every(output => output.closed && !output.aborted));
      assert.equal(result.pngReleased, true);
      assert.equal(result.saving, false);
    },
  },
  {
    name: 'invalid PAINT snapshot is rejected before requesting an exclusive file stream',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const pickerDescriptor = Object.getOwnPropertyDescriptor(window, 'showSaveFilePicker');
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        let createWritableCalls = 0;
        const errors = [];
        window.showSaveFilePicker = async () => ({
          name: 'canvas.paint',
          async createWritable() {
            createWritableCalls++;
            throw new Error('createWritable must not be reached for invalid serializer input.');
          },
        });
        showOperationError = message => errors.push(message);
        console.error = () => {};
        try {
          initCanvas(10, 8, '00000000');
          activeLayer().name = '';
          await saveProject();
          return { createWritableCalls, errors, saving: savingProject };
        } finally {
          showOperationError = originalError;
          console.error = originalConsoleError;
          if (pickerDescriptor) Object.defineProperty(window, 'showSaveFilePicker', pickerDescriptor);
          else delete window.showSaveFilePicker;
        }
      })()`);
      assert.equal(result.createWritableCalls, 0);
      assert.equal(result.errors.length, 1);
      assert.match(result.errors[0], /Не удалось подготовить снимок документа/i);
      assert.equal(result.errors.some(message => /файл .* уже открыт для записи/i.test(message)), false);
      assert.equal(result.saving, false);
    },
  },
  {
    freshPage: true,
    name: 'PNG file stream is aborted when layer collection fails before encoder creation',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        let abortCalls = 0;
        let closeCalls = 0;
        let writeCalls = 0;
        let errorMessage = '';
        const output = {
          async write() { writeCalls++; },
          async close() { closeCalls++; },
          async abort() { abortCalls++; },
        };
        const brokenLayers = Object.defineProperty({}, 'length', {
          get() { throw new Error('simulated layer collection failure'); },
        });
        try {
          await PngStreamExport.writeFlattenedPng(output, {
            canvasW: 32,
            canvasH: 16,
            layers: brokenLayers,
            floating: null,
          });
        } catch (error) {
          errorMessage = String(error?.cause?.message || error?.message || error);
        }
        return { abortCalls, closeCalls, writeCalls, errorMessage };
      })()`);
      assert.equal(result.abortCalls, 1, JSON.stringify(result));
      assert.equal(result.closeCalls, 0);
      assert.equal(result.writeCalls, 0);
      assert.match(result.errorMessage, /simulated layer collection failure/);
    },
  },

  {
    name: 'project save exposes real tile and metadata progress through the save dialog',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(24, 16, '00000000');
        const context = activeLayer().canvas.getContext('2d');
        context.fillStyle = 'rgb(40, 90, 160)';
        context.fillRect(2, 3, 5, 4);
        const originalUpdate = updateDocumentSaveProgress;
        const updates = [];
        updateDocumentSaveProgress = (message, value, force) => {
          updates.push({ message: String(message), value });
          return originalUpdate(message, value, force);
        };
        try { await saveProject(); }
        finally { updateDocumentSaveProgress = originalUpdate; }
        return {
          updates,
          saving: savingProject,
          overlayVisible: document.getElementById('saveProgressOverlay').classList.contains('open'),
          status: document.getElementById('saveStatus').textContent,
          output: __testFileSaveOutputs.at(-1) ? {
            closed: __testFileSaveOutputs.at(-1).closed,
            aborted: __testFileSaveOutputs.at(-1).aborted,
          } : null,
        };
      })()`);
      assert.equal(result.saving, false);
      assert.equal(result.overlayVisible, false);
      assert.match(result.status, /Проект .paint сохранён/);
      assert.deepEqual(result.output, { closed: true, aborted: false });
      assert.ok(result.updates.some(update => /Кодирование и запись тайлов: 1 из 1/.test(update.message)));
      assert.ok(result.updates.some(update => /Запись структуры проекта:/.test(update.message)));
      assert.ok(result.updates.some(update => update.value === 100));
    },
  },
  {
    name: 'project save can be cancelled while a file write is pending and releases all save state',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(12, 10, '00000000');
        const context = activeLayer().canvas.getContext('2d');
        context.fillStyle = 'rgb(80, 60, 40)';
        context.fillRect(1, 1, 3, 3);
        const pickerDescriptor = Object.getOwnPropertyDescriptor(window, 'showSaveFilePicker');
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        const errors = [];
        let rejectPending = null;
        let writeCalls = 0;
        let abortCalls = 0;
        let closeCalls = 0;
        window.showSaveFilePicker = async () => ({
          name: 'cancelled.paint',
          async createWritable() {
            return {
              write() {
                writeCalls++;
                return new Promise((resolve, reject) => { rejectPending = reject; });
              },
              async close() { closeCalls++; },
              async abort(reason) {
                abortCalls++;
                if (rejectPending) rejectPending(reason || new DOMException('Aborted', 'AbortError'));
              },
            };
          },
        });
        showOperationError = message => errors.push(message);
        console.error = () => {};
        const saving = saveProject();
        try {
          await new Promise((resolve, reject) => {
            const started = performance.now();
            const poll = () => {
              if (document.getElementById('saveProgressOverlay').classList.contains('open') && rejectPending) return resolve();
              if (performance.now() - started > 15000) return reject(new Error('Project save did not reach its pending write.'));
              setTimeout(poll, 5);
            };
            poll();
          });
          document.getElementById('saveProgressCancel').click();
          await saving;
        } finally {
          showOperationError = originalError;
          console.error = originalConsoleError;
          if (pickerDescriptor) Object.defineProperty(window, 'showSaveFilePicker', pickerDescriptor);
          else delete window.showSaveFilePicker;
        }
        return {
          writeCalls,
          abortCalls,
          closeCalls,
          errors,
          saving: savingProject,
          overlayVisible: document.getElementById('saveProgressOverlay').classList.contains('open'),
          status: document.getElementById('saveStatus').textContent,
        };
      })()`);
      assert.equal(result.writeCalls, 1);
      assert.equal(result.abortCalls, 1);
      assert.equal(result.closeCalls, 0);
      assert.deepEqual(result.errors, []);
      assert.equal(result.saving, false);
      assert.equal(result.overlayVisible, false);
      assert.match(result.status, /Сохранение проекта отменено/);
    },
  },
  {
    name: 'project tile snapshot yields during collection and sorts large tile sets in deterministic order',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const tileCount = 1200;
        const tilesPerRow = 400;
        initCanvas(tilesPerRow * LAYER_TILE_SIZE, 3 * LAYER_TILE_SIZE, '00000000');
        const surface = activeLayer().canvas;
        surface.tiles.clear();
        surface._tileEntriesCache = null;
        for (let index = tileCount - 1; index >= 0; index--) {
          const ty = Math.floor(index / tilesPerRow);
          const tx = (index * 37) % tilesPerRow;
          surface.tiles.set(tx + ':' + ty, {
            tx,
            ty,
            width: LAYER_TILE_SIZE,
            height: LAYER_TILE_SIZE,
            solidColor: [14, 28, 42, 255],
          });
        }
        const progress = [];
        const entries = await collectProjectTileEntries(surface, new AbortController().signal, value => progress.push(value));
        return {
          coordinates: entries.map(tile => [tile.ty, tile.tx]),
          frozen: Object.isFrozen(entries),
          collectionUpdates: progress.filter(value => value.stage === 'collect').map(value => value.completed),
          sortingUpdates: progress.filter(value => value.stage === 'sort').map(value => value.completed),
        };
      })()`);
      const expected = Array.from({ length: 1200 }, (_, index) => [Math.floor(index / 400), (index * 37) % 400])
        .sort((first, second) => first[0] - second[0] || first[1] - second[1]);
      assert.deepEqual(result.coordinates, expected);
      assert.equal(result.frozen, true);
      assert.deepEqual(result.collectionUpdates, [512, 1024]);
      assert.ok(result.sortingUpdates.length >= 2);
      assert.equal(result.sortingUpdates[0], 0);
      assert.ok(result.sortingUpdates.at(-1) > 0);
    },
  },
  {
    name: 'project save can be cancelled during large tile collection before opening the destination file',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const pickerCountBefore = __testFileSaveOutputs.length;
        const tileCount = 1200;
        initCanvas(tileCount * LAYER_TILE_SIZE, LAYER_TILE_SIZE, '00000000');
        const surface = activeLayer().canvas;
        surface.tiles.clear();
        surface._tileEntriesCache = null;
        for (let tx = 0; tx < tileCount; tx++) {
          surface.tiles.set(tx + ':0', {
            tx,
            ty: 0,
            width: LAYER_TILE_SIZE,
            height: LAYER_TILE_SIZE,
            solidColor: [14, 28, 42, 255],
          });
        }
        const originalUpdate = updateDocumentSaveProgress;
        let cancelScheduled = false;
        updateDocumentSaveProgress = (message, value, force) => {
          const result = originalUpdate(message, value, force);
          if (!cancelScheduled && message === 'Подготовка тайлов слоя 1: 512 из 1200') {
            cancelScheduled = true;
            document.getElementById('saveProgressCancel').click();
          }
          return result;
        };
        try { await saveProject(); }
        finally { updateDocumentSaveProgress = originalUpdate; }
        const output = __testFileSaveOutputs.at(-1) || null;
        return {
          cancelScheduled,
          pickerRecords: __testFileSaveOutputs.length - pickerCountBefore,
          writableRequested: Boolean(output?.writeOptions),
          chunksWritten: output?.chunks.length || 0,
          outputClosed: output?.closed || false,
          outputAborted: output?.aborted || false,
          saving: savingProject,
          overlayVisible: document.getElementById('saveProgressOverlay').classList.contains('open'),
          status: document.getElementById('saveStatus').textContent,
        };
      })()`);
      assert.equal(result.cancelScheduled, true);
      assert.equal(result.pickerRecords, 1);
      assert.equal(result.writableRequested, false, 'tile collection cancellation must happen before acquiring the file stream');
      assert.equal(result.chunksWritten, 0);
      assert.equal(result.outputClosed, false);
      assert.equal(result.outputAborted, false);
      assert.equal(result.saving, false);
      assert.equal(result.overlayVisible, false);
      assert.match(result.status, /Сохранение проекта отменено/);
    },
  },
  {
    name: 'project save can be cancelled during incremental validation before opening the destination file',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const pickerCountBefore = __testFileSaveOutputs.length;
        const tileCount = 1200;
        initCanvas(tileCount * LAYER_TILE_SIZE, LAYER_TILE_SIZE, '00000000');
        const surface = activeLayer().canvas;
        surface.tiles.clear();
        surface._tileEntriesCache = null;
        for (let tx = 0; tx < tileCount; tx++) {
          surface.tiles.set(String(tx), {
            tx,
            ty: 0,
            width: LAYER_TILE_SIZE,
            height: LAYER_TILE_SIZE,
            solidColor: [14, 28, 42, 255],
          });
        }
        const originalUpdate = updateDocumentSaveProgress;
        let cancelScheduled = false;
        updateDocumentSaveProgress = (message, value, force) => {
          const result = originalUpdate(message, value, force);
          if (!cancelScheduled && message === 'Проверка структуры проекта: 512 из 1200 тайлов') {
            cancelScheduled = true;
            document.getElementById('saveProgressCancel').click();
          }
          return result;
        };
        try { await saveProject(); }
        finally { updateDocumentSaveProgress = originalUpdate; }
        const output = __testFileSaveOutputs.at(-1) || null;
        return {
          cancelScheduled,
          pickerRecords: __testFileSaveOutputs.length - pickerCountBefore,
          writableRequested: Boolean(output?.writeOptions),
          chunksWritten: output?.chunks.length || 0,
          outputClosed: output?.closed || false,
          outputAborted: output?.aborted || false,
          saving: savingProject,
          overlayVisible: document.getElementById('saveProgressOverlay').classList.contains('open'),
          status: document.getElementById('saveStatus').textContent,
        };
      })()`);
      assert.equal(result.cancelScheduled, true);
      assert.equal(result.pickerRecords, 1);
      assert.equal(result.writableRequested, false, 'validation cancellation must happen before acquiring the file stream');
      assert.equal(result.chunksWritten, 0);
      assert.equal(result.outputClosed, false);
      assert.equal(result.outputAborted, false);
      assert.equal(result.saving, false);
      assert.equal(result.overlayVisible, false);
      assert.match(result.status, /Сохранение проекта отменено/);
    },
  },
  {
    freshPage: true,
    name: 'PNG save exposes row progress and finalization through the save dialog',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(20, 6, '00000000');
        const context = activeLayer().canvas.getContext('2d');
        context.fillStyle = 'rgba(120, 30, 90, 0.65)';
        context.fillRect(3, 2, 5, 3);
        const originalUpdate = updateDocumentSaveProgress;
        const updates = [];
        updateDocumentSaveProgress = (message, value, force) => {
          updates.push({ message: String(message), value });
          return originalUpdate(message, value, force);
        };
        try { await saveCanvas(); }
        finally { updateDocumentSaveProgress = originalUpdate; }
        return {
          updates,
          saving: savingProject,
          overlayVisible: document.getElementById('saveProgressOverlay').classList.contains('open'),
          status: document.getElementById('saveStatus').textContent,
          output: __testFileSaveOutputs.at(-1) ? {
            closed: __testFileSaveOutputs.at(-1).closed,
            aborted: __testFileSaveOutputs.at(-1).aborted,
            type: __testFileSaveOutputs.at(-1).type,
          } : null,
        };
      })()`);
      assert.equal(result.saving, false);
      assert.equal(result.overlayVisible, false);
      assert.match(result.status, /Изображение PNG сохранено/);
      assert.deepEqual(result.output, { closed: true, aborted: false, type: 'image/png' });
      assert.ok(result.updates.some(update => /Формирование PNG: строк 6 из 6/.test(update.message)));
      assert.ok(result.updates.some(update => /Завершение PNG-файла/.test(update.message)));
      assert.ok(result.updates.some(update => update.value === 100));
    },
  },
  {
    name: 'PNG toolbar export includes active text and floating pixels without changing the document or history',
    freshPage: true,
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(100, 64, '00000000');
        state.primary = [231, 47, 83, 255];
        createTextField(6, 8, 'primary');
        const textField = state.textField;
        textField.rotation = 23;
        applyTextFieldDOM(textField);
        textField.el.textContent = 'PNG snapshot';
        textField.el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'PNG snapshot' }));
        textField.el.focus();
        const floatingCanvas = document.createElement('canvas');
        floatingCanvas.width = 3;
        floatingCanvas.height = 2;
        const floatingContext = floatingCanvas.getContext('2d');
        floatingContext.fillStyle = 'rgb(24, 190, 120)';
        floatingContext.fillRect(0, 0, 3, 2);
        const floating = { canvas: floatingCanvas, x: 75, y: 40, w: 3, h: 2, angle: 0, layerIndex: 0, mask: null };
        state.floating = floating;
        window.__pngSnapshotTest = {
          textField,
          floating,
          historyLength: state.history.length,
          historyIndex: state.historyIndex,
          documentRevision: documentRevision,
          text: getTextFieldText(textField),
        };
        renderBase();
      })()`);
      await browser.click('[data-act="save"]');
      await browser.waitFor('!savingProject && __testFileSaveOutputs.at(-1)?.closed === true', 15000);
      const result = await browser.evaluate(`(async () => {
        const test = window.__pngSnapshotTest;
        const output = __testFileSaveOutputs.at(-1);
        const blob = output.blob || new Blob(output.chunks, { type: 'image/png' });
        const bitmap = await createImageBitmap(blob);
        const actual = document.createElement('canvas');
        actual.width = bitmap.width;
        actual.height = bitmap.height;
        actual.getContext('2d').drawImage(bitmap, 0, 0);
        bitmap.close?.();
        const expected = document.createElement('canvas');
        expected.width = state.canvasW;
        expected.height = state.canvasH;
        const expectedContext = expected.getContext('2d');
        const rendered = renderTextCanvas(test.textField, test.text, false);
        expectedContext.drawImage(rendered.canvas, Math.round(test.textField.canvasX) + rendered.x, Math.round(test.textField.canvasY) + rendered.y);
        expectedContext.drawImage(test.floating.canvas, test.floating.x, test.floating.y, test.floating.w, test.floating.h);
        const actualPixels = actual.getContext('2d').getImageData(0, 0, actual.width, actual.height).data;
        const expectedPixels = expectedContext.getImageData(0, 0, expected.width, expected.height).data;
        let mismatches = 0;
        for (let index = 0; index < actualPixels.length; index++) if (actualPixels[index] !== expectedPixels[index]) mismatches++;
        const activeTextPreserved = state.textField === test.textField && test.textField.el.isConnected && getTextFieldText(test.textField) === test.text;
        const floatingPreserved = state.floating === test.floating;
        const historyPreserved = state.history.length === test.historyLength && state.historyIndex === test.historyIndex;
        const revisionPreserved = documentRevision === test.documentRevision;
        const focusRestored = document.activeElement === test.textField.el;
        actual.width = 1; actual.height = 1; expected.width = 1; expected.height = 1;
        rendered.canvas.width = 1; rendered.canvas.height = 1;
        return { activeTextPreserved, floatingPreserved, historyPreserved, revisionPreserved, focusRestored, mismatches, dimensions: [bitmap?.width || 100, state.canvasH], outputClosed: output.closed };
      })()`);
      assert.equal(result.outputClosed, true);
      assert.deepEqual(result.dimensions, [100, 64]);
      assert.equal(result.activeTextPreserved, true);
      assert.equal(result.floatingPreserved, true);
      assert.equal(result.historyPreserved, true);
      assert.equal(result.revisionPreserved, true);
      assert.equal(result.focusRestored, true);
      assert.equal(result.mismatches, 0, 'PNG pixels must match the visible active text and floating selection without committing either into the document.');
    },
  },
  {
    name: 'PNG export preserves exact pixels at rotated floating-selection edges and declares sRGB',
    freshPage: true,
    run: async browser => {
      const results = await browser.evaluate(`(async () => {
        const width = 400;
        const height = 300;
        const source = document.createElement('canvas');
        source.width = 300;
        source.height = 180;
        const sourceContext = source.getContext('2d');
        const sourceImage = sourceContext.createImageData(source.width, source.height);
        for (let y = 0; y < source.height; y++) {
          for (let x = 0; x < source.width; x++) {
            const offset = (y * source.width + x) * 4;
            sourceImage.data[offset] = (24 + x * 7) & 255;
            sourceImage.data[offset + 1] = (16 + y * 11) & 255;
            sourceImage.data[offset + 2] = (210 - x * 4) & 255;
            sourceImage.data[offset + 3] = 1 + ((x * 19 + y * 23) % 254);
          }
        }
        sourceContext.putImageData(sourceImage, 0, 0);
        const cases = [
          { x: 40.375, y: 50.625, angle: Math.PI / 4, baseColor: [23, 46, 79, 255] },
          { x: 260.25, y: 130.375, angle: -Math.PI / 6, baseColor: null },
          { x: 120.125, y: 90.75, angle: 0.31, baseColor: [81, 32, 117, 255] },
          { x: 74.375, y: 38.625, angle: 0, baseColor: [81, 32, 117, 255] },
          { x: 74.375, y: 38.625, angle: 1e-13, baseColor: [81, 32, 117, 255] },
          { x: 40.375, y: 50.625, angle: Math.PI / 4, baseColor: null, layerSurface: true },
          { x: 245.25, y: 98.75, angle: -Math.PI / 6, baseColor: null, layerSurface: true, floatingBaseColor: [32, 71, 109, 255] },
        ];
        const results = [];
        for (const testCase of cases) {
          const baseSurface = createLayerSurface(width, height);
          baseSurface.baseColor = testCase.baseColor;
          if (testCase.baseColor) {
            const baseContext = baseSurface.getContext('2d');
            baseContext.fillStyle = 'rgba(25, 190, 63, 0.72)';
            baseContext.fillRect(18, 22, 38, 29);
            baseContext.clearRect(29, 30, 8, 7);
          }
          const detailSurface = createLayerSurface(width, height);
          const detailContext = detailSurface.getContext('2d');
          detailContext.fillStyle = 'rgba(180, 36, 92, 0.63)';
          detailContext.fillRect(230, 95, 55, 80);
          detailContext.clearRect(246, 112, 9, 13);
          let floatingCanvas = source;
          if (testCase.layerSurface) {
            floatingCanvas = createLayerSurface(source.width, source.height);
            if (testCase.floatingBaseColor) {
              floatingCanvas.baseColor = testCase.floatingBaseColor;
              const floatingContext = floatingCanvas.getContext('2d');
              floatingContext.drawImage(source, 0, 0, 150, 90, 25, 30, 150, 90);
              floatingContext.clearRect(45, 50, 20, 20);
            } else {
              floatingCanvas.getContext('2d').putImageData(sourceImage, 0, 0);
            }
          }
          const floating = { canvas: floatingCanvas, x: testCase.x, y: testCase.y, w: 300, h: 180, angle: testCase.angle };
          const snapshot = {
            canvasW: width,
            canvasH: height,
            layers: [{ visible: true, canvas: baseSurface }, { visible: true, canvas: detailSurface }],
            floating,
          };
          const blob = await window.__testWritePngBlob(snapshot);
          const bytes = new Uint8Array(await blob.arrayBuffer());
          const chunkTypes = [];
          let srgbIntent = null;
          let offset = 8;
          while (offset + 12 <= bytes.length) {
            const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, false);
            const type = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8));
            chunkTypes.push(type);
            if (type === 'sRGB') srgbIntent = bytes[offset + 8];
            offset += length + 12;
            if (type === 'IEND') break;
          }
          const bitmap = await createImageBitmap(blob);
          const actual = document.createElement('canvas');
          actual.width = width;
          actual.height = height;
          actual.getContext('2d').drawImage(bitmap, 0, 0);
          const expected = document.createElement('canvas');
          expected.width = width;
          expected.height = height;
          const expectedContext = expected.getContext('2d');
          drawLayerSurface(expectedContext, baseSurface, 0, 0);
          drawLayerSurface(expectedContext, detailSurface, 0, 0);
          expectedContext.translate(floating.x + floating.w / 2, floating.y + floating.h / 2);
          expectedContext.rotate(floating.angle);
          if (testCase.layerSurface) drawLayerSurface(expectedContext, floating.canvas, -floating.w / 2, -floating.h / 2);
          else expectedContext.drawImage(source, -floating.w / 2, -floating.h / 2, floating.w, floating.h);
          const actualPixels = actual.getContext('2d').getImageData(0, 0, width, height).data;
          const expectedPixels = expectedContext.getImageData(0, 0, width, height).data;
          let mismatches = 0;
          let maximumDelta = 0;
          for (let index = 0; index < actualPixels.length; index++) {
            const delta = Math.abs(actualPixels[index] - expectedPixels[index]);
            if (delta) mismatches++;
            maximumDelta = Math.max(maximumDelta, delta);
          }
          results.push({
            angle: testCase.angle,
            mismatches,
            maximumDelta,
            chunkTypes,
            srgbIntent,
            dimensions: [bitmap.width, bitmap.height],
          });
          bitmap.close?.();
          actual.width = 1;
          actual.height = 1;
          expected.width = 1;
          expected.height = 1;
        }
        source.width = 1;
        source.height = 1;
        return results;
      })()`);
      assert.equal(results.length, 7);
      for (const result of results) {
        assert.deepEqual(result.dimensions, [400, 300]);
        assert.equal(result.mismatches, 0, `PNG pixels must match the full-canvas composite at angle ${result.angle}.`);
        assert.equal(result.maximumDelta, 0);
        assert.ok(result.chunkTypes.indexOf('sRGB') > result.chunkTypes.indexOf('IHDR'));
        assert.ok(result.chunkTypes.indexOf('sRGB') < result.chunkTypes.indexOf('IDAT'));
        assert.equal(result.srgbIntent, 0, 'The sRGB chunk must declare perceptual rendering intent.');
      }
    },
  },
  {
    name: 'cancelling the PNG picker from the toolbar preserves active text and restores its focus',
    freshPage: true,
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(40, 24, '00000000');
        createTextField(3, 4, 'primary');
        const textField = state.textField;
        textField.el.textContent = 'Keep editing';
        textField.el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'Keep editing' }));
        textField.el.focus();
        window.__pngPickerCancelTest = { textField, historyLength: state.history.length, historyIndex: state.historyIndex };
        const original = window.showSaveFilePicker;
        window.__pngPickerCancelTest.originalPicker = original;
        window.showSaveFilePicker = async () => { throw new DOMException('User cancelled', 'AbortError'); };
      })()`);
      await browser.click('[data-act="save"]');
      await browser.waitFor('!savingProject', 5000);
      const result = await browser.evaluate(`(() => {
        const test = window.__pngPickerCancelTest;
        window.showSaveFilePicker = test.originalPicker;
        return {
          textFieldPreserved: state.textField === test.textField && test.textField.el.isConnected,
          textPreserved: getTextFieldText(test.textField),
          historyPreserved: state.history.length === test.historyLength && state.historyIndex === test.historyIndex,
          focusRestored: document.activeElement === test.textField.el,
          outputs: __testFileSaveOutputs.length,
          saving: savingProject,
        };
      })()`);
      assert.equal(result.textFieldPreserved, true);
      assert.equal(result.textPreserved, 'Keep editing');
      assert.equal(result.historyPreserved, true);
      assert.equal(result.focusRestored, true);
      assert.equal(result.outputs, 0);
      assert.equal(result.saving, false);
    },
  },
  {
    name: 'PNG preparation errors report once and leave active text and history untouched',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(40, 24, '00000000');
        createTextField(3, 4, 'primary');
        const textField = state.textField;
        textField.el.textContent = 'Still editable';
        textField.el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'Still editable' }));
        textField.el.focus();
        const historyLength = state.history.length;
        const historyIndex = state.historyIndex;
        const originalLayout = getTextLayoutLines;
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        const errors = [];
        getTextLayoutLines = () => { throw new Error('simulated text snapshot failure'); };
        showOperationError = message => errors.push(message);
        console.error = () => {};
        try { await saveCanvas(); }
        finally {
          getTextLayoutLines = originalLayout;
          showOperationError = originalError;
          console.error = originalConsoleError;
        }
        return {
          errors,
          textFieldPreserved: state.textField === textField && textField.el.isConnected,
          text: getTextFieldText(textField),
          historyPreserved: state.history.length === historyLength && state.historyIndex === historyIndex,
          saving: savingProject,
          overlayVisible: document.getElementById('saveProgressOverlay').classList.contains('open'),
          output: __testFileSaveOutputs.at(-1) ? { writableRequested: Boolean(__testFileSaveOutputs.at(-1).writeOptions), chunks: __testFileSaveOutputs.at(-1).chunks.length } : null,
        };
      })()`);
      assert.equal(result.errors.length, 1);
      assert.match(result.errors[0], /подготовить изображение/i);
      assert.equal(result.textFieldPreserved, true);
      assert.equal(result.text, 'Still editable');
      assert.equal(result.historyPreserved, true);
      assert.equal(result.saving, false);
      assert.equal(result.overlayVisible, false);
      assert.equal(result.output?.writableRequested, false);
      assert.equal(result.output?.chunks, 0);
    },
  },
  {
    name: 'PNG finalization disables cancellation and ignores Escape until the file is closed',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(20, 8, '00000000');
        const pickerDescriptor = Object.getOwnPropertyDescriptor(window, 'showSaveFilePicker');
        let resolveClose = null;
        let closeCalls = 0;
        let abortCalls = 0;
        window.showSaveFilePicker = async options => ({
          name: options.suggestedName,
          async createWritable() {
            return {
              async write() {},
              close() {
                closeCalls++;
                window.__pngFinalizeCloseStarted = true;
                return new Promise(resolve => { resolveClose = resolve; });
              },
              async abort() { abortCalls++; },
            };
          },
        });
        const saving = saveCanvas();
        try {
          await new Promise((resolve, reject) => {
            const started = performance.now();
            const poll = () => {
              if (window.__pngFinalizeCloseStarted) return resolve();
              if (performance.now() - started > 15000) return reject(new Error('PNG export did not reach finalization.'));
              setTimeout(poll, 5);
            };
            poll();
          });
          const cancelButton = document.getElementById('saveProgressCancel');
          const disabled = cancelButton.disabled;
          const cancelResult = cancelActiveDocumentSave();
          const event = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true });
          window.dispatchEvent(event);
          const abortedAfterEscape = activeSaveController?.signal.aborted || false;
          resolveClose();
          await saving;
          return {
            disabled,
            cancelResult,
            escapePrevented: event.defaultPrevented,
            abortedAfterEscape,
            closeCalls,
            abortCalls,
            saving: savingProject,
            status: document.getElementById('saveStatus').textContent,
          };
        } finally {
          if (pickerDescriptor) Object.defineProperty(window, 'showSaveFilePicker', pickerDescriptor);
          else delete window.showSaveFilePicker;
        }
      })()`);
      assert.equal(result.disabled, true);
      assert.equal(result.cancelResult, false);
      assert.equal(result.escapePrevented, true);
      assert.equal(result.abortedAfterEscape, false);
      assert.equal(result.closeCalls, 1);
      assert.equal(result.abortCalls, 0);
      assert.equal(result.saving, false);
      assert.match(result.status, /Изображение PNG сохранено/);
    },
  },
  {
    freshPage: true,
    name: 'PNG save can be cancelled while a file write is pending and releases compressor and save state',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(24, 12, '00000000');
        const context = activeLayer().canvas.getContext('2d');
        context.fillStyle = 'rgb(40, 80, 120)';
        context.fillRect(2, 2, 5, 5);
        const pickerDescriptor = Object.getOwnPropertyDescriptor(window, 'showSaveFilePicker');
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        const errors = [];
        let rejectPending = null;
        let writeCalls = 0;
        let abortCalls = 0;
        let closeCalls = 0;
        window.showSaveFilePicker = async () => ({
          name: 'cancelled.png',
          async createWritable() {
            return {
              write() {
                writeCalls++;
                return new Promise((resolve, reject) => { rejectPending = reject; });
              },
              async close() { closeCalls++; },
              async abort(reason) {
                abortCalls++;
                if (rejectPending) rejectPending(reason || new DOMException('Aborted', 'AbortError'));
              },
            };
          },
        });
        showOperationError = message => errors.push(message);
        console.error = () => {};
        const saving = saveCanvas();
        try {
          await new Promise((resolve, reject) => {
            const started = performance.now();
            const poll = () => {
              if (document.getElementById('saveProgressOverlay').classList.contains('open') && rejectPending) return resolve();
              if (performance.now() - started > 15000) return reject(new Error('PNG save did not reach its pending write.'));
              setTimeout(poll, 5);
            };
            poll();
          });
          document.getElementById('saveProgressCancel').click();
          await saving;
        } finally {
          showOperationError = originalError;
          console.error = originalConsoleError;
          if (pickerDescriptor) Object.defineProperty(window, 'showSaveFilePicker', pickerDescriptor);
          else delete window.showSaveFilePicker;
        }
        return {
          writeCalls,
          abortCalls,
          closeCalls,
          errors,
          saving: savingProject,
          overlayVisible: document.getElementById('saveProgressOverlay').classList.contains('open'),
          status: document.getElementById('saveStatus').textContent,
        };
      })()`);
      assert.equal(result.writeCalls, 1);
      assert.equal(result.abortCalls, 1);
      assert.equal(result.closeCalls, 0);
      assert.deepEqual(result.errors, []);
      assert.equal(result.saving, false);
      assert.equal(result.overlayVisible, false);
      assert.match(result.status, /Сохранение PNG отменено/);
    },
  },
  {
    freshPage: true,
    name: 'PNG encoder failures are reported as image-encoding errors rather than file-system errors',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(8, 6, '00000000');
        const context = activeLayer().canvas.getContext('2d');
        context.fillStyle = 'red';
        context.fillRect(1, 1, 2, 2);
        const originalCompressionStream = window.CompressionStream;
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        const errors = [];
        let output = null;
        showOperationError = message => errors.push(message);
        console.error = () => {};
        window.CompressionStream = class {
          constructor() { throw new Error('simulated PNG encoder failure'); }
        };
        try { await saveCanvas(); }
        finally {
          window.CompressionStream = originalCompressionStream;
          showOperationError = originalError;
          console.error = originalConsoleError;
          output = __testFileSaveOutputs.at(-1) || null;
        }
        return {
          errors,
          closed: output?.closed || false,
          aborted: output?.aborted || false,
          saving: savingProject,
          overlayVisible: document.getElementById('saveProgressOverlay').classList.contains('open'),
        };
      })()`);
      assert.equal(result.errors.length, 1);
      assert.match(result.errors[0], /закодировать изображение в формат PNG/i);
      assert.equal(result.closed, false);
      assert.equal(result.aborted, true);
      assert.equal(result.saving, false);
      assert.equal(result.overlayVisible, false);
    },
  },
  {
    freshPage: true,
    name: 'opening files preserves an active text editor when the picker is canceled or file decoding fails',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(80, 60, '00000000');
        state.tool = 'text';
        createTextField(10, 12, 'primary');
        state.textField.el.textContent = 'Draft text';
        state.textField.el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'Draft text' }));
        state.textField.el.focus();
        const input = document.querySelector('#fileOpen');
        input.click = () => {};
        const errors = [];
        const previousError = showOperationError;
        const previousConsoleError = console.error;
        showOperationError = message => errors.push(message);
        console.error = () => {};
        const initialHistory = state.history.length;
        try {
          document.querySelector('[data-act="open"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
          document.querySelector('[data-act="open"]').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
          const beforeCancel = {
            exists: !!state.textField,
            connected: !!state.textField?.el.isConnected,
            historyLength: state.history.length,
          };
          input.dispatchEvent(new Event('cancel'));
          const afterCancel = {
            exists: !!state.textField,
            connected: !!state.textField?.el.isConnected,
            text: state.textField ? getTextFieldText(state.textField) : null,
            focused: document.activeElement === state.textField?.el,
            historyLength: state.history.length,
          };
          const transfer = new DataTransfer();
          transfer.items.add(new File([Uint8Array.from([0x89, 0x50, 0x4e, 0x47])], 'broken.png', { type: 'image/png' }));
          input.files = transfer.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
          const started = performance.now();
          while (documentLoadingUiActive) {
            if (performance.now() - started > 10000) throw new Error('Failed image open did not finish.');
            await new Promise(resolve => setTimeout(resolve, 5));
          }
          const afterFailure = {
            exists: !!state.textField,
            connected: !!state.textField?.el.isConnected,
            text: state.textField ? getTextFieldText(state.textField) : null,
            focused: document.activeElement === state.textField?.el,
            historyLength: state.history.length,
            dimensions: [state.canvasW, state.canvasH],
            errors: errors.length,
          };
          const raster = newCanvas(5, 4);
          raster.getContext('2d').fillStyle = '#20c060';
          raster.getContext('2d').fillRect(1, 1, 2, 2);
          const rasterBlob = await canvasToBlob(raster, 'image/png');
          document.querySelector('[data-act="open"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
          document.querySelector('[data-act="open"]').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
          const validTransfer = new DataTransfer();
          validTransfer.items.add(new File([rasterBlob], 'valid.png', { type: 'image/png' }));
          input.files = validTransfer.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
          const successStarted = performance.now();
          while (documentLoadingUiActive || state.canvasW !== 5 || state.canvasH !== 4) {
            if (performance.now() - successStarted > 10000) throw new Error('Valid image open did not finish.');
            await new Promise(resolve => setTimeout(resolve, 5));
          }
          const afterSuccess = {
            dimensions: [state.canvasW, state.canvasH],
            textFieldExists: !!state.textField,
            previousEditorConnected: document.querySelector('.tfOverlay') !== null,
            historyLength: state.history.length,
            focusIsOpenButton: document.activeElement === document.querySelector('[data-act="open"]'),
          };
          return { beforeCancel, afterCancel, afterFailure, afterSuccess, initialHistory };
        } finally {
          showOperationError = previousError;
          console.error = previousConsoleError;
        }
      })()`);
      assert.deepEqual(result.beforeCancel, {
        exists: true,
        connected: true,
        historyLength: 1,
      });
      assert.deepEqual(result.afterCancel, {
        exists: true,
        connected: true,
        text: 'Draft text',
        focused: true,
        historyLength: 1,
      });
      assert.deepEqual(result.afterFailure, {
        exists: true,
        connected: true,
        text: 'Draft text',
        focused: true,
        historyLength: 1,
        dimensions: [80, 60],
        errors: 1,
      });
      assert.deepEqual(result.afterSuccess, {
        dimensions: [5, 4],
        textFieldExists: false,
        previousEditorConnected: false,
        historyLength: 1,
        focusIsOpenButton: true,
      });
      assert.equal(result.initialHistory, 1);
    },
  },
  {
    freshPage: true,
    name: 'image opening can be canceled with Escape and releases its Image and object URL without changing the document',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(19, 11, '123456FF');
        activeLayer().canvas.getContext('2d').fillStyle = '#e02030';
        activeLayer().canvas.getContext('2d').fillRect(3, 4, 1, 1);
        const previousLayers = state.layers;
        const previousHistory = state.history;
        const previousHistoryIndex = state.historyIndex;
        const previousDecode = Image.prototype.decode;
        const originalCreateUrl = URL.createObjectURL.bind(URL);
        const originalRevokeUrl = URL.revokeObjectURL.bind(URL);
        const originalError = showOperationError;
        let rejectDecode = null;
        let createdUrl = null;
        let revokedUrl = null;
        let errors = 0;
        Image.prototype.decode = function() {
          return new Promise((_resolve, reject) => { rejectDecode = reject; });
        };
        URL.createObjectURL = blob => { createdUrl = originalCreateUrl(blob); return createdUrl; };
        URL.revokeObjectURL = url => { revokedUrl = url; originalRevokeUrl(url); };
        showOperationError = () => { errors++; };
        try {
          const input = document.querySelector('#fileOpen');
          const transfer = new DataTransfer();
          transfer.items.add(new File([Uint8Array.from([0x89, 0x50, 0x4e, 0x47])], 'slow.png', { type: 'image/png' }));
          input.files = transfer.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
          const started = performance.now();
          while (!documentLoadingUiActive || !activeImageOpen || !createdUrl) {
            if (performance.now() - started > 10000) throw new Error('Image decoding did not enter the pending state.');
            await new Promise(resolve => setTimeout(resolve, 5));
          }
          const cancelButtonFocused = document.activeElement === document.querySelector('#documentLoadCancel');
          const escape = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true });
          window.dispatchEvent(escape);
          const cancelStarted = performance.now();
          while (documentLoadingUiActive || activeImageOpen) {
            if (performance.now() - cancelStarted > 10000) throw new Error('Image cancellation did not finish.');
            await new Promise(resolve => setTimeout(resolve, 5));
          }
          rejectDecode?.(new DOMException('Canceled test decoder.', 'AbortError'));
          await new Promise(resolve => setTimeout(resolve, 0));
          const pixel = Array.from(activeLayer().canvas.getContext('2d').getImageData(3, 4, 1, 1).data);
          return {
            cancelButtonFocused,
            escapePrevented: escape.defaultPrevented,
            dimensions: [state.canvasW, state.canvasH],
            sameLayers: state.layers === previousLayers,
            sameHistory: state.history === previousHistory,
            historyIndex: state.historyIndex,
            pixel,
            urlRevoked: !!createdUrl && revokedUrl === createdUrl,
            imageOperationCleared: activeImageOpen === null,
            overlayClosed: !document.querySelector('#documentLoadOverlay').classList.contains('open'),
            errors,
          };
        } finally {
          Image.prototype.decode = previousDecode;
          URL.createObjectURL = originalCreateUrl;
          URL.revokeObjectURL = originalRevokeUrl;
          showOperationError = originalError;
        }
      })()`);
      assert.equal(result.cancelButtonFocused, true);
      assert.equal(result.escapePrevented, true);
      assert.deepEqual(result.dimensions, [19, 11]);
      assert.equal(result.sameLayers, true);
      assert.equal(result.sameHistory, true);
      assert.equal(result.historyIndex, 0);
      assert.deepEqual(result.pixel, [224, 32, 48, 255]);
      assert.equal(result.urlRevoked, true);
      assert.equal(result.imageOperationCleared, true);
      assert.equal(result.overlayClosed, true);
      assert.equal(result.errors, 0);
    },
  },
  {
    freshPage: true,
    name: 'project opening can be canceled during tile decoding and releases staged tiles and late ImageBitmap results',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(270, 260, '00000000');
        const sourceContext = activeLayer().canvas.getContext('2d');
        sourceContext.fillStyle = '#e02030';
        sourceContext.fillRect(2, 2, 1, 1);
        sourceContext.fillStyle = '#20c060';
        sourceContext.fillRect(260, 258, 1, 1);
        let projectBlob = null;
        const originalSaved = onTestFileSaved;
        onTestFileSaved = blob => { projectBlob = blob; };
        try { await saveProject(); }
        finally { onTestFileSaved = originalSaved; }
        if (!projectBlob) throw new Error('The test project was not generated.');
        initCanvas(19, 11, '123456FF');
        const targetContext = activeLayer().canvas.getContext('2d');
        targetContext.fillStyle = '#e02030';
        targetContext.fillRect(3, 4, 1, 1);
        const previousLayers = state.layers;
        const previousHistory = state.history;
        const originalCreateBitmap = window.createImageBitmap;
        const originalRemoveTile = LayerSurface.prototype.removeTile;
        let decodeCalls = 0;
        let releaseCount = 0;
        let resolveLateBitmap = null;
        let lateBitmapClosed = false;
        window.createImageBitmap = (...args) => {
          decodeCalls++;
          if (decodeCalls === 1) return originalCreateBitmap(...args);
          if (decodeCalls === 2) return new Promise(resolve => { resolveLateBitmap = resolve; });
          return originalCreateBitmap(...args);
        };
        LayerSurface.prototype.removeTile = function(tx, ty) {
          const existed = this.tiles.has(layerTileKey(tx, ty));
          const removed = originalRemoveTile.call(this, tx, ty);
          if (existed && removed) releaseCount++;
          return removed;
        };
        try {
          const input = document.querySelector('#fileOpen');
          const transfer = new DataTransfer();
          transfer.items.add(new File([projectBlob], 'cancel-during-decode.paint', { type: 'application/x-single-file-paint' }));
          input.files = transfer.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
          const started = performance.now();
          while (!documentLoadingUiActive || decodeCalls < 2 || !resolveLateBitmap) {
            if (performance.now() - started > 20000) throw new Error('Project tile decoding did not reach the pending state.');
            await new Promise(resolve => setTimeout(resolve, 5));
          }
          const cancelPointer = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
          document.querySelector('#documentLoadCancel').dispatchEvent(cancelPointer);
          const cancelPointerAllowed = !cancelPointer.defaultPrevented;
          document.querySelector('#documentLoadCancel').click();
          const cancelStarted = performance.now();
          while (documentLoadingUiActive) {
            if (performance.now() - cancelStarted > 20000) throw new Error('Project cancellation did not finish.');
            await new Promise(resolve => setTimeout(resolve, 5));
          }
          resolveLateBitmap?.({ width: 1, height: 1, close() { lateBitmapClosed = true; } });
          const closeStarted = performance.now();
          while (!lateBitmapClosed) {
            if (performance.now() - closeStarted > 10000) throw new Error('The late decoded bitmap was not closed.');
            await new Promise(resolve => setTimeout(resolve, 0));
          }
          return {
            dimensions: [state.canvasW, state.canvasH],
            sameLayers: state.layers === previousLayers,
            sameHistory: state.history === previousHistory,
            pixel: Array.from(activeLayer().canvas.getContext('2d').getImageData(3, 4, 1, 1).data),
            decodeCalls,
            releaseCount,
            lateBitmapClosed,
            cancelPointerAllowed,
            overlayClosed: !document.querySelector('#documentLoadOverlay').classList.contains('open'),
            cancelDisabledReset: !document.querySelector('#documentLoadCancel').disabled,
          };
        } finally {
          window.createImageBitmap = originalCreateBitmap;
          LayerSurface.prototype.removeTile = originalRemoveTile;
        }
      })()`);
      assert.deepEqual(result.dimensions, [19, 11]);
      assert.equal(result.sameLayers, true);
      assert.equal(result.sameHistory, true);
      assert.deepEqual(result.pixel, [224, 32, 48, 255]);
      assert.equal(result.decodeCalls, 2);
      assert.ok(result.releaseCount >= 1);
      assert.equal(result.lateBitmapClosed, true);
      assert.equal(result.cancelPointerAllowed, true);
      assert.equal(result.overlayClosed, true);
      assert.equal(result.cancelDisabledReset, true);
    },
  },
  {
    freshPage: true,
    name: 'legacy SFP2 decoding can be canceled and closes an ImageBitmap that resolves afterward',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(19, 11, '123456FF');
        const targetContext = activeLayer().canvas.getContext('2d');
        targetContext.fillStyle = '#e02030';
        targetContext.fillRect(3, 4, 1, 1);
        const previousLayers = state.layers;
        const previousHistory = state.history;
        const source = newCanvas(5, 4);
        const sourceContext = source.getContext('2d');
        sourceContext.fillStyle = '#2190c9';
        sourceContext.fillRect(2, 1, 2, 2);
        const png = await canvasToBlob(source, 'image/png');
        const metadata = new TextEncoder().encode(JSON.stringify({
          format: 'SingleFilePaint',
          version: 2,
          width: 5,
          height: 4,
          activeLayerIndex: 0,
          layers: [{ name: 'Legacy', visible: true, bytes: png.size }],
          settings: {},
        }));
        const preamble = new Uint8Array([0x53, 0x46, 0x50, 0x32]);
        const footer = new Uint8Array(8);
        new DataView(footer.buffer).setUint32(0, metadata.length, true);
        footer.set([0x53, 0x46, 0x54, 0x32], 4);
        const file = new File([preamble, png, metadata, footer], 'legacy-cancel.paint', { type: 'application/x-single-file-paint' });
        const originalCreateBitmap = window.createImageBitmap;
        let decodeCalls = 0;
        let resolveLateBitmap = null;
        let lateBitmapClosed = false;
        window.createImageBitmap = () => {
          decodeCalls++;
          return new Promise(resolve => { resolveLateBitmap = resolve; });
        };
        try {
          const input = document.querySelector('#fileOpen');
          const transfer = new DataTransfer();
          transfer.items.add(file);
          input.files = transfer.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
          const started = performance.now();
          while (!documentLoadingUiActive || !resolveLateBitmap) {
            if (performance.now() - started > 20000) throw new Error('Legacy project decoding did not reach the pending state.');
            await new Promise(resolve => setTimeout(resolve, 0));
          }
          const escape = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true });
          window.dispatchEvent(escape);
          const cancelStarted = performance.now();
          while (documentLoadingUiActive) {
            if (performance.now() - cancelStarted > 20000) throw new Error('Legacy project cancellation did not finish.');
            await new Promise(resolve => setTimeout(resolve, 0));
          }
          resolveLateBitmap({ width: 5, height: 4, close() { lateBitmapClosed = true; } });
          const closeStarted = performance.now();
          while (!lateBitmapClosed) {
            if (performance.now() - closeStarted > 10000) throw new Error('The late legacy bitmap was not closed.');
            await new Promise(resolve => setTimeout(resolve, 0));
          }
          return {
            decodeCalls,
            escapePrevented: escape.defaultPrevented,
            dimensions: [state.canvasW, state.canvasH],
            sameLayers: state.layers === previousLayers,
            sameHistory: state.history === previousHistory,
            pixel: Array.from(activeLayer().canvas.getContext('2d').getImageData(3, 4, 1, 1).data),
            lateBitmapClosed,
            overlayClosed: !document.querySelector('#documentLoadOverlay').classList.contains('open'),
          };
        } finally {
          window.createImageBitmap = originalCreateBitmap;
        }
      })()`);
      assert.equal(result.decodeCalls, 1);
      assert.equal(result.escapePrevented, true);
      assert.deepEqual(result.dimensions, [19, 11]);
      assert.equal(result.sameLayers, true);
      assert.equal(result.sameHistory, true);
      assert.deepEqual(result.pixel, [224, 32, 48, 255]);
      assert.equal(result.lateBitmapClosed, true);
      assert.equal(result.overlayClosed, true);
    },
  },
  {
    freshPage: true,
    name: 'image opening can be canceled during incremental tile import and releases all staged raster tiles',
    run: async browser => {
      await browser.evaluate(`(async () => {
        const source = newCanvas(1664, 1664);
        const context = source.getContext('2d');
        context.fillStyle = '#e02030';
        for (let ty = 0; ty < 13; ty++) {
          for (let tx = 0; tx < 13; tx++) context.fillRect(tx * LAYER_TILE_SIZE + 2, ty * LAYER_TILE_SIZE + 2, 1, 1);
        }
        const blob = await canvasToBlob(source, 'image/png');
        initCanvas(11, 7, '123456FF');
        activeLayer().canvas.getContext('2d').fillStyle = '#20c060';
        activeLayer().canvas.getContext('2d').fillRect(3, 4, 1, 1);
        const previousLayers = state.layers;
        const previousHistory = state.history;
        const originalRemoveTile = LayerSurface.prototype.removeTile;
        const originalCreateUrl = URL.createObjectURL.bind(URL);
        const originalRevokeUrl = URL.revokeObjectURL.bind(URL);
        window.__imageImportCancelTest = { previousLayers, previousHistory, releaseCount: 0, createdUrl: null, revokedUrl: null };
        LayerSurface.prototype.removeTile = function(tx, ty) {
          const existed = this.tiles.has(layerTileKey(tx, ty));
          const removed = originalRemoveTile.call(this, tx, ty);
          if (existed && removed) window.__imageImportCancelTest.releaseCount++;
          return removed;
        };
        URL.createObjectURL = file => {
          window.__imageImportCancelTest.createdUrl = originalCreateUrl(file);
          return window.__imageImportCancelTest.createdUrl;
        };
        URL.revokeObjectURL = url => {
          window.__imageImportCancelTest.revokedUrl = url;
          originalRevokeUrl(url);
        };
        window.__imageImportCancelTest.originalRemoveTile = originalRemoveTile;
        window.__imageImportCancelTest.originalCreateUrl = originalCreateUrl;
        window.__imageImportCancelTest.originalRevokeUrl = originalRevokeUrl;
        window.__imageImportCancelTest.originalUpdateDocumentLoadingUi = updateDocumentLoadingUi;
        updateDocumentLoadingUi = function(token, message, progress) {
          window.__imageImportCancelTest.originalUpdateDocumentLoadingUi(token, message, progress);
          if (!window.__imageImportCancelTest.cancelTriggered && message.startsWith('Импорт изображения: 12 из ')) {
            window.__imageImportCancelTest.cancelTriggered = true;
            document.querySelector('#documentLoadCancel').click();
          }
        };
        const transfer = new DataTransfer();
        transfer.items.add(new File([blob], 'large.png', { type: 'image/png' }));
        const input = document.querySelector('#fileOpen');
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await browser.waitFor(`window.__imageImportCancelTest.cancelTriggered && !documentLoadingUiActive && activeImageOpen === null`, 20000);
      const result = await browser.evaluate(`(() => {
        const test = window.__imageImportCancelTest;
        const pixel = Array.from(activeLayer().canvas.getContext('2d').getImageData(3, 4, 1, 1).data);
        LayerSurface.prototype.removeTile = test.originalRemoveTile;
        URL.createObjectURL = test.originalCreateUrl;
        URL.revokeObjectURL = test.originalRevokeUrl;
        updateDocumentLoadingUi = test.originalUpdateDocumentLoadingUi;
        return {
          dimensions: [state.canvasW, state.canvasH],
          sameLayers: state.layers === test.previousLayers,
          sameHistory: state.history === test.previousHistory,
          pixel,
          releaseCount: test.releaseCount,
          cancelTriggered: test.cancelTriggered,
          urlRevoked: !!test.createdUrl && test.revokedUrl === test.createdUrl,
          overlayClosed: !document.querySelector('#documentLoadOverlay').classList.contains('open'),
          cancelEnabled: !document.querySelector('#documentLoadCancel').disabled,
        };
      })()`);
      assert.deepEqual(result.dimensions, [11, 7]);
      assert.equal(result.sameLayers, true);
      assert.equal(result.sameHistory, true);
      assert.deepEqual(result.pixel, [32, 192, 96, 255]);
      assert.equal(result.releaseCount, 12);
      assert.equal(result.cancelTriggered, true);
      assert.equal(result.urlRevoked, true);
      assert.equal(result.overlayClosed, true);
      assert.equal(result.cancelEnabled, true);
    },
  },
  {
    name: 'project tile encoding failures are reported separately from destination write failures',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(8, 6, '00000000');
        const context = activeLayer().canvas.getContext('2d');
        context.fillStyle = 'blue';
        context.fillRect(1, 1, 2, 2);
        const originalCanvasToBlob = canvasToBlob;
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        const errors = [];
        let output = null;
        canvasToBlob = async () => { throw new Error('simulated tile encoding failure'); };
        showOperationError = message => errors.push(message);
        console.error = () => {};
        try { await saveProject(); }
        finally {
          canvasToBlob = originalCanvasToBlob;
          showOperationError = originalError;
          console.error = originalConsoleError;
          output = __testFileSaveOutputs.at(-1) || null;
        }
        return {
          errors,
          closed: output?.closed || false,
          aborted: output?.aborted || false,
          saving: savingProject,
          overlayVisible: document.getElementById('saveProgressOverlay').classList.contains('open'),
        };
      })()`);
      assert.equal(result.errors.length, 1);
      assert.match(result.errors[0], /закодировать один из тайлов проекта/i);
      assert.equal(result.closed, false);
      assert.equal(result.aborted, true);
      assert.equal(result.saving, false);
      assert.equal(result.overlayVisible, false);
    },
  },
  {
    freshPage: true,
    name: 'SFP6 serializer validates tile geometry and writes prepared metadata before acquiring output bytes',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const makeProject = () => ({
          width: 300,
          height: 270,
          activeLayerIndex: 0,
          tileSize: 256,
          layers: [{
            name: 'Prepared layer',
            visible: true,
            baseColor: [8, 9, 10, 255],
            tiles: [
              { tx: 0, ty: 0, width: 256, height: 256, solidColor: null },
              { tx: 1, ty: 1, width: 44, height: 14, solidColor: [4, 5, 6, 255] },
            ],
          }],
          settings: { title: 'snapshot before writing', mode: 'pixel' },
        });
        const invalidCases = [];
        const invalidProject = (name, mutate) => {
          const candidate = makeProject();
          mutate(candidate);
          try { ProjectSerializer.prepareProject(candidate); invalidCases.push([name, false, '']); }
          catch (error) { invalidCases.push([name, true, error.name]); }
        };
        invalidProject('duplicate', project => project.layers[0].tiles.push({ ...project.layers[0].tiles[0] }));
        invalidProject('outside', project => { project.layers[0].tiles[1].tx = 2; });
        invalidProject('wrong-edge-size', project => { project.layers[0].tiles[1].width = 43; });
        invalidProject('sparse-rgba', project => { project.layers[0].baseColor = [1, , 3, 255]; });
        invalidProject('invalid-channel', project => { project.layers[0].tiles[1].solidColor = [1, 2, 3, 256]; });
        invalidProject('circular-settings', project => { project.settings.self = project.settings; });

        const project = makeProject();
        const prepared = ProjectSerializer.prepareProject(project);
        project.settings.title = 'changed after preparation';
        const chunks = [];
        const writer = ProjectOutputWriter.createFileWriter({
          async write(chunk) { chunks.push(chunk instanceof Uint8Array ? chunk.slice() : chunk); },
          async close() {},
          async abort() { chunks.length = 0; },
        });
        const progress = [];
        const stages = [];
        const summary = await ProjectSerializer.writeProject(writer, prepared, {
          async encodeTile(tile) { return new Blob(['encoded-tile']); },
          onStage(stage) { stages.push(stage); },
          onProgress(update) { progress.push(update); },
        });
        await writer.close();
        const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
        const footerOffset = bytes.length - 16;
        const footerView = new DataView(bytes.buffer, bytes.byteOffset + footerOffset, 16);
        const metadataByteLength = Number(footerView.getBigUint64(0, true));
        const metadataStart = footerOffset - metadataByteLength;
        const metadata = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(metadataStart, footerOffset)));
        const asyncProgress = [];
        const asyncPrepared = await ProjectSerializer.prepareProjectAsync(makeProject(), {
          onProgress(update) { asyncProgress.push(update); },
        });
        return {
          invalidCases,
          preparedFrozen: Object.isFrozen(prepared),
          encodedTileCount: summary.encodedTileCount,
          solidTileCount: summary.solidTileCount,
          payloadByteLength: String(summary.payloadByteLength),
          metadata,
          stages,
          progressIsMonotonic: progress.every((update, index) => index === 0 || update.value >= progress[index - 1].value),
          asyncPrepared: Object.isFrozen(asyncPrepared),
          asyncProgress: asyncProgress.map(update => [update.completed, update.total, update.value]),
        };
      })()`);
      assert.deepEqual(result.invalidCases.map(item => item[0]), [
        'duplicate', 'outside', 'wrong-edge-size', 'sparse-rgba', 'invalid-channel', 'circular-settings',
      ]);
      assert.ok(result.invalidCases.every(item => item[1] === true));
      assert.equal(result.preparedFrozen, true);
      assert.equal(result.encodedTileCount, 1);
      assert.equal(result.solidTileCount, 1);
      assert.equal(result.payloadByteLength, '12');
      assert.deepEqual(result.metadata.settings, { title: 'snapshot before writing', mode: 'pixel' });
      assert.deepEqual(result.metadata.layers[0].tiles.map(tile => tile.bytes), [12, 0]);
      assert.deepEqual(result.stages, ['write', 'encode-tile', 'write', 'metadata', 'finalize']);
      assert.equal(result.progressIsMonotonic, true);
      assert.equal(result.asyncPrepared, true);
      assert.deepEqual(result.asyncProgress, [[0, 2, 0], [2, 2, 1]]);
    },
  },

  {
    freshPage: true,
    name: 'PNG preparation validates inputs, streams uniform pixels once and releases failed or consumed encoders',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const surface = new LayerSurface(3, 2);
        surface.setBaseColor([42, 84, 126, 255], false);
        const snapshot = {
          canvasW: 3,
          canvasH: 2,
          layers: [{ visible: true, canvas: surface }],
          floating: null,
        };
        const stages = [];
        const progress = [];
        const prepared = await PngStreamExport.prepareFlattenedPng(snapshot, {
          onStage: stage => stages.push(stage),
          onProgress: item => progress.push(item.value),
        });
        const chunks = [];
        let closed = false;
        let aborted = false;
        await prepared.writeTo({
          async write(chunk) { chunks.push(chunk.slice()); },
          async close() { closed = true; },
          async abort() { aborted = true; },
        }, {
          onStage: stage => stages.push(stage),
          onProgress: item => progress.push(item.value),
        });
        const pngBlob = new Blob(chunks, { type: 'image/png' });
        const bitmap = await createImageBitmap(pngBlob);
        const decoded = document.createElement('canvas');
        decoded.width = bitmap.width;
        decoded.height = bitmap.height;
        const decodedContext = decoded.getContext('2d', { willReadFrequently: true });
        decodedContext.drawImage(bitmap, 0, 0);
        const pixel = Array.from(decodedContext.getImageData(0, 0, 1, 1).data);
        const dimensions = [bitmap.width, bitmap.height];
        bitmap.close();
        let reusedMessage = '';
        try { await prepared.writeTo({ async write() {} }); } catch (error) { reusedMessage = error.message; }
        prepared.dispose();
        let disposedMessage = '';
        try { await prepared.writeTo({ async write() {} }); } catch (error) { disposedMessage = error.message; }

        let invalidCode = '';
        try {
          await PngStreamExport.prepareFlattenedPng({ canvasW: 0, canvasH: 2, layers: [] });
        } catch (error) {
          invalidCode = error.code || error.name;
        }
        const controller = new AbortController();
        controller.abort(new DOMException('PNG preparation cancelled.', 'AbortError'));
        let abortedPreparation = '';
        try {
          await PngStreamExport.prepareFlattenedPng(snapshot, { signal: controller.signal });
        } catch (error) {
          abortedPreparation = error.name;
        }

        const failingPrepared = await PngStreamExport.prepareFlattenedPng(snapshot);
        let sinkAborted = false;
        let encoderFailureCode = '';
        try {
          await failingPrepared.writeTo({
            async write() { throw new Error('injected PNG destination failure'); },
            async abort() { sinkAborted = true; },
          });
        } catch (error) {
          encoderFailureCode = error.code || '';
        }
        failingPrepared.dispose();

        const invalidSinkPrepared = await PngStreamExport.prepareFlattenedPng(snapshot);
        let invalidSinkCode = '';
        let invalidSinkName = '';
        let invalidSinkMessage = '';
        try {
          await invalidSinkPrepared.writeTo({});
        } catch (error) {
          invalidSinkCode = error.code || '';
          invalidSinkName = error.name;
          invalidSinkMessage = error.message;
        }
        invalidSinkPrepared.dispose();

        const release = new LayerSurface(300, 260);
        release.getTile(0, 0, true);
        release.getTile(1, 0, true);
        const tilesBeforeRelease = release.tiles.size;
        releaseImportedImageSurface(release);

        return {
          size: [pngBlob.size, dimensions[0], dimensions[1]],
          closed, aborted, pixel,
          stages, monotonicProgress: progress.every((value, index) => index === 0 || value >= progress[index - 1]),
          reusedMessage, disposedMessage,
          invalidCode, abortedPreparation,
          sinkAborted, encoderFailureCode, invalidSinkCode, invalidSinkName, invalidSinkMessage,
          tilesBeforeRelease, tilesAfterRelease: release.tiles.size,
        };
      })()`);
      assert.ok(result.size[0] > 40);
      assert.deepEqual(result.size.slice(1), [3, 2]);
      assert.equal(result.closed, true);
      assert.equal(result.aborted, false);
      assert.deepEqual(result.pixel, [42, 84, 126, 255]);
      assert.ok(result.stages.includes('prepare'));
      assert.ok(result.stages.includes('encode'));
      assert.equal(result.monotonicProgress, true);
      assert.match(result.reusedMessage, /уже использован/i);
      assert.match(result.disposedMessage, /уже освобождена/i);
      assert.equal(result.invalidCode, 'SAVE_PNG_PREPARATION_FAILED');
      assert.equal(result.abortedPreparation, 'AbortError');
      assert.equal(result.sinkAborted, true);
      assert.equal(result.encoderFailureCode, 'SAVE_PNG_ENCODER_FAILED');
      assert.equal(result.invalidSinkCode, '');
      assert.equal(result.invalidSinkName, 'TypeError');
      assert.match(result.invalidSinkMessage, /PNG-экспорта требуется поток вывода/i);
      assert.equal(result.tilesBeforeRelease, 2);
      assert.equal(result.tilesAfterRelease, 0);
    },
  },

  {
    freshPage: true,
    name: 'image imports preserve opaque tiles, omit transparent tiles and release cancelled partial imports',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const source = document.createElement('canvas');
        source.width = 300;
        source.height = 260;
        const transparent = await importRasterSourceToLayerSurface(source, 300, 260, beginDocumentLoadToken(), false);
        const opaque = await importRasterSourceToLayerSurface(source, 300, 260, beginDocumentLoadToken(), true);

        const manySource = document.createElement('canvas');
        manySource.width = 1024;
        manySource.height = 1024;
        const progress = [];
        let timerYielded = false;
        const timer = setTimeout(() => { timerYielded = true; }, 0);
        const many = await importRasterSourceToLayerSurface(
          manySource, 1024, 1024, beginDocumentLoadToken(), false,
          (processed, total) => progress.push([processed, total]),
        );
        clearTimeout(timer);

        const originalCreateLayerSurface = createLayerSurface;
        let cancelledSurface = null;
        createLayerSurface = (...args) => {
          cancelledSurface = originalCreateLayerSurface(...args);
          return cancelledSurface;
        };
        const cancelToken = beginDocumentLoadToken();
        let cancelTriggered = false;
        let cancellation = null;
        try {
          await importRasterSourceToLayerSurface(source, 300, 260, cancelToken, true, processed => {
            if (processed === 1) cancelTriggered = cancelDocumentLoadToken(cancelToken);
          });
        } catch (error) {
          cancellation = { name: error.name, code: error.code };
        } finally {
          createLayerSurface = originalCreateLayerSurface;
        }

        const originalCreateObjectUrl = URL.revokeObjectURL;
        const revoked = [];
        URL.revokeObjectURL = url => revoked.push(url);
        const image = { onload() {}, onerror() {}, src: 'blob:dispose-image' };
        const disposable = { image, objectUrl: 'blob:dispose-image' };
        disposeImageOpenOperation(disposable);
        const activeImage = { onload() {}, onerror() {}, src: 'blob:cancel-image' };
        let superseded = null;
        activeImageOpen = {
          image: activeImage,
          objectUrl: 'blob:cancel-image',
          cancelled: false,
          rejectCancellation(error) { superseded = { name: error.name, code: error.code }; },
        };
        cancelActiveImageOpen();
        cancelActiveImageOpen();
        URL.revokeObjectURL = originalCreateObjectUrl;

        const removalErrors = [];
        const originalConsoleError = console.error;
        const fakeSurface = {
          tiles: new Map([['0:0', { tx: 0, ty: 0 }], ['1:0', { tx: 1, ty: 0 }]]),
          removeTile(tx, ty) {
            if (tx === 0) throw new Error('injected tile release failure');
            this.tiles.delete(tx + ':' + ty);
          },
        };
        console.error = message => removalErrors.push(String(message));
        try { releaseImportedImageSurface(fakeSurface); }
        finally { console.error = originalConsoleError; }

        return {
          transparent: { tileCount: transparent.tiles.size, revision: transparent.revision },
          opaque: { tileCount: opaque.tiles.size, keys: [...opaque.tiles.keys()].sort(), revision: opaque.revision },
          many: { tileCount: many.tiles.size, progress: [progress.length, progress[11], progress.at(-1)], timerYielded },
          cancelled: {
            cancelTriggered,
            error: cancellation,
            tilesAfterRollback: cancelledSurface?.tiles?.size ?? -1,
          },
          disposed: {
            image: disposable.image,
            objectUrl: disposable.objectUrl,
            handlers: [image.onload, image.onerror],
            src: image.src,
          },
          cancelledActive: {
            active: activeImageOpen === null,
            cancelled: activeImage.src === '',
            handlers: [activeImage.onload, activeImage.onerror],
            rejected: superseded,
          },
          revoked,
          partialRelease: {
            remaining: fakeSurface.tiles.size,
            errors: removalErrors.length,
          },
        };
      })()`);
      assert.deepEqual(result.transparent, { tileCount: 0, revision: 0 });
      assert.deepEqual(result.opaque, {
        tileCount: 4,
        keys: ['0:0', '0:1', '1:0', '1:1'],
        revision: 1,
      });
      assert.equal(result.many.tileCount, 0);
      assert.equal(result.many.progress[0], 16);
      assert.deepEqual(result.many.progress[1], [12, 16]);
      assert.deepEqual(result.many.progress[2], [16, 16]);
      assert.equal(result.many.timerYielded, true);
      assert.deepEqual(result.cancelled, {
        cancelTriggered: true,
        error: { name: 'AbortError', code: 'DOCUMENT_LOAD_CANCELLED' },
        tilesAfterRollback: 0,
      });
      assert.deepEqual(result.disposed, {
        image: null,
        objectUrl: null,
        handlers: [null, null],
        src: '',
      });
      assert.deepEqual(result.cancelledActive, {
        active: true,
        cancelled: true,
        handlers: [null, null],
        rejected: { name: 'AbortError', code: 'DOCUMENT_LOAD_SUPERSEDED' },
      });
      assert.deepEqual(result.revoked, ['blob:dispose-image', 'blob:cancel-image']);
      assert.deepEqual(result.partialRelease, { remaining: 1, errors: 1 });
    },
  },
  {
    freshPage: true,
    name: 'image canvas expansion preserves pixels, view compensation, cursor coordinates and optional history',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(4, 4, '00000000');
        const context = activeLayer().canvas.getContext('2d');
        context.fillStyle = '#e02030';
        context.fillRect(0, 0, 1, 1);
        state.view = { x: 100, y: 80, scale: 2 };
        lastCursorCanvas = { x: 1, y: 2 };
        const historyBefore = state.historyIndex;
        const firstResult = await transformCanvasForImage(8, 6, false);
        const first = {
          dimensions: [state.canvasW, state.canvasH],
          view: { ...state.view },
          compensation: [state.historyViewCompensationX, state.historyViewCompensationY],
          cursor: { ...lastCursorCanvas },
          pixel: Array.from(activeLayer().canvas.getContext('2d').getImageData(2, 1, 1, 1).data),
          historyIndex: state.historyIndex,
        };
        const secondResult = await transformCanvasForImage(10, 8, true);
        const second = {
          dimensions: [state.canvasW, state.canvasH],
          view: { ...state.view },
          compensation: [state.historyViewCompensationX, state.historyViewCompensationY],
          cursor: { ...lastCursorCanvas },
          pixel: Array.from(activeLayer().canvas.getContext('2d').getImageData(3, 2, 1, 1).data),
          historyIndex: state.historyIndex,
        };
        const noOpHistory = state.historyIndex;
        const noOp = await transformCanvasForImage(10, 8, true);
        state.selection = null;
        const fullSelection = selectionBounds();
        state.selection = { type: 'rect', x: -0.8, y: 2.2, w: 0.2, h: 1.1 };
        const rectangleSelection = selectionBounds();
        state.selection = createEmptySelectionMask(state.canvasW, state.canvasH);
        const emptyMaskSelection = selectionBounds();
        return {
          historyBefore, firstResult, first, secondResult, second,
          noOp, noOpHistory, historyAfterNoOp: state.historyIndex,
          fullSelection, rectangleSelection, emptyMaskSelection,
        };
      })()`);
      assert.deepEqual(result.first.dimensions, [8, 6]);
      assert.deepEqual(result.first.view, { x: 96, y: 78, scale: 2 });
      assert.deepEqual(result.first.compensation, [-2, -1]);
      assert.deepEqual(result.first.cursor, { x: 3, y: 3 });
      assert.deepEqual(result.first.pixel, [224, 32, 48, 255]);
      assert.equal(result.first.historyIndex, result.historyBefore);
      assert.deepEqual(result.second.dimensions, [10, 8]);
      assert.deepEqual(result.second.view, { x: 94, y: 76, scale: 2 });
      assert.deepEqual(result.second.compensation, [-3, -2]);
      assert.deepEqual(result.second.cursor, { x: 4, y: 4 });
      assert.deepEqual(result.second.pixel, [224, 32, 48, 255]);
      assert.ok(result.second.historyIndex > result.first.historyIndex);
      assert.equal(result.noOp, false);
      assert.equal(result.noOpHistory, result.historyAfterNoOp);
      assert.equal(result.secondResult, true);
      assert.equal(result.firstResult, true);
      assert.deepEqual(result.fullSelection, { x: 0, y: 0, w: 10, h: 8, mask: null });
      assert.deepEqual(result.rectangleSelection, { x: -1, y: 2, w: 1, h: 2, mask: null });
      assert.equal(result.emptyMaskSelection, null);
    },
  },

  {
    freshPage: true,
    name: 'PNG preparation composites visible sparse and canvas layers with rotated floating content and disposes writers',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const makeSurface = (width, height, color) => {
          const surface = new LayerSurface(width, height);
          const context = surface.getContext('2d');
          context.fillStyle = color;
          context.fillRect(0, 0, width, height);
          return surface;
        };
        const base = makeSurface(8, 6, '#204060');
        const hidden = makeSurface(8, 6, '#ff00ff');
        const empty = new LayerSurface(8, 6);
        const overlay = document.createElement('canvas');
        overlay.width = 3;
        overlay.height = 2;
        const overlayContext = overlay.getContext('2d');
        overlayContext.fillStyle = '#20c060';
        overlayContext.fillRect(0, 0, 3, 2);
        const floating = makeSurface(4, 4, '#e04020');
        const layers = [
          { name: 'base', visible: true, canvas: base },
          { name: 'hidden', visible: false, canvas: hidden },
          { name: 'overlay', visible: true, canvas: overlay, offsetX: 1, offsetY: 1 },
          { name: 'empty sparse', visible: true, canvas: empty },
        ];
        const writeSnapshot = async angle => {
          const snapshot = {
            canvasW: 8, canvasH: 6, layers,
            floating: { canvas: floating, x: 3, y: 1, w: 4, h: 4, angle, layerIndex: 0 },
          };
          const progress = [];
          const stages = [];
          const prepared = await PngStreamExport.prepareFlattenedPng(snapshot, {
            onProgress: event => progress.push(event.value),
            onStage: stage => stages.push(stage),
          });
          const chunks = [];
          let closed = false;
          let aborted = null;
          const sink = {
            async write(chunk) { chunks.push(chunk.slice()); },
            async close() { closed = true; },
            async abort(error) { aborted = error?.message || String(error || ''); chunks.length = 0; },
          };
          await prepared.writeTo(sink);
          let consumedError = null;
          try { await prepared.writeTo(sink); } catch (error) { consumedError = error.message; }
          const blob = new Blob(chunks, { type: 'image/png' });
          const bitmap = await createImageBitmap(blob);
          const canvas = document.createElement('canvas');
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          const context = canvas.getContext('2d', { willReadFrequently: true });
          context.drawImage(bitmap, 0, 0);
          const pixels = context.getImageData(0, 0, 8, 6).data;
          let floatingPixels = 0;
          for (let index = 0; index < pixels.length; index += 4) {
            if (pixels[index] > pixels[index + 1] * 1.4 && pixels[index] > pixels[index + 2] * 1.4 && pixels[index + 3] > 0) floatingPixels++;
          }
          const sample = (x, y) => Array.from(pixels.slice((y * 8 + x) * 4, (y * 8 + x) * 4 + 4));
          bitmap.close();
          prepared.dispose();
          let disposedError = null;
          try { await prepared.writeTo(sink); } catch (error) { disposedError = error.message; }
          return {
            dimensions: [canvas.width, canvas.height],
            closed, aborted, consumedError, disposedError,
            stages: [...new Set(stages)],
            progressValid: progress.every(value => Number.isFinite(value) && value >= 0 && value <= 100),
            finalProgress: progress.at(-1),
            pixels: { base: sample(0, 0), overlay: sample(1, 1), hidden: sample(7, 0) },
            floatingPixels,
          };
        };
        const rotated = await writeSnapshot(Math.PI / 5);
        const unrotated = await writeSnapshot(0);
        return { rotated, unrotated };
      })()`);
      for (const item of [result.rotated, result.unrotated]) {
        assert.deepEqual(item.dimensions, [8, 6]);
        assert.equal(item.closed, true);
        assert.equal(item.aborted, null);
        assert.match(item.consumedError, /уже использован/);
        assert.match(item.disposedError, /уже освобождена/);
        assert.ok(item.stages.includes('prepare'));
        assert.ok(item.stages.includes('encode'));
        assert.ok(item.stages.includes('finalize'));
        assert.equal(item.progressValid, true);
        assert.equal(item.finalProgress, 100);
        assert.deepEqual(item.pixels.base, [32, 64, 96, 255]);
        assert.deepEqual(item.pixels.overlay, [32, 192, 96, 255]);
        assert.deepEqual(item.pixels.hidden, [32, 64, 96, 255]);
        assert.ok(item.floatingPixels > 0);
      }
    },
  },

  {
    freshPage: true,
    name: 'zero-width PNG headers are rejected before creating an object URL or decoding an image',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(5, 4, 'abcdefFF');
        const originalLayers = state.layers;
        const header = new Uint8Array(24);
        header.set([137, 80, 78, 71, 13, 10, 26, 10]);
        const view = new DataView(header.buffer);
        view.setUint32(8, 13, false); header.set([73, 72, 68, 82], 12);
        view.setUint32(16, 0, false); view.setUint32(20, 100000, false);
        const file = new File([header], 'zero-width.png', { type: 'image/png' });
        const input = document.querySelector('#fileOpen');
        const transfer = new DataTransfer(); transfer.items.add(file); input.files = transfer.files;
        const originalCreateObjectURL = URL.createObjectURL;
        const originalDecode = HTMLImageElement.prototype.decode;
        const originalError = showOperationError;
        const originalConsoleError = console.error;
        let objectUrlCalls = 0, decodeCalls = 0; const errors = [], consoleErrors = [];
        console.error = (...args) => { consoleErrors.push(args.map(value => String(value)).join(' ')); };
        URL.createObjectURL = (...args) => { objectUrlCalls++; return originalCreateObjectURL(...args); };
        HTMLImageElement.prototype.decode = async function() { decodeCalls++; return originalDecode.call(this); };
        showOperationError = message => errors.push(message);
        try {
          input.dispatchEvent(new Event('change', { bubbles: true }));
          const started = performance.now();
          while (documentLoadingUiActive) {
            if (performance.now() - started > 5000) throw new Error('Oversized image rejection did not finish.');
            await new Promise(resolve => setTimeout(resolve, 0));
          }
        } finally { URL.createObjectURL = originalCreateObjectURL; HTMLImageElement.prototype.decode = originalDecode; showOperationError = originalError; console.error = originalConsoleError; }
        return { objectUrlCalls, decodeCalls, errors, consoleErrors, inputFiles: input.files.length, unchanged: state.layers === originalLayers && state.canvasW === 5 && state.canvasH === 4 };
      })()`);
      assert.equal(result.objectUrlCalls, 0); assert.equal(result.decodeCalls, 0);
      assert.equal(result.inputFiles, 0); assert.equal(result.unchanged, true);
      assert.equal(result.errors.length, 1); assert.match(result.errors[0], /Предыдущий документ не изменён/);
      assert.equal(result.consoleErrors.length, 1); assert.match(result.consoleErrors[0], /Размеры изображения/);
    },
  },
  {
    freshPage: true,
    name: 'raster image headers scan incrementally for JPEG and SVG metadata before decode',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const make = (name, type, bytes) => new File([bytes], name, { type });
        const sig = bytes => Uint8Array.from(bytes.slice(0, 4));
        const parse = (file, signature) => readRasterImageDimensions(file, signature);
        const fixtures = {};

        const bmp = new Uint8Array(26);
        bmp[0] = 0x42; bmp[1] = 0x4d;
        new DataView(bmp.buffer).setInt32(18, 20, true);
        new DataView(bmp.buffer).setInt32(22, -10, true);
        fixtures.bmp = await parse(make('bounded.bmp', 'image/bmp', bmp), sig(bmp));

        const gif = new Uint8Array(10);
        gif.set(new TextEncoder().encode('GIF89a'));
        new DataView(gif.buffer).setUint16(6, 11, true);
        new DataView(gif.buffer).setUint16(8, 13, true);
        fixtures.gif = await parse(make('bounded.gif', 'image/gif', gif), sig(gif));

        const makeWebp = chunk => {
          const bytes = new Uint8Array(30);
          bytes.set(new TextEncoder().encode('RIFF'), 0);
          bytes.set(new TextEncoder().encode('WEBP'), 8);
          bytes.set(new TextEncoder().encode(chunk), 12);
          return bytes;
        };
        const vp8x = makeWebp('VP8X');
        vp8x[24] = 122; vp8x[27] = 44;
        fixtures.webpVp8x = await parse(make('vp8x.webp', 'image/webp', vp8x), sig(vp8x));

        const vp8l = makeWebp('VP8L');
        vp8l[20] = 0x2f;
        new DataView(vp8l.buffer).setUint32(21, (14 << 14) | 19, true);
        fixtures.webpVp8l = await parse(make('vp8l.webp', 'image/webp', vp8l), sig(vp8l));

        const vp8 = makeWebp('VP8 ');
        vp8.set([0x9d, 0x01, 0x2a], 23);
        new DataView(vp8.buffer).setUint16(26, 21, true);
        new DataView(vp8.buffer).setUint16(28, 16, true);
        fixtures.webpVp8 = await parse(make('vp8.webp', 'image/webp', vp8), sig(vp8));

        const jpeg = Uint8Array.from([
          0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x01, 0x02,
          0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x02, 0x00, 0x03, 0x03, 0x01, 0x11, 0x00,
        ]);
        fixtures.jpeg = await parse(make('bounded.jpg', 'image/jpeg', jpeg), sig(jpeg));
        const jpegWithFillAndStandalone = Uint8Array.from([
          0xff, 0xd8, 0xff, 0xff, 0xd8, 0xff, 0x01, 0xff, 0xd0,
          0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x06, 0x00, 0x09, 0x03, 0x01, 0x11, 0x00,
        ]);
        fixtures.jpegWithFillAndStandalone = await parse(
          make('fill-and-standalone.jpg', 'image/jpeg', jpegWithFillAndStandalone),
          sig(jpegWithFillAndStandalone),
        );

        const appSegmentHeader = Uint8Array.from([0xff, 0xe1, 0xff, 0xff]);
        const appSegmentPayload = new Uint8Array(65533);
        appSegmentPayload.fill(0x5a);
        const appSegments = [];
        for (let index = 0; index < 65; index++) appSegments.push(appSegmentHeader, appSegmentPayload);
        const frame = Uint8Array.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x06, 0x00, 0x09, 0x03, 0x01, 0x11, 0x00]);
        const longJpeg = new File([Uint8Array.from([0xff, 0xd8]), ...appSegments, frame], 'long-metadata.jpg', { type: 'image/jpeg' });
        fixtures.jpegAfterLongMetadata = await parse(longJpeg, new Uint8Array([0xff, 0xd8, 0xff, 0xe1]));

        const abortController = new AbortController();
        const abortReason = new DOMException('JPEG header probe aborted between chunks', 'AbortError');
        let probeReadCount = 0;
        const abortableJpeg = {
          name: 'abortable.jpg',
          type: 'image/jpeg',
          size: longJpeg.size,
          slice: (...args) => {
            const blob = longJpeg.slice(...args);
            return {
              async arrayBuffer() {
                const buffer = await blob.arrayBuffer();
                if (++probeReadCount === 1) abortController.abort(abortReason);
                return buffer;
              },
            };
          },
        };
        let jpegAbortPropagated = false;
        try {
          await readRasterImageDimensions(abortableJpeg, new Uint8Array([0xff, 0xd8, 0xff, 0xe1]), abortController.signal);
        } catch (error) {
          jpegAbortPropagated = error === abortReason;
        }

        const longJpegSize = longJpeg.size;

        const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="123px" height="45px"></svg>');
        fixtures.svgDimensions = await parse(make('bounded.svg', 'image/svg+xml', svg), sig(svg));
        const viewBoxSvg = new TextEncoder().encode('<svg viewBox="0 0 321 123"></svg>');
        fixtures.svgViewBox = await parse(make('viewbox.svg', 'image/svg+xml', viewBoxSvg), sig(viewBoxSvg));
        const defaultSvg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
        fixtures.svgDefault = await parse(make('default.svg', 'image/svg+xml', defaultSvg), sig(defaultSvg));

        const longComment = '<!-- <svg width="1" height="1"> is not the document root ' + 'x'.repeat(70000) + ' -->';
        const longAttribute = 'y'.repeat(70000);
        const longSvg = new File([
          '<?xml version="1.0"?>' + longComment +
          '<svg data-probe="' + longAttribute + '" width="777px" height="333px"></svg>',
        ], 'late-root.svg', { type: 'image/svg+xml' });
        fixtures.svgAfterLongPrefix = await parse(longSvg, new Uint8Array([0x3c, 0x3f, 0x78, 0x6d]));
        const prefixedSvg = new TextEncoder().encode('<svg:svg xmlns:svg="http://www.w3.org/2000/svg" width="91px" height="37px"></svg:svg>');
        fixtures.svgPrefixedRoot = await parse(make('prefixed.svg', 'image/svg+xml', prefixedSvg), sig(prefixedSvg));

        const xmlDeclaration = '<?xml version="1.0"?>';
        const declarationBoundaryPadding = ' '.repeat(
          (65535 - (xmlDeclaration.length % 65536) + 65536) % 65536,
        );
        const doctype = '<!DOCTYPE svg [<!ENTITY fake "' + 'd'.repeat(70000) + '>inside">]>';
        const cdata = '<![CDATA[<svg width="1" height="1"></svg>]]>';
        const genericTag = '<not-svg data="' + 'p'.repeat(70000) + '> still quoted"></not-svg>';
        const invalidTagName = '<1broken>';
        const beforeAlignedRoot = xmlDeclaration + declarationBoundaryPadding +
          doctype + cdata + genericTag + invalidTagName;
        const rootBoundaryPadding = ' '.repeat(
          (65536 - ((beforeAlignedRoot.length + 4) % 65536)) % 65536,
        );
        const advancedSvg = new File([
          beforeAlignedRoot,
          rootBoundaryPadding,
          '<svg width="44px" height="29px"></svg>',
        ], 'declaration-cdata-tags.svg', { type: 'image/svg+xml' });
        fixtures.svgAfterDeclarationsAndTags = await parse(
          advancedSvg,
          new Uint8Array([0x3c, 0x3f, 0x78, 0x6d]),
        );

        let svgWithoutRootRejected = false;
        try {
          const noRoot = new TextEncoder().encode('<html><body></body></html>');
          await parse(make('no-root.svg', 'image/svg+xml', noRoot), sig(noRoot));
        } catch (error) {
          svgWithoutRootRejected = /SVG/.test(error.message);
        }

        const malformedPng = new Uint8Array(24);
        malformedPng.set([137, 80, 78, 71, 13, 10, 26, 10]);
        new DataView(malformedPng.buffer).setUint32(8, 12, false);
        malformedPng.set([73, 72, 68, 82], 12);
        let malformedPngRejected = false;
        try { await parse(make('bad.png', 'image/png', malformedPng), sig(malformedPng)); }
        catch (error) { malformedPngRejected = /PNG/.test(error.message); }

        const jpegWithoutFrame = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
        let jpegWithoutFrameRejected = false;
        try { await parse(make('no-frame.jpg', 'image/jpeg', jpegWithoutFrame), sig(jpegWithoutFrame)); }
        catch (error) { jpegWithoutFrameRejected = /JPEG/.test(error.message); }

        const malformedJpegs = [
          make('no-markers.jpg', 'image/jpeg', Uint8Array.from([0xff, 0xd8, ...new Uint8Array(70000).fill(0x20)])),
          make('short-marker.jpg', 'image/jpeg', Uint8Array.from([0xff, 0xd8, 0xff, 0xff])),
          make('short-length.jpg', 'image/jpeg', Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x01])),
          make('overrun-segment.jpg', 'image/jpeg', Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff])),
          make('short-sof.jpg', 'image/jpeg', Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x06, 0x08, 0x00, 0x01])),
          make('stuffed-marker.jpg', 'image/jpeg', Uint8Array.from([0xff, 0xd8, 0xff, 0x00])),
          make('truncated.jpg', 'image/jpeg', Uint8Array.from([0xff, 0xd8, 0xff])),
        ];
        let malformedJpegsRejected = 0;
        for (const badJpeg of malformedJpegs) {
          try {
            await parse(badJpeg, new Uint8Array([0xff, 0xd8, 0xff, 0xe0]));
          } catch (error) {
            if (/JPEG/.test(error.message)) malformedJpegsRejected++;
          }
        }

        const unknown = await parse(make('unknown.bin', 'application/octet-stream', new Uint8Array([1, 2, 3, 4])), new Uint8Array([1, 2, 3, 4]));
        const aborted = new AbortController();
        const reason = new DOMException('probe aborted', 'AbortError');
        aborted.abort(reason);
        let abortPropagated = false;
        try { await readRasterImageDimensions(make('aborted.png', 'image/png', malformedPng), sig(malformedPng), aborted.signal); }
        catch (error) { abortPropagated = error === reason; }
        return {
          fixtures, longJpegSize, malformedPngRejected, jpegWithoutFrameRejected,
          malformedJpegsRejected, malformedJpegsExpected: malformedJpegs.length,
          svgWithoutRootRejected, unknown, abortPropagated, jpegAbortPropagated, probeReadCount,
        };
      })()`);

      assert.ok(result.longJpegSize > 4 * 1024 * 1024);
      assert.deepEqual(result.fixtures, {
        bmp: { width: 20, height: 10 },
        gif: { width: 11, height: 13 },
        webpVp8x: { width: 123, height: 45 },
        webpVp8l: { width: 20, height: 15 },
        webpVp8: { width: 21, height: 16 },
        jpeg: { width: 3, height: 2 },
        jpegWithFillAndStandalone: { width: 9, height: 6 },
        jpegAfterLongMetadata: { width: 9, height: 6 },
        svgDimensions: { width: 123, height: 45 },
        svgViewBox: { width: 321, height: 123 },
        svgDefault: { width: 300, height: 150 },
        svgAfterLongPrefix: { width: 777, height: 333 },
        svgPrefixedRoot: { width: 91, height: 37 },
        svgAfterDeclarationsAndTags: { width: 44, height: 29 },
      });
      assert.equal(result.malformedPngRejected, true);
      assert.equal(result.jpegWithoutFrameRejected, true);
      assert.equal(result.malformedJpegsRejected, result.malformedJpegsExpected);
      assert.equal(result.svgWithoutRootRejected, true);
      assert.equal(result.unknown, null);
      assert.equal(result.abortPropagated, true);
      assert.equal(result.jpegAbortPropagated, true);
      assert.equal(result.probeReadCount, 1);
    },
  },
  {
    freshPage: true,
    name: 'project tile ordering is cached between saves and invalidated by tile structure changes',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const surface = createLayerSurface(1024, 1024);
        const coordinates = [[2, 1], [0, 2], [1, 0], [0, 1], [2, 0], [1, 2]];
        for (const [tx, ty] of coordinates) surface.setSolidTile(tx, ty, [40 + tx, 90 + ty, 150, 255], false);
        const signal = new AbortController().signal;
        const first = await collectProjectTileEntries(surface, signal);
        const firstCache = surface._tileEntriesCache;
        const repeatedProgress = [];
        const repeated = await collectProjectTileEntries(surface, signal, update => repeatedProgress.push(update));
        const firstOrder = first.map(tile => tile.ty + ':' + tile.tx);
        const addTile = surface.setSolidTile(3, 3, [200, 30, 50, 255], false);
        const addInvalidated = surface._tileEntriesCache === null;
        const afterAdd = await collectProjectTileEntries(surface, signal);
        const afterAddCached = surface._tileEntriesCache === afterAdd;
        const removed = surface.removeTile(1, 2);
        const removeInvalidated = surface._tileEntriesCache === null;
        const afterRemove = await collectProjectTileEntries(surface, signal);
        const afterRemoveCached = surface._tileEntriesCache === afterRemove;
        const baseColorChanged = surface.setBaseColor([12, 34, 56, 255], false);
        const baseColorInvalidated = surface._tileEntriesCache === null;
        const afterBaseColor = await collectProjectTileEntries(surface, signal);
        return {
          firstOrder, firstCount: first.length, cacheWasStored: firstCache === first,
          cacheWasFrozen: Object.isFrozen(first), repeatedCallReusedArray: repeated === first,
          repeatedCallDidNotReportWork: repeatedProgress.length === 0,
          addSucceeded: !!addTile, addInvalidatedCache: addInvalidated,
          afterAddCount: afterAdd.length, afterAddCached,
          removeSucceeded: removed, removeInvalidatedCache: removeInvalidated,
          afterRemoveOrder: afterRemove.map(tile => tile.ty + ':' + tile.tx),
          afterRemoveCached,
          baseColorChanged, baseColorInvalidated,
          afterBaseColorCount: afterBaseColor.length,
          afterBaseColorCached: surface._tileEntriesCache === afterBaseColor,
        };
      })()`);
      assert.deepEqual(result.firstOrder, ['0:1', '0:2', '1:0', '1:2', '2:0', '2:1']);
      assert.equal(result.firstCount, 6);
      assert.equal(result.cacheWasStored, true);
      assert.equal(result.cacheWasFrozen, true);
      assert.equal(result.repeatedCallReusedArray, true);
      assert.equal(result.repeatedCallDidNotReportWork, true);
      assert.equal(result.addSucceeded, true);
      assert.equal(result.addInvalidatedCache, true);
      assert.equal(result.afterAddCount, 7);
      assert.equal(result.afterAddCached, true);
      assert.equal(result.removeSucceeded, true);
      assert.equal(result.removeInvalidatedCache, true);
      assert.deepEqual(result.afterRemoveOrder, ['0:1', '0:2', '1:0', '1:2', '2:0', '3:3']);
      assert.equal(result.afterRemoveCached, true);
      assert.equal(result.baseColorChanged, true);
      assert.equal(result.baseColorInvalidated, true);
      assert.equal(result.afterBaseColorCount, 0);
      assert.equal(result.afterBaseColorCached, true);
    },
  },
  {
    freshPage: true,
    name: 'project tile ordering uses the validated row index for reverse row and column insertion',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const surface = createLayerSurface(9 * LAYER_TILE_SIZE, 7 * LAYER_TILE_SIZE);
        for (let ty = 6; ty >= 0; ty--) {
          for (let tx = 8; tx >= 0; tx--) {
            surface.setSolidTile(tx, ty, [40 + tx, 90 + ty, 150, 255], false);
          }
        }
        const snapshotResult = await createProjectSnapshotLayerSurface(surface, [], new AbortController().signal);
        const snapshot = snapshotResult.surface;
        const snapshotCacheSeededFromSource = Array.isArray(snapshot._tileEntriesCache) &&
          snapshot._tileEntriesCache === surface._tileEntriesCache;
        const entries = await collectProjectTileEntries(snapshot, new AbortController().signal);
        const rowOrders = [...surface.tilesByRow].map(([ty, row]) => ({
          ty,
          values: row._orderedTiles?.map(tile => tile.tx) || null,
        }));
        const cacheStored = snapshot._tileEntriesCache === entries && surface._tileEntriesCache === entries;
        const cacheFrozen = Object.isFrozen(entries);
        const sourceCacheRetained = surface._tileEntriesCache === entries;
        snapshotResult.dispose();

        const changedSnapshotResult = await createProjectSnapshotLayerSurface(
          surface,
          [{ x: 0, y: LAYER_TILE_SIZE, w: LAYER_TILE_SIZE, h: LAYER_TILE_SIZE }],
          new AbortController().signal,
        );
        const changedSnapshot = changedSnapshotResult.surface;
        const changedSnapshotStartsUncached = changedSnapshot._tileEntriesCache === null;
        const changedEntries = await collectProjectTileEntries(changedSnapshot, new AbortController().signal);
        const sourceTile = surface.getTile(0, 1, false);
        const detachedTile = changedSnapshot.getTile(0, 1, false);
        const sourceCacheRetainedAfterDetach = surface._tileEntriesCache === entries;
        const changedCacheIsSeparate = changedEntries !== entries &&
          changedSnapshot._tileEntriesCache === changedEntries;
        const changedTileIsDetached = !!sourceTile && !!detachedTile && sourceTile !== detachedTile;
        const changedSnapshotOrder = changedEntries.map(tile => tile.ty + ':' + tile.tx);
        changedSnapshotResult.dispose();

        const fallback = createLayerSurface(4 * LAYER_TILE_SIZE, 2 * LAYER_TILE_SIZE);
        fallback.setSolidTile(3, 1, [1, 2, 3, 255], false);
        fallback.setSolidTile(0, 0, [4, 5, 6, 255], false);
        fallback.setSolidTile(2, 0, [7, 8, 9, 255], false);
        fallback.tilesByRow.clear();
        const fallbackEntries = await collectProjectTileEntries(fallback, new AbortController().signal);
        return {
          coordinates: entries.map(tile => [tile.ty, tile.tx]),
          cacheStored,
          cacheFrozen,
          snapshotCacheSeededFromSource,
          sourceCacheRetained,
          rowOrders,
          changedSnapshotStartsUncached,
          sourceCacheRetainedAfterDetach,
          changedCacheIsSeparate,
          changedTileIsDetached,
          changedSnapshotOrder,
          fallbackCoordinates: fallbackEntries.map(tile => [tile.ty, tile.tx]),
          fallbackCacheStored: fallback._tileEntriesCache === fallbackEntries,
        };
      })()`);
      const expected = Array.from({ length: 63 }, (_, index) => [Math.floor(index / 9), index % 9]);
      assert.deepEqual(result.coordinates, expected);
      assert.equal(result.cacheStored, true);
      assert.equal(result.cacheFrozen, true);
      assert.equal(result.snapshotCacheSeededFromSource, true);
      assert.equal(result.sourceCacheRetained, true);
      assert.equal(result.changedSnapshotStartsUncached, true);
      assert.equal(result.sourceCacheRetainedAfterDetach, true);
      assert.equal(result.changedCacheIsSeparate, true);
      assert.equal(result.changedTileIsDetached, true);
      assert.deepEqual(result.changedSnapshotOrder, expected.map(([ty, tx]) => ty + ':' + tx));
      assert.equal(result.rowOrders.length, 7);
      assert.ok(result.rowOrders.every(row =>
        row.values && row.values.length === 9 &&
        row.values.every((tx, index) => tx === index)
      ));
      assert.deepEqual(result.fallbackCoordinates, [[0, 0], [0, 2], [1, 3]]);
      assert.equal(result.fallbackCacheStored, true);
    },
  },
  {
    freshPage: true,
    name: 'project tile ordering remains cancellable while collecting indexed rows',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const tileCount = 1200;
        const surface = createLayerSurface(tileCount * LAYER_TILE_SIZE, LAYER_TILE_SIZE);
        for (let tx = tileCount - 1; tx >= 0; tx--) {
          surface.setSolidTile(tx, 0, [80 + tx % 80, 110, 150, 255], false);
        }
        const controller = new AbortController();
        const progress = [];
        let caught = null;
        try {
          await collectProjectTileEntries(surface, controller.signal, update => {
            progress.push(update);
            if (update.stage === 'collect' && update.completed === 512) {
              controller.abort(Object.assign(new Error('cancelled during indexed tile collection'), {
                name: 'AbortError',
                code: 'SAVE_CANCELLED',
              }));
            }
          });
        } catch (error) {
          caught = { name: error.name, code: error.code, message: error.message };
        }
        return {
          caught,
          collectionUpdates: progress.filter(update => update.stage === 'collect').map(update => update.completed),
          globalCacheEmpty: surface._tileEntriesCache === null,
          rowCacheEmpty: surface.tilesByRow.get(0)?._orderedTiles == null,
        };
      })()`);
      assert.deepEqual(result.caught && [result.caught.name, result.caught.code], ['AbortError', 'SAVE_CANCELLED']);
      assert.deepEqual(result.collectionUpdates, [512]);
      assert.equal(result.globalCacheEmpty, true);
      assert.equal(result.rowCacheEmpty, true);
    },
  }

];
