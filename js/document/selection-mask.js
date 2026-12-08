'use strict';

const MASK_STORAGE_TILE_SIZE = 256;
const MASK_DENSE_MAX_BYTES = 8 * 1024 * 1024;

function maskStorageKey(tx, ty) {
  return `${tx}:${ty}`;
}

function maskTileDimensions(mask, tx, ty) {
  const x = tx * MASK_STORAGE_TILE_SIZE;
  const y = ty * MASK_STORAGE_TILE_SIZE;
  return {
    x,
    y,
    width: Math.min(MASK_STORAGE_TILE_SIZE, mask.w - x),
    height: Math.min(MASK_STORAGE_TILE_SIZE, mask.h - y),
  };
}

function maskTileSelectedCount(mask, value, tx, ty) {
  const dimensions = maskTileDimensions(mask, tx, ty);
  const pixels = dimensions.width * dimensions.height;
  if (value === true || (value === undefined && mask.full === true)) return pixels;
  if (value === false || value === null || value === undefined) return 0;
  let count = 0;
  const total = pixels;
  const fullBytes = Math.floor(total / 8);
  for (let index = 0; index < fullBytes; index++) count += MASK_BYTE_POPCOUNT[value[index]];
  const remainder = total % 8;
  if (remainder) count += MASK_BYTE_POPCOUNT[value[fullBytes] & ((1 << remainder) - 1)];
  return count;
}

function maskStorageIdentity(mask) {
  return mask?.sparse === true ? mask.tiles : mask?.data || mask;
}

function maskAreaValue(width, height) {
  const area = width * height;
  return Number.isSafeInteger(area) ? area : BigInt(width) * BigInt(height);
}

function addMaskCounts(left, right) {
  return typeof left === 'bigint' || typeof right === 'bigint' ? BigInt(left) + BigInt(right) : left + right;
}

function subtractMaskCounts(left, right) {
  return typeof left === 'bigint' || typeof right === 'bigint' ? BigInt(left) - BigInt(right) : left - right;
}

function maskCountIsZero(value) {
  return value === 0 || value === 0n;
}

function maskStorageHasAt(mask, x, y, packedViews = false) {
  if (!mask || !Number.isSafeInteger(x) || !Number.isSafeInteger(y) || x < 0 || y < 0 || x >= mask.w || y >= mask.h) return false;
  if (mask.sparse === true) {
    const tx = Math.floor(x / MASK_STORAGE_TILE_SIZE);
    const ty = Math.floor(y / MASK_STORAGE_TILE_SIZE);
    const value = mask.tiles.get(maskStorageKey(tx, ty));
    if (value === undefined) return mask.full === true;
    if (typeof value === 'boolean') return value;
    const dimensions = maskTileDimensions(mask, tx, ty);
    const localIndex = (y - dimensions.y) * dimensions.width + x - dimensions.x;
    return !!(value[localIndex >>> 3] & (1 << (localIndex & 7)));
  }
  return maskStorageHas(mask, y * mask.w + x, packedViews);
}

function maskStorageHas(mask, index, packedViews = false) {
  if (!mask || !Number.isSafeInteger(index) || index < 0) return false;
  if (mask.sparse === true) {
    const area = maskAreaValue(mask.w, mask.h);
    if (typeof area === 'number' ? index >= area : BigInt(index) >= area) return false;
    return maskStorageHasAt(mask, index % mask.w, Math.floor(index / mask.w), packedViews);
  }
  const wrapped = !ArrayBuffer.isView(mask);
  const data = wrapped ? mask.data : mask;
  if (!data) return false;
  if ((wrapped && mask.packed === true) || (!wrapped && packedViews)) {
    const byteIndex = Math.floor(index / 8);
    return byteIndex < data.length && !!(data[byteIndex] & (1 << (index % 8)));
  }
  return index < data.length && data[index] === 1;
}

function maskHasAt(mask, x, y) {
  return maskStorageHasAt(mask, x, y);
}

function maskHas(mask, index) {
  return maskStorageHas(mask, index);
}

function setPackedMaskDataRange(data, start, end, selected) {
  if (start >= end) return;
  if (!selected) {
    while (start < end) {
      const byteIndex = Math.floor(start / 8);
      const offset = start % 8;
      const take = Math.min(8 - offset, end - start);
      const bits = ((1 << take) - 1) << offset;
      data[byteIndex] &= ~bits;
      start += take;
    }
    return;
  }
  const firstOffset = start % 8;
  if (firstOffset) {
    const take = Math.min(8 - firstOffset, end - start);
    data[Math.floor(start / 8)] |= ((1 << take) - 1) << firstOffset;
    start += take;
  }
  const fullByteEnd = Math.floor(end / 8);
  const firstFullByte = Math.floor(start / 8);
  if (fullByteEnd > firstFullByte) {
    data.fill(255, firstFullByte, fullByteEnd);
    start = fullByteEnd * 8;
  }
  if (start < end) data[Math.floor(start / 8)] |= (1 << (end - start)) - 1;
}

