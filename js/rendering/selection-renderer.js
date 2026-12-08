'use strict';

function sparseMaskFirstSetBit(data, start, end) {
  if (end <= start) return -1;
  const firstByte = Math.floor(start / 8);
  const lastByte = Math.floor((end - 1) / 8);
  for (let byteIndex = firstByte; byteIndex <= lastByte; byteIndex++) {
    let bits = data[byteIndex] || 0;
    if (byteIndex === firstByte) bits &= (0xff << (start & 7)) & 0xff;
    if (byteIndex === lastByte) {
      const bitCount = end - byteIndex * 8;
      if (bitCount < 8) bits &= (1 << bitCount) - 1;
    }
    if (bits) return byteIndex * 8 + 31 - Math.clz32(bits & -bits);
  }
  return -1;
}

function sparseMaskLastSetBit(data, start, end) {
  if (end <= start) return -1;
  const firstByte = Math.floor(start / 8);
  const lastByte = Math.floor((end - 1) / 8);
  for (let byteIndex = lastByte; byteIndex >= firstByte; byteIndex--) {
    let bits = data[byteIndex] || 0;
    if (byteIndex === firstByte) bits &= (0xff << (start & 7)) & 0xff;
    if (byteIndex === lastByte) {
      const bitCount = end - byteIndex * 8;
      if (bitCount < 8) bits &= (1 << bitCount) - 1;
    }
    if (bits) return byteIndex * 8 + 31 - Math.clz32(bits);
  }
  return -1;
}

function sparseSelectionTileBounds(value, dimensions) {
  const { width, height } = dimensions;
  if (value === true || value === undefined) return { minX: 0, minY: 0, maxX: width - 1, maxY: height - 1 };
  if (value === false || value === null) return null;
  if (!(value instanceof Uint8Array)) return undefined;
  const pixels = width * height;
  const first = sparseMaskFirstSetBit(value, 0, pixels);
  if (first < 0) return null;
  const last = sparseMaskLastSetBit(value, 0, pixels);
  let minX = width;
  let maxX = -1;
  for (let y = 0; y < height; y++) {
    const rowStart = y * width;
    const rowEnd = rowStart + width;
    const rowFirst = sparseMaskFirstSetBit(value, rowStart, rowEnd);
    if (rowFirst >= 0) minX = Math.min(minX, rowFirst - rowStart);
    const rowLast = sparseMaskLastSetBit(value, rowStart, rowEnd);
    if (rowLast >= 0) maxX = Math.max(maxX, rowLast - rowStart);
  }
  return {
    minX,
    minY: Math.floor(first / width),
    maxX,
    maxY: Math.floor(last / width),
  };
}

function sparseFullMaskEdgeCoordinate(mask, groupCount, acrossCount, axis, fromStart, tileBounds) {
  const tileSize = MASK_STORAGE_TILE_SIZE;
  const dimension = axis === 'x' ? mask.w : mask.h;
  const tiles = mask.tiles;
  for (let groupIndex = fromStart ? 0 : groupCount - 1;
    fromStart ? groupIndex < groupCount : groupIndex >= 0;
    groupIndex += fromStart ? 1 : -1) {
    let missing = false;
    let edge = fromStart ? Infinity : -Infinity;
    for (let otherIndex = 0; otherIndex < acrossCount; otherIndex++) {
      const tx = axis === 'x' ? groupIndex : otherIndex;
      const ty = axis === 'x' ? otherIndex : groupIndex;
      const key = `${tx}:${ty}`;
      if (!tiles.has(key)) {
        missing = true;
        break;
      }
      const value = tiles.get(key);
      let bounds = tileBounds.get(key);
      if (bounds === undefined) {
        bounds = sparseSelectionTileBounds(value, maskTileDimensions(mask, tx, ty));
        tileBounds.set(key, bounds);
      }
      if (bounds === undefined) return undefined;
      if (!bounds) continue;
      const coordinate = axis === 'x'
        ? (fromStart ? bounds.minX : bounds.maxX)
        : (fromStart ? bounds.minY : bounds.maxY);
      edge = fromStart ? Math.min(edge, coordinate) : Math.max(edge, coordinate);
    }
    if (missing) return fromStart ? groupIndex * tileSize : Math.min(dimension, (groupIndex + 1) * tileSize) - 1;
    if (Number.isFinite(edge)) return groupIndex * tileSize + edge;
  }
  return null;
}

