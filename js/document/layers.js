'use strict';

const LAYER_TILE_SIZE = 256;
const LAYER_DRAW_SOURCE_BUFFER_MAX_PIXELS = 8 * 1024 * 1024;
const LAYER_TILE_FILTER_BLEED = 16;
const LAYER_SURFACE_BRAND = Symbol('LayerSurface');
const LAYER_COMPOSITES_REQUIRING_EMPTY_TILE_CLEANUP = new Set(['destination-in', 'destination-out', 'source-in', 'source-out', 'destination-atop', 'xor', 'copy']);
const LAYER_COMPOSITES_REQUIRING_SOURCE_COVERAGE = new Set(['source-in', 'source-out', 'destination-in', 'destination-atop', 'copy']);

function layerTileKey(tx, ty) {
  return `${tx}:${ty}`;
}

function layerColorCss(color) {
  return `rgba(${color[0]},${color[1]},${color[2]},${color[3] / 255})`;
}

function toCanvasLong(value) {
  const integer = Math.trunc(+value);
  if (!Number.isFinite(integer) || integer < -0x80000000 || integer > 0x7fffffff) {
    throw new TypeError('Значение выходит за диапазон целого аргумента Canvas.');
  }
  return integer;
}

function toDocumentCoordinate(value) {
  const integer = Math.trunc(+value);
  if (!Number.isSafeInteger(integer)) throw new TypeError('Координата выходит за безопасный диапазон документа.');
  return integer;
}

function createLayerSurfaceException(message, name) {
  if (typeof DOMException === 'function') return new DOMException(message, name);
  const error = new Error(message);
  error.name = name;
  return error;
}

function createLayerTile(tx, ty, x, y, width, height, solidColor = null) {
  const tile = { key: layerTileKey(tx, ty), tx, ty, x, y, width, height, solidColor: solidColor ? solidColor.slice() : null, _canvas: null };
  Object.defineProperty(tile, 'canvas', {
    enumerable: true,
    get() {
      if (!tile._canvas) {
        const canvas = newPixelCanvas(tile.width, tile.height);
        if (tile.solidColor && tile.solidColor[3] > 0) {
          const context = canvas.getContext('2d');
          context.fillStyle = layerColorCss(tile.solidColor);
          context.fillRect(0, 0, tile.width, tile.height);
        }
        tile._canvas = canvas;
      }
      return tile._canvas;
    },
    set(value) {
      tile._canvas = value;
    },
  });
  tile.setSolidColor = color => {
    if (tile._canvas) {
      tile._canvas.width = 1;
      tile._canvas.height = 1;
      tile._canvas = null;
    }
    tile.solidColor = color ? color.slice() : null;
  };
  return tile;
}

function fillImageDataSolidColor(image, color, x = 0, y = 0, width = image.width, height = image.height) {
  if (!color || color[3] === 0) return image;
  const pixel = color;
  for (let row = y; row < y + height; row++) {
    let offset = (row * image.width + x) * 4;
    for (let column = 0; column < width; column++, offset += 4) {
      image.data[offset] = pixel[0];
      image.data[offset + 1] = pixel[1];
      image.data[offset + 2] = pixel[2];
      image.data[offset + 3] = pixel[3];
    }
  }
  return image;
}

let cachedFillStyle = null;
let cachedFillPixel = null;

function sampleFillStyle(fillStyle) {
  if (fillStyle === cachedFillStyle) return cachedFillPixel;
  cachedFillStyle = fillStyle;
  cachedFillPixel = null;
  if (typeof fillStyle !== 'string' || typeof document === 'undefined') return null;
  const sample = document.createElement('canvas');
  sample.width = 1;
  sample.height = 1;
  const context = sample.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  context.fillStyle = fillStyle;
  context.fillRect(0, 0, 1, 1);
  cachedFillPixel = Array.from(context.getImageData(0, 0, 1, 1).data);
  sample.width = 1;
  sample.height = 1;
  return cachedFillPixel;
}

function getSolidFillColor(fillStyle) {
  const pixel = sampleFillStyle(fillStyle);
  return pixel?.[3] > 0 ? pixel : null;
}

let solidColorCompositeCanvas = null;
let solidColorCompositeContext = null;
const solidColorCompositeCache = new Map();
const SOLID_COLOR_COMPOSITE_CACHE_SIZE = 4096;

function compositeSolidColors(source, destination) {
  if (!source) return destination ? destination.slice() : null;
  if (source[3] === 255) return source.slice();
  const key = `${source.join(',')}|${destination ? destination.join(',') : '-'}`;
  const cached = solidColorCompositeCache.get(key);
  if (cached !== undefined) {
    solidColorCompositeCache.delete(key);
    solidColorCompositeCache.set(key, cached);
    return cached ? cached.slice() : null;
  }
  let result;
  if (typeof document === 'undefined') {
    const sourceAlpha = source[3] / 255;
    const destinationAlpha = destination ? destination[3] / 255 : 0;
    const outputAlpha = sourceAlpha + destinationAlpha * (1 - sourceAlpha);
    result = outputAlpha <= 0 ? null : [0, 1, 2].map(index => Math.round((source[index] * sourceAlpha + (destination?.[index] || 0) * destinationAlpha * (1 - sourceAlpha)) / outputAlpha))
      .concat(Math.round(outputAlpha * 255));
  } else {
    if (!solidColorCompositeCanvas) {
      solidColorCompositeCanvas = newPixelCanvas(1, 1);
      solidColorCompositeContext = solidColorCompositeCanvas.getContext('2d', { willReadFrequently: true });
      if (!solidColorCompositeContext) {
        solidColorCompositeCanvas.width = 1;
        solidColorCompositeCanvas.height = 1;
        solidColorCompositeCanvas = null;
        return null;
      }
    }
    const context = solidColorCompositeContext;
    context.save();
    try {
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.globalAlpha = 1;
      context.globalCompositeOperation = 'source-over';
      context.clearRect(0, 0, 1, 1);
      if (destination?.[3] > 0) {
        context.fillStyle = layerColorCss(destination);
        context.fillRect(0, 0, 1, 1);
      }
      context.fillStyle = layerColorCss(source);
      context.fillRect(0, 0, 1, 1);
      const pixel = context.getImageData(0, 0, 1, 1).data;
      result = pixel[3] === 0 ? null : Array.from(pixel);
    } finally {
      context.restore();
      context.clearRect(0, 0, 1, 1);
    }
  }
  solidColorCompositeCache.set(key, result ? result.slice() : null);
  if (solidColorCompositeCache.size > SOLID_COLOR_COMPOSITE_CACHE_SIZE) {
    solidColorCompositeCache.delete(solidColorCompositeCache.keys().next().value);
  }
  return result;
}

function releaseLayerSurfaceScratchCaches() {
  if (solidColorCompositeCanvas) {
    solidColorCompositeCanvas.width = 1;
    solidColorCompositeCanvas.height = 1;
  }
  solidColorCompositeCanvas = null;
  solidColorCompositeContext = null;
  solidColorCompositeCache.clear();
}

function isFullyTransparentFill(fillStyle) {
  const pixel = sampleFillStyle(fillStyle);
  return pixel?.[3] === 0;
}

function collectLayerCompositeTileKeys(surface, bounds, includeSourceRange = true) {
  const tiles = new Map();
  for (const tile of surface.tiles.values()) tiles.set(tile.key, { tx: tile.tx, ty: tile.ty });
  const range = includeSourceRange || surface.baseColor ? surface.tileRange(bounds.x, bounds.y, bounds.right, bounds.bottom) : null;
  if (range) {
    for (let ty = range.ty0; ty <= range.ty1; ty++) {
      for (let tx = range.tx0; tx <= range.tx1; tx++) {
        const key = layerTileKey(tx, ty);
        if (!tiles.has(key)) tiles.set(key, { tx, ty });
      }
    }
  }
  return tiles.values();
}

function renderLayerCompositeTile(surface, tx, ty, compositeOperation, renderSource) {
  const x = tx * LAYER_TILE_SIZE;
  const y = ty * LAYER_TILE_SIZE;
  const width = Math.min(LAYER_TILE_SIZE, surface.width - x);
  const height = Math.min(LAYER_TILE_SIZE, surface.height - y);
  if (width < 1 || height < 1) return false;
  const scratch = newTransientCanvas(width, height);
  const sourceContext = scratch.getContext('2d');
  if (!sourceContext) throw new Error('Не удалось создать временный буфер композиции.');
  let destinationTile = surface.getTile(tx, ty, !!surface.baseColor);
  try {
    renderSource(sourceContext, x, y, width, height);
    if (!destinationTile) {
      const pixels = sourceContext.getImageData(0, 0, width, height).data;
      let hasVisiblePixel = false;
      for (let offset = 3; offset < pixels.length; offset += 4) {
        if (pixels[offset] !== 0) {
          hasVisiblePixel = true;
          break;
        }
      }
      if (!hasVisiblePixel) return false;
      destinationTile = surface.getTile(tx, ty, true);
    }
    const destinationContext = destinationTile.canvas.getContext('2d');
    destinationContext.save();
    try {
      destinationContext.setTransform(1, 0, 0, 1, 0, 0);
      destinationContext.globalAlpha = 1;
      destinationContext.globalCompositeOperation = compositeOperation;
      destinationContext.drawImage(scratch, 0, 0);
    } finally {
      destinationContext.restore();
    }
    destinationTile.solidColor = null;
    surface.removeTileIfEmpty(tx, ty);
    return true;
  } finally {
    scratch.width = 1;
    scratch.height = 1;
  }
}


function layerDrawImageMapping(parsed) {
  const sourceLeft = Math.min(parsed.sx, parsed.sx + parsed.sw);
  const sourceTop = Math.min(parsed.sy, parsed.sy + parsed.sh);
  const sourceRight = Math.max(parsed.sx, parsed.sx + parsed.sw);
  const sourceBottom = Math.max(parsed.sy, parsed.sy + parsed.sh);
  const destinationLeft = Math.min(parsed.dx, parsed.dx + parsed.dw);
  const destinationTop = Math.min(parsed.dy, parsed.dy + parsed.dh);
  const destinationRight = Math.max(parsed.dx, parsed.dx + parsed.dw);
  const destinationBottom = Math.max(parsed.dy, parsed.dy + parsed.dh);
  const scaleX = (destinationRight - destinationLeft) / (sourceRight - sourceLeft);
  const scaleY = (destinationBottom - destinationTop) / (sourceBottom - sourceTop);
  return {
    sourceLeft, sourceTop, sourceRight, sourceBottom, destinationLeft, destinationTop,
    destinationRight, destinationBottom, scaleX, scaleY,
    mapX: value => destinationLeft + (value - sourceLeft) * scaleX,
    mapY: value => destinationTop + (value - sourceTop) * scaleY,
  };
}

function getLayerDrawImageSourceDimensions(source) {
  if (typeof globalThis.HTMLImageElement === 'function' && source instanceof globalThis.HTMLImageElement) {
    return { width: source.naturalWidth, height: source.naturalHeight };
  }
  if (typeof globalThis.HTMLVideoElement === 'function' && source instanceof globalThis.HTMLVideoElement) {
    return { width: source.videoWidth, height: source.videoHeight };
  }
  if (typeof globalThis.VideoFrame === 'function' && source instanceof globalThis.VideoFrame) {
    return { width: source.displayWidth, height: source.displayHeight };
  }
  if (typeof globalThis.SVGImageElement === 'function' && source instanceof globalThis.SVGImageElement) {
    return {
      width: source.width?.baseVal?.value ?? source.width,
      height: source.height?.baseVal?.value ?? source.height,
    };
  }
  return { width: source.width, height: source.height };
}

function parseLayerDrawImageArgs(source, args) {
  const { width: sourceWidth, height: sourceHeight } = getLayerDrawImageSourceDimensions(source);
  if (args.length === 2) {
    const [dx, dy] = args;
    return { sx: 0, sy: 0, sw: sourceWidth, sh: sourceHeight, dx, dy, dw: sourceWidth, dh: sourceHeight };
  }
  if (args.length === 4) {
    const [dx, dy, dw, dh] = args;
    return { sx: 0, sy: 0, sw: sourceWidth, sh: sourceHeight, dx, dy, dw, dh };
  }
  if (args.length === 8) {
    const [sx, sy, sw, sh, dx, dy, dw, dh] = args;
    return { sx, sy, sw, sh, dx, dy, dw, dh };
  }
  throw new TypeError('Некорректное число аргументов drawImage.');
}

function transformedRectBounds(matrix, x, y, width, height) {
  const points = [
    [x, y], [x + width, y], [x, y + height], [x + width, y + height],
  ].map(([px, py]) => [matrix[0] * px + matrix[2] * py + matrix[4], matrix[1] * px + matrix[3] * py + matrix[5]]);
  const xs = points.map(point => point[0]);
  const ys = points.map(point => point[1]);
  return {
    x: Math.min(...xs), y: Math.min(...ys),
    right: Math.max(...xs), bottom: Math.max(...ys),
  };
}

