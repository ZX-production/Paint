'use strict';

const $ = document.querySelector.bind(document);

const $$ = s => [...document.querySelectorAll(s)];

function createCooperativeYieldController(budgetMs = 6) {
  const budget = Number.isFinite(budgetMs) && budgetMs > 0 ? budgetMs : 6;
  let deadline = performance.now() + budget;
  return {
    checkpoint(force = false) {
      if (!force && performance.now() < deadline) return null;
      return new Promise(resolve => setTimeout(() => {
        deadline = performance.now() + budget;
        resolve();
      }, 0));
    },
  };
}

const correctedViewportHeight = () => Math.max(1, (window.innerHeight || document.documentElement.clientHeight || 1) + 2);
const DVH_STEPS = [0.25, 0.4, 0.5, 0.6, 0.8, 1, 1.2, 1.25, 1.5, 2, 2.5, 3.5, 4.5, 5, 6, 7, 7.5, 15, 17, 19, 20.5, 25, 28, 52.5, 87.5, 100];
const dvhVarName = v => `--dvh-${String(v).replace('.', '-')}`;
function updateDvhCSSVariables() {
  const height = correctedViewportHeight();
  document.documentElement.style.setProperty('--viewport-height-corrected', `${height}px`);
  document.documentElement.style.setProperty('--layer-row-height', `${height * 3.5 / 100}px`);
  for (const step of DVH_STEPS) document.documentElement.style.setProperty(dvhVarName(step), `${height * step / 100}px`);
}
const dvh = v => correctedViewportHeight() * v / 100;
updateDvhCSSVariables();

let DPR = Math.max(1, devicePixelRatio || 1);

let DPRX = DPR, DPRY = DPR;

const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;

function sensitivityTolerance(value = state.sensitivity) {
  const number = Number(value);
  return clamp(Number.isFinite(number) ? Math.round(number) : 0, 0, 255);
}

const SENSITIVITY_STEP = 1;

const c255 = v => {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return clamp(Math.trunc(n), 0, 255);
};

const h2 = v => v.toString(16).padStart(2, '0').toUpperCase();

const rgbaHex = c => c.map(h2).join('');

const hexRgba = hex => {
  let s = (hex || '').replace(/[^0-9a-fA-F]/g, '');
  if (s.length === 6) s += 'FF';
  s = s.slice(0, 8).padEnd(8, 'F');
  return s.match(/../g).map(x => parseInt(x, 16) || 0);
};

function approxRgbaBytes(w, h) {
  try { return BigInt(w) * BigInt(h) * 4n; } catch (_) { return null; }
}

function formatByteEstimate(bytes) {
  if (bytes === null) return 'объём памяти не удалось оценить';
  const mib = Number(bytes) / (1024 * 1024);
  if (!Number.isFinite(mib)) return 'чрезвычайно большой объём памяти';
  if (mib < 1024) return `примерно ${Math.max(1, Math.round(mib))} МиБ`;
  return `примерно ${(mib / 1024).toFixed(2)} ГиБ`;
}

let canvasAllocationRecoveryActive = false;
let documentRecoveryRequired = false;
let documentRevision = 0;
let documentLoadSequence = 0;
let documentOpenReturnFocusCandidate = null;
function markDocumentRevision() {
  documentRevision++;
}

function snapshotDocumentLoadSettings() {
  const copyArray = value => Array.isArray(value) ? value.slice() : null;
  return {
    primary: copyArray(state.primary),
    secondary: copyArray(state.secondary),
    gridSize: state.gridSize,
    multiplier: state.multiplier,
    sensitivity: state.sensitivity,
    stylusSize: state.stylusSize,
    rectangleThickness: state.rectangleThickness,
    rectangleCornerDegree: state.rectangleCornerDegree,
    gridEnabled: state.gridEnabled,
    fontFamily: state.fontFamily,
    fontSize: state.fontSize,
    textStyle: state.textStyle ? { ...state.textStyle } : null,
    tool: state.tool,
  };
}

