'use strict';

function rectanglePointFromEvent(event, clampToCanvas = false) {
  const rect = viewCanvas.getBoundingClientRect();
  const rawX = (event.clientX - rect.left - state.view.x) / state.view.scale;
  const rawY = (event.clientY - rect.top - state.view.y) / state.view.scale;
  if (![rawX, rawY].every(Number.isFinite)) return null;

  const maxX = Math.max(0, state.canvasW - 1);
  const maxY = Math.max(0, state.canvasH - 1);
  // A new gesture must begin on an actual document pixel. During an existing
  // drag, pointer capture may deliver samples outside the document; clamp
  // those samples so the shape terminates cleanly at the canvas edge.
  if (!clampToCanvas &&
      (rawX < 0 || rawY < 0 || rawX >= state.canvasW || rawY >= state.canvasH)) return null;

  const point = clampToCanvas
    ? { x: clamp(rawX, 0, maxX), y: clamp(rawY, 0, maxY) }
    : { x: rawX, y: rawY };
  const snapped = snapGridPointToCanvas(point);
  if (!snapped || ![snapped.x, snapped.y].every(Number.isFinite)) return null;
  return {
    x: clamp(Math.floor(snapped.x), 0, maxX),
    y: clamp(Math.floor(snapped.y), 0, maxY),
  };
}

function rectangleGeometry(start, end, degree, square = false) {
  let endX = end.x;
  let endY = end.y;
  if (square) {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    // Keep the drag quadrant while matching both sides to the longer delta.
    endX = start.x + (dx < 0 ? -side : side);
    endY = start.y + (dy < 0 ? -side : side);
  }
  const x = Math.min(start.x, endX);
  const y = Math.min(start.y, endY);
  // Preserve zero-width/zero-height geometry. Expanding these dimensions to
  // one pixel turns a horizontal/vertical drag into a two-row/two-column box.
  const w = Math.abs(endX - start.x);
  const h = Math.abs(endY - start.y);
  const normalizedDegree = w === 0 || h === 0
    ? 0
    : clamp(Math.round(Number(degree) || 0), 0, 360);
  return { x, y, w, h, degree: normalizedDegree };
}

function traceRectanglePath(ctx, shape) {
  const { x, y, w, h, degree } = shape;
  ctx.beginPath();
  if (w === 0 || h === 0) {
    // Degenerate rectangles are intentional line segments, not 1px boxes.
    ctx.moveTo(x, y);
    ctx.lineTo(x + w, y + h);
    return;
  }
  if (degree === 0) {
    ctx.rect(x, y, w, h);
    return;
  }

  const rx = w * degree / 720;
  const ry = h * degree / 720;
  ctx.moveTo(x + rx, y);
  ctx.lineTo(x + w - rx, y);
  ctx.ellipse(x + w - rx, y + ry, rx, ry, 0, -Math.PI / 2, 0);
  ctx.lineTo(x + w, y + h - ry);
  ctx.ellipse(x + w - rx, y + h - ry, rx, ry, 0, 0, Math.PI / 2);
  ctx.lineTo(x + rx, y + h);
  ctx.ellipse(x + rx, y + h - ry, rx, ry, 0, Math.PI / 2, Math.PI);
  ctx.lineTo(x, y + ry);
  ctx.ellipse(x + rx, y + ry, rx, ry, 0, Math.PI, Math.PI * 1.5);
  ctx.closePath();
}

function* rectangleShapeSamples(shape, spacing) {
  const { x, y, w, h, degree } = shape;
  const addLine = function* (x0, y0, x1, y1) {
    const distance = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(distance / spacing));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      yield { x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t };
    }
  };
  const addArc = function* (cx, cy, rx, ry, start, end) {
    const distance = Math.hypot(rx * (end - start), ry * (end - start));
    const steps = Math.max(1, Math.ceil(distance / spacing));
    for (let i = 0; i <= steps; i++) {
      const angle = start + (end - start) * i / steps;
      yield { x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry };
    }
  };

  if (w === 0 && h === 0) {
    yield { x, y };
    return;
  }
  if (w === 0) {
    yield* addLine(x, y, x, y + h);
    return;
  }
  if (h === 0) {
    yield* addLine(x, y, x + w, y);
    return;
  }
  if (degree === 0) {
    yield* addLine(x, y, x + w, y);
    yield* addLine(x + w, y, x + w, y + h);
    yield* addLine(x + w, y + h, x, y + h);
    yield* addLine(x, y + h, x, y);
    return;
  }

  const rx = w * degree / 720;
  const ry = h * degree / 720;
  yield* addLine(x + rx, y, x + w - rx, y);
  yield* addArc(x + w - rx, y + ry, rx, ry, -Math.PI / 2, 0);
  yield* addLine(x + w, y + ry, x + w, y + h - ry);
  yield* addArc(x + w - rx, y + h - ry, rx, ry, 0, Math.PI / 2);
  yield* addLine(x + w - rx, y + h, x + rx, y + h);
  yield* addArc(x + rx, y + h - ry, rx, ry, Math.PI / 2, Math.PI);
  yield* addLine(x, y + h - ry, x, y + ry);
  yield* addArc(x + rx, y + ry, rx, ry, Math.PI, Math.PI * 1.5);
}

