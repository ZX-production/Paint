'use strict';

function pixelTransferBudgetBytes() {
  const deviceMemory = Number(navigator.deviceMemory);
  const heapLimit = Number(performance.memory?.jsHeapSizeLimit);
  const deviceBudget = Number.isFinite(deviceMemory) && deviceMemory > 0 ? deviceMemory * 8 * 1024 * 1024 : 32 * 1024 * 1024;
  const heapBudget = Number.isFinite(heapLimit) && heapLimit > 0 ? heapLimit * 0.06 : 32 * 1024 * 1024;
  return Math.max(4 * 1024 * 1024, Math.min(64 * 1024 * 1024, deviceBudget, heapBudget));
}

function shouldUseContiguousPixelBuffer(width, height) {
  return Number.isSafeInteger(width * height * 4) && width * height * 4 <= pixelTransferBudgetBytes();
}

function yieldPixelTask() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

const PIXEL_TASK_SLICE_BUDGET_MS = 8;

function pixelTaskNow() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function createPixelTaskSlicer(operation) {
  let sliceStartedAt = pixelTaskNow();
  return () => {
    operation?.throwIfCancelled();
    if (pixelTaskNow() - sliceStartedAt < PIXEL_TASK_SLICE_BUDGET_MS) return null;
    return yieldPixelTask().then(() => {
      operation?.throwIfCancelled();
      sliceStartedAt = pixelTaskNow();
    });
  };
}

let activePixelOperation = null;
let activePixelOperationCancel = null;
let pendingColorFillReapplyButton = null;
let colorFillReapplyQueueActive = false;
let wandOperationSequence = 0;

class PixelOperationError extends Error {
  constructor(message, code = 'PROCESSING') {
    super(message);
    this.name = 'PixelOperationError';
    this.code = code;
  }
}

function createPixelAbortError() {
  const error = new Error('Pixel operation cancelled.');
  error.name = 'AbortError';
  error.code = 'ABORT';
  return error;
}

function isPixelAbortError(error) {
  return error?.name === 'AbortError' || error?.code === 'ABORT';
}

function beginPixelOperation(kind = 'pixel') {
  if (activePixelOperation || pixelOperationPending) throw new PixelOperationError('Another pixel operation is already active.', 'BUSY');
  const operation = {
    kind,
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
    throwIfCancelled() {
      if (this.cancelled) throw createPixelAbortError();
    },
  };
  activePixelOperation = operation;
  activePixelOperationCancel = () => operation.cancel();
  pixelOperationPending = true;
  return operation;
}

function endPixelOperation(operation) {
  if (!operation || activePixelOperation !== operation) return;
  activePixelOperation = null;
  activePixelOperationCancel = null;
  pixelOperationPending = false;
  if (pendingColorFillReapplyButton !== null) queueMicrotask(() => { void drainColorFillReapplyQueue(); });
}

function queueColorFillReapply(btn) {
  if (btn !== 0 && btn !== 2) return;
  pendingColorFillReapplyButton = btn;
  if (!pixelOperationPending) void drainColorFillReapplyQueue();
}

async function drainColorFillReapplyQueue() {
  if (colorFillReapplyQueueActive || pixelOperationPending) return;
  colorFillReapplyQueueActive = true;
  try {
    while (pendingColorFillReapplyButton !== null && !pixelOperationPending) {
      const btn = pendingColorFillReapplyButton;
      pendingColorFillReapplyButton = null;
      if (savingProject || documentRecoveryRequired || state.tool !== 'colors' || !state.lastFill || state.lastFill.btn !== btn) continue;
      try {
        await reapplyFill(btn, { allowColorUpdates: true });
      } catch (error) {
        if (!isPixelAbortError(error)) {
          console.error('Не удалось применить последнее изменение цвета к заливке:', error);
          showOperationError('Не удалось обновить заливку. Предыдущее изображение и история сохранены.');
        }
      }
    }
  } finally {
    colorFillReapplyQueueActive = false;
    if (pendingColorFillReapplyButton !== null && !pixelOperationPending) {
      queueMicrotask(() => { void drainColorFillReapplyQueue(); });
    }
  }
}

function cancelActivePixelOperation() {
  if (!activePixelOperationCancel) return false;
  if (activePixelOperation?.kind === 'fill-reapply-color') pendingColorFillReapplyButton = null;
  activePixelOperationCancel();
  return true;
}

window.addEventListener('pagehide', () => {
  if (activePixelOperation) activePixelOperation.cancel();
});

window.addEventListener('pageshow', () => {
  if (activePixelOperation?.cancelled) endPixelOperation(activePixelOperation);
});

async function computeLayerFloodMask(layer, seedX, seedY, tolerance, clip, operation, fallbackSource = null) {
  operation.throwIfCancelled();
  const result = await PixelCore.floodMaskAsync(
    fallbackSource || layer.canvas,
    seedX,
    seedY,
    tolerance,
    clip,
    layer.canvas.width,
    layer.canvas.height,
    0,
    0,
    { shouldAbort: () => operation.cancelled, yieldEvery: 512, yieldEveryTiles: 8, sliceBudgetMs: PIXEL_TASK_SLICE_BUDGET_MS }
  );
  operation.throwIfCancelled();
  return result;
}

function selectionMaskBounds(selection) {
  if (!selection) return null;
  if (selection.type === 'rect') {
    const x = Math.max(0, Math.floor(selection.x));
    const y = Math.max(0, Math.floor(selection.y));
    const right = Math.min(state.canvasW, Math.ceil(selection.x + selection.w));
    const bottom = Math.min(state.canvasH, Math.ceil(selection.y + selection.h));
    return right > x && bottom > y ? { x, y, w: right - x, h: bottom - y } : null;
  }
  return getMaskBounds(selection);
}

function maskCountsEqual(left, right) {
  try { return BigInt(left?.count ?? 0) === BigInt(right?.count ?? 0); }
  catch (_) { return false; }
}

function maskBoundsEqual(left, right) {
  if (!left || !right) return left === right;
  return left.x === right.x && left.y === right.y && left.w === right.w && left.h === right.h;
}

function maskStorageValuesEqual(left, right) {
  if (left === right) return true;
  if (left instanceof Uint8Array && right instanceof Uint8Array) {
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++) if (left[index] !== right[index]) return false;
    return true;
  }
  return left === right;
}

function selectionMaskDataEqual(left, right) {
  if (!left || !right || left.w !== right.w || left.h !== right.h ||
      !maskCountsEqual(left, right) || !maskBoundsEqual(left.bounds, right.bounds)) return false;
  if (left.sparse === true && right.sparse === true) {
    if (left.full !== right.full || left.tiles.size !== right.tiles.size) return false;
    for (const [key, value] of left.tiles) {
      if (!right.tiles.has(key) || !maskStorageValuesEqual(value, right.tiles.get(key))) return false;
    }
    return true;
  }
  const leftData = left.data || (ArrayBuffer.isView(left) ? left : null);
  const rightData = right.data || (ArrayBuffer.isView(right) ? right : null);
  if (leftData && rightData && left.packed === right.packed && leftData.length === rightData.length) {
    return maskStorageValuesEqual(leftData, rightData);
  }
  const bounds = left.bounds || getMaskBounds(left);
  if (!bounds) return true;
  const area = bounds.w * bounds.h;
  if (!Number.isSafeInteger(area) || area > 1_000_000) return false;
  for (let y = bounds.y; y < bounds.y + bounds.h; y++) {
    for (let x = bounds.x; x < bounds.x + bounds.w; x++) {
      if (maskHasAt(left, x, y) !== maskHasAt(right, x, y)) return false;
    }
  }
  return true;
}

function selectionEquals(left, right) {
  if (left === right) return true;
  if (!left || !right) return left === right;
  if (left.type === 'rect' && right.type === 'rect') {
    return left.x === right.x && left.y === right.y && left.w === right.w && left.h === right.h;
  }
  if (left.type === 'rect' || right.type === 'rect') {
    const rect = left.type === 'rect' ? left : right;
    const mask = left.type === 'rect' ? right : left;
    if (!Number.isSafeInteger(rect.x) || !Number.isSafeInteger(rect.y) ||
        !Number.isSafeInteger(rect.w) || !Number.isSafeInteger(rect.h) || rect.w <= 0 || rect.h <= 0) return false;
    const clipped = selectionMaskBounds(rect);
    const maskBounds = selectionMaskBounds(mask);
    if (!maskBounds || !maskBoundsEqual(clipped, maskBounds)) return false;
    try { return BigInt(mask.count ?? 0) === BigInt(rect.w) * BigInt(rect.h); }
    catch (_) { return false; }
  }
  return selectionMaskDataEqual(left, right);
}

const WAND_SELECTION_TILE_SIZE = 256;
const WAND_COMBINE_SLICE_BUDGET_MS = PIXEL_TASK_SLICE_BUDGET_MS;

function addWandTileCandidate(keys, tx, ty, tileColumns, tileRows) {
  if (!Number.isSafeInteger(tx) || !Number.isSafeInteger(ty) || tx < 0 || ty < 0 || tx >= tileColumns || ty >= tileRows) return;
  keys.add(`${tx}:${ty}`);
}

function wandMaskHasFullDefault(mask, width, height) {
  if (!mask || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) return false;
  if (mask.type === 'rect') {
    if (![mask.x, mask.y, mask.w, mask.h].every(Number.isFinite) || mask.w <= 0 || mask.h <= 0) return false;
    return Math.ceil(mask.x) <= 0 && Math.ceil(mask.y) <= 0 &&
      Math.ceil(mask.x + mask.w) >= width && Math.ceil(mask.y + mask.h) >= height;
  }
  // Mask tile indices and dense bit positions are document-relative. Never
  // interpret a mask from another document size as a full-default mask.
  if (mask.w !== width || mask.h !== height) return false;
  if (mask.sparse === true) return mask.full === true && mask.tiles instanceof Map;
  if (mask.count === undefined || mask.count === null) return false;
  try { return BigInt(mask.count) === BigInt(width) * BigInt(height); }
  catch (_) { return false; }
}