function documentLoadSettingsChanged(previous) {
  if (!previous) return true;
  const sameArray = (a, b) => {
    if (!Array.isArray(a) || !Array.isArray(b)) return a === b;
    return a.length === b.length && a.every((value, index) => value === b[index]);
  };
  const currentPrimary = Array.isArray(state.primary) ? state.primary : null;
  const currentSecondary = Array.isArray(state.secondary) ? state.secondary : null;
  const current = state.textStyle || null;
  return !sameArray(currentPrimary, previous.primary) || !sameArray(currentSecondary, previous.secondary) ||
    state.gridSize !== previous.gridSize || state.multiplier !== previous.multiplier ||
    state.sensitivity !== previous.sensitivity || state.stylusSize !== previous.stylusSize ||
    state.rectangleThickness !== previous.rectangleThickness ||
    state.rectangleCornerDegree !== previous.rectangleCornerDegree ||
    state.gridEnabled !== previous.gridEnabled || state.fontFamily !== previous.fontFamily ||
    state.fontSize !== previous.fontSize || state.tool !== previous.tool ||
    JSON.stringify(current) !== JSON.stringify(previous.textStyle);
}

function beginDocumentLoadToken(options = {}) {
  if (typeof closePasteConfirm === 'function' && typeof pendingPaste !== 'undefined' && pendingPaste) closePasteConfirm();
  const textField = state.textField;
  const controller = new AbortController();
  return {
    sequence: ++documentLoadSequence,
    controller,
    signal: controller.signal,
    revision: documentRevision,
    recoveryRequired: documentRecoveryRequired,
    saving: savingProject,
    layers: state.layers,
    width: state.canvasW,
    height: state.canvasH,
    activeLayerIndex: state.activeLayerIndex,
    historyEntry: state.history[state.historyIndex] || null,
    selection: state.selection,
    floating: state.floating,
    settings: snapshotDocumentLoadSettings(),
    trackSettings: options.trackSettings !== false,
    textField,
    text: textField?.el?.innerText ?? null,
    textStyle: textField?.style ? { ...textField.style } : null,
    textColor: Array.isArray(textField?.color) ? textField.color.slice() : null,
    textColorSource: textField?.colorSource ?? null,
    textLayerIndex: textField?.layerIndex ?? null,
    textGeometry: textField ? [textField.canvasX, textField.canvasY, textField.canvasW, textField.canvasH, textField.fontSize, textField.fontFamily, Number(textField.rotation) || 0] : null,
  };
}

function createDocumentLoadSupersededError() {
  const error = new Error('Загрузка заменена более новой операцией.');
  error.name = 'AbortError';
  error.code = 'DOCUMENT_LOAD_SUPERSEDED';
  return error;
}

function createDocumentLoadCancelledError() {
  const error = new Error('Загрузка отменена пользователем.');
  error.name = 'AbortError';
  error.code = 'DOCUMENT_LOAD_CANCELLED';
  return error;
}

function isDocumentLoadCancelled(error) {
  return error?.name === 'AbortError' && error?.code === 'DOCUMENT_LOAD_CANCELLED';
}

function cancelDocumentLoadToken(token) {
  if (!token || token.sequence !== documentLoadSequence || token.signal?.aborted) return false;
  token.controller?.abort(createDocumentLoadCancelledError());
  return true;
}

function isDocumentLoadSuperseded(error) {
  return error?.name === 'AbortError' && error?.code === 'DOCUMENT_LOAD_SUPERSEDED';
}

function isDocumentLoadConflict(error) {
  return error?.code === 'DOCUMENT_LOAD_CONFLICT';
}

function createDocumentLoadConflictError() {
  const error = new Error('Документ изменился во время подготовки операции. Повторите её для актуального документа.');
  error.code = 'DOCUMENT_LOAD_CONFLICT';
  return error;
}

