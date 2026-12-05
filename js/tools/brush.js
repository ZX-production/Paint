'use strict';

function drawingTile(drawing, tx, ty) {
  const index = historyTileKey(tx, ty);
  let tile = drawing.tiles.get(index);
  if (!tile) {
    const x = tx * HISTORY_TILE_SIZE, y = ty * HISTORY_TILE_SIZE;
    const w = Math.min(HISTORY_TILE_SIZE, drawing.W - x), h = Math.min(HISTORY_TILE_SIZE, drawing.H - y);
    const before = drawing.transaction.captureTile(drawing.layer, x, y, w, h);
    drawing.transaction.markLayerDirty(drawing.layer, { x, y, w, h }, { invalidate: false });
    tile = { index, x, y, w, h, before, touched: new Uint8Array(Math.ceil(w * h / 8)) };
    drawing.tiles.set(index, tile);
  }
  drawing.pendingTiles.add(index);
  return tile;
}

function* brushStampTiled(drawing, cx, cy, size, shouldYield = null) {
  const W = drawing.W;
  const H = drawing.H;
  const clip = drawing.clip;
  const color = drawing.color;
  const n = Number.isFinite(size) ? Math.max(1, Math.floor(size)) : 1;
  const half = Math.floor(n / 2);
  const x0 = Math.floor(cx) - half;
  const y0 = Math.floor(cy) - half;
  if (drawing.lastStampX === x0 && drawing.lastStampY === y0 && drawing.lastStampSize === n) return;
  drawing.lastStampX = x0;
  drawing.lastStampY = y0;
  drawing.lastStampSize = n;
  const left = Math.max(0, x0);
  const top = Math.max(0, y0);
  const right = Math.min(W, x0 + n);
  const bottom = Math.min(H, y0 + n);
  if (right <= left || bottom <= top || color[3] <= 0) return;

  const tx0 = Math.floor(left / HISTORY_TILE_SIZE);
  const ty0 = Math.floor(top / HISTORY_TILE_SIZE);
  const tx1 = Math.floor((right - 1) / HISTORY_TILE_SIZE);
  const ty1 = Math.floor((bottom - 1) / HISTORY_TILE_SIZE);
  const maskClip = !!clip && !clip.rect;
  const rowBatchSize = 8;

  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
    if (drawing.cancelled) return;
    const tileX = tx * HISTORY_TILE_SIZE;
    const tileY = ty * HISTORY_TILE_SIZE;
    let xStart = Math.max(left, tileX);
    let yStart = Math.max(top, tileY);
    let xEnd = Math.min(right, tileX + HISTORY_TILE_SIZE);
    let yEnd = Math.min(bottom, tileY + HISTORY_TILE_SIZE);
    if (clip?.rect) {
      xStart = Math.max(xStart, Math.ceil(clip.x));
      yStart = Math.max(yStart, Math.ceil(clip.y));
      xEnd = Math.min(xEnd, Math.ceil(clip.x + clip.w));
      yEnd = Math.min(yEnd, Math.ceil(clip.y + clip.h));
    }
    if (xEnd <= xStart || yEnd <= yStart) continue;

    const tileIndex = historyTileKey(tx, ty);
    const existingTile = drawing.tiles.get(tileIndex);
    if (maskClip || existingTile) {
      let hasPaintablePixel = false;
      for (let py = yStart; py < yEnd; py++) {
        const localRow = existingTile ? (py - existingTile.y) * existingTile.w : 0;
        for (let px = xStart; px < xEnd; px++) {
          if (existingTile) {
            const localIndex = localRow + px - existingTile.x;
            if (existingTile.touched[localIndex >>> 3] & (1 << (localIndex & 7))) continue;
          }
          if (maskClip && !maskHasAt(clip, px, py)) continue;
          hasPaintablePixel = true;
          break;
        }
        if (hasPaintablePixel) break;
        if (typeof shouldYield === 'function' && shouldYield()) yield tileIndex;
        if (drawing.cancelled) return;
      }
      if (!hasPaintablePixel) continue;
    }

    const tile = drawingTile(drawing, tx, ty);
    for (let batchTop = yStart; batchTop < yEnd; batchTop += rowBatchSize) {
      if (drawing.cancelled) return;
      const batchBottom = Math.min(yEnd, batchTop + rowBatchSize);
      const paintRows = () => {
        for (let py = batchTop; py < batchBottom; py++) {
          const localRow = (py - tile.y) * tile.w;
          let runStart = -1;
          for (let px = xStart; px < xEnd; px++) {
            const localIndex = localRow + px - tile.x;
            const touchedByte = localIndex >>> 3;
            const touchedBit = 1 << (localIndex & 7);
            if (!(tile.touched[touchedByte] & touchedBit)) {
              const selected = !clip || clip.rect || maskHasAt(clip, px, py);
              if (selected) {
                tile.touched[touchedByte] |= touchedBit;
                if (runStart < 0) runStart = px;
                continue;
              }
            }
            if (runStart >= 0) {
              drawing.ctx.fillRect(runStart, py, px - runStart, 1);
              runStart = -1;
            }
          }
          if (runStart >= 0) drawing.ctx.fillRect(runStart, py, xEnd - runStart, 1);
        }
      };
      if (typeof drawing.ctx.batch === 'function') drawing.ctx.batch(paintRows);
      else paintRows();
      if (typeof shouldYield === 'function' && shouldYield()) yield tile.index;
    }
    yield tile.index;
  }
}

