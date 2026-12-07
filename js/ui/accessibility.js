'use strict';

document.getElementById('view')?.addEventListener('mousedown', event => event.preventDefault());

function setStaticIcon(el, iconName) {
  const name = String(iconName || '').trim();
  if (!el || !name) return;
  el.dataset.icon = name;
  el.dataset.iconInitialized = 'true';
  el.setAttribute('aria-hidden', 'true');
  el.removeAttribute('title');
  let img = el.querySelector(':scope > img.icon-image');
  if (!img) {
    img = document.createElement('img');
    img.className = 'icon-image';
    img.alt = '';
    img.draggable = false;
    img.decoding = 'async';
    img.setAttribute('aria-hidden', 'true');
    img.addEventListener('error', () => img.remove(), { once: true });
    el.replaceChildren(img);
  }
  const src = `./icons/${encodeURIComponent(name)}.svg`;
  if (img.getAttribute('src') !== src) img.src = src;
}

const installStaticIcons = (root = document) => {
  const icons = [];
  if (root instanceof Element && root.matches('[data-icon]')) icons.push(root);
  if (root.querySelectorAll) icons.push(...root.querySelectorAll('[data-icon]'));
  for (const el of icons) setStaticIcon(el, el.dataset.icon);
};

const TOOLTIP_LABELS = {
  act: {
    new: 'Создать новый холст',
    open: 'Открыть изображение или проект',
    save: 'Сохранить изображение в PNG (Ctrl/Cmd+S)',
    saveProject: 'Сохранить редактируемый проект в формате .paint (Ctrl/Cmd+Shift+S)',
    togglePalette: 'Показать или скрыть палитру цветов',
    toggleLayers: 'Показать или скрыть панель слоёв',
    toggleGrid: 'Включить или выключить сетку и привязку к ней',
    zoomFit: 'Подогнать холст под размер окна',
    undo: 'Отменить последнее действие (Ctrl/Cmd+Z)',
    redo: 'Повторить действие (Ctrl/Cmd+Shift+Z)',
  },
  tool: {
    arrow: 'Перемещение и трансформация (1). Перетащите выделение, чтобы переместить; маркеры — чтобы изменить размер; ПКМ — чтобы повернуть. Маркеры по краям холста изменяют его размер.',
    select: 'Прямоугольное выделение (2). ЛКМ и перетаскивание — заменить; Ctrl/Cmd+ЛКМ — добавить; Alt+ЛКМ — вычесть. Shift ограничивает форму квадратом при создании выделения и его изменении размера. Перетаскивание маркера без Ctrl/Cmd и Alt изменяет размер существующего выделения. Ctrl/Cmd или Alt при перетаскивании от маркера начинают соответствующее новое выделение. ПКМ — заменить; Ctrl/Cmd+ПКМ — инвертировать; Alt+ПКМ — пересечь.',
    wand: 'Волшебная палочка (3): выделяет связную область активного слоя. ЛКМ — заменить выделение; Shift — добавить; Alt — вычесть; Ctrl/Cmd — пересечь.',
    colors: 'Заливка связной области на активном слое (4). ЛКМ — основной цвет; ПКМ — вторичный. Ctrl/Cmd+ЛКМ/ПКМ — выбрать цвет пипеткой с объединённого видимого изображения для основного/вторичного цвета, не изменяя существующую заливку. Заливка ограничивается текущим выделением.',
    stylus: 'Кисть (5): рисование на активном слое. ЛКМ — основной цвет; ПКМ — вторичный. Ctrl/Cmd+ЛКМ/ПКМ — выбрать цвет с видимого изображения для основного/вторичного цвета. Учитывает текущее выделение.',
    rectangle: 'Прямоугольник (6): перетащите на холсте, чтобы создать контур на активном слое. Удерживайте Shift для квадрата. Толщина и скругление настраиваются справа. ЛКМ — основной цвет; ПКМ — вторичный. Учитывает текущее выделение.',
    text: 'Текст (7): щёлкните, чтобы создать текстовую область. ЛКМ — основной цвет; ПКМ — вторичный. Enter — применить текст; Shift+Enter — новая строка; Escape — отменить. Перетаскивание внутри перемещает поле, за край — изменяет размер, ПКМ и перетаскивание — поворачивает.',
  },
  lp: {
    add: 'Добавить новый слой',
    stack: 'Объединить видимые слои',
    remove: 'Удалить активный слой',
  },
  pact: {
    close: 'Отменить вставку',
    transform: 'Расширить холст, чтобы вместить изображение. Существующий холст не уменьшается.',
    check: 'Подтвердить вставку изображения',
  },
  icon: {
    note_add: 'Создать новый холст',
    folder_open: 'Открыть файл',
    save: 'Сохранить изображение в PNG (Ctrl/Cmd+S)',
    file_save: 'Сохранить редактируемый проект в формате .paint (Ctrl/Cmd+Shift+S)',
    palette: 'Палитра цветов',
    layers: 'Панель слоёв',
    grid_3x3: 'Сетка',
    zoom_in_map: 'Подогнать холст под размер окна',
    undo: 'Отменить последнее действие (Ctrl/Cmd+Z)',
    redo: 'Повторить действие (Ctrl/Cmd+Shift+Z)',
    arrow_selector_tool: 'Перемещение и трансформация',
    select: 'Прямоугольное выделение',
    wand_stars: 'Волшебная палочка',
    colors: 'Заливка связной области',
    stylus: 'Кисть',
    text_fields: 'Текст',
    add: 'Увеличить чувствительность',
    remove: 'Уменьшить чувствительность',
    stack: 'Объединить видимые слои',
    close: 'Закрыть или отменить',
    transform: 'Расширить холст, чтобы вместить изображение',
    check: 'Подтвердить',
    check_box: 'Скрыть слой',
    check_box_outline_blank: 'Показать слой',
    format_bold: 'Полужирный',
    format_italic: 'Курсив',
    format_underlined: 'Подчёркивание',
    format_strikethrough: 'Зачёркивание',
    airwave: 'Сглаживание текста',
    format_align_left: 'Выровнять текст по левому краю',
    format_align_center: 'Выровнять текст по центру',
    format_align_right: 'Выровнять текст по правому краю',
  },
};

