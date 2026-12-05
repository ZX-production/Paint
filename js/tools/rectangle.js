'use strict';

const RECTANGLE_PREVIEW_ID = 'rectangleToolPreview';

function rectanglePointFromEvent(event) {
  const rect = viewCanvas.getBoundingClientRect();
  const x = (event.clientX - rect.left - state.view.x) / state.view.scale;
  const y = (event.clientY - rect.top - state.view.y) / state.view.scale;
  if (![x, y].every(Number.isFinite)) return null;
  const snapped = snapGridPointToCanvas({ x, y });
  return {
    // Match the brush: apply grid snapping first, then address the pixel cell.
    x: clamp(Math.floor(snapped.x), 0, state.canvasW),
    y: clamp(Math.floor(snapped.y), 0, state.canvasH),
  };
}

function rectangleGeometry(start, end, degree, square = false) {
  let endX = end.x;
  let endY = end.y;
  if (square) {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const side = Math.max(1, Math.abs(dx), Math.abs(dy));
    // Keep the drag quadrant while matching both sides to the longer delta.
    endX = start.x + (dx < 0 ? -side : side);
    endY = start.y + (dy < 0 ? -side : side);
  }
  const x = Math.min(start.x, endX);
  const y = Math.min(start.y, endY);
  const w = Math.max(1, Math.abs(endX - start.x));
  const h = Math.max(1, Math.abs(endY - start.y));
  const normalizedDegree = clamp(Math.round(Number(degree) || 0), 0, 360);
  return { x, y, w, h, degree: normalizedDegree };
}

function traceRectanglePath(ctx, shape) {
  const { x, y, w, h, degree } = shape;
  ctx.beginPath();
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

function rectangleShapeSamples(shape, spacing) {
  const { x, y, w, h, degree } = shape;
  const points = [];
  const addLine = (x0, y0, x1, y1) => {
    const distance = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(distance / spacing));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      points.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t });
    }
  };
  const addArc = (cx, cy, rx, ry, start, end) => {
    const distance = Math.hypot(rx * (end - start), ry * (end - start));
    const steps = Math.max(1, Math.ceil(distance / spacing));
    for (let i = 0; i <= steps; i++) {
      const angle = start + (end - start) * i / steps;
      points.push({ x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry });
    }
  };

  if (degree === 0) {
    addLine(x, y, x + w, y);
    addLine(x + w, y, x + w, y + h);
    addLine(x + w, y + h, x, y + h);
    addLine(x, y + h, x, y);
    return points;
  }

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
  return points;
}

function drawRectangleOnePixelContour(ctx, shape) {
  // A 1px Canvas stroke is coverage-antialiased. Thresholding that coverage
  // can discard isolated arc pixels, leaving visible breaks in circles.
  // Rasterize the sampled outline as a connected chain of whole pixels instead.
  const samples = rectangleShapeSamples(shape, 0.5);
  if (samples.length < 2) return;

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

  for (let index = 1; index < samples.length; index++) {
    drawPixelLine(samples[index - 1], samples[index]);
  }
  // Explicitly close the final raster segment, including for a one-sample
  // degenerate curve where the first and last positions coincide.
  drawPixelLine(samples[samples.length - 1], samples[0]);
}

function rectangleCandidateTiles(shape, thickness) {
  const tileSize = HISTORY_TILE_SIZE;
  const pad = Math.max(1, thickness / 2 + 1);
  const spacing = Math.max(1, Math.min(tileSize / 3, thickness / 2 + 1));
  const columns = Math.ceil(state.canvasW / tileSize);
  const rows = Math.ceil(state.canvasH / tileSize);
  const result = new Set();

  for (const point of rectangleShapeSamples(shape, spacing)) {
    const tx0 = Math.max(0, Math.floor((point.x - pad) / tileSize));
    const ty0 = Math.max(0, Math.floor((point.y - pad) / tileSize));
    const tx1 = Math.min(columns - 1, Math.floor((point.x + pad) / tileSize));
    const ty1 = Math.min(rows - 1, Math.floor((point.y + pad) / tileSize));
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) result.add(`${tx}:${ty}`);
    }
  }
  return result;
}

