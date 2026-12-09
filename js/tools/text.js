'use strict';

const TF_PAD = 2, TF_LINE = 1.25;
const TEXT_LAYOUT_CACHE_LIMIT = 8;
const TEXT_LAYOUT_CACHE_MAX_TEXT_LENGTH = 8192;
const TEXT_LAYOUT_CACHE_MAX_TOTAL_TEXT_LENGTH = 32768;
const TEXT_ASYNC_RENDER_THRESHOLD = 1024;
const TEXT_RENDER_SLICE_BUDGET_MS = 6;
const TEXT_MEASURE_CACHE_LIMIT = 4096;
const TEXT_MEASURE_CACHE_MAX_TEXT_LENGTH = 256;
let textMeasureCanvas = null;
const textMeasureWidthCache = new Map();

function getTextMeasureContext() {
  if (!textMeasureCanvas) {
    textMeasureCanvas = document.createElement('canvas');
    textMeasureCanvas.width = 1;
    textMeasureCanvas.height = 1;
  }
  const context = textMeasureCanvas.getContext('2d');
  if (!context) throw new Error('Не удалось создать контекст измерения текста.');
  return context;
}

function releaseTextPreviewCaches() {
  if (textMeasureCanvas) {
    textMeasureCanvas.width = 1;
    textMeasureCanvas.height = 1;
    textMeasureCanvas = null;
  }
  textMeasureWidthCache.clear();
  if (typeof state !== 'undefined' && state.textField?.textLayoutCache instanceof Map) {
    state.textField.textLayoutCache.clear();
  }
}

function measureTextWidth(ctx, text) {
  const value = String(text ?? '');
  if (!value) return 0;
  // Keep the cache bounded and avoid retaining unusually large text fragments.
  if (value.length > TEXT_MEASURE_CACHE_MAX_TEXT_LENGTH) return ctx.measureText(value).width;
  const key = JSON.stringify([ctx.font, ctx.direction, ctx.fontKerning, ctx.letterSpacing, ctx.wordSpacing, ctx.textRendering, value]);
  const cached = textMeasureWidthCache.get(key);
  if (cached !== undefined) {
    // Refresh insertion order to implement a small LRU cache.
    textMeasureWidthCache.delete(key);
    textMeasureWidthCache.set(key, cached);
    return cached;
  }
  const width = ctx.measureText(value).width;
  textMeasureWidthCache.set(key, width);
  if (textMeasureWidthCache.size > TEXT_MEASURE_CACHE_LIMIT) {
    const oldest = textMeasureWidthCache.keys().next().value;
    textMeasureWidthCache.delete(oldest);
  }
  return width;
}

function getTextLayoutCache(tf) {
  if (!(tf.textLayoutCache instanceof Map)) tf.textLayoutCache = new Map();
  return tf.textLayoutCache;
}

function makeTextLayoutCacheKey(text, width, tf) {
  return JSON.stringify([text, width, tf.fontFamily, tf.fontSize, !!tf.style.bold, !!tf.style.italic]);
}

const fontStr = (f, s, st) => `${st.italic?'italic ':''}${st.bold?'bold ':''}${s}px ${fontFamilyCss(f)}`;

let textGraphemeSegmenter = null;

function getTextGraphemeSegmenter() {
  if (!textGraphemeSegmenter) {
    textGraphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  }
  return textGraphemeSegmenter;
}

function splitTextGraphemes(text) {
  return Array.from(getTextGraphemeSegmenter().segment(text), item => item.segment);
}

function getTextFieldText(tf) {
  if (!tf?.el) return '';
  const el = tf.el;
  // Chromium may leave a lone BR as its editing placeholder after the user
  // deletes all text. Treat only that exact empty-editor shape as empty.
  if (el.childNodes.length === 1 && el.firstChild?.nodeType === 1 && el.firstChild.tagName === 'BR') return '';
  let plainTextNodes = true;
  for (const child of el.childNodes) {
    if (child.nodeType !== 3) { plainTextNodes = false; break; }
  }
  if (plainTextNodes) return el.textContent || '';
  return typeof el.innerText === 'string' ? el.innerText : (el.textContent || '');
}

function updateTextFieldCaretAlignment(tf) {
  if (!tf?.el) return;
  const scale = Number.isFinite(state.view?.scale) && state.view.scale > 0 ? state.view.scale : 1;
  const basePadding = TF_PAD * scale;
  const text = getTextFieldText(tf);
  if (text !== '') {
    tf.el.style.paddingTop = `${basePadding}px`;
    return;
  }
  // An empty contenteditable has no anonymous flex item for justify-content
  // to center. Place its insertion line at the same vertical position that
  // a single line receives once text exists, without adding a sentinel node.
  const boxHeight = Math.max(0, Number(tf.canvasH) || 0) * scale;
  const lineHeight = Math.max(0, Number(tf.fontSize) || 0) * scale * TF_LINE;
  const centeredPadding = Math.max(basePadding, (boxHeight - lineHeight) / 2);
  tf.el.style.paddingTop = `${centeredPadding}px`;
}

function getTextGraphemeBoundaries(text) {
  const boundaries = [];
  for (const item of getTextGraphemeSegmenter().segment(text)) boundaries.push(item.index);
  boundaries.push(text.length);
  return boundaries;
}

function* longestFittingGraphemePrefixWork(ctx, text, boundaries, start, maxWidth) {
  let low = 1;
  let high = boundaries.length - 1 - start;
  let best = 0;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    const candidate = text.slice(boundaries[start], boundaries[start + middle]);
    if (measureTextWidth(ctx, candidate) <= maxWidth) {
      best = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
    yield null;
  }
  if (best === 0) return 1;
  while (best < boundaries.length - 1 - start) {
    const candidate = text.slice(boundaries[start], boundaries[start + best + 1]);
    if (measureTextWidth(ctx, candidate) > maxWidth) break;
    best++;
    yield null;
  }
  while (best > 1) {
    const candidate = text.slice(boundaries[start], boundaries[start + best]);
    if (measureTextWidth(ctx, candidate) <= maxWidth) break;
    best--;
    yield null;
  }
  return best;
}

function* wrapTextLayoutWork(ctx, text, maxWidth) {
  const out = [];
  if (!text) return out;
  const width = Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : 1;
  let current = '';
  // NBSP and narrow NBSP are glue characters, not ordinary wrapping
  // opportunities. Keep them inside the surrounding word segment.
  const words = text.split(/([^\S\u00A0\u202F]+)/u);
  for (const word of words) {
    if (!word) continue;
    const candidate = current + word;
    if (measureTextWidth(ctx, candidate) <= width) {
      current = candidate;
      yield null;
      continue;
    }
    if (/^[^\S\u00A0\u202F]+$/u.test(word)) {
      if (current) out.push(current);
      current = '';
      yield null;
      continue;
    }
    if (current) {
      out.push(current);
      current = '';
    }
    if (measureTextWidth(ctx, word) <= width) {
      current = word;
      yield null;
      continue;
    }
    // NBSP characters are part of this word segment, so normal wrapping
    // cannot break at them. An oversized segment retains emergency
    // grapheme wrapping without splitting a Unicode grapheme cluster.
    const boundaries = getTextGraphemeBoundaries(word);
    let offset = 0;
    const graphemeCount = boundaries.length - 1;
    while (offset < graphemeCount) {
      const count = yield* longestFittingGraphemePrefixWork(ctx, word, boundaries, offset, width);
      const line = word.slice(boundaries[offset], boundaries[offset + count]);
      offset += count;
      if (offset < graphemeCount) out.push(line);
      else current = line;
      yield null;
    }
  }
  if (current) out.push(current);
  return out;
}

function drainTextLayoutWork(work) {
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
}

async function drainTextLayoutWorkAsync(work, checkpoint) {
  let step = work.next();
  while (!step.done) {
    await checkpoint();
    step = work.next();
  }
  return step.value;
}

function wrapText(ctx, text, maxWidth) {
  return drainTextLayoutWork(wrapTextLayoutWork(ctx, text, maxWidth));
}

async function wrapTextAsync(ctx, text, maxWidth, checkpoint) {
  return drainTextLayoutWorkAsync(wrapTextLayoutWork(ctx, text, maxWidth), checkpoint);
}

const TF_HANDLE_LABELS = {
  nw: 'Северо-западный маркер изменения размера',
  n: 'Северный маркер изменения размера',
  ne: 'Северо-восточный маркер изменения размера',
  e: 'Восточный маркер изменения размера',
  se: 'Юго-восточный маркер изменения размера',
  s: 'Южный маркер изменения размера',
  sw: 'Юго-западный маркер изменения размера',
  w: 'Западный маркер изменения размера',
};
const TF_HANDLE_KEYBOARD_HELP = 'Стрелки изменяют размер поля. Shift и стрелка перемещают поле. Alt и стрелка поворачивают поле на 1 градус; Shift+Alt и стрелка — на 15 градусов. Ctrl и стрелка изменяют шаг размера или перемещения на 10 пикселей. Enter или Пробел возвращают фокус к тексту.';

function moveTextFieldByKeyboard(tf, dx, dy) {
  if (isGridSnapActive()) {
    const step = state.gridSize;
    const moveAxis = (value, delta) => {
      if (!delta) return snapGridCoordinate(value);
      const units = Math.max(1, Math.round(Math.abs(delta) / step));
      return snapGridCoordinate(value) + Math.sign(delta) * units * step;
    };
    tf.canvasX = moveAxis(tf.canvasX, dx);
    tf.canvasY = moveAxis(tf.canvasY, dy);
  } else {
    tf.canvasX = Math.round(tf.canvasX + dx);
    tf.canvasY = Math.round(tf.canvasY + dy);
  }
  applyTextFieldDOM(tf);
}

function resizeTextFieldByKeyboard(tf, name, dx, dy) {
  const nearL = name.includes('w'), nearR = name.includes('e');
  const nearT = name.includes('n'), nearB = name.includes('s');
  let { canvasX: x, canvasY: y, canvasW: w, canvasH: h } = tf;
  const right = x + w, bottom = y + h;
  if (nearL && dx) {
    const nextLeft = Math.min(right - 2, x + dx);
    x = nextLeft;
    w = right - nextLeft;
  } else if (nearR && dx) {
    w = Math.max(2, w + dx);
  }
  if (nearT && dy) {
    const nextTop = Math.min(bottom - 2, y + dy);
    y = nextTop;
    h = bottom - nextTop;
  } else if (nearB && dy) {
    h = Math.max(2, h + dy);
  }
  x = Math.round(x);
  y = Math.round(y);
  w = Math.max(2, Math.round(w));
  h = Math.max(2, Math.round(h));
  const snapped = snapGridBounds(x, y, x + w, y + h, true);
  x = snapped.left;
  y = snapped.top;
  w = Math.max(2, snapped.right - snapped.left);
  h = Math.max(2, snapped.bottom - snapped.top);
  if (x === tf.canvasX && y === tf.canvasY && w === tf.canvasW && h === tf.canvasH) return;
  Object.assign(tf, { canvasX: x, canvasY: y, canvasW: w, canvasH: h });
  applyTextFieldDOM(tf);
}