const TOOLTIP_KEYSHORTCUTS = {
  act: {
    save: 'Control+S Meta+S',
    saveProject: 'Control+Shift+S Meta+Shift+S',
    undo: 'Control+Z Meta+Z',
    redo: 'Control+Shift+Z Meta+Shift+Z',
  },
  tool: {
    arrow: '1', select: '2', wand: '3', colors: '4', stylus: '5', rectangle: '6', text: '7',
  },
};

const TOOLTIP_ACCESSIBLE_NAMES = {
  act: {
    new: 'Создать холст', open: 'Открыть файл', save: 'Сохранить PNG',
    saveProject: 'Сохранить проект', togglePalette: 'Палитра цветов',
    toggleLayers: 'Панель слоёв', toggleGrid: 'Сетка и привязка', zoomFit: 'Подогнать холст',
    undo: 'Отменить последнее действие', redo: 'Повторить действие',
  },
  tool: {
    arrow: 'Перемещение и трансформация', select: 'Прямоугольное выделение',
    wand: 'Волшебная палочка', colors: 'Заливка', stylus: 'Кисть', rectangle: 'Прямоугольник', text: 'Текст',
  },
  lp: { add: 'Добавить слой', stack: 'Объединить видимые слои', remove: 'Удалить активный слой' },
  pact: { close: 'Отменить вставку', transform: 'Расширить холст для вставки', check: 'Подтвердить вставку' },
};