function multiplyTransform(a, b) {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

let layerStyleValidationContext = null;

function getLayerStyleValidationContext() {
  if (layerStyleValidationContext) return layerStyleValidationContext;
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  layerStyleValidationContext = canvas.getContext('2d');
  return layerStyleValidationContext;
}

class LayerSurfaceContext {
  constructor(surface) {
    this.surface = surface;
    this._fillStyle = '#000000';
    this._globalAlpha = 1;
    this._globalCompositeOperation = 'source-over';
    this._imageSmoothingEnabled = false;
    this._imageSmoothingQuality = 'low';
    this._matrix = [1, 0, 0, 1, 0, 0];
    this._stack = [];
    this._batchDepth = 0;
    this._batchChanged = false;
    this._pendingTileCleanup = new Map();
  }

  get fillStyle() {
    return this._fillStyle;
  }

  set fillStyle(value) {
    const context = getLayerStyleValidationContext();
    if (!context) return;
    context.fillStyle = this._fillStyle;
    context.fillStyle = value;
    this._fillStyle = context.fillStyle;
  }

  get globalAlpha() {
    return this._globalAlpha;
  }

  set globalAlpha(value) {
    const context = getLayerStyleValidationContext();
    if (!context) return;
    context.globalAlpha = this._globalAlpha;
    context.globalAlpha = value;
    this._globalAlpha = context.globalAlpha;
  }

  get globalCompositeOperation() {
    return this._globalCompositeOperation;
  }

  set globalCompositeOperation(value) {
    const context = getLayerStyleValidationContext();
    if (!context) return;
    context.globalCompositeOperation = this._globalCompositeOperation;
    context.globalCompositeOperation = value;
    this._globalCompositeOperation = context.globalCompositeOperation;
  }

  get imageSmoothingEnabled() {
    return this._imageSmoothingEnabled;
  }

  set imageSmoothingEnabled(value) {
    this._imageSmoothingEnabled = Boolean(value);
  }

  get imageSmoothingQuality() {
    return this._imageSmoothingQuality;
  }

  set imageSmoothingQuality(value) {
    if (value === 'low' || value === 'medium' || value === 'high') this._imageSmoothingQuality = value;
  }

  get canvas() {
    return this.surface;
  }

  createImageData(width, height) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) throw new RangeError('Некорректный размер ImageData.');
    return new ImageData(width, height);
  }

  getImageData(x, y, width, height) {
    x = toDocumentCoordinate(x);
    y = toDocumentCoordinate(y);
    width = toCanvasLong(width);
    height = toCanvasLong(height);
    if (width === 0 || height === 0) throw createLayerSurfaceException('Ширина и высота области должны быть ненулевыми.', 'IndexSizeError');
    if (width < 0) { x += width; width = -width; }
    if (height < 0) { y += height; height = -height; }
    const image = this.createImageData(width, height);
    const left = Math.max(0, x), top = Math.max(0, y);
    const right = Math.min(this.surface.width, x + width), bottom = Math.min(this.surface.height, y + height);
    if (right <= left || bottom <= top) return image;
    if (this.surface.baseColor) fillImageDataSolidColor(image, this.surface.baseColor,
      left - x, top - y, right - left, bottom - top);
    this.surface.forEachTileInRange(left, top, right, bottom, tile => {
      const x0 = Math.max(left, tile.x), y0 = Math.max(top, tile.y);
      const x1 = Math.min(right, tile.x + tile.width), y1 = Math.min(bottom, tile.y + tile.height);
      if (x1 <= x0 || y1 <= y0) return;
      const targetX = x0 - x;
      const targetY = y0 - y;
      const regionWidth = x1 - x0;
      const regionHeight = y1 - y0;
      if (tile.solidColor) {
        if (tile.solidColor[3] > 0) fillImageDataSolidColor(image, tile.solidColor, targetX, targetY, regionWidth, regionHeight);
        else {
          for (let row = targetY; row < targetY + regionHeight; row++) {
            const start = (row * width + targetX) * 4;
            image.data.fill(0, start, start + regionWidth * 4);
          }
        }
      } else {
        const tileImage = tile.canvas.getContext('2d', { willReadFrequently: true }).getImageData(x0 - tile.x, y0 - tile.y, regionWidth, regionHeight);
        const rowBytes = regionWidth * 4;
        for (let row = 0; row < regionHeight; row++) {
          const sourceStart = row * rowBytes;
          const targetStart = ((targetY + row) * width + targetX) * 4;
          image.data.set(tileImage.data.subarray(sourceStart, sourceStart + rowBytes), targetStart);
        }
      }
    });
    return image;
  }

  putImageData(image, dx, dy, dirtyX = 0, dirtyY = 0, dirtyWidth = image.width, dirtyHeight = image.height) {
    if (!image?.data || !Number.isSafeInteger(image.width) || !Number.isSafeInteger(image.height)) throw new TypeError('Некорректный ImageData.');
    dx = toDocumentCoordinate(dx);
    dy = toDocumentCoordinate(dy);
    dirtyX = toCanvasLong(dirtyX);
    dirtyY = toCanvasLong(dirtyY);
    dirtyWidth = toCanvasLong(dirtyWidth);
    dirtyHeight = toCanvasLong(dirtyHeight);
    if (dirtyWidth < 0) {
      dirtyX += dirtyWidth;
      dirtyWidth = -dirtyWidth;
    }
    if (dirtyHeight < 0) {
      dirtyY += dirtyHeight;
      dirtyHeight = -dirtyHeight;
    }
    if (dirtyX < 0) {
      dirtyWidth += dirtyX;
      dirtyX = 0;
    }
    if (dirtyY < 0) {
      dirtyHeight += dirtyY;
      dirtyY = 0;
    }
    dirtyWidth = Math.min(dirtyWidth, image.width - dirtyX);
    dirtyHeight = Math.min(dirtyHeight, image.height - dirtyY);
    if (dirtyWidth <= 0 || dirtyHeight <= 0) return;
    const sourceRight = dirtyX + dirtyWidth;
    const sourceBottom = dirtyY + dirtyHeight;
    const left = Math.max(0, dx + dirtyX);
    const top = Math.max(0, dy + dirtyY);
    const right = Math.min(this.surface.width, dx + sourceRight);
    const bottom = Math.min(this.surface.height, dy + sourceBottom);
    if (right <= left || bottom <= top) return;
    const tx0 = Math.floor(left / LAYER_TILE_SIZE), ty0 = Math.floor(top / LAYER_TILE_SIZE);
    const tx1 = Math.floor((right - 1) / LAYER_TILE_SIZE), ty1 = Math.floor((bottom - 1) / LAYER_TILE_SIZE);
    let changed = false;
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
      const tileLeft = tx * LAYER_TILE_SIZE, tileTop = ty * LAYER_TILE_SIZE;
      const x0 = Math.max(left, tileLeft), y0 = Math.max(top, tileTop);
      const x1 = Math.min(right, tileLeft + Math.min(LAYER_TILE_SIZE, this.surface.width - tileLeft));
      const y1 = Math.min(bottom, tileTop + Math.min(LAYER_TILE_SIZE, this.surface.height - tileTop));
      if (x1 <= x0 || y1 <= y0) continue;
      const sourceX = x0 - dx, sourceY = y0 - dy;
      const sourceW = x1 - x0, sourceH = y1 - y0;
      const existing = this.surface.getTile(tx, ty, false);
      const coversWholeTile = x0 === tileLeft && y0 === tileTop &&
        x1 === tileLeft + Math.min(LAYER_TILE_SIZE, this.surface.width - tileLeft) &&
        y1 === tileTop + Math.min(LAYER_TILE_SIZE, this.surface.height - tileTop);
      const sampleOffset = (sourceY * image.width + sourceX) * 4;
      const uniformColor = coversWholeTile ? Array.from(image.data.subarray(sampleOffset, sampleOffset + 4)) : null;
      let sourceUniform = !!uniformColor;
      let sourceHasAlpha = false;
      for (let row = 0; row < sourceH && (!sourceHasAlpha || sourceUniform); row++) {
        const start = ((sourceY + row) * image.width + sourceX) * 4 + 3;
        const end = start + sourceW * 4;
        for (let index = start; index < end; index += 4) {
          if (image.data[index] !== 0) sourceHasAlpha = true;
          if (sourceUniform) {
            const pixel = index - 3;
            if (image.data[pixel] !== uniformColor[0] || image.data[pixel + 1] !== uniformColor[1] ||
                image.data[pixel + 2] !== uniformColor[2] || image.data[pixel + 3] !== uniformColor[3]) sourceUniform = false;
          }
          if (sourceHasAlpha && !sourceUniform) break;
        }
      }
      if (coversWholeTile && sourceUniform) {
        const matchesBase = this.surface.baseColor && uniformColor.every((value, index) => value === this.surface.baseColor[index]);
        if ((uniformColor[3] === 0 && !this.surface.baseColor) || matchesBase) {
          if (!existing || !this.surface.removeTile(tx, ty)) continue;
        } else {
          this.surface.setSolidTile(tx, ty, uniformColor, false);
        }
        changed = true;
        continue;
      }
      if (!existing && !sourceHasAlpha && !this.surface.baseColor) continue;
      const tile = existing || this.surface.getTile(tx, ty, true);
      const context = tile.canvas.getContext('2d');
      context.putImageData(image, dx - tile.x, dy - tile.y, sourceX, sourceY, sourceW, sourceH);
      tile.solidColor = null;
      if (!sourceHasAlpha) this.surface.removeTileIfEmpty(tx, ty);
      changed = true;
    }
    if (changed) this.surface.touch();
  }

  batch(callback) {
    if (typeof callback !== 'function') throw new TypeError('Ожидалась функция пакетной операции.');
    this._batchDepth++;
    try {
      return callback();
    } finally {
      this._batchDepth--;
      if (this._batchDepth === 0) {
        this.flushTileCleanup();
        if (this._batchChanged) this.surface.touch();
        this._batchChanged = false;
      }
    }
  }

  scheduleTileCleanup(tile) {
    if (this._batchDepth > 0) {
      this._pendingTileCleanup.set(tile.key, tile);
      return;
    }
    this.surface.removeTileIfEmpty(tile.tx, tile.ty);
  }

  flushTileCleanup() {
    if (!this._pendingTileCleanup.size) return;
    const pending = this._pendingTileCleanup;
    this._pendingTileCleanup = new Map();
    for (const tile of pending.values()) {
      if (this.surface.getTile(tile.tx, tile.ty, false) === tile) this.surface.removeTileIfEmpty(tile.tx, tile.ty);
    }
  }

  clearRect(x, y, width, height) {
    if (![x, y, width, height].every(Number.isFinite) || width === 0 || height === 0) return;
    const bounds = transformedRectBounds(this._matrix, x, y, width, height);
    const identityTransform = this._matrix[0] === 1 && this._matrix[1] === 0 && this._matrix[2] === 0 &&
      this._matrix[3] === 1 && this._matrix[4] === 0 && this._matrix[5] === 0;
    const left = Math.min(x, x + width), top = Math.min(y, y + height);
    const right = Math.max(x, x + width), bottom = Math.max(y, y + height);
    if (this.surface.baseColor && identityTransform && left <= 0 && top <= 0 && right >= this.surface.width && bottom >= this.surface.height) {
      const changed = this.surface.setBaseColor(null, false);
      if (changed) {
        if (this._batchDepth > 0) this._batchChanged = true;
        else this.surface.touch();
      }
      return;
    }
    let changed = false;
    const clearTile = tile => {
      if (identityTransform && left <= tile.x && top <= tile.y &&
          right >= tile.x + tile.width && bottom >= tile.y + tile.height) {
        if (this.surface.baseColor) this.surface.setSolidTile(tile.tx, tile.ty, [0, 0, 0, 0], false);
        else this.surface.removeTile(tile.tx, tile.ty);
        changed = true;
        return;
      }
      const context = tile.canvas.getContext('2d');
      context.save();
      context.setTransform(this._matrix[0], this._matrix[1], this._matrix[2], this._matrix[3], this._matrix[4] - tile.x, this._matrix[5] - tile.y);
      context.clearRect(x, y, width, height);
      context.restore();
      tile.solidColor = null;
      this.scheduleTileCleanup(tile);
      changed = true;
    };
    if (this.surface.baseColor) {
      const range = this.surface.tileRange(bounds.x, bounds.y, bounds.right, bounds.bottom);
      if (range) for (let ty = range.ty0; ty <= range.ty1; ty++) for (let tx = range.tx0; tx <= range.tx1; tx++) {
        const tile = this.surface.getTile(tx, ty, true);
        clearTile(tile);
      }
    } else {
      this.surface.forEachTileInRange(bounds.x, bounds.y, bounds.right, bounds.bottom, clearTile);
    }
    if (changed) {
      if (this._batchDepth > 0) this._batchChanged = true;
      else this.surface.touch();
    }
  }

  fillRect(x, y, width, height) {
    if (![x, y, width, height].every(Number.isFinite) || width === 0 || height === 0) return;
    if (this.globalCompositeOperation === 'source-over' &&
        (this.globalAlpha <= 0 || isFullyTransparentFill(this.fillStyle))) return;
    const bounds = transformedRectBounds(this._matrix, x, y, width, height);
    const compositeOperation = this.globalCompositeOperation;
    if (LAYER_COMPOSITES_REQUIRING_SOURCE_COVERAGE.has(compositeOperation)) {
      let changed = false;
      const includeSourceRange = compositeOperation !== 'source-in' && compositeOperation !== 'destination-in' &&
        this.globalAlpha > 0 && !isFullyTransparentFill(this.fillStyle);
      for (const { tx, ty } of collectLayerCompositeTileKeys(this.surface, bounds, includeSourceRange)) {
        changed = renderLayerCompositeTile(this.surface, tx, ty, compositeOperation, (context, tileX, tileY) => {
          context.fillStyle = this.fillStyle;
          context.globalAlpha = this.globalAlpha;
          context.globalCompositeOperation = 'source-over';
          context.setTransform(this._matrix[0], this._matrix[1], this._matrix[2], this._matrix[3], this._matrix[4] - tileX, this._matrix[5] - tileY);
          context.fillRect(x, y, width, height);
        }) || changed;
      }
      if (changed) {
        if (this._batchDepth > 0) this._batchChanged = true;
        else this.surface.touch();
      }
      return;
    }
    const rect = this.surface.tileRange(bounds.x, bounds.y, bounds.right, bounds.bottom);
    if (!rect) return;
    const identityTransform = this._matrix[0] === 1 && this._matrix[1] === 0 && this._matrix[2] === 0 &&
      this._matrix[3] === 1 && this._matrix[4] === 0 && this._matrix[5] === 0;
    const paintColor = identityTransform && this.globalAlpha === 1 && compositeOperation === 'source-over'
      ? getSolidFillColor(this.fillStyle)
      : null;
    const fillLeft = Math.min(x, x + width), fillTop = Math.min(y, y + height);
    const fillRight = Math.max(x, x + width), fillBottom = Math.max(y, y + height);
    let changed = false;
    for (let ty = rect.ty0; ty <= rect.ty1; ty++) for (let tx = rect.tx0; tx <= rect.tx1; tx++) {
      const tileX = tx * LAYER_TILE_SIZE;
      const tileY = ty * LAYER_TILE_SIZE;
      const tileWidth = Math.min(LAYER_TILE_SIZE, this.surface.width - tileX);
      const tileHeight = Math.min(LAYER_TILE_SIZE, this.surface.height - tileY);
      const fullyCovered = !!paintColor && fillLeft <= tileX && fillTop <= tileY &&
        fillRight >= tileX + tileWidth && fillBottom >= tileY + tileHeight;
      const existing = this.surface.getTile(tx, ty, false);
      if (fullyCovered && (paintColor[3] === 255 || !existing || existing.solidColor || !existing._canvas)) {
        const destinationColor = existing ? existing.solidColor : this.surface.baseColor;
        const resultColor = paintColor[3] === 255
          ? paintColor
          : compositeSolidColors(paintColor, destinationColor);
        if (!resultColor || this.surface.baseColor && resultColor.every((value, index) => value === this.surface.baseColor[index])) {
          if (existing && this.surface.removeTile(tx, ty)) changed = true;
        } else {
          this.surface.setSolidTile(tx, ty, resultColor, false);
          changed = true;
        }
        continue;
      }
      const tile = existing || this.surface.getTile(tx, ty, true);
      const context = tile.canvas.getContext('2d');
      context.save();
      context.fillStyle = this.fillStyle;
      context.globalAlpha = this.globalAlpha;
      context.globalCompositeOperation = compositeOperation;
      context.setTransform(this._matrix[0], this._matrix[1], this._matrix[2], this._matrix[3], this._matrix[4] - tile.x, this._matrix[5] - tile.y);
      context.fillRect(x, y, width, height);
      context.restore();
      tile.solidColor = null;
      if (LAYER_COMPOSITES_REQUIRING_EMPTY_TILE_CLEANUP.has(compositeOperation)) this.scheduleTileCleanup(tile);
      changed = true;
    }
    if (changed) {
      if (this._batchDepth > 0) this._batchChanged = true;
      else this.surface.touch();
    }
  }

  drawImage(source, ...args) {
    if (!source) throw new TypeError('Источник изображения отсутствует.');
    if (source[LAYER_SURFACE_BRAND]) {
      drawLayerSurfaceToLayer(this.surface, source, args, this._matrix, this);
      return;
    }
    const parsed = parseLayerDrawImageArgs(source, args);
    if (![parsed.sx, parsed.sy, parsed.sw, parsed.sh, parsed.dx, parsed.dy, parsed.dw, parsed.dh].every(Number.isFinite) ||
        parsed.sw === 0 || parsed.sh === 0 || parsed.dw === 0 || parsed.dh === 0) return;
    const bounds = transformedRectBounds(this._matrix, parsed.dx, parsed.dy, parsed.dw, parsed.dh);
    const compositeOperation = this.globalCompositeOperation;
    if (LAYER_COMPOSITES_REQUIRING_SOURCE_COVERAGE.has(compositeOperation)) {
      let changed = false;
      for (const { tx, ty } of collectLayerCompositeTileKeys(this.surface, bounds,
        compositeOperation !== 'source-in' && compositeOperation !== 'destination-in')) {
        changed = renderLayerCompositeTile(this.surface, tx, ty, compositeOperation, context => {
          context.globalAlpha = this.globalAlpha;
          context.imageSmoothingEnabled = this.imageSmoothingEnabled;
          context.imageSmoothingQuality = this.imageSmoothingQuality;
          context.globalCompositeOperation = 'source-over';
          context.setTransform(this._matrix[0], this._matrix[1], this._matrix[2], this._matrix[3], this._matrix[4] - tx * LAYER_TILE_SIZE, this._matrix[5] - ty * LAYER_TILE_SIZE);
          if (args.length === 2) context.drawImage(source, parsed.dx, parsed.dy);
          else if (args.length === 4) context.drawImage(source, parsed.dx, parsed.dy, parsed.dw, parsed.dh);
          else context.drawImage(source, parsed.sx, parsed.sy, parsed.sw, parsed.sh, parsed.dx, parsed.dy, parsed.dw, parsed.dh);
        }) || changed;
      }
      if (changed) {
        if (this._batchDepth > 0) this._batchChanged = true;
        else this.surface.touch();
      }
      return;
    }
    const range = this.surface.tileRange(bounds.x, bounds.y, bounds.right, bounds.bottom);
    if (!range) return;
    let changed = false;
    for (let ty = range.ty0; ty <= range.ty1; ty++) for (let tx = range.tx0; tx <= range.tx1; tx++) {
      const existing = this.surface.getTile(tx, ty, false);
      const tile = existing || this.surface.getTile(tx, ty, true);
      const context = tile.canvas.getContext('2d');
      context.save();
      context.globalAlpha = this.globalAlpha;
      context.globalCompositeOperation = compositeOperation;
      context.imageSmoothingEnabled = this.imageSmoothingEnabled;
      context.imageSmoothingQuality = this.imageSmoothingQuality;
      context.setTransform(this._matrix[0], this._matrix[1], this._matrix[2], this._matrix[3], this._matrix[4] - tile.x, this._matrix[5] - tile.y);
      if (args.length === 2) context.drawImage(source, parsed.dx, parsed.dy);
      else if (args.length === 4) context.drawImage(source, parsed.dx, parsed.dy, parsed.dw, parsed.dh);
      else context.drawImage(source, parsed.sx, parsed.sy, parsed.sw, parsed.sh, parsed.dx, parsed.dy, parsed.dw, parsed.dh);
      context.restore();
      tile.solidColor = null;
      if (!existing || compositeOperation !== 'source-over') this.surface.removeTileIfEmpty(tx, ty);
      changed = true;
    }
    if (changed) {
      if (this._batchDepth > 0) this._batchChanged = true;
      else this.surface.touch();
    }
  }

  save() {
    this._stack.push({
      fillStyle: this.fillStyle,
      globalAlpha: this.globalAlpha,
      globalCompositeOperation: this.globalCompositeOperation,
      imageSmoothingEnabled: this.imageSmoothingEnabled,
      imageSmoothingQuality: this.imageSmoothingQuality,
      matrix: this._matrix.slice(),
    });
  }

  restore() {
    const state = this._stack.pop();
    if (!state) return;
    this.fillStyle = state.fillStyle;
    this.globalAlpha = state.globalAlpha;
    this.globalCompositeOperation = state.globalCompositeOperation;
    this.imageSmoothingEnabled = state.imageSmoothingEnabled;
    this.imageSmoothingQuality = state.imageSmoothingQuality;
    this._matrix = state.matrix;
  }

  translate(x, y) {
    const next = multiplyTransform(this._matrix, [1, 0, 0, 1, x, y]);
    if (next.every(Number.isFinite)) this._matrix = next;
  }

  rotate(angle) {
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const next = multiplyTransform(this._matrix, [cos, sin, -sin, cos, 0, 0]);
    if (next.every(Number.isFinite)) this._matrix = next;
  }

  scale(x, y) {
    const next = multiplyTransform(this._matrix, [x, 0, 0, y, 0, 0]);
    if (next.every(Number.isFinite)) this._matrix = next;
  }

  transform(a, b, c, d, e, f) {
    const next = multiplyTransform(this._matrix, [a, b, c, d, e, f]);
    if (next.every(Number.isFinite)) this._matrix = next;
  }

  setTransform(a, b, c, d, e, f) {
    let next;
    if (a === null || typeof a === 'object') {
      const matrix = a || {};
      const values = [
        ['a', 'm11', 1], ['b', 'm12', 0], ['c', 'm21', 0],
        ['d', 'm22', 1], ['e', 'm41', 0], ['f', 'm42', 0],
      ];
      next = values.map(([name, alias, fallback]) => {
        const primaryValue = matrix[name];
        const aliasValue = matrix[alias];
        const hasPrimary = primaryValue !== undefined;
        const hasAlias = aliasValue !== undefined;
        const primaryNumber = hasPrimary ? Number(primaryValue) : undefined;
        const aliasNumber = hasAlias ? Number(aliasValue) : undefined;
        if (hasPrimary && hasAlias && primaryNumber !== aliasNumber) {
          throw new TypeError('Параметры DOMMatrix2DInit содержат несовместимые значения.');
        }
        return hasPrimary ? primaryNumber : hasAlias ? aliasNumber : fallback;
      });
    } else {
      if (arguments.length < 6) throw new TypeError('setTransform требует шесть числовых аргументов или объект матрицы.');
      next = [a, b, c, d, e, f].map(Number);
    }
    if (next.every(Number.isFinite)) this._matrix = next;
  }

  resetTransform() {
    this._matrix = [1, 0, 0, 1, 0, 0];
  }

  getTransform() {
    const [a, b, c, d, e, f] = this._matrix;
    return { a, b, c, d, e, f, is2D: true };
  }
}

