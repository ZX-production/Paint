'use strict';

let projectSaveSurfaceGuard = null;

function noteProjectSaveSurfaceMutation(surface) {
  if (projectSaveSurfaceGuard?.has(surface)) markDocumentRevision();
}

function showOperationError(message) {
  window.alert(message);
}

function withDocumentTransaction(operation) {
  return withDocumentMutation([], operation);
}

function canvasToBlob(canvas, type = 'image/png') {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Не удалось закодировать слой.')), type);
    } catch (err) { reject(err); }
  });
}

async function waitForProjectSaveGestures(signal) {
  while (hasActiveDocumentGesture()) {
    throwIfDocumentSaveCancelled(signal);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, 16);
      const onAbort = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(signal.reason || createDocumentSaveCancelledError());
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
  }
  throwIfDocumentSaveCancelled(signal);
}

async function createProjectSnapshotLayerSurface(source, changedRects, signal) {
  if (!source || !Number.isSafeInteger(source.width) || !Number.isSafeInteger(source.height)) {
    throw new TypeError('Не удалось определить размеры слоя для снимка проекта.');
  }

  const snapshot = createLayerSurface(source.width, source.height);
  const sparseSource = layerSurfaceIs(source) ? source : null;
  try {
    if (sparseSource) {
      snapshot.baseColor = sparseSource.baseColor ? sparseSource.baseColor.slice() : null;
      const sourceEntries = await collectProjectTileEntries(sparseSource, signal);
      for (const tile of sourceEntries) {
        throwIfDocumentSaveCancelled(signal);
        snapshot.tiles.set(tile.key, tile);
        let row = snapshot.tilesByRow.get(tile.ty);
        if (!row) snapshot.tilesByRow.set(tile.ty, row = new Map());
        row.set(tile.tx, tile);
      }
      snapshot._tileEntriesCache = sourceEntries;

      const detachedKeys = new Set();
      for (const rect of changedRects) {
        throwIfDocumentSaveCancelled(signal);
        const range = sparseSource.tileRange(rect.x, rect.y, rect.x + rect.w, rect.y + rect.h);
        if (!range) continue;
        for (let ty = range.ty0; ty <= range.ty1; ty++) {
          for (let tx = range.tx0; tx <= range.tx1; tx++) {
            throwIfDocumentSaveCancelled(signal);
            const key = layerTileKey(tx, ty);
            if (detachedKeys.has(key)) continue;
            const sourceTile = sparseSource.getTile(tx, ty, false);
            if (!sourceTile) continue;
            const detachedTile = createLayerTile(
              sourceTile.tx,
              sourceTile.ty,
              sourceTile.x,
              sourceTile.y,
              sourceTile.width,
              sourceTile.height,
              sourceTile.solidColor,
            );
            if (sourceTile._canvas) {
              const canvas = newPixelCanvas(sourceTile.width, sourceTile.height);
              const context = canvas.getContext('2d');
              if (!context) throw new Error('Не удалось скопировать тайл для снимка проекта.');
              context.drawImage(sourceTile._canvas, 0, 0);
              detachedTile._canvas = canvas;
              detachedTile.solidColor = null;
            }
            snapshot.tiles.set(key, detachedTile);
            const row = snapshot.tilesByRow.get(ty);
            row.set(tx, detachedTile);
            row._orderedTiles = null;
            detachedKeys.add(key);
          }
        }
      }
      if (detachedKeys.size) snapshot._tileEntriesCache = null;
    } else {
      const context = snapshot.getContext('2d');
      if (!context) throw new Error('Не удалось создать поверхность слоя для снимка проекта.');
      context.drawImage(source, 0, 0);
    }

    return Object.freeze({
      surface: snapshot,
      dispose() {
        for (const [key, tile] of snapshot.tiles) {
          if (sparseSource?.tiles.get(key) === tile) continue;
          if (tile._canvas) {
            try { tile._canvas.width = 1; tile._canvas.height = 1; } catch (_) {}
            tile._canvas = null;
          }
          tile.solidColor = null;
        }
        snapshot.tiles.clear();
        snapshot.tilesByRow.clear();
        snapshot._tileEntriesCache = null;
        snapshot.baseColor = null;
      },
    });
  } catch (error) {
    for (const [key, tile] of snapshot.tiles) {
      if (sparseSource?.tiles.get(key) === tile) continue;
      if (tile._canvas) {
        try { tile._canvas.width = 1; tile._canvas.height = 1; } catch (_) {}
        tile._canvas = null;
      }
    }
    snapshot.tiles.clear();
    snapshot.tilesByRow.clear();
    snapshot._tileEntriesCache = null;
    snapshot.baseColor = null;
    throw error;
  }
}

function releaseProjectTextRender(rendered) {
  const canvas = rendered?.canvas;
  if (!canvas) return;
  try { canvas.width = 1; canvas.height = 1; } catch (_) {}
}

function retainOrderedProjectTileEntries(surface, tileMap, total, entries) {
  const ordered = Object.freeze(entries);
  if (!layerSurfaceIs(surface) || surface.tiles !== tileMap || tileMap.size !== total) return ordered;
  // This is a derived index only. Cache it only while every collected entry
  // is still the exact tile object held by the surface's map.
  for (const tile of ordered) {
    if (tileMap.get(tile.key) !== tile) return ordered;
  }
  if (!Array.isArray(surface._tileEntriesCache)) surface._tileEntriesCache = ordered;
  return ordered;
}

function estimateProjectTileSortOperations(length) {
  return length < 2 ? 0 : length * Math.ceil(Math.log2(length));
}

function reportProjectTileSortProgress(progress, onProgress) {
  onProgress?.({
    stage: 'sort',
    completed: progress.completed,
    total: progress.total,
    value: progress.total ? progress.completed / progress.total : 1,
  });
}

async function mergeSortProjectTileEntriesAsync(entries, compare, progress, signal, onProgress) {
  if (entries.length < 2) return entries;
  let source = entries;
  let target = new Array(entries.length);
  for (let width = 1; width < source.length; width *= 2) {
    for (let start = 0; start < source.length; start += width * 2) {
      const middle = Math.min(start + width, source.length);
      const end = Math.min(start + width * 2, source.length);
      let left = start;
      let right = middle;
      let output = start;
      while (left < middle && right < end) {
        if (compare(source[left], source[right]) <= 0) target[output++] = source[left++];
        else target[output++] = source[right++];
        progress.completed++;
        if (progress.completed % 8192 === 0) {
          reportProjectTileSortProgress(progress, onProgress);
          await new Promise(resolve => setTimeout(resolve, 0));
          throwIfDocumentSaveCancelled(signal);
        }
      }
      while (left < middle) {
        target[output++] = source[left++];
        progress.completed++;
        if (progress.completed % 8192 === 0) {
          reportProjectTileSortProgress(progress, onProgress);
          await new Promise(resolve => setTimeout(resolve, 0));
          throwIfDocumentSaveCancelled(signal);
        }
      }
      while (right < end) {
        target[output++] = source[right++];
        progress.completed++;
        if (progress.completed % 8192 === 0) {
          reportProjectTileSortProgress(progress, onProgress);
          await new Promise(resolve => setTimeout(resolve, 0));
          throwIfDocumentSaveCancelled(signal);
        }
      }
    }
    [source, target] = [target, source];
  }
  return source;
}

async function collectProjectTileRows(surface, tileMap, total, signal, onProgress) {
  const rowMap = surface?.tilesByRow;
  if (!(rowMap instanceof Map)) return null;

  const rows = [];
  let collected = 0;
  let previousTy = -1;
  let rowsNeedSort = false;

  for (const [ty, row] of rowMap) {
    if (!Number.isSafeInteger(ty) || ty < 0 || !(row instanceof Map) || row.size === 0) return null;
    if (ty <= previousTy) rowsNeedSort = true;
    previousTy = ty;

    const cachedEntries = row._orderedTiles;
    const useCachedEntries = Array.isArray(cachedEntries) && cachedEntries.length === row.size;
    const entries = useCachedEntries ? cachedEntries : [];
    let previousTx = -1;
    let entriesNeedSort = false;

    const inspectTile = (tx, tile) => {
      if (!Number.isSafeInteger(tx) || tx < 0 || !tile ||
          tile.tx !== tx || tile.ty !== ty ||
          tileMap.get(layerTileKey(tx, ty)) !== tile) {
        return false;
      }
      if (tx <= previousTx) entriesNeedSort = true;
      previousTx = tx;
      collected++;
      return true;
    };

    if (useCachedEntries) {
      for (const tile of entries) {
        throwIfDocumentSaveCancelled(signal);
        if (!tile || !inspectTile(tile.tx, tile) || entriesNeedSort) return null;
        if (row.get(tile.tx) !== tile) return null;
        if (collected % 512 === 0) {
          onProgress?.({ stage: 'collect', completed: collected, total });
          await new Promise(resolve => setTimeout(resolve, 0));
          throwIfDocumentSaveCancelled(signal);
        }
      }
    } else {
      for (const [tx, tile] of row) {
        throwIfDocumentSaveCancelled(signal);
        if (!inspectTile(tx, tile)) return null;
        entries.push(tile);
        if (collected % 512 === 0) {
          onProgress?.({ stage: 'collect', completed: collected, total });
          await new Promise(resolve => setTimeout(resolve, 0));
          throwIfDocumentSaveCancelled(signal);
        }
      }
    }

    rows.push({ ty, row, entries, needsSort: !useCachedEntries && entriesNeedSort });
  }

  if (collected !== total || tileMap.size !== total) return null;
  return { rows, rowMap, rowsNeedSort };
}