function applyRectangleSelectionClip(ctx, selection, tile) {
  if (!selection) return true;
  if (selection.type === 'rect') {
    if (!(selection.w > 0 && selection.h > 0)) return false;
    ctx.beginPath();
    ctx.rect(selection.x, selection.y, selection.w, selection.h);
    ctx.clip();
    return true;
  }

  const bounds = selection.bounds;
  const left = Math.max(tile.x, Number.isFinite(bounds?.x) ? Math.floor(bounds.x) : tile.x);
  const top = Math.max(tile.y, Number.isFinite(bounds?.y) ? Math.floor(bounds.y) : tile.y);
  const right = Math.min(tile.x + tile.w, Number.isFinite(bounds?.x) ? Math.ceil(bounds.x + bounds.w) : tile.x + tile.w);
  const bottom = Math.min(tile.y + tile.h, Number.isFinite(bounds?.y) ? Math.ceil(bounds.y + bounds.h) : tile.y + tile.h);
  if (right <= left || bottom <= top) return false;

  ctx.beginPath();
  let hasSelectedPixel = false;
  for (let py = top; py < bottom; py++) {
    let runStart = -1;
    for (let px = left; px < right; px++) {
      if (maskHasAt(selection, px, py)) {
        if (runStart < 0) runStart = px;
      } else if (runStart >= 0) {
        ctx.rect(runStart, py, px - runStart, 1);
        hasSelectedPixel = true;
        runStart = -1;
      }
    }
    if (runStart >= 0) {
      ctx.rect(runStart, py, right - runStart, 1);
      hasSelectedPixel = true;
    }
  }
  if (hasSelectedPixel) ctx.clip();
  return hasSelectedPixel;
}

function getRectanglePreview() {
  let preview = document.getElementById(RECTANGLE_PREVIEW_ID);
  if (preview) return preview;
  preview = document.createElement('div');
  preview.id = RECTANGLE_PREVIEW_ID;
  Object.assign(preview.style, {
    position: 'fixed',
    display: 'none',
    pointerEvents: 'none',
    zIndex: '98',
    boxSizing: 'border-box',
    background: 'transparent',
    borderStyle: 'solid',
  });
  document.body.appendChild(preview);
  return preview;
}

function updateRectanglePreview(event) {
  const gesture = rectangleGesture;
  if (!gesture) return;
  const point = rectanglePointFromEvent(event);
  if (!point) return;
  gesture.current = point;

  gesture.lastClientX = event.clientX;
  gesture.lastClientY = event.clientY;
  gesture.square = Boolean(event.shiftKey);

  const shape = rectangleGeometry(gesture.start, point, gesture.degree, gesture.square);
  const viewport = viewCanvas.getBoundingClientRect();
  const scale = state.view.scale;
  const preview = getRectanglePreview();
  const borderWidth = Math.max(1, gesture.thickness * scale);
  const pixelOffset = gesture.thickness % 2 === 1 ? 0.5 : 0;
  const halfStroke = gesture.thickness / 2;
  const centerlineLeft = viewport.left + state.view.x + (shape.x + pixelOffset) * scale;
  const centerlineTop = viewport.top + state.view.y + (shape.y + pixelOffset) * scale;
  // CSS borders normally sit entirely inside their box. Expand the preview
  // around the rectangle path so its visible stroke is centered on the same
  // pixel-aligned edge as the committed Canvas stroke.
  const left = centerlineLeft - halfStroke * scale;
  const top = centerlineTop - halfStroke * scale;
  const width = (shape.w + gesture.thickness) * scale;
  const height = (shape.h + gesture.thickness) * scale;
  const rx = (shape.w * shape.degree / 720 + halfStroke) * scale;
  const ry = (shape.h * shape.degree / 720 + halfStroke) * scale;

  Object.assign(preview.style, {
    display: 'block',
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    height: `${height}px`,
    borderWidth: `${borderWidth}px`,
    borderColor: gesture.colorCss,
    borderRadius: shape.degree === 360 ? '50%' : shape.degree === 0 ? '0' : `${rx}px / ${ry}px`,
  });
}

function removeRectanglePreview() {
  const preview = document.getElementById(RECTANGLE_PREVIEW_ID);
  if (preview) preview.style.display = 'none';
}

