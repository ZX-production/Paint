'use strict';

function activateLayer(index, committedTextField = false) {
  if (!Number.isInteger(index) || index < 0 || index >= state.layers.length || documentRecoveryRequired || savingProject || hasActiveDocumentGesture()) return false;
  if (state.activeLayerIndex === index && !state.floating) {
    updateLayerList();
    return true;
  }
  const hadTextField = !!state.textField || committedTextField;
  const hadFloating = !!state.floating;
  if (state.textField) {
    return runAfterTextCommit(rasterizeTextField(state.textField, false), () => activateLayer(index, true));
  }
  const floating = state.floating && state.layers[state.floating.layerIndex];
  const bounds = floating ? (state.floating.angle ? rotatedBounds(state.floating) : { x: state.floating.x, y: state.floating.y, w: state.floating.w, h: state.floating.h }) : null;
  try {
    withDocumentMutation(floating ? [{ layer: floating, rect: bounds }] : [], () => {
      if (state.floating && commitFloating(true) === false) throw new Error('Не удалось зафиксировать плавающее выделение.');
      state.activeLayerIndex = index;
      invalidateFill();
      if (state.historyIndex >= 0 && state.history[state.historyIndex]) {
        replaceTopHistory({ preservePixelCoverage: !hadTextField && !hadFloating });
      }
      else pushHistory();
    });
  } catch (err) {
    console.error('Не удалось переключить слой:', err);
    showOperationError('Не удалось переключить активный слой. Предыдущее состояние документа восстановлено.');
    return false;
  }
  updateLayerList(); renderBase();
  return true;
}

function getTextFieldLayerIndex(tf = state.textField) {
  if (!tf) return -1;
  const referencedIndex = tf.layerRef ? state.layers.indexOf(tf.layerRef) : -1;
  if (referencedIndex >= 0) {
    tf.layerIndex = referencedIndex;
    return referencedIndex;
  }
  return Number.isInteger(tf.layerIndex) ? tf.layerIndex : -1;
}

function toggleLayerVisibility(index) {
  if (!Number.isInteger(index) || index < 0 || index >= state.layers.length || documentRecoveryRequired || savingProject || hasActiveDocumentGesture()) return false;
  const layer = state.layers[index];
  if (!layer) return false;
  if (state.textField && getTextFieldLayerIndex() === index) {
    return runAfterTextCommit(rasterizeTextField(state.textField, false), () => toggleLayerVisibility(index));
  }
  if (state.floating?.layerIndex === index && commitFloating() === false) return false;
  setLayerVisibility(layer, !layer.visible);
  invalidateLayerActionVisibilityCache();
  invalidateComposite();
  updateLayerList();
  return true;
}

let layerListContent = null;
let layerRows = new Map();
let layerListScrollBound = false;
let layerListLogicalScrollTop = 0;
let layerListLastPhysicalScrollTop = 0;
let layerListScrollProgrammatic = false;
let layerListPendingReveal = null;
let layerActionVisibilityCacheLayers = null;
let layerActionVisibilityCacheLength = -1;
let layerActionVisibilityCacheRevision = 0;
let layerActionVisibilityCacheValueRevision = -1;
let layerActionVisibleCount = 0;
const LAYER_LIST_PHYSICAL_HEIGHT = 8000000;
const LAYER_LIST_RECENTER_MARGIN = 1200000;

function layerListRowHeight() {
  return Math.max(1, dvh(3.5));
}

function layerListScrollMetrics(list, count, rowHeight) {
  const logicalHeight = count * rowHeight;
  const scrollHeight = Math.min(logicalHeight, LAYER_LIST_PHYSICAL_HEIGHT);
  const maxLogicalScrollTop = Math.max(0, logicalHeight - list.clientHeight);
  layerListLogicalScrollTop = clamp(layerListLogicalScrollTop, 0, maxLogicalScrollTop);
  return {
    scrollHeight: Math.max(rowHeight, scrollHeight),
    logicalScrollTop: layerListLogicalScrollTop,
    windowBase: layerListLogicalScrollTop - list.scrollTop,
    maxLogicalScrollTop,
    physicalRange: Math.max(0, scrollHeight - list.clientHeight),
    windowed: logicalHeight > scrollHeight,
  };
}