async function collectProjectTileEntries(surface, signal, onProgress = null) {
  const cached = surface?._tileEntriesCache;
  if (Array.isArray(cached)) return cached;
  const tileMap = surface?.tiles;
  if (!(tileMap instanceof Map)) return surface.tileEntries();

  const total = tileMap.size;
  const rowIndex = await collectProjectTileRows(surface, tileMap, total, signal, onProgress);
  if (rowIndex) {
    let estimatedSortOperations = rowIndex.rowsNeedSort
      ? estimateProjectTileSortOperations(rowIndex.rows.length)
      : 0;
    for (const row of rowIndex.rows) {
      if (row.needsSort) estimatedSortOperations += estimateProjectTileSortOperations(row.entries.length);
    }

    const progress = { completed: 0, total: estimatedSortOperations };
    if (estimatedSortOperations) {
      reportProjectTileSortProgress(progress, onProgress);
      await new Promise(resolve => setTimeout(resolve, 0));
      throwIfDocumentSaveCancelled(signal);
    }

    let orderedRows = rowIndex.rows;
    if (rowIndex.rowsNeedSort) {
      orderedRows = await mergeSortProjectTileEntriesAsync(
        orderedRows,
        (first, second) => first.ty - second.ty,
        progress,
        signal,
        onProgress,
      );
    }

    const entries = new Array(total);
    let output = 0;
    let previousTy = -1;
    let previousTx = -1;
    for (const row of orderedRows) {
      if (row.needsSort) {
        row.entries = await mergeSortProjectTileEntriesAsync(
          row.entries,
          (first, second) => first.tx - second.tx,
          progress,
          signal,
          onProgress,
        );
      }
      for (const tile of row.entries) {
        throwIfDocumentSaveCancelled(signal);
        if (tileMap.get(layerTileKey(tile.tx, tile.ty)) !== tile ||
            tile.ty !== row.ty || row.row.get(tile.tx) !== tile ||
            tile.ty < previousTy || (tile.ty === previousTy && tile.tx <= previousTx)) {
          throw createSaveOperationError('DOCUMENT_CHANGED_DURING_SAVE', 'Список тайлов изменился во время подготовки проекта.');
        }
        entries[output++] = tile;
        previousTy = tile.ty;
        previousTx = tile.tx;
        if (output % 8192 === 0) {
          await new Promise(resolve => setTimeout(resolve, 0));
          throwIfDocumentSaveCancelled(signal);
        }
      }
    }

    // Publish row caches only after all cooperative yields and consistency checks.
    if (output !== total || tileMap.size !== total || surface.tilesByRow !== rowIndex.rowMap) {
      throw createSaveOperationError('DOCUMENT_CHANGED_DURING_SAVE', 'Список тайлов изменился во время подготовки проекта.');
    }
    for (const row of orderedRows) {
      if (rowIndex.rowMap.get(row.ty) !== row.row || row.row.size !== row.entries.length) {
        throw createSaveOperationError('DOCUMENT_CHANGED_DURING_SAVE', 'Список тайлов изменился во время подготовки проекта.');
      }
      for (const tile of row.entries) {
        if (row.row.get(tile.tx) !== tile || tileMap.get(layerTileKey(tile.tx, tile.ty)) !== tile) {
          throw createSaveOperationError('DOCUMENT_CHANGED_DURING_SAVE', 'Список тайлов изменился во время подготовки проекта.');
        }
      }
      row.row._orderedTiles = row.entries;
    }
    return retainOrderedProjectTileEntries(surface, tileMap, total, entries);
  }

  // Compatibility path for surfaces without a trustworthy row index, and for
  // callers/tests that construct a sparse tile map directly.
  const entries = [];
  let collected = 0;
  for (const tile of tileMap.values()) {
    throwIfDocumentSaveCancelled(signal);
    entries.push(tile);
    collected++;
    if (collected % 512 === 0) {
      onProgress?.({ stage: 'collect', completed: collected, total });
      await new Promise(resolve => setTimeout(resolve, 0));
      throwIfDocumentSaveCancelled(signal);
    }
  }
  if (collected !== total || tileMap.size !== total) {
    throw createSaveOperationError('DOCUMENT_CHANGED_DURING_SAVE', 'Список тайлов изменился во время подготовки проекта.');
  }
  if (entries.length < 2) return retainOrderedProjectTileEntries(surface, tileMap, total, entries);

  const estimatedSortOperations = estimateProjectTileSortOperations(entries.length);
  const progress = { completed: 0, total: estimatedSortOperations };
  reportProjectTileSortProgress(progress, onProgress);
  await new Promise(resolve => setTimeout(resolve, 0));
  throwIfDocumentSaveCancelled(signal);
  const ordered = await mergeSortProjectTileEntriesAsync(
    entries,
    (first, second) => first.ty - second.ty || first.tx - second.tx,
    progress,
    signal,
    onProgress,
  );
  throwIfDocumentSaveCancelled(signal);
  if (tileMap.size !== total) {
    throw createSaveOperationError('DOCUMENT_CHANGED_DURING_SAVE', 'Список тайлов изменился во время подготовки проекта.');
  }
  return retainOrderedProjectTileEntries(surface, tileMap, total, ordered);
}

function createDownloadSaveSink(filename, mimeType) {
  if (typeof filename !== 'string' || !filename.trim() ||
      typeof mimeType !== 'string' || !mimeType.trim()) {
    throw new TypeError('Для скачивания требуется имя файла и MIME-тип.');
  }

  let state = 'open';
  let chunks = [];
  let closePromise = null;
  let abortPromise = null;

  return Object.freeze({
    async write(chunk) {
      if (state !== 'open') {
        throw new DOMException('Поток скачивания больше не принимает данные.', 'InvalidStateError');
      }
      if (chunk instanceof Blob) chunks.push(chunk);
      else if (chunk instanceof Uint8Array) chunks.push(chunk.slice());
      else throw new TypeError('Поток скачивания принимает только Blob и Uint8Array.');
    },
    close() {
      if (closePromise) return closePromise;
      if (state !== 'open') {
        return Promise.reject(new DOMException('Поток скачивания уже завершён.', 'InvalidStateError'));
      }
      state = 'closing';
      closePromise = (async () => {
        let objectUrl = null;
        let anchor = null;
        try {
          const blob = new Blob(chunks, { type: mimeType });
          chunks.length = 0;
          objectUrl = URL.createObjectURL(blob);
          anchor = document.createElement('a');
          anchor.href = objectUrl;
          anchor.download = filename;
          anchor.rel = 'noopener';
          anchor.setAttribute('aria-hidden', 'true');
          anchor.tabIndex = -1;
          anchor.style.position = 'fixed';
          anchor.style.left = '-10000px';
          anchor.style.width = '1px';
          anchor.style.height = '1px';
          anchor.style.opacity = '0';
          document.body.appendChild(anchor);
          anchor.click();
          state = 'closed';
          try {
            window.setTimeout(() => {
              try { URL.revokeObjectURL(objectUrl); } catch (_) {}
            }, 60000);
          } catch (_) {}
        } catch (error) {
          state = 'failed';
          if (objectUrl) {
            try { URL.revokeObjectURL(objectUrl); } catch (_) {}
          }
          throw createSaveOperationError(
            'SAVE_FILE_FINALIZE_FAILED',
            'Не удалось подготовить скачивание файла.',
            error,
          );
        } finally {
          anchor?.remove();
          chunks.length = 0;
        }
      })();
      return closePromise;
    },
    abort() {
      if (state === 'closed' || state === 'closing') {
        return closePromise ? closePromise.then(() => undefined, () => undefined) : Promise.resolve();
      }
      if (state === 'aborted' || state === 'aborting') return abortPromise || Promise.resolve();
      if (state === 'failed') return Promise.resolve();
      state = 'aborting';
      abortPromise = Promise.resolve().then(() => {
        chunks.length = 0;
        state = 'aborted';
      });
      return abortPromise;
    },
    getState() { return state; },
  });
}

function assertNativeSaveFileHandleExtension(handle, format) {
  const extension = format === 'project' ? '.paint' : '.png';
  const fileName = typeof handle?.name === 'string' ? handle.name : '';
  if (fileName.length <= extension.length || !fileName.toLowerCase().endsWith(extension)) {
    const error = new Error(`Выбранное имя файла должно оканчиваться на ${extension}.`);
    error.name = 'InvalidFileNameExtensionError';
    throw error;
  }
  return handle;
}

function createSaveOperationError(code, message, cause = null) {
  const error = new Error(message);
  error.code = code;
  if (cause !== null && cause !== undefined) error.cause = cause;
  return error;
}

function getSaveErrorCause(error) {
  let current = error;
  const seen = new Set();
  while (current?.cause && !seen.has(current.cause)) {
    seen.add(current);
    current = current.cause;
  }
  return current || error;
}

function createClassifiedSaveFileSink(writable) {
  if (!writable || typeof writable.write !== 'function' || typeof writable.close !== 'function') {
    throw new TypeError('Для сохранения требуется доступный файловый поток.');
  }
  let state = 'open';
  let closePromise = null;
  let abortPromise = null;
  const abortWritable = reason => {
    if (abortPromise) return abortPromise;
    state = 'aborting';
    abortPromise = Promise.resolve().then(() => writable.abort?.(reason)).then(
      value => { state = 'aborted'; return value; },
      error => { state = 'aborted'; throw error; },
    );
    return abortPromise;
  };
  return Object.freeze({
    async write(chunk) {
      if (state !== 'open') throw new DOMException('Файловый поток больше не принимает данные.', 'InvalidStateError');
      try {
        await writable.write(chunk);
      } catch (error) {
        throw createSaveOperationError('SAVE_FILE_WRITE_FAILED', 'Не удалось записать данные в файл.', error);
      }
    },
    close() {
      if (closePromise) return closePromise;
      if (state === 'closed') return Promise.resolve();
      if (state !== 'open') return Promise.reject(new DOMException('Файловый поток уже завершает работу.', 'InvalidStateError'));
      state = 'closing';
      closePromise = (async () => {
        try {
          await writable.close();
          state = 'closed';
        } catch (error) {
          state = 'failed';
          throw createSaveOperationError('SAVE_FILE_FINALIZE_FAILED', 'Не удалось завершить запись файла.', error);
        }
      })();
      return closePromise;
    },
    abort(reason) {
      if (state === 'closed' || state === 'closing') {
        return closePromise ? closePromise.then(() => undefined, () => undefined) : Promise.resolve();
      }
      if (state === 'aborting' || state === 'aborted') return abortPromise || Promise.resolve();
      return abortWritable(reason);
    },
    getState() { return state; },
  });
}

