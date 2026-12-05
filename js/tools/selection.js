'use strict';

const SELECTION_LIFT_TILE_SIZE = 256;

function selectionLiftCancelledError() {
  const error = new Error('Операция перемещения выделения отменена.');
  error.name = 'AbortError';
  return error;
}

function selectionLiftCheckAbort(shouldAbort) {
  if (shouldAbort?.()) throw selectionLiftCancelledError();
}

function selectionLiftYield() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

function copyPackedMaskBitRange(source, sourceStart, target, targetStart, length) {
  while (length > 0) {
    const sourceOffset = sourceStart & 7;
    const targetOffset = targetStart & 7;
    const take = Math.min(8 - sourceOffset, 8 - targetOffset, length);
    const bits = ((source[sourceStart >>> 3] || 0) >>> sourceOffset) & ((1 << take) - 1);
    target[targetStart >>> 3] |= bits << targetOffset;
    sourceStart += take;
    targetStart += take;
    length -= take;
  }
}

async function buildLocalSelectionMaskAsync(sourceMask, x, y, width, height, shouldAbort = null) {
  const local = createPackedMask(width, height);
  let count = 0;
  const chunkRows = 64;
  if (sourceMask.sparse !== true && sourceMask.packed === true && sourceMask.data && local.data) {
    for (let top = 0; top < height; top += chunkRows) {
      selectionLiftCheckAbort(shouldAbort);
      const rows = Math.min(chunkRows, height - top);
      for (let row = 0; row < rows; row++) {
        const sourceStart = (y + top + row) * sourceMask.w + x;
        const targetStart = (top + row) * width;
        copyPackedMaskBitRange(sourceMask.data, sourceStart, local.data, targetStart, width);
      }
      await selectionLiftYield();
    }
    count = sourceMask.count ?? countMask(local);
  } else if (sourceMask.sparse === true && sourceMask.full === true) {
    count = maskSetRect(local, 0, 0, width, height);
    let excluded = 0;
    for (let top = 0; top < height; top += chunkRows) {
      selectionLiftCheckAbort(shouldAbort);
      const rows = Math.min(chunkRows, height - top);
      forEachMaskRowSpan(sourceMask, x, y + top, width, rows, false, (row, start, end) => {
        maskSetSpan(local, top + row, start, end, false);
        excluded = addMaskCounts(excluded, end - start);
      });
      await selectionLiftYield();
    }
    count = subtractMaskCounts(count, excluded);
  } else {
    for (let top = 0; top < height; top += chunkRows) {
      selectionLiftCheckAbort(shouldAbort);
      const rows = Math.min(chunkRows, height - top);
      forEachMaskRowSpan(sourceMask, x, y + top, width, rows, true, (row, start, end) => {
        maskSetSpan(local, top + row, start, end, true);
        count = addMaskCounts(count, end - start);
      });
      await selectionLiftYield();
    }
  }
  selectionLiftCheckAbort(shouldAbort);
  local.count = sourceMask.count ?? count;
  local.bounds = maskCountIsZero(local.count) ? null : { x: 0, y: 0, w: width, h: height };
  return maskCountIsZero(local.count) ? null : local;
}

function selectionLiftTileKey(tx, ty) {
  return `${tx}:${ty}`;
}

function selectionMaskRangeHasAny(mask, tx, ty, y, left, right) {
  const tileX = tx * SELECTION_LIFT_TILE_SIZE;
  const tileY = ty * SELECTION_LIFT_TILE_SIZE;
  const tileWidth = Math.min(SELECTION_LIFT_TILE_SIZE, mask.w - tileX);
  if (mask.sparse === true) {
    const value = selectionMaskTileValue(mask, tx, ty);
    if (typeof value === 'boolean' || value === undefined) return value === undefined ? mask.full === true : value;
    const start = (y - tileY) * tileWidth + left - tileX;
    let index = start;
    let length = right - left;
    while (length > 0) {
      const offset = index & 7;
      const take = Math.min(8 - offset, length);
      const bits = ((value[index >>> 3] || 0) >>> offset) & ((1 << take) - 1);
      if (bits) return true;
      index += take;
      length -= take;
    }
    return false;
  }
  const start = y * mask.w + left;
  let index = start;
  let length = right - left;
  if (mask.packed === true) {
    while (length > 0) {
      const offset = index & 7;
      const take = Math.min(8 - offset, length);
      const bits = ((mask.data[index >>> 3] || 0) >>> offset) & ((1 << take) - 1);
      if (bits) return true;
      index += take;
      length -= take;
    }
    return false;
  }
  for (let x = left; x < right; x++) if (mask.data?.[start + x - left]) return true;
  return false;
}

