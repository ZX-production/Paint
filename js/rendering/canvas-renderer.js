'use strict';

function initCanvas(w, h, hex) {
  if (savingProject || documentRecoveryRequired || hasActiveDocumentGesture()) throw new Error('Нельзя заменить документ во время текущей операции.');
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 1 || h < 1) {
    throw new Error('Размеры холста должны быть положительными целыми числами.');
  }
  DocumentResourceLimits.assertDocumentDimensions(w, h);
  const c = createLayerSurface(w, h);
  c.setBaseColor(hexRgba(hex), false);
  const nextLayers = [{ name: 'Layer 1', visible: true, canvas: c }];
  const baseline = documentSnapshot(nextLayers, w, h, 0, null, null, 0, 0);
  const previousTextField = state.textField;
  withDocumentMutation([], () => {
    state.textField = null;
    state.canvasW = w;
    state.canvasH = h;
    Object.assign(state, {
      layers: nextLayers, activeLayerIndex: 0, selection: null, floating: null, lastFill: null, lastWand: null,
      historyViewCompensationX: 0, historyViewCompensationY: 0,
      history: [baseline], historyIndex: 0,
    });
    setDocumentRecoveryRequired(false);
    lastCursorCanvas = null;
    rebuildHistoryCanvasIndex();
    invalidateMaskCaches();
    invalidateComposite();
    updateHistoryButtons();
    updateLayerList({ revealActive: true });
    updateInfo();
    renderBase();
    if (typeof releaseFloatingMaskEdgeScratch === 'function') releaseFloatingMaskEdgeScratch();
  });
  if (previousTextField) {
    try {
      removeTFHandles(previousTextField);
      previousTextField.previewEl?.remove();
      previousTextField.el.remove();
    } catch (err) {
      console.error('Не удалось удалить DOM предыдущего текстового поля:', err);
    }
  }
  return true;
}

function getCheckerPattern(cell) {
  if (checkerPattern && checkerPatternSize === cell) return checkerPattern;
  const c = newTransientCanvas(cell * 2, cell * 2);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#1F1F1F'; ctx.fillRect(0, 0, cell * 2, cell * 2);
  ctx.fillStyle = '#5F5F5F'; ctx.fillRect(cell, 0, cell, cell); ctx.fillRect(0, cell, cell, cell);
  checkerPattern = viewCtx.createPattern(c, 'repeat');
  checkerPatternSize = cell;
  return checkerPattern;
}


const ANTS_DASH_SIZE = 2;
const ANTS_PERIOD = ANTS_DASH_SIZE * 2;
const ANTS_SPEED_PX_PER_SECOND = 22;
const ANTS_FRAME_INTERVAL_MS = 1000 / 30;
const prefersReducedMotionQuery = typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : null;
let prefersReducedMotion = prefersReducedMotionQuery?.matches === true;
let antsAnimationTimestamp = null;
let nextAntsAnimationAt = 0;
let antsAnimationTimerId = 0;

function handleReducedMotionPreferenceChange(event) {
  const nextPreference = event?.matches === true;
  if (nextPreference === prefersReducedMotion) return;
  prefersReducedMotion = nextPreference;
  antsAnimationTimestamp = null;
  nextAntsAnimationAt = 0;
  antsDirty = true;
  scheduleRender();
}

if (prefersReducedMotionQuery) {
  if (typeof prefersReducedMotionQuery.addEventListener === 'function') {
    prefersReducedMotionQuery.addEventListener('change', handleReducedMotionPreferenceChange);
  } else if (typeof prefersReducedMotionQuery.addListener === 'function') {
    prefersReducedMotionQuery.addListener(handleReducedMotionPreferenceChange);
  }
}
let previousStaticOverlayRects = [];
let antsOverlayVisible = false;
let staticOverlayNeedsFullClear = true;

function cancelAntsAnimationTimer() {
  if (!antsAnimationTimerId) return;
  clearTimeout(antsAnimationTimerId);
  antsAnimationTimerId = 0;
}

function scheduleAntsAnimationTimer() {
  if (antsAnimationTimerId || document.hidden) return;
  const remaining = nextAntsAnimationAt > 0 ? Math.max(0, nextAntsAnimationAt - performance.now()) : ANTS_FRAME_INTERVAL_MS;
  antsAnimationTimerId = setTimeout(() => {
    antsAnimationTimerId = 0;
    scheduleRender();
  }, remaining);
}

function hasAnimatedSelection() {
  return !!(selectionHasPixels(state.selection) || state.floating || selecting?.preview);
}

