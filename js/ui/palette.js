'use strict';

function updatePaletteAccessibilityState(root = document) {
  const elements = [];
  if (root instanceof Element && root.matches('.pBlock[data-color-option],.swatchSmall')) elements.push(root);
  if (root.querySelectorAll) elements.push(...root.querySelectorAll('.pBlock[data-color-option],.swatchSmall'));
  for (const el of elements) {
    const rgb = el.classList.contains('pBlock')
      ? (el.dataset.rgb || '').split(',').map(Number)
      : hexRgba(el.dataset.color || '');
    const primary = rgb.length >= 3 && state.primary[3] === 255 &&
      rgb[0] === state.primary[0] && rgb[1] === state.primary[1] && rgb[2] === state.primary[2];
    const secondary = rgb.length >= 3 && state.secondary[3] === 255 &&
      rgb[0] === state.secondary[0] && rgb[1] === state.secondary[1] && rgb[2] === state.secondary[2];
    el.dataset.primarySelected = String(primary);
    el.dataset.secondarySelected = String(secondary);
    el.setAttribute('aria-pressed', String(primary || secondary));
    const base = el.classList.contains('pBlock')
      ? 'Стрелки перемещают выбор по палитре. ЛКМ — основной цвет; ПКМ — вторичный. Enter или Пробел — основной; Shift+Enter или Shift+Пробел — вторичный.'
      : 'ЛКМ выбирает основной цвет; ПКМ — вторичный. Enter или Пробел выбирает основной; Shift+Enter или Shift+Пробел — вторичный.';
    const selected = primary && secondary
      ? ' Текущий основной и дополнительный цвет.'
      : primary ? ' Текущий основной цвет.'
      : secondary ? ' Текущий дополнительный цвет.' : '';
    el.setAttribute('aria-description', `${base}${selected}`);
  }
}

function updateSwatches(options = {}) {
  const [p, s] = [state.primary, state.secondary];
  $('#swPri').style.setProperty('--swatch-color', `rgba(${p[0]},${p[1]},${p[2]},${p[3] / 255})`);
  $('#swSec').style.setProperty('--swatch-color', `rgba(${s[0]},${s[1]},${s[2]},${s[3] / 255})`);
  for (const [id, v] of [['prInput', p[0]], ['pgInput', p[1]], ['pbInput', p[2]], ['paInput', p[3]]]) {
    const el = $('#' + id);
    if (!(options.preserveActiveInput && document.activeElement === el)) {
      el.value = v;
      el.removeAttribute('aria-invalid');
    }
  }
  const hexInput = $('#phexInput');
  if (!(options.preserveActiveInput && document.activeElement === hexInput)) {
    hexInput.value = rgbaHex(p).slice(0, 6);
    hexInput.removeAttribute('aria-invalid');
  }
  updatePaletteAccessibilityState();
}

function applyColor(source, c, options = {}) {
  const canUpdateDuringFillReapply = state.tool === 'colors' && activePixelOperation?.kind === 'fill-reapply-color' && !activePixelOperation.cancelled && !hasActiveNonPixelDocumentGesture();
  if (savingProject || documentRecoveryRequired || (hasActiveDocumentGesture() && !canUpdateDuringFillReapply)) return false;
  state[source] = c.slice(); updateSwatches({ preserveActiveInput: options.preserveActiveInput === true || source !== 'primary' });
  const tf = state.textField;
  if (tf?.colorSource === source) { tf.color = c.slice(); applyTextFieldDOM(tf); }
  if (options.reapply !== false && state.tool === 'colors' && state.lastFill && state.lastFill.btn === (source === 'primary' ? 0 : 2)) {
    queueColorFillReapply(state.lastFill.btn);
  }
  return true;
}

const setPrimary = (c, options) => applyColor('primary', c, options);

const setSecondary = (c, options) => applyColor('secondary', c, options);

const BASE_COLORS = [
  [0x7F,0x7F,0x7F],[0xFF,0x00,0x00],[0xFF,0x7F,0x00],[0xFF,0xFF,0x00],
  [0x7F,0xFF,0x00],[0x00,0xFF,0x00],[0x00,0xFF,0x7F],[0x00,0xFF,0xFF],
  [0x00,0x7F,0xFF],[0x00,0x00,0xFF],[0x7F,0x00,0xFF],[0xFF,0x00,0xFF],
  [0xFF,0x00,0x7F],
];

