'use strict';

const SAVE_ACTIONS = new Set(['save', 'saveProject']);
const RECOVERY_ALLOWED_ACTIONS = new Set(['saveProject', 'open', 'zoomFit']);

function chooseFont(font) {
  if (savingProject || documentRecoveryRequired || hasActiveDocumentGesture()) return;
  const family = resolveFontFamily(font);
  if (!updateActiveTextField(false, state.textStyle, state.fontSize, family)) return;
  const sel = $('#fontSelect');
  if (sel) { sel.textContent = family; sel.style.fontFamily = fontFamilyCss(family); sel.setAttribute('aria-expanded', 'false'); updateFontSelectTooltip(sel); }
  const p = $('#fontsPanel'); p.classList.remove('open');
  buildExtra();
  $('#fontSelect')?.focus();
}

function focusPaletteNeighbor(block, key) {
  const row = block.closest('.pRow');
  if (!row) return false;
  const right = $('#paletteRight');
  const rows = [...right.querySelectorAll('.pRow')];
  const rowIndex = rows.indexOf(row);
  const currentIndex = Number(block.dataset.colorIndex);
  let nextRow = rowIndex, nextColor = currentIndex;
  if (key === 'ArrowLeft') nextColor--;
  else if (key === 'ArrowRight') nextColor++;
  else if (key === 'ArrowUp') nextRow--;
  else if (key === 'ArrowDown') nextRow++;
  else return false;
  const maxIndex = 2 * state.multiplier - 2;
  if (nextRow < 0 || nextRow >= rows.length || nextColor < 0 || nextColor > maxIndex) return false;
  const target = setPaletteRovingFocus(nextRow, nextColor);
  if (!target) return false;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  return true;
}

document.addEventListener('keydown', e => {
  if (savingProject || hasActiveDocumentGesture() || e.defaultPrevented) return;
  const target = e.target;
  if (target.closest?.('.layerVisibilityToggle')) return;
  if (target.matches?.('.pBlock[data-color-option]') && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) {
    if (focusPaletteNeighbor(target, e.key)) e.preventDefault();
    return;
  }
  if (target.matches?.('.fontItem') && ['ArrowUp','ArrowDown'].includes(e.key)) {
    const items = [...$('#fontsPanel').querySelectorAll('.fontItem')];
    const at = items.indexOf(target), next = at + (e.key === 'ArrowDown' ? 1 : -1);
    if (items[next]) { e.preventDefault(); items[next].focus(); }
    return;
  }
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const custom = target.closest?.('.pBlock[data-color-option],.swatchSmall,.layerItem,.fontItem,#fontSelect,#zoomDisplay');
  if (!custom || fieldFocused() && !custom.matches('.fontItem')) return;
  if (target !== custom && target.closest?.('input,textarea,[contenteditable="true"],[contenteditable="plaintext-only"]')) return;
  e.preventDefault();
  if (custom.matches('.pBlock[data-color-option]')) {
    const rgb = custom.dataset.rgb.split(',').map(Number);
    (e.shiftKey ? setSecondary : setPrimary)([...rgb, 255]);
  } else if (custom.matches('.swatchSmall')) {
    const color = hexRgba(custom.dataset.color);
    (e.shiftKey ? setSecondary : setPrimary)(color);
  } else if (custom.matches('.layerItem')) {
    activateLayer(Number(custom.dataset.layerIndex));
  } else if (custom.matches('.fontItem')) {
    chooseFont(custom.textContent.trim());
  } else if (custom.id === 'fontSelect') {
    toggleFontsPanel(custom);
  } else if (custom.id === 'zoomDisplay') {
    $('#zoomDisplay').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
  }
});