function drawRectangleOnePixelContour(ctx, shape) {
  // A 1px Canvas stroke is coverage-antialiased. Thresholding that coverage
  // can discard isolated arc pixels, leaving visible breaks in circles.
  // Rasterize the sampled outline as a connected chain of whole pixels instead.
  ctx.fillStyle = '#FFFFFF';

  const drawPixelLine = (start, end) => {
    let x0 = Math.floor(start.x);
    let y0 = Math.floor(start.y);
    const x1 = Math.floor(end.x);
    const y1 = Math.floor(end.y);
    const dx = Math.abs(x1 - x0);
    const sx = x0 < x1 ? 1 : -1;
    const dy = -Math.abs(y1 - y0);
    const sy = y0 < y1 ? 1 : -1;
    let error = dx + dy;

    while (true) {
      ctx.fillRect(x0, y0, 1, 1);
      if (x0 === x1 && y0 === y1) break;
      const twiceError = error * 2;
      if (twiceError >= dy) {
        error += dy;
        x0 += sx;
      }
      if (twiceError <= dx) {
        error += dx;
        y0 += sy;
      }
    }
  };

  let first = null;
  let previous = null;
  let sampleCount = 0;
  for (const point of rectangleShapeSamples(shape, 0.5)) {
    if (!first) {
      first = point;
      previous = point;
      sampleCount++;
      continue;
    }
    drawPixelLine(previous, point);
    previous = point;
    sampleCount++;
  }
  if (sampleCount < 2) return;
  // Explicitly close the final raster segment without retaining a full
  // perimeter-sized array of samples in memory.
  drawPixelLine(previous, first);
}