function handleTFHandleKeydown(tf, name, event) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    event.stopPropagation();
    tf.el.focus();
    return;
  }
  if (!['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft'].includes(event.key)) return;

  event.preventDefault();
  event.stopPropagation();
  const step = isGridSnapActive()
    ? state.gridSize * (event.ctrlKey ? 10 : 1)
    : event.ctrlKey ? 10 : 1;
  const direction = {
    ArrowUp: [0, -1],
    ArrowRight: [1, 0],
    ArrowDown: [0, 1],
    ArrowLeft: [-1, 0],
  }[event.key];

  if (event.altKey) {
    const directionSign = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1;
    const degrees = directionSign * (event.shiftKey ? 15 : 1);
    tf.rotation = normalizeTextRotation((Number(tf.rotation) || 0) + degrees);
    applyTextFieldDOM(tf);
    return;
  }
  if (event.shiftKey) {
    moveTextFieldByKeyboard(tf, direction[0] * step, direction[1] * step);
    return;
  }

  // Resize along the selected handle's local axes, even when the field is rotated.
  const local = textLocalDelta(tf,
    direction[0] * state.view.scale * step,
    direction[1] * state.view.scale * step
  );
  resizeTextFieldByKeyboard(tf, name, local.x, local.y);
}

function createTFHandles(tf) {
  tf.handles = {};
  for (const name of ['nw','n','ne','e','se','s','sw','w']) {
    const el = document.createElement('div');
    el.className = 'tfHandle';
    el.dataset.tfHandle = name;
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.setAttribute('aria-label', TF_HANDLE_LABELS[name]);
    el.setAttribute('aria-description', TF_HANDLE_KEYBOARD_HELP);
    el.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowRight ArrowDown ArrowLeft Shift+ArrowUp Shift+ArrowRight Shift+ArrowDown Shift+ArrowLeft Alt+ArrowUp Alt+ArrowRight Alt+ArrowDown Alt+ArrowLeft Shift+Alt+ArrowUp Shift+Alt+ArrowRight Shift+Alt+ArrowDown Shift+Alt+ArrowLeft Control+ArrowUp Control+ArrowRight Control+ArrowDown Control+ArrowLeft Control+Shift+ArrowUp Control+Shift+ArrowRight Control+Shift+ArrowDown Control+Shift+ArrowLeft Enter Space');
    el.title = `${TF_HANDLE_LABELS[name]}. ${TF_HANDLE_KEYBOARD_HELP}`;
    el.style.cursor = name === 'nw' || name === 'se' ? 'nwse-resize'
                    : name === 'ne' || name === 'sw' ? 'nesw-resize'
                    : name === 'n' || name === 's' ? 'ns-resize' : 'ew-resize';
    el.innerHTML = `<svg viewBox="0 0 10 10" preserveAspectRatio="xMidYMid meet">
      <circle cx="5" cy="5" r="4" fill="none" stroke="#000" stroke-width="1" stroke-dasharray="2 2" class="ants1"/>
      <circle cx="5" cy="5" r="4" fill="none" stroke="#fff" stroke-width="1" stroke-dasharray="2 2" class="ants2"/>
    </svg>`;
    el.addEventListener('pointerdown', ev => {
      if (ev.button !== 0) return;
      ev.preventDefault(); ev.stopPropagation();
      startTFResize(tf, ev, { nearL: name.includes('w'), nearR: name.includes('e'), nearT: name.includes('n'), nearB: name.includes('s') });
    });
    el.addEventListener('keydown', event => handleTFHandleKeydown(tf, name, event));
    $('#tfLayer').appendChild(el);
    tf.handles[name] = el;
  }
}

function normalizeTextRotation(degrees) {
  const normalized = ((degrees + 180) % 360 + 360) % 360 - 180;
  return Math.abs(normalized) < 1e-10 ? 0 : normalized;
}

function rotateTextPoint(x, y, centerX, centerY, angle) {
  const dx = x - centerX;
  const dy = y - centerY;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return { x: centerX + dx * cos - dy * sin, y: centerY + dx * sin + dy * cos };
}

function textLocalPoint(tf, clientX, clientY) {
  const scale = state.view.scale;
  const rect = viewCanvasRect;
  const left = rect.left + state.view.x + tf.canvasX * scale;
  const top = rect.top + state.view.y + tf.canvasY * scale;
  const centerX = tf.canvasW / 2;
  const centerY = tf.canvasH / 2;
  const dx = (clientX - left) / scale - centerX;
  const dy = (clientY - top) / scale - centerY;
  const angle = -(Number(tf.rotation) || 0) * Math.PI / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return { x: centerX + dx * cos - dy * sin, y: centerY + dx * sin + dy * cos };
}

function textLocalDelta(tf, deltaX, deltaY, rotation = Number(tf.rotation) || 0) {
  const angle = -rotation * Math.PI / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const scale = state.view.scale;
  return { x: (deltaX * cos - deltaY * sin) / scale, y: (deltaX * sin + deltaY * cos) / scale };
}

function updateTFHandles(tf) {
  if (!tf.handles) return;
  const sc = state.view.scale, r = viewCanvasRect;
  const bx = r.left + state.view.x + tf.canvasX * sc, by = r.top + state.view.y + tf.canvasY * sc;
  const w = tf.canvasW * sc, h = tf.canvasH * sc;
  const centerX = bx + w / 2, centerY = by + h / 2;
  const angle = (Number(tf.rotation) || 0) * Math.PI / 180;
  const local = { nw: [0, 0], n: [w/2, 0], ne: [w, 0], e: [w,h/2], se: [w,h], s: [w/2,h], sw: [0,h], w: [0,h/2] };
  const pos = Object.fromEntries(Object.entries(local).map(([name, point]) => {
    const rotated = rotateTextPoint(bx + point[0], by + point[1], centerX, centerY, angle);
    return [name, [rotated.x, rotated.y]];
  }));
  const sz = dvh(1);
  for (const name in pos) {
    const el = tf.handles[name];
    if (!el) continue;
    const [hx, hy] = pos[name];
    Object.assign(el.style, { width: sz + 'px', height: sz + 'px', left: (hx - sz / 2) + 'px', top: (hy - sz / 2) + 'px' });
  }
}

function removeTFHandles(tf) {
  if (!tf.handles) return;
  for (const n in tf.handles) tf.handles[n].remove();
  tf.handles = null;
}

function textLayoutMatches(tf, text, width) {
  const latest = tf?.latestTextLayout;
  return !!latest && latest.text === text && latest.width === width &&
    latest.fontFamily === tf.fontFamily && latest.fontSize === tf.fontSize &&
    latest.bold === !!tf.style.bold && latest.italic === !!tf.style.italic;
}

function rememberTextLayout(tf, text, width, lines) {
  tf.latestTextLayout = {
    text, width, fontFamily: tf.fontFamily, fontSize: tf.fontSize,
    bold: !!tf.style.bold, italic: !!tf.style.italic, lines,
  };
}

function cacheTextLayout(tf, content, width, lines) {
  if (content.length > TEXT_LAYOUT_CACHE_MAX_TEXT_LENGTH) return;
  const cache = getTextLayoutCache(tf);
  const key = makeTextLayoutCacheKey(content, width, tf);
  cache.set(key, { lines, textLength: content.length });
  let totalTextLength = 0;
  for (const entry of cache.values()) totalTextLength += entry.textLength;
  while (cache.size > TEXT_LAYOUT_CACHE_LIMIT || totalTextLength > TEXT_LAYOUT_CACHE_MAX_TOTAL_TEXT_LENGTH) {
    const oldest = cache.keys().next().value;
    const removed = cache.get(oldest);
    cache.delete(oldest);
    totalTextLength -= removed?.textLength || 0;
  }
}

function getTextLayoutLines(tf, text, canvasWidth = Math.max(1, Math.round(tf.canvasW)), measureCtx = getTextMeasureContext()) {
  const content = String(text ?? '');
  const width = Math.max(1, Math.round(canvasWidth));
  if (textLayoutMatches(tf, content, width)) return tf.latestTextLayout.lines;
  const cache = getTextLayoutCache(tf);
  const shouldCacheLayout = content.length <= TEXT_LAYOUT_CACHE_MAX_TEXT_LENGTH;
  const key = shouldCacheLayout ? makeTextLayoutCacheKey(content, width, tf) : null;
  const cached = key === null ? null : cache.get(key);
  if (cached) {
    cache.delete(key);
    cache.set(key, cached);
    rememberTextLayout(tf, content, width, cached.lines);
    return cached.lines;
  }

  measureCtx.font = fontStr(tf.fontFamily, tf.fontSize, tf.style);
  measureCtx.textBaseline = 'top';
  const maxWidth = Math.max(1, width - 2 * TF_PAD);
  const lines = [];
  for (const logical of content.split('\n')) {
    if (!logical) { lines.push(''); continue; }
    const wrapped = wrapText(measureCtx, logical, maxWidth);
    if (wrapped.length === 0) lines.push(''); else for (const line of wrapped) lines.push(line);
  }
  rememberTextLayout(tf, content, width, lines);
  cacheTextLayout(tf, content, width, lines);
  return lines;
}

function createTextWorkSlicer(shouldCancel = null) {
  let sliceStartedAt = performance.now();
  const checkCancelled = () => {
    if (shouldCancel?.()) {
      const error = new Error('Text rendering was cancelled.');
      error.name = 'TextRenderCancelledError';
      throw error;
    }
  };
  return async (force = false) => {
    checkCancelled();
    if (!force && performance.now() - sliceStartedAt < TEXT_RENDER_SLICE_BUDGET_MS) return;
    await new Promise(resolve => setTimeout(resolve, 0));
    checkCancelled();
    sliceStartedAt = performance.now();
  };
}

async function longestFittingGraphemePrefixAsync(ctx, graphemes, start, maxWidth, checkpoint) {
  let low = 1;
  let high = graphemes.length - start;
  let best = 0;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    const candidate = graphemes.slice(start, start + middle).join('');
    if (measureTextWidth(ctx, candidate) <= maxWidth) {
      best = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
    await checkpoint();
  }
  if (best === 0) return 1;
  while (best < graphemes.length - start) {
    const candidate = graphemes.slice(start, start + best + 1).join('');
    if (measureTextWidth(ctx, candidate) > maxWidth) break;
    best++;
    await checkpoint();
  }
  while (best > 1 && measureTextWidth(ctx, graphemes.slice(start, start + best).join('')) > maxWidth) {
    best--;
    await checkpoint();
  }
  return best;
}

async function wrapTextAsync(ctx, text, maxWidth, checkpoint) {
  const out = [];
  if (!text) return out;
  const width = Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : 1;
  let current = '';
  const words = text.split(/([^\S\u00A0\u202F]+)/u);
  for (const word of words) {
    if (!word) continue;
    const candidate = current + word;
    if (measureTextWidth(ctx, candidate) <= width) {
      current = candidate;
      await checkpoint();
      continue;
    }
    if (/^[^\S\u00A0\u202F]+$/u.test(word)) {
      if (current) out.push(current);
      current = '';
      await checkpoint();
      continue;
    }
    if (current) {
      out.push(current);
      current = '';
    }
    if (measureTextWidth(ctx, word) <= width) {
      current = word;
      await checkpoint();
      continue;
    }
    const graphemes = splitTextGraphemes(word);
    let offset = 0;
    while (offset < graphemes.length) {
      const count = await longestFittingGraphemePrefixAsync(ctx, graphemes, offset, width, checkpoint);
      const line = graphemes.slice(offset, offset + count).join('');
      offset += count;
      if (offset < graphemes.length) out.push(line);
      else current = line;
      await checkpoint();
    }
  }
  if (current) out.push(current);
  return out;
}