const PALETTE_SCROLL_WINDOW_PX = 1_000_000;

function paletteColor(base, idx, m) {
  const divisor = BigInt(m);
  if (idx < m - 1) {
    const step = BigInt(idx + 1);
    return base.map(value => Number((BigInt(value) * step) / divisor));
  }
  if (idx === m - 1) return base.slice();
  const step = BigInt(idx - (m - 1));
  return base.map(value => value + Number((BigInt(255 - value) * step) / divisor));
}

function createPaletteBlock(row, idx, m, cell) {
  const color = paletteColor([+row.dataset.r, +row.dataset.g, +row.dataset.b], idx, m);
  const block = document.createElement('div');
  block.className = 'pBlock';
  block.style.left = `${(idx - ($('#paletteRight')._paletteOriginIndex || 0)) * cell}px`;
  block.style.background = `rgb(${color[0]},${color[1]},${color[2]})`;
  block.dataset.colorOption = 'true';
  block.dataset.colorIndex = String(idx);
  block.dataset.rgb = color.join(',');
  const roving = $('#paletteRight')._paletteRovingFocus;
  block.tabIndex = roving?.rowIndex === Number(row.dataset.rowIndex) && roving?.colorIndex === idx ? 0 : -1;
  block.setAttribute('role', 'button');
  const rgb = color.join(', ');
  const tooltip = `Оттенок RGB ${rgb}. ЛКМ — основной цвет; ПКМ — вторичный. Enter или Пробел — основной; Shift+Enter или Shift+Пробел — вторичный. Стрелки перемещают выбор по палитре.`;
  block.dataset.tooltip = tooltip;
  block.title = tooltip;
  block.setAttribute('aria-label', `Выбрать оттенок RGB ${rgb}`);
  block.setAttribute('aria-description', 'Стрелки перемещают выбор по палитре. ЛКМ — основной цвет; ПКМ — вторичный.');
  block.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight ArrowUp ArrowDown Enter Space Shift+Enter Shift+Space');
  return block;
}

function setPaletteRovingFocus(rowIndex, colorIndex, options = {}) {
  const right = $('#paletteRight');
  const rows = [...right.querySelectorAll('.pRow')];
  const multiplier = state.multiplier;
  const maxIndex = 2 * multiplier - 2;
  if (!Number.isInteger(rowIndex) || rowIndex < 0 || rowIndex >= rows.length ||
      !Number.isSafeInteger(colorIndex) || colorIndex < 0 || colorIndex > maxIndex) return null;
  right._paletteRovingFocus = { rowIndex, colorIndex };
  if (options.ensureVisible !== false) {
    const cell = Math.max(1, dvh(1.5));
    const viewportWidth = right.clientWidth || Number.parseFloat(right.style.width) || innerWidth;
    let origin = Number.isSafeInteger(right._paletteOriginIndex) ? right._paletteOriginIndex : 0;
    const windowCells = Math.max(1, Math.floor(PALETTE_SCROLL_WINDOW_PX / cell));
    if (colorIndex < origin || colorIndex >= origin + windowCells) {
      origin = Math.max(0, colorIndex - Math.floor(viewportWidth / cell / 2));
      right._paletteOriginIndex = origin;
      right.scrollLeft = 0;
    }
    const targetLeft = (colorIndex - origin) * cell;
    const targetRight = targetLeft + cell;
    const viewportLeft = right.scrollLeft;
    const viewportRight = viewportLeft + viewportWidth;
    const maxScroll = Math.max(0, right.scrollWidth - viewportWidth);
    if (targetLeft < viewportLeft) right.scrollLeft = clamp(targetLeft, 0, maxScroll);
    else if (targetRight > viewportRight) right.scrollLeft = clamp(targetRight - viewportWidth, 0, maxScroll);
  }
  right._paletteRenderState = null;
  renderPaletteViewport();
  const target = rows[rowIndex]?.querySelector(`[data-color-option][data-color-index="${colorIndex}"]`) || null;
  for (const block of right.querySelectorAll('.pBlock[data-color-option]')) {
    block.tabIndex = block === target ? 0 : -1;
  }
  return target;
}