function rectangleCandidateTiles(shape, thickness, visibleRect = null) {
  const tileSize = HISTORY_TILE_SIZE;
  // A 90° miter can extend to sqrt(2) * halfWidth from its vertex.
  // Include that reach and a small coverage margin. Thickness is never capped;
  // the clip below limits work to pixels that can actually belong to the result.
  const pad = Math.max(1, thickness * Math.SQRT1_2 + 2);
  const columns = Math.ceil(state.canvasW / tileSize);
  const rows = Math.ceil(state.canvasH / tileSize);
  const result = new Map();

  let clipLeft = 0, clipTop = 0, clipRight = state.canvasW, clipBottom = state.canvasH;
  const selection = state.selection;
  const selectionBounds = selection?.type === 'rect'
    ? selection
    : selection?.type === 'mask' ? selection.bounds : null;
  if (selectionBounds) {
    clipLeft = Math.max(clipLeft, Math.floor(selectionBounds.x));
    clipTop = Math.max(clipTop, Math.floor(selectionBounds.y));
    clipRight = Math.min(clipRight, Math.ceil(selectionBounds.x + selectionBounds.w));
    clipBottom = Math.min(clipBottom, Math.ceil(selectionBounds.y + selectionBounds.h));
  }
  if (visibleRect) {
    clipLeft = Math.max(clipLeft, Math.floor(visibleRect.x));
    clipTop = Math.max(clipTop, Math.floor(visibleRect.y));
    clipRight = Math.min(clipRight, Math.ceil(visibleRect.x + visibleRect.w));
    clipBottom = Math.min(clipBottom, Math.ceil(visibleRect.y + visibleRect.h));
  }
  if (clipRight <= clipLeft || clipBottom <= clipTop) return result;

  const arcSagitta = Math.max(0.25, Math.min(tileSize / 3, pad * 0.5));
  const candidateLeft = Math.max(Math.floor(shape.x - pad - arcSagitta), clipLeft);
  const candidateTop = Math.max(Math.floor(shape.y - pad - arcSagitta), clipTop);
  const candidateRight = Math.min(Math.ceil(shape.x + shape.w + pad + arcSagitta) + 1, clipRight);
  const candidateBottom = Math.min(Math.ceil(shape.y + shape.h + pad + arcSagitta) + 1, clipBottom);
  if (candidateRight <= candidateLeft || candidateBottom <= candidateTop) return result;
  const candidateTx0 = Math.max(0, Math.floor(candidateLeft / tileSize));
  const candidateTy0 = Math.max(0, Math.floor(candidateTop / tileSize));
  const candidateTx1 = Math.min(columns - 1, Math.floor((candidateRight - 1) / tileSize));
  const candidateTy1 = Math.min(rows - 1, Math.floor((candidateBottom - 1) / tileSize));
  const candidateTileCount = (candidateTx1 - candidateTx0 + 1) * (candidateTy1 - candidateTy0 + 1);

  const addRegion = (left, top, right, bottom) => {
    if (result.size >= candidateTileCount) return;
    left = Math.max(Math.floor(left), clipLeft);
    top = Math.max(Math.floor(top), clipTop);
    right = Math.min(Math.ceil(right) + 1, clipRight);
    bottom = Math.min(Math.ceil(bottom) + 1, clipBottom);
    if (right <= left || bottom <= top) return;

    const tx0 = Math.max(0, Math.floor(left / tileSize));
    const ty0 = Math.max(0, Math.floor(top / tileSize));
    const tx1 = Math.min(columns - 1, Math.floor((right - 1) / tileSize));
    const ty1 = Math.min(rows - 1, Math.floor((bottom - 1) / tileSize));
    for (let ty = ty0; ty <= ty1; ty++) {
      const tileY = ty * tileSize;
      for (let tx = tx0; tx <= tx1; tx++) {
        const tileX = tx * tileSize;
        const key = `${tx}:${ty}`;
        const region = {
          tx, ty,
          x: tileX, y: tileY,
          w: Math.min(tileSize, state.canvasW - tileX),
          h: Math.min(tileSize, state.canvasH - tileY),
          roiX: Math.max(left, tileX) - tileX,
          roiY: Math.max(top, tileY) - tileY,
          roiRight: Math.min(right, tileX + tileSize) - tileX,
          roiBottom: Math.min(bottom, tileY + tileSize) - tileY,
        };
        const previous = result.get(key);
        if (!previous) {
          result.set(key, region);
        } else {
          previous.roiX = Math.min(previous.roiX, region.roiX);
          previous.roiY = Math.min(previous.roiY, region.roiY);
          previous.roiRight = Math.max(previous.roiRight, region.roiRight);
          previous.roiBottom = Math.max(previous.roiBottom, region.roiBottom);
        }
      }
    }
  };

  const finishRegions = () => {
    for (const region of result.values()) {
      region.roiW = region.roiRight - region.roiX;
      region.roiH = region.roiBottom - region.roiY;
    }
    return result;
  };

  // Once the stroke reaches the shape's smaller dimension, its inner hole is
  // filled by renderRectangleScratchTile(). At that point every tile in the
  // expanded shape bounds is a real candidate. Enumerate that clipped box
  // directly instead of repeatedly visiting the same tiles along every edge.
  // This keeps arbitrarily thick contours practical without imposing a limit.
  if (thickness >= Math.min(shape.w, shape.h)) {
    addRegion(
      shape.x - pad,
      shape.y - pad,
      shape.x + shape.w + pad,
      shape.y + shape.h + pad,
    );
    return finishRegions();
  }

  const addLine = (x0, y0, x1, y1) => {
    const distance = Math.hypot(x1 - x0, y1 - y0);
    if (!Number.isFinite(distance) || distance === 0) return;
    const stepLength = Math.max(tileSize / 3, Math.min(2 * pad, Math.max(shape.w, shape.h)));
    const steps = Math.max(1, Math.ceil(distance / stepLength));
    let previousX = x0, previousY = y0;
    for (let index = 1; index <= steps; index++) {
      const t = index / steps;
      const nextX = x0 + (x1 - x0) * t;
      const nextY = y0 + (y1 - y0) * t;
      addRegion(
        Math.min(previousX, nextX) - pad,
        Math.min(previousY, nextY) - pad,
        Math.max(previousX, nextX) + pad,
        Math.max(previousY, nextY) + pad,
      );
      previousX = nextX;
      previousY = nextY;
    }
  };

  const addArc = (cx, cy, rx, ry, start, end) => {
    const maxRadius = Math.max(rx, ry);
    const sagitta = arcSagitta;
    const maxStep = maxRadius > 0
      ? Math.min(Math.PI / 4, Math.sqrt(8 * sagitta / maxRadius))
      : Math.PI / 4;
    const steps = Math.max(1, Math.ceil(Math.abs(end - start) / maxStep));
    let previousX = cx + Math.cos(start) * rx;
    let previousY = cy + Math.sin(start) * ry;
    for (let index = 1; index <= steps; index++) {
      const angle = start + (end - start) * index / steps;
      const nextX = cx + Math.cos(angle) * rx;
      const nextY = cy + Math.sin(angle) * ry;
      // The ellipse arc stays within 'sagitta' of this chord.
      const reach = pad + sagitta;
      addRegion(
        Math.min(previousX, nextX) - reach,
        Math.min(previousY, nextY) - reach,
        Math.max(previousX, nextX) + reach,
        Math.max(previousY, nextY) + reach,
      );
      previousX = nextX;
      previousY = nextY;
    }
  };

  const { x, y, w, h, degree } = shape;
  if (degree === 0) {
    addLine(x, y, x + w, y);
    addLine(x + w, y, x + w, y + h);
    addLine(x + w, y + h, x, y + h);
    addLine(x, y + h, x, y);
  } else {
    const rx = w * degree / 720;
    const ry = h * degree / 720;
    addLine(x + rx, y, x + w - rx, y);
    addArc(x + w - rx, y + ry, rx, ry, -Math.PI / 2, 0);
    addLine(x + w, y + ry, x + w, y + h - ry);
    addArc(x + w - rx, y + h - ry, rx, ry, 0, Math.PI / 2);
    addLine(x + w - rx, y + h, x + rx, y + h);
    addArc(x + rx, y + h - ry, rx, ry, Math.PI / 2, Math.PI);
    addLine(x, y + h - ry, x, y + ry);
    addArc(x + rx, y + ry, rx, ry, Math.PI, Math.PI * 1.5);
  }

  return finishRegions();
}