function updateAntsAnimation(timestamp, animate, advance = true) {
  if (!animate) {
    antsAnimationTimestamp = null;
    nextAntsAnimationAt = 0;
    return;
  }
  if (!advance) return;
  const now = Number.isFinite(timestamp) ? timestamp : performance.now();
  if (antsAnimationTimestamp !== null) {
    const elapsedMs = Math.max(0, Math.min(100, now - antsAnimationTimestamp));
    antsOffset = (antsOffset + elapsedMs * ANTS_SPEED_PX_PER_SECOND / 1000) % ANTS_PERIOD;
  }
  antsAnimationTimestamp = now;
  nextAntsAnimationAt = now + ANTS_FRAME_INTERVAL_MS;
}

function loop(timestamp) {
  renderFrameId = 0;
  const animate = hasAnimatedSelection() && !document.hidden && !prefersReducedMotion;
  const now = Number.isFinite(timestamp) ? timestamp : performance.now();
  const animationFrameDue = animate && (nextAntsAnimationAt === 0 || now >= nextAntsAnimationAt - 0.5);
  updateAntsAnimation(now, animate, animationFrameDue);
  if (animationFrameDue) antsDirty = true;
  if (typeof flushCompositeInvalidations === 'function') flushCompositeInvalidations();
  if (dirty) {
    drawBase();
    dirty = false;
    pendingBaseRects.length = 0;
    overlayDirty = true;
    antsDirty = true;
  } else if (pendingBaseRects.length) {
    const rects = pendingBaseRects;
    pendingBaseRects = [];
    const screenRects = rects.map(documentRectToViewRect).filter(rect => rect && rect.w > 0 && rect.h > 0);
    const viewportArea = Math.max(1, viewW * viewH);
    const requestedArea = screenRects.reduce((sum, rect) => sum + rect.w * rect.h, 0);
    if (screenRects.length) {
      if (requestedArea >= viewportArea * 0.45) {
        drawBase();
      } else {
        for (const rect of screenRects) drawBase(rect);
      }
    }
  }
  if (overlayDirty) {
    drawStaticOverlay();
    overlayDirty = false;
  }
  let hasVisibleAnts = antsOverlayVisible;
  if (antsDirty) {
    hasVisibleAnts = drawAntsOverlay();
    antsDirty = false;
  }
  if (animate && hasVisibleAnts) scheduleAntsAnimationTimer();
  else cancelAntsAnimationTimer();
}

document.addEventListener('visibilitychange', () => {
  cancelAntsAnimationTimer();
  antsAnimationTimestamp = null;
  nextAntsAnimationAt = 0;
  if (!document.hidden && hasAnimatedSelection()) {
    antsDirty = true;
    scheduleRender();
  }
});

let devicePixelRatioMediaQuery = null;

function handleDevicePixelRatioChange() {
  const nextDpr = Math.max(1, devicePixelRatio || 1);
  if (nextDpr !== DPR) resizeView();
  else watchDevicePixelRatio();
}

function watchDevicePixelRatio() {
  if (devicePixelRatioMediaQuery) devicePixelRatioMediaQuery.removeEventListener('change', handleDevicePixelRatioChange);
  devicePixelRatioMediaQuery = matchMedia(`(resolution: ${Math.max(1, devicePixelRatio || 1)}dppx)`);
  devicePixelRatioMediaQuery.addEventListener('change', handleDevicePixelRatioChange, { once: true });
}

function resizeView() {
  updateDvhCSSVariables();
  document.documentElement.style.setProperty('--toolbar-height', `${Math.max(dvh(3.5), 30)}px`);
  $('#topPanel').style.height = `${Math.max(dvh(3.5), 30)}px`;
  DPR = Math.max(1, devicePixelRatio || 1);
  watchDevicePixelRatio();
  const r = refreshCanvasRect();
  viewW = r.width; viewH = r.height;
  viewCanvas.width = Math.max(1, Math.round(r.width * DPR));
  viewCanvas.height = Math.max(1, Math.round(r.height * DPR));
  overlayCanvas.width = viewCanvas.width;
  overlayCanvas.height = viewCanvas.height;
  antsCanvas.width = 1;
  antsCanvas.height = 1;
  antsCanvas.style.display = 'none';
  antsCanvas.style.width = '1px';
  antsCanvas.style.height = '1px';
  antsOverlayVisible = false;
  previousStaticOverlayRects = [];
  staticOverlayNeedsFullClear = true;
  DPRX = viewCanvas.width / Math.max(1, r.width);
  DPRY = viewCanvas.height / Math.max(1, r.height);
  checkerPattern = null;
  invalidateCompositeCache();
  if (typeof updateLayerList === 'function') updateLayerList();
  renderBase();
}