class LayerSurface {
  constructor(width, height) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) throw new RangeError('Размеры слоя должны быть положительными целыми числами.');
    DocumentResourceLimits.assertDocumentDimensions(width, height);
    this.width = width;
    this.height = height;
    this.tiles = new Map();
    this.tilesByRow = new Map();
    this.baseColor = null;
    this._tileEntriesCache = null;
    this.revision = 0;
    this[LAYER_SURFACE_BRAND] = true;
    this._context = new LayerSurfaceContext(this);
  }

  getContext(type = '2d') {
    return type === '2d' ? this._context : null;
  }

  touch() {
    this.revision++;
    if (typeof noteProjectSaveSurfaceMutation === 'function') noteProjectSaveSurfaceMutation(this);
  }

  setBaseColor(color, touch = true, preserveTiles = false) {
    let next = null;
    if (color !== null && color !== undefined) {
      if ((!Array.isArray(color) && !ArrayBuffer.isView(color)) || color.length !== 4 ||
          !Array.from(color).every(value => Number.isInteger(value) && value >= 0 && value <= 255)) {
        throw new TypeError('Некорректный базовый цвет поверхности.');
      }
      if (color[3] > 0) next = Array.from(color);
    }
    const unchanged = this.baseColor === null ? next === null : next !== null && this.baseColor.every((value, index) => value === next[index]);
    if (unchanged && (preserveTiles || this.tiles.size === 0)) return false;
    if (!preserveTiles) {
      for (const tile of this.tiles.values()) {
        if (tile._canvas) { tile._canvas.width = 1; tile._canvas.height = 1; tile._canvas = null; }
      }
      this.tiles.clear();
      this.tilesByRow.clear();
      this._tileEntriesCache = null;
    }
    this.baseColor = next;
    if (!unchanged && typeof invalidateHistoryBaseColorCache === 'function') invalidateHistoryBaseColorCache();
    if (touch) this.touch();
    else if (typeof noteProjectSaveSurfaceMutation === 'function') noteProjectSaveSurfaceMutation(this);
    return true;
  }

  tileRange(left, top, right, bottom) {
    left = Math.max(0, Math.floor(left));
    top = Math.max(0, Math.floor(top));
    right = Math.min(this.width, Math.ceil(right));
    bottom = Math.min(this.height, Math.ceil(bottom));
    if (right <= left || bottom <= top) return null;
    return {
      tx0: Math.floor(left / LAYER_TILE_SIZE),
      ty0: Math.floor(top / LAYER_TILE_SIZE),
      tx1: Math.floor((right - 1) / LAYER_TILE_SIZE),
      ty1: Math.floor((bottom - 1) / LAYER_TILE_SIZE),
    };
  }

  getTile(tx, ty, create = false) {
    if (!Number.isSafeInteger(tx) || !Number.isSafeInteger(ty) || tx < 0 || ty < 0) return null;
    const x = tx * LAYER_TILE_SIZE, y = ty * LAYER_TILE_SIZE;
    if (x >= this.width || y >= this.height) return null;
    const key = layerTileKey(tx, ty);
    let tile = this.tiles.get(key);
    if (!tile && create) {
      const width = Math.min(LAYER_TILE_SIZE, this.width - x);
      const height = Math.min(LAYER_TILE_SIZE, this.height - y);
      tile = createLayerTile(tx, ty, x, y, width, height, this.baseColor);
      this.tiles.set(key, tile);
      this._tileEntriesCache = null;
      let row = this.tilesByRow.get(ty);
      if (!row) this.tilesByRow.set(ty, row = new Map());
      row.set(tx, tile);
      row._orderedTiles = null;
    }
    return tile || null;
  }

  tileEntries() {
    if (!this._tileEntriesCache) {
      this._tileEntriesCache = Object.freeze([...this.tiles.values()].sort((a, b) => a.ty - b.ty || a.tx - b.tx));
    }
    return this._tileEntriesCache;
  }

  forEachTileInRow(y, left, right, callback) {
    if (!Number.isFinite(y) || typeof callback !== 'function') return 0;
    const row = this.tilesByRow.get(Math.floor(y / LAYER_TILE_SIZE));
    if (!row?.size) return 0;
    const tx0 = Math.max(0, Math.floor(left / LAYER_TILE_SIZE));
    const tx1 = Math.min(Math.ceil(this.width / LAYER_TILE_SIZE) - 1, Math.floor((right - 1) / LAYER_TILE_SIZE));
    if (tx1 < tx0) return 0;
    if (!row._orderedTiles) row._orderedTiles = [...row.values()].sort((a, b) => a.tx - b.tx);
    const ordered = row._orderedTiles;
    let low = 0;
    let high = ordered.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (ordered[middle].tx < tx0) low = middle + 1;
      else high = middle;
    }
    let visited = 0;
    for (let index = low; index < ordered.length && ordered[index].tx <= tx1; index++) {
      callback(ordered[index]);
      visited++;
    }
    return visited;
  }

  forEachEffectiveTileInRange(left, top, right, bottom, callback) {
    if (!this.baseColor) return this.forEachTileInRange(left, top, right, bottom, callback);
    const range = this.tileRange(left, top, right, bottom);
    if (!range || typeof callback !== 'function') return 0;
    let visited = 0;
    for (let ty = range.ty0; ty <= range.ty1; ty++) for (let tx = range.tx0; tx <= range.tx1; tx++) {
      const tileX = tx * LAYER_TILE_SIZE;
      const tileY = ty * LAYER_TILE_SIZE;
      const key = layerTileKey(tx, ty);
      const tile = this.tiles.get(key) || createLayerTile(
        tx, ty, tileX, tileY,
        Math.min(LAYER_TILE_SIZE, this.width - tileX),
        Math.min(LAYER_TILE_SIZE, this.height - tileY),
        this.baseColor,
      );
      callback(tile);
      visited++;
    }
    return visited;
  }

  forEachTileInRange(left, top, right, bottom, callback) {
    const range = this.tileRange(left, top, right, bottom);
    if (!range || typeof callback !== 'function') return 0;
    const columns = range.tx1 - range.tx0 + 1;
    const rows = range.ty1 - range.ty0 + 1;
    const sparseScanIsCheaper = rows > this.tiles.size || columns > Math.floor(this.tiles.size / rows);
    let visited = 0;
    if (sparseScanIsCheaper) {
      for (const tile of this.tiles.values()) {
        if (tile.tx < range.tx0 || tile.tx > range.tx1 || tile.ty < range.ty0 || tile.ty > range.ty1) continue;
        visited++;
        callback(tile);
      }
      return visited;
    }
    for (let ty = range.ty0; ty <= range.ty1; ty++) {
      for (let tx = range.tx0; tx <= range.tx1; tx++) {
        const tile = this.getTile(tx, ty, false);
        if (!tile) continue;
        visited++;
        callback(tile);
      }
    }
    return visited;
  }

  removeTile(tx, ty) {
    const tile = this.getTile(tx, ty, false);
    if (!tile) return false;
    if (tile._canvas) {
      tile._canvas.width = 1;
      tile._canvas.height = 1;
      tile._canvas = null;
    }
    this.tiles.delete(tile.key);
    this._tileEntriesCache = null;
    if (typeof invalidateHistoryTileRecipientCache === 'function') invalidateHistoryTileRecipientCache(this, tile.key);
    const row = this.tilesByRow.get(ty);
    row?.delete(tx);
    if (row) row._orderedTiles = null;
    if (row?.size === 0) this.tilesByRow.delete(ty);
    return true;
  }

  removeTileIfEmpty(tx, ty) {
    const tile = this.getTile(tx, ty, false);
    if (!tile) return false;
    if (tile.solidColor) {
      if (tile.solidColor[3] !== 0) return false;
      if (this.baseColor) return false;
      return this.removeTile(tx, ty);
    }
    if (!tile._canvas) {
      if (this.baseColor) tile.setSolidColor([0, 0, 0, 0]);
      else this.removeTile(tx, ty);
      return false;
    }
    const ctx = tile._canvas.getContext('2d', { willReadFrequently: true });
    const data = ctx.getImageData(0, 0, tile.width, tile.height).data;
    for (let index = 3; index < data.length; index += 4) if (data[index] !== 0) return false;
    if (this.baseColor) { tile.setSolidColor([0, 0, 0, 0]); return false; }
    return this.removeTile(tx, ty);
  }

  setSolidTile(tx, ty, color, touch = true) {
    if (!Array.isArray(color) && !ArrayBuffer.isView(color)) throw new TypeError('Некорректный цвет однородного тайла.');
    if (color.length !== 4 || !Array.from(color).every(value => Number.isInteger(value) && value >= 0 && value <= 255)) throw new TypeError('Некорректный цвет однородного тайла.');
    const matchesBase = this.baseColor && color.every((value, index) => value === this.baseColor[index]);
    if ((color[3] === 0 && !this.baseColor) || matchesBase) {
      const removed = this.removeTile(tx, ty);
      if (removed && touch) this.touch();
      return null;
    }
    const tile = this.getTile(tx, ty, true);
    tile.setSolidColor(Array.from(color));
    if (touch) this.touch();
    return tile;
  }

  setTileCanvas(tx, ty, source) {
    const tile = this.getTile(tx, ty, true);
    const ctx = tile.canvas.getContext('2d');
    ctx.clearRect(0, 0, tile.width, tile.height);
    ctx.drawImage(source, 0, 0, tile.width, tile.height);
    tile.solidColor = null;
    this.touch();
    this.removeTileIfEmpty(tx, ty);
    return tile;
  }

  readTile(tx, ty) {
    if (!Number.isSafeInteger(tx) || !Number.isSafeInteger(ty) || tx < 0 || ty < 0) return null;
    const tile = this.getTile(tx, ty, false);
    const tileX = tx * LAYER_TILE_SIZE;
    const tileY = ty * LAYER_TILE_SIZE;
    if (tileX >= this.width || tileY >= this.height) return null;
    const width = Math.min(LAYER_TILE_SIZE, this.width - tileX);
    const height = Math.min(LAYER_TILE_SIZE, this.height - tileY);
    if (!tile) {
      const image = this._context.createImageData(width, height);
      return this.baseColor ? fillImageDataSolidColor(image, this.baseColor) : image;
    }
    if (tile.solidColor) return tile.solidColor[3] > 0
      ? fillImageDataSolidColor(this._context.createImageData(width, height), tile.solidColor)
      : this._context.createImageData(width, height);
    return tile.canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, width, height);
  }

  drawToContext(context, ...args) {
    if (args.length === 0) args = [0, 0];
    const parsed = parseLayerDrawImageArgs(this, args);
    drawLayerSurfaceTiles(context, this, parsed);
  }

  toCanvas(rect = { x: 0, y: 0, w: this.width, h: this.height }) {
    const x = Math.max(0, Math.floor(rect.x));
    const y = Math.max(0, Math.floor(rect.y));
    const right = Math.min(this.width, Math.ceil(rect.x + rect.w));
    const bottom = Math.min(this.height, Math.ceil(rect.y + rect.h));
    const width = right - x, height = bottom - y;
    if (width < 1 || height < 1) throw new RangeError('Область слоя пуста.');
    const canvas = newCanvas(width, height);
    const context = canvas.getContext('2d');
    drawLayerSurfaceTiles(context, this, { sx: x, sy: y, sw: width, sh: height, dx: 0, dy: 0, dw: width, dh: height });
    return canvas;
  }

  toBlob(type = 'image/png') {
    return canvasToBlob(this.toCanvas(), type);
  }
}