let rectangleScratchCanvas = null;
let rectangleScratchContext = null;
let rectangleCompareCanvas = null;
let rectangleCompareContext = null;

function getRectangleScratch() {
  const size = HISTORY_TILE_SIZE;
  if (!rectangleScratchCanvas || rectangleScratchCanvas.width !== size || rectangleScratchCanvas.height !== size) {
    rectangleScratchCanvas = document.createElement('canvas');
    rectangleScratchCanvas.width = size;
    rectangleScratchCanvas.height = size;
    rectangleScratchContext = rectangleScratchCanvas.getContext('2d', { willReadFrequently: true });
    if (!rectangleScratchContext) {
      rectangleScratchCanvas.width = 1;
      rectangleScratchCanvas.height = 1;
      rectangleScratchCanvas = null;
      rectangleScratchContext = null;
      throw new Error('Не удалось создать временный холст прямоугольника.');
    }
  }
  return { canvas: rectangleScratchCanvas, ctx: rectangleScratchContext };
}

function getRectangleCompareScratch() {
  const size = HISTORY_TILE_SIZE;
  if (!rectangleCompareCanvas || rectangleCompareCanvas.width !== size || rectangleCompareCanvas.height !== size) {
    rectangleCompareCanvas = document.createElement('canvas');
    rectangleCompareCanvas.width = size;
    rectangleCompareCanvas.height = size;
    rectangleCompareContext = rectangleCompareCanvas.getContext('2d', { willReadFrequently: true });
    if (!rectangleCompareContext) {
      rectangleCompareCanvas.width = 1;
      rectangleCompareCanvas.height = 1;
      rectangleCompareCanvas = null;
      rectangleCompareContext = null;
      throw new Error('Не удалось создать временный холст сравнения прямоугольника.');
    }
  }
  return { canvas: rectangleCompareCanvas, ctx: rectangleCompareContext };
}

function releaseRectangleScratch() {
  for (const canvas of [rectangleScratchCanvas, rectangleCompareCanvas]) {
    if (canvas) {
      canvas.width = 1;
      canvas.height = 1;
    }
  }
  rectangleScratchCanvas = null;
  rectangleScratchContext = null;
  rectangleCompareCanvas = null;
  rectangleCompareContext = null;
}

// Compare the exact source-over result on a scratch surface before mutating the
// document. Identical pixels are skipped, so drawing the same opaque contour
// twice does not create an empty Undo entry or invalidate document caches.
function rectangleTileWouldChange(layerCtx, scratchCanvas, tile, color, scratchPixels) {
  const before = layerCtx.getImageData(
    tile.x + tile.roiX,
    tile.y + tile.roiY,
    tile.roiW,
    tile.roiH,
  );
  const original = before.data;
  const source = scratchPixels?.data;
  if (color?.[3] === 255 && source && source.length === original.length) {
    let canCompareDirectly = true;
    for (let index = 0; index < source.length; index += 4) {
      const alpha = source[index + 3];
      if (alpha === 0) continue;
      if (alpha !== 255) {
        canCompareDirectly = false;
        break;
      }
      if (source[index] !== original[index] ||
          source[index + 1] !== original[index + 1] ||
          source[index + 2] !== original[index + 2] ||
          source[index + 3] !== original[index + 3]) return true;
    }
    if (canCompareDirectly) return false;
  }

  let comparison;
  try {
    comparison = getRectangleCompareScratch();
  } catch (error) {
    console.warn('Сравнение пикселей прямоугольника недоступно; операция будет продолжена:', error);
    return true;
  }

  const ctx = comparison.ctx;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.imageSmoothingEnabled = false;
  ctx.putImageData(before, 0, 0);
  ctx.drawImage(
    scratchCanvas,
    tile.roiX, tile.roiY, tile.roiW, tile.roiH,
    0, 0, tile.roiW, tile.roiH,
  );

  const after = ctx.getImageData(0, 0, tile.roiW, tile.roiH).data;
  if (after.length !== original.length) return true;
  for (let index = 0; index < after.length; index++) {
    if (after[index] !== original[index]) return true;
  }
  return false;
}


