'use strict';

function setClipboardImage(e, surface) {
  try { e.preventDefault(); } catch (_) {}
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    showOperationError('Изображение доступно во внутреннем буфере Paint, но этот браузер не предоставляет системный буфер изображений.');
    return;
  }
  let blobPromise = null;
  try {
    blobPromise = layerSurfaceToPngBlob(surface);
    const item = new ClipboardItem({ 'image/png': blobPromise });
    Promise.resolve(navigator.clipboard.write([item])).catch(err => {
      console.warn('System clipboard write failed:', err);
      showOperationError('Изображение скопировано во внутренний буфер Paint, но браузер не разрешил запись в системный буфер. Проверьте разрешения и защищённый контекст страницы.');
    });
  } catch (err) {
    blobPromise?.catch(() => {});
    console.warn('System clipboard setup failed:', err);
    showOperationError('Не удалось передать изображение в системный буфер. Оно осталось доступно во внутреннем буфере Paint.');
  }
}

async function collectClipboardRowTiles(surface, tileRow, yieldController) {
  const row = surface.tilesByRow.get(tileRow);
  if (!row?.size) return [];
  if (row._orderedTiles) return row._orderedTiles;
  let collected = [];
  for (const tile of row.values()) {
    collected.push(tile);
    if ((collected.length & 255) === 0) {
      const pause = yieldController.checkpoint();
      if (pause) await pause;
    }
  }
  if (collected.length > 1) {
    let target = new Array(collected.length);
    for (let width = 1; width < collected.length; width *= 2) {
      for (let start = 0; start < collected.length; start += width * 2) {
        const middle = Math.min(start + width, collected.length);
        const end = Math.min(start + width * 2, collected.length);
        let left = start;
        let right = middle;
        let output = start;
        while (left < middle && right < end) {
          target[output++] = collected[left].tx <= collected[right].tx ? collected[left++] : collected[right++];
          if ((output & 1023) === 0) {
            const pause = yieldController.checkpoint();
            if (pause) await pause;
          }
        }
        while (left < middle) {
          target[output++] = collected[left++];
          if ((output & 1023) === 0) {
            const pause = yieldController.checkpoint();
            if (pause) await pause;
          }
        }
        while (right < end) {
          target[output++] = collected[right++];
          if ((output & 1023) === 0) {
            const pause = yieldController.checkpoint();
            if (pause) await pause;
          }
        }
      }
      const previous = collected;
      collected = target;
      target = previous;
    }
  }
  row._orderedTiles = collected;
  return collected;
}

async function writeClipboardPngRows(surface, encoder) {
  const yieldController = createCooperativeYieldController();
  const transparentChunk = new Uint8Array(65536);
  const solidChunk = new Uint8Array(65536);
  const filterByte = new Uint8Array([0]);
  const baseColor = surface.baseColor;
  let rowTiles = [];
  let cachedTileRow = -1;
  if (baseColor) {
    for (let offset = 0; offset < solidChunk.length; offset += 4) solidChunk.set(baseColor, offset);
  }
  for (let y = 0; y < surface.height; y++) {
    await encoder.write(filterByte);
    let cursor = 0;
    const tileRow = Math.floor(y / LAYER_TILE_SIZE);
    if (tileRow !== cachedTileRow) {
      rowTiles = await collectClipboardRowTiles(surface, tileRow, yieldController);
      cachedTileRow = tileRow;
    }
    for (const tile of rowTiles) {
      const pause = yieldController.checkpoint();
      if (pause) await pause;
      if (tile.x > cursor) {
        const length = (tile.x - cursor) * 4;
        if (baseColor) await writePngRepeatedPixels(encoder, length, solidChunk);
        else await writePngRepeatedPixels(encoder, length, transparentChunk);
      }
      if (tile.solidColor && tile.solidColor[3] > 0) {
        const segment = new Uint8Array(tile.width * 4);
        for (let x = 0; x < tile.width; x++) segment.set(tile.solidColor, x * 4);
        await encoder.write(segment);
      } else if (tile._canvas) {
        const image = tile._canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, y - tile.y, tile.width, 1);
        await encoder.write(image.data);
      } else {
        await writePngRepeatedPixels(encoder, tile.width * 4, transparentChunk);
      }
      cursor = tile.x + tile.width;
    }
    if (cursor < surface.width) {
      const length = (surface.width - cursor) * 4;
      if (baseColor) await writePngRepeatedPixels(encoder, length, solidChunk);
      else await writePngRepeatedPixels(encoder, length, transparentChunk);
    }
    const pause = yieldController.checkpoint();
    if (pause) await pause;
  }
}

