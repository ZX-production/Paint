'use strict';

const COMPOSITE_VIEW_TILE_SIZE = 256;
const COMPOSITE_VIEW_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const COMPOSITE_VIEW_CACHE_MAX_TILES = 1024;
const compositeViewTiles = new Map();
let compositeViewCacheBytes = 0;
let compositeViewSignature = null;
let compositeVisibleLayers = null;
let compositeVisibleSource = null;
let pendingCompositeInvalidationRects = [];
let compositeCacheGeneration = 0;

function releaseCompositeViewCanvas(canvas) {
  if (!canvas) return;
  canvas.width = 1;
  canvas.height = 1;
}

function compositeViewCanvasBytes(canvas) {
  const width = Number.isSafeInteger(canvas?.width) && canvas.width > 0 ? canvas.width : 0;
  const height = Number.isSafeInteger(canvas?.height) && canvas.height > 0 ? canvas.height : 0;
  return width * height * 4;
}

function removeCompositeViewTile(key, expectedCanvas = null) {
  const canvas = compositeViewTiles.get(key);
  if (!canvas || (expectedCanvas && canvas !== expectedCanvas)) return false;
  compositeViewTiles.delete(key);
  compositeViewCacheBytes = Math.max(0, compositeViewCacheBytes - compositeViewCanvasBytes(canvas));
  releaseCompositeViewCanvas(canvas);
  return true;
}

function touchCompositeViewTile(key, canvas) {
  if (compositeViewTiles.get(key) !== canvas) return;
  // Map insertion order is the LRU order: moving a hit to the end makes the
  // oldest offscreen tile the first safe candidate for eviction.
  compositeViewTiles.delete(key);
  compositeViewTiles.set(key, canvas);
}

function evictCompositeViewTiles(protectedKeys = new Set()) {
  while (compositeViewCacheBytes > COMPOSITE_VIEW_CACHE_MAX_BYTES ||
         compositeViewTiles.size > COMPOSITE_VIEW_CACHE_MAX_TILES) {
    let candidate = null;
    for (const key of compositeViewTiles.keys()) {
      if (!protectedKeys.has(key)) {
        candidate = key;
        break;
      }
    }
    // The active viewport is pinned for the current render. A very large
    // viewport may temporarily exceed the soft budget until the next pan.
    if (candidate === null) break;
    removeCompositeViewTile(candidate);
  }
}

function getCompositeViewCacheStats() {
  return Object.freeze({
    tileCount: compositeViewTiles.size,
    bytes: compositeViewCacheBytes,
    maxBytes: COMPOSITE_VIEW_CACHE_MAX_BYTES,
    maxTiles: COMPOSITE_VIEW_CACHE_MAX_TILES,
  });
}

function clearCompositeViewTiles(predicate = null) {
  let cleared = false;
  for (const [key, canvas] of compositeViewTiles) {
    if (predicate && !predicate(key, canvas)) continue;
    if (removeCompositeViewTile(key, canvas)) cleared = true;
  }
  if (cleared) compositeCacheGeneration++;
}

function invalidateCompositeCache() {
  compositeCacheGeneration++;
  clearCompositeViewTiles();
  pendingCompositeInvalidationRects.length = 0;
  compositeViewSignature = null;
  compositeVisibleLayers = null;
  compositeVisibleSource = null;
}

function getCompositeVisibleLayers() {
  if (compositeVisibleSource !== state.layers) {
    compositeCacheGeneration++;
    clearCompositeViewTiles();
    compositeViewSignature = null;
    compositeVisibleSource = state.layers;
    compositeVisibleLayers = null;
  }
  if (!compositeVisibleLayers) compositeVisibleLayers = state.layers.filter(layer => layer.visible);
  return compositeVisibleLayers;
}

function invalidateCompositeRect(rect) {
  compositeCacheGeneration++;
  if (!rect || !Number.isFinite(rect.x) || !Number.isFinite(rect.y) || !Number.isFinite(rect.w) || !Number.isFinite(rect.h) || rect.w <= 0 || rect.h <= 0) {
    invalidateCompositeCache();
    renderBase();
    return;
  }
  pendingCompositeInvalidationRects.push({
    x: Math.floor(rect.x),
    y: Math.floor(rect.y),
    w: Math.max(1, Math.ceil(rect.x + rect.w) - Math.floor(rect.x)),
    h: Math.max(1, Math.ceil(rect.y + rect.h) - Math.floor(rect.y)),
  });
  if (pendingCompositeInvalidationRects.length > 128) {
    invalidateCompositeCache();
    renderBase();
    return;
  }
  renderBaseRect(rect);
}

function flushCompositeInvalidations() {
  if (!pendingCompositeInvalidationRects.length || !compositeViewTiles.size) {
    pendingCompositeInvalidationRects.length = 0;
    return;
  }
  const rects = pendingCompositeInvalidationRects;
  pendingCompositeInvalidationRects = [];
  clearCompositeViewTiles(key => {
    const [lodText, txText, tyText] = key.split(':');
    const lod = Number(lodText), tx = Number(txText), ty = Number(tyText);
    if (!Number.isFinite(lod) || !Number.isFinite(tx) || !Number.isFinite(ty)) return true;
    const tileSpan = COMPOSITE_VIEW_TILE_SIZE * lod;
    const tileLeft = tx * tileSpan, tileTop = ty * tileSpan;
    const tileRight = tileLeft + tileSpan, tileBottom = tileTop + tileSpan;
    return rects.some(rect => tileLeft < rect.x + rect.w && tileRight > rect.x && tileTop < rect.y + rect.h && tileBottom > rect.y);
  });
}