function setLayerListLogicalScrollTop(list, value, count, rowHeight) {
  const logicalHeight = count * rowHeight;
  const maxLogicalScrollTop = Math.max(0, logicalHeight - list.clientHeight);
  layerListLogicalScrollTop = clamp(value, 0, maxLogicalScrollTop);
  const scrollHeight = Math.max(rowHeight, Math.min(logicalHeight, LAYER_LIST_PHYSICAL_HEIGHT));
  const physicalRange = Math.max(0, scrollHeight - list.clientHeight);
  const physicalTop = logicalHeight <= scrollHeight
    ? layerListLogicalScrollTop
    : Math.max(0, Math.min(physicalRange, physicalRange / 2));
  layerListScrollProgrammatic = true;
  list.scrollTop = physicalTop;
  layerListLastPhysicalScrollTop = list.scrollTop;
  layerListScrollProgrammatic = false;
}

function restoreLayerListScrollPosition(list, count, rowHeight) {
  const metrics = layerListScrollMetrics(list, count, rowHeight);
  if (!metrics.windowed && list.scrollTop !== metrics.logicalScrollTop) {
    layerListScrollProgrammatic = true;
    list.scrollTop = metrics.logicalScrollTop;
    layerListLastPhysicalScrollTop = list.scrollTop;
    layerListScrollProgrammatic = false;
  }
  return layerListScrollMetrics(list, count, rowHeight);
}

function handleLayerListScroll(list) {
  const rowHeight = layerListRowHeight();
  const count = state.layers.length;
  const currentPhysical = list.scrollTop;
  if (layerListScrollProgrammatic) {
    layerListLastPhysicalScrollTop = currentPhysical;
    renderVirtualLayerRows();
    return;
  }
  const logicalHeight = count * rowHeight;
  const logicalRange = Math.max(0, logicalHeight - list.clientHeight);
  layerListLogicalScrollTop = clamp(
    layerListLogicalScrollTop + currentPhysical - layerListLastPhysicalScrollTop,
    0,
    logicalRange,
  );
  layerListLastPhysicalScrollTop = currentPhysical;
  const physicalHeight = Math.min(logicalHeight, LAYER_LIST_PHYSICAL_HEIGHT);
  const physicalRange = Math.max(0, physicalHeight - list.clientHeight);
  if (logicalHeight > physicalHeight &&
      ((currentPhysical <= LAYER_LIST_RECENTER_MARGIN && layerListLogicalScrollTop > LAYER_LIST_RECENTER_MARGIN) ||
       (currentPhysical >= physicalRange - LAYER_LIST_RECENTER_MARGIN && logicalRange - layerListLogicalScrollTop > LAYER_LIST_RECENTER_MARGIN))) {
    layerListScrollProgrammatic = true;
    list.scrollTop = physicalRange / 2;
    layerListLastPhysicalScrollTop = list.scrollTop;
    layerListScrollProgrammatic = false;
  }
  renderVirtualLayerRows();
}

function createLayerListRow() {
  const el = document.createElement('div');
  el.className = 'layerItem';
  el.setAttribute('role', 'listitem');
  el.tabIndex = 0;

  const nameDiv = document.createElement('div');
  nameDiv.className = 'name';

  const visibility = document.createElement('button');
  visibility.type = 'button';
  visibility.className = 'layerVisibilityToggle';
  visibility.dataset.layerVisibility = '';
  const visibilityIcon = document.createElement('span');
  visibilityIcon.className = 'material-symbols-outlined';
  visibility.appendChild(visibilityIcon);

  el.append(nameDiv, visibility);
  el._nameElement = nameDiv;
  el._visibilityElement = visibility;
  return el;
}

function layerActionLockState() {
  if (savingProject) return { locked: true, reason: 'Операции со слоями недоступны во время сохранения.' };
  if (documentRecoveryRequired) return { locked: true, reason: 'Операции со слоями недоступны до восстановления документа.' };
  if (hasActiveDocumentGesture()) return { locked: true, reason: 'Завершите текущее действие перед изменением слоёв.' };
  return { locked: false, reason: '' };
}

