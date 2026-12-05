'use strict';

function isCanvasWorkspaceEvent(event) {
  const path = event.composedPath();
  if (path.some(node => node?.id === 'tfLayer' || node?.classList?.contains('tfOverlay') || node?.classList?.contains('tfHandle'))) return true;
  if (path.some(node => node?.nodeType === 1 && node.matches?.(PANEL))) return false;
  if (path.some(node => node?.nodeType === 1 && node.matches?.('input,textarea,select,button,[contenteditable="true"],[contenteditable="plaintext-only"],[role="dialog"]'))) return false;
  if (path.includes(viewCanvas) || path.includes(overlayCanvas)) return true;
  const rect = viewCanvas.getBoundingClientRect();
  return event.clientX >= rect.left && event.clientX < rect.right &&
    event.clientY >= rect.top && event.clientY < rect.bottom;
}

let canvasSetupPointerGuard = null;
let canvasSetupReturnFocusCandidate = null;

function guardCanvasSetupClickThrough(clientX, clientY) {
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
  canvasSetupPointerGuard = { x: clientX, y: clientY, expiresAt: performance.now() + 500 };
}

document.addEventListener('pointerdown', event => {
  const guard = canvasSetupPointerGuard;
  if (!guard) return;
  canvasSetupPointerGuard = null;
  if (performance.now() > guard.expiresAt || event.pointerType !== 'mouse' || event.button !== 0 ||
      Math.abs(event.clientX - guard.x) > 8 || Math.abs(event.clientY - guard.y) > 8 ||
      !isCanvasWorkspaceEvent(event)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
}, true);

document.addEventListener('contextmenu', event => {
  if (!isCanvasWorkspaceEvent(event)) return;
  event.preventDefault();
  event.stopPropagation();
}, true);

function isUsableViewTransform(scale, x, y, width = state.canvasW, height = state.canvasH) {
  if (![scale, x, y, width, height].every(Number.isFinite) || scale <= 0 || width <= 0 || height <= 0) return false;
  const scaledWidth = width * scale;
  const scaledHeight = height * scale;
  const right = x + scaledWidth;
  const bottom = y + scaledHeight;
  const screenWidth = Math.max(1, Number.isFinite(viewW) ? viewW : 0, Number.isFinite(viewCanvasRect?.width) ? viewCanvasRect.width : 0);
  const screenHeight = Math.max(1, Number.isFinite(viewH) ? viewH : 0, Number.isFinite(viewCanvasRect?.height) ? viewCanvasRect.height : 0);
  const inverseCoordinates = [
    (0 - x) / scale,
    (screenWidth - x) / scale,
    (0 - y) / scale,
    (screenHeight - y) / scale,
  ];
  return [scaledWidth, scaledHeight, right, bottom, x * DPRX, y * DPRY, right * DPRX, bottom * DPRY,
    ...inverseCoordinates].every(Number.isFinite);
}

function rebasePanning(clientX = null, clientY = null) {
  if (!panning) return false;
  const x = Number.isFinite(clientX) ? clientX : panning.x;
  const y = Number.isFinite(clientY) ? clientY : panning.y;
  panning.x = x;
  panning.y = y;
  panning.vx = state.view.x;
  panning.vy = state.view.y;
  panning.cancelVx = state.view.x;
  panning.cancelVy = state.view.y;
  return true;
}

function rebaseActiveViewGestures(clientX = null, clientY = null) {
  const x = Number.isFinite(clientX) ? clientX : lastMouseClient?.clientX;
  const y = Number.isFinite(clientY) ? clientY : lastMouseClient?.clientY;
  rebasePanning(x, y);
  rebaseCanvasResizeGesture(x, y);
  rebaseFloatingTransformGesture(x, y);
  rebaseSelectionResizeGesture(x, y);
}

function updatePanningPosition(clientX, clientY) {
  if (!panning || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return false;
  const dx = clientX - panning.x;
  const dy = clientY - panning.y;
  if (dx === 0 && dy === 0) return false;
  state.view.x += dx;
  state.view.y += dy;
  panning.x = clientX;
  panning.y = clientY;
  panning.vx = state.view.x;
  panning.vy = state.view.y;
  lastMouseClient = { clientX, clientY };
  if (state.textField) applyTextFieldDOM(state.textField);
  renderBase();
  return true;
}

function finishPanning(clientX = null, clientY = null) {
  if (!panning) return false;
  if (Number.isFinite(clientX) && Number.isFinite(clientY)) updatePanningPosition(clientX, clientY);
  panning = null;
  updateCursor();
  return true;
}

window.addEventListener('mouseup', event => {
  if (panning?.pointerType === 'mouse' && event.button === panning.button) {
    finishPanning(event.clientX, event.clientY);
  }
  const pending = selectionLiftPending;
  if (pending?.pointerType === 'mouse' && event.button === pending.button) {
    releaseSelectionLiftPending(pending, event);
  }
  const activeMove = movingFloating;
  if (activeMove?.pointerType === 'mouse' && event.button === activeMove.button) {
    finishMovingFloating(event);
  }
  finishRectSelectionGesture(event);
}, true);

document.addEventListener('wheel', e => {
  if (onPanel(e.target)) return;
  e.preventDefault();
  lastMouseClient = { clientX: e.clientX, clientY: e.clientY };
  refreshCanvasRect();
  const r = viewCanvasRect;
  const sx = e.clientX - r.left, sy = e.clientY - r.top;
  const cx = (sx - state.view.x) / state.view.scale, cy = (sy - state.view.y) / state.view.scale;
  const exponent = Math.log(state.view.scale) - e.deltaY * 0.0015;
  const nextScale = Math.exp(exponent);
  if (!Number.isFinite(nextScale) || nextScale <= 0) return;
  const nextX = sx - cx * nextScale;
  const nextY = sy - cy * nextScale;
  if (!Number.isFinite(nextX) || !Number.isFinite(nextY) || !isUsableViewTransform(nextScale, nextX, nextY)) return;
  state.view.scale = nextScale;
  state.view.x = nextX;
  state.view.y = nextY;
  rebaseActiveViewGestures(e.clientX, e.clientY);
  if (state.textField) {
    rebaseTextGeometryDrag(e.clientX, e.clientY);
    applyTextFieldDOM(state.textField);
  }
  updateBrushCursor(e);
  updateInfo(); renderBase();
}, { passive: false });

function isPaletteInteractionTarget(target) {
  return !!target?.closest?.('#palettePanel,[data-act="togglePalette"],#multiplierInput');
}

function isGridInteractionTarget(target) {
  return !!target?.closest?.('[data-act="toggleGrid"],#gridSizeInput');
}

document.addEventListener('pointerdown', e => {
  if (e.target?.closest?.('#topPanel [data-act="saveProject"]')) {
    const active = document.activeElement;
    if (active?.matches?.('#layerList input')) documentSaveReturnFocusCandidate = active;
    else if (state.textField?.el?.contains(active)) documentSaveReturnFocusCandidate = state.textField.el;
  }
  if (!state.textField) return;
  if (e.button === 1) return;
  const tf = state.textField, t = e.target;
  if (tf.el.contains(t) || t.closest?.('.tfHandle')) return;
  if (onPanel(t)) {
    if (isPaletteInteractionTarget(t)) {
      if (document.activeElement === tf.el && t.closest?.('#swapColors,[data-act="togglePalette"]')) e.preventDefault();
      return;
    }
    if (isGridInteractionTarget(t)) {
      if (document.activeElement === tf.el && t.closest?.('[data-act="toggleGrid"]')) e.preventDefault();
      return;
    }
    if (t.closest('[data-act="new"]')) {
      canvasSetupReturnFocusCandidate = tf.el.isConnected && tf.el.contains(document.activeElement) ? tf.el : null;
      return;
    }
    if (t.closest('[data-act="open"]')) {
      rememberDocumentOpenReturnFocus(tf.el.isConnected && tf.el.contains(document.activeElement) ? tf.el : null);
      return;
    }
    if (t.closest('[data-act="save"],[data-act="saveProject"]')) {
      if (tf.el.isConnected && tf.el.contains(document.activeElement)) documentSaveReturnFocusCandidate = tf.el;
      return;
    }
    if (t.closest('[data-act="undo"],[data-act="redo"]')) {
      e.preventDefault();
      return;
    }
    if (t.closest('#extraGroup,#layersPanel,#fontsPanel,#canvasSetupPanel,#canvasSetupBackdrop')) return;
    if (rasterizeTextField(tf, false, { allowAsync: false }) === false) { e.preventDefault(); e.stopImmediatePropagation(); }
    return;
  }
  if (shouldShowSelHandles()) {
    const r = viewCanvasRect;
    if (hitSelHandle(e.clientX - r.left, e.clientY - r.top)) {
      if (rasterizeTextField(tf, false, { allowAsync: false }) === false) { e.preventDefault(); e.stopImmediatePropagation(); }
      return;
    }
  }
  e.stopPropagation();
  if (rasterizeTextField(tf, e.button === 2, { allowAsync: false }) === false) { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);

document.addEventListener('pointerdown', e => {
  if (!savingProject) return;
  if (e.target?.closest?.('#saveProgressCancel')) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);

document.addEventListener('keydown', e => {
  if (!savingProject) return;
  if (e.target?.closest?.('#saveProgressCancel') && (e.key === 'Enter' || e.key === ' ')) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);

document.addEventListener('pointerdown', e => {
  if (savingProject || e.button === 1) return;
  const t = e.target;
  if (isPaletteInteractionTarget(t) || isGridInteractionTarget(t)) return;
  if (t.closest?.('[data-act="new"],[data-act="save"],#canvasSetupPanel,#canvasSetupBackdrop')) return;
  if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return;
  if (t.closest?.('.tfHandle')) return;
  if (state.textField?.el?.contains(t)) return;
  if (state.textField && state.tool === 'text' && (t.closest?.('#extraGroup') || t.closest?.('#fontsPanel'))) return;
  const a = document.activeElement;
  if (a && a !== document.body && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable)) a.blur();
}, true);

document.addEventListener('pointerdown', e => {
  if (!renaming || renaming.input.contains(e.target) || e.target?.closest?.('#topPanel [data-act="saveProject"]')) return;
  renaming.finish(e.button !== 2);
}, true);

function releaseDrawingContext(active) {
  if (!active?.contextSaved) return;
  active.contextSaved = false;
  try { active.ctx.restore(); } catch (_) {}
}

function finishDrawingOperation(active) {
  if (drawing !== active || active.cancelled || active.finished || active.processing || active.queueIndex < active.queue.length) return;
  active.finished = true;
  let changed = false;
  for (const tile of active.tiles.values()) {
    const current = active.ctx.getImageData(tile.x, tile.y, tile.w, tile.h).data;
    const previous = tile.before;
    if (previous?.kind === 'solid') {
      const color = previous.solidColor;
      for (let index = 0; index < current.length; index += 4) {
        if (current[index] !== color[0] || current[index + 1] !== color[1] ||
            current[index + 2] !== color[2] || current[index + 3] !== color[3]) {
          changed = true;
          break;
        }
      }
    } else if (previous?.kind === 'empty') {
      for (let index = 0; index < current.length; index++) {
        if (current[index] !== 0) {
          changed = true;
          break;
        }
      }
    } else {
      const beforePixels = previous?.kind === 'pixels' ? previous.data : previous?.data || previous;
      for (let index = 0; index < current.length; index++) {
        if (current[index] !== beforePixels[index]) {
          changed = true;
          break;
        }
      }
    }
    if (changed) break;
  }
  try {
    releaseDrawingContext(active);
    if (changed) runDocumentMutation(active.transaction, () => pushHistory());
    if (changed) active.transaction.commit();
    else active.transaction.rollback();
    drawing = null;
  } catch (error) {
    abortDrawingOperation(error, active);
  }
}

function drawingPointSegmentDistanceSquared(point, start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) {
    const px = point.x - start.x;
    const py = point.y - start.y;
    return px * px + py * py;
  }
  const projection = clamp(((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared, 0, 1);
  const px = point.x - (start.x + projection * dx);
  const py = point.y - (start.y + projection * dy);
  return px * px + py * py;
}

function simplifyDrawingPolyline(points, anchor, tolerance = 0.125) {
  if (!Array.isArray(points) || points.length < 2) return points ? points.slice() : [];
  const toleranceSquared = Math.max(0, tolerance) ** 2;
  const keep = new Uint8Array(points.length);
  const pendingRanges = [[-1, points.length - 1]];
  keep[points.length - 1] = 1;
  while (pendingRanges.length) {
    const [startIndex, endIndex] = pendingRanges.pop();
    const start = startIndex < 0 ? anchor : points[startIndex];
    const end = points[endIndex];
    let farthestIndex = -1;
    let farthestDistance = toleranceSquared;
    for (let index = startIndex + 1; index < endIndex; index++) {
      const distance = drawingPointSegmentDistanceSquared(points[index], start, end);
      if (distance > farthestDistance) {
        farthestDistance = distance;
        farthestIndex = index;
      }
    }
    if (farthestIndex >= 0) {
      keep[farthestIndex] = 1;
      pendingRanges.push([farthestIndex, endIndex], [startIndex, farthestIndex]);
    }
  }
  const simplified = [];
  for (let index = 0; index < points.length; index++) if (keep[index]) simplified.push(points[index]);
  return simplified;
}

function collectBrushStampCoverage(active, points, anchor) {
  const coverage = new Set();
  const size = Number.isFinite(active.size) ? Math.max(1, Math.floor(active.size)) : 1;
  const half = Math.floor(size / 2);
  let x0 = anchor.x;
  let y0 = anchor.y;
  for (const point of points) {
    const segment = getStrokeSegmentRect(active, x0, y0, point.x, point.y, size);
    if (segment) {
      for (let index = 0; index <= segment.steps; index++) {
        const ratio = index / segment.steps;
        const x = Math.floor(segment.ax + (segment.bx - segment.ax) * ratio) - half;
        const y = Math.floor(segment.ay + (segment.by - segment.ay) * ratio) - half;
        coverage.add(`${x}:${y}`);
      }
    }
    x0 = point.x;
    y0 = point.y;
  }
  return coverage;
}

function brushStampCoverageEquals(active, original, candidate, anchor) {
  const expected = collectBrushStampCoverage(active, original, anchor);
  const actual = collectBrushStampCoverage(active, candidate, anchor);
  if (expected.size !== actual.size) return false;
  for (const key of expected) if (!actual.has(key)) return false;
  return true;
}

function compactBrushStampCellRuns(points, size) {
  if (!Array.isArray(points) || points.length < 2) return points ? points.slice() : [];
  const half = Math.floor((Number.isFinite(size) ? Math.max(1, Math.floor(size)) : 1) / 2);
  const compacted = [];
  let runStart = 0;
  let cellX = Math.floor(points[0].x) - half;
  let cellY = Math.floor(points[0].y) - half;
  for (let index = 1; index <= points.length; index++) {
    const next = index < points.length ? points[index] : null;
    const nextX = next ? Math.floor(next.x) - half : NaN;
    const nextY = next ? Math.floor(next.y) - half : NaN;
    if (next && nextX === cellX && nextY === cellY) continue;
    compacted.push(points[runStart]);
    if (index - 1 > runStart) compacted.push(points[index - 1]);
    if (next) {
      runStart = index;
      cellX = nextX;
      cellY = nextY;
    }
  }
  return compacted;
}

function compactDrawingQueue(active) {
  const pendingCount = active.queue.length - active.queueIndex;
  if (pendingCount < (active.nextQueueCompactionAt || 1024)) return;
  let anchor = active.queueIndex > 0
    ? active.queue[active.queueIndex - 1]
    : { x: active.lastX, y: active.lastY };
  const compacted = [];
  const chunkSize = 512;
  for (let offset = active.queueIndex; offset < active.queue.length; offset += chunkSize) {
    const chunk = active.queue.slice(offset, Math.min(active.queue.length, offset + chunkSize));
    const simplified = simplifyDrawingPolyline(chunk, anchor, 0.125);
    let safePoints = simplified;
    if (simplified.length < chunk.length && !brushStampCoverageEquals(active, chunk, simplified, anchor)) {
      const cellRuns = compactBrushStampCellRuns(chunk, active.size);
      safePoints = brushStampCoverageEquals(active, chunk, cellRuns, anchor) ? cellRuns : chunk;
    }
    compacted.push(...safePoints);
    anchor = chunk[chunk.length - 1];
  }
  active.queue = active.queue.slice(0, active.queueIndex).concat(compacted);
  active.nextQueueCompactionAt = compacted.length < pendingCount
    ? Math.max(1024, compacted.length * 2)
    : pendingCount + 1024;
}

async function processDrawingQueue(active) {
  if (active.processing || active.cancelled || drawing !== active) return;
  active.processing = true;
  try {
    while (active.queueIndex < active.queue.length && !active.cancelled) {
      const batchEnd = Math.min(active.queue.length, active.queueIndex + 64);
      const points = active.queue.slice(active.queueIndex, batchEnd);
      active.queueIndex = batchEnd;
      const lastPoint = points[points.length - 1];
      await strokePolylineTiledAsync(active, points, active.lastX, active.lastY, active.size, invalidateCompositeRect);
      if (active.cancelled || drawing !== active) break;
      active.lastX = lastPoint.x;
      active.lastY = lastPoint.y;
      if (active.queueIndex >= 256) {
        active.queue = active.queue.slice(active.queueIndex);
        active.queueIndex = 0;
      }
    }
  } catch (error) {
    if (drawing === active && !active.cancelled) abortDrawingOperation(error, active);
  } finally {
    active.processing = false;
    if (drawing !== active || active.cancelled) return;
    if (active.queueIndex < active.queue.length) {
      void processDrawingQueue(active);
      return;
    }
    active.queue.length = 0;
    active.queueIndex = 0;
    if (active.endRequested) finishDrawingOperation(active);
  }
}

function queueDrawingPoints(active, points) {
  if (!active || active.cancelled || active.endRequested || drawing !== active) return;
  for (const point of points) {
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) continue;
    const previous = active.queue.length > active.queueIndex
      ? active.queue[active.queue.length - 1]
      : { x: active.queuedX, y: active.queuedY };
    if (previous.x === point.x && previous.y === point.y) continue;
    active.queue.push({ x: point.x, y: point.y });
    active.queuedX = point.x;
    active.queuedY = point.y;
  }
  compactDrawingQueue(active);
  if (!active.processing && active.queueIndex < active.queue.length) void processDrawingQueue(active);
}

function cancelDrawingOperation(expected = drawing) {
  const active = expected;
  if (!active || drawing !== active) return false;
  active.endRequested = true;
  active.queue.length = 0;
  active.queueIndex = 0;
  let restored = false;
  releaseDrawingContext(active);
  try { restored = restoreDrawingTiles(active) !== false; }
  catch (error) { console.error('Не удалось полностью откатить штрих:', error); }
  try { viewCanvas.releasePointerCapture(active.pid); } catch (_) {}
  drawing = null;
  invalidateComposite();
  if (!restored && !documentRecoveryRequired) {
    showOperationError('Не удалось полностью восстановить изображение после отмены штриха. Сохраните доступную версию проекта и перезагрузите редактор.');
  }
  return restored;
}

function abortDrawingOperation(err, expected = drawing) {
  const active = expected;
  if (!active || drawing !== active) return;
  const restored = cancelDrawingOperation(active);
  console.error('Штрих отменён после ошибки записи:', err);
  if (restored) showOperationError('Не удалось завершить рисование из-за ошибки обработки пикселей. Штрих отменён, исходное изображение восстановлено.');
}

function requestFinishDrawingOperation(active, point = null) {
  if (!active || drawing !== active || active.cancelled || active.finished || active.endRequested) return false;
  if (point) queueDrawingPoints(active, [point]);
  active.endRequested = true;
  try { viewCanvas.releasePointerCapture(active.pid); } catch (_) {}
  if (!active.processing && active.queueIndex >= active.queue.length) finishDrawingOperation(active);
  return true;
}

function clipPointerSegmentToRect(x0, y0, x1, y1, rect) {
  const left = rect?.left;
  const top = rect?.top;
  const right = rect?.right;
  const bottom = rect?.bottom;
  if (![x0, y0, x1, y1, left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) return null;
  const dx = x1 - x0;
  const dy = y1 - y0;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  let tEnter = 0;
  let tExit = 1;
  const clipAxis = (origin, delta, minimum, maximum) => {
    if (delta === 0) return origin >= minimum && origin <= maximum;
    let first = (minimum - origin) / delta;
    let last = (maximum - origin) / delta;
    if (first > last) [first, last] = [last, first];
    tEnter = Math.max(tEnter, first);
    tExit = Math.min(tExit, last);
    return tEnter <= tExit;
  };
  if (!clipAxis(x0, dx, left, right) || !clipAxis(y0, dy, top, bottom) || tExit < 0 || tEnter > 1) return null;
  tEnter = Math.max(0, Math.min(1, tEnter));
  tExit = Math.max(0, Math.min(1, tExit));
  if (tEnter > tExit) return null;
  const pointAt = t => ({ x: x0 + t * dx, y: y0 + t * dy });
  const start = pointAt(tEnter);
  const end = pointAt(tExit);
  const epsilon = Math.max(1, Math.abs(left), Math.abs(top), Math.abs(right), Math.abs(bottom)) * Number.EPSILON * 16;
  if (Math.abs(start.x - left) <= epsilon) start.x = left;
  else if (Math.abs(start.x - right) <= epsilon) start.x = right;
  if (Math.abs(start.y - top) <= epsilon) start.y = top;
  else if (Math.abs(start.y - bottom) <= epsilon) start.y = bottom;
  if (Math.abs(end.x - left) <= epsilon) end.x = left;
  else if (Math.abs(end.x - right) <= epsilon) end.x = right;
  if (Math.abs(end.y - top) <= epsilon) end.y = top;
  else if (Math.abs(end.y - bottom) <= epsilon) end.y = bottom;
  return { start, end, tEnter, tExit };
}

function getDocumentClientRect() {
  const viewport = viewCanvas.getBoundingClientRect();
  viewCanvasRect = { left: viewport.left, top: viewport.top, width: viewport.width, height: viewport.height };
  const scale = state.view.scale;
  const docWidth = canvasResizePreview?.w ?? state.canvasW;
  const docHeight = canvasResizePreview?.h ?? state.canvasH;
  const width = docWidth * scale;
  const height = docHeight * scale;
  const left = viewport.left + state.view.x;
  const top = viewport.top + state.view.y;
  const right = left + width;
  const bottom = top + height;
  if (![left, top, right, bottom, scale, viewport.right, viewport.bottom].every(Number.isFinite) || scale <= 0 || right <= left || bottom <= top || viewport.width <= 0 || viewport.height <= 0) return null;
  const aligned = getPixelAlignedDocumentBounds(state.view.x, state.view.y, width, height);
  const alignedLeft = viewport.left + aligned.x;
  const alignedTop = viewport.top + aligned.y;
  const alignedRight = alignedLeft + aligned.w;
  const alignedBottom = alignedTop + aligned.h;
  if (![alignedLeft, alignedTop, alignedRight, alignedBottom].every(Number.isFinite) || alignedRight <= alignedLeft || alignedBottom <= alignedTop) return null;
  const visible = {
    left: Math.max(alignedLeft, viewport.left),
    top: Math.max(alignedTop, viewport.top),
    right: Math.min(alignedRight, viewport.right),
    bottom: Math.min(alignedBottom, viewport.bottom),
  };
  if (visible.right <= visible.left || visible.bottom <= visible.top) return null;
  const epsilon = Math.max(1, Math.abs(alignedLeft), Math.abs(alignedTop), Math.abs(alignedRight), Math.abs(alignedBottom)) * Number.EPSILON * 32;
  const edge = {
    left: Math.abs(visible.left - alignedLeft) <= epsilon && alignedLeft >= viewport.left - epsilon,
    top: Math.abs(visible.top - alignedTop) <= epsilon && alignedTop >= viewport.top - epsilon,
    right: Math.abs(visible.right - alignedRight) <= epsilon && alignedRight <= viewport.right + epsilon,
    bottom: Math.abs(visible.bottom - alignedBottom) <= epsilon && alignedBottom <= viewport.bottom + epsilon,
  };
  const documentBounds = { left: alignedLeft, top: alignedTop, right: alignedRight, bottom: alignedBottom };
  return { left, top, right, bottom, width, height, scale, visible, documentBounds, edge, docWidth, docHeight };
}

function clientPointToDocument(point, rect = getDocumentClientRect()) {
  if (!rect || !Number.isFinite(point?.clientX) || !Number.isFinite(point?.clientY)) return null;
  const x = (point.clientX - rect.left) / rect.scale;
  const y = (point.clientY - rect.top) / rect.scale;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

function getPointerEventSamples(event) {
  const coalesced = event.getCoalescedEvents?.() || [];
  const samples = [];
  for (const sample of coalesced) {
    if (Number.isFinite(sample.clientX) && Number.isFinite(sample.clientY)) {
      const previous = samples[samples.length - 1];
      if (!previous || previous.clientX !== sample.clientX || previous.clientY !== sample.clientY) {
        samples.push({ clientX: sample.clientX, clientY: sample.clientY });
      }
    }
  }
  if (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
    const last = samples[samples.length - 1];
    if (!last || last.clientX !== event.clientX || last.clientY !== event.clientY) {
      samples.push({ clientX: event.clientX, clientY: event.clientY });
    }
  }
  return samples;
}

function getDrawingPointsFromPointerEvent(event) {
  return getPointerEventSamples(event).map(sample =>
    snapGridPointToCanvas(scrToCanvas(sample.clientX - viewCanvasRect.left, sample.clientY - viewCanvasRect.top))
  );
}

function getPendingRectSelectionAnchor(pending, rect) {
  const bounds = rect?.documentBounds;
  if (!bounds || ![pending?.downClientX, pending?.downClientY, bounds.left, bounds.top, bounds.right, bounds.bottom].every(Number.isFinite)) return null;
  const clientX = clamp(pending.downClientX, bounds.left, bounds.right);
  const clientY = clamp(pending.downClientY, bounds.top, bounds.bottom);
  const point = clientPointToDocument({ clientX, clientY }, rect);
  if (!point) return null;
  const epsilonX = Math.max(1, Math.abs(bounds.left), Math.abs(bounds.right)) * Number.EPSILON * 32;
  const epsilonY = Math.max(1, Math.abs(bounds.top), Math.abs(bounds.bottom)) * Number.EPSILON * 32;
  if (Math.abs(clientX - bounds.left) <= epsilonX) point.x = 0;
  else if (Math.abs(clientX - bounds.right) <= epsilonX) point.x = rect.docWidth;
  if (Math.abs(clientY - bounds.top) <= epsilonY) point.y = 0;
  else if (Math.abs(clientY - bounds.bottom) <= epsilonY) point.y = rect.docHeight;
  point.x = snapGridCoordinateToCanvasBoundary(point.x, rect.docWidth);
  point.y = snapGridCoordinateToCanvasBoundary(point.y, rect.docHeight);
  return point;
}

function preserveRectSelectionCanvasEdges(point, clientPoint, rect) {
  if (!point || !clientPoint || !rect) return point;
  const bounds = rect.documentBounds;
  if (!bounds) return point;
  const toleranceX = Math.max(
    Math.max(1, Math.abs(bounds.left), Math.abs(bounds.right)) * Number.EPSILON * 32,
    0.5 / Math.max(1, Number.isFinite(DPRX) ? DPRX : 1),
  );
  const toleranceY = Math.max(
    Math.max(1, Math.abs(bounds.top), Math.abs(bounds.bottom)) * Number.EPSILON * 32,
    0.5 / Math.max(1, Number.isFinite(DPRY) ? DPRY : 1),
  );
  if (rect.edge?.left && Math.abs(clientPoint.clientX - bounds.left) <= toleranceX) point.x = 0;
  else if (rect.edge?.right && Math.abs(clientPoint.clientX - bounds.right) <= toleranceX) point.x = rect.docWidth;
  if (rect.edge?.top && Math.abs(clientPoint.clientY - bounds.top) <= toleranceY) point.y = 0;
  else if (rect.edge?.bottom && Math.abs(clientPoint.clientY - bounds.bottom) <= toleranceY) point.y = rect.docHeight;
  return point;
}

function snapRectSelectionEndpoint(point, clientPoint, rect) {
  if (!point || !clientPoint || !rect) return point;
  preserveRectSelectionCanvasEdges(point, clientPoint, rect);
  point.x = snapGridCoordinateToCanvasBoundary(point.x, rect.docWidth);
  point.y = snapGridCoordinateToCanvasBoundary(point.y, rect.docHeight);
  return point;
}

function selectionPointerButtonMask(button) {
  return button === 2 ? 2 : button === 1 ? 4 : 1;
}

function isSelectionPointerButtonReleased(gesture, event) {
  if (gesture.pointerType !== 'mouse' || event.pointerType !== 'mouse') return true;
  if (event.button === gesture.button) return true;
  return typeof event.buttons === 'number' && (event.buttons & gesture.buttonMask) === 0;
}

function trackRectSelectionPointerMovement(gesture, event) {
  if (!gesture || gesture.moved || !Number.isFinite(gesture.downClientX) || !Number.isFinite(gesture.downClientY)) return !!gesture?.moved;
  for (const point of getPointerEventSamples(event)) {
    if (Math.hypot(point.clientX - gesture.downClientX, point.clientY - gesture.downClientY) >= 4) {
      gesture.moved = true;
      break;
    }
  }
  return gesture.moved;
}

function isRectSelectionGestureRelease(gesture, event) {
  if (!gesture || !event) return false;
  if (event.type === 'mouseup') return gesture.pointerType === 'mouse' && event.button === gesture.button;
  if (gesture.pid !== undefined && event.pointerId !== gesture.pid) return false;
  if (event.type === 'pointermove') {
    return gesture.pointerType === 'mouse' && event.pointerType === 'mouse' &&
      typeof event.buttons === 'number' && (event.buttons & gesture.buttonMask) === 0;
  }
  return isSelectionPointerButtonReleased(gesture, event);
}

function finishRectSelectionGesture(event) {
  const pending = pendingSelectionStart;
  if (pending) {
    if (!isRectSelectionGestureRelease(pending, event)) return false;
    trackRectSelectionPointerMovement(pending, event);
    pending.shiftKey = !!event.shiftKey;
    pendingSelectionStart = null;
    refreshCanvasRect();
    const created = beginPendingRectSelection(pending, { clientX: event.clientX, clientY: event.clientY });
    if (!created) {
      updateCursor();
      return true;
    }
    selecting = created;
    trackRectSelectionPointerMovement(selecting, event);
    updateActiveRectSelection(selecting, { clientX: event.clientX, clientY: event.clientY }, event.shiftKey);
    finalizeSelection(selecting);
    selecting = null;
    return true;
  }

  const active = selecting;
  if (!active || !isRectSelectionGestureRelease(active, event)) return false;
  trackRectSelectionPointerMovement(active, event);
  refreshCanvasRect();
  updateActiveRectSelection(active, { clientX: event.clientX, clientY: event.clientY }, event.shiftKey);
  finalizeSelection(active);
  selecting = null;
  return true;
}

function cancelRectSelectionGesture(pointerId = null) {
  let cancelled = false;
  if (pendingSelectionStart && (pointerId === null || pendingSelectionStart.pid === pointerId)) {
    pendingSelectionStart = null;
    cancelled = true;
  }
  if (selecting && (pointerId === null || selecting.pid === pointerId)) {
    state.selection = selecting.base;
    selecting = null;
    updateInfo();
    renderOverlay();
    cancelled = true;
  }
  return cancelled;
}

function releaseSelectionLiftPending(pending, event) {
  if (!pending || pending.released || selectionLiftPending !== pending) return false;
  if (event.pointerId !== undefined && pending.pid !== undefined && event.pointerId !== pending.pid) return false;
  if (event.type === 'mouseup') {
    if (pending.pointerType !== 'mouse' || event.button !== pending.button) return false;
  } else if (!isSelectionPointerButtonReleased(pending, event)) {
    return false;
  }
  const point = clientPointToDocument({ clientX: event.clientX, clientY: event.clientY });
  if (point) {
    pending.currentX = point.x;
    pending.currentY = point.y;
  }
  pending.releaseClientX = event.clientX;
  pending.releaseClientY = event.clientY;
  pending.releaseShiftKey = !!event.shiftKey;
  pending.releaseCtrlKey = !!event.ctrlKey;
  pending.releaseMetaKey = !!event.metaKey;
  pending.shiftKey = !!event.shiftKey;
  pending.ctrlKey = !!event.ctrlKey;
  pending.metaKey = !!event.metaKey;
  pending.released = true;
  if (!pending.activated) {
    if (Math.hypot(event.clientX - pending.downClientX, event.clientY - pending.downClientY) >= 4) {
      activateSelectionLiftPending(pending);
    } else {
      cancelSelectionLiftPending(true);
    }
  }
  return true;
}

function updateMovingFloatingPosition(event) {
  const activeMove = movingFloating;
  if (!activeMove || !state.floating || !Number.isFinite(event?.clientX) || !Number.isFinite(event?.clientY)) return false;
  refreshCanvasRect();
  const { sx, sy } = mousePos(event);
  const point = scrToCanvas(sx, sy);
  const targetX = activeMove.fx + (point.x - activeMove.startX);
  const targetY = activeMove.fy + (point.y - activeMove.startY);
  const nextX = isGridSnapActive() ? snapGridCoordinate(targetX) : Math.round(targetX);
  const nextY = isGridSnapActive() ? snapGridCoordinate(targetY) : Math.round(targetY);
  if (nextX === state.floating.x && nextY === state.floating.y) return false;
  if (!activeMove.transaction) {
    try {
      activeMove.transaction = beginDocumentMutation();
    } catch (error) {
      movingFloating = null;
      try { viewCanvas.releasePointerCapture(activeMove.pid); } catch (_) {}
      updateCursor();
      console.error('Не удалось начать перемещение выделения:', error);
      showOperationError('Не удалось начать перемещение выделения. Исходное положение сохранено.');
      return false;
    }
  }
  state.floating = { ...state.floating, x: nextX, y: nextY };
  if (state.selection?.type === 'rect') state.selection = { ...state.selection, x: nextX, y: nextY };
  renderBase();
  return true;
}

function finishMovingFloating(event = null) {
  if (!movingFloating) return false;
  const activeMove = movingFloating;
  if (event?.pointerId !== undefined && activeMove.pid !== undefined && event.pointerId !== activeMove.pid) return false;
  if (event) {
    if (event.type === 'mouseup') {
      if (activeMove.pointerType !== 'mouse' || event.button !== activeMove.button) return false;
    } else if (!isSelectionPointerButtonReleased(activeMove, event)) {
      return false;
    }
    updateMovingFloatingPosition(event);
    if (movingFloating !== activeMove) return true;
  }
  movingFloating = null;
  try {
    if (activeMove.transaction) {
      const changed = state.floating && (state.floating.x !== activeMove.fx || state.floating.y !== activeMove.fy);
      if (changed) runDocumentMutation(activeMove.transaction, () => pushHistory());
      else activeMove.transaction.rollback();
      if (changed) activeMove.transaction.commit();
    }
    updateInfo();
    try { viewCanvas.releasePointerCapture(activeMove.pid); } catch (_) {}
    updateCursor();
  } catch (error) {
    activeMove.transaction?.rollback();
    try { viewCanvas.releasePointerCapture(activeMove.pid); } catch (_) {}
    updateCursor();
    console.error('Не удалось переместить выделение:', error);
    showOperationError('Не удалось завершить перемещение выделения. Исходное положение восстановлено.');
  }
  return true;
}

function beginPendingRectSelection(pending, point) {
  if (!Number.isFinite(point?.clientX) || !Number.isFinite(point?.clientY)) return null;
  const rect = getDocumentClientRect();
  if (!rect) return null;
  const fromX = Number.isFinite(pending.lastClientX) ? pending.lastClientX : pending.downClientX;
  const fromY = Number.isFinite(pending.lastClientY) ? pending.lastClientY : pending.downClientY;
  const clipped = clipPointerSegmentToRect(fromX, fromY, point.clientX, point.clientY, rect.visible);
  pending.lastClientX = point.clientX;
  pending.lastClientY = point.clientY;
  if (!clipped) return null;
  if (!pending.anchor) pending.anchor = getPendingRectSelectionAnchor(pending, rect);
  const start = pending.anchor ? { x: pending.anchor.x, y: pending.anchor.y } : null;
  const endClientPoint = { clientX: clipped.end.x, clientY: clipped.end.y };
  const end = clientPointToDocument(endClientPoint, rect);
  if (!start || !end) return null;
  snapRectSelectionEndpoint(end, endClientPoint, rect);
  const selection = {
    startX: start.x,
    startY: start.y,
    mode: pending.mode,
    pid: pending.pid,
    button: pending.button,
    buttonMask: pending.buttonMask,
    pointerType: pending.pointerType,
    downClientX: pending.downClientX,
    downClientY: pending.downClientY,
    moved: pending.moved === true,
    base: pending.base,
    preview: null,
  };
  updateRectSelectionPreview(selection, end, pending.shiftKey);
  return selection;
}

function updateRectSelectionPreview(selection, point, shiftKey = false) {
  const ax = Math.round(snapGridCoordinateToCanvasBoundary(selection.startX, state.canvasW));
  const ay = Math.round(snapGridCoordinateToCanvasBoundary(selection.startY, state.canvasH));
  const bx = Math.round(snapGridCoordinateToCanvasBoundary(point.x, state.canvasW));
  const by = Math.round(snapGridCoordinateToCanvasBoundary(point.y, state.canvasH));
  let x = Math.min(ax, bx);
  let y = Math.min(ay, by);
  let width = Math.abs(bx - ax);
  let height = Math.abs(by - ay);
  if (shiftKey) {
    const side = Math.max(width, height);
    if (bx < ax) x = ax - side;
    if (by < ay) y = ay - side;
    width = side;
    height = side;
  }
  selection.preview = { type: 'rect', x, y, w: width, h: height };
}

function updateActiveRectSelection(selection, point, shiftKey = false) {
  const rect = getDocumentClientRect();
  const endpoint = clientPointToDocument(point, rect);
  if (!endpoint) return;
  snapRectSelectionEndpoint(endpoint, point, rect);
  updateRectSelectionPreview(selection, endpoint, shiftKey);
}

function advancePendingRectSelection(pending, event) {
  pending.shiftKey = !!event.shiftKey;
  trackRectSelectionPointerMovement(pending, event);
  for (const point of getPointerEventSamples(event)) {
    const selection = beginPendingRectSelection(pending, point);
    if (selection) return selection;
  }
  return null;
}

function cancelSelectionLiftPending(force = false) {
  if (!selectionLiftPending || (!force && selectionLiftPending.released)) return false;
  const pending = selectionLiftPending;
  selectionLiftPending = null;
  pending.cancelled = true;
  try { viewCanvas.releasePointerCapture(pending.pid); } catch (_) {}
  updateCursor();
  return true;
}

function finishLiftedSelectionTransform(pending, transaction) {
  if (pending.cancelled || !state.floating) throw new DOMException('Selection transform was cancelled.', 'AbortError');
  const floating = state.floating;
  if (pending.action === 'move') {
    const dx = Math.round(pending.currentX - pending.startX);
    const dy = Math.round(pending.currentY - pending.startY);
    const nextX = snapGridCoordinate(floating.x + dx);
    const nextY = snapGridCoordinate(floating.y + dy);
    const moved = nextX !== floating.x || nextY !== floating.y;
    if (moved) {
      state.floating = { ...floating, x: nextX, y: nextY };
      if (state.selection?.type === 'rect') state.selection = { ...state.selection, x: nextX, y: nextY };
    }
    if (pending.released) {
      if (moved) {
        runDocumentMutation(transaction, () => pushHistory());
        transaction.commit();
      } else {
        transaction.rollback();
      }
      updateInfo();
      renderBase();
      try { viewCanvas.releasePointerCapture(pending.pid); } catch (_) {}
      updateCursor();
      return;
    }
    movingFloating = {
      startX: pending.startX,
      startY: pending.startY,
      fx: floating.x,
      fy: floating.y,
      pid: pending.pid,
      pointerType: pending.pointerType,
      button: pending.button,
      buttonMask: pending.buttonMask,
      transaction,
    };
    updateCursor();
    renderBase();
    return;
  }
  if (pending.action === 'resize') {
    startFloatingResize(pending.handle, pending.event, pending);
    return;
  }
  startFloatingRotate(pending.event, pending);
  if (pending.released) {
    window.dispatchEvent(new PointerEvent('pointerup', {
      bubbles: false, pointerId: pending.pid, pointerType: 'mouse', isPrimary: true,
      button: pending.button ?? 2, buttons: 0,
      clientX: pending.releaseClientX,
      clientY: pending.releaseClientY,
      shiftKey: pending.releaseShiftKey,
      ctrlKey: pending.releaseCtrlKey,
      metaKey: pending.releaseMetaKey,
    }));
    try { viewCanvas.releasePointerCapture(pending.pid); } catch (_) {}
  }
}

function activateSelectionLiftPending(pending) {
  if (!pending || pending.activated || pending.cancelled || selectionLiftPending !== pending) return false;
  pending.activated = true;
  pending.transaction = beginDocumentMutation();
  const transaction = pending.transaction;
  void (async () => {
    try {
      const lifted = await liftSelectionAsync({
        transaction,
        recordHistory: false,
        shouldAbort: () => pending.cancelled || selectionLiftPending !== pending,
      });
      if (!lifted) throw new DOMException('Selection lift did not complete.', 'AbortError');
      if (pending.cancelled || selectionLiftPending !== pending) throw new DOMException('Selection transform was cancelled.', 'AbortError');
      selectionLiftPending = null;
      finishLiftedSelectionTransform(pending, transaction);
    } catch (error) {
      if (!transaction.settled) transaction.rollback();
      if (selectionLiftPending === pending) selectionLiftPending = null;
      try { viewCanvas.releasePointerCapture(pending.pid); } catch (_) {}
      updateInfo();
      renderBase();
      updateCursor();
      if (error?.name !== 'AbortError') {
        console.error('Не удалось подготовить выделение к трансформации:', error);
        showOperationError('Не удалось начать трансформацию выделения. Исходное состояние восстановлено.');
      }
    }
  })();
  return true;
}

function startAsyncMaskSelectionLift(event, point, handle = null) {
  if (selectionLiftPending || state.floating || !state.selection) return false;
  event.preventDefault();
  const pending = {
    pid: event.pointerId,
    pointerType: event.pointerType,
    button: event.button,
    action: handle ? 'resize' : event.button === 2 ? 'rotate' : 'move',
    handle,
    startX: point.x,
    startY: point.y,
    currentX: point.x,
    currentY: point.y,
    downClientX: event.clientX,
    downClientY: event.clientY,
    buttonMask: selectionPointerButtonMask(event.button),
    released: false,
    cancelled: false,
    activated: false,
    shiftKey: !!event.shiftKey,
    ctrlKey: !!event.ctrlKey,
    metaKey: !!event.metaKey,
    releaseShiftKey: false,
    event,
  };
  selectionLiftPending = pending;
  try { viewCanvas.setPointerCapture(event.pointerId); } catch (_) {}
  updateCursor();
  return true;
}

viewCanvas.addEventListener('pointerdown', e => {
  if (savingProject || documentRecoveryRequired || hasActiveDocumentGesture() || (e.button !== 0 && e.button !== 2)) return;
  refreshCanvasRect();
  const mp = mousePos(e);
  lastMouseClient = { clientX: e.clientX, clientY: e.clientY };
  updateCursor(e);
  const pointerCanvasPoint = scrToCanvas(mp.sx, mp.sy);
  if (pointerCanvasPoint.x >= 0 && pointerCanvasPoint.y >= 0 && pointerCanvasPoint.x < state.canvasW && pointerCanvasPoint.y < state.canvasH) {
    lastCursorCanvas = { x: pointerCanvasPoint.x, y: pointerCanvasPoint.y };
  }

  const selectionModeModifier = state.tool === 'select' && e.button === 0 && (e.ctrlKey || e.metaKey || e.altKey);
  if (e.button === 0 && state.tool === 'arrow') {
    const canvasHandle = hitCanvasHandle(mp.sx, mp.sy);
    const selectionHandle = shouldShowSelHandles() ? hitSelHandle(mp.sx, mp.sy) : null;
    if (e.altKey && canvasHandle) return startCanvasResize(canvasHandle, e);
    if (selectionHandle) {
      if (!state.floating) return startAsyncMaskSelectionLift(e, scrToCanvas(mp.sx, mp.sy), selectionHandle);
      return startFloatingResize(selectionHandle, e);
    }
    if (canvasHandle) return startCanvasResize(canvasHandle, e);
  }

  if (e.button === 0 && state.tool === 'select' && shouldShowSelHandles() && !selectionModeModifier) {
    const h = hitSelHandle(mp.sx, mp.sy);
    if (h) return startSelectionResize(h, e);
  }

  const c = scrToCanvas(mp.sx, mp.sy);

  if (state.tool === 'stylus') {
    e.preventDefault();
    const point = snapGridPointToCanvas(c);
    if (![point.x, point.y].every(Number.isFinite)) return;
    if (e.ctrlKey || e.metaKey) return pickColor(point.x, point.y, e.button === 2 ? 2 : 0);
    const layer = activeLayer();
    if (!layer || (state.selection && !selectionHasPixels(state.selection))) return;
    if (point.x < 0 || point.y < 0 || point.x >= state.canvasW || point.y >= state.canvasH) return;
    const clip = makeClip();
    const ctx = layer.canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) { showOperationError('Не удалось получить контекст слоя для рисования.'); return; }
    const color = e.button === 2 ? state.secondary.slice() : state.primary.slice();
    const W = layer.canvas.width, H = layer.canvas.height;
    const transaction = beginDocumentMutation();
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = layerColorCss(color);
    drawing = {
      layer, lastX: point.x, lastY: point.y, queuedX: null, queuedY: null,
      color, ctx, contextSaved: true, W, H, clip, pid: e.pointerId, button: e.button, buttonMask: e.button === 2 ? 2 : 1, size: state.stylusSize,
      tiles: new Map(), pendingTiles: new Set(), queue: [], queueIndex: 0, nextQueueCompactionAt: 1024,
      processing: false, endRequested: false, cancelled: false, finished: false,
      transaction,
    };
    invalidateFill();
    queueDrawingPoints(drawing, [point]);
    try { viewCanvas.setPointerCapture(e.pointerId); } catch (_) {}
  } else if (state.tool === 'colors') {
    e.preventDefault();
    const point = snapGridPointToCanvas(c);
    if (![point.x, point.y].every(Number.isFinite)) return;
    if (e.ctrlKey || e.metaKey) return pickColor(point.x, point.y, e.button === 2 ? 2 : 0);
    const btn = e.button === 2 ? 2 : 0;
    const layer = activeLayer();
    if (!layer || !isInSelection(point.x, point.y)) return;
    const clip = makeClip();
    const x = Math.floor(point.x), y = Math.floor(point.y);
    if (x < 0 || y < 0 || x >= layer.canvas.width || y >= layer.canvas.height) return;
    void performColorFill(layer, x, y, btn, clip);
  } else if (state.tool === 'wand') {
    if (e.button !== 0) return;
    e.preventDefault();
    const point = snapGridPointToCanvas(c);
    if (![point.x, point.y].every(Number.isFinite)) return;
    const mode = e.shiftKey ? 'add' : e.altKey ? 'subtract' : (e.ctrlKey || e.metaKey) ? 'intersect' : 'replace';
    void doWandAsync(point.x, point.y, true, { mode });
  } else if (state.tool === 'select') {
    e.preventDefault();
    let mode;
    const additiveModifier = e.ctrlKey || e.metaKey;
    if (e.button === 2) {
      if (additiveModifier) mode = 'invert';
      else if (e.altKey) mode = 'intersect';
      else mode = 'replace';
    } else {
      if (additiveModifier) mode = 'add';
      else if (e.altKey) mode = 'subtract';
      else mode = 'replace';
    }
    const selectionRect = getDocumentClientRect();
    const selectionPoint = { x: c.x, y: c.y };
    preserveRectSelectionCanvasEdges(selectionPoint, { clientX: e.clientX, clientY: e.clientY }, selectionRect);
    const selectionStartsInside = selectionPoint.x >= 0 && selectionPoint.y >= 0 &&
      selectionPoint.x < (selectionRect?.docWidth ?? state.canvasW) &&
      selectionPoint.y < (selectionRect?.docHeight ?? state.canvasH);
    if (selectionStartsInside) {
      selectionPoint.x = snapGridCoordinateToCanvasBoundary(selectionPoint.x, selectionRect?.docWidth ?? state.canvasW);
      selectionPoint.y = snapGridCoordinateToCanvasBoundary(selectionPoint.y, selectionRect?.docHeight ?? state.canvasH);
      selecting = {
        startX: selectionPoint.x, startY: selectionPoint.y, mode, pid: e.pointerId,
        button: e.button, buttonMask: selectionPointerButtonMask(e.button), pointerType: e.pointerType,
        downClientX: e.clientX, downClientY: e.clientY, moved: false,
        base: state.selection,
        preview: { type: 'rect', x: Math.round(selectionPoint.x), y: Math.round(selectionPoint.y), w: 0, h: 0 },
      };
      updateInfo(); renderOverlay();
    } else {
      pendingSelectionStart = { mode, pid: e.pointerId, button: e.button, buttonMask: selectionPointerButtonMask(e.button), pointerType: e.pointerType, downClientX: e.clientX, downClientY: e.clientY, lastClientX: e.clientX, lastClientY: e.clientY, moved: false, base: state.selection, shiftKey: e.shiftKey };
    }
  } else if (state.tool === 'arrow') {
    if (!selectionHasPixels(state.selection) && !state.floating) return;
    if (!state.floating) {
      if (!isInSelection(c.x, c.y)) return;
      return startAsyncMaskSelectionLift(e, c);
    }
    if (!isInFloating(c.x, c.y)) return;
    if (e.button === 0) {
      e.preventDefault();
      movingFloating = {
        startX: c.x,
        startY: c.y,
        fx: state.floating.x,
        fy: state.floating.y,
        pid: e.pointerId,
        pointerType: e.pointerType,
        button: e.button,
        buttonMask: selectionPointerButtonMask(e.button),
        transaction: null,
      };
      updateCursor();
      try { viewCanvas.setPointerCapture(e.pointerId); } catch (_) {}
    } else if (e.button === 2) {
      e.preventDefault(); e.stopPropagation();
      startFloatingRotate(e);
    }
  } else if (state.tool === 'text') {
    e.preventDefault();
    const point = snapGridPointToCanvas(c);
    if (e.button === 0 || e.button === 2) createTextField(point.x, point.y, e.button === 2 ? 'secondary' : 'primary');
  }
});

document.addEventListener('pointermove', e => {
  if (selectionLiftPending) {
    const pending = selectionLiftPending;
    if (pending.pid !== undefined && e.pointerId !== pending.pid) return;
    if (pending.released) return;
    if (pending.pointerType === 'mouse' && e.pointerType === 'mouse' && typeof e.buttons === 'number' &&
        (e.buttons & pending.buttonMask) === 0) {
      releaseSelectionLiftPending(pending, e);
      return;
    }
    const point = clientPointToDocument({ clientX: e.clientX, clientY: e.clientY });
    if (point) {
      pending.currentX = point.x;
      pending.currentY = point.y;
    }
    pending.shiftKey = !!e.shiftKey;
    pending.ctrlKey = !!e.ctrlKey;
    pending.metaKey = !!e.metaKey;
    if (!pending.activated && Math.hypot(e.clientX - pending.downClientX, e.clientY - pending.downClientY) >= 4) {
      e.preventDefault();
      activateSelectionLiftPending(pending);
    }
    return;
  }
  if (panning) {
    if (panning.pid !== undefined && e.pointerId !== panning.pid) return;
    if (panning.pointerType === 'mouse' && e.pointerType === 'mouse' &&
        typeof e.buttons === 'number' && (e.buttons & panning.buttonMask) === 0) {
      finishPanning(e.clientX, e.clientY);
      return;
    }
    updatePanningPosition(e.clientX, e.clientY);
    return;
  }
  if (!drawing && !selecting && !pendingSelectionStart && !movingFloating) return;
  if (drawing && drawing.pid !== undefined && e.pointerId !== drawing.pid) return;
  if (selecting?.pid !== undefined && e.pointerId !== selecting.pid) return;
  if (pendingSelectionStart?.pid !== undefined && e.pointerId !== pendingSelectionStart.pid) return;
  if (movingFloating?.pid !== undefined && e.pointerId !== movingFloating.pid) return;
  refreshCanvasRect();

  if (drawing) {
    const active = drawing;
    if (active.endRequested || active.cancelled || active.finished) return;
    const points = getDrawingPointsFromPointerEvent(e);
    if (typeof e.buttons === 'number' && (e.buttons & active.buttonMask) === 0) {
      queueDrawingPoints(active, points);
      requestFinishDrawingOperation(active);
      return;
    }
    queueDrawingPoints(active, points);
    return;
  }
  if (pendingSelectionStart && isRectSelectionGestureRelease(pendingSelectionStart, e)) {
    finishRectSelectionGesture(e);
    return;
  }
  if (selecting && isRectSelectionGestureRelease(selecting, e)) {
    finishRectSelectionGesture(e);
    return;
  }
  if (pendingSelectionStart) {
    const created = advancePendingRectSelection(pendingSelectionStart, e);
    if (created) {
      pendingSelectionStart = null;
      selecting = created;
    }
  }
  if (selecting) {
    trackRectSelectionPointerMovement(selecting, e);
    updateActiveRectSelection(selecting, { clientX: e.clientX, clientY: e.clientY }, e.shiftKey);
    updateInfo(); return renderOverlay();
  }
  if (movingFloating) {
    if (movingFloating.pointerType === 'mouse' && e.pointerType === 'mouse' && typeof e.buttons === 'number' &&
        (e.buttons & movingFloating.buttonMask) === 0) {
      updateMovingFloatingPosition(e);
      finishMovingFloating();
      return;
    }
    updateMovingFloatingPosition(e);
  }
}, true);

document.addEventListener('pointerup', e => {
  if (selectionLiftPending) {
    const pending = selectionLiftPending;
    if (pending.pid !== undefined && e.pointerId !== pending.pid) return;
    releaseSelectionLiftPending(pending, e);
    return;
  }
  if (pendingSelectionStart) {
    finishRectSelectionGesture(e);
    return;
  }
  if (panning) {
    if (panning.pid !== undefined && e.pointerId !== panning.pid) return;
    if (panning.pointerType === 'mouse' && e.pointerType === 'mouse' &&
        e.button !== panning.button && typeof e.buttons === 'number' &&
        (e.buttons & panning.buttonMask) !== 0) return;
    finishPanning(e.clientX, e.clientY);
    return;
  }
  if (drawing) {
    const activeDrawing = drawing;
    if (activeDrawing.pid !== undefined && e.pointerId !== activeDrawing.pid) return;
    const releasedDrawingButton = e.button === activeDrawing.button;
    const drawingButtonStillPressed = typeof e.buttons === 'number' && (e.buttons & activeDrawing.buttonMask) !== 0;
    if (!releasedDrawingButton && drawingButtonStillPressed) return;
    refreshCanvasRect();
    if (releasedDrawingButton || !drawingButtonStillPressed) {
      queueDrawingPoints(activeDrawing, getDrawingPointsFromPointerEvent(e));
    }
    requestFinishDrawingOperation(activeDrawing);
    return;
  }
  if (selecting) {
    finishRectSelectionGesture(e);
  }
  if (movingFloating) {
    finishMovingFloating(e);
  }

}, true);
function cancelMovingFloating() {
  if (!movingFloating) return false;
  const activeMove = movingFloating;
  movingFloating = null;
  try { activeMove.transaction?.rollback(); }
  finally {
    try { viewCanvas.releasePointerCapture(activeMove.pid); } catch (_) {}
    updateCursor();
    updateInfo();
    renderBase();
  }
  return true;
}

function cancelPanning() {
  if (!panning) return false;
  const activePanning = panning;
  panning = null;
  state.view.x = Number.isFinite(activePanning.cancelVx) ? activePanning.cancelVx : activePanning.vx;
  state.view.y = Number.isFinite(activePanning.cancelVy) ? activePanning.cancelVy : activePanning.vy;
  if (state.textField) applyTextFieldDOM(state.textField);
  renderBase();
  updateCursor();
  return true;
}

window.addEventListener('blur', () => {
  cancelSelectionLiftPending();
  cancelRectSelectionGesture();
  cancelPanning();
  cancelDrawingOperation();
  cancelMovingFloating();
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  cancelSelectionLiftPending();
  cancelRectSelectionGesture();
  cancelPanning();
  cancelDrawingOperation();
  cancelMovingFloating();
});

document.addEventListener('pointercancel', e => {
  if (selectionLiftPending) {
    if (selectionLiftPending.pid !== undefined && e.pointerId !== selectionLiftPending.pid) return;
    cancelSelectionLiftPending(true);
  }
  if (pendingSelectionStart || selecting) cancelRectSelectionGesture(e.pointerId);
  if (panning) {
    if (panning.pid !== undefined && e.pointerId !== panning.pid) return;
    cancelPanning();
  }
  if (drawing) {
    if (drawing.pid !== undefined && e.pointerId !== drawing.pid) return;
    cancelDrawingOperation(drawing);
  }
  if (movingFloating && (movingFloating.pid === undefined || movingFloating.pid === e.pointerId)) cancelMovingFloating();

}, true);
viewCanvas.addEventListener('pointermove', e => {
  lastMouseClient = { clientX: e.clientX, clientY: e.clientY };
  refreshCanvasRect();
  const { sx, sy } = mousePos(e);
  const c = scrToCanvas(sx, sy);
  const inside = c.x >= 0 && c.y >= 0 && c.x < state.canvasW && c.y < state.canvasH;
  if (inside) lastCursorCanvas = { x: c.x, y: c.y };
  $('#infoCoord').textContent = inside ? Math.floor(c.x) + ',' + Math.floor(c.y) : '-,-';
  updateBrushCursor(e);
  updateCursor(e);
});

viewCanvas.addEventListener('lostpointercapture', e => {
  if (movingFloating?.pid === e.pointerId) cancelMovingFloating();
  if (selectionLiftPending?.pid === e.pointerId && !selectionLiftPending.released) cancelSelectionLiftPending();
  if (drawing?.pid === e.pointerId && !drawing.endRequested) cancelDrawingOperation(drawing);
  cancelRectSelectionGesture(e.pointerId);
});

viewCanvas.addEventListener('pointerleave', () => { $('#brushCursor').style.display = 'none'; lastMouseClient = null; updateCursor(); });

function forEachSparseMaskTileInRect(source, x0, y0, x1, y1, callback) {
  if (!source?.tiles || x1 <= x0 || y1 <= y0) return;
  const tx0 = Math.floor(x0 / MASK_STORAGE_TILE_SIZE);
  const ty0 = Math.floor(y0 / MASK_STORAGE_TILE_SIZE);
  const tx1 = Math.floor((x1 - 1) / MASK_STORAGE_TILE_SIZE);
  const ty1 = Math.floor((y1 - 1) / MASK_STORAGE_TILE_SIZE);
  const tileColumns = tx1 - tx0 + 1;
  const tileRows = ty1 - ty0 + 1;
  const rectangleTileCount = BigInt(tileColumns) * BigInt(tileRows);
  if (rectangleTileCount < BigInt(source.tiles.size)) {
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) callback(tx, ty, source.tiles.get(`${tx}:${ty}`));
    }
    return;
  }
  for (const [key, value] of source.tiles) {
    const separator = key.indexOf(':');
    if (separator <= 0) continue;
    const tx = Number(key.slice(0, separator));
    const ty = Number(key.slice(separator + 1));
    if (!Number.isSafeInteger(tx) || !Number.isSafeInteger(ty) || tx < tx0 || tx > tx1 || ty < ty0 || ty > ty1) continue;
    callback(tx, ty, value);
  }
}

function subtractSparseFullMaskExclusions(target, source, x0, y0, x1, y1) {
  const targetArea = maskAreaValue(target.w, target.h);
  let removed = typeof targetArea === 'bigint' ? 0n : 0;
  forEachSparseMaskTileInRect(source, x0, y0, x1, y1, (tx, ty, value) => {
    if (value === undefined || value === true || value === null) return;
    const dimensions = maskTileDimensions(source, tx, ty);
    if (dimensions.width <= 0 || dimensions.height <= 0) return;
    const left = Math.max(x0, dimensions.x);
    const top = Math.max(y0, dimensions.y);
    const right = Math.min(x1, dimensions.x + dimensions.width);
    const bottom = Math.min(y1, dimensions.y + dimensions.height);
    if (right <= left || bottom <= top) return;
    if (value === false) {
      maskUpdateRect(target, left, top, right, bottom, 'subtract');
      removed = addMaskCounts(removed, (right - left) * (bottom - top));
      return;
    }
    if (!(value instanceof Uint8Array)) return;
    for (let y = top; y < bottom; y++) {
      const localY = y - dimensions.y;
      let holeStart = -1;
      for (let x = left; x < right; x++) {
        const localIndex = localY * dimensions.width + x - dimensions.x;
        const selected = !!(value[localIndex >>> 3] & (1 << (localIndex & 7)));
        if (!selected) {
          if (holeStart < 0) holeStart = x;
        } else if (holeStart >= 0) {
          maskSetSpan(target, y, holeStart, x, false);
          removed = addMaskCounts(removed, x - holeStart);
          holeStart = -1;
        }
      }
      if (holeStart >= 0) {
        maskSetSpan(target, y, holeStart, right, false);
        removed = addMaskCounts(removed, right - holeStart);
      }
    }
  });
  return removed;
}

function finalizeSelection(sel) {
  if (!sel?.preview) return;
  const before = state.selection, r2 = sel.preview;
  sel.preview = null;
  const commit = () => {
    if (selectionEquals(before, state.selection)) state.selection = before;
    else pushHistory();
    updateInfo(); renderOverlay();
  };

  try {
  if (sel.moved === false) {
    state.selection = (sel.mode === 'replace' || !sel.base) ? null : sel.base;
    return commit();
  }
  if (r2.w < 1 || r2.h < 1) return commit();
  if (!sel.base && (sel.mode === 'subtract' || sel.mode === 'intersect')) return commit();

  if (sel.mode === 'replace' || !sel.base) {
    state.selection = { type: 'rect', x: r2.x, y: r2.y, w: r2.w, h: r2.h };
    clipSelectionToCanvas();
    return commit();
  }

  const base = sel.base;
  if (base.type === 'rect' && sel.mode === 'intersect') {
    const x = Math.max(base.x, r2.x), y = Math.max(base.y, r2.y);
    const w = Math.max(0, Math.min(base.x + base.w, r2.x + r2.w) - x);
    const h = Math.max(0, Math.min(base.y + base.h, r2.y + r2.h) - y);
    if (before === base && x === base.x && y === base.y && w === base.w && h === base.h) return commit();
    state.selection = w > 0 && h > 0 ? { type: 'rect', x, y, w, h } : createEmptySelectionMask(state.canvasW, state.canvasH);
    return commit();
  }

  let mask, W, H, count = 0;
  const rx0 = clamp(Math.floor(r2.x), 0, state.canvasW);
  const ry0 = clamp(Math.floor(r2.y), 0, state.canvasH);
  const rx1 = clamp(Math.ceil(r2.x + r2.w), 0, state.canvasW);
  const ry1 = clamp(Math.ceil(r2.y + r2.h), 0, state.canvasH);

  // Empty Add/Subtract gestures are true no-ops for both rectangle and mask
  // selections. Do not clone/materialize a rectangle or invalidate mask caches.
  if ((sel.mode === 'add' || sel.mode === 'subtract') && (rx1 <= rx0 || ry1 <= ry0)) {
    return commit();
  }

  if (base.type === 'rect' && (sel.mode === 'add' || sel.mode === 'subtract')) {
    const bx0 = Math.max(0, Math.floor(base.x));
    const by0 = Math.max(0, Math.floor(base.y));
    const bx1 = Math.min(state.canvasW, Math.ceil(base.x + base.w));
    const by1 = Math.min(state.canvasH, Math.ceil(base.y + base.h));
    if (sel.mode === 'add' && rx0 >= bx0 && ry0 >= by0 && rx1 <= bx1 && ry1 <= by1) {
      // Adding a rectangle already contained in the base rectangle changes
      // neither its geometry nor its pixel set.
      return commit();
    }
    if (sel.mode === 'add' && rx0 <= bx0 && ry0 <= by0 && rx1 >= bx1 && ry1 >= by1) {
      // If the incoming rectangle contains the base, the union is still a
      // rectangle. Keep that compact representation instead of allocating a
      // potentially huge packed mask just to rediscover the same geometry.
      state.selection = { type: 'rect', x: rx0, y: ry0, w: rx1 - rx0, h: ry1 - ry0 };
      return commit();
    }
    if (sel.mode === 'add') {
      // Two overlapping/touching rectangles whose complete vertical or
      // horizontal span is identical still form one rectangle. Preserve the
      // geometric representation instead of materializing a packed mask.
      if (ry0 === by0 && ry1 === by1 && rx0 <= bx1 && rx1 >= bx0) {
        state.selection = { type: 'rect', x: Math.min(rx0, bx0), y: by0,
          w: Math.max(rx1, bx1) - Math.min(rx0, bx0), h: by1 - by0 };
        return commit();
      }
      if (rx0 === bx0 && rx1 === bx1 && ry0 <= by1 && ry1 >= by0) {
        state.selection = { type: 'rect', x: bx0, y: Math.min(ry0, by0),
          w: bx1 - bx0, h: Math.max(ry1, by1) - Math.min(ry0, by0) };
        return commit();
      }
    }
    if (sel.mode === 'subtract') {
      const disjoint = rx1 <= bx0 || rx0 >= bx1 || ry1 <= by0 || ry0 >= by1;
      if (disjoint) return commit();
      if (rx0 <= bx0 && ry0 <= by0 && rx1 >= bx1 && ry1 >= by1) {
        state.selection = createEmptySelectionMask(state.canvasW, state.canvasH);
        return commit();
      }
      // Removing a full-width top/bottom strip or a full-height left/right
      // strip leaves exactly one rectangle. Keep it geometric; only genuinely
      // non-rectangular differences need a mask.
      if (rx0 <= bx0 && rx1 >= bx1) {
        if (ry0 <= by0 && ry1 > by0 && ry1 < by1) {
          state.selection = { type: 'rect', x: bx0, y: ry1, w: bx1 - bx0, h: by1 - ry1 };
          return commit();
        }
        if (ry0 > by0 && ry0 < by1 && ry1 >= by1) {
          state.selection = { type: 'rect', x: bx0, y: by0, w: bx1 - bx0, h: ry0 - by0 };
          return commit();
        }
      }
      if (ry0 <= by0 && ry1 >= by1) {
        if (rx0 <= bx0 && rx1 > bx0 && rx1 < bx1) {
          state.selection = { type: 'rect', x: rx1, y: by0, w: bx1 - rx1, h: by1 - by0 };
          return commit();
        }
        if (rx0 > bx0 && rx0 < bx1 && rx1 >= bx1) {
          state.selection = { type: 'rect', x: bx0, y: by0, w: rx0 - bx0, h: by1 - by0 };
          return commit();
        }
      }
    }
  }

  if (base.type === 'mask' && sel.mode === 'intersect') {
    W = base.w;
    H = base.h;
    const sourceBounds = getMaskBounds(base);
    if (!sourceBounds || rx1 <= rx0 || ry1 <= ry0) {
      state.selection = createEmptySelectionMask(W, H);
      return commit();
    }
    if (before === base && rx0 <= sourceBounds.x && ry0 <= sourceBounds.y &&
        rx1 >= sourceBounds.x + sourceBounds.w && ry1 >= sourceBounds.y + sourceBounds.h) return commit();
    const x0 = Math.max(rx0, sourceBounds.x);
    const y0 = Math.max(ry0, sourceBounds.y);
    const x1 = Math.min(rx1, sourceBounds.x + sourceBounds.w);
    const y1 = Math.min(ry1, sourceBounds.y + sourceBounds.h);
    if (base.sparse === true && base.full === true) {
      mask = createPackedMask(W, H);
      count = maskSetRect(mask, x0, y0, x1, y1);
      const excluded = subtractSparseFullMaskExclusions(mask, base, x0, y0, x1, y1);
      count = subtractMaskCounts(count, excluded);
      mask.count = count;
      mask.bounds = maskCountIsZero(count) ? null : getMaskBounds(mask);
    } else if (base.sparse === true) {
      mask = intersectSparseMaskRect(base, x0, y0, x1, y1);
      count = mask.count;
    } else {
      mask = createPackedMask(W, H);
      let minX = W, minY = H, maxX = -1, maxY = -1;
      forEachMaskRowSpan(base, x0, y0, x1 - x0, y1 - y0, true, (row, start, end) => {
        const y = y0 + row;
        const x = x0 + start;
        const right = x0 + end;
        maskSetSpan(mask, y, x, right, true);
        count = addMaskCounts(count, right - x);
        if (x < minX) minX = x;
        if (right - 1 > maxX) maxX = right - 1;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      });
      mask.bounds = count ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } : null;
    }
    mask.count = count;
  } else {
    W = base.type === 'rect' ? state.canvasW : base.w;
    H = base.type === 'rect' ? state.canvasH : base.h;
    if (base.type === 'rect') {
      mask = createPackedMask(W, H);
      const bx0 = Math.max(0, Math.floor(base.x)), by0 = Math.max(0, Math.floor(base.y));
      const bx1 = Math.min(W, Math.ceil(base.x + base.w)), by1 = Math.min(H, Math.ceil(base.y + base.h));
      count = maskSetRect(mask, bx0, by0, bx1, by1);
      mask.bounds = count ? { x: bx0, y: by0, w: bx1 - bx0, h: by1 - by0 } : null;
    } else {
      mask = cloneMask(base);
      count = base.count !== undefined ? base.count : countMask(mask, maskAreaValue(W, H));
    }
  }

  if (sel.mode !== 'intersect' && rx1 > rx0 && ry1 > ry0) {
    const delta = maskUpdateRect(mask, rx0, ry0, rx1, ry1, sel.mode);
    if ((sel.mode === 'add' || sel.mode === 'subtract') && (delta === 0 || delta === 0n)) {
      // The cloned mask is discarded; retaining the original object also
      // preserves renderer caches and prevents a no-op history entry.
      return commit();
    }
    count = addMaskCounts(count, delta);
    mask.count = count;
    mask.bounds = null;
  }
  state.selection = maskCountIsZero(count)
    ? createEmptySelectionMask(W, H)
    : { type: 'mask', ...mask, w: W, h: H, count, bounds: mask.bounds };
  invalidateMaskCaches();
  commit();
  } catch (err) {
    state.selection = before;
    invalidateMaskCaches();
    console.error('Selection composition failed:', err);
    showOperationError('Не удалось изменить выделение: браузеру не хватило ресурсов. Предыдущее выделение сохранено.');
    updateInfo(); renderOverlay();
  }
}