function getPendingBrushTileRects(drawing) {
  const rows = new Map();
  for (const index of drawing.pendingTiles || []) {
    const tile = drawing.tiles.get(index);
    if (!tile) continue;
    let row = rows.get(tile.y);
    if (!row) rows.set(tile.y, row = []);
    row.push(tile);
  }
  const rowTops = [...rows.keys()].sort((a, b) => a - b);
  const rects = [];
  let activeRuns = new Map();
  for (const y of rowTops) {
    const tiles = rows.get(y).sort((a, b) => a.x - b.x);
    const runs = [];
    for (const tile of tiles) {
      const previous = runs[runs.length - 1];
      if (previous && previous.x + previous.w === tile.x) {
        previous.w += tile.w;
        previous.h = Math.max(previous.h, tile.h);
      } else {
        runs.push({ x: tile.x, y: tile.y, w: tile.w, h: tile.h });
      }
    }
    const nextRuns = new Map();
    for (const run of runs) {
      const key = `${run.x}:${run.w}`;
      const previous = activeRuns.get(key);
      if (previous && previous.y + previous.h === run.y) {
        previous.h += run.h;
        nextRuns.set(key, previous);
      } else {
        const rect = { ...run };
        rects.push(rect);
        nextRuns.set(key, rect);
      }
    }
    activeRuns = nextRuns;
  }
  if (rects.length > 64) {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const rect of rects) {
      left = Math.min(left, rect.x);
      top = Math.min(top, rect.y);
      right = Math.max(right, rect.x + rect.w);
      bottom = Math.max(bottom, rect.y + rect.h);
    }
    return [{ x: left, y: top, w: right - left, h: bottom - top }];
  }
  return rects;
}

function flushPendingBrushTiles(drawing, invalidateRect = invalidateCompositeRect) {
  if (drawing.cancelled || !drawing.pendingTiles?.size) return [];
  const rects = getPendingBrushTileRects(drawing);
  if (typeof invalidateRect === 'function') {
    for (const rect of rects) invalidateRect(rect);
  }
  drawing.pendingTiles.clear();
  return rects;
}

function clipBrushSegment(x0, y0, x1, y1, minX, minY, maxX, maxY) {
  if (![x0, y0, x1, y1, minX, minY, maxX, maxY].every(Number.isFinite)) return null;
  const dx = x1 - x0, dy = y1 - y0;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  let t0 = 0, t1 = 1;
  const tests = [[-dx, x0 - minX], [dx, maxX - x0], [-dy, y0 - minY], [dy, maxY - y0]];
  for (const [p, q] of tests) {
    if (p === 0) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; }
    else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  return { x0: x0 + t0 * dx, y0: y0 + t0 * dy, x1: x0 + t1 * dx, y1: y0 + t1 * dy };
}

function getStrokeSegmentRect(drawing, x0, y0, x1, y1, size) {
  const n = Number.isFinite(size) ? Math.max(1, Math.floor(size)) : 1;
  const pad = Math.ceil(n / 2) + 1;
  const clipped = clipBrushSegment(x0, y0, x1, y1, -pad, -pad, drawing.W + pad, drawing.H + pad);
  if (!clipped) return null;
  const { x0: ax, y0: ay, x1: bx, y1: by } = clipped;
  const dist = Math.hypot(bx - ax, by - ay);
  if (!Number.isFinite(dist)) return null;
  const steps = Math.max(1, Math.ceil(dist / Math.max(1, n / 2)));
  const x = Math.max(0, Math.floor(Math.min(ax, bx) - pad));
  const y = Math.max(0, Math.floor(Math.min(ay, by) - pad));
  const right = Math.min(drawing.W, Math.ceil(Math.max(ax, bx) + pad));
  const bottom = Math.min(drawing.H, Math.ceil(Math.max(ay, by) + pad));
  const rect = { x, y, w: Math.max(0, right - x), h: Math.max(0, bottom - y) };
  return rect.w > 0 && rect.h > 0 ? { ax, ay, bx, by, steps, rect, size: n } : null;
}

async function strokePolylineTiledAsync(drawing, points, x0, y0, size, onSegment = null, budgetMs = 6) {
  drawing.pendingTiles.clear();
  const sliceBudget = Number.isFinite(budgetMs) ? Math.max(1, budgetMs) : 6;
  let deadline = performance.now() + sliceBudget;
  const shouldYield = () => performance.now() >= deadline;
  const yieldBrushWork = async () => {
    flushPendingBrushTiles(drawing, onSegment || invalidateCompositeRect);
    await new Promise(resolve => setTimeout(resolve, 0));
    if (drawing.cancelled) return false;
    deadline = performance.now() + sliceBudget;
    return true;
  };

  for (const point of points) {
    if (drawing.cancelled) return;
    const segment = getStrokeSegmentRect(drawing, x0, y0, point.x, point.y, size);
    if (segment) {
      for (let i = 0; i <= segment.steps; i++) {
        if (drawing.cancelled) return;
        const t = i / segment.steps;
        for (const _ of brushStampTiled(drawing,
          segment.ax + (segment.bx - segment.ax) * t,
          segment.ay + (segment.by - segment.ay) * t,
          segment.size,
          shouldYield)) {
          if (shouldYield() && !(await yieldBrushWork())) return;
        }
        if (shouldYield() && !(await yieldBrushWork())) return;
      }
    }
    x0 = point.x;
    y0 = point.y;
  }
  flushPendingBrushTiles(drawing, onSegment || invalidateCompositeRect);
  return { x: x0, y: y0 };
}

function restoreDrawingTiles(drawing) {
  drawing.cancelled = true;
  drawing.pendingTiles?.clear();
  return drawing?.transaction?.rollback?.() ?? true;
}
