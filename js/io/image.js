'use strict';

const PngStreamExport = (() => {
  const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const PNG_BYTES_PER_PIXEL = 4;
  const PNG_EMPTY_CHUNK = new Uint8Array(0);
  const PNG_MAX_BUFFERED_ROW_BYTES = 1024 * 1024;
  const PNG_STREAM_BUFFER_BYTES = 1024 * 1024;
  const PNG_MAX_FILTER_SAMPLE_TILES = 7;
  const PNG_PROGRESS_UPDATE_INTERVAL_MS = 80;
  let pngCrcTable = null;

  function throwIfSaveCancelled(signal) {
    if (!signal?.aborted) return;
    throw signal.reason || Object.assign(new Error('Сохранение отменено пользователем.'), { name: 'AbortError', code: 'SAVE_CANCELLED' });
  }

  function reportExportProgress(onProgress, stage, message, value) {
    if (typeof onProgress === 'function') onProgress({ stage, message, value });
  }

  function pngExportError(code, message, cause) {
    const error = new Error(message);
    error.code = code;
    if (cause !== undefined && cause !== null) error.cause = cause;
    return error;
  }

  function pngCrc32(bytes) {
    if (!pngCrcTable) {
      pngCrcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let value = n;
        for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
        pngCrcTable[n] = value >>> 0;
      }
    }
    let crc = 0xffffffff;
    for (const byte of bytes) crc = pngCrcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  function pngChunk(type, data) {
    const typeBytes = new TextEncoder().encode(type);
    const output = new Uint8Array(data.length + 12);
    const view = new DataView(output.buffer);
    view.setUint32(0, data.length, false);
    output.set(typeBytes, 4);
    output.set(data, 8);
    const crcInput = new Uint8Array(typeBytes.length + data.length);
    crcInput.set(typeBytes, 0);
    crcInput.set(data, typeBytes.length);
    view.setUint32(output.length - 4, pngCrc32(crcInput), false);
    return output;
  }

  async function pngChunkAsync(type, data, yieldController) {
    const typeBytes = new TextEncoder().encode(type);
    const output = new Uint8Array(data.length + 12);
    const view = new DataView(output.buffer);
    view.setUint32(0, data.length, false);
    output.set(typeBytes, 4);
    output.set(data, 8);
    if (!pngCrcTable) {
      pngCrcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let value = n;
        for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
        pngCrcTable[n] = value >>> 0;
      }
    }
    let crc = 0xffffffff;
    let processed = 0;
    for (const bytes of [typeBytes, data]) {
      for (let index = 0; index < bytes.length; index++) {
        crc = pngCrcTable[(crc ^ bytes[index]) & 255] ^ (crc >>> 8);
        if (++processed % 8192 === 0) {
          const pause = yieldController?.checkpoint();
          if (pause) await pause;
        }
      }
    }
    view.setUint32(output.length - 4, (crc ^ 0xffffffff) >>> 0, false);
    return output;
  }

  function validatePngDimensions(width, height) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
        width > 0x7fffffff || height > 0x7fffffff) {
      throw new RangeError('Размеры изображения не поддерживаются форматом PNG.');
    }
  }

  function pngHeader(width, height) {
    validatePngDimensions(width, height);
    const data = new Uint8Array(13);
    const view = new DataView(data.buffer);
    view.setUint32(0, width, false);
    view.setUint32(4, height, false);
    data[8] = 8;
    data[9] = 6;
    data[10] = 0;
    data[11] = 0;
    data[12] = 0;
    return pngChunk('IHDR', data);
  }

  async function collectVisibleExportLayers(sourceLayers, yieldController, signal = null, onProgress = null) {
    const layers = [];
    for (let index = 0; index < sourceLayers.length; index++) {
      throwIfSaveCancelled(signal);
      const pause = yieldController.checkpoint();
      if (pause) await pause;
      throwIfSaveCancelled(signal);
      const layer = sourceLayers[index];
      if (!layer.visible) {
        if (sourceLayers.length) reportExportProgress(onProgress, 'prepare', `Подготовка слоёв изображения: ${index + 1} из ${sourceLayers.length}`, 1 + 2 * (index + 1) / sourceLayers.length);
        continue;
      }
      const surface = layer.canvas;
      const isEmptySparseSurface = typeof surface?.getTile === 'function' &&
        (surface.baseColor === null || surface.baseColor === undefined) &&
        surface.tiles?.size === 0;
      if (!isEmptySparseSurface) layers.push(layer);
      if (sourceLayers.length) reportExportProgress(onProgress, 'prepare', `Подготовка слоёв изображения: ${index + 1} из ${sourceLayers.length}`, 1 + 2 * (index + 1) / sourceLayers.length);
    }
    return layers;
  }

  async function prepareFloatingComposite(layers, floating, documentWidth, documentHeight, yieldController, signal = null) {
    if (!floating?.canvas) return null;
    throwIfSaveCancelled(signal);
    const angle = Number.isFinite(floating.angle) ? floating.angle : 0;
    if (angle === 0) return null;
    const cosine = Math.abs(Math.cos(angle));
    const sine = Math.abs(Math.sin(angle));
    const halfWidth = cosine * Math.abs(floating.w) / 2 + sine * Math.abs(floating.h) / 2;
    const halfHeight = sine * Math.abs(floating.w) / 2 + cosine * Math.abs(floating.h) / 2;
    const centerX = floating.x + floating.w / 2;
    const centerY = floating.y + floating.h / 2;
    if (centerX + halfWidth <= 0 || centerY + halfHeight <= 0 ||
        centerX - halfWidth >= documentWidth || centerY - halfHeight >= documentHeight) return null;
    const canvas = newTransientCanvas(documentWidth, documentHeight);
    if (canvas.width !== documentWidth || canvas.height !== documentHeight) {
      canvas.width = 1;
      canvas.height = 1;
      throw new RangeError('Размер холста слишком велик для точного экспорта PNG с плавающим выделением в этом браузере.');
    }
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) {
      canvas.width = 1;
      canvas.height = 1;
      throw new Error('Не удалось создать временный буфер плавающего выделения для PNG.');
    }

    try {
      for (let index = 0; index < layers.length; index++) {
        throwIfSaveCancelled(signal);
        const pause = yieldController.checkpoint();
        if (pause) await pause;
        throwIfSaveCancelled(signal);
        const layer = layers[index];
        const surface = layer.canvas;
        if (typeof surface?.getTile === 'function') {
          if (surface.baseColor) {
            context.fillStyle = layerColorCss(surface.baseColor);
            context.fillRect(0, 0, documentWidth, documentHeight);
          }
          for (const tile of surface.tileEntries()) {
            throwIfSaveCancelled(signal);
            const tilePause = yieldController.checkpoint();
            if (tilePause) await tilePause;
            throwIfSaveCancelled(signal);
            if (surface.baseColor) context.clearRect(tile.x, tile.y, tile.width, tile.height);
            if (tile.solidColor) {
              if (tile.solidColor[3] > 0) {
                context.fillStyle = layerColorCss(tile.solidColor);
                context.fillRect(tile.x, tile.y, tile.width, tile.height);
              }
            } else if (tile._canvas) {
              context.drawImage(tile._canvas, tile.x, tile.y);
            }
          }
        } else {
          const offsetX = Number.isFinite(layer.offsetX) ? layer.offsetX : 0;
          const offsetY = Number.isFinite(layer.offsetY) ? layer.offsetY : 0;
          context.drawImage(surface, offsetX, offsetY);
        }
      }

      throwIfSaveCancelled(signal);
      context.save();
      try {
        context.translate(floating.x + floating.w / 2, floating.y + floating.h / 2);
        context.rotate(angle);
        drawLayerSurface(context, floating.canvas, -floating.w / 2, -floating.h / 2);
      } finally {
        context.restore();
      }
      throwIfSaveCancelled(signal);
      return { canvas, context, x: 0, y: 0, width: documentWidth, height: documentHeight };
    } catch (error) {
      canvas.width = 1;
      canvas.height = 1;
      throw error;
    }
  }

  async function compositeDocumentTileRow(context, tileX, y, width, layers, floating, yieldController, signal = null, targetBuffer = null, returnDetails = false, floatingComposite = null) {
    throwIfSaveCancelled(signal);
    const outputBuffer = makeExportRowBuffer(targetBuffer, width);
    if (floatingComposite) {
      const sourcePixels = floatingComposite.context.getImageData(tileX, y, width, 1).data;
      const pixels = targetBuffer
        ? (targetBuffer.set(sourcePixels, 0), targetBuffer.subarray(0, width * PNG_BYTES_PER_PIXEL))
        : sourcePixels;
      return returnDetails
        ? { pixels, isSolid: false, solidColor: null }
        : pixels;
    }
    const tileY = Math.floor(y / LAYER_TILE_SIZE);
    const tileXIndex = Math.floor(tileX / LAYER_TILE_SIZE);
    let solidColor = null;
    let canvasReady = false;

    const initializeCanvas = () => {
      if (canvasReady) return;
      context.clearRect(0, 0, width, 1);
      canvasReady = true;
      if (solidColor) {
        context.fillStyle = layerColorCss(solidColor);
        context.fillRect(0, 0, width, 1);
        solidColor = null;
      }
    };

    const compositeSolidLayer = color => {
      if (!color || color[3] === 0) return;
      if (canvasReady) {
        context.fillStyle = layerColorCss(color);
        context.fillRect(0, 0, width, 1);
      } else {
        solidColor = compositeSolidColors(color, solidColor);
      }
    };

    for (const layer of layers) {
      throwIfSaveCancelled(signal);
      const pause = yieldController.checkpoint();
      if (pause) await pause;
      throwIfSaveCancelled(signal);
      const surface = layer.canvas;
      if (typeof surface?.getTile !== 'function') {
        const offsetX = Number.isFinite(layer.offsetX) ? layer.offsetX : 0;
        const offsetY = Number.isFinite(layer.offsetY) ? layer.offsetY : 0;
        const sourceY = y - offsetY;
        const worldLeft = Math.max(tileX, offsetX);
        const worldRight = Math.min(tileX + width, offsetX + surface.width);
        const drawWidth = worldRight - worldLeft;
        if (sourceY >= 0 && sourceY < surface.height && drawWidth > 0) {
          initializeCanvas();
          context.drawImage(
            surface,
            worldLeft - offsetX,
            sourceY,
            drawWidth,
            1,
            worldLeft - tileX,
            0,
            drawWidth,
            1,
          );
        }
        continue;
      }
      const tile = surface.getTile(tileXIndex, tileY, false);
      if (!tile) {
        compositeSolidLayer(surface.baseColor);
      } else if (tile.solidColor) {
        compositeSolidLayer(tile.solidColor);
      } else if (tile._canvas) {
        initializeCanvas();
        context.drawImage(
          tile.canvas, 0, y - tile.y, width, 1,
          0, 0, width, 1,
        );
      }
    }

    if (floating?.canvas && floatingIntersectsExportRow(floating, tileX, y, width)) {
      throwIfSaveCancelled(signal);
      const pause = yieldController.checkpoint();
      if (pause) await pause;
      throwIfSaveCancelled(signal);
      initializeCanvas();
      context.save();
      try {
        context.translate(-tileX, -y);
        context.translate(floating.x + floating.w / 2, floating.y + floating.h / 2);
        context.rotate(floating.angle || 0);
        drawLayerSurface(context, floating.canvas, -floating.w / 2, -floating.h / 2);
      } finally {
        context.restore();
      }
    }

    let pixels;
    let isSolid = !canvasReady;
    if (!canvasReady) {
      pixels = fillSolidExportRow(outputBuffer, width, solidColor);
    } else {
      const rowPixels = context.getImageData(0, 0, width, 1).data;
      if (targetBuffer) {
        targetBuffer.set(rowPixels, 0);
        pixels = targetBuffer.subarray(0, width * PNG_BYTES_PER_PIXEL);
      } else {
        pixels = rowPixels;
      }
    }



    return returnDetails
      ? { pixels, isSolid, solidColor: isSolid ? solidColor : null }
      : pixels;
  }

  function floatingIntersectsExportRow(floating, tileX, y, width) {
    if (!floating?.canvas) return false;
    const angle = Number.isFinite(floating.angle) ? floating.angle : 0;
    const cosine = Math.abs(Math.cos(angle));
    const sine = Math.abs(Math.sin(angle));
    const halfWidth = cosine * Math.abs(floating.w) / 2 + sine * Math.abs(floating.h) / 2;
    const halfHeight = sine * Math.abs(floating.w) / 2 + cosine * Math.abs(floating.h) / 2;
    const centerX = floating.x + floating.w / 2;
    const centerY = floating.y + floating.h / 2;
    return centerX + halfWidth + 1 > tileX && centerX - halfWidth - 1 < tileX + width &&
      centerY + halfHeight + 1 > y && centerY - halfHeight - 1 < y + 1;
  }

  function paethPredictor(left, up, upLeft) {
    const estimate = left + up - upLeft;
    const leftDistance = Math.abs(estimate - left);
    const upDistance = Math.abs(estimate - up);
    const upLeftDistance = Math.abs(estimate - upLeft);
    if (leftDistance <= upDistance && leftDistance <= upLeftDistance) return left;
    return upDistance <= upLeftDistance ? up : upLeft;
  }

  function pngFilterScore(scanline, previousRow, sample, filterType) {
    let score = 0;
    for (let index = 0; index < sample.byteLength; index++) {
      const channel = index & 3;
      const absoluteOffset = sample.rowOffset + index;
      const current = scanline[1 + absoluteOffset];
      const left = index >= PNG_BYTES_PER_PIXEL
        ? scanline[1 + absoluteOffset - PNG_BYTES_PER_PIXEL]
        : sample.rowOffset > 0
          ? scanline[1 + sample.rowOffset - PNG_BYTES_PER_PIXEL + channel]
          : 0;
      const up = previousRow[absoluteOffset];
      const upLeft = absoluteOffset >= PNG_BYTES_PER_PIXEL
        ? previousRow[absoluteOffset - PNG_BYTES_PER_PIXEL]
        : 0;
      let predictor = 0;
      if (filterType === 1) predictor = left;
      else if (filterType === 2) predictor = up;
      else if (filterType === 3) predictor = Math.floor((left + up) / 2);
      else if (filterType === 4) predictor = paethPredictor(left, up, upLeft);
      const residual = (current - predictor) & 255;
      score += residual < 128 ? residual : 256 - residual;
    }
    return score;
  }

  function choosePngFilter(scanline, previousRow, samples) {
    // Sample the first, middle and final tile regions so a wide row is not
    // classified solely by its left edge. Each sample is bounded to one tile.
    let bestFilter = 0;
    let bestScore = Infinity;
    for (let filterType = 0; filterType <= 4; filterType++) {
      let score = 0;
      for (const sample of samples) score += pngFilterScore(scanline, previousRow, sample, filterType);
      if (score < bestScore) {
        bestScore = score;
        bestFilter = filterType;
      }
    }
    return bestFilter;
  }


  function pngFilterSampleTileIndices(width) {
    const tileCount = Math.ceil(width / LAYER_TILE_SIZE);
    const sampleCount = Math.min(tileCount, PNG_MAX_FILTER_SAMPLE_TILES);
    if (sampleCount <= 1) return [0];
    return [...new Set(Array.from({ length: sampleCount }, (_, index) =>
      Math.round(index * (tileCount - 1) / (sampleCount - 1))))];
  }

  function filterPngRowInPlace(scanline, previousRow, filterType) {
    if (filterType === 0) {
      previousRow.set(scanline.subarray(1));
      return;
    }
    for (let index = scanline.length - 2; index >= 0; index--) {
      const current = scanline[index + 1];
      const left = index >= PNG_BYTES_PER_PIXEL ? scanline[index + 1 - PNG_BYTES_PER_PIXEL] : 0;
      const up = previousRow[index];
      const upLeft = index >= PNG_BYTES_PER_PIXEL ? previousRow[index - PNG_BYTES_PER_PIXEL] : 0;
      let predictor = 0;
      if (filterType === 1) predictor = left;
      else if (filterType === 2) predictor = up;
      else if (filterType === 3) predictor = Math.floor((left + up) / 2);
      else if (filterType === 4) predictor = paethPredictor(left, up, upLeft);
      scanline[index + 1] = (current - predictor) & 255;
      previousRow[index] = current;
    }
  }

  function pngResidualScore(value) {
    return value < 128 ? value : 256 - value;
  }

  function scoreSegmentedPngFilter(sample, previousPixels, filterType) {
    const current = sample.pixels;
    const start = sample.tileIndex > 0 && (filterType === 1 || filterType === 3 || filterType === 4)
      ? PNG_BYTES_PER_PIXEL
      : 0;
    let score = 0;
    for (let index = start; index < current.length; index++) {
      const left = index >= PNG_BYTES_PER_PIXEL ? current[index - PNG_BYTES_PER_PIXEL] : 0;
      const up = previousPixels ? previousPixels[index] : 0;
      const upLeft = previousPixels && index >= PNG_BYTES_PER_PIXEL ? previousPixels[index - PNG_BYTES_PER_PIXEL] : 0;
      let predictor = 0;
      if (filterType === 1) predictor = left;
      else if (filterType === 2) predictor = up;
      else if (filterType === 3) predictor = Math.floor((left + up) / 2);
      else if (filterType === 4) predictor = paethPredictor(left, up, upLeft);
      score += pngResidualScore((current[index] - predictor) & 255);
    }
    return score;
  }

  function chooseSegmentedPngFilter(sampleRows, previousSampleBuffers) {
    let bestFilter = 0;
    let bestScore = Infinity;
    for (let filterType = 0; filterType <= 4; filterType++) {
      let score = 0;
      for (const sample of sampleRows) {
        score += scoreSegmentedPngFilter(sample, previousSampleBuffers.get(sample.tileIndex), filterType);
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = filterType;
      }
    }
    return bestFilter;
  }

  function filterPngSegmentInPlace(currentRow, filterType, leftPixel, upLeftPixel, previousRow = null) {
    const current = new Uint8Array(currentRow.buffer, currentRow.byteOffset, currentRow.byteLength);
    if (!current.length) return;
    for (let offset = 0; offset < current.length; offset += PNG_BYTES_PER_PIXEL) {
      const red = current[offset];
      const green = current[offset + 1];
      const blue = current[offset + 2];
      const alpha = current[offset + 3];
      const upRed = previousRow ? previousRow[offset] : 0;
      const upGreen = previousRow ? previousRow[offset + 1] : 0;
      const upBlue = previousRow ? previousRow[offset + 2] : 0;
      const upAlpha = previousRow ? previousRow[offset + 3] : 0;
      const upLeftRed = previousRow ? offset >= PNG_BYTES_PER_PIXEL ? previousRow[offset - PNG_BYTES_PER_PIXEL] : upLeftPixel[0] : 0;
      const upLeftGreen = previousRow ? offset >= PNG_BYTES_PER_PIXEL ? previousRow[offset - PNG_BYTES_PER_PIXEL + 1] : upLeftPixel[1] : 0;
      const upLeftBlue = previousRow ? offset >= PNG_BYTES_PER_PIXEL ? previousRow[offset - PNG_BYTES_PER_PIXEL + 2] : upLeftPixel[2] : 0;
      const upLeftAlpha = previousRow ? offset >= PNG_BYTES_PER_PIXEL ? previousRow[offset - PNG_BYTES_PER_PIXEL + 3] : upLeftPixel[3] : 0;
      const redPredictor = filterType === 1 ? leftPixel[0] : filterType === 2 ? upRed :
        filterType === 3 ? Math.floor((leftPixel[0] + upRed) / 2) :
          filterType === 4 ? paethPredictor(leftPixel[0], upRed, upLeftRed) : 0;
      const greenPredictor = filterType === 1 ? leftPixel[1] : filterType === 2 ? upGreen :
        filterType === 3 ? Math.floor((leftPixel[1] + upGreen) / 2) :
          filterType === 4 ? paethPredictor(leftPixel[1], upGreen, upLeftGreen) : 0;
      const bluePredictor = filterType === 1 ? leftPixel[2] : filterType === 2 ? upBlue :
        filterType === 3 ? Math.floor((leftPixel[2] + upBlue) / 2) :
          filterType === 4 ? paethPredictor(leftPixel[2], upBlue, upLeftBlue) : 0;
      const alphaPredictor = filterType === 1 ? leftPixel[3] : filterType === 2 ? upAlpha :
        filterType === 3 ? Math.floor((leftPixel[3] + upAlpha) / 2) :
          filterType === 4 ? paethPredictor(leftPixel[3], upAlpha, upLeftAlpha) : 0;
      current[offset] = (red - redPredictor) & 255;
      current[offset + 1] = (green - greenPredictor) & 255;
      current[offset + 2] = (blue - bluePredictor) & 255;
      current[offset + 3] = (alpha - alphaPredictor) & 255;
      leftPixel[0] = red;
      leftPixel[1] = green;
      leftPixel[2] = blue;
      leftPixel[3] = alpha;
    }
    if (previousRow?.length >= PNG_BYTES_PER_PIXEL) {
      upLeftPixel.set(previousRow.subarray(previousRow.length - PNG_BYTES_PER_PIXEL));
    } else {
      upLeftPixel.fill(0);
    }
  }

  function fillSolidExportRow(target, width, color) {
    const byteLength = width * PNG_BYTES_PER_PIXEL;
    if (!color || color[3] === 0) {
      target.fill(0, 0, byteLength);
      return target.subarray(0, byteLength);
    }
    target[0] = color[0];
    target[1] = color[1];
    target[2] = color[2];
    target[3] = color[3];
    let initialized = PNG_BYTES_PER_PIXEL;
    while (initialized < byteLength) {
      const copyLength = Math.min(initialized, byteLength - initialized);
      target.copyWithin(initialized, 0, copyLength);
      initialized += copyLength;
    }
    return target.subarray(0, byteLength);
  }

  function makeExportRowBuffer(targetBuffer, width) {
    if (targetBuffer && targetBuffer.byteLength >= width * PNG_BYTES_PER_PIXEL) return targetBuffer;
    return new Uint8Array(width * PNG_BYTES_PER_PIXEL);
  }

  async function writeSegmentedPngRows(encoder, scratchContext, layers, floating, floatingComposite, width, height, yieldController, signal = null, onProgress = null, onStage = null) {
    const tileCount = Math.ceil(width / LAYER_TILE_SIZE);
    const sampleTileIndices = pngFilterSampleTileIndices(width);
    const sampleBuffers = new Map(sampleTileIndices.map(tileIndex => {
      const tileWidth = Math.min(LAYER_TILE_SIZE, width - tileIndex * LAYER_TILE_SIZE);
      return [tileIndex, new Uint8Array(tileWidth * PNG_BYTES_PER_PIXEL)];
    }));
    const previousSampleBuffers = new Map(sampleTileIndices.map(tileIndex => {
      const tileWidth = Math.min(LAYER_TILE_SIZE, width - tileIndex * LAYER_TILE_SIZE);
      return [tileIndex, new Uint8Array(tileWidth * PNG_BYTES_PER_PIXEL)];
    }));
    const segmentBuffer = new Uint8Array(LAYER_TILE_SIZE * PNG_BYTES_PER_PIXEL);
    const previousSegmentBuffer = new Uint8Array(LAYER_TILE_SIZE * PNG_BYTES_PER_PIXEL);
    const sampleRows = [];
    const outputBuffer = new Uint8Array(PNG_STREAM_BUFFER_BYTES);
    const filterBytes = Array.from({ length: 5 }, (_, filterType) => new Uint8Array([filterType]));
    const leftPixel = new Uint8Array(PNG_BYTES_PER_PIXEL);
    const upLeftPixel = new Uint8Array(PNG_BYTES_PER_PIXEL);
    let outputOffset = 0;
    let lastProgressAt = -Infinity;

    const flushOutput = async () => {
      if (!outputOffset) return;
      onStage?.('encode');
      await encoder.write(outputBuffer.subarray(0, outputOffset));
      outputOffset = 0;
      onStage?.('composite');
    };

    const appendOutput = async bytes => {
      let sourceOffset = 0;
      while (sourceOffset < bytes.length) {
        if (outputOffset === outputBuffer.length) await flushOutput();
        const copyLength = Math.min(outputBuffer.length - outputOffset, bytes.length - sourceOffset);
        outputBuffer.set(bytes.subarray(sourceOffset, sourceOffset + copyLength), outputOffset);
        outputOffset += copyLength;
        sourceOffset += copyLength;
      }
    };

    for (let y = 0; y < height; y++) {
      throwIfSaveCancelled(signal);
      const pause = yieldController.checkpoint();
      if (pause) await pause;
      throwIfSaveCancelled(signal);

      sampleRows.length = 0;
      for (const tileIndex of sampleTileIndices) {
        const tileX = tileIndex * LAYER_TILE_SIZE;
        const tileWidth = Math.min(LAYER_TILE_SIZE, width - tileX);
        const sample = await compositeDocumentTileRow(
          scratchContext, tileX, y, tileWidth, layers, floating, yieldController, signal,
          sampleBuffers.get(tileIndex), true, floatingComposite,
        );
        sampleRows.push({ tileIndex, ...sample });
      }

      onStage?.('encode');
      const filterType = chooseSegmentedPngFilter(sampleRows, previousSampleBuffers);
      await appendOutput(filterBytes[filterType]);
      leftPixel.fill(0);
      upLeftPixel.fill(0);
      let sampleIndex = 0;

      for (let tileIndex = 0; tileIndex < tileCount; tileIndex++) {
        throwIfSaveCancelled(signal);
        const tileX = tileIndex * LAYER_TILE_SIZE;
        const tileWidth = Math.min(LAYER_TILE_SIZE, width - tileX);
        const sampled = sampleIndex < sampleRows.length && sampleRows[sampleIndex].tileIndex === tileIndex
          ? sampleRows[sampleIndex++]
          : null;
        let currentPixels;
        if (sampled) {
          currentPixels = sampled.pixels;
          segmentBuffer.set(currentPixels.subarray(0, tileWidth * PNG_BYTES_PER_PIXEL), 0);
          currentPixels = segmentBuffer.subarray(0, tileWidth * PNG_BYTES_PER_PIXEL);
        } else {
          onStage?.('composite');
          const segment = await compositeDocumentTileRow(
            scratchContext, tileX, y, tileWidth, layers, floating, yieldController, signal,
            segmentBuffer, true, floatingComposite,
          );
          currentPixels = segment.pixels;
        }

        let previousPixels = null;
        if (filterType >= 2 && y > 0) {
          previousPixels = previousSampleBuffers.get(tileIndex) || null;
          if (!previousPixels) {
            onStage?.('composite');
            const previousSegment = await compositeDocumentTileRow(
              scratchContext, tileX, y - 1, tileWidth, layers, floating, yieldController, signal,
              previousSegmentBuffer, true, floatingComposite,
            );
            previousPixels = previousSegment.pixels;
          }
        }

        onStage?.('encode');
        filterPngSegmentInPlace(currentPixels, filterType, leftPixel, upLeftPixel, previousPixels);
        await appendOutput(currentPixels);
        if (sampled) previousSampleBuffers.get(tileIndex).set(sampleBuffers.get(tileIndex));

        const segmentPause = yieldController.checkpoint();
        if (segmentPause) await segmentPause;
        throwIfSaveCancelled(signal);

        const now = performance.now();
        if (tileIndex === tileCount - 1 || now - lastProgressAt >= PNG_PROGRESS_UPDATE_INTERVAL_MS) {
          onProgress?.(y, tileIndex + 1, tileCount);
          lastProgressAt = now;
        }
      }
    }

    await flushOutput();
  }

  async function writeUniformPngRows(encoder, width, height, color, yieldController, signal = null, onProgress = null, onStage = null) {
    const pattern = new Uint8Array(PNG_STREAM_BUFFER_BYTES);
    const hasColor = Boolean(color && color[3] > 0);
    if (hasColor) fillSolidExportRow(pattern, pattern.length / PNG_BYTES_PER_PIXEL, color);
    const firstChunkLength = 1 + Math.floor((pattern.length - 1) / PNG_BYTES_PER_PIXEL) * PNG_BYTES_PER_PIXEL;
    const firstChunk = new Uint8Array(firstChunkLength);
    firstChunk[0] = 0;
    const firstPixelBytes = firstChunkLength - 1;
    if (hasColor) fillSolidExportRow(firstChunk.subarray(1), firstPixelBytes / PNG_BYTES_PER_PIXEL, color);
    const rowByteLength = width * PNG_BYTES_PER_PIXEL + 1;
    const rowPixelBytes = rowByteLength - 1;
    let lastProgressAt = -Infinity;
    for (let y = 0; y < height; y++) {
      throwIfSaveCancelled(signal);
      onStage?.('encode');
      const firstLength = Math.min(firstChunk.length, rowByteLength);
      await encoder.write(firstChunk.subarray(0, firstLength));
      let remaining = rowPixelBytes - Math.max(0, firstLength - 1);
      let written = Math.max(0, firstLength - 1);
      if (remaining > 0) {
        const fraction = rowPixelBytes > 0 ? written / rowPixelBytes : 1;
        onProgress?.(y, fraction, Math.max(1, Math.ceil(rowPixelBytes / PNG_STREAM_BUFFER_BYTES)));
        lastProgressAt = performance.now();
      }
      while (remaining > 0) {
        throwIfSaveCancelled(signal);
        const length = Math.min(pattern.length, remaining);
        await encoder.write(pattern.subarray(0, length));
        remaining -= length;
        written += length;
        const pause = yieldController.checkpoint();
        if (pause) await pause;
        const now = performance.now();
        if (written >= rowPixelBytes || now - lastProgressAt >= PNG_PROGRESS_UPDATE_INTERVAL_MS) {
          const fraction = rowPixelBytes > 0 ? written / rowPixelBytes : 1;
          onProgress?.(y, fraction, Math.max(1, Math.ceil(rowPixelBytes / PNG_STREAM_BUFFER_BYTES)));
          lastProgressAt = now;
        }
      }
      if (rowPixelBytes <= firstPixelBytes) onProgress?.(y, 1, 1);
      const rowPause = yieldController.checkpoint();
      if (rowPause) await rowPause;
      throwIfSaveCancelled(signal);
    }
  }

  async function createPngDeflateWriter(output, yieldController) {
    const compressor = new CompressionStream('deflate');
    const writer = compressor.writable.getWriter();
    const reader = compressor.readable.getReader();
    const consume = (async () => {
      while (true) {
        const result = await reader.read();
        if (result.done) break;
        await output.write(await pngChunkAsync('IDAT', result.value, yieldController));
      }
    })();
    // Observe consumer failures immediately. In particular, a disk error while
    // forwarding an IDAT chunk must reject the active input write instead of
    // leaving CompressionStream back-pressured with an unhandled rejection.
    const consumeResult = consume.then(
      () => ({ ok: true }),
      error => ({ ok: false, error }),
    );
    return {
      async write(data) {
        const result = await Promise.race([
          writer.write(data).then(() => ({ kind: 'written' }), error => ({ kind: 'write-error', error })),
          consumeResult.then(result => ({ kind: 'consumer', result })),
        ]);
        if (result.kind === 'write-error') throw result.error;
        if (result.kind === 'consumer') {
          if (!result.result.ok) throw result.result.error;
          throw new Error('PNG compression stream closed before all image data was written.');
        }
      },
      async close() {
        const result = await Promise.race([
          writer.close().then(() => ({ kind: 'closed' }), error => ({ kind: 'writer-error', error })),
          consumeResult.then(result => ({ kind: 'consumer', result })),
        ]);
        if (result.kind === 'writer-error') throw result.error;
        if (result.kind === 'consumer') {
          if (!result.result.ok) throw result.result.error;
          throw new Error('PNG compression stream ended before the input stream was closed.');
        }
        const consumer = await consumeResult;
        if (!consumer.ok) throw consumer.error;
      },
      async abort(error) {
        // Stop the compressor on both ends. The encoder aborts the output
        // sink first, so any pending IDAT write is rejected and consume() can
        // leave output.write() instead of keeping this abort waiting forever.
        const abortTasks = [];
        try { abortTasks.push(Promise.resolve(writer.abort(error))); } catch (_) {}
        try { abortTasks.push(Promise.resolve(reader.cancel(error))); } catch (_) {}
        await Promise.allSettled(abortTasks);
        // consumeResult always settles (it converts rejection into a value).
        // Await it only after the reader/writer cancellation was initiated.
        await consumeResult;
      },
    };
  }

  async function createPngEncoder(output, width, height, yieldController = null) {
    if (!output || typeof output.write !== 'function') throw new TypeError('Для PNG-кодировщика требуется поток вывода.');
    const header = pngHeader(width, height);
    await output.write(PNG_SIGNATURE);
    await output.write(header);
    await output.write(pngChunk('sRGB', new Uint8Array([0])));
    const deflater = await createPngDeflateWriter(output, yieldController);
    let closed = false;
    return {
      write(data) {
        if (closed) throw new Error('PNG encoder is already closed.');
        return deflater.write(data);
      },
      async close(onBeforeOutputClose = null) {
        if (closed) return;
        await deflater.close();
        await output.write(pngChunk('IEND', PNG_EMPTY_CHUNK));
        onBeforeOutputClose?.();
        await output.close?.();
        closed = true;
      },
      async abort(error) {
        if (closed) return;
        closed = true;
        // Abort the destination before waiting for CompressionStream cleanup.
        // The readable-side consumer can be awaiting output.write(IDAT), while
        // deflater.abort() waits for that consumer. Cancelling the destination
        // first breaks this cycle and lets both stream sides settle.
        const outputAbort = Promise.resolve().then(() => output.abort?.(error));
        const deflaterAbort = Promise.resolve().then(() => deflater.abort?.(error));
        await Promise.allSettled([outputAbort, deflaterAbort]);
      },
    };
  }

  async function getUniformExportColor(layers, floating, yieldController, signal, onProgress = null) {
    if (floating?.canvas) return { uniform: false, color: null };
    let color = null;
    for (let index = 0; index < layers.length; index++) {
      throwIfSaveCancelled(signal);
      const pause = yieldController.checkpoint();
      if (pause) await pause;
      throwIfSaveCancelled(signal);
      const surface = layers[index].canvas;
      if (typeof surface?.getTile !== 'function' || !surface.tiles || surface.tiles.size !== 0) {
        return { uniform: false, color: null };
      }
      if (surface.baseColor?.[3] > 0) color = compositeSolidColors(surface.baseColor, color);
      if (layers.length) {
        reportExportProgress(onProgress, 'prepare', `Подготовка сплошных слоёв: ${index + 1} из ${layers.length}`, 3 + index / layers.length);
      }
    }
    return { uniform: true, color };
  }

  async function prepareFlattenedPng(documentSnapshot = null, options = {}) {
    const width = documentSnapshot?.canvasW ?? state.canvasW;
    const height = documentSnapshot?.canvasH ?? state.canvasH;
    const sourceLayers = documentSnapshot?.layers ?? state.layers;
    const floating = documentSnapshot && Object.prototype.hasOwnProperty.call(documentSnapshot, 'floating')
      ? documentSnapshot.floating
      : state.floating;
    const yieldController = createCooperativeYieldController();
    const signal = options?.signal || null;
    const onProgress = typeof options?.onProgress === 'function' ? options.onProgress : null;
    const onStage = typeof options?.onStage === 'function' ? options.onStage : null;
    let scratch = null;
    let scratchContext = null;
    let floatingComposite = null;
    let disposed = false;
    let consumed = false;

    try {
      throwIfSaveCancelled(signal);
      onStage?.('prepare');
      reportExportProgress(onProgress, 'prepare', 'Подготовка изображения PNG…', 0);
      // Validate format and allocate all width-dependent working buffers before
      // opening the destination file. The actual pixel compositing and PNG
      // encoding remain streamed once the native sink is ready.
      validatePngDimensions(width, height);
      const rowByteLength = width * PNG_BYTES_PER_PIXEL;
      if (!Number.isSafeInteger(rowByteLength) || rowByteLength < PNG_BYTES_PER_PIXEL) {
        throw new RangeError('Ширина изображения превышает возможности PNG-экспорта.');
      }

      const layers = await collectVisibleExportLayers(sourceLayers, yieldController, signal, onProgress);
      throwIfSaveCancelled(signal);
      floatingComposite = await prepareFloatingComposite(
        layers, floating, width, height, yieldController, signal,
      );
      throwIfSaveCancelled(signal);
      const rowFloating = floatingComposite ? null : floating;
      const uniformExport = floatingComposite
        ? { uniform: false, color: null }
        : await getUniformExportColor(layers, rowFloating, yieldController, signal, onProgress);
      if (!uniformExport.uniform) {
        scratch = newTransientCanvas(Math.min(LAYER_TILE_SIZE, width), 1);
        scratchContext = scratch.getContext('2d', { willReadFrequently: true });
        if (!scratchContext) throw new Error('Не удалось создать временный буфер экспорта PNG.');
      }
      reportExportProgress(onProgress, 'prepare', 'Подготовка буферов PNG…', 4);

      const segmentedRows = rowByteLength > PNG_MAX_BUFFERED_ROW_BYTES;
      const scanlineByteLength = rowByteLength + 1;
      let previousRow = null;
      let outputBand = null;
      let bandRowsCapacity = 0;
      const filterSamples = segmentedRows ? null : pngFilterSampleTileIndices(width).map(tileIndex => ({
        rowOffset: tileIndex * LAYER_TILE_SIZE * PNG_BYTES_PER_PIXEL,
        byteLength: Math.min(LAYER_TILE_SIZE, width - tileIndex * LAYER_TILE_SIZE) * PNG_BYTES_PER_PIXEL,
      }));

      if (!segmentedRows) {
        // Keep the traditional five-filter path for ordinary widths, but cap
        // the full-row working set. Wider images use a segment-streaming path.
        previousRow = new Uint8Array(rowByteLength);
        bandRowsCapacity = Math.max(1, Math.min(8, Math.floor(PNG_MAX_BUFFERED_ROW_BYTES / scanlineByteLength) || 1));
        outputBand = new Uint8Array(scanlineByteLength * bandRowsCapacity);
      }

      const dispose = () => {
        if (disposed) return;
        disposed = true;
        if (scratch) {
          try {
            scratch.width = 1;
            scratch.height = 1;
          } catch (_) {}
        }
        scratch = null;
        scratchContext = null;
        if (floatingComposite?.canvas) {
          try {
            floatingComposite.canvas.width = 1;
            floatingComposite.canvas.height = 1;
          } catch (_) {}
        }
        floatingComposite = null;
        previousRow = null;
        outputBand = null;
      };

      const writeTo = async (output, writeOptions = {}) => {
        const writeSignal = writeOptions?.signal || signal;
        const writeProgress = typeof writeOptions?.onProgress === 'function' ? writeOptions.onProgress : onProgress;
        const writeStage = typeof writeOptions?.onStage === 'function' ? writeOptions.onStage : onStage;
        const onFinalizing = typeof writeOptions?.onFinalizing === 'function' ? writeOptions.onFinalizing : null;
        if (disposed) throw new Error('Подготовка PNG-экспорта уже освобождена.');
        if (consumed) throw new Error('Подготовленный PNG-экспорт уже использован.');
        if (!output || typeof output.write !== 'function') {
          throw new TypeError('Для PNG-экспорта требуется поток вывода.');
        }
        consumed = true;
        let encoder = null;
        let currentStage = 'encode';
        const reportRows = completed => reportExportProgress(
          writeProgress,
          'encode',
          `Формирование PNG: строк ${completed} из ${height}`,
          4 + 94 * completed / height,
        );
        try {
          throwIfSaveCancelled(writeSignal);
          writeStage?.('encode');
          encoder = await createPngEncoder(output, width, height, yieldController);
          throwIfSaveCancelled(writeSignal);
          if (uniformExport.uniform) {
            currentStage = 'encode';
            writeStage?.('encode');
            await writeUniformPngRows(
              encoder, width, height, uniformExport.color, yieldController, writeSignal,
              (row, fraction) => {
                const completedRows = row + fraction;
                reportExportProgress(
                  writeProgress,
                  'encode',
                  `Формирование PNG: строка ${row + 1} из ${height}`,
                  4 + 94 * completedRows / height,
                );
              },
              stage => {
                currentStage = stage;
                writeStage?.(stage);
              },
            );
          } else if (segmentedRows) {
            currentStage = 'composite';
            writeStage?.('composite');
            await writeSegmentedPngRows(
              encoder, scratchContext, layers, rowFloating, floatingComposite, width, height, yieldController, writeSignal,
              (row, completedSegments, totalSegments) => {
                const completedRows = row + completedSegments / totalSegments;
                reportExportProgress(
                  writeProgress,
                  'encode',
                  `Формирование PNG: строка ${row + 1} из ${height}`,
                  4 + 94 * completedRows / height,
                );
              },
              stage => {
                currentStage = stage;
                writeStage?.(stage);
              },
            );
          } else {
            let bandRows = 0;
            for (let y = 0; y < height; y++) {
              throwIfSaveCancelled(writeSignal);
              const pause = yieldController.checkpoint();
              if (pause) await pause;
              throwIfSaveCancelled(writeSignal);
              const scanline = outputBand.subarray(bandRows * scanlineByteLength, (bandRows + 1) * scanlineByteLength);
              let x = 0;
              let rowOffset = 0;
              while (x < width) {
                const tileWidth = Math.min(LAYER_TILE_SIZE, width - x);
                currentStage = 'composite';
                writeStage?.('composite');
                const row = await compositeDocumentTileRow(scratchContext, x, y, tileWidth, layers, rowFloating, yieldController, writeSignal, null, false, floatingComposite);
                scanline.set(row, 1 + rowOffset);
                rowOffset += row.length;
                x += tileWidth;
                const segmentPause = yieldController.checkpoint();
                if (segmentPause) await segmentPause;
                throwIfSaveCancelled(writeSignal);
              }

              currentStage = 'encode';
              writeStage?.('encode');
              const filterType = choosePngFilter(scanline, previousRow, filterSamples);
              scanline[0] = filterType;
              filterPngRowInPlace(scanline, previousRow, filterType);

              bandRows++;
              if (bandRows === bandRowsCapacity || y === height - 1) {
                currentStage = 'encode';
                writeStage?.('encode');
                await encoder.write(outputBand.subarray(0, bandRows * scanlineByteLength));
                bandRows = 0;
              }
              reportRows(y + 1);
            }
          }
          throwIfSaveCancelled(writeSignal);
          currentStage = 'finalize';
          writeStage?.('finalize');
          reportExportProgress(writeProgress, 'finalize', 'Завершение PNG-файла…', 99);
          await encoder.close(() => onFinalizing?.());
          reportExportProgress(writeProgress, 'finalize', 'PNG-файл сформирован.', 100);
        } catch (error) {
          if (encoder) {
            try { await encoder.abort(error); } catch (_) {}
          } else {
            try { await output.abort?.(error); } catch (_) {}
          }
          if (writeSignal?.aborted || error?.code === 'SAVE_CANCELLED' ||
              error?.code === 'SAVE_FILE_WRITE_FAILED' || error?.code === 'SAVE_FILE_FINALIZE_FAILED' || error?.code) {
            throw error;
          }
          throw pngExportError(
            currentStage === 'composite' ? 'SAVE_PNG_COMPOSITING_FAILED' : 'SAVE_PNG_ENCODER_FAILED',
            currentStage === 'composite' ? 'Не удалось подготовить пиксели изображения.' : 'Не удалось сформировать поток PNG.',
            error,
          );
        }
      };

      return Object.freeze({ width, height, writeTo, dispose });
    } catch (error) {
      if (scratch) {
        try {
          scratch.width = 1;
          scratch.height = 1;
        } catch (_) {}
      }
      if (floatingComposite?.canvas) {
        try {
          floatingComposite.canvas.width = 1;
          floatingComposite.canvas.height = 1;
        } catch (_) {}
        floatingComposite = null;
      }
      if (signal?.aborted || error?.code) throw error;
      throw pngExportError('SAVE_PNG_PREPARATION_FAILED', 'Не удалось подготовить изображение PNG.', error);
    }
  }

  async function writeFlattenedPng(output, documentSnapshot = null, options = {}) {
    let prepared = null;
    try {
      prepared = await prepareFlattenedPng(documentSnapshot, options);
      await prepared.writeTo(output, options);
    } catch (error) {
      if (!prepared) {
        try { await output?.abort?.(error); } catch (_) {}
      }
      throw error;
    } finally {
      prepared?.dispose();
    }
  }

  return { createPngEncoder, prepareFlattenedPng, writeFlattenedPng };
})();