function selectionMaskTileHasAny(mask, tx, ty, bounds) {
  const tileX = tx * SELECTION_LIFT_TILE_SIZE;
  const tileY = ty * SELECTION_LIFT_TILE_SIZE;
  const left = Math.max(bounds.x, tileX);
  const top = Math.max(bounds.y, tileY);
  const right = Math.min(bounds.x + bounds.w, tileX + Math.min(SELECTION_LIFT_TILE_SIZE, mask.w - tileX));
  const bottom = Math.min(bounds.y + bounds.h, tileY + Math.min(SELECTION_LIFT_TILE_SIZE, mask.h - tileY));
  for (let y = top; y < bottom; y++) {
    if (selectionMaskRangeHasAny(mask, tx, ty, y, left, right)) return true;
  }
  return false;
}

function collectSelectionLiftTiles(surface, mask, bounds) {
  const tx0 = Math.floor(bounds.x / SELECTION_LIFT_TILE_SIZE);
  const ty0 = Math.floor(bounds.y / SELECTION_LIFT_TILE_SIZE);
  const tx1 = Math.floor((bounds.x + bounds.w - 1) / SELECTION_LIFT_TILE_SIZE);
  const ty1 = Math.floor((bounds.y + bounds.h - 1) / SELECTION_LIFT_TILE_SIZE);
  const tiles = new Map();
  const add = (tx, ty) => {
    if (!Number.isSafeInteger(tx) || !Number.isSafeInteger(ty) || tx < tx0 || tx > tx1 || ty < ty0 || ty > ty1) return;
    const x = tx * SELECTION_LIFT_TILE_SIZE;
    const y = ty * SELECTION_LIFT_TILE_SIZE;
    if (x >= surface.width || y >= surface.height) return;
    if (!surface.baseColor && !surface.getTile(tx, ty, false)) return;
    tiles.set(selectionLiftTileKey(tx, ty), { tx, ty });
  };

  if (mask.sparse === true && mask.full !== true) {
    for (const [key] of mask.tiles) {
      const separator = key.indexOf(':');
      const tx = Number(key.slice(0, separator));
      const ty = Number(key.slice(separator + 1));
      if (selectionMaskTileHasAny(mask, tx, ty, bounds)) add(tx, ty);
    }
  } else if (!surface.baseColor) {
    for (const tile of surface.tileEntries()) {
      if (selectionMaskTileHasAny(mask, tile.tx, tile.ty, bounds)) add(tile.tx, tile.ty);
    }
  } else {
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        if (selectionMaskTileHasAny(mask, tx, ty, bounds)) add(tx, ty);
      }
    }
  }

  return [...tiles.values()].sort((left, right) => left.ty - right.ty || left.tx - right.tx);
}