document.addEventListener('keydown', e => {
  if (savingProject || e.defaultPrevented || e.repeat || (e.key !== 'Enter' && e.key !== ' ')) return;
  const el = e.target.closest?.('.btn,[data-act],[data-tool],[data-lp]');
  if (!el || el.disabled || fieldFocused() ||
      (e.target !== el && e.target.closest?.('input,textarea,[contenteditable="true"],[contenteditable="plaintext-only"]'))) return;
  const isSaveAction = SAVE_ACTIONS.has(el.dataset.act);
  const gestureActive = hasActiveDocumentGesture();
  const restoresTextFocus = state.textField?.el?.isConnected && el.matches('[data-act="undo"],[data-act="redo"]');
  if (el.getAttribute('aria-disabled') === 'true' && !restoresTextFocus) return;
  if (gestureActive && !isSaveAction) return;
  if (el.tagName === 'BUTTON' && e.key !== 'Enter' && !(gestureActive && isSaveAction)) return;
  e.preventDefault();
  el.click();
});

document.addEventListener('click', e => {
  const b = e.target.closest('[data-act],[data-tool],[data-lp]');
  if (!b) return;
  if (b.disabled || b.classList.contains('disabled') || b.getAttribute('aria-disabled') === 'true') {
    if (state.textField && b.matches('[data-act="undo"],[data-act="redo"]') && state.textField.el?.isConnected) {
      state.textField.el.focus({ preventScroll: true });
    }
    return;
  }
  if (b.dataset.tool) {
    if (savingProject || documentRecoveryRequired || hasActiveDocumentGesture() || state.tool === b.dataset.tool) return;
    setTool(b.dataset.tool);
    return;
  }
  if (b.dataset.lp) {
    if (savingProject || documentRecoveryRequired || hasActiveDocumentGesture()) return;
    layerAction(b.dataset.lp);
    return;
  }
  const act = b.dataset.act;
  const isSaveAction = SAVE_ACTIONS.has(act);
  if (savingProject || (hasActiveDocumentGesture() && !isSaveAction)) return;
  if (documentRecoveryRequired && !RECOVERY_ALLOWED_ACTIONS.has(act)) return;
  if (act === 'new') openCanvasSetup();
  else if (act === 'open') $('#fileOpen').click();
  else if (act === 'save') saveCanvas();
  else if (act === 'saveProject') saveProject();
  else if (act === 'togglePalette') { const open = $('#palettePanel').classList.toggle('open'); b.classList.toggle('active', open); b.setAttribute('aria-pressed', String(open)); if (open) renderPaletteViewport(); }
  else if (act === 'toggleLayers') { const open = $('#layersPanel').classList.toggle('open'); b.classList.toggle('active', open); b.setAttribute('aria-pressed', String(open)); if (open) revealPendingLayerItem(); }
  else if (act === 'toggleGrid') { state.gridEnabled = !state.gridEnabled; b.classList.toggle('active', state.gridEnabled); b.setAttribute('aria-pressed', String(state.gridEnabled)); renderBase(); refreshBrushCursor(); }
  else if (act === 'zoomFit') zoomFit();
  else if (act === 'undo') undo();
  else if (act === 'redo') redo();
});

$('#multiplierInput').addEventListener('input', e => {
  if (savingProject || documentRecoveryRequired || hasActiveDocumentGesture()) { e.target.value = state.multiplier; return; }
  const raw = e.target.value;
  if (raw === '') return;
  const value = Number(raw);
  if (!Number.isFinite(value)) return;
  const multiplier = Math.trunc(value);
  if (!Number.isSafeInteger(multiplier) || multiplier < 1 || !Number.isSafeInteger(2 * multiplier - 1)) return;
  state.multiplier = multiplier;
  if (String(multiplier) !== raw) e.target.value = multiplier;
  buildPalette();
});

$('#multiplierInput').addEventListener('blur', e => { e.target.value = state.multiplier; });

$('#gridSizeInput').addEventListener('input', e => {
  if (savingProject || documentRecoveryRequired || hasActiveDocumentGesture()) { e.target.value = state.gridSize; return; }
  const v = Number(e.target.value);
  if (Number.isSafeInteger(v) && v >= 1 && v !== state.gridSize) {
    state.gridSize = v;
    if (state.gridEnabled) { renderBase(); refreshBrushCursor(); }
  }
});