function createPngExportSnapshot() {
  const layers = state.layers.map(layer => ({ visible: layer.visible, canvas: layer.canvas }));
  let temporaryTextCanvas = null;
  try {
    const textField = state.textField;
    if (textField?.el?.isConnected) {
      const text = getTextFieldText(textField);
      const targetLayer = state.layers[textField.layerIndex];
      if (text.trim() && targetLayer) {
        const rendered = renderTextCanvas(textField, text, false);
        temporaryTextCanvas = rendered.canvas;
        layers.splice(textField.layerIndex + 1, 0, {
          visible: targetLayer.visible,
          canvas: temporaryTextCanvas,
          offsetX: Math.round(textField.canvasX) + rendered.x,
          offsetY: Math.round(textField.canvasY) + rendered.y,
        });
      }
    }
    const floating = state.floating ? {
      canvas: state.floating.canvas,
      x: state.floating.x,
      y: state.floating.y,
      w: state.floating.w,
      h: state.floating.h,
      angle: state.floating.angle,
    } : null;
    return {
      snapshot: { canvasW: state.canvasW, canvasH: state.canvasH, layers, floating },
      dispose() {
        if (!temporaryTextCanvas) return;
        try {
          temporaryTextCanvas.width = 1;
          temporaryTextCanvas.height = 1;
        } catch (_) {}
        temporaryTextCanvas = null;
      },
    };
  } catch (error) {
    if (temporaryTextCanvas) {
      try {
        temporaryTextCanvas.width = 1;
        temporaryTextCanvas.height = 1;
      } catch (_) {}
    }
    throw createSaveOperationError('SAVE_PNG_PREPARATION_FAILED', 'Не удалось подготовить изображение PNG для экспорта.', error);
  }
}

