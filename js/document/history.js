'use strict';

const HISTORY_TILE_SIZE = 256;

function historyTileKey(tx, ty) {
  return `${tx}:${ty}`;
}

function parseHistoryTileKey(key) {
  if (typeof key !== 'string') return null;
  const separator = key.indexOf(':');
  if (separator < 1) return null;
  const tx = Number(key.slice(0, separator));
  const ty = Number(key.slice(separator + 1));
  if (!Number.isSafeInteger(tx) || !Number.isSafeInteger(ty) || tx < 0 || ty < 0) return null;
  return { tx, ty };
}
const EMPTY_HISTORY_TILE_IMAGES = new Map();
const EMPTY_HISTORY_TILE_DATA = new WeakSet();
const EMPTY_HISTORY_TILE_STATE = Object.freeze({ kind: 'empty' });

function historyLayerHasSparseTiles(canvas) {
  return typeof layerSurfaceIs === 'function' && layerSurfaceIs(canvas);
}

function getEmptyHistoryTileImage(width, height) {
  const key = `${width}x${height}`;
  let image = EMPTY_HISTORY_TILE_IMAGES.get(key);
  if (image) {
    EMPTY_HISTORY_TILE_IMAGES.delete(key);
    EMPTY_HISTORY_TILE_IMAGES.set(key, image);
    return image;
  }
  image = new ImageData(width, height);
  EMPTY_HISTORY_TILE_IMAGES.set(key, image);
  EMPTY_HISTORY_TILE_DATA.add(image.data);
  while (EMPTY_HISTORY_TILE_IMAGES.size > 32) EMPTY_HISTORY_TILE_IMAGES.delete(EMPTY_HISTORY_TILE_IMAGES.keys().next().value);
  return image;
}

function isEmptyHistoryTileData(data) {
  return !!data && EMPTY_HISTORY_TILE_DATA.has(data);
}

const HISTORY_RANGE_BUCKET_SIZE = 8;
const HISTORY_RANGE_MAX_BUCKETS = 16;
const HISTORY_TILE_RECIPIENT_CACHE_LIMIT = 256;
const HISTORY_SPILL_BATCH_BYTES = 16 * 1024 * 1024;
const HISTORY_DEFAULT_MEMORY_BUDGET_BYTES = 64 * 1024 * 1024;
const HISTORY_STORED_FILE_PREFIX = 'paint-history-data-';
const HISTORY_STORAGE_SESSION_PREFIX = 'paint-history-session-';
const HISTORY_STORAGE_SESSION_SUFFIX = '.lock';
const historyTileRangeIndexes = new WeakMap();
const historyTilePayloadHolders = new WeakMap();
const historyPayloadRecordsByData = new WeakMap();
const historyPayloadRecords = new Set();
const historyStoredPayloadRecords = new Set();
const historyStoredFiles = new Map();
const historySnapshotRetentions = new Map();
let historyResidentPixelBytes = 0;
let historyStoredPixelBytes = 0;
let historyPayloadUsageSerial = 0;
let historySpillSequence = 0;
let historyStorageDirectoryPromise = null;
let historyStorageSessionId = null;
let historyStorageSessionLock = null;
let historyStorageStatus = 'unknown';
let historyStorageUnavailable = false;
let historyStorageRetryAfter = 0;
let historySpillScheduled = false;
let historySpillInFlight = null;
let historyStorageMaintenanceScheduled = false;
let pendingDocumentMutationCount = 0;
const historyCoverageStores = new WeakMap();
const historyCoverageStoreRetentions = new WeakMap();

function createHistoryStorageSessionId() {
  const source = typeof crypto !== 'undefined' ? crypto : null;
  if (typeof source?.randomUUID === 'function') return source.randomUUID();
  if (typeof source?.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    source.getRandomValues(bytes);
    return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
  }
  return Date.now().toString(36) + '-' + Math.floor(Math.random() * 0x7fffffff).toString(36);
}

function historyStorageSessionIdFromMarkerName(name) {
  if (typeof name !== 'string' || !name.startsWith(HISTORY_STORAGE_SESSION_PREFIX) ||
      !name.endsWith(HISTORY_STORAGE_SESSION_SUFFIX)) return null;
  const sessionId = name.slice(HISTORY_STORAGE_SESSION_PREFIX.length, -HISTORY_STORAGE_SESSION_SUFFIX.length);
  return /^[a-z0-9-]+$/i.test(sessionId) ? sessionId : null;
}

async function listHistoryStorageDirectoryEntries(directory) {
  const iterator = directory?.entries?.();
  if (!iterator || typeof iterator[Symbol.asyncIterator] !== 'function') {
    throw new TypeError('OPFS directory enumeration is unavailable.');
  }
  const entries = [];
  for await (const entry of iterator) {
    if (Array.isArray(entry) && typeof entry[0] === 'string') entries.push(entry);
  }
  return entries;
}

async function cleanupHistoryStorageSessions(directory, currentSessionId) {
  const result = { cleanedSessions: 0, cleanedFiles: 0, skippedActive: 0, failures: 0 };
  let entries;
  try { entries = await listHistoryStorageDirectoryEntries(directory); }
  catch (_) { result.failures++; return result; }

  for (const [markerName, markerHandle] of entries) {
    const sessionId = historyStorageSessionIdFromMarkerName(markerName);
    if (!sessionId || sessionId === currentSessionId) continue;
    let lock;
    try { lock = await markerHandle.createWritable({ mode: 'exclusive' }); }
    catch (error) {
      if (error?.name === 'NoModificationAllowedError') result.skippedActive++;
      else result.failures++;
      continue;
    }

    let sessionCleaned = true;
    let lockReleased = false;
    try {
      const sessionPrefix = HISTORY_STORED_FILE_PREFIX + sessionId + '-';
      const sessionEntries = await listHistoryStorageDirectoryEntries(directory);
      for (const [name] of sessionEntries) {
        if (!name.startsWith(sessionPrefix)) continue;
        try { await directory.removeEntry(name); result.cleanedFiles++; }
        catch (error) {
          if (error?.name !== 'NotFoundError') { sessionCleaned = false; result.failures++; }
        }
      }
    } catch (_) {
      sessionCleaned = false;
      result.failures++;
    } finally {
      try { await lock.abort(); lockReleased = true; }
      catch (_) { sessionCleaned = false; result.failures++; }
    }
    if (!sessionCleaned || !lockReleased) continue;
    try { await directory.removeEntry(markerName); result.cleanedSessions++; }
    catch (error) {
      if (error?.name === 'NotFoundError') result.cleanedSessions++;
      else result.failures++;
    }
  }
  return result;
}

async function initializeHistoryStorageSession(directory) {
  if (historyStorageSessionId && historyStorageSessionLock) return true;
  let iterator;
  try { iterator = directory?.entries?.(); } catch (_) { return false; }
  if (!iterator || typeof iterator[Symbol.asyncIterator] !== 'function') return false;
  const sessionId = createHistoryStorageSessionId();
  const markerName = HISTORY_STORAGE_SESSION_PREFIX + sessionId + HISTORY_STORAGE_SESSION_SUFFIX;
  let markerCreated = false;
  let lock = null;
  try {
    const markerHandle = await directory.getFileHandle(markerName, { create: true });
    markerCreated = true;
    lock = await markerHandle.createWritable({ mode: 'exclusive' });
    if (!lock || typeof lock.abort !== 'function') throw new TypeError('OPFS exclusive session locks are unavailable.');
    // Keep this exclusive writer alive for the lifetime of the page. Other
    // tabs can only reclaim a session after the browser releases this lock.
    historyStorageSessionId = sessionId;
    historyStorageSessionLock = lock;
    const cleanup = await cleanupHistoryStorageSessions(directory, sessionId);
    if (cleanup.failures) {
      historyStorageStatus = 'cleanup-pending';
      console.warn('Не удалось полностью очистить временные файлы прошлых сессий истории.', cleanup);
    } else {
      historyStorageStatus = 'available';
    }
    return true;
  } catch (error) {
    try { await lock?.abort(); } catch (_) {}
    if (markerCreated) { try { await directory.removeEntry(markerName); } catch (_) {} }
    historyStorageSessionId = null;
    historyStorageSessionLock = null;
    console.warn('Не удалось безопасно открыть OPFS-хранилище истории; Undo/Redo остаётся в памяти.', error);
    return false;
  }
}
function addHistoryRangeToIndex(index, range) {
  const bx0 = Math.floor(range.tx0 / HISTORY_RANGE_BUCKET_SIZE);
  const by0 = Math.floor(range.ty0 / HISTORY_RANGE_BUCKET_SIZE);
  const bx1 = Math.floor(range.tx1 / HISTORY_RANGE_BUCKET_SIZE);
  const by1 = Math.floor(range.ty1 / HISTORY_RANGE_BUCKET_SIZE);
  const bucketCount = (bx1 - bx0 + 1) * (by1 - by0 + 1);
  if (!Number.isSafeInteger(bucketCount) || bucketCount > HISTORY_RANGE_MAX_BUCKETS) {
    index.wide.push(range);
    return;
  }
  for (let by = by0; by <= by1; by++) {
    for (let bx = bx0; bx <= bx1; bx++) {
      const key = `${bx}:${by}`;
      let bucket = index.buckets.get(key);
      if (!bucket) index.buckets.set(key, bucket = []);
      bucket.push(range);
    }
  }
}

function getHistoryRangeIndex(ranges) {
  let index = historyTileRangeIndexes.get(ranges);
  if (!index || index.length !== ranges.length) {
    index = { length: 0, buckets: new Map(), wide: [] };
    for (const range of ranges) {
      addHistoryRangeToIndex(index, range);
      index.length++;
    }
    historyTileRangeIndexes.set(ranges, index);
  }
  return index;
}

function historyRangesIntersect(left, right) {
  return left.tx0 <= right.tx1 && left.tx1 >= right.tx0 &&
    left.ty0 <= right.ty1 && left.ty1 >= right.ty0;
}

function findHistoryRangeOverlaps(index, range) {
  const bx0 = Math.floor(range.tx0 / HISTORY_RANGE_BUCKET_SIZE);
  const by0 = Math.floor(range.ty0 / HISTORY_RANGE_BUCKET_SIZE);
  const bx1 = Math.floor(range.tx1 / HISTORY_RANGE_BUCKET_SIZE);
  const by1 = Math.floor(range.ty1 / HISTORY_RANGE_BUCKET_SIZE);
  const bucketCount = (bx1 - bx0 + 1) * (by1 - by0 + 1);
  const candidates = new Set(index.wide);
  if (Number.isSafeInteger(bucketCount) && bucketCount <= HISTORY_RANGE_MAX_BUCKETS) {
    for (let by = by0; by <= by1; by++) {
      for (let bx = bx0; bx <= bx1; bx++) {
        for (const candidate of index.buckets.get(`${bx}:${by}`) || []) candidates.add(candidate);
      }
    }
  } else {
    for (const bucket of index.buckets.values()) for (const candidate of bucket) candidates.add(candidate);
  }
  return [...candidates].filter(candidate => historyRangesIntersect(candidate, range));
}

function removeHistoryRangeFromIndex(index, range) {
  const bx0 = Math.floor(range.tx0 / HISTORY_RANGE_BUCKET_SIZE);
  const by0 = Math.floor(range.ty0 / HISTORY_RANGE_BUCKET_SIZE);
  const bx1 = Math.floor(range.tx1 / HISTORY_RANGE_BUCKET_SIZE);
  const by1 = Math.floor(range.ty1 / HISTORY_RANGE_BUCKET_SIZE);
  const bucketCount = (bx1 - bx0 + 1) * (by1 - by0 + 1);
  if (!Number.isSafeInteger(bucketCount) || bucketCount > HISTORY_RANGE_MAX_BUCKETS) {
    const position = index.wide.indexOf(range);
    if (position >= 0) index.wide.splice(position, 1);
    return;
  }
  for (let by = by0; by <= by1; by++) {
    for (let bx = bx0; bx <= bx1; bx++) {
      const key = `${bx}:${by}`;
      const bucket = index.buckets.get(key);
      if (!bucket) continue;
      const position = bucket.indexOf(range);
      if (position >= 0) bucket.splice(position, 1);
      if (bucket.length === 0) index.buckets.delete(key);
    }
  }
}

function appendHistoryRange(store, index, range) {
  store.ranges.push(range);
  try {
    addHistoryRangeToIndex(index, range);
    index.length = store.ranges.length;
  } catch (error) {
    try { removeHistoryRangeFromIndex(index, range); } catch (_) {}
    const position = store.ranges.lastIndexOf(range);
    if (position >= 0) store.ranges.splice(position, 1);
    index.length = store.ranges.length;
    throw error;
  }
}

function removeHistoryRange(store, index, range) {
  const position = store.ranges.indexOf(range);
  if (position < 0) return false;
  removeHistoryRangeFromIndex(index, range);
  store.ranges.splice(position, 1);
  index.length = store.ranges.length;
  return true;
}

function getHistoryCoverageStore(canvas, startSnapshotId, create = false) {
  let stores = historyCoverageStores.get(canvas);
  if (!stores && create) historyCoverageStores.set(canvas, stores = new Map());
  let store = stores?.get(startSnapshotId) || null;
  if (!store && create) {
    store = { ranges: [], startSnapshotId };
    stores.set(startSnapshotId, store);
  }
  return store;
}

function pruneHistoryCoverageStoresForCanvases(canvases) {
  for (const canvas of canvases || []) {
    const stores = historyCoverageStores.get(canvas);
    if (!stores) continue;
    const retained = new Set((historyCanvasIndex.get(canvas) || [])
      .map(record => record.coverageStore)
      .filter(Boolean));
    for (const [snapshotId, store] of stores) {
      if (retained.has(store) || (historyCoverageStoreRetentions.get(store) || 0) > 0) continue;
      stores.delete(snapshotId);
    }
    if (stores.size === 0) historyCoverageStores.delete(canvas);
  }
}

function scheduleHistoryCoverageStorePrune(canvases) {
  if (!canvases?.size) return;
  const pending = activeDocumentMutation?.historyCoverageStoreCleanupCanvases;
  if (pending) {
    for (const canvas of canvases) pending.add(canvas);
    return;
  }
  pruneHistoryCoverageStoresForCanvases(canvases);
}

function retainHistoryCoverageStoresForRange(startIndex, endIndex = state.history.length - 1) {
  const retention = { entries: [], released: false };
  if (!Number.isSafeInteger(startIndex) || !Number.isSafeInteger(endIndex) ||
      startIndex < 0 || endIndex < startIndex) return retention;
  const seen = new Set();
  for (const [canvas, records] of historyCanvasIndex) {
    for (const record of records) {
      if (record.range.end < startIndex || record.range.start > endIndex ||
          !record.coverageStore || seen.has(record.coverageStore)) continue;
      const store = record.coverageStore;
      seen.add(store);
      historyCoverageStoreRetentions.set(store, (historyCoverageStoreRetentions.get(store) || 0) + 1);
      retention.entries.push({ canvas, store });
    }
  }
  return retention;
}

function releaseHistoryCoverageStoresRetention(retention) {
  if (!retention || retention.released) return false;
  retention.released = true;
  const canvases = new Set();
  for (const { canvas, store } of retention.entries || []) {
    const count = historyCoverageStoreRetentions.get(store) || 0;
    if (count <= 1) historyCoverageStoreRetentions.delete(store);
    else historyCoverageStoreRetentions.set(store, count - 1);
    canvases.add(canvas);
  }
  pruneHistoryCoverageStoresForCanvases(canvases);
  retention.entries.length = 0;
  return true;
}

function findHistoryCanvasRecordAtIndex(canvas, historyIndex) {
  for (const record of historyCanvasIndex.get(canvas) || []) {
    if (record.range.start <= historyIndex && record.range.end >= historyIndex) return record;
  }
  return null;
}