function updateLayerVisibilityButton(button, layer, lockState = layerActionLockState()) {
  if (!button || !layer) return;
  const label = `${layer.visible ? 'Скрыть' : 'Показать'} слой «${layer.name}»`;
  button.disabled = lockState.locked;
  button.setAttribute('aria-disabled', String(lockState.locked));
  button.setAttribute('aria-label', `Видимость слоя «${layer.name}»`);
  button.setAttribute('aria-description', lockState.locked
    ? lockState.reason
    : layer.visible ? 'Слой отображается. Нажмите, чтобы скрыть его.' : 'Слой скрыт. Нажмите, чтобы показать его.');
  button.setAttribute('aria-pressed', layer.visible ? 'true' : 'false');
  button.dataset.tooltip = lockState.locked ? `${label}. ${lockState.reason}` : label;
  button.title = button.dataset.tooltip;
}

function updateLayerListRow(el, layer, index) {
  const selected = index === state.activeLayerIndex;
  el.dataset.layerIndex = String(index);
  el.classList.toggle('selected', selected);
  el.setAttribute('aria-label', `Выбрать слой «${layer.name}»${selected ? ', активный' : ''}`);
  el.setAttribute('aria-posinset', String(state.layers.length - index));
  el.setAttribute('aria-setsize', String(state.layers.length));
  const rowTooltip = `Выбрать слой «${layer.name}». Перетащите строку, чтобы изменить порядок; ПКМ или F2 — переименовать. Стрелки вверх/вниз перемещают фокус; Enter или Пробел — выбрать слой; Ctrl+стрелки — переместить слой.`;
  el.dataset.tooltip = rowTooltip;
  el.title = rowTooltip;
  el.setAttribute('aria-description', 'Перетащите строку, чтобы изменить порядок. ПКМ или F2 — переименовать. Стрелки вверх/вниз перемещают фокус; Enter или Пробел — выбрать слой; Ctrl+стрелки — переместить слой.');
  el.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown Enter Space F2 Control+ArrowUp Control+ArrowDown');
  el.setAttribute('aria-current', selected ? 'true' : 'false');
  if (!el._nameElement.querySelector('input') && el._nameElement.textContent !== layer.name) {
    el._nameElement.textContent = layer.name;
  }
  const visibility = el._visibilityElement;
  const iconName = layer.visible ? 'check_box' : 'check_box_outline_blank';
  const icon = visibility.firstElementChild;
  if (icon) setStaticIcon(icon, iconName);
  visibility.dataset.layerVisibility = String(index);
  updateLayerVisibilityButton(visibility, layer);
}

function scrollLayerItemIntoView(index) {
  if (!Number.isInteger(index) || index < 0 || index >= state.layers.length) return false;
  const list = $('#layerList');
  if (!list.clientHeight) {
    layerListPendingReveal = state.layers[index];
    return false;
  }
  const visualIndex = state.layers.length - 1 - index;
  const rowHeight = layerListRowHeight();
  const metrics = layerListScrollMetrics(list, state.layers.length, rowHeight);
  const top = visualIndex * rowHeight;
  const bottom = top + rowHeight;
  let target = metrics.logicalScrollTop;
  if (top < metrics.logicalScrollTop) target = top;
  else if (bottom > metrics.logicalScrollTop + list.clientHeight) target = bottom - list.clientHeight;
  if (target !== metrics.logicalScrollTop) setLayerListLogicalScrollTop(list, target, state.layers.length, rowHeight);
  renderVirtualLayerRows();
  return true;
}

function revealPendingLayerItem() {
  if (!layerListPendingReveal) return false;
  const pending = layerListPendingReveal;
  const index = state.layers.indexOf(pending);
  layerListPendingReveal = null;
  return scrollLayerItemIntoView(index >= 0 ? index : state.activeLayerIndex);
}

function invalidateLayerActionVisibilityCache() {
  layerActionVisibilityCacheRevision++;
}

function getVisibleLayerCountForActions() {
  if (layerActionVisibilityCacheLayers !== state.layers ||
      layerActionVisibilityCacheLength !== state.layers.length ||
      layerActionVisibilityCacheValueRevision !== layerActionVisibilityCacheRevision) {
    layerActionVisibleCount = state.layers.reduce((count, layer) => count + (layer.visible ? 1 : 0), 0);
    layerActionVisibilityCacheLayers = state.layers;
    layerActionVisibilityCacheLength = state.layers.length;
    layerActionVisibilityCacheValueRevision = layerActionVisibilityCacheRevision;
  }
  return layerActionVisibleCount;
}