function drawCheckerboard(ctx, x, y, w, h) {
  if (!(w > 0 && h > 0)) return;
  const pat = getCheckerPattern(Math.max(2, Math.round(dvh(1))));
  ctx.fillStyle = pat;
  ctx.fillRect(x, y, w, h);
}

function getPixelAlignedDocumentBounds(sx, sy, cw, ch) {
  if (![sx, sy, cw, ch, DPRX, DPRY].every(Number.isFinite) || cw <= 0 || ch <= 0 || DPRX <= 0 || DPRY <= 0) {
    return { px0: 0, py0: 0, px1: 0, py1: 0, x: 0, y: 0, w: 0, h: 0 };
  }
  const px0 = Math.ceil(sx * DPRX), py0 = Math.ceil(sy * DPRY);
  const px1 = Math.floor((sx + cw) * DPRX), py1 = Math.floor((sy + ch) * DPRY);
  return { px0, py0, px1, py1, x: px0 / DPRX, y: py0 / DPRY,
    w: Math.max(0, px1 - px0) / DPRX, h: Math.max(0, py1 - py0) / DPRY };
}

function drawCanvasFrame(sx, sy, cw, ch, clipRect = null) {
  const W = viewCanvas.width, H = viewCanvas.height;
  if (![sx, sy, cw, ch, DPRX, DPRY].every(Number.isFinite) || cw <= 0 || ch <= 0 || DPRX <= 0 || DPRY <= 0) return;
  const left = Math.ceil(sx * DPRX), top = Math.ceil(sy * DPRY);
  let right = Math.floor((sx + cw) * DPRX), bottom = Math.floor((sy + ch) * DPRY);
  if (right <= left) right = left + 1;
  if (bottom <= top) bottom = top + 1;
  const tx = Math.max(1, Math.round(DPRX)), ty = Math.max(1, Math.round(DPRY));
  const clipLeft = clipRect ? Math.max(0, Math.floor(clipRect.x * DPRX)) : 0;
  const clipTop = clipRect ? Math.max(0, Math.floor(clipRect.y * DPRY)) : 0;
  const clipRight = clipRect ? Math.min(W, Math.ceil((clipRect.x + clipRect.w) * DPRX)) : W;
  const clipBottom = clipRect ? Math.min(H, Math.ceil((clipRect.y + clipRect.h) * DPRY)) : H;
  if (clipRight <= clipLeft || clipBottom <= clipTop) return;
  const makeColor = n => (n & 1) ? [0x7F, 0x7F, 0x7F, 255] : [0x5F, 0x5F, 0x5F, 255];

  const horizontal = (edgeY, xA, xB, phase) => {
    const y0 = Math.max(0, clipTop, edgeY), y1 = Math.min(H, clipBottom, edgeY + ty);
    const x0 = Math.max(0, clipLeft, xA), x1 = Math.min(W, clipRight, xB);
    if (x1 <= x0 || y1 <= y0) return;
    const width = x1 - x0;
    for (let y = y0; y < y1; y++) {
      const img = viewCtx.createImageData(width, 1), d = img.data;
      for (let i = 0; i < width; i++) {
        const c = makeColor((x0 + i - phase) & 1), k = i * 4;
        d[k] = c[0]; d[k + 1] = c[1]; d[k + 2] = c[2]; d[k + 3] = 255;
      }
      viewCtx.putImageData(img, x0, y);
    }
  };
  const vertical = (edgeX, yA, yB, phase) => {
    const x0 = Math.max(0, clipLeft, edgeX), x1 = Math.min(W, clipRight, edgeX + tx);
    const y0 = Math.max(0, clipTop, yA), y1 = Math.min(H, clipBottom, yB);
    if (y1 <= y0 || x1 <= x0) return;
    const height = y1 - y0;
    for (let x = x0; x < x1; x++) {
      const img = viewCtx.createImageData(1, height), d = img.data;
      for (let i = 0; i < height; i++) {
        const c = makeColor((y0 + i - phase) & 1), k = i * 4;
        d[k] = c[0]; d[k + 1] = c[1]; d[k + 2] = c[2]; d[k + 3] = 255;
      }
      viewCtx.putImageData(img, x, y0);
    }
  };

  horizontal(top - ty, left - tx, right + tx, left - tx);
  horizontal(bottom, left - tx, right + tx, left - tx);
  vertical(left - tx, top - ty, bottom + ty, top - ty);
  vertical(right, top - ty, bottom + ty, top - ty);
}

let floatingPreviewScratch = null;