function getHistorySnapshotIndex(entry) {
  if (!entry || (typeof entry !== 'object' && typeof entry !== 'function')) return -1;
  const cached = historySnapshotIndexCache.get(entry);
  if (Number.isSafeInteger(cached) && state.history[cached] === entry) return cached;
  const index = state.history.indexOf(entry);
  if (index >= 0) historySnapshotIndexCache.set(entry, index);
  return index;
}

function getHistoryTileCoverageRanges(entry, canvas) {
  if (!entry || !canvas) return [];
  const historyIndex = getHistorySnapshotIndex(entry);
  if (historyIndex < 0) return [];
  const record = findHistoryCanvasRecordAtIndex(canvas, historyIndex);
  return record?.coverageStore?.ranges || [];
}

function historySnapshotCoverageGeneration(entry) {
  return Number.isSafeInteger(entry?.coverageGeneration) && entry.coverageGeneration >= 0
    ? entry.coverageGeneration
    : 0;
}

function historyRangeCoversSnapshot(range, historyIndex, entry) {
  if (!range || !Number.isSafeInteger(historyIndex) || historyIndex < 0) return false;
  if (range.endIndex > historyIndex) return true;
  return range.endIndex === historyIndex &&
    range.endGeneration >= historySnapshotCoverageGeneration(entry);
}

function historyRangeHasHolesAtIndex(range, historyIndex) {
  const holes = range?.holes?.get(historyIndex);
  return !!(holes && ((holes.points?.size || 0) > 0 || (holes.rectangles?.size || 0) > 0));
}

function historyRangeCoversTile(range, historyIndex, entry, tx, ty) {
  if (!historyRangeCoversSnapshot(range, historyIndex, entry)) return false;
  const holes = range.holes?.get(historyIndex);
  if (!holes) return true;
  if (holes.points?.has(historyTileKey(tx, ty))) return false;
  for (const rect of holes.rectangles?.values?.() || []) {
    if (tx >= rect.tx0 && tx <= rect.tx1 && ty >= rect.ty0 && ty <= rect.ty1) return false;
  }
  return true;
}

function cloneHistoryCoverageHoles(holes) {
  if (!(holes instanceof Map) || holes.size === 0) return null;
  const copy = new Map();
  for (const [historyIndex, value] of holes) {
    copy.set(historyIndex, {
      points: new Set(value.points || []),
      rectangles: new Map(Array.from(value.rectangles || [], ([key, rect]) => [key, { ...rect }])),
    });
  }
  return copy;
}

function historyCoverageHoleContains(holes, tx, ty) {
  if (!holes) return false;
  if (holes.points?.has(historyTileKey(tx, ty))) return true;
  for (const rect of holes.rectangles?.values?.() || []) {
    if (tx >= rect.tx0 && tx <= rect.tx1 && ty >= rect.ty0 && ty <= rect.ty1) return true;
  }
  return false;
}

function addHistoryCoverageHole(record, next, historyIndex) {
  if (!record?.coverageStore || !Number.isSafeInteger(historyIndex) || historyIndex < 0) return [];
  const ranges = record.coverageStore.ranges;
  const overlaps = findHistoryRangeOverlaps(getHistoryRangeIndex(ranges), next);
  const changes = [];
  for (const range of overlaps) {
    if (range.endIndex < historyIndex) continue;
    const intersection = {
      tx0: Math.max(range.tx0, next.tx0),
      ty0: Math.max(range.ty0, next.ty0),
      tx1: Math.min(range.tx1, next.tx1),
      ty1: Math.min(range.ty1, next.ty1),
    };
    if (intersection.tx0 > intersection.tx1 || intersection.ty0 > intersection.ty1) continue;
    let state = range.holes?.get(historyIndex);
    if (intersection.tx0 === intersection.tx1 && intersection.ty0 === intersection.ty1) {
      const key = historyTileKey(intersection.tx0, intersection.ty0);
      if (historyCoverageHoleContains(state, intersection.tx0, intersection.ty0)) continue;
      if (!range.holes) range.holes = new Map();
      if (!state) range.holes.set(historyIndex, state = { points: new Set(), rectangles: new Map() });
      state.points.add(key);
      changes.push({ range, historyIndex, kind: 'point', key, state, createdState: state.points.size === 1 && state.rectangles.size === 0 });
      continue;
    }
    const key = `${intersection.tx0}:${intersection.ty0}:${intersection.tx1}:${intersection.ty1}`;
    let covered = false;
    for (const rect of state?.rectangles?.values?.() || []) {
      if (rect.tx0 <= intersection.tx0 && rect.ty0 <= intersection.ty0 &&
          rect.tx1 >= intersection.tx1 && rect.ty1 >= intersection.ty1) {
        covered = true;
        break;
      }
    }
    if (covered) continue;
    let pointCovered = true;
    const pointCount = (intersection.tx1 - intersection.tx0 + 1) * (intersection.ty1 - intersection.ty0 + 1);
    if (pointCount <= (state?.points?.size || 0)) {
      for (let ty = intersection.ty0; ty <= intersection.ty1 && pointCovered; ty++) {
        for (let tx = intersection.tx0; tx <= intersection.tx1; tx++) {
          if (!state?.points?.has(historyTileKey(tx, ty))) { pointCovered = false; break; }
        }
      }
    } else pointCovered = false;
    if (pointCovered) continue;
    if (!range.holes) range.holes = new Map();
    if (!state) range.holes.set(historyIndex, state = { points: new Set(), rectangles: new Map() });
    state.rectangles.set(key, intersection);
    changes.push({ range, historyIndex, kind: 'rectangle', key, state, createdState: state.rectangles.size === 1 && state.points.size === 0 });
  }
  return changes;
}

function rollbackHistoryCoverageHole(change) {
  const { range, historyIndex, kind, key } = change;
  const state = range?.holes?.get(historyIndex);
  if (!state) return;
  if (kind === 'point') state.points.delete(key);
  else state.rectangles.delete(key);
  if (state.points.size === 0 && state.rectangles.size === 0) range.holes.delete(historyIndex);
  if (range.holes.size === 0) delete range.holes;
}

function historyTileRangeCovers(entry, canvas, tx, ty, record = null, historyIndex = null) {
  const targetIndex = Number.isSafeInteger(historyIndex) ? historyIndex : getHistorySnapshotIndex(entry);
  if (targetIndex < 0) return false;
  const targetRecord = record || findHistoryCanvasRecordAtIndex(canvas, targetIndex);
  if (!targetRecord) return false;
  const ranges = targetRecord.coverageStore?.ranges || getHistoryCoverageStore(canvas, targetRecord.startId)?.ranges;
  if (!ranges?.length) return false;
  const index = getHistoryRangeIndex(ranges);
  const key = `${Math.floor(tx / HISTORY_RANGE_BUCKET_SIZE)}:${Math.floor(ty / HISTORY_RANGE_BUCKET_SIZE)}`;
  const candidates = index.buckets.get(key) || [];
  for (const range of candidates) {
    if (tx >= range.tx0 && tx <= range.tx1 && ty >= range.ty0 && ty <= range.ty1 &&
        historyRangeCoversTile(range, targetIndex, entry, tx, ty)) return true;
  }
  for (const range of index.wide) {
    if (tx >= range.tx0 && tx <= range.tx1 && ty >= range.ty0 && ty <= range.ty1 &&
        historyRangeCoversTile(range, targetIndex, entry, tx, ty)) return true;
  }
  return false;
}

function subtractHistoryCoverageRange(range, cut) {
  const ix0 = Math.max(range.tx0, cut.tx0);
  const iy0 = Math.max(range.ty0, cut.ty0);
  const ix1 = Math.min(range.tx1, cut.tx1);
  const iy1 = Math.min(range.ty1, cut.ty1);
  if (ix0 > ix1 || iy0 > iy1) return [range];
  const pieces = [];
  const metadata = { endIndex: range.endIndex, endGeneration: range.endGeneration };
  const createPiece = rect => {
    const holes = cloneHistoryCoverageHoles(range.holes);
    return { ...rect, ...metadata, ...(holes ? { holes } : {}) };
  };
  if (range.ty0 < iy0) pieces.push(createPiece({ tx0: range.tx0, ty0: range.ty0, tx1: range.tx1, ty1: iy0 - 1 }));
  if (iy1 < range.ty1) pieces.push(createPiece({ tx0: range.tx0, ty0: iy1 + 1, tx1: range.tx1, ty1: range.ty1 }));
  if (range.tx0 < ix0) pieces.push(createPiece({ tx0: range.tx0, ty0: iy0, tx1: ix0 - 1, ty1: iy1 }));
  if (ix1 < range.tx1) pieces.push(createPiece({ tx0: ix1 + 1, ty0: iy0, tx1: range.tx1, ty1: iy1 }));
  return pieces;
}

function addHistoryTileRange(record, next, endIndex, endGeneration) {
  if (!record?.coverageStore || !Number.isSafeInteger(endIndex) || endIndex < 0 ||
      !Number.isSafeInteger(endGeneration) || endGeneration < 0) return null;
  if (!next || !Number.isSafeInteger(next.tx0) || !Number.isSafeInteger(next.ty0) ||
      !Number.isSafeInteger(next.tx1) || !Number.isSafeInteger(next.ty1) ||
      next.tx0 < 0 || next.ty0 < 0 || next.tx1 < next.tx0 || next.ty1 < next.ty0) {
    throw new RangeError('Недопустимый диапазон тайлов истории.');
  }
  const store = record.coverageStore;
  const ranges = store.ranges;
  const index = getHistoryRangeIndex(ranges);
  const overlaps = findHistoryRangeOverlaps(index, next);

  if (overlaps.length === 1) {
    const existing = overlaps[0];
    if (existing.tx0 === next.tx0 && existing.ty0 === next.ty0 &&
        existing.tx1 === next.tx1 && existing.ty1 === next.ty1) {
      const previousEndIndex = existing.endIndex;
      const previousEndGeneration = existing.endGeneration;
      if (endIndex < previousEndIndex ||
          (endIndex === previousEndIndex && endGeneration <= previousEndGeneration)) return null;
      existing.endIndex = endIndex;
      existing.endGeneration = endGeneration;
      return { store, mode: 'update', range: existing, previousEndIndex, previousEndGeneration };
    }
  }

  if (overlaps.length === 0) {
    const range = { ...next, endIndex, endGeneration };
    appendHistoryRange(store, index, range);
    return { store, mode: 'append', range };
  }

  const removed = overlaps.slice();
  const added = [];
  let uncovered = [{ ...next, endIndex, endGeneration }];
  for (const range of removed) {
    for (const piece of subtractHistoryCoverageRange(range, next)) added.push(piece);
    const intersection = {
      tx0: Math.max(range.tx0, next.tx0),
      ty0: Math.max(range.ty0, next.ty0),
      tx1: Math.min(range.tx1, next.tx1),
      ty1: Math.min(range.ty1, next.ty1),
    };
    if (intersection.tx0 <= intersection.tx1 && intersection.ty0 <= intersection.ty1) {
      const markerIsNewer = endIndex > range.endIndex ||
        (endIndex === range.endIndex && endGeneration > range.endGeneration);
      const holes = cloneHistoryCoverageHoles(range.holes);
      added.push({
        ...intersection,
        endIndex: markerIsNewer ? endIndex : range.endIndex,
        endGeneration: markerIsNewer ? endGeneration : range.endGeneration,
        ...(holes ? { holes } : {}),
      });
    }
    uncovered = uncovered.flatMap(piece => subtractHistoryCoverageRange(piece, range));
  }
  for (const piece of uncovered) added.push(piece);

  const removedApplied = [];
  const addedApplied = [];
  try {
    for (const range of removed) {
      if (removeHistoryRange(store, index, range)) removedApplied.push(range);
    }
    for (const range of added) {
      appendHistoryRange(store, index, range);
      addedApplied.push(range);
    }
  } catch (error) {
    for (let position = addedApplied.length - 1; position >= 0; position--) {
      try { removeHistoryRange(store, index, addedApplied[position]); } catch (_) {}
    }
    for (const range of removedApplied) {
      try { appendHistoryRange(store, index, range); } catch (_) {}
    }
    throw error;
  }
  return { store, mode: 'replace', removed, added };
}

function rollbackHistoryTileRange(change) {
  if (change?.mode === 'hole') {
    rollbackHistoryCoverageHole(change);
    return;
  }
  if (!change?.store) return;
  const store = change.store;
  const index = getHistoryRangeIndex(store.ranges);
  if (change.mode === 'update') {
    change.range.endIndex = change.previousEndIndex;
    change.range.endGeneration = change.previousEndGeneration;
    return;
  }
  if (change.mode === 'append') {
    removeHistoryRange(store, index, change.range);
    return;
  }
  if (change.mode === 'replace') {
    for (const range of change.added) removeHistoryRange(store, index, range);
    for (const range of change.removed) appendHistoryRange(store, index, range);
  }
}

function prepareHistoryCoverageBranchClip(historyIndex, snapshot) {
  if (!Number.isSafeInteger(historyIndex) || historyIndex < 0 || !snapshot) return null;
  const generation = historySnapshotCoverageGeneration(snapshot);
  const changes = [];
  const seenStores = new Set();
  for (const records of historyCanvasIndex.values()) {
    for (const record of records) {
      if (record.range.start > historyIndex || !record.coverageStore || seenStores.has(record.coverageStore)) continue;
      seenStores.add(record.coverageStore);
      for (const range of record.coverageStore.ranges) {
        const hasFutureHoles = Array.from(range.holes?.keys?.() || []).some(index => index > historyIndex);
        if (range.endIndex > historyIndex ||
            (range.endIndex === historyIndex && range.endGeneration > generation) || hasFutureHoles) {
          changes.push({
            range,
            previousEndIndex: range.endIndex,
            previousEndGeneration: range.endGeneration,
            previousHoles: cloneHistoryCoverageHoles(range.holes),
            endIndex: Math.min(range.endIndex, historyIndex),
            endGeneration: range.endIndex > historyIndex || range.endGeneration > generation ? generation : range.endGeneration,
          });
        }
      }
    }
  }
  return changes.length ? { changes } : null;
}

function applyHistoryCoverageBranchClip(journal) {
  if (!journal?.changes?.length) return;
  for (const change of journal.changes) {
    change.range.endIndex = change.endIndex;
    change.range.endGeneration = change.endGeneration;
    if (change.range.holes) {
      for (const index of change.range.holes.keys()) if (index > change.endIndex) change.range.holes.delete(index);
      if (change.range.holes.size === 0) delete change.range.holes;
    }
  }
}

function rollbackHistoryCoverageBranchClip(journal) {
  if (!journal?.changes?.length) return;
  for (let index = journal.changes.length - 1; index >= 0; index--) {
    const change = journal.changes[index];
    change.range.endIndex = change.previousEndIndex;
    change.range.endGeneration = change.previousEndGeneration;
    if (change.previousHoles) change.range.holes = cloneHistoryCoverageHoles(change.previousHoles);
    else delete change.range.holes;
  }
}

function historyTileStateForCurrent(canvas, tx, ty, x, y, width, height, context) {
  if (historyLayerHasSparseTiles(canvas)) {
    const tile = canvas.getTile(tx, ty, false);
    if (!tile) return canvas.baseColor ? { kind: 'solid', solidColor: canvas.baseColor.slice() } : EMPTY_HISTORY_TILE_STATE;
    if (tile.solidColor) return { kind: 'solid', solidColor: tile.solidColor.slice() };
  }
  if (historyLayerHasSparseTiles(canvas)) {
    const image = context.getImageData(x, y, width, height);
    return { kind: 'pixels', data: image.data };
  }
  return context.getImageData(x, y, width, height).data;
}

function historyTileStatePixels(value) {
  if (value?.kind === 'pixels') return value.data;
  if (value?.kind === 'stored-pixels') return null;
  if (value?.kind || isEmptyHistoryTileData(value)) return null;
  return value;
}

function sameSurfaceBaseColor(left, right) {
  if (left === null || left === undefined) return right === null || right === undefined;
  if (right === null || right === undefined || left.length !== 4 || right.length !== 4) return false;
  return left.every((value, index) => value === right[index]);
}