async function writePngRepeatedPixels(encoder, byteLength, chunk) {
  let remaining = byteLength;
  while (remaining > 0) {
    const count = Math.min(remaining, chunk.length);
    await encoder.write(chunk.subarray(0, count));
    remaining -= count;
  }
}

async function layerSurfaceToPngBlob(surface) {
  if (!layerSurfaceIs(surface)) throw new TypeError('Ожидалась разрежённая поверхность для PNG.');
  const parts = [];
  const output = { write: chunk => { parts.push(chunk); } };
  let encoder = null;
  try {
    encoder = await PngStreamExport.createPngEncoder(output, surface.width, surface.height, createCooperativeYieldController());
    await writeClipboardPngRows(surface, encoder);
    await encoder.close();
    return new Blob(parts, { type: 'image/png' });
  } catch (error) {
    try { await encoder?.abort?.(error); } catch (_) {}
    throw error;
  }
}

function createInternalClipboardEntry(surface) {
  return { canvas: null, surface };
}

function createClipboardSurface(bounds) {
  const width = Math.ceil(bounds.w);
  const height = Math.ceil(bounds.h);
  const x = Math.floor(bounds.x);
  const y = Math.floor(bounds.y);
  if (width < 1 || height < 1) throw new RangeError('Область буфера обмена пуста.');
  if (state.floating) {
    const floating = state.floating;
    if (!floating.angle) return copyLayerSurfaceRegion(floating.canvas, { x: 0, y: 0, w: floating.w, h: floating.h });
    const target = createLayerSurface(width, height);
    const context = target.getContext('2d');
    context.translate(-x, -y);
    context.translate(floating.x + floating.w / 2, floating.y + floating.h / 2);
    context.rotate(floating.angle || 0);
    drawLayerSurface(context, floating.canvas, -floating.w / 2, -floating.h / 2);
    return target;
  }
  const layer = activeLayer();
  if (!layer) throw new Error('Активный слой отсутствует.');
  return copyLayerSurfaceRegion(layer.canvas, { x, y, w: width, h: height }, bounds.mask || null);
}

function handleClipboard(cut, e) {
  if (savingProject || hasActiveDocumentGesture() || documentRecoveryRequired) { e.preventDefault(); return; }
  if (fieldFocused()) return;
  if (cut && !state.floating && !state.selection) return;
  try {
    let bounds;
    if (state.floating) {
      const floating = state.floating;
      bounds = floating.angle ? rotatedBounds(floating) : { x: floating.x, y: floating.y, w: floating.w, h: floating.h };
    } else {
      bounds = selectionBounds();
      if (!bounds) return;
    }
    const x = Math.max(0, Math.floor(bounds.x));
    const y = Math.max(0, Math.floor(bounds.y));
    const right = Math.min(state.canvasW, Math.ceil(bounds.x + bounds.w));
    const bottom = Math.min(state.canvasH, Math.ceil(bounds.y + bounds.h));
    if (right <= x || bottom <= y) return;
    const rect = { x, y, w: right - x, h: bottom - y };
    const surface = createClipboardSurface({ ...rect, mask: bounds.mask || null });
    const clipboardEntry = createInternalClipboardEntry(surface);
    internalClipboard = clipboardEntry;
    if (cut) {
      if (state.floating) {
        withDocumentMutation([], () => {
          state.floating = null;
          state.selection = null;
          invalidateComposite(); invalidateFill(); invalidateMaskCaches();
          pushHistory(); updateInfo();
        });
      } else {
        const layer = activeLayer();
        if (layer) {
          const affected = layerSurfaceRegions(layer.canvas, rect);
          withDocumentMutation(affected.map(region => ({ layer, rect: region })), () => {
            for (const region of affected) markLayerDirty(layer, region);
            clearLayerSurfaceRegion(layer.canvas, rect, bounds.mask || null);
            invalidateComposite(); invalidateFill();
            pushHistory();
          });
        }
      }
    }
    setClipboardImage(e, surface);
  } catch (err) {
    console.error('Clipboard operation failed:', err);
    showOperationError('Не удалось выполнить операцию с буфером обмена. Исходное выделение сохранено.');
  }
}