function getSparseFullMaskBounds(s) {
  if (s.sparse !== true || s.full !== true || !(s.tiles instanceof Map) ||
      !Number.isSafeInteger(s.w) || !Number.isSafeInteger(s.h) || s.w <= 0 || s.h <= 0) return undefined;
  const columns = Math.ceil(s.w / MASK_STORAGE_TILE_SIZE);
  const rows = Math.ceil(s.h / MASK_STORAGE_TILE_SIZE);
  const tileBounds = new Map();
  const minY = sparseFullMaskEdgeCoordinate(s, rows, columns, 'y', true, tileBounds);
  if (minY === undefined) return undefined;
  if (minY === null) return null;
  const maxY = sparseFullMaskEdgeCoordinate(s, rows, columns, 'y', false, tileBounds);
  if (maxY === undefined) return undefined;
  if (maxY === null) return null;
  const minX = sparseFullMaskEdgeCoordinate(s, columns, rows, 'x', true, tileBounds);
  if (minX === undefined) return undefined;
  if (minX === null) return null;
  const maxX = sparseFullMaskEdgeCoordinate(s, columns, rows, 'x', false, tileBounds);
  if (maxX === undefined) return undefined;
  if (maxX === null) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

function getSparseMaskBounds(s) {
  if (s.sparse !== true || !(s.tiles instanceof Map)) return undefined;
  if (s.full === true) return getSparseFullMaskBounds(s);
  let minX = s.w;
  let minY = s.h;
  let maxX = -1;
  let maxY = -1;
  for (const [key, value] of s.tiles) {
    const separator = key.indexOf(':');
    if (separator < 1) continue;
    const tx = Number(key.slice(0, separator));
    const ty = Number(key.slice(separator + 1));
    if (!Number.isSafeInteger(tx) || !Number.isSafeInteger(ty) || tx < 0 || ty < 0) continue;
    const dimensions = maskTileDimensions(s, tx, ty);
    if (dimensions.width <= 0 || dimensions.height <= 0) continue;
    const bounds = sparseSelectionTileBounds(value, dimensions);
    if (bounds === undefined) return undefined;
    if (!bounds) continue;
    minX = Math.min(minX, dimensions.x + bounds.minX);
    minY = Math.min(minY, dimensions.y + bounds.minY);
    maxX = Math.max(maxX, dimensions.x + bounds.maxX);
    maxY = Math.max(maxY, dimensions.y + bounds.maxY);
  }
  return maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

function getMaskBounds(s) {
  if (!s) return null;
  if (s.bounds) return s.bounds;
  if (s.sparse === true) {
    const sparseBounds = getSparseMaskBounds(s);
    if (sparseBounds !== undefined) {
      s.bounds = sparseBounds;
      return sparseBounds;
    }
  }
  let minX = s.w;
  let minY = s.h;
  let maxX = -1;
  let maxY = -1;
  const scanMask = s.bounds === null ? s : { ...s, bounds: null };
  forEachMaskRowSpan(scanMask, 0, 0, s.w, s.h, true, (row, start, end) => {
    if (start < minX) minX = start;
    if (end - 1 > maxX) maxX = end - 1;
    if (row < minY) minY = row;
    if (row > maxY) maxY = row;
  });
  const bounds = maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  s.bounds = bounds;
  return bounds;
}

const selHandleRect = () => {
  if (state.floating) return { x: state.floating.x, y: state.floating.y, w: state.floating.w, h: state.floating.h };
  const s = state.selection;
  if (!s) return null;
  if (s.type === 'rect') return { x: s.x, y: s.y, w: s.w, h: s.h };
  return getMaskBounds(s);
};

const canvasHandleRect = () => ({ x: 0, y: 0, w: canvasResizePreview?.w ?? state.canvasW, h: canvasResizePreview?.h ?? state.canvasH });

const handlePoints = r => [
  ['nw', r.x, r.y], ['n', r.x + r.w / 2, r.y], ['ne', r.x + r.w, r.y], ['e', r.x + r.w, r.y + r.h / 2],
  ['se', r.x + r.w, r.y + r.h], ['s', r.x + r.w / 2, r.y + r.h], ['sw', r.x, r.y + r.h], ['w', r.x, r.y + r.h / 2],
];

const rotatedBounds = f => {
  const cx = f.x + f.w / 2, cy = f.y + f.h / 2;
  const cos = Math.cos(f.angle || 0), sin = Math.sin(f.angle || 0);
  const hw = f.w / 2, hh = f.h / 2;
  const corners = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([x, y]) => [cx + x * cos - y * sin, cy + x * sin + y * cos]);
  const xs = corners.map(c => c[0]), ys = corners.map(c => c[1]);
  const minX = Math.min(...xs), minY = Math.min(...ys), maxX = Math.max(...xs), maxY = Math.max(...ys);
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
};

function floatingHandlePoints(f) {
  const cx = f.x + f.w / 2, cy = f.y + f.h / 2;
  const cos = Math.cos(f.angle || 0), sin = Math.sin(f.angle || 0);
  const hw = f.w / 2, hh = f.h / 2;
  return [
    ['nw', -hw, -hh], ['n', 0, -hh], ['ne', hw, -hh],
    ['e', hw, 0], ['se', hw, hh], ['s', 0, hh], ['sw', -hw, hh], ['w', -hw, 0]
  ].map(([name, lx, ly]) => [name, cx + lx * cos - ly * sin, cy + lx * sin + ly * cos]);
}

function drawHandles(ctx, r) {
  if (!r) return;
  const sx = state.view.x, sy = state.view.y, sc = state.view.scale, rad = dvh(0.5);
  ctx.save(); ctx.lineWidth = 1; ctx.setLineDash([2, 2]);
  for (const [, px, py] of handlePoints(r)) {
    const x = sx + px * sc, y = sy + py * sc;
    for (const [off, color] of [[-antsOffset, '#000'], [-antsOffset + 2, '#fff']]) {
      ctx.lineDashOffset = off; ctx.strokeStyle = color;
      ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.stroke();
    }
  }
  ctx.restore();
}

function canvasHandleRadius() {
  return Math.max(3, dvh(0.5) + 2);
}

function drawCanvasHandles(ctx, r) {
  // Keep canvas resize controls visually identical to selection resize controls.
  drawHandles(ctx, r);
}

function drawRotatedHandles(ctx, f) {
  const sx = state.view.x, sy = state.view.y, sc = state.view.scale, rad = dvh(0.5);
  ctx.save(); ctx.lineWidth = 1; ctx.setLineDash([2, 2]);
  for (const [, wx, wy] of floatingHandlePoints(f)) {
    const x = sx + wx * sc, y = sy + wy * sc;
    for (const [off, color] of [[-antsOffset, '#000'], [-antsOffset + 2, '#fff']]) {
      ctx.lineDashOffset = off; ctx.strokeStyle = color;
      ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.stroke();
    }
  }
  ctx.restore();
}

function dashedRect(ctx, x, y, w, h, fill) {
  if (fill) { ctx.setLineDash([]); ctx.fillStyle = fill; ctx.fillRect(x, y, w, h); }
  ctx.setLineDash([2, 2]);
  for (const [off, color] of [[-antsOffset, '#000'], [-antsOffset + 2, '#fff']]) {
    ctx.lineDashOffset = off; ctx.strokeStyle = color;
    ctx.strokeRect(x + 0.5, y + 0.5, w, h);
  }
}

function drawSelectionPreview(ctx, p) {
  if (!p || p.w < 1 || p.h < 1) return;
  const sc = state.view.scale;
  ctx.save(); ctx.lineWidth = 1;
  dashedRect(ctx, state.view.x + p.x * sc, state.view.y + p.y * sc, p.w * sc, p.h * sc, 'rgba(127,127,127,0.5)');
  ctx.restore();
}

let floatingMaskOutlineCache = null;
let maskMarchingAntsCache = null;

function readMaskOutlineRowSpans(mask, bounds, y, wanted = mask.full !== true, entries = null) {
  const spans = [];
  const x0 = bounds.x;
  const x1 = bounds.x + bounds.w;
  if (mask.sparse !== true) {
    forEachMaskRowSpan(mask, x0, y, bounds.w, 1, true, (_, start, end) => {
      const left = x0 + start;
      const right = x0 + end;
      const previous = spans[spans.length - 1];
      if (previous && previous[1] >= left) previous[1] = Math.max(previous[1], right);
      else spans.push([left, right]);
    });
    return spans;
  }

  const tileY = Math.floor(y / MASK_STORAGE_TILE_SIZE);
  const localY = y - tileY * MASK_STORAGE_TILE_SIZE;
  const rowEntries = entries || [];
  const defaultMatches = mask.full === wanted;
  const intervals = [];
  for (const entry of rowEntries) {
    const { value, dimensions } = entry;
    const left = Math.max(x0, dimensions.x);
    const right = Math.min(x1, dimensions.x + dimensions.width);
    if (right <= left) continue;
    if (typeof value === 'boolean') {
      const include = defaultMatches ? value !== wanted : value === wanted;
      if (include) intervals.push([left, right]);
      continue;
    }
    let runStart = -1;
    for (let x = left; x < right; x++) {
      const localIndex = localY * dimensions.width + x - dimensions.x;
      const selected = !!(value[localIndex >>> 3] & (1 << (localIndex & 7)));
      const matches = selected === wanted;
      const include = defaultMatches ? !matches : matches;
      if (include && runStart < 0) runStart = x;
      else if (!include && runStart >= 0) {
        intervals.push([runStart, x]);
        runStart = -1;
      }
    }
    if (runStart >= 0) intervals.push([runStart, right]);
  }

  if (!defaultMatches) {
    for (const [left, right] of intervals) {
      const previous = spans[spans.length - 1];
      if (previous && previous[1] >= left) previous[1] = Math.max(previous[1], right);
      else spans.push([left, right]);
    }
    return spans;
  }

  let cursor = x0;
  for (const [left, right] of intervals) {
    if (left > cursor) spans.push([cursor, left]);
    cursor = Math.max(cursor, right);
  }
  if (cursor < x1) spans.push([cursor, x1]);
  return spans;
}

function createMaskOutlineRowSequence(mask, bounds) {
  if (mask.sparse !== true) {
    let y = bounds.y;
    const end = bounds.y + bounds.h;
    return {
      rowIndices: null,
      byTileY: null,
      next() {
        if (y >= end) return null;
        const row = y++;
        return { y: row, spans: readMaskOutlineRowSpans(mask, bounds, row) };
      },
    };
  }

  const byTileY = new Map();
  for (const [key, value] of mask.tiles) {
    const separator = key.indexOf(':');
    const tx = Number(key.slice(0, separator));
    const ty = Number(key.slice(separator + 1));
    const dimensions = maskTileDimensions(mask, tx, ty);
    if (dimensions.y + dimensions.height <= bounds.y || dimensions.y >= bounds.y + bounds.h ||
        dimensions.x + dimensions.width <= bounds.x || dimensions.x >= bounds.x + bounds.w) continue;
    let entries = byTileY.get(ty);
    if (!entries) byTileY.set(ty, entries = []);
    entries.push({ tx, value, dimensions });
  }
  for (const entries of byTileY.values()) entries.sort((a, b) => a.tx - b.tx);
  const rowIndices = [];
  for (const tileY of [...byTileY.keys()].sort((a, b) => a - b)) {
    const top = Math.max(bounds.y, tileY * MASK_STORAGE_TILE_SIZE);
    const bottom = Math.min(bounds.y + bounds.h, (tileY + 1) * MASK_STORAGE_TILE_SIZE);
    for (let y = top; y < bottom; y++) rowIndices.push(y);
  }
  let index = 0;
  return {
    rowIndices,
    byTileY,
    next() {
      if (index >= rowIndices.length) return null;
      const y = rowIndices[index++];
      const entries = byTileY.get(Math.floor(y / MASK_STORAGE_TILE_SIZE)) || [];
      return { y, spans: readMaskOutlineRowSpans(mask, bounds, y, mask.full !== true, entries) };
    },
  };
}

function createMaskOutlineEdgeStore(width, height) {
  const stride = width + 1;
  const packedKeys = Number.isSafeInteger((width + 1) * (height + 1));
  let capacity = 1024;
  let count = 0;
  let startKeys = packedKeys ? new Float64Array(capacity) : null;
  let endKeys = packedKeys ? new Float64Array(capacity) : null;
  let x1 = packedKeys ? null : new Float64Array(capacity);
  let y1 = packedKeys ? null : new Float64Array(capacity);
  let x2 = packedKeys ? null : new Float64Array(capacity);
  let y2 = packedKeys ? null : new Float64Array(capacity);
  let direction = new Uint8Array(capacity);
  let visited = new Uint8Array(capacity);
  let next = new Float64Array(capacity);
  const outgoing = new Map();
  const vertexKey = (x, y) => packedKeys ? y * stride + x : `${x}:${y}`;
  const keyX = key => packedKeys ? key % stride : NaN;
  const keyY = key => packedKeys ? Math.floor(key / stride) : NaN;

  const ensureCapacity = required => {
    if (required <= capacity) return;
    if (!Number.isSafeInteger(required)) throw new RangeError('Число рёбер контура выделения превышает безопасную точность JavaScript.');
    let nextCapacity = capacity;
    while (nextCapacity < required) {
      const doubled = nextCapacity * 2;
      nextCapacity = Number.isSafeInteger(doubled) ? doubled : Number.MAX_SAFE_INTEGER;
    }
    if (nextCapacity < required) throw new RangeError('Число рёбер контура выделения превышает безопасную точность JavaScript.');
    const grow = (source, Type) => {
      const target = new Type(nextCapacity);
      target.set(source);
      return target;
    };
    if (packedKeys) {
      startKeys = grow(startKeys, Float64Array);
      endKeys = grow(endKeys, Float64Array);
    } else {
      x1 = grow(x1, Float64Array);
      y1 = grow(y1, Float64Array);
      x2 = grow(x2, Float64Array);
      y2 = grow(y2, Float64Array);
    }
    direction = grow(direction, Uint8Array);
    visited = grow(visited, Uint8Array);
    next = grow(next, Float64Array);
    capacity = nextCapacity;
  };

  const readX = (index, start) => packedKeys
    ? keyX(start ? startKeys[index] : endKeys[index])
    : start ? x1[index] : x2[index];
  const readY = (index, start) => packedKeys
    ? keyY(start ? startKeys[index] : endKeys[index])
    : start ? y1[index] : y2[index];

  return {
    get count() { return count; },
    get storageBytes() {
      return (packedKeys ? startKeys.byteLength + endKeys.byteLength : x1.byteLength + y1.byteLength + x2.byteLength + y2.byteLength) +
        direction.byteLength + visited.byteLength + next.byteLength;
    },
    x1(index) { return readX(index, true); },
    y1(index) { return readY(index, true); },
    x2(index) { return readX(index, false); },
    y2(index) { return readY(index, false); },
    direction(index) { return direction[index]; },
    isVisited(index) { return visited[index] !== 0; },
    markVisited(index) { visited[index] = 1; },
    add(ax, ay, bx, by) {
      ensureCapacity(count + 1);
      const index = count++;
      if (packedKeys) {
        startKeys[index] = vertexKey(ax, ay);
        endKeys[index] = vertexKey(bx, by);
      } else {
        x1[index] = ax;
        y1[index] = ay;
        x2[index] = bx;
        y2[index] = by;
      }
      direction[index] = bx > ax ? 0 : by > ay ? 1 : bx < ax ? 2 : 3;
      const key = vertexKey(ax, ay);
      next[index] = outgoing.get(key) || 0;
      outgoing.set(key, index + 1);
    },
    firstOutgoing(ax, ay) {
      return outgoing.get(vertexKey(ax, ay)) || 0;
    },
    nextOutgoing(index) {
      return next[index];
    },
  };
}

function addOutlineEdge(edges, x1, y1, x2, y2) {
  edges.add(x1, y1, x2, y2);
}

function addSparseFullOuterEdges(addEdge, mask, bounds, rowSequence) {
  const topEntries = rowSequence.byTileY.get(Math.floor(bounds.y / MASK_STORAGE_TILE_SIZE)) || [];
  const bottomY = bounds.y + bounds.h - 1;
  const bottomEntries = rowSequence.byTileY.get(Math.floor(bottomY / MASK_STORAGE_TILE_SIZE)) || [];
  const topSpans = readMaskOutlineRowSpans(mask, bounds, bounds.y, true, topEntries);
  const bottomSpans = readMaskOutlineRowSpans(mask, bounds, bottomY, true, bottomEntries);
  for (const [left, right] of topSpans) addEdge(left, bounds.y, right, bounds.y);
  const bottom = bounds.y + bounds.h;
  for (const [left, right] of bottomSpans) addEdge(right, bottom, left, bottom);

  for (const [pixelX, edgeX, side] of [[bounds.x, bounds.x, 'left'], [bounds.x + bounds.w - 1, bounds.x + bounds.w, 'right']]) {
    let runStart = bounds.y;
    for (const y of rowSequence.rowIndices) {
      if (maskHasAt(mask, pixelX, y)) continue;
      if (y > runStart) {
        if (side === 'left') addEdge(edgeX, y, edgeX, runStart);
        else addEdge(edgeX, runStart, edgeX, y);
      }
      runStart = y + 1;
    }
    if (runStart < bottom) {
      if (side === 'left') addEdge(edgeX, bottom, edgeX, runStart);
      else addEdge(edgeX, runStart, edgeX, bottom);
    }
  }
}

function appendOutlineIntervalDifference(addEdge, source, subtract, y, reverse = false) {
  let added = 0;
  let subtractIndex = 0;
  for (const [left, right] of source) {
    let cursor = left;
    while (subtractIndex < subtract.length && subtract[subtractIndex][1] <= cursor) subtractIndex++;
    let index = subtractIndex;
    while (index < subtract.length && subtract[index][0] < right) {
      const [cutLeft, cutRight] = subtract[index];
      if (cutLeft > cursor) {
        const end = Math.min(cutLeft, right);
        if (reverse) addEdge(end, y, cursor, y);
        else addEdge(cursor, y, end, y);
        added++;
      }
      cursor = Math.max(cursor, cutRight);
      if (cursor >= right) break;
      index++;
    }
    if (cursor < right) {
      if (reverse) addEdge(right, y, cursor, y);
      else addEdge(cursor, y, right, y);
      added++;
    }
  }
  return added;
}

function traceMaskOutlineEdges(path, edges, scaleX, scaleY) {
  let edgeIndex = 0;
  let current = -1;
  let startX = 0;
  let startY = 0;
  let contours = 0;
  let closedContours = 0;
  let openContours = 0;
  let traced = 0;
  const turnRank = delta => delta === 1 ? 0 : delta === 0 ? 1 : delta === 3 ? 2 : 3;
  return {
    get done() { return edgeIndex >= edges.count && current < 0; },
    get contours() { return contours; },
    get closedContours() { return closedContours; },
    get openContours() { return openContours; },
    get traced() { return traced; },
    step() {
      if (current < 0) {
        while (edgeIndex < edges.count && edges.isVisited(edgeIndex)) edgeIndex++;
        if (edgeIndex >= edges.count) return true;
        current = edgeIndex++;
        edges.markVisited(current);
        startX = edges.x1(current);
        startY = edges.y1(current);
        path.moveTo(startX * scaleX, startY * scaleY);
        contours++;
      }

      const endX = edges.x2(current);
      const endY = edges.y2(current);
      path.lineTo(endX * scaleX, endY * scaleY);
      traced++;
      if (endX === startX && endY === startY) {
        path.closePath();
        closedContours++;
        current = -1;
        return false;
      }

      let candidate = edges.firstOutgoing(endX, endY);
      let nextEdge = -1;
      let bestRank = Infinity;
      const currentDirection = edges.direction(current);
      while (candidate) {
        const candidateIndex = candidate - 1;
        if (!edges.isVisited(candidateIndex)) {
          const rank = turnRank((edges.direction(candidateIndex) - currentDirection + 4) % 4);
          if (rank < bestRank) {
            nextEdge = candidateIndex;
            bestRank = rank;
          }
        }
        candidate = edges.nextOutgoing(candidateIndex);
      }
      if (nextEdge >= 0) {
        edges.markVisited(nextEdge);
        current = nextEdge;
      } else {
        openContours++;
        current = -1;
      }
      return false;
    },
  };
}

function createFloatingOuterMaskOutlineBuilder(mask, scaleX, scaleY, path, previewPath = null) {
  const bounds = getMaskBounds(mask);
  if (!bounds) return { done: true, step: () => true, rowsProcessed: 0, segments: 0, previewSegments: 0, contours: 0 };
  const width = bounds.w + 2;
  const height = bounds.h + 2;
  const area = width * height;
  if (!Number.isSafeInteger(area) || area > 4 * 1024 * 1024) return null;

  let states;
  let queue;
  try {
    states = new Uint8Array(area);
    queue = new Uint32Array(area);
  } catch {
    return null;
  }

  const originX = bounds.x - 1;
  const originY = bounds.y - 1;
  const edges = createMaskOutlineEdgeStore(mask.w, mask.h);
  let previewSegments = 0;
  let preview = previewPath;
  const addEdge = (x1, y1, x2, y2) => {
    edges.add(x1, y1, x2, y2);
    if (preview) {
      preview.moveTo(x1 * scaleX, y1 * scaleY);
      preview.lineTo(x2 * scaleX, y2 * scaleY);
      previewSegments++;
    }
  };
  let stage = 'mark';
  let cursor = 0;
  let head = 0;
  let tail = 0;
  let rowsProcessed = 0;
  let tracer = null;
  const batchSize = 8192;
  const addExterior = index => {
    if (states[index] !== 0) return;
    states[index] = 2;
    queue[tail++] = index;
  };
  const seedExterior = () => {
    for (let x = 0; x < width; x++) {
      addExterior(x);
      if (height > 1) addExterior((height - 1) * width + x);
    }
    for (let y = 1; y < height - 1; y++) {
      addExterior(y * width);
      if (width > 1) addExterior(y * width + width - 1);
    }
  };
  const addPixelBoundary = index => {
    if (states[index] !== 1) return;
    const x = index % width;
    const y = Math.floor(index / width);
    const px = originX + x;
    const py = originY + y;
    if (states[index - width] === 2) addEdge(px, py, px + 1, py);
    if (states[index + 1] === 2) addEdge(px + 1, py, px + 1, py + 1);
    if (states[index + width] === 2) addEdge(px + 1, py + 1, px, py + 1);
    if (states[index - 1] === 2) addEdge(px, py + 1, px, py);
  };

  return {
    get done() { return stage === 'done'; },
    get path() { return path; },
    get rowsProcessed() { return rowsProcessed; },
    get segments() { return edges.count; },
    get previewSegments() { return previewSegments; },
    get edgeStorageBytes() { return edges.storageBytes + states.byteLength + queue.byteLength; },
    get tracing() { return stage === 'trace'; },
    get traced() { return tracer?.traced || 0; },
    get contours() { return tracer?.contours || 0; },
    get closedContours() { return tracer?.closedContours || 0; },
    get openContours() { return tracer?.openContours || 0; },
    step() {
      if (stage === 'done') return true;
      if (stage === 'mark') {
        const end = Math.min(area, cursor + batchSize);
        for (; cursor < end; cursor++) {
          const x = cursor % width;
          const y = Math.floor(cursor / width);
          if (maskHasAt(mask, originX + x, originY + y)) states[cursor] = 1;
        }
        rowsProcessed = Math.min(height - 2, Math.floor(cursor / width));
        if (cursor >= area) {
          seedExterior();
          stage = 'flood';
        }
        return false;
      }
      if (stage === 'flood') {
        let processed = 0;
        while (head < tail && processed < batchSize) {
          const index = queue[head++];
          const x = index % width;
          if (x > 0) addExterior(index - 1);
          if (x + 1 < width) addExterior(index + 1);
          if (index >= width) addExterior(index - width);
          if (index + width < area) addExterior(index + width);
          processed++;
        }
        if (head >= tail) {
          stage = 'edges';
          cursor = 0;
        }
        return false;
      }
      if (stage === 'edges') {
        const end = Math.min(area, cursor + batchSize);
        for (; cursor < end; cursor++) addPixelBoundary(cursor);
        rowsProcessed = height - 2;
        if (cursor >= area) {
          tracer = traceMaskOutlineEdges(path, edges, scaleX, scaleY);
          preview = null;
          stage = 'trace';
        }
        return false;
      }
      let processed = 0;
      while (!tracer.done && processed < batchSize) {
        tracer.step();
        processed++;
      }
      if (tracer.done) stage = 'done';
      return stage === 'done';
    },
  };
}

function createGeneralMaskOutlineBuilder(mask, scaleX, scaleY, path, options = null) {
  const bounds = getMaskBounds(mask);
  if (!bounds || !Number.isFinite(scaleX) || !Number.isFinite(scaleY) || scaleX <= 0 || scaleY <= 0) {
    return { done: true, step: () => true, rowsProcessed: 0, segments: 0, previewSegments: 0, edgeStorageBytes: 0, contours: 0 };
  }
  const rows = createMaskOutlineRowSequence(mask, bounds);
  const edges = createMaskOutlineEdgeStore(mask.w, mask.h);
  let previewPath = options?.previewPath || null;
  let previewSegments = 0;
  const addEdge = (x1, y1, x2, y2) => {
    addOutlineEdge(edges, x1, y1, x2, y2);
    if (previewPath) {
      previewPath.moveTo(x1 * scaleX, y1 * scaleY);
      previewPath.lineTo(x2 * scaleX, y2 * scaleY);
      previewSegments++;
    }
  };
  if (mask.sparse === true && mask.full === true) addSparseFullOuterEdges(addEdge, mask, bounds, rows);
  const outlineHoles = mask.sparse === true && mask.full === true;
  const activeVertical = new Map();
  let previousSpans = [];
  let previousY = null;
  let stage = 'rows';
  let rowsProcessed = 0;
  let tracer = null;

  const emitVertical = (side, x, startY, endY) => {
    if (endY <= startY || (outlineHoles && (x === bounds.x || x === bounds.x + bounds.w))) return;
    if (side === 'left') addEdge(x, endY, x, startY);
    else addEdge(x, startY, x, endY);
  };
  const flushVertical = endY => {
    for (const [key, startY] of activeVertical) {
      if (key < 0) emitVertical('left', -key - 1, startY, endY);
      else emitVertical('right', key - 1, startY, endY);
    }
    activeVertical.clear();
  };
  const addHorizontalDifference = (source, subtract, y, reverse) => {
    if (outlineHoles && (y === bounds.y || y === bounds.y + bounds.h)) return;
    appendOutlineIntervalDifference(addEdge, source, subtract, y, reverse);
  };
  const processRow = ({ y, spans }) => {
    if (previousY !== null && y !== previousY + 1) {
      addHorizontalDifference(previousSpans, [], previousY + 1, true);
      flushVertical(previousY + 1);
      previousSpans = [];
    }
    addHorizontalDifference(spans, previousSpans, y, false);
    addHorizontalDifference(previousSpans, spans, y, true);

    const nextVertical = new Map();
    for (const [left, right] of spans) {
      const leftKey = -(left + 1);
      const rightKey = right + 1;
      nextVertical.set(leftKey, activeVertical.get(leftKey) ?? y);
      nextVertical.set(rightKey, activeVertical.get(rightKey) ?? y);
    }
    for (const [key, startY] of activeVertical) {
      if (!nextVertical.has(key)) {
        if (key < 0) emitVertical('left', -key - 1, startY, y);
        else emitVertical('right', key - 1, startY, y);
      }
    }
    activeVertical.clear();
    for (const entry of nextVertical) activeVertical.set(entry[0], entry[1]);
    previousSpans = spans;
    previousY = y;
    rowsProcessed++;
  };

  return {
    get done() { return stage === 'done'; },
    get path() { return path; },
    get rowsProcessed() { return rowsProcessed; },
    get previewPath() { return previewPath; },
    get segments() { return edges.count; },
    get previewSegments() { return previewSegments; },
    get edgeStorageBytes() { return edges.storageBytes; },
    get tracing() { return stage === 'trace'; },
    get traced() { return tracer?.traced || 0; },
    get contours() { return tracer?.contours || 0; },
    get closedContours() { return tracer?.closedContours || 0; },
    get openContours() { return tracer?.openContours || 0; },
    step() {
      if (stage === 'done') return true;
      if (stage === 'rows') {
        const row = rows.next();
        if (row) {
          processRow(row);
          return false;
        }
        if (previousY !== null) {
          addHorizontalDifference(previousSpans, [], previousY + 1, true);
          flushVertical(previousY + 1);
        }
        tracer = traceMaskOutlineEdges(path, edges, scaleX, scaleY);
        previewPath = null;
        stage = 'trace';
        return false;
      }
      if (tracer.step()) stage = 'done';
      return stage === 'done';
    },
  };
}

function createIsolatedPixelMaskOutlineBuilder(mask, scaleX, scaleY, path, previewPath = null) {
  const bounds = getMaskBounds(mask);
  if (!bounds || !Number.isFinite(scaleX) || !Number.isFinite(scaleY) || scaleX <= 0 || scaleY <= 0) {
    return { done: true, path, fallback: false, step: () => true, rowsProcessed: 0, segments: 0, contours: 0, closedContours: 0, openContours: 0, edgeStorageBytes: 0 };
  }
  const rows = createMaskOutlineRowSequence(mask, bounds);
  let isolatedPath = path;
  let pathData = '';
  let previousSpans = [];
  let previousY = null;
  let rowsProcessed = 0;
  let pixels = 0;
  let previewSegments = 0;
  let pendingPreviewSegments = 0;
  let previewBatchData = '';
  let previewBatchRows = 0;
  let done = false;
  let fallback = false;
  const flushPreview = () => {
    if (!previewPath || !previewBatchData) return true;
    try {
      previewPath.addPath(new Path2D(previewBatchData));
      previewSegments += pendingPreviewSegments;
      pendingPreviewSegments = 0;
      previewBatchData = '';
      previewBatchRows = 0;
      return true;
    } catch {
      fallback = true;
      done = true;
      pathData = '';
      previewBatchData = '';
      return false;
    }
  };

  const hasVerticalAdjacency = spans => {
    if (previousY === null || previousY + 1 !== currentY) return false;
    let previousIndex = 0;
    for (const [left, right] of spans) {
      if (right - left !== 1) return true;
      while (previousIndex < previousSpans.length && previousSpans[previousIndex][1] <= left) previousIndex++;
      const previous = previousSpans[previousIndex];
      if (previous && previous[0] < right && previous[1] > left) return true;
    }
    return false;
  };

  let currentY = null;
  return {
    get done() { return done; },
    get fallback() { return fallback; },
    get path() { return done && !fallback ? isolatedPath : path; },
    get previewPath() { return previewPath; },
    get rowsProcessed() { return rowsProcessed; },
    get segments() { return done && !fallback ? pixels * 4 : 0; },
    get previewSegments() { return fallback ? 0 : previewSegments; },
    get edgeStorageBytes() { return 0; },
    get contours() { return done && !fallback ? pixels : 0; },
    get closedContours() { return done && !fallback ? pixels : 0; },
    get openContours() { return 0; },
    step() {
      if (done) return true;
      const row = rows.next();
      if (!row) {
        if (!flushPreview()) return true;
        try {
          isolatedPath = new Path2D(pathData);
        } catch {
          fallback = true;
        }
        pathData = '';
        done = true;
        return true;
      }
      currentY = row.y;
      if (row.spans.some(([left, right]) => right - left !== 1) || hasVerticalAdjacency(row.spans)) {
        fallback = true;
        pathData = '';
        done = true;
        return true;
      }
      let rowPath = '';
      for (const [left] of row.spans) {
        const x = left * scaleX;
        const y = row.y * scaleY;
        rowPath += `M${x} ${y}h${scaleX}v${scaleY}h-${scaleX}z`;
        pixels++;
        pendingPreviewSegments += 4;
      }
      pathData += rowPath;
      if (previewPath && rowPath) {
        previewBatchData += rowPath;
        previewBatchRows++;
        if (previewBatchRows === 1 || previewBatchRows >= 16) {
          if (!flushPreview()) return true;
        }
      }
      previousSpans = row.spans;
      previousY = row.y;
      rowsProcessed++;
      return false;
    },
  };
}

function createMaskOutlineBuilder(mask, scaleX, scaleY, path, options = null) {
  if (!(typeof Path2D !== 'undefined' && path instanceof Path2D)) {
    return createGeneralMaskOutlineBuilder(mask, scaleX, scaleY, path, options);
  }
  const isolated = createIsolatedPixelMaskOutlineBuilder(mask, scaleX, scaleY, path, options?.previewPath || null);
  if (isolated.done) return isolated;
  let active = isolated;
  const createFallback = () => createGeneralMaskOutlineBuilder(mask, scaleX, scaleY, path,
    options ? { ...options, previewPath: new Path2D() } : null);
  return {
    get done() { return active.done; },
    get path() { return active.path; },
    get previewPath() { return active.previewPath || null; },
    get rowsProcessed() { return active.rowsProcessed; },
    get segments() { return active.segments; },
    get previewSegments() { return active.previewSegments || 0; },
    get edgeStorageBytes() { return active.edgeStorageBytes || 0; },
    get tracing() { return !!active.tracing; },
    get traced() { return active.traced || 0; },
    get contours() { return active.contours || 0; },
    get closedContours() { return active.closedContours || 0; },
    get openContours() { return active.openContours || 0; },
    step() {
      if (active.done) return true;
      active.step();
      if (active === isolated && isolated.fallback) active = createFallback();
      return active.done;
    },
  };
}

function scheduleMaskOutlineBuild(cache, builder, isCurrent) {
  const run = () => {
    if (!isCurrent()) return;
    const started = performance.now();
    let steps = 0;
    while (!builder.done && (steps === 0 || performance.now() - started < 5)) {
      builder.step();
      if (builder.path && cache.path !== builder.path) cache.path = builder.path;
      if (builder.previewPath && cache.previewPath !== builder.previewPath) cache.previewPath = builder.previewPath;
      steps++;
    }
    const previousPreviewSegments = cache.previewSegments;
    cache.rowsProcessed = builder.rowsProcessed;
    cache.segments = builder.segments;
    cache.previewSegments = builder.previewSegments || 0;
    cache.edgeStorageBytes = builder.edgeStorageBytes || 0;
    cache.contours = builder.contours;
    cache.closedContours = builder.closedContours;
    cache.openContours = builder.openContours;
    if (builder.tracing && builder.traced > 0) {
      cache.partialPathReady = true;
      cache.previewPath = null;
      cache.previewSegments = 0;
      cache.fallbackPath = null;
      cache.fallbackKey = null;
    }
    if (cache.previewSegments !== previousPreviewSegments && typeof renderOverlay === 'function') renderOverlay();
    if (builder.done) {
      cache.ready = true;
      cache.partialPathReady = false;
      cache.previewPath = null;
      cache.fallbackPath = null;
      cache.fallbackKey = null;
      cache.builder = null;
      if (typeof renderOverlay === 'function') renderOverlay();
      return;
    }
    requestAnimationFrame(run);
  };
  requestAnimationFrame(run);
}

function getMaskOutlineCache(mask, scaleX, scaleY, floating = false) {
  if (!mask) return null;
  const current = floating ? floatingMaskOutlineCache : maskMarchingAntsCache;
  const identity = maskStorageIdentity(mask);
  if (current && current.identity === identity && current.w === mask.w && current.h === mask.h &&
      current.scaleX === scaleX && current.scaleY === scaleY) return current;

  const cache = {
    identity,
    w: mask.w,
    h: mask.h,
    scaleX,
    scaleY,
    path: new Path2D(),
    previewPath: new Path2D(),
    previewSegments: 0,
    partialPathReady: false,
    fallbackPath: null,
    fallbackKey: null,
    ready: false,
    rowsProcessed: 0,
    segments: 0,
    viewportOnly: false,
  };
  if (floating) floatingMaskOutlineCache = cache;
  else maskMarchingAntsCache = cache;
  const builder = floating
    ? createFloatingOuterMaskOutlineBuilder(mask, scaleX, scaleY, cache.path, cache.previewPath)
    : createMaskOutlineBuilder(mask, scaleX, scaleY, cache.path, { previewPath: cache.previewPath });
  if (!builder) {
    cache.viewportOnly = true;
    return cache;
  }
  const isCurrent = () => (floating ? floatingMaskOutlineCache : maskMarchingAntsCache) === cache;
  if (!builder.done) builder.step();
  if (builder.path && cache.path !== builder.path) cache.path = builder.path;
  if (builder.previewPath && cache.previewPath !== builder.previewPath) cache.previewPath = builder.previewPath;
  cache.rowsProcessed = builder.rowsProcessed;
  cache.segments = builder.segments;
  cache.previewSegments = builder.previewSegments || 0;
  cache.edgeStorageBytes = builder.edgeStorageBytes || 0;
  cache.builder = builder;
  scheduleMaskOutlineBuild(cache, builder, isCurrent);
  return cache;
}

function strokeMaskOutlinePath(ctx, cache, sx, sy, sc, floating = null) {
  if (!cache?.path || !cache.ready || !(sc > 0)) return false;
  ctx.save();
  if (floating) {
    const cx = floating.x + floating.w / 2;
    const cy = floating.y + floating.h / 2;
    ctx.translate(sx + cx * sc, sy + cy * sc);
    ctx.rotate(floating.angle || 0);
    ctx.scale(sc, sc);
    ctx.translate(-floating.w / 2, -floating.h / 2);
  } else {
    ctx.translate(sx, sy);
    ctx.scale(sc, sc);
  }
  ctx.lineWidth = 1 / sc;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  ctx.setLineDash([ANTS_DASH_SIZE / sc, ANTS_DASH_SIZE / sc]);
  for (const [offset, color] of [[-antsOffset, '#000'], [-antsOffset + ANTS_DASH_SIZE, '#fff']]) {
    ctx.lineDashOffset = offset / sc;
    ctx.strokeStyle = color;
    ctx.stroke(cache.path);
  }
  ctx.restore();
  return true;
}

let floatingMaskEdgeScratch = { states: new Uint8Array(0), queue: new Float64Array(0) };

function releaseFloatingMaskEdgeScratch() {
  floatingMaskEdgeScratch.states = new Uint8Array(0);
  floatingMaskEdgeScratch.queue = new Float64Array(0);
}

function ensureFloatingMaskEdgeScratch(size) {
  if (floatingMaskEdgeScratch.states.length < size) floatingMaskEdgeScratch.states = new Uint8Array(size);
  floatingMaskEdgeScratch.states.fill(0, 0, size);
  return floatingMaskEdgeScratch;
}

function visitExteriorMaskEdges(width, height, originX, originY, isSelected, toScreen, emit) {
  if (width <= 0 || height <= 0) return;
  const size = width * height;
  if (!Number.isSafeInteger(size)) return;
  let scratch;
  try { scratch = ensureFloatingMaskEdgeScratch(size); }
  catch (_) { releaseFloatingMaskEdgeScratch(); return; }
  const states = scratch.states;
  let queue = scratch.queue;
  let scratchFailed = false;
  let selectedCount = 0;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (isSelected(originX + x, originY + y)) {
        states[row + x] = 1;
        selectedCount++;
      }
    }
  }
  if (!selectedCount) return;

  let head = 0;
  let tail = 0;
  const addExterior = index => {
    if (scratchFailed || states[index] !== 0) return;
    states[index] = 2;
    if (tail === queue.length) {
      const capacity = Math.min(size, Math.max(256, queue.length * 2));
      try {
        const expanded = new Float64Array(capacity);
        expanded.set(queue.subarray(0, tail));
        floatingMaskEdgeScratch.queue = expanded;
      } catch (_) {
        scratchFailed = true;
        return;
      }
    }
    queue = floatingMaskEdgeScratch.queue;
    queue[tail++] = index;
  };
  for (let x = 0; x < width; x++) {
    addExterior(x);
    if (height > 1) addExterior((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    addExterior(y * width);
    if (width > 1) addExterior(y * width + width - 1);
  }
  if (scratchFailed) { releaseFloatingMaskEdgeScratch(); return; }
  while (head < tail) {
    const index = queue[head++];
    const x = index % width;
    if (x > 0) addExterior(index - 1);
    if (x + 1 < width) addExterior(index + 1);
    if (index >= width) addExterior(index - width);
    if (index + width < size) addExterior(index + width);
    if (scratchFailed) { releaseFloatingMaskEdgeScratch(); return; }
  }

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const index = row + x;
      if (states[index] !== 1) continue;
      const px = originX + x;
      const py = originY + y;
      let a, b;
      if (x > 0 && states[index - 1] === 2) {
        a = toScreen(px, py); b = toScreen(px, py + 1); emit(a.x, a.y, b.x, b.y);
      }
      if (x + 1 < width && states[index + 1] === 2) {
        a = toScreen(px + 1, py); b = toScreen(px + 1, py + 1); emit(a.x, a.y, b.x, b.y);
      }
      if (y > 0 && states[index - width] === 2) {
        a = toScreen(px, py); b = toScreen(px + 1, py); emit(a.x, a.y, b.x, b.y);
      }
      if (y + 1 < height && states[index + width] === 2) {
        a = toScreen(px, py + 1); b = toScreen(px + 1, py + 1); emit(a.x, a.y, b.x, b.y);
      }
    }
  }
}

