'use strict';

let sensitivityKeyboardRequested = null;
let sensitivityKeyboardPumpActive = false;

function completeToolChange(t) {
  if (state.floating && t !== 'arrow' && commitFloating() === false) return false;
  state.tool = t;
  $$('#toolsGroup .btn').forEach(button => {
    const active = button.dataset.tool === t;
    button.classList.toggle('active', active);
  });
  if (typeof syncPressedAccessibility === 'function') syncPressedAccessibility($('#toolsGroup'));
  updateCursor();
  buildExtra();
  renderBase();
  return true;
}

function setTool(t) {
  if (savingProject || documentRecoveryRequired || hasActiveDocumentGesture()) return false;
  if (state.tool === t) return true;
  if (state.textField) return runAfterTextCommit(rasterizeTextField(state.textField, false), () => completeToolChange(t));
  return completeToolChange(t);
}

function updateSensField() {
  const field = $('#sensField');
  if (field) {
    const tolerance = sensitivityTolerance();
    field.textContent = String(tolerance);
    field.setAttribute('aria-valuenow', String(tolerance));
    field.setAttribute('aria-valuetext', `${tolerance} из 255`);
    field.style.background = sensGradient(tolerance * 100 / 255);
  }
}

function sensitivitySliderKeydown(event) {
  let steps = 0;
  let absoluteTarget = null;
  if (event.key === 'ArrowRight' || event.key === 'ArrowUp') steps = event.shiftKey ? 10 : 1;
  else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') steps = event.shiftKey ? -10 : -1;
  else if (event.key === 'PageUp') steps = 10;
  else if (event.key === 'PageDown') steps = -10;
  else if (event.key === 'Home') absoluteTarget = 0;
  else if (event.key === 'End') absoluteTarget = 255;
  else return;

  // During our own asynchronous sensitivity recalculation, accept repeated
  // key presses and queue their final target. Other document gestures remain
  // blocking, and pointer-drag adjustments keep their existing semantics.
  if (savingProject || documentRecoveryRequired || sensitivityDragActive ||
      (hasActiveDocumentGesture() && !sensitivityKeyboardPumpActive)) return;

  event.preventDefault();
  const base = sensitivityKeyboardRequested === null
    ? sensitivityTolerance()
    : sensitivityKeyboardRequested;
  sensitivityKeyboardRequested = absoluteTarget === null
    ? clamp(base + steps * SENSITIVITY_STEP, 0, 255)
    : absoluteTarget;

  if (!sensitivityKeyboardPumpActive) {
    sensitivityKeyboardPumpActive = true;
    void pumpSensitivityKeyboardAdjustments();
  }
}

async function pumpSensitivityKeyboardAdjustments() {
  try {
    while (sensitivityKeyboardRequested !== null) {
      if (savingProject || documentRecoveryRequired || sensitivityDragActive || hasActiveDocumentGesture()) {
        sensitivityKeyboardRequested = null;
        break;
      }

      const target = sensitivityKeyboardRequested;
      sensitivityKeyboardRequested = null;
      const delta = target - sensitivityTolerance();
      if (!delta) continue;

      let success = false;
      try {
        success = await adjustSens(delta);
      } catch (error) {
        console.error('Не удалось применить изменение чувствительности с клавиатуры:', error);
        showOperationError('Не удалось изменить чувствительность. Предыдущее состояние сохранено.');
      }
      if (!success) {
        // adjustSens restores its checkpoint on failure. Discard queued keys
        // rather than applying them to a state the user did not request.
        sensitivityKeyboardRequested = null;
        break;
      }
    }
  } finally {
    sensitivityKeyboardRequested = null;
    sensitivityKeyboardPumpActive = false;
  }
}

function captureSensitivityCheckpoint(options = {}) {
  const checkpoint = {
    sensitivity: state.sensitivity,
    selection: state.selection,
    lastFill: state.lastFill,
    lastWand: state.lastWand,
    historyIndex: state.historyIndex,
    historyEntry: state.history[state.historyIndex],
  };
  if (options.preserveHistoryBranch) {
    checkpoint.historyArray = state.history;
    checkpoint.historyTail = state.history.slice(state.historyIndex + 1);
    checkpoint.historyCoverageRetention = retainHistoryCoverageStoresForRange(
      Math.max(0, checkpoint.historyIndex), state.history.length - 1,
    );
  }
  checkpoint.historyPayloadRetention = retainHistorySnapshots([
    checkpoint.historyEntry,
    ...(checkpoint.historyTail || []),
  ]);
  return checkpoint;
}