function handlePaletteScroll() {
  const right = $('#paletteRight');
  if (!right) return;
  const cell = Math.max(1, dvh(1.5));
  const origin = Number.isSafeInteger(right._paletteOriginIndex) ? right._paletteOriginIndex : 0;
  if (right._paletteVirtualScroll) {
    const viewportWidth = right.clientWidth || Number.parseFloat(right.style.width) || innerWidth;
    const center = Math.max(0, (PALETTE_SCROLL_WINDOW_PX - viewportWidth) / 2);
    const scrollLeft = right.scrollLeft;
    const nearRightEdge = scrollLeft > PALETTE_SCROLL_WINDOW_PX * 0.75;
    const nearLeftEdge = scrollLeft < PALETTE_SCROLL_WINDOW_PX * 0.25 && origin > 0;
    if (nearRightEdge || nearLeftEdge) {
      const shift = Math.round((scrollLeft - center) / cell);
      const maxIndex = 2 * state.multiplier - 2;
      const nextOrigin = clamp(origin + shift, 0, maxIndex);
      if (nextOrigin !== origin) {
        right._paletteOriginIndex = nextOrigin;
        right.scrollLeft = Math.max(0, scrollLeft - (nextOrigin - origin) * cell);
      }
    }
  }
  renderPaletteViewport();
}

function renderPaletteViewport() {
  const right = $('#paletteRight');
  if (!right) return;
  const m = state.multiplier;
  if (!Number.isSafeInteger(m) || m < 1 || !Number.isSafeInteger(2 * m - 1)) return;
  const cell = Math.max(1, dvh(1.5));
  const maxIndex = 2 * m - 2;
  let origin = Number.isSafeInteger(right._paletteOriginIndex) ? right._paletteOriginIndex : 0;
  origin = clamp(origin, 0, maxIndex);
  right._paletteOriginIndex = origin;
  const rows = [...right.querySelectorAll('.pRow')];
  if (!right._paletteRovingFocus || right._paletteRovingFocus.rowIndex >= rows.length) {
    right._paletteRovingFocus = { rowIndex: 0, colorIndex: 0 };
  }
  right._paletteRovingFocus.colorIndex = clamp(right._paletteRovingFocus.colorIndex, 0, maxIndex);
  if (right._paletteRovingFocus.colorIndex < origin) right._paletteOriginIndex = origin = right._paletteRovingFocus.colorIndex;
  const viewportWidth = right.clientWidth || Number.parseFloat(right.style.width) || innerWidth;
  const windowCells = Math.max(1, Math.floor(PALETTE_SCROLL_WINDOW_PX / cell));
  const physicalCells = Math.max(1, Math.min(windowCells, maxIndex - origin + 1));
  for (const row of rows) row.style.width = `${physicalCells * cell}px`;
  const maxScroll = Math.max(0, right.scrollWidth - viewportWidth);
  if (right.scrollLeft > maxScroll) right.scrollLeft = maxScroll;
  const logicalLeft = origin + right.scrollLeft / cell;
  const first = clamp(Math.floor(logicalLeft) - 1, 0, maxIndex);
  const last = clamp(Math.ceil(logicalLeft + viewportWidth / cell) + 1, 0, maxIndex);
  const roving = right._paletteRovingFocus;
  const previous = right._paletteRenderState;
  if (previous && previous.multiplier === m && previous.cell === cell && previous.origin === origin &&
      previous.first === first && previous.last === last && previous.rowCount === rows.length &&
      previous.rovingRowIndex === roving.rowIndex && previous.rovingColorIndex === roving.colorIndex) return;
  const active = document.activeElement;
  const activeBlock = active?.matches?.('.pBlock[data-color-option]') && right.contains(active) ? active : null;
  const pinnedFocus = right._palettePinnedFocus;
  const focusRowIndex = activeBlock
    ? rows.indexOf(activeBlock.closest('.pRow'))
    : pinnedFocus?.rowIndex ?? -1;
  const focusColorIndex = activeBlock
    ? Number(activeBlock.dataset.colorIndex)
    : pinnedFocus?.colorIndex;

  rows.forEach((row, rowIndex) => {
    const desired = new Set();
    for (let idx = first; idx <= last; idx++) desired.add(idx);
    if (rowIndex === roving.rowIndex) desired.add(roving.colorIndex);
    if (rowIndex === focusRowIndex && Number.isSafeInteger(focusColorIndex) && focusColorIndex >= 0 && focusColorIndex <= maxIndex) {
      desired.add(focusColorIndex);
    }
    const children = [...row.children];
    for (const child of children) {
      if (!desired.has(Number(child.dataset.colorIndex))) child.remove();
    }
    const existing = new Map([...row.children].map(child => [Number(child.dataset.colorIndex), child]));
    for (const idx of [...desired].sort((a, b) => a - b)) {
      let block = existing.get(idx);
      if (!block) {
        block = createPaletteBlock(row, idx, m, cell);
        const next = [...row.children].find(child => Number(child.dataset.colorIndex) > idx);
        row.insertBefore(block, next || null);
      }
      block.style.left = `${(idx - origin) * cell}px`;
      block.tabIndex = rowIndex === roving.rowIndex && idx === roving.colorIndex ? 0 : -1;
    }
  });
  right._paletteRenderState = {
    multiplier: m, cell, origin, first, last, rowCount: rows.length,
    rovingRowIndex: roving.rowIndex, rovingColorIndex: roving.colorIndex,
  };
  updatePaletteAccessibilityState(right);
}