function drawFloatingLayerPreview(context, surface, destination) {
  if (!surface || !Number.isFinite(destination.x) || !Number.isFinite(destination.y) ||
      !Number.isFinite(destination.w) || !Number.isFinite(destination.h) ||
      destination.w <= 0 || destination.h <= 0 || context.imageSmoothingEnabled) return false;
  const transform = context.getTransform();
  const a = transform.a, b = transform.b, c = transform.c, d = transform.d, e = transform.e, f = transform.f;
  const determinant = a * d - b * c;
  if (![a, b, c, d, e, f, determinant].every(Number.isFinite) || Math.abs(determinant) < 1e-15) return false;
  const scaleX = Math.hypot(a, b), scaleY = Math.hypot(c, d);
  if (!(scaleX > 0 && scaleY > 0)) return false;

  const inversePoint = (x, y) => {
    const px = x - e, py = y - f;
    return {
      x: (d * px - c * py) / determinant,
      y: (a * py - b * px) / determinant,
    };
  };
  const corners = [
    inversePoint(0, 0),
    inversePoint(context.canvas.width, 0),
    inversePoint(context.canvas.width, context.canvas.height),
    inversePoint(0, context.canvas.height),
  ];
  const visibleLeft = Math.max(destination.x, Math.min(...corners.map(point => point.x)));
  const visibleTop = Math.max(destination.y, Math.min(...corners.map(point => point.y)));
  const visibleRight = Math.min(destination.x + destination.w, Math.max(...corners.map(point => point.x)));
  const visibleBottom = Math.min(destination.y + destination.h, Math.max(...corners.map(point => point.y)));
  if (!(visibleRight > visibleLeft && visibleBottom > visibleTop)) return true;

  const sourceScaleX = surface.width / destination.w;
  const sourceScaleY = surface.height / destination.h;
  const sourceLeft = Math.max(0, (visibleLeft - destination.x) * sourceScaleX);
  const sourceTop = Math.max(0, (visibleTop - destination.y) * sourceScaleY);
  const sourceRight = Math.min(surface.width, (visibleRight - destination.x) * sourceScaleX);
  const sourceBottom = Math.min(surface.height, (visibleBottom - destination.y) * sourceScaleY);
  if (!(sourceRight > sourceLeft && sourceBottom > sourceTop)) return true;

  const localLeft = destination.x + sourceLeft / sourceScaleX;
  const localTop = destination.y + sourceTop / sourceScaleY;
  const localRight = destination.x + sourceRight / sourceScaleX;
  const localBottom = destination.y + sourceBottom / sourceScaleY;
  const width = Math.max(1, Math.ceil((localRight - localLeft) * scaleX));
  const height = Math.max(1, Math.ceil((localBottom - localTop) * scaleY));
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return false;

  try {
    if (!floatingPreviewScratch) {
      const canvas = newTransientCanvas(width, height);
      floatingPreviewScratch = { canvas, context: canvas.getContext('2d') };
    } else if (floatingPreviewScratch.canvas.width !== width || floatingPreviewScratch.canvas.height !== height) {
      floatingPreviewScratch.canvas.width = width;
      floatingPreviewScratch.canvas.height = height;
      floatingPreviewScratch.context = floatingPreviewScratch.canvas.getContext('2d');
    }
    const scratch = floatingPreviewScratch;
    if (!scratch.context) return false;
    const scratchContext = scratch.context;
    scratchContext.setTransform(1, 0, 0, 1, 0, 0);
    scratchContext.clearRect(0, 0, width, height);
    scratchContext.imageSmoothingEnabled = false;
    scratchContext.imageSmoothingQuality = 'low';
    scratchContext.setTransform(scaleX, 0, 0, scaleY, -localLeft * scaleX, -localTop * scaleY);
    drawLayerSurface(scratchContext, surface,
      sourceLeft, sourceTop, sourceRight - sourceLeft, sourceBottom - sourceTop,
      localLeft, localTop, localRight - localLeft, localBottom - localTop);
    scratchContext.setTransform(1, 0, 0, 1, 0, 0);
    context.drawImage(scratch.canvas, 0, 0, width, height,
      localLeft, localTop, localRight - localLeft, localBottom - localTop);
    return true;
  } catch (error) {
    floatingPreviewScratch = null;
    return false;
  }
}

function releaseFloatingPreviewScratch() {
  if (!floatingPreviewScratch) return;
  floatingPreviewScratch.canvas.width = 1;
  floatingPreviewScratch.canvas.height = 1;
  floatingPreviewScratch = null;
}