function syncLayerActionAvailability() {
  const layerCount = state.layers.length;
  const visibleCount = getVisibleLayerCountForActions();
  const lockState = layerActionLockState();
  for (const button of document.querySelectorAll('#layersPanel [data-lp]')) {
    const action = button.dataset.lp;
    const reason = lockState.reason || (action === 'add' && layerCount >= DocumentResourceLimits.maxDocumentLayers
      ? `Достигнут предел в ${DocumentResourceLimits.maxDocumentLayers.toLocaleString('ru-RU')} слоёв.`
      : action === 'stack' && visibleCount < 2
        ? 'Для объединения требуется не менее двух видимых слоёв.'
        : action === 'remove' && layerCount <= 1
          ? 'Нельзя удалить последний слой документа.'
          : '');
    const disabled = Boolean(lockState.locked ||
      (action === 'add' && layerCount >= DocumentResourceLimits.maxDocumentLayers) ||
      (action === 'stack' && visibleCount < 2) || (action === 'remove' && layerCount <= 1));
    button.classList.toggle('disabled', disabled);
    button.disabled = disabled;
    button.setAttribute('aria-disabled', String(disabled));
    const label = TOOLTIP_LABELS.lp[action] || 'Операция со слоями';
    button.setAttribute('aria-label', label);
    button.title = disabled && reason ? `${label}. ${reason}` : label;
    if (disabled && reason) button.setAttribute('aria-description', reason);
    else button.removeAttribute('aria-description');
  }
  for (const button of document.querySelectorAll('#layerList .layerVisibilityToggle')) {
    const index = Number(button.dataset.layerVisibility);
    updateLayerVisibilityButton(button, state.layers[index], lockState);
  }
}

document.addEventListener('pointerdown', () => queueMicrotask(syncLayerActionAvailability), true);
document.addEventListener('pointerup', () => queueMicrotask(syncLayerActionAvailability), true);
document.addEventListener('pointercancel', () => queueMicrotask(syncLayerActionAvailability), true);
window.addEventListener('blur', () => queueMicrotask(syncLayerActionAvailability));
document.addEventListener('visibilitychange', () => queueMicrotask(syncLayerActionAvailability));

function renderVirtualLayerRows() {
  const list = $('#layerList');
  const count = state.layers.length;
  if (!layerListContent || layerListContent.parentElement !== list) return;
  const rowHeight = layerListRowHeight();
  const metrics = restoreLayerListScrollPosition(list, count, rowHeight);
  layerListContent.style.height = `${metrics.scrollHeight}px`;
  const visibleHeight = Math.max(rowHeight, list.clientHeight || rowHeight * 12);
  const logicalScrollTop = metrics.logicalScrollTop;
  const firstVisible = Math.max(0, Math.floor(logicalScrollTop / rowHeight));
  const lastVisible = Math.min(count, Math.ceil((logicalScrollTop + visibleHeight) / rowHeight));
  const overscan = Math.max(3, Math.ceil(visibleHeight / rowHeight * 0.35));
  const start = Math.max(0, firstVisible - overscan);
  const end = Math.min(count, lastVisible + overscan);
  const needed = new Set();
  let focusedLayerIndex = -1;
  let hadFocusedRow = false;
  for (const [layer, row] of layerRows) {
    if (row === document.activeElement || row.contains(document.activeElement)) {
      hadFocusedRow = true;
      const currentIndex = state.layers.indexOf(layer);
      focusedLayerIndex = currentIndex >= 0 ? currentIndex : Number(row.dataset.layerIndex);
      break;
    }
  }

  for (let visualIndex = start; visualIndex < end; visualIndex++) {
    const layerIndex = count - 1 - visualIndex;
    const layer = state.layers[layerIndex];
    needed.add(layer);
    let row = layerRows.get(layer);
    if (!row) {
      row = createLayerListRow();
      layerRows.set(layer, row);
      layerListContent.appendChild(row);
    }
    updateLayerListRow(row, layer, layerIndex);
    row.style.top = `${visualIndex * rowHeight - metrics.windowBase}px`;
    row.style.height = `${rowHeight}px`;
  }

  for (const [layer, row] of layerRows) {
    if (!needed.has(layer)) {
      row.remove();
      layerRows.delete(layer);
    }
  }

  if (hadFocusedRow && !list.contains(document.activeElement)) {
    let nearestRow = null;
    let nearestDistance = Infinity;
    for (const row of layerRows.values()) {
      const index = Number(row.dataset.layerIndex);
      if (!Number.isInteger(index)) continue;
      const distance = Math.abs(index - focusedLayerIndex);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestRow = row;
      }
    }
    if (nearestRow) nearestRow.focus({ preventScroll: true });
    else list.focus({ preventScroll: true });
  }
}