$('#gridSizeInput').addEventListener('blur', e => { e.target.value = state.gridSize; });

const PRIMARY_CHANNEL_FIELDS = ['prInput', 'pgInput', 'pbInput', 'paInput'];
PRIMARY_CHANNEL_FIELDS.forEach((id, index) => {
  const el = $('#' + id);
  el.addEventListener('input', () => {
    const raw = el.value.trim();
    const value = el.valueAsNumber;
    const valid = raw !== '' && Number.isFinite(value) && Number.isInteger(value) && value >= 0 && value <= 255;
    if (!valid) {
      el.setAttribute('aria-invalid', 'true');
      return;
    }
    el.removeAttribute('aria-invalid');
    const next = state.primary.slice();
    next[index] = value;
    setPrimary(next, { preserveActiveInput: true });
  });
  el.addEventListener('blur', () => {
    const raw = el.value.trim();
    const value = raw === '' || !Number.isFinite(Number(raw)) ? state.primary[index] : c255(raw);
    const next = state.primary.slice();
    next[index] = value;
    el.value = String(value);
    el.removeAttribute('aria-invalid');
    setPrimary(next);
    updateSwatches();
  });
});

const parsePrimaryRgbHex = value => {
  if (typeof value !== 'string') return null;
  const match = /^(?:#)?([0-9a-f]{6})$/i.exec(value);
  if (!match) return null;
  const hex = match[1];
  return [
    Number.parseInt(hex.slice(0, 2), 16),
    Number.parseInt(hex.slice(2, 4), 16),
    Number.parseInt(hex.slice(4, 6), 16),
  ];
};

$('#phexInput').addEventListener('input', e => {
  const input = e.target;
  const raw = input.value;
  const rgb = parsePrimaryRgbHex(raw);
  if (!rgb) {
    input.setAttribute('aria-invalid', 'true');
    return;
  }
  input.value = raw.startsWith('#') ? `#${raw.slice(1).toUpperCase()}` : raw.toUpperCase();
  input.removeAttribute('aria-invalid');
  setPrimary([...rgb, state.primary[3]], { preserveActiveInput: true });
});

$('#phexInput').addEventListener('blur', updateSwatches);

const swapColors = () => {
  if (savingProject || documentRecoveryRequired || hasActiveDocumentGesture()) return;
  [state.primary, state.secondary] = [state.secondary, state.primary];
  updateSwatches();
  const tf = state.textField;
  if (tf) {
    const newColor = tf.colorSource === 'primary' ? state.primary : state.secondary;
    tf.color = newColor.slice();
    applyTextFieldDOM(tf);
  }
  if (state.tool === 'colors' && state.lastFill) void reapplyFill(state.lastFill.btn);
};

$('#swapColors').addEventListener('click', swapColors);

$$('.swatchSmall').forEach(s => s.addEventListener('pointerdown', e => {
  e.preventDefault();
  const c = hexRgba(s.dataset.color);
  if (e.button === 2) setSecondary(c);
  else if (e.button === 0) setPrimary(c);
}));

const zoomDisplay = $('#zoomDisplay'), zoomInput = $('#zoomInput');

zoomDisplay.addEventListener('pointerdown', e => {
  if (e.button !== 0) return;
  e.stopPropagation();
  zoomInput.value = Number((state.view.scale * 100).toPrecision(12));
  zoomInput.style.display = 'inline-block';
  zoomDisplay.style.display = 'none';
  requestAnimationFrame(() => { zoomInput.focus(); zoomInput.select(); });
});

function endZoom(apply) {
  if (zoomInput.style.display === 'none') return;
  if (apply) {
    const v = parseFloat(zoomInput.value);
    if (Number.isFinite(v) && v > 0 && Number.isFinite(v / 100) && v / 100 > 0) {
      const cx = (viewW / 2 - state.view.x) / state.view.scale;
      const cy = (viewH / 2 - state.view.y) / state.view.scale;
      const nextScale = v / 100;
      const nextX = viewW / 2 - cx * nextScale;
      const nextY = viewH / 2 - cy * nextScale;
      if (isUsableViewTransform(nextScale, nextX, nextY)) {
        state.view.scale = nextScale;
        state.view.x = nextX;
        state.view.y = nextY;
        rebaseActiveViewGestures();
        if (state.textField) applyTextFieldDOM(state.textField);
        refreshBrushCursor();
        updateInfo(); renderBase();
      }
    }
  }
  zoomInput.style.display = 'none';
  zoomDisplay.style.display = 'inline-block';
}

zoomInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); endZoom(true); }
  else if (e.key === 'Escape') { e.preventDefault(); endZoom(false); }
});