function wandSelectionIsCompletelyFull(selection, width, height) {
  if (wandMaskHasFullDefault(selection, width, height)) {
    if (selection.type === 'rect') return true;
    // A full-default sparse mask can still contain explicit exclusions.
    // Ctrl+A's canonical sparse representation has no overrides at all.
    if (selection.sparse === true) return selection.tiles.size === 0;
    return true;
  }
  return false;
}

async function addWandLinearTileSpan(keys, start, end, width, tileColumns, tileRows, operation) {
  while (start < end) {
    operation.throwIfCancelled();
    const y = Math.floor(start / width);
    const x = start - y * width;
    const tx = Math.floor(x / WAND_SELECTION_TILE_SIZE);
    const ty = Math.floor(y / WAND_SELECTION_TILE_SIZE);
    const tileRight = Math.min(width, (tx + 1) * WAND_SELECTION_TILE_SIZE);
    const rowEnd = Math.min(end, (y + 1) * width, y * width + tileRight);
    addWandTileCandidate(keys, tx, ty, tileColumns, tileRows);
    start = rowEnd;
  }
}

async function collectWandMaskTileCandidates(mask, keys, width, height, operation) {
  if (!mask) return;
  const tileColumns = Math.ceil(width / WAND_SELECTION_TILE_SIZE);
  const tileRows = Math.ceil(height / WAND_SELECTION_TILE_SIZE);
  if (mask.type === 'rect') {
    // A full-canvas rectangle is the implicit selected background. Its tiles
    // are not candidates; only the other operand's exceptional tiles matter.
    if (wandMaskHasFullDefault(mask, width, height)) return;
    const left = Math.max(0, Math.ceil(mask.x));
    const top = Math.max(0, Math.ceil(mask.y));
    const right = Math.min(width, Math.ceil(mask.x + mask.w));
    const bottom = Math.min(height, Math.ceil(mask.y + mask.h));
    if (right <= left || bottom <= top) return;
    const tx0 = Math.floor(left / WAND_SELECTION_TILE_SIZE);
    const ty0 = Math.floor(top / WAND_SELECTION_TILE_SIZE);
    const tx1 = Math.floor((right - 1) / WAND_SELECTION_TILE_SIZE);
    const ty1 = Math.floor((bottom - 1) / WAND_SELECTION_TILE_SIZE);
    let processed = 0;
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        addWandTileCandidate(keys, tx, ty, tileColumns, tileRows);
        if (++processed >= 2048) {
          processed = 0;
          await yieldPixelTask();
          operation.throwIfCancelled();
        }
      }
    }
    return;
  }

  if (mask.sparse === true) {
    let processed = 0;
    for (const key of mask.tiles.keys()) {
      const separator = key.indexOf(':');
      if (separator <= 0) continue;
      const tx = Number(key.slice(0, separator));
      const ty = Number(key.slice(separator + 1));
      addWandTileCandidate(keys, tx, ty, tileColumns, tileRows);
      if (++processed >= 4096) {
        processed = 0;
        await yieldPixelTask();
        operation.throwIfCancelled();
      }
    }
    return;
  }

  const data = ArrayBuffer.isView(mask) ? mask : mask.data;
  if (!data) return;
  const packed = !ArrayBuffer.isView(mask) && mask.packed === true;
  const pixels = width * height;
  if (!Number.isSafeInteger(pixels)) throw new RangeError('Selection dimensions exceed the supported index range.');
  if (mask.count === 0) return;
  // A dense mask whose exact selected-pixel count equals the document area
  // has no exceptional tiles. Its full selection is represented by the
  // implicit default instead of enumerating every tile.
  if (wandMaskHasFullDefault(mask, width, height)) return;
  if (packed) {
    const byteCount = Math.min(data.length, Math.ceil(pixels / 8));
    for (let byteIndex = 0; byteIndex < byteCount; byteIndex++) {
      let value = data[byteIndex];
      if (value === 0) continue;
      const start = byteIndex * 8;
      const end = Math.min(pixels, start + 8);
      if (value === 255) {
        await addWandLinearTileSpan(keys, start, end, width, tileColumns, tileRows, operation);
      } else {
        while (value) {
          const bit = 31 - Math.clz32(value & -value);
          const index = start + bit;
          if (index < end) {
            const y = Math.floor(index / width);
            const x = index - y * width;
            addWandTileCandidate(keys, Math.floor(x / WAND_SELECTION_TILE_SIZE), Math.floor(y / WAND_SELECTION_TILE_SIZE), tileColumns, tileRows);
          }
          value &= value - 1;
        }
      }
      if ((byteIndex & 0x3ffff) === 0x3ffff) {
        await yieldPixelTask();
        operation.throwIfCancelled();
      }
    }
    return;
  }

  const limit = Math.min(data.length, pixels);
  for (let index = 0; index < limit; index++) {
    if (data[index] === 1) {
      const y = Math.floor(index / width);
      const x = index - y * width;
      addWandTileCandidate(keys, Math.floor(x / WAND_SELECTION_TILE_SIZE), Math.floor(y / WAND_SELECTION_TILE_SIZE), tileColumns, tileRows);
    }
    if ((index & 0xffff) === 0xffff) {
      await yieldPixelTask();
      operation.throwIfCancelled();
    }
  }
}

function readWandMaskTile(mask, tx, ty, tileWidth, tileHeight, canvasWidth) {
  if (!mask) return false;
  const tileX = tx * WAND_SELECTION_TILE_SIZE;
  const tileY = ty * WAND_SELECTION_TILE_SIZE;
  const pixels = tileWidth * tileHeight;
  if (mask.type === 'rect') {
    const left = Math.max(tileX, Math.ceil(mask.x));
    const top = Math.max(tileY, Math.ceil(mask.y));
    const right = Math.min(tileX + tileWidth, Math.ceil(mask.x + mask.w));
    const bottom = Math.min(tileY + tileHeight, Math.ceil(mask.y + mask.h));
    if (right <= left || bottom <= top) return false;
    if (left === tileX && top === tileY && right === tileX + tileWidth && bottom === tileY + tileHeight) return true;
    const bits = new Uint8Array(Math.ceil(pixels / 8));
    for (let y = top; y < bottom; y++) {
      const localStart = (y - tileY) * tileWidth + left - tileX;
      setPackedMaskDataRange(bits, localStart, localStart + right - left, true);
    }
    return bits;
  }
  if (mask.sparse === true) {
    const value = mask.tiles.get(`${tx}:${ty}`);
    if (value === undefined) return mask.full === true;
    if (typeof value === 'boolean') return value;
    return value;
  }

  const source = ArrayBuffer.isView(mask) ? mask : mask.data;
  if (!source) return false;
  if (wandMaskHasFullDefault(mask, mask.w, mask.h)) return true;
  const packed = !ArrayBuffer.isView(mask) && mask.packed === true;
  const bits = new Uint8Array(Math.ceil(pixels / 8));
  for (let y = 0; y < tileHeight; y++) {
    const globalRow = (tileY + y) * canvasWidth + tileX;
    const localRow = y * tileWidth;
    for (let x = 0; x < tileWidth; x++) {
      const index = globalRow + x;
      const selected = packed
        ? !!(source[index >>> 3] & (1 << (index & 7)))
        : source[index] === 1;
      if (selected) {
        const localIndex = localRow + x;
        bits[localIndex >>> 3] |= 1 << (localIndex & 7);
      }
    }
  }
  return bits;
}

function cloneWandTileBits(value) {
  return value instanceof Uint8Array ? value.slice() : value;
}

function combineWandTileBits(left, right, mode, pixelCount) {
  if (mode === 'add') {
    if (left === true || right === true) return true;
    if (left === false) return cloneWandTileBits(right);
    if (right === false) return cloneWandTileBits(left);
  } else if (mode === 'subtract') {
    if (left === false || right === true) return false;
    if (right === false) return cloneWandTileBits(left);
    if (left === true) {
      const result = right.slice();
      for (let index = 0; index < result.length; index++) result[index] = ~result[index];
      const remainder = pixelCount & 7;
      if (remainder) result[result.length - 1] &= (1 << remainder) - 1;
      return result;
    }
  } else {
    if (left === false || right === false) return false;
    if (left === true) return cloneWandTileBits(right);
    if (right === true) return cloneWandTileBits(left);
  }

  const length = Math.ceil(pixelCount / 8);
  const result = new Uint8Array(length);
  for (let index = 0; index < length; index++) {
    const a = left === true ? 255 : left === false ? 0 : left[index] || 0;
    const b = right === true ? 255 : right === false ? 0 : right[index] || 0;
    result[index] = mode === 'add' ? a | b : mode === 'subtract' ? a & ~b : a & b;
  }
  const remainder = pixelCount & 7;
  if (remainder) result[result.length - 1] &= (1 << remainder) - 1;
  return result;
}