document.addEventListener('copy', e => handleClipboard(false, e));

document.addEventListener('cut', e => handleClipboard(true, e));

function computePastePos(w, h) {
  let px, py;
  if (lastCursorCanvas && lastCursorCanvas.x >= 0 && lastCursorCanvas.y >= 0 && lastCursorCanvas.x < state.canvasW && lastCursorCanvas.y < state.canvasH) {
    px = Math.round(lastCursorCanvas.x); py = Math.round(lastCursorCanvas.y);
  } else {
    px = Math.round((viewW / 2 - state.view.x) / state.view.scale);
    py = Math.round((viewH / 2 - state.view.y) / state.view.scale);
  }
  px = snapGridCoordinate(px);
  py = snapGridCoordinate(py);
  if (isGridSnapActive()) {
    const maxX = Math.max(0, state.canvasW - w);
    const maxY = Math.max(0, state.canvasH - h);
    px = clamp(px, 0, Math.floor(maxX / state.gridSize) * state.gridSize);
    py = clamp(py, 0, Math.floor(maxY / state.gridSize) * state.gridSize);
  } else {
    if (px + w > state.canvasW) px = Math.max(0, state.canvasW - w);
    if (py + h > state.canvasH) py = Math.max(0, state.canvasH - h);
  }
  return { px: Math.max(0, px), py: Math.max(0, py) };
}

function applyPastedImage(src, skipCheck, closeSource = true, loadToken = null) {
  const w = src.width || src.naturalWidth || 0;
  const h = src.height || src.naturalHeight || 0;
  if (!w || !h || savingProject || documentRecoveryRequired) return false;
  if (loadToken) assertDocumentLoadToken(loadToken);
  if (!layerSurfaceIs(src)) {
    try {
      DocumentResourceLimits.assertRasterDimensions(w, h);
    } catch (error) {
      showOperationError(`Не удалось вставить изображение: ${error.message}`);
      if (closeSource) { try { src.close?.(); } catch (_) {} }
      return false;
    }
  }
  if (!skipCheck && (w > state.canvasW || h > state.canvasH)) {
    showPasteConfirm(src, w, h, loadToken);
    return true;
  }
  if (documentRecoveryRequired) return false;
  const apply = () => {
    if (loadToken) assertDocumentLoadToken(loadToken);
    const result = withDocumentTransaction(() => {
    let c;
    if (layerSurfaceIs(src)) c = src;
    else {
      c = createLayerSurface(w, h);
      const ctx = c.getContext('2d');
      if (!ctx) throw new Error('Не удалось создать поверхность вставляемого изображения.');
      ctx.drawImage(src, 0, 0);
    }
    const { px, py } = computePastePos(w, h);
    setTool('arrow');
    state.selection = null;
    state.floating = { canvas: c, x: px, y: py, w, h, angle: 0, layerIndex: state.activeLayerIndex, mask: null };
    state.selection = { type: 'rect', x: px, y: py, w, h };
    invalidateFill();
    pushHistory(); updateInfo(); renderBase();
      return true;
    });
    if (closeSource && !layerSurfaceIs(src) && src.close && typeof src.close === 'function') { try { src.close(); } catch (_) {} }
    return result;
  };
  return runAfterTextCommit(commitInteraction(), apply);
}