function compositeViewStateSignature(docW, docH, offsetX, offsetY) {
  return `${docW}|${docH}|${offsetX}|${offsetY}`;
}

function buildCompositeViewTiles(sx, sy, sc, docW, docH, offsetX, offsetY, clip, preserveCachedTiles = false) {
  if (!Number.isFinite(sc) || sc <= 0) return null;
  const visibleLayers = getCompositeVisibleLayers();
  const backingScale = sc * Math.max(DPRX, DPRY);
  if (visibleLayers.length === 0) {
    if (compositeViewTiles.size || compositeViewSignature !== null) {
      clearCompositeViewTiles();
      compositeViewSignature = null;
    }
    return null;
  }
  const signature = compositeViewStateSignature(docW, docH, offsetX, offsetY);
  if (signature !== compositeViewSignature) {
    compositeCacheGeneration++;
    clearCompositeViewTiles();
    compositeViewSignature = signature;
  }
  const buildGeneration = compositeCacheGeneration;
  const lodPower = backingScale < 1 ? Math.max(0, Math.floor(Math.log2(1 / backingScale))) : 0;
  const lod = Math.pow(2, Math.min(52, lodPower));
  const tileSpan = COMPOSITE_VIEW_TILE_SIZE * lod;
  const documentLeft = Math.max(0, Math.floor((clip.x - sx) / sc));
  const documentTop = Math.max(0, Math.floor((clip.y - sy) / sc));
  const documentRight = Math.min(docW, Math.ceil((clip.x + clip.w - sx) / sc));
  const documentBottom = Math.min(docH, Math.ceil((clip.y + clip.h - sy) / sc));
  if (documentRight <= documentLeft || documentBottom <= documentTop) return [];
  const tx0 = Math.floor(documentLeft / tileSpan);
  const ty0 = Math.floor(documentTop / tileSpan);
  const tx1 = Math.floor((documentRight - 1) / tileSpan);
  const ty1 = Math.floor((documentBottom - 1) / tileSpan);
  const visibleKeys = new Set();
  const tiles = [];
  let pendingCanvas = null;
  try {
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
      const key = `${lod}:${tx}:${ty}`;
      visibleKeys.add(key);
      let canvas = compositeViewTiles.get(key);
      if (canvas) touchCompositeViewTile(key, canvas);
      const tileLeft = tx * tileSpan;
      const tileTop = ty * tileSpan;
      const tileWidth = Math.min(tileSpan, docW - tileLeft);
      const tileHeight = Math.min(tileSpan, docH - tileTop);
      const outputWidth = Math.max(1, Math.ceil(tileWidth / lod));
      const outputHeight = Math.max(1, Math.ceil(tileHeight / lod));
      if (compositeCacheGeneration !== buildGeneration) return null;
      if (!canvas) {
        canvas = newTransientCanvas(outputWidth, outputHeight);
        pendingCanvas = canvas;
        if (compositeCacheGeneration !== buildGeneration) {
          releaseCompositeViewCanvas(pendingCanvas);
          pendingCanvas = null;
          return null;
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Не удалось создать контекст композиции слоёв.');
        if (compositeCacheGeneration !== buildGeneration) {
          releaseCompositeViewCanvas(pendingCanvas);
          pendingCanvas = null;
          return null;
        }
        ctx.imageSmoothingEnabled = false;
        for (const layer of visibleLayers) {
          drawLayerSurface(ctx, layer.canvas, tileLeft - offsetX, tileTop - offsetY, tileWidth, tileHeight, 0, 0, outputWidth, outputHeight);
          if (compositeCacheGeneration !== buildGeneration) {
            releaseCompositeViewCanvas(pendingCanvas);
            pendingCanvas = null;
            return null;
          }
        }
        compositeViewTiles.set(key, canvas);
        compositeViewCacheBytes += compositeViewCanvasBytes(canvas);
        pendingCanvas = null;
      }
      if (compositeCacheGeneration !== buildGeneration) return null;
      tiles.push({
        canvas,
        x: sx + tileLeft * sc,
        y: sy + tileTop * sc,
        w: tileWidth * sc,
        h: tileHeight * sc,
      });
    }
  } catch (error) {
    if (pendingCanvas) releaseCompositeViewCanvas(pendingCanvas);
    invalidateCompositeCache();
    return null;
  }
  if (compositeCacheGeneration !== buildGeneration) return null;
  if (!preserveCachedTiles) clearCompositeViewTiles(key => !visibleKeys.has(key));
  evictCompositeViewTiles(visibleKeys);
  compositeViewSignature = signature;
  compositeVisibleSource = state.layers;
  compositeVisibleLayers = visibleLayers;
  return tiles;
}