function sparseMaskTileBuffer(mask, tx, ty, create = false) {
  const key = maskStorageKey(tx, ty);
  const current = mask.tiles.get(key);
  if (current instanceof Uint8Array) return current;
  if (!create) return current;
  const dimensions = maskTileDimensions(mask, tx, ty);
  if (dimensions.width <= 0 || dimensions.height <= 0) return null;
  const data = new Uint8Array(Math.ceil(dimensions.width * dimensions.height / 8));
  if (current === undefined ? mask.full === true : current === true) {
    data.fill(255);
    const remainder = dimensions.width * dimensions.height & 7;
    if (remainder) data[data.length - 1] &= (1 << remainder) - 1;
  }
  mask.tiles.set(key, data);
  return data;
}

function compressSparseMaskTile(mask, tx, ty, data) {
  const dimensions = maskTileDimensions(mask, tx, ty);
  const pixels = dimensions.width * dimensions.height;
  const fullBytes = Math.floor(pixels / 8);
  let count = 0;
  let full = true;
  for (let index = 0; index < fullBytes; index++) {
    const value = data[index];
    count += MASK_BYTE_POPCOUNT[value];
    if (value !== 255) full = false;
  }
  const remainder = pixels % 8;
  if (remainder) {
    const expected = (1 << remainder) - 1;
    const value = data[fullBytes] & expected;
    count += MASK_BYTE_POPCOUNT[value];
    if (value !== expected) full = false;
  }
  const empty = count === 0;
  const key = maskStorageKey(tx, ty);
  if (full) {
    if (mask.full) mask.tiles.delete(key);
    else mask.tiles.set(key, true);
  } else if (empty) {
    if (mask.full) mask.tiles.set(key, false);
    else mask.tiles.delete(key);
  }
}

function maskStorageSetSpan(mask, y, left, right, selected = true, packedViews = false, clearBounds = true, missingDataMessage = 'Отсутствует буфер маски выделения.') {
  if (!mask || !Number.isSafeInteger(y) || y < 0 || y >= mask.h) return;
  left = Math.max(0, Math.floor(left));
  right = Math.min(mask.w, Math.ceil(right));
  if (right <= left) return;
  if (mask.sparse !== true) {
    if (!packedViews && clearBounds) {
      maskSetRange(mask, y * mask.w + left, y * mask.w + right, selected);
    } else {
      maskStorageSetRange(mask, y * mask.w + left, y * mask.w + right, selected, packedViews, clearBounds, missingDataMessage);
    }
    return;
  }
  if (clearBounds) mask.bounds = null;
  let x = left;
  while (x < right) {
    const tx = Math.floor(x / MASK_STORAGE_TILE_SIZE);
    const ty = Math.floor(y / MASK_STORAGE_TILE_SIZE);
    const dimensions = maskTileDimensions(mask, tx, ty);
    const segmentEnd = Math.min(right, dimensions.x + dimensions.width);
    const key = maskStorageKey(tx, ty);
    const current = mask.tiles.get(key);
    if (!(current === undefined && mask.full === !!selected) && !(typeof current === 'boolean' && current === !!selected)) {
      const data = sparseMaskTileBuffer(mask, tx, ty, true);
      const localStart = (y - dimensions.y) * dimensions.width + x - dimensions.x;
      setPackedMaskDataRange(data, localStart, localStart + segmentEnd - x, !!selected);
    }
    x = segmentEnd;
  }
}

function maskSetSpan(mask, y, left, right, selected = true) {
  return maskStorageSetSpan(mask, y, left, right, selected, false, true);
}