function alignLayerDestinationToBackingPixels(context, x, y, width, height) {
  if (context instanceof LayerSurfaceContext) return { x, y, width, height };
  const transform = context.getTransform();
  const a = Number(transform.a), b = Number(transform.b), c = Number(transform.c), d = Number(transform.d);
  const e = Number(transform.e), f = Number(transform.f);
  if (![a, b, c, d, e, f].every(Number.isFinite) || Math.abs(a) < 1e-12 || Math.abs(d) < 1e-12 || Math.abs(b) > 1e-10 || Math.abs(c) > 1e-10) {
    return { x, y, width, height };
  }
  const snap = (value, scale, offset) => (Math.round(value * scale + offset) - offset) / scale;
  const left = snap(x, a, e);
  const right = snap(x + width, a, e);
  const top = snap(y, d, f);
  const bottom = snap(y + height, d, f);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function drawImagePixelAligned(context, image, x, y, width, height) {
  const rect = alignLayerDestinationToBackingPixels(context, x, y, width, height);
  context.drawImage(image, rect.x, rect.y, rect.width, rect.height);
}

function createLayerSourceCanvas(surface, crop) {
  const left = Math.floor(crop.left);
  const top = Math.floor(crop.top);
  const right = Math.ceil(crop.right);
  const bottom = Math.ceil(crop.bottom);
  const width = right - left;
  const height = bottom - top;
  if (width < 1 || height < 1) return null;
  const canvas = newTransientCanvas(width, height);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Не удалось создать объединённый буфер исходного слоя.');
  context.imageSmoothingEnabled = false;
  if (surface.baseColor) {
    context.fillStyle = layerColorCss(surface.baseColor);
    context.fillRect(0, 0, width, height);
  }
  surface.forEachTileInRange(left, top, right, bottom, tile => {
    const sourceLeft = Math.max(left, tile.x);
    const sourceTop = Math.max(top, tile.y);
    const sourceRight = Math.min(right, tile.x + tile.width);
    const sourceBottom = Math.min(bottom, tile.y + tile.height);
    if (sourceRight <= sourceLeft || sourceBottom <= sourceTop) return;
    const destinationX = sourceLeft - left;
    const destinationY = sourceTop - top;
    const tileWidth = sourceRight - sourceLeft;
    const tileHeight = sourceBottom - sourceTop;
    if (surface.baseColor) context.clearRect(destinationX, destinationY, tileWidth, tileHeight);
    if (tile.solidColor) {
      if (tile.solidColor[3] > 0) {
        context.fillStyle = layerColorCss(tile.solidColor);
        context.fillRect(destinationX, destinationY, tileWidth, tileHeight);
      }
    } else if (surface.baseColor) {
      context.drawImage(tile.canvas,
        sourceLeft - tile.x, sourceTop - tile.y, tileWidth, tileHeight,
        destinationX, destinationY, tileWidth, tileHeight);
    } else {
      context.drawImage(tile.canvas,
        sourceLeft - tile.x, sourceTop - tile.y, tileWidth, tileHeight,
        destinationX, destinationY, tileWidth, tileHeight);
    }
  });
  return { canvas, left, top, width, height };
}

function drawLayerTileWithBleed(context, surface, sourceRect, mapping, crop = null) {
  const sourceLeft = Math.max(0, crop ? Math.floor(crop.left) : 0, Math.floor(sourceRect.left) - 1);
  const sourceTop = Math.max(0, crop ? Math.floor(crop.top) : 0, Math.floor(sourceRect.top) - 1);
  const sourceRight = Math.min(surface.width, crop ? Math.ceil(crop.right) : surface.width, Math.ceil(sourceRect.right) + 1);
  const sourceBottom = Math.min(surface.height, crop ? Math.ceil(crop.bottom) : surface.height, Math.ceil(sourceRect.bottom) + 1);
  if (sourceRight <= sourceLeft || sourceBottom <= sourceTop) return;
  const source = createLayerSourceCanvas(surface, {
    left: sourceLeft, top: sourceTop, right: sourceRight, bottom: sourceBottom,
  });
  if (!source) return;
  const destinationLeft = mapping.mapX(sourceRect.left);
  const destinationTop = mapping.mapY(sourceRect.top);
  const destinationRight = mapping.mapX(sourceRect.right);
  const destinationBottom = mapping.mapY(sourceRect.bottom);
  const clipPath = new Path2D();
  clipPath.rect(
    Math.min(destinationLeft, destinationRight),
    Math.min(destinationTop, destinationBottom),
    Math.abs(destinationRight - destinationLeft),
    Math.abs(destinationBottom - destinationTop),
  );
  try {
    context.save();
    context.clip(clipPath);
    context.drawImage(source.canvas, 0, 0, source.width, source.height,
      mapping.mapX(source.left), mapping.mapY(source.top),
      source.width * mapping.scaleX, source.height * mapping.scaleY);
  } finally {
    context.restore();
    source.canvas.width = 1;
    source.canvas.height = 1;
  }
}

function drawLayerSurfaceInOutputChunks(context, surface, crop, transform = context.getTransform()) {
  const target = context.canvas;
  const targetWidth = target?.width || 0;
  const targetHeight = target?.height || 0;
  if (targetWidth < 1 || targetHeight < 1) return true;
  const matrix = [transform.a, transform.b, transform.c, transform.d, transform.e, transform.f];
  if (!matrix.every(Number.isFinite)) return false;
  const inverse = layerMatrixInverse(matrix);
  if (!inverse) return false;
  const destination = crop.destination;
  const bounds = transformedRectBounds(matrix, destination.x, destination.y,
    destination.right - destination.x, destination.bottom - destination.y);
  const left = Math.max(0, Math.floor(bounds.x));
  const top = Math.max(0, Math.floor(bounds.y));
  const right = Math.min(targetWidth, Math.ceil(bounds.right));
  const bottom = Math.min(targetHeight, Math.ceil(bounds.bottom));
  if (right <= left || bottom <= top) return true;
  const mapping = crop.mapping;
  const sourceScaleX = Math.hypot(matrix[0], matrix[1]) * Math.abs(mapping.scaleX);
  const sourceScaleY = Math.hypot(matrix[2], matrix[3]) * Math.abs(mapping.scaleY);
  if (!(sourceScaleX > 0) || !(sourceScaleY > 0) || !Number.isFinite(sourceScaleX) || !Number.isFinite(sourceScaleY)) return true;
  const bleedX = Math.max(1, Math.ceil(4 / sourceScaleX));
  const bleedY = Math.max(1, Math.ceil(4 / sourceScaleY));
  const overlap = LAYER_TILE_FILTER_BLEED;
  const maxPatchPixels = 4 * 1024 * 1024;
  let chunkWidth = Math.min(LAYER_TILE_SIZE, right - left);
  let chunkHeight = Math.min(LAYER_TILE_SIZE, bottom - top);
  const estimatePatchPixels = (width, height) => {
    const expandedWidth = width + overlap * 2;
    const expandedHeight = height + overlap * 2;
    const userWidth = Math.abs(inverse[0]) * expandedWidth + Math.abs(inverse[2]) * expandedHeight;
    const userHeight = Math.abs(inverse[1]) * expandedWidth + Math.abs(inverse[3]) * expandedHeight;
    const sourceWidth = userWidth / Math.abs(mapping.scaleX) + bleedX * 2 + 2;
    const sourceHeight = userHeight / Math.abs(mapping.scaleY) + bleedY * 2 + 2;
    return sourceWidth * sourceHeight;
  };
  while (estimatePatchPixels(chunkWidth, chunkHeight) > maxPatchPixels) {
    const ratio = Math.sqrt(maxPatchPixels / estimatePatchPixels(chunkWidth, chunkHeight));
    const nextWidth = Math.max(1, Math.floor(chunkWidth * ratio));
    const nextHeight = Math.max(1, Math.floor(chunkHeight * ratio));
    if (nextWidth === chunkWidth && nextHeight === chunkHeight) {
      if (chunkWidth >= chunkHeight && chunkWidth > 1) chunkWidth--;
      else if (chunkHeight > 1) chunkHeight--;
      else return false;
    } else {
      chunkWidth = nextWidth;
      chunkHeight = nextHeight;
    }
  }
  const smoothing = context.imageSmoothingEnabled !== false;
  const smoothingQuality = context.imageSmoothingQuality;
  const chunkColumns = Math.ceil((right - left) / chunkWidth);
  const chunkRows = Math.ceil((bottom - top) / chunkHeight);
  const candidateChunks = new Set();
  if (surface.baseColor) {
    for (let row = 0; row < chunkRows; row++) {
      for (let column = 0; column < chunkColumns; column++) candidateChunks.add(`${row}:${column}`);
    }
  } else {
    for (const tile of surface.tiles.values()) {
      const tileLeft = Math.max(crop.left, tile.x);
      const tileTop = Math.max(crop.top, tile.y);
      const tileRight = Math.min(crop.right, tile.x + tile.width);
      const tileBottom = Math.min(crop.bottom, tile.y + tile.height);
      if (tileRight <= tileLeft || tileBottom <= tileTop) continue;
      const destinationX0 = mapping.mapX(tileLeft);
      const destinationY0 = mapping.mapY(tileTop);
      const destinationX1 = mapping.mapX(tileRight);
      const destinationY1 = mapping.mapY(tileBottom);
      const tileBounds = transformedRectBounds(matrix,
        Math.min(destinationX0, destinationX1), Math.min(destinationY0, destinationY1),
        Math.abs(destinationX1 - destinationX0), Math.abs(destinationY1 - destinationY0));
      const chunkLeft = Math.max(0, Math.floor((tileBounds.x - overlap - left) / chunkWidth));
      const chunkTop = Math.max(0, Math.floor((tileBounds.y - overlap - top) / chunkHeight));
      const chunkRight = Math.min(chunkColumns - 1,
        Math.floor((tileBounds.right + overlap - left) / chunkWidth));
      const chunkBottom = Math.min(chunkRows - 1,
        Math.floor((tileBounds.bottom + overlap - top) / chunkHeight));
      for (let row = chunkTop; row <= chunkBottom; row++) {
        for (let column = chunkLeft; column <= chunkRight; column++) {
          candidateChunks.add(`${row}:${column}`);
        }
      }
    }
  }
  if (candidateChunks.size === 0) return true;
  const orderedChunks = Array.from(candidateChunks, key => key.split(':').map(Number))
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  context.save();
  try {
    context.setTransform(1, 0, 0, 1, 0, 0);
    for (const [row, column] of orderedChunks) {
      const baseLeft = left + column * chunkWidth;
      const baseTop = top + row * chunkHeight;
      const baseWidth = Math.min(chunkWidth, right - baseLeft);
      const baseHeight = Math.min(chunkHeight, bottom - baseTop);
      const patchLeft = baseLeft - overlap;
      const patchTop = baseTop - overlap;
      const patchWidth = baseWidth + overlap * 2;
      const patchHeight = baseHeight + overlap * 2;
      const deviceCorners = [
        [patchLeft, patchTop], [patchLeft + patchWidth, patchTop],
        [patchLeft, patchTop + patchHeight], [patchLeft + patchWidth, patchTop + patchHeight],
      ];
      const userCorners = deviceCorners.map(([x, y]) => layerTransformPoint(inverse, x, y));
      const userLeft = Math.min(...userCorners.map(point => point.x));
      const userTop = Math.min(...userCorners.map(point => point.y));
      const userRight = Math.max(...userCorners.map(point => point.x));
      const userBottom = Math.max(...userCorners.map(point => point.y));
      const sourceLeft = Math.max(crop.left, Math.floor(mapping.sourceLeft +
        (userLeft - mapping.destinationLeft) / mapping.scaleX) - bleedX);
      const sourceTop = Math.max(crop.top, Math.floor(mapping.sourceTop +
        (userTop - mapping.destinationTop) / mapping.scaleY) - bleedY);
      const sourceRight = Math.min(crop.right, Math.ceil(mapping.sourceLeft +
        (userRight - mapping.destinationLeft) / mapping.scaleX) + bleedX);
      const sourceBottom = Math.min(crop.bottom, Math.ceil(mapping.sourceTop +
        (userBottom - mapping.destinationTop) / mapping.scaleY) + bleedY);
      if (sourceRight <= sourceLeft || sourceBottom <= sourceTop) continue;
      const source = createLayerSourceCanvas(surface, {
        left: sourceLeft, top: sourceTop, right: sourceRight, bottom: sourceBottom,
      });
      if (!source) continue;
      const patch = newTransientCanvas(patchWidth, patchHeight);
      const patchContext = patch.getContext('2d');
      if (!patchContext) {
        patch.width = 1;
        patch.height = 1;
        source.canvas.width = 1;
        source.canvas.height = 1;
        throw new Error('Не удалось создать буфер фрагмента слоя.');
      }
      try {
        patchContext.imageSmoothingEnabled = smoothing;
        if (smoothingQuality) patchContext.imageSmoothingQuality = smoothingQuality;
        patchContext.setTransform(matrix[0], matrix[1], matrix[2], matrix[3],
          matrix[4] - patchLeft, matrix[5] - patchTop);
        const drawLeft = Math.max(crop.left, source.left);
        const drawTop = Math.max(crop.top, source.top);
        const drawRight = Math.min(crop.right, source.left + source.width);
        const drawBottom = Math.min(crop.bottom, source.top + source.height);
        patchContext.drawImage(source.canvas,
          drawLeft - source.left, drawTop - source.top, drawRight - drawLeft, drawBottom - drawTop,
          mapping.mapX(drawLeft), mapping.mapY(drawTop),
          (drawRight - drawLeft) * mapping.scaleX, (drawBottom - drawTop) * mapping.scaleY);
        context.drawImage(patch, overlap, overlap, baseWidth, baseHeight,
          baseLeft, baseTop, baseWidth, baseHeight);
      } finally {
        patch.width = 1;
        patch.height = 1;
        source.canvas.width = 1;
        source.canvas.height = 1;
      }
    }
    return true;
  } finally {
    context.restore();
  }
}

function drawLayerSurfaceLargeCropToTarget(context, surface, crop) {
  const transform = context.getTransform();
  const matrix = [transform.a, transform.b, transform.c, transform.d, transform.e, transform.f];
  if (!matrix.every(Number.isFinite)) return false;
  if (context.shadowBlur > 0 || context.shadowOffsetX !== 0 || context.shadowOffsetY !== 0 ||
      context.filter && context.filter !== 'none') return false;
  return drawLayerSurfaceInOutputChunks(context, surface, crop, transform);
}

function drawLayerSurfaceCompositeToTarget(context, surface, crop) {
  const target = context.canvas;
  const width = target?.width || 0;
  const height = target?.height || 0;
  if (width < 1 || height < 1) return false;
  const transform = context.getTransform();
  if (Math.abs(transform.b) > 1e-10 || Math.abs(transform.c) > 1e-10) return false;
  const scratch = newTransientCanvas(width, height);
  const scratchContext = scratch.getContext('2d');
  if (!scratchContext) {
    scratch.width = 1;
    scratch.height = 1;
    throw new Error('Не удалось создать буфер композиции изображения.');
  }
  try {
    scratchContext.imageSmoothingEnabled = context.imageSmoothingEnabled;
    scratchContext.imageSmoothingQuality = context.imageSmoothingQuality;
    scratchContext.setTransform(transform.a, transform.b, transform.c, transform.d, transform.e, transform.f);
    const mapping = crop.mapping;
    const cropWidth = Math.ceil(crop.right) - Math.floor(crop.left);
    const cropHeight = Math.ceil(crop.bottom) - Math.floor(crop.top);
    const cropArea = cropWidth * cropHeight;
    const mergeSourceLimit = Math.min(
      Math.max(LAYER_TILE_SIZE * LAYER_TILE_SIZE * 16, width * height * 2),
      LAYER_DRAW_SOURCE_BUFFER_MAX_PIXELS,
    );
    if (cropArea <= mergeSourceLimit) {
      const source = createLayerSourceCanvas(surface, crop);
      if (source) {
        try {
          scratchContext.drawImage(source.canvas, crop.left - source.left, crop.top - source.top,
            crop.right - crop.left, crop.bottom - crop.top,
            mapping.mapX(crop.left), mapping.mapY(crop.top),
            (crop.right - crop.left) * mapping.scaleX, (crop.bottom - crop.top) * mapping.scaleY);
        } finally {
          source.canvas.width = 1;
          source.canvas.height = 1;
        }
      }
    } else {
      drawLayerSurfaceInOutputChunks(scratchContext, surface, crop, transform);
    }
    context.save();
    try {
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.drawImage(scratch, 0, 0);
    } finally {
      context.restore();
    }
    return true;
  } finally {
    scratch.width = 1;
    scratch.height = 1;
  }
}

function drawLayerSurfaceMinifiedToTarget(context, surface, crop, coverTarget = false) {
  const target = context.canvas;
  const targetWidth = target?.width || 0;
  const targetHeight = target?.height || 0;
  if (targetWidth < 1 || targetHeight < 1) return false;
  const transform = context.getTransform();
  if (![transform.a, transform.d, transform.e, transform.f].every(Number.isFinite) ||
      Math.abs(transform.a) < 1e-15 || Math.abs(transform.d) < 1e-15 ||
      Math.abs(transform.b) > 1e-10 || Math.abs(transform.c) > 1e-10) return false;
  const destination = crop.destination;
  const deviceX0 = destination.x * transform.a + transform.e;
  const deviceX1 = destination.right * transform.a + transform.e;
  const deviceY0 = destination.y * transform.d + transform.f;
  const deviceY1 = destination.bottom * transform.d + transform.f;
  const left = coverTarget ? 0 : Math.max(0, Math.floor(Math.min(deviceX0, deviceX1)));
  const top = coverTarget ? 0 : Math.max(0, Math.floor(Math.min(deviceY0, deviceY1)));
  const right = coverTarget ? targetWidth : Math.min(targetWidth, Math.ceil(Math.max(deviceX0, deviceX1)));
  const bottom = coverTarget ? targetHeight : Math.min(targetHeight, Math.ceil(Math.max(deviceY0, deviceY1)));
  const width = right - left;
  const height = bottom - top;
  if (width < 1 || height < 1) return true;
  const scratch = newTransientCanvas(width, height);
  const scratchContext = scratch.getContext('2d', { willReadFrequently: true });
  if (!scratchContext) {
    scratch.width = 1;
    scratch.height = 1;
    throw new Error('Не удалось создать буфер уменьшенного изображения слоя.');
  }
  try {
    const chunkRows = Math.min(32, height);
    const image = scratchContext.createImageData(width, chunkRows);
    const pixels = image.data;
    const mapping = crop.mapping;
    const minPixelX = Math.max(0, Math.floor(crop.left));
    const maxPixelX = Math.min(surface.width - 1, Math.ceil(crop.right) - 1);
    const minPixelY = Math.max(0, Math.floor(crop.top));
    const maxPixelY = Math.min(surface.height - 1, Math.ceil(crop.bottom) - 1);
    const smoothing = context.imageSmoothingEnabled !== false;
    const rowCache = new Map();
    const readRow = (pixelX, pixelY) => {
      const tx = Math.floor(pixelX / LAYER_TILE_SIZE);
      const ty = Math.floor(pixelY / LAYER_TILE_SIZE);
      const key = `${tx}:${ty}:${pixelY}`;
      if (rowCache.has(key)) return rowCache.get(key);
      const tile = surface.getTile(tx, ty, false);
      let source;
      if (!tile) {
        source = surface.baseColor ? { color: surface.baseColor, x: tx * LAYER_TILE_SIZE } : null;
      } else if (tile.solidColor) {
        source = tile.solidColor[3] > 0 ? { color: tile.solidColor, x: tile.x } : null;
      } else if (!tile._canvas) {
        source = null;
      } else {
        const tileContext = tile._canvas.getContext('2d', { willReadFrequently: true });
        source = { data: tileContext.getImageData(0, pixelY - tile.y, tile.width, 1).data, x: tile.x };
      }
      rowCache.set(key, source);
      return source;
    };
    const readPixelInto = (pixelX, pixelY, output, offset) => {
      pixelX = Math.max(minPixelX, Math.min(maxPixelX, pixelX));
      pixelY = Math.max(minPixelY, Math.min(maxPixelY, pixelY));
      const source = readRow(pixelX, pixelY);
      if (!source) {
        output[offset] = 0;
        output[offset + 1] = 0;
        output[offset + 2] = 0;
        output[offset + 3] = 0;
        return;
      }
      if (source.color) {
        output[offset] = source.color[0];
        output[offset + 1] = source.color[1];
        output[offset + 2] = source.color[2];
        output[offset + 3] = source.color[3];
        return;
      }
      const sourceOffset = (pixelX - source.x) * 4;
      output[offset] = source.data[sourceOffset];
      output[offset + 1] = source.data[sourceOffset + 1];
      output[offset + 2] = source.data[sourceOffset + 2];
      output[offset + 3] = source.data[sourceOffset + 3];
    };
    const sampleColors = smoothing ? new Float64Array(16) : null;
    for (let chunkTop = 0; chunkTop < height; chunkTop += chunkRows) {
      const rows = Math.min(chunkRows, height - chunkTop);
      pixels.fill(0);
      for (let row = 0; row < rows; row++) {
        const py = chunkTop + row;
        rowCache.clear();
        const userY = (top + py + 0.5 - transform.f) / transform.d;
        const sourceY = mapping.sourceTop + (userY - mapping.destinationTop) / mapping.scaleY;
        if (sourceY < crop.top || sourceY >= crop.bottom) continue;
        const outputRow = row * width * 4;
        for (let px = 0; px < width; px++) {
          const userX = (left + px + 0.5 - transform.e) / transform.a;
          const sourceX = mapping.sourceLeft + (userX - mapping.destinationLeft) / mapping.scaleX;
          if (sourceX < crop.left || sourceX >= crop.right) continue;
          const outputOffset = outputRow + px * 4;
          if (!smoothing) {
            readPixelInto(Math.floor(sourceX), Math.floor(sourceY), pixels, outputOffset);
            continue;
          }
          const sampleX = sourceX - 0.5;
          const sampleY = sourceY - 0.5;
          const x0 = Math.floor(sampleX);
          const y0 = Math.floor(sampleY);
          const fx = sampleX - x0;
          const fy = sampleY - y0;
          readPixelInto(x0, y0, sampleColors, 0);
          readPixelInto(x0 + 1, y0, sampleColors, 4);
          readPixelInto(x0, y0 + 1, sampleColors, 8);
          readPixelInto(x0 + 1, y0 + 1, sampleColors, 12);
          const weight00 = (1 - fx) * (1 - fy);
          const weight10 = fx * (1 - fy);
          const weight01 = (1 - fx) * fy;
          const weight11 = fx * fy;
          const alpha00 = sampleColors[3] * weight00;
          const alpha10 = sampleColors[7] * weight10;
          const alpha01 = sampleColors[11] * weight01;
          const alpha11 = sampleColors[15] * weight11;
          const alpha = alpha00 + alpha10 + alpha01 + alpha11;
          const red = sampleColors[0] * alpha00 + sampleColors[4] * alpha10 + sampleColors[8] * alpha01 + sampleColors[12] * alpha11;
          const green = sampleColors[1] * alpha00 + sampleColors[5] * alpha10 + sampleColors[9] * alpha01 + sampleColors[13] * alpha11;
          const blue = sampleColors[2] * alpha00 + sampleColors[6] * alpha10 + sampleColors[10] * alpha01 + sampleColors[14] * alpha11;
          if (alpha > 0) {
            pixels[outputOffset] = red / alpha;
            pixels[outputOffset + 1] = green / alpha;
            pixels[outputOffset + 2] = blue / alpha;
            pixels[outputOffset + 3] = alpha;
          }
        }
      }
      scratchContext.putImageData(image, 0, chunkTop, 0, 0, width, rows);
    }
    context.save();
    try {
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.drawImage(scratch, left, top);
    } finally {
      context.restore();
    }
    return true;
  } finally {
    scratch.width = 1;
    scratch.height = 1;
  }
}

function drawLayerSurfaceTiles(context, surface, parsed) {
  if (!surface?.[LAYER_SURFACE_BRAND]) return context.drawImage(surface, ...Object.values(parsed));
  if (![parsed.sx, parsed.sy, parsed.sw, parsed.sh, parsed.dx, parsed.dy, parsed.dw, parsed.dh].every(Number.isFinite) ||
      parsed.sw === 0 || parsed.sh === 0 || parsed.dw === 0 || parsed.dh === 0) return;
  const crop = layerSourceCrop(surface, parsed);
  if (!crop) return;
  if (!(context instanceof LayerSurfaceContext)) {
    const transform = context.getTransform();
    if (Math.abs(transform.b) <= 1e-10 && Math.abs(transform.c) <= 1e-10) {
      const tileDeviceWidth = LAYER_TILE_SIZE * Math.abs(crop.mapping.scaleX * transform.a);
      const tileDeviceHeight = LAYER_TILE_SIZE * Math.abs(crop.mapping.scaleY * transform.d);
      if ((tileDeviceWidth < 1 || tileDeviceHeight < 1) &&
          drawLayerSurfaceMinifiedToTarget(context, surface, crop,
            LAYER_COMPOSITES_REQUIRING_SOURCE_COVERAGE.has(context.globalCompositeOperation))) return;
    }
  }
  if (surface.baseColor) {
    if (!(context instanceof LayerSurfaceContext) && drawLayerSurfaceCompositeToTarget(context, surface, crop)) return;
    const source = createLayerSourceCanvas(surface, crop);
    if (!source) return;
    try {
      const mapping = layerDrawImageMapping(parsed);
      context.drawImage(source.canvas, crop.left - source.left, crop.top - source.top,
        crop.right - crop.left, crop.bottom - crop.top,
        mapping.mapX(crop.left), mapping.mapY(crop.top),
        (crop.right - crop.left) * mapping.scaleX, (crop.bottom - crop.top) * mapping.scaleY);
    } finally {
      source.canvas.width = 1;
      source.canvas.height = 1;
    }
    return;
  }
  if (LAYER_COMPOSITES_REQUIRING_SOURCE_COVERAGE.has(context.globalCompositeOperation)) {
    const cropWidth = Math.ceil(crop.right) - Math.floor(crop.left);
    const cropHeight = Math.ceil(crop.bottom) - Math.floor(crop.top);
    const targetArea = Math.max(1, (context.canvas?.width || 1) * (context.canvas?.height || 1));
    if ((cropWidth * cropHeight > targetArea || cropWidth * cropHeight > LAYER_DRAW_SOURCE_BUFFER_MAX_PIXELS) &&
        drawLayerSurfaceCompositeToTarget(context, surface, crop)) return;
    const source = createLayerSourceCanvas(surface, crop);
    if (!source) return;
    try {
      const mapping = layerDrawImageMapping(parsed);
      const sourceX = crop.left - source.left;
      const sourceY = crop.top - source.top;
      const destinationX = mapping.mapX(crop.left);
      const destinationY = mapping.mapY(crop.top);
      const destinationWidth = (crop.right - crop.left) * mapping.scaleX;
      const destinationHeight = (crop.bottom - crop.top) * mapping.scaleY;
      context.drawImage(source.canvas, sourceX, sourceY, crop.right - crop.left, crop.bottom - crop.top,
        destinationX, destinationY, destinationWidth, destinationHeight);
    } finally {
      source.canvas.width = 1;
      source.canvas.height = 1;
    }
    return;
  }
  const mapping = layerDrawImageMapping(parsed);
  const cropWidth = Math.ceil(crop.right) - Math.floor(crop.left);
  const cropHeight = Math.ceil(crop.bottom) - Math.floor(crop.top);
  const cropArea = cropWidth * cropHeight;
  const targetArea = Math.max(1, (context.canvas?.width || 1) * (context.canvas?.height || 1));
  if (cropArea <= Math.max(LAYER_TILE_SIZE * LAYER_TILE_SIZE * 4, targetArea * 2)) {
    const source = createLayerSourceCanvas(surface, crop);
    if (!source) return;
    try {
      context.drawImage(source.canvas, crop.left - source.left, crop.top - source.top,
        crop.right - crop.left, crop.bottom - crop.top,
        mapping.mapX(crop.left), mapping.mapY(crop.top),
        (crop.right - crop.left) * mapping.scaleX, (crop.bottom - crop.top) * mapping.scaleY);
    } finally {
      source.canvas.width = 1;
      source.canvas.height = 1;
    }
    return;
  }
  if (drawLayerSurfaceLargeCropToTarget(context, surface, crop)) return;
  surface.forEachTileInRange(crop.left, crop.top, crop.right, crop.bottom, tile => {
    const ix = Math.max(crop.left, tile.x);
    const iy = Math.max(crop.top, tile.y);
    const ir = Math.min(crop.right, tile.x + tile.width);
    const ib = Math.min(crop.bottom, tile.y + tile.height);
    if (ir <= ix || ib <= iy) return;
    drawLayerTileWithBleed(context, surface,
      { left: ix, top: iy, right: ir, bottom: ib }, mapping, crop);
  });
}

function layerMatrixInverse(matrix) {
  const [a, b, c, d, e, f] = matrix;
  const determinant = a * d - b * c;
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-15) return null;
  const inverseA = d / determinant;
  const inverseB = -b / determinant;
  const inverseC = -c / determinant;
  const inverseD = a / determinant;
  return [
    inverseA,
    inverseB,
    inverseC,
    inverseD,
    -(inverseA * e + inverseC * f),
    -(inverseB * e + inverseD * f),
  ];
}