function sameHistoryTileState(left, right) {
  if (left?.kind === 'stored-pixels' || right?.kind === 'stored-pixels') {
    return left?.kind === 'stored-pixels' && right?.kind === 'stored-pixels' && left.record === right.record;
  }
  if (left?.kind === 'empty' || isEmptyHistoryTileData(left)) return right?.kind === 'empty' || isEmptyHistoryTileData(right);
  if (right?.kind === 'empty' || isEmptyHistoryTileData(right)) return false;
  if (left?.kind === 'solid' || right?.kind === 'solid') {
    return left?.kind === 'solid' && right?.kind === 'solid' &&
      left.solidColor.length === right.solidColor.length && left.solidColor.every((value, index) => value === right.solidColor[index]);
  }
  return sameBytes(historyTileStatePixels(left), historyTileStatePixels(right));
}

function applyHistoryTileState(canvas, context, tx, ty, rect, value, deferTouch = false) {
  if (historyLayerHasSparseTiles(canvas)) {
    if (value?.kind === 'empty' || isEmptyHistoryTileData(value)) {
      if (canvas.baseColor) canvas.setSolidTile(tx, ty, [0, 0, 0, 0], !deferTouch);
      else {
        canvas.removeTile(tx, ty);
        if (!deferTouch) canvas.touch();
      }
      return;
    }
    if (value?.kind === 'solid') {
      canvas.setSolidTile(tx, ty, value.solidColor, !deferTouch);
      return;
    }
  }
  const pixels = historyTileStatePixels(value);
  if (!pixels || pixels.length !== rect.w * rect.h * 4) throw new Error('Размер данных тайла не соответствует снимку истории.');
  const image = context.createImageData(rect.w, rect.h);
  image.data.set(pixels);
  context.putImageData(image, rect.x, rect.y);
  if (historyLayerHasSparseTiles(canvas)) canvas.removeTileIfEmpty(tx, ty);
}

let nextSnapshotId = 1;
let historyCanvasIndex = new Map();
let historyLayoutRanges = new WeakMap();
let activeHistoryCanvasRecords = new Map();
let historyTileRecipientCache = new WeakMap();
let historyTileRebaseRecipientCache = new WeakMap();
let historySnapshotIndexCache = new WeakMap();
let activeDocumentMutation = null;
let cachedLayerLayoutSource = null;
let cachedLayerLayout = null;
let layerLayoutRevision = 0;
let cachedLayerLayoutRevision = -1;
let nextHistoryLayerLayoutId = 1;
let historyLayerDescriptorCache = new WeakMap();
let cachedMaterializedHistoryLayoutRef = null;
let cachedMaterializedHistoryLayers = null;
let historyBaseColorEpoch = 0;
let cachedHistoryBaseColorsLayout = null;
let cachedHistoryBaseColorsEpoch = -1;
let cachedHistoryBaseColors = null;
let layerVisibilityByCanvas = new WeakMap();

function layerVisibilityForCanvas(canvas, fallback = true) {
  if (!canvas || (typeof canvas !== 'object' && typeof canvas !== 'function')) return fallback !== false;
  if (layerVisibilityByCanvas.has(canvas)) return layerVisibilityByCanvas.get(canvas);
  const visible = fallback !== false;
  layerVisibilityByCanvas.set(canvas, visible);
  return visible;
}

function setLayerVisibility(layer, visible) {
  if (!layer) return false;
  const next = visible !== false;
  const previous = layerVisibilityForCanvas(layer.canvas, layer.visible);
  const changed = previous !== next || layer.visible !== next;
  layer.visible = next;
  if (layer.canvas && (typeof layer.canvas === 'object' || typeof layer.canvas === 'function')) {
    layerVisibilityByCanvas.set(layer.canvas, next);
  }
  if (changed && typeof markDocumentRevision === 'function') markDocumentRevision();
  return next;
}

function invalidateHistoryBaseColorCache() {
  historyBaseColorEpoch++;
}

function invalidateLayerLayoutCache() {
  layerLayoutRevision++;
  cachedLayerLayoutSource = null;
  cachedLayerLayout = null;
  cachedLayerLayoutRevision = -1;
}

function historyLayerDescriptor(layer) {
  if (!layer?.canvas) throw new Error('В истории обнаружен слой без поверхности.');
  const canvas = layer.canvas;
  layerVisibilityForCanvas(canvas, layer.visible);
  const cached = historyLayerDescriptorCache.get(layer);
  if (cached && cached.name === layer.name && cached.canvasRef === canvas &&
      cached.w === canvas.width && cached.h === canvas.height) return cached;
  const descriptor = Object.freeze({
    name: layer.name,
    canvasRef: canvas,
    w: canvas.width,
    h: canvas.height,
    cols: Math.ceil(canvas.width / HISTORY_TILE_SIZE),
    rows: Math.ceil(canvas.height / HISTORY_TILE_SIZE),
  });
  historyLayerDescriptorCache.set(layer, descriptor);
  return descriptor;
}

const historyLayerTreePriorities = new WeakMap();
let nextHistoryLayerTreePrioritySerial = 1;

function historyLayerTreePriority(descriptor) {
  let priority = historyLayerTreePriorities.get(descriptor);
  if (priority) return priority;
  const serial = nextHistoryLayerTreePrioritySerial++;
  let value = serial >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);
  value = (value ^ (value >>> 16)) >>> 0;
  priority = { value, serial };
  historyLayerTreePriorities.set(descriptor, priority);
  return priority;
}

function historyLayerTreeSize(node) {
  return node?.size || 0;
}

function createHistoryLayerTreeNode(descriptor, left = null, right = null) {
  const priority = historyLayerTreePriority(descriptor);
  return Object.freeze({
    descriptor,
    left,
    right,
    priority: priority.value,
    serial: priority.serial,
    size: 1 + historyLayerTreeSize(left) + historyLayerTreeSize(right),
  });
}

function historyLayerTreeNodeBefore(left, right) {
  return left.priority < right.priority || (left.priority === right.priority && left.serial < right.serial);
}

function mergeHistoryLayerTrees(left, right) {
  if (!left) return right;
  if (!right) return left;
  if (historyLayerTreeNodeBefore(left, right)) {
    return createHistoryLayerTreeNode(left.descriptor, left.left, mergeHistoryLayerTrees(left.right, right));
  }
  return createHistoryLayerTreeNode(right.descriptor, mergeHistoryLayerTrees(left, right.left), right.right);
}

function splitHistoryLayerTree(root, count) {
  if (!root) return [null, null];
  const leftSize = historyLayerTreeSize(root.left);
  if (count <= leftSize) {
    const [left, right] = splitHistoryLayerTree(root.left, count);
    return [left, createHistoryLayerTreeNode(root.descriptor, right, root.right)];
  }
  const [left, right] = splitHistoryLayerTree(root.right, count - leftSize - 1);
  return [createHistoryLayerTreeNode(root.descriptor, root.left, left), right];
}

function insertHistoryLayerTree(root, index, descriptor) {
  const [left, right] = splitHistoryLayerTree(root, index);
  return mergeHistoryLayerTrees(mergeHistoryLayerTrees(left, createHistoryLayerTreeNode(descriptor)), right);
}

function removeHistoryLayerTree(root, index) {
  const [left, tail] = splitHistoryLayerTree(root, index);
  const [removed, right] = splitHistoryLayerTree(tail, 1);
  return { root: mergeHistoryLayerTrees(left, right), descriptor: removed?.descriptor || null };
}

function buildHistoryLayerTree(descriptors) {
  let root = null;
  for (const descriptor of descriptors) root = mergeHistoryLayerTrees(root, createHistoryLayerTreeNode(descriptor));
  return root;
}

function materializeHistoryLayerLayout(layoutRef) {
  if (!layoutRef) return [];
  if (cachedMaterializedHistoryLayoutRef === layoutRef && cachedMaterializedHistoryLayers) {
    return cachedMaterializedHistoryLayers;
  }
  const layers = [];
  const stack = [];
  let node = layoutRef.root;
  while (node || stack.length) {
    while (node) {
      stack.push(node);
      node = node.left;
    }
    node = stack.pop();
    layers.push(node.descriptor);
    node = node.right;
  }
  cachedMaterializedHistoryLayoutRef = layoutRef;
  cachedMaterializedHistoryLayers = Object.freeze(layers);
  return cachedMaterializedHistoryLayers;
}

function createHistoryLayerLayout(parent, change, length) {
  let root = parent?.root || null;
  if (change.kind === 'reset') root = buildHistoryLayerTree(change.layers);
  else if (change.kind === 'insert') root = insertHistoryLayerTree(root, change.index, change.descriptor);
  else if (change.kind === 'remove') root = removeHistoryLayerTree(root, change.index).root;
  else if (change.kind === 'move') {
    const removed = removeHistoryLayerTree(root, change.from);
    root = insertHistoryLayerTree(removed.root, change.to, removed.descriptor);
  } else if (change.kind === 'replace') {
    const removed = removeHistoryLayerTree(root, change.index);
    root = insertHistoryLayerTree(removed.root, change.index, change.descriptor);
  } else {
    throw new Error('В истории обнаружено неизвестное изменение структуры слоёв.');
  }
  return {
    id: nextHistoryLayerLayoutId++,
    parent,
    change,
    length,
    root,
  };
}

function resetHistoryLayerLayout(layers, parent) {
  const descriptors = layers.map(historyLayerDescriptor);
  return createHistoryLayerLayout(parent, {
    kind: 'reset',
    layers: descriptors,
    added: descriptors,
    removed: [],
  }, descriptors.length);
}

function getLayerLayout(layers, requestedChange = null) {
  if (!requestedChange && cachedLayerLayout && cachedLayerLayoutSource === layers &&
      cachedLayerLayoutRevision === layerLayoutRevision) return cachedLayerLayout;

  const previousLayout = state.history?.[state.historyIndex]?.layoutRef || null;
  let layoutRef = null;
  if (requestedChange && previousLayout && requestedChange.kind !== 'reset') {
    const index = requestedChange.index;
    const layer = requestedChange.layer;
    const validIndex = Number.isInteger(index) && index >= 0;
    if (requestedChange.kind === 'insert' && validIndex && index <= previousLayout.length &&
        layers.length === previousLayout.length + 1 && layers[index] === layer) {
      const descriptor = historyLayerDescriptor(layer);
      layoutRef = createHistoryLayerLayout(previousLayout, {
        kind: 'insert', index, descriptor, added: [descriptor], removed: [],
      }, layers.length);
    } else if (requestedChange.kind === 'remove' && validIndex && index < previousLayout.length &&
        layers.length === previousLayout.length - 1 && layer?.canvas) {
      const descriptor = historyLayerDescriptor(layer);
      layoutRef = createHistoryLayerLayout(previousLayout, {
        kind: 'remove', index, descriptor, added: [], removed: [descriptor],
      }, layers.length);
    } else if (requestedChange.kind === 'move' && Number.isInteger(requestedChange.from) &&
        Number.isInteger(requestedChange.to) && requestedChange.from >= 0 &&
        requestedChange.from < previousLayout.length && requestedChange.to >= 0 &&
        requestedChange.to < previousLayout.length && layers.length === previousLayout.length &&
        layers[requestedChange.to] === layer) {
      layoutRef = createHistoryLayerLayout(previousLayout, {
        kind: 'move', from: requestedChange.from, to: requestedChange.to,
        added: [], removed: [],
      }, layers.length);
    } else if (requestedChange.kind === 'replace' && validIndex && index < previousLayout.length &&
        layers.length === previousLayout.length && layers[index] === layer) {
      const descriptor = historyLayerDescriptor(layer);
      layoutRef = createHistoryLayerLayout(previousLayout, {
        kind: 'replace', index, descriptor, added: [], removed: [],
      }, layers.length);
    }
  }
  if (!layoutRef) layoutRef = resetHistoryLayerLayout(layers, previousLayout);

  cachedLayerLayoutSource = layers;
  cachedLayerLayoutRevision = layerLayoutRevision;
  cachedLayerLayout = layoutRef;
  return layoutRef;
}

function syncHistoryLayerLayoutCache() {
  cachedLayerLayoutSource = state.layers;
  cachedLayerLayoutRevision = layerLayoutRevision;
  cachedLayerLayout = state.history?.[state.historyIndex]?.layoutRef || null;
}

function addHistoryCanvasRecord(index, active, descriptor, historyIndex, layoutRef, snapshotId) {
  const canvas = descriptor.canvasRef;
  if (!canvas || active.has(canvas)) return null;
  let records = index.get(canvas);
  const created = !records;
  if (!records) index.set(canvas, records = []);
  const record = {
    range: { layout: layoutRef, start: historyIndex, end: Infinity },
    layer: descriptor,
    canvas,
    startId: snapshotId,
    coverageStore: getHistoryCoverageStore(canvas, snapshotId, true),
  };
  records.push(record);
  active.set(canvas, record);
  return { canvas, records, record, created };
}

function closeHistoryCanvasRecord(active, canvas, historyIndex) {
  const record = active.get(canvas);
  if (!record) return null;
  const previousEnd = record.range.end;
  record.range.end = historyIndex;
  active.delete(canvas);
  return { canvas, record, previousEnd };
}

function applyHistoryLayoutDelta(index, active, layoutRef, previousLayout, historyIndex, journal = null, snapshotId = null) {
  const change = layoutRef.change || { kind: 'reset' };
  const reset = !previousLayout || layoutRef.parent !== previousLayout || change.kind === 'reset';
  const removals = reset
    ? [...active.keys()].map(canvas => ({ canvas }))
    : change.removed || [];
  const additions = reset
    ? (change.kind === 'reset' ? change.layers : materializeHistoryLayerLayout(layoutRef))
    : change.added || [];

  for (const item of removals) {
    const canvas = item.canvas || item.canvasRef;
    const closed = closeHistoryCanvasRecord(active, canvas, historyIndex - 1);
    if (closed && journal) journal.closedChanges.push(closed);
  }
  for (const descriptor of additions) {
    const added = addHistoryCanvasRecord(index, active, descriptor, historyIndex, layoutRef, snapshotId);
    if (added && journal) journal.addedChanges.push(added);
  }
}

function buildHistoryCanvasIndex(entries) {
  const index = new Map();
  const ranges = new WeakMap();
  const active = new Map();
  let previousLayout = null;
  let currentRange = null;
  const snapshotIndices = new WeakMap();
  for (let historyIndex = 0; historyIndex < entries.length; historyIndex++) {
    const entry = entries[historyIndex];
    snapshotIndices.set(entry, historyIndex);
    const layoutRef = entry.layoutRef;
    if (!layoutRef) throw new Error('В снимке истории отсутствует структура слоёв.');
    if (layoutRef === previousLayout) {
      currentRange.end = historyIndex;
      continue;
    }
    previousLayout = layoutRef;
    currentRange = { layout: layoutRef, start: historyIndex, end: historyIndex };
    ranges.set(layoutRef, currentRange);
    applyHistoryLayoutDelta(index, active, layoutRef,
      historyIndex > 0 ? entries[historyIndex - 1].layoutRef : null, historyIndex, null,
      entry.id);
  }
  return { index, ranges, active, snapshotIndices };
}

function rebuildHistoryCanvasIndex() {
  const rebuilt = buildHistoryCanvasIndex(state.history);
  historyCanvasIndex = rebuilt.index;
  historyLayoutRanges = rebuilt.ranges;
  activeHistoryCanvasRecords = rebuilt.active;
  historySnapshotIndexCache = rebuilt.snapshotIndices;
  historyTileRecipientCache = new WeakMap();
  historyTileRebaseRecipientCache = new WeakMap();
  syncHistoryLayerLayoutCache();
  cachedMaterializedHistoryLayoutRef = null;
  cachedMaterializedHistoryLayers = null;
  scheduleHistoryStorageMaintenance();
}

function getEntryTileMap(entry, canvas, create = false) {
  let tiles = entry.tiles.get(canvas);
  if (!tiles && create) entry.tiles.set(canvas, tiles = new Map());
  return tiles || null;
}