function buildPalette() {
  const m = state.multiplier, right = $('#paletteRight'), panel = $('#palettePanel');
  if (!Number.isSafeInteger(m) || m < 1 || !Number.isSafeInteger(2 * m - 1)) return;
  const active = document.activeElement;
  const focusedBlock = active?.matches?.('.pBlock[data-color-option]') && right.contains(active) ? active : null;
  const focusedRowIndex = focusedBlock ? [...right.querySelectorAll('.pRow')].indexOf(focusedBlock.closest('.pRow')) : -1;
  const focusedColorIndex = focusedBlock ? Number(focusedBlock.dataset.colorIndex) : -1;
  const previousRoving = right._paletteRovingFocus || { rowIndex: 0, colorIndex: 0 };
  const maxIndex = 2 * m - 2;
  right._paletteRovingFocus = focusedBlock
    ? { rowIndex: Math.max(0, focusedRowIndex), colorIndex: clamp(focusedColorIndex, 0, maxIndex) }
    : { rowIndex: clamp(previousRoving.rowIndex, 0, BASE_COLORS.length - 1), colorIndex: clamp(previousRoving.colorIndex, 0, maxIndex) };
  right._paletteOriginIndex = clamp(Number.isSafeInteger(right._paletteOriginIndex) ? right._paletteOriginIndex : 0, 0, maxIndex);
  if (right._paletteRovingFocus.colorIndex < right._paletteOriginIndex) {
    right._paletteOriginIndex = right._paletteRovingFocus.colorIndex;
  }
  right._palettePinnedFocus = focusedBlock ? { rowIndex: focusedRowIndex, colorIndex: focusedColorIndex } : null;
  right._paletteRenderState = null;
  right.replaceChildren();
  const cell = Math.max(1, dvh(1.5));
  const colorCount = 2 * m - 1;
  const windowCells = Math.max(1, Math.floor(PALETTE_SCROLL_WINDOW_PX / cell));
  const leftWidth = 9 * dvh(1);
  const maxPanelWidth = Math.max(1, innerWidth - 2 * dvh(1));
  const availableWidth = Math.max(0, maxPanelWidth - leftWidth);
  const contentWidth = colorCount <= availableWidth / cell ? colorCount * cell : availableWidth;
  const panelWidth = Math.min(maxPanelWidth, leftWidth + contentWidth);
  panel.style.width = `${panelWidth}px`;
  right.style.width = `${Math.max(0, panelWidth - leftWidth)}px`;
  right.style.flex = '0 1 auto';
  right.style.minWidth = '0';
  right._paletteVirtualScroll = colorCount > windowCells;

  const physicalRowWidth = Math.min(colorCount, windowCells) * cell;
  const frag = document.createDocumentFragment();
  for (const base of BASE_COLORS) {
    const row = document.createElement('div');
    row.className = 'pRow';
    row.dataset.rowIndex = String(frag.childElementCount);
    row.dataset.r = base[0]; row.dataset.g = base[1]; row.dataset.b = base[2];
    row.style.width = `${Math.max(cell, physicalRowWidth)}px`;
    frag.appendChild(row);
  }
  right.appendChild(frag);
  renderPaletteViewport();
  if (right._palettePinnedFocus) {
    const focus = right._palettePinnedFocus;
    const rows = [...right.querySelectorAll('.pRow')];
    const row = rows[clamp(focus.rowIndex, 0, rows.length - 1)];
    const index = clamp(focus.colorIndex, 0, 2 * m - 2);
    row?.querySelector(`[data-color-option][data-color-index="${index}"]`)?.focus({ preventScroll: true });
    right._palettePinnedFocus = null;
  }
}