function maskStorageSetRange(mask, start, end, selected = true, packedViews = false, clearBounds = true, missingDataMessage = 'Отсутствует буфер маски выделения.', allowNullNoop = false) {
  if (!mask) {
    if (allowNullNoop) {
      start = Math.max(0, Math.floor(start));
      end = Math.max(start, Math.floor(end));
      if (start >= end) return;
    }
    throw new Error(missingDataMessage);
  }
  start = Math.max(0, Math.floor(start));
  end = Math.max(start, Math.floor(end));
  if (start >= end) return;
  if (mask.sparse === true) {
    const total = maskAreaValue(mask.w, mask.h);
    if (typeof total === 'bigint') throw new RangeError('Use coordinate-based mask spans for this document size.');
    end = Math.min(end, total);
    if (start >= end) return;
    if (clearBounds) mask.bounds = null;
    while (start < end) {
      const y = Math.floor(start / mask.w);
      const rowEnd = Math.min(end, (y + 1) * mask.w);
      let cursor = start;
      while (cursor < rowEnd) {
        const x = cursor - y * mask.w;
        const tx = Math.floor(x / MASK_STORAGE_TILE_SIZE);
        const ty = Math.floor(y / MASK_STORAGE_TILE_SIZE);
        const dimensions = maskTileDimensions(mask, tx, ty);
        const segmentEnd = Math.min(rowEnd, y * mask.w + dimensions.x + dimensions.width);
        const key = maskStorageKey(tx, ty);
        const current = mask.tiles.get(key);
        if (!(current === undefined && mask.full === !!selected) && !(typeof current === 'boolean' && current === !!selected)) {
          const data = sparseMaskTileBuffer(mask, tx, ty, true);
          const localY = y - dimensions.y;
          const localStart = localY * dimensions.width + x - dimensions.x;
          const localEnd = localStart + segmentEnd - cursor;
          setPackedMaskDataRange(data, localStart, localEnd, !!selected);
        }
        cursor = segmentEnd;
      }
      start = rowEnd;
    }
    return;
  }
  const wrapped = !ArrayBuffer.isView(mask);
  const data = wrapped ? mask.data : mask;
  if (!data) throw new Error(missingDataMessage);
  if (clearBounds && wrapped) mask.bounds = null;
  const packed = packedViews || (wrapped && mask.packed === true);
  if (!packed) {
    data.fill(selected ? 1 : 0, start, end);
    return;
  }
  setPackedMaskDataRange(data, start, end, !!selected);
}

function maskSetRange(mask, start, end, selected = true) {
  return maskStorageSetRange(mask, start, end, selected, false, true);
}

function mutatePackedMaskRange(data, start, end, mode) {
  let delta = 0;
  while (start < end) {
    const byteIndex = Math.floor(start / 8);
    const offset = start % 8;
    const take = Math.min(8 - offset, end - start);
    const rangeMask = ((1 << take) - 1) << offset;
    const before = data[byteIndex] & rangeMask;
    const after = mode === 'add' ? rangeMask : mode === 'subtract' ? 0 : before ^ rangeMask;
    delta += MASK_BYTE_POPCOUNT[after] - MASK_BYTE_POPCOUNT[before];
    data[byteIndex] = (data[byteIndex] & ~rangeMask) | after;
    start += take;
  }
  return delta;
}

function setSparseMaskTileUniform(mask, tx, ty, selected) {
  const key = maskStorageKey(tx, ty);
  if (!!selected === (mask.full === true)) mask.tiles.delete(key);
  else mask.tiles.set(key, !!selected);
}