function writeWandTileResult(output, tx, ty, tileWidth, tileHeight, value, defaultSelected) {
  const tileX = tx * WAND_SELECTION_TILE_SIZE;
  const tileY = ty * WAND_SELECTION_TILE_SIZE;
  const pixelCount = tileWidth * tileHeight;
  let count = 0;
  let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;

  if (typeof value === 'boolean') {
    count = value ? pixelCount : 0;
    if (value) {
      minX = tileX; minY = tileY;
      maxX = tileX + tileWidth - 1; maxY = tileY + tileHeight - 1;
    }
    if (output.sparse === true) {
      if (value !== defaultSelected) output.tiles.set(`${tx}:${ty}`, value);
    } else if (value !== defaultSelected) {
      for (let y = 0; y < tileHeight; y++) maskSetSpan(output, tileY + y, tileX, tileX + tileWidth, value);
    }
    return { count, bounds: count ? { x: minX, y: minY, w: tileWidth, h: tileHeight } : null };
  }

  for (let y = 0; y < tileHeight; y++) {
    let runStart = 0;
    let runSelected = !!(value[(y * tileWidth) >>> 3] & (1 << ((y * tileWidth) & 7)));
    for (let x = 1; x <= tileWidth; x++) {
      const selected = x < tileWidth
        ? !!(value[((y * tileWidth + x) >>> 3)] & (1 << ((y * tileWidth + x) & 7)))
        : !runSelected;
      if (selected === runSelected) continue;
      if (runSelected) {
        count += x - runStart;
        minX = Math.min(minX, tileX + runStart);
        maxX = Math.max(maxX, tileX + x - 1);
        minY = Math.min(minY, tileY + y);
        maxY = Math.max(maxY, tileY + y);
      }
      if (output.sparse !== true && runSelected !== defaultSelected) {
        maskSetSpan(output, tileY + y, tileX + runStart, tileX + x, runSelected);
      }
      runStart = x;
      runSelected = selected;
    }
  }

  if (output.sparse === true) {
    if (count === pixelCount) {
      if (!defaultSelected) output.tiles.set(`${tx}:${ty}`, true);
    } else if (count === 0) {
      if (defaultSelected) output.tiles.set(`${tx}:${ty}`, false);
    } else {
      output.tiles.set(`${tx}:${ty}`, value);
    }
  }
  return { count, bounds: count ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } : null };
}

function findWandImplicitAxis(sortedCoordinates, candidateCounts, totalPrimary, totalSecondary, reverse = false) {
  if (!sortedCoordinates.length) return reverse ? totalPrimary - 1 : 0;
  if (!reverse) {
    let expected = 0;
    for (const coordinate of sortedCoordinates) {
      if (coordinate > expected) return expected;
      if (candidateCounts.get(coordinate) < totalSecondary) return coordinate;
      expected = coordinate + 1;
    }
    return expected < totalPrimary ? expected : null;
  }
  let expected = totalPrimary - 1;
  for (let index = sortedCoordinates.length - 1; index >= 0; index--) {
    const coordinate = sortedCoordinates[index];
    if (coordinate < expected) return expected;
    if (candidateCounts.get(coordinate) < totalSecondary) return coordinate;
    expected = coordinate - 1;
  }
  return expected >= 0 ? expected : null;
}

async function combineWandSelectionAsync(baseSelection, incomingMask, mode, operation) {
  if (!baseSelection || !['add', 'subtract', 'intersect'].includes(mode)) {
    return incomingMask.count ? { type: 'mask', ...incomingMask } : createEmptySelectionMask(state.canvasW, state.canvasH);
  }
  const width = state.canvasW;
  const height = state.canvasH;
  const tileColumns = Math.ceil(width / WAND_SELECTION_TILE_SIZE);
  const tileRows = Math.ceil(height / WAND_SELECTION_TILE_SIZE);
  const baseBounds = baseSelection.type === 'rect'
    ? (() => {
      const x = Math.max(0, Math.ceil(baseSelection.x));
      const y = Math.max(0, Math.ceil(baseSelection.y));
      const right = Math.min(width, Math.ceil(baseSelection.x + baseSelection.w));
      const bottom = Math.min(height, Math.ceil(baseSelection.y + baseSelection.h));
      return right > x && bottom > y ? { x, y, w: right - x, h: bottom - y } : null;
    })()
    : selectionMaskBounds(baseSelection);
  const incomingBounds = selectionMaskBounds(incomingMask);
  const boundsOverlap = !!baseBounds && !!incomingBounds &&
    baseBounds.x < incomingBounds.x + incomingBounds.w && incomingBounds.x < baseBounds.x + baseBounds.w &&
    baseBounds.y < incomingBounds.y + incomingBounds.h && incomingBounds.y < baseBounds.y + baseBounds.h;
  if (mode === 'subtract' && (!incomingBounds || !boundsOverlap)) return baseSelection;
  if (mode === 'intersect' && (!baseBounds || !incomingBounds || !boundsOverlap)) {
    return createEmptySelectionMask(width, height);
  }
  if (mode === 'add' && (!incomingBounds || !selectionHasPixels(incomingMask))) return baseSelection;
  if (mode === 'add' && baseSelection.type === 'rect' && baseBounds && incomingBounds &&
      incomingBounds.x >= baseBounds.x && incomingBounds.y >= baseBounds.y &&
      incomingBounds.x + incomingBounds.w <= baseBounds.x + baseBounds.w &&
      incomingBounds.y + incomingBounds.h <= baseBounds.y + baseBounds.h) return baseSelection;
  if (!selectionHasPixels(baseSelection)) {
    if (mode === 'add') return incomingMask.count ? { type: 'mask', ...incomingMask } : createEmptySelectionMask(width, height);
    return createEmptySelectionMask(width, height);
  }
  // The union with an already completely-selected document cannot change a
  // single pixel. Preserve the original selection object and avoid enumerating
  // any document tiles or allocating an output mask.
  if (mode === 'add' && wandSelectionIsCompletelyFull(baseSelection, width, height)) return baseSelection;
  // Rectangles spanning the entire document and genuinely full dense masks
  // can use the same implicit-selected default as full-default sparse masks.
  // This keeps Ctrl+A + wand combinations proportional to the incoming mask,
  // not to the total number of document tiles.
  const leftDefault = wandMaskHasFullDefault(baseSelection, width, height);
  const rightDefault = wandMaskHasFullDefault(incomingMask, width, height);
  const outputDefault = mode === 'add'
    ? leftDefault || rightDefault
    : mode === 'subtract'
      ? leftDefault && !rightDefault
      : leftDefault && rightDefault;

  const candidates = new Set();
  await collectWandMaskTileCandidates(baseSelection, candidates, width, height, operation);
  await collectWandMaskTileCandidates(incomingMask, candidates, width, height, operation);
  operation.throwIfCancelled();

  const output = createPackedMask(width, height);
  if (output.sparse === true) output.full = outputDefault;
  else if (outputDefault) {
    output.data.fill(255);
    const totalPixels = width * height;
    const remainder = totalPixels & 7;
    if (remainder) output.data[output.data.length - 1] &= (1 << remainder) - 1;
  }

  const ordered = [...candidates].map(key => {
    const separator = key.indexOf(':');
    const tx = Number(key.slice(0, separator));
    const ty = Number(key.slice(separator + 1));
    return { key, tx, ty, index: ty * tileColumns + tx };
  }).sort((a, b) => a.index - b.index);
  const columnCounts = new Map();
  const rowCounts = new Map();
  let selectedCount = outputDefault ? maskAreaValue(width, height) : 0;
  let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;

  let sliceStartedAt = performance.now();
  for (const entry of ordered) {
    operation.throwIfCancelled();
    const { tx, ty } = entry;
    columnCounts.set(tx, (columnCounts.get(tx) || 0) + 1);
    rowCounts.set(ty, (rowCounts.get(ty) || 0) + 1);
    const tileX = tx * WAND_SELECTION_TILE_SIZE;
    const tileY = ty * WAND_SELECTION_TILE_SIZE;
    const tileWidth = Math.min(WAND_SELECTION_TILE_SIZE, width - tileX);
    const tileHeight = Math.min(WAND_SELECTION_TILE_SIZE, height - tileY);
    const tilePixels = tileWidth * tileHeight;
    const leftBits = readWandMaskTile(baseSelection, tx, ty, tileWidth, tileHeight, width);
    const rightBits = readWandMaskTile(incomingMask, tx, ty, tileWidth, tileHeight, width);
    const combined = combineWandTileBits(leftBits, rightBits, mode, tilePixels);
    const metrics = writeWandTileResult(output, tx, ty, tileWidth, tileHeight, combined, outputDefault);
    const delta = outputDefault ? metrics.count - tilePixels : metrics.count;
    selectedCount = addMaskCounts(selectedCount, delta);
    if (metrics.bounds) {
      minX = Math.min(minX, metrics.bounds.x);
      minY = Math.min(minY, metrics.bounds.y);
      maxX = Math.max(maxX, metrics.bounds.x + metrics.bounds.w - 1);
      maxY = Math.max(maxY, metrics.bounds.y + metrics.bounds.h - 1);
    }
    if (performance.now() - sliceStartedAt >= WAND_COMBINE_SLICE_BUDGET_MS) {
      await yieldPixelTask();
      operation.throwIfCancelled();
      sliceStartedAt = performance.now();
    }
  }

  if (maskCountIsZero(selectedCount)) return createEmptySelectionMask(width, height);
  if (outputDefault) {
    const sortedColumns = [...columnCounts.keys()].sort((a, b) => a - b);
    const sortedRows = [...rowCounts.keys()].sort((a, b) => a - b);
    const firstImplicitColumn = findWandImplicitAxis(sortedColumns, columnCounts, tileColumns, tileRows);
    const lastImplicitColumn = findWandImplicitAxis(sortedColumns, columnCounts, tileColumns, tileRows, true);
    const firstImplicitRow = findWandImplicitAxis(sortedRows, rowCounts, tileRows, tileColumns);
    const lastImplicitRow = findWandImplicitAxis(sortedRows, rowCounts, tileRows, tileColumns, true);
    if (firstImplicitColumn !== null) minX = Math.min(minX, firstImplicitColumn * WAND_SELECTION_TILE_SIZE);
    if (lastImplicitColumn !== null) maxX = Math.max(maxX, Math.min(width, (lastImplicitColumn + 1) * WAND_SELECTION_TILE_SIZE) - 1);
    if (firstImplicitRow !== null) minY = Math.min(minY, firstImplicitRow * WAND_SELECTION_TILE_SIZE);
    if (lastImplicitRow !== null) maxY = Math.max(maxY, Math.min(height, (lastImplicitRow + 1) * WAND_SELECTION_TILE_SIZE) - 1);
  }
  output.count = selectedCount;
  output.bounds = maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  return maskCountIsZero(output.count) ? createEmptySelectionMask(width, height) : { type: 'mask', ...output };
}