function nativeFileSaveErrorMessage(error, format, stage) {
  const fileLabel = format === 'project' ? 'проект .paint' : 'изображение PNG';
  const saveTargetLabel = format === 'project' ? 'проекта .paint' : 'изображения PNG';
  const actionLabel = format === 'project' ? 'сохранить проект' : 'экспортировать PNG-файл';
  const unavailableAction = format === 'project' ? 'сохранить проект' : 'экспортировать PNG';
  const rootError = getSaveErrorCause(error);
  const errorName = rootError?.name || error?.name;
  const errorCode = error?.code;

  if (errorName === 'InvalidFileNameExtensionError') {
    const extension = format === 'project' ? '.paint' : '.png';
    return `Невозможно сохранить ${fileLabel}: имя выбранного файла должно оканчиваться на ${extension}. Сохранение отменено; выберите имя с правильным расширением.`;
  }

  if (errorCode === 'SAVE_TILE_ENCODE_FAILED') {
    return 'Не удалось закодировать один из тайлов проекта в PNG. Файл проекта не завершён и не считается сохранённым. Повторите сохранение; при повторной ошибке проверьте состояние браузера и доступную память.';
  }
  if (errorCode === 'SAVE_PNG_COMPOSITING_FAILED') {
    return 'Не удалось подготовить пиксели изображения для экспорта PNG. Файл не сохранён; повторите экспорт. Если ошибка повторяется, проверьте доступную память браузера.';
  }
  if (errorCode === 'SAVE_PNG_PREPARATION_FAILED') {
    return 'Не удалось подготовить изображение для экспорта PNG. Файл не записывался; проверьте размеры документа и доступную память браузера, затем повторите экспорт.';
  }
  if (errorCode === 'SAVE_PNG_ENCODER_FAILED') {
    return 'Не удалось закодировать изображение в формат PNG. Файл не сохранён; повторите экспорт и проверьте поддержку потокового сжатия Chromium.';
  }
  if (errorCode === 'SAVE_PROJECT_PREPARATION_FAILED') {
    return 'Не удалось подготовить снимок документа для сохранения проекта. Файл не записывался; проверьте целостность документа и повторите сохранение.';
  }
  if (errorCode === 'SAVE_PROJECT_METADATA_FAILED') {
    return 'Не удалось сформировать метаданные проекта. Незавершённый файл отменён; проверьте структуру документа и повторите сохранение.';
  }
  if (errorCode === 'DOCUMENT_CHANGED_DURING_SAVE') {
    return 'Документ изменился во время сохранения, поэтому согласованный снимок не был создан. Сохраните проект ещё раз.';
  }
  if (errorCode === 'DOCUMENT_GESTURE_PREPARATION_FAILED') {
    return `Не удалось безопасно завершить текущее действие. ${format === 'project' ? 'Проект' : 'Изображение'} не сохранён; повторите сохранение после завершения операции.`;
  }

  if (stage === 'picker') {
    if (errorName === 'NotSupportedError') {
      return `Невозможно ${unavailableAction}: системный API сохранения файлов недоступен. Откройте приложение в актуальном Chromium.`;
    }
    if (errorName === 'SecurityError') {
      return 'Chromium заблокировал системный диалог сохранения. Проверьте, что приложение открыто в разрешённом контексте и сохранение вызвано непосредственно действием пользователя.';
    }
    if (errorName === 'NotAllowedError') {
      return 'Браузер не разрешил открыть системный диалог сохранения. Повторите действие и проверьте настройки доступа.';
    }
    if (errorName === 'TypeError') {
      return 'Браузер отклонил параметры системного диалога сохранения. Проверьте конфигурацию запроса сохранения.';
    }
  }

  if (errorName === 'NotFoundError') {
    if (stage === 'open-file') {
      return `Не удалось открыть выбранное место для сохранения ${saveTargetLabel}: выбранный файл или папка больше недоступны. Выберите другое место и повторите операцию.`;
    }
    return `Не удалось ${actionLabel}: файл или папка, выбранные для сохранения ${saveTargetLabel}, больше недоступны. Проверьте расположение и повторите операцию.`;
  }
  if (errorName === 'AbortError') {
    if (stage === 'open-file') {
      return `Не удалось начать запись ${saveTargetLabel}: браузер или файловая система прервали подготовку файла. Повторите операцию; при повторной ошибке выберите другое место.`;
    }
    if (stage === 'write' || stage === 'finalize') {
      return `Запись ${saveTargetLabel} была прервана браузером или файловой системой до завершения. Повторите операцию и проверьте доступность выбранного места.`;
    }
    return `Операция «${actionLabel}» была прервана браузером или файловой системой. Повторите операцию.`;
  }
  if (errorName === 'NotAllowedError') {
    return `Нет разрешения на запись выбранного файла (${fileLabel}). Выберите доступное расположение и повторите сохранение.`;
  }
  if (errorName === 'SecurityError') {
    return `Браузер заблокировал доступ к выбранному файлу (${fileLabel}). Проверьте разрешения и расположение файла.`;
  }
  if (errorName === 'NoModificationAllowedError' && stage === 'open-file') {
    return `Файл ${fileLabel} уже используется другим потоком записи через File System Access API (например, другой вкладкой Paint). Дождитесь завершения этой операции и повторите сохранение.`;
  }
  if (errorName === 'QuotaExceededError') {
    return `Недостаточно свободного места для записи: ${fileLabel}. Освободите место и повторите сохранение.`;
  }

  if (errorCode === 'SAVE_FILE_WRITE_FAILED') {
    return `Не удалось передать данные ${saveTargetLabel} в выбранный файл. Проверьте, что файл и расположение доступны для записи, затем повторите операцию.`;
  }
  if (errorCode === 'SAVE_FILE_FINALIZE_FAILED' || stage === 'finalize') {
    return `Данные ${saveTargetLabel} подготовлены, но браузеру не удалось завершить запись файла. Сохранение не считается успешным; проверьте доступность выбранного расположения и повторите операцию.`;
  }
  if (stage === 'prepare') {
    return `Не удалось подготовить ${fileLabel} перед записью. Файл не сохранён; проверьте целостность документа и доступную память браузера.`;
  }
  if (stage === 'metadata') {
    return 'Не удалось сформировать структуру проекта. Незавершённый файл отменён; проверьте данные документа и повторите сохранение.';
  }
  if (stage === 'encode') {
    return 'Не удалось сформировать данные PNG. Файл не сохранён; повторите экспорт и проверьте доступную память браузера.';
  }

  return `Не удалось ${actionLabel}. Операция завершилась на этапе «${stage || 'неизвестно'}». Проверьте доступность выбранного места и повторите операцию.`;
}