async function collectFullSelectionTilesAsync(surface, bounds, shouldAbort = null) {
  const tx0 = Math.floor(bounds.x / SELECTION_LIFT_TILE_SIZE);
  const ty0 = Math.floor(bounds.y / SELECTION_LIFT_TILE_SIZE);
  const tx1 = Math.floor((bounds.x + bounds.w - 1) / SELECTION_LIFT_TILE_SIZE);
  const ty1 = Math.floor((bounds.y + bounds.h - 1) / SELECTION_LIFT_TILE_SIZE);
  const tiles = [];
  const copyTiles = [];
  let processed = 0;
  if (surface.baseColor) {
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        selectionLiftCheckAbort(shouldAbort);
        if (tx * SELECTION_LIFT_TILE_SIZE < surface.width && ty * SELECTION_LIFT_TILE_SIZE < surface.height) {
          const coordinates = { tx, ty };
          tiles.push(coordinates);
          if (surface.getTile(tx, ty, false)) copyTiles.push(coordinates);
        }
        if (++processed % 64 === 0) await selectionLiftYield();
      }
    }
  } else {
    for (const tile of surface.tiles.values()) {
      selectionLiftCheckAbort(shouldAbort);
      if (tile.tx >= tx0 && tile.tx <= tx1 && tile.ty >= ty0 && tile.ty <= ty1) {
        const coordinates = { tx: tile.tx, ty: tile.ty };
        tiles.push(coordinates);
        copyTiles.push(coordinates);
      }
      if (++processed % 128 === 0) await selectionLiftYield();
    }
  }
  selectionLiftCheckAbort(shouldAbort);
  return { tiles, copyTiles };
}

function selectionMaskTileValue(mask, tx, ty) {
  if (mask.sparse !== true) return null;
  const value = mask.tiles.get(selectionLiftTileKey(tx, ty));
  return value === undefined ? mask.full === true : value;
}

function selectionMaskByte(mask, tx, ty, localIndex, globalIndex) {
  if (mask.sparse === true) {
    const value = selectionMaskTileValue(mask, tx, ty);
    if (typeof value === 'boolean') return value ? 255 : 0;
    if (value instanceof Uint8Array) return value[localIndex >>> 3] || 0;
    return mask.full === true ? 255 : 0;
  }
  if (mask.packed === true && mask.data) return mask.data[globalIndex >>> 3] || 0;
  return null;
}

function forEachSelectionMaskByteSegment(mask, tx, ty, y, left, right, callback) {
  const tileX = tx * SELECTION_LIFT_TILE_SIZE;
  const tileY = ty * SELECTION_LIFT_TILE_SIZE;
  const tileWidth = Math.min(SELECTION_LIFT_TILE_SIZE, mask.w - tileX);
  let x = left;
  while (x < right) {
    const localX = x - tileX;
    const localY = y - tileY;
    const localIndex = localY * tileWidth + localX;
    const globalIndex = mask.sparse === true ? 0 : y * mask.w + x;
    const bitOffset = (mask.sparse === true ? localIndex : globalIndex) & 7;
    const take = Math.min(8 - bitOffset, right - x);
    const byte = selectionMaskByte(mask, tx, ty, localIndex, globalIndex);
    if (byte === null) {
      for (let offset = 0; offset < take; offset++) {
        if (!!mask.data?.[globalIndex + offset]) callback(x + offset, 1);
      }
    } else {
      const bits = (byte >>> bitOffset) & ((1 << take) - 1);
      if (bits) callback(x, take, bits, bitOffset);
    }
    x += take;
  }
}

function copySelectionMaskPixels(sourceImage, targetImage, mask, tx, ty, tileX, tileY, x, y, width, height) {
  let copied = false;
  for (let row = 0; row < height; row++) {
    const globalY = y + row;
    const sourceRow = (globalY - tileY) * sourceImage.width;
    const targetRow = row * width;
    forEachSelectionMaskByteSegment(mask, tx, ty, globalY, x, x + width, (globalX, take, bits) => {
      const sourceOffset = (sourceRow + globalX - tileX) * 4;
      const targetOffset = (targetRow + globalX - x) * 4;
      if (take === 1 && bits === undefined) {
        targetImage.data.set(sourceImage.data.subarray(sourceOffset, sourceOffset + 4), targetOffset);
        copied = true;
        return;
      }
      const selected = bits >>> 0;
      const full = (1 << take) - 1;
      if (selected === full) {
        const byteLength = take * 4;
        targetImage.data.set(sourceImage.data.subarray(sourceOffset, sourceOffset + byteLength), targetOffset);
        copied = true;
        return;
      }
      for (let bit = 0; bit < take; bit++) {
        if (!(selected & (1 << bit))) continue;
        const src = sourceOffset + bit * 4;
        const dst = targetOffset + bit * 4;
        targetImage.data[dst] = sourceImage.data[src];
        targetImage.data[dst + 1] = sourceImage.data[src + 1];
        targetImage.data[dst + 2] = sourceImage.data[src + 2];
        targetImage.data[dst + 3] = sourceImage.data[src + 3];
        copied = true;
      }
    });
  }
  return copied;
}