function maskUpdateRect(mask, x0, y0, x1, y1, mode = 'add') {
  if (!mask || !['add', 'subtract', 'invert'].includes(mode)) return 0;
  x0 = Math.max(0, Math.floor(x0));
  y0 = Math.max(0, Math.floor(y0));
  x1 = Math.min(mask.w, Math.ceil(x1));
  y1 = Math.min(mask.h, Math.ceil(y1));
  if (x1 <= x0 || y1 <= y0) return 0;
  mask.bounds = null;
  if (mask.sparse !== true) {
    let delta = 0;
    for (let y = y0; y < y1; y++) delta += mutatePackedMaskRange(mask.data, y * mask.w + x0, y * mask.w + x1, mode);
    return delta;
  }
  const totalPixels = maskAreaValue(mask.w, mask.h);
  const areaNumber = (x1 - x0) * (y1 - y0);
  const area = Number.isSafeInteger(areaNumber) ? areaNumber : BigInt(x1 - x0) * BigInt(y1 - y0);
  const totalBig = typeof totalPixels === 'bigint' ? totalPixels : BigInt(totalPixels);
  const areaBig = typeof area === 'bigint' ? area : BigInt(area);
  const coversDocument = x0 === 0 && y0 === 0 && x1 === mask.w && y1 === mask.h;
  if (coversDocument) {
    const previousCount = countMask(mask, totalPixels);
    if (mode === 'add' || mode === 'subtract') {
      mask.full = mode === 'add';
      mask.tiles.clear();
      if (mode === 'add') return typeof totalPixels === 'bigint' ? totalPixels - BigInt(previousCount) : totalPixels - previousCount;
      return -previousCount;
    }
    mask.full = !mask.full;
    for (const [key, value] of mask.tiles) {
      if (typeof value === 'boolean') {
        const nextValue = !value;
        if (nextValue === mask.full) mask.tiles.delete(key);
        else mask.tiles.set(key, nextValue);
      } else {
        for (let index = 0; index < value.length; index++) value[index] = ~value[index];
        const [tx, ty] = key.split(':').map(Number);
        const pixels = maskTileDimensions(mask, tx, ty).width * maskTileDimensions(mask, tx, ty).height;
        const remainder = pixels & 7;
        if (remainder) value[value.length - 1] &= (1 << remainder) - 1;
        compressSparseMaskTile(mask, tx, ty, value);
      }
    }
    return typeof totalPixels === 'bigint' ? totalPixels - BigInt(previousCount) * 2n : totalPixels - previousCount * 2;
  }
  if (mode === 'add' && !mask.full && mask.tiles.size === 0 && areaBig > totalBig / 2n) {
    mask.full = true;
    maskUpdateRect(mask, 0, 0, mask.w, y0, 'subtract');
    maskUpdateRect(mask, 0, y1, mask.w, mask.h, 'subtract');
    maskUpdateRect(mask, 0, y0, x0, y1, 'subtract');
    maskUpdateRect(mask, x1, y0, mask.w, y1, 'subtract');
    return area;
  }
  let delta = typeof area === 'bigint' ? 0n : 0;
  const tx0 = Math.floor(x0 / MASK_STORAGE_TILE_SIZE);
  const ty0 = Math.floor(y0 / MASK_STORAGE_TILE_SIZE);
  const tx1 = Math.floor((x1 - 1) / MASK_STORAGE_TILE_SIZE);
  const ty1 = Math.floor((y1 - 1) / MASK_STORAGE_TILE_SIZE);
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const dimensions = maskTileDimensions(mask, tx, ty);
      const left = Math.max(x0, dimensions.x);
      const top = Math.max(y0, dimensions.y);
      const right = Math.min(x1, dimensions.x + dimensions.width);
      const bottom = Math.min(y1, dimensions.y + dimensions.height);
      if (right <= left || bottom <= top) continue;
      const key = maskStorageKey(tx, ty);
      const current = mask.tiles.get(key);
      const coversTile = left === dimensions.x && top === dimensions.y &&
        right === dimensions.x + dimensions.width && bottom === dimensions.y + dimensions.height;
      if (coversTile) {
        const oldCount = maskTileSelectedCount(mask, current, tx, ty);
        const total = dimensions.width * dimensions.height;
        let nextCount;
        if (mode === 'add') {
          nextCount = total;
          setSparseMaskTileUniform(mask, tx, ty, true);
        } else if (mode === 'subtract') {
          nextCount = 0;
          setSparseMaskTileUniform(mask, tx, ty, false);
        } else if (current instanceof Uint8Array) {
          const inverted = current.slice();
          for (let index = 0; index < inverted.length; index++) inverted[index] = ~inverted[index];
          const remainder = total & 7;
          if (remainder) inverted[inverted.length - 1] &= (1 << remainder) - 1;
          nextCount = total - oldCount;
          if (nextCount === total) setSparseMaskTileUniform(mask, tx, ty, true);
          else if (nextCount === 0) setSparseMaskTileUniform(mask, tx, ty, false);
          else mask.tiles.set(key, inverted);
        } else {
          const currentSelected = current === undefined ? mask.full === true : current;
          nextCount = currentSelected ? 0 : total;
          setSparseMaskTileUniform(mask, tx, ty, !currentSelected);
        }
        delta = typeof delta === 'bigint' ? delta + BigInt(nextCount - oldCount) : delta + nextCount - oldCount;
        continue;
      }
      const data = sparseMaskTileBuffer(mask, tx, ty, true);
      let tileDelta = 0;
      for (let y = top; y < bottom; y++) {
        const localStart = (y - dimensions.y) * dimensions.width + left - dimensions.x;
        tileDelta += mutatePackedMaskRange(data, localStart, localStart + right - left, mode);
      }
      compressSparseMaskTile(mask, tx, ty, data);
      delta = typeof delta === 'bigint' ? delta + BigInt(tileDelta) : delta + tileDelta;
    }
  }
  return delta;
}

function maskSetRect(mask, x0, y0, x1, y1) {
  return maskUpdateRect(mask, x0, y0, x1, y1, 'add');
}