async function getTextLayoutLinesAsync(tf, text, canvasWidth = Math.max(1, Math.round(tf.canvasW)), checkpoint = createTextWorkSlicer()) {
  const content = String(text ?? '');
  const width = Math.max(1, Math.round(canvasWidth));
  if (textLayoutMatches(tf, content, width)) return tf.latestTextLayout.lines;
  const cache = getTextLayoutCache(tf);
  const shouldCacheLayout = content.length <= TEXT_LAYOUT_CACHE_MAX_TEXT_LENGTH;
  const key = shouldCacheLayout ? makeTextLayoutCacheKey(content, width, tf) : null;
  const cached = key === null ? null : cache.get(key);
  if (cached) {
    cache.delete(key);
    cache.set(key, cached);
    rememberTextLayout(tf, content, width, cached.lines);
    return cached.lines;
  }

  const measureCtx = getTextMeasureContext();
  measureCtx.font = fontStr(tf.fontFamily, tf.fontSize, tf.style);
  measureCtx.textBaseline = 'top';
  const maxWidth = Math.max(1, width - 2 * TF_PAD);
  const lines = [];
  for (const logical of content.split('\n')) {
    if (!logical) lines.push('');
    else {
      const wrapped = await wrapTextAsync(measureCtx, logical, maxWidth, checkpoint);
      if (wrapped.length === 0) lines.push(''); else for (const line of wrapped) { lines.push(line); await checkpoint(); }
    }
    await checkpoint();
  }
  rememberTextLayout(tf, content, width, lines);
  cacheTextLayout(tf, content, width, lines);
  return lines;
}

function clipTextCanvasToRect(canvas, worldX, worldY, selection) {
  const width = canvas.width;
  const height = canvas.height;
  const left = Math.max(0, Math.min(width, Math.ceil(selection.x - worldX)));
  const top = Math.max(0, Math.min(height, Math.ceil(selection.y - worldY)));
  const right = Math.max(0, Math.min(width, Math.ceil(selection.x + selection.w - worldX)));
  const bottom = Math.max(0, Math.min(height, Math.ceil(selection.y + selection.h - worldY)));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Не удалось применить прямоугольное выделение к тексту.');

  // Clear only the four areas outside the selection. Reset the transform
  // because rotated text canvases retain the transform used for drawImage().
  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  if (right <= left || bottom <= top) {
    context.clearRect(0, 0, width, height);
  } else {
    if (top > 0) context.clearRect(0, 0, width, top);
    if (bottom < height) context.clearRect(0, bottom, width, height - bottom);
    if (left > 0) context.clearRect(0, top, left, bottom - top);
    if (right < width) context.clearRect(right, top, width - right, bottom - top);
  }
  context.restore();
}

function prepareTextCanvasLayout(tf, lines) {
  const cW = Math.max(1, Math.round(tf.canvasW));
  const cH = Math.max(1, Math.round(tf.canvasH));
  if (!Number.isSafeInteger(cW) || !Number.isSafeInteger(cH) || !Number.isFinite(tf.fontSize) || tf.fontSize <= 0) {
    throw new RangeError('Размер текстовой области не представим точно.');
  }
  const measureCtx = getTextMeasureContext();
  measureCtx.font = fontStr(tf.fontFamily, tf.fontSize, tf.style);
  measureCtx.textBaseline = 'top';
  const lineH = tf.fontSize * TF_LINE;
  const lead = (lineH - tf.fontSize) / 2;
  const totalH = lines.length * lineH;
  const startY = TF_PAD + (cH - 2 * TF_PAD - totalH) / 2 + lead;
  let inkLeft = cW, inkTop = cH, inkRight = 0, inkBottom = 0;
  const layout = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line) { layout.push(null); continue; }
    const y = startY + index * lineH;
    const width = measureTextWidth(measureCtx, line);
    let x = TF_PAD;
    if (tf.style.align === 'center') x = (cW - width) / 2;
    else if (tf.style.align === 'right') x = cW - width - TF_PAD;
    layout.push({ line, x, y, width });
    const horizontalGuard = Math.max(4, tf.fontSize * 0.5);
    inkLeft = Math.min(inkLeft, Math.floor(x - horizontalGuard));
    inkTop = Math.min(inkTop, Math.floor(y - Math.max(2, tf.fontSize * 0.25)));
    inkRight = Math.max(inkRight, Math.ceil(x + width + horizontalGuard));
    inkBottom = Math.max(inkBottom, Math.ceil(y + tf.fontSize * 1.55));
  }
  const intersectsField = inkRight > 0 && inkLeft < cW && inkBottom > 0 && inkTop < cH;
  const cropX = intersectsField ? Math.max(0, inkLeft) : 0;
  const cropY = intersectsField ? Math.max(0, inkTop) : 0;
  const endX = intersectsField ? Math.min(cW, inkRight) : 1;
  const endY = intersectsField ? Math.min(cH, inkBottom) : 1;
  const outW = Math.max(1, endX - cropX);
  const outH = Math.max(1, endY - cropY);
  return {
    cW, cH, lines, layout, cropX, cropY, outW, outH, intersectsField,
    hasLayout: layout.some(Boolean),
    baseX: Math.round(tf.canvasX), baseY: Math.round(tf.canvasY),
  };
}

async function prepareTextCanvasLayoutAsync(tf, lines, checkpoint) {
  const cW = Math.max(1, Math.round(tf.canvasW));
  const cH = Math.max(1, Math.round(tf.canvasH));
  if (!Number.isSafeInteger(cW) || !Number.isSafeInteger(cH) || !Number.isFinite(tf.fontSize) || tf.fontSize <= 0) {
    throw new RangeError('Размер текстовой области не представим точно.');
  }
  const measureCtx = getTextMeasureContext();
  measureCtx.font = fontStr(tf.fontFamily, tf.fontSize, tf.style);
  measureCtx.textBaseline = 'top';
  const lineH = tf.fontSize * TF_LINE;
  const lead = (lineH - tf.fontSize) / 2;
  const totalH = lines.length * lineH;
  const startY = TF_PAD + (cH - 2 * TF_PAD - totalH) / 2 + lead;
  let inkLeft = cW, inkTop = cH, inkRight = 0, inkBottom = 0;
  const layout = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line) layout.push(null);
    else {
      const y = startY + index * lineH;
      const width = measureTextWidth(measureCtx, line);
      let x = TF_PAD;
      if (tf.style.align === 'center') x = (cW - width) / 2;
      else if (tf.style.align === 'right') x = cW - width - TF_PAD;
      layout.push({ line, x, y, width });
      const horizontalGuard = Math.max(4, tf.fontSize * 0.5);
      inkLeft = Math.min(inkLeft, Math.floor(x - horizontalGuard));
      inkTop = Math.min(inkTop, Math.floor(y - Math.max(2, tf.fontSize * 0.25)));
      inkRight = Math.max(inkRight, Math.ceil(x + width + horizontalGuard));
      inkBottom = Math.max(inkBottom, Math.ceil(y + tf.fontSize * 1.55));
    }
    await checkpoint();
  }
  const intersectsField = inkRight > 0 && inkLeft < cW && inkBottom > 0 && inkTop < cH;
  const cropX = intersectsField ? Math.max(0, inkLeft) : 0;
  const cropY = intersectsField ? Math.max(0, inkTop) : 0;
  const endX = intersectsField ? Math.min(cW, inkRight) : 1;
  const endY = intersectsField ? Math.min(cH, inkBottom) : 1;
  return {
    cW, cH, lines, layout, cropX, cropY,
    outW: Math.max(1, endX - cropX), outH: Math.max(1, endY - cropY),
    intersectsField, hasLayout: layout.some(Boolean),
    baseX: Math.round(tf.canvasX), baseY: Math.round(tf.canvasY),
  };
}

function drawTextCanvasLines(tf, prepared, canvas) {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Не удалось создать поверхность для текста.');
  ctx.clearRect(0, 0, prepared.outW, prepared.outH);
  if (!prepared.intersectsField) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(-prepared.cropX, -prepared.cropY, prepared.cW, prepared.cH);
  ctx.clip();
  ctx.font = fontStr(tf.fontFamily, tf.fontSize, tf.style);
  ctx.textBaseline = 'top';
  ctx.fillStyle = tf.style.smooth
    ? `rgba(${tf.color[0]},${tf.color[1]},${tf.color[2]},${tf.color[3] / 255})`
    : `rgb(${tf.color[0]},${tf.color[1]},${tf.color[2]})`;
  for (const item of prepared.layout) {
    if (!item) continue;
    const x = item.x - prepared.cropX, y = item.y - prepared.cropY;
    ctx.fillText(item.line, x, y);
    if (tf.style.underline) ctx.fillRect(x, y + tf.fontSize, item.width, Math.max(1, tf.fontSize / 14));
    if (tf.style.strike) ctx.fillRect(x, y + tf.fontSize * 0.55, item.width, Math.max(1, tf.fontSize / 14));
  }
  ctx.restore();
}

async function drawTextCanvasLinesAsync(tf, prepared, canvas, checkpoint) {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Не удалось создать поверхность для текста.');
  if (!prepared.intersectsField) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(-prepared.cropX, -prepared.cropY, prepared.cW, prepared.cH);
  ctx.clip();
  ctx.font = fontStr(tf.fontFamily, tf.fontSize, tf.style);
  ctx.textBaseline = 'top';
  ctx.fillStyle = tf.style.smooth
    ? `rgba(${tf.color[0]},${tf.color[1]},${tf.color[2]},${tf.color[3] / 255})`
    : `rgb(${tf.color[0]},${tf.color[1]},${tf.color[2]})`;
  for (const item of prepared.layout) {
    if (!item) continue;
    const x = item.x - prepared.cropX, y = item.y - prepared.cropY;
    ctx.fillText(item.line, x, y);
    if (tf.style.underline) ctx.fillRect(x, y + tf.fontSize, item.width, Math.max(1, tf.fontSize / 14));
    if (tf.style.strike) ctx.fillRect(x, y + tf.fontSize * 0.55, item.width, Math.max(1, tf.fontSize / 14));
    await checkpoint();
  }
  ctx.restore();
}