function clearSelectionMaskPixels(image, mask, tx, ty, tileX, tileY, x, y, width, height) {
  let changed = false;
  for (let row = 0; row < height; row++) {
    const globalY = y + row;
    const rowStart = (globalY - tileY) * image.width;
    forEachSelectionMaskByteSegment(mask, tx, ty, globalY, x, x + width, (globalX, take, bits) => {
      const offset = (rowStart + globalX - tileX) * 4;
      if (take === 1 && bits === undefined) {
        if (image.data[offset] || image.data[offset + 1] || image.data[offset + 2] || image.data[offset + 3]) changed = true;
        image.data.fill(0, offset, offset + 4);
        return;
      }
      const full = (1 << take) - 1;
      if (bits === full) {
        const end = offset + take * 4;
        for (let index = offset; index < end; index += 4) {
          if (image.data[index] || image.data[index + 1] || image.data[index + 2] || image.data[index + 3]) {
            changed = true;
            break;
          }
        }
        image.data.fill(0, offset, end);
        return;
      }
      for (let bit = 0; bit < take; bit++) {
        if (!(bits & (1 << bit))) continue;
        const pixel = offset + bit * 4;
        if (image.data[pixel] || image.data[pixel + 1] || image.data[pixel + 2] || image.data[pixel + 3]) changed = true;
        image.data.fill(0, pixel, pixel + 4);
      }
    });
  }
  return changed;
}

async function copyMaskedLayerSurfaceRegionAsync(source, rect, mask, tiles, shouldAbort = null) {
  const target = createLayerSurface(rect.w, rect.h);
  const targetContext = target.getContext('2d');
  const fullMask = mask.sparse === true && mask.full === true;
  if (fullMask && source.baseColor) target.setBaseColor(source.baseColor, false);
  let processed = 0;
  for (const coordinates of tiles) {
    selectionLiftCheckAbort(shouldAbort);
    const { tx, ty } = coordinates;
    const sourceTile = source.getTile(tx, ty, false);
    if (fullMask && source.baseColor && !sourceTile) {
      if (++processed % 4 === 0) await selectionLiftYield();
      continue;
    }
    const sourceImage = source.readTile(tx, ty);
    if (!sourceImage) continue;
    const tileX = tx * SELECTION_LIFT_TILE_SIZE;
    const tileY = ty * SELECTION_LIFT_TILE_SIZE;
    const x = Math.max(rect.x, tileX);
    const y = Math.max(rect.y, tileY);
    const right = Math.min(rect.x + rect.w, tileX + sourceImage.width);
    const bottom = Math.min(rect.y + rect.h, tileY + sourceImage.height);
    const width = right - x;
    const height = bottom - y;
    if (width <= 0 || height <= 0) continue;
    const image = targetContext.createImageData(width, height);
    let copied;
    if (fullMask) {
      const sourceX = x - tileX;
      const sourceY = y - tileY;
      for (let row = 0; row < height; row++) {
        const sourceStart = ((sourceY + row) * sourceImage.width + sourceX) * 4;
        image.data.set(sourceImage.data.subarray(sourceStart, sourceStart + width * 4), row * width * 4);
      }
      copied = true;
    } else {
      copied = copySelectionMaskPixels(sourceImage, image, mask, tx, ty, tileX, tileY, x, y, width, height);
    }
    if (copied) targetContext.putImageData(image, x - rect.x, y - rect.y);
    if (++processed % 4 === 0) await selectionLiftYield();
  }
  selectionLiftCheckAbort(shouldAbort);
  return target;
}