function assertDocumentLoadToken(token) {
  if (!token || token.sequence !== documentLoadSequence) throw createDocumentLoadSupersededError();
  if (token.signal?.aborted) throw token.signal.reason || createDocumentLoadCancelledError();
  if (token.revision !== documentRevision ||
      savingProject !== token.saving || documentRecoveryRequired !== token.recoveryRequired || hasActiveDocumentGesture() ||
      state.layers !== token.layers || state.canvasW !== token.width || state.canvasH !== token.height ||
      state.activeLayerIndex !== token.activeLayerIndex || state.history[state.historyIndex] !== token.historyEntry ||
      state.selection !== token.selection || state.floating !== token.floating || state.textField !== token.textField ||
      (token.trackSettings && documentLoadSettingsChanged(token.settings)) ||
      (state.textField && (state.textField.el?.innerText ?? null) !== token.text) ||
      (state.textField && state.textField.layerIndex !== token.textLayerIndex) ||
      (state.textField && (state.textField.colorSource ?? null) !== token.textColorSource) ||
      (state.textField && !((Array.isArray(state.textField.color) && Array.isArray(token.textColor) &&
        state.textField.color.length === token.textColor.length && state.textField.color.every((value, index) => value === token.textColor[index])) ||
        (!state.textField.color && !token.textColor))) ||
      (state.textField && token.textGeometry.some((value, index) => value !== [state.textField.canvasX, state.textField.canvasY, state.textField.canvasW, state.textField.canvasH, state.textField.fontSize, state.textField.fontFamily, Number(state.textField.rotation) || 0][index])) ||
      (state.textField && JSON.stringify(state.textField.style || null) !== JSON.stringify(token.textStyle))) {
    throw createDocumentLoadConflictError();
  }
  return true;
}

let documentLoadingUiActive = false;
let documentLoadingUiSequence = 0;
let documentLoadingPreviousFocus = null;
let documentLoadingToken = null;

function rememberDocumentOpenReturnFocus(candidate) {
  documentOpenReturnFocusCandidate = candidate?.isConnected ? candidate : null;
}

function restoreDocumentOpenReturnFocus() {
  const candidate = documentOpenReturnFocusCandidate;
  documentOpenReturnFocusCandidate = null;
  if (candidate?.isConnected && candidate.getClientRects?.().length) candidate.focus?.({ preventScroll: true });
}

function updateDocumentLoadingUi(loadToken, message, progress = null) {
  if (!documentLoadingUiActive || loadToken?.sequence !== documentLoadingUiSequence) return;
  const messageElement = $('#documentLoadMessage');
  const progressElement = $('#documentLoadProgress');
  if (messageElement) messageElement.textContent = String(message || 'Открытие файла…');
  if (!progressElement) return;
  if (Number.isFinite(progress)) {
    progressElement.value = clamp(progress, 0, 100);
  } else {
    progressElement.removeAttribute('value');
  }
}

function beginDocumentLoadingUi(loadToken, message = 'Открытие файла…') {
  const overlay = $('#documentLoadOverlay');
  if (!overlay || !loadToken) return;
  if (!documentLoadingUiActive) {
    const active = document.activeElement;
    const candidate = documentOpenReturnFocusCandidate;
    documentOpenReturnFocusCandidate = null;
    documentLoadingPreviousFocus = candidate?.isConnected && candidate.getClientRects?.().length ? candidate :
      active && active !== document.body && active.id !== 'fileOpen' && active.getClientRects?.().length ? active : null;
  }
  documentLoadingToken = loadToken;
  documentLoadingUiSequence = loadToken.sequence;
  documentLoadingUiActive = true;
  overlay.classList.add('open');
  overlay.setAttribute('aria-hidden', 'false');
  const cancelButton = $('#documentLoadCancel');
  if (cancelButton) cancelButton.disabled = false;
  updateDocumentLoadingUi(loadToken, message, null);
  cancelButton?.focus({ preventScroll: true });
}

function endDocumentLoadingUi(loadToken) {
  if (!documentLoadingUiActive || loadToken?.sequence !== documentLoadingUiSequence) return;
  const overlay = $('#documentLoadOverlay');
  documentLoadingUiActive = false;
  documentLoadingUiSequence = 0;
  documentLoadingToken = null;
  const cancelButton = $('#documentLoadCancel');
  if (cancelButton) cancelButton.disabled = false;
  overlay?.classList.remove('open');
  overlay?.setAttribute('aria-hidden', 'true');
  const previousFocus = documentLoadingPreviousFocus;
  documentLoadingPreviousFocus = null;
  const fallbackFocus = $('[data-act="open"]');
  const target = previousFocus?.isConnected && previousFocus.getClientRects?.().length ? previousFocus : fallbackFocus;
  target?.focus?.({ preventScroll: true });
}