function removeEmptyEntryTileMap(entry, canvas, tiles) {
  if (tiles?.size === 0 && entry.tiles.get(canvas) === tiles) entry.tiles.delete(canvas);
}

function historyPixelPayloadData(value) {
  if (value?.kind === 'pixels') return value.data instanceof Uint8ClampedArray || value.data instanceof Uint8Array ? value.data : null;
  if (value?.kind) return null;
  if (value instanceof Uint8ClampedArray || value instanceof Uint8Array) return value;
  return null;
}

function historyStoredPayloadForValue(value) {
  return value?.kind === 'stored-pixels' && value.record ? value.record : null;
}

function historyTileHolderMap(entry, canvas, create = false) {
  let byCanvas = historyTilePayloadHolders.get(entry);
  if (!byCanvas && create) historyTilePayloadHolders.set(entry, byCanvas = new Map());
  let byTile = byCanvas?.get(canvas);
  if (!byTile && create) byCanvas.set(canvas, byTile = new Map());
  return byTile || null;
}

function detachHistoryTileValue(entry, canvas, tileKey) {
  const byTile = historyTileHolderMap(entry, canvas);
  const holder = byTile?.get(tileKey);
  if (!holder) return false;
  byTile.delete(tileKey);
  if (byTile.size === 0) {
    const byCanvas = historyTilePayloadHolders.get(entry);
    byCanvas?.delete(canvas);
    if (byCanvas?.size === 0) historyTilePayloadHolders.delete(entry);
  }
  const record = holder.record;
  record.holders.delete(holder);
  if (holder.kind === 'memory' && record.holders.size === 0) {
    historyPayloadRecords.delete(record);
    historyPayloadRecordsByData.delete(record.data);
    historyResidentPixelBytes = Math.max(0, historyResidentPixelBytes - record.byteLength);
    record.data = null;
  } else if (holder.kind === 'stored' && record.holders.size === 0) {
    historyStoredPayloadRecords.delete(record);
    historyStoredPixelBytes = Math.max(0, historyStoredPixelBytes - record.byteLength);
    const fileRecords = historyStoredFiles.get(record.fileName);
    fileRecords?.delete(record);
    if (fileRecords?.size === 0) {
      historyStoredFiles.delete(record.fileName);
      void removeHistoryStorageFile(record.fileName);
    }
  }
  return true;
}

function retainHistoryTileValue(entry, canvas, tileKey, value) {
  const stored = historyStoredPayloadForValue(value);
  if (stored) {
    const holder = { entry, canvas, key: tileKey, record: stored, kind: 'stored', wrapped: value.wrapped === true };
    stored.holders.add(holder);
    historyStoredPayloadRecords.add(stored);
    historyTileHolderMap(entry, canvas, true).set(tileKey, holder);
    return;
  }
  const data = historyPixelPayloadData(value);
  if (!data || isEmptyHistoryTileData(data)) return;
  let record = historyPayloadRecordsByData.get(data);
  if (!record) {
    record = { data, byteLength: data.byteLength, holders: new Set(), lastUsed: ++historyPayloadUsageSerial };
    historyPayloadRecordsByData.set(data, record);
    historyPayloadRecords.add(record);
    historyResidentPixelBytes += record.byteLength;
  }
  record.lastUsed = ++historyPayloadUsageSerial;
  const holder = { entry, canvas, key: tileKey, record, kind: 'memory', wrapped: value?.kind === 'pixels' };
  record.holders.add(holder);
  historyTileHolderMap(entry, canvas, true).set(tileKey, holder);
}

function setHistoryEntryTileValue(entry, canvas, tileKey, value) {
  const tiles = getEntryTileMap(entry, canvas, true);
  if (tiles.has(tileKey) && tiles.get(tileKey) === value) return value;
  detachHistoryTileValue(entry, canvas, tileKey);
  tiles.set(tileKey, value);
  retainHistoryTileValue(entry, canvas, tileKey, value);
  return value;
}

function deleteHistoryEntryTileValue(entry, canvas, tileKey, expectedValue) {
  const tiles = getEntryTileMap(entry, canvas);
  if (!tiles || !tiles.has(tileKey)) return false;
  if (arguments.length >= 4 && tiles.get(tileKey) !== expectedValue) return false;
  detachHistoryTileValue(entry, canvas, tileKey);
  tiles.delete(tileKey);
  removeEmptyEntryTileMap(entry, canvas, tiles);
  return true;
}

function historyMemoryBudgetBytes() {
  const deviceMemory = typeof navigator !== 'undefined' ? Number(navigator.deviceMemory) : NaN;
  if (!Number.isFinite(deviceMemory) || deviceMemory <= 0) return HISTORY_DEFAULT_MEMORY_BUDGET_BYTES;
  const mebibytes = Math.max(32, Math.min(256, Math.round(deviceMemory * 16)));
  return mebibytes * 1024 * 1024;
}

async function getHistoryStorageDirectory() {
  if (historyStorageDirectoryPromise) return historyStorageDirectoryPromise;
  if (historyStorageUnavailable || Date.now() < historyStorageRetryAfter) return null;
  const storage = typeof navigator !== 'undefined' ? navigator.storage : null;
  if (!storage || typeof storage.getDirectory !== 'function') {
    historyStorageUnavailable = true;
    historyStorageStatus = 'memory-only';
    return null;
  }
  historyStorageDirectoryPromise = Promise.resolve().then(() => storage.getDirectory()).then(async directory => {
    if (!await initializeHistoryStorageSession(directory)) {
      historyStorageUnavailable = true;
      historyStorageStatus = 'memory-only';
      return null;
    }
    if (historyStorageStatus !== 'cleanup-pending') historyStorageStatus = 'available';
    return directory;
  }).catch(error => {
    historyStorageDirectoryPromise = null;
    historyStorageStatus = 'unavailable';
    historyStorageRetryAfter = Date.now() + 30000;
    console.warn('Локальное хранилище истории временно недоступно; история остаётся в памяти.', error);
    return null;
  });
  return historyStorageDirectoryPromise;
}

async function removeHistoryStorageFile(fileName) {
  const directory = await getHistoryStorageDirectory();
  if (!directory) return false;
  try { await directory.removeEntry(fileName); return true; }
  catch (error) {
    if (error?.name === 'NotFoundError') return true;
    historyStorageStatus = 'cleanup-pending';
    return false;
  }
}