async function clearMaskedLayerSurfaceRegionAsync(surface, rect, mask, tiles, shouldAbort = null) {
  let processed = 0;
  let changed = false;
  for (const coordinates of tiles) {
    selectionLiftCheckAbort(shouldAbort);
    const { tx, ty } = coordinates;
    const image = surface.readTile(tx, ty);
    if (!image) continue;
    const tileX = tx * SELECTION_LIFT_TILE_SIZE;
    const tileY = ty * SELECTION_LIFT_TILE_SIZE;
    const x = Math.max(rect.x, tileX);
    const y = Math.max(rect.y, tileY);
    const right = Math.min(rect.x + rect.w, tileX + image.width);
    const bottom = Math.min(rect.y + rect.h, tileY + image.height);
    const width = right - x;
    const height = bottom - y;
    if (width <= 0 || height <= 0) continue;
    const existing = surface.getTile(tx, ty, false);
    const fullMask = mask.sparse === true && mask.full === true;
    const coversWholeTile = x === tileX && y === tileY && width === image.width && height === image.height;
    if (fullMask && coversWholeTile) {
      if (surface.baseColor) {
        surface.setSolidTile(tx, ty, [0, 0, 0, 0], false);
        changed = true;
      } else if (existing) {
        surface.removeTile(tx, ty);
        changed = true;
      }
    } else {
      const tileChanged = clearSelectionMaskPixels(image, mask, tx, ty, tileX, tileY, x, y, width, height);
      if (tileChanged) {
        const words = new Uint32Array(image.data.buffer, image.data.byteOffset, image.data.byteLength / 4);
        let hasPixels = false;
        for (let index = 0; index < words.length; index++) {
          if (words[index] !== 0) {
            hasPixels = true;
            break;
          }
        }
        if (!hasPixels) {
          if (surface.baseColor) surface.setSolidTile(tx, ty, [0, 0, 0, 0], false);
          else if (existing) surface.removeTile(tx, ty);
        } else {
          const tile = existing || surface.getTile(tx, ty, true);
          const context = tile.canvas.getContext('2d');
          context.putImageData(image, 0, 0);
          tile.solidColor = null;
        }
        changed = true;
      }
    }
    if (++processed % 4 === 0) await selectionLiftYield();
  }
  selectionLiftCheckAbort(shouldAbort);
  if (changed) surface.touch();
}

async function liftMaskSelectionAsync(selection, layer, shouldAbort = null, options = {}) {
  const bounds = getMaskBounds(selection);
  if (!bounds) return false;
  if (![bounds.x, bounds.y, bounds.w, bounds.h].every(Number.isSafeInteger) || bounds.w <= 0 || bounds.h <= 0) return false;
  const externalTransaction = options.transaction || null;
  let transaction = externalTransaction;
  let floatingCanvas = null;
  let mutationStarted = false;
  try {
    const localMask = await buildLocalSelectionMaskAsync(selection, bounds.x, bounds.y, bounds.w, bounds.h, shouldAbort);
    if (!localMask) return false;
    const tiles = collectSelectionLiftTiles(layer.canvas, selection, bounds);
    floatingCanvas = await copyMaskedLayerSurfaceRegionAsync(layer.canvas, bounds, selection, tiles, shouldAbort);
    selectionLiftCheckAbort(shouldAbort);
    if (!transaction) transaction = beginDocumentMutation();
    await transaction.captureTilesAsync(layer, tiles, shouldAbort, 4);
    selectionLiftCheckAbort(shouldAbort);
    runDocumentMutation(transaction, () => transaction.markLayerDirty(layer, bounds));
    mutationStarted = true;
    await clearMaskedLayerSurfaceRegionAsync(layer.canvas, bounds, selection, tiles, shouldAbort);
    selectionLiftCheckAbort(shouldAbort);
    state.floating = {
      canvas: floatingCanvas,
      x: bounds.x,
      y: bounds.y,
      w: bounds.w,
      h: bounds.h,
      angle: 0,
      layerIndex: state.activeLayerIndex,
      mask: localMask,
    };
    state.selection = { type: 'rect', ...bounds };
    invalidateComposite();
    invalidateFill();
    invalidateMaskCaches();
    if (options.recordHistory !== false) runDocumentMutation(transaction, () => pushHistory());
    if (!externalTransaction) transaction.commit();
    updateInfo();
    renderBase();
    return true;
  } catch (error) {
    if (!externalTransaction && transaction && !transaction.settled) {
      const restored = transaction.rollback();
      if (!restored) throw new Error('Не удалось восстановить документ после отмены перемещения выделения.', { cause: error });
    }
    if (externalTransaction) throw error;
    if (error?.name === 'AbortError') return false;
    if (mutationStarted) {
      invalidateComposite();
      invalidateMaskCaches();
    }
    console.error('Не удалось переместить выделение:', error);
    showOperationError('Не удалось переместить выделение. Исходные пиксели и история восстановлены.');
    return false;
  }
}