async function readImageDataAsync(context, rect, operation, tileRows = 256) {
  const width = rect.w;
  const height = rect.h;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += tileRows) {
    operation?.throwIfCancelled();
    const rows = Math.min(tileRows, height - y);
    const tile = context.getImageData(rect.x, rect.y + y, width, rows);
    data.set(tile.data, y * width * 4);
    await yieldPixelTask();
  }
  operation?.throwIfCancelled();
  return new ImageData(data, width, height);
}

async function computeFilledImage(image, options, operation) {
  const { readRect, seedX, seedY, tolerance, clip, fullWidth, fullHeight, color } = options;
  operation?.throwIfCancelled();
  const result = await PixelCore.floodMaskAsync(
    image,
    seedX,
    seedY,
    tolerance,
    clip,
    fullWidth,
    fullHeight,
    readRect.x,
    readRect.y,
    { shouldAbort: () => !!operation?.cancelled, yieldEvery: 512, yieldEveryTiles: 8, sliceBudgetMs: PIXEL_TASK_SLICE_BUDGET_MS }
  );
  let changed = false;
  if (result.bounds && color[3] > 0) {
    changed = await PixelCore.applyMaskAsync(
      image,
      result.mask,
      color,
      result.bounds,
      readRect.x,
      readRect.y,
      fullWidth,
      { shouldAbort: () => !!operation?.cancelled, chunkWidth: 4096, slicePixels: 32768, sliceBudgetMs: PIXEL_TASK_SLICE_BUDGET_MS, maskOriginX: readRect.x, maskOriginY: readRect.y }
    );
  }
  operation?.throwIfCancelled();
  return { image, bounds: result.bounds, count: result.count, changed };
}

function maskTouchesRect(mask, rect) {
  let found = false;
  forEachMaskRowSpan(mask, rect.x, rect.y, rect.w, rect.h, true, () => { found = true; });
  return found;
}

function compositeFillColorOverPixel(sourceColor, destinationColor) {
  // Reuse the app-wide source-over implementation so sparse base-color updates
  // round channels exactly like native Canvas compositing.
  return compositeSolidColors(sourceColor, destinationColor) || [0, 0, 0, 0];
}

function imageDataUniformColor(image) {
  const data = image?.data;
  if (!data || data.length < 4) return null;
  const color = [data[0], data[1], data[2], data[3]];
  for (let offset = 4; offset < data.length; offset += 4) {
    if (data[offset] !== color[0] || data[offset + 1] !== color[1] ||
        data[offset + 2] !== color[2] || data[offset + 3] !== color[3]) return null;
  }
  return color;
}

function sameFillPixelColor(left, right) {
  return !!left && !!right && left.length === 4 && right.length === 4 &&
    left.every((value, index) => value === right[index]);
}

function imageDataBytesEqual(left, right) {
  if (!left?.data || !right?.data || left.width !== right.width || left.height !== right.height || left.data.length !== right.data.length) return false;
  const a = left.data;
  const b = right.data;
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false;
  return true;
}

function imageDataRegionEquals(left, right, rect, origin) {
  if (!left?.data || !right?.data || left.width !== right.width || left.height !== right.height) return false;
  const x0 = Math.max(origin.x, rect.x);
  const y0 = Math.max(origin.y, rect.y);
  const x1 = Math.min(origin.x + left.width, rect.x + rect.w);
  const y1 = Math.min(origin.y + left.height, rect.y + rect.h);
  if (x1 <= x0 || y1 <= y0) return true;
  for (let y = y0; y < y1; y++) {
    let leftOffset = ((y - origin.y) * left.width + x0 - origin.x) * 4;
    let rightOffset = leftOffset;
    const end = leftOffset + (x1 - x0) * 4;
    while (leftOffset < end) {
      if (left.data[leftOffset] !== right.data[rightOffset] ||
          left.data[leftOffset + 1] !== right.data[rightOffset + 1] ||
          left.data[leftOffset + 2] !== right.data[rightOffset + 2] ||
          left.data[leftOffset + 3] !== right.data[rightOffset + 3]) return false;
      leftOffset += 4;
      rightOffset += 4;
    }
  }
  return true;
}

function imageDataMatchesColor(image, color) {
  if (!image?.data || !color) return false;
  const data = image.data;
  for (let offset = 0; offset < data.length; offset += 4) {
    if (data[offset] !== color[0] || data[offset + 1] !== color[1] ||
        data[offset + 2] !== color[2] || data[offset + 3] !== color[3]) return false;
  }
  return true;
}

function layerTileMatchesColor(surface, context, tx, ty, rect, color) {
  if (layerSurfaceIs(surface)) {
    const tile = surface.getTile(tx, ty, false);
    if (!tile) return sameFillPixelColor(surface.baseColor || HISTORICAL_TRANSPARENT_PIXEL, color);
    if (tile.solidColor) return sameFillPixelColor(tile.solidColor, color);
    if (!tile._canvas) return sameFillPixelColor(surface.baseColor || HISTORICAL_TRANSPARENT_PIXEL, color);
    const image = tile.canvas.getContext('2d', { willReadFrequently: true })?.getImageData(0, 0, tile.width, tile.height);
    return !!image && sameFillPixelColor(imageDataUniformColor(image), color);
  }
  const image = context.getImageData(rect.x, rect.y, rect.w, rect.h);
  return sameFillPixelColor(imageDataUniformColor(image), color);
}

function imageDataAlreadyMatchesSourceOverFill(image, color) {
  if (!image?.data || color[3] <= 0) return false;
  const data = image.data;
  if (color[3] === 255) return imageDataMatchesColor(image, color);
  for (let offset = 0; offset < data.length; offset += 4) {
    if (data[offset] !== color[0] || data[offset + 1] !== color[1] ||
        data[offset + 2] !== color[2] || data[offset + 3] !== 255) return false;
  }
  return true;
}

function layerTileAlreadyMatchesSourceOverFill(surface, context, tx, ty, rect, color) {
  if (layerSurfaceIs(surface)) {
    const tile = surface.getTile(tx, ty, false);
    if (!tile) {
      const base = surface.baseColor || HISTORICAL_TRANSPARENT_PIXEL;
      return color[3] === 255
        ? sameFillPixelColor(base, color)
        : base[0] === color[0] && base[1] === color[1] && base[2] === color[2] && base[3] === 255;
    }
    if (tile.solidColor) {
      return color[3] === 255
        ? sameFillPixelColor(tile.solidColor, color)
        : tile.solidColor[0] === color[0] && tile.solidColor[1] === color[1] &&
          tile.solidColor[2] === color[2] && tile.solidColor[3] === 255;
    }
    if (!tile._canvas) {
      const base = surface.baseColor || HISTORICAL_TRANSPARENT_PIXEL;
      return color[3] === 255
        ? sameFillPixelColor(base, color)
        : base[0] === color[0] && base[1] === color[1] && base[2] === color[2] && base[3] === 255;
    }
    const image = tile.canvas.getContext('2d', { willReadFrequently: true })?.getImageData(0, 0, tile.width, tile.height);
    return imageDataAlreadyMatchesSourceOverFill(image, color);
  }
  const image = context.getImageData(rect.x, rect.y, rect.w, rect.h);
  return imageDataAlreadyMatchesSourceOverFill(image, color);
}

function layerTileMatchesImage(surface, tx, ty, expectedImage) {
  const tile = surface.getTile(tx, ty, false);
  const fallbackColor = surface.baseColor || HISTORICAL_TRANSPARENT_PIXEL;
  if (!tile) return imageDataMatchesColor(expectedImage, fallbackColor);
  if (tile.solidColor) return imageDataMatchesColor(expectedImage, tile.solidColor);
  if (!tile._canvas) return imageDataMatchesColor(expectedImage, fallbackColor);
  const current = tile.canvas.getContext('2d', { willReadFrequently: true })?.getImageData(0, 0, tile.width, tile.height);
  return !!current && imageDataBytesEqual(current, expectedImage);
}

function rememberFill(layer, sourceSnapshot, x, y, btn, clip, bounds, historyEntryCreated) {
  state.lastFill = {
    layerIndex: state.layers.indexOf(layer),
    sourceSnapshot,
    seedX: x,
    seedY: y,
    btn,
    clip,
    bounds,
    historyIndex: state.historyIndex,
    historyEntryCreated: historyEntryCreated === true,
  };
}