function ensureLayerListEvents(list) {
  if (layerListScrollBound) return;
  layerListScrollBound = true;
  list.addEventListener('scroll', () => handleLayerListScroll(list), { passive: true });
  list.addEventListener('click', event => {
    const visibility = event.target.closest('[data-layer-visibility]');
    if (!visibility || !list.contains(visibility)) return;
    event.stopPropagation();
    toggleLayerVisibility(Number(visibility.dataset.layerVisibility));
  });
  list.addEventListener('pointerdown', event => {
    const row = event.target.closest('.layerItem');
    if (!row || !list.contains(row) || event.button !== 0 || event.target.closest('.layerVisibilityToggle,input')) return;
    const index = Number(row.dataset.layerIndex);
    const activated = activateLayer(index);
    if (activated && typeof activated.then === 'function') {
      event.preventDefault();
      activated.then(result => { if (result) row.focus({ preventScroll: true }); });
      return;
    }
    if (!activated) return;
    row.focus({ preventScroll: true });
    startLayerDrag(event, index);
  });
  list.addEventListener('contextmenu', event => {
    const row = event.target.closest('.layerItem');
    if (!row || !list.contains(row)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!row._nameElement.querySelector('input')) beginRename(state.layers[Number(row.dataset.layerIndex)], row._nameElement);
  });
  list.addEventListener('keydown', event => {
    const row = event.target.closest('.layerItem');
    if (!row || !list.contains(row) || event.target !== row) return;
    const index = Number(row.dataset.layerIndex);
    if (event.ctrlKey && !event.altKey && !event.metaKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      moveLayerByKeyboard(index, event.key === 'ArrowUp' ? index + 1 : index - 1);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      focusLayerItem(index + (event.key === 'ArrowDown' ? -1 : 1));
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      activateLayer(index);
    } else if (event.key === 'F2') {
      event.preventDefault();
      beginRename(state.layers[index], row._nameElement);
    }
  });
}

function focusLayerItem(index) {
  if (!scrollLayerItemIntoView(index)) return;
  layerRows.get(state.layers[index])?.focus({ preventScroll: true });
}

function updateLayerList(options = {}) {
  const list = $('#layerList');
  list.setAttribute('role', 'list');
  list.setAttribute('aria-label', 'Слои документа');
  ensureLayerListEvents(list);
  if (!layerListContent || layerListContent.parentElement !== list) {
    layerListContent = document.createElement('div');
    layerListContent.className = 'layerVirtualContent';
    list.replaceChildren(layerListContent);
    layerRows = new Map();
  }
  renderVirtualLayerRows();
  if (options.revealActive) {
    layerListPendingReveal = state.layers[state.activeLayerIndex] || null;
    if ($('#layerList').clientHeight) revealPendingLayerItem();
  }
  syncLayerActionAvailability();
}

let renaming = null;

function beginRename(layer, nameDiv) {
  if (!layer || !nameDiv || savingProject || documentRecoveryRequired || hasActiveDocumentGesture()) return false;
  if (renaming && renaming.finish(true) === false) return false;
  const input = document.createElement('input');
  input.type = 'text';
  input.value = layer.name;
  input.setAttribute('aria-label', `Имя слоя «${layer.name}»`);
  input.setAttribute('aria-description', 'Нажмите Enter, чтобы применить новое имя. Нажмите Escape, чтобы отменить переименование.');
  input.setAttribute('aria-keyshortcuts', 'Enter Escape');
  nameDiv.textContent = ''; nameDiv.appendChild(input);
  input.focus(); input.select();
  let done = false;
  const finish = commit => {
    if (done) return true;
    done = true;
    let success = true;
    renaming = null;
    const value = input.value.trim();
    if (commit && value && value !== layer.name && !documentRecoveryRequired) {
      try {
        withDocumentMutation([], transaction => {
          transaction.captureLayerProperty(layer, 'name');
          layer.name = value;
          pushHistory({ kind: 'replace', index: state.layers.indexOf(layer), layer });
        });
      } catch (err) {
        success = false;
        console.error('Не удалось переименовать слой:', err);
        showOperationError('Не удалось переименовать слой. Предыдущее имя сохранено.');
      }
    }
    input.remove();
    nameDiv.textContent = layer.name;
    updateLayerList();
    return success;
  };
  renaming = { input, finish, layer };
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('pointerdown', e => e.stopPropagation());
  input.addEventListener('blur', event => {
    if (savingProject || documentSaveReturnFocusCandidate === input ||
        event.relatedTarget?.closest?.('#topPanel [data-act="saveProject"]')) return;
    finish(true);
  });
  input.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); finish(false); });
  return true;
}