function rotateTextCanvas(tf, prepared, sourceCanvas, targetCanvas = null) {
  let outputCanvas = sourceCanvas;
  let outputX = prepared.cropX;
  let outputY = prepared.cropY;
  const rotation = ((Number(tf.rotation) || 0) % 360) * Math.PI / 180;
  if (Math.abs(rotation) > 1e-10 && prepared.hasLayout && prepared.intersectsField) {
    const centerX = prepared.cW / 2;
    const centerY = prepared.cH / 2;
    const corners = [
      rotateTextPoint(prepared.cropX, prepared.cropY, centerX, centerY, rotation),
      rotateTextPoint(prepared.cropX + prepared.outW, prepared.cropY, centerX, centerY, rotation),
      rotateTextPoint(prepared.cropX, prepared.cropY + prepared.outH, centerX, centerY, rotation),
      rotateTextPoint(prepared.cropX + prepared.outW, prepared.cropY + prepared.outH, centerX, centerY, rotation),
    ];
    const minX = Math.floor(Math.min(...corners.map(point => point.x)));
    const minY = Math.floor(Math.min(...corners.map(point => point.y)));
    const maxX = Math.ceil(Math.max(...corners.map(point => point.x)));
    const maxY = Math.ceil(Math.max(...corners.map(point => point.y)));
    const rotatedWidth = Math.max(1, maxX - minX);
    const rotatedHeight = Math.max(1, maxY - minY);
    const rotatedCanvas = newTransientCanvas(rotatedWidth, rotatedHeight);
    const rotatedContext = rotatedCanvas.getContext('2d');
    if (!rotatedContext) throw new Error('Не удалось создать поверхность для поворота текста.');
    rotatedContext.translate(-minX, -minY);
    rotatedContext.translate(centerX, centerY);
    rotatedContext.rotate(rotation);
    rotatedContext.translate(-centerX, -centerY);
    rotatedContext.drawImage(sourceCanvas, 0, 0);
    if (targetCanvas) {
      targetCanvas.width = rotatedWidth;
      targetCanvas.height = rotatedHeight;
      const targetContext = targetCanvas.getContext('2d');
      if (!targetContext) throw new Error('Не удалось обновить предварительный просмотр текста.');
      targetContext.drawImage(rotatedCanvas, 0, 0);
      outputCanvas = targetCanvas;
      rotatedCanvas.width = 1;
      rotatedCanvas.height = 1;
    } else {
      outputCanvas = rotatedCanvas;
    }
    outputX = minX;
    outputY = minY;
  } else if (targetCanvas && sourceCanvas !== targetCanvas) {
    targetCanvas.width = sourceCanvas.width;
    targetCanvas.height = sourceCanvas.height;
    const targetContext = targetCanvas.getContext('2d');
    if (!targetContext) throw new Error('Не удалось обновить предварительный просмотр текста.');
    targetContext.drawImage(sourceCanvas, 0, 0);
    outputCanvas = targetCanvas;
  }
  return { canvas: outputCanvas, x: outputX, y: outputY };
}

function applyTextSelectionClipping(tf, prepared, rendered) {
  const selection = state.selection;
  const rectSelection = selection?.type === 'rect' ? selection : null;
  const maskSelection = selection && !rectSelection ? selection : null;
  if ((!tf.style.smooth || maskSelection) && prepared.hasLayout) {
    const outputCanvas = rendered.canvas;
    const outputContext = outputCanvas.getContext('2d');
    if (!outputContext) throw new Error('Не удалось применить ограничение выделения к тексту.');
    const worldX = prepared.baseX + rendered.x;
    const worldY = prepared.baseY + rendered.y;
    const tileSize = outputCanvas.width * outputCanvas.height <= 262144
      ? Math.max(outputCanvas.width, outputCanvas.height)
      : 128;
    for (let tileY = 0; tileY < outputCanvas.height; tileY += tileSize) {
      const height = Math.min(tileSize, outputCanvas.height - tileY);
      for (let tileX = 0; tileX < outputCanvas.width; tileX += tileSize) {
        const tileWidth = Math.min(tileSize, outputCanvas.width - tileX);
        const image = outputContext.getImageData(tileX, tileY, tileWidth, height);
        const data = image.data;
        for (let pixel = 0, alphaIndex = 3; pixel < data.length / 4; pixel++, alphaIndex += 4) {
          let alpha = data[alphaIndex];
          if (alpha === 0) continue;
          if (!tf.style.smooth) alpha = alpha >= 128 ? tf.color[3] : 0;
          if (alpha !== 0 && maskSelection) {
            const x = tileX + pixel % tileWidth;
            const y = tileY + Math.floor(pixel / tileWidth);
            const wx = worldX + x;
            const wy = worldY + y;
            const inside = wx >= 0 && wy >= 0 && wx < maskSelection.w && wy < maskSelection.h &&
              maskHasAt(maskSelection, wx, wy);
            if (!inside) alpha = 0;
          }
          if (alpha === 0) {
            data[alphaIndex - 3] = 0;
            data[alphaIndex - 2] = 0;
            data[alphaIndex - 1] = 0;
          }
          data[alphaIndex] = alpha;
        }
        outputContext.putImageData(image, tileX, tileY);
      }
    }
  }
  if (rectSelection && prepared.hasLayout) {
    clipTextCanvasToRect(
      rendered.canvas,
      prepared.baseX + rendered.x,
      prepared.baseY + rendered.y,
      rectSelection,
    );
  }
  return rendered;
}

async function applyTextSelectionClippingAsync(tf, prepared, rendered, checkpoint) {
  const selection = state.selection;
  const rectSelection = selection?.type === 'rect' ? selection : null;
  const maskSelection = selection && !rectSelection ? selection : null;
  if ((!tf.style.smooth || maskSelection) && prepared.hasLayout) {
    const outputCanvas = rendered.canvas;
    const outputContext = outputCanvas.getContext('2d');
    if (!outputContext) throw new Error('Не удалось применить ограничение выделения к тексту.');
    const worldX = prepared.baseX + rendered.x;
    const worldY = prepared.baseY + rendered.y;
    const tileSize = 128;
    for (let tileY = 0; tileY < outputCanvas.height; tileY += tileSize) {
      const height = Math.min(tileSize, outputCanvas.height - tileY);
      for (let tileX = 0; tileX < outputCanvas.width; tileX += tileSize) {
        const tileWidth = Math.min(tileSize, outputCanvas.width - tileX);
        const image = outputContext.getImageData(tileX, tileY, tileWidth, height);
        const data = image.data;
        for (let pixel = 0, alphaIndex = 3; pixel < data.length / 4; pixel++, alphaIndex += 4) {
          let alpha = data[alphaIndex];
          if (alpha === 0) continue;
          if (!tf.style.smooth) alpha = alpha >= 128 ? tf.color[3] : 0;
          if (alpha !== 0 && maskSelection) {
            const x = tileX + pixel % tileWidth;
            const y = tileY + Math.floor(pixel / tileWidth);
            const wx = worldX + x;
            const wy = worldY + y;
            const inside = wx >= 0 && wy >= 0 && wx < maskSelection.w && wy < maskSelection.h &&
              maskHasAt(maskSelection, wx, wy);
            if (!inside) alpha = 0;
          }
          if (alpha === 0) {
            data[alphaIndex - 3] = 0;
            data[alphaIndex - 2] = 0;
            data[alphaIndex - 1] = 0;
          }
          data[alphaIndex] = alpha;
        }
        outputContext.putImageData(image, tileX, tileY);
        await checkpoint();
      }
    }
  }
  if (rectSelection && prepared.hasLayout) {
    clipTextCanvasToRect(
      rendered.canvas,
      prepared.baseX + rendered.x,
      prepared.baseY + rendered.y,
      rectSelection,
    );
  }
  return rendered;
}

function renderTextCanvas(tf, text, allowMemoryRecovery = false, targetCanvas = null) {
  const lines = getTextLayoutLines(tf, text);
  const prepared = prepareTextCanvasLayout(tf, lines);
  const off = targetCanvas || (allowMemoryRecovery
    ? newCanvas(prepared.outW, prepared.outH)
    : newTransientCanvas(prepared.outW, prepared.outH));
  if (off.width !== prepared.outW) off.width = prepared.outW;
  if (off.height !== prepared.outH) off.height = prepared.outH;
  drawTextCanvasLines(tf, prepared, off);
  const rendered = rotateTextCanvas(tf, prepared, off, targetCanvas);
  return applyTextSelectionClipping(tf, prepared, rendered);
}

async function renderTextCanvasAsync(tf, text, allowMemoryRecovery = false, shouldCancel = null) {
  const checkpoint = createTextWorkSlicer(shouldCancel);
  let off = null;
  let rotated = null;
  try {
    const lines = await getTextLayoutLinesAsync(tf, text, Math.max(1, Math.round(tf.canvasW)), checkpoint);
    const prepared = await prepareTextCanvasLayoutAsync(tf, lines, checkpoint);
    off = allowMemoryRecovery
      ? newCanvas(prepared.outW, prepared.outH)
      : newTransientCanvas(prepared.outW, prepared.outH);
    if (off.width !== prepared.outW) off.width = prepared.outW;
    if (off.height !== prepared.outH) off.height = prepared.outH;
    await drawTextCanvasLinesAsync(tf, prepared, off, checkpoint);
    await checkpoint();
    const rendered = rotateTextCanvas(tf, prepared, off);
    rotated = rendered.canvas === off ? null : rendered.canvas;
    if (rotated) { off.width = 1; off.height = 1; off = null; }
    const clipped = await applyTextSelectionClippingAsync(tf, prepared, rendered, checkpoint);
    await checkpoint();
    return clipped;
  } catch (error) {
    if (rotated && rotated !== off) { rotated.width = 1; rotated.height = 1; }
    if (off) { off.width = 1; off.height = 1; }
    throw error;
  }
}

function positionTextPreview(tf) {
  if (!tf?.previewEl) return;
  const sc = state.view.scale, r = viewCanvasRect, b = tf.previewBounds;
  const bx = b ? b.x : 0, by = b ? b.y : 0;
  const bw = b ? b.w : tf.canvasW, bh = b ? b.h : tf.canvasH;
  Object.assign(tf.previewEl.style, {
    left: (r.left + state.view.x + (tf.canvasX + bx) * sc) + 'px',
    top: (r.top + state.view.y + (tf.canvasY + by) * sc) + 'px',
    width: (bw * sc) + 'px', height: (bh * sc) + 'px',
    transform: 'none',
    transformOrigin: '0 0',
  });
}

function clipTextPolygonToBounds(polygon, width, height) {
  const clip = (points, inside, intersect) => {
    if (!points.length) return [];
    const result = [];
    let previous = points[points.length - 1];
    let previousInside = inside(previous);
    for (const current of points) {
      const currentInside = inside(current);
      if (currentInside !== previousInside) result.push(intersect(previous, current));
      if (currentInside) result.push(current);
      previous = current;
      previousInside = currentInside;
    }
    return result;
  };
  const verticalIntersection = x => (a, b) => {
    const amount = (x - a.x) / (b.x - a.x);
    return { x, y: a.y + (b.y - a.y) * amount };
  };
  const horizontalIntersection = y => (a, b) => {
    const amount = (y - a.y) / (b.y - a.y);
    return { x: a.x + (b.x - a.x) * amount, y };
  };
  let result = polygon;
  result = clip(result, point => point.x >= 0, verticalIntersection(0));
  result = clip(result, point => point.x <= width, verticalIntersection(width));
  result = clip(result, point => point.y >= 0, horizontalIntersection(0));
  result = clip(result, point => point.y <= height, horizontalIntersection(height));
  return result;
}

