'use strict';

var PixelCore = (() => {
  const TILE_SIZE = 256;

  const MASK_DENSE_MAX_BYTES = 8 * 1024 * 1024;
  const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 4;

  function packedMaskByteIndex(index) {
    if (!Number.isSafeInteger(index) || index < 0) return -1;
    return Math.floor(index / 8);
  }

  function maskTileKey(tx, ty) {
    return `${tx}:${ty}`;
  }

  function pixelTileKey(tx, ty) {
    return `${tx}:${ty}`;
  }

  function maskTileDimensions(mask, tx, ty) {
    const x = tx * TILE_SIZE;
    const y = ty * TILE_SIZE;
    return { x, y, width: Math.min(TILE_SIZE, mask.w - x), height: Math.min(TILE_SIZE, mask.h - y) };
  }

  function maskHasAt(mask, x, y) {
    if (!mask || !Number.isSafeInteger(x) || !Number.isSafeInteger(y) || x < 0 || y < 0 || x >= mask.w || y >= mask.h) return false;
    if (mask.sparse === true) {
      const tx = Math.floor(x / TILE_SIZE);
      const ty = Math.floor(y / TILE_SIZE);
      const value = mask.tiles.get(maskTileKey(tx, ty));
      if (value === undefined) return mask.full === true;
      if (typeof value === 'boolean') return value;
      const dimensions = maskTileDimensions(mask, tx, ty);
      const localIndex = (y - dimensions.y) * dimensions.width + x - dimensions.x;
      return !!(value[localIndex >>> 3] & (1 << (localIndex & 7)));
    }
    return maskHas(mask, y * mask.w + x);
  }

  function maskHas(mask, index) {
    if (!mask || !Number.isSafeInteger(index) || index < 0) return false;
    if (mask.sparse === true) {
      const area = mask.w * mask.h;
      if (Number.isSafeInteger(area) ? index >= area : BigInt(index) >= BigInt(mask.w) * BigInt(mask.h)) return false;
      return maskHasAt(mask, index % mask.w, Math.floor(index / mask.w));
    }
    const data = ArrayBuffer.isView(mask) ? mask : mask.data;
    if (!data) return false;
    if (ArrayBuffer.isView(mask) || mask.packed === true) {
      const byteIndex = packedMaskByteIndex(index);
      return byteIndex >= 0 && byteIndex < data.length && !!(data[byteIndex] & (1 << (index % 8)));
    }
    return index < data.length && data[index] === 1;
  }

  function setPackedMaskRange(data, start, end) {
    if (start >= end) return;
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

  function sparseMaskTileBuffer(mask, tx, ty) {
    const key = maskTileKey(tx, ty);
    const current = mask.tiles.get(key);
    if (current instanceof Uint8Array) return current;
    const dimensions = maskTileDimensions(mask, tx, ty);
    const data = new Uint8Array(Math.ceil(dimensions.width * dimensions.height / 8));
    if (current === true || (current === undefined && mask.full === true)) {
      data.fill(255);
      const remainder = dimensions.width * dimensions.height & 7;
      if (remainder) data[data.length - 1] &= (1 << remainder) - 1;
    }
    mask.tiles.set(key, data);
    return data;
  }


  function maskSetRange(mask, start, end) {
    start = Math.max(0, Math.floor(start));
    end = Math.max(start, Math.floor(end));
    if (start >= end) return;
    if (mask?.sparse === true) {
      const area = mask.w * mask.h;
      if (!Number.isSafeInteger(area)) throw new RangeError('Use coordinate-based mask spans for this document size.');
      end = Math.min(end, area);
      while (start < end) {
        const y = Math.floor(start / mask.w);
        const rowEnd = Math.min(end, (y + 1) * mask.w);
        let cursor = start;
        while (cursor < rowEnd) {
          const x = cursor - y * mask.w;
          const tx = Math.floor(x / TILE_SIZE);
          const ty = Math.floor(y / TILE_SIZE);
          const dimensions = maskTileDimensions(mask, tx, ty);
          const segmentEnd = Math.min(rowEnd, y * mask.w + dimensions.x + dimensions.width);
          const key = maskTileKey(tx, ty);
          const current = mask.tiles.get(key);
          if (!(current === undefined && mask.full) && current !== true) {
            const data = sparseMaskTileBuffer(mask, tx, ty);
            const localStart = (y - dimensions.y) * dimensions.width + x - dimensions.x;
            setPackedMaskRange(data, localStart, localStart + segmentEnd - cursor);
          }
          cursor = segmentEnd;
        }
        start = rowEnd;
      }
      return;
    }
    const data = ArrayBuffer.isView(mask) ? mask : mask?.data;
    if (!data) throw new Error('Missing packed mask data.');
    setPackedMaskRange(data, start, end);
  }

  function createPackedMask(width, height) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
      throw new RangeError('Invalid mask dimensions.');
    }
    const pixels = width * height;
    if (Number.isSafeInteger(pixels) && pixels <= MASK_DENSE_MAX_BYTES * 8) {
      return { data: new Uint8Array(Math.ceil(pixels / 8)), packed: true, w: width, h: height, count: 0, bounds: null };
    }
    return { sparse: true, full: false, tiles: new Map(), packed: true, w: width, h: height, count: 0, bounds: null };
  }

  function isFullMask(mask, width = mask?.w, height = mask?.h) {
    if (!mask || mask.rect === true || mask.w !== width || mask.h !== height ||
        !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) return false;
    if (mask.count !== undefined && mask.count !== null) {
      try {
        if (BigInt(mask.count) === BigInt(width) * BigInt(height)) return true;
      } catch (_) {
        // Fall through to the exact sparse default representation check.
      }
    }
    return mask.sparse === true && mask.full === true && mask.tiles instanceof Map && mask.tiles.size === 0;
  }

  function maskSetSpan(mask, y, left, right) {
    if (!mask || !Number.isSafeInteger(y) || y < 0 || y >= mask.h) return;
    left = Math.max(0, Math.floor(left));
    right = Math.min(mask.w, Math.ceil(right));
    if (right <= left) return;
    if (mask.sparse !== true) {
      maskSetRange(mask, y * mask.w + left, y * mask.w + right);
      return;
    }
    let x = left;
    while (x < right) {
      const tx = Math.floor(x / TILE_SIZE);
      const ty = Math.floor(y / TILE_SIZE);
      const dimensions = maskTileDimensions(mask, tx, ty);
      const segmentEnd = Math.min(right, dimensions.x + dimensions.width);
      const key = maskTileKey(tx, ty);
      const current = mask.tiles.get(key);
      if (!(current === undefined && mask.full) && current !== true) {
        const data = sparseMaskTileBuffer(mask, tx, ty);
        const localStart = (y - dimensions.y) * dimensions.width + x - dimensions.x;
        setPackedMaskRange(data, localStart, localStart + segmentEnd - x);
      }
      x = segmentEnd;
    }
  }

  function* floodMaskSteps(source, seedX, seedY, tolerance, clip = null, fullWidth = source.width, fullHeight = source.height, originX = 0, originY = 0, yieldEvery = Infinity, yieldEveryTiles = Infinity) {
    const sourceWidth = source.width;
    const sourceHeight = source.height;
    const isPixelTileSource = typeof source.getPixelTile === 'function';
    const isSparseLayerSource = !isPixelTileSource && originX === 0 && originY === 0 && typeof source.getTile === 'function' && source.tiles instanceof Map;
    const isSparseSource = isPixelTileSource || isSparseLayerSource;
    const isCanvasSource = !isSparseSource && typeof source.getContext === 'function';
    const pixels = isCanvasSource || isSparseSource ? null : source.data;
    const totalPixelsNumber = fullWidth * fullHeight;
    const regionPixelsNumber = sourceWidth * sourceHeight;
    const totalPixels = Number.isSafeInteger(totalPixelsNumber)
      ? totalPixelsNumber
      : BigInt(fullWidth) * BigInt(fullHeight);
    const regionPixels = Number.isSafeInteger(regionPixelsNumber)
      ? regionPixelsNumber
      : BigInt(sourceWidth) * BigInt(sourceHeight);
    if (!Number.isSafeInteger(fullWidth) || !Number.isSafeInteger(fullHeight) ||
        fullWidth < 1 || fullHeight < 1 ||
        !Number.isSafeInteger(sourceWidth) || !Number.isSafeInteger(sourceHeight) ||
        sourceWidth < 1 || sourceHeight < 1 ||
        !Number.isSafeInteger(originX) || !Number.isSafeInteger(originY)) {
      throw new RangeError('Invalid flood dimensions.');
    }
    // A verified full-document mask is not a real clip. Treating it as one
    // disables sparse uniform-tile traversal and can turn a tile-level flood
    // into a per-pixel scan of the entire canvas.
    if (clip && !clip.rect && isFullMask(clip, fullWidth, fullHeight)) clip = null;
    if (!isCanvasSource && !isSparseSource && (typeof regionPixels === 'bigint' || !pixels || pixels.length < regionPixels * 4)) {
      throw new RangeError('Source pixel data is incomplete.');
    }

    const mask = createPackedMask(sourceWidth, sourceHeight);
    const documentTileColumns = Math.ceil(fullWidth / TILE_SIZE);
    const tileCounts = new Map();
    const maskTileCounts = new Map();
    const sourceRight = originX + sourceWidth;
    const sourceBottom = originY + sourceHeight;
    const empty = () => ({ mask, count: 0, bounds: null, tileIndices: [], fullTileIndices: [] });
    let workSinceYield = 0;
    let tileWorkSinceYield = 0;
    const shouldYield = yieldEvery !== Infinity;
    const yieldPixelWork = function* () {
      if (!shouldYield) return;
      if (++workSinceYield >= yieldEvery) {
        workSinceYield = 0;
        yield null;
      }
    };
    const yieldTileWork = function* () {
      if (!shouldYield || yieldEveryTiles === Infinity) return;
      if (++tileWorkSinceYield >= yieldEveryTiles) {
        tileWorkSinceYield = 0;
        yield true;
      }
    };
    const tileColumns = Math.ceil(sourceWidth / TILE_SIZE);
    const tileCache = new Map();
    const tileCacheLimit = Math.max(8, Math.min(128, tileColumns * 2));
    const sourceContext = isCanvasSource ? source.getContext('2d', { willReadFrequently: true }) : null;
    if (isCanvasSource && !sourceContext) throw new Error('Unable to read source pixels.');
    let lastTileKey = null;
    let lastTile = null;
    let lastSparseTileX = -1;
    let lastSparseTileY = -1;
    let lastSparseTile = null;
    const tileMatchCache = new Map();
    const tileMatchCacheLimit = 512;

    const cacheTile = (key, tile) => {
      if (tileCache.has(key)) tileCache.delete(key);
      tileCache.set(key, tile);
      if (tileCache.size > tileCacheLimit) tileCache.delete(tileCache.keys().next().value);
      return tile;
    };

    const readSparseTile = (tx, ty) => {
      if (tx === lastSparseTileX && ty === lastSparseTileY) return lastSparseTile;
      const key = pixelTileKey(tx, ty);
      if (tileCache.has(key)) {
        const cached = tileCache.get(key);
        tileCache.delete(key);
        tileCache.set(key, cached);
        lastSparseTileX = tx;
        lastSparseTileY = ty;
        lastSparseTile = cached || null;
        return lastSparseTile;
      }
      let tile = null;
      if (isPixelTileSource) {
        tile = source.getPixelTile(tx, ty);
      } else {
        const canvasTile = source.getTile(tx, ty, false);
        if (!canvasTile && source.baseColor) {
          const x = tx * TILE_SIZE;
          const y = ty * TILE_SIZE;
          if (x < source.width && y < source.height) tile = {
            x,
            y,
            width: Math.min(TILE_SIZE, source.width - x),
            height: Math.min(TILE_SIZE, source.height - y),
            data: null,
            uniformColor: source.baseColor,
          };
        } else if (canvasTile) {
          if (canvasTile.solidColor) {
            tile = {
              x: canvasTile.x,
              y: canvasTile.y,
              width: canvasTile.width,
              height: canvasTile.height,
              data: null,
              uniformColor: canvasTile.solidColor,
            };
          } else {
            const context = canvasTile.canvas.getContext('2d', { willReadFrequently: true });
            if (!context) throw new Error('Unable to read layer tile pixels.');
            tile = {
              x: canvasTile.x,
              y: canvasTile.y,
              width: canvasTile.width,
              height: canvasTile.height,
              data: context.getImageData(0, 0, canvasTile.width, canvasTile.height).data,
            };
          }
        }
      }
      lastSparseTileX = tx;
      lastSparseTileY = ty;
      lastSparseTile = cacheTile(key, tile || false) || null;
      return lastSparseTile;
    };

    const hasSparseTile = (tx, ty) => {
      if (isPixelTileSource && typeof source.hasPixelTile === 'function') return source.hasPixelTile(tx, ty);
      if (isSparseLayerSource) return !!source.getTile(tx, ty, false) || !!source.baseColor;
      return !!source.getPixelTile(tx, ty);
    };

    const readPixel = (x, y) => {
      let index;
      let data;
      if (isSparseSource) {
        const tx = Math.floor(x / TILE_SIZE);
        const ty = Math.floor(y / TILE_SIZE);
        const tile = readSparseTile(tx, ty);
        if (!tile) return 0;
        if (tile.uniformColor) {
          const color = tile.uniformColor;
          return ((color[0] << 24) | (color[1] << 16) | (color[2] << 8) | color[3]) >>> 0;
        }
        index = ((y - tile.y) * tile.width + (x - tile.x)) * 4;
        data = tile.data;
      } else if (!isCanvasSource) {
        index = ((y - originY) * sourceWidth + (x - originX)) * 4;
        data = pixels;
      } else {
        const tileXIndex = Math.floor((x - originX) / TILE_SIZE);
        const tileYIndex = Math.floor((y - originY) / TILE_SIZE);
        const tileKey = pixelTileKey(tileXIndex, tileYIndex);
        let tile;
        if (tileKey === lastTileKey) {
          tile = lastTile;
        } else {
          tile = tileCache.get(tileKey);
          if (tile) {
            tileCache.delete(tileKey);
            tileCache.set(tileKey, tile);
          } else {
            const tileX = originX + tileXIndex * TILE_SIZE;
            const tileY = originY + tileYIndex * TILE_SIZE;
            const width = Math.min(TILE_SIZE, sourceRight - tileX);
            const height = Math.min(TILE_SIZE, sourceBottom - tileY);
            const image = sourceContext.getImageData(tileX, tileY, width, height);
            tile = cacheTile(tileKey, { x: tileX, y: tileY, width, data: image.data });
          }
          lastTileKey = tileKey;
          lastTile = tile;
        }
        index = ((y - tile.y) * tile.width + (x - tile.x)) * 4;
        data = tile.data;
      }
      return ((data[index] << 24) | (data[index + 1] << 16) | (data[index + 2] << 8) | data[index + 3]) >>> 0;
    };

    if (!Number.isInteger(seedX) || !Number.isInteger(seedY) ||
        seedX < originX || seedY < originY || seedX >= sourceRight || seedY >= sourceBottom ||
        seedX < 0 || seedY < 0 || seedX >= fullWidth || seedY >= fullHeight) return empty();

    if (clip) {
      if (clip.rect) {
        if (seedX < clip.x || seedX >= clip.x + clip.w || seedY < clip.y || seedY >= clip.y + clip.h) return empty();
      } else if (seedX >= clip.w || seedY >= clip.h || !maskHasAt(clip, seedX, seedY)) {
        return empty();
      }
    }

    const seed = readPixel(seedX, seedY);
    const seedRed = (seed >>> 24) & 255;
    const seedGreen = (seed >>> 16) & 255;
    const seedBlue = (seed >>> 8) & 255;
    const seedAlpha = seed & 255;
    const seedTransparent = seedAlpha === 0;
    let markedTileX = -1;
    let markedTileY = -1;
    let markedTileValue = null;
    const denseMaskData = mask.sparse === true ? null : mask.data;
    const isMarked = (x, y) => {
      const localX = x - originX;
      const localY = y - originY;
      if (!mask.sparse) {
        const index = localY * sourceWidth + localX;
        return !!(denseMaskData[index >>> 3] & (1 << (index & 7)));
      }
      const tx = Math.floor(localX / TILE_SIZE);
      const ty = Math.floor(localY / TILE_SIZE);
      if (tx !== markedTileX || ty !== markedTileY) {
        markedTileX = tx;
        markedTileY = ty;
        markedTileValue = mask.tiles.get(maskTileKey(tx, ty));
      }
      if (markedTileValue === undefined) return mask.full === true;
      if (typeof markedTileValue === 'boolean') return markedTileValue;
      const tileWidth = Math.min(TILE_SIZE, sourceWidth - tx * TILE_SIZE);
      const localIndex = (localY - ty * TILE_SIZE) * tileWidth + localX - tx * TILE_SIZE;
      return !!(markedTileValue[localIndex >>> 3] & (1 << (localIndex & 7)));
    };
    const rgbMatchesSeed = (red, green, blue) =>
      Math.abs(red - seedRed) <= tolerance &&
      Math.abs(green - seedGreen) <= tolerance &&
      Math.abs(blue - seedBlue) <= tolerance;

    const allowed = (x, y) => {
      if (x < 0 || y < 0 || x >= fullWidth || y >= fullHeight ||
          x < originX || y < originY || x >= sourceRight || y >= sourceBottom) return false;
      if (isMarked(x, y)) return false;
      if (clip) {
        if (clip.rect) {
          if (x < clip.x || x >= clip.x + clip.w || y < clip.y || y >= clip.y + clip.h) return false;
        } else if (x >= clip.w || y >= clip.h || !maskHasAt(clip, x, y)) {
          return false;
        }
      }
      const pixel = readPixel(x, y);
      const alpha = pixel & 255;
      if (seedTransparent) return alpha === 0;
      if (alpha === 0 || Math.abs(alpha - seedAlpha) > tolerance) return false;
      if (tolerance === 0) return pixel === seed;
      return rgbMatchesSeed((pixel >>> 24) & 255, (pixel >>> 16) & 255, (pixel >>> 8) & 255);
    };

    const uniformColorMatchesSeed = color => {
      if (!color) return false;
      if (seedTransparent) return color[3] === 0;
      if (color[3] === 0 || Math.abs(color[3] - seedAlpha) > tolerance) return false;
      if (tolerance === 0) return color[0] === seedRed && color[1] === seedGreen && color[2] === seedBlue;
      return rgbMatchesSeed(color[0], color[1], color[2]);
    };

    const sparseTileMatchesSeed = (tx, ty) => {
      const key = pixelTileKey(tx, ty);
      if (tileMatchCache.has(key)) {
        const cached = tileMatchCache.get(key);
        // Refresh the entry so frequently revisited tiles stay in the bounded
        // cache during long traversals across very large sparse documents.
        tileMatchCache.delete(key);
        tileMatchCache.set(key, cached);
        return cached;
      }
      let matches = seedTransparent;
      if (hasSparseTile(tx, ty)) {
        const tile = readSparseTile(tx, ty);
        matches = tile ? uniformColorMatchesSeed(tile.uniformColor) : seedTransparent;
      }
      tileMatchCache.set(key, matches);
      if (tileMatchCache.size > tileMatchCacheLimit) {
        tileMatchCache.delete(tileMatchCache.keys().next().value);
      }
      return matches;
    };

    if (isSparseSource && originX === 0 && originY === 0 && sourceWidth === fullWidth && sourceHeight === fullHeight &&
        !clip && sparseTileMatchesSeed(Math.floor(seedX / TILE_SIZE), Math.floor(seedY / TILE_SIZE))) {
      const tileRows = Math.ceil(fullHeight / TILE_SIZE);
      const tileTotal = documentTileColumns * tileRows;
      let fullyMatching = !source.baseColor || uniformColorMatchesSeed(source.baseColor);
      let existingCount = 0;
      let enumerated = false;
      if (source.tiles instanceof Map) {
        enumerated = true;
        for (const tile of source.tiles.values()) {
          existingCount++;
          if (fullyMatching && !sparseTileMatchesSeed(tile.tx, tile.ty)) {
            fullyMatching = false;
            break;
          }
          yield* yieldTileWork();
        }
      } else if (typeof source.forEachPixelTile === 'function') {
        source.forEachPixelTile((tx, ty) => {
          existingCount++;
          if (fullyMatching && !sparseTileMatchesSeed(tx, ty)) fullyMatching = false;
        });
        enumerated = true;
      }
      if (enumerated) {
        if (fullyMatching && !source.baseColor && !seedTransparent && existingCount !== tileTotal) fullyMatching = false;
      } else {
        for (let ty = 0; ty < tileRows && fullyMatching; ty++) {
          for (let tx = 0; tx < documentTileColumns; tx++) {
            if (!sparseTileMatchesSeed(tx, ty)) {
              fullyMatching = false;
              break;
            }
            yield* yieldTileWork();
          }
        }
      }
      if (fullyMatching) {
        if (mask.sparse === true) mask.full = true;
        else {
          mask.data.fill(255);
          const remainder = totalPixels & 7;
          if (remainder) mask.data[mask.data.length - 1] &= (1 << remainder) - 1;
        }
        const bounds = { x: 0, y: 0, w: fullWidth, h: fullHeight };
        mask.count = totalPixels;
        mask.bounds = bounds;
        // A verified full-document result is represented by the mask's exact
        // count/default state. The application stage already has a whole-document
        // path, so enumerating and duplicating every tile key here only wastes
        // memory (and can allocate hundreds of thousands of strings).
        return { mask, count: totalPixels, bounds, tileIndices: [], fullTileIndices: [], fullDocument: true };
      }
    }

    const CLIP_TILE_EMPTY = 0;
    const CLIP_TILE_FULL = 1;
    const CLIP_TILE_PARTIAL = 2;
    const clipTileStateCache = new Map();
    const clipTileStateCacheLimit = 256;

    // Inspect a packed-bit interval without expanding it to one JS operation per pixel.
    // The interval may start or end in the middle of a byte.
    const inspectPackedMaskRange = (data, start, length, state) => {
      let any = state.any;
      let all = state.all;
      let cursor = start;
      let remaining = length;
      while (remaining > 0 && !(any && !all)) {
        const bitOffset = cursor & 7;
        const take = Math.min(8 - bitOffset, remaining);
        const expected = ((1 << take) - 1) << bitOffset;
        const selected = (data[cursor >>> 3] || 0) & expected;
        if (selected) any = true;
        if (selected !== expected) all = false;
        cursor += take;
        remaining -= take;
      }
      state.any = any;
      state.all = all;
    };

    // A mask clip is classified per 256px tile. Only fully-selected tiles may
    // use the uniform-source shortcut; partial tiles still go through allowed()
    // pixel by pixel, while empty tiles can be skipped altogether.
    const clipMaskTileState = (tx, ty) => {
      if (!clip || clip.rect) return CLIP_TILE_FULL;
      const key = pixelTileKey(tx, ty);
      if (clipTileStateCache.has(key)) {
        const cached = clipTileStateCache.get(key);
        clipTileStateCache.delete(key);
        clipTileStateCache.set(key, cached);
        return cached;
      }

      const tileX = tx * TILE_SIZE;
      const tileY = ty * TILE_SIZE;
      const sourceLeft = Math.max(originX, tileX);
      const sourceTop = Math.max(originY, tileY);
      const sourceRightInTile = Math.min(sourceRight, tileX + TILE_SIZE);
      const sourceBottomInTile = Math.min(sourceBottom, tileY + TILE_SIZE);
      const left = sourceLeft;
      const top = sourceTop;
      const right = Math.min(sourceRightInTile, clip.w);
      const bottom = Math.min(sourceBottomInTile, clip.h);
      if (right <= left || bottom <= top) {
        clipTileStateCache.set(key, CLIP_TILE_EMPTY);
        return CLIP_TILE_EMPTY;
      }

      const state = { any: false, all: true };
      let cacheResult = true;
      if (clip.sparse === true) {
        const value = clip.tiles instanceof Map ? clip.tiles.get(key) : undefined;
        if (value === undefined) {
          // Sparse masks encode their common full/empty tiles implicitly.
          // Do not retain one cache entry per traversed default tile: on a very
          // large document that cache would duplicate the sparse representation.
          const selected = clip.full === true;
          state.any = selected;
          state.all = selected;
          cacheResult = false;
        } else if (typeof value === 'boolean') {
          state.any = value;
          state.all = value;
          cacheResult = false;
        } else {
          const maskTileWidth = Math.min(TILE_SIZE, clip.w - tileX);
          if (maskTileWidth <= 0) {
            state.all = false;
          } else {
            for (let y = top; y < bottom && !(state.any && !state.all); y++) {
              const localStart = (y - tileY) * maskTileWidth + left - tileX;
              inspectPackedMaskRange(value, localStart, right - left, state);
            }
          }
        }
      } else {
        const data = ArrayBuffer.isView(clip) ? clip : clip.data;
        if (!data) {
          state.all = false;
        } else if (ArrayBuffer.isView(clip) || clip.packed === true) {
          for (let y = top; y < bottom && !(state.any && !state.all); y++) {
            inspectPackedMaskRange(data, y * clip.w + left, right - left, state);
          }
        } else {
          for (let y = top; y < bottom && !(state.any && !state.all); y++) {
            const row = y * clip.w;
            for (let x = left; x < right; x++) {
              const selected = data[row + x] === 1;
              if (selected) state.any = true;
              else state.all = false;
              if (state.any && !state.all) break;
            }
          }
        }
      }

      let result = CLIP_TILE_EMPTY;
      if (state.any) {
        const coversWholeSourceTile = left === sourceLeft && top === sourceTop &&
          right === sourceRightInTile && bottom === sourceBottomInTile;
        result = state.all && coversWholeSourceTile ? CLIP_TILE_FULL : CLIP_TILE_PARTIAL;
      }
      if (cacheResult) {
        clipTileStateCache.set(key, result);
        if (clipTileStateCache.size > clipTileStateCacheLimit) {
          clipTileStateCache.delete(clipTileStateCache.keys().next().value);
        }
      }
      return result;
    };

    const canTraverseUniformTiles = isSparseSource;
    const sparseTileCanTraverse = (tx, ty) => sparseTileMatchesSeed(tx, ty) &&
      (!clip || !!clip.rect || clipMaskTileState(tx, ty) === CLIP_TILE_FULL);
    const sparseTileRun = function* (x, y, direction, maxX = sourceRight - 1) {
      if (!canTraverseUniformTiles || x < originX || x >= sourceRight || y < originY || y >= sourceBottom) return null;
      if (clip && clip.rect && (y < clip.y || y >= clip.y + clip.h || x < clip.x || x >= clip.x + clip.w)) return null;
      const ty = Math.floor(y / TILE_SIZE);
      const clipLeft = clip?.rect ? Math.max(originX, Math.ceil(clip.x)) : originX;
      const clipRight = clip?.rect ? Math.min(sourceRight, Math.ceil(clip.x + clip.w)) : sourceRight;
      const limit = Math.min(sourceRight, maxX + 1, clipRight);
      const tx = Math.floor(x / TILE_SIZE);
      if (!sparseTileCanTraverse(tx, ty)) return null;
      yield* yieldTileWork();
      let start = Math.max(clipLeft, tx * TILE_SIZE);
      let end = Math.min(limit, (tx + 1) * TILE_SIZE);
      if (direction < 0) end = Math.min(end, x + 1);
      else start = Math.max(start, x);
      if (end <= start) return null;
      if (direction < 0) {
        while (start > clipLeft) {
          const previousTx = Math.floor((start - 1) / TILE_SIZE);
          if (!sparseTileCanTraverse(previousTx, ty)) break;
          yield* yieldTileWork();
          start = Math.max(clipLeft, previousTx * TILE_SIZE);
        }
      } else {
        while (end < limit) {
          const nextTx = Math.floor(end / TILE_SIZE);
          if (!sparseTileCanTraverse(nextTx, ty)) break;
          yield* yieldTileWork();
          end = Math.min(limit, (nextTx + 1) * TILE_SIZE);
        }
      }
      return { start, end, ty };
    };

    const useBigCount = typeof regionPixels === 'bigint';
    let count = useBigCount ? 0n : 0;
    let minX = fullWidth;
    let minY = fullHeight;
    let maxX = -1;
    let maxY = -1;
    const stackChunkLength = 12288;
    const stackChunks = [];
    let stackLength = 0;
    const uniformTileKeys = new Set();
    const uniformTileQueue = [];
    let uniformTileQueueHead = 0;
    const allowedLeft = clip?.rect ? Math.max(originX, Math.ceil(clip.x)) : originX;
    const allowedTop = clip?.rect ? Math.max(originY, Math.ceil(clip.y)) : originY;
    const allowedRight = clip?.rect ? Math.min(sourceRight, Math.ceil(clip.x + clip.w)) : sourceRight;
    const allowedBottom = clip?.rect ? Math.min(sourceBottom, Math.ceil(clip.y + clip.h)) : sourceBottom;

    const tileAllowedBounds = (tx, ty) => {
      const left = Math.max(originX, allowedLeft, tx * TILE_SIZE);
      const top = Math.max(originY, allowedTop, ty * TILE_SIZE);
      const right = Math.min(sourceRight, allowedRight, (tx + 1) * TILE_SIZE);
      const bottom = Math.min(sourceBottom, allowedBottom, (ty + 1) * TILE_SIZE);
      if (right <= left || bottom <= top) return null;
      if (clip && !clip.rect && clipMaskTileState(tx, ty) !== CLIP_TILE_FULL) return null;
      return { left, top, right, bottom };
    };

    const queueUniformTile = (tx, ty) => {
      if (!canTraverseUniformTiles || !tileAllowedBounds(tx, ty) || !sparseTileMatchesSeed(tx, ty)) return false;
      const key = pixelTileKey(tx, ty);
      if (!uniformTileKeys.has(key)) {
        uniformTileKeys.add(key);
        uniformTileQueue.push([tx, ty]);
      }
      return true;
    };

    function* queueUniformTileRun(run) {
      if (!run) return;
      let x = run.start;
      while (x < run.end) {
        const tx = Math.floor(x / TILE_SIZE);
        queueUniformTile(tx, run.ty);
        x = Math.min(run.end, (tx + 1) * TILE_SIZE);
        yield* yieldTileWork();
      }
    }

    const push = (left, right, y) => {
      const chunkIndex = Math.floor(stackLength / stackChunkLength);
      const offset = stackLength % stackChunkLength;
      if (offset === 0) stackChunks[chunkIndex] = new Float64Array(stackChunkLength);
      const chunk = stackChunks[chunkIndex];
      chunk[offset] = left;
      chunk[offset + 1] = right;
      chunk[offset + 2] = y;
      stackLength += 3;
    };

    function* markSpan(left, right, y) {
      if (mask.sparse === true) {
        markedTileX = -1;
        markedTileY = -1;
        markedTileValue = null;
      }
      const spanLength = right - left + 1;
      count = useBigCount ? count + BigInt(spanLength) : count + spanLength;
      const localY = y - originY;
      const documentTy = Math.floor(y / TILE_SIZE);
      const maskTy = Math.floor(localY / TILE_SIZE);
      let cursor = left;
      while (cursor <= right) {
        const localX = cursor - originX;
        const documentTx = Math.floor(cursor / TILE_SIZE);
        const maskTx = Math.floor(localX / TILE_SIZE);
        const documentEnd = Math.min(right + 1, (documentTx + 1) * TILE_SIZE);
        const maskEnd = originX + Math.min(sourceWidth, (maskTx + 1) * TILE_SIZE);
        const segmentEnd = Math.min(documentEnd, maskEnd);
        const segmentLength = segmentEnd - cursor;
        maskSetSpan(mask, localY, localX, localX + segmentLength);
        const documentKey = pixelTileKey(documentTx, documentTy);
        const maskKey = pixelTileKey(maskTx, maskTy);
        tileCounts.set(documentKey, (tileCounts.get(documentKey) || 0) + segmentLength);
        maskTileCounts.set(maskKey, (maskTileCounts.get(maskKey) || 0) + segmentLength);
        cursor = segmentEnd;
        yield* yieldTileWork();
      }
      if (left < minX) minX = left;
      if (right > maxX) maxX = right;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      return { left, right, y };
    }

    function* markUniformTile(tx, ty, bounds) {
      const tileWidth = bounds.right - bounds.left;
      const tileHeight = bounds.bottom - bounds.top;
      if (mask.sparse === true && originX === 0 && originY === 0 &&
          bounds.left === tx * TILE_SIZE && bounds.top === ty * TILE_SIZE &&
          tileWidth === Math.min(TILE_SIZE, sourceWidth - tx * TILE_SIZE) &&
          tileHeight === Math.min(TILE_SIZE, sourceHeight - ty * TILE_SIZE)) {
        const key = pixelTileKey(tx, ty);
        mask.tiles.set(key, true);
        const tileArea = tileWidth * tileHeight;
        count = useBigCount ? count + BigInt(tileArea) : count + tileArea;
        tileCounts.set(key, tileArea);
        maskTileCounts.set(key, tileArea);
        minX = Math.min(minX, bounds.left);
        minY = Math.min(minY, bounds.top);
        maxX = Math.max(maxX, bounds.right - 1);
        maxY = Math.max(maxY, bounds.bottom - 1);
        markedTileX = -1;
        markedTileY = -1;
        markedTileValue = null;
        yield* yieldTileWork();
        return;
      }
      for (let y = bounds.top; y < bounds.bottom; y++) {
        yield* markSpan(bounds.left, bounds.right - 1, y);
        yield* yieldPixelWork();
      }
    }

    const isUniformTileQueuedAt = (x, y) => canTraverseUniformTiles &&
      uniformTileKeys.has(pixelTileKey(Math.floor(x / TILE_SIZE), Math.floor(y / TILE_SIZE)));

    function* fillSpan(x, y) {
      let left = x;
      let right = x;
      while (left > originX) {
        if (isUniformTileQueuedAt(left - 1, y)) break;
        const skip = yield* sparseTileRun(left - 1, y, -1);
        if (skip) {
          yield* queueUniformTileRun(skip);
          break;
        }
        if (clip && !clip.rect && clipMaskTileState(Math.floor((left - 1) / TILE_SIZE), Math.floor(y / TILE_SIZE)) === CLIP_TILE_EMPTY) break;
        if (!allowed(left - 1, y)) break;
        left--;
        yield* yieldPixelWork();
      }
      while (right + 1 < sourceRight) {
        if (isUniformTileQueuedAt(right + 1, y)) break;
        const skip = yield* sparseTileRun(right + 1, y, 1);
        if (skip) {
          yield* queueUniformTileRun(skip);
          break;
        }
        if (clip && !clip.rect && clipMaskTileState(Math.floor((right + 1) / TILE_SIZE), Math.floor(y / TILE_SIZE)) === CLIP_TILE_EMPTY) break;
        if (!allowed(right + 1, y)) break;
        right++;
        yield* yieldPixelWork();
      }
      return yield* markSpan(left, right, y);
    }

    if (!allowed(seedX, seedY)) return empty();
    const seedTileQueued = queueUniformTile(Math.floor(seedX / TILE_SIZE), Math.floor(seedY / TILE_SIZE));
    yield* yieldTileWork();
    if (!seedTileQueued) {
      const seedSpan = yield* fillSpan(seedX, seedY);
      push(seedSpan.left, seedSpan.right, seedSpan.y);
    }

    const visitNeighbor = function* (tx, ty, side, currentBounds) {
      if (tx < 0 || ty < 0 || tx * TILE_SIZE >= sourceRight || ty * TILE_SIZE >= sourceBottom) return;
      if (clip && !clip.rect && clipMaskTileState(tx, ty) === CLIP_TILE_EMPTY) return;
      if (queueUniformTile(tx, ty)) {
        yield* yieldTileWork();
        return;
      }
      const tile = readSparseTile(tx, ty);
      // A uniform or missing sparse tile is normally consumed by queueUniformTile.
      // When the selection mask is partial, however, it cannot be marked wholesale:
      // inspect only the connected edge so selected pixels in that tile are not lost.
      if (tile?.uniformColor && !uniformColorMatchesSeed(tile.uniformColor)) return;
      if (!tile && !seedTransparent) return;
      let edge;
      let start;
      let end;
      if (side === 'left') {
        edge = currentBounds.left - 1;
        start = currentBounds.top;
        end = currentBounds.bottom;
      } else if (side === 'right') {
        edge = currentBounds.right;
        start = currentBounds.top;
        end = currentBounds.bottom;
      } else if (side === 'top') {
        edge = currentBounds.top - 1;
        start = currentBounds.left;
        end = currentBounds.right;
      } else {
        edge = currentBounds.bottom;
        start = currentBounds.left;
        end = currentBounds.right;
      }
      const horizontal = side === 'top' || side === 'bottom';
      for (let coordinate = start; coordinate < end; coordinate++) {
        const x = horizontal ? coordinate : edge;
        const y = horizontal ? edge : coordinate;
        if (allowed(x, y)) {
          const span = yield* fillSpan(x, y);
          push(span.left, span.right, span.y);
        }
        yield* yieldPixelWork();
      }
    };

    while (stackLength > 0 || uniformTileQueueHead < uniformTileQueue.length) {
      if (stackLength === 0) {
        const [tx, ty] = uniformTileQueue[uniformTileQueueHead++];
        const tileLeft = tx * TILE_SIZE;
        const tileTop = ty * TILE_SIZE;
        const bounds = tileAllowedBounds(tx, ty);
        if (!bounds) continue;
        yield* markUniformTile(tx, ty, bounds);
        if (bounds.left === tileLeft && tileLeft > originX && tileLeft > allowedLeft) {
          yield* visitNeighbor(tx - 1, ty, 'left', bounds);
        }
        if (bounds.right === tileLeft + TILE_SIZE && bounds.right < sourceRight && bounds.right < allowedRight) {
          yield* visitNeighbor(tx + 1, ty, 'right', bounds);
        }
        if (bounds.top === tileTop && tileTop > originY && tileTop > allowedTop) {
          yield* visitNeighbor(tx, ty - 1, 'top', bounds);
        }
        if (bounds.bottom === tileTop + TILE_SIZE && bounds.bottom < sourceBottom && bounds.bottom < allowedBottom) {
          yield* visitNeighbor(tx, ty + 1, 'bottom', bounds);
        }
        yield* yieldTileWork();
        continue;
      }

      stackLength -= 3;
      const chunkIndex = Math.floor(stackLength / stackChunkLength);
      const offset = stackLength % stackChunkLength;
      const chunk = stackChunks[chunkIndex];
      const left = chunk[offset];
      const right = chunk[offset + 1];
      const y = chunk[offset + 2];
      if (offset === 0) stackChunks.length = chunkIndex;
      for (let direction = -1; direction <= 1; direction += 2) {
        const nextY = y + direction;
        if (nextY < originY || nextY >= sourceBottom) continue;
        let scanLeft = left;
        let scanRight = right;
        if (clip?.rect) {
          if (nextY < clip.y || nextY >= clip.y + clip.h) continue;
          scanLeft = Math.max(scanLeft, Math.ceil(clip.x));
          scanRight = Math.min(scanRight, Math.ceil(clip.x + clip.w) - 1);
        }
        let x = scanLeft;
        while (x <= scanRight) {
          if (canTraverseUniformTiles) {
            const tx = Math.floor(x / TILE_SIZE);
            const ty = Math.floor(nextY / TILE_SIZE);
            if (uniformTileKeys.has(pixelTileKey(tx, ty))) {
              x = Math.min(scanRight + 1, (tx + 1) * TILE_SIZE);
              yield* yieldTileWork();
              continue;
            }
            if (clip && !clip.rect && clipMaskTileState(tx, ty) === CLIP_TILE_EMPTY) {
              x = Math.min(scanRight + 1, (tx + 1) * TILE_SIZE);
              yield* yieldTileWork();
              continue;
            }
          }
          if (isSparseSource && isMarked(x, nextY)) {
            x++;
            yield* yieldPixelWork();
            continue;
          }
          const skip = yield* sparseTileRun(x, nextY, 1, scanRight);
          if (skip) {
            yield* queueUniformTileRun(skip);
            x = skip.end;
            continue;
          }
          if (allowed(x, nextY)) {
            const span = yield* fillSpan(x, nextY);
            push(span.left, span.right, span.y);
            x = span.right + 1;
          } else {
            x++;
            yield* yieldPixelWork();
          }
        }
      }
    }

    const bounds = count ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } : null;
    const tileIndices = [];
    for (const key of tileCounts.keys()) {
      tileIndices.push(key);
      yield* yieldTileWork();
    }
    const fullTileIndices = [];
    for (const [key, selectedCount] of tileCounts) {
      const [tx, ty] = key.split(':').map(Number);
      const tileWidth = Math.min(TILE_SIZE, fullWidth - tx * TILE_SIZE);
      const tileHeight = Math.min(TILE_SIZE, fullHeight - ty * TILE_SIZE);
      if (selectedCount === tileWidth * tileHeight) fullTileIndices.push(pixelTileKey(tx, ty));
      yield* yieldTileWork();
    }
    if (mask.sparse === true) {
      for (const [key, selectedCount] of maskTileCounts) {
        const [tx, ty] = key.split(':').map(Number);
        const tileWidth = Math.min(TILE_SIZE, sourceWidth - tx * TILE_SIZE);
        const tileHeight = Math.min(TILE_SIZE, sourceHeight - ty * TILE_SIZE);
        if (selectedCount === tileWidth * tileHeight) mask.tiles.set(maskTileKey(tx, ty), true);
        yield* yieldTileWork();
      }

      // A flood that covers nearly every document tile is cheaper to store as
      // an implicitly-full mask with only empty/partial tile overrides. Keep
      // the traversal metadata (tileIndices/fullTileIndices) unchanged: the
      // fill applier uses it to process selected tiles without enumerating the
      // document, while the mask itself stores only the exceptions.
      const documentTileRows = Math.ceil(fullHeight / TILE_SIZE);
      const documentTileTotal = documentTileColumns * documentTileRows;
      const canCompactFullDefault = originX === 0 && originY === 0 &&
        sourceWidth === fullWidth && sourceHeight === fullHeight &&
        bounds?.x === 0 && bounds?.y === 0 && bounds?.w === fullWidth && bounds?.h === fullHeight &&
        Number.isSafeInteger(documentTileTotal) &&
        documentTileTotal - fullTileIndices.length < mask.tiles.size;
      if (canCompactFullDefault) {
        const fullKeys = new Set(fullTileIndices);
        const orderedTiles = tileIndices.map(key => {
          const separator = key.indexOf(':');
          const tx = Number(key.slice(0, separator));
          const ty = Number(key.slice(separator + 1));
          return { key, tx, ty, index: ty * documentTileColumns + tx };
        }).sort((left, right) => left.index - right.index);
        const compactTiles = new Map();
        let nextIndex = 0;
        let consistent = true;
        const addEmptyOverride = index => {
          const tx = index % documentTileColumns;
          const ty = Math.floor(index / documentTileColumns);
          compactTiles.set(pixelTileKey(tx, ty), false);
        };
        for (const entry of orderedTiles) {
          while (nextIndex < entry.index) addEmptyOverride(nextIndex++);
          const value = mask.tiles.get(entry.key);
          if (fullKeys.has(entry.key)) {
            if (value !== true) { consistent = false; break; }
          } else if (value instanceof Uint8Array) {
            // Explicit bitmap tiles always contain their exact selected bits;
            // only absent tiles inherit the mask's default. Preserve this
            // bitmap verbatim when switching the default to selected.
            compactTiles.set(entry.key, value);
          } else {
            consistent = false;
            break;
          }
          nextIndex = entry.index + 1;
        }
        while (consistent && nextIndex < documentTileTotal) addEmptyOverride(nextIndex++);
        if (consistent && compactTiles.size < mask.tiles.size) {
          mask.full = true;
          mask.tiles = compactTiles;
        }
      }
    }
    mask.count = count;
    mask.bounds = bounds;
    return { mask, count, bounds, tileIndices, fullTileIndices };
  }

  function floodMask(source, seedX, seedY, tolerance, clip = null, fullWidth = source.width, fullHeight = source.height, originX = 0, originY = 0) {
    const iterator = floodMaskSteps(source, seedX, seedY, tolerance, clip, fullWidth, fullHeight, originX, originY, Infinity);
    let step = iterator.next();
    while (!step.done) step = iterator.next();
    return step.value;
  }

  async function floodMaskAsync(source, seedX, seedY, tolerance, clip = null, fullWidth = source.width, fullHeight = source.height, originX = 0, originY = 0, options = {}) {
    const requestedYieldEvery = Number(options.yieldEvery) || 512;
    const yieldEvery = Math.min(1024, Math.max(256, Math.floor(requestedYieldEvery)));
    const requestedYieldEveryTiles = Number(options.yieldEveryTiles) || 8;
    const yieldEveryTiles = Math.min(32, Math.max(1, Math.floor(requestedYieldEveryTiles)));
    const requestedSliceBudget = Number(options.sliceBudgetMs);
    const sliceBudgetMs = Number.isFinite(requestedSliceBudget) && requestedSliceBudget > 0
      ? Math.min(16, Math.max(1, requestedSliceBudget))
      : 8;
    const now = () => typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
    const iterator = floodMaskSteps(source, seedX, seedY, tolerance, clip, fullWidth, fullHeight, originX, originY, yieldEvery, yieldEveryTiles);
    const throwIfAborted = () => {
      if (options.shouldAbort?.()) {
        const error = new Error('Pixel operation cancelled.');
        error.name = 'AbortError';
        error.code = 'ABORT';
        throw error;
      }
    };
    let sliceStartedAt = now();
    while (true) {
      throwIfAborted();
      const step = iterator.next();
      if (step.done) return step.value;
      if (now() - sliceStartedAt >= sliceBudgetMs) {
        await new Promise(resolve => setTimeout(resolve, 0));
        throwIfAborted();
        sliceStartedAt = now();
      }
    }
  }

  function forEachSelectedMaskSpan(mask, maskX, maskY, width, callback, maskStride = mask?.w ?? width) {
    const wrapped = !ArrayBuffer.isView(mask);
    const data = wrapped ? mask?.data : mask;
    const sparse = mask?.sparse === true;
    if ((!data && !sparse) || !Number.isSafeInteger(maskX) || !Number.isSafeInteger(maskY) ||
        !Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(maskStride) || maskStride <= 0) return;
    const maskWidth = Number.isSafeInteger(mask?.w) && mask.w > 0 ? mask.w : maskStride;
    const dataCapacity = sparse ? 0 : data.length * (ArrayBuffer.isView(mask) || mask.packed === true ? 8 : 1);
    const maskHeight = Number.isSafeInteger(mask?.h) && mask.h > 0
      ? mask.h
      : Math.ceil(dataCapacity / maskStride);
    if (!Number.isSafeInteger(maskWidth) || maskWidth <= 0 || !Number.isSafeInteger(maskHeight) ||
        maskHeight <= 0 || maskY < 0 || maskY >= maskHeight) return;
    const rowOffset = sparse ? 0 : maskY * maskStride;
    if (!Number.isSafeInteger(rowOffset) || rowOffset < 0) return;
    const availableWidth = sparse ? maskWidth : Math.min(maskWidth, dataCapacity - rowOffset);
    const start = Math.max(0, -maskX);
    const end = Math.min(width, availableWidth - maskX);
    if (end <= start) return;
    if (sparse) {
      if (!(mask.tiles instanceof Map)) return;
      let x = start;
      let runStart = -1;
      const ty = Math.floor(maskY / TILE_SIZE);
      while (x < end) {
        const px = maskX + x;
        const tx = Math.floor(px / TILE_SIZE);
        const dimensions = maskTileDimensions(mask, tx, ty);
        const segmentEnd = Math.min(end, dimensions.x + dimensions.width - maskX);
        if (segmentEnd <= x) {
          if (runStart >= 0) { callback(runStart, x); runStart = -1; }
          x++;
          continue;
        }
        const value = mask.tiles.get(maskTileKey(tx, ty));
        if (value === undefined || typeof value === 'boolean') {
          const selected = value === undefined ? mask.full === true : value;
          if (selected && runStart < 0) runStart = x;
          if (!selected && runStart >= 0) { callback(runStart, x); runStart = -1; }
          x = segmentEnd;
          continue;
        }
        while (x < segmentEnd) {
          const localX = maskX + x - dimensions.x;
          const localIndex = (maskY - dimensions.y) * dimensions.width + localX;
          const selected = !!(value[localIndex >>> 3] & (1 << (localIndex & 7)));
          if (selected && runStart < 0) runStart = x;
          else if (!selected && runStart >= 0) { callback(runStart, x); runStart = -1; }
          x++;
        }
      }
      if (runStart >= 0) callback(runStart, end);
      return;
    }
    const rowStart = rowOffset + maskX;
    const packed = wrapped && mask.packed === true;
    if (!packed) {
      let runStart = -1;
      for (let x = start; x < end; x++) {
        const selected = maskHas(mask, rowStart + x);
        if (selected && runStart < 0) runStart = x;
        else if (!selected && runStart >= 0) {
          callback(runStart, x);
          runStart = -1;
        }
      }
      if (runStart >= 0) callback(runStart, end);
      return;
    }
    let x = start;
    let runStart = -1;
    while (x < end) {
      const index = rowStart + x;
      const bitOffset = index % 8;
      const take = Math.min(8 - bitOffset, end - x);
      const bits = ((data[Math.floor(index / 8)] || 0) >>> bitOffset) & ((1 << take) - 1);
      const full = (1 << take) - 1;
      if (bits === 0) {
        if (runStart >= 0) {
          callback(runStart, x);
          runStart = -1;
        }
        x += take;
        continue;
      }
      if (bits === full) {
        if (runStart < 0) runStart = x;
        x += take;
        continue;
      }
      for (let bit = 0; bit < take; bit++) {
        if (bits & (1 << bit)) {
          if (runStart < 0) runStart = x + bit;
        } else if (runStart >= 0) {
          callback(runStart, x + bit);
          runStart = -1;
        }
      }
      x += take;
    }
    if (runStart >= 0) callback(runStart, end);
  }

  function applyMask(image, mask, color, bounds = null, originX = 0, originY = 0, fullWidth = image.width, maskOriginX = originX, maskOriginY = originY) {
    const data = image.data;
    const width = image.width;
    const maskWidth = ArrayBuffer.isView(mask) ? width : mask?.w;
    const sourceAlpha = color[3] / 255;
    const words = LITTLE_ENDIAN && data.byteOffset % 4 === 0 ? new Uint32Array(data.buffer, data.byteOffset, data.length >>> 2) : null;
    const opaqueWord = (color[0] | color[1] << 8 | color[2] << 16 | 255 << 24) >>> 0;
    let changed = false;
    const region = bounds || { x: originX, y: originY, w: width, h: image.height };
    const x0 = Math.max(originX, region.x, 0);
    const y0 = Math.max(originY, region.y, 0);
    const x1 = Math.min(originX + width, region.x + region.w, fullWidth);
    const y1 = Math.min(originY + image.height, region.y + region.h);
    if (!Number.isSafeInteger(maskWidth) || maskWidth <= 0 || x1 <= x0 || y1 <= y0) return;
    for (let y = y0; y < y1; y++) {
      const localY = y - originY;
      const maskX = x0 - maskOriginX;
      const maskY = y - maskOriginY;
      forEachSelectedMaskSpan(mask, maskX, maskY, x1 - x0, (runStart, runEnd) => {
        const start = x0 + runStart;
        const end = x0 + runEnd;
        const localStart = localY * width + (start - originX);
        const localEnd = localStart + end - start;
        if (sourceAlpha >= 1 && words) {
          let spanChanged = false;
          for (let index = localStart; index < localEnd; index++) {
            if (words[index] !== opaqueWord) { spanChanged = true; break; }
          }
          if (spanChanged) {
            changed = true;
            words.fill(opaqueWord, localStart, localEnd);
          }
          return;
        }
        for (let x = start; x < end; x++) {
          const localIndex = localY * width + (x - originX);
          const pixelIndex = localIndex * 4;
          const oldR = data[pixelIndex];
          const oldG = data[pixelIndex + 1];
          const oldB = data[pixelIndex + 2];
          const oldA = data[pixelIndex + 3];
          let nextR = oldR, nextG = oldG, nextB = oldB, nextA = oldA;
          if (sourceAlpha >= 1) {
            nextR = color[0]; nextG = color[1]; nextB = color[2]; nextA = 255;
          } else {
            const destinationAlpha = oldA / 255;
            const outputAlpha = sourceAlpha + destinationAlpha * (1 - sourceAlpha);
            if (outputAlpha > 0) {
              nextR = Math.round((color[0] * sourceAlpha + oldR * destinationAlpha * (1 - sourceAlpha)) / outputAlpha);
              nextG = Math.round((color[1] * sourceAlpha + oldG * destinationAlpha * (1 - sourceAlpha)) / outputAlpha);
              nextB = Math.round((color[2] * sourceAlpha + oldB * destinationAlpha * (1 - sourceAlpha)) / outputAlpha);
              nextA = Math.round(outputAlpha * 255);
            }
          }
          if (nextR !== oldR || nextG !== oldG || nextB !== oldB || nextA !== oldA) {
            changed = true;
            data[pixelIndex] = nextR;
            data[pixelIndex + 1] = nextG;
            data[pixelIndex + 2] = nextB;
            data[pixelIndex + 3] = nextA;
          }
        }
      }, maskWidth);
    }
    return changed;
  }

  async function applyMaskAsync(image, mask, color, bounds = null, originX = 0, originY = 0, fullWidth = image.width, options = {}) {
    const data = image.data;
    const width = image.width;
    const maskWidth = ArrayBuffer.isView(mask) ? width : mask?.w;
    const sourceAlpha = color[3] / 255;
    const words = LITTLE_ENDIAN && data.byteOffset % 4 === 0 ? new Uint32Array(data.buffer, data.byteOffset, data.length >>> 2) : null;
    const opaqueWord = (color[0] | color[1] << 8 | color[2] << 16 | 255 << 24) >>> 0;
    let changed = false;
    const region = bounds || { x: originX, y: originY, w: width, h: image.height };
    const x0 = Math.max(originX, region.x, 0);
    const y0 = Math.max(originY, region.y, 0);
    const x1 = Math.min(originX + width, region.x + region.w, fullWidth);
    const y1 = Math.min(originY + image.height, region.y + region.h);
    if (!Number.isSafeInteger(maskWidth) || maskWidth <= 0 || x1 <= x0 || y1 <= y0) return;
    const chunkWidth = Math.min(4096, Math.max(256, Math.floor(options.chunkWidth || 4096)));
    const slicePixels = Math.max(chunkWidth, Math.floor(options.slicePixels || 32768));
    const maskOriginX = Number.isFinite(options.maskOriginX) ? options.maskOriginX : originX;
    const maskOriginY = Number.isFinite(options.maskOriginY) ? options.maskOriginY : originY;
    const requestedSliceBudget = Number(options.sliceBudgetMs);
    const sliceBudgetMs = Number.isFinite(requestedSliceBudget) && requestedSliceBudget > 0
      ? Math.min(16, Math.max(1, requestedSliceBudget))
      : 8;
    const now = () => typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
    let sliceStartedAt = now();
    let processed = 0;
    const throwIfAborted = () => {
      if (options.shouldAbort?.()) {
        const error = new Error('Pixel operation cancelled.');
        error.name = 'AbortError';
        error.code = 'ABORT';
        throw error;
      }
    };
    for (let y = y0; y < y1; y++) {
      const localY = y - originY;
      for (let chunkX = x0; chunkX < x1; chunkX += chunkWidth) {
        throwIfAborted();
        const currentWidth = Math.min(chunkWidth, x1 - chunkX);
        const maskX = chunkX - maskOriginX;
        const maskY = y - maskOriginY;
        forEachSelectedMaskSpan(mask, maskX, maskY, currentWidth, (runStart, runEnd) => {
          const startPixel = localY * width + (chunkX + runStart - originX);
          const endPixel = startPixel + runEnd - runStart;
          if (sourceAlpha >= 1 && words) {
            let spanChanged = false;
            for (let index = startPixel; index < endPixel; index++) {
              if (words[index] !== opaqueWord) { spanChanged = true; break; }
            }
            if (spanChanged) {
              changed = true;
              words.fill(opaqueWord, startPixel, endPixel);
            }
            return;
          }
          for (let x = chunkX + runStart; x < chunkX + runEnd; x++) {
            const pixelIndex = (localY * width + (x - originX)) * 4;
            const oldR = data[pixelIndex];
            const oldG = data[pixelIndex + 1];
            const oldB = data[pixelIndex + 2];
            const oldA = data[pixelIndex + 3];
            let nextR = oldR, nextG = oldG, nextB = oldB, nextA = oldA;
            if (sourceAlpha >= 1) {
              nextR = color[0]; nextG = color[1]; nextB = color[2]; nextA = 255;
            } else {
              const destinationAlpha = oldA / 255;
              const outputAlpha = sourceAlpha + destinationAlpha * (1 - sourceAlpha);
              if (outputAlpha > 0) {
                nextR = Math.round((color[0] * sourceAlpha + oldR * destinationAlpha * (1 - sourceAlpha)) / outputAlpha);
                nextG = Math.round((color[1] * sourceAlpha + oldG * destinationAlpha * (1 - sourceAlpha)) / outputAlpha);
                nextB = Math.round((color[2] * sourceAlpha + oldB * destinationAlpha * (1 - sourceAlpha)) / outputAlpha);
                nextA = Math.round(outputAlpha * 255);
              }
            }
            if (nextR !== oldR || nextG !== oldG || nextB !== oldB || nextA !== oldA) {
              changed = true;
              data[pixelIndex] = nextR;
              data[pixelIndex + 1] = nextG;
              data[pixelIndex + 2] = nextB;
              data[pixelIndex + 3] = nextA;
            }
          }
        }, maskWidth);
        processed += currentWidth;
        if (processed >= slicePixels || now() - sliceStartedAt >= sliceBudgetMs) {
          processed = 0;
          await new Promise(resolve => setTimeout(resolve, 0));
          throwIfAborted();
          sliceStartedAt = now();
        }
      }
    }
    return changed;
  }


  return { packedMaskByteIndex, maskHas, maskHasAt, createPackedMask, isFullMask, maskSetRange, maskSetSpan, floodMask, floodMaskAsync, applyMask, applyMaskAsync };
})();