async function saveProject() {
  if (savingProject) return;

  const activeElement = document.activeElement;
  const pendingFocus = documentSaveReturnFocusCandidate;
  const returnFocusCandidate = pendingFocus?.isConnected
    ? pendingFocus
    : state.textField?.el?.contains(activeElement) || activeElement?.matches?.('#layerList input')
      ? (state.textField?.el?.contains(activeElement) ? state.textField.el : activeElement)
      : null;
  documentSaveReturnFocusCandidate = null;

  const saveController = new AbortController();
  const saveSignal = saveController.signal;
  setDocumentSaving(true, 'saveProject');
  let projectOutput = null;
  let fileWritable = null;
  let saveCompleted = false;
  let saveUiStarted = false;
  let saveStage = 'picker';
  let textRender = null;
  const temporaryLayerSnapshots = [];
  let saveSurfaceGuard = null;
  const useDownloadFallback = typeof window.showSaveFilePicker !== 'function';
  let handle = null;

  try {
    if (!useDownloadFallback) {
      try {
        handle = await window.showSaveFilePicker({
          suggestedName: 'canvas.paint',
          excludeAcceptAllOption: true,
          types: [{ description: 'Проект Paint', accept: { [ProjectOutputWriter.MIME_TYPE]: ['.paint'] } }],
        });
      } catch (pickerError) {
        if (pickerError?.name === 'AbortError') return;
        throw pickerError;
      }

      saveStage = 'validate-handle';
      assertNativeSaveFileHandleExtension(handle, 'project');
    }

    beginDocumentSaveProgressUi(saveController, 'saveProject', reason => projectOutput?.abort(reason));
    saveUiStarted = true;
    saveStage = 'prepare';
    updateDocumentSaveProgress('Ожидание завершения текущего действия…', null, true);
    await waitForProjectSaveGestures(saveSignal);
    throwIfDocumentSaveCancelled(saveSignal);
    if (useDownloadFallback) {
      saveStage = 'open-file';
      fileWritable = createDownloadSaveSink('canvas.paint', ProjectOutputWriter.MIME_TYPE);
    }

    updateDocumentSaveProgress('Подготовка снимка документа…', 1, true);
    let preparedProject;
    let projectState;
    let sourceLayers;
    let assertDocumentStable;
    try {
      throwIfDocumentSaveCancelled(saveSignal);
      const pendingLayerRename = getLayerRenameSnapshotForProjectSave();
      projectState = {
        width: state.canvasW,
        height: state.canvasH,
        activeLayerIndex: state.activeLayerIndex,
        settings: {
          primary: state.primary.slice(),
          secondary: state.secondary.slice(),
          gridEnabled: state.gridEnabled,
          gridSize: state.gridSize,
          multiplier: state.multiplier,
          sensitivity: state.sensitivity,
          sensitivityScale: 255,
          stylusSize: state.stylusSize,
          rectangleThickness: state.rectangleThickness,
          rectangleCornerDegree: state.rectangleCornerDegree,
          fontFamily: state.fontFamily,
          fontSize: state.fontSize,
          textStyle: { ...state.textStyle },
          tool: state.tool,
        },
      };
      sourceLayers = state.layers.map(layer => ({
        layer,
        originalName: layer.name,
        name: pendingLayerRename?.layer === layer ? pendingLayerRename.name : layer.name,
        visible: layer.visible,
        canvas: layer.canvas,
      }));
      const startingHistoryIndex = state.historyIndex;
      const startingHistoryEntry = state.history[state.historyIndex];
      const startingDocumentRevision = documentRevision;
      const startingLayers = state.layers;
      const startingWidth = state.canvasW;
      const startingHeight = state.canvasH;
      const startingActiveLayerIndex = state.activeLayerIndex;
      const startingTextField = state.textField;
      const startingTextValue = startingTextField ? getTextFieldText(startingTextField) : null;
      const startingTextGeometry = startingTextField ? {
        layerIndex: startingTextField.layerIndex,
        canvasX: startingTextField.canvasX,
        canvasY: startingTextField.canvasY,
        canvasW: startingTextField.canvasW,
        canvasH: startingTextField.canvasH,
        rotation: startingTextField.rotation,
        fontFamily: startingTextField.fontFamily,
        fontSize: startingTextField.fontSize,
        color: Array.isArray(startingTextField.color) ? startingTextField.color.slice() : startingTextField.color,
        style: startingTextField.style ? { ...startingTextField.style } : null,
      } : null;
      const startingFloating = state.floating;
      const startingFloatingState = startingFloating ? {
        canvas: startingFloating.canvas,
        x: startingFloating.x,
        y: startingFloating.y,
        w: startingFloating.w,
        h: startingFloating.h,
        angle: startingFloating.angle,
        layerIndex: startingFloating.layerIndex,
      } : null;
      const startingRename = pendingLayerRename;
      const sameArray = (current, saved) => Array.isArray(current) && Array.isArray(saved) &&
        current.length === saved.length && saved.every((value, index) => Object.is(current[index], value));
      const sameRecord = (current, saved) => {
        if (!current || typeof current !== 'object' || Array.isArray(current)) return false;
        const savedKeys = Object.keys(saved);
        const currentKeys = Object.keys(current);
        return currentKeys.length === savedKeys.length && savedKeys.every(key =>
          Object.prototype.hasOwnProperty.call(current, key) && Object.is(current[key], saved[key]));
      };
      const settingsStillMatch = () => {
        const settings = projectState.settings;
        return sameArray(state.primary, settings.primary) && sameArray(state.secondary, settings.secondary) &&
          state.gridEnabled === settings.gridEnabled && state.gridSize === settings.gridSize &&
          state.multiplier === settings.multiplier && state.sensitivity === settings.sensitivity &&
          settings.sensitivityScale === 255 &&
          state.stylusSize === settings.stylusSize &&
          state.rectangleThickness === settings.rectangleThickness &&
          state.rectangleCornerDegree === settings.rectangleCornerDegree &&
          state.fontFamily === settings.fontFamily && state.fontSize === settings.fontSize &&
          state.tool === settings.tool &&
          sameRecord(state.textStyle, settings.textStyle);
      };
      const layersStillMatch = () => sourceLayers.every((saved, index) => {
        const current = state.layers[index];
        return current === saved.layer && current.name === saved.originalName &&
          current.visible === saved.visible && current.canvas === saved.canvas;
      });
      const textStillMatches = () => {
        if (state.textField !== startingTextField) return false;
        if (!startingTextField) return true;
        const geometry = startingTextGeometry;
        return startingTextField.el?.isConnected && getTextFieldText(startingTextField) === startingTextValue &&
          startingTextField.layerIndex === geometry.layerIndex &&
          startingTextField.canvasX === geometry.canvasX && startingTextField.canvasY === geometry.canvasY &&
          startingTextField.canvasW === geometry.canvasW && startingTextField.canvasH === geometry.canvasH &&
          startingTextField.rotation === geometry.rotation && startingTextField.fontFamily === geometry.fontFamily &&
          startingTextField.fontSize === geometry.fontSize && sameArray(startingTextField.color, geometry.color) &&
          sameRecord(startingTextField.style, geometry.style);
      };
      const floatingStillMatches = () => {
        if (state.floating !== startingFloating) return false;
        if (!startingFloating) return true;
        const saved = startingFloatingState;
        return startingFloating.canvas === saved.canvas && startingFloating.x === saved.x &&
          startingFloating.y === saved.y && startingFloating.w === saved.w && startingFloating.h === saved.h &&
          startingFloating.angle === saved.angle && startingFloating.layerIndex === saved.layerIndex;
      };
      const renameStillMatches = () => {
        if (!startingRename) return getLayerRenameSnapshotForProjectSave() === null;
        const current = getLayerRenameSnapshotForProjectSave();
        return current?.layer === startingRename.layer && current?.input === startingRename.input &&
          current?.name === startingRename.name && current?.value === startingRename.value;
      };
      assertDocumentStable = () => {
        throwIfDocumentSaveCancelled(saveSignal);
        if (hasActiveDocumentGesture() || state.canvasW !== startingWidth || state.canvasH !== startingHeight ||
            state.activeLayerIndex !== startingActiveLayerIndex || state.historyIndex !== startingHistoryIndex ||
            state.history[state.historyIndex] !== startingHistoryEntry || state.layers !== startingLayers ||
            state.layers.length !== sourceLayers.length || !layersStillMatch() ||
            documentRevision !== startingDocumentRevision || !settingsStillMatch() || !textStillMatches() ||
            !floatingStillMatches() || !renameStillMatches()) {
          throw createSaveOperationError('DOCUMENT_CHANGED_DURING_SAVE', 'Документ изменился во время сохранения. Повторите сохранение, чтобы записать согласованную версию.');
        }
      };

      saveSurfaceGuard = new WeakSet();
      for (const layer of sourceLayers) {
        throwIfDocumentSaveCancelled(saveSignal);
        if (layer.canvas && (typeof layer.canvas === 'object' || typeof layer.canvas === 'function')) saveSurfaceGuard.add(layer.canvas);
      }
      projectSaveSurfaceGuard = saveSurfaceGuard;

      const overlayOperations = new Map();
      const addOverlayOperation = (layerIndex, operation) => {
        if (!Number.isInteger(layerIndex) || layerIndex < 0 || layerIndex >= sourceLayers.length) {
          throw new Error('Не найден исходный слой для незавершённого действия.');
        }
        let operations = overlayOperations.get(layerIndex);
        if (!operations) overlayOperations.set(layerIndex, operations = []);
        operations.push(operation);
      };

      if (startingTextField?.el?.isConnected && startingTextValue.trim()) {
        textRender = renderTextCanvas(startingTextField, startingTextValue, false);
        const x = Math.round(startingTextField.canvasX) + textRender.x;
        const y = Math.round(startingTextField.canvasY) + textRender.y;
        addOverlayOperation(startingTextField.layerIndex, {
          type: 'text',
          canvas: textRender.canvas,
          x,
          y,
          rect: { x, y, w: textRender.canvas.width, h: textRender.canvas.height },
        });
      }

      if (startingFloating) {
        const floatingBounds = startingFloating.angle
          ? rotatedBounds(startingFloating)
          : { x: startingFloating.x, y: startingFloating.y, w: startingFloating.w, h: startingFloating.h };
        addOverlayOperation(startingFloating.layerIndex, {
          type: 'floating',
          floating: startingFloating,
          rect: floatingBounds,
        });
      }

      const serializerLayers = [];
      for (let index = 0; index < sourceLayers.length; index++) {
        throwIfDocumentSaveCancelled(saveSignal);
        const saved = sourceLayers[index];
        const operations = overlayOperations.get(index) || [];
        let surface = saved.canvas;
        if (operations.length || !layerSurfaceIs(surface)) {
          const snapshotSurface = await createProjectSnapshotLayerSurface(surface, operations.map(operation => operation.rect), saveSignal);
          temporaryLayerSnapshots.push(snapshotSurface);
          surface = snapshotSurface.surface;
          if (operations.length) {
            const context = surface.getContext('2d');
            if (!context) throw new Error('Не удалось получить контекст снимка слоя.');
            for (const operation of operations) {
              throwIfDocumentSaveCancelled(saveSignal);
              if (operation.type === 'text') {
                context.drawImage(operation.canvas, operation.x, operation.y);
              } else {
                const floating = operation.floating;
                context.save();
                try {
                  context.translate(floating.x + floating.w / 2, floating.y + floating.h / 2);
                  context.rotate(floating.angle || 0);
                  context.drawImage(floating.canvas, -floating.w / 2, -floating.h / 2);
                } finally {
                  context.restore();
                }
              }
            }
          }
        }
        const layerProgressStart = 1 + 1.5 * index / Math.max(1, sourceLayers.length);
        const layerProgressSpan = 1.5 / Math.max(1, sourceLayers.length);
        const tiles = await collectProjectTileEntries(surface, saveSignal, progress => {
          if (progress.stage === 'collect') {
            const ratio = progress.total ? progress.completed / progress.total : 1;
            updateDocumentSaveProgress(
              `Подготовка тайлов слоя ${index + 1}: ${progress.completed} из ${progress.total}`,
              layerProgressStart + layerProgressSpan * ratio * 0.7,
            );
          } else {
            updateDocumentSaveProgress(
              `Сортировка тайлов слоя ${index + 1}: ${progress.completed} из ${progress.total} операций`,
              layerProgressStart + layerProgressSpan * (0.7 + 0.25 * (progress.value || 0)),
            );
          }
        });
        assertDocumentStable();
        serializerLayers.push({
          name: saved.name,
          visible: saved.visible,
          baseColor: layerSurfaceIs(surface)
            ? (surface.baseColor == null ? null : typeof surface.baseColor.slice === 'function' ? surface.baseColor.slice() : surface.baseColor)
            : null,
          tiles,
        });
        updateDocumentSaveProgress(`Подготовка слоёв: ${index + 1} из ${sourceLayers.length}`, layerProgressStart + layerProgressSpan);
      }
      throwIfDocumentSaveCancelled(saveSignal);
      preparedProject = await ProjectSerializer.prepareProjectAsync({
        width: projectState.width,
        height: projectState.height,
        activeLayerIndex: projectState.activeLayerIndex,
        tileSize: LAYER_TILE_SIZE,
        layers: serializerLayers,
        settings: projectState.settings,
      }, {
        signal: saveSignal,
        onProgress: progress => {
          const completed = progress.completed;
          const total = progress.total;
          updateDocumentSaveProgress(
            total ? `Проверка структуры проекта: ${completed} из ${total} тайлов` : 'Проверка структуры проекта…',
            2.5 + 1.5 * progress.value,
          );
        },
      });
    } catch (error) {
      if (isDocumentSaveCancelled(error, saveSignal)) throw error;
      if (error?.code === 'DOCUMENT_CHANGED_DURING_SAVE' || error?.code === 'DOCUMENT_GESTURE_PREPARATION_FAILED') throw error;
      throw createSaveOperationError('SAVE_PROJECT_PREPARATION_FAILED', 'Не удалось подготовить структуру проекта.', error);
    }

    assertDocumentStable();
    throwIfDocumentSaveCancelled(saveSignal);
    saveStage = 'open-file';
    if (!useDownloadFallback) {
      fileWritable = await handle.createWritable({ mode: 'exclusive' });
      throwIfDocumentSaveCancelled(saveSignal);
    }
    const fileSink = useDownloadFallback ? fileWritable : createClassifiedSaveFileSink(fileWritable);
    projectOutput = ProjectOutputWriter.createFileWriter(fileSink);

    saveStage = 'write';
    updateDocumentSaveProgress(
      useDownloadFallback ? 'Подготовка скачивания проекта…' : 'Подготовка потока проекта…',
      4,
      true,
    );
    await ProjectSerializer.writeProject(projectOutput, preparedProject, {
      signal: saveSignal,
      assertStable: assertDocumentStable,
      onStage: stage => { saveStage = stage; },
      onProgress: progress => updateDocumentSaveProgress(progress.message, progress.value),
      encodeTile: async tile => {
        throwIfDocumentSaveCancelled(saveSignal);
        try {
          const blob = await canvasToBlob(tile.canvas, 'image/png');
          throwIfDocumentSaveCancelled(saveSignal);
          return blob;
        } catch (error) {
          if (isDocumentSaveCancelled(error, saveSignal)) throw error;
          throw createSaveOperationError('SAVE_TILE_ENCODE_FAILED', 'Не удалось закодировать тайл проекта.', error);
        }
      },
    });
    assertDocumentStable();
    throwIfDocumentSaveCancelled(saveSignal);
    saveStage = 'finalize';
    setDocumentSaveCancelable(
      false,
      useDownloadFallback ? 'Подготовка скачивания проекта…' : 'Фиксация файла проекта…',
    );
    await projectOutput.close();
    updateDocumentSaveProgress(
      useDownloadFallback ? 'Скачивание проекта начато.' : 'Проект сохранён.',
      100,
      true,
    );
    saveCompleted = true;
  } catch (err) {
    const cancelled = isDocumentSaveCancelled(err, saveSignal);
    if (projectOutput && projectOutput.getState() !== 'closed') {
      try { await projectOutput.abort(err); } catch (abortError) {
        if (!cancelled) console.error('Project output abort failed:', abortError);
      }
    } else if (fileWritable && !projectOutput) {
      try { await fileWritable.abort?.(err); } catch (abortError) {
        if (!cancelled) console.error('Project file abort failed:', abortError);
      }
    }
    if (!cancelled) {
      console.error('Project save failed:', err);
      showOperationError(nativeFileSaveErrorMessage(err, 'project', saveStage));
    }
  } finally {
    for (const snapshot of temporaryLayerSnapshots) {
      try { snapshot.dispose(); } catch (error) { console.error('Не удалось освободить временный слой снимка проекта:', error); }
    }
    releaseProjectTextRender(textRender);
    if (projectSaveSurfaceGuard === saveSurfaceGuard) projectSaveSurfaceGuard = null;
    const focusKind = activeSaveKind || 'saveProject';
    const announcement = saveCompleted
      ? (useDownloadFallback ? 'Скачивание проекта .paint начато.' : 'Проект .paint сохранён.')
      : saveController.signal.aborted ? 'Сохранение проекта отменено.' : '';
    setDocumentSaving(false, null, announcement);
    if (saveUiStarted) endDocumentSaveProgressUi(focusKind, returnFocusCandidate);
    else if (returnFocusCandidate?.isConnected && !returnFocusCandidate.disabled) {
      returnFocusCandidate.focus({ preventScroll: true });
    }
  }
}

