'use strict';

const sensGradient = p => `linear-gradient(to right, #3F3F3F 0%, #3F3F3F ${p}%, #000 ${p}%, #000 100%)`;

function updateRectangleCornerSlider() {
  const field = $('#rectangleCornerDegree');
  if (!field) return;
  const degree = clamp(Math.round(Number(state.rectangleCornerDegree) || 0), 0, 360);
  field.textContent = String(degree);
  field.setAttribute('aria-valuenow', String(degree));
  field.setAttribute('aria-valuetext', `${degree}°`);
  field.style.background = sensGradient(degree * 100 / 360);
}

function setRectangleCornerDegree(value) {
  const degree = clamp(Math.round(Number(value) || 0), 0, 360);
  state.rectangleCornerDegree = degree;
  updateRectangleCornerSlider();
  updateRectangleToolIcon();
}

function rectangleCornerSliderKeydown(event) {
  let delta = 0;
  let absoluteTarget = null;
  if (event.key === 'ArrowRight' || event.key === 'ArrowUp') delta = event.shiftKey ? 10 : 1;
  else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') delta = event.shiftKey ? -10 : -1;
  else if (event.key === 'PageUp') delta = 10;
  else if (event.key === 'PageDown') delta = -10;
  else if (event.key === 'Home') absoluteTarget = 0;
  else if (event.key === 'End') absoluteTarget = 360;
  else return;

  event.preventDefault();
  const current = clamp(Math.round(Number(state.rectangleCornerDegree) || 0), 0, 360);
  setRectangleCornerDegree(absoluteTarget === null ? current + delta : absoluteTarget);
}

function startRectangleCornerDrag(event) {
  if (event.button !== 0 || savingProject || documentRecoveryRequired || hasActiveDocumentGesture()) return;
  event.preventDefault();
  const field = event.currentTarget;
  const bounds = field.getBoundingClientRect();
  const pointerId = event.pointerId;
  const setFromPointer = clientX => {
    if (!Number.isFinite(clientX) || bounds.width <= 0) return;
    const fraction = clamp((clientX - bounds.left) / bounds.width, 0, 1);
    setRectangleCornerDegree(Math.round(fraction * 360));
  };
  const cleanup = () => {
    rectangleCornerSliderDragActive = false;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', finish);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('blur', cancel);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
  const move = nextEvent => {
    if (nextEvent.pointerId !== pointerId) return;
    setFromPointer(nextEvent.clientX);
  };
  const finish = nextEvent => {
    if (nextEvent.pointerId !== pointerId) return;
    setFromPointer(nextEvent.clientX);
    cleanup();
  };
  const cancel = () => cleanup();
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') cancel();
  };

  rectangleCornerSliderDragActive = true;
  field.focus({ preventScroll: true });
  setFromPointer(event.clientX);
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('blur', cancel);
  document.addEventListener('visibilitychange', onVisibilityChange);
}

function updateRectangleToolIcon() {
  const icon = $('#rectangleToolIcon');
  if (!icon) return;
  const degree = clamp(Math.round(Number(state.rectangleCornerDegree) || 0), 0, 360);
  if (degree === 0) {
    icon.innerHTML = '<rect x="3" y="3" width="18" height="18" fill="none" stroke="currentColor" stroke-width="3"/>';
  } else if (degree === 360) {
    icon.innerHTML = '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="3"/>';
  } else {
    const radius = (9 * degree / 360).toFixed(3);
    icon.innerHTML = `<rect x="3" y="3" width="18" height="18" rx="${radius}" ry="${radius}" fill="none" stroke="currentColor" stroke-width="3"/>`;
  }
}