function visitVisibleFloatingMaskEdges(f, sx, sy, sc, emit) {
  const mask = f.mask;
  if (!mask || !(mask.w > 0 && mask.h > 0 && f.w > 0 && f.h > 0)) return;
  const mw = mask.w, mh = mask.h;
  const bounds = getMaskBounds(mask);
  if (!bounds) return;
  const selected = (x, y) => x >= 0 && y >= 0 && x < mw && y < mh && maskHasAt(mask, x, y);
  const angle = f.angle || 0, cos = Math.cos(angle), sin = Math.sin(angle);
  const cx = f.x + f.w / 2, cy = f.y + f.h / 2;
  const toScreen = (mx, my) => {
    const lx = mx * f.w / mw - f.w / 2, ly = my * f.h / mh - f.h / 2;
    const wx = cx + lx * cos - ly * sin, wy = cy + lx * sin + ly * cos;
    return { x: sx + wx * sc, y: sy + wy * sc };
  };

  if (sc < 1) {
    const mx0 = bounds.x * f.w / mw - f.w / 2;
    const my0 = bounds.y * f.h / mh - f.h / 2;
    const mx1 = (bounds.x + bounds.w) * f.w / mw - f.w / 2;
    const my1 = (bounds.y + bounds.h) * f.h / mh - f.h / 2;
    const corners = [[mx0, my0], [mx1, my0], [mx1, my1], [mx0, my1]];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [lx, ly] of corners) {
      const px = sx + (cx + lx * cos - ly * sin) * sc;
      const py = sy + (cy + lx * sin + ly * cos) * sc;
      minX = Math.min(minX, px); minY = Math.min(minY, py);
      maxX = Math.max(maxX, px); maxY = Math.max(maxY, py);
    }
    const width = Math.max(1, Math.ceil(viewW)), height = Math.max(1, Math.ceil(viewH));
    const x0 = clamp(Math.floor(minX) - 1, 0, width), y0 = clamp(Math.floor(minY) - 1, 0, height);
    const x1 = clamp(Math.ceil(maxX) + 1, 0, width), y1 = clamp(Math.ceil(maxY) + 1, 0, height);
    const maskAtScreen = (px, py) => {
      const wx = (px + 0.5 - sx) / sc, wy = (py + 0.5 - sy) / sc;
      const dx = wx - cx, dy = wy - cy;
      const lx = dx * cos + dy * sin + f.w / 2;
      const ly = -dx * sin + dy * cos + f.h / 2;
      if (lx < 0 || ly < 0 || lx >= f.w || ly >= f.h) return false;
      return selected(Math.floor(lx * mw / f.w), Math.floor(ly * mh / f.h));
    };
    visitExteriorMaskEdges(x1 - x0, y1 - y0, x0, y0, maskAtScreen,
      (x, y) => ({ x, y }), emit);
    return;
  }

  const screenCorners = [[0, 0], [viewW, 0], [viewW, viewH], [0, viewH]];
  const mxCorners = [], myCorners = [];
  for (const [px, py] of screenCorners) {
    const wx = (px - sx) / sc, wy = (py - sy) / sc;
    const dx = wx - cx, dy = wy - cy;
    const lx = dx * cos + dy * sin + f.w / 2;
    const ly = -dx * sin + dy * cos + f.h / 2;
    mxCorners.push(lx * mw / f.w); myCorners.push(ly * mh / f.h);
  }
  const x0 = Math.max(-1, bounds.x - 1, Math.floor(Math.min(...mxCorners)) - 1);
  const y0 = Math.max(-1, bounds.y - 1, Math.floor(Math.min(...myCorners)) - 1);
  const x1 = Math.min(mw + 1, bounds.x + bounds.w + 1, Math.ceil(Math.max(...mxCorners)) + 1);
  const y1 = Math.min(mh + 1, bounds.y + bounds.h + 1, Math.ceil(Math.max(...myCorners)) + 1);
  visitExteriorMaskEdges(x1 - x0, y1 - y0, x0, y0, selected, toScreen, emit);
}


