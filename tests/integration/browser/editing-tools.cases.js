'use strict';

const assert = require('node:assert/strict');

module.exports = [
  {
    name: 'undo and redo toolbar actions preserve unavailable history and consume active text only for valid actions',
    freshPage: true,
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(64, 48, '00000000');
        state.view = { x: 220, y: 160, scale: 1 };
        createTextField(6, 7, 'primary');
        const field = state.textField;
        field.el.textContent = 'draft before history command';
        field.el.focus();
        window.__historyTestTextField = field;
      })()`);

      const undoPoint = await browser.evaluate(`(() => {
        const rect = document.querySelector('[data-act="undo"]').getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      })()`);
      await browser.mouseClick(undoPoint.x, undoPoint.y);
      const redoPointWithoutBranch = await browser.evaluate(`(() => {
        const rect = document.querySelector('[data-act="redo"]').getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      })()`);
      await browser.mouseClick(redoPointWithoutBranch.x, redoPointWithoutBranch.y);
      const unavailableUndo = await browser.evaluate(`({
        sameField: state.textField === window.__historyTestTextField,
        focused: document.activeElement === window.__historyTestTextField.el,
        text: window.__historyTestTextField.el.textContent,
        historyIndex: state.historyIndex,
        historyLength: state.history.length,
        undoDisabled: document.querySelector('[data-act="undo"]').getAttribute('aria-disabled'),
      })`);
      assert.deepEqual(unavailableUndo, {
        sameField: true,
        focused: true,
        text: 'draft before history command',
        historyIndex: 0,
        historyLength: 1,
        undoDisabled: 'true',
      });

      await browser.evaluate(`(() => {
        rasterizeTextField(state.textField, true);
        const layer = activeLayer();
        withDocumentMutation([{ layer, rect: { x: 12, y: 13, w: 1, h: 1 } }], () => {
          markLayerDirty(layer, { x: 12, y: 13, w: 1, h: 1 });
          layer.canvas.getContext('2d').fillStyle = '#d24a62';
          layer.canvas.getContext('2d').fillRect(12, 13, 1, 1);
          pushHistory();
        });
        undo();
        createTextField(8, 9, 'primary');
        const field = state.textField;
        field.el.textContent = 'draft before redo';
        field.el.focus();
        window.__historyTestTextField = field;
      })()`);

      const redoPoint = await browser.evaluate(`(() => {
        const rect = document.querySelector('[data-act="redo"]').getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      })()`);
      await browser.mouseClick(redoPoint.x, redoPoint.y);
      const afterRedo = await browser.evaluate(`({
        fieldRemoved: state.textField === null,
        historyIndex: state.historyIndex,
        historyLength: state.history.length,
        pixel: Array.from(activeLayer().canvas.getContext('2d').getImageData(12, 13, 1, 1).data),
        redoDisabled: document.querySelector('[data-act="redo"]').getAttribute('aria-disabled'),
      })`);
      assert.deepEqual(afterRedo, {
        fieldRemoved: true,
        historyIndex: 1,
        historyLength: 2,
        pixel: [210, 74, 98, 255],
        redoDisabled: 'true',
      });

      await browser.evaluate(`(() => {
        createTextField(10, 11, 'primary');
        const field = state.textField;
        field.el.textContent = 'draft before undo';
        field.el.focus();
        window.__historyTestTextField = field;
      })()`);
      await browser.mouseClick(undoPoint.x, undoPoint.y);
      const afterUndo = await browser.evaluate(`({
        fieldRemoved: state.textField === null,
        historyIndex: state.historyIndex,
        pixel: Array.from(activeLayer().canvas.getContext('2d').getImageData(12, 13, 1, 1).data),
      })`);
      assert.deepEqual(afterUndo, {
        fieldRemoved: true,
        historyIndex: 0,
        pixel: [0, 0, 0, 0],
      });
    },
  },
  {
    name: 'undo and redo buttons track document recovery and saving locks and become available again',
    freshPage: true,
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(32, 24, '00000000');
        const layer = activeLayer();
        withDocumentMutation([{ layer, rect: { x: 3, y: 4, w: 1, h: 1 } }], () => {
          markLayerDirty(layer, { x: 3, y: 4, w: 1, h: 1 });
          layer.canvas.getContext('2d').fillStyle = '#4c86b8';
          layer.canvas.getContext('2d').fillRect(3, 4, 1, 1);
          pushHistory();
        });
        setDocumentRecoveryRequired(true);
      })()`);

      const locked = await browser.evaluate(`({
        undoClass: document.querySelector('[data-act="undo"]').classList.contains('disabled'),
        redoClass: document.querySelector('[data-act="redo"]').classList.contains('disabled'),
        undoAria: document.querySelector('[data-act="undo"]').getAttribute('aria-disabled'),
        redoAria: document.querySelector('[data-act="redo"]').getAttribute('aria-disabled'),
        historyIndex: state.historyIndex,
      })`);
      assert.deepEqual(locked, {
        undoClass: true,
        redoClass: true,
        undoAria: 'true',
        redoAria: 'true',
        historyIndex: 1,
      });

      const undoPoint = await browser.evaluate(`(() => {
        const rect = document.querySelector('[data-act="undo"]').getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      })()`);
      await browser.mouseClick(undoPoint.x, undoPoint.y);
      const unchanged = await browser.evaluate(`({
        historyIndex: state.historyIndex,
        pixel: Array.from(activeLayer().canvas.getContext('2d').getImageData(3, 4, 1, 1).data),
      })`);
      assert.deepEqual(unchanged, { historyIndex: 1, pixel: [76, 134, 184, 255] });

      await browser.evaluate('setDocumentRecoveryRequired(false)');
      const unlocked = await browser.evaluate(`({
        undoClass: document.querySelector('[data-act="undo"]').classList.contains('disabled'),
        redoClass: document.querySelector('[data-act="redo"]').classList.contains('disabled'),
        undoAria: document.querySelector('[data-act="undo"]').getAttribute('aria-disabled'),
        redoAria: document.querySelector('[data-act="redo"]').getAttribute('aria-disabled'),
      })`);
      assert.deepEqual(unlocked, {
        undoClass: false,
        redoClass: true,
        undoAria: 'false',
        redoAria: 'true',
      });

      await browser.evaluate('setDocumentSaving(true, "saveProject")');
      const saving = await browser.evaluate(`({
        undoAria: document.querySelector('[data-act="undo"]').getAttribute('aria-disabled'),
        redoAria: document.querySelector('[data-act="redo"]').getAttribute('aria-disabled'),
      })`);
      assert.deepEqual(saving, { undoAria: 'true', redoAria: 'true' });
      await browser.evaluate('setDocumentSaving(false)');
      const afterSave = await browser.evaluate(`({
        undoAria: document.querySelector('[data-act="undo"]').getAttribute('aria-disabled'),
        redoAria: document.querySelector('[data-act="redo"]').getAttribute('aria-disabled'),
      })`);
      assert.deepEqual(afterSave, { undoAria: 'false', redoAria: 'true' });
    },
  },
  {
    name: 'released drawing buttons stop accepting pointer samples while the pending stroke finishes',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(1200, 1000, '00000000');
        state.view = { x: 180, y: 120, scale: 1 };
        state.primary = [240, 20, 30, 160];
        state.stylusSize = 600;
        setTool('stylus');
        renderBase();
        const bounds = getDocumentClientRect().documentBounds;
        const x = bounds.left + 240;
        const y = bounds.top + 240;
        __sendPointer(viewCanvas, 'pointerdown', x, y, 821, 0);
        const active = drawing;
        __sendPointer(document, 'pointerup', x, y, 821, 0);
        const ended = active?.endRequested === true;
        const pendingBefore = active?.queue.length - active?.queueIndex;
        const lateMove = new PointerEvent('pointermove', {
          bubbles: true,
          cancelable: true,
          pointerId: 821,
          pointerType: 'mouse',
          isPrimary: true,
          button: -1,
          buttons: 0,
          clientX: bounds.left + 1000,
          clientY: bounds.top + 850,
        });
        document.dispatchEvent(lateMove);
        const pendingAfter = active?.queue.length - active?.queueIndex;
        await __waitForDrawing();
        return {
          ended,
          pendingBefore,
          pendingAfter,
          finished: drawing === null,
          farPixel: Array.from(activeLayer().canvas.getContext('2d').getImageData(1000, 850, 1, 1).data),
        };
      })()`);
      assert.equal(result.ended, true);
      assert.equal(result.pendingAfter, result.pendingBefore);
      assert.equal(result.finished, true);
      assert.deepEqual(result.farPixel, [0, 0, 0, 0]);
    },
  },
  {
    name: 'drawing rolls back immediately when the window loses focus during asynchronous brush work',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(2048, 2048, '00000000');
        state.view = { x: 120, y: 90, scale: 1 };
        state.primary = [220, 30, 60, 255];
        state.stylusSize = 1500;
        setTool('stylus');
        renderBase();
        const bounds = getDocumentClientRect().documentBounds;
        const x = bounds.left + 700;
        const y = bounds.top + 700;
        __sendPointer(viewCanvas, 'pointerdown', x, y, 822, 0);
        const active = drawing;
        const yielded = !!active?.processing;
        window.dispatchEvent(new Event('blur'));
        const clearedImmediately = drawing === null;
        __sendPointer(window, 'pointercancel', x, y, 822, 0);
        await new Promise(resolve => setTimeout(resolve, 60));
        return {
          yielded,
          clearedImmediately,
          cancelled: active?.cancelled,
          settled: active?.processing === false,
          historyIndex: state.historyIndex,
          allocatedTiles: activeLayer().canvas.tiles.size,
          pixel: Array.from(activeLayer().canvas.getContext('2d').getImageData(700, 700, 1, 1).data),
        };
      })()`);
      assert.equal(result.yielded, true);
      assert.equal(result.clearedImmediately, true);
      assert.equal(result.cancelled, true);
      assert.equal(result.settled, true);
      assert.equal(result.historyIndex, 0);
      assert.equal(result.allocatedTiles, 0);
      assert.deepEqual(result.pixel, [0, 0, 0, 0]);
    },
  },
  {
    name: 'large complex wand masks lift and move cooperatively without blocking or losing pixels',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const width = 1536;
        const height = 1024;
        initCanvas(width, height, '00000000');
        // This scenario asserts free pointer movement; other browser cases may
        // leave grid snapping enabled because initCanvas preserves preferences.
        state.gridEnabled = false;
        state.gridSize = 1;
        state.view = { x: 180, y: 120, scale: 1 };
        const layer = activeLayer();
        const context = layer.canvas.getContext('2d');
        context.fillStyle = '#dc3246';
        context.fillRect(0, 0, width, height);
        const mask = createPackedMask(width, height);
        mask.data.fill(0x55);
        mask.count = width * height / 2;
        mask.bounds = { x: 0, y: 0, w: width, h: height };
        state.selection = { type: 'mask', ...mask };
        state.floating = null;
        pushHistory();
        setTool('arrow');
        invalidateMaskCaches();
        renderBase();
        const bounds = getDocumentClientRect().documentBounds;
        let timerTicks = 0;
        const timer = setInterval(() => timerTicks++, 0);
        const pointerId = 1841;
        const startX = bounds.left + 500;
        const startY = bounds.top + 400;
        __sendPointer(viewCanvas, 'pointerdown', startX, startY, pointerId, 0);
        const started = !!selectionLiftPending;
        __sendPointer(document, 'pointermove', startX + 12, startY + 9, pointerId, 0);
        __sendPointer(document, 'pointerup', startX + 12, startY + 9, pointerId, 0);
        viewCanvas.dispatchEvent(new PointerEvent('lostpointercapture', {
          bubbles: true,
          pointerId,
          pointerType: 'mouse',
          isPrimary: true,
        }));
        const beganAt = performance.now();
        while (selectionLiftPending && performance.now() - beganAt < 30000) {
          await new Promise(resolve => setTimeout(resolve, 0));
        }
        clearInterval(timer);
        const sourcePixels = Array.from(context.getImageData(0, 0, 2, 1).data);
        const floatingContext = state.floating?.canvas.getContext('2d');
        const floatingPixels = floatingContext ? Array.from(floatingContext.getImageData(0, 0, 2, 1).data) : null;
        const result = {
          started,
          timedOut: !!selectionLiftPending,
          timerTicks,
          elapsed: performance.now() - beganAt,
          floatingPosition: state.floating ? [state.floating.x, state.floating.y] : null,
          gridEnabled: state.gridEnabled,
          gridSize: state.gridSize,
          sourcePixels,
          floatingPixels,
          historyIndex: state.historyIndex,
        };
        if (state.floating) {
          undo();
          result.floatingAfterUndo = !!state.floating;
          result.undoSelectionType = state.selection?.type || null;
          result.restoredPixel = Array.from(activeLayer().canvas.getContext('2d').getImageData(0, 0, 1, 1).data);
        }
        initCanvas(64, 48, '00000000');
        renderBase();
        return result;
      })()`);
      assert.equal(result.started, true);
      assert.equal(result.timedOut, false);
      assert.ok(result.timerTicks >= 4, `The browser event loop should remain responsive during the lift: ${result.timerTicks}`);
      assert.deepEqual(result.floatingPosition, [12, 9]);
      assert.deepEqual(result.sourcePixels.slice(0, 4), [0, 0, 0, 0]);
      assert.deepEqual(result.sourcePixels.slice(4, 8), [220, 50, 70, 255]);
      assert.deepEqual(result.floatingPixels.slice(0, 4), [220, 50, 70, 255]);
      assert.deepEqual(result.floatingPixels.slice(4, 8), [0, 0, 0, 0]);
      assert.equal(result.historyIndex, 2);
      assert.equal(result.floatingAfterUndo, false);
      assert.equal(result.undoSelectionType, 'mask');
      assert.deepEqual(result.restoredPixel, [220, 50, 70, 255]);
    },
  },
  {
    freshPage: true,
    name: 'mask lifting skips unselected tiles inside a large sparse bounding rectangle',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const width = 768;
        const height = 768;
        initCanvas(width, height, '00000000');
        state.view = { x: 180, y: 120, scale: 1 };
        refreshCanvasRect();
        const layer = activeLayer();
        const context = layer.canvas.getContext('2d');
        context.fillStyle = '#48a064';
        context.fillRect(0, 0, width, height);
        const mask = createPackedMask(width, height);
        maskSetRange(mask, 10 * width + 10, (10 * width + 10) + 1, true);
        maskSetRange(mask, 700 * width + 700, (700 * width + 700) + 1, true);
        mask.count = 2;
        mask.bounds = { x: 0, y: 0, w: width, h: height };
        const selectedTiles = collectSelectionLiftTiles(layer.canvas, mask, mask.bounds);
        state.selection = { type: 'mask', ...mask };
        state.floating = null;
        setTool('arrow');
        renderBase();
        const bounds = getDocumentClientRect().documentBounds;
        const pointerId = 1853;
        __sendPointer(viewCanvas, 'pointerdown', bounds.left + 10, bounds.top + 10, pointerId, 0);
        __sendPointer(document, 'pointermove', bounds.left + 15, bounds.top + 10, pointerId, -1);
        __sendPointer(document, 'pointerup', bounds.left + 15, bounds.top + 10, pointerId, 0);
        viewCanvas.dispatchEvent(new PointerEvent('lostpointercapture', {
          bubbles: true,
          pointerId,
          pointerType: 'mouse',
          isPrimary: true,
        }));
        const beganAt = performance.now();
        while (selectionLiftPending && performance.now() - beganAt < 10000) await new Promise(resolve => setTimeout(resolve, 0));
        const source = layer.canvas.getContext('2d');
        const floating = state.floating?.canvas;
        const result = {
          selectedTiles: selectedTiles.map(tile => [tile.tx, tile.ty]),
          timedOut: !!selectionLiftPending,
          floatingTiles: floating?.tiles.size ?? 0,
          firstSelected: Array.from(source.getImageData(10, 10, 1, 1).data),
          secondSelected: Array.from(source.getImageData(700, 700, 1, 1).data),
          unselected: Array.from(source.getImageData(11, 10, 1, 1).data),
          firstFloating: Array.from(floating.getContext('2d').getImageData(10, 10, 1, 1).data),
          secondFloating: Array.from(floating.getContext('2d').getImageData(700, 700, 1, 1).data),
          historyIndex: state.historyIndex,
        };
        initCanvas(64, 48, '00000000');
        renderBase();
        return result;
      })()`);
      assert.deepEqual(result.selectedTiles, [[0, 0], [2, 2]]);
      assert.equal(result.timedOut, false);
      assert.equal(result.floatingTiles, 2);
      assert.deepEqual(result.firstSelected, [0, 0, 0, 0]);
      assert.deepEqual(result.secondSelected, [0, 0, 0, 0]);
      assert.deepEqual(result.unselected, [72, 160, 100, 255]);
      assert.deepEqual(result.firstFloating, [72, 160, 100, 255]);
      assert.deepEqual(result.secondFloating, [72, 160, 100, 255]);
      assert.equal(result.historyIndex, 1);
    },
  },
  {
    name: 'right-button rotation remains available while a wand mask is lifted asynchronously',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(128, 128, '00000000');
        state.view = { x: 180, y: 120, scale: 1 };
        const layer = activeLayer();
        const context = layer.canvas.getContext('2d');
        context.fillStyle = '#3278dc';
        context.fillRect(20, 20, 40, 40);
        const mask = createPackedMask(128, 128);
        mask.count = maskSetRect(mask, 20, 20, 60, 60);
        mask.bounds = { x: 20, y: 20, w: 40, h: 40 };
        state.selection = { type: 'mask', ...mask };
        state.floating = null;
        setTool('arrow');
        renderBase();
        const bounds = getDocumentClientRect().documentBounds;
        const pointerId = 1852;
        const startX = bounds.left + 40;
        const startY = bounds.top + 20;
        const endX = bounds.left + 60;
        const endY = bounds.top + 40;
        __sendPointer(viewCanvas, 'pointerdown', startX, startY, pointerId, 2);
        const started = !!selectionLiftPending;
        __sendPointer(document, 'pointermove', endX, endY, pointerId, 2);
        __sendPointer(document, 'pointerup', endX, endY, pointerId, 2);
        viewCanvas.dispatchEvent(new PointerEvent('lostpointercapture', {
          bubbles: true,
          pointerId,
          pointerType: 'mouse',
          isPrimary: true,
        }));
        window.dispatchEvent(new Event('blur'));
        const beganAt = performance.now();
        while ((selectionLiftPending || floatingRotateGestureActive) && performance.now() - beganAt < 10000) {
          await new Promise(resolve => setTimeout(resolve, 0));
        }
        const result = {
          started,
          timedOut: !!selectionLiftPending || !!floatingRotateGestureActive,
          angle: state.floating?.angle ?? null,
          position: state.floating ? [state.floating.x, state.floating.y] : null,
          historyIndex: state.historyIndex,
        };
        if (state.floating) {
          undo();
          result.undoAngle = state.floating?.angle ?? null;
          result.floatingAfterUndo = !!state.floating;
          result.restoredPixel = Array.from(activeLayer().canvas.getContext('2d').getImageData(25, 25, 1, 1).data);
        }
        initCanvas(64, 48, '00000000');
        renderBase();
        return result;
      })()`);
      assert.equal(result.started, true);
      assert.equal(result.timedOut, false);
      assert.ok(Math.abs(result.angle - Math.PI / 2) < 1e-9);
      assert.deepEqual(result.position, [20, 20]);
      assert.equal(result.historyIndex, 1);
      assert.equal(result.undoAngle, null);
      assert.equal(result.floatingAfterUndo, false);
      assert.deepEqual(result.restoredPixel, [50, 120, 220, 255]);
    },
  },
  {
    name: 'mouse side buttons trigger undo and redo without starting drawing or browser navigation',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(64, 48, '00000000');
        state.view = { x: 180, y: 120, scale: 1 };
        state.primary = [230, 40, 50, 255];
        state.stylusSize = 5;
        setTool('stylus');
        renderBase();
        const bounds = getDocumentClientRect().documentBounds;
        __sendPointer(viewCanvas, 'pointerdown', bounds.left + 20, bounds.top + 20, 823, 0);
        __sendPointer(document, 'pointerup', bounds.left + 20, bounds.top + 20, 823, 0);
        await __waitForDrawing();
        const drawnIndex = state.historyIndex;
        const makePointer = button => new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          clientX: bounds.left + 20,
          clientY: bounds.top + 20,
          pointerId: 824 + button,
          pointerType: 'mouse',
          isPrimary: true,
          button,
          buttons: button === 3 ? 8 : 16,
        });
        const undoPointer = makePointer(3);
        viewCanvas.dispatchEvent(undoPointer);
        const undoAux = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 3 });
        viewCanvas.dispatchEvent(undoAux);
        const afterUndo = {
          index: state.historyIndex,
          drawing: drawing !== null,
          pixel: Array.from(activeLayer().canvas.getContext('2d').getImageData(20, 20, 1, 1).data),
        };
        const redoPointer = makePointer(4);
        viewCanvas.dispatchEvent(redoPointer);
        const redoAux = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 4 });
        viewCanvas.dispatchEvent(redoAux);
        return {
          drawnIndex,
          undoPrevented: undoPointer.defaultPrevented && undoAux.defaultPrevented,
          redoPrevented: redoPointer.defaultPrevented && redoAux.defaultPrevented,
          afterUndo,
          afterRedo: {
            index: state.historyIndex,
            drawing: drawing !== null,
            pixel: Array.from(activeLayer().canvas.getContext('2d').getImageData(20, 20, 1, 1).data),
          },
        };
      })()`);
      assert.ok(result.drawnIndex > 0);
      assert.equal(result.undoPrevented, true);
      assert.equal(result.redoPrevented, true);
      assert.equal(result.afterUndo.index, result.drawnIndex - 1);
      assert.equal(result.afterUndo.drawing, false);
      assert.deepEqual(result.afterUndo.pixel, [0, 0, 0, 0]);
      assert.equal(result.afterRedo.index, result.drawnIndex);
      assert.equal(result.afterRedo.drawing, false);
      assert.deepEqual(result.afterRedo.pixel, [230, 40, 50, 255]);
    },
  },
  {
    name: 'brush input modifies real Canvas pixels and keyboard undo/redo restore them',
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(64, 64, '000000FF');
        state.view = { x: 220, y: 160, scale: 1 };
        state.primary = [240, 20, 30, 255];
        state.stylusSize = 5;
        setTool('stylus');
        renderBase();
        const rect = getDocumentClientRect();
        const x = rect.documentBounds.left + 20;
        const y = rect.documentBounds.top + 20;
        __sendPointer(viewCanvas, 'pointerdown', x, y, 701);
        __sendPointer(document, 'pointermove', x + 8, y + 3, 701);
        __sendPointer(document, 'pointerup', x + 8, y + 3, 701);
      })()`);
      await browser.evaluate('__waitForDrawing()');
      const afterDraw = await browser.evaluate(`({
        pixel: Array.from(state.layers[0].canvas.getContext('2d').getImageData(20, 20, 1, 1).data),
        historyIndex: state.historyIndex,
        drawingFinished: drawing === null,
      })`);
      assert.deepEqual(afterDraw.pixel, [240, 20, 30, 255]);
      assert.ok(afterDraw.historyIndex > 0);
      assert.equal(afterDraw.drawingFinished, true);

      await browser.press('z', 'KeyZ', 90, 2);
      const undone = await browser.evaluate(`Array.from(state.layers[0].canvas.getContext('2d').getImageData(20, 20, 1, 1).data)`);
      assert.deepEqual(undone, [0, 0, 0, 255]);
      await browser.press('z', 'KeyZ', 90, 10);
      const redone = await browser.evaluate(`Array.from(state.layers[0].canvas.getContext('2d').getImageData(20, 20, 1, 1).data)`);
      assert.deepEqual(redone, [240, 20, 30, 255]);
    },
  },
  {
    name: 'batched brush processing drains a densely sampled input queue without losing its endpoint',
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(256, 256, '00000000');
        state.view = { x: 220, y: 160, scale: 1 };
        state.primary = [35, 120, 230, 255];
        state.stylusSize = 3;
        setTool('stylus');
        renderBase();
        const bounds = getDocumentClientRect().documentBounds;
        const startX = bounds.left + 20;
        const startY = bounds.top + 32;
        __sendPointer(viewCanvas, 'pointerdown', startX, startY, 702);
        const points = Array.from({ length: 4096 }, (_, index) => ({
          x: 20 + index * 160 / 4095,
          y: 32 + index * 160 / 4095,
        }));
        queueDrawingPoints(drawing, points);
        __sendPointer(document, 'pointerup', bounds.left + 180, bounds.top + 192, 702);
      })()`);
      await browser.evaluate('__waitForDrawing()');
      const result = await browser.evaluate(`({
        pixel: Array.from(activeLayer().canvas.getContext('2d').getImageData(100, 112, 1, 1).data),
        historyIndex: state.historyIndex,
        drawingFinished: drawing === null,
        pendingPoints: drawing?.queue.length || 0,
      })`);
      assert.deepEqual(result.pixel, [35, 120, 230, 255]);
      assert.ok(result.historyIndex > 0);
      assert.equal(result.drawingFinished, true);
      assert.equal(result.pendingPoints, 0);
    },
  },
  {
    name: 'brush partial-alpha pixels match native Canvas source-over at very low alpha',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(64, 32, '00000000');
        state.view = { x: 220, y: 160, scale: 1 };
        state.stylusSize = 1;
        setTool('stylus');
        renderBase();
        const surface = activeLayer().canvas;
        const layerContext = surface.getContext('2d');
        const samples = [
          { destination: [119, 163, 129, 7], source: [103, 63, 79, 1] },
          { destination: [167, 25, 180, 11], source: [34, 208, 92, 1] },
          { destination: [12, 210, 77, 3], source: [240, 20, 200, 2] },
          { destination: [250, 1, 40, 17], source: [5, 245, 180, 9] },
          { destination: [10, 20, 30, 96], source: [240, 120, 60, 128] },
        ];
        const bounds = getDocumentClientRect().documentBounds;
        const results = [];
        for (let index = 0; index < samples.length; index++) {
          const { destination, source } = samples[index];
          const x = 4 + index * 4;
          const y = 12;
          layerContext.fillStyle = layerColorCss(destination);
          layerContext.fillRect(x, y, 1, 1);
          const expectedCanvas = document.createElement('canvas');
          expectedCanvas.width = 1;
          expectedCanvas.height = 1;
          const expectedContext = expectedCanvas.getContext('2d', { willReadFrequently: true });
          expectedContext.fillStyle = layerColorCss(destination);
          expectedContext.fillRect(0, 0, 1, 1);
          expectedContext.fillStyle = layerColorCss(source);
          expectedContext.fillRect(0, 0, 1, 1);
          const expected = [...expectedContext.getImageData(0, 0, 1, 1).data];
          state.primary = source.slice();
          const clientX = bounds.left + x + 0.25;
          const clientY = bounds.top + y + 0.25;
          const pointerId = 7810 + index;
          __sendPointer(viewCanvas, 'pointerdown', clientX, clientY, pointerId, 0);
          __sendPointer(document, 'pointerup', clientX, clientY, pointerId, 0);
          await __waitForDrawing();
          const actual = [...layerContext.getImageData(x, y, 1, 1).data];
          results.push({ expected, actual });
        }
        return results;
      })()`);
      for (let index = 0; index < result.length; index++) {
        assert.deepEqual(result[index].actual, result[index].expected, `sample ${index}: ${JSON.stringify(result[index])}`);
      }
    },
  },
  {
    name: 'brush queue compaction preserves exact raster stamp coverage near integer boundaries',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const points = Array.from({ length: 1025 }, (_, index) => ({
          x: 10.1 + index * 0.0001,
          y: index % 2 ? 11.05 : 10.95,
        }));
        const active = {
          W: 128,
          H: 128,
          size: 1,
          lastX: 10.1,
          lastY: 10.95,
          queue: points.slice(),
          queueIndex: 0,
          nextQueueCompactionAt: 1024,
        };
        const anchor = { x: active.lastX, y: active.lastY };
        const before = [...collectBrushStampCoverage(active, active.queue, anchor)].sort();
        compactDrawingQueue(active);
        const after = [...collectBrushStampCoverage(active, active.queue, anchor)].sort();
        return {
          beforeCount: before.length,
          afterCount: after.length,
          sameCoverage: JSON.stringify(before) === JSON.stringify(after),
          queueLength: active.queue.length,
          last: active.queue.at(-1),
        };
      })()`);
      assert.equal(result.sameCoverage, true);
      assert.equal(result.beforeCount, result.afterCount);
      assert.ok(Math.abs(result.last.x - 10.2024) < 1e-12);
      assert.equal(result.last.y, 10.95);
      assert.ok(result.queueLength < 600, JSON.stringify(result));
    },
  },
  {
    name: 'brush stamps crossing into a selection can start outside it while remaining pixel-clipped',
    freshPage: true,
    run: async browser => {
      const results = await browser.evaluate(`(async () => {
        const paintAcrossSelectionEdge = async (selection, pointerId) => {
          initCanvas(48, 32, '00000000');
          state.view = { x: 220, y: 160, scale: 1 };
          state.primary = [230, 40, 70, 255];
          state.stylusSize = 5;
          state.selection = selection;
          setTool('stylus');
          renderBase();
          const bounds = getDocumentClientRect().documentBounds;
          const x = bounds.left + 19.25;
          const y = bounds.top + 12.25;
          __sendPointer(viewCanvas, 'pointerdown', x, y, pointerId, 0);
          __sendPointer(document, 'pointerup', x, y, pointerId, 0);
          await __waitForDrawing();
          const context = activeLayer().canvas.getContext('2d');
          return {
            selectedOverlap: [...context.getImageData(20, 12, 1, 1).data],
            outsideSelection: [...context.getImageData(19, 12, 1, 1).data],
            selectedCorner: [...context.getImageData(20, 10, 1, 1).data],
            finished: drawing === null,
            historyIndex: state.historyIndex,
          };
        };
        const rectangular = await paintAcrossSelectionEdge({ type: 'rect', x: 20, y: 10, w: 10, h: 5 }, 7820);
        const mask = createEmptySelectionMask(48, 32);
        mask.count = maskSetRect(mask, 20, 10, 30, 15);
        mask.bounds = getMaskBounds(mask);
        const masked = await paintAcrossSelectionEdge(mask, 7822);
        return { rectangular, masked };
      })()`);
      for (const [kind, entry] of Object.entries(results)) {
        assert.deepEqual(entry.selectedOverlap, [230, 40, 70, 255], kind);
        assert.deepEqual(entry.outsideSelection, [0, 0, 0, 0], kind);
        assert.deepEqual(entry.selectedCorner, [230, 40, 70, 255], kind);
        assert.equal(entry.finished, true, kind);
        assert.ok(entry.historyIndex > 0, kind);
      }
    },
  },
  {
    name: 'odd brush cursor aligns with the snapped stamp bounds on the grid',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(96, 72, '00000000');
        state.view = { x: 24, y: 18, scale: 2 };
        state.gridEnabled = true;
        state.gridSize = 10;
        state.stylusSize = 5;
        state.tool = 'stylus';
        refreshCanvasRect();
        const rect = viewCanvas.getBoundingClientRect();
        const clientX = rect.left + state.view.x + 14.4 * state.view.scale;
        const clientY = rect.top + state.view.y + 16.6 * state.view.scale;
        __sendPointer(viewCanvas, 'pointermove', clientX, clientY, 7821, -1);
        const snapped = snapGridPointToCanvas({ x: 14.4, y: 16.6 });
        const stampX = Math.floor(snapped.x) - Math.floor(state.stylusSize / 2);
        const stampY = Math.floor(snapped.y) - Math.floor(state.stylusSize / 2);
        const expected = [
          viewCanvasRect.left + state.view.x + stampX * state.view.scale,
          viewCanvasRect.top + state.view.y + stampY * state.view.scale,
        ];
        return {
          actual: [Number.parseFloat(brushCursor.style.left), Number.parseFloat(brushCursor.style.top)],
          expected,
          snapped,
        };
      })()`);
      assert.ok(Math.abs(result.actual[0] - result.expected[0]) < 0.001, JSON.stringify(result));
      assert.ok(Math.abs(result.actual[1] - result.expected[1]) < 0.001, JSON.stringify(result));
    },
  },
  {
    name: 'brush preserves partial alpha and writes across tile boundaries',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(512, 32, '00000000');
        state.gridEnabled = false;
        state.gridSize = 1;
        state.view = { x: 220, y: 160, scale: 1 };
        state.primary = [30, 190, 80, 128];
        state.stylusSize = 1;
        setTool('stylus');
        renderBase();
        const bounds = getDocumentClientRect().documentBounds;
        __sendPointer(viewCanvas, 'pointerdown', bounds.left + 255, bounds.top + 16, 711);
        __sendPointer(document, 'pointermove', bounds.left + 256, bounds.top + 16, 711);
        __sendPointer(document, 'pointerup', bounds.left + 256, bounds.top + 16, 711);
        await __waitForDrawing();
        const context = activeLayer().canvas.getContext('2d');
        return {
          left: Array.from(context.getImageData(255, 16, 1, 1).data),
          right: Array.from(context.getImageData(256, 16, 1, 1).data),
          tileCount: activeLayer().canvas.tiles.size,
          finished: drawing === null,
        };
      })()`);
      for (const pixel of [result.left, result.right]) {
        assert.ok(Math.abs(pixel[0] - 30) <= 1, JSON.stringify({ pixel, left: result.left, right: result.right }));
        assert.ok(Math.abs(pixel[1] - 190) <= 1);
        assert.ok(Math.abs(pixel[2] - 80) <= 1);
      }
      assert.ok(result.left[3] >= 128 && result.left[3] < 255);
      assert.ok(result.right[3] >= 128 && result.right[3] < 255);
      assert.equal(result.tileCount, 2);
      assert.equal(result.finished, true);
    },
  },
  {
    freshPage: true,
    name: 'each destination pixel receives brush opacity only once per pointer stroke for both mouse buttons',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(80, 48, '00000000');
        state.view = { x: 220, y: 160, scale: 1 };
        refreshCanvasRect();
        state.primary = [240, 20, 30, 96];
        state.secondary = [20, 80, 220, 128];
        state.stylusSize = 5;
        setTool('stylus');
        renderBase();
        const bounds = getDocumentClientRect().documentBounds;
        const leftX = bounds.left + 10.2;
        const leftY = bounds.top + 20.2;
        __sendPointer(viewCanvas, 'pointerdown', leftX, leftY, 714, 0);
        for (let index = 1; index <= 8; index++) {
          __sendPointer(document, 'pointermove', leftX + index * 0.1, leftY + index * 0.05, 714, 0);
        }
        __sendPointer(document, 'pointermove', leftX + 1.2, leftY, 714, 0);
        __sendPointer(document, 'pointermove', leftX + 2.2, leftY, 714, 0);
        __sendPointer(document, 'pointerup', leftX + 2.2, leftY, 714, 0);
        await __waitForDrawing();

        const rightX = bounds.left + 40.2;
        const rightY = bounds.top + 20.2;
        __sendPointer(viewCanvas, 'pointerdown', rightX, rightY, 715, 2);
        for (let index = 1; index <= 8; index++) {
          __sendPointer(document, 'pointermove', rightX + index * 0.1, rightY + index * 0.05, 715, 2);
        }
        __sendPointer(document, 'pointermove', rightX + 1.2, rightY, 715, 2);
        __sendPointer(document, 'pointerup', rightX + 1.2, rightY, 715, 2);
        await __waitForDrawing();

        const context = activeLayer().canvas.getContext('2d');
        return {
          leftStart: Array.from(context.getImageData(10, 20, 1, 1).data),
          leftOverlap: Array.from(context.getImageData(12, 20, 1, 1).data),
          leftTrail: Array.from(context.getImageData(14, 20, 1, 1).data),
          rightStart: Array.from(context.getImageData(40, 20, 1, 1).data),
          rightOverlap: Array.from(context.getImageData(42, 20, 1, 1).data),
          historyIndex: state.historyIndex,
          finished: drawing === null,
        };
      })()`);
      for (const pixel of [result.leftStart, result.leftOverlap, result.leftTrail]) {
        assert.ok(Math.abs(pixel[0] - 240) <= 1);
        assert.ok(Math.abs(pixel[1] - 20) <= 1);
        assert.ok(Math.abs(pixel[2] - 30) <= 1);
        assert.equal(pixel[3], 96);
      }
      for (const pixel of [result.rightStart, result.rightOverlap]) {
        assert.ok(Math.abs(pixel[0] - 20) <= 1);
        assert.ok(Math.abs(pixel[1] - 80) <= 1);
        assert.ok(Math.abs(pixel[2] - 220) <= 1);
        assert.equal(pixel[3], 128);
      }
      assert.ok(result.historyIndex > 0);
      assert.equal(result.finished, true);
    },
  },
  {
    name: 'painting with the existing base color does not materialize redundant tiles',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(600, 600, 'FFFFFFFF');
        state.view = { x: 120, y: 90, scale: 1 };
        state.primary = [255, 255, 255, 255];
        state.stylusSize = 300;
        setTool('stylus');
        renderBase();
        const bounds = getDocumentClientRect().documentBounds;
        const x = bounds.left + 300;
        const y = bounds.top + 300;
        __sendPointer(viewCanvas, 'pointerdown', x, y, 713);
        __sendPointer(document, 'pointerup', x, y, 713);
        await __waitForDrawing();
        const surface = activeLayer().canvas;
        const context = surface.getContext('2d');
        return {
          tileCount: surface.tiles.size,
          centerTile: !!surface.getTile(1, 1, false),
          touchedTiles: [[0, 0], [1, 0], [0, 1], [1, 1]].map(([tx, ty]) => !!surface.getTile(tx, ty, false)),
          samples: [[255, 255], [256, 255], [255, 256], [256, 256], [300, 300], [400, 400]]
            .map(([px, py]) => Array.from(context.getImageData(px, py, 1, 1).data)),
          historyIndex: state.historyIndex,
          drawingFinished: drawing === null,
        };
      })()`);
      assert.equal(result.tileCount, 0);
      assert.equal(result.centerTile, false);
      assert.deepEqual(result.touchedTiles, [false, false, false, false]);
      for (const pixel of result.samples) assert.deepEqual(pixel, [255, 255, 255, 255]);
      assert.equal(result.historyIndex, 0);
      assert.equal(result.drawingFinished, true);
    },
  },
  {
    name: 'large masked brush yields during a single stamp and keeps event-loop tasks bounded',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(2048, 2048, '00000000');
        state.view = { x: 120, y: 90, scale: 0.25 };
        state.gridEnabled = false;
        state.primary = [220, 30, 60, 255];
        state.stylusSize = 1500;
        const selection = createPackedMask(2048, 2048);
        maskSetRange(selection, 0, 2048 * 2048 - 1, true);
        selection.count = 2048 * 2048 - 1;
        selection.bounds = { x: 0, y: 0, w: 2048, h: 2048 };
        state.selection = selection;
        setTool('stylus');
        renderBase();
        const bounds = getDocumentClientRect().documentBounds;
        const point = { x: bounds.left + 1024 * state.view.scale, y: bounds.top + 1024 * state.view.scale };
        let lastTick = performance.now();
        let maxTickGap = 0;
        let tickCount = 0;
        let longTaskCount = 0;
        let longTaskObserver = null;
        if (typeof PerformanceObserver === 'function' && PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
          longTaskObserver = new PerformanceObserver(entries => {
            longTaskCount += entries.getEntries().length;
          });
          longTaskObserver.observe({ type: 'longtask', buffered: false });
        }
        const timer = setInterval(() => {
          const now = performance.now();
          maxTickGap = Math.max(maxTickGap, now - lastTick);
          lastTick = now;
          tickCount++;
        }, 2);
        __sendPointer(viewCanvas, 'pointerdown', point.x, point.y, 751);
        __sendPointer(document, 'pointerup', point.x, point.y, 751);
        try {
          await __waitForDrawing();
        } finally {
          clearInterval(timer);
          longTaskObserver?.disconnect();
        }
        return {
          maxTickGap,
          tickCount,
          longTaskCount,
          drawingFinished: drawing === null,
          historyIndex: state.historyIndex,
          pixel: Array.from(activeLayer().canvas.getContext('2d').getImageData(1024, 1024, 1, 1).data),
          paintedTileCount: activeLayer().canvas.tiles.size,
        };
      })()`);
      assert.equal(result.drawingFinished, true);
      assert.ok(result.historyIndex > 0);
      assert.deepEqual(result.pixel, [220, 30, 60, 255]);
      assert.ok(result.paintedTileCount > 0);
      assert.ok(result.tickCount > 4, 'The browser must receive multiple timer callbacks while processing one large stamp.');
      assert.equal(result.longTaskCount, 0, 'A brush processing task must not exceed the browser long-task threshold.');
      assert.ok(result.maxTickGap < 100, `The browser event loop was not serviced for ${result.maxTickGap.toFixed(1)} ms.`);
    },
  },
  {
    name: 'large brush work yields to the browser and cancellation restores the sparse layer',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(2048, 2048, '00000000');
        state.view = { x: 120, y: 90, scale: 0.25 };
        state.primary = [220, 30, 60, 255];
        state.stylusSize = 1500;
        setTool('stylus');
        renderBase();
        const bounds = getDocumentClientRect().documentBounds;
        const x = bounds.left + 512 * state.view.scale;
        const y = bounds.top + 512 * state.view.scale;
        __sendPointer(viewCanvas, 'pointerdown', x, y, 712);
        const active = drawing;
        const yielded = !!active?.processing;
        const touchedTiles = active?.tiles.size || 0;
        __sendPointer(document, 'pointercancel', x, y, 712);
        await new Promise(resolve => setTimeout(resolve, 40));
        return {
          yielded,
          touchedTiles,
          processingSettled: active?.processing === false,
          drawingFinished: drawing === null,
          allocatedTiles: state.layers[0].canvas.tiles.size,
          historyIndex: state.historyIndex,
          pixel: Array.from(state.layers[0].canvas.getContext('2d').getImageData(512, 512, 1, 1).data),
        };
      })()`);
      assert.equal(result.yielded, true);
      assert.ok(result.touchedTiles > 0);
      assert.equal(result.processingSettled, true);
      assert.equal(result.drawingFinished, true);
      assert.equal(result.allocatedTiles, 0);
      assert.equal(result.historyIndex, 0);
      assert.deepEqual(result.pixel, [0, 0, 0, 0]);
    },
  },
  {
    freshPage: true,
    name: 'copy, paste and sparse-mask cut preserve exact pixels and release the temporary canvas',
    run: async browser => {
      const copied = await browser.evaluate(`(async () => {
        window.alert = () => {};
        initCanvas(12, 10, '00000000');
        const context = activeLayer().canvas.getContext('2d');
        context.fillStyle = 'rgb(200, 10, 20)';
        context.fillRect(2, 3, 2, 2);
        state.selection = { type: 'rect', x: 2, y: 3, w: 2, h: 2 };
        const copyEvent = new ClipboardEvent('copy', { bubbles: true, cancelable: true });
        document.dispatchEvent(copyEvent);
        if (!internalClipboard) throw new Error('Copy event did not populate the internal clipboard.');
        const sourcePixel = Array.from(activeLayer().canvas.getContext('2d').getImageData(2, 3, 1, 1).data);
        const releasedCanvas = internalClipboard.canvas === null;
        const clipboardSurface = internalClipboard.surface;
        const pasted = await pasteInternalClipboard();
        const retainedSurface = internalClipboard.surface === clipboardSurface;
        const floating = state.floating;
        const pastedPixel = Array.from(floating.canvas.getContext('2d').getImageData(0, 0, 1, 1).data);
        return {
          defaultPrevented: copyEvent.defaultPrevented,
          sourcePixel,
          releasedCanvas,
          retainedSurface,
          pasted,
          floatingSize: [floating.w, floating.h],
          pastedPixel,
        };
      })()`);
      assert.equal(copied.defaultPrevented, true);
      assert.deepEqual(copied.sourcePixel, [200, 10, 20, 255]);
      assert.equal(copied.releasedCanvas, true);
      assert.equal(copied.retainedSurface, true);
      assert.equal(copied.pasted, true);
      assert.deepEqual(copied.floatingSize, [2, 2]);
      assert.deepEqual(copied.pastedPixel, [200, 10, 20, 255]);

      const cut = await browser.evaluate(`(async () => {
        initCanvas(6, 6, '000000FF');
        const context = activeLayer().canvas.getContext('2d');
        context.fillStyle = 'rgb(180, 40, 70)';
        context.fillRect(0, 0, 6, 6);
        const mask = createPackedMask(6, 6);
        for (const index of [7, 15]) maskSetRange(mask, index, (index) + 1, true);
        mask.count = 2;
        mask.bounds = { x: 1, y: 1, w: 3, h: 2 };
        state.selection = { type: 'mask', ...mask };
        const before = state.historyIndex;
        const cutEvent = new ClipboardEvent('cut', { bubbles: true, cancelable: true });
        document.dispatchEvent(cutEvent);
        const copiedSurface = internalClipboard.surface;
        const copiedContext = copiedSurface.getContext('2d');
        const pixels = [
          Array.from(context.getImageData(1, 1, 1, 1).data),
          Array.from(context.getImageData(2, 1, 1, 1).data),
          Array.from(context.getImageData(3, 2, 1, 1).data),
        ];
        const copiedPixels = [
          Array.from(copiedContext.getImageData(0, 0, 1, 1).data),
          Array.from(copiedContext.getImageData(1, 0, 1, 1).data),
          Array.from(copiedContext.getImageData(2, 1, 1, 1).data),
        ];
        return {
          defaultPrevented: cutEvent.defaultPrevented,
          pixels,
          copiedPixels,
          width: copiedSurface.width,
          height: copiedSurface.height,
          historyAdvanced: state.historyIndex > before,
        };
      })()`);
      assert.equal(cut.defaultPrevented, true);
      assert.deepEqual(cut.pixels, [
        [0, 0, 0, 0],
        [180, 40, 70, 255],
        [0, 0, 0, 0],
      ]);
      assert.deepEqual(cut.copiedPixels, [
        [180, 40, 70, 255],
        [0, 0, 0, 0],
        [180, 40, 70, 255],
      ]);
      assert.deepEqual([cut.width, cut.height], [3, 2]);
      assert.equal(cut.historyAdvanced, true);
      await browser.evaluate('undo()');
      assert.deepEqual(await browser.evaluate('Array.from(activeLayer().canvas.getContext("2d").getImageData(1, 1, 1, 1).data)'), [180, 40, 70, 255]);
      const guards = await browser.evaluate(`(() => {
        const originalSaving = savingProject;
        const originalRecovery = documentRecoveryRequired;
        const originalSelection = state.selection;
        const originalFloating = state.floating;
        const originalFocus = document.activeElement;
        const invoke = cut => {
          let prevented = false;
          handleClipboard(cut, { preventDefault() { prevented = true; } });
          return prevented;
        };
        savingProject = true;
        const blockedWhileSaving = invoke(false);
        savingProject = originalSaving;
        documentRecoveryRequired = true;
        const blockedForRecovery = invoke(false);
        documentRecoveryRequired = originalRecovery;
        const input = document.createElement('input');
        document.body.append(input);
        input.focus();
        const ignoredInInput = invoke(false);
        input.remove();
        if (originalFocus?.isConnected) originalFocus.focus?.();
        state.selection = null;
        state.floating = null;
        const ignoredEmptyCut = invoke(true);
        state.selection = { type: 'rect', x: state.canvasW + 10, y: 0, w: 2, h: 2 };
        const ignoredOutsideCopy = invoke(false);
        state.selection = originalSelection;
        state.floating = originalFloating;
        savingProject = originalSaving;
        documentRecoveryRequired = originalRecovery;
        return { blockedWhileSaving, blockedForRecovery, ignoredInInput, ignoredEmptyCut, ignoredOutsideCopy };
      })()`);
      assert.deepEqual(guards, {
        blockedWhileSaving: true,
        blockedForRecovery: true,
        ignoredInInput: false,
        ignoredEmptyCut: false,
        ignoredOutsideCopy: false,
      });
    },
  },
  {
    name: 'clipboard PNG rows preserve a surface base color and transparent tile overrides',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const surface = new LayerSurface(513, 2);
        surface.setBaseColor([30, 60, 90, 255], false);
        surface.setSolidTile(1, 0, [0, 0, 0, 0], false);
        const blob = await layerSurfaceToPngBlob(surface);
        const bitmap = await createImageBitmap(blob);
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        context.drawImage(bitmap, 0, 0);
        const pixels = [
          Array.from(context.getImageData(0, 0, 1, 1).data),
          Array.from(context.getImageData(256, 0, 1, 1).data),
          Array.from(context.getImageData(512, 0, 1, 1).data),
        ];
        bitmap.close();
        return pixels;
      })()`);
      assert.deepEqual(result, [
        [30, 60, 90, 255],
        [0, 0, 0, 0],
        [30, 60, 90, 255],
      ]);
    },
  },
  {
    name: 'sparse mask copy and clear visit only selected pixels on a large base-color surface',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const source = new LayerSurface(9000, 8000);
        source.setBaseColor([22, 88, 154, 255], false);
        const mask = createPackedMask(9000, 8000);
        maskSetRange(mask, 20 * 9000 + 10, (20 * 9000 + 10) + 1, true);
        maskSetRange(mask, 7990 * 9000 + 8990, (7990 * 9000 + 8990) + 1, true);
        mask.count = 2;
        mask.bounds = { x: 10, y: 20, w: 8981, h: 7971 };
        const copied = copyLayerSurfaceRegion(source, { x: 0, y: 0, w: 9000, h: 8000 }, mask);
        const copiedContext = copied.getContext('2d');
        const copiedPixels = [
          Array.from(copiedContext.getImageData(10, 20, 1, 1).data),
          Array.from(copiedContext.getImageData(11, 20, 1, 1).data),
          Array.from(copiedContext.getImageData(8990, 7990, 1, 1).data),
        ];
        const copiedTiles = copied.tiles.size;
        clearLayerSurfaceRegion(source, { x: 0, y: 0, w: 9000, h: 8000 }, mask);
        const sourceContext = source.getContext('2d');
        const clearedPixels = [
          Array.from(sourceContext.getImageData(10, 20, 1, 1).data),
          Array.from(sourceContext.getImageData(11, 20, 1, 1).data),
          Array.from(sourceContext.getImageData(8990, 7990, 1, 1).data),
        ];
        return { copiedPixels, copiedTiles, clearedPixels, sourceTiles: source.tiles.size };
      })()`);
      assert.deepEqual(result.copiedPixels, [
        [22, 88, 154, 255],
        [0, 0, 0, 0],
        [22, 88, 154, 255],
      ]);
      assert.equal(result.copiedTiles, 2);
      assert.deepEqual(result.clearedPixels, [
        [0, 0, 0, 0],
        [22, 88, 154, 255],
        [0, 0, 0, 0],
      ]);
      assert.equal(result.sourceTiles, 2);
    },
  },
  {
    name: 'base-color changes participate in rollback and undo redo without losing tile exceptions',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(512, 512, '224466FF');
        const layer = activeLayer();
        const surface = layer.canvas;
        surface.setSolidTile(0, 0, [190, 40, 70, 255], false);
        const transaction = beginDocumentMutation();
        transaction.captureBaseColor(layer);
        surface.setBaseColor([20, 120, 220, 255]);
        const rolledBack = transaction.rollback();
        const rollbackPixels = [
          Array.from(surface.getContext('2d').getImageData(1, 1, 1, 1).data),
          Array.from(surface.getContext('2d').getImageData(300, 300, 1, 1).data),
        ];
        const edit = beginDocumentMutation();
        runDocumentMutation(edit, () => {
          edit.captureBaseColor(layer);
          surface.setBaseColor([20, 120, 220, 255]);
          pushHistory();
        });
        edit.commit();
        const afterEdit = Array.from(surface.getContext('2d').getImageData(300, 300, 1, 1).data);
        undo();
        const afterUndo = [
          Array.from(surface.getContext('2d').getImageData(1, 1, 1, 1).data),
          Array.from(surface.getContext('2d').getImageData(300, 300, 1, 1).data),
        ];
        redo();
        const afterRedo = [
          Array.from(surface.getContext('2d').getImageData(1, 1, 1, 1).data),
          Array.from(surface.getContext('2d').getImageData(300, 300, 1, 1).data),
        ];
        return { rolledBack, rollbackPixels, afterEdit, afterUndo, afterRedo, tilesAfterRedo: surface.tiles.size };
      })()`);
      assert.equal(result.rolledBack, true);
      assert.deepEqual(result.rollbackPixels, [
        [190, 40, 70, 255],
        [34, 68, 102, 255],
      ]);
      assert.deepEqual(result.afterEdit, [20, 120, 220, 255]);
      assert.deepEqual(result.afterUndo, [
        [190, 40, 70, 255],
        [34, 68, 102, 255],
      ]);
      assert.deepEqual(result.afterRedo, [
        [20, 120, 220, 255],
        [20, 120, 220, 255],
      ]);
      assert.equal(result.tilesAfterRedo, 0);
    },
  },
  {
    freshPage: true,
    name: 'clipboard image Blob decoding uses createImageBitmap without an HTML Image fallback',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(16, 12, '00000000');
        const source = document.createElement('canvas');
        source.width = 3;
        source.height = 2;
        const context = source.getContext('2d');
        context.fillStyle = '#d02040';
        context.fillRect(0, 0, 2, 2);
        context.fillStyle = '#2050d0';
        context.fillRect(2, 0, 1, 2);
        const blob = await new Promise(resolve => source.toBlob(resolve, 'image/png'));
        const nativeImage = window.Image;
        window.Image = function() { throw new Error('HTML Image fallback must not be constructed.'); };
        try {
          const pasted = await tryPasteFromBlob(blob);
          const floating = state.floating;
          const context = floating.canvas.getContext('2d');
          return {
            pasted,
            dimensions: [floating.w, floating.h],
            leftPixel: Array.from(context.getImageData(0, 0, 1, 1).data),
            rightPixel: Array.from(context.getImageData(2, 0, 1, 1).data),
          };
        } finally {
          window.Image = nativeImage;
        }
      })()`);
      assert.equal(result.pasted, true);
      assert.deepEqual(result.dimensions, [3, 2]);
      assert.deepEqual(result.leftPixel, [208, 32, 64, 255]);
      assert.deepEqual(result.rightPixel, [32, 80, 208, 255]);
    },
  },
  {
    name: 'clipboard PNG streaming handles very wide sparse images without a full-width row buffer',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const surface = createLayerSurface(100000, 1);
        surface.setSolidTile(256, 0, [21, 87, 153, 255]);
        const blob = await layerSurfaceToPngBlob(surface);
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let offset = 8;
        const idat = [];
        while (offset + 12 <= bytes.length) {
          const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, false);
          const type = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8));
          if (type === 'IDAT') idat.push(bytes.slice(offset + 8, offset + 8 + length));
          offset += length + 12;
          if (type === 'IEND') break;
        }
        const compressed = new Uint8Array(idat.reduce((sum, chunk) => sum + chunk.length, 0));
        let cursor = 0;
        for (const chunk of idat) { compressed.set(chunk, cursor); cursor += chunk.length; }
        const decompressor = new DecompressionStream('deflate');
        const writer = decompressor.writable.getWriter();
        const reader = decompressor.readable.getReader();
        const read = (async () => {
          const chunks = [];
          while (true) { const item = await reader.read(); if (item.done) break; chunks.push(item.value); }
          return chunks;
        })();
        await writer.write(compressed);
        await writer.close();
        const rawChunks = await read;
        const raw = new Uint8Array(rawChunks.reduce((sum, chunk) => sum + chunk.length, 0));
        cursor = 0;
        for (const chunk of rawChunks) { raw.set(chunk, cursor); cursor += chunk.length; }
        return {
          signature: Array.from(bytes.subarray(0, 8)),
          rawLength: raw.length,
          filter: raw[0],
          beforePixel: Array.from(raw.subarray(1 + 65535 * 4, 1 + 65536 * 4)),
          firstSolidPixel: Array.from(raw.subarray(1 + 65536 * 4, 1 + 65537 * 4)),
          afterTilePixel: Array.from(raw.subarray(1 + 65792 * 4, 1 + 65793 * 4)),
          blobSize: blob.size,
        };
      })()`);
      assert.deepEqual(result.signature, [137, 80, 78, 71, 13, 10, 26, 10]);
      assert.equal(result.rawLength, 400001);
      assert.ok(result.filter >= 0 && result.filter <= 4);
      assert.deepEqual(result.beforePixel, [0, 0, 0, 0]);
      assert.deepEqual(result.firstSolidPixel, [21, 87, 153, 255]);
      assert.deepEqual(result.afterTilePixel, [0, 0, 0, 0]);
      assert.ok(result.blobSize > 32);
    },
  },
  {
    name: 'copying a small area visits only intersecting tiles in a large sparse surface',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const source = createLayerSurface(200000, 200000);
        source.setSolidTile(10, 10, [9, 88, 177, 255]);
        source.setSolidTile(700, 700, [199, 44, 22, 255]);
        source.tileEntries = () => { throw new Error('Full tile enumeration is not allowed for a regional copy.'); };
        const copied = copyLayerSurfaceRegion(source, { x: 2560, y: 2560, w: 256, h: 256 });
        return {
          size: [copied.width, copied.height],
          tiles: copied.tiles.size,
          pixel: Array.from(copied.getContext('2d').getImageData(0, 0, 1, 1).data),
        };
      })()`);
      assert.deepEqual(result.size, [256, 256]);
      assert.equal(result.tiles, 1);
      assert.deepEqual(result.pixel, [9, 88, 177, 255]);
      const copiedTile = await browser.evaluate(`(() => {
        const source = createLayerSurface(512, 512);
        source.setSolidTile(0, 0, [9, 88, 177, 255]);
        const copied = copyLayerSurfaceRegion(source, { x: 0, y: 0, w: 256, h: 256 });
        const tile = copied.getTile(0, 0, false);
        return { solidColor: tile?.solidColor, hasCanvas: !!tile?._canvas, revision: copied.revision };
      })()`);
      assert.deepEqual(copiedTile.solidColor, [9, 88, 177, 255]);
      assert.equal(copiedTile.hasCanvas, false);
      assert.ok(copiedTile.revision > 0);
    },
  },
  {
    name: 'clearing an entire solid tile removes metadata without materializing a Canvas',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const surface = createLayerSurface(100000, 100000);
        surface.setSolidTile(0, 0, [17, 91, 203, 255]);
        surface.setSolidTile(390, 390, [33, 177, 89, 255]);
        const firstTile = surface.getTile(0, 0, false);
        const lastTile = surface.getTile(390, 390, false);
        const beforeRevision = surface.revision;
        surface.getContext('2d').clearRect(0, 0, 100000, 100000);
        return {
          tiles: surface.tiles.size,
          materialized: [!!firstTile._canvas, !!lastTile._canvas],
          revisionDelta: surface.revision - beforeRevision,
        };
      })()`);
      assert.equal(result.tiles, 0);
      assert.deepEqual(result.materialized, [false, false]);
      assert.equal(result.revisionDelta, 1);
    },
  },
  {
    name: 'lift, commit and crop retain exact pixels and are reversible',
    run: async browser => {
      const lifted = await browser.evaluate(`(async () => {
        initCanvas(12, 10, '00000000');
        state.gridEnabled = false;
        const context = activeLayer().canvas.getContext('2d');
        context.fillStyle = 'rgb(30, 140, 210)';
        context.fillRect(2, 3, 2, 2);
        state.selection = { type: 'rect', x: 2, y: 3, w: 2, h: 2 };
        const didLift = await liftSelectionAsync();
        const sourceAfterLift = Array.from(context.getImageData(2, 3, 1, 1).data);
        const floatingPixel = Array.from(state.floating.canvas.getContext('2d').getImageData(0, 0, 1, 1).data);
        const committed = commitFloating();
        const sourceAfterCommit = Array.from(context.getImageData(2, 3, 1, 1).data);
        return { didLift, sourceAfterLift, floatingPixel, committed, sourceAfterCommit, floatingCleared: state.floating === null };
      })()`);
      assert.equal(lifted.didLift, true);
      assert.deepEqual(lifted.sourceAfterLift, [0, 0, 0, 0]);
      assert.deepEqual(lifted.floatingPixel, [30, 140, 210, 255]);
      assert.equal(lifted.committed, true);
      assert.deepEqual(lifted.sourceAfterCommit, [30, 140, 210, 255]);
      assert.equal(lifted.floatingCleared, true);
      await browser.evaluate('undo()');
      assert.equal(await browser.evaluate('!!state.floating'), true);
      await browser.evaluate('redo()');
      assert.equal(await browser.evaluate('!!state.floating'), false);
      assert.deepEqual(await browser.evaluate('Array.from(activeLayer().canvas.getContext("2d").getImageData(2, 3, 1, 1).data)'), [30, 140, 210, 255]);

      const crop = await browser.evaluate(`(() => {
        initCanvas(12, 10, '000000FF');
        const context = activeLayer().canvas.getContext('2d');
        for (let y = 0; y < 10; y++) for (let x = 0; x < 12; x++) {
          context.fillStyle = 'rgb(' + x + ',' + y + ',90)';
          context.fillRect(x, y, 1, 1);
        }
        state.selection = { type: 'rect', x: 3, y: 2, w: 4, h: 3 };
        const result = cropToSelection();
        const pixel = Array.from(activeLayer().canvas.getContext('2d').getImageData(1, 1, 1, 1).data);
        return { result, width: state.canvasW, height: state.canvasH, pixel, selection: state.selection };
      })()`);
      assert.equal(crop.result, true);
      assert.deepEqual([crop.width, crop.height], [4, 3]);
      assert.deepEqual(crop.pixel, [4, 3, 90, 255]);
      assert.equal(crop.selection, null);
      await browser.evaluate('undo()');
      assert.deepEqual(await browser.evaluate('({ w: state.canvasW, h: state.canvasH })'), { w: 12, h: 10 });
      await browser.evaluate('redo()');
      assert.deepEqual(await browser.evaluate('({ w: state.canvasW, h: state.canvasH })'), { w: 4, h: 3 });
    },
  },
  {
    freshPage: true,
    name: 'text tool creates an editable field, rasterizes text to Canvas and supports undo/redo',
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(300, 200, '00000000');
        state.view = { x: 200, y: 150, scale: 1 };
        state.fontSize = 20;
        setTool('text');
        renderBase();
        const bounds = getDocumentClientRect().documentBounds;
        __sendPointer(viewCanvas, 'pointerdown', bounds.left + 30, bounds.top + 30, 955);
        __sendPointer(document, 'pointerup', bounds.left + 30, bounds.top + 30, 955, 0);
      })()`);
      const field = await browser.evaluate(`({
        created: !!state.textField,
        editable: state.textField?.el.isContentEditable,
        connected: !!state.textField?.el.isConnected,
      })`);
      assert.equal(field.created, true);
      assert.equal(field.editable, true);
      assert.equal(field.connected, true);

      const committed = await browser.evaluate(`(() => {
        state.textField.el.textContent = 'A';
        const result = rasterizeTextField(state.textField, false);
        const pixels = activeLayer().canvas.getContext('2d').getImageData(0, 0, state.canvasW, state.canvasH).data;
        let painted = 0;
        for (let index = 3; index < pixels.length; index += 4) if (pixels[index]) painted++;
        return { result, fieldRemoved: state.textField === null, painted, historyIndex: state.historyIndex };
      })()`);
      assert.equal(committed.result, true);
      assert.equal(committed.fieldRemoved, true);
      assert.ok(committed.painted > 0);
      assert.ok(committed.historyIndex > 0);
      await browser.evaluate('undo()');
      assert.equal(await browser.evaluate('activeLayer().canvas.getContext("2d").getImageData(0, 0, 300, 200).data.some((value, index) => index % 4 === 3 && value > 0)'), false);
      await browser.evaluate('redo()');
      assert.equal(await browser.evaluate('activeLayer().canvas.getContext("2d").getImageData(0, 0, 300, 200).data.some((value, index) => index % 4 === 3 && value > 0)'), true);
    },
  },
  {
    freshPage: true,
    name: 'text editor uses plaintext-only editing and strips rich HTML while preserving multiline text',
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(320, 220, '00000000');
        state.view = { x: 180, y: 140, scale: 1 };
        state.fontSize = 22;
        setTool('text');
        createTextField(34, 42, 'primary');
        state.textField.el.focus();
      })()`);

      const mode = await browser.evaluate(`(() => {
        const el = state.textField.el;
        return {
          attribute: el.getAttribute('contenteditable'),
          property: el.contentEditable,
          isContentEditable: el.isContentEditable,
          focused: document.activeElement === el,
        };
      })()`);
      assert.equal(mode.attribute, 'plaintext-only');
      assert.equal(mode.property, 'plaintext-only');
      assert.equal(mode.isContentEditable, true);
      assert.equal(mode.focused, true);

      const pasteRouting = await browser.evaluate(`(() => {
        const el = state.textField.el;
        const transfer = new DataTransfer();
        transfer.setData('text/html', '<b>Bold</b><div>Second <i>line</i></div>');
        transfer.setData('text/plain', 'Bold\\nSecond line');
        const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer });
        el.dispatchEvent(event);
        return { defaultPrevented: event.defaultPrevented, focusRetained: document.activeElement === el };
      })()`);
      assert.equal(pasteRouting.defaultPrevented, false, 'native Chromium paste must be allowed to apply plaintext-only semantics');
      assert.equal(pasteRouting.focusRetained, true);

      const inserted = await browser.evaluate(`(() => {
        const el = state.textField.el;
        const commandSucceeded = document.execCommand('insertHTML', false, '<b>Bold</b><div>Second <i>line</i></div>');
        return {
          commandSucceeded,
          text: getTextFieldText(state.textField),
          innerHTML: el.innerHTML,
          richElements: !!el.querySelector('b,i,strong,em,span,div,p'),
          previewText: state.textField.previewSignature?.text ?? null,
        };
      })()`);
      assert.equal(inserted.commandSucceeded, true);
      assert.equal(inserted.text, 'Bold\nSecond line');
      assert.equal(inserted.innerHTML, 'Bold\nSecond line');
      assert.equal(inserted.richElements, false, 'rich formatting elements must not enter the text editor DOM');
      assert.equal(inserted.previewText, 'Bold\nSecond line');

      await browser.insertText('!');
      await browser.waitFor("getTextFieldText(state.textField) === 'Bold\\nSecond line!'", 5000);
      assert.equal(await browser.evaluate('getTextFieldText(state.textField)'), 'Bold\nSecond line!');
    },
  },
  {
    freshPage: true,
    name: 'IME Enter confirms the active composition without committing the text field',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(240, 140, '00000000');
        state.view = { x: 180, y: 130, scale: 1 };
        setTool('text');
        createTextField(24, 24, 'primary');
        const field = state.textField;
        field.el.textContent = 'Composition text';
        handleTextFieldInput(field);
        const sendKey = (key, options = {}) => {
          const event = new KeyboardEvent('keydown', {
            key,
            bubbles: true,
            cancelable: true,
            isComposing: options.isComposing ?? false,
            keyCode: options.keyCode ?? (key === 'Enter' ? 13 : 27),
          });
          field.el.dispatchEvent(event);
          return { defaultPrevented: event.defaultPrevented, keyCode: event.keyCode, isComposing: event.isComposing };
        };
        const composingEnter = sendKey('Enter', { isComposing: true, keyCode: 13 });
        const legacyImeEnter = sendKey('Enter', { isComposing: false, keyCode: 229 });
        const retainedAfterIme = state.textField === field && field.el.isConnected;
        const historyBeforeCommit = state.historyIndex;
        const ordinaryEnter = sendKey('Enter', { isComposing: false, keyCode: 13 });
        const context = activeLayer().canvas.getContext('2d');
        const pixels = context.getImageData(0, 0, state.canvasW, state.canvasH).data;
        let painted = 0;
        for (let index = 3; index < pixels.length; index += 4) if (pixels[index]) painted++;
        return {
          composingEnter,
          legacyImeEnter,
          retainedAfterIme,
          historyBeforeCommit,
          ordinaryEnter,
          removedAfterOrdinaryEnter: state.textField === null,
          painted,
          historyAfterCommit: state.historyIndex,
        };
      })()`);
      assert.deepEqual(result.composingEnter, { defaultPrevented: false, keyCode: 13, isComposing: true });
      assert.deepEqual(result.legacyImeEnter, { defaultPrevented: false, keyCode: 229, isComposing: false });
      assert.equal(result.retainedAfterIme, true, 'IME Enter must leave the editable field attached.');
      assert.equal(result.historyBeforeCommit, 0, 'IME Enter must not create a document history entry.');
      assert.equal(result.ordinaryEnter.defaultPrevented, true, 'Ordinary Enter must still be handled by Paint.');
      assert.equal(result.removedAfterOrdinaryEnter, true);
      assert.ok(result.painted > 0, 'Ordinary Enter must still rasterize the text.');
      assert.equal(result.historyAfterCommit, 1);
    },
  },
  {
    freshPage: true,
    name: 'IME Escape dismisses the active composition without cancelling the text field',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(240, 140, '00000000');
        state.view = { x: 180, y: 130, scale: 1 };
        setTool('text');
        createTextField(24, 24, 'primary');
        const field = state.textField;
        field.el.textContent = 'Composition text';
        handleTextFieldInput(field);
        const sendKey = (key, options = {}) => {
          const event = new KeyboardEvent('keydown', {
            key,
            bubbles: true,
            cancelable: true,
            isComposing: options.isComposing ?? false,
            keyCode: options.keyCode ?? 27,
          });
          field.el.dispatchEvent(event);
          return { defaultPrevented: event.defaultPrevented, keyCode: event.keyCode, isComposing: event.isComposing };
        };
        const composingEscape = sendKey('Escape', { isComposing: true, keyCode: 27 });
        const legacyImeEscape = sendKey('Escape', { isComposing: false, keyCode: 229 });
        const retainedAfterIme = state.textField === field && field.el.isConnected;
        const historyBeforeCancel = state.historyIndex;
        const ordinaryEscape = sendKey('Escape', { isComposing: false, keyCode: 27 });
        const pixels = activeLayer().canvas.getContext('2d').getImageData(0, 0, state.canvasW, state.canvasH).data;
        let painted = 0;
        for (let index = 3; index < pixels.length; index += 4) if (pixels[index]) painted++;
        return {
          composingEscape,
          legacyImeEscape,
          retainedAfterIme,
          historyBeforeCancel,
          ordinaryEscape,
          removedAfterOrdinaryEscape: state.textField === null,
          painted,
          historyAfterCancel: state.historyIndex,
        };
      })()`);
      assert.deepEqual(result.composingEscape, { defaultPrevented: false, keyCode: 27, isComposing: true });
      assert.deepEqual(result.legacyImeEscape, { defaultPrevented: false, keyCode: 229, isComposing: false });
      assert.equal(result.retainedAfterIme, true, 'IME Escape must leave the editable field attached.');
      assert.equal(result.historyBeforeCancel, 0, 'IME Escape must not create a document history entry.');
      assert.equal(result.ordinaryEscape.defaultPrevented, true, 'Ordinary Escape must still be handled by Paint.');
      assert.equal(result.removedAfterOrdinaryEscape, true);
      assert.equal(result.painted, 0, 'Ordinary Escape must still discard uncommitted text.');
      assert.equal(result.historyAfterCancel, 0);
    },
  },
  {
    freshPage: true,
    name: 'text field keyboard geometry controls use coarse movement and preserve minimum dimensions',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(300, 180, '00000000');
        state.view = { x: 180, y: 130, scale: 1 };
        setTool('text');
        createTextField(30, 30, 'primary');
        const tf = state.textField;
        const west = tf.handles.w;
        const send = (key, modifiers = {}) => {
          const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
          west.dispatchEvent(event);
          return event.defaultPrevented;
        };
        const initial = { x: tf.canvasX, y: tf.canvasY, w: tf.canvasW, h: tf.canvasH };
        west.focus();
        const coarseMovePrevented = send('ArrowLeft', { shiftKey: true, ctrlKey: true });
        const moved = { x: tf.canvasX, y: tf.canvasY, w: tf.canvasW, h: tf.canvasH };
        const coarseResizePrevented = send('ArrowRight', { ctrlKey: true });
        const resized = { x: tf.canvasX, y: tf.canvasY, w: tf.canvasW, h: tf.canvasH };
        for (let i = 0; i < 300; i++) send('ArrowRight');
        const minWidth = tf.canvasW;
        return { initial, moved, resized, coarseMovePrevented, coarseResizePrevented, minWidth };
      })()`);
      assert.equal(result.coarseMovePrevented, true);
      assert.equal(result.moved.x, result.initial.x - 10);
      assert.equal(result.moved.y, result.initial.y);
      assert.equal(result.moved.w, result.initial.w);
      assert.equal(result.coarseResizePrevented, true);
      assert.equal(result.resized.x, result.moved.x + 10,
        'The west handle should move its left edge by the requested coarse step.');
      assert.equal(result.resized.w, result.moved.w - 10,
        'The west handle should move by the requested coarse step while keeping the opposite edge fixed.');
      assert.equal(result.minWidth, 2, 'Keyboard resizing must retain the same minimum width as pointer resizing.');
    },
  },
  {
    freshPage: true,
    name: 'large multiline text input grows to the Canvas layout height in one pass at every zoom level',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(400, 900, '00000000');
        state.view = { x: 200, y: 150, scale: 1 };
        state.fontSize = 20;
        setTool('text');
        createTextField(20, 20, 'primary');
        const field = state.textField;
        const text = Array.from({ length: 12 }, (_, index) => 'Line ' + (index + 1) + ' with some words').join('\\n');
        field.el.textContent = text;
        const lines = getTextLayoutLines(field, text);
        const expectedHeight = Math.ceil(2 * TF_PAD + lines.length * field.fontSize * TF_LINE);
        const initialHeight = field.canvasH;
        const handled = handleTextFieldInput(field);
        const afterSingleInput = {
          height: field.canvasH,
          scrollHeight: field.el.scrollHeight,
          clientHeight: field.el.clientHeight,
          offsetHeight: field.el.offsetHeight,
        };
        state.view.scale = 1.5;
        applyTextFieldDOM(field);
        const atHigherZoom = {
          height: field.canvasH,
          scrollHeight: field.el.scrollHeight,
          clientHeight: field.el.clientHeight,
          offsetHeight: field.el.offsetHeight,
        };
        state.view.scale = 0.75;
        applyTextFieldDOM(field);
        const atLowerZoom = {
          height: field.canvasH,
          scrollHeight: field.el.scrollHeight,
          clientHeight: field.el.clientHeight,
          offsetHeight: field.el.offsetHeight,
        };
        field.el.textContent = 'Short text';
        handleTextFieldInput(field);
        const retainedAfterShorterText = field.canvasH;
        return {
          handled,
          initialHeight,
          lineCount: lines.length,
          expectedHeight,
          afterSingleInput,
          atHigherZoom,
          atLowerZoom,
          retainedAfterShorterText,
          width: field.canvasW,
        };
      })()`);
      assert.equal(result.handled, true);
      assert.ok(result.lineCount > 12, 'The test text should wrap into more visual lines than its explicit newline count.');
      assert.equal(result.afterSingleInput.height, result.expectedHeight, 'One input update must allocate the complete height from the same Canvas line layout.');
      assert.ok(result.afterSingleInput.scrollHeight <= result.afterSingleInput.clientHeight + 1,
        `The editor must not clip text after one input update: scrollHeight=${result.afterSingleInput.scrollHeight}, clientHeight=${result.afterSingleInput.clientHeight}`);
      assert.equal(result.atHigherZoom.height, result.expectedHeight, 'Zoom must not change the document-space text height.');
      assert.ok(result.atHigherZoom.scrollHeight <= result.atHigherZoom.clientHeight + 1,
        `Text must remain fully visible at higher zoom: scrollHeight=${result.atHigherZoom.scrollHeight}, clientHeight=${result.atHigherZoom.clientHeight}`);
      assert.equal(result.atLowerZoom.height, result.expectedHeight, 'Zooming out must not change the document-space text height.');
      assert.ok(result.atLowerZoom.scrollHeight <= result.atLowerZoom.clientHeight + 1,
        `Text must remain fully visible at lower zoom: scrollHeight=${result.atLowerZoom.scrollHeight}, clientHeight=${result.atLowerZoom.clientHeight}`);
      assert.equal(result.retainedAfterShorterText, result.expectedHeight, 'Deleting text must not unexpectedly shrink the manually adjustable text field.');
      assert.equal(result.width, 200, 'Automatic height growth must not change the text field width.');
    },
  },
  {
    freshPage: true,
    name: 'font family and face changes grow the text field to the updated Canvas layout',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(500, 700, '00000000');
        state.view = { x: 180, y: 120, scale: 1 };
        state.fontSize = 20;
        setTool('text');

        const countLines = (field, text, fontFamily, style) => getTextLayoutLines({
          ...field,
          fontFamily,
          style,
          textLayoutCache: null,
        }, text, field.canvasW).length;
        const startField = (fontFamily, style) => {
          if (state.textField) rasterizeTextField(state.textField, true);
          state.fontFamily = fontFamily;
          state.textStyle = { ...style };
          createTextField(20, 20, 'primary');
          const field = state.textField;
          field.canvasW = 88;
          field.canvasH = 40;
          applyTextFieldDOM(field);
          return field;
        };
        const findWrappingText = (field, nextFamily, nextStyle) => {
          for (const glyph of ['i', 'f', 'W', 'M', 'S', 'a', '0', 'm']) {
            for (let count = 2; count <= 300; count++) {
              const text = glyph.repeat(count);
              const before = countLines(field, text, field.fontFamily, field.style);
              const after = countLines(field, text, nextFamily, nextStyle);
              if (after > before) return { text, before, after, glyph, count };
            }
          }
          return null;
        };
        const runChange = (label, initialFamily, initialStyle, nextFamily, nextStyle) => {
          const field = startField(initialFamily, initialStyle);
          const candidate = findWrappingText(field, nextFamily, nextStyle);
          if (!candidate) return { label, found: false };
          field.el.textContent = candidate.text;
          handleTextFieldInput(field);
          const heightBefore = field.canvasH;
          const updated = updateActiveTextField(false, nextStyle, field.fontSize, nextFamily);
          const expectedHeight = Math.ceil(2 * TF_PAD + candidate.after * field.fontSize * TF_LINE);
          const result = {
            label,
            found: true,
            glyph: candidate.glyph,
            count: candidate.count,
            beforeLines: candidate.before,
            afterLines: getTextLayoutLines(field, candidate.text).length,
            heightBefore,
            heightAfter: field.canvasH,
            expectedHeight,
            scrollHeight: field.el.scrollHeight,
            clientHeight: field.el.clientHeight,
            updated,
          };
          rasterizeTextField(field, true);
          return result;
        };
        const regular = { ...state.textStyle, bold: false, italic: false };
        const family = runChange('font-family', 'Arial', regular, 'monospace', regular);
        const bold = runChange('bold', 'Arial', regular, 'Arial', { ...regular, bold: true });
        const italic = runChange('italic', 'Arial', regular, 'Arial', { ...regular, italic: true });
        return { family, bold, italic };
      })()`);

      for (const change of [result.family, result.bold, result.italic]) {
        assert.equal(change.found, true, `${change.label} test must find text whose wrapping changes`);
        assert.equal(change.updated, true, `${change.label} change must succeed`);
        assert.ok(change.afterLines > change.beforeLines, `${change.label} must increase the visual line count`);
        assert.equal(change.heightAfter, change.expectedHeight,
          `${change.label} must grow the field to the exact Canvas layout height`);
        assert.ok(change.heightAfter > change.heightBefore,
          `${change.label} must increase the field height after introducing extra lines`);
        assert.ok(change.scrollHeight <= change.clientHeight + 1,
          `${change.label} must not clip text after the update: scrollHeight=${change.scrollHeight}, clientHeight=${change.clientHeight}`);
      }
    },
  },
  {
    freshPage: true,
    name: 'text editor and Canvas use the same safely quoted CSS font-family value',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(420, 280, '00000000');
        state.view = { x: 160, y: 120, scale: 1 };
        state.fontSize = 24;
        setTool('text');
        createTextField(20, 20, 'primary');
        const field = state.textField;
        const names = ['Example \"Display\"', 'Family, Something', 'Family\\\\Name', 'monospace'];
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        const probe = document.createElement('span');
        document.body.appendChild(probe);
        const values = names.map(family => {
          field.fontFamily = family;
          applyTextFieldDOM(field);
          const expectedCss = fontFamilyCss(family);
          probe.style.fontFamily = expectedCss;
          context.font = field.fontSize + 'px ' + expectedCss;
          return {
            family,
            expectedCss,
            editorCss: field.el.style.fontFamily,
            editorComputed: getComputedStyle(field.el).fontFamily,
            probeComputed: getComputedStyle(probe).fontFamily,
            canvasFont: context.font,
          };
        });
        probe.remove();
        rasterizeTextField(field, true);
        return values;
      })()`);
      for (const value of result) {
        assert.equal(value.editorCss, value.expectedCss,
          `${JSON.stringify(value.family)} must use the shared safely quoted CSS font-family value in the editor`);
        assert.equal(value.editorComputed, value.probeComputed,
          `${JSON.stringify(value.family)} must resolve identically in the editor and a CSS probe`);
        assert.ok(value.canvasFont.endsWith(value.expectedCss),
          `${JSON.stringify(value.family)} must use the same CSS family syntax in Canvas: ${value.canvasFont}`);
      }
    },
  },
  {
    freshPage: true,
    name: 'text rasterization preserves the selected color opacity with and without smoothing',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        state.selection = null;
        const inspect = (alpha, smooth) => {
          const tf = {
            canvasW: 180,
            canvasH: 64,
            canvasX: 0,
            canvasY: 0,
            fontFamily: 'Arial',
            fontSize: 32,
            color: [210, 60, 40, alpha],
            style: {
              bold: false,
              italic: false,
              underline: false,
              strike: false,
              smooth,
              align: 'left',
            },
            rotation: 0,
          };
          const rendered = renderTextCanvas(tf, 'Paint', false);
          const pixels = rendered.canvas.getContext('2d').getImageData(
            0, 0, rendered.canvas.width, rendered.canvas.height,
          ).data;
          const alphaLevels = new Set();
          let painted = 0;
          let partial = 0;
          let maxAlpha = 0;
          for (let index = 0; index < pixels.length; index += 4) {
            const value = pixels[index + 3];
            maxAlpha = Math.max(maxAlpha, value);
            if (value === 0) continue;
            painted++;
            alphaLevels.add(value);
            if (value < alpha) partial++;
          }
          return { alphaLevels: Array.from(alphaLevels).sort((a, b) => a - b), painted, partial, maxAlpha };
        };
        return {
          hard96: inspect(96, false),
          hard24: inspect(24, false),
          smooth96: inspect(96, true),
        };
      })()`);

      for (const [name, alpha] of [['hard96', 96], ['hard24', 24]]) {
        assert.ok(result[name].painted > 0, `${name} must retain visible text pixels`);
        assert.deepEqual(result[name].alphaLevels, [alpha], `${name} must use binary coverage without changing the selected opacity`);
      }
      assert.ok(result.smooth96.painted > 0, 'smoothed text must remain visible');
      assert.equal(result.smooth96.maxAlpha, 96, 'smoothed text must retain the selected maximum opacity');
      assert.ok(result.smooth96.partial > 0, 'smoothed text must retain partial edge coverage');
    },
  },
  {
    freshPage: true,
    name: 'text rasterization skips pixel readback for smoothed text and rectangular selection clipping',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const originalGetImageData = CanvasRenderingContext2D.prototype.getImageData;
        let readbacks = 0;
        CanvasRenderingContext2D.prototype.getImageData = function(...args) {
          readbacks++;
          return originalGetImageData.apply(this, args);
        };
        try {
          const field = {
            canvasW: 178,
            canvasH: 72,
            canvasX: 18,
            canvasY: 13,
            fontFamily: 'Arial',
            fontSize: 30,
            color: [210, 55, 35, 137],
            style: {
              bold: true,
              italic: false,
              underline: false,
              strike: false,
              smooth: true,
              align: 'left',
            },
            rotation: 27,
          };
          const readPixels = rendered => originalGetImageData.call(
            rendered.canvas.getContext('2d'), 0, 0, rendered.canvas.width, rendered.canvas.height,
          ).data;
          const compareAgainstSelection = (source, clipped, accepts) => {
            if (source.canvas.width !== clipped.canvas.width || source.canvas.height !== clipped.canvas.height ||
                source.x !== clipped.x || source.y !== clipped.y) throw new Error('Text crop geometry changed unexpectedly.');
            const expected = readPixels(source);
            const actual = readPixels(clipped);
            let mismatches = 0;
            let insidePainted = 0;
            let outsidePainted = 0;
            for (let y = 0; y < clipped.canvas.height; y++) {
              for (let x = 0; x < clipped.canvas.width; x++) {
                const offset = (y * clipped.canvas.width + x) * 4;
                const inside = accepts(field.canvasX + clipped.x + x, field.canvasY + clipped.y + y);
                if (!inside) {
                  expected[offset] = 0;
                  expected[offset + 1] = 0;
                  expected[offset + 2] = 0;
                  expected[offset + 3] = 0;
                } else if (actual[offset + 3] > 0) {
                  insidePainted++;
                }
                if (!inside && actual[offset + 3] > 0) outsidePainted++;
                for (let channel = 0; channel < 4; channel++) {
                  if (expected[offset + channel] !== actual[offset + channel]) mismatches++;
                }
              }
            }
            return { mismatches, insidePainted, outsidePainted };
          };

          state.selection = null;
          let before = readbacks;
          const unselected = renderTextCanvas(field, 'Canvas clipping', false);
          const unselectedReadbacks = readbacks - before;

          const rect = { type: 'rect', x: 34, y: 20, w: 48, h: 32 };
          state.selection = rect;
          before = readbacks;
          const rectRendered = renderTextCanvas(field, 'Canvas clipping', false);
          const rectReadbacks = readbacks - before;
          const rectComparison = compareAgainstSelection(
            unselected,
            rectRendered,
            (x, y) => x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h,
          );

          const mask = createPackedMask(220, 180);
          maskUpdateRect(mask, 28, 17, 88, 61, 'add');
          state.selection = { type: 'mask', ...mask };
          before = readbacks;
          const maskRendered = renderTextCanvas(field, 'Canvas clipping', false);
          const maskReadbacks = readbacks - before;
          const maskComparison = compareAgainstSelection(
            unselected,
            maskRendered,
            (x, y) => maskHasAt(mask, x, y),
          );

          field.style.smooth = false;
          state.selection = rect;
          before = readbacks;
          const hardRectRendered = renderTextCanvas(field, 'Canvas clipping', false);
          const hardRectReadbacks = readbacks - before;
          const hardPixels = readPixels(hardRectRendered);
          const hardAlpha = new Set();
          let hardPainted = 0;
          for (let index = 3; index < hardPixels.length; index += 4) {
            if (hardPixels[index] > 0) {
              hardPainted++;
              hardAlpha.add(hardPixels[index]);
            }
          }
          return {
            unselectedReadbacks,
            rectReadbacks,
            maskReadbacks,
            hardRectReadbacks,
            rectComparison,
            maskComparison,
            hardPainted,
            hardAlpha: Array.from(hardAlpha),
          };
        } finally {
          CanvasRenderingContext2D.prototype.getImageData = originalGetImageData;
          state.selection = null;
        }
      })()`);

      assert.equal(result.unselectedReadbacks, 0, 'smoothed text without a selection must not read pixels back from Canvas');
      assert.equal(result.rectReadbacks, 0, 'smoothed text with a rectangular selection must use Canvas clipping instead of pixel readback');
      assert.equal(result.maskReadbacks, 1, 'mask selection must retain one pixel pass for exact mask clipping');
      assert.equal(result.hardRectReadbacks, 1, 'non-smoothed text still needs one pass to binarize glyph coverage');
      assert.equal(result.rectComparison.mismatches, 0, 'rectangular clipping must preserve exactly the same selected pixels');
      assert.ok(result.rectComparison.insidePainted > 0, 'the rectangular selection must retain some text pixels');
      assert.equal(result.rectComparison.outsidePainted, 0, 'the rectangular selection must remove all text outside its bounds');
      assert.equal(result.maskComparison.mismatches, 0, 'mask clipping must preserve the reference pixel output');
      assert.ok(result.maskComparison.insidePainted > 0, 'the mask selection must retain some text pixels');
      assert.equal(result.maskComparison.outsidePainted, 0, 'the mask selection must remove all text outside its bounds');
      assert.ok(result.hardPainted > 0, 'non-smoothed text must remain visible after rectangular clipping');
      assert.deepEqual(result.hardAlpha, [137], 'binary coverage must retain the selected color opacity');
    },
  },
  {
    name: 'long unbroken text wraps without quadratic prefix measurement or splitting grapheme clusters',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        context.font = '16px Arial';
        const grapheme = '👩🏽‍💻';
        const maxWidth = context.measureText(grapheme).width + 0.25;
        const text = grapheme.repeat(128);
        const lines = wrapText(context, text, maxWidth);
        const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
        const complete = lines.every(line => Array.from(segmenter.segment(line), item => item.segment).every(part => part === grapheme));
        const longWord = 'a'.repeat(20000);
        const longWordWidth = context.measureText('aaaaaaaaaa').width;
        const nativeMeasureText = context.measureText.bind(context);
        let measureTextCalls = 0;
        context.measureText = value => {
          measureTextCalls++;
          return nativeMeasureText(value);
        };
        const longLines = wrapText(context, longWord, longWordWidth);
        return {
          complete,
          lineCount: lines.length,
          restoredText: lines.join('') === text,
          longWordRestored: longLines.join('') === longWord,
          longWordLineCount: longLines.length,
          measureTextCalls,
        };
      })()`);
      assert.equal(result.complete, true);
      assert.equal(result.restoredText, true);
      assert.equal(result.lineCount, 128);
      assert.equal(result.longWordRestored, true);
      assert.ok(result.longWordLineCount >= 2000);
      assert.ok(result.measureTextCalls < 50000);
    },
  },
  {
    name: 'non-breaking and narrow non-breaking spaces keep adjacent text together',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        context.font = '16px Arial';
        const measure = value => context.measureText(value).width;
        const nbspText = 'A\u00A0B';
        const narrowNbspText = '12\u202F345';
        const nbspWidth = measure(nbspText) + 0.25;
        const narrowNbspWidth = measure(narrowNbspText) + 0.25;
        const regularSpaceWidth = Math.max(measure('A'), measure('B')) + 0.25;
        const nbspLines = wrapText(context, nbspText + ' C', nbspWidth);
        const narrowNbspLines = wrapText(context, narrowNbspText + ' X', narrowNbspWidth);
        const regularSpaceLines = wrapText(context, 'A B', regularSpaceWidth);
        const isolatedNbspLines = wrapText(context, '\u00A0', 1);
        const isolatedNarrowNbspLines = wrapText(context, '\u202F', 1);
        return {
          nbspLines,
          narrowNbspLines,
          regularSpaceLines,
          isolatedNbspLines,
          isolatedNarrowNbspLines,
          nbspGroupFits: measure(nbspLines[0]) <= nbspWidth,
          narrowNbspGroupFits: measure(narrowNbspLines[0]) <= narrowNbspWidth,
        };
      })()`);
      assert.deepEqual(result.nbspLines, ['A\u00A0B', 'C']);
      assert.deepEqual(result.narrowNbspLines, ['12\u202F345', 'X']);
      assert.deepEqual(result.regularSpaceLines, ['A', 'B']);
      assert.deepEqual(result.isolatedNbspLines, ['\u00A0']);
      assert.deepEqual(result.isolatedNarrowNbspLines, ['\u202F']);
      assert.equal(result.nbspGroupFits, true, 'the complete NBSP-linked group must fit on the same line');
      assert.equal(result.narrowNbspGroupFits, true, 'the complete narrow-NBSP-linked group must fit on the same line');
    },
  },
  {
    freshPage: true,
    name: 'text fields preserve user zero-width spaces without an in-band empty-field sentinel',
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(320, 220, '00000000');
        state.view = { x: 180, y: 140, scale: 1 };
        state.fontSize = 22;
        setTool('text');
        createTextField(34, 42, 'primary');
      })()`);
      const initial = await browser.evaluate(`({
        text: getTextFieldText(state.textField),
        textContent: state.textField.el.textContent,
        childCount: state.textField.el.childNodes.length,
        focused: document.activeElement === state.textField.el,
      })`);
      assert.equal(initial.text, '');
      assert.equal(initial.textContent, '');
      assert.equal(initial.childCount, 0, 'an empty editor must not contain a sentinel character');
      assert.equal(initial.focused, true);

      await browser.insertText('A\u200BB');
      await browser.waitFor('getTextFieldText(state.textField).length === 3', 5000);
      const inserted = await browser.evaluate(`({
        text: getTextFieldText(state.textField),
        previewText: state.textField.previewSignature?.text,
        textContent: state.textField.el.textContent,
      })`);
      assert.equal(inserted.text, 'A\u200BB');
      assert.equal(inserted.previewText, 'A\u200BB');
      assert.equal(inserted.textContent, 'A\u200BB');

      await browser.press('a', 'KeyA', 65, 2);
      await browser.press('Backspace', 'Backspace', 8);
      await browser.waitFor("getTextFieldText(state.textField) === ''", 5000);
      const cleared = await browser.evaluate(`({
        text: getTextFieldText(state.textField),
        textContent: state.textField.el.textContent,
      })`);
      assert.equal(cleared.text, '');
      assert.equal(cleared.textContent, '', 'clearing the user text must leave a truly empty editor');

      await browser.insertText('\u200B');
      await browser.waitFor('getTextFieldText(state.textField).length === 1', 5000);
      const single = await browser.evaluate(`({
        text: getTextFieldText(state.textField),
        previewText: state.textField.previewSignature?.text,
      })`);
      assert.equal(single.text, '\u200B', 'a user-entered standalone zero-width space must not be mistaken for a placeholder');
      assert.equal(single.previewText, '\u200B');
    },
  },
  {
    freshPage: true,
    name: 'empty text field caret is vertically centered and remains aligned when text appears or is cleared',
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(320, 220, '00000000');
        state.view = { x: 180, y: 140, scale: 1 };
        state.fontSize = 22;
        setTool('text');
        createTextField(34, 42, 'primary');
      })()`);
      const readAlignment = () => browser.evaluate(`(() => {
        const tf = state.textField;
        const el = tf.el;
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        const lineHeight = parseFloat(style.lineHeight);
        const paddingTop = parseFloat(style.paddingTop);
        const paddingBottom = parseFloat(style.paddingBottom);
        const empty = getTextFieldText(tf) === '';
        const lineTop = empty
          ? paddingTop
          : paddingTop + (rect.height - paddingTop - paddingBottom - lineHeight) / 2;
        return {
          empty,
          text: getTextFieldText(tf),
          childCount: el.childNodes.length,
          height: rect.height,
          lineHeight,
          paddingTop,
          paddingBottom,
          expectedLineTop: (rect.height - lineHeight) / 2,
          lineTop,
          scale: state.view.scale,
          focused: document.activeElement === el,
        };
      })()`);

      const initial = await readAlignment();
      assert.equal(initial.empty, true);
      assert.equal(initial.focused, true);
      assert.equal(initial.childCount, 0, 'vertical alignment must not add an in-band caret sentinel');
      assert.ok(Math.abs(initial.lineTop - initial.expectedLineTop) < 0.1,
        'the empty-field caret line must be centered in the same position as a one-line text block');

      await browser.insertText('Centered');
      await browser.waitFor("getTextFieldText(state.textField) === 'Centered'", 5000);
      const populated = await readAlignment();
      assert.equal(populated.empty, false);
      assert.equal(populated.paddingTop, 2, 'normal text must retain the standard internal padding');
      assert.ok(Math.abs(populated.lineTop - populated.expectedLineTop) < 0.1,
        'the entered text and caret must remain vertically centered');

      await browser.press('a', 'KeyA', 65, 2);
      await browser.press('Backspace', 'Backspace', 8);
      await browser.waitFor("getTextFieldText(state.textField) === ''", 5000);
      const cleared = await readAlignment();
      assert.equal(cleared.empty, true);
      assert.ok(Math.abs(cleared.lineTop - cleared.expectedLineTop) < 0.1,
        'clearing the field must restore centered caret padding');

      await browser.evaluate(`(() => {
        state.view.scale = 1.5;
        applyTextFieldDOM(state.textField);
      })()`);
      const zoomed = await readAlignment();
      assert.equal(zoomed.scale, 1.5);
      assert.ok(Math.abs(zoomed.lineTop - zoomed.expectedLineTop) < 0.1,
        'caret centering must remain correct after zoom changes');
    },
  },
  {
    name: 'native Intl.Segmenter keeps flags, modifiers, combining marks and joined emoji intact',
    run: async browser => {
      const result = await browser.evaluate(`splitTextGraphemes('🇺🇸👩🏽‍💻á1️⃣').join('|')`);
      assert.equal(result, '🇺🇸|👩🏽‍💻|á|1️⃣');
    },
  },
  {
    freshPage: true,
    name: 'text wrapping reuses bounded width metrics and recent layouts by font, style and field width',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        releaseTextPreviewCaches();
        const context = getTextMeasureContext();
        const nativeMeasureText = context.measureText.bind(context);
        let measureCalls = 0;
        context.measureText = value => {
          measureCalls++;
          return nativeMeasureText(value);
        };
        const field = {
          fontFamily: 'Arial', fontSize: 18, canvasW: 180,
          style: { bold: false, italic: false }, textLayoutCache: null,
        };
        const textA = 'alpha beta alpha';
        const textB = 'gamma delta';
        const firstLayout = getTextLayoutLines(field, textA, field.canvasW, context);
        const callsAfterFirst = measureCalls;
        getTextLayoutLines(field, textB, field.canvasW, context);
        const callsAfterSecond = measureCalls;
        const restoredLayout = getTextLayoutLines(field, textA, field.canvasW, context);
        const callsAfterRestore = measureCalls;
        const layoutReused = firstLayout === restoredLayout;

        field.canvasW = 184;
        getTextLayoutLines(field, textA, field.canvasW, context);
        const callsAfterWidthChange = measureCalls;
        field.style.bold = true;
        getTextLayoutLines(field, textA, field.canvasW, context);
        const callsAfterBold = measureCalls;
        field.style.italic = true;
        getTextLayoutLines(field, textA, field.canvasW, context);
        const callsAfterItalic = measureCalls;
        field.fontSize = 19;
        getTextLayoutLines(field, textA, field.canvasW, context);
        const callsAfterSize = measureCalls;
        field.fontFamily = 'monospace';
        getTextLayoutLines(field, textA, field.canvasW, context);
        const callsAfterFamily = measureCalls;

        for (let index = 0; index < 20; index++) {
          field.canvasW = 184 + index;
          getTextLayoutLines(field, 'variant ' + index, field.canvasW, context);
        }
        const layoutCacheSize = field.textLayoutCache.size;
        const oversizedText = 'x'.repeat(TEXT_LAYOUT_CACHE_MAX_TEXT_LENGTH + 1);
        const beforeOversized = field.textLayoutCache.size;
        getTextLayoutLines(field, oversizedText, field.canvasW, context);
        const afterOversized = field.textLayoutCache.size;
        for (let index = 0; index < TEXT_MEASURE_CACHE_LIMIT + 8; index++) {
          measureTextWidth(context, 'metric-cache-entry-' + index);
        }
        const measureCacheSize = textMeasureWidthCache.size;
        releaseTextPreviewCaches();
        const measureCacheSizeAfterRelease = textMeasureWidthCache.size;
        return {
          layoutReused,
          callsAfterFirst,
          callsAfterSecond,
          callsAfterRestore,
          callsAfterWidthChange,
          callsAfterBold,
          callsAfterItalic,
          callsAfterSize,
          callsAfterFamily,
          layoutCacheSize,
          beforeOversized,
          afterOversized,
          measureCacheSize,
          measureCacheSizeAfterRelease,
        };
      })()`);
      assert.equal(result.layoutReused, true, 'recent exact layouts must be reused when switching back to earlier text');
      assert.ok(result.callsAfterSecond > result.callsAfterFirst, 'a different text value should measure its own unseen strings');
      assert.equal(result.callsAfterRestore, result.callsAfterSecond, 'returning to a cached layout must not repeat Canvas measurements');
      assert.equal(result.callsAfterWidthChange, result.callsAfterRestore, 'a new field width should relayout but reuse font-specific string metrics');
      assert.ok(result.callsAfterBold > result.callsAfterWidthChange, 'bold must use a distinct metrics cache key');
      assert.ok(result.callsAfterItalic > result.callsAfterBold, 'italic must use a distinct metrics cache key');
      assert.ok(result.callsAfterSize > result.callsAfterItalic, 'font size must use a distinct metrics cache key');
      assert.ok(result.callsAfterFamily > result.callsAfterSize, 'font family must use a distinct metrics cache key');
      assert.ok(result.layoutCacheSize <= 8, 'the per-field layout LRU must remain bounded');
      assert.equal(result.afterOversized, result.beforeOversized, 'very large text must not be retained in the layout cache');
      assert.equal(result.measureCacheSize, 4096, 'the shared text metrics cache must evict its oldest entries at the configured bound');
      assert.equal(result.measureCacheSizeAfterRelease, 0, 'memory recovery must clear cached text metrics');
    },
  },
  {
    freshPage: true,
    name: 'text wrapping reuses one cached Intl.Segmenter instance across grapheme operations',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const NativeSegmenter = Intl.Segmenter;
        let constructions = 0;
        Intl.Segmenter = class CountingSegmenter extends NativeSegmenter {
          constructor(...args) {
            constructions++;
            super(...args);
          }
        };
        try {
          const first = splitTextGraphemes('🇺🇸👩🏽‍💻á1️⃣');
          const second = splitTextGraphemes('👨‍👩‍👧‍👦👍🏿');
          const canvas = document.createElement('canvas');
          const context = canvas.getContext('2d');
          context.font = '16px Arial';
          const grapheme = '👩🏽‍💻';
          const lines = wrapText(context, grapheme.repeat(6), context.measureText(grapheme).width + 0.25);
          return {
            constructions,
            first: first.join('|'),
            second: second.join('|'),
            lines,
            restored: lines.join('') === grapheme.repeat(6),
          };
        } finally {
          Intl.Segmenter = NativeSegmenter;
        }
      })()`);
      assert.equal(result.constructions, 1, 'all grapheme operations must share one lazily created segmenter');
      assert.equal(result.first, '🇺🇸|👩🏽‍💻|á|1️⃣');
      assert.equal(result.second, '👨‍👩‍👧‍👦|👍🏿');
      assert.equal(result.restored, true);
      assert.equal(result.lines.length, 6);
    },
  },
  {
    freshPage: true,
    name: 'text preview updates on ordinary input without requiring style changes, zoom or rasterization',
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(320, 220, '00000000');
        state.view = { x: 180, y: 140, scale: 1 };
        state.fontSize = 22;
        setTool('text');
        createTextField(34, 42, 'primary');
        state.textField.el.focus();
      })()`);
      await browser.insertText('Preview appears immediately');
      await browser.waitFor("state.textField?.previewEl.style.display === 'block' && state.textField.previewEl.width > 0", 5000);
      const preview = await browser.evaluate(`(() => {
        const tf = state.textField;
        const pixels = tf.previewEl.getContext('2d').getImageData(0, 0, tf.previewEl.width, tf.previewEl.height).data;
        let visible = 0;
        for (let index = 3; index < pixels.length; index += 4) if (pixels[index] > 0) visible++;
        return {
          text: getTextFieldText(tf).trim(),
          display: tf.previewEl.style.display,
          visiblePixels: visible,
          styleBold: tf.style.bold,
          historyIndex: state.historyIndex,
        };
      })()`);
      assert.equal(preview.text, 'Preview appears immediately');
      assert.equal(preview.display, 'block');
      assert.ok(preview.visiblePixels > 0);
      assert.equal(preview.styleBold, false);
      assert.equal(preview.historyIndex, 0);
    },
  },
  {
    freshPage: true,
    name: 'canvas clicks and Ctrl+V do not focus a hidden clipboard sink',
    run: async browser => {
      const initial = await browser.evaluate(`({
        pasteSinkExists: !!document.querySelector('#pasteZone'),
        activeElement: document.activeElement?.tagName,
      })`);
      assert.equal(initial.pasteSinkExists, false);
      assert.equal(initial.activeElement, 'BODY');

      await browser.click('#view');
      const afterCanvasClick = await browser.evaluate(`({
        pasteSinkExists: !!document.querySelector('#pasteZone'),
        activeElement: document.activeElement?.tagName,
      })`);
      assert.equal(afterCanvasClick.pasteSinkExists, false);
      assert.equal(afterCanvasClick.activeElement, 'BODY');

      await browser.press('v', 'KeyV', 86, 2);
      const afterShortcut = await browser.evaluate(`({
        pasteSinkExists: !!document.querySelector('#pasteZone'),
        activeElement: document.activeElement?.tagName,
      })`);
      assert.equal(afterShortcut.pasteSinkExists, false);
      assert.equal(afterShortcut.activeElement, 'BODY');
    },
  },
  {
    freshPage: true,
    name: 'document paste routing preserves ordinary text input and imports image files from a focused input',
    run: async browser => {
      const routed = await browser.evaluate(`(async () => {
        initCanvas(48, 48, '00000000');
        const input = document.createElement('input');
        input.type = 'text';
        input.id = 'clipboardRoutingInput';
        document.body.appendChild(input);
        input.focus();

        const textTransfer = new DataTransfer();
        textTransfer.setData('text/plain', 'ordinary input text');
        const textEvent = new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: textTransfer,
        });
        input.dispatchEvent(textEvent);
        const ordinaryText = {
          defaultPrevented: textEvent.defaultPrevented,
          inputRetainedFocus: document.activeElement === input,
        };

        const source = document.createElement('canvas');
        source.width = 2;
        source.height = 2;
        const sourceContext = source.getContext('2d');
        sourceContext.fillStyle = 'rgb(210, 30, 70)';
        sourceContext.fillRect(0, 0, 2, 2);
        const blob = await new Promise(resolve => source.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error('Could not create the PNG fixture for the paste test.');
        const imageTransfer = new DataTransfer();
        imageTransfer.items.add(new File([blob], 'clipboard.png', { type: 'image/png' }));
        input.focus();
        const imageEvent = new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: imageTransfer,
        });
        input.dispatchEvent(imageEvent);
        return {
          ordinaryText,
          imageDefaultPrevented: imageEvent.defaultPrevented,
          inputBlurredForImage: document.activeElement !== input,
        };
      })()`);

      assert.deepEqual(routed.ordinaryText, {
        defaultPrevented: false,
        inputRetainedFocus: true,
      });
      assert.equal(routed.imageDefaultPrevented, true);
      assert.equal(routed.inputBlurredForImage, true);

      await browser.waitFor('state.floating?.canvas?.width === 2 && state.floating?.canvas?.height === 2', 5000);
      const pastedPixel = await browser.evaluate(`Array.from(
        state.floating.canvas.getContext('2d').getImageData(0, 0, 1, 1).data
      )`);
      assert.deepEqual(pastedPixel, [210, 30, 70, 255]);
    },
  },
  {
    freshPage: true,
    name: 'document-level paste events restore the internal clipboard without a focused sink',
    run: async browser => {
      const dispatched = await browser.evaluate(`(() => {
        window.alert = () => {};
        initCanvas(12, 10, '00000000');
        const context = activeLayer().canvas.getContext('2d');
        context.fillStyle = 'rgb(200, 10, 20)';
        context.fillRect(2, 3, 2, 2);
        state.selection = { type: 'rect', x: 2, y: 3, w: 2, h: 2 };
        const copyEvent = new ClipboardEvent('copy', { bubbles: true, cancelable: true });
        document.dispatchEvent(copyEvent);
        if (!internalClipboard?.surface) throw new Error('The copy event did not populate the internal clipboard.');

        const pasteEvent = new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: new DataTransfer(),
        });
        document.body.dispatchEvent(pasteEvent);
        return {
          copyPrevented: copyEvent.defaultPrevented,
          pastePrevented: pasteEvent.defaultPrevented,
          activeElement: document.activeElement?.tagName,
          pasteSinkExists: !!document.querySelector('#pasteZone'),
        };
      })()`);

      assert.equal(dispatched.copyPrevented, true);
      assert.equal(dispatched.pastePrevented, true);
      assert.equal(dispatched.activeElement, 'BODY');
      assert.equal(dispatched.pasteSinkExists, false);

      await browser.waitFor('!!state.floating?.canvas', 5000);
      const pasted = await browser.evaluate(`({
        size: [state.floating.w, state.floating.h],
        pixel: Array.from(state.floating.canvas.getContext('2d').getImageData(0, 0, 1, 1).data),
      })`);
      assert.deepEqual(pasted.size, [2, 2]);
      assert.deepEqual(pasted.pixel, [200, 10, 20, 255]);
    },
  },
  {
    freshPage: true,
    name: 'plain-text paste creates a text field down and right from the last canvas cursor and previews multiline text',
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(320, 220, '00000000');
        state.view = { x: 180, y: 140, scale: 1 };
        setTool('text');
        setLocalFontPermissionState('prompt');
        writeFontPromptSuppression(false);
        let resolveFonts;
        Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
        Object.defineProperty(window, 'queryLocalFonts', {
          configurable: true,
          value: () => new Promise(resolve => { resolveFonts = resolve; }),
        });
        window.__resolvePendingFontQuery = () => resolveFonts([{ family: 'Deferred Test Font', style: 'Regular' }]);
        window.__pendingFontPanel = toggleFontsPanel(document.querySelector('#fontSelect'));
        const bounds = getDocumentClientRect().documentBounds;
        __sendPointer(viewCanvas, 'pointermove', bounds.left + 47.8, bounds.top + 63.2, 962);
        const clipboard = new DataTransfer();
        clipboard.setData('text/plain', 'First pasted line\\nSecond pasted line');
        const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard });
        document.body.dispatchEvent(event);
      })()`);
      await browser.waitFor("state.textField?.el.innerText.includes('Second pasted line') && state.textField.previewEl.style.display === 'block'", 5000);
      await browser.evaluate(`window.__resolvePendingFontQuery()`);
      await browser.evaluate(`window.__pendingFontPanel`);
      await browser.evaluate(`new Promise(resolve => requestAnimationFrame(resolve))`);
      const pasted = await browser.evaluate(`(() => ({
        tool: state.tool,
        x: state.textField.canvasX,
        y: state.textField.canvasY,
        text: state.textField.el.innerText.trim(),
        preview: state.textField.previewEl.style.display,
        focused: document.activeElement === state.textField.el,
        activeElement: document.activeElement ? document.activeElement.tagName + '.' + (document.activeElement.className || '') + '#' + (document.activeElement.id || '') : null,
        fieldConnected: state.textField.el.isConnected,
        previewParent: state.textField.previewEl.parentNode?.id || null,
      }))()`);
      assert.equal(pasted.tool, 'text');
      assert.equal(pasted.x, 59);
      assert.equal(pasted.y, 75);
      assert.equal(pasted.text, 'First pasted line\nSecond pasted line');
      assert.equal(pasted.preview, 'block');
      assert.equal(pasted.focused, true, JSON.stringify(pasted));
    },
  },
  {
    name: 'pasting into the middle of an existing text field preserves the caret after inserted text',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(320, 220, '00000000');
        setTool('text');
        createTextField(20, 24, 'primary');
        const tf = state.textField;
        tf.el.textContent = 'abcd';
        const textNode = tf.el.firstChild;
        const range = document.createRange();
        range.setStart(textNode, 2);
        range.collapse(true);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        const pasted = pastePlainTextIntoTextField('X');
        const current = window.getSelection().getRangeAt(0);
        return { pasted, text: tf.el.textContent, caretOffset: current.startOffset, caretNodeText: current.startContainer.textContent };
      })()`);
      assert.equal(result.pasted, true);
      assert.equal(result.text, 'abXcd');
      assert.equal(result.caretOffset, 2);
      assert.equal(result.caretNodeText, 'abXcd');
    },
  },
  {
    name: 'plain-text paste offset is measured in screen pixels at non-unit zoom',
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(320, 220, '00000000');
        // Paste offset is being tested without the independent grid-snap preference.
        state.gridEnabled = false;
        state.gridSize = 1;
        state.view = { x: 180, y: 140, scale: 2 };
        setTool('arrow');
        const bounds = getDocumentClientRect().documentBounds;
        __sendPointer(viewCanvas, 'pointermove', bounds.left + 95.6, bounds.top + 126.4, 963);
        const clipboard = new DataTransfer();
        clipboard.setData('text/plain', 'Zoom aware paste');
        document.body.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }));
      })()`);
      await browser.waitFor("state.textField?.el.innerText.includes('Zoom aware paste') && state.textField.previewEl.style.display === 'block'", 5000);
      const result = await browser.evaluate('({ x: state.textField.canvasX, y: state.textField.canvasY, scale: state.view.scale })');
      assert.deepEqual(result, { x: 53, y: 69, scale: 2 });
    },
  },
  {
    name: 'text fields move with left drag, rotate with right drag, snap to 45 degrees and rasterize rotated pixels',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(240, 180, '00000000');
        state.view = { x: 160, y: 120, scale: 2 };
        setTool('text');
        createTextField(30, 24, 'primary');
        const field = state.textField;
        field.el.textContent = 'Rotate';
        handleTextFieldInput(field);
        const original = [field.canvasX, field.canvasY];
        const rect = field.el.getBoundingClientRect();
        const moveX = rect.left + rect.width / 2;
        const moveY = rect.top + rect.height / 2;
        __sendPointer(field.el, 'pointerdown', moveX, moveY, 1701, 0);
        __sendPointer(document, 'pointermove', moveX + 30, moveY + 20, 1701, 0);
        const moved = [field.canvasX, field.canvasY];
        __sendPointer(document, 'pointerup', moveX + 30, moveY + 20, 1701, 0);
        const moveFlagCleared = textGeometryDragActive === false;
        const centerX = viewCanvasRect.left + state.view.x + (field.canvasX + field.canvasW / 2) * state.view.scale;
        const centerY = viewCanvasRect.top + state.view.y + (field.canvasY + field.canvasH / 2) * state.view.scale;
        const startX = centerX + 70;
        const startY = centerY;
        const endX = centerX + 70 * Math.cos(31 * Math.PI / 180);
        const endY = centerY + 70 * Math.sin(31 * Math.PI / 180);
        __sendPointer(field.el, 'pointerdown', startX, startY, 1702, 2);
        const shiftMove = new PointerEvent('pointermove', {
          bubbles: true, cancelable: true, pointerId: 1702, pointerType: 'mouse', isPrimary: true,
          button: 2, buttons: 2, clientX: endX, clientY: endY, shiftKey: true,
        });
        document.dispatchEvent(shiftMove);
        const snappedRotation = field.rotation;
        __sendPointer(document, 'pointerup', endX, endY, 1702, 2, { shiftKey: true });
        const centerAfterRotationX = viewCanvasRect.left + state.view.x + (field.canvasX + field.canvasW / 2) * state.view.scale;
        const centerAfterRotationY = viewCanvasRect.top + state.view.y + (field.canvasY + field.canvasH / 2) * state.view.scale;
        __sendPointer(field.el, 'pointerdown', centerAfterRotationX, centerAfterRotationY, 1703, 0);
        __sendPointer(document, 'pointerup', centerAfterRotationX, centerAfterRotationY, 1703, 0);
        const clickDidNotStartDrag = textGeometryDragActive === false;
        const movedBeforeRotatedDrag = [field.canvasX, field.canvasY];
        __sendPointer(field.el, 'pointerdown', centerAfterRotationX, centerAfterRotationY, 1704, 0);
        __sendPointer(document, 'pointermove', centerAfterRotationX + 20, centerAfterRotationY, 1704, 0);
        const rotatedMoveDelta = [field.canvasX - movedBeforeRotatedDrag[0], field.canvasY - movedBeforeRotatedDrag[1]];
        __sendPointer(document, 'pointerup', centerAfterRotationX + 20, centerAfterRotationY, 1704, 0);
        const previewRotation = field.previewEl.style.transform;
        const editorRotation = field.el.style.transform;
        const unrotated = renderTextCanvas({ ...field, rotation: 0 }, 'Rotate', false);
        const rotated = renderTextCanvas({ ...field, rotation: 90 }, 'Rotate', false);
        const rotationDimensionsCorrect = rotated.canvas.width >= unrotated.canvas.height - 2 &&
          rotated.canvas.height >= unrotated.canvas.width - 2;
        rasterizeTextField(field, false);
        const pixelCount = activeLayer().canvas.tiles.size;
        return {
          original, moved,
          moveDelta: [moved[0] - original[0], moved[1] - original[1]],
          moveFlagCleared, snappedRotation,
          previewRotation, editorRotation, rotationDimensionsCorrect, clickDidNotStartDrag, rotatedMoveDelta,
          rasterized: state.textField === null && pixelCount > 0,
          rotationFlagCleared: textGeometryDragActive === false,
        };
      })()`);
      assert.deepEqual(result.moveDelta, [15, 10]);
      assert.equal(result.moveFlagCleared, true);
      assert.ok(Math.abs(result.snappedRotation - 45) < 1e-8);
      assert.equal(result.previewRotation, 'none');
      assert.equal(result.editorRotation, 'rotate(45deg)');
      assert.equal(result.rotationDimensionsCorrect, true);
      assert.equal(result.clickDidNotStartDrag, true);
      assert.deepEqual(result.rotatedMoveDelta, [10, 0]);
      assert.equal(result.rasterized, true);
      assert.equal(result.rotationFlagCleared, true);
    },
  },
  {
    name: 'text geometry drags roll back and release gesture state when the window loses focus',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(160, 120, '00000000');
        state.view = { x: 180, y: 140, scale: 1 };
        setTool('text');
        createTextField(20, 20, 'primary');
        const movedField = state.textField;
        const movedOriginal = [movedField.canvasX, movedField.canvasY];
        const moveRect = movedField.el.getBoundingClientRect();
        __sendPointer(movedField.el, 'pointerdown', moveRect.left + 24, moveRect.top + 18, 810, 0);
        __sendPointer(document, 'pointermove', moveRect.left + 54, moveRect.top + 38, 810, 0);
        const moveChanged = movedField.canvasX !== movedOriginal[0] || movedField.canvasY !== movedOriginal[1];
        window.dispatchEvent(new Event('blur'));
        __sendPointer(window, 'pointercancel', moveRect.left + 54, moveRect.top + 38, 810, 0);
        const moveRestored = movedField.canvasX === movedOriginal[0] && movedField.canvasY === movedOriginal[1];
        const moveFlagCleared = textGeometryDragActive === false;
        const toolSwitchAfterMove = setTool('stylus');

        setTool('text');
        createTextField(30, 28, 'primary');
        const resizedField = state.textField;
        const resizeOriginal = [resizedField.canvasX, resizedField.canvasY, resizedField.canvasW, resizedField.canvasH];
        const resizeRect = resizedField.el.getBoundingClientRect();
        __sendPointer(resizedField.el, 'pointerdown', resizeRect.right - 2, resizeRect.bottom - 2, 811, 0);
        __sendPointer(document, 'pointermove', resizeRect.right + 28, resizeRect.bottom + 18, 811, 0);
        const resizeChanged = resizedField.canvasW !== resizeOriginal[2] || resizedField.canvasH !== resizeOriginal[3];
        window.dispatchEvent(new Event('blur'));
        __sendPointer(window, 'pointercancel', resizeRect.right + 28, resizeRect.bottom + 18, 811, 0);
        const resizeRestored = [resizedField.canvasX, resizedField.canvasY, resizedField.canvasW, resizedField.canvasH]
          .every((value, index) => value === resizeOriginal[index]);
        const resizeFlagCleared = textGeometryDragActive === false;
        const toolSwitchAfterResize = setTool('stylus');
        return {
          moveChanged,
          moveRestored,
          moveFlagCleared,
          toolSwitchAfterMove,
          resizeChanged,
          resizeRestored,
          resizeFlagCleared,
          toolSwitchAfterResize,
        };
      })()`);
      assert.equal(result.moveChanged, true);
      assert.equal(result.moveRestored, true);
      assert.equal(result.moveFlagCleared, true);
      assert.equal(result.toolSwitchAfterMove, true);
      assert.equal(result.resizeChanged, true);
      assert.equal(result.resizeRestored, true);
      assert.equal(result.resizeFlagCleared, true);
      assert.equal(result.toolSwitchAfterResize, true);
    },
  },
  {
    name: 'text move ignores other-button release and Escape rolls back only the active geometry drag',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(240, 180, '00000000');
        state.view = { x: 160, y: 120, scale: 1 };
        setTool('text');
        createTextField(24, 20, 'primary');
        const field = state.textField;
        field.el.textContent = 'Move safely';
        handleTextFieldInput(field);
        const original = [field.canvasX, field.canvasY];
        const rect = field.el.getBoundingClientRect();
        const startX = rect.left + rect.width / 2;
        const startY = rect.top + rect.height / 2;
        __sendPointer(field.el, 'pointerdown', startX, startY, 8801, 0);
        __sendPointer(document, 'pointermove', startX + 20, startY + 12, 8801, 0);
        const movedBeforeOtherRelease = [field.canvasX, field.canvasY];
        __sendPointer(document, 'pointerup', startX + 20, startY + 12, 8801, 2, { buttons: 1 });
        const activeAfterOtherRelease = textGeometryDragActive;
        __sendPointer(document, 'pointermove', startX + 32, startY + 18, 8801, 0, { buttons: 1 });
        const continued = [field.canvasX, field.canvasY];
        field.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
        const afterEscape = [field.canvasX, field.canvasY];
        const editStillExists = state.textField === field && field.el.isConnected;
        const flagCleared = textGeometryDragActive === false;
        __sendPointer(document, 'pointermove', startX + 80, startY + 50, 8801, 0, { buttons: 1 });
        const noLateMovement = [field.canvasX, field.canvasY];
        __sendPointer(document, 'pointerup', startX + 80, startY + 50, 8801, 0);
        return {
          original, movedBeforeOtherRelease, activeAfterOtherRelease, continued, afterEscape,
          editStillExists, flagCleared, noLateMovement,
        };
      })()`);
      assert.deepEqual(result.movedBeforeOtherRelease, [result.original[0] + 20, result.original[1] + 12]);
      assert.equal(result.activeAfterOtherRelease, true);
      assert.deepEqual(result.continued, [result.original[0] + 32, result.original[1] + 18]);
      assert.deepEqual(result.afterEscape, result.original);
      assert.equal(result.editStillExists, true);
      assert.equal(result.flagCleared, true);
      assert.deepEqual(result.noLateMovement, result.original);
    },
  },
  {
    name: 'text preview rotates before fixed rectangular and mask selection clipping and matches rasterization',
    freshPage: true,
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(320, 240, '00000000');
        state.view = { x: 160, y: 120, scale: 1 };
        state.fontSize = 24;
        setTool('text');
        createTextField(38, 30, 'primary');
        const field = state.textField;
        field.canvasW = 220;
        field.canvasH = 100;
        field.rotation = 37;
        field.el.textContent = 'Rotate then clip';
        handleTextFieldInput(field);
        state.selection = { type: 'rect', x: 90, y: 62, w: 78, h: 46 };
        applyTextFieldDOM(field);
      })()`);
      await browser.waitFor("state.textField?.previewEl.style.display === 'block' && state.textField?.previewFrame === 0 && state.textField?.previewBounds !== null", 5000);
      const rectResult = await browser.evaluate(`(() => {
        const field = state.textField;
        const expected = renderTextCanvas(field, getTextFieldText(field), false);
        const preview = field.previewEl.getContext('2d').getImageData(0, 0, field.previewEl.width, field.previewEl.height).data;
        const actual = expected.canvas.getContext('2d').getImageData(0, 0, expected.canvas.width, expected.canvas.height).data;
        let mismatches = 0;
        for (let index = 0; index < actual.length; index++) if (actual[index] !== preview[index]) mismatches++;
        const geometryMatches = field.previewEl.width === expected.canvas.width &&
          field.previewEl.height === expected.canvas.height &&
          field.previewBounds.x === expected.x && field.previewBounds.y === expected.y;
        const previewIsNotCssRotated = field.previewEl.style.transform === 'none';
        const editorClipIsPolygon = field.el.style.clipPath.startsWith('polygon(');
        const committedFieldX = field.canvasX, committedFieldY = field.canvasY;
        const committed = rasterizeTextField(field, false);
        const layerContext = activeLayer().canvas.getContext('2d');
        let layerMismatches = 0;
        const image = expected.canvas.getContext('2d').getImageData(0, 0, expected.canvas.width, expected.canvas.height).data;
        const layerImage = layerContext.getImageData(committedFieldX + expected.x, committedFieldY + expected.y,
          expected.canvas.width, expected.canvas.height).data;
        for (let index = 0; index < image.length; index++) if (image[index] !== layerImage[index]) layerMismatches++;
        return { mismatches, geometryMatches, previewIsNotCssRotated, editorClipIsPolygon, committed, layerMismatches };
      })()`);
      assert.equal(rectResult.mismatches, 0);
      assert.equal(rectResult.geometryMatches, true);
      assert.equal(rectResult.previewIsNotCssRotated, true);
      assert.equal(rectResult.editorClipIsPolygon, true);
      assert.equal(rectResult.committed, true);
      assert.equal(rectResult.layerMismatches, 0);

      await browser.evaluate(`(() => {
        state.fontSize = 24;
        createTextField(36, 142, 'primary');
        const field = state.textField;
        field.canvasW = 220;
        field.canvasH = 74;
        field.rotation = -29;
        field.el.textContent = 'Mask clip after rotation';
        handleTextFieldInput(field);
        const mask = createPackedMask(state.canvasW, state.canvasH);
        maskUpdateRect(mask, 70, 150, 100, 50, 'add');
        state.selection = { type: 'mask', ...mask };
        applyTextFieldDOM(field);
      })()`);
      await browser.waitFor("state.textField?.previewEl.style.display === 'block' && state.textField?.previewFrame === 0 && state.textField?.previewBounds !== null", 5000);
      const maskResult = await browser.evaluate(`(() => {
        const field = state.textField;
        const expected = renderTextCanvas(field, getTextFieldText(field), false);
        const preview = field.previewEl.getContext('2d').getImageData(0, 0, field.previewEl.width, field.previewEl.height).data;
        const actual = expected.canvas.getContext('2d').getImageData(0, 0, expected.canvas.width, expected.canvas.height).data;
        let mismatches = 0;
        for (let index = 0; index < actual.length; index++) if (actual[index] !== preview[index]) mismatches++;
        return { mismatches, geometryMatches: field.previewEl.width === expected.canvas.width &&
          field.previewEl.height === expected.canvas.height && field.previewBounds.x === expected.x && field.previewBounds.y === expected.y };
      })()`);
      assert.equal(maskResult.mismatches, 0);
      assert.equal(maskResult.geometryMatches, true);
    },
  },
  {
    name: 'text move resize and rotation apply the final pointerup coordinates exactly once',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(360, 260, '00000000');
        state.view = { x: 180, y: 130, scale: 1 };
        state.fontSize = 20;
        setTool('text');
        createTextField(40, 35, 'primary');
        const field = state.textField;
        field.el.textContent = 'Final pointer position';
        handleTextFieldInput(field);

        const moveRect = field.el.getBoundingClientRect();
        const moveStart = { x: moveRect.left + moveRect.width / 2, y: moveRect.top + moveRect.height / 2 };
        const originalPosition = [field.canvasX, field.canvasY];
        startTFMove(field, new PointerEvent('pointerdown', {
          pointerId: 9201, pointerType: 'mouse', button: 0, buttons: 1,
          clientX: moveStart.x, clientY: moveStart.y,
        }));
        window.dispatchEvent(new PointerEvent('pointermove', {
          pointerId: 9201, pointerType: 'mouse', button: -1, buttons: 1,
          clientX: moveStart.x + 8, clientY: moveStart.y + 4,
        }));
        window.dispatchEvent(new PointerEvent('pointerup', {
          pointerId: 9201, pointerType: 'mouse', button: 0, buttons: 0,
          clientX: moveStart.x + 21, clientY: moveStart.y + 13,
        }));
        const moved = [field.canvasX - originalPosition[0], field.canvasY - originalPosition[1]];

        field.rotation = 0;
        applyTextFieldDOM(field);
        let center = getTextFieldClientCenter(field);
        const radius = 72;
        startTFRotate(field, new PointerEvent('pointerdown', {
          pointerId: 9202, pointerType: 'mouse', button: 2, buttons: 2,
          clientX: center.x + radius, clientY: center.y,
        }));
        const moveAngle = 9 * Math.PI / 180;
        window.dispatchEvent(new PointerEvent('pointermove', {
          pointerId: 9202, pointerType: 'mouse', button: 2, buttons: 2,
          clientX: center.x + radius * Math.cos(moveAngle), clientY: center.y + radius * Math.sin(moveAngle),
        }));
        const rotateMove = field.rotation;
        const finalAngle = 27 * Math.PI / 180;
        window.dispatchEvent(new PointerEvent('pointerup', {
          pointerId: 9202, pointerType: 'mouse', button: 2, buttons: 0,
          clientX: center.x + radius * Math.cos(finalAngle), clientY: center.y + radius * Math.sin(finalAngle),
        }));
        const rotated = field.rotation;

        field.rotation = 0;
        applyTextFieldDOM(field);
        const resizeRect = field.el.getBoundingClientRect();
        const resizeStart = { x: resizeRect.right, y: resizeRect.top + resizeRect.height / 2 };
        const originalWidth = field.canvasW;
        startTFResize(field, new PointerEvent('pointerdown', {
          pointerId: 9203, pointerType: 'mouse', button: 0, buttons: 1,
          clientX: resizeStart.x, clientY: resizeStart.y,
        }), { nearR: true });
        window.dispatchEvent(new PointerEvent('pointermove', {
          pointerId: 9203, pointerType: 'mouse', button: -1, buttons: 1,
          clientX: resizeStart.x + 5, clientY: resizeStart.y,
        }));
        window.dispatchEvent(new PointerEvent('pointerup', {
          pointerId: 9203, pointerType: 'mouse', button: 0, buttons: 0,
          clientX: resizeStart.x + 17, clientY: resizeStart.y,
        }));
        return {
          moved,
          rotateMove,
          rotated,
          resizedWidthDelta: field.canvasW - originalWidth,
          dragActive: textGeometryDragActive,
        };
      })()`);
      assert.deepEqual(result.moved, [21, 13]);
      assert.ok(Math.abs(result.rotateMove - 9) < 1e-8);
      assert.ok(Math.abs(result.rotated - 27) < 1e-8);
      assert.equal(result.resizedWidthDelta, 17);
      assert.equal(result.dragActive, false);
    },
  },
  {
    name: 'text commit with transparent, off-canvas or empty-selection pixels preserves the redo branch',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(128, 96, '00000000');
        const layer = activeLayer();
        withDocumentMutation([{ layer, rect: { x: 4, y: 5, w: 1, h: 1 } }], () => {
          markLayerDirty(layer, { x: 4, y: 5, w: 1, h: 1 });
          const context = layer.canvas.getContext('2d');
          context.fillStyle = '#d24a62';
          context.fillRect(4, 5, 1, 1);
          pushHistory();
        });
        undo();
        const baseline = { index: state.historyIndex, length: state.history.length };
        const commits = [];

        createTextField(18, 18, 'primary');
        let field = state.textField;
        field.el.textContent = 'Transparent glyphs';
        field.color = [220, 40, 80, 0];
        commits.push(rasterizeTextField(field, false));

        createTextField(18, 18, 'primary');
        field = state.textField;
        field.el.textContent = 'Outside the document';
        field.canvasX = 400;
        commits.push(rasterizeTextField(field, false));

        createTextField(18, 18, 'primary');
        field = state.textField;
        field.el.textContent = 'Clipped by empty selection';
        state.selection = createEmptySelectionMask(state.canvasW, state.canvasH);
        commits.push(rasterizeTextField(field, false));
        state.selection = null;

        const afterNoOps = { index: state.historyIndex, length: state.history.length };
        redo();
        const pixel = Array.from(layer.canvas.getContext('2d').getImageData(4, 5, 1, 1).data);
        return { baseline, commits, afterNoOps, redone: state.historyIndex === baseline.index + 1, pixel, finalIndex: state.historyIndex };
      })()`);
      assert.deepEqual(result.baseline, { index: 0, length: 2 });
      assert.deepEqual(result.commits, [true, true, true]);
      assert.deepEqual(result.afterNoOps, result.baseline);
      assert.equal(result.redone, true);
      assert.deepEqual(result.pixel, [210, 74, 98, 255]);
      assert.equal(result.finalIndex, 1);
    },
  },
  {
    name: 'text commit uses source-over with identity transform and restores the layer context state',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(160, 120, '00000000');
        const layer = activeLayer();
        const context = layer.canvas.getContext('2d');
        context.globalCompositeOperation = 'destination-out';
        context.globalAlpha = 0.25;
        context.translate(37, 19);
        createTextField(24, 28, 'primary');
        const field = state.textField;
        field.el.textContent = 'Source over';
        const committed = rasterizeTextField(field, false);
        const pixels = layer.canvas.getContext('2d').getImageData(0, 0, 160, 120).data;
        let visible = 0;
        for (let index = 3; index < pixels.length; index += 4) if (pixels[index]) visible++;
        const transform = context.getTransform();
        return {
          committed,
          visible,
          composite: context.globalCompositeOperation,
          alpha: context.globalAlpha,
          transform: [transform.a, transform.b, transform.c, transform.d, transform.e, transform.f],
        };
      })()`);
      assert.equal(result.committed, true);
      assert.ok(result.visible > 0);
      assert.equal(result.composite, 'destination-out');
      assert.equal(result.alpha, 0.25);
      assert.deepEqual(result.transform, [1, 0, 0, 1, 37, 19]);
    },
  },
  {
    name: 'text field grows to wrapped content during width resize and preserves the opposite vertical edge',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(360, 300, '00000000');
        state.view = { x: 180, y: 150, scale: 1 };
        state.fontSize = 20;
        state.gridEnabled = false;
        setTool('text');
        createTextField(35, 42, 'primary');
        const field = state.textField;
        field.canvasW = 230;
        field.canvasH = 80;
        field.el.textContent = 'A long line of text that should wrap repeatedly when the editable text box becomes much narrower than its original width. Unicode: Привет мир 😀';
        handleTextFieldInput(field);
        const originalWidth = field.canvasW;
        const originalBottom = field.canvasY + field.canvasH;
        const rect = field.el.getBoundingClientRect();
        const start = { x: rect.right, y: rect.top };
        startTFResize(field, new PointerEvent('pointerdown', {
          pointerId: 9204, pointerType: 'mouse', button: 0, buttons: 1,
          clientX: start.x, clientY: start.y,
        }), { nearR: true, nearT: true });
        window.dispatchEvent(new PointerEvent('pointermove', {
          pointerId: 9204, pointerType: 'mouse', button: -1, buttons: 1,
          clientX: start.x - 180, clientY: start.y,
        }));
        window.dispatchEvent(new PointerEvent('pointerup', {
          pointerId: 9204, pointerType: 'mouse', button: 0, buttons: 0,
          clientX: start.x - 180, clientY: start.y,
        }));
        const lines = getTextLayoutLines(field, getTextFieldText(field));
        const requiredHeight = Math.ceil(2 * TF_PAD + lines.length * field.fontSize * TF_LINE);
        return {
          originalWidth,
          width: field.canvasW,
          height: field.canvasH,
          requiredHeight,
          top: field.canvasY,
          originalBottom,
          bottom: field.canvasY + field.canvasH,
          lineCount: lines.length,
          scrollHeight: field.el.scrollHeight,
          clientHeight: field.el.clientHeight,
        };
      })()`);
      assert.ok(result.width < result.originalWidth);
      assert.ok(result.lineCount > 2);
      assert.ok(result.height >= result.requiredHeight);
      assert.equal(result.bottom, result.originalBottom);
      assert.ok(result.clientHeight >= result.scrollHeight - 2,
        `editable content must fit its auto-grown height: client ${result.clientHeight}, scroll ${result.scrollHeight}`);
    },
  },
  {
    name: 'text move resize and rotation rebase their pointer geometry when the canvas zoom changes mid-drag',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const wheelZoom = (x, y) => document.dispatchEvent(new WheelEvent('wheel', {
          bubbles: true, cancelable: true, clientX: x, clientY: y, deltaY: -Math.log(1.35) / 0.0015,
        }));
        initCanvas(320, 240, '00000000');
        state.view = { x: 160, y: 120, scale: 1 };
        state.fontSize = 20;
        setTool('text');
        createTextField(24, 20, 'primary');
        let field = state.textField;
        field.el.textContent = 'Move';
        handleTextFieldInput(field);
        let rect = field.el.getBoundingClientRect();
        let startX = rect.left + rect.width / 2, startY = rect.top + rect.height / 2;
        const moveStartX = field.canvasX;
        __sendPointer(field.el, 'pointerdown', startX, startY, 8811, 0);
        __sendPointer(document, 'pointermove', startX + 20, startY, 8811, 0);
        const moveAfterFirst = field.canvasX;
        wheelZoom(startX + 20, startY);
        const scaleAfterMoveZoom = state.view.scale;
        __sendPointer(document, 'pointermove', startX + 30, startY, 8811, 0, { buttons: 1 });
        const moveAfterZoom = field.canvasX;
        __sendPointer(document, 'pointerup', startX + 30, startY, 8811, 0);
        const moveExpected = moveStartX + 20 + Math.round(10 / scaleAfterMoveZoom);

        rasterizeTextField(field, true);
        state.view = { x: 160, y: 120, scale: 1 };
        createTextField(24, 20, 'primary');
        field = state.textField;
        field.el.textContent = 'Resize';
        handleTextFieldInput(field);
        const originalWidth = field.canvasW;
        rect = field.el.getBoundingClientRect();
        const resizeHandle = field.handles.se.getBoundingClientRect();
        startX = Math.round(resizeHandle.left + resizeHandle.width / 2);
        startY = Math.round(resizeHandle.top + resizeHandle.height / 2);
        __sendPointer(field.handles.se, 'pointerdown', startX, startY, 8812, 0);
        __sendPointer(document, 'pointermove', startX + 20, startY, 8812, 0);
        const resizeAfterFirst = field.canvasW;
        wheelZoom(startX + 20, startY);
        const scaleAfterResizeZoom = state.view.scale;
        __sendPointer(document, 'pointermove', startX + 30, startY, 8812, 0, { buttons: 1 });
        const resizeAfterZoom = field.canvasW;
        __sendPointer(document, 'pointerup', startX + 30, startY, 8812, 0);
        const resizeExpected = originalWidth + 20 + Math.round(10 / scaleAfterResizeZoom);

        rasterizeTextField(field, true);
        state.view = { x: 160, y: 120, scale: 1 };
        createTextField(24, 20, 'primary');
        field = state.textField;
        field.el.textContent = 'Rotate';
        handleTextFieldInput(field);
        let center = getTextFieldClientCenter(field);
        const radius = 70;
        startX = center.x + radius;
        startY = center.y;
        __sendPointer(field.el, 'pointerdown', startX, startY, 8813, 2);
        const firstAngle = 31 * Math.PI / 180;
        __sendPointer(document, 'pointermove', center.x + radius * Math.cos(firstAngle), center.y + radius * Math.sin(firstAngle), 8813, 2);
        const rotationAfterFirst = field.rotation;
        const firstPointerX = center.x + radius * Math.cos(firstAngle);
        const firstPointerY = center.y + radius * Math.sin(firstAngle);
        wheelZoom(firstPointerX, firstPointerY);
        center = getTextFieldClientCenter(field);
        const nextAngle = 41 * Math.PI / 180;
        __sendPointer(document, 'pointermove', center.x + radius * Math.cos(nextAngle), center.y + radius * Math.sin(nextAngle), 8813, 2, { buttons: 2 });
        const rotationAfterZoom = field.rotation;
        __sendPointer(document, 'pointerup', center.x + radius * Math.cos(nextAngle), center.y + radius * Math.sin(nextAngle), 8813, 2);
        return {
          moveAfterFirst, moveAfterZoom, moveExpected,
          resizeAfterFirst, resizeAfterZoom, resizeExpected,
          rotationAfterFirst, rotationAfterZoom, rotationFlagCleared: textGeometryDragActive === false,
        };
      })()`);
      assert.equal(result.moveAfterFirst, 44);
      assert.equal(result.moveAfterZoom, result.moveExpected);
      assert.equal(result.resizeAfterFirst, 220);
      assert.equal(result.resizeAfterZoom, result.resizeExpected);
      assert.ok(Math.abs(result.rotationAfterFirst - 31) < 1);
      assert.ok(Math.abs(result.rotationAfterZoom - 41) < 1);
      assert.equal(result.rotationFlagCleared, true);
    },
  },
  {
    name: 'Shift drag inside a text field selects text instead of moving the field',
    freshPage: true,
    run: async browser => {
      const points = await browser.evaluate(`(() => {
        initCanvas(300, 180, '00000000');
        state.view = { x: 160, y: 120, scale: 1 };
        state.fontSize = 24;
        setTool('text');
        createTextField(24, 28, 'primary');
        const field = state.textField;
        field.el.textContent = 'Select this text with Shift';
        handleTextFieldInput(field);
        const range = document.createRange();
        range.selectNodeContents(field.el);
        const textRect = range.getBoundingClientRect();
        return {
          start: { x: Math.round(textRect.left + 3), y: Math.round(textRect.top + textRect.height / 2) },
          end: { x: Math.round(textRect.left + 82), y: Math.round(textRect.top + textRect.height / 2) },
          original: [field.canvasX, field.canvasY],
        };
      })()`);
      await browser.mouseDrag(points.start, points.end, { steps: 8, intervalMs: 5, modifiers: 8 });
      const result = await browser.evaluate(`(() => ({
        selected: window.getSelection()?.toString() || '',
        position: [state.textField.canvasX, state.textField.canvasY],
        dragActive: textGeometryDragActive,
        content: getTextFieldText(state.textField),
        activeElement: document.activeElement?.outerHTML?.slice(0, 180) || null,
        selectionRangeCount: window.getSelection()?.rangeCount || 0,
      }))()`);
      assert.ok(result.selected.length >= 4, `Shift-drag should create a non-empty native text selection; received ${JSON.stringify(result)}.`);
      assert.deepEqual(result.position, points.original, 'Selecting text must not move the text box.');
      assert.equal(result.dragActive, false);
      assert.equal(result.content, 'Select this text with Shift');
    },
  },
  {
    name: 'PNG export yields during large layer and tile passes and keeps exact row pixels',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        if (typeof CompressionStream !== 'function') throw new Error('CompressionStream is required in current Chromium.');
        const emptySurface = { baseColor: null, getTile: () => null };
        const baseSurface = { baseColor: [31, 71, 111, 255], getTile: () => null };
        const documentSnapshot = {
          canvasW: 100000,
          canvasH: 1,
          floating: null,
          layers: Array.from({ length: 2400 }, (_, index) => ({
            visible: true,
            canvas: index === 0 ? baseSurface : emptySurface,
          })),
        };
        let active = true;
        let timerTicks = 0;
        let timerId;
        const tick = () => {
          if (!active) return;
          timerTicks++;
          timerId = setTimeout(tick, 0);
        };
        timerId = setTimeout(tick, 0);
        try {
          const blob = await window.__testWritePngBlob(documentSnapshot);
          const timerTicksAtExport = timerTicks;
          const bytes = new Uint8Array(await blob.arrayBuffer());
          const chunks = [];
          let offset = 8;
          while (offset + 12 <= bytes.length) {
            const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, false);
            const type = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8));
            if (type === 'IDAT') chunks.push(bytes.slice(offset + 8, offset + 8 + length));
            offset += length + 12;
            if (type === 'IEND') break;
          }
          const compressed = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
          let cursor = 0;
          for (const chunk of chunks) { compressed.set(chunk, cursor); cursor += chunk.length; }
          const decompressor = new DecompressionStream('deflate');
          const writer = decompressor.writable.getWriter();
          const reader = decompressor.readable.getReader();
          const read = (async () => {
            const output = [];
            while (true) {
              const item = await reader.read();
              if (item.done) break;
              output.push(item.value);
            }
            return output;
          })();
          await writer.write(compressed);
          await writer.close();
          const rawChunks = await read;
          const raw = new Uint8Array(rawChunks.reduce((sum, chunk) => sum + chunk.length, 0));
          cursor = 0;
          for (const chunk of rawChunks) { raw.set(chunk, cursor); cursor += chunk.length; }
          const decodedFirstRow = new Uint8Array(100000 * 4);
          const filter = raw[0];
          const paeth = (a, b, c) => {
            const p = a + b - c;
            const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
            return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          };
          for (let index = 0; index < decodedFirstRow.length; index++) {
            const left = index >= 4 ? decodedFirstRow[index - 4] : 0;
            const predictor = filter === 1 ? left : filter === 3 ? Math.floor(left / 2) : filter === 4 ? paeth(left, 0, 0) : 0;
            decodedFirstRow[index] = (raw[index + 1] + predictor) & 255;
          }
          return {
            timerTicks: timerTicksAtExport,
            type: blob.type,
            rawLength: raw.length,
            filter,
            firstPixel: Array.from(decodedFirstRow.subarray(0, 4)),
            lastPixel: Array.from(decodedFirstRow.subarray(decodedFirstRow.length - 4)),
          };
        } finally {
          active = false;
          clearTimeout(timerId);
        }
      })()`);
      assert.equal(result.type, 'image/png');
      assert.ok(result.timerTicks >= 2);
      assert.equal(result.rawLength, 400001);
      assert.ok(result.filter >= 0 && result.filter <= 4);
      assert.deepEqual(result.firstPixel, [31, 71, 111, 255]);
      assert.deepEqual(result.lastPixel, [31, 71, 111, 255]);
    },
  },
  {
    name: 'clipboard PNG row sorting and tile writing yield for wide sparse surfaces',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const tileCount = 4096;
        const width = tileCount * LAYER_TILE_SIZE;
        const surface = createLayerSurface(width, 1);
        for (let tx = tileCount - 1; tx >= 0; tx--) {
          surface.setSolidTile(tx, 0, [tx & 255, (tx >>> 8) & 255, 77, 255], false);
        }
        let active = true;
        let timerTicks = 0;
        let timerId;
        const tick = () => {
          if (!active) return;
          timerTicks++;
          timerId = setTimeout(tick, 0);
        };
        timerId = setTimeout(tick, 0);
        let byteLength = 0;
        let writes = 0;
        let firstPixel = null;
        let lastPixel = null;
        try {
          await writeClipboardPngRows(surface, {
            write(data) {
              byteLength += data.length;
              writes++;
              if (data.length > 1) {
                const pixel = Array.from(data.subarray(0, 4));
                if (!firstPixel) firstPixel = pixel;
                lastPixel = pixel;
              }
            },
          });
          return { timerTicks, byteLength, writes, firstPixel, lastPixel, cachedTiles: surface.tilesByRow.get(0)._orderedTiles.length };
        } finally {
          active = false;
          clearTimeout(timerId);
        }
      })()`);
      assert.ok(result.timerTicks >= 2);
      assert.equal(result.byteLength, 1 + 4096 * 256 * 4);
      assert.equal(result.writes, 4097);
      assert.deepEqual(result.firstPixel, [0, 0, 77, 255]);
      assert.deepEqual(result.lastPixel, [255, 15, 77, 255]);
      assert.equal(result.cachedTiles, 4096);
    },
  },
  {
    name: 'panning rolls back when the window loses focus and ignores later pointer movement',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(160, 120, '00000000');
        state.view = { x: 110, y: 85, scale: 1 };
        renderBase();
        const rect = viewCanvas.getBoundingClientRect();
        const startX = rect.left + 40;
        const startY = rect.top + 36;
        const original = [state.view.x, state.view.y];
        __sendPointer(viewCanvas, 'pointerdown', startX, startY, 812, 1);
        __sendPointer(document, 'pointermove', startX + 35, startY + 24, 812, 1);
        const moved = state.view.x !== original[0] || state.view.y !== original[1];
        const beforeBlur = [state.view.x, state.view.y];
        window.dispatchEvent(new Event('blur'));
        const restored = state.view.x === original[0] && state.view.y === original[1];
        const inactive = panning === null;
        __sendPointer(document, 'pointermove', startX + 90, startY + 80, 812, 1);
        const stableAfterLateMove = state.view.x === original[0] && state.view.y === original[1];
        __sendPointer(document, 'pointercancel', startX + 90, startY + 80, 812, 1);
        return { moved, beforeBlur, restored, inactive, stableAfterLateMove };
      })()`);
      assert.equal(result.moved, true);
      assert.notDeepEqual(result.beforeBlur, [110, 85]);
      assert.equal(result.restored, true);
      assert.equal(result.inactive, true);
      assert.equal(result.stableAfterLateMove, true);
    },
  },
  {
    name: 'keyboard brush activation shows its cursor at the last pointer position and keeps the native cursor until a position is known',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(96, 72, '00000000');
        state.view = { x: 24, y: 18, scale: 1 };
        state.stylusSize = 8;
        state.tool = 'arrow';
        lastMouseClient = null;
        updateCursor();
        const canvasRect = viewCanvas.getBoundingClientRect();
        const x = canvasRect.left + 64;
        const y = canvasRect.top + 52;
        const activate = () => window.dispatchEvent(new KeyboardEvent('keydown', {
          bubbles: true, cancelable: true, key: '5', code: 'Digit5',
        }));

        activate();
        const withoutKnownPosition = {
          tool: state.tool,
          cursor: viewCanvas.style.cursor,
          display: brushCursor.style.display,
        };

        __sendPointer(viewCanvas, 'pointermove', x, y, 12881, -1);
        const afterFirstPointerMove = {
          cursor: viewCanvas.style.cursor,
          display: brushCursor.style.display,
        };

        setTool('arrow');
        activate();
        const afterKeyboardReactivation = {
          tool: state.tool,
          cursor: viewCanvas.style.cursor,
          display: brushCursor.style.display,
          left: Number.parseFloat(brushCursor.style.left),
          top: Number.parseFloat(brushCursor.style.top),
        };
        const cx = (x - viewCanvasRect.left - state.view.x) / state.view.scale;
        const cy = (y - viewCanvasRect.top - state.view.y) / state.view.scale;
        const half = Math.floor(state.stylusSize / 2);
        const centerX = viewCanvasRect.left + state.view.x + (Math.floor(cx) - half + state.stylusSize / 2) * state.view.scale;
        const centerY = viewCanvasRect.top + state.view.y + (Math.floor(cy) - half + state.stylusSize / 2) * state.view.scale;
        const expected = [centerX - state.stylusSize * state.view.scale / 2, centerY - state.stylusSize * state.view.scale / 2];
        setTool('arrow');
        return { withoutKnownPosition, afterFirstPointerMove, afterKeyboardReactivation, expected };
      })()`);
      assert.deepEqual(result.withoutKnownPosition, { tool: 'stylus', cursor: 'default', display: 'none' });
      assert.deepEqual(result.afterFirstPointerMove, { cursor: 'none', display: 'block' });
      assert.equal(result.afterKeyboardReactivation.tool, 'stylus');
      assert.equal(result.afterKeyboardReactivation.cursor, 'none');
      assert.equal(result.afterKeyboardReactivation.display, 'block');
      assert.ok(Math.abs(result.afterKeyboardReactivation.left - result.expected[0]) < 0.001, JSON.stringify(result));
      assert.ok(Math.abs(result.afterKeyboardReactivation.top - result.expected[1]) < 0.001);
    },
  },
  {
    name: 'brush cursor uses a 2x2 checkerboard point below two screen pixels and exact geometry at and above the threshold',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(96, 72, '00000000');
        state.view = { x: 24, y: 18, scale: 0.25 };
        state.stylusSize = 1;
        state.tool = 'stylus';
        refreshCanvasRect();
        const rect = viewCanvas.getBoundingClientRect();
        const x = rect.left + 74;
        const y = rect.top + 62;
        __sendPointer(viewCanvas, 'pointermove', x, y, 12882, -1);
        const pointStyle = getComputedStyle(brushCursor);
        const pointIndicator = {
          visible: brushCursor.style.display === 'block',
          classApplied: brushCursor.classList.contains('point-indicator'),
          width: Number.parseFloat(brushCursor.style.width),
          height: Number.parseFloat(brushCursor.style.height),
          left: Number.parseFloat(brushCursor.style.left),
          top: Number.parseFloat(brushCursor.style.top),
          background: pointStyle.backgroundImage,
          backgroundSize: pointStyle.backgroundSize,
          backgroundPosition: pointStyle.backgroundPosition,
          backgroundRepeat: pointStyle.backgroundRepeat,
        };

        state.stylusSize = 8;
        refreshBrushCursor();
        const exactAtThreshold = {
          visible: brushCursor.style.display === 'block',
          classApplied: brushCursor.classList.contains('point-indicator'),
          width: Number.parseFloat(brushCursor.style.width),
          height: Number.parseFloat(brushCursor.style.height),
        };
        state.stylusSize = 24;
        refreshBrushCursor();
        const exactAboveThreshold = {
          visible: brushCursor.style.display === 'block',
          classApplied: brushCursor.classList.contains('point-indicator'),
          width: Number.parseFloat(brushCursor.style.width),
          height: Number.parseFloat(brushCursor.style.height),
        };
        state.stylusSize = 1;
        refreshBrushCursor();
        const pointRestored = brushCursor.classList.contains('point-indicator');
        setTool('arrow');
        return { pointIndicator, exactAtThreshold, exactAboveThreshold, pointRestored };
      })()`);
      assert.equal(result.pointIndicator.visible, true);
      assert.equal(result.pointIndicator.classApplied, true);
      assert.equal(result.pointIndicator.width, 2);
      assert.equal(result.pointIndicator.height, 2);
      assert.equal(Number.isInteger(result.pointIndicator.left), true);
      assert.equal(Number.isInteger(result.pointIndicator.top), true);
      assert.equal((result.pointIndicator.background.match(/linear-gradient/g) || []).length, 4);
      assert.match(result.pointIndicator.background, /rgb\(0, 0, 0\)/);
      assert.match(result.pointIndicator.background, /rgb\(255, 255, 255\)/);
      // CSSOM may serialize a single background-size/repeat value when the same
      // value applies to all four background layers; shorter lists repeat their last item.
      assert.ok(result.pointIndicator.backgroundSize.split(',').every(value => value.trim() === '1px 1px'));
      assert.equal(result.pointIndicator.backgroundPosition, '0px 0px, 1px 0px, 0px 1px, 1px 1px');
      assert.ok(result.pointIndicator.backgroundRepeat.split(',').every(value => value.trim() === 'no-repeat'));
      assert.deepEqual(result.exactAtThreshold, { visible: true, classApplied: false, width: 2, height: 2 });
      assert.deepEqual(result.exactAboveThreshold, { visible: true, classApplied: false, width: 6, height: 6 });
      assert.equal(result.pointRestored, true);
    },
  },
  {
    name: 'tool controller synchronizes selected controls and blocks switches during locked document states',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const originalTool = state.tool;
        const switched = setTool('stylus');
        const stylusButton = document.querySelector('#toolsGroup [data-tool="stylus"]');
        const selectedTool = {
          tool: state.tool,
          activeClass: stylusButton.classList.contains('active'),
          ariaPressed: stylusButton.getAttribute('aria-pressed'),
        };

        savingProject = true;
        const blockedWhileSaving = setTool('wand');
        savingProject = false;

        documentRecoveryRequired = true;
        const blockedDuringRecovery = setTool('wand');
        documentRecoveryRequired = false;

        sensitivityDragActive = true;
        const blockedDuringGesture = setTool('wand');
        sensitivityDragActive = false;

        const toolAfterBlockedSwitches = state.tool;
        setTool(originalTool);
        return { switched, selectedTool, blockedWhileSaving, blockedDuringRecovery, blockedDuringGesture, toolAfterBlockedSwitches };
      })()`);

      assert.equal(result.switched, true);
      assert.deepEqual(result.selectedTool, { tool: 'stylus', activeClass: true, ariaPressed: 'true' });
      assert.equal(result.blockedWhileSaving, false);
      assert.equal(result.blockedDuringRecovery, false);
      assert.equal(result.blockedDuringGesture, false);
      assert.equal(result.toolAfterBlockedSwitches, 'stylus');
    },
  },
  {
    name: 'sensitivity controls clamp adjustments and commit or cancel pointer drags cleanly',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        setTool('wand');
        state.sensitivity = 50;
        updateSensField();

        const initialTolerance = sensitivityTolerance();
        const adjusted = await adjustSens(10);
        const adjustedValue = state.sensitivity;
        const adjustedTolerance = sensitivityTolerance();
        state.sensitivity = 250;
        updateSensField();
        const clamped = await adjustSens(10);
        const clampedValue = state.sensitivity;
        const unchangedAtLimit = await adjustSens(1);

        state.sensitivity = 128;
        updateSensField();
        const field = document.querySelector('#sensField');
        field.getBoundingClientRect = () => ({ left: 100, top: 10, right: 200, bottom: 34, width: 100, height: 24 });
        const dragPointerId = 971;
        __sendPointer(field, 'pointerdown', 150, 20, dragPointerId, 0);
        const dragStarted = sensitivityDragActive;
        __sendPointer(window, 'pointermove', 160, 20, dragPointerId, 0);
        await new Promise(resolve => setTimeout(resolve, 0));
        __sendPointer(window, 'pointerup', 160, 20, dragPointerId, 0);
        await new Promise(resolve => setTimeout(resolve, 0));
        const committedValue = state.sensitivity;
        const releasedAfterCommit = !sensitivityDragActive;

        state.sensitivity = 50;
        updateSensField();
        const multiButtonPointerId = 973;
        __sendPointer(field, 'pointerdown', 110, 20, multiButtonPointerId, 0, { buttons: 1 });
        await new Promise(resolve => setTimeout(resolve, 0));
        const sensitivityAfterPrimaryStart = state.sensitivity;
        __sendPointer(field, 'pointerdown', 110, 20, multiButtonPointerId, 2, { buttons: 3 });
        __sendPointer(window, 'pointerup', 110, 20, multiButtonPointerId, 2, { buttons: 1 });
        const activeAfterSecondaryRelease = sensitivityDragActive;
        __sendPointer(window, 'pointermove', 150, 20, multiButtonPointerId, 0, { buttons: 1 });
        await new Promise(resolve => setTimeout(resolve, 0));
        const valueAfterContinuedMove = state.sensitivity;
        const ariaValueAfterContinuedMove = field.getAttribute('aria-valuenow');
        const textAfterContinuedMove = field.textContent;
        __sendPointer(window, 'pointerup', 150, 20, multiButtonPointerId, 0, { buttons: 0 });
        await new Promise(resolve => setTimeout(resolve, 0));
        const inactiveAfterPrimaryRelease = !sensitivityDragActive;

        state.sensitivity = 70;
        updateSensField();
        const primaryFirstPointerId = 974;
        __sendPointer(field, 'pointerdown', 120, 20, primaryFirstPointerId, 0, { buttons: 1 });
        await new Promise(resolve => setTimeout(resolve, 0));
        __sendPointer(window, 'pointermove', 140, 20, primaryFirstPointerId, 0, { buttons: 1 });
        await new Promise(resolve => setTimeout(resolve, 0));
        const valueBeforePrimaryRelease = state.sensitivity;
        __sendPointer(field, 'pointerdown', 140, 20, primaryFirstPointerId, 2, { buttons: 3 });
        __sendPointer(window, 'pointerup', 140, 20, primaryFirstPointerId, 0, { buttons: 2 });
        await new Promise(resolve => setTimeout(resolve, 0));
        const inactiveAfterPrimaryReleasedFirst = !sensitivityDragActive;
        const valueAfterPrimaryReleasedFirst = state.sensitivity;
        __sendPointer(window, 'pointerup', 140, 20, primaryFirstPointerId, 2, { buttons: 0 });
        const remainsInactiveAfterSecondaryRelease = !sensitivityDragActive;

        const rightOnlyPointerId = 975;
        __sendPointer(field, 'pointerdown', 130, 20, rightOnlyPointerId, 2, { buttons: 2 });
        const rightButtonDoesNotStartDrag = !sensitivityDragActive;
        __sendPointer(window, 'pointerup', 130, 20, rightOnlyPointerId, 2, { buttons: 0 });

        state.sensitivity = 30;
        updateSensField();
        const buttonsFallbackPointerId = 976;
        __sendPointer(field, 'pointerdown', 110, 20, buttonsFallbackPointerId, 0, { buttons: 1 });
        await new Promise(resolve => setTimeout(resolve, 0));
        __sendPointer(window, 'pointermove', 140, 20, buttonsFallbackPointerId, 0, { buttons: 2 });
        await new Promise(resolve => setTimeout(resolve, 0));
        const inactiveAfterButtonsFallback = !sensitivityDragActive;
        const valueAfterButtonsFallback = state.sensitivity;
        __sendPointer(window, 'pointerup', 140, 20, buttonsFallbackPointerId, 2, { buttons: 0 });

        state.sensitivity = 30;
        updateSensField();
        const finalMouseUpPointerId = 977;
        __sendPointer(field, 'pointerdown', 110, 20, finalMouseUpPointerId, 0, { buttons: 1 });
        __sendPointer(window, 'pointermove', 120, 20, finalMouseUpPointerId, 0, { buttons: 1 });
        await new Promise(resolve => setTimeout(resolve, 0));
        window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: 190, clientY: 20 }));
        await new Promise(resolve => setTimeout(resolve, 0));
        const inactiveAfterFinalMouseUp = !sensitivityDragActive;
        const valueFromFinalMouseUp = state.sensitivity;
        __sendPointer(window, 'pointerup', 190, 20, finalMouseUpPointerId, 0, { buttons: 0 });

        state.sensitivity = committedValue;
        updateSensField();
        const cancelPointerId = 972;
        __sendPointer(field, 'pointerdown', 160, 20, cancelPointerId, 0);
        __sendPointer(window, 'pointermove', 180, 20, cancelPointerId, 0);
        await new Promise(resolve => setTimeout(resolve, 0));
        const valueBeforeCancel = state.sensitivity;
        __sendPointer(window, 'pointercancel', 180, 20, cancelPointerId, 0);
        await new Promise(resolve => setTimeout(resolve, 0));
        return {
          adjusted, initialTolerance, adjustedTolerance, adjustedValue, clamped, clampedValue, unchangedAtLimit,
          dragStarted, committedValue, releasedAfterCommit,
          sensitivityAfterPrimaryStart, activeAfterSecondaryRelease, valueAfterContinuedMove,
          ariaValueAfterContinuedMove, textAfterContinuedMove, inactiveAfterPrimaryRelease,
          valueBeforePrimaryRelease, inactiveAfterPrimaryReleasedFirst, valueAfterPrimaryReleasedFirst,
          remainsInactiveAfterSecondaryRelease, rightButtonDoesNotStartDrag,
          inactiveAfterButtonsFallback, valueAfterButtonsFallback,
          inactiveAfterFinalMouseUp, valueFromFinalMouseUp,
          valueBeforeCancel, restoredAfterCancel: state.sensitivity,
          releasedAfterCancel: !sensitivityDragActive,
          fieldValue: document.querySelector('#sensField')?.textContent ?? null,
        };
      })()`);

      assert.equal(result.adjusted, true);
      assert.equal(result.adjustedTolerance, result.initialTolerance + 10);
      assert.equal(result.adjustedValue, result.adjustedTolerance);
      assert.equal(result.clamped, true);
      assert.equal(result.clampedValue, 255);
      assert.equal(result.unchangedAtLimit, false);
      assert.equal(result.dragStarted, true);
      assert.equal(result.committedValue, 153);
      assert.equal(result.releasedAfterCommit, true);
      assert.equal(result.sensitivityAfterPrimaryStart, 26);
      assert.equal(result.activeAfterSecondaryRelease, true);
      assert.equal(result.valueAfterContinuedMove, 128);
      assert.equal(result.ariaValueAfterContinuedMove, '128');
      assert.equal(result.textAfterContinuedMove, '128');
      assert.equal(result.inactiveAfterPrimaryRelease, true);
      assert.equal(result.valueBeforePrimaryRelease, 102);
      assert.equal(result.inactiveAfterPrimaryReleasedFirst, true);
      assert.equal(result.valueAfterPrimaryReleasedFirst, 102);
      assert.equal(result.remainsInactiveAfterSecondaryRelease, true);
      assert.equal(result.rightButtonDoesNotStartDrag, true);
      assert.equal(result.inactiveAfterButtonsFallback, true);
      assert.equal(result.valueAfterButtonsFallback, 102);
      assert.equal(result.inactiveAfterFinalMouseUp, true);
      assert.equal(result.valueFromFinalMouseUp, 230);
      assert.equal(result.valueBeforeCancel, 204);
      assert.equal(result.restoredAfterCancel, result.committedValue);
      assert.equal(result.releasedAfterCancel, true);
      assert.equal(result.fieldValue, '153');
    },
  },


  {
    name: 'sensitivity slider exposes an accessible keyboard control with single-tolerance precision',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const waitForKeyboardAdjustment = async () => {
          for (let attempt = 0; attempt < 100; attempt++) {
            if (!sensitivityKeyboardPumpActive) return;
            await new Promise(resolve => setTimeout(resolve, 0));
          }
          throw new Error('Keyboard sensitivity adjustment did not finish.');
        };
        setTool('wand');
        state.sensitivity = 50;
        updateSensField();
        const field = document.querySelector('#sensField');
        const initial = {
          role: field.getAttribute('role'),
          tabIndex: field.tabIndex,
          min: field.getAttribute('aria-valuemin'),
          max: field.getAttribute('aria-valuemax'),
          now: field.getAttribute('aria-valuenow'),
          valueText: field.getAttribute('aria-valuetext'),
          title: field.title,
          display: field.textContent,
        };
        field.focus();
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        await waitForKeyboardAdjustment();
        const afterOne = { tolerance: sensitivityTolerance(), now: field.getAttribute('aria-valuenow') };
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true }));
        await waitForKeyboardAdjustment();
        const afterTen = sensitivityTolerance();
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
        await waitForKeyboardAdjustment();
        const atHome = sensitivityTolerance();
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
        await waitForKeyboardAdjustment();
        const atEnd = sensitivityTolerance();
        return { initial, afterOne, afterTen, atHome, atEnd, finalValueText: field.getAttribute('aria-valuetext') };
      })()`);
      assert.equal(result.initial.role, 'slider');
      assert.equal(result.initial.tabIndex, 0);
      assert.equal(result.initial.min, '0');
      assert.equal(result.initial.max, '255');
      assert.equal(result.initial.now, '50');
      assert.equal(result.initial.valueText, '50 из 255');
      assert.equal(result.initial.display, '50');
      assert.equal(result.initial.title.includes('%'), false);
      assert.equal(result.afterOne.tolerance, 51);
      assert.equal(result.afterTen, 61);
      assert.equal(result.atHome, 0);
      assert.equal(result.atEnd, 255);
      assert.equal(result.finalValueText, '255 из 255');
    },
  },

  {
    name: 'repeated keyboard sensitivity changes are coalesced while a fill recalculation is in progress',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        setTool('colors');
        state.sensitivity = 50;
        state.lastFill = { btn: 0, historyIndex: state.historyIndex, layerIndex: state.activeLayerIndex };
        updateSensField();
        const originalReapplyFill = reapplyFill;
        const appliedValues = [];
        const dispatchResults = [];
        reapplyFill = async () => {
          appliedValues.push(state.sensitivity);
          pixelOperationPending = true;
          try {
            await new Promise(resolve => setTimeout(resolve, 35));
            return true;
          } finally {
            pixelOperationPending = false;
          }
        };
        try {
          const field = document.querySelector('#sensField');
          field.focus();
          const send = key => {
            const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
            const dispatchResult = field.dispatchEvent(event);
            dispatchResults.push({ dispatchResult, defaultPrevented: event.defaultPrevented });
          };

          send('ArrowRight');
          await new Promise(resolve => setTimeout(resolve, 5));
          for (let index = 0; index < 4; index++) send('ArrowRight');

          const started = performance.now();
          while (sensitivityKeyboardPumpActive || pixelOperationPending) {
            if (performance.now() - started > 3000) throw new Error('Queued keyboard sensitivity changes did not finish.');
            await new Promise(resolve => setTimeout(resolve, 1));
          }

          return {
            sensitivity: state.sensitivity,
            fieldValue: field.textContent,
            appliedValues,
            dispatchResults,
            pumpActive: sensitivityKeyboardPumpActive,
            pixelOperationPending,
          };
        } finally {
          reapplyFill = originalReapplyFill;
          pixelOperationPending = false;
          sensitivityKeyboardRequested = null;
          sensitivityKeyboardPumpActive = false;
        }
      })()`);
      assert.equal(result.sensitivity, 55);
      assert.equal(result.fieldValue, '55');
      assert.deepEqual(result.appliedValues, [51, 55], 'repeated keys during one recalculation should collapse into one follow-up recalculation');
      assert.equal(result.dispatchResults.length, 5);
      assert.ok(result.dispatchResults.every(item => item.defaultPrevented && !item.dispatchResult), 'handled slider keys should prevent the browser default action');
      assert.equal(result.pumpActive, false);
      assert.equal(result.pixelOperationPending, false);
    },
  },

  {
    name: 'sensitivity re-fills reuse one history entry for contiguous and tiled execution and undo or redo once',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const results = [];
        const originalBudgetCheck = shouldUseContiguousPixelBuffer;
        const waitForSensitivityDrag = async () => {
          for (let i = 0; i < 2000 && sensitivityDragActive; i++) await new Promise(resolve => setTimeout(resolve, 1));
          return !sensitivityDragActive;
        };
        try {
          for (const tiled of [false, true]) {
            initCanvas(16, 4, '000000FF');
            const layer = activeLayer();
            const context = layer.canvas.getContext('2d');
            const image = context.createImageData(16, 4);
            for (let y = 0; y < 4; y++) {
              for (let x = 0; x < 16; x++) image.data.set([x * 4, 0, 0, 255], (y * 16 + x) * 4);
            }
            context.putImageData(image, 0, 0);
            if (tiled) shouldUseContiguousPixelBuffer = () => false;
            else shouldUseContiguousPixelBuffer = originalBudgetCheck;
            setTool('colors');
            state.sensitivity = 0;
            state.primary = [220, 24, 36, 255];
            updateSensField();

            const sourcePixels = Array.from(context.getImageData(0, 0, 16, 4).data);
            const filled = await performColorFill(layer, 0, 0, 0, null);
            const fillHistoryIndex = state.historyIndex;
            const fillHistoryLength = state.history.length;
            const initialFillPixels = Array.from(context.getImageData(0, 0, 16, 4).data);
            const sensitivityField = document.querySelector('#sensField');
            sensitivityField.getBoundingClientRect = () => ({ left: 100, top: 10, right: 300, bottom: 34, width: 200, height: 24 });

            const commitPointerId = tiled ? 981 : 971;
            __sendPointer(sensitivityField, 'pointerdown', 100, 20, commitPointerId, 0);
            for (const clientX of [104, 108]) {
              window.dispatchEvent(new PointerEvent('pointermove', {
                bubbles: true, pointerId: commitPointerId, pointerType: 'mouse', button: -1, buttons: 1, clientX,
              }));
              await new Promise(resolve => setTimeout(resolve, 35));
            }
            window.dispatchEvent(new PointerEvent('pointerup', {
              bubbles: true, pointerId: commitPointerId, pointerType: 'mouse', clientX: 108,
            }));
            const committedAndReleased = await waitForSensitivityDrag();
            __sendPointer(window, 'pointercancel', 108, 20, commitPointerId, 0);
            const committed = {
              sensitivity: state.sensitivity,
              historyIndex: state.historyIndex,
              historyLength: state.history.length,
              lastFillIndex: state.lastFill?.historyIndex ?? null,
              pixels: Array.from(context.getImageData(0, 0, 16, 4).data),
            };

            const cancelPointerId = tiled ? 982 : 972;
            __sendPointer(sensitivityField, 'pointerdown', 108, 20, cancelPointerId, 0);
            window.dispatchEvent(new PointerEvent('pointermove', {
              bubbles: true, pointerId: cancelPointerId, pointerType: 'mouse', button: -1, buttons: 1, clientX: 112,
            }));
            await new Promise(resolve => setTimeout(resolve, 35));
            const valueBeforeCancel = state.sensitivity;
            window.dispatchEvent(new PointerEvent('pointercancel', {
              bubbles: true, pointerId: cancelPointerId, pointerType: 'mouse', button: -1, buttons: 1, clientX: 112,
            }));
            const cancelledAndReleased = await waitForSensitivityDrag();
            __sendPointer(window, 'pointercancel', 112, 20, cancelPointerId, 0);
            const afterCancel = {
              sensitivity: state.sensitivity,
              historyIndex: state.historyIndex,
              historyLength: state.history.length,
              lastFillIndex: state.lastFill?.historyIndex ?? null,
              redoEnabled: state.historyIndex < state.history.length - 1,
              pixels: Array.from(context.getImageData(0, 0, 16, 4).data),
            };

            undo();
            const afterUndo = {
              historyIndex: state.historyIndex,
              pixels: Array.from(activeLayer().canvas.getContext('2d').getImageData(0, 0, 16, 4).data),
            };
            redo();
            const afterRedo = {
              historyIndex: state.historyIndex,
              pixels: Array.from(activeLayer().canvas.getContext('2d').getImageData(0, 0, 16, 4).data),
            };

            results.push({
              tiled, filled, fillHistoryIndex, fillHistoryLength, sourcePixels, initialFillPixels,
              committedAndReleased, committed, valueBeforeCancel, cancelledAndReleased, afterCancel,
              afterUndo, afterRedo,
            });
          }
        } finally {
          shouldUseContiguousPixelBuffer = originalBudgetCheck;
        }
        return results;
      })()`);

      assert.equal(result.length, 2);
      for (const item of result) {
        assert.equal(item.filled, true, `initial fill failed (tiled=${item.tiled})`);
        assert.equal(item.committedAndReleased, true, `sensitivity commit did not finish (tiled=${item.tiled})`);
        assert.ok(item.committed.sensitivity === 10, `unexpected committed sensitivity (tiled=${item.tiled})`);
        assert.equal(item.committed.historyIndex, item.fillHistoryIndex, `refill advanced history (tiled=${item.tiled})`);
        assert.equal(item.committed.historyLength, item.fillHistoryLength, `refill appended history (tiled=${item.tiled})`);
        assert.equal(item.committed.lastFillIndex, item.fillHistoryIndex, `lastFill index drifted (tiled=${item.tiled})`);
        assert.notDeepEqual(item.committed.pixels, item.initialFillPixels, `sensitivity did not change the fill (tiled=${item.tiled})`);
        assert.ok(item.valueBeforeCancel > item.committed.sensitivity, `cancel drag did not apply an intermediate value (tiled=${item.tiled})`);
        assert.equal(item.cancelledAndReleased, true, `sensitivity cancel did not finish (tiled=${item.tiled})`);
        assert.equal(item.afterCancel.sensitivity, item.committed.sensitivity, `cancel did not restore sensitivity (tiled=${item.tiled})`);
        assert.equal(item.afterCancel.historyIndex, item.fillHistoryIndex, `cancel changed history index (tiled=${item.tiled})`);
        assert.equal(item.afterCancel.historyLength, item.fillHistoryLength, `cancel left transient history entries (tiled=${item.tiled})`);
        assert.equal(item.afterCancel.lastFillIndex, item.fillHistoryIndex, `cancel did not restore lastFill metadata (tiled=${item.tiled})`);
        assert.equal(item.afterCancel.redoEnabled, false, `cancel left an unintended redo state (tiled=${item.tiled})`);
        assert.deepEqual(item.afterCancel.pixels, item.committed.pixels, `cancel did not restore committed pixels (tiled=${item.tiled})`);
        assert.equal(item.afterUndo.historyIndex, item.fillHistoryIndex - 1, `one undo did not undo the fill (tiled=${item.tiled})`);
        assert.deepEqual(item.afterUndo.pixels, item.sourcePixels, `undo did not restore source pixels (tiled=${item.tiled})`);
        assert.equal(item.afterRedo.historyIndex, item.fillHistoryIndex, `one redo did not restore the fill (tiled=${item.tiled})`);
        assert.deepEqual(item.afterRedo.pixels, item.committed.pixels, `redo did not restore the committed fill (tiled=${item.tiled})`);
      }
    },
  },
  {
    name: 'cancelling a sensitivity checkpoint restores the original redo branch after an intervening history branch',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(8, 4, '00000000');
        const layer = activeLayer();
        const context = layer.canvas.getContext('2d');
        const writePixel = (x, color) => {
          const image = context.createImageData(1, 1);
          image.data.set(color);
          context.putImageData(image, x, 0);
          markLayerDirty(layer, { x, y: 0, w: 1, h: 1 });
          pushHistory();
        };

        writePixel(0, [240, 20, 30, 255]);
        writePixel(1, [20, 220, 40, 255]);
        undo();
        const originalHistoryArray = state.history;
        const originalEntries = state.history.slice();
        const checkpoint = captureSensitivityCheckpoint({ preserveHistoryBranch: true });
        const checkpointIndex = state.historyIndex;

        writePixel(2, [30, 40, 230, 255]);
        const branchedHistory = state.history !== originalHistoryArray;
        const beforeRestore = {
          historyIndex: state.historyIndex,
          historyLength: state.history.length,
          redoEnabled: state.historyIndex < state.history.length - 1,
          thirdPixel: Array.from(context.getImageData(2, 0, 1, 1).data),
        };
        const restored = restoreSensitivityCheckpoint(checkpoint);
        const afterRestore = {
          sameHistoryArray: state.history === originalHistoryArray,
          historyIndex: state.historyIndex,
          historyLength: state.history.length,
          originalEntriesRestored: originalEntries.every((entry, index) => state.history[index] === entry),
          redoEnabled: state.historyIndex < state.history.length - 1,
          thirdPixel: Array.from(context.getImageData(2, 0, 1, 1).data),
        };
        redo();
        const afterRedo = {
          historyIndex: state.historyIndex,
          secondPixel: Array.from(activeLayer().canvas.getContext('2d').getImageData(1, 0, 1, 1).data),
          thirdPixel: Array.from(activeLayer().canvas.getContext('2d').getImageData(2, 0, 1, 1).data),
        };
        return { branchedHistory, beforeRestore, restored, checkpointIndex, afterRestore, afterRedo };
      })()`);

      assert.equal(result.branchedHistory, true);
      assert.equal(result.beforeRestore.historyLength, result.checkpointIndex + 2);
      assert.equal(result.beforeRestore.redoEnabled, false);
      assert.deepEqual(result.beforeRestore.thirdPixel, [30, 40, 230, 255]);
      assert.equal(result.restored, true);
      assert.equal(result.afterRestore.sameHistoryArray, true);
      assert.equal(result.afterRestore.historyIndex, result.checkpointIndex);
      assert.equal(result.afterRestore.historyLength, result.checkpointIndex + 2);
      assert.equal(result.afterRestore.originalEntriesRestored, true);
      assert.equal(result.afterRestore.redoEnabled, true);
      assert.deepEqual(result.afterRestore.thirdPixel, [0, 0, 0, 0]);
      assert.equal(result.afterRedo.historyIndex, result.checkpointIndex + 1);
      assert.deepEqual(result.afterRedo.secondPixel, [20, 220, 40, 255]);
      assert.deepEqual(result.afterRedo.thirdPixel, [0, 0, 0, 0]);
    },
  },
  {
    name: 'sensitivity checkpoint retains coverage stores for a redo layer branch until restoration',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(8, 4, '00000000');
        let checkpointLayer = null;
        withDocumentMutation([], transaction => {
          checkpointLayer = { name: 'Checkpoint branch layer', visible: true, canvas: createLayerSurface(8, 4) };
          transaction.insertLayer(state.layers.length, checkpointLayer);
          pushHistory({ kind: 'insert', index: state.layers.length - 1, layer: checkpointLayer });
        });
        const checkpointRecord = historyCanvasIndex.get(checkpointLayer.canvas)[0];
        addHistoryTileRange(checkpointRecord, { tx0: 0, ty0: 0, tx1: 0, ty1: 0 }, state.historyIndex, 0);
        const coverageStore = checkpointRecord.coverageStore;
        undo();
        const originalHistoryArray = state.history;
        const originalEntries = state.history.slice();
        const checkpoint = captureSensitivityCheckpoint({ preserveHistoryBranch: true });
        const checkpointIndex = state.historyIndex;

        let replacementLayer = null;
        withDocumentMutation([], transaction => {
          replacementLayer = { name: 'Replacement branch layer', visible: true, canvas: createLayerSurface(8, 4) };
          transaction.insertLayer(state.layers.length, replacementLayer);
          pushHistory({ kind: 'insert', index: state.layers.length - 1, layer: replacementLayer });
        });
        const branchCreated = state.history !== originalHistoryArray;
        const originalCanvasDroppedFromIndex = !historyCanvasIndex.has(checkpointLayer.canvas);
        const retainedDuringBranch = historyCoverageStores.get(checkpointLayer.canvas)?.get(coverageStore.startSnapshotId) === coverageStore;
        const retainedStoreCountDuringBranch = historyCoverageStores.get(checkpointLayer.canvas)?.size || 0;

        const restored = restoreSensitivityCheckpoint(checkpoint);
        const afterRestore = {
          sameHistoryArray: state.history === originalHistoryArray,
          originalEntriesRestored: originalEntries.every((entry, index) => state.history[index] === entry),
          historyIndex: state.historyIndex,
          historyLength: state.history.length,
          originalCanvasIndexed: historyCanvasIndex.has(checkpointLayer.canvas),
          restoredCoverageStore: historyCoverageStores.get(checkpointLayer.canvas)?.get(coverageStore.startSnapshotId) === coverageStore,
          retainedStoreCount: historyCoverageStores.get(checkpointLayer.canvas)?.size || 0,
        };
        redo();
        return {
          branchCreated,
          originalCanvasDroppedFromIndex,
          retainedDuringBranch,
          retainedStoreCountDuringBranch,
          restored,
          checkpointIndex,
          afterRestore,
          afterRedo: {
            historyIndex: state.historyIndex,
            layerCount: state.layers.length,
            checkpointLayerRestored: state.layers[1]?.canvas === checkpointLayer.canvas,
            replacementLayerAbsent: !state.layers.some(item => item.canvas === replacementLayer.canvas),
          },
        };
      })()`);

      assert.equal(result.branchCreated, true);
      assert.equal(result.originalCanvasDroppedFromIndex, true);
      assert.equal(result.retainedDuringBranch, true);
      assert.equal(result.retainedStoreCountDuringBranch, 1);
      assert.equal(result.restored, true);
      assert.equal(result.afterRestore.sameHistoryArray, true);
      assert.equal(result.afterRestore.originalEntriesRestored, true);
      assert.equal(result.afterRestore.historyIndex, result.checkpointIndex);
      assert.equal(result.afterRestore.historyLength, result.checkpointIndex + 2);
      assert.equal(result.afterRestore.originalCanvasIndexed, true);
      assert.equal(result.afterRestore.restoredCoverageStore, true);
      assert.equal(result.afterRestore.retainedStoreCount, 1);
      assert.equal(result.afterRedo.historyIndex, result.checkpointIndex + 1);
      assert.equal(result.afterRedo.layerCount, 2);
      assert.equal(result.afterRedo.checkpointLayerRestored, true);
      assert.equal(result.afterRedo.replacementLayerAbsent, true);
    },
  },
  {
    name: 'large transparent PNG export bypasses canvas compositing and reports progress while streaming the row',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const originalGetImageData = CanvasRenderingContext2D.prototype.getImageData;
        const originalClearRect = CanvasRenderingContext2D.prototype.clearRect;
        let getImageDataCalls = 0;
        let clearRectCalls = 0;
        const chunks = [];
        const progress = [];
        CanvasRenderingContext2D.prototype.getImageData = function(...args) {
          if (this.canvas.width === LAYER_TILE_SIZE && this.canvas.height === 1) getImageDataCalls++;
          return originalGetImageData.apply(this, args);
        };
        CanvasRenderingContext2D.prototype.clearRect = function(...args) {
          if (this.canvas.width === LAYER_TILE_SIZE && this.canvas.height === 1) clearRectCalls++;
          return originalClearRect.apply(this, args);
        };
        try {
          await PngStreamExport.writeFlattenedPng({
            write(chunk) { chunks.push(chunk.slice()); },
            close() {},
          }, {
            canvasW: 300000,
            canvasH: 2,
            layers: [],
            floating: null,
          }, { onProgress: item => progress.push(item) });
        } finally {
          CanvasRenderingContext2D.prototype.getImageData = originalGetImageData;
          CanvasRenderingContext2D.prototype.clearRect = originalClearRect;
        }
        const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
        const compressed = [];
        let offset = 8;
        while (offset + 12 <= bytes.length) {
          const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, false);
          const type = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8));
          if (type === 'IDAT') compressed.push(bytes.slice(offset + 8, offset + 8 + length));
          offset += length + 12;
          if (type === 'IEND') break;
        }
        const packed = new Uint8Array(compressed.reduce((sum, item) => sum + item.length, 0));
        let packedOffset = 0;
        for (const item of compressed) { packed.set(item, packedOffset); packedOffset += item.length; }
        const stream = new DecompressionStream('deflate');
        const writer = stream.writable.getWriter();
        const reader = stream.readable.getReader();
        const decodedPromise = (async () => {
          const chunks = [];
          while (true) { const item = await reader.read(); if (item.done) break; chunks.push(item.value); }
          return chunks;
        })();
        await writer.write(packed);
        await writer.close();
        const decoded = await decodedPromise;
        const rawLength = decoded.reduce((sum, item) => sum + item.length, 0);
        const firstBytes = decoded[0].slice(0, 16);
        const lastChunk = decoded.at(-1);
        const lastBytes = Array.from(lastChunk.slice(-16));
        const encodeProgress = progress.filter(item => item.stage === 'encode');
        return { getImageDataCalls, clearRectCalls, progress: encodeProgress, rawLength, expectedRawLength: 2 * (300000 * 4 + 1), firstBytes: Array.from(firstBytes), lastBytes };
      })()`);
      assert.equal(result.getImageDataCalls, 0);
      assert.equal(result.clearRectCalls, 0);
      assert.equal(result.rawLength, result.expectedRawLength);
      assert.ok(result.firstBytes.every(byte => byte === 0));
      assert.ok(result.lastBytes.every(byte => byte === 0));
      assert.ok(result.progress.length >= 2);
      assert.match(result.progress[0].message, /^Формирование PNG: строка 1 из 2$/);
      assert.ok(result.progress.every(update => !/часть|сегмент/.test(update.message)));
      assert.ok(result.progress.at(-1).value > result.progress[0].value);
    },
  },
  {
    name: 'wide solid-color PNG export uses direct pixel rows without per-segment canvas reads',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const originalGetImageData = CanvasRenderingContext2D.prototype.getImageData;
        const originalClearRect = CanvasRenderingContext2D.prototype.clearRect;
        let getImageDataCalls = 0;
        let clearRectCalls = 0;
        const lowerColor = [38, 107, 191, 133];
        const upperColor = [205, 54, 79, 151];
        const makeSurface = color => ({
          baseColor: null,
          tiles: new Map([[0, { solidColor: color }]]),
          getTile() { return { solidColor: color }; },
        });
        const reference = document.createElement('canvas');
        reference.width = 1;
        reference.height = 1;
        const referenceContext = reference.getContext('2d');
        referenceContext.fillStyle = 'rgba(' + lowerColor[0] + ', ' + lowerColor[1] + ', ' + lowerColor[2] + ', ' + lowerColor[3] / 255 + ')';
        referenceContext.fillRect(0, 0, 1, 1);
        referenceContext.fillStyle = 'rgba(' + upperColor[0] + ', ' + upperColor[1] + ', ' + upperColor[2] + ', ' + upperColor[3] / 255 + ')';
        referenceContext.fillRect(0, 0, 1, 1);
        const expectedColor = Array.from(referenceContext.getImageData(0, 0, 1, 1).data);
        const lowerSurface = makeSurface(lowerColor);
        const upperSurface = makeSurface(upperColor);
        const chunks = [];
        CanvasRenderingContext2D.prototype.getImageData = function(...args) {
          if (this.canvas.width === LAYER_TILE_SIZE && this.canvas.height === 1) getImageDataCalls++;
          return originalGetImageData.apply(this, args);
        };
        CanvasRenderingContext2D.prototype.clearRect = function(...args) {
          if (this.canvas.width === LAYER_TILE_SIZE && this.canvas.height === 1) clearRectCalls++;
          return originalClearRect.apply(this, args);
        };
        try {
          await PngStreamExport.writeFlattenedPng({
            write(chunk) { chunks.push(chunk.slice()); },
            close() {},
          }, {
            canvasW: 300000,
            canvasH: 2,
            layers: [{ visible: true, canvas: lowerSurface }, { visible: true, canvas: upperSurface }],
            floating: null,
          });
        } finally {
          CanvasRenderingContext2D.prototype.getImageData = originalGetImageData;
          CanvasRenderingContext2D.prototype.clearRect = originalClearRect;
        }
        const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
        const compressed = [];
        let offset = 8;
        while (offset + 12 <= bytes.length) {
          const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, false);
          const type = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8));
          if (type === 'IDAT') compressed.push(bytes.slice(offset + 8, offset + 8 + length));
          offset += length + 12;
          if (type === 'IEND') break;
        }
        const packed = new Uint8Array(compressed.reduce((sum, item) => sum + item.length, 0));
        let packedOffset = 0;
        for (const item of compressed) { packed.set(item, packedOffset); packedOffset += item.length; }
        const stream = new DecompressionStream('deflate');
        const writer = stream.writable.getWriter();
        const reader = stream.readable.getReader();
        const decodedPromise = (async () => {
          const chunks = [];
          while (true) { const item = await reader.read(); if (item.done) break; chunks.push(item.value); }
          return chunks;
        })();
        await writer.write(packed);
        await writer.close();
        const decoded = await decodedPromise;
        const raw = new Uint8Array(decoded.reduce((sum, item) => sum + item.length, 0));
        let rawOffset = 0;
        for (const item of decoded) { raw.set(item, rawOffset); rawOffset += item.length; }
        const rowLength = 300000 * 4 + 1;
        const decodeRow = (rowIndex, previous) => {
          const rowOffset = rowIndex * rowLength;
          const filter = raw[rowOffset];
          const decoded = new Uint8Array(300000 * 4);
          for (let index = 0; index < decoded.length; index++) {
            const left = index >= 4 ? decoded[index - 4] : 0;
            const up = previous ? previous[index] : 0;
            const upLeft = previous && index >= 4 ? previous[index - 4] : 0;
            let predictor = 0;
            if (filter === 1) predictor = left;
            else if (filter === 2) predictor = up;
            else if (filter === 3) predictor = Math.floor((left + up) / 2);
            else if (filter === 4) {
              const estimate = left + up - upLeft;
              const leftDistance = Math.abs(estimate - left);
              const upDistance = Math.abs(estimate - up);
              const upLeftDistance = Math.abs(estimate - upLeft);
              predictor = leftDistance <= upDistance && leftDistance <= upLeftDistance
                ? left
                : upDistance <= upLeftDistance ? up : upLeft;
            }
            decoded[index] = (raw[rowOffset + 1 + index] + predictor) & 255;
          }
          return { filter, pixels: decoded };
        };
        const firstRow = decodeRow(0, null);
        const secondRow = decodeRow(1, firstRow.pixels);
        const pixel = (row, index) => Array.from(row.pixels.subarray(index * 4, index * 4 + 4));
        return {
          getImageDataCalls,
          clearRectCalls,
          filters: [firstRow.filter, secondRow.filter],
          firstPixel: pixel(firstRow, 0),
          lastPixel: pixel(firstRow, 299999),
          secondRowPixel: pixel(secondRow, 0),
          expectedColor,
        };
      })()`);
      assert.equal(result.getImageDataCalls, 0);
      assert.ok(result.clearRectCalls <= 1, 'The solid-segment path must not clear a scratch Canvas for every segment.');
      assert.ok(result.filters.every(filter => filter >= 0 && filter <= 4));
      assert.deepEqual(result.firstPixel, result.expectedColor);
      assert.deepEqual(result.lastPixel, result.expectedColor);
      assert.deepEqual(result.secondRowPixel, result.expectedColor);
    },
  },
  {
    name: 'wide PNG export streams bounded segments, reports progress within a row and preserves pixels across tile boundaries',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const width = 300000;
        const height = 2;
        const changedTileX = 500;
        const tileCount = Math.ceil(width / LAYER_TILE_SIZE);
        let tileReads = 0;
        const tileCache = new Map();
        const sourceSurface = {
          getTile(tx) {
            tileReads++;
            if (tx === changedTileX) return { solidColor: [211, 41, 83, 255] };
            let tile = tileCache.get(tx);
            if (!tile) {
              const tileWidth = Math.min(LAYER_TILE_SIZE, width - tx * LAYER_TILE_SIZE);
              const canvas = document.createElement('canvas');
              canvas.width = tileWidth;
              canvas.height = height;
              const context = canvas.getContext('2d');
              const image = context.createImageData(tileWidth, height);
              for (let y = 0; y < height; y++) {
                for (let x = 0; x < tileWidth; x++) {
                  const offset = (y * tileWidth + x) * 4;
                  image.data[offset] = (x * 5 + tx * 37 + 11) & 255;
                  image.data[offset + 1] = (x * 13 + tx * 17 + 31) & 255;
                  image.data[offset + 2] = (x * 19 + tx * 7 + 51) & 255;
                  image.data[offset + 3] = 255;
                }
              }
              context.putImageData(image, 0, 0);
              tile = { canvas, _canvas: canvas, solidColor: null, y: 0 };
              tileCache.set(tx, tile);
            }
            return tile;
          },
        };
        const outputChunks = [];
        const progressUpdates = [];
        let closeCalls = 0;
        let abortCalls = 0;
        let maxWriteLength = 0;
        await PngStreamExport.writeFlattenedPng({
          write(chunk) {
            const stable = chunk.slice();
            outputChunks.push(stable);
            maxWriteLength = Math.max(maxWriteLength, stable.byteLength);
          },
          close() { closeCalls++; },
          abort() { abortCalls++; },
        }, {
          canvasW: width,
          canvasH: height,
          layers: [{ visible: true, canvas: sourceSurface }],
          floating: null,
        }, { onProgress: progress => progressUpdates.push(progress) });

        const png = new Blob(outputChunks, { type: 'image/png' });
        const bytes = new Uint8Array(await png.arrayBuffer());
        const idatChunks = [];
        let offset = 8;
        while (offset + 12 <= bytes.length) {
          const chunkLength = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, false);
          const type = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8));
          if (type === 'IDAT') idatChunks.push(bytes.slice(offset + 8, offset + 8 + chunkLength));
          offset += chunkLength + 12;
          if (type === 'IEND') break;
        }
        const compressed = new Uint8Array(idatChunks.reduce((sum, item) => sum + item.length, 0));
        let compressedOffset = 0;
        for (const chunk of idatChunks) {
          compressed.set(chunk, compressedOffset);
          compressedOffset += chunk.length;
        }
        const decompressor = new DecompressionStream('deflate');
        const writer = decompressor.writable.getWriter();
        const reader = decompressor.readable.getReader();
        const readPromise = (async () => {
          const chunks = [];
          while (true) {
            const item = await reader.read();
            if (item.done) break;
            chunks.push(item.value);
          }
          return chunks;
        })();
        await writer.write(compressed);
        await writer.close();
        const rawChunks = await readPromise;
        const raw = new Uint8Array(rawChunks.reduce((sum, item) => sum + item.length, 0));
        let rawOffset = 0;
        for (const chunk of rawChunks) {
          raw.set(chunk, rawOffset);
          rawOffset += chunk.length;
        }

        const rowByteLength = width * 4;
        const decodedRows = [];
        const rowFilters = [];
        const paeth = (left, up, upLeft) => {
          const estimate = left + up - upLeft;
          const leftDistance = Math.abs(estimate - left);
          const upDistance = Math.abs(estimate - up);
          const upLeftDistance = Math.abs(estimate - upLeft);
          if (leftDistance <= upDistance && leftDistance <= upLeftDistance) return left;
          return upDistance <= upLeftDistance ? up : upLeft;
        };
        for (let y = 0; y < height; y++) {
          const rowStart = y * (rowByteLength + 1);
          const filter = raw[rowStart];
          rowFilters.push(filter);
          const decoded = new Uint8Array(rowByteLength);
          for (let index = 0; index < rowByteLength; index++) {
            const left = index >= 4 ? decoded[index - 4] : 0;
            const up = y > 0 ? decodedRows[y - 1][index] : 0;
            const upLeft = y > 0 && index >= 4 ? decodedRows[y - 1][index - 4] : 0;
            let predictor = 0;
            if (filter === 1) predictor = left;
            else if (filter === 2) predictor = up;
            else if (filter === 3) predictor = Math.floor((left + up) / 2);
            else if (filter === 4) predictor = paeth(left, up, upLeft);
            decoded[index] = (raw[rowStart + 1 + index] + predictor) & 255;
          }
          decodedRows.push(decoded);
        }
        const pixel = (row, x) => Array.from(row.subarray(x * 4, x * 4 + 4));
        const expectedPixel = x => {
          const tx = Math.floor(x / LAYER_TILE_SIZE);
          if (tx === changedTileX) return [211, 41, 83, 255];
          const localX = x - tx * LAYER_TILE_SIZE;
          return [
            (localX * 5 + tx * 37 + 11) & 255,
            (localX * 13 + tx * 17 + 31) & 255,
            (localX * 19 + tx * 7 + 51) & 255,
            255,
          ];
        };
        return {
          pngBytes: bytes.length,
          rawLength: raw.length,
          rowFilters,
          first: pixel(decodedRows[0], 0),
          firstRowEnd: pixel(decodedRows[0], width - 1),
          secondRowEnd: pixel(decodedRows[1], width - 1),
          beforeTile: pixel(decodedRows[0], changedTileX * LAYER_TILE_SIZE - 1),
          changedTile: pixel(decodedRows[0], changedTileX * LAYER_TILE_SIZE + 7),
          afterTile: pixel(decodedRows[0], (changedTileX + 1) * LAYER_TILE_SIZE),
          expectedFirst: expectedPixel(0),
          expectedFirstRowEnd: expectedPixel(width - 1),
          expectedBeforeTile: expectedPixel(changedTileX * LAYER_TILE_SIZE - 1),
          expectedAfterTile: expectedPixel((changedTileX + 1) * LAYER_TILE_SIZE),
          tileReads,
          expectedTileReads: tileCount * height,
          tileCount,
          progressUpdates: progressUpdates.filter(update => update.stage === 'encode'),
          maxWriteLength,
          closeCalls,
          abortCalls,
        };
      })()`);

      assert.ok(result.pngBytes > 40);
      assert.equal(result.rawLength, 2 * (300000 * 4 + 1));
      assert.ok(result.rowFilters.every(filter => filter >= 0 && filter <= 4), 'Every wide PNG scanline must use a valid adaptive PNG filter.');
      assert.deepEqual(result.first, result.expectedFirst);
      assert.deepEqual(result.firstRowEnd, result.expectedFirstRowEnd);
      assert.deepEqual(result.secondRowEnd, result.expectedFirstRowEnd);
      assert.deepEqual(result.beforeTile, result.expectedBeforeTile);
      assert.deepEqual(result.changedTile, [211, 41, 83, 255]);
      assert.deepEqual(result.afterTile, result.expectedAfterTile);
      assert.ok(result.tileReads >= result.expectedTileReads, 'Every wide segment must be composited for its output row.');
      assert.ok(result.tileReads <= result.expectedTileReads + result.tileCount - 7, 'Previous-row compositing must remain limited to unsampled segments.');
      assert.ok(result.progressUpdates.length >= 2, 'Progress must advance before the first row is complete.');
      assert.match(result.progressUpdates[0].message, /^Формирование PNG: строка 1 из 2$/);
      assert.ok(result.progressUpdates.every(update => !/часть|сегмент/.test(update.message)));
      assert.ok(result.progressUpdates[0].value < 98);
      assert.ok(result.progressUpdates.at(-1).value > result.progressUpdates[0].value);
      assert.match(result.progressUpdates.at(-1).message, /строка 2 из 2/);
      assert.ok(result.maxWriteLength <= 65536 + 12, 'The segment path must not emit a full-width output buffer.');
      assert.equal(result.closeCalls, 1);
      assert.equal(result.abortCalls, 0);
    },
  },
  {
    name: 'wide PNG export keeps previous-row storage bounded by recompositing unsampled segments',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const originalGetImageData = CanvasRenderingContext2D.prototype.getImageData;
        let getImageDataCalls = 0;
        CanvasRenderingContext2D.prototype.getImageData = function(...args) {
          getImageDataCalls++;
          return originalGetImageData.apply(this, args);
        };
        const width = 2000000;
        const height = 2;
        const tileCount = Math.ceil(width / LAYER_TILE_SIZE);
        const readsByTile = new Uint8Array(tileCount);
        const surface = {
          getTile(tx) {
            readsByTile[tx]++;
            return { solidColor: [(tx * 13 + 17) & 255, (tx * 29 + 31) & 255, (tx * 47 + 53) & 255, 255] };
          },
        };
        let outputBytes = 0;
        let maxWriteLength = 0;
        try {
          await PngStreamExport.writeFlattenedPng({
            write(chunk) {
              outputBytes += chunk.byteLength;
              maxWriteLength = Math.max(maxWriteLength, chunk.byteLength);
            },
            close() {},
          }, {
            canvasW: width,
            canvasH: height,
            layers: [{ visible: true, canvas: surface }],
            floating: null,
          });
        } finally {
          CanvasRenderingContext2D.prototype.getImageData = originalGetImageData;
        }
        const allTilesReadOncePerRow = readsByTile.every(count => count === height);
        return { tileCount, totalReads: readsByTile.reduce((sum, count) => sum + count, 0), allTilesReadOncePerRow, outputBytes, maxWriteLength, getImageDataCalls };
      })()`);
      assert.ok(result.totalReads >= result.tileCount * 2);
      assert.ok(result.totalReads <= result.tileCount * 3);
      assert.equal(result.allTilesReadOncePerRow, false, 'Adaptive Up/Average/Paeth filtering may composite the previous row once for unsampled segments.');
      assert.ok(result.outputBytes > 40);
      assert.ok(result.maxWriteLength <= 65536 + 12);
      assert.equal(result.getImageDataCalls, 0, 'Solid-color segments should not read pixels back from Canvas.');
    },
  },
  {
name: 'PNG encoder abort cancels a pending IDAT destination write before awaiting compressor shutdown',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        let resolveIdatStarted;
        const idatStarted = new Promise(resolve => { resolveIdatStarted = resolve; });
        let rejectPendingWrite = null;
        let outputAbortCalls = 0;
        let pendingWriteSettled = false;
        const output = {
          async write(chunk) {
            if (new TextDecoder().decode(chunk.subarray(4, 8)) !== 'IDAT') return;
            resolveIdatStarted();
            await new Promise((resolve, reject) => { rejectPendingWrite = reject; });
          },
          async close() {},
          async abort(error) {
            outputAbortCalls++;
            if (rejectPendingWrite) rejectPendingWrite(error);
          },
        };
        const encoder = await PngStreamExport.createPngEncoder(output, 1, 1);
        const writePromise = encoder.write(new Uint8Array([0, 20, 40, 60, 255]))
          .catch(() => {})
          .finally(() => { pendingWriteSettled = true; });
        const started = await Promise.race([
          idatStarted.then(() => true),
          new Promise(resolve => setTimeout(() => resolve(false), 2000)),
        ]);
        if (!started) {
          await encoder.abort(new Error('test cleanup'));
          await writePromise;
          return { started, abortResult: 'not-started', outputAbortCalls, pendingWriteSettled };
        }
        const abortPromise = encoder.abort(new Error('simulated export failure'));
        const abortResult = await Promise.race([
          abortPromise.then(() => 'completed', () => 'rejected'),
          new Promise(resolve => setTimeout(() => resolve('timed-out'), 1800)),
        ]);
        await Promise.allSettled([writePromise, abortPromise]);
        return { started, abortResult, outputAbortCalls, pendingWriteSettled };
      })()`);

      assert.equal(result.started, true, 'The test must hold an IDAT write open before aborting.');
      assert.equal(result.abortResult, 'completed', 'Abort must not wait forever for the blocked IDAT write.');
      assert.equal(result.outputAbortCalls, 1, 'The output sink must be aborted exactly once.');
      assert.equal(result.pendingWriteSettled, true, 'The pending destination write must settle after abort.');
    },
  },
  {
    name: 'wide segmented PNG uses row-local filters and restores pixels at sampled tile boundaries',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const width = 300000;
        const tileCount = Math.ceil(width / LAYER_TILE_SIZE);
        const sampleCount = Math.min(tileCount, 7);
        const sampleTileIndices = [...new Set(Array.from({ length: sampleCount }, (_, index) =>
          Math.round(index * (tileCount - 1) / (sampleCount - 1))))];
        const makeRandom = initialSeed => {
          let seed = initialSeed >>> 0;
          return () => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed >>> 24;
          };
        };
        const paeth = (left, up, upLeft) => {
          const estimate = left + up - upLeft;
          const leftDistance = Math.abs(estimate - left);
          const upDistance = Math.abs(estimate - up);
          const upLeftDistance = Math.abs(estimate - upLeft);
          if (leftDistance <= upDistance && leftDistance <= upLeftDistance) return left;
          return upDistance <= upLeftDistance ? up : upLeft;
        };
        async function runFilterCase(targetFilter) {
          const previous = new Uint8Array(LAYER_TILE_SIZE * 4);
          const previousRandom = makeRandom(12345 + targetFilter);
          for (let index = 0; index < previous.length; index++) {
            previous[index] = (index & 3) === 3 ? 255 : previousRandom();
          }
          const current = new Uint8Array(previous.length);
          const firstPixelRandom = makeRandom(54321 + targetFilter);
          for (let index = 0; index < 4; index++) {
            current[index] = (index & 3) === 3 ? 255 : firstPixelRandom();
          }
          for (let index = 4; index < current.length; index++) {
            const left = current[index - 4];
            const up = previous[index];
            const upLeft = previous[index - 4];
            current[index] = (index & 3) === 3
              ? 255
              : targetFilter === 3 ? Math.floor((left + up) / 2) : paeth(left, up, upLeft);
          }

          const tiles = new Map();
          for (const tileIndex of sampleTileIndices) {
            const tileWidth = Math.min(LAYER_TILE_SIZE, width - tileIndex * LAYER_TILE_SIZE);
            const canvas = document.createElement('canvas');
            canvas.width = tileWidth;
            canvas.height = 2;
            const context = canvas.getContext('2d');
            const pixels = context.createImageData(tileWidth, 2);
            const byteLength = tileWidth * 4;
            pixels.data.set(previous.subarray(0, byteLength), 0);
            pixels.data.set(current.subarray(0, byteLength), byteLength);
            context.putImageData(pixels, 0, 0);
            tiles.set(tileIndex, { canvas, _canvas: canvas, y: 0, solidColor: null });
          }
          const surface = { getTile(tx) { return tiles.get(tx) || null; } };
          const outputChunks = [];
          await PngStreamExport.writeFlattenedPng({
            write(chunk) { outputChunks.push(chunk.slice()); },
            close() {},
          }, {
            canvasW: width,
            canvasH: 2,
            layers: [{ visible: true, canvas: surface }],
            floating: null,
          });

          const bytes = new Uint8Array(await new Blob(outputChunks).arrayBuffer());
          const compressedChunks = [];
          let offset = 8;
          while (offset + 12 <= bytes.length) {
            const chunkLength = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, false);
            const type = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8));
            if (type === 'IDAT') compressedChunks.push(bytes.slice(offset + 8, offset + 8 + chunkLength));
            offset += chunkLength + 12;
            if (type === 'IEND') break;
          }
          const compressedLength = compressedChunks.reduce((sum, chunk) => sum + chunk.length, 0);
          const compressed = new Uint8Array(compressedLength);
          let compressedOffset = 0;
          for (const chunk of compressedChunks) {
            compressed.set(chunk, compressedOffset);
            compressedOffset += chunk.length;
          }
          const decompressor = new DecompressionStream('deflate');
          const writer = decompressor.writable.getWriter();
          const reader = decompressor.readable.getReader();
          const readPromise = (async () => {
            const chunks = [];
            while (true) {
              const item = await reader.read();
              if (item.done) break;
              chunks.push(item.value);
            }
            return chunks;
          })();
          await writer.write(compressed);
          await writer.close();
          const rawChunks = await readPromise;
          const rawLength = rawChunks.reduce((sum, chunk) => sum + chunk.length, 0);
          const raw = new Uint8Array(rawLength);
          let rawOffset = 0;
          for (const chunk of rawChunks) {
            raw.set(chunk, rawOffset);
            rawOffset += chunk.length;
          }

          const rowLength = width * 4;
          const decodedRows = [];
          const rowFilters = [];
          for (let y = 0; y < 2; y++) {
            const rowStart = y * (rowLength + 1);
            const filter = raw[rowStart];
            rowFilters.push(filter);
            const decoded = new Uint8Array(rowLength);
            const previousRow = y > 0 ? decodedRows[y - 1] : null;
            for (let index = 0; index < rowLength; index++) {
              const left = index >= 4 ? decoded[index - 4] : 0;
              const up = previousRow ? previousRow[index] : 0;
              const upLeft = previousRow && index >= 4 ? previousRow[index - 4] : 0;
              let predictor = 0;
              if (filter === 1) predictor = left;
              else if (filter === 2) predictor = up;
              else if (filter === 3) predictor = Math.floor((left + up) / 2);
              else if (filter === 4) predictor = paeth(left, up, upLeft);
              decoded[index] = (raw[rowStart + 1 + index] + predictor) & 255;
            }
            decodedRows.push(decoded);
          }

          let sampleChecks = 0;
          for (const tileIndex of sampleTileIndices) {
            const tileWidth = Math.min(LAYER_TILE_SIZE, width - tileIndex * LAYER_TILE_SIZE);
            for (const localX of [...new Set([0, Math.min(1, tileWidth - 1), tileWidth - 1])]) {
              const globalOffset = (tileIndex * LAYER_TILE_SIZE + localX) * 4;
              const localOffset = localX * 4;
              for (let channel = 0; channel < 4; channel++) {
                if (decodedRows[0][globalOffset + channel] !== previous[localOffset + channel] ||
                    decodedRows[1][globalOffset + channel] !== current[localOffset + channel]) {
                  throw new Error('Decoded PNG pixels differ at a sampled tile boundary.');
                }
              }
              sampleChecks++;
            }
          }
          return { selectedFilter: rowFilters[1], sampleChecks, expectedChecks: sampleTileIndices.length * 3 };
        }
        return {
          average: await runFilterCase(3),
          paeth: await runFilterCase(4),
        };
      })()`);

      assert.equal(result.average.selectedFilter, 3, 'Average-encoded row patterns should select the Average filter.');
      assert.equal(result.paeth.selectedFilter, 4, 'Paeth-encoded row patterns should select the Paeth filter.');
      assert.equal(result.average.sampleChecks, result.average.expectedChecks);
      assert.equal(result.paeth.sampleChecks, result.paeth.expectedChecks);
    },
  },
  {
    name: 'undo and redo stay aligned with restored pixels when history interface refresh throws',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(32, 24, '00000000');
        const layer = activeLayer();
        const context = layer.canvas.getContext('2d');
        withDocumentMutation([{ layer, rect: { x: 4, y: 5, w: 1, h: 1 } }], () => {
          markLayerDirty(layer, { x: 4, y: 5, w: 1, h: 1 });
          context.fillStyle = '#b42850';
          context.fillRect(4, 5, 1, 1);
          pushHistory();
        });
        const originalUpdateLayerList = updateLayerList;
        const originalUpdateInfo = updateInfo;
        const originalConsoleError = console.error;
        const originalShowOperationError = showOperationError;
        const reported = [];
        const messages = [];
        console.error = (...args) => reported.push(String(args[0] || ''));
        showOperationError = message => messages.push(String(message));
        updateLayerList = () => { throw new Error('injected layer list refresh failure'); };
        undo();
        const afterUndo = {
          index: state.historyIndex,
          pixel: Array.from(layer.canvas.getContext('2d').getImageData(4, 5, 1, 1).data),
        };
        updateLayerList = originalUpdateLayerList;
        updateInfo = () => { throw new Error('injected document info refresh failure'); };
        redo();
        const afterRedo = {
          index: state.historyIndex,
          pixel: Array.from(layer.canvas.getContext('2d').getImageData(4, 5, 1, 1).data),
        };
        updateInfo = originalUpdateInfo;
        showOperationError = originalShowOperationError;
        console.error = originalConsoleError;
        return { afterUndo, afterRedo, recoveryRequired: documentRecoveryRequired, reported, messages };
      })()`);
      assert.deepEqual(result.afterUndo, { index: 0, pixel: [0, 0, 0, 0] });
      assert.deepEqual(result.afterRedo, { index: 1, pixel: [180, 40, 80, 255] });
      assert.equal(result.recoveryRequired, false);
      assert.equal(result.reported.length, 2);
      assert.equal(result.messages.length, 2);
    },
  },
  {
    name: 'repeated select-all does not add duplicate history entries for full rectangles or masks',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const pressSelectAll = () => document.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'a', code: 'KeyA', ctrlKey: true, bubbles: true, cancelable: true,
        }));
        initCanvas(20, 12, '00000000');
        pressSelectAll();
        const afterFirstRect = state.history.length;
        pressSelectAll();
        const afterRepeatedRect = state.history.length;
        undo();
        const rectUndoSelection = state.selection;
        redo();
        const rectRedoFull = state.historyIndex === 1 && state.selection?.type === 'rect' && state.selection.w === state.canvasW && state.selection.h === state.canvasH;
        initCanvas(20, 12, '00000000');
        const denseMask = createPackedMask(20, 12);
        for (let y = 0; y < 12; y++) maskSetSpan(denseMask, y, 0, 20);
        denseMask.count = 20 * 12;
        denseMask.bounds = { x: 0, y: 0, w: 20, h: 12 };
        state.selection = { type: 'mask', ...denseMask };
        const beforeDenseSelectAll = state.history.length;
        pressSelectAll();
        const afterDenseSelectAll = state.history.length;
        return {
          afterFirstRect,
          afterRepeatedRect,
          rectUndoSelection,
          rectRedoFull,
          beforeDenseSelectAll,
          afterDenseSelectAll,
          denseSelectionFull: PixelCore.isFullMask(state.selection, state.canvasW, state.canvasH),
        };
      })()`);
      assert.equal(result.afterFirstRect, 2);
      assert.equal(result.afterRepeatedRect, 2);
      assert.equal(result.rectUndoSelection, null);
      assert.equal(result.rectRedoFull, true);
      assert.equal(result.beforeDenseSelectAll, 1);
      assert.equal(result.afterDenseSelectAll, 1);
      assert.equal(result.denseSelectionFull, true);
    },
  },
  {
    name: 'canvas resize applies the final pointerup coordinates without an intermediate pointermove',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(40, 30, '00000000');
        state.view = { x: 140, y: 90, scale: 1 };
        state.gridEnabled = false;
        const before = state.historyIndex;
        const pointerId = 7618;
        const startX = viewCanvasRect.left + state.view.x;
        const startY = viewCanvasRect.top + state.view.y + 12;
        startCanvasResize('w', new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, pointerId, pointerType: 'mouse',
          button: 0, buttons: 1, clientX: startX, clientY: startY,
        }));
        window.dispatchEvent(new PointerEvent('pointerup', {
          bubbles: true, cancelable: true, pointerId, pointerType: 'mouse',
          button: 0, buttons: 0, clientX: startX - 9, clientY: startY,
        }));
        return {
          size: [state.canvasW, state.canvasH],
          view: { ...state.view },
          compensation: [state.historyViewCompensationX, state.historyViewCompensationY],
          historyDelta: state.historyIndex - before,
          active: canvasResizeGestureActive,
        };
      })()`);
      assert.deepEqual(result.size, [49, 30]);
      assert.deepEqual(result.view, { x: 131, y: 90, scale: 1 });
      assert.deepEqual(result.compensation, [-9, 0]);
      assert.equal(result.historyDelta, 1);
      assert.equal(result.active, false);
    },
  },
  {
    name: 'floating resize applies the final pointerup coordinates without an intermediate pointermove',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(80, 60, '00000000');
        state.view = { x: 20, y: 20, scale: 1 };
        state.gridEnabled = false;
        const canvas = createLayerSurface(10, 8);
        canvas.getContext('2d').fillRect(0, 0, 10, 8);
        state.floating = { x: 10, y: 10, w: 10, h: 8, angle: 0, layerIndex: state.activeLayer, canvas, mask: null };
        state.selection = { type: 'rect', x: 10, y: 10, w: 10, h: 8 };
        const before = state.historyIndex;
        const pointerId = 7620;
        const startX = viewCanvasRect.left + state.view.x + 20;
        const startY = viewCanvasRect.top + state.view.y + 14;
        startFloatingResize('e', new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, pointerId, pointerType: 'mouse',
          button: 0, buttons: 1, clientX: startX, clientY: startY,
        }));
        window.dispatchEvent(new PointerEvent('pointerup', {
          bubbles: true, cancelable: true, pointerId, pointerType: 'mouse',
          button: 0, buttons: 0, clientX: startX + 6, clientY: startY,
        }));
        return {
          geometry: [state.floating.x, state.floating.y, state.floating.w, state.floating.h],
          selection: [state.selection.x, state.selection.y, state.selection.w, state.selection.h],
          historyDelta: state.historyIndex - before,
          active: floatingResizeGestureActive,
        };
      })()`);
      assert.deepEqual(result.geometry, [10, 10, 16, 8]);
      assert.deepEqual(result.selection, [10, 10, 16, 8]);
      assert.equal(result.historyDelta, 1);
      assert.equal(result.active, false);
    },
  },
  {
    name: 'floating rotation applies the final pointerup coordinates without an intermediate pointermove',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(80, 60, '00000000');
        state.view = { x: 20, y: 20, scale: 1 };
        state.gridEnabled = false;
        const canvas = createLayerSurface(10, 10);
        canvas.getContext('2d').fillRect(0, 0, 10, 10);
        state.floating = { x: 10, y: 10, w: 10, h: 10, angle: 0, layerIndex: state.activeLayer, canvas, mask: null };
        state.selection = { type: 'rect', x: 10, y: 10, w: 10, h: 10 };
        const before = state.historyIndex;
        const pointerId = 7621;
        const centerX = viewCanvasRect.left + state.view.x + 15;
        const centerY = viewCanvasRect.top + state.view.y + 15;
        startFloatingRotate(new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, pointerId, pointerType: 'mouse',
          button: 2, buttons: 2, clientX: centerX + 10, clientY: centerY,
        }));
        window.dispatchEvent(new PointerEvent('pointerup', {
          bubbles: true, cancelable: true, pointerId, pointerType: 'mouse',
          button: 2, buttons: 0, clientX: centerX, clientY: centerY + 10,
        }));
        return {
          angle: state.floating.angle,
          historyDelta: state.historyIndex - before,
          active: floatingRotateGestureActive,
        };
      })()`);
      assert.ok(Math.abs(result.angle - Math.PI / 2) < 1e-9);
      assert.equal(result.historyDelta, 1);
      assert.equal(result.active, false);
    },
  },
  {
    name: 'floating resize applies the final coordinates when pointermove reports the initiating button released',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(80, 60, '00000000');
        state.view = { x: 20, y: 20, scale: 1 };
        state.gridEnabled = false;
        const canvas = createLayerSurface(10, 8);
        state.floating = { x: 10, y: 10, w: 10, h: 8, angle: 0, layerIndex: state.activeLayer, canvas, mask: null };
        state.selection = { type: 'rect', x: 10, y: 10, w: 10, h: 8 };
        const before = state.historyIndex;
        const pointerId = 7622;
        const startX = viewCanvasRect.left + state.view.x + 20;
        const startY = viewCanvasRect.top + state.view.y + 14;
        startFloatingResize('e', new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, pointerId, pointerType: 'mouse',
          button: 0, buttons: 1, clientX: startX, clientY: startY,
        }));
        window.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true, pointerId, pointerType: 'mouse',
          button: -1, buttons: 0, clientX: startX + 5, clientY: startY,
        }));
        return {
          geometry: [state.floating.x, state.floating.y, state.floating.w, state.floating.h],
          historyDelta: state.historyIndex - before,
          active: floatingResizeGestureActive,
        };
      })()`);
      assert.deepEqual(result.geometry, [10, 10, 15, 8]);
      assert.equal(result.historyDelta, 1);
      assert.equal(result.active, false);
    },
  },
  {
    freshPage: true,
    name: 'undo and redo restore canvas-resize view compensation while preserving later zoom and pan',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(40, 30, '00000000');
        state.view = { x: 140, y: 90, scale: 1 };
        refreshCanvasRect();
        const rect = viewCanvasRect;
        const pointerId = 7619;
        const startX = rect.left + state.view.x;
        const startY = rect.top + state.view.y + 12;
        startCanvasResize('w', new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, pointerId, pointerType: 'mouse',
          button: 0, buttons: 1, clientX: startX, clientY: startY,
        }));
        window.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true, cancelable: true, pointerId, pointerType: 'mouse',
          button: -1, buttons: 1, clientX: startX - 10, clientY: startY,
        }));
        window.dispatchEvent(new PointerEvent('pointerup', {
          bubbles: true, cancelable: true, pointerId, pointerType: 'mouse',
          button: 0, buttons: 0, clientX: startX - 10, clientY: startY,
        }));
        const afterResize = {
          width: state.canvasW,
          view: { ...state.view },
          compensation: [state.historyViewCompensationX, state.historyViewCompensationY],
          index: state.historyIndex,
        };
        state.view = { x: 300, y: 240, scale: 2 };
        undo();
        const afterUndo = {
          width: state.canvasW,
          view: { ...state.view },
          compensation: [state.historyViewCompensationX, state.historyViewCompensationY],
          index: state.historyIndex,
        };
        redo();
        const afterRedo = {
          width: state.canvasW,
          view: { ...state.view },
          compensation: [state.historyViewCompensationX, state.historyViewCompensationY],
          index: state.historyIndex,
        };
        return { afterResize, afterUndo, afterRedo };
      })()`);
      assert.equal(result.afterResize.width, 50);
      assert.deepEqual(result.afterResize.view, { x: 130, y: 90, scale: 1 });
      assert.deepEqual(result.afterResize.compensation, [-10, 0]);
      assert.equal(result.afterUndo.width, 40);
      assert.deepEqual(result.afterUndo.view, { x: 320, y: 240, scale: 2 });
      assert.deepEqual(result.afterUndo.compensation, [0, 0]);
      assert.equal(result.afterRedo.width, 50);
      assert.deepEqual(result.afterRedo.view, { x: 300, y: 240, scale: 2 });
      assert.deepEqual(result.afterRedo.compensation, [-10, 0]);
    },
  },
  {
    name: 'undo and redo restore image-import canvas-centering compensation',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(40, 30, '00000000');
        state.view = { x: 160, y: 110, scale: 1.5 };
        transformCanvasForImage(60, 50);
        const afterTransform = {
          width: state.canvasW,
          height: state.canvasH,
          view: { ...state.view },
          compensation: [state.historyViewCompensationX, state.historyViewCompensationY],
        };
        state.view = { x: 275, y: 195, scale: 2 };
        undo();
        const afterUndo = {
          width: state.canvasW,
          height: state.canvasH,
          view: { ...state.view },
          compensation: [state.historyViewCompensationX, state.historyViewCompensationY],
        };
        redo();
        const afterRedo = {
          width: state.canvasW,
          height: state.canvasH,
          view: { ...state.view },
          compensation: [state.historyViewCompensationX, state.historyViewCompensationY],
        };
        return { afterTransform, afterUndo, afterRedo };
      })()`);
      assert.deepEqual([result.afterTransform.width, result.afterTransform.height], [60, 50]);
      assert.deepEqual(result.afterTransform.view, { x: 145, y: 95, scale: 1.5 });
      assert.deepEqual(result.afterTransform.compensation, [-10, -10]);
      assert.deepEqual([result.afterUndo.width, result.afterUndo.height], [40, 30]);
      assert.deepEqual(result.afterUndo.view, { x: 295, y: 215, scale: 2 });
      assert.deepEqual(result.afterUndo.compensation, [0, 0]);
      assert.deepEqual([result.afterRedo.width, result.afterRedo.height], [60, 50]);
      assert.deepEqual(result.afterRedo.view, { x: 275, y: 195, scale: 2 });
      assert.deepEqual(result.afterRedo.compensation, [-10, -10]);
    },
  },
  {
    name: 'small selection interior takes priority over overlapping resize handles',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(40, 40, '00000000');
        state.view = { x: 20, y: 20, scale: 1 };
        state.tool = 'arrow';
        state.selection = { type: 'rect', x: 10, y: 10, w: 8, h: 8 };
        const center = hitSelHandle(state.view.x + 14, state.view.y + 14);
        const outsideCorner = hitSelHandle(state.view.x + 10 - 3, state.view.y + 10 - 3);
        return { center, outsideCorner };
      })()`);
      assert.equal(result.center, null);
      assert.equal(result.outsideCorner, 'nw');
    },
  },
  {
    name: 'rectangular selection lifting yields during large solid-layer copies and remains reversible',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const width = 2048;
        const height = 2048;
        initCanvas(width, height, 'dc3246ff');
        state.selection = { type: 'rect', x: 0, y: 0, w: width, h: height };
        const source = activeLayer().canvas.getContext('2d');
        let timerTicks = 0;
        const timer = setInterval(() => timerTicks++, 0);
        const startedAt = performance.now();
        const lifted = await liftSelectionAsync();
        const elapsed = performance.now() - startedAt;
        clearInterval(timer);
        const afterLift = {
          source: Array.from(source.getImageData(0, 0, 1, 1).data),
          floating: Array.from(state.floating.canvas.getContext('2d').getImageData(0, 0, 1, 1).data),
          floatingSize: [state.floating.w, state.floating.h],
          floatingBaseColor: state.floating.canvas.baseColor,
          floatingTileCount: state.floating.canvas.tiles.size,
          historyIndex: state.historyIndex,
        };
        undo();
        const afterUndo = {
          floating: !!state.floating,
          selection: state.selection?.type || null,
          pixel: Array.from(activeLayer().canvas.getContext('2d').getImageData(0, 0, 1, 1).data),
        };
        redo();
        const afterRedo = {
          floating: !!state.floating,
          source: Array.from(activeLayer().canvas.getContext('2d').getImageData(0, 0, 1, 1).data),
        };
        initCanvas(64, 48, '00000000');
        return { lifted, timerTicks, elapsed, afterLift, afterUndo, afterRedo };
      })()`);
      assert.equal(result.lifted, true);
      assert.ok(result.timerTicks >= 8, `The browser event loop should remain responsive during a rectangular lift: ${result.timerTicks}`);
      assert.deepEqual(result.afterLift.source, [0, 0, 0, 0]);
      assert.deepEqual(result.afterLift.floating, [220, 50, 70, 255]);
      assert.deepEqual(result.afterLift.floatingSize, [2048, 2048]);
      assert.deepEqual(result.afterLift.floatingBaseColor, [220, 50, 70, 255]);
      assert.equal(result.afterLift.floatingTileCount, 0);
      assert.equal(result.afterLift.historyIndex, 1);
      assert.deepEqual(result.afterUndo, {
        floating: false,
        selection: null,
        pixel: [220, 50, 70, 255],
      });
      assert.deepEqual(result.afterRedo, {
        floating: true,
        source: [0, 0, 0, 0],
      });
    },
  },
  {
    name: 'cancelling a partially applied rectangular lift restores every captured tile and history state',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const width = 1024;
        const height = 1024;
        initCanvas(width, height, 'dc3246ff');
        const source = activeLayer().canvas.getContext('2d');
        source.fillStyle = '#2040E0';
        for (let tileY = 0; tileY < height; tileY += 256) {
          for (let tileX = 0; tileX < width; tileX += 256) source.fillRect(tileX + 10, tileY + 10, 1, 1);
        }
        state.selection = { type: 'rect', x: 0, y: 0, w: width, h: height };
        let abortChecks = 0;
        const lifted = await liftSelectionAsync({ shouldAbort: () => ++abortChecks >= 58 });
        const context = activeLayer().canvas.getContext('2d');
        const pixel = (x, y) => Array.from(context.getImageData(x, y, 1, 1).data);
        const result = {
          lifted,
          abortChecks,
          floating: !!state.floating,
          selection: state.selection?.type || null,
          historyIndex: state.historyIndex,
          firstTile: pixel(1, 1),
          lastTile: pixel(width - 1, height - 1),
          restoredException: pixel(10, 10),
          tileCount: activeLayer().canvas.tiles.size,
        };
        initCanvas(64, 48, '00000000');
        return result;
      })()`);
      assert.deepEqual(result, {
        lifted: false,
        abortChecks: 58,
        floating: false,
        selection: 'rect',
        historyIndex: 0,
        firstTile: [220, 50, 70, 255],
        lastTile: [220, 50, 70, 255],
        restoredException: [32, 64, 224, 255],
        tileCount: 16,
      });
    },
  },
  {
    name: 'floating resize rebases pointer coordinates after zooming during the gesture',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(80, 60, '00000000');
        state.view = { x: 20, y: 20, scale: 1 };
        state.gridEnabled = false;
        state.tool = 'arrow';
        const canvas = createLayerSurface(10, 10);
        state.floating = { x: 10, y: 10, w: 10, h: 10, angle: 0, layerIndex: state.activeLayer, canvas, mask: null };
        state.selection = { type: 'rect', x: 10, y: 10, w: 10, h: 10 };
        const pointerId = 8811;
        const startX = viewCanvasRect.left + state.view.x + 20;
        const startY = viewCanvasRect.top + state.view.y + 15;
        startFloatingResize('e', new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, pointerId, pointerType: 'mouse', button: 0, buttons: 1,
          clientX: startX, clientY: startY,
        }));
        window.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true, pointerId, pointerType: 'mouse', button: -1, buttons: 1,
          clientX: startX + 4, clientY: startY,
        }));
        const widthBeforeZoom = state.floating.w;
        document.dispatchEvent(new WheelEvent('wheel', {
          bubbles: true, cancelable: true, clientX: startX + 4, clientY: startY, deltaY: -100,
        }));
        const widthAfterZoom = state.floating.w;
        const scaleAfterZoom = state.view.scale;
        window.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true, pointerId, pointerType: 'mouse', button: -1, buttons: 1,
          clientX: startX + 14, clientY: startY,
        }));
        window.dispatchEvent(new PointerEvent('pointerup', {
          bubbles: true, pointerId, pointerType: 'mouse', button: 0, buttons: 0,
          clientX: startX + 14, clientY: startY,
        }));
        return {
          widthBeforeZoom,
          widthAfterZoom,
          scaleAfterZoom,
          finalWidth: state.floating.w,
          finalX: state.floating.x,
          active: floatingResizeGestureActive,
        };
      })()`);
      assert.equal(result.widthBeforeZoom, 14);
      assert.equal(result.widthAfterZoom, 14);
      assert.ok(Math.abs(result.scaleAfterZoom - Math.exp(0.15)) < 1e-10);
      assert.equal(result.finalWidth, Math.round(14 + 10 / result.scaleAfterZoom));
      assert.equal(result.finalX, 10);
      assert.equal(result.active, false);
    },
  },
  {
    name: 'floating rotation rebases pointer coordinates after zooming during the gesture',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(80, 60, '00000000');
        state.gridEnabled = false;
        state.gridSize = 1;
        state.view = { x: 20, y: 20, scale: 1 };
        refreshCanvasRect();
        state.tool = 'arrow';
        const canvas = createLayerSurface(10, 10);
        state.floating = { x: 10, y: 10, w: 10, h: 10, angle: 0, layerIndex: state.activeLayer, canvas, mask: null };
        state.selection = { type: 'rect', x: 10, y: 10, w: 10, h: 10 };
        const pointerId = 8812;
        const startX = viewCanvasRect.left + state.view.x + 20;
        const startY = viewCanvasRect.top + state.view.y + 15;
        startFloatingRotate(new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, pointerId, pointerType: 'mouse', button: 2, buttons: 2,
          clientX: startX, clientY: startY,
        }));
        window.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true, pointerId, pointerType: 'mouse', button: -1, buttons: 2,
          clientX: startX, clientY: startY + 3,
        }));
        const angleBeforeZoom = state.floating.angle;
        document.dispatchEvent(new WheelEvent('wheel', {
          bubbles: true, cancelable: true, clientX: startX, clientY: startY + 3, deltaY: -100,
        }));
        const angleAfterZoom = state.floating.angle;
        const scaleAfterZoom = state.view.scale;
        window.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true, pointerId, pointerType: 'mouse', button: -1, buttons: 2,
          clientX: startX, clientY: startY + 13,
        }));
        window.dispatchEvent(new PointerEvent('pointerup', {
          bubbles: true, pointerId, pointerType: 'mouse', button: 2, buttons: 0,
          clientX: startX, clientY: startY + 13,
        }));
        return {
          angleBeforeZoom,
          angleAfterZoom,
          scaleAfterZoom,
          finalAngle: state.floating.angle,
          active: floatingRotateGestureActive,
        };
      })()`);
      const expectedAngle = Math.atan2(3 + 10 / result.scaleAfterZoom, 5);
      assert.ok(Math.abs(result.angleBeforeZoom - Math.atan2(3, 5)) < 1e-10, JSON.stringify(result));
      assert.equal(result.angleAfterZoom, result.angleBeforeZoom);
      assert.ok(Math.abs(result.finalAngle - expectedAngle) < 1e-10);
      assert.equal(result.active, false);
    },
  },
  {
    freshPage: true,
    name: 'floating resize can cross the opposite edge and mirror image pixels',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(40, 30, '00000000');
        state.view = { x: 20, y: 20, scale: 1 };
        refreshCanvasRect();
        state.tool = 'arrow';
        const canvas = createLayerSurface(10, 4);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ff0000'; ctx.fillRect(0, 0, 5, 4);
        ctx.fillStyle = '#0000ff'; ctx.fillRect(5, 0, 5, 4);
        const mask = createPackedMask(10, 4);
        maskSetSpan(mask, 0, 2, 3, true); mask.count = 1; getMaskBounds(mask);
        state.floating = { x: 10, y: 10, w: 10, h: 4, angle: 0, layerIndex: state.activeLayer, canvas, mask };
        state.selection = { type: 'rect', x: 10, y: 10, w: 10, h: 4 };
        const pointerId = 9911;
        const startX = viewCanvasRect.left + state.view.x + 10;
        const startY = viewCanvasRect.top + state.view.y + 2;
        startFloatingResize('w', new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, pointerId, pointerType: 'mouse', button: 0, buttons: 1,
          clientX: startX, clientY: startY,
        }));
        window.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true, cancelable: true, pointerId, pointerType: 'mouse', button: -1, buttons: 1,
          clientX: startX + 12, clientY: startY,
        }));
        const preview = { x: state.floating.x, width: state.floating.w, flipW: floatingResizePreview?.flipW };
        window.dispatchEvent(new PointerEvent('pointerup', {
          bubbles: true, cancelable: true, pointerId, pointerType: 'mouse', button: 0, buttons: 0,
          clientX: startX + 12, clientY: startY,
        }));
        const pixels = state.floating.canvas.getContext('2d').getImageData(0, 0, 2, 1).data;
        return {
          preview,
          position: [state.floating.x, state.floating.y],
          size: [state.floating.w, state.floating.h],
          pixels: [Array.from(pixels.slice(0, 4)), Array.from(pixels.slice(4, 8))],
          maskPixels: [maskHasAt(state.floating.mask, 0, 0), maskHasAt(state.floating.mask, 1, 0)],
          active: floatingResizeGestureActive,
        };
      })()`);
      assert.deepEqual(result.preview, { x: 20, width: 2, flipW: true });
      assert.deepEqual(result.position, [20, 10]);
      assert.deepEqual(result.size, [2, 4]);
      assert.deepEqual(result.pixels, [[0, 0, 255, 255], [255, 0, 0, 255]]);
      assert.deepEqual(result.maskPixels, [false, true]);
      assert.equal(result.active, false);
    },
  },
  {
    freshPage: true,
    name: 'floating move that returns to its origin does not create a history entry',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(40, 30, '00000000');
        state.gridEnabled = false;
        state.gridSize = 1;
        state.view = { x: 20, y: 20, scale: 1 };
        state.tool = 'arrow';
        const canvas = createLayerSurface(10, 10);
        canvas.getContext('2d').fillRect(0, 0, 10, 10);
        state.floating = { x: 10, y: 10, w: 10, h: 10, angle: 0, layerIndex: state.activeLayer, canvas, mask: null };
        state.selection = { type: 'rect', x: 10, y: 10, w: 10, h: 10 };
        const before = state.historyIndex;
        const pid = 9912;
        refreshCanvasRect();
        const sx = viewCanvasRect.left + state.view.x + 15;
        const sy = viewCanvasRect.top + state.view.y + 15;
        __sendPointer(viewCanvas, 'pointerdown', sx, sy, pid, 0);
        __sendPointer(document, 'pointermove', sx + 5, sy + 4, pid, -1);
        __sendPointer(document, 'pointermove', sx, sy, pid, -1);
        __sendPointer(document, 'pointerup', sx, sy, pid, 0);
        return { before, after: state.historyIndex, position: [state.floating.x, state.floating.y], active: hasActiveDocumentGesture() };
      })()`);
      assert.equal(result.after, result.before, `Returning a floating object to its origin must not commit history: ${JSON.stringify(result)}`);
      assert.deepEqual(result.position, [10, 10]);
      assert.equal(result.active, false);
    },
  },
  {
    freshPage: true,
    name: 'floating move rolls back when the window loses focus',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(40, 30, '00000000');
        state.gridEnabled = false;
        state.gridSize = 1;
        state.view = { x: 20, y: 20, scale: 1 };
        state.tool = 'arrow';
        const canvas = createLayerSurface(8, 8);
        state.floating = { x: 10, y: 10, w: 8, h: 8, angle: 0, layerIndex: state.activeLayer, canvas, mask: null };
        state.selection = { type: 'rect', x: 10, y: 10, w: 8, h: 8 };
        const pid = 9913;
        const sx = viewCanvasRect.left + state.view.x + 14;
        const sy = viewCanvasRect.top + state.view.y + 14;
        __sendPointer(viewCanvas, 'pointerdown', sx, sy, pid, 0);
        __sendPointer(document, 'pointermove', sx + 6, sy + 3, pid, -1);
        const moved = [state.floating.x, state.floating.y];
        window.dispatchEvent(new Event('blur'));
        __sendPointer(window, 'pointercancel', sx + 6, sy + 3, pid, 0);
        return { moved, restored: [state.floating.x, state.floating.y], active: hasActiveDocumentGesture() };
      })()`);
      assert.deepEqual(result.moved, [16, 13]);
      assert.deepEqual(result.restored, [10, 10]);
      assert.equal(result.active, false);
    },
  },
  {
    freshPage: true,
    name: 'floating resize and rotation that return to their original geometry do not create history entries',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(40, 30, '00000000');
        state.gridEnabled = false;
        state.gridSize = 1;
        state.view = { x: 20, y: 20, scale: 1 };
        refreshCanvasRect();
        const canvas = createLayerSurface(10, 10);
        state.floating = { x: 10, y: 10, w: 10, h: 10, angle: 0, layerIndex: state.activeLayer, canvas, mask: null };
        state.selection = { type: 'rect', x: 10, y: 10, w: 10, h: 10 };
        const beforeResize = state.historyIndex;
        const pid = 9921;
        const sx = viewCanvasRect.left + state.view.x + 10;
        const sy = viewCanvasRect.top + state.view.y + 15;
        startFloatingResize('w', new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: pid, pointerType: 'mouse', button: 0, buttons: 1, clientX: sx, clientY: sy }));
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: pid, pointerType: 'mouse', button: -1, buttons: 1, clientX: sx - 4, clientY: sy }));
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: pid, pointerType: 'mouse', button: -1, buttons: 1, clientX: sx, clientY: sy }));
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: pid, pointerType: 'mouse', button: 0, buttons: 0, clientX: sx, clientY: sy }));
        const afterResize = state.historyIndex;
        const beforeRotate = state.historyIndex;
        const rotateId = 9922;
        const rx = viewCanvasRect.left + state.view.x + 20;
        const ry = viewCanvasRect.top + state.view.y + 15;
        startFloatingRotate(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: rotateId, pointerType: 'mouse', button: 2, buttons: 2, clientX: rx, clientY: ry }));
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: rotateId, pointerType: 'mouse', button: -1, buttons: 2, clientX: rx - 5, clientY: ry + 5 }));
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: rotateId, pointerType: 'mouse', button: -1, buttons: 2, clientX: rx, clientY: ry }));
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: rotateId, pointerType: 'mouse', button: 2, buttons: 0, clientX: rx, clientY: ry }));
        return {
          beforeResize, afterResize, beforeRotate, afterRotate: state.historyIndex,
          geometry: [state.floating.x, state.floating.y, state.floating.w, state.floating.h, state.floating.angle || 0],
          active: hasActiveDocumentGesture(),
        };
      })()`);
      assert.equal(result.afterResize, result.beforeResize, JSON.stringify(result));
      assert.equal(result.afterRotate, result.beforeRotate);
      assert.deepEqual(result.geometry, [10, 10, 10, 10, 0]);
      assert.equal(result.active, false);
    },
  },
  {
    freshPage: true,
    name: 'floating movement starts its transaction only after movement and ends when its initiating mouse button is released',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(40, 30, '00000000');
        state.view = { x: 20, y: 20, scale: 1 };
        state.tool = 'arrow';
        const canvas = createLayerSurface(8, 8);
        canvas.getContext('2d').fillRect(0, 0, 8, 8);
        state.floating = { x: 10, y: 10, w: 8, h: 8, angle: 0, layerIndex: state.activeLayer, canvas, mask: null };
        state.selection = { type: 'rect', x: 10, y: 10, w: 8, h: 8 };
        const before = state.historyIndex;
        refreshCanvasRect();
        const point = (x, y) => [viewCanvasRect.left + state.view.x + x, viewCanvasRect.top + state.view.y + y];
        const [clickX, clickY] = point(12, 12);
        __sendPointer(viewCanvas, 'pointerdown', clickX, clickY, 99141, 0);
        const transactionOnPress = !!movingFloating?.transaction;
        __sendPointer(document, 'pointerup', clickX, clickY, 99141, 0);
        const afterClick = { index: state.historyIndex, active: !!movingFloating, transactionOnPress };

        const [startX, startY] = point(12, 12);
        __sendPointer(viewCanvas, 'pointerdown', startX, startY, 99142, 0);
        __sendPointer(document, 'pointermove', startX + 5, startY + 4, 99142, -1, { buttons: 3 });
        const afterMove = [state.floating.x, state.floating.y];
        __sendPointer(document, 'pointerup', startX + 5, startY + 4, 99142, 2, { buttons: 1 });
        const stillActiveAfterOtherButton = !!movingFloating;
        viewCanvas.dispatchEvent(new MouseEvent('mouseup', {
          bubbles: true,
          cancelable: true,
          button: 0,
          buttons: 2,
          clientX: startX + 5,
          clientY: startY + 4,
        }));
        const afterSourceButtonUp = {
          position: [state.floating.x, state.floating.y],
          active: !!movingFloating,
          index: state.historyIndex,
        };
        document.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true,
          pointerId: 99142,
          pointerType: 'mouse',
          button: -1,
          buttons: 2,
          clientX: startX + 18,
          clientY: startY + 15,
        }));
        __sendPointer(document, 'pointercancel', startX + 18, startY + 15, 99142, 0, { buttons: 0 });
        return {
          before,
          afterClick,
          afterMove,
          stillActiveAfterOtherButton,
          afterSourceButtonUp,
          afterSecondaryMove: [state.floating.x, state.floating.y],
          activeGesture: hasActiveDocumentGesture(),
        };
      })()`);
      assert.deepEqual(result.afterClick, { index: result.before, active: false, transactionOnPress: false });
      assert.deepEqual(result.afterMove, [15, 14]);
      assert.equal(result.stillActiveAfterOtherButton, true);
      assert.deepEqual(result.afterSourceButtonUp, { position: [15, 14], active: false, index: result.before + 1 });
      assert.deepEqual(result.afterSecondaryMove, [15, 14]);
      assert.equal(result.activeGesture, false);
    },
  },
  {
    name: 'mask selection lift completes when its initiating mouse button is released while another button remains pressed',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(48, 36, '00000000');
        state.view = { x: 20, y: 20, scale: 1 };
        state.gridEnabled = false;
        const layer = activeLayer();
        const rect = { x: 8, y: 8, w: 12, h: 12 };
        withDocumentMutation([{ layer, rect }], () => {
          markLayerDirty(layer, rect);
          const ctx = layer.canvas.getContext('2d');
          ctx.fillStyle = '#38a078';
          ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
          pushHistory();
        });
        const mask = createPackedMask(48, 36);
        mask.count = maskSetRect(mask, 8, 8, 20, 20);
        mask.bounds = { ...rect };
        state.selection = { type: 'mask', ...mask };
        pushHistory();
        state.tool = 'arrow';
        const before = state.historyIndex;
        const startX = viewCanvasRect.left + state.view.x + 12;
        const startY = viewCanvasRect.top + state.view.y + 12;
        __sendPointer(viewCanvas, 'pointerdown', startX, startY, 99143, 0);
        __sendPointer(document, 'pointermove', startX + 7, startY + 5, 99143, -1, { buttons: 1 });
        viewCanvas.dispatchEvent(new MouseEvent('mouseup', {
          bubbles: true,
          cancelable: true,
          button: 0,
          buttons: 2,
          clientX: startX + 7,
          clientY: startY + 5,
        }));
        const started = performance.now();
        while ((selectionLiftPending || movingFloating) && performance.now() - started < 10000) {
          await new Promise(resolve => setTimeout(resolve, 0));
        }
        __sendPointer(document, 'pointercancel', startX + 7, startY + 5, 99143, 0);
        const source = Array.from(layer.canvas.getContext('2d').getImageData(12, 12, 1, 1).data);
        return {
          before,
          after: state.historyIndex,
          floating: !!state.floating,
          position: state.floating ? [state.floating.x, state.floating.y] : null,
          source,
          pending: !!selectionLiftPending,
          moving: !!movingFloating,
          active: hasActiveDocumentGesture(),
        };
      })()`);
      assert.equal(result.floating, true);
      assert.deepEqual(result.position, [15, 13]);
      assert.deepEqual(result.source, [0, 0, 0, 0]);
      assert.equal(result.after, result.before + 1);
      assert.equal(result.pending, false);
      assert.equal(result.moving, false);
      assert.equal(result.active, false);
    },
  },
  {
    name: 'cursor selection clicks do not lift pixels or discard redo and one completed drag is one undoable transaction',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(48, 36, '00000000');
        state.view = { x: 20, y: 20, scale: 1 };
        state.gridEnabled = false;
        const layer = activeLayer();
        const ctx = layer.canvas.getContext('2d');
        const baseRect = { x: 10, y: 10, w: 10, h: 10 };
        withDocumentMutation([{ layer, rect: baseRect }], () => {
          markLayerDirty(layer, baseRect);
          ctx.fillStyle = '#d04462';
          ctx.fillRect(10, 10, 10, 10);
          pushHistory();
        });
        state.selection = { type: 'rect', x: 10, y: 10, w: 10, h: 10 };
        pushHistory();
        const extraRect = { x: 30, y: 20, w: 1, h: 1 };
        withDocumentMutation([{ layer, rect: extraRect }], () => {
          markLayerDirty(layer, extraRect);
          ctx.fillStyle = '#3264c8';
          ctx.fillRect(30, 20, 1, 1);
          pushHistory();
        });
        undo();
        state.tool = 'arrow';
        const baseline = { index: state.historyIndex, length: state.history.length };
        const pixelBefore = Array.from(ctx.getImageData(15, 15, 1, 1).data);
        const point = (x, y) => [viewCanvasRect.left + state.view.x + x, viewCanvasRect.top + state.view.y + y];
        const [cx, cy] = point(15, 15);
        __sendPointer(viewCanvas, 'pointerdown', cx, cy, 99101, 0);
        __sendPointer(document, 'pointerup', cx, cy, 99101, 0);
        await new Promise(resolve => setTimeout(resolve, 0));
        const afterClick = {
          floating: !!state.floating, selection: [state.selection.x, state.selection.y, state.selection.w, state.selection.h],
          historyIndex: state.historyIndex, historyLength: state.history.length,
          pixel: Array.from(ctx.getImageData(15, 15, 1, 1).data), active: hasActiveDocumentGesture(),
        };
        const [hx, hy] = point(10, 15);
        __sendPointer(viewCanvas, 'pointerdown', hx, hy, 99102, 0);
        __sendPointer(document, 'pointerup', hx, hy, 99102, 0);
        await new Promise(resolve => setTimeout(resolve, 0));
        const afterHandleClick = { floating: !!state.floating, historyIndex: state.historyIndex, historyLength: state.history.length };
        const [rx, ry] = point(15, 15);
        __sendPointer(viewCanvas, 'pointerdown', rx, ry, 99105, 2);
        __sendPointer(document, 'pointerup', rx, ry, 99105, 2);
        await new Promise(resolve => setTimeout(resolve, 0));
        const afterRotateClick = { floating: !!state.floating, historyIndex: state.historyIndex, historyLength: state.history.length, pixel: Array.from(ctx.getImageData(15, 15, 1, 1).data) };
        const [sx, sy] = point(15, 15);
        __sendPointer(viewCanvas, 'pointerdown', sx, sy, 99103, 0);
        __sendPointer(document, 'pointermove', sx + 8, sy + 5, 99103, -1);
        await new Promise(resolve => setTimeout(resolve, 0));
        const afterMoveStart = { floating: !!state.floating, position: state.floating ? [state.floating.x, state.floating.y] : null, active: hasActiveDocumentGesture() };
        __sendPointer(document, 'pointerup', sx + 8, sy + 5, 99103, 0);
        await new Promise(resolve => setTimeout(resolve, 0));
        const afterCommit = { position: [state.floating.x, state.floating.y], index: state.historyIndex, length: state.history.length, sourcePixel: Array.from(ctx.getImageData(15, 15, 1, 1).data) };
        undo();
        const afterUndo = { floating: !!state.floating, selection: [state.selection.x, state.selection.y, state.selection.w, state.selection.h], pixel: Array.from(ctx.getImageData(15, 15, 1, 1).data), index: state.historyIndex };
        redo();
        const afterRedo = { floating: !!state.floating, position: [state.floating.x, state.floating.y], index: state.historyIndex };
        undo();
        const [cx2, cy2] = point(15, 15);
        __sendPointer(viewCanvas, 'pointerdown', cx2, cy2, 99104, 0);
        __sendPointer(document, 'pointermove', cx2 + 8, cy2 + 5, 99104, -1);
        await new Promise(resolve => setTimeout(resolve, 0));
        const escape = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape', code: 'Escape' });
        window.dispatchEvent(escape);
        __sendPointer(document, 'pointerup', cx2 + 8, cy2 + 5, 99104, 0);
        await new Promise(resolve => setTimeout(resolve, 0));
        const afterEscape = { floating: !!state.floating, selection: state.selection ? [state.selection.x, state.selection.y, state.selection.w, state.selection.h] : null, pixel: Array.from(ctx.getImageData(15, 15, 1, 1).data), index: state.historyIndex, length: state.history.length, active: hasActiveDocumentGesture() };
        const [px, py] = point(15, 15);
        __sendPointer(viewCanvas, 'pointerdown', px, py, 99106, 0);
        __sendPointer(document, 'pointermove', px + 8, py + 5, 99106, -1);
        await new Promise(resolve => setTimeout(resolve, 0));
        const startedForCancel = !!state.floating && !!movingFloating;
        __sendPointer(document, 'pointercancel', px + 8, py + 5, 99106, -1);
        await new Promise(resolve => setTimeout(resolve, 0));
        const afterPointerCancel = { floating: !!state.floating, selection: state.selection ? [state.selection.x, state.selection.y, state.selection.w, state.selection.h] : null, pixel: Array.from(ctx.getImageData(15, 15, 1, 1).data), index: state.historyIndex, length: state.history.length, active: hasActiveDocumentGesture() };
        return { baseline, pixelBefore, afterClick, afterHandleClick, afterRotateClick, afterMoveStart, afterCommit, afterUndo, afterRedo, afterEscape, startedForCancel, afterPointerCancel, escapePrevented: escape.defaultPrevented };
      })()`);
      assert.deepEqual(result.baseline, { index: 2, length: 4 });
      assert.deepEqual(result.pixelBefore, [208, 68, 98, 255]);
      assert.equal(result.afterClick.floating, false);
      assert.deepEqual(result.afterClick.selection, [10, 10, 10, 10]);
      assert.deepEqual([result.afterClick.historyIndex, result.afterClick.historyLength], [2, 4]);
      assert.deepEqual(result.afterClick.pixel, [208, 68, 98, 255]);
      assert.equal(result.afterClick.active, false);
      assert.deepEqual(result.afterHandleClick, { floating: false, historyIndex: 2, historyLength: 4 });
      assert.deepEqual(result.afterRotateClick, { floating: false, historyIndex: 2, historyLength: 4, pixel: [208, 68, 98, 255] });
      assert.deepEqual(result.afterMoveStart.position, [18, 15]);
      assert.equal(result.afterMoveStart.active, true);
      assert.deepEqual(result.afterCommit, { position: [18, 15], index: 3, length: 4, sourcePixel: [0, 0, 0, 0] });
      assert.deepEqual(result.afterUndo, { floating: false, selection: [10, 10, 10, 10], pixel: [208, 68, 98, 255], index: 2 });
      assert.deepEqual(result.afterRedo, { floating: true, position: [18, 15], index: 3 });
      assert.deepEqual(result.afterEscape, { floating: false, selection: [10, 10, 10, 10], pixel: [208, 68, 98, 255], index: 2, length: 4, active: false });
      assert.equal(result.escapePrevented, true);
      assert.equal(result.startedForCancel, true);
      assert.deepEqual(result.afterPointerCancel, { floating: false, selection: [10, 10, 10, 10], pixel: [208, 68, 98, 255], index: 2, length: 4, active: false });
    },
  },
  {
    name: 'mask selection move uses one history entry and Escape restores the original mask and source pixels',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(48, 36, '00000000');
        state.view = { x: 20, y: 20, scale: 1 };
        state.gridEnabled = false;
        const layer = activeLayer();
        const rect = { x: 8, y: 8, w: 12, h: 12 };
        withDocumentMutation([{ layer, rect }], () => {
          markLayerDirty(layer, rect);
          const ctx = layer.canvas.getContext('2d');
          ctx.fillStyle = '#38a078';
          ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
          pushHistory();
        });
        const mask = createPackedMask(48, 36);
        const count = maskSetRect(mask, 8, 8, 20, 20);
        mask.count = count;
        mask.bounds = { ...rect };
        state.selection = { type: 'mask', ...mask };
        pushHistory();
        state.tool = 'arrow';
        const baseline = { index: state.historyIndex, length: state.history.length };
        const ctx = layer.canvas.getContext('2d');
        const startX = viewCanvasRect.left + state.view.x + 12;
        const startY = viewCanvasRect.top + state.view.y + 12;
        __sendPointer(viewCanvas, 'pointerdown', startX, startY, 99111, 0);
        __sendPointer(document, 'pointermove', startX + 7, startY + 5, 99111, -1);
        __sendPointer(document, 'pointerup', startX + 7, startY + 5, 99111, 0);
        const started = performance.now();
        while ((selectionLiftPending || movingFloating) && performance.now() - started < 10000) await new Promise(resolve => setTimeout(resolve, 0));
        const afterMove = {
          floating: !!state.floating, position: state.floating ? [state.floating.x, state.floating.y] : null,
          index: state.historyIndex, length: state.history.length,
          source: Array.from(ctx.getImageData(12, 12, 1, 1).data),
          floatingPixel: state.floating ? Array.from(state.floating.canvas.getContext('2d').getImageData(4, 4, 1, 1).data) : null,
        };
        undo();
        const afterUndo = { floating: !!state.floating, type: state.selection?.type, index: state.historyIndex, source: Array.from(ctx.getImageData(12, 12, 1, 1).data), selected: maskHasAt(state.selection, 12, 12) };
        const cancelX = viewCanvasRect.left + state.view.x + 12;
        const cancelY = viewCanvasRect.top + state.view.y + 12;
        __sendPointer(viewCanvas, 'pointerdown', cancelX, cancelY, 99112, 0);
        __sendPointer(document, 'pointermove', cancelX + 7, cancelY + 5, 99112, -1);
        const cancelStartedAt = performance.now();
        while ((selectionLiftPending || !movingFloating) && performance.now() - cancelStartedAt < 10000) await new Promise(resolve => setTimeout(resolve, 0));
        const escape = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape', code: 'Escape' });
        window.dispatchEvent(escape);
        __sendPointer(document, 'pointerup', cancelX + 7, cancelY + 5, 99112, 0);
        await new Promise(resolve => setTimeout(resolve, 0));
        const afterEscape = { floating: !!state.floating, type: state.selection?.type, index: state.historyIndex, length: state.history.length, source: Array.from(ctx.getImageData(12, 12, 1, 1).data), selected: maskHasAt(state.selection, 12, 12), active: hasActiveDocumentGesture() };
        const cancelX2 = viewCanvasRect.left + state.view.x + 12;
        const cancelY2 = viewCanvasRect.top + state.view.y + 12;
        __sendPointer(viewCanvas, 'pointerdown', cancelX2, cancelY2, 99113, 0);
        __sendPointer(document, 'pointermove', cancelX2 + 7, cancelY2 + 5, 99113, -1);
        __sendPointer(document, 'pointercancel', cancelX2 + 7, cancelY2 + 5, 99113, -1);
        const cancelPendingAt = performance.now();
        while ((selectionLiftPending || hasActiveDocumentGesture()) && performance.now() - cancelPendingAt < 10000) await new Promise(resolve => setTimeout(resolve, 0));
        const afterPointerCancel = { floating: !!state.floating, type: state.selection?.type, index: state.historyIndex, length: state.history.length, source: Array.from(ctx.getImageData(12, 12, 1, 1).data), selected: maskHasAt(state.selection, 12, 12), active: hasActiveDocumentGesture() };
        return { baseline, afterMove, afterUndo, afterEscape, afterPointerCancel, escapePrevented: escape.defaultPrevented, active: hasActiveDocumentGesture() };
      })()`);
      assert.deepEqual(result.baseline, { index: 2, length: 3 });
      assert.equal(result.afterMove.floating, true);
      assert.deepEqual(result.afterMove.position, [15, 13]);
      assert.deepEqual([result.afterMove.index, result.afterMove.length], [3, 4]);
      assert.deepEqual(result.afterMove.source, [0, 0, 0, 0]);
      assert.deepEqual(result.afterMove.floatingPixel, [56, 160, 120, 255]);
      assert.deepEqual(result.afterUndo, { floating: false, type: 'mask', index: 2, source: [56, 160, 120, 255], selected: true });
      assert.deepEqual(result.afterEscape, { floating: false, type: 'mask', index: 2, length: 4, source: [56, 160, 120, 255], selected: true, active: false });
      assert.equal(result.escapePrevented, true);
      assert.deepEqual(result.afterPointerCancel, { floating: false, type: 'mask', index: 2, length: 4, source: [56, 160, 120, 255], selected: true, active: false });
      assert.equal(result.active, false);
    },
  },
  {
    name: 'grid-enabled floating rotation snaps to fifteen degrees while Shift retains forty-five-degree snapping',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(64, 48, '00000000');
        state.view = { x: 20, y: 20, scale: 1 };
        state.tool = 'arrow';
        state.gridEnabled = true;
        state.gridSize = 4;
        const canvas = createLayerSurface(20, 10);
        canvas.getContext('2d').fillRect(0, 0, 20, 10);
        state.floating = { x: 10, y: 10, w: 20, h: 10, angle: 0, layerIndex: state.activeLayer, canvas, mask: null };
        state.selection = { type: 'rect', x: 10, y: 10, w: 20, h: 10 };
        const centerX = viewCanvasRect.left + state.view.x + 20;
        const centerY = viewCanvasRect.top + state.view.y + 15;
        const startX = centerX + 8, startY = centerY;
        __sendPointer(viewCanvas, 'pointerdown', startX, startY, 99121, 2);
        __sendPointer(document, 'pointermove', centerX + 10, centerY + 4, 99121, -1);
        const gridAngle = state.floating.angle;
        __sendPointer(document, 'pointerup', centerX + 10, centerY + 4, 99121, 2);
        state.floating.angle = 0;
        const shiftId = 99122;
        __sendPointer(viewCanvas, 'pointerdown', startX, startY, shiftId, 2);
        __sendPointer(document, 'pointermove', centerX + 7, centerY + 7, shiftId, -1, { shiftKey: true });
        const shiftAngle = state.floating.angle;
        __sendPointer(document, 'pointerup', centerX + 7, centerY + 7, shiftId, 2, { shiftKey: true });
        return { gridAngle, shiftAngle, historyIndex: state.historyIndex, active: hasActiveDocumentGesture() };
      })()`);
      assert.ok(Math.abs(result.gridAngle - Math.PI / 12) < 1e-9);
      assert.ok(Math.abs(result.shiftAngle - Math.PI / 4) < 1e-9);
      assert.equal(result.historyIndex, 2);
      assert.equal(result.active, false);
    },
  },
  {
    freshPage: true,
    name: 'asynchronous mask resize applies movement and commits even when released before lifting completes',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(40, 30, '00000000');
        state.gridEnabled = false;
        state.gridSize = 1;
        state.view = { x: 20, y: 20, scale: 1 };
        state.tool = 'arrow';
        const data = new Uint8Array(Math.ceil(40 * 30 / 8));
        for (let y = 10; y < 20; y++) for (let x = 10; x < 20; x++) {
          const index = y * 40 + x; data[index >>> 3] |= 1 << (index & 7);
        }
        state.selection = { type: 'mask', data, packed: false, w: 40, h: 30, count: 100, bounds: { x: 10, y: 10, w: 10, h: 10 } };
        let resolveLift;
        const originalLift = liftSelectionAsync;
        liftSelectionAsync = () => new Promise(resolve => { resolveLift = resolve; });
        try {
        const pointerId = 9931;
        refreshCanvasRect();
        const startX = viewCanvasRect.left + state.view.x + 10;
        const startY = viewCanvasRect.top + state.view.y + 15;
        const down = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId, pointerType: 'mouse', button: 0, buttons: 1, clientX: startX, clientY: startY });
        startAsyncMaskSelectionLift(down, { x: 10, y: 15 }, 'w');
        document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId, pointerType: 'mouse', button: -1, buttons: 1, clientX: startX - 4, clientY: startY }));
        document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId, pointerType: 'mouse', button: 0, buttons: 0, clientX: startX - 4, clientY: startY }));
        const sourceCanvas = createLayerSurface(10, 10);
        state.floating = { x: 10, y: 10, w: 10, h: 10, angle: 0, layerIndex: state.activeLayer, canvas: sourceCanvas, mask: null };
        state.selection = { type: 'rect', x: 10, y: 10, w: 10, h: 10 };
        resolveLift(true);
        const started = performance.now();
        while ((selectionLiftPending || floatingResizeGestureActive) && performance.now() - started < 5000) await new Promise(resolve => setTimeout(resolve, 0));
        return {
          pending: !!selectionLiftPending,
          active: floatingResizeGestureActive,
          geometry: [state.floating?.x, state.floating?.y, state.floating?.w, state.floating?.h],
          history: state.historyIndex,
          captured: viewCanvas.hasPointerCapture(pointerId),
        };
        } finally {
          liftSelectionAsync = originalLift;
        }
      })()`);
      assert.equal(result.pending, false);
      assert.equal(result.active, false);
      assert.equal(result.captured, false);
      assert.deepEqual(result.geometry, [6, 10, 14, 10], JSON.stringify(result));
      assert.ok(result.history > 0);
    },
  },
  {
    freshPage: true,
    name: 'selection handles take priority over overlapping canvas handles and Alt selects canvas resizing',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(40, 30, '00000000');
        state.view = { x: 30, y: 25, scale: 1 };
        state.tool = 'arrow';
        state.selection = { type: 'rect', x: 0, y: 0, w: state.canvasW, h: state.canvasH };
        renderBase();
        const x = viewCanvasRect.left + state.view.x;
        const y = viewCanvasRect.top + state.view.y;
        __sendPointer(viewCanvas, 'pointermove', x, y, 9941, -1);
        const hoverCursor = viewCanvas.style.cursor;
        const cornerCoveredByAnimatedLayer = getAnimatedSelectionOverlayRects().some(rect =>
          x - viewCanvasRect.left >= rect.x && x - viewCanvasRect.left <= rect.x + rect.w &&
          y - viewCanvasRect.top >= rect.y && y - viewCanvasRect.top <= rect.y + rect.h
        );
        __sendPointer(viewCanvas, 'pointerdown', x, y, 9941, 0);
        __sendPointer(document, 'pointermove', x - 8, y - 6, 9941, -1);
        await new Promise(resolve => setTimeout(resolve, 0));
        const selectionGestureStarted = floatingResizeGestureActive && !canvasResizeGestureActive;
        const selectionPreview = state.floating ? [state.floating.w, state.floating.h] : null;
        const selectionEscape = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape', code: 'Escape' });
        window.dispatchEvent(selectionEscape);
        __sendPointer(window, 'pointerup', x - 8, y - 6, 9941, 0);
        await new Promise(resolve => setTimeout(resolve, 0));
        const selectionRestored = !state.floating && state.selection?.x === 0 && state.selection?.y === 0 && state.selection?.w === 40 && state.selection?.h === 30;
        __sendPointer(viewCanvas, 'pointerdown', x, y, 9942, 0, { altKey: true });
        const canvasGestureStarted = canvasResizeGestureActive && !floatingResizeGestureActive;
        __sendPointer(document, 'pointermove', x - 8, y - 6, 9942, -1, { altKey: true });
        const canvasPreview = canvasResizePreview ? [canvasResizePreview.w, canvasResizePreview.h] : null;
        const canvasEscape = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape', code: 'Escape' });
        window.dispatchEvent(canvasEscape);
        __sendPointer(window, 'pointerup', x - 8, y - 6, 9942, 0, { altKey: true });
        return {
          hoverCursor, cornerCoveredByAnimatedLayer, selectionGestureStarted, selectionPreview,
          selectionEscape: selectionEscape.defaultPrevented, selectionRestored,
          canvasGestureStarted, canvasPreview, canvasCancelled: !canvasResizeGestureActive && canvasResizePreview === null,
          dimensions: [state.canvasW, state.canvasH], selection: [state.selection.x, state.selection.y, state.selection.w, state.selection.h],
          historyIndex: state.historyIndex, canvasEscape: canvasEscape.defaultPrevented,
        };
      })()`);
      assert.equal(result.hoverCursor, 'nwse-resize');
      assert.equal(result.cornerCoveredByAnimatedLayer, true);
      assert.equal(result.selectionGestureStarted, true);
      assert.ok(result.selectionPreview);
      assert.equal(result.selectionEscape, true);
      assert.equal(result.selectionRestored, true);
      assert.equal(result.canvasGestureStarted, true);
      assert.deepEqual(result.canvasPreview, [48, 36]);
      assert.equal(result.canvasCancelled, true);
      assert.deepEqual(result.dimensions, [40, 30]);
      assert.deepEqual(result.selection, [0, 0, 40, 30]);
      assert.equal(result.historyIndex, 0);
      assert.equal(result.canvasEscape, true);
    },
  },
  {
    name: 'arrow tool shows a hand only over an existing movable selection or floating object',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(80, 60, '00000000');
        state.view = { x: 25, y: 20, scale: 1 };
        state.tool = 'arrow';
        const pointerId = 9948;
        const point = (x, y) => [viewCanvasRect.left + state.view.x + x, viewCanvasRect.top + state.view.y + y];

        const [emptyX, emptyY] = point(20, 20);
        __sendPointer(viewCanvas, 'pointermove', emptyX, emptyY, pointerId, -1);
        const withoutSelection = viewCanvas.style.cursor;

        state.selection = { type: 'rect', x: 10, y: 10, w: 20, h: 20 };
        renderBase();
        const [outsideX, outsideY] = point(5, 5);
        __sendPointer(viewCanvas, 'pointermove', outsideX, outsideY, pointerId, -1);
        const outsideSelection = viewCanvas.style.cursor;

        const [insideX, insideY] = point(20, 20);
        __sendPointer(viewCanvas, 'pointermove', insideX, insideY, pointerId, -1);
        const insideSelection = viewCanvas.style.cursor;

        const floatingCanvas = createLayerSurface(10, 10);
        floatingCanvas.getContext('2d').fillRect(0, 0, 10, 10);
        state.selection = { type: 'rect', x: 10, y: 10, w: 10, h: 10 };
        state.floating = { x: 10, y: 10, w: 10, h: 10, angle: 0, layerIndex: state.activeLayer, canvas: floatingCanvas, mask: null };
        const [outsideFloatingX, outsideFloatingY] = point(5, 5);
        __sendPointer(viewCanvas, 'pointermove', outsideFloatingX, outsideFloatingY, pointerId, -1);
        const outsideFloating = viewCanvas.style.cursor;
        const [insideFloatingX, insideFloatingY] = point(15, 15);
        __sendPointer(viewCanvas, 'pointermove', insideFloatingX, insideFloatingY, pointerId, -1);
        const insideFloating = viewCanvas.style.cursor;

        return { withoutSelection, outsideSelection, insideSelection, outsideFloating, insideFloating };
      })()`);
      assert.equal(result.withoutSelection, 'default');
      assert.equal(result.outsideSelection, 'default');
      assert.equal(result.insideSelection, 'grab');
      assert.equal(result.outsideFloating, 'default');
      assert.equal(result.insideFloating, 'grab');
    },
  },
  {
    freshPage: true,
    name: 'Escape cancels floating movement without committing pixels or corrupting history',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(80, 60, '00000000');
        state.view = { x: 25, y: 20, scale: 1 };
        refreshCanvasRect();
        state.tool = 'arrow';
        const layer = activeLayer();
        const context = layer.canvas.getContext('2d');
        context.fillStyle = '#c82846';
        context.fillRect(10, 10, 20, 20);
        state.selection = { type: 'rect', x: 10, y: 10, w: 20, h: 20 };
        if (!await liftSelectionAsync()) throw new Error('Selection lift failed.');
        const historyAfterLift = state.historyIndex;
        const sourceBefore = Array.from(context.getImageData(10, 10, 1, 1).data);
        const floatingBefore = Array.from(state.floating.canvas.getContext('2d').getImageData(0, 0, 1, 1).data);
        const x = viewCanvasRect.left + state.view.x + 20;
        const y = viewCanvasRect.top + state.view.y + 20;
        __sendPointer(viewCanvas, 'pointermove', x, y, 9942, -1);
        const hoverCursor = viewCanvas.style.cursor;
        __sendPointer(viewCanvas, 'pointerdown', x, y, 9942, 0);
        const cursorWhileMoving = viewCanvas.style.cursor;
        __sendPointer(document, 'pointermove', x + 7, y + 5, 9942, -1);
        const previewPosition = [state.floating.x, state.floating.y];
        const escape = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape', code: 'Escape' });
        window.dispatchEvent(escape);
        __sendPointer(document, 'pointermove', x + 18, y + 14, 9942, -1);
        __sendPointer(document, 'pointerup', x + 18, y + 14, 9942, 0);
        const afterCancel = {
          floating: !!state.floating,
          position: state.floating ? [state.floating.x, state.floating.y] : null,
          historyIndex: state.historyIndex,
          active: hasActiveDocumentGesture(),
          sourcePixel: Array.from(context.getImageData(10, 10, 1, 1).data),
          floatingPixel: state.floating ? Array.from(state.floating.canvas.getContext('2d').getImageData(0, 0, 1, 1).data) : null,
        };
        const commitEscape = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape', code: 'Escape' });
        window.dispatchEvent(commitEscape);
        return {
          hoverCursor,
          cursorWhileMoving,
          previewPosition,
          afterCancel,
          committed: state.floating === null,
          committedPixel: Array.from(context.getImageData(10, 10, 1, 1).data),
          historyAfterCommit: state.historyIndex,
          escapePrevented: escape.defaultPrevented,
        };
      })()`);
      assert.equal(result.hoverCursor, 'grab');
      assert.equal(result.cursorWhileMoving, 'grabbing');
      assert.deepEqual(result.previewPosition, [17, 15]);
      assert.equal(result.afterCancel.floating, true);
      assert.deepEqual(result.afterCancel.position, [10, 10]);
      assert.equal(result.afterCancel.historyIndex, 1);
      assert.equal(result.afterCancel.active, false);
      assert.deepEqual(result.afterCancel.sourcePixel, [0, 0, 0, 0]);
      assert.deepEqual(result.afterCancel.floatingPixel, [200, 40, 70, 255]);
      assert.equal(result.committed, true);
      assert.deepEqual(result.committedPixel, [200, 40, 70, 255]);
      assert.equal(result.historyAfterCommit, 2);
      assert.equal(result.escapePrevented, true);
    },
  },
  {
    freshPage: true,
    name: 'rectangle selection modifiers take precedence over existing resize handles',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(80, 60, '00000000');
        state.gridEnabled = false;
        state.gridSize = 1;
        state.view = { x: 25, y: 20, scale: 1 };
        state.tool = 'select';
        state.selection = { type: 'rect', x: 20, y: 20, w: 20, h: 20 };
        renderBase();
        refreshCanvasRect();
        const modifierCursorX = viewCanvasRect.left + state.view.x + 40;
        const modifierCursorY = viewCanvasRect.top + state.view.y + 40;
        __sendPointer(viewCanvas, 'pointermove', modifierCursorX, modifierCursorY, 11999, -1);
        const normalHandleCursor = viewCanvas.style.cursor;
        document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Control', code: 'ControlLeft', ctrlKey: true }));
        const modifiedHandleCursor = viewCanvas.style.cursor;
        document.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, cancelable: true, key: 'Control', code: 'ControlLeft' }));
        const restoredHandleCursor = viewCanvas.style.cursor;

        const scenarios = [
          { mode: 'add', modifier: { ctrlKey: true }, start: [20, 20], end: [10, 10], added: [15, 15], gap: [25, 15], retained: [30, 30] },
          { mode: 'add', modifier: { metaKey: true }, start: [40, 20], end: [50, 10], added: [45, 15], gap: [35, 15], retained: [30, 30] },
          { mode: 'add', modifier: { ctrlKey: true }, start: [40, 40], end: [50, 50], added: [45, 45], gap: [35, 45], retained: [30, 30] },
          { mode: 'add', modifier: { metaKey: true }, start: [20, 40], end: [10, 50], added: [15, 45], gap: [25, 45], retained: [30, 30] },
          { mode: 'subtract', modifier: { altKey: true }, start: [20, 20], end: [25, 25], removed: [22, 22], retained: [37, 22] },
          { mode: 'subtract', modifier: { altKey: true }, start: [40, 20], end: [35, 25], removed: [37, 22], retained: [22, 22] },
          { mode: 'subtract', modifier: { altKey: true }, start: [40, 40], end: [35, 35], removed: [37, 37], retained: [22, 22] },
          { mode: 'subtract', modifier: { altKey: true }, start: [20, 40], end: [25, 35], removed: [22, 37], retained: [37, 22] },
        ];
        const outcomes = [];
        let pointerId = 12000;
        for (const scenario of scenarios) {
          initCanvas(80, 60, '00000000');
          state.view = { x: 25, y: 20, scale: 1 };
          state.tool = 'select';
          state.selection = { type: 'rect', x: 20, y: 20, w: 20, h: 20 };
          renderBase();
          refreshCanvasRect();
          const screen = ([x, y]) => [viewCanvasRect.left + state.view.x + x, viewCanvasRect.top + state.view.y + y];
          const [startX, startY] = screen(scenario.start);
          const [endX, endY] = screen(scenario.end);
          const id = pointerId++;
          __sendPointer(viewCanvas, 'pointerdown', startX, startY, id, 0, scenario.modifier);
          const startedMode = selecting?.mode || null;
          const startedResize = selectionResizeGestureActive;
          __sendPointer(document, 'pointermove', endX, endY, id, -1, scenario.modifier);
          __sendPointer(document, 'pointerup', endX, endY, id, 0, scenario.modifier);
          const contains = point => isInSelection(point[0], point[1]);
          outcomes.push({
            expectedMode: scenario.mode,
            startedMode,
            startedResize,
            added: scenario.added ? contains(scenario.added) : null,
            gap: scenario.gap ? contains(scenario.gap) : null,
            removed: scenario.removed ? contains(scenario.removed) : null,
            retained: contains(scenario.retained),
            finalized: !selecting && !selectionResizeGestureActive,
          });
        }

        initCanvas(80, 60, '00000000');
        state.view = { x: 25, y: 20, scale: 1 };
        state.tool = 'select';
        state.selection = { type: 'rect', x: 20, y: 20, w: 20, h: 20 };
        renderBase();
        refreshCanvasRect();
        const plainX = viewCanvasRect.left + state.view.x + 40;
        const plainY = viewCanvasRect.top + state.view.y + 40;
        __sendPointer(viewCanvas, 'pointerdown', plainX, plainY, pointerId, 0);
        const plainMarkerStillResizes = selectionResizeGestureActive && !selecting;
        __sendPointer(document, 'pointercancel', plainX, plainY, pointerId, 0);
        return { outcomes, plainMarkerStillResizes, normalHandleCursor, modifiedHandleCursor, restoredHandleCursor };
      })()`);
      assert.equal(result.outcomes.length, 8);
      for (const outcome of result.outcomes) {
        assert.equal(outcome.startedMode, outcome.expectedMode);
        assert.equal(outcome.startedResize, false);
        assert.equal(outcome.finalized, true);
        assert.equal(outcome.retained, true);
        if (outcome.expectedMode === 'add') {
          assert.equal(outcome.added, true);
          assert.equal(outcome.gap, false);
        } else {
          assert.equal(outcome.removed, false, `Subtract modifier did not remove the expected point: ${JSON.stringify(outcome)}`);
        }
      }
      assert.equal(result.plainMarkerStillResizes, true);
      assert.equal(result.normalHandleCursor, 'nwse-resize');
      assert.equal(result.modifiedHandleCursor, 'crosshair');
      assert.equal(result.restoredHandleCursor, 'nwse-resize');
    },
  },
  {
    freshPage: true,
    name: 'rectangle selection and its resize handles finish only when the initiating mouse button is released',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(80, 60, '00000000');
        state.gridEnabled = false;
        state.gridSize = 1;
        state.view = { x: 25, y: 20, scale: 1 };
        state.tool = 'select';
        state.selection = null;
        renderBase();
        refreshCanvasRect();
        const screen = (x, y) => [viewCanvasRect.left + state.view.x + x, viewCanvasRect.top + state.view.y + y];
        const [startX, startY] = screen(10, 10);
        const [endX, endY] = screen(30, 30);
        __sendPointer(viewCanvas, 'pointerdown', startX, startY, 12100, 0);
        __sendPointer(document, 'pointermove', endX, endY, 12100, -1, { buttons: 1 });
        __sendPointer(document, 'pointerup', endX, endY, 12100, 2, { buttons: 1 });
        const creationStayedActive = !!selecting && selecting.preview.w === 20 && selecting.preview.h === 20;
        __sendPointer(document, 'pointerup', endX, endY, 12100, 0);
        const created = state.selection ? [state.selection.x, state.selection.y, state.selection.w, state.selection.h] : null;

        state.selection = null;
        const [rightStartX, rightStartY] = screen(12, 12);
        const [rightEndX, rightEndY] = screen(27, 23);
        __sendPointer(viewCanvas, 'pointerdown', rightStartX, rightStartY, 12102, 2);
        __sendPointer(document, 'pointermove', rightEndX, rightEndY, 12102, -1, { buttons: 2 });
        __sendPointer(document, 'pointerup', rightEndX, rightEndY, 12102, 0, { buttons: 2 });
        const rightCreationStayedActive = !!selecting && selecting.preview.w === 15 && selecting.preview.h === 11;
        __sendPointer(document, 'pointerup', rightEndX, rightEndY, 12102, 2);
        const rightCreated = state.selection ? [state.selection.x, state.selection.y, state.selection.w, state.selection.h] : null;

        state.selection = { type: 'rect', x: 20, y: 20, w: 20, h: 20 };
        renderBase();
        const [handleX, handleY] = screen(40, 40);
        const [firstMoveX, firstMoveY] = screen(45, 45);
        const [secondMoveX, secondMoveY] = screen(48, 47);
        __sendPointer(viewCanvas, 'pointerdown', handleX, handleY, 12101, 0);
        __sendPointer(document, 'pointermove', firstMoveX, firstMoveY, 12101, -1, { buttons: 1 });
        __sendPointer(document, 'pointerup', firstMoveX, firstMoveY, 12101, 2, { buttons: 1 });
        const resizeStayedActive = selectionResizeGestureActive;
        __sendPointer(document, 'pointermove', secondMoveX, secondMoveY, 12101, -1, { buttons: 1 });
        const geometryAfterOtherButtonRelease = [state.selection.x, state.selection.y, state.selection.w, state.selection.h];
        __sendPointer(document, 'pointerup', secondMoveX, secondMoveY, 12101, 0);
        return {
          creationStayedActive,
          created,
          rightCreationStayedActive,
          rightCreated,
          resizeStayedActive,
          geometryAfterOtherButtonRelease,
          finalizedResize: !selectionResizeGestureActive,
          finalGeometry: [state.selection.x, state.selection.y, state.selection.w, state.selection.h],
        };
      })()`);
      assert.equal(result.creationStayedActive, true, JSON.stringify(result));
      assert.deepEqual(result.created, [10, 10, 20, 20]);
      assert.equal(result.rightCreationStayedActive, true);
      assert.deepEqual(result.rightCreated, [12, 12, 15, 11]);
      assert.equal(result.resizeStayedActive, true);
      assert.deepEqual(result.geometryAfterOtherButtonRelease, [20, 20, 28, 27]);
      assert.equal(result.finalizedResize, true);
      assert.deepEqual(result.finalGeometry, [20, 20, 28, 27]);
    },
  },
  {
    freshPage: true,
    name: 'Escape rolls back floating resize, floating rotation and rectangular selection resize gestures',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const sendEscape = () => {
          const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape', code: 'Escape' });
          window.dispatchEvent(event);
          return event.defaultPrevented;
        };
        const activePointerButtons = new Map();
        const sendPointer = (type, pointerId, button, x, y) => {
          const mask = value => value === 0 ? 1 : value === 1 ? 4 : value === 2 ? 2 : 0;
          const current = activePointerButtons.get(pointerId) || 0;
          const buttons = type === 'pointerdown' ? current | mask(button)
            : type === 'pointerup' ? current & ~mask(button)
            : type === 'pointercancel' ? 0 : current;
          if (buttons) activePointerButtons.set(pointerId, buttons);
          else activePointerButtons.delete(pointerId);
          return window.dispatchEvent(new PointerEvent(type, {
            bubbles: true, cancelable: true, pointerId, pointerType: 'mouse', isPrimary: true,
            button, buttons, clientX: x, clientY: y,
          }));
        };
        initCanvas(80, 60, '00000000');
        state.gridEnabled = false;
        state.gridSize = 1;
        state.view = { x: 25, y: 20, scale: 1 };
        refreshCanvasRect();
        state.tool = 'arrow';
        const canvas = createLayerSurface(10, 10);
        canvas.getContext('2d').fillRect(0, 0, 10, 10);
        state.floating = { x: 10, y: 10, w: 10, h: 10, angle: 0, layerIndex: state.activeLayer, canvas, mask: null };
        state.selection = { type: 'rect', x: 10, y: 10, w: 10, h: 10 };
        const baseline = state.historyIndex;
        const resizeStartX = viewCanvasRect.left + state.view.x + 20;
        const resizeStartY = viewCanvasRect.top + state.view.y + 20;
        activePointerButtons.set(9943, 1);
        startFloatingResize('se', new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, pointerId: 9943, pointerType: 'mouse',
          button: 0, buttons: 1, clientX: resizeStartX, clientY: resizeStartY,
        }));
        sendPointer('pointermove', 9943, -1, resizeStartX + 5, resizeStartY + 6);
        const resizePreview = [state.floating.w, state.floating.h];
        const resizeCursor = viewCanvas.style.cursor;
        const resizeEscape = sendEscape();
        sendPointer('pointerup', 9943, 0, resizeStartX + 5, resizeStartY + 6);
        const afterResize = {
          geometry: [state.floating.x, state.floating.y, state.floating.w, state.floating.h],
          active: floatingResizeGestureActive,
          history: state.historyIndex,
        };
        const rotateStartX = viewCanvasRect.left + state.view.x + 20;
        const rotateStartY = viewCanvasRect.top + state.view.y + 15;
        activePointerButtons.set(9944, 2);
        startFloatingRotate(new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, pointerId: 9944, pointerType: 'mouse',
          button: 2, buttons: 2, clientX: rotateStartX, clientY: rotateStartY,
        }));
        const rotateCursor = viewCanvas.style.cursor;
        sendPointer('pointermove', 9944, -1, rotateStartX - 5, rotateStartY + 5);
        const rotatePreview = state.floating.angle;
        const rotateEscape = sendEscape();
        sendPointer('pointerup', 9944, 2, rotateStartX - 5, rotateStartY + 5);
        const afterRotate = {
          angle: state.floating.angle || 0,
          active: floatingRotateGestureActive,
          history: state.historyIndex,
        };
        state.floating = null;
        state.selection = { type: 'rect', x: 10, y: 10, w: 20, h: 20 };
        state.tool = 'select';
        const selectionStartX = viewCanvasRect.left + state.view.x + 30;
        const selectionStartY = viewCanvasRect.top + state.view.y + 30;
        __sendPointer(viewCanvas, 'pointermove', selectionStartX, selectionStartY, 9945, -1);
        const selectionHoverCursor = viewCanvas.style.cursor;
        activePointerButtons.set(9945, 1);
        startSelectionResize('se', new PointerEvent('pointerdown', {
          bubbles: true, cancelable: true, pointerId: 9945, pointerType: 'mouse',
          button: 0, buttons: 1, clientX: selectionStartX, clientY: selectionStartY,
        }));
        sendPointer('pointermove', 9945, -1, selectionStartX + 8, selectionStartY + 6);
        const selectionPreview = [state.selection.w, state.selection.h];
        const selectionEscape = sendEscape();
        sendPointer('pointerup', 9945, 0, selectionStartX + 8, selectionStartY + 6);
        return {
          resizePreview, resizeCursor, resizeEscape, afterResize,
          rotatePreview, rotateCursor, rotateEscape, afterRotate,
          selectionHoverCursor, selectionPreview, selectionEscape,
          selectionAfter: [state.selection.x, state.selection.y, state.selection.w, state.selection.h],
          selectionGestureActive: selectionResizeGestureActive,
          finalHistory: state.historyIndex,
          baseline,
          active: hasActiveDocumentGesture(),
        };
      })()`);
      assert.deepEqual(result.resizePreview, [15, 16], JSON.stringify(result));
      assert.equal(result.resizeCursor, 'nwse-resize');
      assert.equal(result.resizeEscape, true);
      assert.deepEqual(result.afterResize.geometry, [10, 10, 10, 10]);
      assert.equal(result.afterResize.active, false);
      assert.equal(result.afterResize.history, result.baseline);
      assert.ok(Math.abs(result.rotatePreview - Math.PI / 2) < 1e-9);
      assert.equal(result.rotateCursor, 'crosshair');
      assert.equal(result.rotateEscape, true);
      assert.equal(result.afterRotate.angle, 0);
      assert.equal(result.afterRotate.active, false);
      assert.equal(result.afterRotate.history, result.baseline);
      assert.equal(result.selectionHoverCursor, 'nwse-resize');
      assert.deepEqual(result.selectionPreview, [28, 26]);
      assert.equal(result.selectionEscape, true);
      assert.deepEqual(result.selectionAfter, [10, 10, 20, 20]);
      assert.equal(result.selectionGestureActive, false);
      assert.equal(result.finalHistory, result.baseline);
      assert.equal(result.active, false);
    },
  },
  {
    name: 'text rendering clips glyph pixels to the text field before rotation for every alignment',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const cases = [];
        for (const rotation of [0, 45, 90]) {
          for (const align of ['left', 'center', 'right']) {
            initCanvas(320, 220, '00000000');
            state.view = { x: 160, y: 110, scale: 1 };
            state.fontSize = 32;
            setTool('text');
            createTextField(60, 55, 'primary');
            const field = state.textField;
            field.canvasW = 12;
            field.canvasH = 80;
            field.rotation = rotation;
            field.style.align = align;
            field.el.textContent = 'W';
            const rendered = renderTextCanvas(field, getTextFieldText(field), false);
            const pixels = rendered.canvas.getContext('2d').getImageData(0, 0, rendered.canvas.width, rendered.canvas.height).data;
            const inverse = -rotation * Math.PI / 180;
            const centerX = field.canvasW / 2;
            const centerY = field.canvasH / 2;
            let outside = 0;
            let painted = 0;
            for (let y = 0; y < rendered.canvas.height; y++) {
              for (let x = 0; x < rendered.canvas.width; x++) {
                if (pixels[(y * rendered.canvas.width + x) * 4 + 3] === 0) continue;
                painted++;
                const dx = rendered.x + x + 0.5 - centerX;
                const dy = rendered.y + y + 0.5 - centerY;
                const localX = dx * Math.cos(inverse) - dy * Math.sin(inverse) + centerX;
                const localY = dx * Math.sin(inverse) + dy * Math.cos(inverse) + centerY;
                if (localX < -0.75 || localX > field.canvasW + 0.75 ||
                    localY < -0.75 || localY > field.canvasH + 0.75) outside++;
              }
            }
            rasterizeTextField(field, true);
            cases.push({ rotation, align, outside, painted, width: rendered.canvas.width, height: rendered.canvas.height });
          }
        }
        return cases;
      })()`);
      assert.equal(result.length, 9);
      for (const item of result) {
        assert.equal(item.outside, 0, `Text pixels escaped the field at ${item.rotation}° (${item.align}).`);
        assert.ok(item.width <= 12 || item.rotation !== 0);
      }
    },
  },
  {
    name: 'large text layout preview and raster commit yield without changing committed pixels',
    freshPage: true,
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(420, 10000, '00000000');
        state.view = { x: 210, y: 100, scale: 1 };
        state.fontSize = 18;
        setTool('text');
        createTextField(12, 12, 'primary');
        const field = state.textField;
        field.canvasW = 220;
        field.el.textContent = ('Long text wrapping keeps the editor responsive while it prepares its preview. ').repeat(150);
        window.__largeTextField = field;
        window.__textLongTasks = [];
        window.__textLongTaskObserver = new PerformanceObserver(list => {
          for (const entry of list.getEntries()) window.__textLongTasks.push(entry.duration);
        });
        window.__textLongTaskObserver.observe({ type: 'longtask', buffered: false });
        window.__largeTextLayoutPromise = handleTextFieldInput(field);
      })()`);
      await browser.waitFor("state.textField === window.__largeTextField && !state.textField.layoutPromise && !state.textField.previewFrame && !state.textField.previewPromise && state.textField.previewRenderedSignature === state.textField.previewSignature", 15000);
      const before = await browser.evaluate(`(() => {
        const field = window.__largeTextField;
        for (const entry of window.__textLongTaskObserver.takeRecords()) window.__textLongTasks.push(entry.duration);
        window.__textLongTaskObserver.disconnect();
        const preview = field.previewEl.getContext('2d').getImageData(0, 0, field.previewEl.width, field.previewEl.height);
        window.__largeTextPixels = new Uint8ClampedArray(preview.data);
        window.__largeTextPreviewSize = [preview.width, preview.height];
        window.__textPreviewLongTasks = window.__textLongTasks.slice();
        window.__textCommitLongTasks = [];
        window.__textLongTaskObserver = new PerformanceObserver(list => {
          for (const entry of list.getEntries()) window.__textCommitLongTasks.push(entry.duration);
        });
        window.__textLongTaskObserver.observe({ type: 'longtask', buffered: false });
        return {
          longTasks: window.__textPreviewLongTasks,
          previewSize: window.__largeTextPreviewSize,
          fieldSize: [field.canvasW, field.canvasH],
          lineLayoutReady: !!field.latestTextLayout,
        };
      })()`);
      assert.ok(before.previewSize[0] > 0 && before.previewSize[1] > 0);
      assert.equal(before.lineLayoutReady, true);
      assert.ok(before.longTasks.every(duration => duration < 50), `Long text preview work blocked Chromium: ${before.longTasks.join(', ')} ms`);

      const committed = await browser.evaluate(`(async () => {
        const field = window.__largeTextField;
        const started = performance.now();
        const result = await rasterizeTextField(field, false);
        const duration = performance.now() - started;
        for (const entry of window.__textLongTaskObserver.takeRecords()) window.__textCommitLongTasks.push(entry.duration);
        window.__textLongTaskObserver.disconnect();
        return { result, duration, longTasks: [...window.__textPreviewLongTasks, ...window.__textCommitLongTasks], fieldRemoved: state.textField === null, historyIndex: state.historyIndex };
      })()`);
      assert.equal(committed.result, true);
      assert.equal(committed.fieldRemoved, true);
      assert.ok(committed.duration < 5000, `Large text commit did not finish in time (${committed.duration} ms).`);
      assert.ok(committed.longTasks.every(duration => duration < 50), `Large text commit blocked Chromium: ${committed.longTasks.join(', ')} ms`);
      const pixelCheck = await browser.evaluate(`(() => {
        const x = 12 + 0;
        const y = 12 + 0;
        const width = window.__largeTextPreviewSize[0];
        const height = Math.min(window.__largeTextPreviewSize[1], state.canvasH - y);
        const actual = activeLayer().canvas.getContext('2d').getImageData(x, y, width, height).data;
        const expected = window.__largeTextPixels.subarray(0, actual.length);
        let mismatch = 0;
        for (let index = 0; index < actual.length; index++) if (actual[index] !== expected[index]) mismatch++;
        return { mismatch, width, height, historyIndex: state.historyIndex };
      })()`);
      assert.equal(pixelCheck.mismatch, 0);
      assert.equal(pixelCheck.historyIndex, 1);
      const history = await browser.evaluate(`(() => {
        undo();
        const undone = activeLayer().canvas.getContext('2d').getImageData(12, 12, window.__largeTextPreviewSize[0], window.__largeTextPreviewSize[1]).data;
        let undoneAlpha = 0;
        for (let index = 3; index < undone.length; index += 4) if (undone[index] > 0) undoneAlpha++;
        redo();
        const redone = activeLayer().canvas.getContext('2d').getImageData(12, 12, window.__largeTextPreviewSize[0], window.__largeTextPreviewSize[1]).data;
        let redoneAlpha = 0;
        for (let index = 3; index < redone.length; index += 4) if (redone[index] > 0) redoneAlpha++;
        return { undoneAlpha, redoneAlpha, historyIndex: state.historyIndex };
      })()`);
      assert.equal(history.undoneAlpha, 0);
      assert.ok(history.redoneAlpha > 0);
      assert.equal(history.historyIndex, 1);
    },
  },
  {
    name: 'text preview fully replaces previous glyph pixels when new text uses the same canvas bounds',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(320, 800, '00000000');
        state.view = { x: 160, y: 400, scale: 1 };
        state.fontSize = 32;
        setTool('text');
        createTextField(40, 40, 'primary');
        const field = state.textField;
        field.canvasW = 30;
        field.canvasH = 64;
        field.el.textContent = 'MMMMMMMMMMMM';
        handleTextFieldInput(field);
        const waitForPreview = async () => {
          const started = performance.now();
          while (field.previewRenderedSignature !== field.previewSignature || field.previewFrame || field.previewPromise) {
            if (performance.now() - started > 5000) throw new Error('Text preview did not settle.');
            await new Promise(resolve => setTimeout(resolve, 0));
          }
        };
        await waitForPreview();
        const firstBounds = [field.previewEl.width, field.previewEl.height];
        field.el.textContent = 'WWWWWWWWWWWW';
        handleTextFieldInput(field);
        await waitForPreview();
        const expected = renderTextCanvas(field, getTextFieldText(field), false);
        const actualPixels = field.previewEl.getContext('2d').getImageData(0, 0, field.previewEl.width, field.previewEl.height).data;
        const expectedPixels = expected.canvas.getContext('2d').getImageData(0, 0, expected.canvas.width, expected.canvas.height).data;
        let mismatch = 0;
        if (field.previewEl.width !== expected.canvas.width || field.previewEl.height !== expected.canvas.height) mismatch++;
        else for (let index = 0; index < actualPixels.length; index++) if (actualPixels[index] !== expectedPixels[index]) mismatch++;
        const sameBounds = firstBounds[0] === field.previewEl.width && firstBounds[1] === field.previewEl.height;
        expected.canvas.width = 1;
        expected.canvas.height = 1;
        rasterizeTextField(field, true);
        return { mismatch, sameBounds, bounds: firstBounds };
      })()`);
      assert.equal(result.sameBounds, true, 'The regression requires identical preview canvas dimensions.');
      assert.equal(result.mismatch, 0, 'Old glyph pixels remained in the preview after replacing the text.');
    },
  },
  {
    name: 'committing long text immediately after input waits for async layout and preserves the final lines',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(420, 18000, '00000000');
        state.view = { x: 210, y: 100, scale: 1 };
        state.fontSize = 18;
        setTool('text');
        createTextField(12, 12, 'primary');
        const field = state.textField;
        field.canvasW = 180;
        const initialHeight = field.canvasH;
        field.el.textContent = ('A long text line should wrap many times and grow the text field before commit. ').repeat(120);
        const layoutPromise = handleTextFieldInput(field);
        const commitPromise = rasterizeTextField(field, false);
        const [layoutResult, commitResult] = await Promise.all([layoutPromise, commitPromise]);
        const fieldHeight = field.canvasH;
        const textLength = getTextFieldText(field).length;
        const bottomY = 12 + Math.max(0, field.canvasH - 40);
        const layerPixels = activeLayer().canvas.getContext('2d').getImageData(12, bottomY, 180, 40).data;
        let bottomBandPixels = 0;
        const bandStart = 0;
        for (let index = bandStart + 3; index < layerPixels.length; index += 4) if (layerPixels[index] > 0) bottomBandPixels++;
        return {
          layoutResult,
          commitResult,
          initialHeight,
          fieldHeight,
          textLength,
          fieldRemoved: state.textField === null,
          historyIndex: state.historyIndex,
          bottomBandPixels,
        };
      })()`);
      assert.equal(result.layoutResult, true);
      assert.equal(result.commitResult, true);
      assert.ok(result.fieldHeight > result.initialHeight, 'The text field did not grow before the commit.');
      assert.ok(result.textLength > 8000);
      assert.equal(result.fieldRemoved, true);
      assert.equal(result.historyIndex, 1);
      assert.ok(result.bottomBandPixels > 0, 'The final lines of the long text were clipped from the committed layer.');
    },
  },
  {
    freshPage: true,
    name: 'clipboard routing covers floating cuts, grid placement, HTML and plain data URLs, files and deferred image blobs',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(20, 16, '00000000');
        window.alert = () => {};
        state.gridEnabled = false;
        state.gridSize = 4;
        lastCursorCanvas = { x: 3.2, y: 4.7 };
        const cursorPosition = computePastePos(5, 3);
        state.gridEnabled = true;
        lastCursorCanvas = { x: 19.1, y: 15.2 };
        const clampedGridPosition = computePastePos(10, 8);

        const nativeClipboardItem = window.ClipboardItem;
        try {
          Object.defineProperty(window, 'ClipboardItem', { configurable: true, value: undefined });
        } catch (_) {}
        const floatingSurface = new LayerSurface(3, 2);
        floatingSurface.setBaseColor([180, 40, 70, 255], false);
        state.floating = {
          canvas: floatingSurface, x: 6, y: 5, w: 3, h: 2,
          angle: Math.PI / 4, layerIndex: state.activeLayerIndex, mask: null,
        };
        state.selection = { type: 'rect', x: 6, y: 5, w: 3, h: 2 };
        let floatingCutPrevented = false;
        handleClipboard(true, { preventDefault() { floatingCutPrevented = true; } });
        const floatingCut = {
          prevented: floatingCutPrevented,
          floatingRemoved: state.floating === null,
          selectionRemoved: state.selection === null,
          clipboardIsSurface: layerSurfaceIs(internalClipboard?.surface),
          clipboardSize: [internalClipboard?.surface?.width || 0, internalClipboard?.surface?.height || 0],
          sourceTiles: floatingSurface.tiles.size,
        };
        if (nativeClipboardItem !== undefined) {
          try { Object.defineProperty(window, 'ClipboardItem', { configurable: true, value: nativeClipboardItem }); } catch (_) {}
        }

        const source = document.createElement('canvas');
        source.width = 2;
        source.height = 2;
        const sourceContext = source.getContext('2d');
        sourceContext.fillStyle = 'rgb(25, 120, 210)';
        sourceContext.fillRect(0, 0, 2, 2);
        const blob = await new Promise(resolve => source.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error('Could not create clipboard PNG fixture.');
        const dataUrl = source.toDataURL('image/png');

        const htmlPaste = await processPasteEvent({
          clipboardData: {
            items: null,
            files: [],
            getData(type) { return type === 'text/html' ? '<img src="' + dataUrl + '">' : ''; },
          },
        });
        const htmlPixel = state.floating
          ? Array.from(state.floating.canvas.getContext('2d').getImageData(0, 0, 1, 1).data)
          : null;

        const plainDataUrlPaste = await processPasteEvent({
          clipboardData: {
            items: null,
            files: [],
            getData(type) { return type === 'text/plain' ? dataUrl : ''; },
          },
        });
        const plainPixel = state.floating
          ? Array.from(state.floating.canvas.getContext('2d').getImageData(0, 0, 1, 1).data)
          : null;

        const filePaste = await processPasteEvent({
          clipboardData: {
            items: null,
            files: [new File([blob], 'clipboard-route.png', { type: 'image/png' })],
            getData() { return ''; },
          },
        });
        const filePixel = state.floating
          ? Array.from(state.floating.canvas.getContext('2d').getImageData(0, 0, 1, 1).data)
          : null;

        internalClipboard = { blobPromise: Promise.resolve(blob) };
        const deferredPaste = await pasteInternalClipboard();
        const deferredPixel = state.floating
          ? Array.from(state.floating.canvas.getContext('2d').getImageData(0, 0, 1, 1).data)
          : null;
        internalClipboard = null;

        return {
          cursorPosition,
          clampedGridPosition,
          floatingCut,
          htmlPaste, htmlPixel,
          plainDataUrlPaste, plainPixel,
          filePaste, filePixel,
          deferredPaste, deferredPixel,
        };
      })()`);
      assert.deepEqual(result.cursorPosition, { px: 3, py: 5 });
      assert.deepEqual(result.clampedGridPosition, { px: 8, py: 8 });
      assert.equal(result.floatingCut.prevented, true);
      assert.equal(result.floatingCut.floatingRemoved, true);
      assert.equal(result.floatingCut.selectionRemoved, true);
      assert.equal(result.floatingCut.clipboardIsSurface, true);
      assert.ok(result.floatingCut.clipboardSize.every(value => value >= 1));
      assert.equal(result.floatingCut.sourceTiles, 0);
      assert.equal(result.htmlPaste, true);
      assert.equal(result.plainDataUrlPaste, true);
      assert.equal(result.filePaste, true);
      assert.equal(result.deferredPaste, true);
      assert.deepEqual(result.htmlPixel, [25, 120, 210, 255]);
      assert.deepEqual(result.plainPixel, [25, 120, 210, 255]);
      assert.deepEqual(result.filePixel, [25, 120, 210, 255]);
      assert.deepEqual(result.deferredPixel, [25, 120, 210, 255]);
    },
  }

];