function applyRectangleSelectionClip(ctx, selection, tile) {
  if (!selection || selection.type !== 'rect') return true;
  if (!(selection.w > 0 && selection.h > 0)) return false;
  const left = Math.max(tile.x, selection.x);
  const top = Math.max(tile.y, selection.y);
  const right = Math.min(tile.x + tile.w, selection.x + selection.w);
  const bottom = Math.min(tile.y + tile.h, selection.y + selection.h);
  if (right <= left || bottom <= top) return false;
  ctx.beginPath();
  ctx.rect(selection.x, selection.y, selection.w, selection.h);
  ctx.clip();
  return true;
}


function getRectangleGestureShape() {
  const gesture = rectangleGesture;
  return gesture
    ? rectangleGeometry(gesture.start, gesture.current, gesture.degree, gesture.square)
    : null;
}

function getRectangleGesturePreviewViewRect() {
  const gesture = rectangleGesture;
  const shape = getRectangleGestureShape();
  if (!gesture || !shape || !Number.isFinite(state.view.scale) || state.view.scale <= 0 ||
      !(viewW > 0 && viewH > 0)) return null;
  const scale = state.view.scale;
  const padding = Math.max(2, gesture.thickness * 0.75 + 2);
  const left = Math.max(0, state.view.x + (shape.x - padding) * scale);
  const top = Math.max(0, state.view.y + (shape.y - padding) * scale);
  const right = Math.min(viewW, state.view.x + (shape.x + shape.w + padding) * scale);
  const bottom = Math.min(viewH, state.view.y + (shape.y + shape.h + padding) * scale);
  return right > left && bottom > top ? { x: left, y: top, w: right - left, h: bottom - top } : null;
}

function drawRectangleGesturePreview(ctx) {
  const gesture = rectangleGesture;
  const shape = getRectangleGestureShape();
  const scale = state.view.scale;
  if (!gesture || !shape || !Number.isFinite(scale) || scale <= 0 || !(viewW > 0 && viewH > 0)) return;

  const visibleRect = {
    x: Math.max(0, -state.view.x / scale),
    y: Math.max(0, -state.view.y / scale),
    w: Math.max(0, Math.min(state.canvasW, (viewW - state.view.x) / scale) -
      Math.max(0, -state.view.x / scale)),
    h: Math.max(0, Math.min(state.canvasH, (viewH - state.view.y) / scale) -
      Math.max(0, -state.view.y / scale)),
  };
  if (!(visibleRect.w > 0 && visibleRect.h > 0)) return;

  const candidates = rectangleCandidateTiles(shape, gesture.thickness, visibleRect);
  if (!candidates.size) return;
  const scratch = getRectangleScratch();

  ctx.save();
  try {
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.translate(state.view.x, state.view.y);
    ctx.scale(scale, scale);
    for (const tile of candidates.values()) {
      if (!renderRectangleScratchTile(scratch.ctx, shape, gesture, tile)) continue;
      ctx.drawImage(
        scratch.canvas,
        tile.roiX, tile.roiY, tile.roiW, tile.roiH,
        tile.x + tile.roiX, tile.y + tile.roiY, tile.roiW, tile.roiH,
      );
    }
  } finally {
    ctx.restore();
  }
}

function updateRectanglePreview(event) {
  const gesture = rectangleGesture;
  if (!gesture) return;
  const point = rectanglePointFromEvent(event, true);
  if (!point) return;

  const square = Boolean(event.shiftKey);
  const unchanged = gesture.previewInitialized === true &&
    gesture.current.x === point.x &&
    gesture.current.y === point.y &&
    gesture.square === square;
  gesture.lastClientX = event.clientX;
  gesture.lastClientY = event.clientY;
  if (unchanged) return;

  gesture.current = point;
  gesture.square = square;
  gesture.previewInitialized = true;
  renderOverlay();
}

function removeRectanglePreview() {
  // The overlay renderer uses previous/current preview bounds to clear stale pixels.
  renderOverlay();
}