function updateFontSelectTooltip(element = $('#fontSelect')) {
  if (!element) return;
  const family = resolveFontFamily(state.fontFamily);
  const label = `Шрифт текста: ${family}. Щёлкните, нажмите Enter или Пробел, чтобы выбрать другой шрифт; Escape закрывает список.`;
  element.dataset.tooltip = label;
  element.title = label;
  element.setAttribute('aria-label', `Шрифт текста: ${family}`);
  element.setAttribute('aria-description', 'Откройте список установленных системных шрифтов. Enter или Пробел открывает список; Escape закрывает его.');
  element.setAttribute('aria-keyshortcuts', 'Enter Space Escape');
}

function buildExtra() {
  const grp = $('#extraGroup'), sep = $('#extraSep');
  grp.innerHTML = '';
  if (!state.tool || state.tool === 'arrow' || state.tool === 'select') {
    grp.style.display = sep.style.display = 'none'; return;
  }
  grp.style.display = 'flex'; sep.style.display = '';
  updateRectangleToolIcon();

  const btn = (icon, click, active, tooltip = TOOLTIP_LABELS.icon[icon] || icon.replaceAll('_', ' ')) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn' + (active ? ' active' : '');
    b.innerHTML = `<span class="material-symbols-outlined" data-icon="${icon}" aria-hidden="true">${icon}</span>`;
    b.dataset.tooltip = tooltip;
    b.title = tooltip;
    b.setAttribute('aria-label', tooltip);
    if (typeof active === 'boolean') b.setAttribute('aria-pressed', String(active));
    b.addEventListener('pointerdown', e => e.preventDefault());
    b.addEventListener('click', e => { if (!savingProject && !documentRecoveryRequired && !hasActiveDocumentGesture()) click(e); });
    return b;
  };
  const num = (getVal, setVal, min, accessibleName, integer = true, description = accessibleName) => {
    const f = document.createElement('input');
    f.className = 'field'; f.type = 'number'; f.min = min; f.step = integer ? '1' : '0.1'; f.value = getVal();
    f.setAttribute('aria-label', accessibleName);
    f.setAttribute('aria-description', description);
    f.title = description;
    f.addEventListener('input', () => {
      if (savingProject || documentRecoveryRequired || hasActiveDocumentGesture()) { f.value = getVal(); return; }
      const v = Number(f.value);
      if (Number.isFinite(v) && (!integer || Number.isSafeInteger(v)) && v >= min && setVal(v) === false) f.value = getVal();
    });
    f.addEventListener('blur', () => { f.value = getVal(); });
    return f;
  };
  if (state.tool === 'wand' || state.tool === 'colors') {
    const f = document.createElement('div');
    f.className = 'field wide sensitivitySlider';
    f.id = 'sensField';
    f.setAttribute('role', 'slider');
    f.setAttribute('tabindex', '0');
    f.setAttribute('aria-orientation', 'horizontal');
    f.setAttribute('aria-valuemin', '0');
    f.setAttribute('aria-valuemax', '255');
    f.setAttribute('aria-valuestep', String(SENSITIVITY_STEP));
    f.setAttribute('aria-label', state.tool === 'wand'
      ? 'Чувствительность волшебной палочки'
      : 'Чувствительность заливки');
    const sensitivityDescription = state.tool === 'wand'
      ? 'Чувствительность 0–255. Каждый канал R, G, B и Alpha сравнивается отдельно с исходным пикселем. Если исходный пиксель полностью прозрачен, подходят только полностью прозрачные пиксели; иначе полностью прозрачные пиксели исключаются. Волшебная палочка: клик — заменить выделение; Shift — добавить; Alt — вычесть; Ctrl/Cmd — пересечь.'
      : 'Чувствительность 0–255. Каждый канал R, G, B и Alpha сравнивается отдельно с исходным пикселем. Если исходный пиксель полностью прозрачен, подходят только полностью прозрачные пиксели; иначе полностью прозрачные пиксели исключаются.';
    const sensitivityKeyboardHelp = 'Стрелки — изменение на 1; Shift+стрелки или PageUp/PageDown — на 10; Home/End — минимум/максимум.';
    f.title = `Чувствительность сравнения каналов R, G, B и Alpha (0–255). ${sensitivityKeyboardHelp}`;
    f.setAttribute('aria-description', `${sensitivityDescription} ${sensitivityKeyboardHelp}`);
    f.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight ArrowUp ArrowDown Shift+ArrowLeft Shift+ArrowRight Shift+ArrowUp Shift+ArrowDown PageUp PageDown Home End');
    f.addEventListener('pointerdown', startSensDrag);
    f.addEventListener('contextmenu', event => event.preventDefault());
    f.addEventListener('keydown', sensitivitySliderKeydown);
    grp.append(
      btn('remove', () => adjustSens(-SENSITIVITY_STEP), false, 'Уменьшить чувствительность на 1'),
      f,
      btn('add', () => adjustSens(SENSITIVITY_STEP), false, 'Увеличить чувствительность на 1'),
    );
  } else if (state.tool === 'stylus') {
    grp.appendChild(num(() => state.stylusSize, v => { state.stylusSize = v; refreshBrushCursor(); }, 1, 'Размер кисти в пикселях', true, 'Размер квадратного отпечатка кисти в пикселях.'));
  } else if (state.tool === 'rectangle') {
    const thickness = num(() => state.rectangleThickness, v => { state.rectangleThickness = v; return true; }, 1, 'Толщина контура прямоугольника в пикселях', true, 'Толщина контура создаваемого прямоугольника в пикселях.');
    const cornerDegree = document.createElement('div');
    cornerDegree.className = 'field wide sensitivitySlider';
    cornerDegree.id = 'rectangleCornerDegree';
    cornerDegree.setAttribute('role', 'slider');
    cornerDegree.setAttribute('tabindex', '0');
    cornerDegree.setAttribute('aria-orientation', 'horizontal');
    cornerDegree.setAttribute('aria-valuemin', '0');
    cornerDegree.setAttribute('aria-valuemax', '360');
    cornerDegree.setAttribute('aria-valuestep', '1');
    cornerDegree.setAttribute('aria-label', 'Градус скругления углов прямоугольника');
    cornerDegree.setAttribute('aria-description', 'Перетащите по шкале для выбора значения от 0 до 360. Стрелки изменяют на 1, Shift+стрелки и PageUp/PageDown — на 10, Home/End — минимум/максимум. 0 — острые углы; 360 — эллипс.');
    cornerDegree.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight ArrowUp ArrowDown Shift+ArrowLeft Shift+ArrowRight Shift+ArrowUp Shift+ArrowDown PageUp PageDown Home End');
    cornerDegree.title = 'Скругление углов: 0–360°. Перетащите шкалу или используйте стрелки. 0 — прямоугольник; 360 — эллипс.';
    cornerDegree.addEventListener('pointerdown', startRectangleCornerDrag);
    cornerDegree.addEventListener('contextmenu', event => event.preventDefault());
    cornerDegree.addEventListener('keydown', rectangleCornerSliderKeydown);
    grp.append(
      thickness,
      btn('remove', () => setRectangleCornerDegree(state.rectangleCornerDegree - 1), false, 'Уменьшить градус скругления на 1'),
      cornerDegree,
      btn('add', () => setRectangleCornerDegree(state.rectangleCornerDegree + 1), false, 'Увеличить градус скругления на 1'),
    );
    updateRectangleCornerSlider();
    updateRectangleToolIcon();
  } else if (state.tool === 'text') {
    const sel = document.createElement('div');
    sel.className = 'field wide'; sel.id = 'fontSelect';
    sel.setAttribute('role', 'combobox');
    sel.setAttribute('aria-haspopup', 'listbox');
    sel.setAttribute('aria-controls', 'fontsPanel');
    sel.setAttribute('aria-expanded', 'false');
    Object.assign(sel.style, { display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' });
    sel.textContent = resolveFontFamily(state.fontFamily);
    sel.style.fontFamily = fontFamilyCss(state.fontFamily);
    updateFontSelectTooltip(sel);
    sel.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); toggleFontsPanel(sel); });
    grp.appendChild(sel);
    grp.appendChild(num(() => state.fontSize, v => updateActiveTextField(true, state.textStyle, v), 1, 'Размер шрифта в пикселях', false, 'Размер шрифта в пикселях; значение применяется к активной текстовой области.'));
    for (const [icon, key] of [['format_bold','bold'],['format_italic','italic'],['format_underlined','underline'],['format_strikethrough','strike'],['airwave','smooth']]) {
      grp.appendChild(btn(icon, () => {
        const nextStyle = { ...state.textStyle, [key]: !state.textStyle[key] };
        if (updateActiveTextField(false, nextStyle)) buildExtra();
      }, state.textStyle[key]));
    }
    for (const [icon, align] of [['format_align_left','left'],['format_align_center','center'],['format_align_right','right']]) {
      grp.appendChild(btn(icon, () => {
        const nextStyle = { ...state.textStyle, align };
        if (updateActiveTextField(false, nextStyle)) buildExtra();
      }, state.textStyle.align === align));
    }
  }
  if (state.tool === 'wand' || state.tool === 'colors') updateSensField();
}