async function applyHistoricalFullDocumentSparseFill(layer, mask, color, operation, restoreSnapshot, historyLayer, transaction) {
  const surface = layer.canvas;
  const historicalSource = createHistoricalSparsePixelSource(restoreSnapshot, historyLayer);
  if (!historicalSource) return null;
  const yieldIfNeeded = createPixelTaskSlicer(operation);

  const outputBaseColor = compositeFillColorOverPixel(color, historicalSource.baseColor || [0, 0, 0, 0]);
  const storedBaseColor = outputBaseColor[3] > 0 ? outputBaseColor : null;
  const historicalTiles = [];
  const historicalTileKeys = new Set();
  for (const tile of historicalSource.tiles.values()) {
    historicalTiles.push(tile);
    historicalTileKeys.add(historyTileKey(tile.tx, tile.ty));
    const pending = yieldIfNeeded();
    if (pending) await pending;
  }

  let pixelsChanged = !sameFillPixelColor(
    surface.baseColor || HISTORICAL_TRANSPARENT_PIXEL,
    storedBaseColor || HISTORICAL_TRANSPARENT_PIXEL,
  );
  if (!pixelsChanged) {
    for (const tile of surface.tiles.values()) {
      if (!historicalTileKeys.has(tile.key) && !layerTileMatchesColor(surface, null, tile.tx, tile.ty,
        { x: tile.x, y: tile.y, w: tile.width, h: tile.height },
        storedBaseColor || HISTORICAL_TRANSPARENT_PIXEL)) {
        pixelsChanged = true;
        break;
      }
      const pending = yieldIfNeeded();
      if (pending) await pending;
    }
  }
  if (!pixelsChanged) {
    for (const position of historicalTiles) {
      operation.throwIfCancelled();
      const sourceTile = historicalSource.getPixelTile(position.tx, position.ty);
      if (!sourceTile) {
        const pending = yieldIfNeeded();
        if (pending) await pending;
        continue;
      }
      let outputUniform = null;
      let outputImage = null;
      if (sourceTile.uniformColor) {
        outputUniform = compositeFillColorOverPixel(color, sourceTile.uniformColor);
      } else if (sourceTile.data) {
        outputImage = new ImageData(new Uint8ClampedArray(sourceTile.data), sourceTile.width, sourceTile.height);
        await PixelCore.applyMaskAsync(
          outputImage,
          mask,
          color,
          { x: sourceTile.x, y: sourceTile.y, w: sourceTile.width, h: sourceTile.height },
          sourceTile.x,
          sourceTile.y,
          surface.width,
          { shouldAbort: () => operation.cancelled, sliceBudgetMs: PIXEL_TASK_SLICE_BUDGET_MS, maskOriginX: 0, maskOriginY: 0 },
        );
        operation.throwIfCancelled();
        outputUniform = imageDataUniformColor(outputImage);
      } else {
        throw new Error('Исторический тайл не содержит данных для повторной заливки.');
      }
      if (outputUniform) {
        if (!layerTileMatchesColor(surface, null, position.tx, position.ty,
          { x: sourceTile.x, y: sourceTile.y, w: sourceTile.width, h: sourceTile.height }, outputUniform)) {
          pixelsChanged = true;
          break;
        }
      } else if (!layerTileMatchesImage(surface, position.tx, position.ty, outputImage)) {
        pixelsChanged = true;
        break;
      }
      const pending = yieldIfNeeded();
      if (pending) await pending;
    }
  }
  if (!pixelsChanged) return false;

  runDocumentMutation(transaction, () => {
    transaction.captureBaseColor(layer);
    surface.setBaseColor(storedBaseColor, false, true);
  });

  for (const tile of surface.tiles.values()) {
    if (!historicalTileKeys.has(tile.key)) surface.removeTile(tile.tx, tile.ty);
    const pending = yieldIfNeeded();
    if (pending) await pending;
  }

  for (const position of historicalTiles) {
    operation.throwIfCancelled();
    const sourceTile = historicalSource.getPixelTile(position.tx, position.ty);
    if (!sourceTile) {
      const pending = yieldIfNeeded();
      if (pending) await pending;
      continue;
    }

    let outputUniform = null;
    let outputImage = null;
    if (sourceTile.uniformColor) {
      outputUniform = compositeFillColorOverPixel(color, sourceTile.uniformColor);
    } else if (sourceTile.data) {
      outputImage = new ImageData(
        new Uint8ClampedArray(sourceTile.data),
        sourceTile.width,
        sourceTile.height,
      );
      await PixelCore.applyMaskAsync(
        outputImage,
        mask,
        color,
        { x: sourceTile.x, y: sourceTile.y, w: sourceTile.width, h: sourceTile.height },
        sourceTile.x,
        sourceTile.y,
        surface.width,
        { shouldAbort: () => operation.cancelled, sliceBudgetMs: PIXEL_TASK_SLICE_BUDGET_MS, maskOriginX: 0, maskOriginY: 0 },
      );
      operation.throwIfCancelled();
      outputUniform = imageDataUniformColor(outputImage);
    } else {
      throw new Error('Исторический тайл не содержит данных для повторной заливки.');
    }

    const matchesBase = outputUniform && sameFillPixelColor(outputUniform, storedBaseColor || [0, 0, 0, 0]);
    if (matchesBase) {
      surface.removeTile(position.tx, position.ty);
    } else if (outputUniform) {
      surface.setSolidTile(position.tx, position.ty, outputUniform, false);
    } else {
      const targetTile = surface.getTile(position.tx, position.ty, true);
      const targetContext = targetTile.canvas.getContext('2d');
      if (!targetContext) throw new Error('Не удалось обновить исторический тайл заливки.');
      targetContext.putImageData(outputImage, 0, 0);
      targetTile.solidColor = null;
    }

    const pending = yieldIfNeeded();
    if (pending) await pending;
  }
  operation.throwIfCancelled();
  surface.touch();
  invalidateCompositeRect({ x: 0, y: 0, w: surface.width, h: surface.height });
  return true;
}

async function applyLayerFillMask(layer, mask, color, bounds, operation, restoreSnapshot = null, historyLayer = null, tileIndices = null, fullTileIndices = null) {
  const width = layer.canvas.width;
  const height = layer.canvas.height;
  const surface = layer.canvas;
  const context = surface.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Не удалось получить контекст слоя для применения заливки.');
  const totalDocumentTiles = Math.ceil(width / HISTORY_TILE_SIZE) * Math.ceil(height / HISTORY_TILE_SIZE);
  const indexedFullDocument = Number.isSafeInteger(totalDocumentTiles) && totalDocumentTiles > 0 &&
    tileIndices?.length === totalDocumentTiles && fullTileIndices?.length === totalDocumentTiles;
  // `sparse && full` means the mask has an implicitly-selected default; it
  // may still contain excluded tiles. Only treat it as a full-document fill
  // when its exact selected-pixel count (or all-tile metadata) proves that no
  // exclusions remain.
  const exactFullMask = typeof PixelCore?.isFullMask === 'function'
    ? PixelCore.isFullMask(mask, width, height)
    : false;
  const fullDocument = bounds.x === 0 && bounds.y === 0 && bounds.w === width && bounds.h === height &&
    (exactFullMask || indexedFullDocument);
  const yieldIfNeeded = createPixelTaskSlicer(operation);
  const tileSet = !fullDocument && tileIndices?.length ? new Set() : null;
  if (tileSet) {
    for (const index of tileIndices) {
      tileSet.add(index);
      const pending = yieldIfNeeded();
      if (pending) await pending;
    }
  }
  const fullTileSet = !fullDocument && fullTileIndices?.length ? new Set() : null;
  if (fullTileSet) {
    for (const index of fullTileIndices) {
      fullTileSet.add(index);
      const pending = yieldIfNeeded();
      if (pending) await pending;
    }
  }
  if (restoreSnapshot && historyLayer) {
    const historicalTiles = restoreSnapshot.tiles?.get(historyLayer.canvasRef);
    if (historicalTiles && tileSet) {
      for (const index of historicalTiles.keys()) {
        tileSet.add(index);
        const pending = yieldIfNeeded();
        if (pending) await pending;
      }
    }
  }
  const tileList = tileSet || (function* () {
    const tx0 = Math.floor(bounds.x / HISTORY_TILE_SIZE);
    const ty0 = Math.floor(bounds.y / HISTORY_TILE_SIZE);
    const tx1 = Math.floor((bounds.x + bounds.w - 1) / HISTORY_TILE_SIZE);
    const ty1 = Math.floor((bounds.y + bounds.h - 1) / HISTORY_TILE_SIZE);
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) yield historyTileKey(tx, ty);
  })();
  const transaction = beginDocumentMutation();
  let changed = false;
  let fullDocumentCaptured = false;
  try {
    if (color[3] === 0 && !restoreSnapshot) return { transaction, changed: false };
    if (fullDocument && layerSurfaceIs(surface) && restoreSnapshot && historyLayer) {
      const sparseChanged = await applyHistoricalFullDocumentSparseFill(
        layer, mask, color, operation, restoreSnapshot, historyLayer, transaction,
      );
      if (sparseChanged !== null) return { transaction, changed: sparseChanged };
    }
    if (fullDocument && layerSurfaceIs(surface) && color[3] === 255 && !restoreSnapshot) {
      const targetColor = color;
      if (sameFillPixelColor(surface.baseColor || HISTORICAL_TRANSPARENT_PIXEL, targetColor)) {
        let onlyRedundantTiles = true;
        for (const tile of surface.tiles.values()) {
          if (!layerTileMatchesColor(surface, context, tile.tx, tile.ty,
            { x: tile.x, y: tile.y, w: tile.width, h: tile.height }, targetColor)) {
            onlyRedundantTiles = false;
            break;
          }
          const pending = yieldIfNeeded();
          if (pending) await pending;
        }
        if (onlyRedundantTiles) return { transaction, changed: false };
      }
      runDocumentMutation(transaction, () => {
        transaction.captureBaseColor(layer);
        changed = surface.setBaseColor(targetColor, false);
      });
      if (changed) invalidateCompositeRect(bounds);
      return { transaction, changed };
    }

    for (const index of tileList) {
      operation.throwIfCancelled();
      const coordinates = parseHistoryTileKey(index);
      if (!coordinates) throw new Error('Некорректные координаты тайла заливки.');
      const { tx, ty } = coordinates;
      const tileX = tx * HISTORY_TILE_SIZE;
      const tileY = ty * HISTORY_TILE_SIZE;
      const tileRect = {
        x: Math.max(bounds.x, tileX),
        y: Math.max(bounds.y, tileY),
        w: Math.min(bounds.x + bounds.w, tileX + HISTORY_TILE_SIZE, width) - Math.max(bounds.x, tileX),
        h: Math.min(bounds.y + bounds.h, tileY + HISTORY_TILE_SIZE, height) - Math.max(bounds.y, tileY),
      };
      if (tileRect.w <= 0 || tileRect.h <= 0) {
        const pending = yieldIfNeeded();
        if (pending) await pending;
        continue;
      }
      const hasMask = fullDocument || (tileSet ? tileSet.has(index) : maskTouchesRect(mask, tileRect));
      if (!hasMask && !restoreSnapshot) {
        const pending = yieldIfNeeded();
        if (pending) await pending;
        continue;
      }
      const fullTileFill = hasMask && (fullDocument || fullTileSet?.has(index)) && color[3] > 0 &&
        (!restoreSnapshot || color[3] === 255) &&
        tileRect.x === tileX && tileRect.y === tileY &&
        tileRect.w === Math.min(HISTORY_TILE_SIZE, width - tileX) &&
        tileRect.h === Math.min(HISTORY_TILE_SIZE, height - tileY);

      let image = null;
      let tileChanged = false;
      if (fullTileFill) {
        tileChanged = !layerTileAlreadyMatchesSourceOverFill(surface, context, tx, ty, tileRect, color);
        if (!tileChanged) {
          const pending = yieldIfNeeded();
          if (pending) await pending;
          continue;
        }
      } else {
        image = context.getImageData(tileRect.x, tileRect.y, tileRect.w, tileRect.h);
        const currentData = restoreSnapshot ? image.data.slice() : null;
        if (restoreSnapshot && historyLayer) {
          overlayHistoryTilesOnImageData(restoreSnapshot, historyLayer, image, tileRect);
        }
        const maskChanged = hasMask
          ? await PixelCore.applyMaskAsync(
            image,
            mask,
            color,
            bounds,
            tileRect.x,
            tileRect.y,
            width,
            { shouldAbort: () => operation.cancelled, sliceBudgetMs: PIXEL_TASK_SLICE_BUDGET_MS, maskOriginX: 0, maskOriginY: 0 },
          )
          : false;
        operation.throwIfCancelled();
        tileChanged = restoreSnapshot
          ? !image.data.every((value, offset) => value === currentData[offset])
          : maskChanged;
        if (!tileChanged) {
          const pending = yieldIfNeeded();
          if (pending) await pending;
          continue;
        }
      }

      if (fullDocument) {
        if (!fullDocumentCaptured) {
          const documentRect = { x: 0, y: 0, w: width, h: height };
          runDocumentMutation(transaction, () => {
            transaction.captureRect(layer, documentRect);
            transaction.markLayerDirty(layer, documentRect, { invalidate: false });
          });
          fullDocumentCaptured = true;
        }
      } else {
        runDocumentMutation(transaction, () => {
          transaction.captureRect(layer, tileRect);
          transaction.markLayerDirty(layer, tileRect, { invalidate: false });
        });
      }

      runDocumentMutation(transaction, () => {
        if (fullTileFill) {
          context.save();
          context.globalAlpha = 1;
          context.globalCompositeOperation = 'source-over';
          context.fillStyle = layerColorCss(color);
          context.fillRect(tileRect.x, tileRect.y, tileRect.w, tileRect.h);
          context.restore();
        } else {
          context.putImageData(image, tileRect.x, tileRect.y);
        }
      });
      changed = true;
      const pending = yieldIfNeeded();
      if (pending) await pending;
    }
    operation.throwIfCancelled();
    if (changed) invalidateCompositeRect(bounds);
    return { transaction, changed };
  } catch (error) {
    transaction.rollback();
    throw error;
  }
}