async function writeHistoryPayloadBatch(records) {
  const directory = await getHistoryStorageDirectory();
  if (!directory || !historyStorageSessionId) return null;
  const totalBytes = records.reduce((sum, record) => sum + record.byteLength, 0);
  const storage = typeof navigator !== 'undefined' ? navigator.storage : null;
  if (typeof storage?.estimate === 'function') {
    try {
      const estimate = await storage.estimate();
      if (Number.isFinite(estimate?.quota) && Number.isFinite(estimate?.usage) &&
          estimate.quota - estimate.usage < totalBytes) {
        historyStorageStatus = 'quota-limited';
        historyStorageRetryAfter = Date.now() + 30000;
        return null;
      }
    } catch (_) {}
  }
  const randomPart = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : String(Math.floor(Math.random() * 0x7fffffff));
  const fileName = HISTORY_STORED_FILE_PREFIX + historyStorageSessionId + '-' +
    Date.now() + '-' + historySpillSequence++ + '-' + randomPart + '.bin';
  let writer = null;
  try {
    const handle = await directory.getFileHandle(fileName, { create: true });
    writer = await handle.createWritable({ keepExistingData: false });
    const payloads = [];
    let offset = 0;
    for (const record of records) {
      const data = record.data;
      if (!(data instanceof Uint8ClampedArray || data instanceof Uint8Array)) throw new TypeError('Неверный тип пиксельного буфера истории.');
      await writer.write(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      payloads.push({ offset, byteLength: data.byteLength });
      offset += data.byteLength;
    }
    await writer.close();
    historyStorageStatus = 'available';
    return { fileName, payloads, totalBytes };
  } catch (error) {
    try { await writer?.abort(); } catch (_) {}
    try { await directory.removeEntry(fileName); } catch (_) {}
    historyStorageStatus = 'write-failed-memory-fallback';
    historyStorageRetryAfter = Date.now() + 30000;
    console.warn('Не удалось перенести старые данные истории в локальное хранилище; исходные данные сохранены в памяти.', error);
    return null;
  }
}

async function readHistoryStoredPayload(record) {
  const directory = await getHistoryStorageDirectory();
  if (!directory) throw new Error('Локальное хранилище истории недоступно. Данные истории не были изменены.');
  const handle = await directory.getFileHandle(record.fileName);
  const file = await handle.getFile();
  if (file.size < record.offset + record.byteLength) throw new Error('Файл истории повреждён или обрезан.');
  const buffer = await file.slice(record.offset, record.offset + record.byteLength).arrayBuffer();
  if (buffer.byteLength !== record.byteLength) throw new Error('Не удалось полностью прочитать данные истории.');
  return new Uint8ClampedArray(buffer);
}

function retainHistorySnapshots(snapshots) {
  const entries = Array.from(new Set((snapshots || []).filter(snapshot => snapshot?.tiles instanceof Map)));
  for (const entry of entries) historySnapshotRetentions.set(entry, (historySnapshotRetentions.get(entry) || 0) + 1);
  let released = false;
  return { entries, release() {
    if (released) return false;
    released = true;
    for (const entry of entries) {
      const count = historySnapshotRetentions.get(entry) || 0;
      if (count <= 1) historySnapshotRetentions.delete(entry);
      else historySnapshotRetentions.set(entry, count - 1);
    }
    scheduleHistoryStorageMaintenance();
    return true;
  } };
}

function releaseHistorySnapshotsRetention(retention) {
  return retention?.release?.() === true;
}

function pruneHistoryStorageReferences() {
  const liveEntries = new Set(state.history || []);
  // Some editing tools keep a historical source outside the visible Undo stack
  // so a sensitivity drag can be reapplied or cancelled without losing its pixels.
  for (const snapshot of [state.lastFill?.sourceSnapshot, state.lastWand?.sourceSnapshot]) {
    if (snapshot?.tiles instanceof Map) liveEntries.add(snapshot);
  }
  for (const [snapshot, count] of historySnapshotRetentions) {
    if (count > 0) liveEntries.add(snapshot);
  }
  for (const record of Array.from(historyPayloadRecords)) {
    for (const holder of Array.from(record.holders)) {
      const value = getEntryTileMap(holder.entry, holder.canvas)?.get(holder.key);
      if (!liveEntries.has(holder.entry) || historyPixelPayloadData(value) !== record.data) {
        deleteHistoryEntryTileValue(holder.entry, holder.canvas, holder.key, value);
      }
    }
  }
  for (const record of Array.from(historyStoredPayloadRecords)) {
    for (const holder of Array.from(record.holders)) {
      const value = getEntryTileMap(holder.entry, holder.canvas)?.get(holder.key);
      if (!liveEntries.has(holder.entry) || historyStoredPayloadForValue(value) !== record) {
        deleteHistoryEntryTileValue(holder.entry, holder.canvas, holder.key, value);
      }
    }
  }
}

function scheduleHistoryStorageMaintenance() {
  if (historyStorageMaintenanceScheduled) return;
  historyStorageMaintenanceScheduled = true;
  const run = () => {
    historyStorageMaintenanceScheduled = false;
    if (pendingDocumentMutationCount > 0) return;
    pruneHistoryStorageReferences();
    scheduleHistorySpill();
  };
  if (typeof queueMicrotask === 'function') queueMicrotask(run);
  else Promise.resolve().then(run);
}

function replaceMemoryHistoryPayloadWithStored(record, stored) {
  for (const holder of Array.from(record.holders)) {
    const current = getEntryTileMap(holder.entry, holder.canvas)?.get(holder.key);
    if (historyPixelPayloadData(current) !== record.data) {
      record.holders.delete(holder);
      historyTileHolderMap(holder.entry, holder.canvas)?.delete(holder.key);
      continue;
    }
    const value = { kind: 'stored-pixels', record: stored, wrapped: holder.wrapped };
    const byTile = historyTileHolderMap(holder.entry, holder.canvas);
    const map = getEntryTileMap(holder.entry, holder.canvas);
    map.set(holder.key, value);
    const storedHolder = { ...holder, record: stored, kind: 'stored' };
    byTile?.set(holder.key, storedHolder);
    stored.holders.add(storedHolder);
  }
  record.holders.clear();
  historyPayloadRecords.delete(record);
  historyPayloadRecordsByData.delete(record.data);
  historyResidentPixelBytes = Math.max(0, historyResidentPixelBytes - record.byteLength);
  record.data = null;
}

async function spillHistoryTilePayloads(force = false) {
  if (historySpillInFlight) return historySpillInFlight;
  historySpillInFlight = (async () => {
    if (activeDocumentMutation || pendingDocumentMutationCount > 0 || historyRestorePending) return { spilledBytes: 0, spilledPayloads: 0 };
    const budget = historyMemoryBudgetBytes();
    const targetBytes = force ? 0 : Math.floor(budget * 0.75);
    let spilledBytes = 0;
    let spilledPayloads = 0;
    while (historyResidentPixelBytes > targetBytes) {
      const candidates = Array.from(historyPayloadRecords)
        .filter(record => record.data && record.holders.size)
        .sort((left, right) => left.lastUsed - right.lastUsed);
      const selected = [];
      let selectedBytes = 0;
      for (const record of candidates) {
        if (selected.length && selectedBytes + record.byteLength > HISTORY_SPILL_BATCH_BYTES) break;
        selected.push(record);
        selectedBytes += record.byteLength;
        if (selectedBytes >= HISTORY_SPILL_BATCH_BYTES || historyResidentPixelBytes - selectedBytes <= targetBytes) break;
      }
      if (!selected.length) break;
      const written = await writeHistoryPayloadBatch(selected);
      if (!written) break;
      if (activeDocumentMutation || pendingDocumentMutationCount > 0 || historyRestorePending) {
        const directory = await getHistoryStorageDirectory();
        try { await directory?.removeEntry(written.fileName); } catch (_) {}
        break;
      }
      pruneHistoryStorageReferences();
      const fileRecords = new Set();
      for (let index = 0; index < selected.length; index++) {
        const source = selected[index];
        if (!source.data || !source.holders.size) continue;
        const payload = written.payloads[index];
        const stored = {
          fileName: written.fileName,
          offset: payload.offset,
          byteLength: payload.byteLength,
          holders: new Set(),
        };
        replaceMemoryHistoryPayloadWithStored(source, stored);
        if (stored.holders.size) {
          historyStoredPayloadRecords.add(stored);
          historyStoredPixelBytes += stored.byteLength;
          fileRecords.add(stored);
          spilledBytes += stored.byteLength;
          spilledPayloads++;
        }
      }
      if (fileRecords.size) historyStoredFiles.set(written.fileName, fileRecords);
      else void removeHistoryStorageFile(written.fileName);
      if (spilledBytes === 0 && historyResidentPixelBytes > targetBytes) break;
    }
    return { spilledBytes, spilledPayloads };
  })().catch(error => {
    historyStorageStatus = 'write-failed-memory-fallback';
    historyStorageRetryAfter = Date.now() + 30000;
    console.warn('Сжатие истории в локальное хранилище не выполнено; история остаётся в памяти.', error);
    return { spilledBytes: 0, spilledPayloads: 0 };
  }).finally(() => {
    historySpillInFlight = null;
    if (pendingDocumentMutationCount === 0) scheduleHistorySpill();
  });
  return historySpillInFlight;
}

function scheduleHistorySpill() {
  const memoryStats = getHistoryMemoryStats();
  if (pendingDocumentMutationCount > 0 || historySpillScheduled || historySpillInFlight || memoryStats.residentPixelBytes <= historyMemoryBudgetBytes() ||
      historyStorageUnavailable || Date.now() < historyStorageRetryAfter) return;
  historySpillScheduled = true;
  const run = () => {
    historySpillScheduled = false;
    void spillHistoryTilePayloads(false);
  };
  if (typeof queueMicrotask === 'function') queueMicrotask(run);
  else Promise.resolve().then(run);
}

function historySnapshotHasStoredPayloads(snapshot) {
  for (const tiles of snapshot?.tiles?.values?.() || []) {
    for (const value of tiles.values()) if (historyStoredPayloadForValue(value)) return true;
  }
  return false;
}

function replaceStoredHistoryPayloadWithMemory(record, data) {
  const memory = {
    data,
    byteLength: data.byteLength,
    holders: new Set(),
    lastUsed: ++historyPayloadUsageSerial,
  };
  historyPayloadRecordsByData.set(data, memory);
  historyPayloadRecords.add(memory);
  historyResidentPixelBytes += memory.byteLength;
  for (const holder of Array.from(record.holders)) {
    const current = getEntryTileMap(holder.entry, holder.canvas)?.get(holder.key);
    if (historyStoredPayloadForValue(current) !== record) {
      record.holders.delete(holder);
      historyTileHolderMap(holder.entry, holder.canvas)?.delete(holder.key);
      continue;
    }
    const value = holder.wrapped ? { kind: 'pixels', data } : data;
    getEntryTileMap(holder.entry, holder.canvas).set(holder.key, value);
    const memoryHolder = { ...holder, record: memory, kind: 'memory' };
    historyTileHolderMap(holder.entry, holder.canvas, true).set(holder.key, memoryHolder);
    memory.holders.add(memoryHolder);
  }
  record.holders.clear();
  historyStoredPayloadRecords.delete(record);
  historyStoredPixelBytes = Math.max(0, historyStoredPixelBytes - record.byteLength);
  const fileRecords = historyStoredFiles.get(record.fileName);
  fileRecords?.delete(record);
  if (fileRecords?.size === 0) {
    historyStoredFiles.delete(record.fileName);
    void removeHistoryStorageFile(record.fileName);
  }
}

async function ensureHistorySnapshotResident(snapshot) {
  const records = new Set();
  for (const tiles of snapshot?.tiles?.values?.() || []) {
    for (const value of tiles.values()) {
      const record = historyStoredPayloadForValue(value);
      if (record) records.add(record);
    }
  }
  if (!records.size) return false;
  for (const record of records) {
    if (!historyStoredPayloadRecords.has(record) || record.holders.size === 0) continue;
    const data = await readHistoryStoredPayload(record);
    replaceStoredHistoryPayloadWithMemory(record, data);
  }
  return true;
}

function getHistoryMemoryStats() {
  return {
    steps: state.history.length,
    currentIndex: state.historyIndex,
    residentPixelBytes: historyResidentPixelBytes,
    residentPayloads: historyPayloadRecords.size,
    spilledPixelBytes: historyStoredPixelBytes,
    spilledPayloads: historyStoredPayloadRecords.size,
    spillFiles: historyStoredFiles.size,
    storageStatus: historyStorageStatus,
    restorePending: historyRestorePending,
  };
}

function getHistoryTileRecipients(canvas, tileKey, width, height) {
  const coordinates = parseHistoryTileKey(tileKey);
  if (!coordinates) return null;
  const records = historyCanvasIndex.get(canvas) || [];
  if (!records.length || state.historyIndex < 0) return null;

  let byTile = historyTileRecipientCache.get(canvas);
  if (!byTile) historyTileRecipientCache.set(canvas, byTile = new Map());

  const sparseCanvas = historyLayerHasSparseTiles(canvas);
  const shouldCache = !sparseCanvas || canvas.tiles.has(tileKey) || !!canvas.baseColor;
  let cached = byTile.get(tileKey);
  if (!cached || cached.scannedThrough > state.historyIndex) {
    cached = { entries: [], scannedThrough: -1 };
    if (shouldCache) byTile.set(tileKey, cached);
  } else if (shouldCache) {
    byTile.delete(tileKey);
    byTile.set(tileKey, cached);
  }

  const firstUnscanned = cached.scannedThrough + 1;
  for (const record of records) {
    if (record.range.end < firstUnscanned || record.range.start > state.historyIndex) continue;
    const start = Math.max(record.range.start, firstUnscanned);
    const end = Math.min(record.range.end, state.historyIndex);
    if (record.layer.w !== width || record.layer.h !== height) continue;
    for (let index = start; index <= end; index++) {
      const entry = state.history[index];
      if (!getEntryTileMap(entry, canvas)?.has(tileKey) &&
          !historyTileRangeCovers(entry, canvas, coordinates.tx, coordinates.ty, record, index)) cached.entries.push({ entry, layer: record.layer });
    }
  }
  cached.scannedThrough = state.historyIndex;
  while (byTile.size > HISTORY_TILE_RECIPIENT_CACHE_LIMIT) byTile.delete(byTile.keys().next().value);
  return cached;
}

function invalidateHistoryTileRecipientCache(canvas, tileKey) {
  historyTileRecipientCache.get(canvas)?.delete(tileKey);
}

function getHistoryTileRebaseRecipients(canvas, tileKey, width, height) {
  const coordinates = parseHistoryTileKey(tileKey);
  if (!coordinates) return [];
  let byTile = historyTileRebaseRecipientCache.get(canvas);
  if (!byTile) historyTileRebaseRecipientCache.set(canvas, byTile = new Map());
  if (byTile.has(tileKey)) {
    const cached = byTile.get(tileKey);
    byTile.delete(tileKey);
    byTile.set(tileKey, cached);
    return cached;
  }
  const recipients = [];
  for (const record of historyCanvasIndex.get(canvas) || []) {
    const layer = record.layer;
    if (layer.w !== width || layer.h !== height) continue;
    const end = Math.min(record.range.end, state.history.length - 1);
    for (let index = record.range.start; index <= end; index++) {
      const entry = state.history[index];
      if (entry && !getEntryTileMap(entry, canvas)?.has(tileKey) &&
          !historyTileRangeCovers(entry, canvas, coordinates.tx, coordinates.ty, record, index)) recipients.push({ entry, layer });
    }
  }
  byTile.set(tileKey, recipients);
  while (byTile.size > 128) byTile.delete(byTile.keys().next().value);
  return recipients;
}

function invalidateHistoryTileRebaseCache(canvas, tileKey) {
  historyTileRebaseRecipientCache.get(canvas)?.delete(tileKey);
}

function markHistoryTileRebased(canvas, tileKey) {
  let byTile = historyTileRebaseRecipientCache.get(canvas);
  if (!byTile) historyTileRebaseRecipientCache.set(canvas, byTile = new Map());
  byTile.delete(tileKey);
  byTile.set(tileKey, []);
  while (byTile.size > 128) byTile.delete(byTile.keys().next().value);
}

function recordHistoryCoverageDirtyRange(mutation, canvas, range) {
  const dirtyRanges = mutation?.historyCoverageDirtyRanges;
  if (!(dirtyRanges instanceof Map) || !canvas || !range) return;
  let ranges = dirtyRanges.get(canvas);
  if (!ranges) dirtyRanges.set(canvas, ranges = new Map());
  const key = `${range.tx0}:${range.ty0}:${range.tx1}:${range.ty1}`;
  if (!ranges.has(key)) ranges.set(key, { ...range });
}

function snapshotMutationState() {
  const layersRef = state.layers;
  return {
    value: {
      ...state,
      layers: layersRef,
      selection: state.selection ? { ...state.selection, bounds: state.selection.bounds ? { ...state.selection.bounds } : null } : null,
      floating: state.floating ? { ...state.floating, mask: state.floating.mask ? { ...state.floating.mask, bounds: state.floating.mask.bounds ? { ...state.floating.mask.bounds } : null } : null } : null,
      lastFill: state.lastFill ? { ...state.lastFill } : state.lastFill,
      lastWand: state.lastWand ? { ...state.lastWand } : state.lastWand,
      view: state.view ? { ...state.view } : state.view,
      primary: state.primary?.slice?.() ?? state.primary,
      secondary: state.secondary?.slice?.() ?? state.secondary,
      textStyle: state.textStyle ? { ...state.textStyle } : state.textStyle,
    },
    layersRef,
    layerProperties: new Map(),
    historyRef: state.history,
    historyLength: state.history.length,
    historyIndex: state.historyIndex,
    documentRecoveryRequired,
    historyCanvasIndex,
    historyLayoutRanges,
    activeHistoryCanvasRecords,
    lastCursorCanvas: lastCursorCanvas ? { ...lastCursorCanvas } : null,
  };
}

function beginDocumentMutation() {
  pendingDocumentMutationCount++;
  const backup = snapshotMutationState();
  const tileBackups = new Map();
  const capturedTileRanges = new Map();
  const capturedTilePoints = new Map();
  const historyJournals = [];
  const historyRangeJournals = [];
  const historyCoverageDirtyRanges = new Map();
  const historyCoverageBranchJournals = [];
  const historyCoverageStoreCleanupCanvases = new Set();
  const historyIndexJournals = [];
  const historyReplacementJournals = [];
  const layerStackJournal = [];
  const baseColorBackups = new Map();
  let settled = false;
  let transaction = null;

  const captureCoverage = (canvas, create = false) => {
    let ranges = capturedTileRanges.get(canvas);
    if (!ranges && create) capturedTileRanges.set(canvas, ranges = []);
    return ranges || null;
  };

  const capturePoints = (canvas, create = false) => {
    let points = capturedTilePoints.get(canvas);
    if (!points && create) capturedTilePoints.set(canvas, points = new Set());
    return points || null;
  };

  const coverageHasTile = (canvas, tx, ty) => {
    if (capturePoints(canvas)?.has(historyTileKey(tx, ty))) return true;
    const ranges = captureCoverage(canvas);
    if (!ranges?.length) return false;
    const index = getHistoryRangeIndex(ranges);
    const candidates = index.buckets.get(`${Math.floor(tx / HISTORY_RANGE_BUCKET_SIZE)}:${Math.floor(ty / HISTORY_RANGE_BUCKET_SIZE)}`) || [];
    for (const range of candidates) {
      if (tx >= range.tx0 && tx <= range.tx1 && ty >= range.ty0 && ty <= range.ty1) return true;
    }
    for (const range of index.wide) {
      if (tx >= range.tx0 && tx <= range.tx1 && ty >= range.ty0 && ty <= range.ty1) return true;
    }
    return false;
  };

  const addCaptureCoverage = (canvas, next) => {
    if (next.tx0 === next.tx1 && next.ty0 === next.ty1) {
      capturePoints(canvas, true).add(historyTileKey(next.tx0, next.ty0));
      return;
    }
    const ranges = captureCoverage(canvas, true);
    addHistoryTileRange({ coverageStore: { ranges } }, next, 0, 0);
  };

  const captureImage = (layer, x, y, width, height, image) => {
    if (settled) throw new Error('Транзакция документа уже завершена.');
    const canvas = layer?.canvas;
    if (!canvas || !image) throw new Error('Не удалось подготовить пиксели для безопасного изменения.');
    const tx = Math.floor(x / HISTORY_TILE_SIZE);
    const ty = Math.floor(y / HISTORY_TILE_SIZE);
    const index = historyTileKey(tx, ty);
    let tiles = tileBackups.get(canvas);
    if (!tiles) tileBackups.set(canvas, tiles = new Map());
    if (!tiles.has(index)) tiles.set(index, { layer, canvas, x, y, width, height, image });
    return image;
  };

  const captureTile = (layer, x, y, w, h) => {
    const canvas = layer?.canvas;
    if (!canvas || w <= 0 || h <= 0) return null;
    const tx = Math.floor(x / HISTORY_TILE_SIZE);
    const ty = Math.floor(y / HISTORY_TILE_SIZE);
    const index = historyTileKey(tx, ty);
    const existing = tileBackups.get(canvas)?.get(index);
    if (existing) return existing.image;
    if (historyLayerHasSparseTiles(canvas) && coverageHasTile(canvas, tx, ty)) {
      return canvas.baseColor ? { kind: 'solid', solidColor: canvas.baseColor.slice() } : EMPTY_HISTORY_TILE_STATE;
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Не удалось получить пиксели слоя для безопасного изменения.');
    const image = historyTileStateForCurrent(canvas, tx, ty, x, y, w, h, ctx);
    const captured = captureImage(layer, x, y, w, h, image);
    if (historyLayerHasSparseTiles(canvas)) addCaptureCoverage(canvas, { tx0: tx, ty0: ty, tx1: tx, ty1: ty });
    return captured;
  };

  const captureBaseColor = layer => {
    const canvas = layer?.canvas;
    if (!historyLayerHasSparseTiles(canvas)) throw new TypeError('Базовый цвет доступен только для разрежённых поверхностей.');
    const rect = { x: 0, y: 0, w: canvas.width, h: canvas.height };
    captureRect(layer, rect);
    const previous = activeDocumentMutation;
    activeDocumentMutation = transaction;
    try { markLayerDirty(layer, rect); }
    finally { activeDocumentMutation = previous; }
    return canvas.baseColor ? canvas.baseColor.slice() : null;
  };

  const insertLayer = (index, layer) => {
    const layers = state.layers;
    if (!Array.isArray(layers) || !layer || !Number.isInteger(index) || index < 0 || index > layers.length) {
      throw new RangeError('Недопустимая позиция для добавления слоя.');
    }
    layers.splice(index, 0, layer);
    layerStackJournal.push({ kind: 'insert', array: layers, layer });
    invalidateLayerLayoutCache();
    return layer;
  };

  const removeLayer = index => {
    const layers = state.layers;
    if (!Array.isArray(layers) || !Number.isInteger(index) || index < 0 || index >= layers.length) return null;
    const layer = layers.splice(index, 1)[0];
    layerStackJournal.push({ kind: 'remove', array: layers, layer, index });
    invalidateLayerLayoutCache();
    return layer;
  };

  const moveLayerStackItem = (from, to) => {
    const layers = state.layers;
    if (!Array.isArray(layers) || !Number.isInteger(from) || !Number.isInteger(to) ||
        from < 0 || from >= layers.length || to < 0 || to >= layers.length || from === to) return null;
    const layer = layers.splice(from, 1)[0];
    layers.splice(to, 0, layer);
    const previous = layerStackJournal[layerStackJournal.length - 1];
    if (previous?.kind === 'move' && previous.array === layers && previous.layer === layer && previous.to === from) {
      previous.to = to;
      if (previous.from === previous.to) layerStackJournal.pop();
    } else {
      layerStackJournal.push({ kind: 'move', array: layers, layer, from, to });
    }
    invalidateLayerLayoutCache();
    return layer;
  };

  const replaceLayerStack = layers => {
    if (!Array.isArray(layers)) throw new TypeError('Новый порядок слоёв должен быть массивом.');
    state.layers = layers;
    invalidateLayerLayoutCache();
  };

  const rollbackLayerStack = () => {
    for (let index = layerStackJournal.length - 1; index >= 0; index--) {
      const change = layerStackJournal[index];
      const layers = change.array;
      if (!Array.isArray(layers)) continue;
      if (change.kind === 'move') {
        const current = layers.indexOf(change.layer);
        if (current >= 0) {
          const [layer] = layers.splice(current, 1);
          layers.splice(Math.min(change.from, layers.length), 0, layer);
        }
      } else if (change.kind === 'insert') {
        const current = layers.indexOf(change.layer);
        if (current >= 0) layers.splice(current, 1);
      } else if (change.kind === 'remove' && !layers.includes(change.layer)) {
        layers.splice(Math.min(change.index, layers.length), 0, change.layer);
      }
    }
    layerStackJournal.length = 0;
  };

  const captureLayerProperty = (layer, key) => {
    if (!layer || typeof key !== 'string') return;
    let properties = backup.layerProperties.get(layer);
    if (!properties) backup.layerProperties.set(layer, properties = new Map());
    if (!properties.has(key)) properties.set(key, {
      own: Object.prototype.hasOwnProperty.call(layer, key),
      value: layer[key],
    });
    invalidateLayerLayoutCache();
  };

  const captureRect = (layer, rect) => {
    const canvas = layer?.canvas;
    if (!canvas) throw new Error('Слой для транзакции не существует.');
    if (historyLayerHasSparseTiles(canvas) && !baseColorBackups.has(canvas)) {
      baseColorBackups.set(canvas, canvas.baseColor ? canvas.baseColor.slice() : null);
    }
    const x0 = Math.max(0, Math.floor(rect.x));
    const y0 = Math.max(0, Math.floor(rect.y));
    const x1 = Math.min(canvas.width, Math.ceil(rect.x + rect.w));
    const y1 = Math.min(canvas.height, Math.ceil(rect.y + rect.h));
    if (x1 <= x0 || y1 <= y0) return;
    const tx0 = Math.floor(x0 / HISTORY_TILE_SIZE), ty0 = Math.floor(y0 / HISTORY_TILE_SIZE);
    const tx1 = Math.floor((x1 - 1) / HISTORY_TILE_SIZE), ty1 = Math.floor((y1 - 1) / HISTORY_TILE_SIZE);
    if (historyLayerHasSparseTiles(canvas)) {
      canvas.forEachTileInRange(x0, y0, x1, y1, tile => {
        if (coverageHasTile(canvas, tile.tx, tile.ty)) return;
        captureTile(layer, tile.x, tile.y, tile.width, tile.height);
      });
      addCaptureCoverage(canvas, { tx0, ty0, tx1, ty1 });
    } else {
      for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
        const x = tx * HISTORY_TILE_SIZE, y = ty * HISTORY_TILE_SIZE;
        const w = Math.min(HISTORY_TILE_SIZE, canvas.width - x);
        const h = Math.min(HISTORY_TILE_SIZE, canvas.height - y);
        captureTile(layer, x, y, w, h);
      }
    }
  };

  const rollback = () => {
    if (settled) return true;
    let failed = false;

    for (const journal of historyJournals) {
      for (let i = journal.length - 1; i >= 0; i--) {
        const change = journal[i];
        try {
          if (change.map.get(change.index) === change.data) {
            if (change.entry) deleteHistoryEntryTileValue(change.entry, change.canvas, change.index, change.data);
            else change.map.delete(change.index);
          }
        } catch (err) {
          failed = true;
          console.error('Не удалось откатить запись тайла истории:', err);
        }
      }
    }

    for (let i = historyCoverageBranchJournals.length - 1; i >= 0; i--) {
      try { rollbackHistoryCoverageBranchClip(historyCoverageBranchJournals[i]); }
      catch (err) {
        failed = true;
        console.error('Не удалось откатить границы покрытия истории:', err);
      }
    }

    for (let i = historyRangeJournals.length - 1; i >= 0; i--) {
      try { rollbackHistoryTileRange(historyRangeJournals[i]); }
      catch (err) {
        failed = true;
        console.error('Не удалось откатить покрытие тайлов истории:', err);
      }
    }

    for (let i = historyReplacementJournals.length - 1; i >= 0; i--) {
      const change = historyReplacementJournals[i];
      try {
        if (change.history[change.index] === change.next) change.history[change.index] = change.previous;
      } catch (err) {
        failed = true;
        console.error('Не удалось откатить замену снимка истории:', err);
      }
    }

    for (let i = historyIndexJournals.length - 1; i >= 0; i--) {
      try { rollbackHistoryIndexAppend(historyIndexJournals[i]); }
      catch (err) {
        failed = true;
        console.error('Не удалось откатить индекс истории:', err);
      }
    }

    for (const [canvas, baseColor] of baseColorBackups) {
      try {
        if (!sameSurfaceBaseColor(canvas.baseColor, baseColor)) canvas.setBaseColor(baseColor, false);
      } catch (err) {
        failed = true;
        console.error('Не удалось восстановить базовый цвет поверхности:', err);
      }
    }

    for (const tiles of tileBackups.values()) {
      const entries = [...tiles.values()];
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        try {
          const ctx = entry.canvas.getContext('2d');
          if (!ctx) throw new Error('Контекст слоя недоступен.');
          const tx = Math.floor(entry.x / HISTORY_TILE_SIZE);
          const ty = Math.floor(entry.y / HISTORY_TILE_SIZE);
          applyHistoryTileState(entry.canvas, ctx, tx, ty,
            { x: entry.x, y: entry.y, w: entry.width, h: entry.height }, entry.image);
        } catch (err) {
          failed = true;
          console.error('Не удалось восстановить исходный тайл документа:', err);
        }
      }
    }

    for (const [canvas, ranges] of capturedTileRanges) {
      if (!historyLayerHasSparseTiles(canvas)) continue;
      const tiles = tileBackups.get(canvas);
      const remove = new Map();
      for (const key of capturePoints(canvas) || []) {
        const coordinates = parseHistoryTileKey(key);
        if (!coordinates) continue;
        const tile = canvas.getTile(coordinates.tx, coordinates.ty, false);
        if (tile && !tiles?.has(key)) remove.set(tile.key, tile);
      }
      for (const range of ranges) {
        const left = range.tx0 * HISTORY_TILE_SIZE;
        const top = range.ty0 * HISTORY_TILE_SIZE;
        const right = Math.min(canvas.width, (range.tx1 + 1) * HISTORY_TILE_SIZE);
        const bottom = Math.min(canvas.height, (range.ty1 + 1) * HISTORY_TILE_SIZE);
        canvas.forEachTileInRange(left, top, right, bottom, tile => {
          const index = historyTileKey(tile.tx, tile.ty);
          if (!tiles?.has(index)) remove.set(tile.key, tile);
        });
      }
      for (const tile of remove.values()) canvas.removeTile(tile.tx, tile.ty);
      if (remove.size) canvas.touch();
    }

    try {
      rollbackLayerStack();
      if (state.history === backup.historyRef) state.history.length = backup.historyLength;
      Object.assign(state, backup.value);
      for (const [layer, properties] of backup.layerProperties) {
        for (const [key, value] of properties) {
          if (value.own) layer[key] = value.value;
          else delete layer[key];
        }
      }
      invalidateLayerLayoutCache();
      state.layers = backup.layersRef;
      state.history = backup.historyRef;
      state.history.length = backup.historyLength;
      state.historyIndex = backup.historyIndex;
      setDocumentRecoveryRequired(backup.documentRecoveryRequired);
      historyCanvasIndex = backup.historyCanvasIndex;
      historyLayoutRanges = backup.historyLayoutRanges;
      activeHistoryCanvasRecords = backup.activeHistoryCanvasRecords;
      pruneHistoryCoverageStoresForCanvases(historyCoverageStoreCleanupCanvases);
      syncHistoryLayerLayoutCache();
      historyTileRecipientCache = new WeakMap();
      historyTileRebaseRecipientCache = new WeakMap();
      lastCursorCanvas = backup.lastCursorCanvas ? { ...backup.lastCursorCanvas } : null;
      invalidateMaskCaches();
      invalidateComposite();
      updateLayerList({ revealActive: true });
      updateSwatches();
      buildExtra();
      updateCursor();
      const gridButton = $('[data-act="toggleGrid"]');
      if (gridButton) gridButton.classList.toggle('active', state.gridEnabled);
      $$('#toolsGroup .btn').forEach(button => button.classList.toggle('active', button.dataset.tool === state.tool));
      if (typeof syncPressedAccessibility === 'function') syncPressedAccessibility(document);
      const fontSelect = $('#fontSelect');
      if (fontSelect) {
        const family = typeof resolveFontFamily === 'function' ? resolveFontFamily(state.fontFamily) : state.fontFamily;
        fontSelect.textContent = family;
        if (typeof fontFamilyCss === 'function') fontSelect.style.fontFamily = fontFamilyCss(family);
      }
      if (state.textField) applyTextFieldDOM(state.textField);
      updateInfo();
      updateHistoryButtons();
      renderBase();
    } catch (err) {
      failed = true;
      console.error('Не удалось восстановить интерфейс документа после отката:', err);
    }

    settled = true;
    if (pendingDocumentMutationCount > 0) pendingDocumentMutationCount--;
    scheduleHistoryStorageMaintenance();
    if (failed) {
      setDocumentRecoveryRequired(true);
      try { showOperationError('Не удалось полностью восстановить документ после сбоя. Сохраните доступную версию проекта и перезагрузите редактор перед дальнейшим редактированием.'); } catch (_) {}
    }
    return !failed;
  };

  transaction = {
    captureImage,
    captureTile,
    captureRect,
    async captureTilesAsync(layer, tiles, shouldAbort = null, yieldEvery = 8) {
      if (settled) throw new Error('Транзакция документа уже завершена.');
      const canvas = layer?.canvas;
      if (!canvas) throw new Error('Слой для транзакции не существует.');
      let processed = 0;
      for (const coordinates of tiles || []) {
        if (settled) throw new Error('Транзакция документа уже завершена.');
        if (shouldAbort?.()) {
          const error = new Error('Операция выделения отменена.');
          error.name = 'AbortError';
          throw error;
        }
        const tx = coordinates.tx;
        const ty = coordinates.ty;
        const x = tx * HISTORY_TILE_SIZE;
        const y = ty * HISTORY_TILE_SIZE;
        const width = Math.min(HISTORY_TILE_SIZE, canvas.width - x);
        const height = Math.min(HISTORY_TILE_SIZE, canvas.height - y);
        if (width > 0 && height > 0) captureTile(layer, x, y, width, height);
        if (++processed % Math.max(1, yieldEvery) === 0) await new Promise(resolve => setTimeout(resolve, 0));
      }
      if (shouldAbort?.()) {
        const error = new Error('Операция выделения отменена.');
        error.name = 'AbortError';
        throw error;
      }
    },
    captureBaseColor,
    insertLayer,
    removeLayer,
    moveLayerStackItem,
    replaceLayerStack,
    captureLayerProperty,
    getCapturedTileData(canvas, index) {
      const captured = tileBackups.get(canvas)?.get(index);
      if (captured) return captured.image;
      if (historyLayerHasSparseTiles(canvas)) {
        const coordinates = parseHistoryTileKey(index);
        if (coordinates && coverageHasTile(canvas, coordinates.tx, coordinates.ty)) {
          return canvas.baseColor ? { kind: 'solid', solidColor: canvas.baseColor.slice() } : EMPTY_HISTORY_TILE_STATE;
        }
      }
      return null;
    },
    markLayerDirty(layer, rect, options) {
      const previous = activeDocumentMutation;
      activeDocumentMutation = this;
      try { return markLayerDirty(layer, rect, options); }
      finally { activeDocumentMutation = previous; }
    },
    commit(options = {}) {
      if (settled) return;
      if (options.markRevision !== false && typeof markDocumentRevision === 'function') markDocumentRevision();
      pruneHistoryCoverageStoresForCanvases(historyCoverageStoreCleanupCanvases);
      settled = true;
      if (pendingDocumentMutationCount > 0) pendingDocumentMutationCount--;
      scheduleHistoryStorageMaintenance();
    },
    rollback,
    get settled() { return settled; },
    historyJournals,
    historyRangeJournals,
    historyCoverageDirtyRanges,
    historyCoverageBranchJournals,
    historyCoverageStoreCleanupCanvases,
    historyIndexJournals,
    historyReplacementJournals,
    layerStackJournal,
  };
  return transaction;
}