function documentRectToViewRect(rect) {
  const scale = state.view.scale;
  if (!rect || !Number.isFinite(scale) || scale <= 0 || ![rect.x, rect.y, rect.w, rect.h].every(Number.isFinite)) return null;
  const pixelX = 1 / Math.max(1, DPRX), pixelY = 1 / Math.max(1, DPRY);
  const left = state.view.x + rect.x * scale;
  const top = state.view.y + rect.y * scale;
  const right = state.view.x + (rect.x + rect.w) * scale;
  const bottom = state.view.y + (rect.y + rect.h) * scale;
  const x0 = Math.floor(left * DPRX) / DPRX - pixelX;
  const y0 = Math.floor(top * DPRY) / DPRY - pixelY;
  const x1 = Math.ceil(right * DPRX) / DPRX + pixelX;
  const y1 = Math.ceil(bottom * DPRY) / DPRY + pixelY;
  const clippedLeft = Math.max(0, x0), clippedTop = Math.max(0, y0);
  const clippedRight = Math.min(viewW, x1), clippedBottom = Math.min(viewH, y1);
  if (!(clippedRight > clippedLeft && clippedBottom > clippedTop)) return null;
  return { x: clippedLeft, y: clippedTop, w: clippedRight - clippedLeft, h: clippedBottom - clippedTop };
}

function intersectViewRects(a, b) {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.w, b.x + b.w), bottom = Math.min(a.y + a.h, b.y + b.h);
  return right > x && bottom > y ? { x, y, w: right - x, h: bottom - y } : { x: 0, y: 0, w: 0, h: 0 };
}

function drawBase(renderClip = null) {
  if (typeof flushCompositeInvalidations === 'function') flushCompositeInvalidations();
  if (!(viewW > 0 && viewH > 0)) return;
  const targetClip = renderClip
    ? intersectViewRects(renderClip, { x: 0, y: 0, w: viewW, h: viewH })
    : { x: 0, y: 0, w: viewW, h: viewH };
  if (!(targetClip.w > 0 && targetClip.h > 0)) return;

  viewCtx.setTransform(DPRX, 0, 0, DPRY, 0, 0);
  viewCtx.imageSmoothingEnabled = false;
  viewCtx.save();
  viewCtx.beginPath();
  viewCtx.rect(targetClip.x, targetClip.y, targetClip.w, targetClip.h);
  viewCtx.clip();
  viewCtx.fillStyle = '#3F3F3F';
  viewCtx.fillRect(targetClip.x, targetClip.y, targetClip.w, targetClip.h);

  const sx = state.view.x, sy = state.view.y, sc = state.view.scale;
  const docW = canvasResizePreview?.w ?? state.canvasW;
  const docH = canvasResizePreview?.h ?? state.canvasH;
  const cw = docW * sc, ch = docH * sc;
  const documentBounds = getPixelAlignedDocumentBounds(sx, sy, cw, ch);
  const visibleClip = intersectViewRects({
    x: Math.max(0, documentBounds.x),
    y: Math.max(0, documentBounds.y),
    w: Math.max(0, Math.min(viewW, documentBounds.x + documentBounds.w) - Math.max(0, documentBounds.x)),
    h: Math.max(0, Math.min(viewH, documentBounds.y + documentBounds.h) - Math.max(0, documentBounds.y)),
  }, targetClip);

  if (visibleClip.w > 0 && visibleClip.h > 0) {
    viewCtx.save();
    viewCtx.beginPath();
    viewCtx.rect(visibleClip.x, visibleClip.y, visibleClip.w, visibleClip.h);
    viewCtx.clip();
    drawCheckerboard(viewCtx, visibleClip.x, visibleClip.y, visibleClip.w, visibleClip.h);

    const layerOffsetX = canvasResizePreview ? -canvasResizePreview.offX : 0;
    const layerOffsetY = canvasResizePreview ? -canvasResizePreview.offY : 0;
    const compositeTiles = buildCompositeViewTiles(sx, sy, sc, docW, docH, layerOffsetX, layerOffsetY, visibleClip, !!renderClip);
    if (compositeTiles) {
      for (const tile of compositeTiles) drawImagePixelAligned(viewCtx, tile.canvas, tile.x, tile.y, tile.w, tile.h);
    } else {
      const visibleDocumentLeft = (visibleClip.x - sx) / sc;
      const visibleDocumentTop = (visibleClip.y - sy) / sc;
      const visibleDocumentRight = (visibleClip.x + visibleClip.w - sx) / sc;
      const visibleDocumentBottom = (visibleClip.y + visibleClip.h - sy) / sc;
      viewCtx.save();
      viewCtx.translate(sx, sy);
      viewCtx.scale(sc, sc);
      for (const layer of state.layers) {
        if (!layer.visible) continue;
        const sourceLeft = Math.max(0, Math.floor(visibleDocumentLeft - layerOffsetX));
        const sourceTop = Math.max(0, Math.floor(visibleDocumentTop - layerOffsetY));
        const sourceRight = Math.min(layer.canvas.width, Math.ceil(visibleDocumentRight - layerOffsetX));
        const sourceBottom = Math.min(layer.canvas.height, Math.ceil(visibleDocumentBottom - layerOffsetY));
        if (sourceRight <= sourceLeft || sourceBottom <= sourceTop) continue;
        const sourceWidth = sourceRight - sourceLeft;
        const sourceHeight = sourceBottom - sourceTop;
        drawLayerSurface(viewCtx, layer.canvas, sourceLeft, sourceTop, sourceWidth, sourceHeight,
          sourceLeft + layerOffsetX, sourceTop + layerOffsetY, sourceWidth, sourceHeight);
      }
      viewCtx.restore();
    }

    viewCtx.save();
    viewCtx.translate(sx, sy);
    viewCtx.scale(sc, sc);
    if (state.floating) {
      const f = state.floating;
      viewCtx.save();
      viewCtx.translate(f.x + f.w / 2, f.y + f.h / 2);
      viewCtx.rotate(f.angle || 0);
      const destination = { x: -f.w / 2, y: -f.h / 2, w: f.w, h: f.h };
      const rendered = f.angle ? drawFloatingLayerPreview(viewCtx, f.canvas, destination) : false;
      if (!rendered) {
        if (floatingResizePreview) {
          viewCtx.save();
          if (floatingResizePreview.flipW || floatingResizePreview.flipH) {
            viewCtx.scale(floatingResizePreview.flipW ? -1 : 1, floatingResizePreview.flipH ? -1 : 1);
          }
          drawLayerSurface(viewCtx, f.canvas, destination.x, destination.y, destination.w, destination.h);
          viewCtx.restore();
        } else drawLayerSurface(viewCtx, f.canvas, destination.x, destination.y);
      }
      viewCtx.restore();
      if (!f.angle) releaseFloatingPreviewScratch();
    } else {
      releaseFloatingPreviewScratch();
    }
    viewCtx.restore();
    viewCtx.restore();
    if (state.gridEnabled) drawGrid(viewCtx, visibleClip);
  }

  drawCanvasFrame(sx, sy, cw, ch, targetClip);
  viewCtx.restore();
}