async function performTiledColorFill(layer, x, y, btn, clip, operation, sourceSnapshot, options = {}) {
  const width = layer.canvas.width;
  const height = layer.canvas.height;
  const readRect = getFloodReadRect(clip, width, height);
  if (!readRect) return false;
  const result = await computeLayerFloodMask(
    layer,
    x,
    y,
    sensitivityTolerance(),
    clip,
    operation,
    options.source || null
  );
  operation.throwIfCancelled();
  if (!result.bounds) return false;
  const color = options.color ? options.color.slice() : (btn === 2 ? state.secondary : state.primary).slice();
  const dirtyBounds = options.restoreBounds ? unionRects(options.restoreBounds, result.bounds) : result.bounds;
  const applied = await applyLayerFillMask(layer, result.mask, color, dirtyBounds, operation,
    options.restoreSnapshot || null, options.historyLayer || null, result.tileIndices, result.fullTileIndices);
  if (!applied.changed) {
    applied.transaction.commit({ markRevision: false });
    rememberFill(layer, sourceSnapshot, x, y, btn, clip, result.bounds, false);
    return false;
  }
  runDocumentMutation(applied.transaction, () => {
    pushHistory();
    rememberFill(layer, sourceSnapshot, x, y, btn, clip, result.bounds, true);
  });
  applied.transaction.commit();
  return true;
}

async function performColorFill(layer, x, y, btn, clip) {
  if (!layer || pixelOperationPending || savingProject || documentRecoveryRequired) return false;
  const color = (btn === 2 ? state.secondary : state.primary).slice();
  // An initial fully-transparent source-over fill cannot affect pixels and must not
  // replace the last meaningful fill operation. Transparent re-fill is handled by
  // reapplyFill(), which restores the historical source before updating that operation.
  if (color[3] === 0) return false;
  const operation = beginPixelOperation();
  const layerIndex = state.activeLayerIndex;
  const width = layer.canvas.width;
  const height = layer.canvas.height;
  const sourceSnapshot = state.history[state.historyIndex];
  let committed = false;
  try {
    const readRect = getFloodReadRect(clip, width, height);
    if (!readRect) return false;
    if (layerSurfaceIs(layer.canvas) || !shouldUseContiguousPixelBuffer(readRect.w, readRect.h)) {
      committed = await performTiledColorFill(layer, x, y, btn, clip, operation, sourceSnapshot, { color });
      return committed;
    }
    const context = layer.canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Unable to access the target layer.');
    const sourceImage = await readImageDataAsync(context, readRect, operation);
    const tolerance = sensitivityTolerance();
    const result = await computeFilledImage(sourceImage, {
      readRect,
      seedX: x,
      seedY: y,
      tolerance,
      clip,
      fullWidth: width,
      fullHeight: height,
      color,
    }, operation);
    operation.throwIfCancelled();
    if (!result.bounds) return false;
    if (state.layers[layerIndex] !== layer || layer.canvas.width !== width || layer.canvas.height !== height ||
        state.history[state.historyIndex] !== sourceSnapshot) return false;

    if (!result.changed) {
      rememberFill(layer, sourceSnapshot, x, y, btn, clip, result.bounds, false);
      return false;
    }

    withDocumentMutation([{ layer, rect: result.bounds }], () => {
      markLayerDirty(layer, result.bounds);
      context.putImageData(result.image, readRect.x, readRect.y,
        result.bounds.x - readRect.x, result.bounds.y - readRect.y,
        result.bounds.w, result.bounds.h);
      invalidateCompositeRect(result.bounds);
      pushHistory();
      rememberFill(layer, sourceSnapshot, x, y, btn, clip, result.bounds, true);
    });
    committed = true;
    return true;
  } catch (error) {
    if (!isPixelAbortError(error)) {
      console.error('Fill operation failed:', error);
      showOperationError('Не удалось выполнить заливку. Исходное изображение и история сохранены.');
    }
    return false;
  } finally {
    endPixelOperation(operation);
    if (!committed) updateInfo();
  }
}

function getFloodReadRect(clip, W, H) {
  if (!clip) return { x: 0, y: 0, w: W, h: H };
  let b;
  if (clip.rect) b = { x: Math.floor(clip.x), y: Math.floor(clip.y), w: Math.ceil(clip.x + clip.w) - Math.floor(clip.x), h: Math.ceil(clip.y + clip.h) - Math.floor(clip.y) };
  else b = getMaskBounds({ type: 'mask', data: clip.data, sparse: clip.sparse === true, full: clip.full === true, tiles: clip.tiles, packed: clip.packed === true, w: clip.w, h: clip.h, bounds: clip.bounds || null });
  if (!b) return null;
  const x = Math.max(0, Math.floor(b.x)), y = Math.max(0, Math.floor(b.y));
  const right = Math.min(W, Math.ceil(b.x + b.w)), bottom = Math.min(H, Math.ceil(b.y + b.h));
  return right > x && bottom > y ? { x, y, w: right - x, h: bottom - y } : null;
}