zoomInput.addEventListener('wheel', e => {
  if (document.activeElement !== zoomInput || zoomInput.style.display === 'none') return;
  e.preventDefault();
  let v = Number.parseFloat(zoomInput.value);
  if (!Number.isFinite(v) || v <= 0) v = state.view.scale * 100;
  const next = v * Math.exp((e.deltaY > 0 ? -1 : 1) * 0.05);
  if (Number.isFinite(next) && next > 0) zoomInput.value = Number(next.toPrecision(12));
}, { passive: false });

zoomInput.addEventListener('contextmenu', e => { e.preventDefault(); endZoom(false); });

document.addEventListener('pointerdown', e => {
  if (zoomInput.style.display === 'none') return;
  if (zoomInput.contains(e.target) || e.target === zoomDisplay) return;
  endZoom(e.button !== 2);
}, true);

function getDefaultCanvasDimensions() {
  const margin = dvh(1);
  const frame = 1;
  const width = Math.max(1, Math.floor(viewW - margin * 2 - frame * 2));
  const height = Math.max(1, Math.floor(viewH - margin * 2 - frame * 2));
  return { w: width, h: height };
}

function centerCanvasAt100Percent() {
  if (!(viewW > 0 && viewH > 0)) return;
  const canvasWidth = canvasResizePreview?.w ?? state.canvasW;
  const canvasHeight = canvasResizePreview?.h ?? state.canvasH;
  state.view.scale = 1;
  state.view.x = (viewW - canvasWidth) / 2;
  state.view.y = (viewH - canvasHeight) / 2;
  rebaseActiveViewGestures();
  if (state.textField) applyTextFieldDOM(state.textField);
  refreshBrushCursor();
  updateInfo();
  renderBase();
}

let canvasSetupDimensionEdited = { width: false, height: false };
let canvasSetupReturnFocus = null;
let pasteConfirmReturnFocus = null;

function setCanvasSetupValidity(input, message = '') {
  input.setCustomValidity(message);
  if (message) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');
}

function updateCanvasDimensionValidity(input, label) {
  const value = Number(input.value);
  const valid = input.value.trim() !== '' && Number.isSafeInteger(value) && value >= 1;
  setCanvasSetupValidity(input, valid ? '' :
    `${label} должна быть положительным целым числом в пределах точной числовой арифметики.`);
  return valid;
}

function updateCanvasColorValidity(input) {
  const value = input.value.trim().toUpperCase();
  if (input.value !== value) input.value = value;
  const valid = /^#?(?:[0-9A-F]{6}|[0-9A-F]{8})$/.test(value);
  setCanvasSetupValidity(input, valid ? '' : 'Цвет должен содержать 6 или 8 шестнадцатеричных символов.');
  return valid;
}