function strokeScreenMaskOutlinePath(ctx, path) {
  if (!path) return false;
  ctx.save();
  ctx.lineWidth = 1;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  ctx.setLineDash([ANTS_DASH_SIZE, ANTS_DASH_SIZE]);
  for (const [offset, color] of [[-antsOffset, '#000'], [-antsOffset + ANTS_DASH_SIZE, '#fff']]) {
    ctx.lineDashOffset = offset;
    ctx.strokeStyle = color;
    ctx.stroke(path);
  }
  ctx.restore();
  return true;
}

function getFloatingMaskFallbackPath(cache, f, sx, sy, sc) {
  const key = [f.x, f.y, f.w, f.h, f.angle || 0, sx, sy, sc, viewW, viewH];
  if (cache.fallbackPath && cache.fallbackKey?.every((value, index) => value === key[index])) return cache.fallbackPath;
  const path = new Path2D();
  visitVisibleFloatingMaskEdges(f, sx, sy, sc, (x1, y1, x2, y2) => {
    path.moveTo(x1, y1);
    path.lineTo(x2, y2);
  });
  cache.fallbackKey = key;
  cache.fallbackPath = path;
  return path;
}

function drawFloatingMaskEdges(ctx, f, sx, sy, sc, includeFill = true) {
  const mask = f.mask;
  if (!mask) return;
  if (includeFill && (state.tool === 'select' || state.tool === 'wand')) drawFloatingMaskFill(ctx, f, sx, sy, sc);
  const cache = getMaskOutlineCache(mask, f.w / mask.w, f.h / mask.h, true);
  if (cache?.ready) {
    strokeMaskOutlinePath(ctx, cache, sx, sy, sc, f);
    return;
  }
  if (cache?.previewSegments > 0 && cache.previewPath) {
    strokeMaskOutlinePath(ctx, { path: cache.previewPath, ready: true }, sx, sy, sc, f);
    return;
  }
  if (cache?.partialPathReady) {
    strokeMaskOutlinePath(ctx, { path: cache.path, ready: true }, sx, sy, sc, f);
    return;
  }
  if (cache) {
    strokeScreenMaskOutlinePath(ctx, getFloatingMaskFallbackPath(cache, f, sx, sy, sc));
    return;
  }
  strokeScreenMaskOutlinePath(ctx, getFloatingMaskFallbackPath({ fallbackPath: null, fallbackKey: null }, f, sx, sy, sc));
}