async function saveCanvas() {
  if (savingProject || documentRecoveryRequired) return;
  const pendingTextFocus = documentSaveReturnFocusCandidate;
  const returnFocusCandidate = pendingTextFocus && state.textField?.el === pendingTextFocus
    ? pendingTextFocus
    : state.textField?.el?.contains(document.activeElement) ? state.textField.el : null;
  documentSaveReturnFocusCandidate = null;
  const saveController = new AbortController();
  const saveSignal = saveController.signal;
  setDocumentSaving(true, 'save');
  let fileWritable = null;
  let outputSink = null;
  let preparedExport = null;
  let exportSnapshot = null;
  let saveCompleted = false;
  let saveUiStarted = false;
  let saveStage = 'picker';
  try {
    if (typeof window.showSaveFilePicker !== 'function') throw createSaveApiUnavailableError();
    let handle;
    try {
      handle = await window.showSaveFilePicker({
        suggestedName: 'canvas.png',
        excludeAcceptAllOption: true,
        types: [{ description: 'Изображение PNG', accept: { 'image/png': ['.png'] } }],
      });
    } catch (pickerError) {
      if (pickerError?.name === 'AbortError') return;
      throw pickerError;
    }
    saveStage = 'validate-handle';
    assertNativeSaveFileHandleExtension(handle, 'png');

    saveStage = 'prepare';
    await waitForProjectSaveGestures();
    throwIfDocumentSaveCancelled(saveSignal);
    if (hasActiveDocumentGesture()) {
      throw createSaveOperationError('DOCUMENT_GESTURE_PREPARATION_FAILED', 'Не удалось безопасно подготовить текущее действие для экспорта изображения.');
    }

    beginDocumentSaveProgressUi(saveController, 'save', reason => outputSink?.abort(reason));
    saveUiStarted = true;
    updateDocumentSaveProgress('Подготовка изображения PNG…', 0, true);
    throwIfDocumentSaveCancelled(saveSignal);

    exportSnapshot = createPngExportSnapshot();
    preparedExport = await PngStreamExport.prepareFlattenedPng(exportSnapshot.snapshot, {
      signal: saveSignal,
      onStage: stage => { saveStage = stage; },
      onProgress: progress => updateDocumentSaveProgress(progress.message, progress.value),
    });

    throwIfDocumentSaveCancelled(saveSignal);
    saveStage = 'open-file';
    fileWritable = await handle.createWritable({ mode: 'exclusive' });
    throwIfDocumentSaveCancelled(saveSignal);
    outputSink = createClassifiedSaveFileSink(fileWritable);

    saveStage = 'encode';
    await preparedExport.writeTo(outputSink, {
      signal: saveSignal,
      onStage: stage => { saveStage = stage; },
      onFinalizing: () => {
        saveStage = 'finalize';
        setDocumentSaveCancelable(false, 'Фиксация PNG-файла…');
      },
      onProgress: progress => updateDocumentSaveProgress(progress.message, progress.value),
    });
    saveCompleted = true;
  } catch (error) {
    const cancelled = isDocumentSaveCancelled(error, saveSignal);
    if (outputSink && !['closed', 'aborted'].includes(outputSink.getState())) {
      try { await outputSink.abort(error); } catch (abortError) {
        if (!cancelled) console.error('PNG output abort failed:', abortError);
      }
    } else if (fileWritable && !outputSink) {
      try { await fileWritable.abort?.(error); } catch (abortError) {
        if (!cancelled) console.error('PNG file abort failed:', abortError);
      }
    }
    if (!cancelled) {
      console.error('PNG export failed:', error);
      showOperationError(nativeFileSaveErrorMessage(error, 'png', saveStage));
    }
  } finally {
    preparedExport?.dispose();
    exportSnapshot?.dispose();
    const focusKind = activeSaveKind || 'save';
    const announcement = saveCompleted ? 'Изображение PNG сохранено.' :
      saveController.signal.aborted ? 'Сохранение PNG отменено.' : '';
    setDocumentSaving(false, null, announcement);
    if (saveUiStarted) endDocumentSaveProgressUi(focusKind, returnFocusCandidate);
    else if (returnFocusCandidate?.isConnected && state.textField?.el === returnFocusCandidate) {
      returnFocusCandidate.focus({ preventScroll: true });
    }
  }
}