function openCanvasSetup() {
  const defaults = getDefaultCanvasDimensions();
  canvasSetupDimensionEdited = { width: false, height: false };
  $('#confW').value = defaults.w;
  setCanvasSetupValidity($('#confW'));
  $('#confH').value = defaults.h;
  setCanvasSetupValidity($('#confH'));
  $('#confColor').value = '000000FF';
  setCanvasSetupValidity($('#confColor'));
  const focusCandidate = canvasSetupReturnFocusCandidate;
  canvasSetupReturnFocusCandidate = null;
  canvasSetupReturnFocus = focusCandidate?.isConnected ? focusCandidate : document.activeElement;
  $('#canvasSetupBackdrop').classList.add('open');
  $('#canvasSetupPanel').classList.add('open');
  $('#canvasSetupPanel').setAttribute('aria-hidden', 'false');
  requestAnimationFrame(() => { $('#confW').focus(); $('#confW').select(); });
}

const closeCanvasSetup = () => {
  if (!$('#canvasSetupPanel').classList.contains('open')) return;
  $('#canvasSetupBackdrop').classList.remove('open');
  $('#canvasSetupPanel').classList.remove('open');
  $('#canvasSetupPanel').setAttribute('aria-hidden', 'true');
  const target = canvasSetupReturnFocus;
  canvasSetupReturnFocus = null;
  if (target?.isConnected && typeof target.focus === 'function') target.focus();
  else $('[data-act="new"]')?.focus();
};

function trapDialogFocus(event) {
  const canvasSetupPanel = $('#canvasSetupPanel');
  const pastePanel = $('#pasteConfirmPanel');
  const panel = canvasSetupPanel.classList.contains('open') ? canvasSetupPanel
    : pastePanel.classList.contains('open') ? pastePanel : null;
  if (!panel) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    if (panel === canvasSetupPanel) closeCanvasSetup();
    else closePasteConfirm();
    return;
  }
  if (event.key !== 'Tab') return;
  const focusable = [...panel.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')]
    .filter(element => element.getAttribute('aria-hidden') !== 'true' && element.getClientRects().length);
  if (!focusable.length) {
    event.preventDefault();
    panel.focus();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (document.activeElement === last || !panel.contains(document.activeElement))) {
    event.preventDefault();
    first.focus();
  }
}

document.addEventListener('keydown', trapDialogFocus, true);

$('#confClose').addEventListener('click', closeCanvasSetup);

$('#canvasSetupBackdrop').addEventListener('click', closeCanvasSetup);

$('#confCheck').addEventListener('click', event => {
  if (savingProject || documentRecoveryRequired || hasActiveDocumentGesture()) return;
  const widthInput = $('#confW'), heightInput = $('#confH');
  const w = Number(widthInput.value), h = Number(heightInput.value);
  for (const [input, label] of [[widthInput, 'Ширина'], [heightInput, 'Высота']]) {
    if (!updateCanvasDimensionValidity(input, label)) {
      input.reportValidity();
      return;
    }
  }
  const colorInput = $('#confColor');
  if (!updateCanvasColorValidity(colorInput)) {
    colorInput.reportValidity();
    return;
  }
  const c = colorInput.value.trim().toUpperCase();
  try {
    initCanvas(w, h, c);
  } catch (err) {
    console.error('Canvas creation failed:', err);
    if (documentRecoveryRequired) {
      closeCanvasSetup();
      return;
    }
    showOperationError(`Не удалось создать холст ${w} × ${h}. Исходный документ восстановлен без изменений.`);
    return;
  }
  let viewportError = null;
  try {
    const defaults = getDefaultCanvasDimensions();
    if (w === defaults.w && h === defaults.h) centerCanvasAt100Percent(); else zoomFit();
  } catch (err) {
    viewportError = err;
    console.error('Canvas viewport adjustment failed:', err);
  }
  if (event.isTrusted && event.detail > 0) guardCanvasSetupClickThrough(event.clientX, event.clientY);
  closeCanvasSetup();
  if (viewportError) showOperationError('Холст создан, но не удалось настроить его отображение. Документ уже заменён; попробуйте изменить масштаб вручную.');
});