function intersectSparseMaskRect(source, x0, y0, x1, y1) {
  const result = createPackedMask(source.w, source.h);
  x0 = Math.max(0, Math.floor(x0));
  y0 = Math.max(0, Math.floor(y0));
  x1 = Math.min(source.w, Math.ceil(x1));
  y1 = Math.min(source.h, Math.ceil(y1));
  const totalArea = maskAreaValue(source.w, source.h);
  let count = typeof totalArea === 'bigint' ? 0n : 0;
  let minX = source.w;
  let minY = source.h;
  let maxX = -1;
  let maxY = -1;
  if (source.sparse !== true || x1 <= x0 || y1 <= y0) {
    result.count = 0;
    result.bounds = null;
    return result;
  }
  if (source.full === true) {
    const area = maskAreaValue(x1 - x0, y1 - y0);
    maskSetRect(result, x0, y0, x1, y1);
    let excluded = typeof area === 'bigint' ? 0n : 0;
    forEachMaskRowSpan(source, x0, y0, x1 - x0, y1 - y0, false, (row, left, right) => {
      const spanWidth = right - left;
      maskUpdateRect(result, x0 + left, y0 + row, x0 + right, y0 + row + 1, 'subtract');
      excluded = addMaskCounts(excluded, typeof area === 'bigint' ? BigInt(spanWidth) : spanWidth);
    });
    result.count = subtractMaskCounts(area, excluded);
    result.bounds = null;
    return result;
  }
  if (!source.tiles?.size) {
    result.count = 0;
    result.bounds = null;
    return result;
  }
  const documentTileColumns = Math.ceil(source.w / MASK_STORAGE_TILE_SIZE);
  const documentTileRows = Math.ceil(source.h / MASK_STORAGE_TILE_SIZE);
  const documentTileCount = BigInt(documentTileColumns) * BigInt(documentTileRows);
  const rectangleTileX0 = Math.floor(x0 / MASK_STORAGE_TILE_SIZE);
  const rectangleTileY0 = Math.floor(y0 / MASK_STORAGE_TILE_SIZE);
  const rectangleTileX1 = Math.floor((x1 - 1) / MASK_STORAGE_TILE_SIZE);
  const rectangleTileY1 = Math.floor((y1 - 1) / MASK_STORAGE_TILE_SIZE);
  const rectangleGridTileCount = BigInt(rectangleTileX1 - rectangleTileX0 + 1) * BigInt(rectangleTileY1 - rectangleTileY0 + 1);
  const rectangleIsTileAligned = x0 % MASK_STORAGE_TILE_SIZE === 0 && y0 % MASK_STORAGE_TILE_SIZE === 0 &&
    (x1 === source.w || x1 % MASK_STORAGE_TILE_SIZE === 0) &&
    (y1 === source.h || y1 % MASK_STORAGE_TILE_SIZE === 0);
  if (result.sparse === true && source.full !== true && rectangleIsTileAligned &&
      BigInt(source.tiles.size) === documentTileCount && rectangleGridTileCount > documentTileCount - rectangleGridTileCount) {
    let completeFullTileGrid = true;
    for (const [key, value] of source.tiles) {
      if (value !== true) {
        completeFullTileGrid = false;
        break;
      }
      const separator = key.indexOf(':');
      if (separator <= 0) {
        completeFullTileGrid = false;
        break;
      }
      const tx = Number(key.slice(0, separator));
      const ty = Number(key.slice(separator + 1));
      if (!Number.isSafeInteger(tx) || !Number.isSafeInteger(ty) ||
          tx < 0 || ty < 0 || tx >= documentTileColumns || ty >= documentTileRows ||
          key !== maskStorageKey(tx, ty)) {
        completeFullTileGrid = false;
        break;
      }
    }
    if (completeFullTileGrid) {
      const retainedTiles = new Map();
      for (const [key, value] of source.tiles) {
        const separator = key.indexOf(':');
        const tx = Number(key.slice(0, separator));
        const ty = Number(key.slice(separator + 1));
        if (tx >= rectangleTileX0 && tx <= rectangleTileX1 && ty >= rectangleTileY0 && ty <= rectangleTileY1) {
          retainedTiles.set(key, value);
        }
      }
      result.tiles = retainedTiles;
      result.count = maskAreaValue(x1 - x0, y1 - y0);
      result.bounds = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      return result;
    }
  }
  const tx0 = Math.floor(x0 / MASK_STORAGE_TILE_SIZE);
  const ty0 = Math.floor(y0 / MASK_STORAGE_TILE_SIZE);
  const tx1 = Math.floor((x1 - 1) / MASK_STORAGE_TILE_SIZE);
  const ty1 = Math.floor((y1 - 1) / MASK_STORAGE_TILE_SIZE);
  const tileColumns = tx1 - tx0 + 1;
  const tileRows = ty1 - ty0 + 1;
  const rectangleTileCount = BigInt(tileColumns) * BigInt(tileRows);
  const enumerateRectangle = rectangleTileCount < BigInt(source.tiles.size);
  const appendSpan = (y, left, right) => {
    if (right <= left) return;
    maskSetSpan(result, y, left, right, true);
    count = addMaskCounts(count, right - left);
    if (left < minX) minX = left;
    if (right - 1 > maxX) maxX = right - 1;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  const appendTile = (tx, ty, value) => {
    if (value === undefined || value === false || value === null) return;
    const dimensions = maskTileDimensions(source, tx, ty);
    const left = Math.max(x0, dimensions.x);
    const top = Math.max(y0, dimensions.y);
    const right = Math.min(x1, dimensions.x + dimensions.width);
    const bottom = Math.min(y1, dimensions.y + dimensions.height);
    if (right <= left || bottom <= top) return;
    if (value === true) {
      const coversTile = left === dimensions.x && top === dimensions.y &&
        right === dimensions.x + dimensions.width && bottom === dimensions.y + dimensions.height;
      if (result.sparse === true && coversTile) {
        result.tiles.set(maskStorageKey(tx, ty), true);
        count = addMaskCounts(count, dimensions.width * dimensions.height);
      } else {
        count = addMaskCounts(count, maskSetRect(result, left, top, right, bottom));
      }
      minX = Math.min(minX, left);
      minY = Math.min(minY, top);
      maxX = Math.max(maxX, right - 1);
      maxY = Math.max(maxY, bottom - 1);
      return;
    }
    if (!(value instanceof Uint8Array)) return;
    for (let y = top; y < bottom; y++) {
      const localRowStart = (y - dimensions.y) * dimensions.width;
      let x = left;
      let runStart = -1;
      while (x < right) {
        const localIndex = localRowStart + x - dimensions.x;
        const bitOffset = localIndex & 7;
        const take = Math.min(8 - bitOffset, right - x);
        const bits = (value[localIndex >>> 3] >>> bitOffset) & ((1 << take) - 1);
        const fullBits = (1 << take) - 1;
        if (bits === fullBits) {
          if (runStart < 0) runStart = x;
          x += take;
          continue;
        }
        if (bits === 0) {
          if (runStart >= 0) {
            appendSpan(y, runStart, x);
            runStart = -1;
          }
          x += take;
          continue;
        }
        for (let bit = 0; bit < take; bit++) {
          const selected = !!(bits & (1 << bit));
          const pixelX = x + bit;
          if (selected && runStart < 0) runStart = pixelX;
          else if (!selected && runStart >= 0) {
            appendSpan(y, runStart, pixelX);
            runStart = -1;
          }
        }
        x += take;
      }
      if (runStart >= 0) appendSpan(y, runStart, right);
    }
  };
  if (enumerateRectangle) {
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) appendTile(tx, ty, source.tiles.get(maskStorageKey(tx, ty)));
    }
  } else {
    for (const [key, value] of source.tiles) {
      const separator = key.indexOf(':');
      if (separator <= 0) continue;
      const tx = Number(key.slice(0, separator));
      const ty = Number(key.slice(separator + 1));
      if (!Number.isSafeInteger(tx) || !Number.isSafeInteger(ty) || tx < tx0 || tx > tx1 || ty < ty0 || ty > ty1) continue;
      appendTile(tx, ty, value);
    }
  }
  result.count = count;
  result.bounds = maxX >= minX && maxY >= minY
    ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
    : null;
  return result;
}