function mergeOverlayRectangles(rectangles) {
  const merged = [];
  for (const rect of rectangles) {
    if (!rect || ![rect.x, rect.y, rect.w, rect.h].every(Number.isFinite) || rect.w <= 0 || rect.h <= 0) continue;
    let next = { ...rect };
    let changed = true;
    while (changed) {
      changed = false;
      for (let index = merged.length - 1; index >= 0; index--) {
        const candidate = merged[index];
        const touches = candidate.x <= next.x + next.w + 2 && candidate.x + candidate.w + 2 >= next.x &&
          candidate.y <= next.y + next.h + 2 && candidate.y + candidate.h + 2 >= next.y;
        if (!touches) continue;
        const left = Math.min(next.x, candidate.x), top = Math.min(next.y, candidate.y);
        const right = Math.max(next.x + next.w, candidate.x + candidate.w);
        const bottom = Math.max(next.y + next.h, candidate.y + candidate.h);
        next = { x: left, y: top, w: right - left, h: bottom - top };
        merged.splice(index, 1);
        changed = true;
      }
    }
    merged.push(next);
  }
  return merged;
}

function drawOverlayLayer(ctx, currentRects, previousRects, fullClear, drawContent) {
  const clippedCurrent = mergeOverlayRectangles(currentRects || []);
  ctx.setTransform(DPRX, 0, 0, DPRY, 0, 0);
  ctx.lineWidth = 1;
  if (fullClear) {
    ctx.clearRect(0, 0, viewW, viewH);
    drawContent(ctx);
    return clippedCurrent;
  }

  const dirtyRects = mergeOverlayRectangles([...(previousRects || []), ...clippedCurrent]);
  if (!dirtyRects.length) return clippedCurrent;
  ctx.save();
  ctx.beginPath();
  for (const rect of dirtyRects) ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();
  for (const rect of dirtyRects) ctx.clearRect(rect.x, rect.y, rect.w, rect.h);
  drawContent(ctx);
  ctx.restore();
  return clippedCurrent;
}