['confW','confH'].forEach((id, index) => {
  const label = index === 0 ? 'Ширина' : 'Высота';
  $('#' + id).addEventListener('input', event => {
    canvasSetupDimensionEdited[index === 0 ? 'width' : 'height'] = true;
    updateCanvasDimensionValidity(event.target, label);
  });
});

$('#confColor').addEventListener('input', event => {
  const input = event.target;
  const value = input.value.trim().toUpperCase();
  input.value = /^#[0-9A-F]{6}(?:[0-9A-F]{2})?$/.test(value) ? value.slice(1) : value;
  updateCanvasColorValidity(input);
});

['confW','confH','confColor'].forEach(id => {
  $('#' + id).addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!e.repeat) $('#confCheck').click();
    }
  });
});

$('#pasteConfirmBackdrop').addEventListener('click', closePasteConfirm);

$('#pasteConfirmPanel').addEventListener('click', async e => {
  if (savingProject || documentRecoveryRequired || hasActiveDocumentGesture()) return;
  const btn = e.target.closest('[data-pact]');
  if (!btn || !pendingPaste) return;
  const { src, w, h, loadToken } = pendingPaste;
  const act = btn.dataset.pact;
  if (act === 'close') { closePasteConfirm(); return; }
  if (act !== 'transform' && act !== 'check') return;
  try {
    if (loadToken) assertDocumentLoadToken(loadToken);
    if (await commitInteraction() === false) return;
    if (loadToken) assertDocumentLoadToken(loadToken);
    withDocumentTransaction(() => {
      if (act === 'transform') transformCanvasForImage(w, h, false);
      const applied = applyPastedImage(src, true, false);
      if (!applied) throw new Error('Вставка изображения не была выполнена.');
    });
    closePasteConfirm();
    if (act === 'transform') $('[data-act="zoomFit"]')?.click();
  } catch (err) {
    console.error('Paste confirmation failed:', err);
    closePasteConfirm();
    showOperationError('Документ изменился или не удалось вставить изображение. Вставьте изображение ещё раз в актуальный документ.');
  }
});

function zoomFit() {
  if (!viewW || !viewH) return;
  const pad = dvh(1);
  const frame = 1;
  const availW = Math.max(1, viewW - pad * 2 - frame * 2);
  const availH = Math.max(1, viewH - pad * 2 - frame * 2);
  const canvasWidth = canvasResizePreview?.w ?? state.canvasW;
  const canvasHeight = canvasResizePreview?.h ?? state.canvasH;
  const s = Math.min(availW / canvasWidth, availH / canvasHeight);
  if (!Number.isFinite(s) || s <= 0) return;
  const x = (viewW - canvasWidth * s) / 2;
  const y = (viewH - canvasHeight * s) / 2;
  if (!isUsableViewTransform(s, x, y, canvasWidth, canvasHeight)) return;
  state.view.scale = s;
  state.view.x = x;
  state.view.y = y;
  rebaseActiveViewGestures();
  if (state.textField) applyTextFieldDOM(state.textField);
  refreshBrushCursor();
  updateInfo(); renderBase();
}

function cancelActiveDocumentGesture() {
  if (rectangleGesture && cancelRectangleGesture()) return true;
  if (panning && cancelPanning()) return true;
  if (cancelActivePointerDrag()) return true;
  if (movingFloating && cancelMovingFloating()) return true;
  if (selectionLiftPending && cancelSelectionLiftPending(true)) return true;
  if (drawing) {
    cancelDrawingOperation(drawing);
    updateCursor();
    return true;
  }
  if (selecting) {
    state.selection = selecting.base;
    selecting = null;
    updateInfo();
    renderOverlay();
    updateCursor();
    return true;
  }
  if (pendingSelectionStart) {
    pendingSelectionStart = null;
    updateCursor();
    return true;
  }
  if (pixelOperationPending) return cancelActivePixelOperation();
  return false;
}