function createPackedMask(w, h) {
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 1 || h < 1) {
    throw new RangeError('Размеры маски выделения должны быть положительными безопасными целыми числами.');
  }
  const pixels = w * h;
  if (Number.isSafeInteger(pixels) && pixels <= MASK_DENSE_MAX_BYTES * 8) {
    return { data: new Uint8Array(Math.ceil(pixels / 8)), packed: true, w, h, count: 0, bounds: null };
  }
  return { sparse: true, full: false, tiles: new Map(), packed: true, w, h, count: 0, bounds: null };
}

function createEmptySelectionMask(w, h) {
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 1 || h < 1) {
    throw new RangeError('Размеры маски выделения должны быть положительными безопасными целыми числами.');
  }
  return { type: 'mask', sparse: true, full: false, tiles: new Map(), packed: true, w, h, count: 0, bounds: null };
}

function selectionHasPixels(selection) {
  if (!selection) return false;
  if (selection.type === 'rect') return Number.isFinite(selection.w) && Number.isFinite(selection.h) && selection.w > 0 && selection.h > 0;
  return !maskCountIsZero(selection.count ?? countMask(selection));
}

function cloneMask(mask) {
  if (!mask) return null;
  if (mask.sparse === true) {
    const tiles = new Map();
    for (const [key, value] of mask.tiles) tiles.set(key, value instanceof Uint8Array ? value.slice() : value);
    return { sparse: true, full: mask.full === true, tiles, packed: true, w: mask.w, h: mask.h,
      count: mask.count || 0, bounds: mask.bounds ? { ...mask.bounds } : null };
  }
  return { data: new Uint8Array(mask.data), packed: mask.packed === true, w: mask.w, h: mask.h,
    count: mask.count || 0, bounds: mask.bounds ? { ...mask.bounds } : null };
}

