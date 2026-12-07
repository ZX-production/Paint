'use strict';

const assert = require('node:assert/strict');

module.exports = [
  {
    freshPage: true,
    name: 'the add-layer action is disabled at the documented layer resource limit',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const original = state.layers;
        const template = original[0];
        state.layers = Array.from({ length: DocumentResourceLimits.maxDocumentLayers }, (_, index) => ({
          ...template, name: 'Layer ' + (index + 1), canvas: template.canvas,
        }));
        updateLayerList();
        const add = document.querySelector('#layersPanel [data-lp="add"]');
        const disabled = add.disabled;
        const description = add.getAttribute('aria-description');
        layerAction('add');
        const count = state.layers.length;
        state.layers = original;
        updateLayerList();
        return { disabled, description, count, restored: state.layers.length };
      })()`);
      assert.equal(result.disabled, true); assert.match(result.description || '', /512/);
      assert.equal(result.count, 512); assert.equal(result.restored, 1);
    },
  },

  {
    freshPage: true,
    name: 'virtualized layer list keeps keyboard navigation when a focused row scrolls out of the rendered range',
    run: async browser => {
      const isOpen = await browser.evaluate(`document.querySelector('#layersPanel').classList.contains('open')`);
      if (!isOpen) await browser.click('[data-act="toggleLayers"]');
      const result = await browser.evaluate(`(() => {
        const originalLayers = state.layers;
        const originalActiveIndex = state.activeLayerIndex;
        const list = document.querySelector('#layerList');
        const sharedSurface = createLayerSurface(1, 1);
        const count = 120;
        state.layers = Array.from({ length: count }, (_, index) => ({ name: 'Layer ' + (index + 1), visible: true, canvas: sharedSurface }));
        state.activeLayerIndex = count - 1;
        layerListLogicalScrollTop = 0;
        layerListLastPhysicalScrollTop = 0;
        list.scrollTop = 0;
        updateLayerList();
        focusLayerItem(count - 1);
        const initialFocus = document.activeElement;
        const initialIndex = Number(initialFocus?.dataset?.layerIndex);
        list.scrollTop = Math.max(0, list.scrollHeight - list.clientHeight);
        list.dispatchEvent(new Event('scroll'));
        const afterScroll = document.activeElement;
        const afterScrollIsLayer = afterScroll?.classList?.contains('layerItem') === true;
        const afterScrollIndex = Number(afterScroll?.dataset?.layerIndex);
        afterScroll?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
        const afterArrow = document.activeElement;
        const afterArrowIndex = Number(afterArrow?.dataset?.layerIndex);
        const result = {
          initialIndex,
          afterScrollIsLayer,
          afterScrollIndex,
          afterArrowIsLayer: afterArrow?.classList?.contains('layerItem') === true,
          afterArrowIndex,
          movedByArrow: afterArrowIndex === afterScrollIndex - 1,
          rowCount: list.querySelectorAll('.layerItem').length,
        };
        state.layers = originalLayers;
        state.activeLayerIndex = originalActiveIndex;
        layerListLogicalScrollTop = 0;
        layerListLastPhysicalScrollTop = 0;
        list.scrollTop = 0;
        updateLayerList();
        return result;
      })()`);
      assert.equal(result.initialIndex, 119);
      assert.equal(result.afterScrollIsLayer, true);
      assert.ok(result.afterScrollIndex >= 0 && result.afterScrollIndex < 119);
      assert.equal(result.afterArrowIsLayer, true);
      assert.equal(result.movedByArrow, true);
      assert.ok(result.rowCount < 100);
    },
  },
  {
    freshPage: true,
    name: 'virtualized layer rows expose their position and rename input has an accessible name',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const panel = document.querySelector('#layersPanel');
        panel.classList.add('open');
        const surface = createLayerSurface(1, 1);
        state.layers = Array.from({ length: 120 }, (_, index) => ({
          name: 'Layer ' + (index + 1), visible: true, canvas: surface,
        }));
        state.activeLayerIndex = 119;
        layerListLogicalScrollTop = 0;
        layerListLastPhysicalScrollTop = 0;
        const list = document.querySelector('#layerList');
        list.scrollTop = 0;
        updateLayerList();
        const topRow = list.querySelector('.layerItem[data-layer-index="119"]');
        const topPosition = topRow?.getAttribute('aria-posinset');
        const topSize = topRow?.getAttribute('aria-setsize');
        beginRename(state.layers[119], topRow._nameElement);
        const input = topRow._nameElement.querySelector('input');
        const rename = {
          label: input?.getAttribute('aria-label'),
          description: input?.getAttribute('aria-description'),
          shortcuts: input?.getAttribute('aria-keyshortcuts'),
        };
        renaming?.finish(false);
        list.scrollTop = list.scrollHeight;
        list.dispatchEvent(new Event('scroll'));
        const bottomRow = list.querySelector('.layerItem[data-layer-index="0"]');
        return {
          topPosition,
          topSize,
          bottomPosition: bottomRow?.getAttribute('aria-posinset'),
          bottomSize: bottomRow?.getAttribute('aria-setsize'),
          rename,
        };
      })()`);
      assert.equal(result.topPosition, '1');
      assert.equal(result.topSize, '120');
      assert.equal(result.bottomPosition, '120');
      assert.equal(result.bottomSize, '120');
      assert.equal(result.rename.label, 'Имя слоя «Layer 120»');
      assert.match(result.rename.description, /Enter/);
      assert.match(result.rename.description, /Escape/);
      assert.equal(result.rename.shortcuts, 'Enter Escape');
    },
  },
  {
    freshPage: true,
    name: 'mouse selection of a layer keeps keyboard focus on that row and restores arrow navigation',
    run: async browser => {
      await browser.evaluate(`(() => {
        const panel = document.querySelector('#layersPanel');
        if (!panel.classList.contains('open')) panel.classList.add('open');
        initCanvas(8, 8, '00000000');
        layerAction('add');
        return true;
      })()`);
      const result = await browser.evaluate(`(() => {
        const list = document.querySelector('#layerList');
        const row = list.querySelector('.layerItem[data-layer-index="0"]');
        const rect = row.getBoundingClientRect();
        row.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, pointerId: 141, pointerType: 'mouse',
          isPrimary: true, button: 0, buttons: 1, clientX: rect.left + 8, clientY: rect.top + rect.height / 2,
        }));
        const focusAfterMouse = document.activeElement === row;
        window.dispatchEvent(new PointerEvent('pointerup', {
          bubbles: true, cancelable: true, pointerId: 141, pointerType: 'mouse',
          isPrimary: true, button: 0, buttons: 0, clientX: rect.left + 8, clientY: rect.top + rect.height / 2,
        }));
        row.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
        const focusedIndexAfterArrow = Number(document.activeElement?.dataset?.layerIndex);
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        return {
          focusAfterMouse,
          focusedIndexAfterArrow,
          activeIndexAfterEnter: state.activeLayerIndex,
          gestureActive: layerDragActive,
        };
      })()`);
      assert.equal(result.focusAfterMouse, true);
      assert.equal(result.focusedIndexAfterArrow, 1);
      assert.equal(result.activeIndexAfterEnter, 1);
      assert.equal(result.gestureActive, false);
    },
  },
  {
    freshPage: true,
    name: 'structural layer changes reveal the active row and defer reveal until a hidden panel opens',
    run: async browser => {
      const initial = await browser.evaluate(`(() => {
        const panel = document.querySelector('#layersPanel');
        panel.classList.add('open');
        initCanvas(8, 8, '00000000');
        for (let index = 0; index < 100; index++) layerAction('add');
        const list = document.querySelector('#layerList');
        const rowHeight = layerListRowHeight();
        const bottom = Math.max(0, state.layers.length * rowHeight - list.clientHeight);
        setLayerListLogicalScrollTop(list, bottom, state.layers.length, rowHeight);
        renderVirtualLayerRows();
        const scrolledAway = layerListLogicalScrollTop > 0;
        layerAction('add');
        const addedRow = list.querySelector('[data-layer-index="' + state.activeLayerIndex + '"]');
        const addRevealed = Boolean(addedRow && addedRow.getBoundingClientRect().top >= list.getBoundingClientRect().top - 1 && addedRow.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom + 1);

        panel.classList.remove('open');
        const replacement = Array.from({ length: 140 }, (_, index) => ({
          name: 'Loaded ' + (index + 1), visible: true, canvas: createLayerSurface(1, 1),
        }));
        state.layers = replacement;
        state.activeLayerIndex = 37;
        updateLayerList({ revealActive: true });
        return { scrolledAway, addRevealed, pendingStored: layerListPendingReveal === replacement[37], active: state.activeLayerIndex };
      })()`);
      assert.equal(initial.scrolledAway, true);
      assert.equal(initial.addRevealed, true);
      assert.equal(initial.pendingStored, true);
      await browser.click('[data-act="toggleLayers"]');
      const revealed = await browser.evaluate(`(() => {
        const list = document.querySelector('#layerList');
        const row = list.querySelector('[data-layer-index="37"]');
        return {
          pendingCleared: layerListPendingReveal === null,
          loadedRevealed: Boolean(row && row.getBoundingClientRect().top >= list.getBoundingClientRect().top - 1 && row.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom + 1),
          active: state.activeLayerIndex,
        };
      })()`);
      assert.equal(revealed.pendingCleared, true);
      assert.equal(revealed.loadedRevealed, true);
      assert.equal(revealed.active, 37);
    },
  },
  {
    freshPage: true,
    name: 'layer action controls expose and enforce their unavailable states for layer counts and document locks',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const panel = document.querySelector('#layersPanel');
        panel.classList.add('open');
        const buttons = Object.fromEntries(['add', 'stack', 'remove'].map(action => [action, document.querySelector('[data-lp="' + action + '"]')]));
        const status = () => Object.fromEntries(Object.entries(buttons).map(([action, button]) => [action, {
          disabled: button.getAttribute('aria-disabled') === 'true',
          styled: button.classList.contains('disabled'),
          role: button instanceof HTMLButtonElement ? 'button' : button.getAttribute('role'),
          tagName: button.tagName,
          nativeDisabled: button.disabled,
          tabIndex: button.tabIndex,
        }]));
        initCanvas(8, 8, '00000000');
        const oneLayer = status();
        const remove = buttons.remove;
        remove.click();
        const removeWasBlocked = state.layers.length === 1;
        const arrayBeforeAdd = state.layers;
        layerAction('add');
        const addPreservedArray = state.layers === arrayBeforeAdd;
        const twoLayers = status();
        toggleLayerVisibility(0);
        const oneVisible = status();
        setDocumentSaving(true, 'saveProject');
        const saving = status();
        setDocumentSaving(false);
        setDocumentRecoveryRequired(true);
        const recovery = status();
        setDocumentRecoveryRequired(false);
        layerDragActive = true;
        syncLayerActionAvailability();
        const gesture = status();
        layerDragActive = false;
        syncLayerActionAvailability();
        const unlocked = status();
        const arrayBeforeRemove = state.layers;
        layerAction('remove');
        const removePreservedArray = state.layers === arrayBeforeRemove;
        return { oneLayer, removeWasBlocked, addPreservedArray, removePreservedArray, twoLayers, oneVisible, saving, recovery, gesture, unlocked };
      })()`);
      for (const action of ['add', 'stack', 'remove']) {
        assert.equal(result.oneLayer[action].role, 'button');
        assert.equal(result.oneLayer[action].tagName, 'BUTTON');
        assert.equal(result.oneLayer[action].tabIndex, 0);
        assert.equal(result.oneLayer[action].disabled, result.oneLayer[action].nativeDisabled);
        assert.equal(result.saving[action].disabled, true);
        assert.equal(result.saving[action].styled, true);
        assert.equal(result.recovery[action].disabled, true);
        assert.equal(result.gesture[action].disabled, true);
      }
      assert.equal(result.oneLayer.add.disabled, false);
      assert.equal(result.oneLayer.stack.disabled, true);
      assert.equal(result.oneLayer.remove.disabled, true);
      assert.equal(result.oneLayer.stack.nativeDisabled, true);
      assert.equal(result.oneLayer.remove.nativeDisabled, true);
      assert.equal(result.removeWasBlocked, true);
      assert.equal(result.addPreservedArray, true);
      assert.equal(result.removePreservedArray, true);
      assert.equal(result.twoLayers.stack.disabled, false);
      assert.equal(result.twoLayers.remove.disabled, false);
      assert.equal(result.oneVisible.stack.disabled, true);
      assert.equal(result.oneVisible.remove.disabled, false);
      assert.equal(result.unlocked.add.disabled, false);
      assert.equal(result.unlocked.stack.disabled, true);
      assert.equal(result.unlocked.remove.disabled, false);
    },
  },
  {
    freshPage: true,
    name: 'clicking an active layer does not create or roll back a document mutation',
    run: async browser => {
      const isOpen = await browser.evaluate(`document.querySelector('#layersPanel').classList.contains('open')`);
      if (!isOpen) await browser.click('[data-act="toggleLayers"]');
      const result = await browser.evaluate(`(() => {
        initCanvas(8, 8, '00000000');
        state.activeLayerIndex = 0;
        updateLayerList();
        const originalBegin = beginDocumentMutation;
        let transactionCount = 0;
        beginDocumentMutation = (...args) => {
          transactionCount++;
          return originalBegin(...args);
        };
        const row = document.querySelector('#layerList .layerItem[data-layer-index="0"]');
        const rect = row.getBoundingClientRect();
        const y = rect.top + rect.height / 2;
        row.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, pointerId: 81, pointerType: 'mouse',
          isPrimary: true, button: 0, buttons: 1, clientX: rect.left + 8, clientY: y,
        }));
        window.dispatchEvent(new PointerEvent('pointerup', {
          bubbles: true, cancelable: true, pointerId: 81, pointerType: 'mouse',
          isPrimary: true, button: 0, buttons: 0, clientX: rect.left + 8, clientY: y,
        }));
        beginDocumentMutation = originalBegin;
        return { transactionCount, activeIndex: state.activeLayerIndex, gestureActive: layerDragActive };
      })()`);
      assert.equal(result.transactionCount, 0);
      assert.equal(result.activeIndex, 0);
      assert.equal(result.gestureActive, false);
    },
  },
  {
    freshPage: true,
    name: 'layer dragging creates its transaction only after an actual reorder and still records the new order',
    run: async browser => {
      const isOpen = await browser.evaluate(`document.querySelector('#layersPanel').classList.contains('open')`);
      if (!isOpen) await browser.click('[data-act="toggleLayers"]');
      const result = await browser.evaluate(`(() => {
        initCanvas(8, 8, '00000000');
        layerAction('add');
        layerAction('add');
        state.activeLayerIndex = 2;
        updateLayerList();
        const originalBegin = beginDocumentMutation;
        let transactionCount = 0;
        beginDocumentMutation = (...args) => {
          transactionCount++;
          return originalBegin(...args);
        };
        const list = document.querySelector('#layerList');
        const originalLayerArray = state.layers;
        const row = list.querySelector('.layerItem[data-layer-index="2"]');
        const bounds = list.getBoundingClientRect();
        const rowHeight = layerListRowHeight();
        const startY = bounds.top + rowHeight / 2;
        const targetY = bounds.top + rowHeight * 1.5;
        row.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, pointerId: 82, pointerType: 'mouse',
          isPrimary: true, button: 0, buttons: 1, clientX: bounds.left + 8, clientY: startY,
        }));
        const beforeMoveTransactions = transactionCount;
        const gestureDuringPress = layerDragActive;
        window.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true, cancelable: true, pointerId: 82, pointerType: 'mouse',
          isPrimary: true, buttons: 1, clientX: bounds.left + 8, clientY: targetY,
        }));
        const afterMoveTransactions = transactionCount;
        window.dispatchEvent(new PointerEvent('pointerup', {
          bubbles: true, cancelable: true, pointerId: 82, pointerType: 'mouse',
          isPrimary: true, button: 0, buttons: 0, clientX: bounds.left + 8, clientY: targetY,
        }));
        const names = state.layers.map(layer => layer.name);
        const arrayIdentityPreserved = state.layers === originalLayerArray;
        const activeIndex = state.activeLayerIndex;
        undo();
        const undoNames = state.layers.map(layer => layer.name);
        redo();
        const redoNames = state.layers.map(layer => layer.name);
        beginDocumentMutation = originalBegin;
        return {
          beforeMoveTransactions,
          gestureDuringPress,
          afterMoveTransactions,
          names,
          arrayIdentityPreserved,
          activeIndex,
          undoNames,
          redoNames,
          gestureActive: layerDragActive,
        };
      })()`);
      assert.equal(result.beforeMoveTransactions, 0);
      assert.equal(result.gestureDuringPress, true);
      assert.equal(result.afterMoveTransactions, 1);
      assert.deepEqual(result.names, ['Layer 1', 'Layer 3', 'Layer 2']);
      assert.equal(result.arrayIdentityPreserved, true);
      assert.equal(result.activeIndex, 1);
      assert.deepEqual(result.undoNames, ['Layer 1', 'Layer 2', 'Layer 3']);
      assert.deepEqual(result.redoNames, ['Layer 1', 'Layer 3', 'Layer 2']);
      assert.equal(result.gestureActive, false);
    },
  },
  {
    freshPage: true,
    name: 'cancelling an actual layer reorder restores the original stack and releases the gesture lock',
    run: async browser => {
      const isOpen = await browser.evaluate(`document.querySelector('#layersPanel').classList.contains('open')`);
      if (!isOpen) await browser.click('[data-act="toggleLayers"]');
      const result = await browser.evaluate(`(() => {
        initCanvas(8, 8, '00000000');
        state.layers[0].name = 'Bottom';
        layerAction('add');
        activeLayer().name = 'Middle';
        layerAction('add');
        activeLayer().name = 'Top';
        state.activeLayerIndex = 2;
        updateLayerList();
        const list = document.querySelector('#layerList');
        const row = list.querySelector('.layerItem[data-layer-index="2"]');
        const bounds = list.getBoundingClientRect();
        const rowHeight = layerListRowHeight();
        const startY = bounds.top + rowHeight / 2;
        const targetY = bounds.top + rowHeight * 1.5;
        const historyBefore = state.historyIndex;
        row.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, pointerId: 83, pointerType: 'mouse',
          isPrimary: true, button: 0, buttons: 1, clientX: bounds.left + 8, clientY: startY,
        }));
        window.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true, cancelable: true, pointerId: 83, pointerType: 'mouse',
          isPrimary: true, buttons: 1, clientX: bounds.left + 8, clientY: targetY,
        }));
        const changedDuringDrag = state.layers.map(layer => layer.name);
        window.dispatchEvent(new PointerEvent('pointercancel', {
          bubbles: true, cancelable: true, pointerId: 83, pointerType: 'mouse',
          isPrimary: true, button: 0, buttons: 0, clientX: bounds.left + 8, clientY: targetY,
        }));
        return {
          changedDuringDrag,
          finalNames: state.layers.map(layer => layer.name),
          activeIndex: state.activeLayerIndex,
          historyUnchanged: state.historyIndex === historyBefore,
          gestureActive: layerDragActive,
        };
      })()`);
      assert.deepEqual(result.changedDuringDrag, ['Bottom', 'Top', 'Middle']);
      assert.deepEqual(result.finalNames, ['Bottom', 'Middle', 'Top']);
      assert.equal(result.activeIndex, 2);
      assert.equal(result.historyUnchanged, true);
      assert.equal(result.gestureActive, false);
    },
  },
  {
    freshPage: true,
    name: 'reselecting the active layer does not rasterize an active text field or change history',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        document.querySelector('#layersPanel').classList.add('open');
        initCanvas(16, 16, '00000000');
        createTextField(2, 2, 'primary');
        const field = state.textField;
        field.el.textContent = 'Still editing';
        field.el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'Still editing' }));
        const historyIndex = state.historyIndex;
        const historyLength = state.history.length;
        const row = document.querySelector('#layerList .layerItem[data-layer-index="0"]');
        const bounds = row.getBoundingClientRect();
        window.__sendPointer(row, 'pointerdown', bounds.left + 8, bounds.top + bounds.height / 2, 181, 0);
        window.__sendPointer(window, 'pointerup', bounds.left + 8, bounds.top + bounds.height / 2, 181, 0);
        const activated = state.activeLayerIndex === 0 && state.textField === field;
        return {
          activated,
          sameField: state.textField === field,
          fieldConnected: field.el.isConnected,
          text: getTextFieldText(field),
          historyIndexUnchanged: state.historyIndex === historyIndex,
          historyLengthUnchanged: state.history.length === historyLength,
          activeLayerIndex: state.activeLayerIndex,
        };
      })()`);
      assert.equal(result.activated, true);
      assert.equal(result.sameField, true);
      assert.equal(result.fieldConnected, true);
      assert.equal(result.text, 'Still editing');
      assert.equal(result.historyIndexUnchanged, true);
      assert.equal(result.historyLengthUnchanged, true);
      assert.equal(result.activeLayerIndex, 0);
    },
  },
  {
    freshPage: true,
    name: 'visibility changes preserve text on other layers and commit text before hiding its own layer',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        document.querySelector('#layersPanel').classList.add('open');
        initCanvas(16, 16, '00000000');
        layerAction('add');
        createTextField(2, 2, 'primary');
        const field = state.textField;
        field.el.textContent = 'Layer-owned text';
        field.el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'Layer-owned text' }));
        const clickVisibility = (index, pointerId) => {
          const button = document.querySelector('#layerList [data-layer-visibility="' + index + '"]');
          const before = state.layers[index].visible;
          const rect = button.getBoundingClientRect();
          window.__sendPointer(button, 'pointerdown', rect.left + rect.width / 2, rect.top + rect.height / 2, pointerId, 0);
          button.click();
          window.__sendPointer(window, 'pointerup', rect.left + rect.width / 2, rect.top + rect.height / 2, pointerId, 0);
          return state.layers[index].visible !== before;
        };
        const otherLayerChanged = clickVisibility(0, 182);
        const preservedOnOtherLayer = state.textField === field && field.el.isConnected && getTextFieldText(field) === 'Layer-owned text';
        const ownLayerChanged = clickVisibility(1, 183);
        const textCommittedBeforeHide = state.textField === null && state.layers[1].visible === false;
        clickVisibility(1, 184);
        return {
          otherLayerChanged,
          preservedOnOtherLayer,
          otherLayerHidden: state.layers[0].visible === false,
          ownLayerChanged,
          textCommittedBeforeHide,
          ownLayerVisibleAfterRestore: state.layers[1].visible === true,
        };
      })()`);
      assert.equal(result.otherLayerChanged, true);
      assert.equal(result.preservedOnOtherLayer, true);
      assert.equal(result.otherLayerHidden, true);
      assert.equal(result.ownLayerChanged, true);
      assert.equal(result.textCommittedBeforeHide, true);
      assert.equal(result.ownLayerVisibleAfterRestore, true);
    },
  },
  {
    freshPage: true,
    name: 'layer visibility buttons use native disabled state during document locks including virtualized rows',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const panel = document.querySelector('#layersPanel');
        panel.classList.add('open');
        initCanvas(8, 8, '00000000');
        state.layers = Array.from({ length: 80 }, (_, index) => ({ name: 'Layer ' + index, visible: true, canvas: createLayerSurface(1, 1) }));
        state.activeLayerIndex = 79;
        layerListLogicalScrollTop = 0;
        const list = document.querySelector('#layerList');
        list.scrollTop = 0;
        updateLayerList();
        const topButton = list.querySelector('.layerItem[data-layer-index="79"] .layerVisibilityToggle');
        setDocumentSaving(true, 'saveProject');
        const savingDisabled = topButton.disabled && topButton.getAttribute('aria-disabled') === 'true';
        const top = list.querySelector('.layerItem[data-layer-index="79"]');
        const logicalBottom = Math.max(0, state.layers.length * layerListRowHeight() - list.clientHeight);
        setLayerListLogicalScrollTop(list, logicalBottom, state.layers.length, layerListRowHeight());
        renderVirtualLayerRows();
        const bottomButton = [...list.querySelectorAll('.layerItem .layerVisibilityToggle')][0];
        const virtualizedDisabled = Boolean(bottomButton?.disabled && bottomButton.getAttribute('aria-disabled') === 'true');
        setDocumentSaving(false);
        const enabledAfterSave = list.querySelector('.layerItem .layerVisibilityToggle')?.disabled === false;
        setDocumentRecoveryRequired(true);
        const recoveryDisabled = list.querySelector('.layerItem .layerVisibilityToggle')?.disabled === true;
        setDocumentRecoveryRequired(false);
        layerDragActive = true;
        syncLayerActionAvailability();
        const gestureDisabled = list.querySelector('.layerItem .layerVisibilityToggle')?.disabled === true;
        layerDragActive = false;
        syncLayerActionAvailability();
        return { savingDisabled, virtualizedDisabled, enabledAfterSave, recoveryDisabled, gestureDisabled };
      })()`);
      assert.equal(result.savingDisabled, true);
      assert.equal(result.virtualizedDisabled, true);
      assert.equal(result.enabledAfterSave, true);
      assert.equal(result.recoveryDisabled, true);
      assert.equal(result.gestureDisabled, true);
    },
  },
  {
    freshPage: true,
    name: 'Ctrl plus arrow keys reorder the focused layer and undo and redo restore its position',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const panel = document.querySelector('#layersPanel');
        panel.classList.add('open');
        initCanvas(8, 8, '00000000');
        layerAction('add');
        layerAction('add');
        state.activeLayerIndex = 1;
        updateLayerList();
        const row = document.querySelector('#layerList .layerItem[data-layer-index="1"]');
        void document.querySelector('#layerList').offsetHeight;
        row.focus();
        const beforeHistory = state.historyIndex;
        row.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', ctrlKey: true, bubbles: true, cancelable: true }));
        const afterMove = state.layers.map(layer => layer.name);
        const activeAfterMove = state.activeLayerIndex;
        const focusAfterMove = document.activeElement?.dataset?.layerIndex;
        const historyAfterMove = state.historyIndex;
        undo();
        const afterUndo = state.layers.map(layer => layer.name);
        redo();
        const afterRedo = state.layers.map(layer => layer.name);
        const movedRow = document.querySelector('#layerList .layerItem[data-layer-index="2"]');
        movedRow.focus();
        movedRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', ctrlKey: true, bubbles: true, cancelable: true }));
        const afterReverseMove = state.layers.map(layer => layer.name);
        const keyShortcuts = movedRow.getAttribute('aria-keyshortcuts');
        return { beforeHistory, afterMove, activeAfterMove, focusAfterMove, historyAfterMove, afterUndo, afterRedo, afterReverseMove, keyShortcuts };
      })()`);
      assert.deepEqual(result.afterMove, ['Layer 1', 'Layer 3', 'Layer 2']);
      assert.equal(result.activeAfterMove, 2);
      assert.equal(result.focusAfterMove, '2');
      assert.equal(result.historyAfterMove, result.beforeHistory + 1);
      assert.deepEqual(result.afterUndo, ['Layer 1', 'Layer 2', 'Layer 3']);
      assert.deepEqual(result.afterRedo, ['Layer 1', 'Layer 3', 'Layer 2']);
      assert.deepEqual(result.afterReverseMove, ['Layer 1', 'Layer 2', 'Layer 3']);
      assert.match(result.keyShortcuts, /Control\+ArrowUp/);
      assert.match(result.keyShortcuts, /Control\+ArrowDown/);
    },
  },
  {
    freshPage: true,
    name: 'layer drag preserves an active text field on its layer and commits it after reordering',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        document.querySelector('#layersPanel').classList.add('open');
        initCanvas(128, 64, '00000000');
        layerAction('add');
        layerAction('add');
        state.activeLayerIndex = 2;
        createTextField(2, 2, 'primary');
        const field = state.textField;
        field.el.textContent = 'Text stays with layer';
        field.el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'Text stays with layer' }));
        updateLayerList();
        const list = document.querySelector('#layerList');
        const row = list.querySelector('.layerItem[data-layer-index="2"]');
        const bounds = list.getBoundingClientRect();
        const rowHeight = layerListRowHeight();
        window.__sendPointer(row, 'pointerdown', bounds.left + 8, bounds.top + rowHeight / 2, 188, 0);
        window.__sendPointer(window, 'pointermove', bounds.left + 8, bounds.top + rowHeight * 1.5, 188, 0);
        const afterMove = {
          sameField: state.textField === field,
          fieldIndex: field.layerIndex,
          layerRefIndex: state.layers.indexOf(field.layerRef),
          layerNames: state.layers.map(layer => layer.name),
        };
        window.__sendPointer(window, 'pointerup', bounds.left + 8, bounds.top + rowHeight * 1.5, 188, 0);
        const committed = rasterizeTextField(field, false);
        return {
          afterMove,
          committed,
          fieldRemoved: state.textField === null,
          targetLayerHasContent: state.layers[1].canvas.getContext('2d').getImageData(0, 0, 128, 64).data.some((value, index) => index % 4 === 3 && value > 0),
          gestureActive: layerDragActive,
        };
      })()`);
      assert.equal(result.afterMove.sameField, true);
      assert.equal(result.afterMove.fieldIndex, 1);
      assert.equal(result.afterMove.layerRefIndex, 1);
      assert.deepEqual(result.afterMove.layerNames, ['Layer 1', 'Layer 3', 'Layer 2']);
      assert.equal(result.committed, true);
      assert.equal(result.fieldRemoved, true);
      assert.equal(result.targetLayerHasContent, true);
      assert.equal(result.gestureActive, false);
    },
  },
  {
    freshPage: true,
    name: 'cancelling a layer drag rolls back the stack and keeps active text attached to its original layer',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        document.querySelector('#layersPanel').classList.add('open');
        initCanvas(128, 64, '00000000');
        layerAction('add');
        layerAction('add');
        state.activeLayerIndex = 2;
        createTextField(2, 2, 'primary');
        const field = state.textField;
        field.el.textContent = 'Rollback keeps text';
        field.el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'Rollback keeps text' }));
        updateLayerList();
        const list = document.querySelector('#layerList');
        const row = list.querySelector('.layerItem[data-layer-index="2"]');
        const bounds = list.getBoundingClientRect();
        const rowHeight = layerListRowHeight();
        const historyBefore = state.historyIndex;
        const originalLayers = state.layers.slice();
        window.__sendPointer(row, 'pointerdown', bounds.left + 8, bounds.top + rowHeight / 2, 193, 0);
        window.__sendPointer(window, 'pointermove', bounds.left + 8, bounds.top + rowHeight * 1.5, 193, 0);
        const movedBeforeCancel = state.layers[1] === field.layerRef && state.textField === field;
        window.__sendPointer(window, 'pointercancel', bounds.left + 8, bounds.top + rowHeight * 1.5, 193, 0);
        const restoredIndex = state.layers.indexOf(field.layerRef);
        const sameStack = state.layers.every((layer, index) => layer === originalLayers[index]);
        const sameField = state.textField === field;
        const historyUnchanged = state.historyIndex === historyBefore;
        const committed = rasterizeTextField(field, false);
        const pixelData = state.layers[2].canvas.getContext('2d').getImageData(0, 0, 128, 64).data;
        return {
          movedBeforeCancel,
          sameStack,
          restoredIndex,
          sameField,
          historyUnchanged,
          committed,
          fieldRemoved: state.textField === null,
          targetLayerHasContent: pixelData.some((value, index) => index % 4 === 3 && value > 0),
          gestureActive: layerDragActive,
        };
      })()`);
      assert.equal(result.movedBeforeCancel, true);
      assert.equal(result.sameStack, true);
      assert.equal(result.restoredIndex, 2);
      assert.equal(result.sameField, true);
      assert.equal(result.historyUnchanged, true);
      assert.equal(result.committed, true);
      assert.equal(result.fieldRemoved, true);
      assert.equal(result.targetLayerHasContent, true);
      assert.equal(result.gestureActive, false);
    },
  },
  {
    freshPage: true,
    name: 'dragging near a layer-list edge automatically scrolls and continues reordering while the pointer is stationary',
    run: async browser => {
      await browser.evaluate(`(() => {
        const panel = document.querySelector('#layersPanel');
        panel.classList.add('open');
        initCanvas(8, 8, '00000000');
        state.layers = Array.from({ length: 80 }, (_, index) => ({ name: 'Layer ' + index, visible: true, canvas: createLayerSurface(1, 1) }));
        state.activeLayerIndex = 79;
        layerListLogicalScrollTop = 0;
        layerListLastPhysicalScrollTop = 0;
        const list = document.querySelector('#layerList');
        list.scrollTop = 0;
        updateLayerList();
      })()`);
      const start = await browser.evaluate(`(() => {
        const list = document.querySelector('#layerList');
        const row = list.querySelector('.layerItem[data-layer-index="79"]');
        const bounds = list.getBoundingClientRect();
        const y = bounds.bottom - 2;
        const draggedLayer = state.layers[79];
        window.__sendPointer(row, 'pointerdown', bounds.left + 8, bounds.top + layerListRowHeight() / 2, 189, 0);
        window.__sendPointer(window, 'pointermove', bounds.left + 8, y, 189, 0);
        return { startLogicalTop: layerListLogicalScrollTop, initialIndex: state.layers.indexOf(draggedLayer), pointerY: y };
      })()`);
      await browser.waitFor('layerListLogicalScrollTop > 0', 5000);
      const finish = await browser.evaluate(`(() => {
        const list = document.querySelector('#layerList');
        const draggedLayer = state.layers.find(layer => layer.name === 'Layer 79');
        const logicalTop = layerListLogicalScrollTop;
        const movedIndex = state.layers.indexOf(draggedLayer);
        const currentIndexBeforeRelease = state.activeLayerIndex;
        window.__sendPointer(window, 'pointerup', list.getBoundingClientRect().left + 8, list.getBoundingClientRect().bottom - 2, 189, 0);
        return {
          logicalTop,
          movedIndex,
          currentIndexBeforeRelease,
          activeIndexAfterRelease: state.activeLayerIndex,
          activeLayerMatchesDragged: state.layers[state.activeLayerIndex] === draggedLayer,
          gestureActive: layerDragActive,
        };
      })()`);
      assert.ok(start.initialIndex < 79);
      assert.ok(finish.logicalTop > 0);
      assert.ok(finish.movedIndex < start.initialIndex);
      assert.equal(finish.activeLayerMatchesDragged, true);
      assert.equal(finish.gestureActive, false);
    },
  },
  {
    freshPage: true,
    name: 'automatically generated layer and merge names remain unique after removals and merges',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(8, 8, '00000000');
        state.layers[0].name = 'Layer 1';
        layerAction('add');
        layerAction('add');
        state.activeLayerIndex = 1;
        layerAction('remove');
        layerAction('add');
        const addedNames = state.layers.map(layer => layer.name);

        initCanvas(8, 8, '00000000');
        state.layers[0].name = 'Merged visible';
        state.layers[0].visible = false;
        layerAction('add');
        layerAction('add');
        layerAction('stack');
        const mergedNames = state.layers.map(layer => layer.name);
        return {
          addedNames,
          addedUnique: new Set(addedNames).size === addedNames.length,
          mergedNames,
          mergedUnique: new Set(mergedNames).size === mergedNames.length,
        };
      })()`);
      assert.deepEqual(result.addedNames, ['Layer 1', 'Layer 3', 'Layer 2']);
      assert.equal(result.addedUnique, true);
      assert.deepEqual(result.mergedNames, ['Merged visible', 'Merged visible 2']);
      assert.equal(result.mergedUnique, true);
    },
  },
];