async function tryPasteFromBlob(blob) {
  if (!blob) return false;
  if (await commitInteraction() === false || documentRecoveryRequired) return false;
  const loadToken = beginDocumentLoadToken();
  const signature = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  assertDocumentLoadToken(loadToken);
  const dimensions = await readRasterImageDimensions(blob, signature, loadToken.signal);
  if (dimensions) DocumentResourceLimits.assertRasterDimensions(dimensions.width, dimensions.height);
  const bitmap = await createImageBitmap(blob);
  try {
    assertDocumentLoadToken(loadToken);
    const result = applyPastedImage(bitmap, false, false, loadToken);
    if (pendingPaste?.src !== bitmap) bitmap.close();
    return result;
  } catch (error) {
    bitmap.close();
    throw error;
  }
}

async function tryPasteFromDataURL(url) {
  if (!url?.startsWith('data:image/')) return false;
  if (await commitInteraction() === false || documentRecoveryRequired) return false;
  const loadToken = beginDocumentLoadToken();
  const img = new Image();
  await new Promise(res => { img.onload = res; img.onerror = res; img.src = url; });
  assertDocumentLoadToken(loadToken);
  return img.width ? applyPastedImage(img, false, false, loadToken) : false;
}

async function pasteInternalClipboard() {
  const entry = internalClipboard;
  if (!entry) return false;
  if (entry.surface) return applyPastedImage(entry.surface);
  if (entry.blob) return tryPasteFromBlob(entry.blob);
  if (entry.blobPromise) {
    try {
      const blob = await entry.blobPromise;
      return blob ? tryPasteFromBlob(blob) : false;
    } catch (err) {
      if (entry.surface) return applyPastedImage(entry.surface);
      throw err;
    }
  }
  return false;
}

async function processPasteEvent(e) {
  const dt = e.clipboardData;
  let blob = null;
  if (dt?.items) for (const it of dt.items) if (it.kind === 'file') { const f = it.getAsFile(); if (f) { blob = f; break; } }
  if (!blob && dt?.files?.length) blob = dt.files[0];
  if (blob) { if (await tryPasteFromBlob(blob)) return true; }
  if (dt) {
    const html = dt.getData('text/html');
    if (html) {
      const m = html.match(/<img[^>]+src=["']([^"']+)["']/);
      if (m?.[1]?.startsWith('data:image/')) { if (await tryPasteFromDataURL(m[1])) return true; }
    }
    const text = dt.getData('text/plain');
    if (text?.startsWith('data:image/')) { if (await tryPasteFromDataURL(text)) return true; }
    if (text.length) return pastePlainTextIntoTextField(text);
  }
  if (internalClipboard) return pasteInternalClipboard();
  return false;
}

document.addEventListener('paste', e => {
  if (savingProject || hasActiveDocumentGesture() || documentRecoveryRequired) { e.preventDefault(); return; }
  const active = document.activeElement;
  const inRealInput = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable);
  const dt = e.clipboardData;
  let hasImage = false;
  if (dt?.items) for (const it of dt.items) if (it.kind === 'file') { hasImage = true; break; }
  if (!hasImage && dt?.files?.length) hasImage = true;
  const hasText = !!dt?.getData('text/plain')?.length;
  if (!hasImage && !internalClipboard && !hasText) return;
  if (inRealInput && !hasImage) return;
  e.preventDefault();
  if (inRealInput) active.blur();
  processPasteEvent(e).catch(err => {
    if (isDocumentLoadSuperseded(err)) return;
    if (err?.code !== 'RESOURCE_LIMIT_EXCEEDED') {
      console.error('Не удалось вставить изображение из буфера обмена:', err);
    }
    showOperationError(err?.code === 'RESOURCE_LIMIT_EXCEEDED'
      ? err.message
      : isDocumentLoadConflict(err)
        ? 'Вставка изображения отменена, поскольку текущий документ изменился во время подготовки. Все внесённые изменения сохранены.'
        : 'Не удалось вставить изображение из буфера обмена. Исходный документ не изменён.');
  });
}, true);