function layerTransformPoint(matrix, x, y) {
  return {
    x: matrix[0] * x + matrix[2] * y + matrix[4],
    y: matrix[1] * x + matrix[3] * y + matrix[5],
  };
}

function layerBoundsFromPoints(points) {
  return {
    x: Math.min(...points.map(point => point.x)),
    y: Math.min(...points.map(point => point.y)),
    right: Math.max(...points.map(point => point.x)),
    bottom: Math.max(...points.map(point => point.y)),
  };
}

function layerSourceCrop(source, parsed) {
  const mapping = layerDrawImageMapping(parsed);
  const left = Math.max(0, mapping.sourceLeft);
  const top = Math.max(0, mapping.sourceTop);
  const right = Math.min(source.width, mapping.sourceRight);
  const bottom = Math.min(source.height, mapping.sourceBottom);
  if (right <= left || bottom <= top) return null;
  return {
    left,
    top,
    right,
    bottom,
    mapping,
    destination: {
      x: mapping.mapX(left),
      y: mapping.mapY(top),
      right: mapping.mapX(right),
      bottom: mapping.mapY(bottom),
    },
  };
}

function cloneLayerSurfaceForDraw(source) {
  const copy = createLayerSurface(source.width, source.height);
  if (source.baseColor) copy.setBaseColor(source.baseColor, false);
  for (const tile of source.tileEntries()) {
    if (tile.solidColor) {
      copy.setSolidTile(tile.tx, tile.ty, tile.solidColor, false);
    } else if (tile._canvas) {
      const canvas = newPixelCanvas(tile.width, tile.height);
      canvas.getContext('2d').drawImage(tile.canvas, 0, 0);
      copy.setTileCanvas(tile.tx, tile.ty, canvas);
    }
  }
  return copy;
}