function makeRectanglePixelsCrisp(imageData, color, selection = null, originX = 0, originY = 0) {
  const data = imageData?.data;
  if (!data || !Array.isArray(color) || color.length < 4 || color[3] <= 0) return false;
  let hasVisiblePixels = false;
  for (let y = 0; y < imageData.height; y++) {
    for (let x = 0; x < imageData.width; x++) {
      const index = (y * imageData.width + x) * 4;
      const selected = !selection || maskHasAt(selection, originX + x, originY + y);
      if (data[index + 3] >= 128 && selected) {
        data[index] = color[0];
        data[index + 1] = color[1];
        data[index + 2] = color[2];
        data[index + 3] = color[3];
        hasVisiblePixels = true;
      } else {
        data[index] = 0;
        data[index + 1] = 0;
        data[index + 2] = 0;
        data[index + 3] = 0;
      }
    }
  }
  return hasVisiblePixels;
}

function renderRectangleScratchTile(scratchCtx, shape, gesture, tile) {
  const size = HISTORY_TILE_SIZE;
  scratchCtx.setTransform(1, 0, 0, 1, 0, 0);
  scratchCtx.clearRect(0, 0, size, size);
  scratchCtx.imageSmoothingEnabled = false;
  scratchCtx.globalAlpha = 1;
  scratchCtx.globalCompositeOperation = 'source-over';

  scratchCtx.save();
  try {
    scratchCtx.setTransform(1, 0, 0, 1, -tile.x, -tile.y);
    scratchCtx.strokeStyle = '#FFFFFF';
    scratchCtx.fillStyle = '#FFFFFF';
    scratchCtx.lineWidth = gesture.thickness;
    scratchCtx.lineCap = 'butt';
    scratchCtx.lineJoin = 'miter';

    if (!applyRectangleSelectionClip(scratchCtx, state.selection, tile)) return false;
    const pixelOffset = gesture.thickness % 2 === 1 ? 0.5 : 0;
    const pixelAlignedShape = {
      ...shape,
      x: shape.x + pixelOffset,
      y: shape.y + pixelOffset,
    };
    if (shape.w === 0 && shape.h === 0) {
      // A click is a square stamp whose side equals the selected contour width.
      // Odd widths are centered on the target pixel; even widths use a stable
      // positive-side tie break because an even pixel count has no single center.
      const offset = Math.floor((gesture.thickness - 1) / 2);
      scratchCtx.fillRect(shape.x - offset, shape.y - offset, gesture.thickness, gesture.thickness);
    } else if (gesture.thickness === 1) {
      drawRectangleOnePixelContour(scratchCtx, pixelAlignedShape);
    } else {
      traceRectanglePath(scratchCtx, pixelAlignedShape);
      // When the stroke reaches the shape's minimum inradius, its inner hole
      // has collapsed. Fill the path as well as stroking it so Canvas edge
      // coverage cannot leave a spurious isolated transparent pixel inside
      // tiny circles or rounded rectangles.
      if (gesture.thickness >= Math.min(shape.w, shape.h)) scratchCtx.fill();
      scratchCtx.stroke();
    }
  } finally {
    scratchCtx.restore();
  }

  const roi = scratchCtx.getImageData(tile.roiX, tile.roiY, tile.roiW, tile.roiH);
  const mask = state.selection?.type === 'mask' ? state.selection : null;
  if (!makeRectanglePixelsCrisp(roi, gesture.color, mask, tile.x + tile.roiX, tile.y + tile.roiY)) return null;
  scratchCtx.putImageData(roi, tile.roiX, tile.roiY);
  return roi;
}