function forEachMaskRowSpan(mask, xOffset, yOffset, width, height, selected, callback) {
  if (!mask || typeof callback !== 'function' || !Number.isSafeInteger(xOffset) || !Number.isSafeInteger(yOffset) ||
      !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || xOffset < 0 || yOffset < 0 || width <= 0 || height <= 0) return;
  const maskWidth = mask.w;
  const maskHeight = mask.h;
  if (!Number.isSafeInteger(maskWidth) || !Number.isSafeInteger(maskHeight) || maskWidth <= 0 || maskHeight <= 0 ||
      xOffset + width > maskWidth || yOffset + height > maskHeight) return;
  if (mask.sparse === true) {
    const overridesByRow = new Map();
    const queryRight = xOffset + width;
    const tileX0 = Math.floor(xOffset / MASK_STORAGE_TILE_SIZE);
    const tileX1 = Math.floor((queryRight - 1) / MASK_STORAGE_TILE_SIZE);
    const tileY0 = Math.floor(yOffset / MASK_STORAGE_TILE_SIZE);
    const tileY1 = Math.floor((yOffset + height - 1) / MASK_STORAGE_TILE_SIZE);
    const tileColumns = tileX1 - tileX0 + 1;
    const tileRows = tileY1 - tileY0 + 1;
    const queryTileCount = tileColumns * tileRows;
    const enumerateQueryTiles = Number.isSafeInteger(queryTileCount)
      ? queryTileCount < mask.tiles.size
      : BigInt(tileColumns) * BigInt(tileRows) < BigInt(mask.tiles.size);
    const appendOverride = (tx, ty, value) => {
      if (value === undefined || !Number.isSafeInteger(tx) || !Number.isSafeInteger(ty) ||
          tx < tileX0 || tx > tileX1 || ty < tileY0 || ty > tileY1) return;
      const dimensions = maskTileDimensions(mask, tx, ty);
      if (dimensions.width <= 0 || dimensions.height <= 0 ||
          dimensions.x >= queryRight || dimensions.x + dimensions.width <= xOffset) return;
      let entries = overridesByRow.get(ty);
      if (!entries) overridesByRow.set(ty, entries = []);
      entries.push({ tx, value, dimensions });
    };
    if (enumerateQueryTiles) {
      for (let ty = tileY0; ty <= tileY1; ty++) {
        for (let tx = tileX0; tx <= tileX1; tx++) {
          appendOverride(tx, ty, mask.tiles.get(maskStorageKey(tx, ty)));
        }
      }
    } else {
      for (const [key, value] of mask.tiles) {
        const separator = key.indexOf(':');
        if (separator <= 0) continue;
        const tx = Number(key.slice(0, separator));
        const ty = Number(key.slice(separator + 1));
        if (key !== maskStorageKey(tx, ty)) continue;
        appendOverride(tx, ty, value);
      }
    }
    for (const entries of overridesByRow.values()) entries.sort((a, b) => a.tx - b.tx);
    const defaultMatches = mask.full === selected;
    const rowGroups = (function* () {
      if (defaultMatches) {
        for (let row = 0; row < height; row++) yield row;
        return;
      }
      for (const ty of [...overridesByRow.keys()].sort((a, b) => a - b)) {
        const top = Math.max(yOffset, ty * MASK_STORAGE_TILE_SIZE);
        const bottom = Math.min(yOffset + height, (ty + 1) * MASK_STORAGE_TILE_SIZE);
        for (let y = top; y < bottom; y++) yield y - yOffset;
      }
    })();
    for (const row of rowGroups) {
      const absoluteY = yOffset + row;
      const bounds = selected ? mask.bounds : null;
      if (bounds && (absoluteY < bounds.y || absoluteY >= bounds.y + bounds.h)) continue;
      const left = bounds ? Math.max(xOffset, bounds.x) : xOffset;
      const right = bounds ? Math.min(xOffset + width, bounds.x + bounds.w) : xOffset + width;
      if (right <= left) continue;
      const ty = Math.floor(absoluteY / MASK_STORAGE_TILE_SIZE);
      const entries = overridesByRow.get(ty) || [];
      const intervals = [];
      for (const entry of entries) {
        const { value, dimensions } = entry;
        const tileLeft = dimensions.x;
        const tileRight = tileLeft + dimensions.width;
        const segmentLeft = Math.max(left, tileLeft);
        const segmentRight = Math.min(right, tileRight);
        if (segmentRight <= segmentLeft || value === undefined) continue;
        if (typeof value === 'boolean') {
          if (defaultMatches ? value !== selected : value === selected) {
            intervals.push([segmentLeft, segmentRight]);
          }
          continue;
        }
        const localY = absoluteY - dimensions.y;
        let runStart = -1;
        for (let x = segmentLeft; x < segmentRight; x++) {
          const localIndex = localY * dimensions.width + x - dimensions.x;
          const matches = !!(value[localIndex >>> 3] & (1 << (localIndex & 7))) === selected;
          const intervalMatches = defaultMatches ? !matches : matches;
          if (intervalMatches && runStart < 0) runStart = x;
          else if (!intervalMatches && runStart >= 0) {
            intervals.push([runStart, x]);
            runStart = -1;
          }
        }
        if (runStart >= 0) intervals.push([runStart, segmentRight]);
      }
      if (!intervals.length && !defaultMatches) continue;
      if (defaultMatches) {
        let cursor = left;
        for (const [holeLeft, holeRight] of intervals) {
          if (holeLeft > cursor) callback(row, cursor - xOffset, holeLeft - xOffset);
          cursor = Math.max(cursor, holeRight);
        }
        if (cursor < right) callback(row, cursor - xOffset, right - xOffset);
      } else {
        for (const [runLeft, runRight] of intervals) callback(row, runLeft - xOffset, runRight - xOffset);
      }
    }
    return;
  }
  const data = mask.data;
  if (!data) return;
  const packed = mask.packed === true;
  for (let row = 0; row < height; row++) {
    const rowStart = (yOffset + row) * maskWidth + xOffset;
    let x = 0;
    let runStart = -1;
    while (x < width) {
      if (packed) {
        const index = rowStart + x;
        const bitOffset = index % 8;
        const take = Math.min(8 - bitOffset, width - x);
        const byte = data[Math.floor(index / 8)] || 0;
        const bits = (byte >>> bitOffset) & ((1 << take) - 1);
        const fullBits = (1 << take) - 1;
        if (selected ? bits === 0 : bits === fullBits) {
          if (runStart >= 0) { callback(row, runStart, x); runStart = -1; }
          x += take;
          continue;
        }
        if (selected ? bits === fullBits : bits === 0) {
          if (runStart < 0) runStart = x;
          x += take;
          continue;
        }
        for (let bit = 0; bit < take; bit++) {
          const matches = !!(bits & (1 << bit)) === selected;
          if (matches) { if (runStart < 0) runStart = x + bit; }
          else if (runStart >= 0) { callback(row, runStart, x + bit); runStart = -1; }
        }
        x += take;
      } else {
        const matches = maskHas(mask, rowStart + x) === selected;
        if (matches) { if (runStart < 0) runStart = x; }
        else if (runStart >= 0) { callback(row, runStart, x); runStart = -1; }
        x++;
      }
    }
    if (runStart >= 0) callback(row, runStart, width);
  }
}