function addLayerTargetCandidates(target, source, matrix, crop, candidateKeys, compositeOperation) {
  for (const tile of target.tileEntries()) candidateKeys.add(tile.key);
  const addRange = range => {
    if (!range) return;
    for (let ty = range.ty0; ty <= range.ty1; ty++) {
      for (let tx = range.tx0; tx <= range.tx1; tx++) candidateKeys.add(layerTileKey(tx, ty));
    }
  };
  if (target.baseColor) {
    const bounds = transformedRectBounds(matrix, crop.destination.x, crop.destination.y,
      crop.destination.right - crop.destination.x, crop.destination.bottom - crop.destination.y);
    addRange(target.tileRange(bounds.x, bounds.y, bounds.right, bounds.bottom));
  }
  if (compositeOperation === 'source-in' || compositeOperation === 'destination-in') return;
  source.forEachEffectiveTileInRange(crop.left, crop.top, crop.right, crop.bottom, tile => {
    const left = Math.max(crop.left, tile.x);
    const top = Math.max(crop.top, tile.y);
    const right = Math.min(crop.right, tile.x + tile.width);
    const bottom = Math.min(crop.bottom, tile.y + tile.height);
    const x0 = crop.mapping.mapX(left);
    const y0 = crop.mapping.mapY(top);
    const x1 = crop.mapping.mapX(right);
    const y1 = crop.mapping.mapY(bottom);
    const bounds = transformedRectBounds(matrix, x0, y0, x1 - x0, y1 - y0);
    addRange(target.tileRange(bounds.x, bounds.y, bounds.right, bounds.bottom));
  });
}