function tooltipAccessibleName(el, label) {
  if (el.id === 'swapColors') return 'Поменять основной и дополнительный цвета местами';
  for (const category of ['act', 'tool', 'lp', 'pact']) {
    const key = el.dataset[category];
    if (key && TOOLTIP_ACCESSIBLE_NAMES[category]?.[key]) return TOOLTIP_ACCESSIBLE_NAMES[category][key];
  }
  if (el.classList.contains('pBlock')) {
    const rgb = (el.dataset.rgb || '').split(',').map(value => value.trim()).join(', ');
    return rgb ? `Выбрать оттенок RGB ${rgb}` : 'Выбрать оттенок';
  }
  if (el.classList.contains('swatchSmall')) {
    const rgb = (el.dataset.rgb || '').split(',').map(value => value.trim()).join(', ');
    return rgb ? `Выбрать цвет RGB ${rgb}` : 'Выбрать цвет';
  }
  if (el.id === 'zoomDisplay') return `Масштаб холста ${el.textContent.trim()}`;
  if (el.id === 'fontSelect') return `Шрифт текста: ${el.textContent.trim()}`;
  if (el.classList.contains('fontItem')) return `Выбрать шрифт ${el.textContent.trim()}`;
  return label;
}

function formatRgbTooltip(el) {
  const rgb = el.dataset.rgb;
  if (!rgb) return 'Выбрать цвет';
  const value = rgb.split(',').map(channel => channel.trim()).join(', ');
  if (el.classList.contains('pBlock')) {
    return `Оттенок RGB ${value}. ЛКМ — основной цвет; ПКМ — вторичный. Enter или Пробел — основной; Shift+Enter или Shift+Пробел — вторичный. Стрелки перемещают выбор по палитре.`;
  }
  return `Цвет RGB ${value}. ЛКМ — основной цвет; ПКМ — вторичный. Enter или Пробел — основной; Shift+Enter или Shift+Пробел — вторичный.`;
}

function tooltipFor(el) {
  if (el.dataset.tooltip) return el.dataset.tooltip;
  if (el.id === 'swapColors') return 'Поменять основной и дополнительный цвета местами. ЛКМ, Enter или Пробел.';
  if (el.dataset.act) return TOOLTIP_LABELS.act[el.dataset.act] || el.dataset.act;
  if (el.dataset.tool) return TOOLTIP_LABELS.tool[el.dataset.tool] || el.dataset.tool;
  if (el.dataset.lp) return TOOLTIP_LABELS.lp[el.dataset.lp] || el.dataset.lp;
  if (el.dataset.pact) return TOOLTIP_LABELS.pact[el.dataset.pact] || el.dataset.pact;
  if (el.id === 'confW') return `Ширина нового холста в пикселях. Допустимо от 1 до ${DocumentResourceLimits.maxDocumentDimension.toLocaleString('ru-RU')}.`;
  if (el.id === 'confH') return `Высота нового холста в пикселях. Допустимо от 1 до ${DocumentResourceLimits.maxDocumentDimension.toLocaleString('ru-RU')}.`;
  if (el.id === 'confColor') return 'Цвет фона: 6 шестнадцатеричных символов RRGGBB или 8 символов RRGGBBAA. Последние два символа задают прозрачность.';
  if (el.id === 'confClose') return 'Отменить создание холста';
  if (el.id === 'confCheck') return 'Создать холст с указанными параметрами';
  if (el.id === 'zoomDisplay') return `Масштаб холста ${el.textContent.trim()}. Щёлкните, нажмите Enter или Пробел, чтобы изменить.`;
  if (el.id === 'fontSelect') return `Шрифт текста: ${el.textContent.trim()}. Щёлкните, нажмите Enter или Пробел, чтобы выбрать другой шрифт; Escape закрывает список.`;
  if (el.id === 'multiplierInput') return 'Количество оттенков от базового цвета до каждого края (1–32, включая базовый цвет). В строке отображается 2 × значение − 1 оттенков.';
  if (el.id === 'gridSizeInput') return 'Шаг между линиями сетки и привязки операций в пикселях.';
  if (el.id === 'zoomInput') return 'Масштаб холста в процентах. Enter применяет значение; Escape отменяет ввод.';
  if (el.classList.contains('swatchSmall')) return formatRgbTooltip(el);
  if (el.classList.contains('pBlock')) return formatRgbTooltip(el);
  if (el.classList.contains('pRow')) return 'Строка оттенков базового цвета. ЛКМ выбирает основной цвет; ПКМ — вторичный.';
  if (el.classList.contains('fontItem')) return `Выбрать системный шрифт ${el.textContent.trim()}. Стрелки вверх/вниз перемещают выбор; Enter или Пробел — выбрать.`;
  if (el.classList.contains('layerItem')) {
    const name = el.querySelector('.name')?.textContent?.trim() || 'слой';
    return `Выбрать слой «${name}». Перетащите строку, чтобы изменить порядок; ПКМ или F2 — переименовать. Стрелки вверх/вниз перемещают фокус; Enter или Пробел — выбрать слой.`;
  }
  const iconEl = el.querySelector?.('.material-symbols-outlined,[data-icon]');
  if (iconEl) {
    const icon = iconEl.dataset.icon || iconEl.textContent.trim();
    if (TOOLTIP_LABELS.icon[icon]) return TOOLTIP_LABELS.icon[icon];
  }
  if (el.classList.contains('btn')) return 'Кнопка инструмента';
  if (el.tagName === 'BUTTON') return 'Подтвердить действие';
  return '';
}