function overlayHistoryTilesOnImageData(historySnapshot, historyLayer, imageData, region = { x: 0, y: 0, w: historyLayer.w, h: historyLayer.h }) {
  const { x: rx, y: ry, w: rw, h: rh } = region;
  const tiles = historySnapshot?.tiles?.get(historyLayer.canvasRef);
  const ranges = getHistoryTileCoverageRanges(historySnapshot, historyLayer.canvasRef);
  const historyIndex = getHistorySnapshotIndex(historySnapshot);
  const clearRect = tile => {
    const x0 = Math.max(rx, tile.x), y0 = Math.max(ry, tile.y);
    const x1 = Math.min(rx + rw, tile.x + tile.w), y1 = Math.min(ry + rh, tile.y + tile.h);
    if (x1 <= x0 || y1 <= y0) return;
    for (let y = y0; y < y1; y++) {
      const offset = ((y - ry) * rw + x0 - rx) * 4;
      imageData.data.fill(0, offset, offset + (x1 - x0) * 4);
    }
  };
  const surface = historyLayer.canvasRef;
  const baseColor = historySnapshot?.baseColors?.get(surface) || null;
  const restoreRect = rect => {
    const x0 = Math.max(rx, rect.x), y0 = Math.max(ry, rect.y);
    const x1 = Math.min(rx + rw, rect.x + rect.w), y1 = Math.min(ry + rh, rect.y + rect.h);
    if (x1 <= x0 || y1 <= y0) return;
    if (baseColor) {
      fillImageDataSolidColor(imageData, baseColor, x0 - rx, y0 - ry, x1 - x0, y1 - y0);
      return;
    }
    for (let y = y0; y < y1; y++) {
      const offset = ((y - ry) * rw + x0 - rx) * 4;
      imageData.data.fill(0, offset, offset + (x1 - x0) * 4);
    }
  };
  for (const range of ranges) {
    if (!historyRangeCoversSnapshot(range, historyIndex, historySnapshot)) continue;
    const left = Math.max(0, range.tx0);
    const top = Math.max(0, range.ty0);
    const right = Math.min(historyLayer.cols - 1, range.tx1);
    const bottom = Math.min(historyLayer.rows - 1, range.ty1);
    if (right < left || bottom < top) continue;
    const regionTx0 = Math.floor(rx / HISTORY_TILE_SIZE);
    const regionTy0 = Math.floor(ry / HISTORY_TILE_SIZE);
    const regionTx1 = Math.floor((rx + rw - 1) / HISTORY_TILE_SIZE);
    const regionTy1 = Math.floor((ry + rh - 1) / HISTORY_TILE_SIZE);
    const hasHoles = historyRangeHasHolesAtIndex(range, historyIndex);
    if (!hasHoles && left <= regionTx0 && top <= regionTy0 && right >= regionTx1 && bottom >= regionTy1) {
      restoreRect({ x: rx, y: ry, w: rw, h: rh });
      continue;
    }
    for (let ty = Math.max(top, regionTy0); ty <= Math.min(bottom, regionTy1); ty++) {
      for (let tx = Math.max(left, regionTx0); tx <= Math.min(right, regionTx1); tx++) {
        const index = historyTileKey(tx, ty);
        if (tiles?.has(index) || !historyRangeCoversTile(range, historyIndex, historySnapshot, tx, ty)) continue;
        const x = tx * HISTORY_TILE_SIZE;
        const y = ty * HISTORY_TILE_SIZE;
        restoreRect({
          x,
          y,
          w: Math.min(HISTORY_TILE_SIZE, historyLayer.w - x),
          h: Math.min(HISTORY_TILE_SIZE, historyLayer.h - y),
        });
      }
    }
  }
  if (!tiles) return imageData;
  for (const [index, tileState] of tiles) {
    const tile = historyTileRect(historyLayer, index);
    const x0 = Math.max(rx, tile.x), y0 = Math.max(ry, tile.y);
    const x1 = Math.min(rx + rw, tile.x + tile.w), y1 = Math.min(ry + rh, tile.y + tile.h);
    if (x1 <= x0 || y1 <= y0) continue;
    if (tileState?.kind === 'empty' || isEmptyHistoryTileData(tileState)) {
      clearRect(tile);
      continue;
    }
    const color = tileState?.kind === 'solid' ? tileState.solidColor : null;
    const pixels = tileState?.kind === 'pixels' ? tileState.data : ArrayBuffer.isView(tileState) ? tileState : null;
    if (color) {
      for (let y = y0; y < y1; y++) {
        let offset = ((y - ry) * rw + x0 - rx) * 4;
        for (let x = x0; x < x1; x++, offset += 4) imageData.data.set(color, offset);
      }
      continue;
    }
    if (!pixels || pixels.length !== tile.w * tile.h * 4) continue;
    const copyWidth = (x1 - x0) * 4;
    for (let y = y0; y < y1; y++) {
      const sourceStart = (y - tile.y) * tile.w * 4 + (x0 - tile.x) * 4;
      const destStart = ((y - ry) * rw + (x0 - rx)) * 4;
      imageData.data.set(pixels.subarray(sourceStart, sourceStart + copyWidth), destStart);
    }
  }
  return imageData;
}


const HISTORICAL_TRANSPARENT_PIXEL = Object.freeze([0, 0, 0, 0]);

function createHistoricalSparsePixelSource(historySnapshot, historyLayer) {
  const surface = historyLayer?.canvasRef;
  if (!layerSurfaceIs(surface)) return null;

  const explicitTiles = historySnapshot.tiles?.get(surface) || null;
  const baseColor = historySnapshot.baseColors?.get(surface)?.slice() || null;
  const isCovered = (tx, ty) => historyTileRangeCovers(historySnapshot, surface, tx, ty);
  const getTileGeometry = (tx, ty) => {
    if (!Number.isSafeInteger(tx) || !Number.isSafeInteger(ty) || tx < 0 || ty < 0 ||
        tx >= historyLayer.cols || ty >= historyLayer.rows) return null;
    const x = tx * HISTORY_TILE_SIZE;
    const y = ty * HISTORY_TILE_SIZE;
    return {
      x,
      y,
      width: Math.min(HISTORY_TILE_SIZE, historyLayer.w - x),
      height: Math.min(HISTORY_TILE_SIZE, historyLayer.h - y),
    };
  };
  const toPixelTile = (tx, ty, storedState) => {
    const geometry = getTileGeometry(tx, ty);
    if (!geometry) return null;
    if (storedState?.kind === 'empty' || isEmptyHistoryTileData(storedState)) {
      return { ...geometry, data: null, uniformColor: HISTORICAL_TRANSPARENT_PIXEL };
    }
    if (storedState?.kind === 'solid') {
      return { ...geometry, data: null, uniformColor: storedState.solidColor };
    }
    const data = storedState?.kind === 'pixels'
      ? storedState.data
      : ArrayBuffer.isView(storedState) ? storedState : null;
    if (data) {
      if (data.length !== geometry.width * geometry.height * 4) {
        throw new Error('Размер сохранённого тайла истории не соответствует разреженному источнику.');
      }
      return { ...geometry, data, uniformColor: null };
    }
    throw new Error('Неизвестный формат тайла в снимке истории.');
  };
  const getPixelTile = (tx, ty) => {
    if (!getTileGeometry(tx, ty)) return null;
    const key = historyTileKey(tx, ty);
    if (explicitTiles?.has(key)) return toPixelTile(tx, ty, explicitTiles.get(key));
    if (isCovered(tx, ty)) {
      return baseColor
        ? { ...getTileGeometry(tx, ty), data: null, uniformColor: baseColor }
        : null;
    }

    const tile = surface.getTile(tx, ty, false);
    if (!tile) {
      return baseColor
        ? { ...getTileGeometry(tx, ty), data: null, uniformColor: baseColor }
        : null;
    }
    if (tile.solidColor) {
      return { x: tile.x, y: tile.y, width: tile.width, height: tile.height, data: null, uniformColor: tile.solidColor };
    }
    const context = tile.canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Не удалось прочитать пиксели исторического тайла.');
    return {
      x: tile.x,
      y: tile.y,
      width: tile.width,
      height: tile.height,
      data: context.getImageData(0, 0, tile.width, tile.height).data,
      uniformColor: null,
    };
  };
  const hasPixelTile = (tx, ty) => {
    if (!getTileGeometry(tx, ty)) return false;
    const key = historyTileKey(tx, ty);
    if (explicitTiles?.has(key)) return true;
    if (isCovered(tx, ty)) return !!baseColor;
    return !!surface.getTile(tx, ty, false) || !!baseColor;
  };

  // PixelCore uses this sparse index for its whole-document fast path. It contains
  // only effective stored tiles; virtual base-color tiles remain represented by baseColor.
  const tiles = new Map();
  for (const tile of surface.tiles.values()) {
    if (!isCovered(tile.tx, tile.ty) || explicitTiles?.has(tile.key)) {
      tiles.set(tile.key, { tx: tile.tx, ty: tile.ty });
    }
  }
  if (explicitTiles) {
    for (const key of explicitTiles.keys()) {
      const coordinates = parseHistoryTileKey(key);
      if (coordinates && getTileGeometry(coordinates.tx, coordinates.ty)) {
        tiles.set(key, { tx: coordinates.tx, ty: coordinates.ty });
      }
    }
  }

  return {
    width: historyLayer.w,
    height: historyLayer.h,
    baseColor,
    tiles,
    getPixelTile,
    hasPixelTile,
  };
}

function unionRects(a, b) {
  if (!a) return b ? { ...b } : null;
  if (!b) return { ...a };
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.w, b.x + b.w), bottom = Math.max(a.y + a.h, b.y + b.h);
  return { x, y, w: right - x, h: bottom - y };
}