const MASK_FILL_TILE_CACHE_BYTES = 64 * 1024 * 1024;

function releaseMaskFillCompositeCache() {
  if (maskFillCompositeCache?.canvas) {
    maskFillCompositeCache.canvas.width = 1;
    maskFillCompositeCache.canvas.height = 1;
  }
  maskFillCompositeCache = null;
}

function getMaskFillTileCache(mask) {
  const identity = maskStorageIdentity(mask);
  if (!identity || (typeof identity !== 'object' && typeof identity !== 'function')) return null;
  let cache = maskFillCache.get(identity);
  if (!cache || cache.w !== mask.w || cache.h !== mask.h || cache.sparse !== (mask.sparse === true) ||
      cache.full !== (mask.full === true) || cache.packed !== (mask.packed === true)) {
    const sparseRows = mask.sparse === true ? new Map() : null;
    if (sparseRows) {
      for (const [key, value] of mask.tiles) {
        const separator = key.indexOf(':');
        const tx = Number(key.slice(0, separator));
        const ty = Number(key.slice(separator + 1));
        if (!Number.isSafeInteger(tx) || !Number.isSafeInteger(ty)) continue;
        let row = sparseRows.get(ty);
        if (!row) sparseRows.set(ty, row = []);
        row.push({ tx, ty, value });
      }
      for (const row of sparseRows.values()) row.sort((a, b) => a.tx - b.tx);
    }
    cache = { w: mask.w, h: mask.h, sparse: mask.sparse === true, full: mask.full === true, packed: mask.packed === true, tiles: new Map(), bytes: 0, sparseRows };
    maskFillCache.set(identity, cache);
  }
  return cache;
}