function cancelDocumentLoadingUi() {
  if (!documentLoadingUiActive || !cancelDocumentLoadToken(documentLoadingToken)) return;
  const cancelButton = $('#documentLoadCancel');
  if (cancelButton) cancelButton.disabled = true;
  updateDocumentLoadingUi(documentLoadingToken, 'Отмена загрузки…', null);
}

$('#documentLoadCancel')?.addEventListener('click', cancelDocumentLoadingUi);

function blockDocumentLoadingInput(event) {
  if (!documentLoadingUiActive) return;
  if (event.type === 'pointerdown' && event.target?.closest?.('#documentLoadCancel')) return;
  if (event.type === 'keydown') {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      cancelDocumentLoadingUi();
      return;
    }
    if ((event.key === 'Enter' || event.key === ' ') && event.target?.closest?.('#documentLoadCancel')) return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
}

window.addEventListener('keydown', blockDocumentLoadingInput, true);
document.addEventListener('pointerdown', blockDocumentLoadingInput, true);
document.addEventListener('wheel', blockDocumentLoadingInput, { capture: true, passive: false });

function releaseTransientCanvasCaches() {
  try { if (typeof invalidateCompositeCache === 'function') invalidateCompositeCache(); } catch (err) { console.error('Не удалось освободить кэш композиции:', err); }
  try { if (typeof invalidateMaskCaches === 'function') invalidateMaskCaches(); } catch (err) { console.error('Не удалось освободить кэш масок:', err); }
  try { if (typeof releaseFloatingPreviewScratch === 'function') releaseFloatingPreviewScratch(); } catch (err) { console.error('Не удалось освободить буфер предпросмотра:', err); }
  try { if (typeof releaseFloatingMaskEdgeScratch === 'function') releaseFloatingMaskEdgeScratch(); } catch (err) { console.error('Не удалось освободить буферы границ выделения:', err); }
  try { if (typeof releaseTextPreviewCaches === 'function') releaseTextPreviewCaches(); } catch (err) { console.error('Не удалось освободить кэш текстового предпросмотра:', err); }
  try { if (typeof releaseLayerSurfaceScratchCaches === 'function') releaseLayerSurfaceScratchCaches(); } catch (err) { console.error('Не удалось освободить служебные буферы слоёв:', err); }
  try { if (typeof releaseRectangleScratch === 'function') releaseRectangleScratch(); } catch (err) { console.error('Не удалось освободить временные буферы прямоугольника:', err); }
  try { checkerPattern = null; checkerPatternSize = 0; } catch (_) {}
}

function isCanvasMemoryPressureError(error, seen = new Set()) {
  if (!error || seen.has(error)) return false;
  seen.add(error);
  const name = String(error.name || '');
  const message = String(error.message || '');
  if (name === 'OutOfMemoryError' || name === 'QuotaExceededError' || name === 'CanvasContextUnavailableError' ||
      /out of memory|memory allocation failed|not enough memory|failed to allocate|allocation failed|2d context.*unavailable|graphics context.*unavailable/i.test(message)) return true;
  return isCanvasMemoryPressureError(error.cause, seen);
}

function createCanvasSurface(w, h, contextOptions) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  if (canvas.width !== w || canvas.height !== h) {
    throw new RangeError('Заданный размер не поддерживается Canvas API этого браузера.');
  }
  const context = canvas.getContext('2d', contextOptions);
  if (!context) {
    const error = new Error('Браузер не смог выделить графический контекст Canvas.');
    error.name = 'CanvasContextUnavailableError';
    throw error;
  }
  return canvas;
}

function canvasAllocationError(w, h, cause) {
  return new Error(`Не удалось выделить холст ${w} × ${h} px (${formatByteEstimate(approxRgbaBytes(w, h))} для одной RGBA-поверхности). Браузеру не хватило ресурсов.`, { cause });
}