function runDocumentMutation(transaction, operation) {
  if (!transaction || transaction.settled) throw new Error('Транзакция документа недоступна.');
  const previous = activeDocumentMutation;
  activeDocumentMutation = transaction;
  try { return operation(transaction); }
  finally { activeDocumentMutation = previous; }
}

function executeDocumentMutation(regions, operation) {
  const transaction = beginDocumentMutation();
  try {
    for (const region of regions || []) transaction.captureRect(region.layer, region.rect);
    const result = runDocumentMutation(transaction, operation);
    transaction.commit();
    return result;
  } catch (err) {
    const restored = transaction.rollback();
    if (!restored) throw new Error('Операция завершилась ошибкой, а восстановление документа было неполным.', { cause: err });
    throw err;
  }
}

function withDocumentMutation(regions, operation) {
  if (activeDocumentMutation) {
    for (const region of regions || []) activeDocumentMutation.captureRect(region.layer, region.rect);
    return operation(activeDocumentMutation);
  }
  return executeDocumentMutation(regions, operation);
}

function markLayerDirty(layer, rect = null, options = {}) {
  if (!layer?.canvas || state.historyIndex < 0) return [];
  const canvas = layer.canvas, W = canvas.width, H = canvas.height;
  let x0 = 0, y0 = 0, x1 = W, y1 = H;
  if (rect) {
    const rx = Number.isFinite(rect.x) ? rect.x : 0;
    const ry = Number.isFinite(rect.y) ? rect.y : 0;
    const rw = Number.isFinite(rect.w) && rect.w > 0 ? rect.w : W;
    const rh = Number.isFinite(rect.h) && rect.h > 0 ? rect.h : H;
    x0 = Math.max(0, Math.floor(rx));
    y0 = Math.max(0, Math.floor(ry));
    x1 = Math.min(W, Math.ceil(rx + rw));
    y1 = Math.min(H, Math.ceil(ry + rh));
  }
  if (x1 <= x0 || y1 <= y0) return [];

  const tx0 = Math.floor(x0 / HISTORY_TILE_SIZE), ty0 = Math.floor(y0 / HISTORY_TILE_SIZE);
  const tx1 = Math.floor((x1 - 1) / HISTORY_TILE_SIZE), ty1 = Math.floor((y1 - 1) / HISTORY_TILE_SIZE);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Не удалось сохранить прежние пиксели для истории отмены.');

  if (historyLayerHasSparseTiles(canvas)) {
    const record = findHistoryCanvasRecordAtIndex(canvas, state.historyIndex);
    if (!record || record.layer.w !== W || record.layer.h !== H) return [];
    const pending = [];
    canvas.forEachTileInRange(x0, y0, x1, y1, tile => {
      const index = historyTileKey(tile.tx, tile.ty);
      const cache = getHistoryTileRecipients(canvas, index, W, H);
      if (!cache?.entries.length) return;
      let previous = activeDocumentMutation?.getCapturedTileData(canvas, index) || null;
      if (!previous) previous = historyTileStateForCurrent(canvas, tile.tx, tile.ty, tile.x, tile.y, tile.width, tile.height, ctx);
      pending.push({ index, previous, recipients: cache.entries.slice(), cache });
    });

    const journal = [];
    for (const item of pending) {
      for (const recipient of item.recipients) {
        const map = getEntryTileMap(recipient.entry, canvas, true);
        journal.push({ map, entry: recipient.entry, canvas, index: item.index, data: item.previous });
      }
    }
    if (journal.length && activeDocumentMutation) activeDocumentMutation.historyJournals.push(journal);
    const rangeJournals = [];
    const mutation = activeDocumentMutation;
    const mutationRangeJournalStart = mutation?.historyRangeJournals.length ?? -1;
    try {
      for (const item of pending) {
        for (const recipient of item.recipients) {
          setHistoryEntryTileValue(recipient.entry, canvas, item.index, item.previous);
        }
      }
      const currentSnapshot = state.history[state.historyIndex];
      if (currentSnapshot) {
        const dirtyRange = { tx0, ty0, tx1, ty1 };
        const rangeChange = addHistoryTileRange(record, dirtyRange, state.historyIndex, historySnapshotCoverageGeneration(currentSnapshot));
        if (rangeChange) rangeJournals.push(rangeChange);
        recordHistoryCoverageDirtyRange(mutation, canvas, dirtyRange);
      }
      if (rangeJournals.length && mutation) mutation.historyRangeJournals.push(...rangeJournals);
    } catch (err) {
      for (let index = journal.length - 1; index >= 0; index--) {
        const change = journal[index];
        try {
          deleteHistoryEntryTileValue(change.entry, change.canvas, change.index, change.data);
        } catch (_) {}
      }
      for (let index = rangeJournals.length - 1; index >= 0; index--) {
        try { rollbackHistoryTileRange(rangeJournals[index]); } catch (_) {}
      }
      if (mutation && mutationRangeJournalStart >= 0) mutation.historyRangeJournals.length = mutationRangeJournalStart;
      if (journal.length && mutation?.historyJournals[mutation.historyJournals.length - 1] === journal) mutation.historyJournals.pop();
      historyTileRecipientCache = new WeakMap();
      historyTileRebaseRecipientCache = new WeakMap();
      throw err;
    }
    const cachedTiles = historyTileRecipientCache.get(canvas);
    if (cachedTiles) {
      for (const [key, cached] of cachedTiles) {
        const coordinates = parseHistoryTileKey(key);
        if (!coordinates || coordinates.tx < tx0 || coordinates.tx > tx1 || coordinates.ty < ty0 || coordinates.ty > ty1) continue;
        cached.entries.length = 0;
        cached.scannedThrough = state.historyIndex;
      }
    }
    for (const item of pending) invalidateHistoryTileRebaseCache(canvas, item.index);
    historyTileRebaseRecipientCache = new WeakMap();
    if (options.invalidate !== false && typeof invalidateCompositeRect === 'function') invalidateCompositeRect({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    return journal;
  }

  const pending = [];
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
    const idx = historyTileKey(tx, ty);
    const cache = getHistoryTileRecipients(canvas, idx, W, H);
    if (!cache?.entries.length) continue;
    const x = tx * HISTORY_TILE_SIZE, y = ty * HISTORY_TILE_SIZE;
    const w = Math.min(HISTORY_TILE_SIZE, W - x), h = Math.min(HISTORY_TILE_SIZE, H - y);
    let data = activeDocumentMutation?.getCapturedTileData(canvas, idx) || null;
    if (!data) {
      try {
        const sparseTile = historyLayerHasSparseTiles(canvas) ? canvas.getTile(tx, ty, false) : null;
        data = sparseTile ? ctx.getImageData(x, y, w, h).data : historyLayerHasSparseTiles(canvas) ? getEmptyHistoryTileImage(w, h).data : ctx.getImageData(x, y, w, h).data;
      } catch (err) {
        throw new Error('Недостаточно памяти для безопасного сохранения истории отмены. Изменение не выполнено.', { cause: err });
      }
    }
    pending.push({ idx, recipients: cache.entries.slice(), cache, data });
  }

  const journal = [];
  for (const item of pending) {
    for (const recipient of item.recipients) {
      const map = getEntryTileMap(recipient.entry, canvas, true);
      journal.push({ map, entry: recipient.entry, canvas, index: item.idx, data: item.data });
    }
  }
  if (journal.length && activeDocumentMutation) activeDocumentMutation.historyJournals.push(journal);

  let applied = 0;
  try {
    for (const item of pending) {
      for (const recipient of item.recipients) {
        setHistoryEntryTileValue(recipient.entry, canvas, item.idx, item.data);
        applied++;
      }
    }
  } catch (err) {
    for (let i = applied - 1; i >= 0; i--) {
      const change = journal[i];
      try {
        deleteHistoryEntryTileValue(change.entry, change.canvas, change.index, change.data);
      } catch (_) {}
    }
    if (journal.length && activeDocumentMutation?.historyJournals[activeDocumentMutation.historyJournals.length - 1] === journal) activeDocumentMutation.historyJournals.pop();
    historyTileRecipientCache = new WeakMap();
    historyTileRebaseRecipientCache = new WeakMap();
    throw err;
  }

  for (const item of pending) {
    item.cache.entries.length = 0;
    item.cache.scannedThrough = state.historyIndex;
    invalidateHistoryTileRebaseCache(canvas, item.idx);
  }
  if (options.invalidate !== false && typeof invalidateCompositeRect === 'function') invalidateCompositeRect({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
  return journal;
}

function historyTileRect(layer, key) {
  const coordinates = parseHistoryTileKey(key);
  if (!coordinates || coordinates.tx >= layer.cols || coordinates.ty >= layer.rows) throw new Error('В истории обнаружен неверный индекс тайла.');
  const { tx, ty } = coordinates;
  const x = tx * HISTORY_TILE_SIZE, y = ty * HISTORY_TILE_SIZE;
  return { x, y, w: Math.min(HISTORY_TILE_SIZE, layer.w - x), h: Math.min(HISTORY_TILE_SIZE, layer.h - y) };
}

function sameBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function restoreSnapshotPixelsInPlace(targetSnapshot) {
  const plans = [];
  const planIndex = new Map();
  const layersByCanvas = new Map(targetSnapshot.layers.map(layer => [layer.canvasRef, layer]));

  const addPlan = (canvas, layer, index, targetState) => {
    const coordinates = parseHistoryTileKey(index);
    if (!coordinates || coordinates.tx >= layer.cols || coordinates.ty >= layer.rows) {
      throw new Error('В истории обнаружен неверный индекс тайла.');
    }
    const tile = historyTileRect(layer, index);
    const sparse = historyLayerHasSparseTiles(canvas);
    if (sparse && isEmptyHistoryTileData(targetState)) targetState = EMPTY_HISTORY_TILE_STATE;
    const targetPixels = historyTileStatePixels(targetState);
    if (targetState?.kind === 'solid') {
      if (!Array.isArray(targetState.solidColor) || targetState.solidColor.length !== 4 ||
          !targetState.solidColor.every(value => Number.isInteger(value) && value >= 0 && value <= 255)) {
        throw new Error('В истории обнаружен некорректный однородный тайл.');
      }
    } else if (targetState?.kind !== 'empty' && (!targetPixels || targetPixels.length !== tile.w * tile.h * 4)) {
      throw new Error('Размер данных тайла не соответствует снимку истории.');
    }
    let seenTiles = planIndex.get(canvas);
    if (!seenTiles) planIndex.set(canvas, seenTiles = new Map());
    const duplicate = seenTiles.get(index);
    if (duplicate) {
      if (!sameHistoryTileState(duplicate.targetState, targetState)) throw new Error('Конфликтующие тайлы в снимке истории.');
      return;
    }
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Не удалось получить контекст слоя для восстановления истории.');
    const tx = coordinates.tx;
    const ty = coordinates.ty;
    const oldState = historyTileStateForCurrent(canvas, tx, ty, tile.x, tile.y, tile.w, tile.h, context);
    const plan = { canvas, context, layer, index, tx, ty, tile, oldState, targetState,
      needsWrite: !sameHistoryTileState(oldState, targetState) };
    plans.push(plan);
    seenTiles.set(index, plan);
  };

  for (const [canvas, layer] of layersByCanvas) {
    if (!historyLayerHasSparseTiles(canvas) || canvas.width !== layer.w || canvas.height !== layer.h) continue;
    const targetHistoryIndex = getHistorySnapshotIndex(targetSnapshot);
    const record = targetHistoryIndex >= 0 ? findHistoryCanvasRecordAtIndex(canvas, targetHistoryIndex) : null;
    const ranges = record?.coverageStore?.ranges || [];
    if (!ranges.length) continue;
    const explicit = targetSnapshot.tiles.get(canvas);
    const baseColor = targetSnapshot.baseColors?.get(canvas) || null;
    const targetState = baseColor ? { kind: 'solid', solidColor: baseColor.slice() } : EMPTY_HISTORY_TILE_STATE;
    for (const range of ranges) {
      if (!historyRangeCoversSnapshot(range, targetHistoryIndex, targetSnapshot)) continue;
      const left = range.tx0 * HISTORY_TILE_SIZE;
      const top = range.ty0 * HISTORY_TILE_SIZE;
      const right = Math.min(layer.w, (range.tx1 + 1) * HISTORY_TILE_SIZE);
      const bottom = Math.min(layer.h, (range.ty1 + 1) * HISTORY_TILE_SIZE);
      canvas.forEachTileInRange(left, top, right, bottom, tile => {
        const index = historyTileKey(tile.tx, tile.ty);
        if (!explicit?.has(index) && historyRangeCoversTile(range, targetHistoryIndex, targetSnapshot, tile.tx, tile.ty)) {
          addPlan(canvas, layer, index, targetState);
        }
      });
    }
  }

  for (const [canvas, tiles] of targetSnapshot.tiles) {
    const layer = layersByCanvas.get(canvas);
    if (!layer || !canvas || canvas.width !== layer.w || canvas.height !== layer.h) {
      throw new Error('Размер базового холста не соответствует снимку истории.');
    }
    for (const [index, targetState] of tiles) addPlan(canvas, layer, index, targetState);
  }

  const applied = [];
  const mapChanges = [];
  const changedHistoryEntries = new Set();
  const touchedSurfaces = new Set();
  const baseColorChanges = [];
  for (const canvas of layersByCanvas.keys()) {
    if (!historyLayerHasSparseTiles(canvas)) continue;
    const nextColor = targetSnapshot.baseColors?.get(canvas) || null;
    if (sameSurfaceBaseColor(canvas.baseColor, nextColor)) continue;
    baseColorChanges.push({ canvas, previous: canvas.baseColor ? canvas.baseColor.slice() : null, next: nextColor ? nextColor.slice() : null });
  }
  try {
    for (const change of baseColorChanges) {
      change.canvas.setBaseColor(change.next, false);
      touchedSurfaces.add(change.canvas);
    }
    for (const plan of plans) {
      if (!plan.needsWrite) continue;
      applied.push(plan);
      applyHistoryTileState(plan.canvas, plan.context, plan.tx, plan.ty, plan.tile, plan.targetState, true);
      if (historyLayerHasSparseTiles(plan.canvas)) touchedSurfaces.add(plan.canvas);
    }
    for (const canvas of touchedSurfaces) canvas.touch();

    for (const plan of plans) {
      if (!plan.needsWrite) continue;
      const recipients = getHistoryTileRebaseRecipients(plan.canvas, plan.index, plan.layer.w, plan.layer.h);
      for (const recipient of recipients) {
        mapChanges.push({ entry: recipient.entry, canvas: plan.canvas, index: plan.index, value: plan.oldState });
        setHistoryEntryTileValue(recipient.entry, plan.canvas, plan.index, plan.oldState);
        changedHistoryEntries.add(recipient.entry);
      }
      markHistoryTileRebased(plan.canvas, plan.index);
    }
  } catch (err) {
    let rollbackFailed = false;
    for (let i = baseColorChanges.length - 1; i >= 0; i--) {
      const change = baseColorChanges[i];
      try { change.canvas.setBaseColor(change.previous, false); }
      catch (rollbackError) {
        rollbackFailed = true;
        console.error('Не удалось восстановить базовый цвет после ошибки истории:', rollbackError);
      }
    }
    for (let i = mapChanges.length - 1; i >= 0; i--) {
      const change = mapChanges[i];
      try {
        deleteHistoryEntryTileValue(change.entry, change.canvas, change.index, change.value);
      } catch (rollbackError) {
        rollbackFailed = true;
        console.error('Не удалось откатить индекс тайла истории:', rollbackError);
      }
    }
    for (let i = applied.length - 1; i >= 0; i--) {
      const plan = applied[i];
      try { applyHistoryTileState(plan.canvas, plan.context, plan.tx, plan.ty, plan.tile, plan.oldState); }
      catch (rollbackError) {
        rollbackFailed = true;
        console.error('Не удалось восстановить пиксели тайла после ошибки Undo/Redo:', rollbackError);
      }
    }
    for (const plan of plans) invalidateHistoryTileRebaseCache(plan.canvas, plan.index);
    if (rollbackFailed) {
      setDocumentRecoveryRequired(true);
      throw new Error('Не удалось полностью откатить неудачное восстановление истории. Перезагрузите проект после сохранения доступных данных.', { cause: err });
    }
    throw err;
  }
}

function historyBaseColorsForLayout(layers, layoutRef) {
  if (cachedHistoryBaseColors && cachedHistoryBaseColorsLayout === layoutRef &&
      cachedHistoryBaseColorsEpoch === historyBaseColorEpoch) return cachedHistoryBaseColors;

  const previous = state.history?.[state.historyIndex];
  let baseColors = null;
  if (layoutRef.parent && previous?.layoutRef === layoutRef.parent &&
      previous.baseColorEpoch === historyBaseColorEpoch && previous.baseColors instanceof Map) {
    const change = layoutRef.change;
    if (change.kind === 'move' || change.kind === 'replace') {
      baseColors = previous.baseColors;
    } else if (change.kind === 'insert') {
      const canvas = change.descriptor.canvasRef;
      if (historyLayerHasSparseTiles(canvas) && canvas.baseColor) {
        baseColors = new Map(previous.baseColors);
        baseColors.set(canvas, canvas.baseColor.slice());
      } else baseColors = previous.baseColors;
    } else if (change.kind === 'remove') {
      const canvas = change.descriptor.canvasRef;
      if (previous.baseColors.has(canvas)) {
        baseColors = new Map(previous.baseColors);
        baseColors.delete(canvas);
      } else baseColors = previous.baseColors;
    }
  }
  if (!baseColors) {
    baseColors = new Map();
    for (const layer of layers) {
      if (historyLayerHasSparseTiles(layer.canvas) && layer.canvas.baseColor) {
        baseColors.set(layer.canvas, layer.canvas.baseColor.slice());
      }
    }
  }

  cachedHistoryBaseColorsLayout = layoutRef;
  cachedHistoryBaseColorsEpoch = historyBaseColorEpoch;
  cachedHistoryBaseColors = baseColors;
  return baseColors;
}

function documentSnapshot(layers, canvasW, canvasH, activeLayerIndex, selection = null, floating = null, viewCompensationX = state.historyViewCompensationX ?? 0, viewCompensationY = state.historyViewCompensationY ?? 0, layoutChange = null) {
  const layoutRef = getLayerLayout(layers, layoutChange);
  const baseColors = historyBaseColorsForLayout(layers, layoutRef);
  const snapshot = {
    id: nextSnapshotId++,
    coverageGeneration: 0,
    layoutRef, baseColors, baseColorEpoch: historyBaseColorEpoch,
    tiles: new Map(), activeLayerIndex, canvasW, canvasH,
    viewCompensationX: Number.isFinite(viewCompensationX) ? viewCompensationX : 0,
    viewCompensationY: Number.isFinite(viewCompensationY) ? viewCompensationY : 0,
    selection: selection ? (selection.type === 'mask'
      ? { type: 'mask', data: selection.data, sparse: selection.sparse === true, full: selection.full === true, tiles: selection.tiles, packed: selection.packed === true, w: selection.w, h: selection.h, count: selection.count, bounds: selection.bounds ? { ...selection.bounds } : null }
      : { type: 'rect', x: selection.x, y: selection.y, w: selection.w, h: selection.h }) : null,
    floating: floating ? {
      canvas: floating.canvas, x: floating.x, y: floating.y, w: floating.w, h: floating.h,
      angle: floating.angle || 0, layerIndex: floating.layerIndex,
      mask: floating.mask ? { data: floating.mask.data, sparse: floating.mask.sparse === true, full: floating.mask.full === true, tiles: floating.mask.tiles, packed: floating.mask.packed === true, w: floating.mask.w, h: floating.mask.h, count: floating.mask.count, bounds: floating.mask.bounds ? { ...floating.mask.bounds } : null } : null,
    } : null,
  };
  Object.defineProperty(snapshot, 'layers', {
    enumerable: true,
    get() { return materializeHistoryLayerLayout(layoutRef); },
  });
  return snapshot;
}

const snapshot = layoutChange => documentSnapshot(state.layers, state.canvasW, state.canvasH, state.activeLayerIndex, state.selection, state.floating,
  state.historyViewCompensationX ?? 0, state.historyViewCompensationY ?? 0, layoutChange);

function updateHistoryButtons() {
  const undoButton = $('[data-act="undo"]');
  const redoButton = $('[data-act="redo"]');
  const unavailable = Boolean(savingProject || documentRecoveryRequired || historyRestorePending);
  const undoDisabled = unavailable || state.historyIndex <= 0;
  const redoDisabled = unavailable || state.historyIndex >= state.history.length - 1;
  undoButton.classList.toggle('disabled', undoDisabled);
  redoButton.classList.toggle('disabled', redoDisabled);
  undoButton.setAttribute('aria-disabled', String(undoDisabled));
  redoButton.setAttribute('aria-disabled', String(redoDisabled));
  undoButton.setAttribute('aria-busy', String(historyRestorePending));
  redoButton.setAttribute('aria-busy', String(historyRestorePending));
}

function prepareHistoryIndexAppend(entry, historyIndex) {
  const layoutRef = entry.layoutRef;
  const existingRange = historyLayoutRanges.get(layoutRef);
  if (existingRange && existingRange.end === historyIndex - 1 &&
      state.history[state.historyIndex]?.layoutRef === layoutRef) {
    return { type: 'extend', range: existingRange, oldEnd: existingRange.end, applied: false };
  }
  const previousLayout = state.history[state.historyIndex]?.layoutRef || null;
  const change = layoutRef.change || { kind: 'reset' };
  const reset = !previousLayout || layoutRef.parent !== previousLayout || change.kind === 'reset';
  const removals = reset
    ? [...activeHistoryCanvasRecords.keys()].map(canvas => ({ canvas }))
    : change.removed || [];
  const additions = reset
    ? (change.kind === 'reset' ? change.layers : materializeHistoryLayerLayout(layoutRef))
    : change.added || [];
  return {
    type: 'new',
    range: { layout: layoutRef, start: historyIndex, end: historyIndex },
    layoutRef,
    removals,
    additions,
    closedChanges: [],
    addedChanges: [],
    snapshotId: entry.id,
    applied: false,
  };
}

function applyHistoryIndexAppend(journal, historyIndex) {
  historyLayoutRanges.set(journal.layoutRef, journal.range);
  for (const item of journal.removals) {
    const canvas = item.canvas || item.canvasRef;
    const closed = closeHistoryCanvasRecord(activeHistoryCanvasRecords, canvas, historyIndex - 1);
    if (closed) journal.closedChanges.push(closed);
  }
  for (const descriptor of journal.additions) {
    const added = addHistoryCanvasRecord(historyCanvasIndex, activeHistoryCanvasRecords, descriptor, historyIndex, journal.layoutRef, journal.snapshotId);
    if (added) journal.addedChanges.push(added);
  }
}

function rollbackHistoryIndexAppend(journal) {
  if (!journal?.applied) return;
  if (journal.type === 'extend') {
    if (journal.range.end > journal.oldEnd) journal.range.end = journal.oldEnd;
    return;
  }
  historyLayoutRanges.delete(journal.layoutRef);
  for (let i = journal.addedChanges.length - 1; i >= 0; i--) {
    const change = journal.addedChanges[i];
    if (activeHistoryCanvasRecords.get(change.canvas) === change.record) activeHistoryCanvasRecords.delete(change.canvas);
    if (change.records[change.records.length - 1] === change.record) change.records.pop();
    if (change.created && change.records.length === 0 && historyCanvasIndex.get(change.canvas) === change.records) {
      historyCanvasIndex.delete(change.canvas);
    }
    if (change.record.coverageStore?.ranges.length === 0) {
      const stores = historyCoverageStores.get(change.canvas);
      if (stores?.get(change.record.startId) === change.record.coverageStore) stores.delete(change.record.startId);
    }
  }
  for (let i = journal.closedChanges.length - 1; i >= 0; i--) {
    const change = journal.closedChanges[i];
    change.record.range.end = change.previousEnd;
    activeHistoryCanvasRecords.set(change.canvas, change.record);
  }
}

function pushPreparedHistory(nextSnapshot) {
  const nextHistoryIndex = state.historyIndex + 1;
  const branching = state.historyIndex < state.history.length - 1;
  if (branching) {
    const cleanupCanvases = new Set(historyCanvasIndex.keys());
    const nextHistory = state.history.slice(0, nextHistoryIndex);
    nextHistory.push(nextSnapshot);
    const rebuilt = buildHistoryCanvasIndex(nextHistory);
    for (const canvas of rebuilt.index.keys()) cleanupCanvases.add(canvas);
    const branchClip = prepareHistoryCoverageBranchClip(state.historyIndex, state.history[state.historyIndex]);
    if (branchClip) {
      if (activeDocumentMutation) activeDocumentMutation.historyCoverageBranchJournals.push(branchClip);
      applyHistoryCoverageBranchClip(branchClip);
    }
    state.history = nextHistory;
    state.historyIndex = nextHistory.length - 1;
    historyCanvasIndex = rebuilt.index;
    historyLayoutRanges = rebuilt.ranges;
    activeHistoryCanvasRecords = rebuilt.active;
    historySnapshotIndexCache = rebuilt.snapshotIndices;
    historyTileRecipientCache = new WeakMap();
    scheduleHistoryCoverageStorePrune(cleanupCanvases);
  } else {
    const oldLength = state.history.length;
    const oldIndex = state.historyIndex;
    const journal = prepareHistoryIndexAppend(nextSnapshot, nextHistoryIndex);
    if (activeDocumentMutation) activeDocumentMutation.historyIndexJournals.push(journal);
    try {
      journal.applied = true;
      if (journal.type === 'extend') {
        journal.range.end = nextHistoryIndex;
      } else {
        applyHistoryIndexAppend(journal, nextHistoryIndex);
      }
      state.history.push(nextSnapshot);
      historySnapshotIndexCache.set(nextSnapshot, nextHistoryIndex);
      state.historyIndex = nextHistoryIndex;
    } catch (err) {
      try { state.history.length = oldLength; } catch (_) {}
      state.historyIndex = oldIndex;
      rollbackHistoryIndexAppend(journal);
      if (activeDocumentMutation?.historyIndexJournals[activeDocumentMutation.historyIndexJournals.length - 1] === journal) activeDocumentMutation.historyIndexJournals.pop();
      historyTileRecipientCache = new WeakMap();
      historyTileRebaseRecipientCache = new WeakMap();
      throw err;
    }
  }
  historyTileRebaseRecipientCache = new WeakMap();
  syncHistoryLayerLayoutCache();
  if (typeof markDocumentRevision === 'function') markDocumentRevision();
  invalidateFill();
  scheduleHistoryStorageMaintenance();
  try { updateHistoryButtons(); } catch (err) { console.error('Не удалось обновить кнопки истории:', err); }
  try { renderBase(); } catch (err) { console.error('Не удалось обновить отображение документа:', err); }
}

function pushHistory(layoutChange = null) {
  pushPreparedHistory(snapshot(layoutChange));
}

function replaceTopHistory(options = {}) {
  if (state.historyIndex < 0) return pushHistory();
  const history = state.history;
  const index = state.historyIndex;
  const previous = history[index];
  const nextSnapshot = snapshot();
  nextSnapshot.coverageGeneration = historySnapshotCoverageGeneration(previous) +
    (options.preservePixelCoverage === true ? 0 : 1);
  if (activeDocumentMutation) activeDocumentMutation.historyReplacementJournals.push({ history, index, previous, next: nextSnapshot });
  history[index] = nextSnapshot;
  const coverageHoleJournals = [];
  let cleanupCanvases = null;
  try {
    if (nextSnapshot.layoutRef !== previous?.layoutRef) {
      cleanupCanvases = new Set(historyCanvasIndex.keys());
      const rebuilt = buildHistoryCanvasIndex(history);
      for (const canvas of rebuilt.index.keys()) cleanupCanvases.add(canvas);
      historyCanvasIndex = rebuilt.index;
      historyLayoutRanges = rebuilt.ranges;
      activeHistoryCanvasRecords = rebuilt.active;
    }
    if (options.preservePixelCoverage !== true) {
      const dirtyRanges = activeDocumentMutation?.historyCoverageDirtyRanges;
      if (dirtyRanges?.size) {
        for (const [canvas, ranges] of dirtyRanges) {
          const record = findHistoryCanvasRecordAtIndex(canvas, index);
          if (!record) continue;
          for (const range of ranges.values()) coverageHoleJournals.push(...addHistoryCoverageHole(record, range, index));
        }
      } else {
        const seenStores = new Set();
        for (const records of historyCanvasIndex.values()) {
          for (const record of records) {
            if (record.range.start > index || record.range.end < index || !record.coverageStore || seenStores.has(record.coverageStore)) continue;
            seenStores.add(record.coverageStore);
            for (const range of record.coverageStore.ranges) {
              if (range.endIndex >= index) {
                const next = { tx0: range.tx0, ty0: range.ty0, tx1: range.tx1, ty1: range.ty1 };
                coverageHoleJournals.push(...addHistoryCoverageHole(record, next, index));
              }
            }
          }
        }
      }
    }
  } catch (err) {
    for (let holeIndex = coverageHoleJournals.length - 1; holeIndex >= 0; holeIndex--) {
      try { rollbackHistoryCoverageHole(coverageHoleJournals[holeIndex]); } catch (_) {}
    }
    history[index] = previous;
    if (activeDocumentMutation?.historyReplacementJournals[activeDocumentMutation.historyReplacementJournals.length - 1]?.next === nextSnapshot) activeDocumentMutation.historyReplacementJournals.pop();
    throw err;
  }
  if (cleanupCanvases) scheduleHistoryCoverageStorePrune(cleanupCanvases);
  if (coverageHoleJournals.length && activeDocumentMutation) activeDocumentMutation.historyRangeJournals.push(...coverageHoleJournals.map(change => ({ ...change, mode: 'hole' })));
  historySnapshotIndexCache.set(nextSnapshot, index);
  historyTileRecipientCache = new WeakMap();
  historyTileRebaseRecipientCache = new WeakMap();
  syncHistoryLayerLayoutCache();
  if (typeof markDocumentRevision === 'function') markDocumentRevision();
  scheduleHistoryStorageMaintenance();
  try { updateHistoryButtons(); } catch (err) { console.error('Не удалось обновить кнопки истории:', err); }
}

function refreshHistoryRestoreUI() {
  const failures = [];
  const tasks = [
    ['списка слоёв', () => updateLayerList({ revealActive: true })],
    ['информации документа', updateInfo],
    ['кнопок истории', updateHistoryButtons],
    ['отображения холста', renderBase],
  ];
  for (const [label, task] of tasks) {
    try { task(); }
    catch (error) {
      failures.push({ label, error });
      console.error(`Не удалось обновить ${label} после восстановления истории:`, error);
    }
  }
  if (failures.length) {
    try { showOperationError('Документ восстановлен, но интерфейс обновился не полностью. Повторите действие или обновите отображение.'); }
    catch (error) { console.error('Не удалось сообщить об ошибке обновления интерфейса истории:', error); }
  }
}

function restoreSnapshot(s, targetHistoryIndex = null) {
  try {
    const layers = s.layers.map(l => ({ name: l.name, visible: layerVisibilityForCanvas(l.canvasRef, true), canvas: l.canvasRef }));
    const selection = s.selection ? { ...s.selection, bounds: s.selection.bounds ? { ...s.selection.bounds } : null } : null;
    const floating = s.floating ? { ...s.floating,
      mask: s.floating.mask ? { ...s.floating.mask, bounds: s.floating.mask.bounds ? { ...s.floating.mask.bounds } : null } : null
    } : null;
    restoreSnapshotPixelsInPlace(s);
    const targetCompensationX = Number.isFinite(s.viewCompensationX) ? s.viewCompensationX : 0;
    const targetCompensationY = Number.isFinite(s.viewCompensationY) ? s.viewCompensationY : 0;
    const currentCompensationX = Number.isFinite(state.historyViewCompensationX) ? state.historyViewCompensationX : 0;
    const currentCompensationY = Number.isFinite(state.historyViewCompensationY) ? state.historyViewCompensationY : 0;
    const viewScale = Number.isFinite(state.view?.scale) && state.view.scale > 0 ? state.view.scale : 1;
    state.view.x += (targetCompensationX - currentCompensationX) * viewScale;
    state.view.y += (targetCompensationY - currentCompensationY) * viewScale;
    Object.assign(state, {
      canvasW: s.canvasW, canvasH: s.canvasH,
      activeLayerIndex: clamp(s.activeLayerIndex, 0, Math.max(0, layers.length - 1)),
      layers, selection, floating,
      historyViewCompensationX: targetCompensationX,
      historyViewCompensationY: targetCompensationY,
      ...(Number.isSafeInteger(targetHistoryIndex) ? { historyIndex: targetHistoryIndex } : {}),
      lastFill: null, lastWand: null,
    });
    syncHistoryLayerLayoutCache();
  } catch (err) {
    console.error('Не удалось восстановить состояние истории:', err);
    try { showOperationError('Не удалось восстановить состояние истории. Предыдущая версия документа сохранена, если браузер смог завершить откат тайлов.'); }
    catch (reportError) { console.error('Не удалось сообщить об ошибке восстановления истории:', reportError); }
    return false;
  }
  historyTileRecipientCache = new WeakMap();
  if (typeof markDocumentRevision === 'function') markDocumentRevision();
  try { invalidateMaskCaches(); } catch (err) { console.error('Не удалось очистить кэш масок после восстановления истории:', err); }
  try { invalidateComposite(); } catch (err) { console.error('Не удалось очистить кэш композиции после восстановления истории:', err); }
  refreshHistoryRestoreUI();
  return true;
}

function restoreHistoryEntry(targetEntry, targetIndex, sourceIndex) {
  if (!targetEntry) return false;
  if (!historySnapshotHasStoredPayloads(targetEntry)) return restoreSnapshot(targetEntry, targetIndex);
  if (historyRestorePending) return false;
  const historyRef = state.history;
  historyRestorePending = true;
  updateHistoryButtons();
  return ensureHistorySnapshotResident(targetEntry).then(() => {
    if (state.history !== historyRef || state.historyIndex !== sourceIndex || state.history[targetIndex] !== targetEntry) return false;
    return restoreSnapshot(targetEntry, targetIndex);
  }).catch(error => {
    console.error('Не удалось загрузить данные истории из локального хранилища:', error);
    try { showOperationError('Не удалось загрузить сохранённые данные истории. Текущее состояние документа не изменено; повторите Undo/Redo после восстановления доступа к хранилищу.'); }
    catch (reportError) { console.error('Не удалось сообщить об ошибке чтения истории:', reportError); }
    return false;
  }).finally(() => {
    historyRestorePending = false;
    updateHistoryButtons();
    scheduleHistorySpill();
  });
}

const undo = () => {
  if (documentRecoveryRequired) { showOperationError('Документ требует восстановления. Сохраните доступную версию проекта и перезагрузите редактор.'); return; }
  if (savingProject || hasActiveDocumentGesture() || state.historyIndex <= 0) return;
  if (state.textField && rasterizeTextField(state.textField, true) === false) return;
  const sourceIndex = state.historyIndex;
  const targetIndex = sourceIndex - 1;
  return restoreHistoryEntry(state.history[targetIndex], targetIndex, sourceIndex);
};

const redo = () => {
  if (documentRecoveryRequired) { showOperationError('Документ требует восстановления. Сохраните доступную версию проекта и перезагрузите редактор.'); return; }
  if (savingProject || hasActiveDocumentGesture() || state.historyIndex >= state.history.length - 1) return;
  if (state.textField && rasterizeTextField(state.textField, true) === false) return;
  const sourceIndex = state.historyIndex;
  const targetIndex = sourceIndex + 1;
  return restoreHistoryEntry(state.history[targetIndex], targetIndex, sourceIndex);
};

function removeTextFieldDOM() {
  const tf = state.textField;
  if (!tf) return;
  removeTFHandles(tf);
  tf.previewEl?.remove();
  tf.el.remove();
  state.textField = null;
}

function commitInteraction(options = {}) {
  const allowDuringProjectSave = options?.allowDuringProjectSave === true;
  if ((savingProject && !allowDuringProjectSave) || hasActiveDocumentGesture()) return false;
  const finish = () => {
    if (state.floating && commitFloating() === false) return false;
    return true;
  };
  if (state.textField) return runAfterTextCommit(rasterizeTextField(state.textField, false), finish);
  return finish();
}