function createProjectReaderAbortHandler(reader, signal) {
  return () => {
    try {
      const cancellation = reader.cancel(signal?.reason);
      cancellation?.catch?.(() => {});
    } catch (_) {}
  };
}

async function updateProjectChecksumFromBlob(checksum, blob, loadToken, signal = null) {
  if (!checksum || typeof checksum.update !== 'function' || !blob || typeof blob.stream !== 'function') {
    throw new Error('Некорректные данные проверки целостности проекта.');
  }
  const reader = blob.stream().getReader();
  const cancelReader = createProjectReaderAbortHandler(reader, signal);
  signal?.addEventListener('abort', cancelReader, { once: true });
  try {
    while (true) {
      if (signal?.aborted) throw signal.reason || new DOMException('Чтение проекта отменено.', 'AbortError');
      const result = await reader.read();
      assertDocumentLoadToken(loadToken);
      if (signal?.aborted) throw signal.reason || new DOMException('Чтение проекта отменено.', 'AbortError');
      if (result.done) break;
      if (!(result.value instanceof Uint8Array)) throw new TypeError('Поток проекта вернул неподдерживаемый тип данных.');
      checksum.update(result.value);
    }
  } catch (error) {
    try { await reader.cancel(error); } catch (_) {}
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancelReader);
    reader.releaseLock();
  }
}

async function decodeProjectTileBlob(blob, checksum, loadToken) {
  if (!checksum) return decodeImageBlob(blob, loadToken?.signal);

  // Calculate the payload checksum while Chromium decodes the same tile. This
  // replaces the up-front whole-file CRC scan; metadata bytes are incorporated
  // during the loader's second streaming parse after all tile payload bytes.
  const controller = new AbortController();
  const parentSignal = loadToken?.signal;
  const abortChecksum = () => controller.abort(parentSignal?.reason || createDocumentLoadCancelledError());
  if (parentSignal?.aborted) abortChecksum();
  else parentSignal?.addEventListener('abort', abortChecksum, { once: true });
  // Attach a rejection handler immediately. The Blob read can fail before
  // createImageBitmap settles; leaving the checksum promise temporarily
  // unobserved would raise an unhandledrejection even though it is awaited
  // later. Store the outcome so both tasks remain concurrent and deterministic.
  const checksumResultPromise = updateProjectChecksumFromBlob(checksum, blob, loadToken, controller.signal).then(
    () => ({ ok: true, error: null }),
    error => ({ ok: false, error }),
  );
  let bitmap = null;
  try {
    bitmap = await decodeImageBlob(blob, parentSignal);
    const checksumResult = await checksumResultPromise;
    if (!checksumResult.ok) throw checksumResult.error;
    return bitmap;
  } catch (error) {
    controller.abort(error);
    if (bitmap?.close) bitmap.close();
    // This promise always fulfills with an outcome object, including when
    // checksum reading fails, so it is safe to wait for cancellation here.
    await checksumResultPromise;
    throw error;
  } finally {
    parentSignal?.removeEventListener('abort', abortChecksum);
  }
}

function assertProjectChecksum(payloadChecksum, metadataChecksum, metadataLength, expectedChecksum) {
  if (!payloadChecksum || !metadataChecksum || !Number.isSafeInteger(metadataLength) || metadataLength < 0 ||
      !Number.isSafeInteger(expectedChecksum) || expectedChecksum < 0 || expectedChecksum > 0xffffffff) {
    throw new Error('Некорректные данные проверки целостности проекта.');
  }
  const combined = ProjectOutputWriter.combineChecksums(
    payloadChecksum.digest(), metadataChecksum.digest(), metadataLength,
  );
  if (combined !== expectedChecksum) {
    throw new Error('Контрольная сумма проекта не совпадает. Файл повреждён или был изменён.');
  }
}

async function readPngDimensions(blob) {
  const header = new Uint8Array(await blob.slice(0, 24).arrayBuffer());
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (header.length !== 24 || !signature.every((value, index) => header[index] === value) ||
      header[8] !== 0 || header[9] !== 0 || header[10] !== 0 || header[11] !== 13 ||
      header[12] !== 73 || header[13] !== 72 || header[14] !== 68 || header[15] !== 82) {
    throw new Error('Повреждён PNG тайла проекта.');
  }
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width < 1 || height < 1 || width > 0x7fffffff || height > 0x7fffffff) {
    throw new Error('PNG содержит недопустимые размеры.');
  }
  return { width, height };
}

async function decodeImageBlob(blob, signal = null) {
  if (signal?.aborted) throw signal.reason || createDocumentLoadCancelledError();
  const decodePromise = Promise.resolve().then(() => window.createImageBitmap(blob)).then(bitmap => {
    if (signal?.aborted) {
      bitmap?.close?.();
      throw signal.reason || createDocumentLoadCancelledError();
    }
    return bitmap;
  });
  if (!signal) return decodePromise;
  let abortHandler = null;
  const abortPromise = new Promise((_, reject) => {
    abortHandler = () => reject(signal.reason || createDocumentLoadCancelledError());
    if (signal.aborted) abortHandler();
    else signal.addEventListener('abort', abortHandler, { once: true });
  });
  try {
    return await Promise.race([decodePromise, abortPromise]);
  } finally {
    signal.removeEventListener('abort', abortHandler);
  }
}