function addFontMessage(panel, message) {
  const notice = document.createElement('div');
  notice.className = 'fontMessage';
  notice.setAttribute('role', 'status');
  notice.textContent = message;
  panel.appendChild(notice);
}

function addFontRetryButton(panel, anchor) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'fontRetry';
  button.textContent = 'Повторить запрос разрешения';
  button.dataset.tooltip = 'Повторно запросить доступ к системным шрифтам';
  button.title = button.dataset.tooltip;
  button.setAttribute('aria-label', button.dataset.tooltip);
  button.setAttribute('aria-description', 'Повторить системный запрос разрешения на перечисление установленных шрифтов.');
  button.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    if (!panel.classList.contains('open') || !anchor.isConnected) return;
    panel.replaceChildren();
    populateFontsPanel(panel, anchor, true);
  });
  panel.appendChild(button);
}

function renderFontOptions(panel, families, shouldFocus = () => true) {
  const current = resolveFontFamily(state.fontFamily);
  const options = getSystemFontFamilies([...families, current].map(family => ({ family })));
  for (const family of options) {
    const item = document.createElement('div');
    item.className = 'fontItem';
    item.textContent = family;
    item.tabIndex = 0;
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', family === current ? 'true' : 'false');
    item.setAttribute('aria-label', `Выбрать системный шрифт ${family}`);
    item.setAttribute('aria-description', 'Стрелки вверх/вниз перемещают выбор. Enter или Пробел выбирает шрифт.');
    item.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown Enter Space');
    item.title = `Выбрать системный шрифт ${family}. Стрелки вверх/вниз перемещают выбор; Enter или Пробел — выбрать.`;
    item.style.fontFamily = fontFamilyCss(family);
    item.addEventListener('pointerdown', event => {
      event.preventDefault();
      event.stopPropagation();
      if (!savingProject && !documentRecoveryRequired && !hasActiveDocumentGesture()) chooseFont(family);
    });
    panel.appendChild(item);
  }
  const selected = panel.querySelector('[aria-selected="true"]');
  requestAnimationFrame(() => {
    if (shouldFocus(selected)) selected?.focus();
  });
}