function getRotatedTextSelectionClipPath(tf, selection) {
  const width = Math.max(0, Number(tf.canvasW) || 0);
  const height = Math.max(0, Number(tf.canvasH) || 0);
  const centerX = width / 2;
  const centerY = height / 2;
  const angle = -(Number(tf.rotation) || 0) * Math.PI / 180;
  const selectionCorners = [
    { x: selection.x - tf.canvasX, y: selection.y - tf.canvasY },
    { x: selection.x + selection.w - tf.canvasX, y: selection.y - tf.canvasY },
    { x: selection.x + selection.w - tf.canvasX, y: selection.y + selection.h - tf.canvasY },
    { x: selection.x - tf.canvasX, y: selection.y + selection.h - tf.canvasY },
  ];
  const polygon = selectionCorners.map(point => rotateTextPoint(point.x, point.y, centerX, centerY, angle));
  const clipped = clipTextPolygonToBounds(polygon, width, height);
  if (clipped.length < 3) return 'inset(100%)';
  return `polygon(${clipped.map(point => `${Number(point.x.toFixed(4))}px ${Number(point.y.toFixed(4))}px`).join(', ')})`;
}

function createTextPreviewSignature(tf, text) {
  const selection = state.selection;
  const styleKey = [tf.style.bold, tf.style.italic, tf.style.underline, tf.style.strike, tf.style.smooth, tf.style.align].join('|');
  return {
    text, w: tf.canvasW, h: tf.canvasH, x: tf.canvasX, y: tf.canvasY,
    rotation: Number(tf.rotation) || 0, fontFamily: tf.fontFamily, fontSize: tf.fontSize,
    styleKey, colorKey: tf.color.join(','), selection,
    selectionType: selection?.type || 'none',
    selX: selection?.type === 'rect' ? selection.x : null,
    selY: selection?.type === 'rect' ? selection.y : null,
    selW: selection ? selection.w : null,
    selH: selection ? selection.h : null,
    selData: selection?.type === 'mask' ? maskStorageIdentity(selection) : null,
  };
}

function sameTextPreviewSignature(left, right) {
  return !!left && !!right && left.text === right.text && left.w === right.w && left.h === right.h &&
    left.x === right.x && left.y === right.y && left.rotation === right.rotation &&
    left.fontFamily === right.fontFamily && left.fontSize === right.fontSize &&
    left.styleKey === right.styleKey && left.colorKey === right.colorKey &&
    left.selection === right.selection && left.selectionType === right.selectionType &&
    left.selX === right.selX && left.selY === right.selY && left.selW === right.selW &&
    left.selH === right.selH && left.selData === right.selData;
}

function updateTextPreviewCanvas(tf, rendered, signature) {
  if (state.textField !== tf || !tf.previewEl?.isConnected) {
    rendered.canvas.width = 1;
    rendered.canvas.height = 1;
    return false;
  }
  let preview = tf.previewEl;
  if (preview !== rendered.canvas) {
    const previous = preview;
    preview = rendered.canvas;
    preview.className = 'tfPreview';
    preview.setAttribute('aria-hidden', 'true');
    previous.replaceWith(preview);
    tf.previewEl = preview;
    previous.width = 1;
    previous.height = 1;
  }
  tf.previewBounds = { x: rendered.x, y: rendered.y, w: preview.width, h: preview.height };
  tf.previewRenderedSignature = signature;
  positionTextPreview(tf);
  preview.style.display = 'block';
  preview.style.imageRendering = tf.style.smooth ? 'auto' : 'pixelated';
  const rgba = `rgba(${tf.color[0]},${tf.color[1]},${tf.color[2]},${tf.color[3] / 255})`;
  tf.el.style.color = 'transparent';
  tf.el.style.webkitTextFillColor = 'transparent';
  tf.el.style.caretColor = rgba;
  return true;
}

function refreshTextPreview(tf) {
  if (!tf?.previewEl) return;
  const text = getTextFieldText(tf);
  const signature = createTextPreviewSignature(tf, text);
  if (sameTextPreviewSignature(tf.previewSignature, signature)) return;
  tf.previewSignature = signature;
  tf.previewRenderedSignature = null;
  tf.previewGeneration = (tf.previewGeneration || 0) + 1;
  const generation = tf.previewGeneration;
  tf.previewBounds = null;
  positionTextPreview(tf);
  const preview = tf.previewEl, el = tf.el;
  const rgba = `rgba(${tf.color[0]},${tf.color[1]},${tf.color[2]},${tf.color[3] / 255})`;
  if (!text.trim()) {
    if (tf.previewFrame) { cancelAnimationFrame(tf.previewFrame); tf.previewFrame = 0; }
    tf.previewPromise = null;
    tf.previewBounds = null;
    positionTextPreview(tf);
    preview.style.display = 'none';
    el.style.color = 'transparent';
    el.style.webkitTextFillColor = 'transparent';
    el.style.caretColor = rgba;
    return;
  }
  if (tf.previewFrame) return;
  tf.previewFrame = requestAnimationFrame(() => {
    tf.previewFrame = 0;
    if (state.textField !== tf) return;
    if (tf.previewGeneration !== generation || tf.previewSignature !== signature) {
      tf.previewSignature = null;
      refreshTextPreview(tf);
      return;
    }
    const applyPreview = rendered => {
      if (state.textField !== tf || tf.previewGeneration !== generation || tf.previewSignature !== signature) {
        if (rendered?.canvas && rendered.canvas !== preview) {
          rendered.canvas.width = 1;
          rendered.canvas.height = 1;
        }
        return false;
      }
      return updateTextPreviewCanvas(tf, rendered, signature);
    };
    if (text.length >= TEXT_ASYNC_RENDER_THRESHOLD) {
      const promise = renderTextCanvasAsync(tf, text, false, () =>
        state.textField !== tf || tf.previewGeneration !== generation || tf.previewSignature !== signature
      ).then(rendered => applyPreview(rendered)).catch(error => {
        if (error?.name === 'TextRenderCancelledError') return false;
        if (state.textField === tf && tf.previewGeneration === generation && tf.previewSignature === signature) {
          console.warn('Text preview unavailable; using native editable text.', error);
          tf.previewBounds = null;
          tf.previewRenderedSignature = null;
          positionTextPreview(tf);
          preview.style.display = 'none';
          el.style.color = rgba;
          el.style.webkitTextFillColor = '';
          el.style.caretColor = rgba;
        }
        return false;
      }).finally(() => {
        if (tf.previewPromise === promise) tf.previewPromise = null;
      });
      tf.previewPromise = promise;
      return;
    }
    try {
      const rendered = renderTextCanvas(tf, text, false, preview);
      applyPreview(rendered);
    } catch (error) {
      console.warn('Text preview unavailable; using native editable text.', error);
      tf.previewBounds = null;
      tf.previewRenderedSignature = null;
      positionTextPreview(tf);
      preview.style.display = 'none';
      el.style.color = rgba;
      el.style.webkitTextFillColor = '';
      el.style.caretColor = rgba;
    }
  });
}

function restoreTextFieldDOM(tf) {
  if (!tf) return;
  const layer = $('#tfLayer');
  if (tf.previewEl?.parentNode !== layer) layer.appendChild(tf.previewEl);
  if (tf.el?.parentNode !== layer) layer.appendChild(tf.el);
  if (!tf.handles) createTFHandles(tf);
  applyTextFieldDOM(tf);
}

function applyTextFieldDOM(tf) {
  const sc = state.view.scale, el = tf.el, r = viewCanvasRect;
  const td = [];
  if (tf.style.underline) td.push('underline');
  if (tf.style.strike) td.push('line-through');
  const left = r.left + state.view.x + tf.canvasX * sc;
  const top = r.top + state.view.y + tf.canvasY * sc;
  const width = tf.canvasW * sc, height = tf.canvasH * sc;
  Object.assign(el.style, {
    left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px',
    padding: (TF_PAD * sc) + 'px', fontFamily: fontFamilyCss(tf.fontFamily),
    fontSize: (tf.fontSize * sc) + 'px', lineHeight: String(TF_LINE),
    color: `rgba(${tf.color[0]},${tf.color[1]},${tf.color[2]},${tf.color[3] / 255})`,
    fontWeight: tf.style.bold ? 'bold' : 'normal', fontStyle: tf.style.italic ? 'italic' : 'normal',
    textDecoration: td.join(' ') || 'none', textAlign: tf.style.align,
    transform: `rotate(${Number(tf.rotation) || 0}deg)`, transformOrigin: '50% 50%',
  });
  updateTextFieldCaretAlignment(tf);
  if (state.selection?.type === 'rect') {
    el.style.clipPath = getRotatedTextSelectionClipPath(tf, state.selection);
  } else el.style.clipPath = '';
  positionTextPreview(tf);
  refreshTextPreview(tf);
  updateTFHandles(tf);
}

function createTextField(cx, cy, source) {
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) return;
  const snappedPoint = snapGridPointToCanvas({ x: cx, y: cy });
  cx = snappedPoint.x;
  cy = snappedPoint.y;
  if (cx < 0 || cy < 0 || cx >= state.canvasW || cy >= state.canvasH) return;
  const fontSize = Number(state.fontSize);
  const textWidth = Math.round(fontSize * 10), textHeight = Math.round(fontSize * 2);
  if (!Number.isFinite(fontSize) || fontSize <= 0 || !Number.isSafeInteger(textWidth) || !Number.isSafeInteger(textHeight) ||
      !Number.isFinite(fontSize * state.view.scale) || !Number.isFinite(textWidth * state.view.scale) || !Number.isFinite(textHeight * state.view.scale)) {
    showOperationError('Размер шрифта невозможно представить в координатах текущего документа.');
    return;
  }
  if (state.textField && rasterizeTextField(state.textField, false, { allowAsync: false }) === false) return;
  const color = (source === 'secondary' ? state.secondary : state.primary).slice();
  const tf = {
    el: document.createElement('div'),
    previewEl: document.createElement('canvas'),
    color, colorSource: source,
    fontFamily: state.fontFamily, fontSize,
    style: { ...state.textStyle },
    canvasX: Math.round(cx), canvasY: Math.round(cy),
    canvasW: textWidth, canvasH: textHeight,
    rotation: 0,
    layerIndex: state.activeLayerIndex,
    layerRef: state.layers[state.activeLayerIndex],
    handles: null,
  };
  const el = tf.el;
  tf.previewEl.className = 'tfPreview';
  tf.previewEl.setAttribute('aria-hidden', 'true');
  el.className = 'tfOverlay';
  // The editor's data model is plain text; let Chromium handle caret and IME
  // editing while preventing rich HTML paste/formatting from entering the DOM.
  el.contentEditable = 'plaintext-only';
  el.tabIndex = 0;
  el.setAttribute('role', 'textbox');
  el.setAttribute('aria-label', 'Текстовое поле');
  el.setAttribute('aria-multiline', 'true');
  el.setAttribute('aria-description', 'Многострочное текстовое поле. Перетаскивайте текстовое поле для перемещения; Shift+перетаскивание выделяет фрагмент текста. Правая кнопка поворачивает поле. Shift+Enter добавляет новую строку. Enter фиксирует текст на слое. Escape отменяет текущее перемещение или редактирование. Нажмите Tab, чтобы перейти к маркерам изменения размера.');
  el.setAttribute('aria-keyshortcuts', 'Shift+Enter Enter Escape');
  el.spellcheck = false;
  $('#tfLayer').appendChild(tf.previewEl);
  $('#tfLayer').appendChild(el);
  createTFHandles(tf);
  applyTextFieldDOM(tf);
  el.addEventListener('keydown', e => {
    // IME uses Enter/Escape to confirm or dismiss the current composition.
    // Do not let those keys commit or cancel the whole text field.
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (textGeometryDragActive) { cancelActivePointerDrag(); return; }
      rasterizeTextField(tf, true);
    }
    else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void rasterizeTextField(tf, false); }
  });
  el.addEventListener('input', () => { void handleTextFieldInput(tf); });
  el.addEventListener('contextmenu', event => event.preventDefault());
  el.addEventListener('pointerdown', e => {
    e.stopPropagation();
    if (e.button === 1 || textGeometryDragActive) return;
    if (e.button === 0 && e.shiftKey) return;
    const point = textLocalPoint(tf, e.clientX, e.clientY);
    const edgeTolerance = 8 / state.view.scale;
    const edges = {
      nearL: point.x <= edgeTolerance,
      nearR: point.x >= tf.canvasW - edgeTolerance,
      nearT: point.y <= edgeTolerance,
      nearB: point.y >= tf.canvasH - edgeTolerance,
    };
    if (e.button === 2) {
      startTFRotate(tf, e);
      return;
    }
    if (e.button !== 0) return;
    if (edges.nearL || edges.nearR || edges.nearT || edges.nearB) {
      startTFResize(tf, e, edges);
      return;
    }
    startTFMove(tf, e);
  });
  el.focus();
  state.textField = tf;
}