async function parseProjectMetadata(blob, loadToken, layerHandlers = null, options = {}) {
  const mode = options.mode || 'full';
  const reader = blob.stream().getReader();
  const signal = loadToken?.signal;
  const cancelReader = createProjectReaderAbortHandler(reader, signal);
  signal?.addEventListener('abort', cancelReader, { once: true });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let decoded = '';
  let cursor = 0;
  let finished = false;
  const ensureCharacter = async () => {
    while (cursor >= decoded.length && !finished) {
      const chunk = await reader.read();
      assertDocumentLoadToken(loadToken);
      finished = chunk.done;
      if (!chunk.done && typeof options.onBytes === 'function') options.onBytes(chunk.value);
      decoded = decoder.decode(chunk.value, { stream: !chunk.done });
      cursor = 0;
      if (chunk.done) {
        const tail = decoder.decode();
        if (tail) decoded += tail;
      }
    }
    return cursor < decoded.length;
  };
  const readToken = async () => {
    while (await ensureCharacter()) {
      if (!/\s/.test(decoded[cursor])) break;
      cursor++;
    }
    if (cursor >= decoded.length && finished) return null;
    let character = decoded[cursor++];
    if ('{}[]:,'.includes(character)) return { type: 'punctuation', value: character };
    if (character === '"') {
      let raw = '"';
      let escaped = false;
      let closed = false;
      while (await ensureCharacter()) {
        character = decoded[cursor++];
        raw += character;
        if (escaped) escaped = false;
        else if (character === '\\') escaped = true;
        else if (character === '"') { closed = true; break; }
      }
      if (!closed) throw new Error('Метаданные проекта содержат незавершённую строку.');
      return { type: 'string', value: JSON.parse(raw) };
    }
    let raw = character;
    while (await ensureCharacter()) {
      character = decoded[cursor];
      if (/\s/.test(character) || '{}[]:,'.includes(character)) break;
      raw += character;
      cursor++;
    }
    return { type: 'value', value: JSON.parse(raw) };
  };
  const expectPunctuation = async expected => {
    const token = await readToken();
    if (token?.type !== 'punctuation' || token.value !== expected) {
      throw new Error('Некорректная структура метаданных проекта.');
    }
  };
  const skipValue = async (token, depth = 0) => {
    if (depth > 256) throw new Error('Слишком глубокая структура метаданных проекта.');
    if (token?.type === 'punctuation' && token.value === '{') {
      let next = await readToken();
      if (next?.type === 'punctuation' && next.value === '}') return;
      while (true) {
        if (next?.type !== 'string') throw new Error('Некорректное имя поля метаданных проекта.');
        await expectPunctuation(':');
        await skipValue(await readToken(), depth + 1);
        next = await readToken();
        if (next?.type === 'punctuation' && next.value === '}') return;
        if (next?.type !== 'punctuation' || next.value !== ',') throw new Error('Некорректный объект метаданных проекта.');
        next = await readToken();
      }
    }
    if (token?.type === 'punctuation' && token.value === '[') {
      let next = await readToken();
      if (next?.type === 'punctuation' && next.value === ']') return;
      while (true) {
        await skipValue(next, depth + 1);
        next = await readToken();
        if (next?.type === 'punctuation' && next.value === ']') return;
        if (next?.type !== 'punctuation' || next.value !== ',') throw new Error('Некорректный массив метаданных проекта.');
        next = await readToken();
      }
    }
    if (token?.type === 'value' || token?.type === 'string') return;
    throw new Error('Некорректное значение метаданных проекта.');
  };
  const parseValue = async (token, depth = 0) => {
    if (depth > 256) throw new Error('Слишком глубокая структура метаданных проекта.');
    if (token?.type === 'punctuation' && token.value === '{') {
      const object = {};
      const keys = new Set();
      let next = await readToken();
      if (next?.type === 'punctuation' && next.value === '}') return object;
      while (true) {
        if (next?.type !== 'string') throw new Error('Некорректное имя поля метаданных проекта.');
        const key = next.value;
        if (keys.has(key)) throw new Error('Метаданные проекта содержат повторяющиеся поля.');
        keys.add(key);
        await expectPunctuation(':');
        const value = await parseValue(await readToken(), depth + 1);
        Object.defineProperty(object, key, { value, enumerable: true, configurable: true, writable: true });
        next = await readToken();
        if (next?.type === 'punctuation' && next.value === '}') return object;
        if (next?.type !== 'punctuation' || next.value !== ',') throw new Error('Некорректный объект метаданных проекта.');
        next = await readToken();
      }
    }
    if (token?.type === 'punctuation' && token.value === '[') {
      const array = [];
      let next = await readToken();
      if (next?.type === 'punctuation' && next.value === ']') return array;
      while (true) {
        array.push(await parseValue(next, depth + 1));
        next = await readToken();
        if (next?.type === 'punctuation' && next.value === ']') return array;
        if (next?.type !== 'punctuation' || next.value !== ',') throw new Error('Некорректный массив метаданных проекта.');
        next = await readToken();
      }
    }
    if (token?.type === 'value' || token?.type === 'string') return token.value;
    throw new Error('Некорректное значение метаданных проекта.');
  };
  const parseLayer = async (token, depth, root, index) => {
    if (depth > 256 || token?.type !== 'punctuation' || token.value !== '{') {
      throw new Error('Некорректное описание слоя проекта.');
    }
    const layer = {};
    const keys = new Set();
    let next = await readToken();
    if (!(next?.type === 'punctuation' && next.value === '}')) {
      while (true) {
        if (next?.type !== 'string') throw new Error('Некорректное имя поля слоя проекта.');
        const key = next.value;
        if (keys.has(key)) throw new Error('Описание слоя содержит повторяющиеся поля.');
        keys.add(key);
        await expectPunctuation(':');

        if (key === 'tiles') {
          const arrayToken = await readToken();
          if (arrayToken?.type !== 'punctuation' || arrayToken.value !== '[') {
            throw new Error('Некорректный список тайлов слоя проекта.');
          }
          await layerHandlers.beginTiles?.(layer, index, root);
          let tileToken = await readToken();
          let tileCount = 0;
          if (!(tileToken?.type === 'punctuation' && tileToken.value === ']')) {
            while (true) {
              const tile = await parseValue(tileToken, depth + 1);
              assertDocumentLoadToken(loadToken);
              await layerHandlers.tile?.(tile, layer, index, root);
              tileCount++;
              tileToken = await readToken();
              if (tileToken?.type === 'punctuation' && tileToken.value === ']') break;
              if (tileToken?.type !== 'punctuation' || tileToken.value !== ',') {
                throw new Error('Некорректный список тайлов слоя проекта.');
              }
              tileToken = await readToken();
            }
          }
          layer.tileCount = tileCount;
          layer.hasTiles = true;
          layer.tiles = [];
        } else {
          const value = await parseValue(await readToken(), depth + 1);
          Object.defineProperty(layer, key, { value, enumerable: true, configurable: true, writable: true });
        }

        next = await readToken();
        if (next?.type === 'punctuation' && next.value === '}') break;
        if (next?.type !== 'punctuation' || next.value !== ',') {
          throw new Error('Некорректное описание слоя проекта.');
        }
        next = await readToken();
      }
    }
    await layerHandlers.endLayer?.(layer, index, root);
  };
  const parseLayersArray = async (token, root) => {
    if (token?.type !== 'punctuation' || token.value !== '[') throw new Error('Некорректный список слоёв проекта.');
    let next = await readToken();
    let count = 0;
    if (!(next?.type === 'punctuation' && next.value === ']')) {
      while (true) {
        await parseLayer(next, 1, root, count);
        count++;
        next = await readToken();
        if (next?.type === 'punctuation' && next.value === ']') break;
        if (next?.type !== 'punctuation' || next.value !== ',') throw new Error('Некорректный список слоёв проекта.');
        next = await readToken();
      }
    }
    return count;
  };
  const parseRootMetadata = async () => {
    const token = await readToken();
    if (token?.type !== 'punctuation' || token.value !== '{') throw new Error('Метаданные проекта должны быть JSON-объектом.');
    const metadata = {};
    const keys = new Set();
    let next = await readToken();
    if (next?.type === 'punctuation' && next.value === '}') throw new Error('Метаданные проекта не содержат обязательных полей.');
    while (true) {
      if (next?.type !== 'string') throw new Error('Некорректное имя поля метаданных проекта.');
      const key = next.value;
      if (key === 'layerCount' || keys.has(key)) throw new Error('Метаданные проекта содержат недопустимое или повторяющееся поле.');
      keys.add(key);
      await expectPunctuation(':');
      let value;
      if (key === 'layers') {
        const layerToken = await readToken();
        if (layerToken?.type !== 'punctuation' || layerToken.value !== '[') throw new Error('Некорректный список слоёв проекта.');
        let layer = await readToken();
        let count = 0;
        if (!(layer?.type === 'punctuation' && layer.value === ']')) {
          while (true) {
            await skipValue(layer, 1);
            count++;
            layer = await readToken();
            if (layer?.type === 'punctuation' && layer.value === ']') break;
            if (layer?.type !== 'punctuation' || layer.value !== ',') throw new Error('Некорректный список слоёв проекта.');
            layer = await readToken();
          }
        }
        metadata.layerCount = count;
        value = [];
      } else {
        value = await parseValue(await readToken(), 1);
      }
      Object.defineProperty(metadata, key, { value, enumerable: true, configurable: true, writable: true });
      next = await readToken();
      if (next?.type === 'punctuation' && next.value === '}') break;
      if (next?.type !== 'punctuation' || next.value !== ',') throw new Error('Некорректные метаданные проекта.');
      next = await readToken();
    }
    if (await readToken() !== null) throw new Error('После метаданных проекта обнаружены лишние данные.');
    if (!keys.has('layers')) throw new Error('В метаданных проекта отсутствует список слоёв.');
    return metadata;
  };
  const parseLayersOnly = async root => {
    const token = await readToken();
    if (token?.type !== 'punctuation' || token.value !== '{') throw new Error('Метаданные проекта должны быть JSON-объектом.');
    const keys = new Set();
    let next = await readToken();
    let layerCount = null;
    while (!(next?.type === 'punctuation' && next.value === '}')) {
      if (next?.type !== 'string') throw new Error('Некорректное имя поля метаданных проекта.');
      const key = next.value;
      if (keys.has(key)) throw new Error('Метаданные проекта содержат повторяющиеся поля.');
      keys.add(key);
      await expectPunctuation(':');
      const valueToken = await readToken();
      if (key === 'layers') layerCount = await parseLayersArray(valueToken, root);
      else await skipValue(valueToken, 1);
      next = await readToken();
      if (next?.type === 'punctuation' && next.value === '}') break;
      if (next?.type !== 'punctuation' || next.value !== ',') throw new Error('Некорректные метаданные проекта.');
      next = await readToken();
    }
    if (await readToken() !== null) throw new Error('После метаданных проекта обнаружены лишние данные.');
    if (layerCount === null || layerCount !== root.layerCount) throw new Error('Количество слоёв изменилось между проходами чтения проекта.');
    return root;
  };
  try {
    let result;
    if (mode === 'root') result = await parseRootMetadata();
    else if (mode === 'layers') result = await parseLayersOnly(options.rootMetadata);
    else result = await parseValue(await readToken());
    if (mode === 'full' && await readToken() !== null) throw new Error('После метаданных проекта обнаружены лишние данные.');
    assertDocumentLoadToken(loadToken);
    return result;
  } catch (error) {
    try { await reader.cancel(error); } catch (_) {}
    try { await layerHandlers?.abort?.(error); } catch (_) {}
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancelReader);
    reader.releaseLock();
  }
}