function applyTooltips(root = document) {
  const selector = '.btn,button,[data-pact],[data-color],.swatchSmall,.pRow,.pBlock,.fontItem,.layerItem,#zoomDisplay,#fontSelect,#multiplierInput,#gridSizeInput,#zoomInput,#confW,#confH,#confColor';
  const all = [];
  if (root instanceof Element && root.matches(selector)) all.push(root);
  if (root.querySelectorAll) all.push(...root.querySelectorAll(selector));
  for (const el of all) {
    const label = tooltipFor(el);
    if (!label) continue;
    el.title = label;
    if (!el.getAttribute('aria-label') && (el.matches('.btn,button,.swatchSmall,.pBlock,.fontItem,.layerItem,#zoomDisplay,#fontSelect,#multiplierInput,#gridSizeInput,#zoomInput'))) {
      el.setAttribute('aria-label', tooltipAccessibleName(el, label));
    }
    if (el.classList.contains('btn') && el.tagName !== 'BUTTON') {
      el.tabIndex = 0;
      el.setAttribute('role', 'button');
    }
    if (el.matches('.btn[data-tool],.btn[data-act="togglePalette"],.btn[data-act="toggleLayers"],.btn[data-act="toggleGrid"]')) {
      el.setAttribute('aria-pressed', String(el.classList.contains('active')));
    }
    const shortcut = el.dataset.act
      ? TOOLTIP_KEYSHORTCUTS.act?.[el.dataset.act]
      : el.dataset.tool ? TOOLTIP_KEYSHORTCUTS.tool?.[el.dataset.tool] : null;
    if (shortcut && !el.hasAttribute('aria-keyshortcuts')) el.setAttribute('aria-keyshortcuts', shortcut);
    if (el.matches('.btn[data-tool]') && !el.hasAttribute('aria-description')) el.setAttribute('aria-description', label);
    if (el.matches('.swatchSmall') && !el.hasAttribute('aria-description')) el.setAttribute('aria-description', 'ЛКМ выбирает основной цвет; ПКМ — вторичный. Enter или Пробел выбирает основной; Shift+Enter или Shift+Пробел — вторичный.');
    if (el.matches('.swatchSmall,.pBlock,#zoomDisplay,#fontSelect') && !el.hasAttribute('tabindex')) el.tabIndex = 0;
    if (el.matches('.swatchSmall,.pBlock,#zoomDisplay') && !el.hasAttribute('role')) el.setAttribute('role', 'button');
    if (el.matches('.swatchSmall') && !el.hasAttribute('aria-keyshortcuts')) el.setAttribute('aria-keyshortcuts', 'Enter Space Shift+Enter Shift+Space');
    if (el.matches('.pBlock') && !el.hasAttribute('aria-keyshortcuts')) el.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight ArrowUp ArrowDown Enter Space Shift+Enter Shift+Space');
    if (el.matches('.fontItem')) {
      if (!el.hasAttribute('aria-description')) el.setAttribute('aria-description', 'Стрелки вверх/вниз перемещают выбор. Enter или Пробел выбирает шрифт.');
      if (!el.hasAttribute('aria-keyshortcuts')) el.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown Enter Space');
    }
    if (el.matches('#zoomDisplay') && !el.hasAttribute('aria-keyshortcuts')) el.setAttribute('aria-keyshortcuts', 'Enter Space');
    if (el.id === 'fontSelect' && !el.hasAttribute('role')) el.setAttribute('role', 'combobox');
  }
  syncPressedAccessibility(root);
}