const MASK_BYTE_POPCOUNT = (() => {
  const counts = new Uint8Array(256);
  for (let value = 1; value < 256; value++) counts[value] = counts[value >> 1] + (value & 1);
  return counts;
})();

function countMask(mask, pixels = mask ? maskAreaValue(mask.w, mask.h) : 0) {
  if (!mask || (typeof pixels === 'bigint' ? pixels <= 0n : !Number.isSafeInteger(pixels) || pixels <= 0)) return 0;
  if (mask.sparse === true) {
    const useBigInt = typeof pixels === 'bigint';
    let count = mask.full === true ? pixels : useBigInt ? 0n : 0;
    for (const [key, value] of mask.tiles) {
      const [tx, ty] = key.split(':').map(Number);
      const dimensions = maskTileDimensions(mask, tx, ty);
      const tilePixels = dimensions.width * dimensions.height;
      const delta = maskTileSelectedCount(mask, value, tx, ty) - (mask.full === true ? tilePixels : 0);
      count = useBigInt ? count + BigInt(delta) : count + delta;
    }
    return count;
  }
  if (typeof pixels === 'bigint') return 0;
  if (!ArrayBuffer.isView(mask) && mask.packed === true && mask.data) {
    const fullBytes = Math.floor(pixels / 8);
    const remainder = pixels % 8;
    const bytes = Math.min(fullBytes, mask.data.length);
    let count = 0;
    for (let i = 0; i < bytes; i++) count += MASK_BYTE_POPCOUNT[mask.data[i]];
    if (remainder && fullBytes < mask.data.length) count += MASK_BYTE_POPCOUNT[mask.data[fullBytes] & ((1 << remainder) - 1)];
    return count;
  }
  let count = 0;
  for (let i = 0; i < pixels; i++) if (maskHas(mask, i)) count++;
  return count;
}