function layerSourceBoundsForTargetTile(tile, inverse, crop) {
  const points = [
    layerTransformPoint(inverse, tile.x, tile.y),
    layerTransformPoint(inverse, tile.x + tile.width, tile.y),
    layerTransformPoint(inverse, tile.x, tile.y + tile.height),
    layerTransformPoint(inverse, tile.x + tile.width, tile.y + tile.height),
  ];
  const bounds = layerBoundsFromPoints(points);
  const dx0 = Math.max(bounds.x, crop.destination.x);
  const dy0 = Math.max(bounds.y, crop.destination.y);
  const dx1 = Math.min(bounds.right, crop.destination.right);
  const dy1 = Math.min(bounds.bottom, crop.destination.bottom);
  if (dx1 <= dx0 || dy1 <= dy0) return null;
  return {
    left: Math.max(crop.left, crop.mapping.sourceLeft + (dx0 - crop.mapping.destinationLeft) / crop.mapping.scaleX),
    top: Math.max(crop.top, crop.mapping.sourceTop + (dy0 - crop.mapping.destinationTop) / crop.mapping.scaleY),
    right: Math.min(crop.right, crop.mapping.sourceLeft + (dx1 - crop.mapping.destinationLeft) / crop.mapping.scaleX),
    bottom: Math.min(crop.bottom, crop.mapping.sourceTop + (dy1 - crop.mapping.destinationTop) / crop.mapping.scaleY),
  };
}

function drawLayerSourceRegion(context, source, sourceBounds, crop, mergeTiles = false) {
  if (!sourceBounds || sourceBounds.right <= sourceBounds.left || sourceBounds.bottom <= sourceBounds.top) return;
  if (!mergeTiles) {
    source.forEachEffectiveTileInRange(sourceBounds.left, sourceBounds.top, sourceBounds.right, sourceBounds.bottom, sourceTile => {
      const left = Math.max(sourceBounds.left, sourceTile.x);
      const top = Math.max(sourceBounds.top, sourceTile.y);
      const right = Math.min(sourceBounds.right, sourceTile.x + sourceTile.width);
      const bottom = Math.min(sourceBounds.bottom, sourceTile.y + sourceTile.height);
      if (right <= left || bottom <= top) return;
      const dx = crop.mapping.mapX(left);
      const dy = crop.mapping.mapY(top);
      const dw = (right - left) * crop.mapping.scaleX;
      const dh = (bottom - top) * crop.mapping.scaleY;
      if (sourceTile.solidColor) {
        context.fillStyle = layerColorCss(sourceTile.solidColor);
        context.fillRect(dx, dy, dw, dh);
      } else {
        context.drawImage(sourceTile.canvas, left - sourceTile.x, top - sourceTile.y, right - left, bottom - top, dx, dy, dw, dh);
      }
    });
    return;
  }
  const transform = context.getTransform();
  const sourceScaleX = Math.hypot(transform.a, transform.b) * Math.abs(crop.mapping.scaleX);
  const sourceScaleY = Math.hypot(transform.c, transform.d) * Math.abs(crop.mapping.scaleY);
  const bleedX = Number.isFinite(sourceScaleX) && sourceScaleX > 0 ? Math.max(1, Math.ceil(16 / sourceScaleX)) : 1;
  const bleedY = Number.isFinite(sourceScaleY) && sourceScaleY > 0 ? Math.max(1, Math.ceil(16 / sourceScaleY)) : 1;
  const left = Math.max(0, Math.floor(sourceBounds.left) - bleedX);
  const top = Math.max(0, Math.floor(sourceBounds.top) - bleedY);
  const right = Math.min(source.width, Math.ceil(sourceBounds.right) + bleedX);
  const bottom = Math.min(source.height, Math.ceil(sourceBounds.bottom) + bleedY);
  const width = right - left;
  const height = bottom - top;
  if (width < 1 || height < 1) return;
  const sourceCanvas = newTransientCanvas(width, height);
  const sourceContext = sourceCanvas.getContext('2d');
  if (!sourceContext) throw new Error('Не удалось создать объединённый буфер исходных тайлов.');
  sourceContext.imageSmoothingEnabled = false;
  try {
    if (source.baseColor) {
      sourceContext.fillStyle = layerColorCss(source.baseColor);
      sourceContext.fillRect(0, 0, width, height);
    }
    source.forEachEffectiveTileInRange(left, top, right, bottom, sourceTile => {
      const sourceLeft = Math.max(left, sourceTile.x);
      const sourceTop = Math.max(top, sourceTile.y);
      const sourceRight = Math.min(right, sourceTile.x + sourceTile.width);
      const sourceBottom = Math.min(bottom, sourceTile.y + sourceTile.height);
      if (sourceRight <= sourceLeft || sourceBottom <= sourceTop) return;
      const destinationX = sourceLeft - left;
      const destinationY = sourceTop - top;
      const tileWidth = sourceRight - sourceLeft;
      const tileHeight = sourceBottom - sourceTop;
      if (source.baseColor) sourceContext.clearRect(destinationX, destinationY, tileWidth, tileHeight);
      if (sourceTile.solidColor) {
        if (sourceTile.solidColor[3] > 0) {
          sourceContext.fillStyle = layerColorCss(sourceTile.solidColor);
          sourceContext.fillRect(destinationX, destinationY, tileWidth, tileHeight);
        }
      } else {
        sourceContext.drawImage(sourceTile.canvas,
          sourceLeft - sourceTile.x, sourceTop - sourceTile.y, tileWidth, tileHeight,
          destinationX, destinationY, tileWidth, tileHeight);
      }
    });
    const destinationX = crop.mapping.mapX(left);
    const destinationY = crop.mapping.mapY(top);
    context.drawImage(sourceCanvas, 0, 0, width, height,
      destinationX, destinationY, width * crop.mapping.scaleX, height * crop.mapping.scaleY);
  } finally {
    sourceCanvas.width = 1;
    sourceCanvas.height = 1;
  }
}

function drawLayerSurfaceWithTransparentSource(target, source, matrix, state, crop, mergeSourceTiles = false) {
  const inverse = layerMatrixInverse(matrix);
  if (!inverse) return;
  const candidateKeys = new Set();
  addLayerTargetCandidates(target, source, matrix, crop, candidateKeys, state.globalCompositeOperation);
  for (const key of candidateKeys) {
    const [tx, ty] = key.split(':').map(Number);
    const existing = target.getTile(tx, ty, false);
    const tile = existing || createLayerTile(
      tx,
      ty,
      tx * LAYER_TILE_SIZE,
      ty * LAYER_TILE_SIZE,
      Math.min(LAYER_TILE_SIZE, target.width - tx * LAYER_TILE_SIZE),
      Math.min(LAYER_TILE_SIZE, target.height - ty * LAYER_TILE_SIZE),
      target.baseColor,
    );
    const outputBleed = LAYER_TILE_FILTER_BLEED;
    const expandedTile = {
      x: tile.x - outputBleed,
      y: tile.y - outputBleed,
      width: tile.width + outputBleed * 2,
      height: tile.height + outputBleed * 2,
    };
    const sourceBounds = layerSourceBoundsForTargetTile(expandedTile, inverse, crop);
    const scratch = newTransientCanvas(expandedTile.width, expandedTile.height);
    const scratchContext = scratch.getContext('2d');
    if (!scratchContext) {
      scratch.width = 1;
      scratch.height = 1;
      throw new Error('Не удалось создать временный буфер композиции слоя.');
    }
    try {
      scratchContext.imageSmoothingEnabled = state.imageSmoothingEnabled;
      scratchContext.imageSmoothingQuality = state.imageSmoothingQuality;
      scratchContext.globalAlpha = state.globalAlpha;
      scratchContext.setTransform(matrix[0], matrix[1], matrix[2], matrix[3],
        matrix[4] - expandedTile.x, matrix[5] - expandedTile.y);
      scratchContext.beginPath();
      scratchContext.rect(crop.destination.x, crop.destination.y,
        crop.destination.right - crop.destination.x, crop.destination.bottom - crop.destination.y);
      scratchContext.clip();
      drawLayerSourceRegion(scratchContext, source, sourceBounds, crop, mergeSourceTiles);
      if (!existing || !target.tiles.has(tile.key)) {
        const alpha = scratchContext.getImageData(0, 0, tile.width, tile.height).data;
        let hasVisiblePixel = false;
        for (let offset = 3; offset < alpha.length; offset += 4) {
          if (alpha[offset] > 0) { hasVisiblePixel = true; break; }
        }
        if (!hasVisiblePixel && !target.baseColor) continue;
        target.tiles.set(tile.key, tile);
        target._tileEntriesCache = null;
        let row = target.tilesByRow.get(ty);
        if (!row) target.tilesByRow.set(ty, row = new Map());
        row.set(tx, tile);
        row._orderedTiles = null;
      }
      const destinationTile = target.getTile(tx, ty, false);
      const destinationContext = destinationTile.canvas.getContext('2d');
      destinationContext.save();
      try {
        destinationContext.setTransform(1, 0, 0, 1, 0, 0);
        destinationContext.globalAlpha = 1;
        destinationContext.globalCompositeOperation = state.globalCompositeOperation;
        destinationContext.imageSmoothingEnabled = false;
        destinationContext.drawImage(scratch, outputBleed, outputBleed, tile.width, tile.height,
          0, 0, tile.width, tile.height);
      } finally {
        destinationContext.restore();
      }
      destinationTile.solidColor = null;
      target.removeTileIfEmpty(tx, ty);
    } finally {
      scratch.width = 1;
      scratch.height = 1;
    }
  }
  target.touch();
}

function layerColorsMatch(a, b) {
  return a === null && b === null || !!a && !!b && a.every((value, index) => value === b[index]);
}

function compositeUniformLayerIntoTarget(target, source, matrix, state, parsed) {
  if (!source.baseColor || target.width !== source.width || target.height !== source.height ||
      state.globalAlpha !== 1 || state.globalCompositeOperation !== 'source-over' ||
      matrix[0] !== 1 || matrix[1] !== 0 || matrix[2] !== 0 || matrix[3] !== 1 || matrix[4] !== 0 || matrix[5] !== 0 ||
      parsed.sx !== 0 || parsed.sy !== 0 || parsed.sw !== source.width || parsed.sh !== source.height ||
      parsed.dx !== 0 || parsed.dy !== 0 || parsed.dw !== source.width || parsed.dh !== source.height) return false;

  const previousBaseColor = target.baseColor ? target.baseColor.slice() : null;
  const nextBaseColor = compositeSolidColors(source.baseColor, previousBaseColor);
  const keys = new Set(target.tiles.keys());
  for (const key of source.tiles.keys()) keys.add(key);
  const uniformUpdates = [];

  for (const key of keys) {
    const [tx, ty] = key.split(':').map(Number);
    const sourceTile = source.getTile(tx, ty, false);
    const destinationTile = target.getTile(tx, ty, false);
    const sourceKnown = !sourceTile || sourceTile.solidColor !== null;
    const destinationKnown = !destinationTile || destinationTile.solidColor !== null;

    if (sourceKnown && destinationKnown) {
      const sourceColor = sourceTile ? sourceTile.solidColor : source.baseColor;
      const destinationColor = destinationTile ? destinationTile.solidColor : previousBaseColor;
      const resultColor = compositeSolidColors(sourceColor, destinationColor);
      if (layerColorsMatch(resultColor, nextBaseColor)) {
        if (destinationTile) target.removeTile(tx, ty);
      } else {
        uniformUpdates.push({ tx, ty, color: resultColor || [0, 0, 0, 0] });
      }
      continue;
    }

    if (sourceTile?.solidColor?.[3] === 0) continue;
    const tile = destinationTile || target.getTile(tx, ty, true);
    const context = tile.canvas.getContext('2d');
    context.save();
    try {
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.globalAlpha = 1;
      context.globalCompositeOperation = 'source-over';
      if (!sourceTile) {
        context.fillStyle = layerColorCss(source.baseColor);
        context.fillRect(0, 0, tile.width, tile.height);
      } else if (sourceTile.solidColor) {
        if (sourceTile.solidColor[3] > 0) {
          context.fillStyle = layerColorCss(sourceTile.solidColor);
          context.fillRect(0, 0, tile.width, tile.height);
        }
      } else {
        context.drawImage(sourceTile.canvas, 0, 0);
      }
    } finally {
      context.restore();
    }
    tile.solidColor = null;
  }

  target.setBaseColor(nextBaseColor, false, true);
  for (const update of uniformUpdates) target.setSolidTile(update.tx, update.ty, update.color, false);
  target.touch();
  return true;
}