function releaseSensitivityCheckpointCoverage(checkpoint) {
  if (!checkpoint) return false;
  let released = false;
  const coverageRetention = checkpoint.historyCoverageRetention;
  if (coverageRetention) {
    checkpoint.historyCoverageRetention = null;
    released = releaseHistoryCoverageStoresRetention(coverageRetention) || released;
  }
  const payloadRetention = checkpoint.historyPayloadRetention;
  if (payloadRetention) {
    checkpoint.historyPayloadRetention = null;
    released = releaseHistorySnapshotsRetention(payloadRetention) || released;
  }
  return released;
}

function restoreSensitivityCheckpoint(checkpoint) {
  try {
    let restored = true;
    const entry = checkpoint.historyEntry;
    const currentEntry = state.history[state.historyIndex];
    if (entry && (currentEntry !== entry || state.historyIndex !== checkpoint.historyIndex)) {
      try {
        restored = restoreSnapshot(entry);
      } catch (error) {
        console.error('Не удалось восстановить историю после изменения чувствительности:', error);
        restored = false;
      }
    }
    if (restored && checkpoint.historyArray) {
      try {
        const history = checkpoint.historyArray;
        const index = checkpoint.historyIndex;
        if (index >= 0 && checkpoint.historyEntry) history[index] = checkpoint.historyEntry;
        history.length = Math.max(0, index + 1);
        for (const snapshotEntry of checkpoint.historyTail) history.push(snapshotEntry);
        state.history = history;
        state.historyIndex = index;
        rebuildHistoryCanvasIndex();
        updateHistoryButtons();
      } catch (error) {
        console.error('Не удалось восстановить ветвь истории после отмены чувствительности:', error);
        restored = false;
      }
    } else if (restored && entry) {
      let entryIndex = state.history.indexOf(entry);
      if (entryIndex < 0) {
        entryIndex = clamp(checkpoint.historyIndex, 0, Math.max(0, state.history.length - 1));
        state.history[entryIndex] = entry;
      }
      state.historyIndex = entryIndex;
      try {
        rebuildHistoryCanvasIndex();
      } catch (error) {
        console.error('Не удалось обновить индекс истории после изменения чувствительности:', error);
        restored = false;
      }
    }
    state.sensitivity = checkpoint.sensitivity;
    state.selection = checkpoint.selection;
    state.lastFill = checkpoint.lastFill
      ? { ...checkpoint.lastFill, historyIndex: state.historyIndex }
      : checkpoint.lastFill;
    state.lastWand = checkpoint.lastWand
      ? { ...checkpoint.lastWand, historyIndex: state.historyIndex }
      : checkpoint.lastWand;
    if (!restored) setDocumentRecoveryRequired(true);
    updateSensField();
    invalidateMaskCaches();
    updateInfo();
    renderOverlay();
    return restored;
  } finally {
    releaseSensitivityCheckpointCoverage(checkpoint);
  }
}

async function adjustSens(d) {
  if (savingProject || documentRecoveryRequired || hasActiveDocumentGesture()) return false;
  const checkpoint = captureSensitivityCheckpoint({ preserveHistoryBranch: true });
  try {
    const toleranceSteps = Number.isFinite(Number(d)) ? Math.trunc(Number(d)) : 0;
    const nextTolerance = clamp(sensitivityTolerance(checkpoint.sensitivity) + toleranceSteps, 0, 255);
    if (nextTolerance === sensitivityTolerance(checkpoint.sensitivity)) return false;
    state.sensitivity = nextTolerance;
    updateSensField();
    let success = true;
    if (state.tool === 'colors' && state.lastFill) {
      success = await reapplyFill(state.lastFill.btn);
    } else if (state.tool === 'wand' && state.lastWand) {
      success = await reapplyLastWandSelection();
    }
    if (!success) {
      restoreSensitivityCheckpoint(checkpoint);
      return false;
    }
    return true;
  } catch (error) {
    const restored = restoreSensitivityCheckpoint(checkpoint);
    console.error('Не удалось обновить результат инструмента при изменении чувствительности:', error);
    showOperationError(restored
      ? 'Не удалось обновить область. Предыдущее состояние восстановлено.'
      : 'Не удалось полностью восстановить предыдущую область. Документ требует восстановления.');
    return false;
  } finally {
    releaseSensitivityCheckpointCoverage(checkpoint);
  }
}