function getMaskFillTile(mask, tx, ty, selected = true) {
  const cache = getMaskFillTileCache(mask);
  if (!cache) return null;
  const key = `${selected ? 1 : 0}:${tx}:${ty}`;
  if (cache.tiles.has(key)) {
    const entry = cache.tiles.get(key);
    cache.tiles.delete(key);
    cache.tiles.set(key, entry);
    return entry?.canvas || null;
  }

  const dimensions = maskTileDimensions(mask, tx, ty);
  if (dimensions.width <= 0 || dimensions.height <= 0) {
    cache.tiles.set(key, null);
    return null;
  }

  let canvas = null;
  let hasPixels = false;
  try {
    canvas = newTransientCanvas(dimensions.width, dimensions.height);
    const context = canvas.getContext('2d', { alpha: true });
    if (!context) throw new Error('Не удалось создать тайл маски выделения.');
    const image = context.createImageData(dimensions.width, dimensions.height);
    const channelValue = selected ? 127 : 255;
    if (mask.sparse === true) {
      const value = mask.tiles.get(maskStorageKey(tx, ty));
      if (typeof value === 'boolean' || value === undefined) {
        const isSelected = value === undefined ? mask.full === true : value;
        if (isSelected === selected) {
          image.data.fill(channelValue);
          hasPixels = true;
        }
      } else {
        const pixelCount = dimensions.width * dimensions.height;
        for (let byteIndex = 0; byteIndex < value.length; byteIndex++) {
          const pixelStart = byteIndex * 8;
          const validBits = Math.min(8, pixelCount - pixelStart);
          const validMask = validBits >= 8 ? 255 : (1 << validBits) - 1;
          let bits = selected ? value[byteIndex] & validMask : (~value[byteIndex]) & validMask;
          while (bits) {
            const bit = 31 - Math.clz32(bits & -bits);
            const pixelIndex = pixelStart + bit;
            image.data.fill(channelValue, pixelIndex * 4, pixelIndex * 4 + 4);
            bits &= bits - 1;
            hasPixels = true;
          }
        }
      }
    } else {
      forEachMaskRowSpan(mask, dimensions.x, dimensions.y, dimensions.width, dimensions.height, selected, (row, left, right) => {
        if (right <= left) return;
        image.data.fill(channelValue, (row * dimensions.width + left) * 4, (row * dimensions.width + right) * 4);
        hasPixels = true;
      });
    }
    if (!hasPixels) {
      canvas.width = 1;
      canvas.height = 1;
      canvas = null;
      cache.tiles.set(key, null);
      return null;
    }
    context.putImageData(image, 0, 0);
  } catch (error) {
    if (canvas) {
      canvas.width = 1;
      canvas.height = 1;
    }
    cache.tiles.set(key, null);
    console.warn('Не удалось построить тайл маски выделения:', error);
    return null;
  }

  const bytes = dimensions.width * dimensions.height * 4;
  cache.tiles.set(key, { canvas, bytes });
  cache.bytes += bytes;
  while (cache.bytes > MASK_FILL_TILE_CACHE_BYTES && cache.tiles.size > 1) {
    const oldestKey = cache.tiles.keys().next().value;
    if (oldestKey === key) break;
    const oldest = cache.tiles.get(oldestKey);
    cache.tiles.delete(oldestKey);
    if (oldest?.bytes) {
      cache.bytes -= oldest.bytes;
      oldest.canvas.width = 1;
      oldest.canvas.height = 1;
    }
  }
  return canvas;
}

function maskFillVisibleTileRange(mask, sx, sy, sc, floating, region) {
  if (!(sc > 0) || (floating && (!(floating.w > 0) || !(floating.h > 0)))) return null;
  const corners = [[0, 0], [viewW, 0], [viewW, viewH], [0, viewH]];
  const angle = floating?.angle || 0;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const cx = floating ? floating.x + floating.w / 2 : 0;
  const cy = floating ? floating.y + floating.h / 2 : 0;
  for (const [screenX, screenY] of corners) {
    const worldX = (screenX - sx) / sc;
    const worldY = (screenY - sy) / sc;
    let maskX = worldX, maskY = worldY;
    if (floating) {
      const dx = worldX - cx, dy = worldY - cy;
      maskX = (dx * cos + dy * sin + floating.w / 2) * mask.w / floating.w;
      maskY = (-dx * sin + dy * cos + floating.h / 2) * mask.h / floating.h;
    }
    minX = Math.min(minX, maskX);
    minY = Math.min(minY, maskY);
    maxX = Math.max(maxX, maskX);
    maxY = Math.max(maxY, maskY);
  }
  const left = Math.max(region.x, 0, Math.floor(minX));
  const top = Math.max(region.y, 0, Math.floor(minY));
  const right = Math.min(region.x + region.w, mask.w, Math.ceil(maxX));
  const bottom = Math.min(region.y + region.h, mask.h, Math.ceil(maxY));
  if (right <= left || bottom <= top) return null;
  return {
    tx0: Math.floor(left / MASK_STORAGE_TILE_SIZE),
    ty0: Math.floor(top / MASK_STORAGE_TILE_SIZE),
    tx1: Math.floor((right - 1) / MASK_STORAGE_TILE_SIZE),
    ty1: Math.floor((bottom - 1) / MASK_STORAGE_TILE_SIZE),
  };
}