const newCanvas = (w, h, contextOptions = undefined) => {
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 1 || h < 1) {
    throw new RangeError('Размеры графической поверхности должны быть положительными целыми числами.');
  }
  const create = () => createCanvasSurface(w, h, contextOptions);
  try {
    return create();
  } catch (firstError) {
    if (firstError instanceof RangeError || firstError?.name === 'IndexSizeError') throw firstError;
    if (!isCanvasMemoryPressureError(firstError)) throw firstError;
    let error = firstError;
    if (!canvasAllocationRecoveryActive) {
      canvasAllocationRecoveryActive = true;
      try {
        releaseTransientCanvasCaches();
        try { return create(); }
        catch (retryError) {
          if (retryError instanceof RangeError || retryError?.name === 'IndexSizeError') throw retryError;
          if (!isCanvasMemoryPressureError(retryError)) throw retryError;
          error = retryError;
        }
      } finally { canvasAllocationRecoveryActive = false; }
    }
    throw canvasAllocationError(w, h, error);
  }
};

const newTransientCanvas = (w, h) => newCanvas(w, h);

const newPixelCanvas = (w, h) => newCanvas(w, h, { willReadFrequently: true });

const PANEL = '#palettePanel,#layersPanel,#fontsPanel,#canvasSetupPanel,#topPanel,#canvasSetupBackdrop,#pasteConfirmPanel,#pasteConfirmBackdrop,#saveProgressOverlay,#documentLoadOverlay';

const onPanel = t => !!(t?.closest?.(PANEL));

const isOpen = id => $('#' + id).classList.contains('open');

const state = {
  canvasW: 1890, canvasH: 945,
  layers: [], activeLayerIndex: 0,
  view: { x: 0, y: 0, scale: 1 },
  historyViewCompensationX: 0, historyViewCompensationY: 0,
  tool: null,
  primary: [255, 255, 255, 255], secondary: [0, 0, 0, 255],
  gridEnabled: false, gridSize: 10,
  multiplier: 4, sensitivity: 128, stylusSize: 1,
  rectangleThickness: 1, rectangleCornerDegree: 0,
  fontFamily: DEFAULT_FONT_FAMILY, fontSize: 25,
  textStyle: { bold: false, italic: false, underline: false, strike: false, smooth: false, align: 'left' },
  selection: null, floating: null, lastFill: null, lastWand: null,
  history: [], historyIndex: -1, textField: null,
};

let lastResizeModifier = null;
let shiftDown = false, ctrlDown = false;
const modifierKeyOf = e => {
  if (e.key === 'Shift') return 'shift';
  if (e.key === 'Control' || e.key === 'Meta') return 'ctrl';
  return null;
};
window.addEventListener('keydown', e => {
  const k = modifierKeyOf(e);
  if (k === 'shift') { shiftDown = true; lastResizeModifier = 'shift'; }
  else if (k === 'ctrl') { ctrlDown = true; lastResizeModifier = 'ctrl'; }
}, true);
window.addEventListener('keyup', e => {
  const k = modifierKeyOf(e);
  if (k === 'shift') { shiftDown = false; if (lastResizeModifier === 'shift') lastResizeModifier = ctrlDown ? 'ctrl' : null; }
  else if (k === 'ctrl') { ctrlDown = false; if (lastResizeModifier === 'ctrl') lastResizeModifier = shiftDown ? 'shift' : null; }
}, true);
window.addEventListener('blur', () => { shiftDown = false; ctrlDown = false; lastResizeModifier = null; });

let lastCursorCanvas = null, internalClipboard = null, pendingPaste = null;

let savingProject = false;
let activeSaveKind = null;
let activeSaveController = null;
let activeSaveAbortHandler = null;
let activeSaveCancelable = true;
let documentSaveReturnFocusCandidate = null;
let saveProgressUiActive = false;
let saveProgressPreviousFocus = null;
let saveProgressLastBucket = null;
let saveProgressLastStage = null;

function createDocumentSaveCancelledError() {
  const error = new Error('Сохранение отменено пользователем.');
  error.name = 'AbortError';
  error.code = 'SAVE_CANCELLED';
  return error;
}

function throwIfDocumentSaveCancelled(signal) {
  if (signal?.aborted) throw signal.reason || createDocumentSaveCancelledError();
}

function isDocumentSaveCancelled(error, signal = null) {
  return Boolean(signal?.aborted || error?.code === 'SAVE_CANCELLED');
}

