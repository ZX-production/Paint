'use strict';

const assert = require('node:assert/strict');

async function getAccessibilityNode(browser, selector) {
  const { root } = await browser.send('DOM.getDocument', { depth: 0 });
  const { nodeId } = await browser.send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector,
  });
  assert.notEqual(nodeId, 0, `Expected to find ${selector} in the document.`);
  const { nodes } = await browser.send('Accessibility.getPartialAXTree', {
    nodeId,
    fetchRelatives: false,
  });
  assert.equal(nodes.length, 1, `Expected one accessibility node for ${selector}.`);
  return nodes[0];
}

function isIgnoredBecauseAriaHidden(node) {
  return node.ignored === true && node.ignoredReasons?.some(reason =>
    reason.name === 'ariaHiddenElement' && reason.value?.value === true
  );
}

function accessibilityProperty(node, name) {
  return node.properties?.find(property => property.name === name)?.value?.value;
}

module.exports = [
  {
    freshPage: true,
    name: 'selection marching ants respect the system reduced-motion preference and resume when it is cleared',
    run: async browser => {
      await browser.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
      });
      await browser.waitFor('prefersReducedMotion === true');
      await browser.evaluate(`(() => {
        state.selection = null;
        state.floating = { x: 1, y: 1, w: 16, h: 16, angle: 0, mask: null };
        renderOverlay();
      })()`);
      await browser.waitFor('antsOverlayVisible === true && antsAnimationTimerId === 0');

      const reduced = await browser.evaluate(`({
        preferred: prefersReducedMotion,
        timer: antsAnimationTimerId,
        timestamp: antsAnimationTimestamp,
        visible: antsOverlayVisible,
      })`);
      assert.deepEqual(reduced, {
        preferred: true,
        timer: 0,
        timestamp: null,
        visible: true,
      }, 'The outline must remain visible without scheduling repeated animation frames.');

      await browser.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
      });
      await browser.waitFor('prefersReducedMotion === false && antsAnimationTimerId > 0');
      const resumed = await browser.evaluate(`({
        preferred: prefersReducedMotion,
        timer: antsAnimationTimerId,
        visible: antsOverlayVisible,
      })`);
      assert.equal(resumed.preferred, false);
      assert.ok(resumed.timer > 0, 'The marching-ants animation must resume when reduced motion is disabled.');
      assert.equal(resumed.visible, true);
    },
  },
  {
    freshPage: true,
    name: 'canvas accessibility exposes the artwork canvas and hides visible presentation-only canvases',
    run: async browser => {
      const antsDisplay = await browser.evaluate(`(() => {
        const ants = document.querySelector('#ants');
        const previous = ants.style.display;
        ants.style.display = 'block';
        return previous;
      })()`);

      try {
        const workspace = await getAccessibilityNode(browser, '#workspace');
        assert.equal(workspace.role?.value, 'main');
        assert.equal(workspace.ignored, false);

        const toolbar = await getAccessibilityNode(browser, '#topPanel');
        assert.equal(toolbar.role?.value, 'group');
        assert.equal(toolbar.name?.value, 'Панель инструментов и управления');
        assert.equal(toolbar.ignored, false);

        const view = await getAccessibilityNode(browser, '#view');
        assert.equal(view.role?.value, 'Canvas');
        assert.equal(view.name?.value, 'Холст рисунка');
        assert.equal(view.ignored, false);

        const overlay = await getAccessibilityNode(browser, '#overlay');
        assert.equal(isIgnoredBecauseAriaHidden(overlay), true,
          'The visible overlay canvas must be excluded from the accessibility tree.');

        const ants = await getAccessibilityNode(browser, '#ants');
        assert.equal(isIgnoredBecauseAriaHidden(ants), true,
          'The marching-ants canvas must remain excluded even while it is visible.');

        const attributes = await browser.evaluate(`({
          view: document.querySelector('#view').getAttribute('aria-label'),
          overlay: document.querySelector('#overlay').getAttribute('aria-hidden'),
          ants: document.querySelector('#ants').getAttribute('aria-hidden'),
        })`);
        assert.deepEqual(attributes, {
          view: 'Холст рисунка',
          overlay: 'true',
          ants: 'true',
        });
        const viewTabIndex = await browser.evaluate(`document.querySelector('#view').tabIndex`);
        assert.equal(viewTabIndex, 0);
      } finally {
        await browser.evaluate(`document.querySelector('#ants').style.display = ${JSON.stringify(antsDisplay)}`);
      }
    },
  },
  {
    freshPage: true,
    name: 'artwork canvas is reachable by keyboard, shows focus, and does not take focus on mouse interaction',
    run: async browser => {
      let focused = false;
      for (let index = 0; index < 80; index++) {
        await browser.press('Tab');
        focused = await browser.evaluate(`document.activeElement === document.querySelector('#view')`);
        if (focused) break;
      }
      assert.equal(focused, true, 'Tab navigation must reach the artwork canvas.');

      const keyboardFocus = await browser.evaluate(`(() => {
        const view = document.querySelector('#view');
        const overlay = document.querySelector('#overlay');
        return {
          focusVisible: view.matches(':focus-visible'),
          outlineStyle: getComputedStyle(view).outlineStyle,
          overlayBoxShadow: getComputedStyle(overlay).boxShadow,
        };
      })()`);
      assert.deepEqual(keyboardFocus, {
        focusVisible: true,
        outlineStyle: 'none',
        overlayBoxShadow: 'rgb(0, 0, 0) 0px 0px 0px 2px inset, rgb(255, 255, 255) 0px 0px 0px 4px inset',
      });

      await browser.evaluate(`document.querySelector('#view').blur()`);
      await browser.click('#view');
      const mouseFocus = await browser.evaluate(`({
        activeElement: document.activeElement?.tagName,
        viewFocused: document.activeElement === document.querySelector('#view'),
      })`);
      assert.deepEqual(mouseFocus, { activeElement: 'BODY', viewFocused: false });
    },
  },
  {
    freshPage: true,
    name: 'toolbar tooltips describe real tool behavior and decorative icons do not shadow parent hints',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const tool = name => document.querySelector('#toolsGroup [data-tool="' + name + '"]');
        const icon = tool('arrow')?.querySelector('.material-symbols-outlined');
        if (icon) { icon.title = 'Устаревшая подсказка вложенной иконки'; setStaticIcon(icon, icon.dataset.icon); }
        const act = name => document.querySelector('[data-act="' + name + '"]');
        return {
          tools: Object.fromEntries(['arrow', 'select', 'wand', 'colors', 'stylus', 'rectangle', 'text'].map(name => [name, {
            title: tool(name)?.title || '',
            label: tool(name)?.getAttribute('aria-label') || '',
            shortcuts: tool(name)?.getAttribute('aria-keyshortcuts') || '',
            description: tool(name)?.getAttribute('aria-description') || '',
            iconTitle: tool(name)?.querySelector('.material-symbols-outlined')?.getAttribute('title') || null,
          }])),
          saveTitle: act('save')?.title || '',
          saveProjectTitle: act('saveProject')?.title || '',
          undoLabel: act('undo')?.getAttribute('aria-label') || '',
          undoShortcuts: act('undo')?.getAttribute('aria-keyshortcuts') || '',
          pasteTransformTitle: document.querySelector('[data-pact="transform"]')?.title || '',
          pasteTransformLabel: document.querySelector('[data-pact="transform"]')?.getAttribute('aria-label') || '',
          viewDescription: document.querySelector('#view')?.getAttribute('aria-description') || '',
        };
      })()`);

      assert.match(result.tools.arrow.title, /Перемещение и трансформация.*маркеры.*ПКМ/i);
      assert.match(result.tools.select.title, /Прямоугольное выделение/i);
      assert.doesNotMatch(result.tools.select.title, /свободн/i);
      assert.match(result.tools.select.title, /Ctrl\/Cmd\+ЛКМ.*добавить/i);
      assert.match(result.tools.select.title, /Ctrl\/Cmd\+ПКМ.*инвертировать/i);
      assert.match(result.tools.select.title, /перетаскивание маркера без Ctrl\/Cmd и Alt.*изменяет размер существующего выделения/i);
      assert.match(result.tools.select.title, /Ctrl\/Cmd или Alt.*начинают соответствующее новое выделение/i);
      assert.match(result.tools.select.description, /Shift ограничивает форму квадратом.*перетаскивание маркера/i);
      assert.match(result.tools.wand.title, /активного слоя/i);
      assert.match(result.tools.colors.title, /Ctrl\/Cmd\+ЛКМ\/ПКМ.*видимого изображения/i);
      assert.match(result.tools.stylus.title, /основной цвет.*вторичный/i);
      assert.match(result.tools.rectangle.title, /Прямоугольник/i);
      assert.match(result.tools.text.title, /Shift\+Enter.*новая строка/i);
      for (const [name, item] of Object.entries(result.tools)) {
        assert.equal(item.iconTitle, null, `${name} decorative icon must not have a competing native tooltip`);
        assert.ok(item.label.trim());
        assert.equal(item.shortcuts, String({ arrow: 1, select: 2, wand: 3, colors: 4, stylus: 5, rectangle: 6, text: 7 }[name]));
      }
      assert.match(result.saveTitle, /PNG.*Ctrl\/Cmd\+S/);
      assert.match(result.saveProjectTitle, /проект.*Ctrl\/Cmd\+Shift\+S/i);
      assert.equal(result.undoLabel, 'Отменить последнее действие');
      assert.match(result.undoShortcuts, /Control\+Z.*Meta\+Z/);
      assert.match(result.pasteTransformTitle, /Расширить холст.*не уменьшается/i);
      assert.match(result.pasteTransformLabel, /Расширить холст/i);
      assert.match(result.viewDescription, /Колесо мыши.*Средняя кнопка мыши/i);
      assert.match(result.viewDescription, /Ctrl\/Cmd\+A.*Ctrl\/Cmd\+Shift\+X/i);
    },
  },
  {
    freshPage: true,
    name: 'palette, layer, font and numeric-control hints stay specific and synchronized',
    run: async browser => {
      await browser.click('[data-act="togglePalette"]');
      const palette = await browser.evaluate(`(() => {
        const cell = document.querySelector('#paletteRight .pBlock');
        const preset = document.querySelector('.swatchSmall');
        return {
          cellTitle: cell?.title || '',
          cellLabel: cell?.getAttribute('aria-label') || '',
          cellDescription: cell?.getAttribute('aria-description') || '',
          cellShortcuts: cell?.getAttribute('aria-keyshortcuts') || '',
          presetTitle: preset?.title || '',
          presetLabel: preset?.getAttribute('aria-label') || '',
          presetDescription: preset?.getAttribute('aria-description') || '',
          presetShortcuts: preset?.getAttribute('aria-keyshortcuts') || '',
          presetRightClickUpdatesSecondary: (() => {
            const expected = hexRgba(preset.dataset.color);
            const event = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 2, pointerType: 'mouse' });
            preset.dispatchEvent(event);
            return JSON.stringify(state.secondary) === JSON.stringify(expected);
          })(),
          presetContextMenuPrevented: (() => {
            const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
            preset?.dispatchEvent(event);
            return event.defaultPrevented;
          })(),
          paletteSpaceSelectsPrimaryAndShiftSpaceSelectsSecondary: (() => {
            const cell = document.querySelector('#paletteRight .pBlock');
            const expected = [...cell.dataset.rgb.split(',').map(Number), 255];
            const primaryEvent = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
            cell.dispatchEvent(primaryEvent);
            const primaryMatches = JSON.stringify(state.primary) === JSON.stringify(expected);
            const secondaryEvent = new KeyboardEvent('keydown', { key: ' ', shiftKey: true, bubbles: true, cancelable: true });
            cell.dispatchEvent(secondaryEvent);
            return primaryMatches && JSON.stringify(state.secondary) === JSON.stringify(expected);
          })(),
          multiplierLabel: document.querySelector('#multiplierInput')?.getAttribute('aria-label') || '',
          multiplierTitle: document.querySelector('#multiplierInput')?.title || '',
          gridLabel: document.querySelector('#gridSizeInput')?.getAttribute('aria-label') || '',
          gridTitle: document.querySelector('#gridSizeInput')?.title || '',
          zoomTitle: document.querySelector('#zoomDisplay')?.title || '',
          zoomDescription: document.querySelector('#zoomDisplay')?.getAttribute('aria-description') || '',
          swapTitle: document.querySelector('#swapColors')?.title || '',
          swapLabel: document.querySelector('#swapColors')?.getAttribute('aria-label') || '',
          swapRole: document.querySelector('#swapColors')?.getAttribute('role') || '',
          swapChildrenFocusable: [...document.querySelectorAll('#swapColors .swatch')].some(el => el.tabIndex >= 0 || el.hasAttribute('role')),
          swapButtonCount: document.querySelectorAll('#palettePanel button#swapColors').length,
          swapContextMenuPrevented: (() => {
            const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
            document.querySelector('#swapColors')?.dispatchEvent(event);
            return event.defaultPrevented;
          })(),
          swapClickSwapsColors: (() => {
            const beforePrimary = state.primary.slice();
            const beforeSecondary = state.secondary.slice();
            document.querySelector('#swapColors')?.click();
            return JSON.stringify(state.primary) === JSON.stringify(beforeSecondary) &&
              JSON.stringify(state.secondary) === JSON.stringify(beforePrimary);
          })(),
        };
      })()`);
      assert.match(palette.cellTitle, /RGB.*ЛКМ.*основной.*ПКМ.*вторичный/i);
      assert.match(palette.cellLabel, /^Выбрать оттенок RGB/);
      assert.match(palette.cellDescription, /Стрелки перемещают выбор/);
      assert.match(palette.cellShortcuts, /Enter.*Space.*Shift\+Enter.*Shift\+Space/);
      assert.match(palette.presetTitle, /Цвет RGB.*ЛКМ.*ПКМ.*Пробел.*Shift\+Пробел/);
      assert.match(palette.presetLabel, /^Выбрать цвет RGB/);
      assert.match(palette.presetDescription, /Shift\+Пробел/);
      assert.match(palette.presetShortcuts, /Enter.*Space.*Shift\+Enter.*Shift\+Space/);
      assert.match(palette.zoomTitle, /Enter или Пробел/);
      assert.match(palette.zoomDescription, /Enter или Пробел/);
      assert.match(palette.swapTitle, /ЛКМ, Enter или Пробел/);
      assert.match(palette.swapLabel, /Поменять основной и дополнительный цвета местами/);
      assert.equal(palette.swapRole, '');
      assert.equal(palette.swapChildrenFocusable, false);
      assert.equal(palette.swapButtonCount, 1);
      assert.equal(palette.swapContextMenuPrevented, true);
      assert.equal(palette.swapClickSwapsColors, true);
      assert.equal(palette.presetContextMenuPrevented, true);
      assert.equal(palette.presetRightClickUpdatesSecondary, true);
      assert.equal(palette.paletteSpaceSelectsPrimaryAndShiftSpaceSelectsSecondary, true);
      assert.match(palette.multiplierLabel, /Количество оттенков от базового цвета/i);
      assert.match(palette.multiplierTitle, /Количество оттенков.*включая базовый цвет.*2 × значение − 1 оттенков/i);
      assert.equal(palette.gridLabel, 'Шаг сетки в пикселях');
      assert.match(palette.gridTitle, /между линиями сетки/i);

      await browser.click('[data-act="toggleLayers"]');
      const layer = await browser.evaluate(`(() => {
        const row = document.querySelector('.layerItem');
        const visibility = row?.querySelector('.layerVisibilityToggle');
        const layerRef = state.layers[Number(row?.dataset.layerIndex)];
        layerRef.name = 'Tooltip Test Layer';
        updateLayerList();
        return {
          rowTitle: row?.title || '',
          rowLabel: row?.getAttribute('aria-label') || '',
          rowDescription: row?.getAttribute('aria-description') || '',
          rowShortcuts: row?.getAttribute('aria-keyshortcuts') || '',
          visibilityTitle: visibility?.title || '',
          visibilityLabel: visibility?.getAttribute('aria-label') || '',
          visibilityDescription: visibility?.getAttribute('aria-description') || '',
          visibilityPressed: visibility?.getAttribute('aria-pressed') || '',
          iconTitle: visibility?.querySelector('.material-symbols-outlined')?.getAttribute('title') || null,
        };
      })()`);
      assert.match(layer.rowTitle, /Tooltip Test Layer.*F2.*переименовать/);
      assert.match(layer.rowLabel, /Выбрать слой «Tooltip Test Layer»/);
      assert.match(layer.rowDescription, /ПКМ или F2.*переименовать.*Enter или Пробел/);
      assert.match(layer.rowShortcuts, /ArrowUp.*ArrowDown.*Enter.*Space.*F2/);
      assert.equal(layer.visibilityTitle, 'Скрыть слой «Tooltip Test Layer»');
      assert.equal(layer.visibilityLabel, 'Видимость слоя «Tooltip Test Layer»');
      assert.match(layer.visibilityDescription, /нажмите, чтобы скрыть/i);
      assert.equal(layer.visibilityPressed, 'true');
      assert.equal(layer.iconTitle, null);

      await browser.evaluate(`(() => { setTool('text'); buildExtra(); const panel = document.querySelector('#fontsPanel'); panel.replaceChildren(); renderFontOptions(panel, ['Arial']); })()`);
      const font = await browser.evaluate(`(() => ({
        label: document.querySelector('#fontSelect')?.getAttribute('aria-label') || '',
        title: document.querySelector('#fontSelect')?.title || '',
        shortcuts: document.querySelector('#fontSelect')?.getAttribute('aria-keyshortcuts') || '',
        sizeTitle: document.querySelector('#extraGroup input[type="number"]')?.title || '',
        optionTitle: document.querySelector('.fontItem')?.title || '',
        optionDescription: document.querySelector('.fontItem')?.getAttribute('aria-description') || '',
        optionShortcuts: document.querySelector('.fontItem')?.getAttribute('aria-keyshortcuts') || '',
      }))()`);
      assert.match(font.label, /^Шрифт текста:/);
      assert.match(font.title, /выбрать другой шрифт/i);
      assert.match(font.shortcuts, /Enter.*Space.*Escape/);
      assert.match(font.sizeTitle, /Размер шрифта в пикселях/i);
      assert.match(font.optionTitle, /системный шрифт Arial.*стрелки.*Enter или Пробел/i);
      assert.match(font.optionDescription, /Стрелки вверх\/вниз.*Enter или Пробел/i);
      assert.match(font.optionShortcuts, /ArrowUp.*ArrowDown.*Enter.*Space/);

      const retry = await browser.evaluate(`(() => {
        const panel = document.querySelector('#fontsPanel');
        panel.classList.add('open');
        addFontRetryButton(panel, document.querySelector('#fontSelect'));
        const button = panel.querySelector('.fontRetry');
        return { title: button.title, label: button.getAttribute('aria-label') };
      })()`);
      assert.equal(retry.title, 'Повторно запросить доступ к системным шрифтам');
      assert.equal(retry.label, retry.title);
    },
  },
  {
    freshPage: true,
    name: 'dynamic tool parameter fields expose descriptive accessible names',
    run: async browser => {
      const cases = [
        { tool: 'stylus', selector: '#extraGroup input.field', role: 'spinbutton', name: 'Размер кисти в пикселях' },
        { tool: 'text', selector: '#extraGroup input.field', role: 'spinbutton', name: 'Размер шрифта в пикселях' },
        { tool: 'wand', selector: '#sensField', role: 'slider', name: 'Чувствительность волшебной палочки' },
        { tool: 'colors', selector: '#sensField', role: 'slider', name: 'Чувствительность заливки' },
      ];

      for (const testCase of cases) {
        await browser.evaluate(`(() => {
          state.tool = ${JSON.stringify(testCase.tool)};
          buildExtra();
        })()`);

        const node = await getAccessibilityNode(browser, testCase.selector);
        assert.equal(node.role?.value, testCase.role, `${testCase.tool} parameter must expose the expected control role.`);
        assert.equal(node.name?.value, testCase.name, `${testCase.tool} parameter must expose a descriptive accessible name.`);
        assert.equal(node.ignored, false, `${testCase.tool} parameter must remain exposed in the accessibility tree.`);
      }
    },
  },
  {
    freshPage: true,
    name: 'palette uses one roving tab stop, retains accessible selection state and alpha previews without visual markers',
    run: async browser => {
      await browser.click('[data-act="togglePalette"]');
      const initial = await browser.evaluate(`(() => ({
        tabStopCount: document.querySelectorAll('#paletteRight .pBlock[tabindex="0"]').length,
        tabStopRow: document.querySelector('#paletteRight .pBlock[tabindex="0"]')?.closest('.pRow')?.dataset.rowIndex,
        tabStopIndex: document.querySelector('#paletteRight .pBlock[tabindex="0"]')?.dataset.colorIndex,
        checker: getComputedStyle(document.querySelector('#swPri')).backgroundImage,
        preview: getComputedStyle(document.querySelector('#swPri'), '::after').backgroundColor,
        channelTitles: ['prInput','pgInput','pbInput','paInput','phexInput'].map(id => document.getElementById(id).title),
        hexPlaceholder: document.querySelector('#phexInput').placeholder,
      }))()`);
      assert.equal(initial.tabStopCount, 1);
      assert.equal(initial.tabStopRow, '0');
      assert.equal(initial.tabStopIndex, '0');
      assert.match(initial.checker, /conic-gradient/i);
      assert.match(initial.preview, /rgb\(255, 255, 255\)/);
      assert.match(initial.channelTitles[0], /Красный.*0 до 255/i);
      assert.match(initial.channelTitles[1], /Зелёный.*0 до 255/i);
      assert.match(initial.channelTitles[2], /Синий.*0 до 255/i);
      assert.match(initial.channelTitles[3], /Прозрачность.*0.*полностью прозрачно.*255.*непрозрачно/i);
      assert.match(initial.channelTitles[4], /RRGGBB.*Alpha/i);
      assert.equal(initial.hexPlaceholder, 'RRGGBB');

      const selected = await browser.evaluate(`(() => {
        const blocks = [...document.querySelectorAll('#paletteRight .pRow[data-row-index="0"] .pBlock')];
        const a = blocks.find(block => block.dataset.colorIndex === '0');
        const b = blocks.find(block => block.dataset.colorIndex === '1');
        const rgbA = a.dataset.rgb.split(',').map(Number);
        const rgbB = b.dataset.rgb.split(',').map(Number);
        setPrimary([...rgbA, 255]);
        setSecondary([...rgbB, 255]);
        const first = {
          primary: a.dataset.primarySelected,
          secondary: a.dataset.secondarySelected,
          pressed: a.getAttribute('aria-pressed'),
          markerCount: a.querySelectorAll('.paletteSelectionMarker').length,
          description: a.getAttribute('aria-description'),
        };
        const second = {
          primary: b.dataset.primarySelected,
          secondary: b.dataset.secondarySelected,
          pressed: b.getAttribute('aria-pressed'),
          markerCount: b.querySelectorAll('.paletteSelectionMarker').length,
        };
        setSecondary([...rgbA, 255]);
        const both = {
          pressed: a.getAttribute('aria-pressed'),
          markerCount: a.querySelectorAll('.paletteSelectionMarker').length,
          description: a.getAttribute('aria-description'),
        };
        setPrimary([...rgbA, 64]);
        const translucent = {
          preview: getComputedStyle(document.querySelector('#swPri'), '::after').backgroundColor,
          primarySelected: a.dataset.primarySelected,
          pressed: a.getAttribute('aria-pressed'),
        };
        return { first, second, both, translucent };
      })()`);
      assert.deepEqual(selected.first, {
        primary: 'true', secondary: 'false', pressed: 'true', markerCount: 0,
        description: 'Стрелки перемещают выбор по палитре. ЛКМ — основной цвет; ПКМ — вторичный. Enter или Пробел — основной; Shift+Enter или Shift+Пробел — вторичный. Текущий основной цвет.',
      });
      assert.deepEqual(selected.second, {
        primary: 'false', secondary: 'true', pressed: 'true', markerCount: 0,
      });
      assert.deepEqual(selected.both, {
        pressed: 'true', markerCount: 0,
        description: 'Стрелки перемещают выбор по палитре. ЛКМ — основной цвет; ПКМ — вторичный. Enter или Пробел — основной; Shift+Enter или Shift+Пробел — вторичный. Текущий основной и дополнительный цвет.',
      });
      assert.match(selected.translucent.preview, /rgba\(.*0\.25\)/);
      assert.equal(selected.translucent.primarySelected, 'false');
      assert.equal(selected.translucent.pressed, 'true');
    },
  },
  {
    freshPage: true,
    name: 'palette numeric channels defer invalid values and normalize them when editing finishes',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        document.querySelector('#palettePanel').classList.add('open');
        setPrimary([10, 20, 30, 255]);
        const red = document.querySelector('#prInput');
        red.focus();
        red.value = '300';
        red.dispatchEvent(new Event('input', { bubbles: true }));
        const overflow = {
          color: state.primary.slice(),
          field: red.value,
          invalid: red.getAttribute('aria-invalid'),
        };
        red.blur();
        const normalizedOverflow = {
          color: state.primary.slice(), field: red.value,
          invalid: red.getAttribute('aria-invalid'),
        };
        red.focus();
        red.value = '12.5';
        red.dispatchEvent(new Event('input', { bubbles: true }));
        const fractional = { color: state.primary.slice(), field: red.value, invalid: red.getAttribute('aria-invalid') };
        red.blur();
        const normalizedFraction = { color: state.primary.slice(), field: red.value, invalid: red.getAttribute('aria-invalid') };
        const alpha = document.querySelector('#paInput');
        alpha.focus();
        alpha.value = '-4';
        alpha.dispatchEvent(new Event('input', { bubbles: true }));
        const invalidAlpha = { color: state.primary.slice(), field: alpha.value, invalid: alpha.getAttribute('aria-invalid') };
        alpha.blur();
        const normalizedAlpha = { color: state.primary.slice(), field: alpha.value, invalid: alpha.getAttribute('aria-invalid') };
        setPrimary([10, 20, 30, 255]);
        red.focus();
        red.value = '300';
        red.dispatchEvent(new Event('input', { bubbles: true }));
        setPrimary([0, 0, 0, 255]);
        const externalSelection = {
          color: state.primary.slice(), field: red.value, invalid: red.getAttribute('aria-invalid'), active: document.activeElement === red,
        };
        red.blur();
        const afterExternalSelectionBlur = { color: state.primary.slice(), field: red.value, invalid: red.getAttribute('aria-invalid') };
        return { overflow, normalizedOverflow, fractional, normalizedFraction, invalidAlpha, normalizedAlpha, externalSelection, afterExternalSelectionBlur };
      })()`);
      assert.deepEqual(result.overflow, { color: [10, 20, 30, 255], field: '300', invalid: 'true' });
      assert.deepEqual(result.normalizedOverflow, { color: [255, 20, 30, 255], field: '255', invalid: null });
      assert.deepEqual(result.fractional, { color: [255, 20, 30, 255], field: '12.5', invalid: 'true' });
      assert.deepEqual(result.normalizedFraction, { color: [12, 20, 30, 255], field: '12', invalid: null });
      assert.deepEqual(result.invalidAlpha, { color: [12, 20, 30, 255], field: '-4', invalid: 'true' });
      assert.deepEqual(result.normalizedAlpha, { color: [12, 20, 30, 0], field: '0', invalid: null });
      assert.deepEqual(result.externalSelection, { color: [0, 0, 0, 255], field: '0', invalid: null, active: true });
      assert.deepEqual(result.afterExternalSelectionBlur, { color: [0, 0, 0, 255], field: '0', invalid: null });
    },
  },
  {
    freshPage: true,
    name: 'palette HEX input accepts strict RGB syntax without coercing invalid values or changing alpha',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const input = document.querySelector('#phexInput');
        const alpha = document.querySelector('#paInput');
        document.querySelector('#palettePanel').classList.add('open');
        setPrimary([1, 2, 3, 77]);
        const maximumLength = input.maxLength;
        input.focus();
        const partial = [];
        for (const value of ['A', 'A1', 'A1B', 'A1B2', 'A1B2C']) {
          input.value = value;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          partial.push({ value: input.value, color: state.primary.slice(), invalid: input.getAttribute('aria-invalid') });
        }
        input.value = 'a1b2c3';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const validWithoutPrefix = { value: input.value, color: state.primary.slice(), invalid: input.getAttribute('aria-invalid') };
        input.value = '#d4e5f6';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const validWithPrefix = { value: input.value, color: state.primary.slice(), invalid: input.getAttribute('aria-invalid') };
        const invalidValues = ['rgba(255,0,0,1)', '0xFF0000', 'FF0000AA', '#FF0000#', '##FF0000', '12345', 'GG0000', ' #FF0000 '];
        const invalid = invalidValues.map(value => {
          input.value = value;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return { value: input.value, color: state.primary.slice(), invalid: input.getAttribute('aria-invalid') };
        });
        alpha.focus();
        alpha.value = '180';
        alpha.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
        input.value = '0A141E';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const validAfterAlphaChange = { value: input.value, color: state.primary.slice(), invalid: input.getAttribute('aria-invalid') };
        input.value = 'rgba(255,0,0,1)';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const invalidBeforeBlur = { value: input.value, color: state.primary.slice(), invalid: input.getAttribute('aria-invalid') };
        alpha.focus();
        const restoredAfterBlur = { value: input.value, color: state.primary.slice(), invalid: input.getAttribute('aria-invalid') };
        input.focus();
        input.value = 'rgba(255,0,0,1)';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        setPrimary([9, 8, 7, state.primary[3]]);
        const clearedByExternalColor = { value: input.value, color: state.primary.slice(), invalid: input.getAttribute('aria-invalid') };
        return { maximumLength, partial, validWithoutPrefix, validWithPrefix, invalidValues, invalid, validAfterAlphaChange, invalidBeforeBlur, restoredAfterBlur, clearedByExternalColor };
      })()`);
      assert.equal(result.maximumLength, 7);
      assert.equal(result.partial.length, 5);
      for (const item of result.partial) {
        assert.deepEqual(item.color, [1, 2, 3, 77]);
        assert.equal(item.invalid, 'true');
      }
      assert.deepEqual(result.validWithoutPrefix, { value: 'A1B2C3', color: [161, 178, 195, 77], invalid: null });
      assert.deepEqual(result.validWithPrefix, { value: '#D4E5F6', color: [212, 229, 246, 77], invalid: null });
      assert.deepEqual(result.invalidValues, ['rgba(255,0,0,1)', '0xFF0000', 'FF0000AA', '#FF0000#', '##FF0000', '12345', 'GG0000', ' #FF0000 ']);
      assert.equal(result.invalid.length, result.invalidValues.length);
      for (let index = 0; index < result.invalid.length; index++) {
        assert.equal(result.invalid[index].value, result.invalidValues[index]);
        assert.deepEqual(result.invalid[index].color, [212, 229, 246, 77]);
        assert.equal(result.invalid[index].invalid, 'true');
      }
      assert.deepEqual(result.validAfterAlphaChange, { value: '0A141E', color: [10, 20, 30, 180], invalid: null });
      assert.deepEqual(result.invalidBeforeBlur, { value: 'rgba(255,0,0,1)', color: [10, 20, 30, 180], invalid: 'true' });
      assert.deepEqual(result.restoredAfterBlur, { value: '0A141E', color: [10, 20, 30, 180], invalid: null });
      assert.deepEqual(result.clearedByExternalColor, { value: '090807', color: [9, 8, 7, 180], invalid: null });
    },
  },
  {
    freshPage: true,
    name: 'palette mouse interactions preserve active text editing focus content and history',
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(320, 220, '00000000');
        window.__paletteOriginalState = {
          tool: state.tool,
          primary: state.primary.slice(),
          secondary: state.secondary.slice(),
          multiplier: state.multiplier,
          paletteOpen: document.querySelector('#palettePanel').classList.contains('open'),
          view: { ...state.view },
        };
        state.view = { x: 160, y: 120, scale: 1 };
        setTool('text');
        createTextField(28, 32, 'primary');
        const field = state.textField;
        field.el.textContent = 'Palette text';
        field.el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'Palette text' }));
        field.el.focus();
        const range = document.createRange();
        range.setStart(field.el.firstChild, 5);
        range.collapse(true);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        buildPalette();
        window.__paletteTextField = field;
        window.__paletteHistoryState = { length: state.history.length, index: state.historyIndex };
        window.__paletteTextState = () => {
          const current = window.__paletteTextField;
          const activeSelection = window.getSelection();
          return {
            fieldRetained: state.textField === current && current.el.isConnected,
            focused: document.activeElement === current.el,
            text: getTextFieldText(current),
            anchorOffset: activeSelection?.anchorNode === current.el.firstChild ? activeSelection.anchorOffset : null,
            focusOffset: activeSelection?.focusNode === current.el.firstChild ? activeSelection.focusOffset : null,
            historyLength: state.history.length,
            historyIndex: state.historyIndex,
            expectedHistoryLength: window.__paletteHistoryState.length,
            expectedHistoryIndex: window.__paletteHistoryState.index,
          };
        };
      })()`);

      await browser.click('[data-act="togglePalette"]');
      let stateAfter = await browser.evaluate('window.__paletteTextState()');
      assert.equal(stateAfter.fieldRetained, true);
      assert.equal(stateAfter.focused, true);
      assert.equal(stateAfter.text, 'Palette text');
      assert.equal(stateAfter.anchorOffset, 5);
      assert.equal(stateAfter.focusOffset, 5);
      assert.equal(stateAfter.historyLength, stateAfter.expectedHistoryLength);
      assert.equal(stateAfter.historyIndex, stateAfter.expectedHistoryIndex);

      await browser.click('#paletteRight .pBlock[data-color-index="0"]');
      stateAfter = await browser.evaluate(`(() => ({ ...window.__paletteTextState(), textColor: state.textField?.color.slice(), primary: state.primary.slice() }))()`);
      assert.equal(stateAfter.fieldRetained, true);
      assert.equal(stateAfter.focused, true);
      assert.deepEqual(stateAfter.textColor, stateAfter.primary);
      assert.equal(stateAfter.anchorOffset, 5);
      assert.equal(stateAfter.historyLength, stateAfter.expectedHistoryLength);
      assert.equal(stateAfter.historyIndex, stateAfter.expectedHistoryIndex);

      await browser.evaluate(`(() => {
        const field = state.textField;
        field.colorSource = 'secondary';
        field.color = state.secondary.slice();
        applyTextFieldDOM(field);
      })()`);
      const secondaryPoint = await browser.elementPoint('#paletteRight .pBlock[data-color-index="1"]');
      await browser.mouseClick(secondaryPoint.x, secondaryPoint.y, { button: 'right' });
      stateAfter = await browser.evaluate(`(() => ({ ...window.__paletteTextState(), textColor: state.textField?.color.slice(), secondary: state.secondary.slice() }))()`);
      assert.equal(stateAfter.fieldRetained, true);
      assert.equal(stateAfter.focused, true);
      assert.deepEqual(stateAfter.textColor, stateAfter.secondary, 'choosing the secondary color must update a secondary-sourced text field');
      assert.equal(stateAfter.historyLength, stateAfter.expectedHistoryLength);
      assert.equal(stateAfter.historyIndex, stateAfter.expectedHistoryIndex);

      await browser.click('.swatchSmall[data-color="000000FF"]');
      stateAfter = await browser.evaluate(`(() => ({ ...window.__paletteTextState(), primary: state.primary.slice(), secondary: state.secondary.slice(), textColor: state.textField?.color.slice() }))()`);
      assert.equal(stateAfter.fieldRetained, true);
      assert.equal(stateAfter.focused, true);
      assert.deepEqual(stateAfter.primary, [0, 0, 0, 255]);
      assert.deepEqual(stateAfter.textColor, stateAfter.secondary);
      assert.equal(stateAfter.anchorOffset, 5);
      assert.equal(stateAfter.historyLength, stateAfter.expectedHistoryLength);
      assert.equal(stateAfter.historyIndex, stateAfter.expectedHistoryIndex);

      await browser.evaluate(`(() => {
        const field = state.textField;
        field.colorSource = 'primary';
        field.color = state.primary.slice();
        applyTextFieldDOM(field);
      })()`);
      const whitePoint = await browser.elementPoint('.swatchSmall[data-color="FFFFFFFF"]');
      await browser.mouseClick(whitePoint.x, whitePoint.y, { button: 'right' });
      stateAfter = await browser.evaluate(`(() => ({ ...window.__paletteTextState(), primary: state.primary.slice(), secondary: state.secondary.slice(), textColor: state.textField?.color.slice() }))()`);
      assert.equal(stateAfter.fieldRetained, true);
      assert.equal(stateAfter.focused, true);
      assert.deepEqual(stateAfter.secondary, [255, 255, 255, 255]);
      assert.deepEqual(stateAfter.textColor, stateAfter.primary);
      assert.equal(stateAfter.anchorOffset, 5);
      assert.equal(stateAfter.historyLength, stateAfter.expectedHistoryLength);
      assert.equal(stateAfter.historyIndex, stateAfter.expectedHistoryIndex);

      await browser.evaluate(`(() => {
        const field = state.textField;
        field.colorSource = 'secondary';
        field.color = state.secondary.slice();
        applyTextFieldDOM(field);
      })()`);
      await browser.click('#swapColors');
      stateAfter = await browser.evaluate(`(() => ({ ...window.__paletteTextState(), primary: state.primary.slice(), secondary: state.secondary.slice(), textColor: state.textField?.color.slice() }))()`);
      assert.equal(stateAfter.fieldRetained, true);
      assert.equal(stateAfter.focused, true);
      assert.deepEqual(stateAfter.textColor, stateAfter.secondary);
      assert.equal(stateAfter.anchorOffset, 5);
      assert.equal(stateAfter.historyLength, stateAfter.expectedHistoryLength);
      assert.equal(stateAfter.historyIndex, stateAfter.expectedHistoryIndex);

      await browser.evaluate(`(() => {
        const field = state.textField;
        field.colorSource = 'primary';
        field.color = state.primary.slice();
        applyTextFieldDOM(field);
        field.el.focus();
        const range = document.createRange();
        range.setStart(field.el.firstChild, 5);
        range.collapse(true);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      })()`);
      await browser.click('[data-act="togglePalette"]');
      stateAfter = await browser.evaluate('window.__paletteTextState()');
      assert.equal(stateAfter.fieldRetained, true);
      assert.equal(stateAfter.focused, true);
      assert.equal(stateAfter.anchorOffset, 5);
      assert.equal(stateAfter.historyLength, stateAfter.expectedHistoryLength);
      assert.equal(stateAfter.historyIndex, stateAfter.expectedHistoryIndex);

      await browser.click('[data-act="togglePalette"]');
      stateAfter = await browser.evaluate('window.__paletteTextState()');
      assert.equal(stateAfter.fieldRetained, true);
      assert.equal(stateAfter.focused, true);
      assert.equal(stateAfter.anchorOffset, 5);

      await browser.click('#multiplierInput');
      await browser.evaluate(`(() => {
        const input = document.querySelector('#multiplierInput');
        input.value = '5';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      stateAfter = await browser.evaluate(`(() => ({ ...window.__paletteTextState(), multiplier: state.multiplier }))()`);
      assert.equal(stateAfter.fieldRetained, true);
      assert.equal(stateAfter.text, 'Palette text');
      assert.equal(stateAfter.multiplier, 5);
      assert.equal(stateAfter.historyLength, stateAfter.expectedHistoryLength);
      assert.equal(stateAfter.historyIndex, stateAfter.expectedHistoryIndex);

      const channelUpdates = [
        ['#prInput', '101', [101, 255, 255, 255]],
        ['#pgInput', '102', [101, 102, 255, 255]],
        ['#pbInput', '103', [101, 102, 103, 255]],
        ['#paInput', '180', [101, 102, 103, 180]],
      ];
      for (const [selector, value, expected] of channelUpdates) {
        await browser.click(selector);
        await browser.evaluate(`(() => {
          const input = document.querySelector(${JSON.stringify(selector)});
          input.value = ${JSON.stringify(value)};
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        const current = await browser.evaluate(`(() => ({
          fieldRetained: state.textField === window.__paletteTextField && window.__paletteTextField.el.isConnected,
          text: getTextFieldText(window.__paletteTextField),
          primary: state.primary.slice(),
          textColor: state.textField?.color.slice(),
          historyLength: state.history.length,
          historyIndex: state.historyIndex,
        }))()`);
        assert.equal(current.fieldRetained, true, `${selector} must not commit the text field`);
        assert.equal(current.text, 'Palette text');
        assert.deepEqual(current.primary, expected);
        assert.deepEqual(current.textColor, expected);
        assert.equal(current.historyLength, stateAfter.expectedHistoryLength);
        assert.equal(current.historyIndex, stateAfter.expectedHistoryIndex);
      }

      await browser.click('#phexInput');
      await browser.evaluate(`(() => {
        const input = document.querySelector('#phexInput');
        input.value = '1A2B3C';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      const hexState = await browser.evaluate(`(() => ({
        fieldRetained: state.textField === window.__paletteTextField && window.__paletteTextField.el.isConnected,
        primary: state.primary.slice(),
        textColor: state.textField?.color.slice(),
        historyLength: state.history.length,
        historyIndex: state.historyIndex,
        expectedHistoryLength: window.__paletteHistoryState.length,
        expectedHistoryIndex: window.__paletteHistoryState.index,
      }))()`);
      assert.equal(hexState.fieldRetained, true);
      assert.deepEqual(hexState.primary, [26, 43, 60, 180]);
      assert.deepEqual(hexState.textColor, hexState.primary);
      assert.equal(hexState.historyLength, hexState.expectedHistoryLength);
      assert.equal(hexState.historyIndex, hexState.expectedHistoryIndex);

      await browser.evaluate(`document.querySelector('#paletteRight .pBlock[data-color-index="0"]')?.focus()`);
      await browser.press('Enter', 'Enter', 13);
      const keyboardState = await browser.evaluate(`(() => ({
        fieldRetained: state.textField === window.__paletteTextField && window.__paletteTextField.el.isConnected,
        text: getTextFieldText(window.__paletteTextField),
        historyLength: state.history.length,
        historyIndex: state.historyIndex,
        expectedHistoryLength: window.__paletteHistoryState.length,
        expectedHistoryIndex: window.__paletteHistoryState.index,
      }))()`);
      assert.equal(keyboardState.fieldRetained, true);
      assert.equal(keyboardState.text, 'Palette text');
      assert.equal(keyboardState.historyLength, keyboardState.expectedHistoryLength);
      assert.equal(keyboardState.historyIndex, keyboardState.expectedHistoryIndex);

      await browser.evaluate(`(() => {
        if (state.textField) rasterizeTextField(state.textField, true);
        const original = window.__paletteOriginalState;
        state.multiplier = original.multiplier;
        document.querySelector('#multiplierInput').value = String(original.multiplier);
        buildPalette();
        state.primary = original.primary.slice();
        state.secondary = original.secondary.slice();
        updateSwatches();
        document.querySelector('#palettePanel').classList.toggle('open', original.paletteOpen);
        const paletteButton = document.querySelector('[data-act="togglePalette"]');
        paletteButton.classList.toggle('active', original.paletteOpen);
        paletteButton.setAttribute('aria-pressed', String(original.paletteOpen));
        state.view = original.view;
        if (original.tool) setTool(original.tool);
        delete window.__paletteTextField;
        delete window.__paletteHistoryState;
        delete window.__paletteTextState;
        delete window.__paletteOriginalState;
      })()`);
    },
  },
  {
    freshPage: true,
    name: 'fill and wand sensitivity controls explain channel comparison and wand selection modifiers',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        state.tool = 'wand';
        buildExtra();
        const wand = document.querySelector('#toolsGroup [data-tool="wand"]');
        const wandTooltip = wand?.title || '';
        const wandSlider = document.querySelector('#sensField');
        const wandDescription = wandSlider?.getAttribute('aria-description') || '';
        const wandTitle = wandSlider?.title || '';
        state.tool = 'colors';
        buildExtra();
        const fillSlider = document.querySelector('#sensField');
        return {
          wandTooltip,
          wandDescription,
          wandTitle,
          fillDescription: fillSlider?.getAttribute('aria-description') || '',
          fillTitle: fillSlider?.title || '',
        };
      })()`);

      assert.match(result.wandTooltip, /Shift.*добавить.*Alt.*вычесть.*Ctrl\/Cmd.*пересечь/i);
      assert.match(result.wandTooltip, /активного слоя/i);
      assert.match(result.wandDescription, /R, G, B и Alpha.*отдельно/i);
      assert.match(result.wandDescription, /полностью прозрачные пиксели/i);
      assert.match(result.wandDescription, /Ctrl\/Cmd.*пересечь/i);
      assert.match(result.wandTitle, /Стрелки.*изменение на 1.*PageUp\/PageDown.*Home\/End/i);
      assert.match(result.fillDescription, /R, G, B и Alpha.*отдельно/i);
      assert.doesNotMatch(result.fillDescription, /волшебная палочка/i);
      assert.match(result.fillTitle, /0–255/);
    },
  },
  {
    freshPage: true,
    name: 'text editor and resize handles expose descriptive multiline and keyboard accessibility semantics',
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(240, 160, '00000000');
        state.view = { x: 180, y: 130, scale: 1 };
        setTool('text');
        createTextField(24, 24, 'primary');
      })()`);

      const editor = await getAccessibilityNode(browser, '.tfOverlay');
      assert.equal(editor.role?.value, 'textbox');
      assert.equal(editor.name?.value, 'Текстовое поле');
      assert.equal(editor.ignored, false);
      assert.equal(accessibilityProperty(editor, 'multiline'), true);

      const controls = await browser.evaluate(`(() => {
        const editor = document.querySelector('.tfOverlay');
        return {
          editor: {
            contentEditable: editor.contentEditable,
            tabIndex: editor.tabIndex,
            multiline: editor.getAttribute('aria-multiline'),
            description: editor.getAttribute('aria-description'),
            shortcuts: editor.getAttribute('aria-keyshortcuts'),
          },
          handles: [...document.querySelectorAll('.tfHandle')].map(handle => ({
            name: handle.dataset.tfHandle,
            label: handle.getAttribute('aria-label'),
            description: handle.getAttribute('aria-description'),
            shortcuts: handle.getAttribute('aria-keyshortcuts'),
            role: handle.getAttribute('role'),
            tabIndex: handle.tabIndex,
          })),
        };
      })()`);
      assert.equal(controls.editor.contentEditable, 'plaintext-only');
      assert.equal(controls.editor.tabIndex, 0);
      assert.equal(controls.editor.multiline, 'true');
      assert.match(controls.editor.description, /Shift\+Enter/);
      assert.equal(controls.handles.length, 8);
      await browser.evaluate('state.textField.el.focus()');
      await browser.press('Tab', 'Tab', 9);
      assert.equal(await browser.evaluate('document.activeElement.dataset.tfHandle'), 'nw',
        'Tab from the editor must focus the first resize handle.');
      await browser.press('Tab', 'Tab', 9);
      assert.equal(await browser.evaluate('document.activeElement.dataset.tfHandle'), 'n',
        'Resize handles must follow a predictable keyboard tab order.');
      for (const handle of controls.handles) {
        assert.equal(handle.role, 'button');
        assert.ok(handle.label?.includes('маркер изменения размера'));
        assert.ok(handle.description?.includes('Shift и стрелка перемещают поле'));
        assert.ok(handle.description?.includes('Ctrl/Cmd и стрелка'));
        assert.ok(handle.shortcuts?.includes('Meta+ArrowRight'));
        assert.ok(handle.shortcuts?.includes('Alt+ArrowRight'));
        assert.equal(handle.tabIndex, 0, `${handle.name} handle must be keyboard reachable.`);

        const node = await getAccessibilityNode(browser, `.tfHandle[data-tf-handle="${handle.name}"]`);
        assert.equal(node.role?.value, 'button');
        assert.equal(node.name?.value, handle.label);
        assert.equal(node.ignored, false);
      }
    },
  },
  {
    freshPage: true,
    name: 'text field resize handles support keyboard resizing moving rotation and returning focus to the editor',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(320, 220, '00000000');
        state.view = { x: 180, y: 130, scale: 1 };
        setTool('text');
        createTextField(30, 30, 'primary');
        const tf = state.textField;
        tf.el.textContent = 'Keyboard geometry';
        handleTextFieldInput(tf);
        const east = tf.handles.e;
        const send = (key, modifiers = {}) => {
          const event = new KeyboardEvent('keydown', {
            key,
            bubbles: true,
            cancelable: true,
            ...modifiers,
          });
          east.dispatchEvent(event);
          return event.defaultPrevented;
        };
        const initial = { x: tf.canvasX, y: tf.canvasY, w: tf.canvasW, h: tf.canvasH, rotation: tf.rotation };
        east.focus();
        const focusedHandle = document.activeElement === east;
        const resizePrevented = send('ArrowRight');
        const afterResize = { x: tf.canvasX, y: tf.canvasY, w: tf.canvasW, h: tf.canvasH };
        const movePrevented = send('ArrowDown', { shiftKey: true });
        const afterMove = { x: tf.canvasX, y: tf.canvasY, w: tf.canvasW, h: tf.canvasH };
        const rotatePrevented = send('ArrowRight', { altKey: true });
        const afterRotate = tf.rotation;
        const rotateCoarsePrevented = send('ArrowDown', { altKey: true, shiftKey: true });
        const afterCoarseRotate = tf.rotation;
        tf.rotation = 90;
        applyTextFieldDOM(tf);
        const rotatedResizePrevented = send('ArrowDown');
        const afterRotatedResize = tf.canvasW;
        const enterPrevented = send('Enter');
        return {
          initial,
          focusedHandle,
          resizePrevented,
          afterResize,
          movePrevented,
          afterMove,
          rotatePrevented,
          afterRotate,
          rotateCoarsePrevented,
          afterCoarseRotate,
          rotatedResizePrevented,
          afterRotatedResize,
          enterPrevented,
          focusReturnedToEditor: document.activeElement === tf.el,
        };
      })()`);

      assert.equal(result.focusedHandle, true);
      assert.equal(result.resizePrevented, true);
      assert.equal(result.afterResize.w, result.initial.w + 1);
      assert.equal(result.afterResize.h, result.initial.h);
      assert.equal(result.movePrevented, true);
      assert.equal(result.afterMove.x, result.afterResize.x);
      assert.equal(result.afterMove.y, result.afterResize.y + 1);
      assert.equal(result.afterMove.w, result.afterResize.w);
      assert.equal(result.rotatePrevented, true);
      assert.equal(result.afterRotate, 1);
      assert.equal(result.rotateCoarsePrevented, true);
      assert.equal(result.afterCoarseRotate, 16);
      assert.equal(result.rotatedResizePrevented, true);
      assert.equal(result.afterRotatedResize, result.afterResize.w + 1,
        'A rotated east handle must still resize along the text field local horizontal axis.');
      assert.equal(result.enterPrevented, true);
      assert.equal(result.focusReturnedToEditor, true);
    },
  },
  {
    freshPage: true,
    name: 'zoom input keeps an accessible name while hidden and during real zoom editing',
    run: async browser => {
      const initial = await browser.evaluate(`({
        label: document.querySelector('#zoomInput').getAttribute('aria-label'),
        display: document.querySelector('#zoomInput').style.display,
        scale: state.view.scale,
      })`);
      assert.equal(initial.label, 'Масштаб холста в процентах');
      assert.equal(initial.display, 'none');

      await browser.click('#zoomDisplay');
      await browser.waitFor(`document.querySelector('#zoomInput').style.display !== 'none' && document.activeElement === document.querySelector('#zoomInput')`);

      const zoom = await getAccessibilityNode(browser, '#zoomInput');
      assert.equal(zoom.role?.value, 'spinbutton');
      assert.equal(zoom.name?.value, 'Масштаб холста в процентах');
      assert.equal(zoom.ignored, false);

      await browser.evaluate(`document.querySelector('#zoomInput').value = '125'`);
      await browser.press('Enter', 'Enter', 13);
      const applied = await browser.evaluate(`({
        scale: state.view.scale,
        inputDisplay: document.querySelector('#zoomInput').style.display,
        displayVisible: document.querySelector('#zoomDisplay').style.display !== 'none',
      })`);
      assert.equal(applied.scale, 1.25);
      assert.equal(applied.inputDisplay, 'none');
      assert.equal(applied.displayVisible, true);

      await browser.click('#zoomDisplay');
      await browser.waitFor(`document.querySelector('#zoomInput').style.display !== 'none' && document.activeElement === document.querySelector('#zoomInput')`);
      await browser.evaluate(`document.querySelector('#zoomInput').value = '200'`);
      await browser.press('Escape', 'Escape', 27);
      const cancelled = await browser.evaluate(`({
        scale: state.view.scale,
        inputDisplay: document.querySelector('#zoomInput').style.display,
        displayVisible: document.querySelector('#zoomDisplay').style.display !== 'none',
      })`);
      assert.equal(cancelled.scale, 1.25);
      assert.equal(cancelled.inputDisplay, 'none');
      assert.equal(cancelled.displayVisible, true);
    },
  },

  {
    freshPage: true,
    name: 'toolbar commands and dynamically generated tool controls expose button names and states in the accessibility tree',
    run: async browser => {
      const buttons = await browser.evaluate(`([...document.querySelectorAll('#topPanel .btn')]).map(element => ({
        selector: element.dataset.act || element.dataset.tool || 'toolbar button',
        label: element.getAttribute('aria-label'),
        role: element instanceof HTMLButtonElement ? 'button' : element.getAttribute('role'),
        tagName: element.tagName,
        disabled: element.disabled,
        tabIndex: element.tabIndex,
      }))`);
      assert.ok(buttons.length >= 15);
      for (const button of buttons) {
        assert.equal(button.role, 'button', `${button.selector} must expose button semantics.`);
        assert.equal(button.tagName, 'BUTTON', `${button.selector} must use a native button.`);
        assert.ok(button.label?.trim(), `${button.selector} must have a non-empty accessible name.`);
        assert.equal(button.tabIndex, button.disabled ? -1 : 0, `${button.selector} must follow native button tab-order behavior.`);
      }

      const undo = await getAccessibilityNode(browser, '[data-act="undo"]');
      const redo = await getAccessibilityNode(browser, '[data-act="redo"]');
      assert.equal(undo.role?.value, 'button');
      assert.equal(undo.name?.value, 'Отменить последнее действие');
      assert.equal(accessibilityProperty(undo, 'disabled'), true,
        'Undo must be exposed as disabled while the history is at its beginning.');
      assert.equal(accessibilityProperty(redo, 'disabled'), true,
        'Redo must be exposed as disabled while there is no redo entry.');

      await browser.evaluate(`setTool('text'); buildExtra();`);
      await browser.waitFor(`document.querySelector('#extraGroup .btn[aria-label]')?.tagName === 'BUTTON'`);
      const generated = await browser.evaluate(`([...document.querySelectorAll('#extraGroup .btn')]).map(element => ({
        label: element.getAttribute('aria-label'),
        role: element instanceof HTMLButtonElement ? 'button' : element.getAttribute('role'),
        tagName: element.tagName,
        pressed: element.getAttribute('aria-pressed'),
        tabIndex: element.tabIndex,
      }))`);
      assert.ok(generated.length >= 8);
      for (const button of generated) {
        assert.equal(button.role, 'button');
        assert.equal(button.tagName, 'BUTTON');
        assert.ok(button.label?.trim());
        assert.ok(button.tabIndex >= 0);
        assert.ok(['true', 'false'].includes(button.pressed));
      }

      const bold = await getAccessibilityNode(browser, '#extraGroup .btn[aria-label="Полужирный"]');
      assert.equal(bold.role?.value, 'button');
      assert.equal(bold.name?.value, 'Полужирный');
      assert.equal(accessibilityProperty(bold, 'pressed'), 'false');

      const smoothing = await getAccessibilityNode(browser, '#extraGroup .btn:has([data-icon="airwave"])');
      assert.equal(smoothing.role?.value, 'button');
      assert.equal(smoothing.name?.value, 'Сглаживание текста');
      assert.equal(await browser.evaluate(`document.querySelector('#extraGroup .btn:has([data-icon=\"airwave\"])')?.title`), 'Сглаживание текста');
      assert.equal(await browser.evaluate(`document.querySelector('#extraGroup .btn:has([data-icon=\"airwave\"])')?.getAttribute('aria-label')`), 'Сглаживание текста');
    },
  },
  {
    freshPage: true,
    name: 'the currently selected toolbar tool is disabled, cannot be activated again and leaves other tools available',
    run: async browser => {
      await browser.click('[data-tool=stylus]');
      let selected = await browser.evaluate(`(() => {
        const button = document.querySelector('[data-tool=stylus]');
        return {
          tool: state.tool,
          active: button.classList.contains('active'),
          pressed: button.getAttribute('aria-pressed'),
          disabled: button.getAttribute('aria-disabled'),
          tabIndex: button.tabIndex,
          pointerEvents: getComputedStyle(button).pointerEvents,
          cursor: getComputedStyle(button).cursor,
        };
      })()`);
      assert.equal(selected.tool, 'stylus');
      assert.equal(selected.active, true);
      assert.equal(selected.pressed, 'true');
      assert.equal(selected.disabled, 'true');
      assert.equal(selected.tabIndex, -1);
      assert.equal(selected.pointerEvents, 'none');
      assert.equal(selected.cursor, 'default');

      const selectedNode = await getAccessibilityNode(browser, '[data-tool=stylus]');
      assert.equal(selectedNode.role?.value, 'button');
      assert.equal(accessibilityProperty(selectedNode, 'disabled'), true);

      await browser.evaluate(`(() => {
        const button = document.querySelector('[data-tool=stylus]');
        button.focus();
        button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
        button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      })()`);
      await browser.click('[data-tool=stylus]');
      assert.equal(await browser.evaluate('state.tool'), 'stylus', 'the selected tool must ignore pointer and keyboard activation');

      await browser.click('[data-tool=text]');
      const states = await browser.evaluate(`({
        tool: state.tool,
        stylusDisabled: document.querySelector('[data-tool=stylus]').getAttribute('aria-disabled'),
        stylusTabIndex: document.querySelector('[data-tool=stylus]').tabIndex,
        textDisabled: document.querySelector('[data-tool=text]').getAttribute('aria-disabled'),
        textTabIndex: document.querySelector('[data-tool=text]').tabIndex,
      })`);
      assert.equal(states.tool, 'text');
      assert.equal(states.stylusDisabled, 'false');
      assert.equal(states.stylusTabIndex, 0);
      assert.equal(states.textDisabled, 'true');
      assert.equal(states.textTabIndex, -1);
    },
  },
  {
    freshPage: true,
    name: 'palette swatches and layer controls expose named roles, selection and pressed states',
    run: async browser => {
      await browser.click('[data-act="togglePalette"]');
      await browser.waitFor(`document.querySelector('#palettePanel').classList.contains('open')`);
      const palette = await getAccessibilityNode(browser, '#palettePanel');
      assert.equal(palette.role?.value, 'region');
      assert.equal(palette.name?.value, 'Палитра цветов');
      const swatch = await getAccessibilityNode(browser, '#paletteRight .pBlock[data-color-option]');
      assert.equal(swatch.role?.value, 'button');
      assert.match(swatch.name?.value || '', /^Выбрать оттенок RGB \d+, \d+, \d+$/);
      const swapButton = await getAccessibilityNode(browser, '#swapColors');
      assert.equal(swapButton.role?.value, 'button');
      assert.equal(swapButton.name?.value, 'Поменять основной и дополнительный цвета местами');
      const swapStructure = await browser.evaluate(`(() => ({
        buttons: document.querySelectorAll('#palettePanel button').length,
        innerFocusables: [...document.querySelectorAll('#swapColors .swatch')].filter(el => el.tabIndex >= 0 || el.hasAttribute('role')).length,
      }))()`);
      assert.deepEqual(swapStructure, { buttons: 1, innerFocusables: 0 });
      const beforeSwap = await browser.evaluate(`({ primary: state.primary.slice(), secondary: state.secondary.slice() })`);
      await browser.click('#swapColors');
      const afterMouseSwap = await browser.evaluate(`({ primary: state.primary.slice(), secondary: state.secondary.slice() })`);
      assert.deepEqual(afterMouseSwap, { primary: beforeSwap.secondary, secondary: beforeSwap.primary });
      await browser.evaluate(`document.querySelector('#swapColors').focus()`);
      const enterKey = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
      await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', ...enterKey });
      await browser.send('Input.dispatchKeyEvent', { type: 'char', ...enterKey, text: '\r', unmodifiedText: '\r' });
      await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', ...enterKey });
      const afterEnterSwap = await browser.evaluate(`({ primary: state.primary.slice(), secondary: state.secondary.slice() })`);
      assert.deepEqual(afterEnterSwap, beforeSwap);
      await browser.press(' ', 'Space', 32);
      const afterSpaceSwap = await browser.evaluate(`({ primary: state.primary.slice(), secondary: state.secondary.slice() })`);
      assert.deepEqual(afterSpaceSwap, afterMouseSwap);
      const swatchData = await browser.evaluate(`(() => {
        const swatch = document.querySelector('#paletteRight .pBlock[data-color-option]');
        swatch.focus();
        return swatch.dataset.rgb.split(',').map(Number);
      })()`);
      await browser.press('Enter', 'Enter', 13);
      assert.deepEqual(await browser.evaluate('state.primary.slice(0, 3)'), swatchData);

      const preset = await getAccessibilityNode(browser, '.swatchSmall');
      assert.equal(preset.role?.value, 'button');
      assert.match(preset.name?.value || '', /^Выбрать цвет RGB \d+, \d+, \d+$/);

      await browser.click('[data-act="toggleLayers"]');
      await browser.waitFor(`document.querySelector('#layersPanel').classList.contains('open')`);
      const layers = await getAccessibilityNode(browser, '#layersPanel');
      assert.equal(layers.role?.value, 'region');
      assert.equal(layers.name?.value, 'Слои документа');
      const list = await getAccessibilityNode(browser, '#layerList');
      assert.equal(list.role?.value, 'list');
      assert.equal(list.name?.value, 'Слои документа');
      const item = await getAccessibilityNode(browser, '#layerList .layerItem');
      assert.equal(item.role?.value, 'listitem');
      assert.match(item.name?.value || '', /^Выбрать слой .+, активный$/);
      assert.equal(await browser.evaluate(`document.querySelector('#layerList .layerItem').getAttribute('aria-current')`), 'true');
      const visibility = await getAccessibilityNode(browser, '#layerList .layerVisibilityToggle');
      assert.equal(visibility.role?.value, 'button');
      assert.match(visibility.name?.value || '', /^Видимость слоя /);
      assert.equal(accessibilityProperty(visibility, 'pressed'), 'true');

      await browser.click('#layerList .layerVisibilityToggle');
      const hidden = await getAccessibilityNode(browser, '#layerList .layerVisibilityToggle');
      assert.equal(accessibilityProperty(hidden, 'pressed'), 'false');
      assert.match(hidden.name?.value || '', /^Видимость слоя /);
      assert.match(await browser.evaluate(`document.querySelector('#layerList .layerVisibilityToggle').getAttribute('aria-description')`), /Слой скрыт.*показать/i);
      assert.equal(await browser.evaluate(`document.querySelector('#layerList .layerVisibilityToggle').title`), 'Показать слой «Layer 1»');
    },
  },
  {
    freshPage: true,
    name: 'font picker exposes a connected combobox and listbox with selected options',
    run: async browser => {
      await browser.evaluate(`(() => {
        setTool('text');
        buildExtra();
        Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
        Object.defineProperty(window, 'queryLocalFonts', {
          configurable: true,
          value: async () => [{ family: 'Accessible Alpha', style: 'Regular' }, { family: 'Accessible Beta', style: 'Regular' }],
        });
      })()`);
      const anchor = await getAccessibilityNode(browser, '#fontSelect');
      assert.equal(anchor.role?.value, 'combobox');
      assert.ok(anchor.name?.value?.trim());
      assert.equal(await browser.evaluate(`document.querySelector('#fontSelect').getAttribute('aria-controls')`), 'fontsPanel');
      assert.equal(await browser.evaluate(`document.querySelector('#fontSelect').getAttribute('aria-expanded')`), 'false');

      await browser.evaluate(`toggleFontsPanel(document.querySelector('#fontSelect'))`);
      await browser.waitFor(`document.querySelector('#fontsPanel .fontItem') !== null`);
      const openAnchor = await getAccessibilityNode(browser, '#fontSelect');
      assert.equal(accessibilityProperty(openAnchor, 'expanded'), true);
      const listbox = await getAccessibilityNode(browser, '#fontsPanel');
      assert.equal(listbox.role?.value, 'listbox');
      assert.equal(listbox.name?.value, 'Системные шрифты');
      const option = await getAccessibilityNode(browser, '#fontsPanel .fontItem[aria-selected="true"]');
      assert.equal(option.role?.value, 'option');
      assert.equal(accessibilityProperty(option, 'selected'), true);
      assert.ok(option.name?.value?.trim());

      await browser.press('Escape', 'Escape', 27);
      const closedAnchor = await getAccessibilityNode(browser, '#fontSelect');
      assert.equal(accessibilityProperty(closedAnchor, 'expanded'), false);
      assert.equal(await browser.evaluate('document.activeElement.id'), 'fontSelect');
    },
  },
  {
    freshPage: true,
    name: 'canvas setup dialog is correctly exposed and removed from the accessibility tree when closed',
    run: async browser => {
      const hidden = await getAccessibilityNode(browser, '#canvasSetupPanel');
      assert.equal(isIgnoredBecauseAriaHidden(hidden), true);
      await browser.click('[data-act="new"]');
      await browser.waitFor(`document.querySelector('#canvasSetupPanel').getAttribute('aria-hidden') === 'false'`);
      const dialog = await getAccessibilityNode(browser, '#canvasSetupPanel');
      assert.equal(dialog.role?.value, 'dialog');
      assert.equal(dialog.name?.value, 'Создание холста');
      assert.equal(dialog.ignored, false);
      assert.equal(accessibilityProperty(dialog, 'modal'), true);
      assert.equal(await browser.evaluate('document.activeElement.id'), 'confW');
      await browser.press('Escape', 'Escape', 27);
      await browser.waitFor(`document.querySelector('#canvasSetupPanel').getAttribute('aria-hidden') === 'true'`);
      const closed = await getAccessibilityNode(browser, '#canvasSetupPanel');
      assert.equal(isIgnoredBecauseAriaHidden(closed), true);
      assert.equal(await browser.evaluate('document.activeElement.dataset.act'), 'new',
        'Closing the dialog must restore focus to the control that opened it.');
    },
  },
  {
    freshPage: true,
    name: 'fill tool help explains active-layer targeting and non-mutating composite eyedropper behavior',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const tool = document.querySelector('.btn[data-tool="colors"]');
        return {
          title: tool.title,
          description: tool.getAttribute('aria-description'),
          label: tool.getAttribute('aria-label'),
        };
      })()`);
      assert.match(result.title, /активном слое/i);
      assert.match(result.title, /объединённого видимого изображения/i);
      assert.match(result.title, /не изменяя существующую заливку/i);
      assert.match(result.description, /активном слое/i);
      assert.match(result.description, /не изменяя существующую заливку/i);
      assert.equal(result.label, 'Заливка');
    },
  },

  {
    freshPage: true,
    name: 'palette multiplier has no product ceiling and keeps huge shade ranges virtualized',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        document.querySelector('#palettePanel').classList.add('open');
        const input = document.querySelector('#multiplierInput');
        input.value = '100000000';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const right = document.querySelector('#paletteRight');
        const row = right.querySelector('.pRow');
        const multiplier = state.multiplier;
        const maxIndex = 2 * multiplier - 2;
        const base = [127, 127, 127];
        const firstColor = paletteColor(base, 0, multiplier);
        const middleColor = paletteColor(base, multiplier - 1, multiplier);
        const lastColor = paletteColor(base, maxIndex, multiplier);
        const endTarget = setPaletteRovingFocus(0, maxIndex);
        const target = setPaletteRovingFocus(0, multiplier);
        const cell = Math.max(1, dvh(1.5));
        const swatchCount = row.querySelectorAll('.pBlock').length;
        const physicalWidth = Number.parseFloat(row.style.width);
        const hasMaxAttribute = input.hasAttribute('max');
        const virtualScroll = right._paletteVirtualScroll;
        right.style.scrollBehavior = 'auto';
        right.scrollLeft = 900000;
        const scrollBeforeRebase = right.scrollLeft;
        const viewportLogicalBeforeScroll = right._paletteOriginIndex + scrollBeforeRebase / cell;
        handlePaletteScroll();
        const viewportLogicalAfterScroll = right._paletteOriginIndex + right.scrollLeft / cell;
        const firstVisible = row.querySelector('.pBlock');
        const positionDrift = firstVisible
          ? Math.abs(Number.parseFloat(firstVisible.style.left) - (Number(firstVisible.dataset.colorIndex) - right._paletteOriginIndex) * cell)
          : Infinity;
        return {
          multiplier,
          maxIndex,
          firstColor,
          middleColor,
          lastColor,
          targetIndex: endTarget?.dataset.colorIndex || null,
          middleTargetIndex: target?.dataset.colorIndex || null,
          targetPosition: endTarget ? Number.parseFloat(endTarget.style.left) : null,
          swatchCount,
          physicalWidth,
          hasMaxAttribute,
          virtualScroll,
          rebasedOrigin: right._paletteOriginIndex,
          scrollBeforeRebase,
          rebasedScrollLeft: right.scrollLeft,
          logicalDrift: Math.abs(viewportLogicalAfterScroll - viewportLogicalBeforeScroll),
          positionDrift,
        };
      })()`);
      assert.equal(result.multiplier, 100000000);
      assert.equal(result.maxIndex, 199999998);
      assert.deepEqual(result.firstColor, [0, 0, 0]);
      assert.deepEqual(result.middleColor, [127, 127, 127]);
      assert.deepEqual(result.lastColor, [254, 254, 254]);
      assert.equal(result.targetIndex, '199999998');
      assert.equal(result.middleTargetIndex, '100000000');
      assert.equal(result.hasMaxAttribute, false);
      assert.equal(result.virtualScroll, true);
      assert.ok(result.swatchCount < 100);
      assert.ok(result.physicalWidth <= 1000000);
      assert.ok(result.scrollBeforeRebase > 750000);
      assert.ok(result.rebasedOrigin > 0);
      assert.ok(result.rebasedScrollLeft < 600000);
      assert.ok(result.logicalDrift < 1);
      assert.ok(result.positionDrift < 1);
    },
  },
  {
    freshPage: true,
    name: 'numeric tool shortcuts activate all seven tools and match accessible shortcut labels',
    run: async browser => {
      const expected = [
        ['arrow', '1'],
        ['select', '2'],
        ['wand', '3'],
        ['colors', '4'],
        ['stylus', '5'],
        ['rectangle', '6'],
        ['text', '7'],
      ];
      const shortcuts = await browser.evaluate(`Array.from(
        document.querySelectorAll('#toolsGroup [data-tool]'),
        button => [button.dataset.tool, button.getAttribute('aria-keyshortcuts')]
      )`);
      assert.deepEqual(shortcuts, expected);

      await browser.evaluate("setTool('text')");
      for (let index = 0; index < expected.length; index++) {
        const [tool, shortcut] = expected[index];
        const digit = Number(shortcut);
        await browser.press(shortcut, `Digit${shortcut}`, 48 + digit);
        await browser.waitFor(`state.tool === ${JSON.stringify(tool)}`, 3000);
      }

      assert.equal(await browser.evaluate('state.tool'), 'text');
    },
  },
];