$('#paletteRight').addEventListener('scroll', handlePaletteScroll, { passive: true });
$('#paletteRight').addEventListener('focusin', event => {
  const block = event.target.closest?.('.pBlock[data-color-option]');
  if (!block) return;
  const row = block.closest('.pRow');
  const rowIndex = Number(row?.dataset.rowIndex);
  const colorIndex = Number(block.dataset.colorIndex);
  const right = $('#paletteRight');
  right._paletteRovingFocus = { rowIndex, colorIndex };
  for (const item of right.querySelectorAll('.pBlock[data-color-option]')) {
    item.tabIndex = item === block ? 0 : -1;
  }
  if (right._paletteRenderState) {
    right._paletteRenderState.rovingRowIndex = rowIndex;
    right._paletteRenderState.rovingColorIndex = colorIndex;
  }
}, true);

document.addEventListener('keydown', event => {
  if (event.key === 'Tab') $('#paletteRight')?.classList.add('keyboard-navigation');
}, true);

document.addEventListener('pointermove', event => {
  if (event.pointerType === 'mouse' || event.pointerType === 'pen') {
    $('#paletteRight')?.classList.remove('keyboard-navigation');
  }
}, { capture: true, passive: true });

$('#swapColors')?.addEventListener('contextmenu', event => event.preventDefault());

$('#paletteRight').addEventListener('wheel', e => {
  const el = $('#paletteRight');
  if (el.scrollWidth <= el.clientWidth) return;
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
    el.scrollLeft += e.deltaY;
    e.preventDefault();
  }
}, { passive: false });

$('#paletteRight').addEventListener('pointerdown', e => {
  const row = e.target.closest('.pRow');
  if (!row || (e.button !== 0 && e.button !== 2)) return;
  e.preventDefault();
  const m = state.multiplier, r = +row.dataset.r, g = +row.dataset.g, b = +row.dataset.b;
  const cell = Math.max(1, dvh(1.5));
  const rect = row.getBoundingClientRect();
  const origin = Number.isSafeInteger($('#paletteRight')._paletteOriginIndex) ? $('#paletteRight')._paletteOriginIndex : 0;
  const idx = clamp(origin + Math.floor((e.clientX - rect.left) / cell), 0, 2 * m - 2);
  const rowIndex = Number(row.dataset.rowIndex);
  const block = setPaletteRovingFocus(rowIndex, idx, { ensureVisible: false });
  if (!state.textField?.el?.contains(document.activeElement)) block?.focus({ preventScroll: true });
  const c = paletteColor([r, g, b], idx, m);
  const color = [...c, 255];
  if (e.button === 2) setSecondary(color); else setPrimary(color);
});

document.getElementById('paletteRight').addEventListener('contextmenu', e => e.preventDefault());

// Preset swatches use the right mouse button to set the secondary color.
document.querySelector('.swatchCol')?.addEventListener('contextmenu', event => {
  if (event.target.closest('.swatchSmall')) event.preventDefault();
});