async function liftRectSelectionAsync(selection, layer, shouldAbort = null, options = {}) {
  const x = Math.max(0, Math.floor(selection.x));
  const y = Math.max(0, Math.floor(selection.y));
  const right = Math.min(state.canvasW, Math.ceil(selection.x + selection.w));
  const bottom = Math.min(state.canvasH, Math.ceil(selection.y + selection.h));
  const bounds = { x, y, w: right - x, h: bottom - y };
  if (![bounds.x, bounds.y, bounds.w, bounds.h].every(Number.isSafeInteger) || bounds.w <= 0 || bounds.h <= 0) return false;
  const fullMask = {
    w: state.canvasW,
    h: state.canvasH,
    sparse: true,
    full: true,
    tiles: new Map(),
  };
  const externalTransaction = options.transaction || null;
  let transaction = externalTransaction;
  let mutationStarted = false;
  try {
    const { tiles, copyTiles } = await collectFullSelectionTilesAsync(layer.canvas, bounds, shouldAbort);
    const floatingCanvas = await copyMaskedLayerSurfaceRegionAsync(layer.canvas, bounds, fullMask, copyTiles, shouldAbort);
    selectionLiftCheckAbort(shouldAbort);
    if (!transaction) transaction = beginDocumentMutation();
    await transaction.captureTilesAsync(layer, tiles, shouldAbort, 4);
    selectionLiftCheckAbort(shouldAbort);
    runDocumentMutation(transaction, () => transaction.markLayerDirty(layer, bounds));
    mutationStarted = true;
    await clearMaskedLayerSurfaceRegionAsync(layer.canvas, bounds, fullMask, tiles, shouldAbort);
    selectionLiftCheckAbort(shouldAbort);
    state.floating = {
      canvas: floatingCanvas,
      x: bounds.x,
      y: bounds.y,
      w: bounds.w,
      h: bounds.h,
      angle: 0,
      layerIndex: state.activeLayerIndex,
      mask: null,
    };
    state.selection = { type: 'rect', ...bounds };
    invalidateComposite();
    invalidateFill();
    invalidateMaskCaches();
    if (options.recordHistory !== false) runDocumentMutation(transaction, () => pushHistory());
    if (!externalTransaction) transaction.commit();
    updateInfo();
    renderBase();
    return true;
  } catch (error) {
    if (!externalTransaction && transaction && !transaction.settled) {
      const restored = transaction.rollback();
      if (!restored) throw new Error('Не удалось восстановить документ после отмены перемещения выделения.', { cause: error });
    }
    if (externalTransaction) throw error;
    if (error?.name === 'AbortError') return false;
    if (mutationStarted) {
      invalidateComposite();
      invalidateMaskCaches();
    }
    console.error('Не удалось переместить выделение:', error);
    showOperationError('Не удалось переместить выделение. Исходные пиксели и история восстановлены.');
    return false;
  }
}

async function liftSelectionAsync(options = {}) {
  if (!state.selection) return false;
  const layer = activeLayer();
  if (!layer || !layerSurfaceIs(layer.canvas)) return false;
  if (state.selection.type === 'rect') return liftRectSelectionAsync(state.selection, layer, options.shouldAbort || null, options);
  return liftMaskSelectionAsync(state.selection, layer, options.shouldAbort || null, options);
}