async function reapplyFill(btn, options = {}) {
  const previousFill = state.lastFill;
  if (!previousFill || previousFill.historyIndex !== state.historyIndex || previousFill.layerIndex !== state.activeLayerIndex) {
    invalidateFill();
    return false;
  }
  const layer = state.layers[previousFill.layerIndex];
  const sourceLayer = previousFill.sourceSnapshot?.layers?.[previousFill.layerIndex];
  if (!layer || !sourceLayer || sourceLayer.w !== layer.canvas.width || sourceLayer.h !== layer.canvas.height) {
    invalidateFill();
    return false;
  }
  const color = (btn === 0 ? state.primary : state.secondary).slice();

  const operation = beginPixelOperation(options.allowColorUpdates === true ? 'fill-reapply-color' : 'fill-reapply');
  const historyIndex = state.historyIndex;
  const width = layer.canvas.width;
  const height = layer.canvas.height;
  const rememberReappliedFill = (bounds, historyEntryCreated = previousFill.historyEntryCreated === true) => {
    state.lastFill = {
      ...previousFill,
      btn,
      bounds,
      historyIndex: state.historyIndex,
      historyEntryCreated,
    };
  };
  const commitReappliedFillHistory = () => {
    if (previousFill.historyEntryCreated === true) replaceTopHistory();
    else pushHistory();
    rememberReappliedFill(currentReapplyBounds, true);
  };
  let currentReapplyBounds = previousFill.bounds;
  try {
    const readRect = getFloodReadRect(previousFill.clip, width, height);
    if (!readRect) return false;
    if (layerSurfaceIs(layer.canvas) || !shouldUseContiguousPixelBuffer(readRect.w, readRect.h)) {
      const historicalSource = createHistoricalSparsePixelSource(previousFill.sourceSnapshot, sourceLayer) || (() => {
        const liveContext = layer.canvas.getContext('2d', { willReadFrequently: true });
        return {
          width,
          height,
          getContext() {
            return {
              getImageData(x, y, w, h) {
                const image = liveContext.getImageData(x, y, w, h);
                return overlayHistoryTilesOnImageData(previousFill.sourceSnapshot, sourceLayer, image, { x, y, w, h });
              },
            };
          },
        };
      })();
      const result = await computeLayerFloodMask(
        layer,
        previousFill.seedX,
        previousFill.seedY,
        sensitivityTolerance(),
        previousFill.clip,
        operation,
        historicalSource
      );
      operation.throwIfCancelled();
      if (state.lastFill !== previousFill || state.historyIndex !== historyIndex || state.layers[previousFill.layerIndex] !== layer) return false;
      if (!result.bounds && !previousFill.bounds) {
        rememberReappliedFill(null);
        return true;
      }
      const dirtyBounds = unionRects(previousFill.bounds, result.bounds);
      currentReapplyBounds = result.bounds;
      const applied = await applyLayerFillMask(layer, result.mask, color, dirtyBounds, operation,
        previousFill.sourceSnapshot, sourceLayer, result.tileIndices, result.fullTileIndices);
      if (!applied.changed) {
        applied.transaction.commit({ markRevision: false });
        rememberReappliedFill(result.bounds);
        return true;
      }
      runDocumentMutation(applied.transaction, () => {
        commitReappliedFillHistory();
      });
      applied.transaction.commit();
      return true;
    }

    const context = layer.canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Не удалось получить контекст слоя для повторной заливки.');
    const currentImage = await readImageDataAsync(context, readRect, operation);
    const sourceImage = new ImageData(new Uint8ClampedArray(currentImage.data), readRect.w, readRect.h);
    overlayHistoryTilesOnImageData(previousFill.sourceSnapshot, sourceLayer, sourceImage, readRect);
    const result = await computeFilledImage(sourceImage, {
      readRect,
      seedX: previousFill.seedX,
      seedY: previousFill.seedY,
      tolerance: sensitivityTolerance(),
      clip: previousFill.clip,
      fullWidth: width,
      fullHeight: height,
      color,
    }, operation);
    operation.throwIfCancelled();
    if (state.lastFill !== previousFill || state.historyIndex !== historyIndex ||
        state.layers[previousFill.layerIndex] !== layer || layer.canvas.width !== width || layer.canvas.height !== height) return false;
    const dirtyRect = unionRects(previousFill.bounds, result.bounds);
    currentReapplyBounds = result.bounds;
    const pixelsChanged = !!dirtyRect && !imageDataRegionEquals(currentImage, result.image, dirtyRect, readRect);
    if (!pixelsChanged) {
      rememberReappliedFill(result.bounds);
      return true;
    }
    withDocumentMutation([{ layer, rect: dirtyRect }], () => {
      markLayerDirty(layer, dirtyRect);
      context.putImageData(result.image, readRect.x, readRect.y,
        dirtyRect.x - readRect.x, dirtyRect.y - readRect.y,
        dirtyRect.w, dirtyRect.h);
      invalidateCompositeRect(dirtyRect);
      commitReappliedFillHistory();
    });
    return true;
  } catch (error) {
    if (!isPixelAbortError(error)) {
      console.error('Не удалось повторно применить заливку:', error);
      showOperationError('Не удалось обновить заливку. Предыдущее изображение и история восстановлены.');
    }
    return false;
  } finally {
    endPixelOperation(operation);
  }
}

async function doWandAsync(cx, cy, push = true, options = {}) {
  if (pixelOperationPending || savingProject || documentRecoveryRequired) return false;
  const layer = activeLayer();
  if (!layer) return false;
  const width = layer.canvas.width;
  const height = layer.canvas.height;
  const x = Math.floor(cx);
  const y = Math.floor(cy);
  if (x < 0 || y < 0 || x >= width || y >= height) return false;
  const originalSelection = state.selection;
  const requestedMode = ['add', 'subtract', 'intersect'].includes(options.mode) ? options.mode : 'replace';
  const baseSelection = Object.prototype.hasOwnProperty.call(options, 'baseSelection')
    ? options.baseSelection
    : originalSelection;
  if (!baseSelection && (requestedMode === 'subtract' || requestedMode === 'intersect')) return true;
  const mode = requestedMode;
  const operation = beginPixelOperation();
  const layerIndex = state.activeLayerIndex;
  const originalLastWand = state.lastWand;
  const operationId = Number.isSafeInteger(options.operationId) ? options.operationId : ++wandOperationSequence;
  const sourceSnapshot = state.history[state.historyIndex];
  const tolerance = sensitivityTolerance();
  try {
    const result = await computeLayerFloodMask(layer, x, y, tolerance, null, operation);
    operation.throwIfCancelled();
    if (state.layers[layerIndex] !== layer || layer.canvas.width !== width || layer.canvas.height !== height ||
        state.history[state.historyIndex] !== sourceSnapshot) return false;
    let nextSelection;
    if (mode !== 'replace' && baseSelection) {
      nextSelection = await combineWandSelectionAsync(baseSelection, result.mask, mode, operation);
    } else {
      nextSelection = result.mask.count ? { type: 'mask', ...result.mask } : null;
    }
    operation.throwIfCancelled();
    if (state.layers[layerIndex] !== layer || state.history[state.historyIndex] !== sourceSnapshot) return false;
    const selectionChanged = !selectionEquals(originalSelection, nextSelection);
    if (selectionChanged) {
      state.selection = nextSelection;
      invalidateMaskCaches();
      if (push) pushHistory();
    }
    const previousWandEntry = originalLastWand?.operationId === operationId &&
      originalLastWand.historyEntryCreated === true && originalLastWand.historyIndex === state.historyIndex;
    state.lastWand = {
      x, y, mode, baseSelection, operationId,
      historyIndex: state.historyIndex,
      historyEntryCreated: selectionChanged ? (push || previousWandEntry) : previousWandEntry,
    };
    updateInfo();
    renderOverlay();
    return true;
  } catch (error) {
    state.selection = originalSelection;
    state.lastWand = originalLastWand;
    invalidateMaskCaches();
    if (!isPixelAbortError(error)) {
      console.error('Wand operation failed:', error);
      showOperationError('Не удалось построить выделение. Прежнее выделение сохранено.');
    }
    updateInfo();
    renderOverlay();
    return false;
  } finally {
    endPixelOperation(operation);
  }
}

async function reapplyLastWandSelection() {
  const last = state.lastWand;
  if (!last) return false;
  const hasHistoryEntry = Number.isSafeInteger(last.operationId) && last.historyEntryCreated === true &&
    last.historyIndex === state.historyIndex;
  const previousSelection = state.selection;
  const success = await doWandAsync(last.x, last.y, false, {
    mode: last.mode || 'replace',
    baseSelection: last.baseSelection ?? null,
    operationId: last.operationId,
  });
  if (!success) return false;
  const selectionChanged = !selectionEquals(state.selection, previousSelection);
  if (selectionChanged) {
    if (hasHistoryEntry) replaceTopHistory({ preservePixelCoverage: true });
    else pushHistory();
    state.lastWand = {
      ...state.lastWand,
      historyIndex: state.historyIndex,
      historyEntryCreated: true,
    };
  } else if (state.lastWand) {
    state.lastWand = {
      ...state.lastWand,
      historyIndex: state.historyIndex,
      historyEntryCreated: hasHistoryEntry,
    };
  }
  return true;
}

function pickColor(cx, cy, btn) {
  const x = Math.floor(cx), y = Math.floor(cy);
  if (x < 0 || y < 0 || x >= state.canvasW || y >= state.canvasH) return;

  let composite = null;
  try {
    for (const layer of state.layers) {
      if (!layer.visible) continue;
      const lctx = layer.canvas.getContext('2d', { willReadFrequently: true });
      if (!lctx) throw new Error('Не удалось получить контекст видимого слоя.');
      const pixel = lctx.getImageData(x, y, 1, 1).data;
      if (pixel[3] === 0) continue;
      composite = compositeSolidColors(Array.from(pixel), composite);
    }
  } catch (err) {
    console.error('Не удалось выбрать цвет пикселя:', err);
    showOperationError('Не удалось прочитать цвет пикселя. Изображение не изменено.');
    return;
  }

  const f = state.floating;
  if (f) {
    const angle = f.angle || 0, cos = Math.cos(angle), sin = Math.sin(angle);
    const px = x + 0.5 - (f.x + f.w / 2);
    const py = y + 0.5 - (f.y + f.h / 2);
    const lx = px * cos + py * sin + f.w / 2;
    const ly = -px * sin + py * cos + f.h / 2;
    if (lx >= 0 && ly >= 0 && lx < f.w && ly < f.h && f.canvas?.width && f.canvas?.height) {
      try {
        const sx = Math.min(f.canvas.width - 1, Math.floor(lx * f.canvas.width / f.w));
        const sy = Math.min(f.canvas.height - 1, Math.floor(ly * f.canvas.height / f.h));
        const fctx = f.canvas.getContext('2d', { willReadFrequently: true });
        if (fctx) {
          const src = fctx.getImageData(sx, sy, 1, 1).data;
          if (src[3] > 0) composite = compositeSolidColors(Array.from(src), composite);
        }
      } catch (err) {
        console.error('Не удалось прочитать цвет плавающего выделения:', err);
        showOperationError('Не удалось прочитать цвет выделения. Изображение не изменено.');
        return;
      }
    }
  }
  const c = composite ? composite.slice() : [0, 0, 0, 0];
  if (btn === 0) setPrimary(c, { reapply: false });
  else setSecondary(c, { reapply: false });
}