async function populateFontsPanel(panel, anchor, retry = false) {
  const initialActiveElement = document.activeElement;
  const interruptedEvents = ['focusin', 'pointerdown', 'keydown', 'paste', 'beforeinput', 'input'];
  let focusInterrupted = false;
  let focusCheckScheduled = false;
  const interruptFocus = () => { focusInterrupted = true; };
  const removeFocusListeners = () => {
    for (const eventName of interruptedEvents) document.removeEventListener(eventName, interruptFocus, true);
  };
  for (const eventName of interruptedEvents) document.addEventListener(eventName, interruptFocus, true);

  try {
    addFontMessage(panel, 'Получение списка системных шрифтов…');
    let families;
    let fallbackMessage = '';
    let canRetry = false;
    try {
      families = await querySystemFontFamilies({ retry });
      if (!families.length) {
        families = [...FONT_FALLBACKS];
        fallbackMessage = 'Системные шрифты не обнаружены. Показаны универсальные варианты.';
      }
    } catch (error) {
      families = [...FONT_FALLBACKS];
      if (error?.name === 'FontPromptSuppressedError') {
        fallbackMessage = 'Запрос доступа уже откладывался. Чтобы снова обратиться к браузеру, используйте кнопку ниже.';
        canRetry = true;
      } else if (error?.name === 'NotAllowedError') {
        fallbackMessage = localFontPermissionState === 'denied'
          ? 'Доступ к системным шрифтам запрещён. Измените разрешение в настройках сайта браузера.'
          : 'Доступ не предоставлен. Автоматический повторный запрос отключён.';
        canRetry = localFontPermissionState !== 'denied';
      } else {
        fallbackMessage = 'Перечисление системных шрифтов недоступно. Показаны универсальные варианты.';
      }
    }
    if (!panel.classList.contains('open') || !anchor.isConnected) return;
    panel.replaceChildren();
    if (fallbackMessage) addFontMessage(panel, fallbackMessage);
    renderFontOptions(panel, families, selected => {
      const shouldFocus = !focusInterrupted && document.activeElement === initialActiveElement &&
        panel.classList.contains('open') && anchor.isConnected && selected?.isConnected && panel.contains(selected);
      removeFocusListeners();
      return shouldFocus;
    });
    focusCheckScheduled = true;
    if (canRetry) addFontRetryButton(panel, anchor);
  } finally {
    if (!focusCheckScheduled) removeFocusListeners();
  }
}