let activeTextGeometryRebase = null;

function rebaseTextGeometryDrag(clientX, clientY) {
  if (typeof activeTextGeometryRebase === 'function') activeTextGeometryRebase(clientX, clientY);
}

function getTextFieldClientCenter(tf) {
  const rect = viewCanvasRect;
  return {
    x: rect.left + state.view.x + (tf.canvasX + tf.canvasW / 2) * state.view.scale,
    y: rect.top + state.view.y + (tf.canvasY + tf.canvasH / 2) * state.view.scale,
  };
}

function startTFMove(tf, e) {
  if (textGeometryDragActive) return;
  const original = { x: tf.canvasX, y: tf.canvasY };
  let base = { ...original };
  let anchor = { x: e.clientX, y: e.clientY };
  let active = false;
  const rebase = (clientX, clientY) => {
    anchor = { x: clientX, y: clientY };
    base = { x: tf.canvasX, y: tf.canvasY };
  };
  activeTextGeometryRebase = rebase;
  textGeometryDragActive = true;
  const applyMove = event => {
    if (!event || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
    const deltaX = event.clientX - anchor.x;
    const deltaY = event.clientY - anchor.y;
    const delta = { x: deltaX / state.view.scale, y: deltaY / state.view.scale };
    tf.canvasX = snapGridCoordinate(Math.round(base.x + delta.x));
    tf.canvasY = snapGridCoordinate(Math.round(base.y + delta.y));
    applyTextFieldDOM(tf);
  };
  drag(e, applyMove, ({ started, event }) => {
    if (started) applyMove(event);
    textGeometryDragActive = false;
    if (activeTextGeometryRebase === rebase) activeTextGeometryRebase = null;
  }, () => {
    if (active) {
      tf.canvasX = original.x;
      tf.canvasY = original.y;
      applyTextFieldDOM(tf);
    }
    textGeometryDragActive = false;
    if (activeTextGeometryRebase === rebase) activeTextGeometryRebase = null;
  }, null, {
    startWhen: event => Math.hypot(event.clientX - anchor.x, event.clientY - anchor.y) >= 4,
    onStart: () => {
      active = true;
      window.getSelection()?.removeAllRanges();
    },
  });
}

function startTFRotate(tf, e) {
  if (textGeometryDragActive) return;
  const originalRotation = Number(tf.rotation) || 0;
  let baseRotation = originalRotation;
  let center = getTextFieldClientCenter(tf);
  let anchor = { x: e.clientX, y: e.clientY };
  let startAngle = Math.atan2(anchor.y - center.y, anchor.x - center.x);
  const rebase = (clientX, clientY) => {
    anchor = { x: clientX, y: clientY };
    baseRotation = Number(tf.rotation) || 0;
    center = getTextFieldClientCenter(tf);
    startAngle = Math.atan2(anchor.y - center.y, anchor.x - center.x);
  };
  const finish = () => {
    textGeometryDragActive = false;
    if (activeTextGeometryRebase === rebase) activeTextGeometryRebase = null;
  };
  const applyRotation = event => {
    if (!event || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
    const currentAngle = Math.atan2(event.clientY - center.y, event.clientX - center.x);
    let angleDelta = currentAngle - startAngle;
    if (angleDelta > Math.PI) angleDelta -= Math.PI * 2;
    else if (angleDelta < -Math.PI) angleDelta += Math.PI * 2;
    const delta = angleDelta * 180 / Math.PI;
    let rotation = baseRotation + delta;
    if (event.shiftKey) rotation = Math.round(rotation / 45) * 45;
    tf.rotation = normalizeTextRotation(rotation);
    applyTextFieldDOM(tf);
  };
  activeTextGeometryRebase = rebase;
  textGeometryDragActive = true;
  drag(e, applyRotation, ({ started, event }) => {
    if (started) applyRotation(event);
    finish();
  }, () => {
    finish();
    tf.rotation = originalRotation;
    applyTextFieldDOM(tf);
  });
}

function startTFResize(tf, e, edges) {
  if (textGeometryDragActive) return;
  const startRotation = Number(tf.rotation) || 0;
  const original = {
    canvasX: tf.canvasX,
    canvasY: tf.canvasY,
    canvasW: tf.canvasW,
    canvasH: tf.canvasH,
  };
  let base = { ...original };
  let anchor = { x: e.clientX, y: e.clientY };
  const rebase = (clientX, clientY) => {
    anchor = { x: clientX, y: clientY };
    base = {
      canvasX: tf.canvasX,
      canvasY: tf.canvasY,
      canvasW: tf.canvasW,
      canvasH: tf.canvasH,
    };
  };
  const finish = () => {
    textGeometryDragActive = false;
    if (activeTextGeometryRebase === rebase) activeTextGeometryRebase = null;
  };
  const applyResize = ev => {
    if (!ev || !Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return;
    const delta = textLocalDelta(tf, ev.clientX - anchor.x, ev.clientY - anchor.y, startRotation);
    const dx = delta.x, dy = delta.y;
    let left = base.canvasX, top = base.canvasY;
    let right = base.canvasX + base.canvasW, bottom = base.canvasY + base.canvasH;
    if (edges.nearL) left += dx;
    if (edges.nearR) right += dx;
    if (edges.nearT) top += dy;
    if (edges.nearB) bottom += dy;

    const rawW = right - left, rawH = bottom - top;
    const flipW = rawW < 0, flipH = rawH < 0;
    const absW = Math.abs(rawW), absH = Math.abs(rawH);
    let newW = absW, newH = absH;
    let newLeft = Math.min(left, right), newTop = Math.min(top, bottom);

    const mod = lastResizeModifier;
    if (mod === 'shift' && !flipW && !flipH) {
      const m = Math.max(absW, absH);
      newW = newH = m;
      if (edges.nearL) newLeft = base.canvasX + base.canvasW - m;
      else if (edges.nearR) newLeft = base.canvasX;
      else newLeft = base.canvasX + base.canvasW / 2 - m / 2;

      if (edges.nearT) newTop = base.canvasY + base.canvasH - m;
      else if (edges.nearB) newTop = base.canvasY;
      else newTop = base.canvasY + base.canvasH / 2 - m / 2;
    } else if (mod === 'ctrl') {
      const scaleW = absW / base.canvasW, scaleH = absH / base.canvasH;
      let scale;
      if (edges.nearL || edges.nearR) {
        if (edges.nearT || edges.nearB) {
          scale = Math.abs(scaleW - 1) > Math.abs(scaleH - 1) ? scaleW : scaleH;
        } else {
          scale = scaleW;
        }
      } else {
        scale = scaleH;
      }
      newW = base.canvasW * scale;
      newH = base.canvasH * scale;
      if (edges.nearL) {
        const anchorX = base.canvasX + base.canvasW;
        newLeft = flipW ? anchorX : anchorX - newW;
      } else if (edges.nearR) {
        const anchorX = base.canvasX;
        newLeft = flipW ? anchorX - newW : anchorX;
      } else {
        newLeft = base.canvasX + base.canvasW / 2 - newW / 2;
      }
      if (edges.nearT) {
        const anchorY = base.canvasY + base.canvasH;
        newTop = flipH ? anchorY : anchorY - newH;
      } else if (edges.nearB) {
        const anchorY = base.canvasY;
        newTop = flipH ? anchorY - newH : anchorY;
      } else {
        newTop = base.canvasY + base.canvasH / 2 - newH / 2;
      }
    }

    newW = Math.max(2, Math.round(newW));
    newH = Math.max(2, Math.round(newH));
    newLeft = Math.round(newLeft);
    newTop = Math.round(newTop);
    const snapped = snapGridBounds(newLeft, newTop, newLeft + newW, newTop + newH, true);
    newLeft = snapped.left;
    newTop = snapped.top;
    newW = Math.max(2, snapped.right - snapped.left);
    newH = Math.max(2, snapped.bottom - snapped.top);
    Object.assign(tf, { canvasX: newLeft, canvasY: newTop, canvasW: newW, canvasH: newH });
    const text = getTextFieldText(tf);
    if (text.length >= TEXT_ASYNC_RENDER_THRESHOLD) {
      applyTextFieldDOM(tf);
      void handleTextFieldInput(tf, { anchorBottom: edges.nearT && !edges.nearB });
    } else {
      const previousHeight = tf.canvasH;
      if (growTextFieldToContent(tf, text) && edges.nearT && !edges.nearB) {
        tf.canvasY = snapGridCoordinate(tf.canvasY - (tf.canvasH - previousHeight));
      }
      applyTextFieldDOM(tf);
    }
  };
  activeTextGeometryRebase = rebase;
  textGeometryDragActive = true;
  drag(e, applyResize, ({ started, event }) => {
    if (started) applyResize(event);
    finish();
  }, () => {
    finish();
    Object.assign(tf, original);
    applyTextFieldDOM(tf);
  });
}

function growTextFieldToContent(tf, text) {
  if (!tf || !Number.isFinite(tf.fontSize) || tf.fontSize <= 0 || !Number.isFinite(tf.canvasW) || tf.canvasW <= 0) return false;
  // Use the exact Canvas wrapping rules used by preview and rasterization.
  // DOM scrollHeight is affected by the overlay's flex layout and can change
  // again after resizing, causing a feedback loop with repeated growth passes.
  const lines = getTextLayoutLines(tf, text);
  const requiredHeight = 2 * TF_PAD + lines.length * tf.fontSize * TF_LINE;
  const nextHeight = Math.ceil(requiredHeight);
  if (!Number.isSafeInteger(nextHeight) || nextHeight < 1 || nextHeight <= tf.canvasH) return false;
  tf.canvasH = nextHeight;
  return true;
}

function handleTextFieldInput(tf, options = {}) {
  if (!tf?.el || state.textField !== tf || tf.commitInProgress) return false;
  const text = getTextFieldText(tf);
  if (text.length < TEXT_ASYNC_RENDER_THRESHOLD) {
    tf.layoutGeneration = (tf.layoutGeneration || 0) + 1;
    const previousHeight = tf.canvasH;
    if (growTextFieldToContent(tf, text)) {
      if (options.anchorBottom) tf.canvasY = snapGridCoordinate(tf.canvasY - (tf.canvasH - previousHeight));
      applyTextFieldDOM(tf);
    }
    else {
      updateTextFieldCaretAlignment(tf);
      refreshTextPreview(tf);
    }
    return true;
  }
  tf.layoutGeneration = (tf.layoutGeneration || 0) + 1;
  const generation = tf.layoutGeneration;
  const promise = (async () => {
    try {
      const checkpoint = createTextWorkSlicer(() =>
        state.textField !== tf || tf.layoutGeneration !== generation
      );
      const lines = await getTextLayoutLinesAsync(tf, text, Math.max(1, Math.round(tf.canvasW)), checkpoint);
      if (state.textField !== tf || tf.layoutGeneration !== generation) return false;
      const requiredHeight = Math.ceil(2 * TF_PAD + lines.length * tf.fontSize * TF_LINE);
      if (!Number.isSafeInteger(requiredHeight) || requiredHeight < 1) throw new RangeError('Размер текстового поля невозможно представить точно.');
      if (requiredHeight > tf.canvasH) {
        const previousHeight = tf.canvasH;
        tf.canvasH = requiredHeight;
        if (options.anchorBottom) tf.canvasY = snapGridCoordinate(tf.canvasY - (tf.canvasH - previousHeight));
        if (!tf.commitInProgress) applyTextFieldDOM(tf);
      } else if (!tf.commitInProgress) {
        updateTextFieldCaretAlignment(tf);
        refreshTextPreview(tf);
      }
      return true;
    } catch (error) {
      if (error?.name !== 'TextRenderCancelledError') {
        console.error('Text layout failed:', error);
        showOperationError('Не удалось обновить размер текстового поля.');
      }
      return false;
    }
  })();
  tf.layoutPromise = promise;
  promise.finally(() => {
    if (tf.layoutPromise === promise) tf.layoutPromise = null;
  });
  return promise;
}

function getTextPastePosition() {
  if (lastCursorCanvas && Number.isFinite(lastCursorCanvas.x) && Number.isFinite(lastCursorCanvas.y)) {
    return {
      x: clamp(Math.floor(lastCursorCanvas.x), 0, Math.max(0, state.canvasW - 1)),
      y: clamp(Math.floor(lastCursorCanvas.y), 0, Math.max(0, state.canvasH - 1)),
    };
  }
  if (lastMouseClient && Number.isFinite(lastMouseClient.clientX) && Number.isFinite(lastMouseClient.clientY)) {
    refreshCanvasRect();
    const point = mousePos(lastMouseClient);
    const canvasPoint = scrToCanvas(point.sx, point.sy);
    if (canvasPoint.x >= 0 && canvasPoint.y >= 0 && canvasPoint.x < state.canvasW && canvasPoint.y < state.canvasH) {
      return { x: Math.floor(canvasPoint.x), y: Math.floor(canvasPoint.y) };
    }
  }
  return { x: Math.floor(state.canvasW / 2), y: Math.floor(state.canvasH / 2) };
}

function pastePlainTextIntoTextField(value) {
  const text = String(value ?? '').replace(/\r\n?/g, '\n').replace(/\0/g, '');
  if (!text.length || savingProject || documentRecoveryRequired || hasActiveDocumentGesture()) return false;
  let tf = state.textField;
  const createdField = !tf;
  if (!tf) {
    if (state.tool !== 'text' && !setTool('text')) return false;
    const point = getTextPastePosition();
    const scale = Number.isFinite(state.view.scale) && state.view.scale > 0 ? state.view.scale : 1;
    const offset = 12 / scale;
    const x = clamp(Math.floor(point.x + offset), 0, Math.max(0, state.canvasW - 1));
    const y = clamp(Math.floor(point.y + offset), 0, Math.max(0, state.canvasH - 1));
    createTextField(x, y, 'primary');
    tf = state.textField;
    if (!tf) return false;
    tf.el.textContent = text;
  } else {
    const el = tf.el;
    el.focus();
    const selection = window.getSelection();
    let range = null;
    if (selection?.rangeCount) {
      const candidate = selection.getRangeAt(0);
      if (el.contains(candidate.commonAncestorContainer)) range = candidate;
    }
    if (!range) {
      range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
    }
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  if (document.activeElement !== tf.el) tf.el.focus();
  handleTextFieldInput(tf);
  if (createdField) {
    try {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(tf.el);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
    } catch (_) {}
  }
  return true;
}

function updateActiveTextField(resizeForFontSize = false, nextStyle = state.textStyle, nextFontSize = state.fontSize, nextFontFamily = state.fontFamily) {
  const tf = state.textField;
  const fontSize = Number(nextFontSize);
  const style = { ...(nextStyle || {}) };
  if (!Number.isFinite(fontSize) || fontSize <= 0 || !Number.isSafeInteger(Math.round(fontSize * 10)) ||
      !Number.isSafeInteger(Math.round(fontSize * 2)) || typeof nextFontFamily !== 'string' || !nextFontFamily) {
    showOperationError('Размер шрифта невозможно представить в координатах текущего документа.');
    return false;
  }
  if (!tf) {
    state.fontSize = fontSize;
    state.fontFamily = nextFontFamily;
    state.textStyle = style;
    return true;
  }
  let width = tf.canvasW, height = tf.canvasH;
  if (resizeForFontSize) {
    const previousFontSize = Number(tf.fontSize);
    if (!Number.isFinite(previousFontSize) || previousFontSize <= 0) {
      showOperationError('Не удалось сохранить геометрию текстовой области при изменении шрифта.');
      return false;
    }
    const widthFactor = tf.canvasW / (previousFontSize * 10);
    const heightFactor = tf.canvasH / (previousFontSize * 2);
    width = Math.max(1, Math.round(fontSize * 10 * widthFactor));
    height = Math.max(1, Math.round(fontSize * 2 * heightFactor));
  }
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      !Number.isFinite(fontSize * state.view.scale) || !Number.isFinite(width * state.view.scale) || !Number.isFinite(height * state.view.scale)) {
    showOperationError('Размер шрифта невозможно представить в координатах текущего документа.');
    return false;
  }
  const previous = {
    fontFamily: tf.fontFamily,
    fontSize: tf.fontSize,
    canvasW: tf.canvasW,
    canvasH: tf.canvasH,
    style: tf.style,
    stateFontFamily: state.fontFamily,
    stateFontSize: state.fontSize,
    stateTextStyle: state.textStyle,
  };
  try {
    Object.assign(tf, { fontFamily: nextFontFamily, fontSize, canvasW: width, canvasH: height, style });
    state.fontFamily = nextFontFamily;
    state.fontSize = fontSize;
    state.textStyle = style;
    // Font family, weight and slant can change glyph widths and wrapping.
    // Reuse the Canvas layout before applying DOM styles so the editable
    // overlay always has enough height for the exact preview/raster layout.
    const text = getTextFieldText(tf);
    if (text.length >= TEXT_ASYNC_RENDER_THRESHOLD) {
      applyTextFieldDOM(tf);
      void handleTextFieldInput(tf);
    } else {
      growTextFieldToContent(tf, text);
      applyTextFieldDOM(tf);
    }
    return true;
  } catch (err) {
    Object.assign(tf, {
      fontFamily: previous.fontFamily,
      fontSize: previous.fontSize,
      canvasW: previous.canvasW,
      canvasH: previous.canvasH,
      style: previous.style,
    });
    state.fontFamily = previous.stateFontFamily;
    state.fontSize = previous.stateFontSize;
    state.textStyle = previous.stateTextStyle;
    try { applyTextFieldDOM(tf); } catch (restoreError) { console.error('Не удалось восстановить оформление текстового поля:', restoreError); }
    console.error('Не удалось обновить оформление текстового поля:', err);
    showOperationError('Не удалось изменить оформление текста. Предыдущие параметры восстановлены, насколько это было возможно.');
    return false;
  }
}

function textRasterChangesLayer(layer, sourceCanvas, destinationX, destinationY) {
  const surface = layer?.canvas;
  if (!surface || !sourceCanvas) throw new Error('Не удалось проверить результат текстового слоя.');
  const left = Math.max(0, destinationX);
  const top = Math.max(0, destinationY);
  const right = Math.min(surface.width, destinationX + sourceCanvas.width);
  const bottom = Math.min(surface.height, destinationY + sourceCanvas.height);
  if (right <= left || bottom <= top) return false;

  const destinationContext = surface.getContext('2d', { willReadFrequently: true });
  const sourceContext = sourceCanvas.getContext('2d', { willReadFrequently: true });
  if (!sourceContext || !destinationContext) throw new Error('Не удалось проверить пиксели текстового слоя.');
  const compareTileSize = 128;
  const scratch = newTransientCanvas(Math.min(compareTileSize, right - left), Math.min(compareTileSize, bottom - top));
  try {
    const scratchContext = scratch.getContext('2d', { willReadFrequently: true });
    if (!scratchContext) throw new Error('Не удалось создать буфер проверки текстового слоя.');
    scratchContext.globalCompositeOperation = 'source-over';
    for (let y = top; y < bottom; y += compareTileSize) {
      const height = Math.min(compareTileSize, bottom - y);
      for (let x = left; x < right; x += compareTileSize) {
        const width = Math.min(compareTileSize, right - x);
        const sourceX = x - destinationX;
        const sourceY = y - destinationY;
        const sourcePixels = sourceContext.getImageData(sourceX, sourceY, width, height).data;
        let hasVisibleSource = false;
        for (let index = 3; index < sourcePixels.length; index += 4) {
          if (sourcePixels[index] !== 0) {
            hasVisibleSource = true;
            break;
          }
        }
        if (!hasVisibleSource) continue;

        const before = destinationContext.getImageData(x, y, width, height);
        scratchContext.putImageData(before, 0, 0);
        scratchContext.drawImage(sourceCanvas, sourceX, sourceY, width, height, 0, 0, width, height);
        const after = scratchContext.getImageData(0, 0, width, height).data;
        const original = before.data;
        for (let index = 0; index < after.length; index++) {
          if (after[index] !== original[index]) return true;
        }
      }
    }
    return false;
  } finally {
    scratch.width = 1;
    scratch.height = 1;
  }
}

async function textRasterChangesLayerAsync(layer, sourceCanvas, destinationX, destinationY, checkpoint) {
  const surface = layer?.canvas;
  if (!surface || !sourceCanvas) throw new Error('Не удалось проверить результат текстового слоя.');
  const left = Math.max(0, destinationX);
  const top = Math.max(0, destinationY);
  const right = Math.min(surface.width, destinationX + sourceCanvas.width);
  const bottom = Math.min(surface.height, destinationY + sourceCanvas.height);
  if (right <= left || bottom <= top) return false;

  const destinationContext = surface.getContext('2d', { willReadFrequently: true });
  const sourceContext = sourceCanvas.getContext('2d', { willReadFrequently: true });
  if (!sourceContext || !destinationContext) throw new Error('Не удалось проверить пиксели текстового слоя.');
  const compareTileSize = 96;
  const scratch = newTransientCanvas(Math.min(compareTileSize, right - left), Math.min(compareTileSize, bottom - top));
  try {
    const scratchContext = scratch.getContext('2d', { willReadFrequently: true });
    if (!scratchContext) throw new Error('Не удалось создать буфер проверки текстового слоя.');
    scratchContext.globalCompositeOperation = 'source-over';
    for (let y = top; y < bottom; y += compareTileSize) {
      const height = Math.min(compareTileSize, bottom - y);
      for (let x = left; x < right; x += compareTileSize) {
        const width = Math.min(compareTileSize, right - x);
        const sourceX = x - destinationX;
        const sourceY = y - destinationY;
        const sourcePixels = sourceContext.getImageData(sourceX, sourceY, width, height).data;
        let hasVisibleSource = false;
        for (let index = 3; index < sourcePixels.length; index += 4) {
          if (sourcePixels[index] !== 0) {
            hasVisibleSource = true;
            break;
          }
        }
        if (hasVisibleSource) {
          const before = destinationContext.getImageData(x, y, width, height);
          scratchContext.putImageData(before, 0, 0);
          scratchContext.drawImage(sourceCanvas, sourceX, sourceY, width, height, 0, 0, width, height);
          const after = scratchContext.getImageData(0, 0, width, height).data;
          const original = before.data;
          for (let index = 0; index < after.length; index++) {
            if (after[index] !== original[index]) return true;
          }
        }
        await checkpoint();
      }
    }
    return false;
  } finally {
    scratch.width = 1;
    scratch.height = 1;
  }
}

async function renderTextFieldForCommit(tf, text) {
  const signature = createTextPreviewSignature(tf, text);
  if (sameTextPreviewSignature(tf.previewRenderedSignature, signature) && tf.previewBounds) {
    return { canvas: tf.previewEl, x: tf.previewBounds.x, y: tf.previewBounds.y, owned: false };
  }
  if (tf.previewPromise && sameTextPreviewSignature(tf.previewSignature, signature)) {
    try { await tf.previewPromise; } catch (_) {}
    if (sameTextPreviewSignature(tf.previewRenderedSignature, signature) && tf.previewBounds) {
      return { canvas: tf.previewEl, x: tf.previewBounds.x, y: tf.previewBounds.y, owned: false };
    }
  }
  const isStale = () => state.textField !== tf || tf.commitCancelled ||
    !sameTextPreviewSignature(signature, createTextPreviewSignature(tf, getTextFieldText(tf)));
  const rendered = await renderTextCanvasAsync(tf, text, true, isStale);
  if (isStale()) {
    rendered.canvas.width = 1;
    rendered.canvas.height = 1;
    const error = new Error('Text rendering was cancelled.');
    error.name = 'TextRenderCancelledError';
    throw error;
  }
  return { ...rendered, owned: true };
}

function runAfterTextCommit(result, continuation) {
  if (result && typeof result.then === 'function') {
    return result.then(committed => committed === false ? false : continuation());
  }
  return result === false ? false : continuation();
}

function rasterizeTextField(tf, cancel, options = {}) {
  if (!tf || !tf.el?.parentNode) return true;
  if (cancel) {
    if (tf.commitInProgress) {
      tf.commitCancelled = true;
      tf.layoutGeneration = (tf.layoutGeneration || 0) + 1;
    }
    return rasterizeTextFieldSync(tf, true);
  }
  const text = getTextFieldText(tf);
  if (!text.trim() || text.length < TEXT_ASYNC_RENDER_THRESHOLD) return rasterizeTextFieldSync(tf, false);
  if (tf.commitPromise) return options.allowAsync === false ? false : tf.commitPromise;
  if (options.allowAsync === false) {
    const signature = createTextPreviewSignature(tf, text);
    const cached = sameTextPreviewSignature(tf.previewRenderedSignature, signature) && tf.previewBounds
      ? { canvas: tf.previewEl, x: tf.previewBounds.x, y: tf.previewBounds.y }
      : null;
    if (text.length >= TEXT_ASYNC_RENDER_THRESHOLD && !cached) {
      void rasterizeTextField(tf, false);
      return false;
    }
    return rasterizeTextFieldSync(tf, false, cached);
  }
  tf.commitInProgress = true;
  tf.commitCancelled = false;
  tf.previewGeneration = (tf.previewGeneration || 0) + 1;
  if (tf.previewFrame) {
    cancelAnimationFrame(tf.previewFrame);
    tf.previewFrame = 0;
  }
  tf.el.contentEditable = 'false';
  tf.el.setAttribute('aria-busy', 'true');
  const promise = (async () => {
    let rendered = null;
    let completed = false;
    try {
      try { await tf.layoutPromise; } catch (error) {
        if (error?.name !== 'TextRenderCancelledError') throw error;
      }
      if (state.textField !== tf || tf.commitCancelled) return false;
      const currentText = getTextFieldText(tf);
      const checkpoint = createTextWorkSlicer(() => state.textField !== tf || tf.commitCancelled);
      const lines = await getTextLayoutLinesAsync(tf, currentText, Math.max(1, Math.round(tf.canvasW)), checkpoint);
      if (state.textField !== tf || tf.commitCancelled) return false;
      const requiredHeight = Math.ceil(2 * TF_PAD + lines.length * tf.fontSize * TF_LINE);
      if (!Number.isSafeInteger(requiredHeight) || requiredHeight < 1) throw new RangeError('Размер текстового поля невозможно представить точно.');
      if (requiredHeight > tf.canvasH) {
        tf.canvasH = requiredHeight;
        updateTextFieldCaretAlignment(tf);
        positionTextPreview(tf);
      }
      rendered = await renderTextFieldForCommit(tf, currentText);
      if (state.textField !== tf || tf.commitCancelled) return false;
      const referencedLayerIndex = tf.layerRef ? state.layers.indexOf(tf.layerRef) : -1;
      if (referencedLayerIndex >= 0) tf.layerIndex = referencedLayerIndex;
      const layer = referencedLayerIndex >= 0 ? tf.layerRef : state.layers[tf.layerIndex];
      if (!layer) {
        const result = rasterizeTextFieldSync(tf, false, rendered, true);
        completed = result !== false;
        return result;
      }
      const destinationX = Math.round(tf.canvasX) + rendered.x;
      const destinationY = Math.round(tf.canvasY) + rendered.y;
      const compareSignature = createTextPreviewSignature(tf, currentText);
      const compareCheckpoint = createTextWorkSlicer(() => state.textField !== tf || tf.commitCancelled ||
        !sameTextPreviewSignature(compareSignature, createTextPreviewSignature(tf, getTextFieldText(tf))));
      const hasChanges = await textRasterChangesLayerAsync(layer, rendered.canvas, destinationX, destinationY, compareCheckpoint);
      if (state.textField !== tf || tf.commitCancelled) return false;
      if (!hasChanges) {
        detachTextField(tf);
        renderBase();
        completed = true;
        return true;
      }
      const result = rasterizeTextFieldSync(tf, false, rendered, true);
      completed = result !== false;
      return result;
    } catch (error) {
      if (error?.name !== 'TextRenderCancelledError') {
        console.error('Text render failed:', error);
        showOperationError('Не удалось подготовить большой текст. Текст оставлен в поле для редактирования; исходный слой не изменён.');
      }
      return false;
    } finally {
      if (rendered?.owned && rendered.canvas) {
        rendered.canvas.width = 1;
        rendered.canvas.height = 1;
      }
      if (!completed && state.textField === tf && tf.el?.isConnected) {
        tf.commitInProgress = false;
        tf.commitCancelled = false;
        tf.el.contentEditable = 'plaintext-only';
        tf.el.removeAttribute('aria-busy');
        try { applyTextFieldDOM(tf); } catch (restoreError) { console.error('Не удалось восстановить текстовое поле после неудачной фиксации:', restoreError); }
      }
    }
  })();
  tf.commitPromise = promise.finally(() => {
    if (tf.commitPromise === promise || tf.commitPromise === wrappedPromise) tf.commitPromise = null;
  });
  const wrappedPromise = tf.commitPromise;
  return wrappedPromise;
}

function detachTextField(tf) {
  removeTFHandles(tf);
  tf.previewEl?.remove();
  tf.el.remove();
  if (state.textField === tf) state.textField = null;
}

function rasterizeTextFieldSync(tf, cancel, renderedOverride = null, comparisonAlreadyChecked = false) {
  if (!tf || !tf.el.parentNode) return true;
  if (state.textField === tf && textGeometryDragActive) cancelActivePointerDrag();
  const text = getTextFieldText(tf);
  if (cancel || !text.trim()) { detachTextField(tf); renderBase(); return true; }
  const referencedLayerIndex = tf.layerRef ? state.layers.indexOf(tf.layerRef) : -1;
  if (referencedLayerIndex >= 0) tf.layerIndex = referencedLayerIndex;
  const layer = referencedLayerIndex >= 0 ? tf.layerRef : state.layers[tf.layerIndex];
  if (!layer) { detachTextField(tf); return true; }

  try {
    const rendered = renderedOverride || renderTextCanvas(tf, text, true);
    const off = rendered.canvas;
    const destX = Math.round(tf.canvasX) + rendered.x;
    const destY = Math.round(tf.canvasY) + rendered.y;
    const destCtx = layer.canvas.getContext('2d');
    if (!destCtx) throw new Error('Не удалось получить контекст целевого слоя.');
    if (!comparisonAlreadyChecked && !textRasterChangesLayer(layer, off, destX, destY)) {
      detachTextField(tf);
      renderBase();
      return true;
    }

    withDocumentMutation([{ layer, rect: { x: destX, y: destY, w: off.width, h: off.height } }], () => {
      markLayerDirty(layer, { x: destX, y: destY, w: off.width, h: off.height });
      destCtx.save();
      try {
        destCtx.globalAlpha = 1;
        destCtx.globalCompositeOperation = 'source-over';
        destCtx.setTransform(1, 0, 0, 1, 0, 0);
        destCtx.drawImage(off, destX, destY);
      } finally {
        destCtx.restore();
      }
      invalidateComposite();
      invalidateFill();
      pushHistory();
    });

    try { detachTextField(tf); }
    catch (err) {
      state.textField = null;
      console.error('Не удалось удалить DOM текстового поля после фиксации:', err);
    }
    return true;
  } catch (err) {
    console.error('Text commit failed:', err);
    showOperationError('Не удалось зафиксировать текст из-за ограничений ресурсов браузера. Текст оставлен в поле для редактирования; исходный слой восстановлен.');
    return false;
  }
}