function beginDocumentSaveProgressUi(controller, kind, abortHandler = null) {
  if (!controller || typeof controller.abort !== 'function') throw new TypeError('Для сохранения требуется AbortController.');
  const overlay = document.getElementById('saveProgressOverlay');
  const message = document.getElementById('saveProgressMessage');
  const progress = document.getElementById('saveProgressValue');
  const cancelButton = document.getElementById('saveProgressCancel');
  if (!overlay || !message || !progress || !cancelButton) return;

  const active = document.activeElement;
  saveProgressPreviousFocus = active && active !== document.body && active.getClientRects?.().length ? active : null;
  activeSaveController = controller;
  activeSaveAbortHandler = typeof abortHandler === 'function' ? abortHandler : null;
  activeSaveCancelable = true;
  saveProgressUiActive = true;
  saveProgressLastBucket = null;
  saveProgressLastStage = null;
  overlay.classList.add('open');
  overlay.setAttribute('aria-hidden', 'false');
  cancelButton.disabled = false;
  updateDocumentSaveProgress(kind === 'saveProject' ? 'Подготовка проекта…' : 'Подготовка изображения PNG…', null, true);
  cancelButton.focus({ preventScroll: true });
}

function updateDocumentSaveProgress(message, value = null, force = false) {
  if (!saveProgressUiActive) return;
  const messageElement = document.getElementById('saveProgressMessage');
  const progressElement = document.getElementById('saveProgressValue');
  const status = document.getElementById('saveStatus');
  if (!messageElement || !progressElement) return;
  const nextMessage = String(message || 'Сохранение…');
  const stage = nextMessage.split(':', 1)[0];
  const hasProgress = Number.isFinite(value);
  const nextValue = hasProgress ? clamp(value, 0, 100) : null;
  const bucket = hasProgress ? Math.floor(nextValue) : null;
  if (force || stage !== saveProgressLastStage || bucket !== saveProgressLastBucket || nextMessage !== messageElement.textContent) {
    messageElement.textContent = nextMessage;
    if (status) status.textContent = nextMessage;
    if (hasProgress) {
      progressElement.value = nextValue;
      progressElement.setAttribute('aria-valuetext', `${Math.round(nextValue)}%`);
    } else {
      progressElement.removeAttribute('value');
      progressElement.removeAttribute('aria-valuetext');
    }
    saveProgressLastBucket = bucket;
    saveProgressLastStage = stage;
  }
}

function setDocumentSaveCancelable(canCancel, message = null) {
  activeSaveCancelable = Boolean(canCancel);
  const cancelButton = document.getElementById('saveProgressCancel');
  if (cancelButton && saveProgressUiActive) cancelButton.disabled = !activeSaveCancelable;
  if (message) updateDocumentSaveProgress(message, null, true);
}

function cancelActiveDocumentSave() {
  if (!saveProgressUiActive || !activeSaveCancelable || !activeSaveController || activeSaveController.signal.aborted) return false;
  const reason = createDocumentSaveCancelledError();
  const cancelButton = document.getElementById('saveProgressCancel');
  if (cancelButton) cancelButton.disabled = true;
  updateDocumentSaveProgress('Отмена сохранения…', null, true);
  try { activeSaveController.abort(reason); } catch (_) {}
  try {
    const result = activeSaveAbortHandler?.(reason);
    Promise.resolve(result).catch(error => console.error('Не удалось прервать запись файла:', error));
  } catch (error) {
    console.error('Не удалось прервать запись файла:', error);
  }
  return true;
}

function endDocumentSaveProgressUi(focusKind = activeSaveKind || 'save', preferredFocus = null) {
  if (!saveProgressUiActive) {
    activeSaveController = null;
    activeSaveAbortHandler = null;
    activeSaveCancelable = true;
    return;
  }
  const overlay = document.getElementById('saveProgressOverlay');
  const cancelButton = document.getElementById('saveProgressCancel');
  saveProgressUiActive = false;
  activeSaveController = null;
  activeSaveAbortHandler = null;
  activeSaveCancelable = true;
  saveProgressLastBucket = null;
  saveProgressLastStage = null;
  overlay?.classList.remove('open');
  overlay?.setAttribute('aria-hidden', 'true');
  if (cancelButton) cancelButton.disabled = false;
  const previousFocus = saveProgressPreviousFocus;
  saveProgressPreviousFocus = null;
  const fallbackFocus = document.querySelector(`#topPanel [data-act="${focusKind}"]`);
  const preferredFocusCanBeRestored = preferredFocus?.isConnected && !preferredFocus.disabled && preferredFocus.getClientRects?.().length;
  const previousFocusCanBeRestored = previousFocus?.isConnected && !previousFocus.disabled && previousFocus.getClientRects?.().length;
  const target = preferredFocusCanBeRestored ? preferredFocus : previousFocusCanBeRestored ? previousFocus : fallbackFocus;
  target?.focus?.({ preventScroll: true });
}