function getLayerRenameSnapshotForProjectSave() {
  if (!renaming?.input?.isConnected || !renaming.layer) return null;
  const value = renaming.input.value;
  return {
    layer: renaming.layer,
    input: renaming.input,
    value,
    name: value.trim() || renaming.layer.name,
  };
}

function remapLayerIndexAfterMove(index, from, to) {
  if (!Number.isInteger(index) || index < 0) return index;
  if (index === from) return to;
  if (from < to && index > from && index <= to) return index - 1;
  if (to < from && index >= to && index < from) return index + 1;
  return index;
}

function moveLayerInStack(from, to, transaction = null) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= state.layers.length || to < 0 || to >= state.layers.length || from === to) return false;
  const textLayerIndex = state.textField ? getTextFieldLayerIndex() : -1;
  const floatingLayerIndex = state.floating?.layerIndex;
  let layer;
  if (transaction) layer = transaction.moveLayerStackItem(from, to);
  else {
    layer = state.layers.splice(from, 1)[0];
    state.layers.splice(to, 0, layer);
  }
  if (!layer) return false;
  state.activeLayerIndex = remapLayerIndexAfterMove(state.activeLayerIndex, from, to);
  if (state.textField && textLayerIndex >= 0) {
    state.textField.layerIndex = remapLayerIndexAfterMove(textLayerIndex, from, to);
  }
  if (state.floating && Number.isInteger(floatingLayerIndex)) {
    state.floating.layerIndex = remapLayerIndexAfterMove(floatingLayerIndex, from, to);
  }
  invalidateComposite();
  invalidateFill();
  return true;
}

function moveLayerByKeyboard(from, to, alreadyActivated = false) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= state.layers.length || to < 0 || to >= state.layers.length || from === to) return false;
  if (documentRecoveryRequired || savingProject || hasActiveDocumentGesture()) return false;
  if (!alreadyActivated) {
    const activated = activateLayer(from);
    if (activated && typeof activated.then === 'function') {
      return activated.then(result => result ? moveLayerByKeyboard(from, to, true) : false);
    }
    if (!activated) return false;
  }
  const layer = state.layers[from];
  try {
    withDocumentMutation([], transaction => {
      if (!moveLayerInStack(from, to, transaction)) throw new Error('Не удалось изменить порядок слоёв.');
      pushHistory({ kind: 'move', from, to, layer });
    });
  } catch (err) {
    console.error('Не удалось изменить порядок слоёв с клавиатуры:', err);
    if (state.textField) getTextFieldLayerIndex();
    invalidateComposite();
    updateLayerList();
    renderBase();
    showOperationError('Не удалось изменить порядок слоёв. Предыдущий порядок восстановлен.');
    return false;
  }
  updateLayerList();
  scrollLayerItemIntoView(to);
  layerRows.get(layer)?.focus({ preventScroll: true });
  renderBase();
  return true;
}