function syncSaveControls() {
  const isSaving = typeof savingProject !== 'undefined' && savingProject;
  const saveKind = typeof activeSaveKind !== 'undefined' ? activeSaveKind : null;
  const recoveryRequired = typeof documentRecoveryRequired !== 'undefined' && documentRecoveryRequired;
  for (const button of document.querySelectorAll('#topPanel [data-act="save"], #topPanel [data-act="saveProject"]')) {
    const action = button.dataset.act;
    const isPng = action === 'save';
    const isCurrentSave = isSaving && action === saveKind;
    const unavailable = isSaving || (recoveryRequired && isPng);
    button.classList.toggle('disabled', unavailable);
    button.disabled = unavailable;
    button.classList.toggle('save-busy', isCurrentSave);
    if (unavailable) button.setAttribute('aria-disabled', 'true');
    else button.removeAttribute('aria-disabled');

    if (isCurrentSave) {
      const label = isPng ? 'Сохранение PNG…' : 'Сохранение проекта…';
      button.setAttribute('aria-busy', 'true');
      button.setAttribute('aria-label', label);
      button.title = label;
    } else {
      button.removeAttribute('aria-busy');
      button.setAttribute('aria-label', TOOLTIP_ACCESSIBLE_NAMES.act[action]);
      button.title = TOOLTIP_LABELS.act[action];
    }

    if (recoveryRequired && isPng && !isSaving) {
      button.setAttribute('aria-description', 'Экспорт PNG временно недоступен, поскольку документ требует восстановления. Сохраните редактируемый проект в формате .paint.');
      button.setAttribute('aria-label', 'Сохранение PNG недоступно: требуется восстановление документа');
      button.title = 'Сохранение PNG недоступно: документ требует восстановления. Сохраните проект в формате .paint.';
      button.removeAttribute('aria-keyshortcuts');
    } else {
      button.removeAttribute('aria-description');
      const shortcut = TOOLTIP_KEYSHORTCUTS.act[action];
      if (shortcut) button.setAttribute('aria-keyshortcuts', shortcut);
    }
  }
}

function syncPressedAccessibility(root = document) {
  const selector = '.btn[data-tool],.btn[data-act="togglePalette"],.btn[data-act="toggleLayers"],.btn[data-act="toggleGrid"],.btn[aria-pressed]';
  const elements = [];
  if (root instanceof Element && root.matches(selector)) elements.push(root);
  if (root.querySelectorAll) elements.push(...root.querySelectorAll(selector));
  for (const element of elements) {
    const active = element.classList.contains('active');
    element.setAttribute('aria-pressed', String(active));
    if (element.matches('.btn[data-tool]')) {
      element.setAttribute('aria-disabled', String(active));
      element.disabled = active;
      element.tabIndex = active ? -1 : 0;
    }
  }
}

function installTooltipObserver() {
  applyTooltips(document);
  syncSaveControls();
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes') {
        syncPressedAccessibility(record.target);
        continue;
      }
      for (const node of record.addedNodes) {
        if (node.nodeType === 1) { installStaticIcons(node); applyTooltips(node); }
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
}