window.addEventListener('keydown', e => {
  if (e.defaultPrevented || savingProject) return;
  // Project backup remains available when the document requires recovery.
  // PNG is disabled in that state, but the shortcut is still consumed so the
  // browser does not open its own Save Page dialog.
  const ctrl = e.ctrlKey || e.metaKey;
  const code = e.code || '', ch = (e.key || '').toLowerCase();
  const hit = (c, k) => code === c || ch === k;
  if (ctrl && hit('KeyS', 's')) {
    e.preventDefault();
    if (e.shiftKey) saveProject();
    else if (!documentRecoveryRequired) saveCanvas();
    else {
      const status = document.getElementById('saveStatus');
      if (status) status.textContent = 'Сохранение PNG недоступно: документ требует восстановления. Используйте Ctrl/Cmd+Shift+S, чтобы сохранить проект.';
    }
    return;
  }
  if (documentRecoveryRequired) return;
  if ((e.key === 'Escape' || e.code === 'Escape') && pixelOperationPending && cancelActivePixelOperation()) {
    e.preventDefault();
    return;
  }
  if (hit('Escape', 'escape')) {
    if (panning && cancelPanning()) { e.preventDefault(); return; }
    if (isOpen('canvasSetupBackdrop')) { e.preventDefault(); return closeCanvasSetup(); }
    if (isOpen('pasteConfirmBackdrop')) { e.preventDefault(); return closePasteConfirm(); }
    if (isOpen('fontsPanel')) { e.preventDefault(); $('#fontsPanel').classList.remove('open'); $('#fontSelect')?.setAttribute('aria-expanded', 'false'); $('#fontSelect')?.focus(); return; }
    if (fieldFocused()) return;
    if (hasActiveDocumentGesture()) {
      e.preventDefault();
      cancelActiveDocumentGesture();
      return;
    }
    if (state.textField) { e.preventDefault(); return rasterizeTextField(state.textField, true); }
    if (state.floating) { e.preventDefault(); return commitFloating(); }
    if (state.selection) { e.preventDefault(); state.selection = null; updateInfo(); renderOverlay(); pushHistory(); return; }
    return;
  }

  if (hasActiveDocumentGesture()) return;
  if (fieldFocused()) return;

  if (ctrl && hit('KeyZ', 'z')) {
    e.preventDefault();
    (e.shiftKey ? redo : undo)();
    return;
  }
  if (ctrl && e.shiftKey && hit('KeyX', 'x')) {
    e.preventDefault();
    const crop = () => {
      if (!selectionHasPixels(state.selection) && !state.floating) return;
      cropToSelection(); zoomFit();
    };
    if (state.textField) {
      runAfterTextCommit(rasterizeTextField(state.textField, false), crop);
      return;
    }
    crop();
    return;
  }

  if (ctrl) {
    if (hit('KeyA', 'a')) {
      e.preventDefault();
      if (state.floating && commitFloating(true) === false) return;
      const currentSelection = state.selection;
      const alreadyFull = currentSelection?.type === 'rect'
        ? currentSelection.x === 0 && currentSelection.y === 0 && currentSelection.w === state.canvasW && currentSelection.h === state.canvasH
        : typeof PixelCore?.isFullMask === 'function' && PixelCore.isFullMask(currentSelection, state.canvasW, state.canvasH);
      if (alreadyFull) return;
      state.selection = { type: 'rect', x: 0, y: 0, w: state.canvasW, h: state.canvasH };
      pushHistory(); updateInfo(); renderOverlay();
      return;
    }
    return;
  }

  if (e.shiftKey || e.altKey) return;
  const tools = { Digit1: 'arrow', Digit2: 'select', Digit3: 'wand', Digit4: 'colors', Digit5: 'stylus', Digit6: 'rectangle', Digit7: 'text' };
  if (tools[code]) { e.preventDefault(); setTool(tools[code]); }
});