function startLayerDrag(e, fromIdx) {
  if (documentRecoveryRequired || savingProject || hasActiveDocumentGesture()) return;
  const startY = e.clientY;
  let transaction = null;
  let cur = fromIdx;
  let lastPointerY = startY;
  let autoScrollFrame = 0;
  let lastAutoScrollTime = 0;
  let dragFinished = false;
  const list = $('#layerList');
  layerDragActive = true;
  syncLayerActionAvailability();

  const stopAutoScroll = () => {
    dragFinished = true;
    if (autoScrollFrame) cancelAnimationFrame(autoScrollFrame);
    autoScrollFrame = 0;
  };

  const reorderAtPointer = (clientY, allowEdge = false) => {
    const bounds = list.getBoundingClientRect();
    const rowHeight = layerListRowHeight();
    if (!list.clientHeight || !rowHeight) return false;
    if (!allowEdge && (clientY < bounds.top || clientY >= bounds.bottom)) return false;
    const localY = clamp(clientY - bounds.top, 0, Math.max(0, list.clientHeight - 1));
    const metrics = layerListScrollMetrics(list, state.layers.length, rowHeight);
    const visualTarget = clamp(Math.floor((localY + metrics.logicalScrollTop) / rowHeight), 0, state.layers.length - 1);
    const target = state.layers.length - 1 - visualTarget;
    if (target === cur) return false;
    if (!transaction) transaction = beginDocumentMutation();
    moveLayerInStack(cur, target, transaction);
    cur = target;
    updateLayerList();
    return true;
  };

  const autoScrollMetrics = () => {
    const bounds = list.getBoundingClientRect();
    const edgeSize = Math.min(80, Math.max(28, list.clientHeight * 0.14));
    if (lastPointerY < bounds.top - edgeSize * 0.5 || lastPointerY > bounds.bottom + edgeSize * 0.5) return null;
    if (lastPointerY < bounds.top + edgeSize) {
      const distance = clamp(lastPointerY - bounds.top, 0, edgeSize);
      return { direction: -1, strength: (edgeSize - distance) / edgeSize };
    }
    if (lastPointerY > bounds.bottom - edgeSize) {
      const distance = clamp(bounds.bottom - lastPointerY, 0, edgeSize);
      return { direction: 1, strength: (edgeSize - distance) / edgeSize };
    }
    return null;
  };

  const autoScrollStep = timestamp => {
    autoScrollFrame = 0;
    if (dragFinished || !layerDragActive) return;
    const metrics = autoScrollMetrics();
    if (!metrics) {
      lastAutoScrollTime = 0;
      return;
    }
    const elapsed = lastAutoScrollTime ? Math.min(32, Math.max(0, timestamp - lastAutoScrollTime)) : 16.67;
    lastAutoScrollTime = timestamp;
    const speed = 120 + Math.pow(clamp(metrics.strength, 0, 1), 2) * 780;
    const previous = layerListLogicalScrollTop;
    const rowHeight = layerListRowHeight();
    setLayerListLogicalScrollTop(list, previous + metrics.direction * speed * elapsed / 1000, state.layers.length, rowHeight);
    if (layerListLogicalScrollTop === previous) {
      lastAutoScrollTime = 0;
      return;
    }
    renderVirtualLayerRows();
    reorderAtPointer(lastPointerY, true);
    if (autoScrollMetrics()) autoScrollFrame = requestAnimationFrame(autoScrollStep);
    else lastAutoScrollTime = 0;
  };

  const updateAutoScroll = clientY => {
    lastPointerY = clientY;
    if (autoScrollMetrics()) {
      if (!autoScrollFrame) autoScrollFrame = requestAnimationFrame(autoScrollStep);
    } else {
      lastAutoScrollTime = 0;
      if (autoScrollFrame) cancelAnimationFrame(autoScrollFrame);
      autoScrollFrame = 0;
    }
  };

  drag(e, ev => {
    if (Math.abs(ev.clientY - startY) < 5) return;
    lastPointerY = ev.clientY;
    reorderAtPointer(ev.clientY);
    updateAutoScroll(ev.clientY);
  }, () => {
    stopAutoScroll();
    if (!transaction) { layerDragActive = false; syncLayerActionAvailability(); return; }
    try {
      runDocumentMutation(transaction, () => pushHistory({ kind: 'move', from: fromIdx, to: cur, layer: state.layers[cur] }));
      transaction.commit();
    } catch (err) {
      console.error('Не удалось изменить порядок слоёв:', err);
      transaction.rollback();
      if (state.textField) getTextFieldLayerIndex();
      invalidateComposite(); updateLayerList(); renderBase();
      showOperationError('Не удалось изменить порядок слоёв. Предыдущий порядок восстановлен.');
    } finally {
      layerDragActive = false;
      syncLayerActionAvailability();
    }
  }, () => {
    stopAutoScroll();
    if (!transaction) { layerDragActive = false; syncLayerActionAvailability(); return; }
    layerDragActive = false;
    syncLayerActionAvailability();
    transaction.rollback();
    if (state.textField) getTextFieldLayerIndex();
    invalidateComposite(); updateLayerList(); renderBase();
  });
}