async function openProjectFile(file, loadToken = beginDocumentLoadToken(), options = {}) {
  if (savingProject || hasActiveDocumentGesture()) throw new Error('Завершите текущее действие перед открытием проекта.');
  const reportProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  reportProgress('Чтение структуры проекта…', null);
  assertDocumentLoadToken(loadToken);
  if (file.size < 8) throw new Error('Файл проекта слишком короткий.');
  const magic = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  assertDocumentLoadToken(loadToken);
  let offset, payloadEnd, metadataBlob, expectedChecksum = null;
  let projectChecksum = null;
  let metadataChecksum = null;
  const formatByte = magic[3];
  if (magic[0] === 0x53 && magic[1] === 0x46 && magic[2] === 0x50 && formatByte === 0x31) {
    const preamble = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    assertDocumentLoadToken(loadToken);
    const headerLength = new DataView(preamble.buffer, preamble.byteOffset, preamble.byteLength).getUint32(4, true);
    if (headerLength > file.size - 8) throw new Error('Повреждён заголовок проекта.');
    metadataBlob = file.slice(8, 8 + headerLength);
    offset = 8 + headerLength;
    payloadEnd = file.size;
  } else if (magic[0] === 0x53 && magic[1] === 0x46 && magic[2] === 0x50 && [0x32, 0x33, 0x34, 0x35, 0x36].includes(formatByte)) {
    const isVersionFiveOrLater = formatByte >= 0x35;
    const isVersionSix = formatByte === 0x36;
    const footerSize = isVersionSix ? 16 : isVersionFiveOrLater ? 12 : 8;
    if (file.size < footerSize + 4) throw new Error('Файл проекта слишком короткий.');
    const footer = new Uint8Array(await file.slice(file.size - footerSize).arrayBuffer());
    assertDocumentLoadToken(loadToken);
    const expectedFooter = formatByte === 0x32 ? [0x53, 0x46, 0x54, 0x32] :
      formatByte === 0x33 ? [0x53, 0x46, 0x54, 0x33] :
        formatByte === 0x34 ? [0x53, 0x46, 0x54, 0x34] :
          formatByte === 0x35 ? [0x53, 0x46, 0x54, 0x35] : [0x53, 0x46, 0x54, 0x36];
    const footerOffset = footerSize - 4;
    if (!expectedFooter.every((value, index) => footer[index + footerOffset] === value)) throw new Error('Повреждён завершающий блок проекта.');
    const view = new DataView(footer.buffer, footer.byteOffset, footer.byteLength);
    const headerLengthBig = isVersionFiveOrLater ? view.getBigUint64(0, true) : BigInt(view.getUint32(0, true));
    if (isVersionSix) {
      expectedChecksum = view.getUint32(8, true);
      projectChecksum = ProjectOutputWriter.createChecksum();
      metadataChecksum = ProjectOutputWriter.createChecksum();
      // Keep payload and metadata CRCs separate: the loader encounters JSON
      // metadata before it decodes the referenced payload tiles. They are
      // combined in their on-disk order after the ordinary import pass.
      projectChecksum.update(magic);
    }
    if (headerLengthBig > BigInt(Number.MAX_SAFE_INTEGER) || headerLengthBig > BigInt(file.size - footerSize - 4)) throw new Error('Повреждён заголовок проекта.');
    const headerLength = Number(headerLengthBig);
    payloadEnd = file.size - footerSize - headerLength;
    if (payloadEnd < 4) throw new Error('Повреждены границы данных проекта.');
    metadataBlob = file.slice(payloadEnd, file.size - footerSize);
    offset = 4;
  } else {
    throw new Error('Неизвестный формат проекта.');
  }
  let rootMetadataBytesRead = 0;
  const meta = await parseProjectMetadata(metadataBlob, loadToken, null, {
    mode: 'root',
    onBytes: bytes => {
      rootMetadataBytesRead += bytes.byteLength;
      const progress = metadataBlob.size > 0 ? rootMetadataBytesRead / metadataBlob.size * 5 : null;
      reportProgress('Чтение структуры проекта…', progress);
    },
  });
  if (meta.format !== 'SingleFilePaint' || ![1, 2, 3, 4, 5, 6].includes(meta.version) ||
      (meta.version === 1 && formatByte !== 0x31) || (meta.version === 2 && formatByte !== 0x32) ||
      (meta.version === 3 && (formatByte !== 0x33 || meta.tileSize !== LAYER_TILE_SIZE)) ||
      (meta.version === 4 && (formatByte !== 0x34 || meta.tileSize !== LAYER_TILE_SIZE)) ||
      (meta.version === 5 && (formatByte !== 0x35 || meta.tileSize !== LAYER_TILE_SIZE)) ||
      (meta.version === 6 && (formatByte !== 0x36 || meta.tileSize !== LAYER_TILE_SIZE)) ||
      !Number.isSafeInteger(meta.width) || !Number.isSafeInteger(meta.height) || meta.width < 1 || meta.height < 1 ||
      !Number.isSafeInteger(meta.layerCount) || meta.layerCount < 1 ||
      (Object.hasOwn(meta, 'settings') && (!meta.settings || typeof meta.settings !== 'object' || Array.isArray(meta.settings)))) {
    throw new Error('Некорректные метаданные проекта.');
  }
  const decodedLayers = [];
  const payloadStartOffset = offset;
  const payloadBytesTotal = Math.max(0, payloadEnd - payloadStartOffset);
  let layerMetadataBytesRead = 0;
  const updateImportProgress = (completedLayers = decodedLayers.length) => {
    const metadataRatio = metadataBlob.size > 0 ? clamp(layerMetadataBytesRead / metadataBlob.size, 0, 1) : 1;
    const layerRatio = clamp(completedLayers / meta.layerCount, 0, 1);
    const payloadRatio = payloadBytesTotal > 0 ? clamp((offset - payloadStartOffset) / payloadBytesTotal, 0, 1) : null;
    const progress = payloadRatio === null
      ? 5 + metadataRatio * 15 + layerRatio * 80
      : 5 + metadataRatio * 10 + payloadRatio * 75 + layerRatio * 10;
    reportProgress(`Восстановление слоёв: ${completedLayers} из ${meta.layerCount}`, progress);
  };
  reportProgress('Подготовка слоёв…', 5);
  const loadingSurfaces = new Set();
  const releaseDecodedSurface = surface => {
    if (!surface) return;
    if (surface.tiles && typeof surface.removeTile === 'function') {
      for (const tile of surface.tiles.values()) {
        try { surface.removeTile(tile.tx, tile.ty); } catch (_) {}
      }
    }
    try { surface.setBaseColor(null, false); } catch (_) {}
  };
  const discardDecodedLayers = () => {
    for (const surface of loadingSurfaces) releaseDecodedSurface(surface);
    loadingSurfaces.clear();
    for (const layer of decodedLayers) releaseDecodedSurface(layer.canvas);
    decodedLayers.length = 0;
  };
  const readLayerMetadata = (item, index) => {
    let name = `Layer ${index + 1}`;
    if (Object.hasOwn(item, 'name')) {
      if (typeof item.name !== 'string' || item.name.length === 0) {
        throw new Error('Некорректное имя слоя проекта.');
      }
      name = item.name;
    }
    let visible = true;
    if (Object.hasOwn(item, 'visible')) {
      if (typeof item.visible !== 'boolean') {
        throw new Error('Некорректная видимость слоя проекта.');
      }
      visible = item.visible;
    }
    return { name, visible };
  };
  const isValidTileSolidColor = color => Array.isArray(color) && color.length === 4 &&
    [0, 1, 2, 3].every(index => Object.hasOwn(color, index) &&
      Number.isInteger(color[index]) && color[index] >= 0 && color[index] <= 255);
  const layerHandlers = {
    beginTiles(item, _index, root) {
      if (![3, 4, 5, 6].includes(root.version) || !Number.isSafeInteger(root.width) ||
          !Number.isSafeInteger(root.height) || root.width < 1 || root.height < 1) {
        throw new Error('Некорректные метаданные тайлового слоя.');
      }
      const surface = createLayerSurface(root.width, root.height);
      loadingSurfaces.add(surface);
      item._surface = surface;
      item._seenTiles = new Set();
    },
    async tile(tileInfo, item, _index, root) {
      assertDocumentLoadToken(loadToken);
      if (!tileInfo || !Number.isSafeInteger(tileInfo.tx) || !Number.isSafeInteger(tileInfo.ty) ||
          !Number.isSafeInteger(tileInfo.width) || !Number.isSafeInteger(tileInfo.height) ||
          !Number.isSafeInteger(tileInfo.bytes) || tileInfo.tx < 0 || tileInfo.ty < 0 || tileInfo.bytes < 0 ||
          tileInfo.bytes > payloadEnd - offset) throw new Error('Повреждены данные тайла слоя.');
      const tileX = tileInfo.tx * LAYER_TILE_SIZE;
      const tileY = tileInfo.ty * LAYER_TILE_SIZE;
      const expectedWidth = Math.min(LAYER_TILE_SIZE, root.width - tileX);
      const expectedHeight = Math.min(LAYER_TILE_SIZE, root.height - tileY);
      const key = layerTileKey(tileInfo.tx, tileInfo.ty);
      const hasSolidColor = root.version >= 4 && Object.hasOwn(tileInfo, 'solidColor');
      if (hasSolidColor && !isValidTileSolidColor(tileInfo.solidColor)) {
        throw new Error('Некорректный сплошной цвет тайла.');
      }
      if (expectedWidth < 1 || expectedHeight < 1 || tileInfo.width !== expectedWidth ||
          tileInfo.height !== expectedHeight || item._seenTiles.has(key) ||
          (hasSolidColor ? tileInfo.bytes !== 0 : tileInfo.bytes < 1)) {
        throw new Error('Некорректные координаты или размеры тайла.');
      }
      item._seenTiles.add(key);
      const surface = item._surface;
      if (hasSolidColor) {
        // Keep a transparent override until baseColor is known. Without the
        // base color, setSolidTile() correctly treats it as an empty tile,
        // but that would lose a valid transparent exception when baseColor
        // appears later in the JSON object.
        if (!surface.baseColor && tileInfo.solidColor[3] === 0) {
          surface.getTile(tileInfo.tx, tileInfo.ty, true).setSolidColor(tileInfo.solidColor);
          surface.touch();
        } else {
          surface.setSolidTile(tileInfo.tx, tileInfo.ty, tileInfo.solidColor);
        }
        updateImportProgress();
        return;
      }
      const pngBlob = file.slice(offset, offset + tileInfo.bytes, 'image/png');
      offset += tileInfo.bytes;
      const pngDimensions = await readPngDimensions(pngBlob);
      if (pngDimensions.width !== expectedWidth || pngDimensions.height !== expectedHeight) throw new Error('Размер PNG тайла не соответствует документу.');
      assertDocumentLoadToken(loadToken);
      const bitmap = await decodeProjectTileBlob(pngBlob, root.version === 6 ? projectChecksum : null, loadToken);
      try {
        assertDocumentLoadToken(loadToken);
        const width = bitmap.width || bitmap.naturalWidth;
        const height = bitmap.height || bitmap.naturalHeight;
        if (width !== expectedWidth || height !== expectedHeight) throw new Error('Размер тайла не соответствует документу.');
        const tile = surface.getTile(tileInfo.tx, tileInfo.ty, true);
        tile.solidColor = null;
        tile.canvas.getContext('2d').drawImage(bitmap, 0, 0);
        surface.touch();
        surface.removeTileIfEmpty(tileInfo.tx, tileInfo.ty);
      } finally {
        if (bitmap.close) bitmap.close();
      }
      updateImportProgress();
    },
    async endLayer(item, index, root) {
      assertDocumentLoadToken(loadToken);
      const layerMetadata = readLayerMetadata(item, index);
      if (root.version >= 3) {
        if (!item.hasTiles || !item._surface) throw new Error('Повреждены метаданные тайлов слоя.');
        if (root.version >= 5 && item.baseColor !== null && item.baseColor !== undefined) {
          if (!Array.isArray(item.baseColor) || item.baseColor.length !== 4 ||
              !item.baseColor.every(value => Number.isInteger(value) && value >= 0 && value <= 255) || item.baseColor[3] === 0) {
            throw new Error('Некорректный базовый цвет слоя.');
          }
          item._surface.setBaseColor(item.baseColor, false, true);
          // A property-order-independent parse may have staged solid tiles
          // before the base color was known. Remove any now-redundant copies
          // of the base color without allocating a second tile list.
          for (const tile of item._surface.tiles.values()) {
            if (tile.solidColor && tile.solidColor.every((value, channel) => value === item.baseColor[channel])) {
              item._surface.removeTile(tile.tx, tile.ty);
            }
          }
        } else if (!item._surface.baseColor) {
          // A transparent solid tile is redundant without a base color.
          // Remove staging entries in-place so large tile lists stay streamed.
          for (const tile of item._surface.tiles.values()) {
            if (tile.solidColor && tile.solidColor[3] === 0) {
              item._surface.removeTile(tile.tx, tile.ty);
            }
          }
        }
        decodedLayers.push({
          ...layerMetadata,
          canvas: item._surface,
        });
        loadingSurfaces.delete(item._surface);
        item._surface = null;
        item._seenTiles = null;
        updateImportProgress(decodedLayers.length);
        return;
      }
      if (!Number.isSafeInteger(item.bytes) || item.bytes < 1 || item.bytes > payloadEnd - offset) throw new Error('Повреждены данные слоя.');
      const pngBlob = file.slice(offset, offset + item.bytes, 'image/png');
      offset += item.bytes;
      const pngDimensions = await readPngDimensions(pngBlob);
      if (pngDimensions.width !== root.width || pngDimensions.height !== root.height) throw new Error('Размер PNG слоя не соответствует размерам документа.');
      assertDocumentLoadToken(loadToken);
      const bitmap = await decodeImageBlob(pngBlob, loadToken?.signal);
      try {
        assertDocumentLoadToken(loadToken);
        const width = bitmap.width || bitmap.naturalWidth;
        const height = bitmap.height || bitmap.naturalHeight;
        if (width !== root.width || height !== root.height) throw new Error('Размер слоя не соответствует размерам документа.');
        const surface = createLayerSurface(width, height);
        surface.getContext('2d').drawImage(bitmap, 0, 0);
        for (const tile of surface.tileEntries()) surface.removeTileIfEmpty(tile.tx, tile.ty);
        decodedLayers.push({ ...layerMetadata, canvas: surface });
        updateImportProgress(decodedLayers.length);
      } finally {
        if (bitmap.close) bitmap.close();
      }
    },
    abort() {
      discardDecodedLayers();
    },
  };
  try {
    await parseProjectMetadata(metadataBlob, loadToken, layerHandlers, {
      mode: 'layers',
      rootMetadata: meta,
      onBytes: bytes => {
        if (metadataChecksum) metadataChecksum.update(bytes);
        layerMetadataBytesRead += bytes.byteLength;
        updateImportProgress();
      },
    });
    if (projectChecksum) assertProjectChecksum(projectChecksum, metadataChecksum, metadataBlob.size, expectedChecksum);
    if (decodedLayers.length !== meta.layerCount) throw new Error('Количество загруженных слоёв не соответствует метаданным проекта.');
  } catch (error) {
    discardDecodedLayers();
    throw error;
  }
  let committed = false, previousState = null;
  let previousRecoveryRequired = documentRecoveryRequired;
  let previousLastCursorCanvas = lastCursorCanvas ? { ...lastCursorCanvas } : null;
  try {
    if (offset !== payloadEnd) throw new Error('В файле присутствуют лишние или повреждённые данные.');
    updateImportProgress(decodedLayers.length);
    reportProgress('Завершение открытия проекта…', 98);
    assertDocumentLoadToken(loadToken);
    const nextActiveIndex = clamp(Number.isInteger(meta.activeLayerIndex) ? meta.activeLayerIndex : 0, 0, decodedLayers.length - 1);
    const baseline = documentSnapshot(decodedLayers, meta.width, meta.height, nextActiveIndex, null, null, 0, 0);
    previousState = { ...state, view: { ...state.view }, textStyle: { ...state.textStyle } };
    previousRecoveryRequired = documentRecoveryRequired;
    previousLastCursorCanvas = lastCursorCanvas ? { ...lastCursorCanvas } : null;
    assertDocumentLoadToken(loadToken);
    committed = true;
    state.canvasW = meta.width; state.canvasH = meta.height; state.layers = decodedLayers;
    state.historyViewCompensationX = 0; state.historyViewCompensationY = 0;
    state.activeLayerIndex = nextActiveIndex;
    state.selection = null; state.floating = null; state.lastFill = null; state.lastWand = null;
    const cfg = meta.settings || {};
    if (Array.isArray(cfg.primary) && cfg.primary.length === 4) state.primary = cfg.primary.map(c255);
    if (Array.isArray(cfg.secondary) && cfg.secondary.length === 4) state.secondary = cfg.secondary.map(c255);
    if (Number.isSafeInteger(cfg.gridSize) && cfg.gridSize >= 1) state.gridSize = Math.floor(cfg.gridSize);
    if (Number.isFinite(cfg.multiplier) && cfg.multiplier >= 1) {
      const multiplier = Math.floor(cfg.multiplier);
      if (Number.isSafeInteger(multiplier) && Number.isSafeInteger(2 * multiplier - 1)) state.multiplier = multiplier;
    }
    if (Number.isFinite(cfg.sensitivity)) {
      const legacyPercent = cfg.sensitivityScale !== 255;
      state.sensitivity = clamp(Math.round(legacyPercent ? cfg.sensitivity * 255 / 100 : cfg.sensitivity), 0, 255);
    }
    if (Number.isSafeInteger(cfg.stylusSize) && cfg.stylusSize >= 1) state.stylusSize = cfg.stylusSize;
    if (Number.isSafeInteger(cfg.rectangleThickness) && cfg.rectangleThickness >= 1) {
      state.rectangleThickness = cfg.rectangleThickness;
    }
    if (Number.isSafeInteger(cfg.rectangleCornerDegree)) {
      state.rectangleCornerDegree = clamp(cfg.rectangleCornerDegree, 0, 360);
    }
    if (typeof cfg.gridEnabled === 'boolean') state.gridEnabled = cfg.gridEnabled;
    if (typeof cfg.fontFamily === 'string') state.fontFamily = resolveFontFamily(cfg.fontFamily);
    if (Number.isFinite(cfg.fontSize) && cfg.fontSize > 0 && Number.isSafeInteger(Math.round(cfg.fontSize * 10)) &&
        Number.isSafeInteger(Math.round(cfg.fontSize * 2))) state.fontSize = cfg.fontSize;
    if (cfg.textStyle && typeof cfg.textStyle === 'object') {
      const style = cfg.textStyle;
      state.textStyle = {
        ...state.textStyle,
        bold: typeof style.bold === 'boolean' ? style.bold : state.textStyle.bold,
        italic: typeof style.italic === 'boolean' ? style.italic : state.textStyle.italic,
        underline: typeof style.underline === 'boolean' ? style.underline : state.textStyle.underline,
        strike: typeof style.strike === 'boolean' ? style.strike : state.textStyle.strike,
        smooth: typeof style.smooth === 'boolean' ? style.smooth : state.textStyle.smooth,
        align: ['left', 'center', 'right'].includes(style.align) ? style.align : state.textStyle.align,
      };
    }
    const validTools = new Set(['stylus','select','wand','colors','text','arrow','rectangle']);
    state.tool = validTools.has(cfg.tool) ? cfg.tool : null;
    state.history = [baseline]; state.historyIndex = 0; rebuildHistoryCanvasIndex();
    setDocumentRecoveryRequired(false);
    lastCursorCanvas = null;
    markDocumentRevision();
    invalidateMaskCaches(); invalidateComposite(); updateHistoryButtons();
    $('#multiplierInput').value = state.multiplier;
    $('#gridSizeInput').value = state.gridSize;
    updateLayerList({ revealActive: true }); updateSwatches(); buildPalette(); buildExtra(); updateCursor(); updateInfo(); zoomFit();
    const gridButton = $('[data-act="toggleGrid"]'); if (gridButton) gridButton.classList.toggle('active', state.gridEnabled);
    $$('#toolsGroup .btn').forEach(b => b.classList.toggle('active', b.dataset.tool === state.tool));
    syncPressedAccessibility(document);
    removeTextFieldDOM();
    reportProgress('Проект открыт.', 100);
    return true;
  } catch (err) {
    if (committed && previousState) {
      Object.assign(state, previousState);
      setDocumentRecoveryRequired(previousRecoveryRequired);
      lastCursorCanvas = previousLastCursorCanvas ? { ...previousLastCursorCanvas } : null;
      rebuildHistoryCanvasIndex();
      invalidateMaskCaches(); invalidateComposite();
      try {
        $('#multiplierInput').value = state.multiplier;
        $('#gridSizeInput').value = state.gridSize;
        const gridButton = $('[data-act="toggleGrid"]');
        if (gridButton) gridButton.classList.toggle('active', state.gridEnabled);
        $$('#toolsGroup .btn').forEach(button => button.classList.toggle('active', button.dataset.tool === state.tool));
        syncPressedAccessibility(document);
        const fontSelect = $('#fontSelect');
        if (fontSelect) { fontSelect.textContent = resolveFontFamily(state.fontFamily); fontSelect.style.fontFamily = fontFamilyCss(state.fontFamily); }
        updateLayerList({ revealActive: true }); updateSwatches(); buildPalette(); buildExtra(); updateCursor(); updateInfo(); renderBase(); updateHistoryButtons();
        if (state.textField) applyTextFieldDOM(state.textField);
      } catch (uiErr) { console.error('UI rollback failed:', uiErr); }
    }
    discardDecodedLayers();
    throw err;
  }
}