function drawLayerSurfaceToLayer(target, source, args, matrix, state) {
  if (![...matrix].every(Number.isFinite)) return;
  const parsed = parseLayerDrawImageArgs(source, args);
  if (![parsed.sx, parsed.sy, parsed.sw, parsed.sh, parsed.dx, parsed.dy, parsed.dw, parsed.dh].every(Number.isFinite) ||
      parsed.sw === 0 || parsed.sh === 0 || parsed.dw === 0 || parsed.dh === 0) return;
  const crop = layerSourceCrop(source, parsed);
  if (!crop) return;
  const drawSource = source === target ? cloneLayerSurfaceForDraw(source) : source;
  const hasRotationOrShear = Math.abs(matrix[1]) > 1e-12 || Math.abs(matrix[2]) > 1e-12;
  if (!hasRotationOrShear) {
    const tileDeviceWidth = LAYER_TILE_SIZE * Math.abs(crop.mapping.scaleX * matrix[0]);
    const tileDeviceHeight = LAYER_TILE_SIZE * Math.abs(crop.mapping.scaleY * matrix[3]);
    const needsSourceCoverage = LAYER_COMPOSITES_REQUIRING_SOURCE_COVERAGE.has(state.globalCompositeOperation);
    const targetArea = target.width * target.height;
    if ((tileDeviceWidth < 1 || tileDeviceHeight < 1) &&
        (!needsSourceCoverage || targetArea <= LAYER_DRAW_SOURCE_BUFFER_MAX_PIXELS) &&
        drawLayerSurfaceMinifiedToTarget(state, drawSource, crop, needsSourceCoverage)) return;
  }
  if (compositeUniformLayerIntoTarget(target, drawSource, matrix, state, parsed)) return;
  const sourceCropWidth = Math.ceil(crop.right) - Math.floor(crop.left);
  const sourceCropHeight = Math.ceil(crop.bottom) - Math.floor(crop.top);
  const sourceCropArea = sourceCropWidth * sourceCropHeight;
  const mergedSourceLimit = LAYER_DRAW_SOURCE_BUFFER_MAX_PIXELS;
  if (sourceCropArea <= mergedSourceLimit) {
    const mergedSource = createLayerSourceCanvas(drawSource, crop);
    if (mergedSource) {
      try {
        state.drawImage(mergedSource.canvas,
          crop.left - mergedSource.left, crop.top - mergedSource.top,
          crop.right - crop.left, crop.bottom - crop.top,
          crop.mapping.mapX(crop.left), crop.mapping.mapY(crop.top),
          (crop.right - crop.left) * crop.mapping.scaleX,
          (crop.bottom - crop.top) * crop.mapping.scaleY);
      } finally {
        mergedSource.canvas.width = 1;
        mergedSource.canvas.height = 1;
      }
      return;
    }
  }
  const unitSourceMapping = Math.abs(parsed.dw) === Math.abs(parsed.sw) && Math.abs(parsed.dh) === Math.abs(parsed.sh);
  const fractionalTranslation = !Number.isSafeInteger(matrix[0] * (parsed.dx - parsed.sx) + matrix[2] * (parsed.dy - parsed.sy) + matrix[4]) ||
    !Number.isSafeInteger(matrix[1] * (parsed.dx - parsed.sx) + matrix[3] * (parsed.dy - parsed.sy) + matrix[5]);
  const mergeSourceTiles = !unitSourceMapping || hasRotationOrShear || fractionalTranslation || matrix[0] !== 1 || matrix[3] !== 1;
  if (LAYER_COMPOSITES_REQUIRING_SOURCE_COVERAGE.has(state.globalCompositeOperation) || mergeSourceTiles) {
    drawLayerSurfaceWithTransparentSource(target, drawSource, matrix, state, crop, mergeSourceTiles);
    return;
  }
  drawSource.forEachEffectiveTileInRange(crop.left, crop.top, crop.right, crop.bottom, sourceTile => {
    const ix = Math.max(crop.left, sourceTile.x), iy = Math.max(crop.top, sourceTile.y);
    const ir = Math.min(crop.right, sourceTile.x + sourceTile.width), ib = Math.min(crop.bottom, sourceTile.y + sourceTile.height);
    const dx = crop.mapping.mapX(ix);
    const dy = crop.mapping.mapY(iy);
    const dw = (ir - ix) * crop.mapping.scaleX;
    const dh = (ib - iy) * crop.mapping.scaleY;
    const bounds = transformedRectBounds(matrix, dx, dy, dw, dh);
    const range = target.tileRange(bounds.x, bounds.y, bounds.right, bounds.bottom);
    if (!range) return;
    for (let targetY = range.ty0; targetY <= range.ty1; targetY++) for (let targetX = range.tx0; targetX <= range.tx1; targetX++) {
      const existing = target.getTile(targetX, targetY, false);
      const targetTile = existing || target.getTile(targetX, targetY, true);
      const identity = matrix[0] === 1 && matrix[1] === 0 && matrix[2] === 0 && matrix[3] === 1 && matrix[4] === 0 && matrix[5] === 0;
      const coversWholeTarget = dx <= targetTile.x && dy <= targetTile.y &&
        dx + dw >= targetTile.x + targetTile.width && dy + dh >= targetTile.y + targetTile.height;
      if (sourceTile.solidColor && identity && state.globalAlpha === 1 &&
          state.globalCompositeOperation === 'source-over' && coversWholeTarget) {
        targetTile.setSolidColor(sourceTile.solidColor);
        continue;
      }
      const context = targetTile.canvas.getContext('2d');
      context.save();
      context.globalAlpha = state.globalAlpha;
      context.globalCompositeOperation = state.globalCompositeOperation;
      context.imageSmoothingEnabled = state.imageSmoothingEnabled;
      context.imageSmoothingQuality = state.imageSmoothingQuality;
      context.setTransform(matrix[0], matrix[1], matrix[2], matrix[3], matrix[4] - targetTile.x, matrix[5] - targetTile.y);
      if (sourceTile.solidColor) {
        context.fillStyle = layerColorCss(sourceTile.solidColor);
        context.fillRect(dx, dy, dw, dh);
      } else {
        context.drawImage(sourceTile.canvas, ix - sourceTile.x, iy - sourceTile.y, ir - ix, ib - iy, dx, dy, dw, dh);
      }
      context.restore();
      targetTile.solidColor = null;
      if (!existing || LAYER_COMPOSITES_REQUIRING_EMPTY_TILE_CLEANUP.has(state.globalCompositeOperation)) target.removeTileIfEmpty(targetX, targetY);
    }
  });
  target.touch();
}

function drawLayerSurface(context, surface, ...args) {
  if (!surface?.[LAYER_SURFACE_BRAND]) return context.drawImage(surface, ...args);
  if (!args.length) args = [0, 0];
  const parsed = parseLayerDrawImageArgs(surface, args);
  drawLayerSurfaceTiles(context, surface, parsed);
}

function createLayerSurface(width, height) {
  return new LayerSurface(width, height);
}

function layerSurfaceIs(value) {
  return !!value?.[LAYER_SURFACE_BRAND];
}

function layerSurfaceRegions(surface, rect) {
  const left = Math.max(0, Math.floor(rect.x));
  const top = Math.max(0, Math.floor(rect.y));
  const right = Math.min(surface.width, Math.ceil(rect.x + rect.w));
  const bottom = Math.min(surface.height, Math.ceil(rect.y + rect.h));
  if (right <= left || bottom <= top) return [];
  if (surface.baseColor) return [{ x: left, y: top, w: right - left, h: bottom - top }];
  const regions = [];
  surface.forEachTileInRange(left, top, right, bottom, tile => {
    const x = Math.max(left, tile.x);
    const y = Math.max(top, tile.y);
    const x2 = Math.min(right, tile.x + tile.width);
    const y2 = Math.min(bottom, tile.y + tile.height);
    if (x2 > x && y2 > y) regions.push({ x, y, w: x2 - x, h: y2 - y });
  });
  return regions;
}

function copyLayerSurfaceRegion(source, rect, mask = null) {
  if (!layerSurfaceIs(source)) throw new TypeError('Ожидалась разрежённая поверхность слоя.');
  const x = Math.max(0, Math.floor(rect.x));
  const y = Math.max(0, Math.floor(rect.y));
  const right = Math.min(source.width, Math.ceil(rect.x + rect.w));
  const bottom = Math.min(source.height, Math.ceil(rect.y + rect.h));
  const width = right - x;
  const height = bottom - y;
  if (width < 1 || height < 1) throw new RangeError('Область копирования пуста.');
  const target = createLayerSurface(width, height);
  const targetContext = target.getContext('2d');
  if (source.baseColor && !mask) target.setBaseColor(source.baseColor, false);
  if (mask) {
    forEachMaskRowSpan(mask, x, y, width, height, true, (row, start, end) => {
      const absoluteY = y + row;
      let absoluteX = x + start;
      const absoluteEnd = x + end;
      const ty = Math.floor(absoluteY / LAYER_TILE_SIZE);
      while (absoluteX < absoluteEnd) {
        const tx = Math.floor(absoluteX / LAYER_TILE_SIZE);
        const tileX = tx * LAYER_TILE_SIZE;
        const tileY = ty * LAYER_TILE_SIZE;
        const segmentEnd = Math.min(absoluteEnd, tileX + LAYER_TILE_SIZE);
        const segmentWidth = segmentEnd - absoluteX;
        const tile = source.getTile(tx, ty, false);
        const color = tile?.solidColor || (!tile ? source.baseColor : null);
        const destinationX = absoluteX - x;
        const destinationY = absoluteY - y;
        if (color && color[3] > 0) {
          targetContext.fillStyle = layerColorCss(color);
          targetContext.fillRect(destinationX, destinationY, segmentWidth, 1);
        } else if (tile?._canvas) {
          const image = tile._canvas.getContext('2d', { willReadFrequently: true })
            .getImageData(absoluteX - tileX, absoluteY - tileY, segmentWidth, 1);
          targetContext.putImageData(image, destinationX, destinationY);
        }
        absoluteX = segmentEnd;
      }
    });
    return target;
  }
  source.forEachTileInRange(x, y, right, bottom, tile => {
    const left = Math.max(x, tile.x);
    const top = Math.max(y, tile.y);
    const tileRight = Math.min(right, tile.x + tile.width);
    const tileBottom = Math.min(bottom, tile.y + tile.height);
    if (tileRight <= left || tileBottom <= top) return;
    const copyWidth = tileRight - left;
    const copyHeight = tileBottom - top;
    const targetX = left - x;
    const targetY = top - y;
    if (tile.solidColor) {
      if (tile.solidColor[3] === 0) return;
      const targetTx = Math.floor(targetX / LAYER_TILE_SIZE);
      const targetTy = Math.floor(targetY / LAYER_TILE_SIZE);
      const targetTileX = targetTx * LAYER_TILE_SIZE;
      const targetTileY = targetTy * LAYER_TILE_SIZE;
      const targetTileWidth = Math.min(LAYER_TILE_SIZE, target.width - targetTileX);
      const targetTileHeight = Math.min(LAYER_TILE_SIZE, target.height - targetTileY);
      if (targetX === targetTileX && targetY === targetTileY &&
          copyWidth === targetTileWidth && copyHeight === targetTileHeight) {
        target.setSolidTile(targetTx, targetTy, tile.solidColor);
        return;
      }
      targetContext.fillStyle = layerColorCss(tile.solidColor);
      targetContext.fillRect(targetX, targetY, copyWidth, copyHeight);
      return;
    }
    if (!tile._canvas) return;
    const image = tile._canvas.getContext('2d', { willReadFrequently: true }).getImageData(
      left - tile.x, top - tile.y, copyWidth, copyHeight
    );
    targetContext.putImageData(image, targetX, targetY);
  });
  return target;
}

function clearLayerSurfaceRegion(surface, rect, mask = null) {
  const context = surface.getContext('2d');
  if (!mask) {
    context.clearRect(rect.x, rect.y, rect.w, rect.h);
    return;
  }
  const left = Math.max(0, Math.floor(rect.x));
  const top = Math.max(0, Math.floor(rect.y));
  const right = Math.min(surface.width, Math.ceil(rect.x + rect.w));
  const bottom = Math.min(surface.height, Math.ceil(rect.y + rect.h));
  if (right <= left || bottom <= top) return;
  let changed = false;
  forEachMaskRowSpan(mask, left, top, right - left, bottom - top, true, (row, start, end) => {
    const absoluteY = top + row;
    let absoluteX = left + start;
    const absoluteEnd = left + end;
    const ty = Math.floor(absoluteY / LAYER_TILE_SIZE);
    while (absoluteX < absoluteEnd) {
      const tx = Math.floor(absoluteX / LAYER_TILE_SIZE);
      const tileX = tx * LAYER_TILE_SIZE;
      const tileY = ty * LAYER_TILE_SIZE;
      const segmentEnd = Math.min(absoluteEnd, tileX + LAYER_TILE_SIZE);
      const segmentWidth = segmentEnd - absoluteX;
      const tile = surface.getTile(tx, ty, false);
      if (tile || surface.baseColor) {
        if (!(tile?.solidColor && tile.solidColor[3] === 0)) {
          if (tile && !tile._canvas && tile.solidColor &&
              absoluteX === tile.x && segmentWidth === tile.width && tile.height === 1) {
            surface.setSolidTile(tx, ty, [0, 0, 0, 0], false);
          } else {
            const target = tile || surface.getTile(tx, ty, true);
            const tileContext = target.canvas.getContext('2d');
            tileContext.clearRect(absoluteX - tileX, absoluteY - tileY, segmentWidth, 1);
            target.solidColor = null;
            surface.removeTileIfEmpty(tx, ty);
          }
          changed = true;
        }
      }
      absoluteX = segmentEnd;
    }
  });
  if (changed) surface.touch();
}