function applyMaskFillTransform(ctx, mask, sx, sy, sc, floating, offsetX = 0, offsetY = 0) {
  if (!floating) {
    ctx.translate(sx - offsetX, sy - offsetY);
    ctx.scale(sc, sc);
    return;
  }
  const cx = floating.x + floating.w / 2;
  const cy = floating.y + floating.h / 2;
  ctx.translate(sx + cx * sc - offsetX, sy + cy * sc - offsetY);
  ctx.rotate(floating.angle || 0);
  ctx.scale(sc * floating.w / mask.w, sc * floating.h / mask.h);
  ctx.translate(-mask.w / 2, -mask.h / 2);
}

function drawMaskFillTiles(ctx, mask, sx, sy, sc, floating, range) {
  if (!range) return;
  const cache = getMaskFillTileCache(mask);
  if (!cache) return;
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.imageSmoothingEnabled = false;
  applyMaskFillTransform(ctx, mask, sx, sy, sc, floating);
  if (mask.sparse === true) {
    for (let ty = range.ty0; ty <= range.ty1; ty++) {
      for (const entry of cache.sparseRows.get(ty) || []) {
        if (entry.tx < range.tx0 || entry.tx > range.tx1 || entry.value === false || entry.value === undefined) continue;
        const tile = getMaskFillTile(mask, entry.tx, entry.ty, true);
        if (tile) ctx.drawImage(tile, entry.tx * MASK_STORAGE_TILE_SIZE, entry.ty * MASK_STORAGE_TILE_SIZE);
      }
    }
  } else {
    for (let ty = range.ty0; ty <= range.ty1; ty++) {
      for (let tx = range.tx0; tx <= range.tx1; tx++) {
        const tile = getMaskFillTile(mask, tx, ty, true);
        if (tile) ctx.drawImage(tile, tx * MASK_STORAGE_TILE_SIZE, ty * MASK_STORAGE_TILE_SIZE);
      }
    }
  }
  ctx.restore();
}

function maskFillScreenBounds(mask, sx, sy, sc, floating) {
  const angle = floating?.angle || 0;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const cx = floating ? floating.x + floating.w / 2 : 0;
  const cy = floating ? floating.y + floating.h / 2 : 0;
  const points = [[0, 0], [mask.w, 0], [mask.w, mask.h], [0, mask.h]].map(([x, y]) => {
    let worldX = x, worldY = y;
    if (floating) {
      const localX = x * floating.w / mask.w - floating.w / 2;
      const localY = y * floating.h / mask.h - floating.h / 2;
      worldX = cx + localX * cos - localY * sin;
      worldY = cy + localX * sin + localY * cos;
    }
    return { x: sx + worldX * sc, y: sy + worldY * sc };
  });
  const x0 = clamp(Math.floor(Math.min(...points.map(point => point.x))) - 1, 0, Math.ceil(viewW));
  const y0 = clamp(Math.floor(Math.min(...points.map(point => point.y))) - 1, 0, Math.ceil(viewH));
  const x1 = clamp(Math.ceil(Math.max(...points.map(point => point.x))) + 1, 0, Math.ceil(viewW));
  const y1 = clamp(Math.ceil(Math.max(...points.map(point => point.y))) + 1, 0, Math.ceil(viewH));
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

function drawFullSparseMaskFill(ctx, mask, sx, sy, sc, floating) {
  const region = { x: 0, y: 0, w: mask.w, h: mask.h };
  const range = maskFillVisibleTileRange(mask, sx, sy, sc, floating, region);
  if (!range) {
    releaseMaskFillCompositeCache();
    return;
  }
  const cache = getMaskFillTileCache(mask);
  if (!cache) return;
  let hasPotentialHoles = false;
  for (let ty = range.ty0; ty <= range.ty1 && !hasPotentialHoles; ty++) {
    for (const entry of cache.sparseRows.get(ty) || []) {
      if (entry.tx < range.tx0 || entry.tx > range.tx1) continue;
      if (entry.value === false || entry.value instanceof Uint8Array) {
        hasPotentialHoles = true;
        break;
      }
    }
  }
  if (!hasPotentialHoles) {
    releaseMaskFillCompositeCache();
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = 'rgba(127,127,127,0.498)';
    applyMaskFillTransform(ctx, mask, sx, sy, sc, floating);
    ctx.fillRect(0, 0, mask.w, mask.h);
    ctx.restore();
    return;
  }

  const bounds = maskFillScreenBounds(mask, sx, sy, sc, floating);
  if (!bounds) return;
  const identity = maskStorageIdentity(mask);
  const angle = floating?.angle || 0;
  const current = maskFillCompositeCache;
  const matches = current && current.identity === identity && current.w === mask.w && current.h === mask.h &&
    current.sx === sx && current.sy === sy && current.sc === sc && current.viewW === viewW && current.viewH === viewH &&
    current.fx === (floating?.x ?? null) && current.fy === (floating?.y ?? null) &&
    current.fw === (floating?.w ?? null) && current.fh === (floating?.h ?? null) && current.angle === angle;
  if (matches) {
    ctx.drawImage(current.canvas, current.x, current.y);
    return;
  }

  if (current?.canvas) releaseMaskFillCompositeCache();
  let canvas = null;
  try {
    canvas = newTransientCanvas(bounds.w, bounds.h);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Не удалось создать объединённое изображение маски.');
    context.save();
    context.fillStyle = 'rgba(127,127,127,0.498)';
    applyMaskFillTransform(context, mask, sx, sy, sc, floating, bounds.x, bounds.y);
    context.fillRect(0, 0, mask.w, mask.h);
    context.restore();
    context.globalCompositeOperation = 'destination-out';
    context.imageSmoothingEnabled = false;
    for (let ty = range.ty0; ty <= range.ty1; ty++) {
      for (const entry of cache.sparseRows.get(ty) || []) {
        if (entry.tx < range.tx0 || entry.tx > range.tx1 || entry.value === true || entry.value === undefined) continue;
        const tile = getMaskFillTile(mask, entry.tx, entry.ty, false);
        if (!tile) continue;
        context.save();
        applyMaskFillTransform(context, mask, sx, sy, sc, floating, bounds.x, bounds.y);
        context.drawImage(tile, entry.tx * MASK_STORAGE_TILE_SIZE, entry.ty * MASK_STORAGE_TILE_SIZE);
        context.restore();
      }
    }
    maskFillCompositeCache = {
      identity, w: mask.w, h: mask.h, sx, sy, sc, viewW, viewH,
      fx: floating?.x ?? null, fy: floating?.y ?? null,
      fw: floating?.w ?? null, fh: floating?.h ?? null, angle,
      x: bounds.x, y: bounds.y, canvas,
    };
    ctx.drawImage(canvas, bounds.x, bounds.y);
  } catch (error) {
    if (canvas) {
      canvas.width = 1;
      canvas.height = 1;
    }
    maskFillCompositeCache = null;
    console.warn('Не удалось построить предпросмотр разреженной маски:', error);
  }
}

function drawMaskFill(ctx, mask, sx, sy, sc, floating = null) {
  if (!mask || !(sc > 0)) return;
  if (mask.sparse === true && mask.full === true) {
    drawFullSparseMaskFill(ctx, mask, sx, sy, sc, floating);
    return;
  }
  const bounds = getMaskBounds(mask);
  if (!bounds) return;
  const range = maskFillVisibleTileRange(mask, sx, sy, sc, floating, bounds);
  if (!range) return;
  drawMaskFillTiles(ctx, mask, sx, sy, sc, floating, range);
}

function drawFloatingMaskFill(ctx, f, sx, sy, sc) {
  if (!f.mask) return;
  ctx.save();
  ctx.setLineDash([]);
  ctx.imageSmoothingEnabled = false;
  drawMaskFill(ctx, f.mask, sx, sy, sc, f);
  ctx.restore();
}

function drawMaskSelectionFill(ctx, s, sx, sy, sc) {
  ctx.save();
  ctx.setLineDash([]);
  ctx.imageSmoothingEnabled = false;
  drawMaskFill(ctx, s, sx, sy, sc);
  ctx.restore();
}

function visitVisibleMaskEdges(s, sx, sy, sc, emit) {
  const bounds = getMaskBounds(s);
  if (!bounds) return;
  const selected = (x, y) => x >= 0 && y >= 0 && x < s.w && y < s.h && maskHasAt(s, x, y);
  const x0 = clamp(Math.max(bounds.x, Math.floor(-sx / sc) - 1), 0, s.w);
  const y0 = clamp(Math.max(bounds.y, Math.floor(-sy / sc) - 1), 0, s.h);
  const x1 = clamp(Math.min(bounds.x + bounds.w, Math.ceil((viewW - sx) / sc) + 1), 0, s.w);
  const y1 = clamp(Math.min(bounds.y + bounds.h, Math.ceil((viewH - sy) / sc) + 1), 0, s.h);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (!selected(x, y)) continue;
      if (!selected(x, y - 1)) emit(sx + x * sc, sy + y * sc, sx + (x + 1) * sc, sy + y * sc);
      if (!selected(x, y + 1)) emit(sx + x * sc, sy + (y + 1) * sc, sx + (x + 1) * sc, sy + (y + 1) * sc);
      if (!selected(x - 1, y)) emit(sx + x * sc, sy + y * sc, sx + x * sc, sy + (y + 1) * sc);
      if (!selected(x + 1, y)) emit(sx + (x + 1) * sc, sy + y * sc, sx + (x + 1) * sc, sy + (y + 1) * sc);
    }
  }
}