function makeRectanglePixelsCrisp(imageData, color) {
  const data = imageData?.data;
  if (!data || !Array.isArray(color) || color.length < 4 || color[3] <= 0) return false;
  let hasVisiblePixels = false;
  for (let index = 0; index < data.length; index += 4) {
    // Treat the native Canvas rasterization only as a coverage mask. Keep or
    // discard each destination pixel completely instead of storing fractional
    // edge coverage, then apply the exact selected RGBA color.
    if (data[index + 3] >= 128) {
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
  return hasVisiblePixels;
}

function drawRectangleOnLayer(gesture) {
  const layer = gesture.layer;
  if (!layer?.canvas || !Array.isArray(gesture.color) || gesture.color[3] <= 0) return false;
  if (state.selection && !selectionHasPixels(state.selection)) return false;

  const shape = rectangleGeometry(gesture.start, gesture.current, gesture.degree, gesture.square);
  const thickness = Math.max(1, Math.floor(gesture.thickness));
  const candidates = rectangleCandidateTiles(shape, thickness);
  if (!candidates.size) return false;

  const layerCtx = layer.canvas.getContext('2d', { willReadFrequently: true });
  if (!layerCtx) throw new Error('Не удалось получить контекст активного слоя.');
  const transaction = beginDocumentMutation();
  const dirtyRects = [];
  let changed = false;

  try {
    layerCtx.globalAlpha = 1;
    layerCtx.globalCompositeOperation = 'source-over';

    for (const key of candidates) {
      const [tx, ty] = key.split(':').map(Number);
      const x = tx * HISTORY_TILE_SIZE;
      const y = ty * HISTORY_TILE_SIZE;
      const w = Math.min(HISTORY_TILE_SIZE, state.canvasW - x);
      const h = Math.min(HISTORY_TILE_SIZE, state.canvasH - y);
      if (w <= 0 || h <= 0) continue;

      // LayerSurfaceContext is intentionally a tile-oriented wrapper and does
      // not implement Canvas path APIs. Render each affected tile to a native
      // offscreen canvas, then composite that tile through its supported drawImage API.
      const scratch = document.createElement('canvas');
      scratch.width = w;
      scratch.height = h;
      const scratchCtx = scratch.getContext('2d', { willReadFrequently: true });
      if (!scratchCtx) throw new Error('Не удалось подготовить временный холст прямоугольника.');

      scratchCtx.imageSmoothingEnabled = false;
      scratchCtx.save();
      try {
        scratchCtx.setTransform(1, 0, 0, 1, -x, -y);
        // Draw an opaque coverage mask first. It will be thresholded to whole
        // pixels below, so Canvas anti-aliasing cannot leave soft edge pixels.
        scratchCtx.strokeStyle = '#FFFFFF';
        scratchCtx.fillStyle = '#FFFFFF';
        scratchCtx.lineWidth = thickness;
        scratchCtx.lineCap = 'butt';
        scratchCtx.lineJoin = 'miter';

        if (!applyRectangleSelectionClip(scratchCtx, state.selection, { x, y, w, h })) continue;
        // Odd-width strokes are centered on pixel centers, just like brush stamps.
        const pixelOffset = thickness % 2 === 1 ? 0.5 : 0;
        const pixelAlignedShape = {
          ...shape,
          x: shape.x + pixelOffset,
          y: shape.y + pixelOffset,
        };
        if (thickness === 1) {
          drawRectangleOnePixelContour(scratchCtx, pixelAlignedShape);
        } else {
          traceRectanglePath(scratchCtx, pixelAlignedShape);
          scratchCtx.stroke();
        }
      } finally {
        scratchCtx.restore();
      }

      const rectanglePixels = scratchCtx.getImageData(0, 0, w, h);
      if (!makeRectanglePixelsCrisp(rectanglePixels, gesture.color)) continue;
      scratchCtx.putImageData(rectanglePixels, 0, 0);

      // Capture and register the previous pixels before mutating the layer.
      transaction.captureTile(layer, x, y, w, h);
      transaction.markLayerDirty(layer, { x, y, w, h }, { invalidate: false });
      layerCtx.drawImage(scratch, x, y);
      dirtyRects.push({ x, y, w, h });
      changed = true;
    }

    if (!changed) {
      transaction.rollback();
      return false;
    }

    for (const rect of dirtyRects) invalidateCompositeRect(rect);
    invalidateFill();
    runDocumentMutation(transaction, () => pushHistory());
    transaction.commit();
    updateInfo();
    renderBase();
    return true;
  } catch (error) {
    try { transaction.rollback(); } catch (rollbackError) {
      console.error('Не удалось откатить создание прямоугольника:', rollbackError);
    }
    throw error;
  }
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
    const point = rectanglePointFromEvent(event);
    if (point) gesture.current = point;
  }
  rectangleGesture = null;
  removeRectanglePreview();
  try { viewCanvas.releasePointerCapture(gesture.pointerId); } catch (_) {}
  try {
    drawRectangleOnLayer(gesture);
  } catch (error) {
    console.error('Не удалось создать прямоугольник:', error);
    showOperationError('Не удалось создать прямоугольник. Предыдущее состояние документа восстановлено.');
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
    colorCss: layerColorCss(color),
    thickness: Math.max(1, Math.floor(state.rectangleThickness)),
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
    shiftKey: event.type === 'keydown',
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