async function toggleFontsPanel(anchor) {
  if (savingProject || documentRecoveryRequired || hasActiveDocumentGesture()) return;
  const panel = $('#fontsPanel');
  if (panel.classList.contains('open')) {
    panel.classList.remove('open');
    anchor.setAttribute('aria-expanded', 'false');
    return;
  }
  panel.replaceChildren();
  panel.setAttribute('role', 'listbox');
  panel.setAttribute('aria-label', 'Системные шрифты');
  anchor.setAttribute('role', 'combobox');
  anchor.setAttribute('aria-haspopup', 'listbox');
  anchor.setAttribute('aria-expanded', 'true');
  const bounds = anchor.getBoundingClientRect();
  Object.assign(panel.style, { left: bounds.left + 'px', top: bounds.bottom + 'px', width: bounds.width + 'px' });
  panel.classList.add('open');
  await populateFontsPanel(panel, anchor);
}

document.addEventListener('pointerdown', e => {
  if (e.pointerType !== 'mouse' || (e.button !== 3 && e.button !== 4)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (savingProject || documentRecoveryRequired || hasActiveDocumentGesture()) return;
  if (e.button === 3) undo();
  else redo();
}, true);

document.addEventListener('auxclick', e => {
  if (e.button === 1 && e.target.closest?.('#view, #overlay')) e.preventDefault();
  if (e.button === 3 || e.button === 4) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
}, true);

document.addEventListener('pointerdown', e => {
  if (e.button !== 1 || onPanel(e.target) || savingProject || documentRecoveryRequired || hasActiveDocumentGesture()) return;
  e.preventDefault();
  panning = {
    x: e.clientX,
    y: e.clientY,
    vx: state.view.x,
    vy: state.view.y,
    cancelVx: state.view.x,
    cancelVy: state.view.y,
    pid: e.pointerId,
    pointerType: e.pointerType,
    button: e.button,
    buttonMask: e.button === 0 ? 1 : e.button === 1 ? 4 : e.button === 2 ? 2 : e.button === 3 ? 8 : e.button === 4 ? 16 : 0,
  };
  updateCursor();
}, true);