function getMaskFallbackPath(cache, mask, sx, sy, sc) {
  const key = [sx, sy, sc, viewW, viewH];
  if (cache.fallbackPath && cache.fallbackKey?.every((value, index) => value === key[index])) return cache.fallbackPath;
  const path = new Path2D();
  visitVisibleMaskEdges(mask, sx, sy, sc, (x1, y1, x2, y2) => {
    path.moveTo(x1, y1);
    path.lineTo(x2, y2);
  });
  cache.fallbackKey = key;
  cache.fallbackPath = path;
  return path;
}

function drawMaskMarchingAnts(ctx, s, sx, sy, sc) {
  const cache = getMaskOutlineCache(s, 1, 1, false);
  if (cache?.ready) {
    strokeMaskOutlinePath(ctx, cache, sx, sy, sc);
    return;
  }
  if (cache?.previewSegments > 0 && cache.previewPath) {
    strokeMaskOutlinePath(ctx, { path: cache.previewPath, ready: true }, sx, sy, sc);
    return;
  }
  if (cache?.partialPathReady) {
    strokeMaskOutlinePath(ctx, { path: cache.path, ready: true }, sx, sy, sc);
    return;
  }
  if (cache) strokeScreenMaskOutlinePath(ctx, getMaskFallbackPath(cache, s, sx, sy, sc));
}


function drawSelectionStatic(ctx) {
  const s = state.selection;
  const f = state.floating;
  const sx = state.view.x, sy = state.view.y, sc = state.view.scale;
  if (f?.angle) {
    if (f.mask && (state.tool === 'select' || state.tool === 'wand')) drawFloatingMaskFill(ctx, f, sx, sy, sc);
    return;
  }
  if (!s) {
    if (f?.mask && (state.tool === 'select' || state.tool === 'wand')) drawFloatingMaskFill(ctx, f, sx, sy, sc);
    return;
  }
  if (s.type === 'rect') {
    if (state.tool === 'select' && !f?.mask) {
      const x = sx + s.x * sc, y = sy + s.y * sc;
      const w = s.w * sc, h = s.h * sc;
      ctx.fillStyle = 'rgba(127,127,127,0.498)';
      ctx.fillRect(x, y, w, h);
    } else if (f?.mask && (state.tool === 'select' || state.tool === 'wand')) {
      drawFloatingMaskFill(ctx, f, sx, sy, sc);
    }
  } else if (state.tool === 'select' || state.tool === 'wand') {
    const maskSx = canvasResizePreview ? sx - canvasResizePreview.offX * sc : sx;
    const maskSy = canvasResizePreview ? sy - canvasResizePreview.offY * sc : sy;
    drawMaskSelectionFill(ctx, s, maskSx, maskSy, sc);
  }
}

function drawSelectionAnts(ctx) {
  const s = state.selection;
  const f = state.floating;
  const sx = state.view.x, sy = state.view.y, sc = state.view.scale;
  ctx.save();
  ctx.lineWidth = 1;

  if (f?.angle) {
    if (f.mask) {
      drawFloatingMaskEdges(ctx, f, sx, sy, sc, false);
    } else {
      const cx = f.x + f.w / 2, cy = f.y + f.h / 2;
      const cos = Math.cos(f.angle), sin = Math.sin(f.angle);
      const pts = [[f.x, f.y], [f.x + f.w, f.y], [f.x + f.w, f.y + f.h], [f.x, f.y + f.h]].map(([x, y]) => {
        const dx = x - cx, dy = y - cy;
        return [sx + (cx + dx * cos - dy * sin) * sc, sy + (cy + dx * sin + dy * cos) * sc];
      });
      ctx.setLineDash([2, 2]);
      for (const [off, color] of [[-antsOffset, '#000'], [-antsOffset + 2, '#fff']]) {
        ctx.lineDashOffset = off; ctx.strokeStyle = color;
        ctx.beginPath(); ctx.moveTo(...pts[0]);
        for (let i = 1; i < 4; i++) ctx.lineTo(...pts[i]);
        ctx.closePath(); ctx.stroke();
      }
    }
    if (shouldShowSelHandles()) drawRotatedHandles(ctx, f);
    ctx.restore();
    return;
  }

  if (!s) {
    if (f?.mask) drawFloatingMaskEdges(ctx, f, sx, sy, sc, false);
    else if (f) dashedRect(ctx, sx + f.x * sc, sy + f.y * sc, f.w * sc, f.h * sc, null);
    ctx.restore();
    return;
  }

  if (s.type === 'rect') {
    if (f?.mask) {
      drawFloatingMaskEdges(ctx, f, sx, sy, sc, false);
    } else {
      dashedRect(ctx, sx + s.x * sc, sy + s.y * sc, s.w * sc, s.h * sc, null);
    }
    if (shouldShowSelHandles()) drawHandles(ctx, selHandleRect());
  } else {
    const maskSx = canvasResizePreview ? sx - canvasResizePreview.offX * sc : sx;
    const maskSy = canvasResizePreview ? sy - canvasResizePreview.offY * sc : sy;
    drawMaskMarchingAnts(ctx, s, maskSx, maskSy, sc);
    if (shouldShowSelHandles()) {
      const bounds = getMaskBounds(s);
      if (bounds && canvasResizePreview) drawHandles(ctx, { ...bounds, x: bounds.x - canvasResizePreview.offX, y: bounds.y - canvasResizePreview.offY });
      else drawHandles(ctx, bounds);
    }
  }
  ctx.restore();
}

function documentOverlayRect(bounds, offsetX = 0, offsetY = 0, padding = 5) {
  if (!bounds || ![bounds.x, bounds.y, bounds.w, bounds.h, offsetX, offsetY].every(Number.isFinite) || bounds.w <= 0 || bounds.h <= 0) return null;
  const scale = state.view.scale;
  if (!Number.isFinite(scale) || scale <= 0) return null;
  const left = state.view.x + (bounds.x + offsetX) * scale - padding;
  const top = state.view.y + (bounds.y + offsetY) * scale - padding;
  const right = state.view.x + (bounds.x + offsetX + bounds.w) * scale + padding;
  const bottom = state.view.y + (bounds.y + offsetY + bounds.h) * scale + padding;
  const x = Math.max(0, left), y = Math.max(0, top);
  const x2 = Math.min(viewW, right), y2 = Math.min(viewH, bottom);
  return x2 > x && y2 > y ? { x, y, w: x2 - x, h: y2 - y } : null;
}

function screenOverlayPointRect(x, y, radius) {
  const left = Math.max(0, x - radius), top = Math.max(0, y - radius);
  const right = Math.min(viewW, x + radius), bottom = Math.min(viewH, y + radius);
  return right > left && bottom > top ? { x: left, y: top, w: right - left, h: bottom - top } : null;
}

function getStaticSelectionOverlayRects() {
  const rects = [];
  const s = state.selection, f = state.floating;
  const needsMaskFill = state.tool === 'select' || state.tool === 'wand';
  if (needsMaskFill) {
    if (f?.angle) {
      if (f.mask) rects.push(documentOverlayRect(rotatedBounds(f), 0, 0, 2));
    } else if (s?.type === 'rect') {
      if (f?.mask) rects.push(documentOverlayRect({ x: f.x, y: f.y, w: f.w, h: f.h }, 0, 0, 2));
      else if (state.tool === 'select') rects.push(documentOverlayRect(s, 0, 0, 2));
    } else if (s?.type === 'mask') {
      const bounds = getMaskBounds(s);
      const offsetX = canvasResizePreview ? -canvasResizePreview.offX : 0;
      const offsetY = canvasResizePreview ? -canvasResizePreview.offY : 0;
      rects.push(documentOverlayRect(bounds, offsetX, offsetY, 3));
    } else if (f?.mask) {
      rects.push(documentOverlayRect(f, 0, 0, 3));
    }
  }
  if (state.tool === 'arrow') {
    const handleRadius = dvh(0.5) + 3;
    for (const [, px, py] of handlePoints(canvasHandleRect())) {
      rects.push(screenOverlayPointRect(
        state.view.x + px * state.view.scale,
        state.view.y + py * state.view.scale,
        handleRadius,
      ));
    }
  }
  return rects.filter(Boolean);
}

function getAnimatedSelectionOverlayRects() {
  const rects = [];
  const s = state.selection, f = state.floating;
  let bounds = null, offsetX = 0, offsetY = 0;
  if (f?.angle) {
    bounds = rotatedBounds(f);
  } else if (s?.type === 'rect') {
    bounds = s;
  } else if (s?.type === 'mask') {
    bounds = getMaskBounds(s);
    offsetX = canvasResizePreview ? -canvasResizePreview.offX : 0;
    offsetY = canvasResizePreview ? -canvasResizePreview.offY : 0;
  } else if (f) {
    bounds = { x: f.x, y: f.y, w: f.w, h: f.h };
  }
  const selectionRect = documentOverlayRect(bounds, offsetX, offsetY, Math.max(6, dvh(0.5) + 4));
  if (selectionRect) rects.push(selectionRect);

  if (state.tool === 'arrow' && (s || f)) {
    const radius = canvasHandleRadius() + 2;
    for (const [, px, py] of handlePoints(canvasHandleRect())) {
      rects.push(screenOverlayPointRect(
        state.view.x + px * state.view.scale,
        state.view.y + py * state.view.scale,
        radius,
      ));
    }
  }

  if (selecting?.preview) {
    const previewRect = documentOverlayRect(selecting.preview, 0, 0, 4);
    if (previewRect) rects.push(previewRect);
  }

  return rects.filter(Boolean);
}