function drawStaticOverlay() {
  const currentRects = typeof getStaticSelectionOverlayRects === 'function'
    ? getStaticSelectionOverlayRects()
    : [];
  const rectanglePreviewRect = typeof getRectangleGesturePreviewViewRect === 'function'
    ? getRectangleGesturePreviewViewRect()
    : null;
  if (rectanglePreviewRect) currentRects.push(rectanglePreviewRect);

  previousStaticOverlayRects = drawOverlayLayer(
    overlayCtx,
    currentRects,
    previousStaticOverlayRects,
    staticOverlayNeedsFullClear,
    ctx => {
      drawSelectionStatic(ctx);
      if (typeof drawRectangleGesturePreview === 'function') {
        try { drawRectangleGesturePreview(ctx); }
        catch (error) { console.error('Не удалось обновить предпросмотр прямоугольника:', error); }
      }
      if (state.tool === 'arrow') drawCanvasHandles(ctx, canvasHandleRect());
    },
  );
  staticOverlayNeedsFullClear = false;
}

function drawAntsOverlay() {
  const regions = typeof getAnimatedSelectionOverlayRects === 'function' ? getAnimatedSelectionOverlayRects() : [];
  if (!regions.length || !(viewW > 0 && viewH > 0)) {
    if (antsCanvas.width !== 1) antsCanvas.width = 1;
    if (antsCanvas.height !== 1) antsCanvas.height = 1;
    antsCanvas.style.display = 'none';
    antsCanvas.style.width = '1px';
    antsCanvas.style.height = '1px';
    antsOverlayVisible = false;
    return false;
  }

  const leftPixel = clamp(Math.floor(Math.min(...regions.map(rect => rect.x)) * DPRX), 0, viewCanvas.width);
  const topPixel = clamp(Math.floor(Math.min(...regions.map(rect => rect.y)) * DPRY), 0, viewCanvas.height);
  const rightPixel = clamp(Math.ceil(Math.max(...regions.map(rect => rect.x + rect.w)) * DPRX), 0, viewCanvas.width);
  const bottomPixel = clamp(Math.ceil(Math.max(...regions.map(rect => rect.y + rect.h)) * DPRY), 0, viewCanvas.height);
  if (!(rightPixel > leftPixel && bottomPixel > topPixel)) {
    antsCanvas.style.display = 'none';
    antsOverlayVisible = false;
    return false;
  }

  const left = leftPixel / DPRX;
  const top = topPixel / DPRY;
  const pixelWidth = rightPixel - leftPixel;
  const pixelHeight = bottomPixel - topPixel;
  const cssWidth = pixelWidth / DPRX;
  const cssHeight = pixelHeight / DPRY;
  if (antsCanvas.width !== pixelWidth) antsCanvas.width = pixelWidth;
  if (antsCanvas.height !== pixelHeight) antsCanvas.height = pixelHeight;
  antsCanvas.style.left = `${(viewCanvasRect?.left || 0) + left}px`;
  antsCanvas.style.top = `${(viewCanvasRect?.top || 0) + top}px`;
  antsCanvas.style.width = `${cssWidth}px`;
  antsCanvas.style.height = `${cssHeight}px`;
  antsCanvas.style.display = 'block';

  const scaleX = DPRX;
  const scaleY = DPRY;
  antsCtx.setTransform(1, 0, 0, 1, 0, 0);
  antsCtx.clearRect(0, 0, antsCanvas.width, antsCanvas.height);
  antsCtx.setTransform(scaleX, 0, 0, scaleY, -leftPixel, -topPixel);
  antsCtx.save();
  antsCtx.beginPath();
  for (const rect of regions) antsCtx.rect(rect.x, rect.y, rect.w, rect.h);
  antsCtx.clip();
  antsCtx.lineWidth = 1;
  if (selectionHasPixels(state.selection) || state.floating) drawSelectionAnts(antsCtx);
  if (state.tool === 'arrow' && (selectionHasPixels(state.selection) || state.floating)) drawCanvasHandles(antsCtx, canvasHandleRect());
  if (selecting?.preview) drawSelectionPreview(antsCtx, selecting.preview);
  antsCtx.restore();
  antsOverlayVisible = true;
  return true;
}

function alignGridStrokeCoordinate(position, backingScale, strokePixelWidth = Math.max(1, Math.round(backingScale))) {
  const pixelWidth = Math.max(1, strokePixelWidth);
  const centerOffset = pixelWidth % 2 === 1 ? 0.5 : 0;
  return (Math.round(position * backingScale - centerOffset) + centerOffset) / backingScale;
}