function blockDocumentSaveProgressInput(event) {
  if (!saveProgressUiActive) return;
  const cancelTarget = event.target?.closest?.('#saveProgressCancel');
  if (event.type === 'keydown') {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (activeSaveCancelable) cancelActiveDocumentSave();
      return;
    }
    if (cancelTarget && (event.key === 'Enter' || event.key === ' ')) return;
  } else if (event.type === 'pointerdown' && cancelTarget) {
    return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
}

window.addEventListener('keydown', blockDocumentSaveProgressInput, true);
document.addEventListener('pointerdown', blockDocumentSaveProgressInput, true);
document.addEventListener('wheel', blockDocumentSaveProgressInput, { capture: true, passive: false });
document.getElementById('saveProgressCancel')?.addEventListener('click', cancelActiveDocumentSave);

function setDocumentSaving(isSaving, kind = null, announcement = '') {
  savingProject = Boolean(isSaving);
  activeSaveKind = savingProject ? (kind === 'saveProject' ? 'saveProject' : 'save') : null;
  if (typeof syncSaveControls === 'function') {
    try { syncSaveControls(); } catch (error) { console.error('Не удалось обновить состояние кнопок сохранения:', error); }
  }
  if (typeof syncLayerActionAvailability === 'function') {
    try { syncLayerActionAvailability(); } catch (error) { console.error('Не удалось обновить доступность операций со слоями:', error); }
  }
  if (typeof updateHistoryButtons === 'function') {
    try { updateHistoryButtons(); } catch (error) { console.error('Не удалось обновить доступность истории:', error); }
  }
  const status = document.getElementById('saveStatus');
  if (status) {
    status.textContent = announcement || (savingProject
      ? activeSaveKind === 'saveProject' ? 'Сохранение проекта…' : 'Сохранение изображения PNG…'
      : '');
  }
}

function setDocumentRecoveryRequired(required) {
  documentRecoveryRequired = Boolean(required);
  if (typeof syncSaveControls === 'function') {
    try { syncSaveControls(); } catch (error) { console.error('Не удалось обновить доступность сохранения:', error); }
  }
  if (typeof syncLayerActionAvailability === 'function') {
    try { syncLayerActionAvailability(); } catch (error) { console.error('Не удалось обновить доступность операций со слоями:', error); }
  }
  if (typeof updateHistoryButtons === 'function') {
    try { updateHistoryButtons(); } catch (error) { console.error('Не удалось обновить доступность истории:', error); }
  }
  if (!documentRecoveryRequired) {
    const status = document.getElementById('saveStatus');
    if (status?.textContent.startsWith('Сохранение PNG недоступно')) status.textContent = '';
  }
}

let lastMouseClient = null;

let panning = null, drawing = null, rectangleGesture = null, selecting = null, pendingSelectionStart = null, movingFloating = null, selectionLiftPending = null;
let pixelOperationPending = false;
let historyRestorePending = false;
let canvasResizeGestureActive = false, selectionResizeGestureActive = false, floatingResizeGestureActive = false;
let floatingRotateGestureActive = false, layerDragActive = false, sensitivityDragActive = false, rectangleCornerSliderDragActive = false, textGeometryDragActive = false;

function hasActiveNonPixelDocumentGesture() {
  return Boolean(drawing || rectangleGesture || selecting || pendingSelectionStart || movingFloating || selectionLiftPending || canvasResizeGestureActive || selectionResizeGestureActive || floatingResizeGestureActive || floatingRotateGestureActive || layerDragActive || sensitivityDragActive || rectangleCornerSliderDragActive || textGeometryDragActive);
}

function hasActiveDocumentGesture() {
  return Boolean(pixelOperationPending || historyRestorePending || hasActiveNonPixelDocumentGesture());
}