function startSensDrag(e) {
  if (e.button !== 0 || savingProject || documentRecoveryRequired || hasActiveDocumentGesture()) return;
  const sliderRect = e.currentTarget.getBoundingClientRect();
  const originalCheckpoint = captureSensitivityCheckpoint({ preserveHistoryBranch: true });
  const toleranceAt = clientX => {
    const fraction = sliderRect.width > 0 ? clamp((clientX - sliderRect.left) / sliderRect.width, 0, 1) : 0;
    return Math.round(fraction * 255);
  };
  const pointerId = e.pointerId;
  const pointerGesture = {
    pointerType: e.pointerType,
    button: e.button,
    buttonMask: selectionPointerButtonMask(e.button),
  };
  const sensitivityAtPointer = toleranceAt;
  let requestedSensitivity = originalCheckpoint.sensitivity;
  let appliedSensitivity = originalCheckpoint.sensitivity;
  let running = false;
  let ended = false;
  let cancelled = false;
  let changed = false;
  let finished = false;
  let lastPointerClientX = Number.isFinite(e.clientX) ? e.clientX : null;
  sensitivityDragActive = true;

  const cleanupListeners = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('mouseup', onMouseUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('blur', onBlur);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };

  const restoreInitialState = () => restoreSensitivityCheckpoint(originalCheckpoint);

  const finish = () => {
    if (finished || running || !ended) return;
    finished = true;
    try {
      if (cancelled && changed && !restoreInitialState()) {
        showOperationError('Не удалось полностью отменить изменение чувствительности. Документ требует восстановления.');
      } else if (cancelled) {
        state.sensitivity = originalCheckpoint.sensitivity;
        updateSensField();
      }
    } finally {
      releaseSensitivityCheckpointCoverage(originalCheckpoint);
      sensitivityDragActive = false;
    }
  };

  const applySensitivity = async value => {
    state.sensitivity = value;
    updateSensField();
    if (state.tool === 'colors' && state.lastFill) return reapplyFill(state.lastFill.btn);
    if (state.tool === 'wand' && state.lastWand) {
      return reapplyLastWandSelection();
    }
    return true;
  };

  const pump = async () => {
    if (running || finished) return;
    running = true;
    while (!cancelled && requestedSensitivity !== appliedSensitivity) {
      const next = requestedSensitivity;
      const checkpoint = captureSensitivityCheckpoint();
      let success = false;
      let operationError = null;
      try {
        success = await applySensitivity(next);
      } catch (error) {
        operationError = error;
      }
      if (!success) {
        const restored = restoreSensitivityCheckpoint(checkpoint);
        if (operationError && !isPixelAbortError(operationError)) {
          console.error('Не удалось пересчитать инструмент при изменении чувствительности:', operationError);
          showOperationError(restored
            ? 'Не удалось пересчитать область. Предыдущее состояние восстановлено.'
            : 'Не удалось восстановить предыдущую область. Документ требует восстановления.');
        } else if (!restored) {
          showOperationError('Не удалось восстановить предыдущую область. Документ требует восстановления.');
        }
        state.sensitivity = appliedSensitivity;
        requestedSensitivity = appliedSensitivity;
        updateSensField();
        break;
      }
      appliedSensitivity = next;
      changed = true;
    }
    running = false;
    finish();
  };

  const requestSensitivityAt = event => {
    if (!Number.isFinite(event?.clientX)) return;
    requestedSensitivity = sensitivityAtPointer(event.clientX);
    if (event.type !== 'mouseup') lastPointerClientX = event.clientX;
  };

  const completeGesture = (event, useEventPosition = true) => {
    if (ended || finished) return;
    if (useEventPosition) requestSensitivityAt(event);
    ended = true;
    cleanupListeners();
    void pump();
    finish();
  };

  const move = event => {
    if (event.pointerId !== pointerId || ended || finished) return;
    if (pointerGesture.pointerType === 'mouse' && event.pointerType === 'mouse' &&
        typeof event.buttons === 'number' && (event.buttons & pointerGesture.buttonMask) === 0) {
      completeGesture(event);
      return;
    }
    requestSensitivityAt(event);
    void pump();
  };

  const onUp = event => {
    if (event.pointerId !== pointerId || ended || finished ||
        !isSelectionPointerButtonReleased(pointerGesture, event)) return;
    completeGesture(event);
  };

  const onMouseUp = event => {
    if (pointerGesture.pointerType !== 'mouse' || event.button !== pointerGesture.button) return;
    const samePointerPixel = Number.isFinite(lastPointerClientX) && Number.isFinite(event.clientX) &&
      Math.round(lastPointerClientX) === Math.round(event.clientX);
    completeGesture(event, !samePointerPixel);
  };

  const cancelGesture = () => {
    if (ended || finished) return;
    ended = true;
    cancelled = true;
    cleanupListeners();
    cancelActivePixelOperation();
    void pump();
    finish();
  };

  const onCancel = event => {
    if (event.pointerId !== pointerId) return;
    cancelGesture();
  };

  const onBlur = () => cancelGesture();
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') cancelGesture();
  };

  requestedSensitivity = sensitivityAtPointer(e.clientX);
  void pump();
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('mouseup', onMouseUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('blur', onBlur);
  document.addEventListener('visibilitychange', onVisibilityChange);
}