function drawGrid(ctx, clipRect = null) {
  const step = state.gridSize * state.view.scale;
  const stepXBacking = step * DPRX;
  const stepYBacking = step * DPRY;
  const getLineStride = backingStep => {
    if (!Number.isFinite(backingStep) || backingStep <= 0) return 0;
    return Math.max(1, Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(2 / backingStep)));
  };
  const verticalStride = getLineStride(stepXBacking);
  const horizontalStride = getLineStride(stepYBacking);
  const drawVertical = verticalStride > 0;
  const drawHorizontal = horizontalStride > 0;
  if (!drawVertical && !drawHorizontal) return;
  const cx = state.view.x, cy = state.view.y;
  const docW = canvasResizePreview?.w ?? state.canvasW, docH = canvasResizePreview?.h ?? state.canvasH;
  const cw = docW * state.view.scale, ch = docH * state.view.scale;
  const fullX0 = Math.max(0, cx), fullX1 = Math.min(viewW, cx + cw);
  const fullY0 = Math.max(0, cy), fullY1 = Math.min(viewH, cy + ch);
  const x0 = Math.max(fullX0, clipRect?.x ?? 0), x1 = Math.min(fullX1, clipRect ? clipRect.x + clipRect.w : viewW);
  const y0 = Math.max(fullY0, clipRect?.y ?? 0), y1 = Math.min(fullY1, clipRect ? clipRect.y + clipRect.h : viewH);
  if (x1 <= x0 || y1 <= y0) return;
  const gs = state.gridSize;
  const kxMax = Math.ceil(docW / gs), kyMax = Math.ceil(docH / gs);
  const kxStart = drawVertical ? clamp(Math.floor((x0 - cx) / step), 0, kxMax) : 0;
  const kxEnd = drawVertical ? clamp(Math.ceil((x1 - cx) / step), 0, kxMax) : -1;
  const kyStart = drawHorizontal ? clamp(Math.floor((y0 - cy) / step), 0, kyMax) : 0;
  const kyEnd = drawHorizontal ? clamp(Math.ceil((y1 - cy) / step), 0, kyMax) : -1;
  const kxFirst = drawVertical ? Math.ceil(kxStart / verticalStride) * verticalStride : 0;
  const kyFirst = drawHorizontal ? Math.ceil(kyStart / horizontalStride) * horizontalStride : 0;
  const visibleVerticalStep = stepXBacking * verticalStride;
  const visibleHorizontalStep = stepYBacking * horizontalStride;
  const gridClip = getPixelAlignedDocumentBounds(cx, cy, cw, ch);
  if (!(gridClip.w > 0 && gridClip.h > 0)) return;

  const verticalWidthPixels = drawVertical
    ? Math.min(Math.max(1, Math.round(DPRX)), Math.max(1, Math.floor(visibleVerticalStep / 2)))
    : 1;
  const horizontalWidthPixels = drawHorizontal
    ? Math.min(Math.max(1, Math.round(DPRY)), Math.max(1, Math.floor(visibleHorizontalStep / 2)))
    : 1;
  const verticalDashCss = Math.max(1, Math.round(DPRY)) / DPRY;
  const horizontalDashCss = Math.max(1, Math.round(DPRX)) / DPRX;
  const dashY0 = Math.floor(fullY0 * DPRY) / DPRY;
  const dashY1 = Math.ceil(fullY1 * DPRY) / DPRY;
  const dashX0 = Math.floor(fullX0 * DPRX) / DPRX;
  const dashX1 = Math.ceil(fullX1 * DPRX) / DPRX;

  ctx.save();
  ctx.beginPath(); ctx.rect(gridClip.x, gridClip.y, gridClip.w, gridClip.h); ctx.clip();
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';

  if (drawVertical) {
    ctx.lineWidth = verticalWidthPixels / DPRX;
    ctx.setLineDash([verticalDashCss, verticalDashCss]);
    for (const [offset, color] of [[0, '#000'], [1, '#fff']]) {
      ctx.strokeStyle = color;
      ctx.lineDashOffset = offset * verticalDashCss;
      ctx.beginPath();
      for (let k = kxFirst; k <= kxEnd; k += verticalStride) {
        const x = alignGridStrokeCoordinate(cx + k * step, DPRX, verticalWidthPixels);
        ctx.moveTo(x, dashY0);
        ctx.lineTo(x, dashY1);
      }
      ctx.stroke();
    }
  }

  if (drawHorizontal) {
    ctx.lineWidth = horizontalWidthPixels / DPRY;
    ctx.setLineDash([horizontalDashCss, horizontalDashCss]);
    for (const [offset, color] of [[0, '#000'], [1, '#fff']]) {
      ctx.strokeStyle = color;
      ctx.lineDashOffset = offset * horizontalDashCss;
      ctx.beginPath();
      for (let k = kyFirst; k <= kyEnd; k += horizontalStride) {
        const y = alignGridStrokeCoordinate(cy + k * step, DPRY, horizontalWidthPixels);
        ctx.moveTo(dashX0, y);
        ctx.lineTo(dashX1, y);
      }
      ctx.stroke();
    }
  }
  ctx.restore();
}