let antsOffset = 0, maskFillCache = new WeakMap(), maskFillCompositeCache = null;

let checkerPattern = null, checkerPatternSize = 0;


let canvasResizePreview = null, floatingResizePreview = null;

let viewCanvasRect = { left: 0, top: 0, width: 0, height: 0 };


const viewCanvas = $('#view');

const viewCtx = viewCanvas.getContext('2d');

const overlayCanvas = $('#overlay');

const overlayCtx = overlayCanvas.getContext('2d');

const antsCanvas = $('#ants');

const antsCtx = antsCanvas.getContext('2d');

let viewW = 0, viewH = 0;

let dirty = true, overlayDirty = true, antsDirty = true, renderFrameId = 0;
const MAX_PENDING_BASE_RECTS = 16;
let pendingBaseRects = [];

function mergeDocumentDirtyRectangles(rectangles, rect) {
  if (!rect || ![rect.x, rect.y, rect.w, rect.h].every(Number.isFinite) || rect.w <= 0 || rect.h <= 0) return;
  let merged = {
    x: Math.floor(rect.x),
    y: Math.floor(rect.y),
    w: Math.max(1, Math.ceil(rect.x + rect.w) - Math.floor(rect.x)),
    h: Math.max(1, Math.ceil(rect.y + rect.h) - Math.floor(rect.y)),
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (let index = rectangles.length - 1; index >= 0; index--) {
      const candidate = rectangles[index];
      const overlaps = candidate.x <= merged.x + merged.w + 1 && candidate.x + candidate.w + 1 >= merged.x &&
        candidate.y <= merged.y + merged.h + 1 && candidate.y + candidate.h + 1 >= merged.y;
      if (!overlaps) continue;
      const left = Math.min(merged.x, candidate.x);
      const top = Math.min(merged.y, candidate.y);
      const right = Math.max(merged.x + merged.w, candidate.x + candidate.w);
      const bottom = Math.max(merged.y + merged.h, candidate.y + candidate.h);
      merged = { x: left, y: top, w: right - left, h: bottom - top };
      rectangles.splice(index, 1);
      changed = true;
    }
  }
  rectangles.push(merged);
}

const fieldFocused = () => {
  const t = document.activeElement;
  return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
};

const activeLayer = () => state.layers[state.activeLayerIndex];

const scheduleRender = () => {
  if (typeof cancelAntsAnimationTimer === 'function') cancelAntsAnimationTimer();
  if (!renderFrameId) renderFrameId = requestAnimationFrame(loop);
};

const renderBase = () => {
  dirty = true;
  pendingBaseRects.length = 0;
  overlayDirty = true;
  antsDirty = true;
  scheduleRender();
};

const renderBaseRect = rect => {
  if (!rect || ![rect.x, rect.y, rect.w, rect.h].every(Number.isFinite) || rect.w <= 0 || rect.h <= 0) {
    renderBase();
    return;
  }
  if (dirty) {
    scheduleRender();
    return;
  }
  mergeDocumentDirtyRectangles(pendingBaseRects, rect);
  if (pendingBaseRects.length > MAX_PENDING_BASE_RECTS) {
    renderBase();
    return;
  }
  scheduleRender();
};

const renderOverlay = () => { overlayDirty = true; antsDirty = true; scheduleRender(); };

const invalidateMaskCaches = () => { maskFillCache = new WeakMap(); if (maskFillCompositeCache?.canvas) { maskFillCompositeCache.canvas.width = 1; maskFillCompositeCache.canvas.height = 1; } maskFillCompositeCache = null; if (typeof maskMarchingAntsCache !== 'undefined') maskMarchingAntsCache = null; if (typeof resizedFloatingMaskCache !== 'undefined') resizedFloatingMaskCache = null; if (typeof floatingMaskOutlineCache !== 'undefined') floatingMaskOutlineCache = null; };

const invalidateComposite = () => { invalidateCompositeCache(); renderBase(); };

const invalidateFill = () => { state.lastFill = null; state.lastWand = null; };

function refreshCanvasRect() {
  const r = viewCanvas.getBoundingClientRect();
  viewCanvasRect = { left: r.left, top: r.top, width: r.width, height: r.height };
  return viewCanvasRect;
}