function releaseImportedImageSurface(surface) {
  if (!surface?.tiles) return;
  for (const tile of surface.tiles.values()) {
    try { surface.removeTile(tile.tx, tile.ty); } catch (error) { console.error('Не удалось освободить тайл импортированного изображения:', error); }
  }
}

function readUint32BigEndian(bytes, offset = 0) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, false);
}

function readUint32LittleEndian(bytes, offset = 0) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true);
}

function assertImageSourceProbeActive(signal) {
  if (signal?.aborted) throw signal.reason || createDocumentLoadCancelledError();
}

function imageProbeUint16LE(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function imageProbeUint24LE(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

const IMAGE_HEADER_SCAN_BUFFER_BYTES = 64 * 1024;

async function readImageFileProbeRange(file, offset, length, signal = null) {
  assertImageSourceProbeActive(signal);
  const bytes = new Uint8Array(await file.slice(offset, Math.min(file.size, offset + length)).arrayBuffer());
  assertImageSourceProbeActive(signal);
  return bytes;
}

async function jpegImageDimensions(file, signal = null) {
  if (file.size < 4) return null;
  const startOfFrameMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  let offset = 2;

  while (offset + 2 <= file.size) {
    assertImageSourceProbeActive(signal);
    const scan = await readImageFileProbeRange(
      file,
      offset,
      IMAGE_HEADER_SCAN_BUFFER_BYTES,
      signal,
    );
    if (!scan.length) return null;
    const markerOffset = scan.indexOf(0xff);
    if (markerOffset < 0) {
      offset += scan.length;
      continue;
    }

    offset += markerOffset + 1;
    let markerBytes = await readImageFileProbeRange(file, offset, 1, signal);
    if (markerBytes.length !== 1) return null;
    while (markerBytes[0] === 0xff) {
      offset++;
      markerBytes = await readImageFileProbeRange(file, offset, 1, signal);
      if (markerBytes.length !== 1) return null;
    }
    const marker = markerBytes[0];
    offset++;

    if (marker === 0xd9 || marker === 0xda || marker === 0x00) return null;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;

    const lengthBytes = await readImageFileProbeRange(file, offset, 2, signal);
    if (lengthBytes.length !== 2) return null;
    const segmentLength = (lengthBytes[0] << 8) | lengthBytes[1];
    if (segmentLength < 2 || offset + segmentLength > file.size) return null;

    if (startOfFrameMarkers.has(marker)) {
      if (segmentLength < 7) return null;
      const frame = await readImageFileProbeRange(file, offset, 7, signal);
      if (frame.length !== 7) return null;
      return {
        width: (frame[5] << 8) | frame[6],
        height: (frame[3] << 8) | frame[4],
      };
    }

    offset += segmentLength;
  }
  return null;
}

function findXmlTagEnd(value, start) {
  let quote = '';
  for (let index = start; index < value.length; index++) {
    const character = value[index];
    if (quote) {
      if (character === quote) quote = '';
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '>') {
      return index;
    }
  }
  return -1;
}

function findXmlDeclarationEnd(value, start) {
  let quote = '';
  let subsetDepth = 0;
  for (let index = start; index < value.length; index++) {
    const character = value[index];
    if (quote) {
      if (character === quote) quote = '';
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '[') {
      subsetDepth++;
    } else if (character === ']' && subsetDepth > 0) {
      subsetDepth--;
    } else if (character === '>' && subsetDepth === 0) {
      return index;
    }
  }
  return -1;
}

async function readSvgRootStartTag(file, signal = null) {
  let fileOffset = 0;
  let pending = '';
  let skipMode = null;
  let skipQuote = '';
  let skipSubsetDepth = 0;

  while (fileOffset < file.size) {
    assertImageSourceProbeActive(signal);
    const end = Math.min(file.size, fileOffset + IMAGE_HEADER_SCAN_BUFFER_BYTES);
    const chunk = await file.slice(fileOffset, end).text();
    fileOffset = end;
    assertImageSourceProbeActive(signal);
    pending += chunk;

    let cursor = 0;
    let preserveAt = -1;
    while (cursor < pending.length || skipMode === 'declaration' || skipMode === 'tag') {
      if (skipMode === 'comment' || skipMode === 'cdata' || skipMode === 'processing-instruction') {
        const terminator = skipMode === 'comment' ? '-->' : skipMode === 'cdata' ? ']]>' : '?>';
        const close = pending.indexOf(terminator, cursor);
        if (close < 0) {
          const overlap = terminator.length - 1;
          preserveAt = Math.max(cursor, pending.length - overlap);
          break;
        }
        cursor = close + terminator.length;
        skipMode = null;
        continue;
      }

      if (skipMode === 'declaration') {
        let closed = false;
        while (cursor < pending.length) {
          const character = pending[cursor++];
          if (skipQuote) {
            if (character === skipQuote) skipQuote = '';
          } else if (character === '"' || character === "'") {
            skipQuote = character;
          } else if (character === '[') {
            skipSubsetDepth++;
          } else if (character === ']' && skipSubsetDepth > 0) {
            skipSubsetDepth--;
          } else if (character === '>' && skipSubsetDepth === 0) {
            skipMode = null;
            closed = true;
            break;
          }
        }
        if (!closed) {
          pending = '';
          cursor = 0;
          break;
        }
        continue;
      }

      if (skipMode === 'tag') {
        let closed = false;
        while (cursor < pending.length) {
          const character = pending[cursor++];
          if (skipQuote) {
            if (character === skipQuote) skipQuote = '';
          } else if (character === '"' || character === "'") {
            skipQuote = character;
          } else if (character === '>') {
            skipMode = null;
            closed = true;
            break;
          }
        }
        if (!closed) {
          pending = '';
          cursor = 0;
          break;
        }
        continue;
      }

      const tagStart = pending.indexOf('<', cursor);
      if (tagStart < 0) {
        cursor = pending.length;
        break;
      }

      const tail = pending.slice(tagStart);
      const partialPrefixes = ['<!--', '<![CDATA[', '<?', '</', '<!'];
      if (fileOffset < file.size && partialPrefixes.some(prefix => prefix.startsWith(tail))) {
        preserveAt = tagStart;
        break;
      }

      if (tail.startsWith('<!--')) {
        skipMode = 'comment';
        cursor = tagStart + 4;
        continue;
      }
      if (tail.startsWith('<![CDATA[')) {
        skipMode = 'cdata';
        cursor = tagStart + 9;
        continue;
      }
      if (tail.startsWith('<?')) {
        skipMode = 'processing-instruction';
        cursor = tagStart + 2;
        continue;
      }
      if (tail.startsWith('<!')) {
        skipMode = 'declaration';
        skipQuote = '';
        skipSubsetDepth = 0;
        cursor = tagStart + 2;
        continue;
      }
      if (tail.startsWith('</')) {
        skipMode = 'tag';
        skipQuote = '';
        cursor = tagStart + 2;
        continue;
      }

      const nameMatch = /^<([a-z][a-z0-9:_.-]*)\b/i.exec(tail);
      if (!nameMatch) {
        cursor = tagStart + 1;
        continue;
      }
      const name = nameMatch[1].toLowerCase();
      const nameEnd = tagStart + nameMatch[0].length;
      if (nameEnd === pending.length && fileOffset < file.size) {
        preserveAt = tagStart;
        break;
      }
      if (name !== 'svg' && !name.endsWith(':svg')) {
        skipMode = 'tag';
        skipQuote = '';
        cursor = nameEnd;
        continue;
      }
      const close = findXmlTagEnd(pending, nameEnd);
      if (close < 0) {
        preserveAt = tagStart;
        break;
      }
      return pending.slice(tagStart, close + 1);
    }

    pending = preserveAt >= 0 ? pending.slice(preserveAt) : '';
  }
  return null;
}

async function readRasterImageDimensions(file, signature, signal = null) {
  assertImageSourceProbeActive(signal);
  const startsWith = values => values.every((value, index) => signature[index] === value);
  if (startsWith([0x89, 0x50, 0x4e, 0x47])) {
    if (file.size < 24) return null;
    const header = new Uint8Array(await file.slice(0, 24).arrayBuffer());
    assertImageSourceProbeActive(signal);
    if (header.length !== 24 || ![137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => header[index] === value) ||
        readUint32BigEndian(header, 8) !== 13 || String.fromCharCode(...header.subarray(12, 16)) !== 'IHDR') {
      throw new Error('Повреждён заголовок PNG.');
    }
    return { width: readUint32BigEndian(header, 16), height: readUint32BigEndian(header, 20) };
  }
  if (startsWith([0x42, 0x4d])) {
    const header = new Uint8Array(await file.slice(0, 26).arrayBuffer());
    assertImageSourceProbeActive(signal);
    if (header.length !== 26) return null;
    const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
    return { width: view.getInt32(18, true), height: Math.abs(view.getInt32(22, true)) };
  }
  if (startsWith([0x47, 0x49, 0x46, 0x38])) {
    const header = new Uint8Array(await file.slice(0, 10).arrayBuffer());
    assertImageSourceProbeActive(signal);
    if (header.length !== 10 || header[5] !== 0x61) return null;
    return { width: imageProbeUint16LE(header, 6), height: imageProbeUint16LE(header, 8) };
  }
  if (startsWith([0x52, 0x49, 0x46, 0x46])) {
    const header = new Uint8Array(await file.slice(0, 30).arrayBuffer());
    assertImageSourceProbeActive(signal);
    if (header.length < 20 || String.fromCharCode(...header.subarray(8, 12)) !== 'WEBP') return null;
    const chunkType = String.fromCharCode(...header.subarray(12, 16));
    if (chunkType === 'VP8X' && header.length >= 30) {
      return { width: imageProbeUint24LE(header, 24) + 1, height: imageProbeUint24LE(header, 27) + 1 };
    }
    if (chunkType === 'VP8L' && header.length >= 25 && header[20] === 0x2f) {
      const bits = header[21] | (header[22] << 8) | (header[23] << 16) | (header[24] << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (chunkType === 'VP8 ' && header.length >= 30 && header[23] === 0x9d && header[24] === 0x01 && header[25] === 0x2a) {
      return { width: imageProbeUint16LE(header, 26) & 0x3fff, height: imageProbeUint16LE(header, 28) & 0x3fff };
    }
    return null;
  }
  if (startsWith([0xff, 0xd8])) {
    const dimensions = await jpegImageDimensions(file, signal);
    if (!dimensions) throw new Error('Не удалось безопасно определить размеры JPEG до декодирования.');
    return dimensions;
  }
  if (file.type === 'image/svg+xml' || /\.svg$/i.test(file.name || '')) {
    const svgTag = await readSvgRootStartTag(file, signal);
    if (!svgTag) throw new Error('Не удалось безопасно определить размеры SVG до декодирования.');
    const widthMatch = svgTag.match(/\bwidth\s*=\s*['"]\s*([\d.]+)\s*(?:px)?\s*['"]/i);
    const heightMatch = svgTag.match(/\bheight\s*=\s*['"]\s*([\d.]+)\s*(?:px)?\s*['"]/i);
    const viewBoxMatch = svgTag.match(/\bviewBox\s*=\s*['"]\s*[-+\d.eE]+[ ,]+[-+\d.eE]+[ ,]+([\d.eE+-]+)[ ,]+([\d.eE+-]+)\s*['"]/i);
    const viewWidth = viewBoxMatch ? Math.ceil(Number(viewBoxMatch[1])) : 300;
    const viewHeight = viewBoxMatch ? Math.ceil(Number(viewBoxMatch[2])) : 150;
    return {
      width: widthMatch ? Math.ceil(Number(widthMatch[1])) : viewWidth,
      height: heightMatch ? Math.ceil(Number(heightMatch[1])) : viewHeight,
    };
  }
  return null;
}

async function isOpaquePngFile(file, signal = null) {
  assertImageSourceProbeActive(signal);
  if (file.size < 29) return false;
  const header = new Uint8Array(await file.slice(0, 29).arrayBuffer());
  assertImageSourceProbeActive(signal);
  if (header.length !== 29 || ![137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => header[index] === value) ||
      readUint32BigEndian(header, 8) !== 13 || String.fromCharCode(...header.subarray(12, 16)) !== 'IHDR') return false;
  const colorType = header[25];
  if (![0, 2, 3].includes(colorType)) return false;
  let offset = 33;
  let chunks = 0;
  while (offset + 8 <= file.size && chunks++ < 4096) {
    assertImageSourceProbeActive(signal);
    const chunkHeader = new Uint8Array(await file.slice(offset, offset + 8).arrayBuffer());
    assertImageSourceProbeActive(signal);
    if (chunkHeader.length !== 8) return false;
    const chunkLength = readUint32BigEndian(chunkHeader, 0);
    const chunkType = String.fromCharCode(...chunkHeader.subarray(4, 8));
    const nextOffset = offset + 12 + chunkLength;
    if (!Number.isSafeInteger(nextOffset) || nextOffset > file.size) return false;
    if (chunkType === 'tRNS') return false;
    if (chunkType === 'IDAT') return true;
    if (chunkType === 'IEND') return false;
    offset = nextOffset;
  }
  return false;
}

async function isOpaqueWebPFile(file, signal = null) {
  assertImageSourceProbeActive(signal);
  if (file.size < 25) return false;
  const header = new Uint8Array(await file.slice(0, 25).arrayBuffer());
  assertImageSourceProbeActive(signal);
  if (header.length < 20 || String.fromCharCode(...header.subarray(0, 4)) !== 'RIFF' ||
      String.fromCharCode(...header.subarray(8, 12)) !== 'WEBP') return false;
  const riffSize = readUint32LittleEndian(header, 4);
  const chunkLength = readUint32LittleEndian(header, 16);
  if (riffSize < 12 || riffSize + 8 > file.size || chunkLength > riffSize - 12 || chunkLength > file.size - 20) return false;
  const chunkType = String.fromCharCode(...header.subarray(12, 16));
  if (chunkType === 'VP8X') return chunkLength >= 10 && (header[20] & 0x10) === 0;
  if (chunkType === 'ALPH') return false;
  if (chunkType === 'VP8 ') return chunkLength >= 10;
  if (chunkType === 'VP8L') return chunkLength >= 5 && header[20] === 0x2f && (header[24] & 0x10) === 0;
  return false;
}

async function isOpaqueBmpFile(file, signal = null) {
  assertImageSourceProbeActive(signal);
  if (file.size < 34) return false;
  const header = new Uint8Array(await file.slice(0, 34).arrayBuffer());
  assertImageSourceProbeActive(signal);
  if (header.length !== 34 || header[0] !== 0x42 || header[1] !== 0x4d) return false;
  const pixelOffset = readUint32LittleEndian(header, 10);
  const dibHeaderSize = readUint32LittleEndian(header, 14);
  const bitsPerPixel = new DataView(header.buffer, header.byteOffset, header.byteLength).getUint16(28, true);
  const compression = readUint32LittleEndian(header, 30);
  return dibHeaderSize >= 40 && pixelOffset >= 14 + dibHeaderSize && bitsPerPixel === 24 && compression === 0;
}

async function isKnownOpaqueRasterSource(file, signature, signal = null) {
  assertImageSourceProbeActive(signal);
  if (signature.length >= 3 && signature[0] === 0xff && signature[1] === 0xd8 && signature[2] === 0xff) return true;
  if (signature.length >= 4 && signature[0] === 0x89 && signature[1] === 0x50 && signature[2] === 0x4e && signature[3] === 0x47) {
    return isOpaquePngFile(file, signal);
  }
  if (signature.length >= 4 && signature[0] === 0x52 && signature[1] === 0x49 && signature[2] === 0x46 && signature[3] === 0x46) {
    return isOpaqueWebPFile(file, signal);
  }
  if (signature.length >= 2 && signature[0] === 0x42 && signature[1] === 0x4d) return isOpaqueBmpFile(file, signal);
  return false;
}

async function importRasterSourceToLayerSurface(source, width, height, loadToken, opaqueSource = false, onProgress = null) {
  DocumentResourceLimits.assertRasterDimensions(width, height);
  const surface = createLayerSurface(width, height);
  const columns = Math.ceil(width / LAYER_TILE_SIZE);
  const rows = Math.ceil(height / LAYER_TILE_SIZE);
  const total = columns * rows;
  if (!Number.isSafeInteger(total)) {
    throw new RangeError('Количество тайлов изображения превышает безопасную точность JavaScript.');
  }
  let processed = 0;
  try {
    for (let ty = 0; ty < rows; ty++) {
      for (let tx = 0; tx < columns; tx++) {
        assertDocumentLoadToken(loadToken);
        const tileX = tx * LAYER_TILE_SIZE;
        const tileY = ty * LAYER_TILE_SIZE;
        const tileWidth = Math.min(LAYER_TILE_SIZE, width - tileX);
        const tileHeight = Math.min(LAYER_TILE_SIZE, height - tileY);
        const tile = surface.getTile(tx, ty, true);
        const context = tile.canvas.getContext('2d');
        if (!context) throw new Error('Не удалось получить контекст тайла изображения.');
        context.drawImage(source, tileX, tileY, tileWidth, tileHeight, 0, 0, tileWidth, tileHeight);
        if (!opaqueSource) surface.removeTileIfEmpty(tx, ty);
        processed++;
        onProgress?.(processed, total);
        if (processed % 12 === 0) await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
    assertDocumentLoadToken(loadToken);
    if (surface.tiles.size) surface.touch();
    return surface;
  } catch (error) {
    releaseImportedImageSurface(surface);
    throw error;
  }
}

let activeImageOpen = null;

function disposeImageOpenOperation(operation) {
  if (!operation) return;
  const image = operation.image;
  operation.image = null;
  if (image) {
    image.onload = null;
    image.onerror = null;
    try { image.src = ''; } catch (_) {}
  }
  const objectUrl = operation.objectUrl;
  operation.objectUrl = null;
  if (objectUrl) {
    try { URL.revokeObjectURL(objectUrl); } catch (_) {}
  }
}

function cancelActiveImageOpen() {
  const operation = activeImageOpen;
  if (!operation) return;
  activeImageOpen = null;
  operation.cancelled = true;
  disposeImageOpenOperation(operation);
  operation.rejectCancellation?.(createDocumentLoadSupersededError());
}

function restoreImageOpenUi(textFieldWasFocused) {
  const steps = [
    ['history buttons', updateHistoryButtons],
    ['layer list', updateLayerList],
    ['document information', updateInfo],
    ['cursor', updateCursor],
    ['canvas rendering', renderBase],
  ];
  for (const [label, restore] of steps) {
    try { restore(); } catch (error) { console.error(`Не удалось восстановить ${label}:`, error); }
  }
  if (state.textField) {
    try {
      restoreTextFieldDOM(state.textField);
      if (textFieldWasFocused) state.textField.el.focus({ preventScroll: true });
    } catch (error) {
      console.error('Не удалось восстановить текстовое поле:', error);
    }
  }
}

function imageOpenErrorMessage(error, stage) {
  if (isDocumentLoadConflict(error)) {
    return 'Открытие изображения отменено, поскольку текущий документ изменился во время подготовки. Все внесённые изменения сохранены.';
  }
  if (error?.code === 'IMAGE_OPEN_ROLLBACK_FAILED') {
    return 'Не удалось полностью восстановить предыдущий документ после ошибки открытия изображения. Требуется восстановление документа; не продолжайте редактирование до восстановления.';
  }
  if (error?.code === 'RESOURCE_LIMIT_EXCEEDED') {
    return `Не удалось открыть изображение: ${error.message} Предыдущий документ не изменён.`;
  }
  if (isCanvasMemoryPressureError(error)) {
    return 'Не удалось открыть изображение: браузеру не хватило памяти или графических ресурсов. Предыдущий документ не изменён.';
  }
  if (stage === 'decode') {
    return 'Не удалось декодировать изображение. Возможно, формат не поддерживается или файл повреждён. Предыдущий документ не изменён.';
  }
  if (stage === 'commit') {
    return 'Изображение подготовлено, но применить его не удалось. Предыдущий документ восстановлен.';
  }
  if (stage === 'import') {
    return 'Не удалось подготовить пиксели изображения. Предыдущий документ не изменён.';
  }
  return 'Не удалось подготовить изображение. Предыдущий документ не изменён.';
}

$('#fileOpen').addEventListener('cancel', () => {
  restoreDocumentOpenReturnFocus();
});

$('#fileOpen').addEventListener('change', async e => {
  if (savingProject || hasActiveDocumentGesture()) { e.target.value = ''; restoreDocumentOpenReturnFocus(); return; }
  let sourceFile = e.target.files?.[0] || null;
  e.target.value = '';
  if (!sourceFile) { restoreDocumentOpenReturnFocus(); return; }
  cancelActiveImageOpen();
  const loadToken = beginDocumentLoadToken();
  beginDocumentLoadingUi(loadToken, 'Определение формата файла…');
  let isProjectFile = false;
  let stage = 'read';
  let operation = null;
  let cancelImageOpen = null;
  let importedSurface = null;
  let documentCommitted = false;
  let preserveImportedSurface = false;
  try {
    const fileSignature = new Uint8Array(await sourceFile.slice(0, 4).arrayBuffer());
    const hasProjectSignature = fileSignature.length === 4 && fileSignature[0] === 0x53 &&
      fileSignature[1] === 0x46 && fileSignature[2] === 0x50;
    const fileType = String(sourceFile.type || '').split(';', 1)[0].trim().toLowerCase();
    isProjectFile = String(sourceFile.name || '').toLowerCase().endsWith('.paint') ||
      fileType === ProjectOutputWriter.MIME_TYPE || hasProjectSignature;
    loadToken.trackSettings = isProjectFile;
    assertDocumentLoadToken(loadToken);

    if (isProjectFile) {
      updateDocumentLoadingUi(loadToken, 'Чтение проекта…');
      try {
        await openProjectFile(sourceFile, loadToken, {
          onProgress: (message, progress) => updateDocumentLoadingUi(loadToken, message, progress),
        });
      } catch (err) {
        if (!isDocumentLoadSuperseded(err) && !isDocumentLoadCancelled(err)) {
          console.error('Не удалось открыть проект:', err);
          showOperationError(isDocumentLoadConflict(err)
            ? 'Открытие проекта отменено, поскольку текущий документ или его настройки изменились во время подготовки. Все внесённые изменения сохранены.'
            : 'Не удалось открыть файл проекта. Файл повреждён, не поддерживается или браузеру не хватило памяти. Текущий документ не изменён.');
        }
      }
      return;
    }

    operation = {
      image: null,
      objectUrl: null,
      cancelled: false,
      rejectCancellation: null,
      resolveCancellation: null,
    };
    const cancellationPromise = new Promise((resolve, reject) => {
      operation.rejectCancellation = reject;
      operation.resolveCancellation = resolve;
    });
    activeImageOpen = operation;
    cancelImageOpen = () => {
      if (activeImageOpen !== operation) return;
      operation.cancelled = true;
      disposeImageOpenOperation(operation);
      operation.rejectCancellation?.(loadToken.signal.reason || createDocumentLoadCancelledError());
    };
    loadToken.signal?.addEventListener('abort', cancelImageOpen, { once: true });
    const rasterDimensions = await readRasterImageDimensions(sourceFile, fileSignature, loadToken.signal);
    if (rasterDimensions) DocumentResourceLimits.assertRasterDimensions(rasterDimensions.width, rasterDimensions.height);
    const opaqueSource = await Promise.race([
      isKnownOpaqueRasterSource(sourceFile, fileSignature, loadToken.signal),
      cancellationPromise,
    ]);
    assertDocumentLoadToken(loadToken);
    operation.objectUrl = URL.createObjectURL(sourceFile);
    sourceFile = null;
    stage = 'decode';
    updateDocumentLoadingUi(loadToken, 'Декодирование изображения…');
    const image = new Image();
    operation.image = image;
    image.decoding = 'async';
    image.src = operation.objectUrl;
    await Promise.race([image.decode(), cancellationPromise]);
    assertDocumentLoadToken(loadToken);
    const w = image.naturalWidth || image.width;
    const h = image.naturalHeight || image.height;
    if (!w || !h) throw new Error('Изображение имеет некорректные размеры.');
    DocumentResourceLimits.assertRasterDimensions(w, h);
    stage = 'import';
    updateDocumentLoadingUi(loadToken, 'Импорт изображения…', 0);
    const surface = await importRasterSourceToLayerSurface(image, w, h, loadToken, opaqueSource, (processed, total) => {
      updateDocumentLoadingUi(loadToken, `Импорт изображения: ${processed} из ${total} тайлов`, processed / total * 100);
    });
    importedSurface = surface;
    disposeImageOpenOperation(operation);
    const nextLayers = [{ name: 'Layer 1', visible: true, canvas: surface }];
    stage = 'prepare';
    const baseline = documentSnapshot(nextLayers, w, h, 0, null, null, 0, 0);
    assertDocumentLoadToken(loadToken);
    const previousState = { ...state, view: { ...state.view }, textStyle: { ...state.textStyle } };
    const previousRecoveryRequired = documentRecoveryRequired;
    const previousLastCursorCanvas = lastCursorCanvas ? { ...lastCursorCanvas } : null;
    const textFieldWasFocused = Boolean(previousState.textField && document.activeElement === previousState.textField.el);
    stage = 'commit';
    updateDocumentLoadingUi(loadToken, 'Завершение открытия изображения…', 99);
    try {
      Object.assign(state, {
        canvasW: w, canvasH: h, layers: nextLayers, activeLayerIndex: 0,
        selection: null, floating: null, lastFill: null, lastWand: null,
        historyViewCompensationX: 0, historyViewCompensationY: 0,
        history: [baseline], historyIndex: 0,
      });
      rebuildHistoryCanvasIndex();
      setDocumentRecoveryRequired(false);
      lastCursorCanvas = null;
      markDocumentRevision();
      invalidateMaskCaches(); invalidateComposite(); updateHistoryButtons();
      updateLayerList({ revealActive: true }); updateInfo(); zoomFit();
      removeTextFieldDOM();
      documentCommitted = true;
      updateDocumentLoadingUi(loadToken, 'Изображение открыто.', 100);
    } catch (commitErr) {
      try {
        Object.assign(state, previousState);
        setDocumentRecoveryRequired(previousRecoveryRequired);
        lastCursorCanvas = previousLastCursorCanvas ? { ...previousLastCursorCanvas } : null;
        rebuildHistoryCanvasIndex();
        invalidateMaskCaches(); invalidateComposite();
      } catch (rollbackError) {
        setDocumentRecoveryRequired(true);
        const error = new Error('Не удалось полностью восстановить документ после ошибки открытия изображения.', { cause: commitErr });
        error.code = 'IMAGE_OPEN_ROLLBACK_FAILED';
        error.rollbackError = rollbackError;
        preserveImportedSurface = true;
        throw error;
      }
      documentCommitted = false;
      restoreImageOpenUi(textFieldWasFocused);
      throw commitErr;
    }
  } catch (err) {
    if (!operation?.cancelled && !isDocumentLoadSuperseded(err) && !isDocumentLoadCancelled(err)) {
      if (!isProjectFile) {
        if (err?.code !== 'RESOURCE_LIMIT_EXCEEDED') {
          console.error('Failed to open image:', err);
        }
        showOperationError(imageOpenErrorMessage(err, stage));
      }
    }
  } finally {
    sourceFile = null;
    if (importedSurface && !documentCommitted && !preserveImportedSurface) releaseImportedImageSurface(importedSurface);
    disposeImageOpenOperation(operation);
    operation?.resolveCancellation?.();
    loadToken.signal?.removeEventListener('abort', cancelImageOpen);
    if (activeImageOpen === operation) activeImageOpen = null;
    endDocumentLoadingUi(loadToken);
  }
});

function transformCanvasForImage(w, h, recordHistory = true) {
  const transform = () => withDocumentTransaction(() => {
    const newW = Math.max(state.canvasW, w), newH = Math.max(state.canvasH, h);
    DocumentResourceLimits.assertDocumentDimensions(newW, newH);
    if (newW === state.canvasW && newH === state.canvasH) return false;
    const dx = Math.floor((newW - state.canvasW) / 2), dy = Math.floor((newH - state.canvasH) / 2);
    const nextLayers = state.layers.map(l => {
      const nc = createLayerSurface(newW, newH), ctx = nc.getContext('2d');
      if (!ctx) throw new Error('Не удалось увеличить холст слоя.');
      drawLayerSurface(ctx, l.canvas, dx, dy);
      return { ...l, canvas: nc };
    });
    state.layers = nextLayers; state.canvasW = newW; state.canvasH = newH;
    state.view.x -= dx * state.view.scale; state.view.y -= dy * state.view.scale;
    state.historyViewCompensationX = (state.historyViewCompensationX || 0) - dx;
    state.historyViewCompensationY = (state.historyViewCompensationY || 0) - dy;
    if (lastCursorCanvas) lastCursorCanvas = { x: lastCursorCanvas.x + dx, y: lastCursorCanvas.y + dy };
    invalidateComposite(); invalidateFill();
    if (recordHistory) pushHistory();
    updateLayerList(); updateInfo(); renderBase();
    return true;
  });
  return runAfterTextCommit(commitInteraction(), () => {
    const result = transform();
    if (result && typeof result.then === 'function') {
      throw new Error('Изменение размеров холста неожиданно стало асинхронным.');
    }
    return result;
  });
}

function showPasteConfirm(src, w, h, loadToken = null) {
  if (pendingPaste && pendingPaste.src !== src) closePasteConfirm();
  pendingPaste = { src, w, h, loadToken };
  pasteConfirmReturnFocus = document.activeElement;
  $('#pasteConfirmBackdrop').classList.add('open');
  $('#pasteConfirmPanel').classList.add('open');
  $('#pasteConfirmPanel').setAttribute('aria-hidden', 'false');
  requestAnimationFrame(() => $('#pasteConfirmPanel').querySelector('button')?.focus());
}

function closePasteConfirm() {
  if (pendingPaste?.src?.close && typeof pendingPaste.src.close === 'function') {
    try { pendingPaste.src.close(); } catch (_) {}
  }
  pendingPaste = null;
  $('#pasteConfirmBackdrop').classList.remove('open');
  $('#pasteConfirmPanel').classList.remove('open');
  $('#pasteConfirmPanel').setAttribute('aria-hidden', 'true');
  const target = pasteConfirmReturnFocus;
  pasteConfirmReturnFocus = null;
  if (target?.isConnected && typeof target.focus === 'function') target.focus();
}

function selectionBounds() {
  const s = state.selection;
  if (!s) return { x: 0, y: 0, w: state.canvasW, h: state.canvasH, mask: null };
  if (s.type === 'rect') return { x: Math.floor(s.x), y: Math.floor(s.y), w: Math.max(1, Math.ceil(s.w)), h: Math.max(1, Math.ceil(s.h)), mask: null };
  const bounds = getMaskBounds(s);
  return bounds ? { ...bounds, mask: s } : null;
}