function drawRectangleOnLayer(gesture) {
  const layer = gesture.layer;
  if (!layer?.canvas || !Array.isArray(gesture.color) || gesture.color.length < 4 || gesture.color[3] <= 0) return false;
  if (state.selection && !selectionHasPixels(state.selection)) return false;

  const shape = rectangleGeometry(gesture.start, gesture.current, gesture.degree, gesture.square);
  const thicknessValue = Number(gesture.thickness);
  if (!Number.isSafeInteger(thicknessValue) || thicknessValue < 1) {
    throw new RangeError('Толщина контура должна быть положительным целым числом.');
  }
  const thickness = thicknessValue;
  const candidates = rectangleCandidateTiles(shape, thickness);
  if (!candidates.size) return false;

  const layerCtx = layer.canvas.getContext('2d', { willReadFrequently: true });
  if (!layerCtx) throw new Error('Не удалось получить контекст активного слоя.');
  let transaction = null;
  const dirtyRects = [];
  let changed = false;

  try {
    const scratch = getRectangleScratch();
    layerCtx.save();
    try {
      layerCtx.setTransform(1, 0, 0, 1, 0, 0);
      layerCtx.globalAlpha = 1;
      layerCtx.globalCompositeOperation = 'source-over';
      layerCtx.imageSmoothingEnabled = false;

      for (const tile of candidates.values()) {
        const scratchPixels = renderRectangleScratchTile(scratch.ctx, shape, gesture, tile);
        if (!scratchPixels) continue;
        if (!rectangleTileWouldChange(layerCtx, scratch.canvas, tile, gesture.color, scratchPixels)) continue;

        if (!transaction) transaction = beginDocumentMutation();
        transaction.captureTile(layer, tile.x, tile.y, tile.w, tile.h);
        transaction.markLayerDirty(layer, {
          x: tile.x + tile.roiX,
          y: tile.y + tile.roiY,
          w: tile.roiW,
          h: tile.roiH,
        }, { invalidate: false });

        layerCtx.drawImage(
          scratch.canvas,
          tile.roiX, tile.roiY, tile.roiW, tile.roiH,
          tile.x + tile.roiX, tile.y + tile.roiY, tile.roiW, tile.roiH,
        );
        dirtyRects.push({
          x: tile.x + tile.roiX,
          y: tile.y + tile.roiY,
          w: tile.roiW,
          h: tile.roiH,
        });
        changed = true;
      }
    } finally {
      layerCtx.restore();
    }

    if (!changed) return false;

    for (const rect of dirtyRects) invalidateCompositeRect(rect);
    invalidateFill();
    runDocumentMutation(transaction, () => pushHistory());
    transaction.commit({ markRevision: false });
  } catch (error) {
    let restored = true;
    if (transaction && !transaction.settled) {
      try {
        restored = transaction.rollback() !== false;
      } catch (rollbackError) {
        console.error('Не удалось откатить создание прямоугольника:', rollbackError);
        restored = false;
      }
    }
    let failure = error && (typeof error === 'object' || typeof error === 'function')
      ? error
      : new Error(String(error), { cause: error });
    if (!restored) {
      try { setDocumentRecoveryRequired(true); } catch (_) {}
      try {
        failure.documentRecoveryRequired = true;
      } catch (_) {
        failure = new Error(String(failure.message || failure), { cause: failure });
        failure.documentRecoveryRequired = true;
      }
    }
    throw failure;
  }

  const refreshFailures = [];
  for (const [label, refresh] of [
    ['информации документа', updateInfo],
    ['отображения поверхностей', renderOverlay],
  ]) {
    try {
      refresh();
    } catch (error) {
      refreshFailures.push({ label, error });
      console.error(`Не удалось обновить ${label} после создания прямоугольника:`, error);
    }
  }
  if (refreshFailures.length) {
    try {
      showOperationError('Прямоугольник создан, но интерфейс обновился не полностью. Повторите обновление отображения.');
    } catch (error) {
      console.error('Не удалось сообщить об ошибке обновления интерфейса прямоугольника:', error);
    }
  }
  return true;
}

function cancelRectangleGesture() {
  if (!rectangleGesture) return false;
  const gesture = rectangleGesture;
  rectangleGesture = null;
  removeRectanglePreview();
  try { viewCanvas.releasePointerCapture(gesture.pointerId); } catch (_) {}
  updateCursor();
  return true;
}

function finishRectangleGesture(event = null) {
  const gesture = rectangleGesture;
  if (!gesture) return false;
  if (event) {
    const point = rectanglePointFromEvent(event, true);
    if (point) gesture.current = point;
    gesture.square = Boolean(event.shiftKey);
    gesture.lastClientX = event.clientX;
    gesture.lastClientY = event.clientY;
  }
  rectangleGesture = null;
  removeRectanglePreview();
  try { viewCanvas.releasePointerCapture(gesture.pointerId); } catch (_) {}
  try {
    drawRectangleOnLayer(gesture);
  } catch (error) {
    console.error('Не удалось создать прямоугольник:', error);
    showOperationError(error.documentRecoveryRequired
      ? 'Не удалось создать прямоугольник и полностью восстановить документ. Сохраните доступную версию проекта и перезагрузите редактор.'
      : 'Не удалось создать прямоугольник. Предыдущее состояние документа восстановлено.');
  }
  updateCursor();
  return true;
}