function nextAvailableLayerName(layers = state.layers) {
  const names = new Set(layers.map(layer => layer.name));
  let index = 1;
  while (names.has(`Layer ${index}`)) index++;
  return `Layer ${index}`;
}

function uniqueLayerName(baseName, layers = state.layers) {
  const names = new Set(layers.map(layer => layer.name));
  if (!names.has(baseName)) return baseName;
  let suffix = 2;
  while (names.has(`${baseName} ${suffix}`)) suffix++;
  return `${baseName} ${suffix}`;
}

function layerAction(a) {
  syncLayerActionAvailability();
  if (documentRecoveryRequired || savingProject || hasActiveDocumentGesture()) return;
  if (!['add', 'stack', 'remove'].includes(a)) return;
  if (a === 'add' && state.layers.length >= DocumentResourceLimits.maxDocumentLayers) return;
  if (a === 'stack' && getVisibleLayerCountForActions() < 2) return;
  if (a === 'remove' && state.layers.length <= 1) return;
  if (state.textField) {
    return runAfterTextCommit(rasterizeTextField(state.textField, false), () => layerAction(a));
  }
  const floatingLayer = state.floating && state.layers[state.floating.layerIndex];
  const floatingBounds = floatingLayer ? (state.floating.angle ? rotatedBounds(state.floating) : { x: state.floating.x, y: state.floating.y, w: state.floating.w, h: state.floating.h }) : null;
  try {
    withDocumentMutation(floatingLayer ? [{ layer: floatingLayer, rect: floatingBounds }] : [], transaction => {
      if (state.floating && commitFloating(true) === false) throw new Error('Не удалось зафиксировать плавающее выделение.');
      let layoutChange = null;
      if (a === 'add') {
        const canvas = createLayerSurface(state.canvasW, state.canvasH);
        const layer = { name: nextAvailableLayerName(), visible: true, canvas };
        const index = state.layers.length;
        transaction.insertLayer(index, layer);
        state.activeLayerIndex = index;
        layoutChange = { kind: 'insert', index, layer };
      } else if (a === 'stack') {
        const visibleIndices = state.layers.map((layer, i) => layer.visible ? i : -1).filter(i => i >= 0);
        const activeRef = state.layers[state.activeLayerIndex];
        const topVisibleIndex = visibleIndices[visibleIndices.length - 1];
        const mergedCanvas = createLayerSurface(state.canvasW, state.canvasH);
        const mergedCtx = mergedCanvas.getContext('2d');
        if (!mergedCtx) throw new Error('Не удалось создать объединённый слой.');
        for (const i of visibleIndices) drawLayerSurface(mergedCtx, state.layers[i].canvas, 0, 0);
        const visibleSet = new Set(visibleIndices);
        const retainedLayers = state.layers.filter((layer, i) => !visibleSet.has(i));
        const mergedLayer = { name: uniqueLayerName('Merged visible', retainedLayers), visible: true, canvas: mergedCanvas };
        const next = [];
        for (let i = 0; i < state.layers.length; i++) {
          if (i === topVisibleIndex) next.push(mergedLayer);
          if (!visibleSet.has(i)) next.push(state.layers[i]);
        }
        transaction.replaceLayerStack(next);
        const activeNewIndex = state.layers.indexOf(activeRef);
        state.activeLayerIndex = activeNewIndex >= 0 ? activeNewIndex : state.layers.indexOf(mergedLayer);
        if (state.activeLayerIndex < 0) state.activeLayerIndex = 0;
        layoutChange = { kind: 'reset' };
      } else {
        const index = state.activeLayerIndex;
        const layer = transaction.removeLayer(index);
        if (state.activeLayerIndex >= state.layers.length) state.activeLayerIndex = state.layers.length - 1;
        layoutChange = { kind: 'remove', index, layer };
      }
      invalidateComposite();
      invalidateFill();
      pushHistory(layoutChange);
    });
    updateLayerList({ revealActive: true });
    renderBase();
  } catch (err) {
    console.error('Не удалось выполнить операцию со слоями:', err);
    showOperationError('Не удалось выполнить операцию со слоями. Предыдущее состояние документа восстановлено.');
  }
}