function commitFloating(suppressHistory = false) {
  if (!state.floating) return true;
  const floating = state.floating;
  const layer = state.layers[floating.layerIndex];
  if (!layer) {
    showOperationError('Не удалось найти исходный слой плавающего выделения.');
    return false;
  }
  const bounds = floating.angle ? rotatedBounds(floating) : { x: floating.x, y: floating.y, w: floating.w, h: floating.h };
  const regions = [{ layer, rect: bounds }];
  const apply = () => {
    if (layer) {
      const ctx = layer.canvas.getContext('2d');
      if (!ctx) throw new Error('Не удалось получить контекст слоя для фиксации выделения.');
      markLayerDirty(layer, bounds);
      ctx.save();
      try {
        ctx.translate(floating.x + floating.w / 2, floating.y + floating.h / 2);
        ctx.rotate(floating.angle || 0);
        ctx.drawImage(floating.canvas, -floating.w / 2, -floating.h / 2);
      } finally {
        ctx.restore();
      }
    }
    state.floating = null;
    state.selection = null;
    invalidateComposite();
    invalidateMaskCaches();
    invalidateFill();
    if (!suppressHistory) pushHistory();
    updateInfo();
  };

  try {
    if (activeDocumentMutation) apply();
    else withDocumentMutation(regions, apply);
    return true;
  } catch (err) {
    console.error('Не удалось зафиксировать плавающее выделение:', err);
    showOperationError('Не удалось зафиксировать выделение. Пиксели и история восстановлены.');
    return false;
  }
}


function cropToSelection() {
  if (savingProject || documentRecoveryRequired || hasActiveDocumentGesture()) return false;
  if (!state.floating && !state.selection) return false;
  const floating = state.floating;
  let bounds;
  if (floating) bounds = floating.angle ? rotatedBounds(floating) : { x: floating.x, y: floating.y, w: floating.w, h: floating.h };
  else {
    bounds = selectionBounds();
    if (!bounds) return false;
  }
  let x = Math.max(0, Math.floor(bounds.x));
  let y = Math.max(0, Math.floor(bounds.y));
  let x2 = Math.min(state.canvasW, Math.ceil(bounds.x + bounds.w));
  let y2 = Math.min(state.canvasH, Math.ceil(bounds.y + bounds.h));
  if (isGridSnapActive()) {
    const step = state.gridSize;
    x = Math.max(0, Math.floor(x / step) * step);
    y = Math.max(0, Math.floor(y / step) * step);
    x2 = Math.min(state.canvasW, Math.ceil(x2 / step) * step);
    y2 = Math.min(state.canvasH, Math.ceil(y2 / step) * step);
  }
  if (x2 <= x || y2 <= y) return false;
  const w = x2 - x, h = y2 - y;
  let nextLayers, nextSnapshot;
  try {
    nextLayers = state.layers.map((layer, index) => {
      const canvas = createLayerSurface(w, h);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Не удалось создать слой для обрезки.');
      drawLayerSurface(ctx, layer.canvas, -x, -y);
      if (floating && index === floating.layerIndex) {
        ctx.save();
        try {
          ctx.translate(floating.x + floating.w / 2 - x, floating.y + floating.h / 2 - y);
          ctx.rotate(floating.angle || 0);
          ctx.drawImage(floating.canvas, -floating.w / 2, -floating.h / 2);
        } finally {
          ctx.restore();
        }
      }
      return { ...layer, canvas };
    });
    nextSnapshot = documentSnapshot(nextLayers, w, h, state.activeLayerIndex, null, null);
    withDocumentMutation([], () => {
      state.layers = nextLayers;
      state.canvasW = w;
      state.canvasH = h;
      state.selection = null;
      state.floating = null;
      invalidateMaskCaches();
      invalidateComposite();
      invalidateFill();
      pushPreparedHistory(nextSnapshot);
    });
  } catch (err) {
    console.error('Crop failed before commit:', err);
    showOperationError('Не удалось обрезать холст. Исходный документ и выделение сохранены.');
    return false;
  }

  updateLayerList();
  updateInfo();
  renderBase();
  return true;
}