document.addEventListener('pointerdown', event => {
  if (state.tool !== 'rectangle' || savingProject || documentRecoveryRequired || hasActiveDocumentGesture() ||
      (event.button !== 0 && event.button !== 2) ||
      !(event.target === viewCanvas || event.composedPath?.().includes(viewCanvas))) return;

  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();

  const point = rectanglePointFromEvent(event);
  if (!point || point.x < 0 || point.y < 0 || point.x >= state.canvasW || point.y >= state.canvasH) return;
  if (event.ctrlKey || event.metaKey) {
    pickColor(point.x, point.y, event.button === 2 ? 2 : 0);
    return;
  }

  const focused = document.activeElement;
  if (focused && focused !== document.body &&
      (focused.tagName === 'INPUT' || focused.tagName === 'TEXTAREA' || focused.isContentEditable)) focused.blur();

  const layer = activeLayer();
  if (!layer || (state.selection && !selectionHasPixels(state.selection))) return;
  const color = event.button === 2 ? state.secondary.slice() : state.primary.slice();
  rectangleGesture = {
    pointerId: event.pointerId,
    pointerType: event.pointerType,
    lastPointerTimeStamp: Number.isFinite(event.timeStamp) ? event.timeStamp : null,
    button: event.button,
    buttonMask: event.button === 2 ? 2 : 1,
    start: point,
    current: point,
    square: Boolean(event.shiftKey),
    lastClientX: event.clientX,
    lastClientY: event.clientY,
    layer,
    color,
    thickness: Number.isSafeInteger(Number(state.rectangleThickness)) && Number(state.rectangleThickness) >= 1
      ? Number(state.rectangleThickness) : 1,
    degree: clamp(Math.round(Number(state.rectangleCornerDegree) || 0), 0, 360),
  };
  updateRectanglePreview(event);
  try { viewCanvas.setPointerCapture(event.pointerId); } catch (_) {}
  updateCursor(event);
}, true);

function latestRectanglePointerSample(event) {
  let samples = [];
  try {
    if (typeof event.getCoalescedEvents === 'function') samples = event.getCoalescedEvents() || [];
  } catch (_) {}
  let latest = event;
  for (const sample of samples) {
    if (sample?.pointerId !== event.pointerId ||
        !Number.isFinite(sample.clientX) || !Number.isFinite(sample.clientY)) continue;
    if (!Number.isFinite(latest.timeStamp) ||
        (Number.isFinite(sample.timeStamp) && sample.timeStamp > latest.timeStamp)) latest = sample;
  }
  return latest;
}

function trackRectanglePointer(event) {
  const gesture = rectangleGesture;
  if (!gesture || event.pointerId !== gesture.pointerId) return;
  const sample = latestRectanglePointerSample(event);
  const sampleTime = Number(sample.timeStamp);
  if (Number.isFinite(sampleTime) && Number.isFinite(gesture.lastPointerTimeStamp) &&
      sampleTime < gesture.lastPointerTimeStamp) return;
  if (Number.isFinite(sampleTime)) gesture.lastPointerTimeStamp = sampleTime;
  updateRectanglePreview(sample);
}

document.addEventListener('pointerrawupdate', trackRectanglePointer, true);

// Shift can be pressed or released without moving the pointer. Recompute the
// preview from the most recent pointer location so the constraint responds at once.
function updateRectangleSquareConstraint(event) {
  const gesture = rectangleGesture;
  if (!gesture || event.key !== 'Shift' ||
      !Number.isFinite(gesture.lastClientX) || !Number.isFinite(gesture.lastClientY)) return;
  updateRectanglePreview({
    clientX: gesture.lastClientX,
    clientY: gesture.lastClientY,
    shiftKey: Boolean(event.shiftKey),
  });
}

document.addEventListener('keydown', updateRectangleSquareConstraint, true);
document.addEventListener('keyup', updateRectangleSquareConstraint, true);

document.addEventListener('pointermove', event => {
  const gesture = rectangleGesture;
  if (!gesture || event.pointerId !== gesture.pointerId) return;
  trackRectanglePointer(event);
  if (gesture.pointerType === 'mouse' && event.pointerType === 'mouse' &&
      typeof event.buttons === 'number' && (event.buttons & gesture.buttonMask) === 0) {
    finishRectangleGesture(event);
  }
}, true);

document.addEventListener('pointerup', event => {
  const gesture = rectangleGesture;
  if (!gesture || event.pointerId !== gesture.pointerId) return;
  if (gesture.pointerType === 'mouse' && event.pointerType === 'mouse' && event.button !== gesture.button &&
      typeof event.buttons === 'number' && (event.buttons & gesture.buttonMask) !== 0) return;
  finishRectangleGesture(event);
}, true);

document.addEventListener('pointercancel', event => {
  if (rectangleGesture?.pointerId === event.pointerId) cancelRectangleGesture();
}, true);

viewCanvas.addEventListener('lostpointercapture', event => {
  if (rectangleGesture?.pointerId === event.pointerId) cancelRectangleGesture();
});

window.addEventListener('blur', cancelRectangleGesture);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') cancelRectangleGesture();
});
