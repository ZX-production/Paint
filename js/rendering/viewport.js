'use strict';

const scrToCanvas = (sx, sy) => {
  const scale = state.view.scale;
  if (!Number.isFinite(scale) || scale <= 0) return { x: NaN, y: NaN };
  const x = (sx - state.view.x) / scale;
  const y = (sy - state.view.y) / scale;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : { x: NaN, y: NaN };
};

function isGridSnapActive() {
  return state.gridEnabled === true && Number.isSafeInteger(state.gridSize) && state.gridSize > 0;
}

function snapGridCoordinate(value) {
  if (!isGridSnapActive() || !Number.isFinite(value)) return value;
  const snapped = Math.round(value / state.gridSize) * state.gridSize;
  if (!Number.isFinite(snapped)) return value;
  return Object.is(snapped, -0) ? 0 : snapped;
}

function snapGridCoordinateToCanvasBoundary(value, extent) {
  if (!Number.isFinite(value) || !Number.isFinite(extent) || extent < 0) return value;
  const bounded = clamp(value, 0, extent);
  if (!isGridSnapActive() || bounded <= 0 || bounded >= extent) return bounded;
  return clamp(snapGridCoordinate(bounded), 0, extent);
}

function snapGridPoint(point) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) || !isGridSnapActive()) return point;
  return { x: snapGridCoordinate(point.x), y: snapGridCoordinate(point.y) };
}

function snapGridPointToCanvas(point, allowOuterEdge = false) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return point;
  const maxX = allowOuterEdge ? state.canvasW : Math.max(0, state.canvasW - 1);
  const maxY = allowOuterEdge ? state.canvasH : Math.max(0, state.canvasH - 1);
  if (point.x < 0 || point.y < 0 || point.x > state.canvasW || point.y > state.canvasH ||
      (!allowOuterEdge && (point.x >= state.canvasW || point.y >= state.canvasH))) return point;
  if (!isGridSnapActive()) return point;
  const snapped = snapGridPoint(point);
  const gridMaxX = Math.floor(maxX / state.gridSize) * state.gridSize;
  const gridMaxY = Math.floor(maxY / state.gridSize) * state.gridSize;
  return { x: clamp(snapped.x, 0, gridMaxX), y: clamp(snapped.y, 0, gridMaxY) };
}

function snapGridBounds(left, top, right, bottom, ensureCell = true) {
  if (!isGridSnapActive() || ![left, top, right, bottom].every(Number.isFinite)) {
    return { left, top, right, bottom };
  }
  const step = state.gridSize;
  let x0 = snapGridCoordinate(left), y0 = snapGridCoordinate(top);
  let x1 = snapGridCoordinate(right), y1 = snapGridCoordinate(bottom);
  if (ensureCell && x1 <= x0) x1 = x0 + step;
  if (ensureCell && y1 <= y0) y1 = y0 + step;
  return { left: x0, top: y0, right: x1, bottom: y1 };
}

function snapGridRect(rect, ensureCell = true) {
  if (!rect || !isGridSnapActive()) return rect;
  const bounds = snapGridBounds(rect.x, rect.y, rect.x + rect.w, rect.y + rect.h, ensureCell);
  return {
    ...rect,
    x: bounds.left,
    y: bounds.top,
    w: Math.max(0, bounds.right - bounds.left),
    h: Math.max(0, bounds.bottom - bounds.top),
  };
}

const mousePos = e => { const r = viewCanvasRect; return { sx: e.clientX - r.left, sy: e.clientY - r.top }; };

const viewSnap = () => ({ vx: state.view.x, vy: state.view.y, sc: state.view.scale });

const evCanvas = (e, vs) => {
  const r = viewCanvasRect;
  return { x: (e.clientX - r.left - vs.vx) / vs.sc, y: (e.clientY - r.top - vs.vy) / vs.sc };
};

const shouldShowSelHandles = () => {
  if (!selectionHasPixels(state.selection)) return false;
  if (state.tool === 'select') return state.selection.type === 'rect' && !state.floating;
  if (state.tool === 'arrow') return true;
  return false;
};

function hitHandle(r, sx, sy) {
  if (!r) return null;
  const tol = dvh(0.5) + 2;
  const scale = state.view.scale;
  const left = state.view.x + r.x * scale;
  const top = state.view.y + r.y * scale;
  const right = left + r.w * scale;
  const bottom = top + r.h * scale;
  if (sx >= left && sx <= right && sy >= top && sy <= bottom &&
      (r.w * scale <= tol * 2 || r.h * scale <= tol * 2)) return null;
  let nearest = null, nearestDistance = Infinity;
  for (const [name, px, py] of handlePoints(r)) {
    const dx = sx - (state.view.x + px * scale);
    const dy = sy - (state.view.y + py * scale);
    const distance = dx * dx + dy * dy;
    if (distance <= tol * tol && distance < nearestDistance) {
      nearest = name;
      nearestDistance = distance;
    }
  }
  return nearest;
}

function hitFloatingHandle(f, sx, sy) {
  const tol = dvh(0.5) + 2;
  const scale = state.view.scale;
  const worldX = (sx - state.view.x) / scale;
  const worldY = (sy - state.view.y) / scale;
  const cx = f.x + f.w / 2, cy = f.y + f.h / 2;
  const cos = Math.cos(f.angle || 0), sin = Math.sin(f.angle || 0);
  const dx = worldX - cx, dy = worldY - cy;
  const localX = dx * cos + dy * sin;
  const localY = -dx * sin + dy * cos;
  if (Math.abs(localX) <= f.w / 2 && Math.abs(localY) <= f.h / 2 &&
      (f.w * scale <= tol * 2 || f.h * scale <= tol * 2)) return null;
  let nearest = null, nearestDistance = Infinity;
  for (const [name, wx, wy] of floatingHandlePoints(f)) {
    const dx = sx - (state.view.x + wx * scale);
    const dy = sy - (state.view.y + wy * scale);
    const distance = dx * dx + dy * dy;
    if (distance <= tol * tol && distance < nearestDistance) {
      nearest = name;
      nearestDistance = distance;
    }
  }
  return nearest;
}

const hitSelHandle = (sx, sy) => {
  if (!shouldShowSelHandles()) return null;
  if (state.floating?.angle) return hitFloatingHandle(state.floating, sx, sy);
  return hitHandle(selHandleRect(), sx, sy);
};

const hitCanvasHandle = (sx, sy) => state.tool === 'arrow' ? hitHandle(canvasHandleRect(), sx, sy) : null;

function resizeCursorForHandle(handle, angle = 0) {
  let x = handle.includes('w') ? -1 : handle.includes('e') ? 1 : 0;
  let y = handle.includes('n') ? -1 : handle.includes('s') ? 1 : 0;
  if (!x && !y) return 'default';
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const rotatedX = x * cos - y * sin;
  const rotatedY = x * sin + y * cos;
  const direction = ((Math.atan2(rotatedY, rotatedX) % Math.PI) + Math.PI) % Math.PI;
  const sector = Math.round(direction / (Math.PI / 4)) % 4;
  return ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][sector];
}

let activePointerDragCancel = null;
let activePointerDragCursor = null;
let canvasResizeGestureRebase = null;
let floatingTransformGestureRebase = null;
let selectionResizeGestureRebase = null;

function rebaseFloatingTransformGesture(clientX, clientY) {
  if (!floatingTransformGestureRebase || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return false;
  refreshCanvasRect();
  floatingTransformGestureRebase(clientX, clientY);
  return true;
}

function rebaseCanvasResizeGesture(clientX, clientY) {
  if (!canvasResizeGestureRebase) return false;
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return false;
  refreshCanvasRect();
  canvasResizeGestureRebase(clientX, clientY);
  return true;
}

function rebaseSelectionResizeGesture(clientX, clientY) {
  if (!selectionResizeGestureRebase || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return false;
  refreshCanvasRect();
  selectionResizeGestureRebase(clientX, clientY);
  return true;
}

function clipSelectionToCanvas() {
  const s = state.selection;
  if (!s || s.type !== 'rect') return;
  let x = s.x, y = s.y, w = s.w, h = s.h;
  if (x < 0) { w += x; x = 0; }
  if (y < 0) { h += y; y = 0; }
  if (x + w > state.canvasW) w = state.canvasW - x;
  if (y + h > state.canvasH) h = state.canvasH - y;
  if (w <= 0 || h <= 0) { state.selection = createEmptySelectionMask(state.canvasW, state.canvasH); updateInfo(); return; }
  state.selection = { type: 'rect', x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
  updateInfo();
}

function rememberDragPoint(event) {
  if (!event || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return null;
  return {
    clientX: event.clientX,
    clientY: event.clientY,
    shiftKey: !!event.shiftKey,
    ctrlKey: !!event.ctrlKey,
    metaKey: !!event.metaKey,
  };
}

function hasUnappliedDragEndPoint(event, lastPoint) {
  if (!event) return false;
  const point = rememberDragPoint(event);
  if (!point) return false;
  return !lastPoint || point.clientX !== lastPoint.clientX || point.clientY !== lastPoint.clientY ||
    point.shiftKey !== lastPoint.shiftKey || point.ctrlKey !== lastPoint.ctrlKey || point.metaKey !== lastPoint.metaKey;
}

function drag(e, onMove, onEnd, onCancel, cursor = null, options = null) {
  const deferredStart = typeof options?.startWhen === 'function';
  if (!deferredStart) e.preventDefault();
  e.stopPropagation();
  let started = !deferredStart;
  const pid = e.pointerId;
  const pointerButton = Number.isInteger(e.button) && e.button >= 0 ? e.button : 0;
  const pointerButtonMask = pointerButton === 0 ? 1 : pointerButton === 1 ? 4 : pointerButton === 2 ? 2 : pointerButton === 3 ? 8 : pointerButton === 4 ? 16 : 0;
  const mouseDrag = e.pointerType === 'mouse' && pointerButtonMask !== 0;
  let finished = false;
  const samePid = ev => pid === undefined || ev.pointerId === undefined || ev.pointerId === pid;
  const cleanup = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    if (mouseDrag) window.removeEventListener('mouseup', mouseUp, true);
    window.removeEventListener('blur', lostFocus);
    document.removeEventListener('visibilitychange', visibilityChanged);
    if (activePointerDragCancel === cancel) {
      activePointerDragCancel = null;
      activePointerDragCursor = null;
    }
  };
  const finish = (event = null) => {
    if (finished) return;
    finished = true;
    cleanup();
    try { onEnd?.({ started, event }); }
    catch (err) {
      console.error('Drag commit failed:', err);
      try { onCancel?.(); } catch (rollbackError) { console.error('Drag rollback failed:', rollbackError); }
      showOperationError('Не удалось завершить операцию. Предыдущее состояние восстановлено, насколько это было возможно.');
    }
    updateCursor();
  };
  const abortForMoveError = err => {
    console.error('Drag operation failed:', err);
    finished = true;
    cleanup();
    try { onCancel?.(); } catch (rollbackError) { console.error('Drag rollback failed:', rollbackError); }
    showOperationError('Не удалось выполнить операцию из-за ограничения ресурсов браузера. Исходное состояние восстановлено, насколько это было возможно.');
    updateCursor();
  };
  const move = ev => {
    if (finished || !samePid(ev)) return;
    if (mouseDrag && ev.pointerType === 'mouse' && typeof ev.buttons === 'number' &&
        (ev.buttons & pointerButtonMask) === 0) {
      finish(ev);
      return;
    }
    if (!started) {
      let shouldStart = false;
      try { shouldStart = options.startWhen(ev) === true; }
      catch (err) {
        console.error('Drag start check failed:', err);
        finished = true; cleanup();
        try { onCancel?.(); } catch (rollbackError) { console.error('Drag rollback failed:', rollbackError); }
        showOperationError('Не удалось начать операцию из-за ограничения ресурсов браузера.');
        updateCursor();
        return;
      }
      if (!shouldStart) return;
      started = true;
      ev.preventDefault();
      try { options.onStart?.(ev); }
      catch (err) {
        console.error('Drag start failed:', err);
        finished = true; cleanup();
        try { onCancel?.(); } catch (rollbackError) { console.error('Drag rollback failed:', rollbackError); }
        showOperationError('Не удалось начать операцию из-за ограничения ресурсов браузера.');
        updateCursor();
        return;
      }
    } else if (options?.preventDefaultOnMove !== false) {
      ev.preventDefault();
    }
    try { onMove(ev); }
    catch (err) { abortForMoveError(err); }
  };
  const up = ev => {
    if (finished || !samePid(ev)) return;
    if (mouseDrag && ev.pointerType === 'mouse' && ev.button !== pointerButton &&
        (typeof ev.buttons !== 'number' || (ev.buttons & pointerButtonMask) !== 0)) return;
    finish(ev);
  };
  const mouseUp = ev => {
    if (!mouseDrag || ev.button !== pointerButton) return;
    finish(ev);
  };
  const cancel = ev => {
    if (finished || (ev && !samePid(ev))) return;
    finished = true; cleanup();
    try { if (onCancel) onCancel({ started }); else onEnd?.({ started }); }
    catch (err) {
      console.error('Drag cancellation failed:', err);
      showOperationError('Не удалось полностью отменить действие. Проверьте состояние документа перед продолжением.');
    }
    updateCursor();
  };
  const lostFocus = () => cancel();
  const visibilityChanged = () => { if (document.hidden) cancel(); };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
  if (mouseDrag) window.addEventListener('mouseup', mouseUp, true);
  window.addEventListener('blur', lostFocus);
  document.addEventListener('visibilitychange', visibilityChanged);
  activePointerDragCancel = cancel;
  activePointerDragCursor = cursor;
  if (cursor) viewCanvas.style.cursor = cursor;
}
function cancelActivePointerDrag() {
  if (!activePointerDragCancel) return false;
  activePointerDragCancel();
  return true;
}

function makeClip() {
  const s = state.selection;
  if (!s) return null;
  if (s.type === 'rect') {
    // A rectangle covering the whole document is equivalent to no clip.
    // Passing it through prevents the sparse flood-fill full-document fast path.
    if (s.x <= 0 && s.y <= 0 && s.x + s.w >= state.canvasW && s.y + s.h >= state.canvasH) return null;
    return { rect: true, x: s.x, y: s.y, w: s.w, h: s.h };
  }
  if (typeof PixelCore !== 'undefined' && PixelCore.isFullMask?.(s, state.canvasW, state.canvasH)) return null;
  return { rect: false, data: s.data, sparse: s.sparse === true, full: s.full === true, tiles: s.tiles, packed: s.packed === true, w: s.w, h: s.h, bounds: s.bounds || null };
}

function isInSelection(cx, cy) {
  const s = state.selection;
  if (!s) return true;
  const x = Math.floor(cx), y = Math.floor(cy);
  if (s.type === 'rect') return x >= s.x && x < s.x + s.w && y >= s.y && y < s.y + s.h;
  if (y < 0 || y >= s.h || x < 0 || x >= s.w) return false;
  return maskHasAt(s, x, y);
}

function resizeCanvasSelection(selection, resize) {
  if (!selection) return null;
  const { w: newW, h: newH, offX, offY } = resize;
  if (selection.type === 'rect') {
    let x = selection.x - offX, y = selection.y - offY;
    let w = selection.w, h = selection.h;
    if (x < 0) { w += x; x = 0; }
    if (y < 0) { h += y; y = 0; }
    w = Math.min(w, newW - x); h = Math.min(h, newH - y);
    return w > 0 && h > 0 ? { type: 'rect', x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) } : createEmptySelectionMask(newW, newH);
  }

  if (maskCountIsZero(selection.count ?? countMask(selection))) return createEmptySelectionMask(newW, newH);

  const next = createPackedMask(newW, newH);
  const srcW = selection.w, srcH = selection.h, src = selection;
  const srcX0 = Math.max(0, offX), srcY0 = Math.max(0, offY);
  const srcX1 = Math.min(srcW, offX + newW), srcY1 = Math.min(srcH, offY + newH);
  if (srcX1 <= srcX0 || srcY1 <= srcY0) return createEmptySelectionMask(newW, newH);
  const dstX0 = srcX0 - offX, dstY0 = srcY0 - offY;
  const dstX1 = srcX1 - offX, dstY1 = srcY1 - offY;
  let count = 0;
  let minX = newW, minY = newH, maxX = -1, maxY = -1;

  if (src.sparse === true && src.full === true) {
    count = maskSetRect(next, dstX0, dstY0, dstX1, dstY1);
    let excludedCount = 0;
    forEachMaskRowSpan(src, srcX0, srcY0, srcX1 - srcX0, srcY1 - srcY0, false, (row, start, end) => {
      const y = dstY0 + row;
      const x0 = dstX0 + start;
      const x1 = dstX0 + end;
      maskSetSpan(next, y, x0, x1, false);
      excludedCount = addMaskCounts(excludedCount, end - start);
    });
    count = subtractMaskCounts(count, excludedCount);
    if (next.sparse === true) {
      for (const [key, value] of [...next.tiles]) {
        if (value instanceof Uint8Array) {
          const [tx, ty] = key.split(':').map(Number);
          compressSparseMaskTile(next, tx, ty, value);
        }
      }
    }
    next.count = count;
    next.bounds = null;
    const nextBounds = getMaskBounds(next);
    if (nextBounds) next.bounds = nextBounds;
    return maskCountIsZero(count) ? createEmptySelectionMask(newW, newH) : { type: 'mask', ...next };
  }

  forEachMaskRowSpan(src, srcX0, srcY0, srcX1 - srcX0, srcY1 - srcY0, true, (row, start, end) => {
    const y = dstY0 + row;
    const x0 = dstX0 + start;
    const x1 = dstX0 + end;
    maskSetSpan(next, y, x0, x1, true);
    count = addMaskCounts(count, end - start);
    if (x0 < minX) minX = x0;
    if (x1 - 1 > maxX) maxX = x1 - 1;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  });
  if (maskCountIsZero(count)) return createEmptySelectionMask(newW, newH);
  next.count = count;
  next.bounds = { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  return { type: 'mask', ...next };
}

function constrainCanvasResizeBounds(handle, bounds) {
  const limit = DocumentResourceLimits.maxDocumentDimension;
  const constrainAxis = (start, end, movingStartEdge, movingEndEdge) => {
    if (Math.max(1, Math.round(end - start)) <= limit) return { start, end };
    if (movingStartEdge) return { start: end - limit, end };
    if (movingEndEdge) return { start, end: start + limit };
    const center = (start + end) / 2;
    return { start: center - limit / 2, end: center + limit / 2 };
  };
  const horizontal = constrainAxis(bounds.left, bounds.right, handle.includes('w'), handle.includes('e'));
  const vertical = constrainAxis(bounds.top, bounds.bottom, handle.includes('n'), handle.includes('s'));
  return { left: horizontal.start, top: vertical.start, right: horizontal.end, bottom: vertical.end };
}
function startCanvasResize(handle, e) {
  if (hasActiveDocumentGesture()) return;
  const transactionHolder = { transaction: beginDocumentMutation() };
  canvasResizeGestureActive = true;
  const origLayers = state.layers.map(layer => ({ ...layer, canvas: layer.canvas }));
  const savedSelection = state.selection;
  const origFloating = state.floating;
  const origW = state.canvasW, origH = state.canvasH;
  let baseView = viewSnap();
  let basePointer = evCanvas(e, baseView);
  let baseW = origW, baseH = origH;
  let baseOffX = 0, baseOffY = 0;
  invalidateFill();
  let changed = false, latest = { w: origW, h: origH, offX: 0, offY: 0 };
  const clearGesture = () => {
    canvasResizeGestureActive = false;
    canvasResizeGestureRebase = null;
  };
  const rollback = () => {
    const currentScale = state.view.scale;
    const restoredX = state.view.x - latest.offX * currentScale;
    const restoredY = state.view.y - latest.offY * currentScale;
    canvasResizePreview = null;
    clearGesture();
    transactionHolder.transaction?.rollback();
    transactionHolder.transaction = null;
    if (Number.isFinite(currentScale) && currentScale > 0 && Number.isFinite(restoredX) && Number.isFinite(restoredY)) {
      state.view.scale = currentScale;
      state.view.x = restoredX;
      state.view.y = restoredY;
    }
    if (state.textField) applyTextFieldDOM(state.textField);
    updateInfo(); renderBase(); renderOverlay();
  };
  canvasResizeGestureRebase = (clientX, clientY) => {
    baseView = viewSnap();
    basePointer = evCanvas({ clientX, clientY }, baseView);
    baseW = latest.w;
    baseH = latest.h;
    baseOffX = latest.offX;
    baseOffY = latest.offY;
  };
  lastMouseClient = { clientX: e.clientX, clientY: e.clientY };
  let lastDragPoint = rememberDragPoint(e);
  const applyResizePoint = ev => {
    if (!Number.isFinite(ev?.clientX) || !Number.isFinite(ev?.clientY)) return;
    lastMouseClient = { clientX: ev.clientX, clientY: ev.clientY };
    const p = evCanvas(ev, baseView), dx = p.x - basePointer.x, dy = p.y - basePointer.y;
    let left = handle.includes('w') ? Math.min(baseW - 1, dx) : 0;
    let top = handle.includes('n') ? Math.min(baseH - 1, dy) : 0;
    let right = handle.includes('e') ? Math.max(1, baseW + dx) : baseW;
    let bottom = handle.includes('s') ? Math.max(1, baseH + dy) : baseH;

    const mod = lastResizeModifier;
    if (mod === 'shift') {
      const m = Math.max(right - left, bottom - top);
      if (handle.includes('w')) left = right - m;
      else if (handle.includes('e')) right = left + m;
      else { const cx = (left + right) / 2; left = cx - m / 2; right = cx + m / 2; }
      if (handle.includes('n')) top = bottom - m;
      else if (handle.includes('s')) bottom = top + m;
      else { const cy = (top + bottom) / 2; top = cy - m / 2; bottom = cy + m / 2; }
    } else if (mod === 'ctrl') {
      const rawW = right - left, rawH = bottom - top;
      const scaleW = rawW / baseW, scaleH = rawH / baseH;
      let scale;
      if (handle.includes('e') || handle.includes('w')) {
        if (handle.includes('n') || handle.includes('s')) scale = Math.abs(scaleW - 1) > Math.abs(scaleH - 1) ? scaleW : scaleH;
        else scale = scaleW;
      } else scale = scaleH;
      const newW = Math.max(1, Math.round(baseW * scale));
      const newH = Math.max(1, Math.round(baseH * scale));
      if (handle.includes('w')) { right = baseW; left = right - newW; }
      else if (handle.includes('e')) { left = 0; right = newW; }
      else { const cx = baseW / 2; left = cx - newW / 2; right = cx + newW / 2; }
      if (handle.includes('n')) { bottom = baseH; top = bottom - newH; }
      else if (handle.includes('s')) { top = 0; bottom = newH; }
      else { const cy = baseH / 2; top = cy - newH / 2; bottom = cy + newH / 2; }
    }

    const snappedBounds = snapGridBounds(left, top, right, bottom, true);
    const boundedBounds = constrainCanvasResizeBounds(handle, snappedBounds);
    left = boundedBounds.left;
    top = boundedBounds.top;
    right = boundedBounds.right;
    bottom = boundedBounds.bottom;
    const newW = Math.max(1, Math.round(right - left)), newH = Math.max(1, Math.round(bottom - top));
    const localOffX = Math.round(left), localOffY = Math.round(top);
    const offX = baseOffX + localOffX, offY = baseOffY + localOffY;
    if (!Number.isSafeInteger(newW) || !Number.isSafeInteger(newH) || !Number.isSafeInteger(offX) || !Number.isSafeInteger(offY)) throw new RangeError('Размер преобразования слишком велик для точной координатной арифметики.');
    changed = newW !== origW || newH !== origH || offX !== 0 || offY !== 0;
    latest = { w: newW, h: newH, offX, offY };
    canvasResizePreview = latest;
    state.view.x = baseView.vx + localOffX * baseView.sc;
    state.view.y = baseView.vy + localOffY * baseView.sc;
    if (state.textField) applyTextFieldDOM(state.textField);
    state.selection = savedSelection?.type === 'mask' ? savedSelection : resizeCanvasSelection(savedSelection, latest);
    state.floating = origFloating && { ...origFloating, x: origFloating.x - offX, y: origFloating.y - offY };
    lastDragPoint = rememberDragPoint(ev);
    updateInfo(); renderBase(); renderOverlay();
  };
  const finish = () => {
    if (!changed) { rollback(); return; }
    try {
      runDocumentMutation(transactionHolder.transaction, () => {
        const nextLayers = origLayers.map(layer => {
          const canvas = createLayerSurface(latest.w, latest.h), ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('Не удалось создать новый графический слой.');
          ctx.drawImage(layer.canvas, -latest.offX, -latest.offY);
          return { ...layer, canvas };
        });
        const nextSelection = resizeCanvasSelection(savedSelection, latest);
        state.layers = nextLayers;
        state.canvasW = latest.w;
        state.canvasH = latest.h;
        state.view.x = baseView.vx + (latest.offX - baseOffX) * baseView.sc;
        state.view.y = baseView.vy + (latest.offY - baseOffY) * baseView.sc;
        state.historyViewCompensationX = (state.historyViewCompensationX || 0) + latest.offX;
        state.historyViewCompensationY = (state.historyViewCompensationY || 0) + latest.offY;
        state.selection = nextSelection;
        state.floating = origFloating ? { ...origFloating, x: origFloating.x - latest.offX, y: origFloating.y - latest.offY } : null;
        canvasResizePreview = null;
        invalidateMaskCaches(); invalidateComposite(); invalidateFill();
        pushHistory();
      });
      updateLayerList(); updateInfo(); renderBase();
      transactionHolder.transaction.commit();
      transactionHolder.transaction = null;
      clearGesture();
    } catch (err) {
      console.error('Canvas resize failed:', err);
      rollback();
      showOperationError('Не удалось изменить размер холста. Предыдущий документ восстановлен.');
    }
  };
  drag(e, applyResizePoint, ({ event }) => {
    if (hasUnappliedDragEndPoint(event, lastDragPoint)) applyResizePoint(event);
    finish();
  }, rollback, resizeCursorForHandle(handle));
}

function resizeModifierFromEvent(e) {
  if (e?.shiftKey) return 'shift';
  if (e?.ctrlKey || e?.metaKey) return 'ctrl';
  return null;
}

function constrainedResizeRect(orig, handle, rawW, rawH, modifier) {
  const horizontal = handle.includes('w') || handle.includes('e');
  const vertical = handle.includes('n') || handle.includes('s');
  const flipW = rawW < 0;
  const flipH = rawH < 0;
  const signW = flipW ? -1 : 1;
  const signH = flipH ? -1 : 1;
  let w = Math.abs(rawW);
  let h = Math.abs(rawH);

  if (modifier === 'shift') {
    const side = Math.max(w, h, 1);
    w = side;
    h = side;
  } else if (modifier === 'ctrl') {
    let scale;
    if (horizontal && vertical) {
      scale = (w * orig.w + h * orig.h) / (orig.w * orig.w + orig.h * orig.h);
    } else if (horizontal) {
      scale = w / orig.w;
    } else {
      scale = h / orig.h;
    }
    scale = Number.isFinite(scale) ? Math.max(1 / Math.max(orig.w, orig.h), scale) : 1;
    w = Math.max(1, orig.w * scale);
    h = Math.max(1, orig.h * scale);
  }

  w = Math.max(1, Math.round(w));
  h = Math.max(1, Math.round(h));

  let x, y;
  if (handle.includes('w')) {
    const anchorX = orig.x + orig.w;
    x = flipW ? anchorX : anchorX - w;
  } else if (handle.includes('e')) {
    const anchorX = orig.x;
    x = anchorX + Math.min(0, signW * w);
  } else {
    x = orig.x + (orig.w - w) / 2;
  }

  if (handle.includes('n')) {
    const anchorY = orig.y + orig.h;
    y = flipH ? anchorY : anchorY - h;
  } else if (handle.includes('s')) {
    const anchorY = orig.y;
    y = anchorY + Math.min(0, signH * h);
  } else {
    y = orig.y + (orig.h - h) / 2;
  }

  return { type: 'rect', x: Math.round(x), y: Math.round(y), w, h };
}

function startSelectionResize(handle, e) {
  const current = state.selection;
  if (!current || current.type !== 'rect' || hasActiveDocumentGesture()) return;
  const transaction = beginDocumentMutation();
  selectionResizeGestureActive = true;
  const orig = { type: 'rect', x: current.x, y: current.y, w: current.w, h: current.h };
  let baseRect = { ...orig };
  let activeHandle = handle;
  let basePointer = evCanvas(e, viewSnap());
  let flippedW = false;
  let flippedH = false;
  let lastClientX = e.clientX;
  let lastClientY = e.clientY;

  const applyResize = ev => {
    if (!Number.isFinite(ev?.clientX) || !Number.isFinite(ev?.clientY)) return;
    const p = evCanvas(ev, viewSnap());
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
    const dx = p.x - basePointer.x, dy = p.y - basePointer.y;
    let left = baseRect.x, top = baseRect.y;
    let right = baseRect.x + baseRect.w, bottom = baseRect.y + baseRect.h;
    if (activeHandle.includes('w')) left += dx;
    if (activeHandle.includes('e')) right += dx;
    if (activeHandle.includes('n')) top += dy;
    if (activeHandle.includes('s')) bottom += dy;
    const rawW = right - left, rawH = bottom - top;
    const modifier = resizeModifierFromEvent(ev);
    const rawNext = modifier ? constrainedResizeRect(baseRect, activeHandle, rawW, rawH, modifier) : {
      type: 'rect', x: Math.round(Math.min(left, right)), y: Math.round(Math.min(top, bottom)),
      w: Math.max(1, Math.round(Math.abs(rawW))), h: Math.max(1, Math.round(Math.abs(rawH))),
    };
    flippedW = rawW < 0;
    flippedH = rawH < 0;
    state.selection = snapGridRect(rawNext);
    lastClientX = ev.clientX;
    lastClientY = ev.clientY;
    lastMouseClient = { clientX: lastClientX, clientY: lastClientY };
    updateInfo(); renderOverlay();
  };

  const rebase = (clientX, clientY) => {
    if (!state.selection || state.selection.type !== 'rect') return;
    baseRect = { ...state.selection };
    if (flippedW) activeHandle = activeHandle.replace(/[we]/, direction => direction === 'w' ? 'e' : 'w');
    if (flippedH) activeHandle = activeHandle.replace(/[ns]/, direction => direction === 'n' ? 's' : 'n');
    flippedW = false;
    flippedH = false;
    basePointer = evCanvas({ clientX, clientY }, viewSnap());
    lastClientX = clientX;
    lastClientY = clientY;
  };

  selectionResizeGestureRebase = rebase;
  lastMouseClient = { clientX: e.clientX, clientY: e.clientY };

  drag(e, applyResize, ({ event }) => {
    if (event && (event.clientX !== lastClientX || event.clientY !== lastClientY)) applyResize(event);
    try {
      clipSelectionToCanvas();
      if (selectionEquals(current, state.selection)) {
        transaction.rollback();
        state.selection = current;
        selectionResizeGestureActive = false;
        selectionResizeGestureRebase = null;
        updateInfo(); renderOverlay();
        return;
      }
      runDocumentMutation(transaction, () => pushHistory());
      updateInfo(); renderOverlay();
      transaction.commit();
      selectionResizeGestureActive = false;
      selectionResizeGestureRebase = null;
    } catch (err) {
      selectionResizeGestureActive = false;
      selectionResizeGestureRebase = null;
      transaction.rollback();
      showOperationError('Не удалось изменить размер выделения. Исходное выделение восстановлено.');
    }
  }, () => {
    selectionResizeGestureActive = false;
    selectionResizeGestureRebase = null;
    transaction.rollback();
    updateInfo(); renderOverlay();
  }, resizeCursorForHandle(handle));
}

let resizedFloatingMaskCache = null;

function nearestMappedSource(outputCoordinate, sourceLength, targetLength) {
  return Math.max(0, Math.min(sourceLength - 1,
    Math.ceil((outputCoordinate + 0.5) * sourceLength / targetLength - 1)));
}

function firstOutputForMappedSource(sourceCoordinate, sourceLength, targetLength) {
  let left = 0;
  let right = targetLength;
  while (left < right) {
    const middle = left + Math.floor((right - left) / 2);
    if (nearestMappedSource(middle, sourceLength, targetLength) >= sourceCoordinate) right = middle;
    else left = middle + 1;
  }
  return left;
}

function mapMaskSpanToNearestRange(start, end, sourceLength, targetLength) {
  return {
    start: firstOutputForMappedSource(start, sourceLength, targetLength),
    end: firstOutputForMappedSource(end, sourceLength, targetLength),
  };
}

function resizeFloatingMaskNearest(mask, targetW, targetH) {
  if (!mask || (!mask.data && mask.sparse !== true)) return null;
  if (mask.w === targetW && mask.h === targetH) return mask;
  const sourceIdentity = maskStorageIdentity(mask);
  const cached = resizedFloatingMaskCache;
  if (cached && cached.sourceIdentity === sourceIdentity && cached.sourceW === mask.w && cached.sourceH === mask.h &&
      cached.targetW === targetW && cached.targetH === targetH) return cached.mask;

  const resized = createPackedMask(targetW, targetH);
  let count = 0;
  if (mask.sparse === true && mask.full === true) {
    count = maskSetRect(resized, 0, 0, targetW, targetH);
    const sourceMask = mask.bounds ? { ...mask, bounds: null } : mask;
    forEachMaskRowSpan(sourceMask, 0, 0, mask.w, mask.h, false, (row, start, end) => {
      const targetY = mapMaskSpanToNearestRange(row, row + 1, mask.h, targetH);
      if (targetY.end <= targetY.start) return;
      const targetX = mapMaskSpanToNearestRange(start, end, mask.w, targetW);
      if (targetX.end <= targetX.start) return;
      count = addMaskCounts(count, maskUpdateRect(resized, targetX.start, targetY.start, targetX.end, targetY.end, 'subtract'));
    });
  } else {
    const sourceMask = mask.bounds ? { ...mask, bounds: null } : mask;
    forEachMaskRowSpan(sourceMask, 0, 0, mask.w, mask.h, true, (row, start, end) => {
      const targetY = mapMaskSpanToNearestRange(row, row + 1, mask.h, targetH);
      if (targetY.end <= targetY.start) return;
      const targetX = mapMaskSpanToNearestRange(start, end, mask.w, targetW);
      if (targetX.end <= targetX.start) return;
      count = addMaskCounts(count, maskSetRect(resized, targetX.start, targetY.start, targetX.end, targetY.end));
    });
  }
  resized.count = count;
  resized.bounds = null;
  getMaskBounds(resized);
  resizedFloatingMaskCache = { sourceIdentity, sourceW: mask.w, sourceH: mask.h, targetW, targetH, mask: resized };
  return resized;
}

function mirrorFloatingMask(mask, flipW, flipH) {
  if (!mask || (!flipW && !flipH)) return mask;
  const mirrored = createPackedMask(mask.w, mask.h);
  if (mask.sparse === true && mask.full === true) maskSetRect(mirrored, 0, 0, mask.w, mask.h);
  const selected = mask.sparse === true && mask.full === true ? false : true;
  forEachMaskRowSpan(mask, 0, 0, mask.w, mask.h, selected, (row, start, end) => {
    const targetY = flipH ? mask.h - 1 - row : row;
    const targetStart = flipW ? mask.w - end : start;
    const targetEnd = flipW ? mask.w - start : end;
    maskSetSpan(mirrored, targetY, targetStart, targetEnd, selected);
  });
  mirrored.count = mask.count;
  mirrored.bounds = null;
  getMaskBounds(mirrored);
  return mirrored;
}

function startFloatingResize(handle, e, pendingResize = null) {
  const origFloating = state.floating;
  if (!origFloating || hasActiveDocumentGesture()) return;
  const transactionHolder = { transaction: pendingResize?.transaction || beginDocumentMutation() };
  floatingResizeGestureActive = true;
  const origCanvas = origFloating.canvas, origMask = origFloating.mask;
  const ow = origFloating.w, oh = origFloating.h, oa = origFloating.angle || 0, oli = origFloating.layerIndex;
  const ocx = origFloating.x + ow / 2, ocy = origFloating.y + oh / 2;
  const cos = Math.cos(oa), sin = Math.sin(oa);
  let anchorLocalX = 0, anchorLocalY = 0;
  if (handle.includes('w')) anchorLocalX = ow / 2; else if (handle.includes('e')) anchorLocalX = -ow / 2;
  if (handle.includes('n')) anchorLocalY = oh / 2; else if (handle.includes('s')) anchorLocalY = -oh / 2;
  const anchorWorldX = ocx + anchorLocalX * cos - anchorLocalY * sin;
  const anchorWorldY = ocy + anchorLocalX * sin + anchorLocalY * cos;
  let basePointer = pendingResize ? { x: pendingResize.startX, y: pendingResize.startY } : evCanvas(e, viewSnap());
  let baseW = ow, baseH = oh;
  let baseSignedW = ow, baseSignedH = oh;
  let latest = { x: origFloating.x, y: origFloating.y, w: ow, h: oh };
  let flipW = false, flipH = false;
  let lastDragPoint = rememberDragPoint(e);
  const clearGesture = () => {
    floatingResizePreview = null;
    floatingResizeGestureActive = false;
    if (floatingTransformGestureRebase === rebase) floatingTransformGestureRebase = null;
  };
  const rollback = () => {
    clearGesture();
    transactionHolder.transaction?.rollback();
    transactionHolder.transaction = null;
    updateInfo(); renderBase(); renderOverlay();
  };
  const applyResizePoint = (p, modifier = null) => {
    const dxW = p.x - basePointer.x, dyW = p.y - basePointer.y;
    const dxL = dxW * cos + dyW * sin, dyL = -dxW * sin + dyW * cos;
    let signedW = handle.includes('w') ? baseSignedW - dxL : handle.includes('e') ? baseSignedW + dxL : baseSignedW;
    let signedH = handle.includes('n') ? baseSignedH - dyL : handle.includes('s') ? baseSignedH + dyL : baseSignedH;
    flipW = signedW < 0;
    flipH = signedH < 0;
    let newW = Math.max(1, Math.abs(signedW));
    let newH = Math.max(1, Math.abs(signedH));
    if (modifier === 'shift') {
      const side = Math.max(newW, newH, 1);
      newW = side; newH = side;
    } else if (modifier === 'ctrl') {
      const horizontal = handle.includes('e') || handle.includes('w');
      const vertical = handle.includes('n') || handle.includes('s');
      let scale;
      if (horizontal && vertical) scale = (newW * baseW + newH * baseH) / (baseW * baseW + baseH * baseH);
      else if (horizontal) scale = newW / baseW;
      else scale = newH / baseH;
      scale = Number.isFinite(scale) ? Math.max(1 / Math.max(baseW, baseH), scale) : 1;
      newW = baseW * scale;
      newH = baseH * scale;
    }
    newW = Math.max(1, Math.round(newW));
    newH = Math.max(1, Math.round(newH));
    if (!Number.isSafeInteger(newW) || !Number.isSafeInteger(newH)) throw new RangeError('Размер преобразования слишком велик для точной координатной арифметики.');
    let newAnchorLocalX = 0, newAnchorLocalY = 0;
    if (handle.includes('w')) newAnchorLocalX = (flipW ? -1 : 1) * newW / 2;
    else if (handle.includes('e')) newAnchorLocalX = (flipW ? 1 : -1) * newW / 2;
    if (handle.includes('n')) newAnchorLocalY = (flipH ? -1 : 1) * newH / 2;
    else if (handle.includes('s')) newAnchorLocalY = (flipH ? 1 : -1) * newH / 2;
    const newCx = anchorWorldX - (newAnchorLocalX * cos - newAnchorLocalY * sin);
    const newCy = anchorWorldY - (newAnchorLocalX * sin + newAnchorLocalY * cos);
    latest = snapGridRect({ x: Math.round(newCx - newW / 2), y: Math.round(newCy - newH / 2), w: newW, h: newH });
    newW = latest.w;
    newH = latest.h;
    floatingResizePreview = { canvas: origCanvas, w: newW, h: newH, flipW, flipH };
    state.floating = { ...origFloating, ...latest, angle: oa, layerIndex: oli, canvas: origCanvas, mask: origMask };
    state.selection = { type: 'rect', x: latest.x, y: latest.y, w: newW, h: newH };
    updateInfo(); renderBase(); renderOverlay();
  };
  const applyResizeEvent = ev => {
    if (!Number.isFinite(ev?.clientX) || !Number.isFinite(ev?.clientY)) return;
    const pointer = evCanvas(ev, viewSnap());
    if (!Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) return;
    applyResizePoint(pointer, resizeModifierFromEvent(ev));
    lastDragPoint = rememberDragPoint(ev);
    lastMouseClient = { clientX: ev.clientX, clientY: ev.clientY };
  };
  const rebase = (clientX, clientY) => {
    const pointer = evCanvas({ clientX, clientY }, viewSnap());
    if (!Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) return;
    basePointer = pointer;
    baseW = latest.w;
    baseH = latest.h;
    baseSignedW = flipW ? -baseW : baseW;
    baseSignedH = flipH ? -baseH : baseH;
  };
  floatingTransformGestureRebase = rebase;
  const finish = ({ event } = {}) => {
    if (hasUnappliedDragEndPoint(event, lastDragPoint)) applyResizeEvent(event);
    const changed = latest.x !== origFloating.x || latest.y !== origFloating.y || latest.w !== ow || latest.h !== oh || flipW || flipH;
    if (!changed) { rollback(); return; }
    try {
      runDocumentMutation(transactionHolder.transaction, () => {
        const nc = createLayerSurface(latest.w, latest.h), ctx = nc.getContext('2d');
        if (!ctx) throw new Error('Не удалось создать преобразуемое изображение.');
        ctx.imageSmoothingEnabled = false;
        ctx.save();
        if (flipW || flipH) {
          ctx.translate(flipW ? latest.w : 0, flipH ? latest.h : 0);
          ctx.scale(flipW ? -1 : 1, flipH ? -1 : 1);
        }
        drawLayerSurface(ctx, origCanvas, 0, 0, ow, oh, 0, 0, latest.w, latest.h);
        ctx.restore();
        const resizedMask = resizeFloatingMaskNearest(origMask, latest.w, latest.h);
        const finalMask = mirrorFloatingMask(resizedMask, flipW, flipH);
        state.floating = { ...latest, canvas: nc, angle: oa, layerIndex: oli, mask: finalMask };
        state.selection = { type: 'rect', ...latest };
        floatingResizePreview = null;
        pushHistory();
      });
      updateInfo(); renderBase(); renderOverlay();
      transactionHolder.transaction.commit();
      clearGesture();
    } catch (err) {
      console.error('Floating resize failed:', err);
      rollback(); updateHistoryButtons();
      showOperationError('Не удалось изменить размер выделения. Исходное выделение восстановлено.');
    }
  };
  drag(e, applyResizeEvent, finish, rollback, resizeCursorForHandle(handle, oa));
  if (pendingResize) {
    const pendingModifierChanged = pendingResize.shiftKey !== !!pendingResize.event?.shiftKey ||
      pendingResize.ctrlKey !== !!pendingResize.event?.ctrlKey || pendingResize.metaKey !== !!pendingResize.event?.metaKey;
    if (pendingResize.currentX !== pendingResize.startX || pendingResize.currentY !== pendingResize.startY || pendingModifierChanged) {
      applyResizePoint({ x: pendingResize.currentX, y: pendingResize.currentY }, pendingResize.shiftKey ? 'shift' : pendingResize.ctrlKey || pendingResize.metaKey ? 'ctrl' : null);
    }
    if (pendingResize.released) {
      const completionEvent = new PointerEvent('pointerup', {
        bubbles: false, pointerId: pendingResize.pid, pointerType: 'mouse', isPrimary: true,
        button: pendingResize.button ?? 0, buttons: 0,
        clientX: pendingResize.releaseClientX,
        clientY: pendingResize.releaseClientY,
        shiftKey: pendingResize.releaseShiftKey,
        ctrlKey: pendingResize.releaseCtrlKey,
        metaKey: pendingResize.releaseMetaKey,
      });
      lastDragPoint = rememberDragPoint(completionEvent);
      lastMouseClient = { clientX: completionEvent.clientX, clientY: completionEvent.clientY };
      window.dispatchEvent(completionEvent);
      try { viewCanvas.releasePointerCapture(pendingResize.pid); } catch (_) {}
    }
  }
}

function snapFloatingRotationAngle(angle, shiftKey = false) {
  const step = shiftKey ? Math.PI / 4 : isGridSnapActive() ? Math.PI / 12 : 0;
  return step > 0 ? Math.round(angle / step) * step : angle;
}

function startFloatingRotate(e, pendingRotation = null) {
  const f = state.floating;
  if (!f || (hasActiveDocumentGesture() && !pendingRotation?.transaction)) return;
  const transaction = pendingRotation?.transaction || beginDocumentMutation();
  floatingRotateGestureActive = true;
  const origFloating = f;
  const cx = f.x + f.w / 2, cy = f.y + f.h / 2;
  const startPointer = pendingRotation
    ? { x: pendingRotation.currentX, y: pendingRotation.currentY }
    : evCanvas(e, viewSnap());
  let startAngle = Math.atan2(startPointer.y - cy, startPointer.x - cx);
  const origAngle = f.angle || 0;
  let baseAngle = origAngle;
  let lastDragPoint = rememberDragPoint(e);
  if (pendingRotation) {
    const initialPointerAngle = Math.atan2(pendingRotation.startY - cy, pendingRotation.startX - cx);
    baseAngle += startAngle - initialPointerAngle;
    baseAngle = snapFloatingRotationAngle(baseAngle, pendingRotation.released ? pendingRotation.releaseShiftKey : pendingRotation.shiftKey);
    if (baseAngle !== origAngle) state.floating = { ...f, angle: baseAngle };
  }
  const clearGesture = () => {
    floatingRotateGestureActive = false;
    if (floatingTransformGestureRebase === rebase) floatingTransformGestureRebase = null;
  };
  const rebase = (clientX, clientY) => {
    const pointer = evCanvas({ clientX, clientY }, viewSnap());
    if (!Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) return;
    startAngle = Math.atan2(pointer.y - cy, pointer.x - cx);
    baseAngle = state.floating?.angle ?? baseAngle;
  };
  floatingTransformGestureRebase = rebase;
  const applyRotationEvent = ev => {
    if (!Number.isFinite(ev?.clientX) || !Number.isFinite(ev?.clientY) || !state.floating) return;
    const p = evCanvas(ev, viewSnap());
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
    let angle = baseAngle + Math.atan2(p.y - cy, p.x - cx) - startAngle;
    angle = snapFloatingRotationAngle(angle, ev.shiftKey);
    state.floating = { ...state.floating, angle };
    lastDragPoint = rememberDragPoint(ev);
    lastMouseClient = { clientX: ev.clientX, clientY: ev.clientY };
    renderBase();
  };
  if (pendingRotation?.released) {
    lastDragPoint = rememberDragPoint({
      clientX: pendingRotation.releaseClientX,
      clientY: pendingRotation.releaseClientY,
      shiftKey: pendingRotation.releaseShiftKey,
      ctrlKey: pendingRotation.releaseCtrlKey,
      metaKey: pendingRotation.releaseMetaKey,
    });
    if (lastDragPoint) lastMouseClient = { clientX: lastDragPoint.clientX, clientY: lastDragPoint.clientY };
  }
  const finish = ({ event } = {}) => {
    if (hasUnappliedDragEndPoint(event, lastDragPoint)) applyRotationEvent(event);
    const finalAngle = state.floating?.angle ?? origAngle;
    const angleDelta = Math.atan2(Math.sin(finalAngle - origAngle), Math.cos(finalAngle - origAngle));
    if (Math.abs(angleDelta) < 1e-9) { clearGesture(); transaction.rollback(); return; }
    try {
      runDocumentMutation(transaction, () => pushHistory());
      transaction.commit();
      clearGesture();
    } catch (err) {
      clearGesture();
      transaction.rollback();
      showOperationError('Не удалось повернуть выделение. Исходное положение восстановлено.');
    }
  };
  drag(e, applyRotationEvent, finish, () => {
    clearGesture();
    state.floating = origFloating;
    transaction.rollback();
    renderBase(); updateInfo();
  }, 'crosshair');
}

function isInFloating(cx, cy) {
  const f = state.floating;
  if (!f) return false;
  if (!f.angle) return cx >= f.x && cx < f.x + f.w && cy >= f.y && cy < f.y + f.h;
  const dx = cx - (f.x + f.w / 2), dy = cy - (f.y + f.h / 2);
  const cos = Math.cos(f.angle), sin = Math.sin(f.angle);
  const rx = dx * cos + dy * sin, ry = -dx * sin + dy * cos;
  return rx >= -f.w / 2 && rx < f.w / 2 && ry >= -f.h / 2 && ry < f.h / 2;
}

function formatPixelArea(width, height) {
  const w = Math.round(width), h = Math.round(height);
  return (BigInt(w) * BigInt(h)).toString();
}

function updateInfo() {
  const drawingShape = typeof getRectangleGestureShape === 'function' ? getRectangleGestureShape() : null;
  const s = selecting?.preview?.w > 0 || selecting?.preview?.h > 0 ? selecting.preview : state.selection;
  if (drawingShape) {
    const w = Math.round(drawingShape.w), h = Math.round(drawingShape.h);
    $('#infoSize').textContent = `${w} × ${h} = ${formatPixelArea(w, h)}`;
  } else if (s?.type === 'mask') $('#infoSize').textContent = String(s.count);
  else if (s?.type === 'rect') {
    const w = Math.round(s.w), h = Math.round(s.h);
    $('#infoSize').textContent = `${w} × ${h} = ${formatPixelArea(w, h)}`;
  } else {
    const w = canvasResizePreview?.w ?? state.canvasW;
    const h = canvasResizePreview?.h ?? state.canvasH;
    $('#infoSize').textContent = `${w} × ${h} = ${formatPixelArea(w, h)}`;
  }
  const percent = state.view.scale * 100;
  const zoomDisplay = $('#zoomDisplay');
  const zoomText = (percent >= 0.01 && percent < 100000 ? Number(percent.toPrecision(5)).toString() : Number(percent.toPrecision(4)).toString()) + '%';
  zoomDisplay.textContent = zoomText;
  const zoomLabel = `Масштаб холста: ${zoomText}`;
  const zoomTooltip = `${zoomLabel}. Щёлкните, нажмите Enter или Пробел, чтобы изменить.`;
  zoomDisplay.dataset.tooltip = zoomTooltip;
  zoomDisplay.title = zoomTooltip;
  zoomDisplay.setAttribute('aria-label', zoomLabel);
  zoomDisplay.setAttribute('aria-description', 'Щёлкните, нажмите Enter или Пробел, чтобы ввести масштаб в процентах. Enter применяет значение; Escape отменяет ввод.');
  zoomDisplay.setAttribute('aria-keyshortcuts', 'Enter Space');
}

let lastCursorModifiers = { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false };

function updateCursor(event = null) {
  if (event && typeof event === 'object') {
    lastCursorModifiers = {
      shiftKey: !!event.shiftKey,
      altKey: !!event.altKey,
      ctrlKey: !!event.ctrlKey,
      metaKey: !!event.metaKey,
    };
  }
  const t = state.tool;
  if (activePointerDragCursor) {
    viewCanvas.style.cursor = activePointerDragCursor;
  } else if (panning) {
    viewCanvas.style.cursor = 'grabbing';
  } else if (movingFloating) {
    viewCanvas.style.cursor = 'grabbing';
  } else if (selectionLiftPending) {
    viewCanvas.style.cursor = 'grabbing';
  } else {
    const brushPositionKnown = !!lastMouseClient &&
      Number.isFinite(lastMouseClient.clientX) && Number.isFinite(lastMouseClient.clientY);
    let cursor = t === 'select' || t === 'wand' || t === 'colors' || t === 'rectangle' ? 'crosshair'
      : t === 'stylus' ? (brushPositionKnown ? 'none' : 'default')
      : t === 'text' ? 'text' : 'default';
    if (lastMouseClient && (t === 'arrow' || t === 'select')) {
      const sx = lastMouseClient.clientX - viewCanvasRect.left;
      const sy = lastMouseClient.clientY - viewCanvasRect.top;
      const canvasHandle = t === 'arrow' ? hitCanvasHandle(sx, sy) : null;
      const selectionHandle = hitSelHandle(sx, sy);
      const selectionModeModifier = t === 'select' && (lastCursorModifiers.ctrlKey || lastCursorModifiers.metaKey || lastCursorModifiers.altKey);
      const selectionGestureActive = t === 'select' && typeof selecting !== 'undefined' && !!selecting;
      if (t === 'arrow') {
        if (lastCursorModifiers.altKey && canvasHandle) cursor = resizeCursorForHandle(canvasHandle);
        else if (selectionHandle) cursor = resizeCursorForHandle(selectionHandle, state.floating?.angle || 0);
        else if (canvasHandle) cursor = resizeCursorForHandle(canvasHandle);
        else {
          const point = scrToCanvas(sx, sy);
          const overMovableObject = state.floating
            ? isInFloating(point.x, point.y)
            : !!state.selection && isInSelection(point.x, point.y);
          if (overMovableObject) cursor = 'grab';
        }
      } else if (!selectionModeModifier && !selectionGestureActive && selectionHandle) {
        cursor = resizeCursorForHandle(selectionHandle);
      }
    }
    viewCanvas.style.cursor = cursor;
  }
  if (t === 'stylus' && !panning && lastMouseClient &&
      Number.isFinite(lastMouseClient.clientX) && Number.isFinite(lastMouseClient.clientY)) {
    updateBrushCursor(lastMouseClient);
  } else {
    $('#brushCursor').style.display = 'none';
  }
}

document.addEventListener('keydown', event => {
  if (event.key === 'Shift' || event.key === 'Alt' || event.key === 'Control' || event.key === 'Meta') updateCursor(event);
}, true);

document.addEventListener('keyup', event => {
  if (event.key === 'Shift' || event.key === 'Alt' || event.key === 'Control' || event.key === 'Meta') updateCursor(event);
}, true);

window.addEventListener('blur', () => {
  lastCursorModifiers = { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false };
  updateCursor();
});

function updateBrushCursor(e) {
  const bc = $('#brushCursor');
  if (state.tool !== 'stylus' || !e || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY) ||
      !Number.isFinite(state.view.scale) || state.view.scale <= 0) {
    bc.style.display = 'none';
    return;
  }
  const r = viewCanvasRect;
  const cx = (e.clientX - r.left - state.view.x) / state.view.scale;
  const cy = (e.clientY - r.top - state.view.y) / state.view.scale;
  const sz = Math.max(1, state.stylusSize), half = Math.floor(sz / 2);
  const snappedCenter = snapGridPointToCanvas({ x: cx, y: cy });
  const centerCanvasX = Math.floor(snappedCenter.x) - half + sz / 2;
  const centerCanvasY = Math.floor(snappedCenter.y) - half + sz / 2;
  const centerScreenX = r.left + state.view.x + centerCanvasX * state.view.scale;
  const centerScreenY = r.top + state.view.y + centerCanvasY * state.view.scale;
  const screenSize = sz * state.view.scale;
  const pointIndicator = screenSize < 2;
  const displaySize = pointIndicator ? 2 : screenSize;
  bc.classList.toggle('point-indicator', pointIndicator);
  bc.style.display = 'block';
  Object.assign(bc.style, {
    left: (pointIndicator ? Math.round(centerScreenX - 1) : centerScreenX - displaySize / 2) + 'px',
    top: (pointIndicator ? Math.round(centerScreenY - 1) : centerScreenY - displaySize / 2) + 'px',
    width: displaySize + 'px',
    height: displaySize + 'px',
  });
}

function refreshBrushCursor() {
  if (!lastMouseClient) return;
  updateBrushCursor(lastMouseClient);
}
