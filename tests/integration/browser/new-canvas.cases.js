'use strict';

const assert = require('node:assert/strict');

module.exports = [
  {
    freshPage: true,
    name: 'new canvas dimensions stop at the documented resource limit without replacing the document',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(9, 7, '123456FF');
        const before = { layers: state.layers, width: state.canvasW, height: state.canvasH };
        let directError = null;
        try { initCanvas(DocumentResourceLimits.maxDocumentDimension + 1, 1, '000000FF'); }
        catch (error) { directError = { code: error.code, message: error.message }; }
        const width = document.querySelector('#confW');
        width.value = String(DocumentResourceLimits.maxDocumentDimension + 1);
        width.dispatchEvent(new Event('input', { bubbles: true }));
        const limit = DocumentResourceLimits.maxDocumentDimension;
        const southEast = constrainCanvasResizeBounds('se', { left: 0, top: 0, right: limit + 500, bottom: limit + 900 });
        const northWest = constrainCanvasResizeBounds('nw', { left: -limit, top: -limit, right: 100, bottom: 200 });
        return { directError, invalid: width.validity.customError && width.getAttribute('aria-invalid') === 'true', maximum: width.max,
          unchanged: state.layers === before.layers && state.canvasW === before.width && state.canvasH === before.height,
          southEast, northWest };
      })()`);
      assert.equal(result.directError?.code, 'RESOURCE_LIMIT_EXCEEDED');
      assert.match(result.directError.message, /1.*000.*000/);
      assert.equal(result.invalid, true); assert.equal(result.maximum, '1000000'); assert.equal(result.unchanged, true);
      assert.deepEqual(result.southEast, { left: 0, top: 0, right: 1000000, bottom: 1000000 });
      assert.deepEqual(result.northWest, { left: -999900, top: -999800, right: 100, bottom: 200 });
    },
  },

  {
    freshPage: true,
    name: 'the confirmation double-click cannot start a brush gesture on the new canvas',
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(32, 24, '00000000');
        state.primary = [235, 45, 65, 255];
        state.stylusSize = 1;
        setTool('stylus');
      })()`);
      await browser.click('[data-act="new"]');
      await browser.evaluate(`document.querySelector('#confW').value = '73'; document.querySelector('#confH').value = '41'; document.querySelector('#confColor').value = '00000000';`);
      const point = await browser.elementPoint('#confCheck');
      await browser.mouseDown(point.x, point.y, { clickCount: 1 });
      await browser.mouseUp(point.x, point.y, { clickCount: 1 });
      await browser.mouseDown(point.x, point.y, { clickCount: 2 });
      await browser.mouseUp(point.x, point.y, { clickCount: 2 });
      await browser.evaluate('__waitForDrawing()');
      const result = await browser.evaluate(`(() => {
        const pixels = activeLayer().canvas.getContext('2d').getImageData(0, 0, state.canvasW, state.canvasH).data;
        let paintedPixels = 0;
        for (let index = 3; index < pixels.length; index += 4) if (pixels[index] !== 0) paintedPixels++;
        return {
          width: state.canvasW,
          height: state.canvasH,
          paintedPixels,
          drawing: drawing !== null,
          dialogOpen: document.querySelector('#canvasSetupPanel').classList.contains('open'),
        };
      })()`);
      assert.deepEqual(result, {
        width: 73,
        height: 41,
        paintedPixels: 0,
        drawing: false,
        dialogOpen: false,
      });
    },
  },
  {
    freshPage: true,
    name: 'holding Enter through canvas creation cannot reactivate the new-canvas command',
    run: async browser => {
      await browser.click('[data-act="new"]');
      const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
      await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', ...enter });
      await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', ...enter, autoRepeat: true });
      await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
      const result = await browser.evaluate(`({
        dialogOpen: document.querySelector('#canvasSetupPanel').classList.contains('open'),
        width: state.canvasW,
        height: state.canvasH,
        focusIsNewButton: document.activeElement === document.querySelector('[data-act="new"]'),
      })`);
      assert.equal(result.dialogOpen, false);
      assert.ok(result.width > 0 && result.height > 0);
      assert.equal(result.focusIsNewButton, true);
    },
  },
  {
    freshPage: true,
    name: 'pasting a prefixed eight-digit RGBA value into canvas setup preserves all eight digits',
    run: async browser => {
      await browser.click('[data-act="new"]');
      await browser.evaluate(`(() => {
        const width = document.querySelector('#confW');
        const height = document.querySelector('#confH');
        const color = document.querySelector('#confColor');
        width.value = '2';
        height.value = '2';
        color.focus();
        color.select();
      })()`);
      await browser.insertText('#11223344');
      const entered = await browser.evaluate(`({
        value: document.querySelector('#confColor').value,
        maxLength: document.querySelector('#confColor').maxLength,
      })`);
      assert.deepEqual(entered, { value: '11223344', maxLength: -1 });
      await browser.click('#confCheck');
      const pixel = await browser.evaluate(`Array.from(activeLayer().canvas.getContext('2d').getImageData(0, 0, 1, 1).data)`);
      assert.deepEqual(pixel, [17, 34, 51, 68]);
    },
  },
  {
    freshPage: true,
    name: 'canceling canvas setup preserves an active text field and restores its focus',
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(80, 60, '00000000');
        state.tool = 'text';
        createTextField(10, 12, 'primary');
        state.textField.el.textContent = 'Draft text';
        state.textField.el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'Draft text' }));
      })()`);
      await browser.click('[data-act="new"]');
      const whileOpen = await browser.evaluate(`({
        textFieldExists: !!state.textField,
        textFieldConnected: !!state.textField?.el.isConnected,
        focusedInDialog: document.activeElement.id === 'confW',
      })`);
      assert.deepEqual(whileOpen, { textFieldExists: true, textFieldConnected: true, focusedInDialog: true });
      await browser.click('#confClose');
      const afterCancel = await browser.evaluate(`({
        textFieldExists: !!state.textField,
        textFieldConnected: !!state.textField?.el.isConnected,
        text: state.textField ? getTextFieldText(state.textField) : null,
        editorFocused: document.activeElement === state.textField?.el,
        historyLength: state.history.length,
        historyIndex: state.historyIndex,
      })`);
      assert.deepEqual(afterCancel, {
        textFieldExists: true,
        textFieldConnected: true,
        text: 'Draft text',
        editorFocused: true,
        historyLength: 1,
        historyIndex: 0,
      });
      await browser.click('[data-act="new"]');
      await browser.evaluate(`document.querySelector('#confW').value = '40'; document.querySelector('#confH').value = '30';`);
      await browser.click('#confCheck');
      const afterCreate = await browser.evaluate(`({
        width: state.canvasW,
        height: state.canvasH,
        textFieldExists: !!state.textField,
        previousEditorConnected: document.querySelector('.tfOverlay') !== null,
        historyLength: state.history.length,
        focusIsNewButton: document.activeElement === document.querySelector('[data-act="new"]'),
      })`);
      assert.deepEqual(afterCreate, {
        width: 40,
        height: 30,
        textFieldExists: false,
        previousEditorConnected: false,
        historyLength: 1,
        focusIsNewButton: true,
      });
    },
  },
  {
    freshPage: true,
    name: 'canvas dimensions clear their custom validation state as soon as corrected',
    run: async browser => {
      await browser.click('[data-act="new"]');
      const result = await browser.evaluate(`(() => {
        const width = document.querySelector('#confW');
        const height = document.querySelector('#confH');
        width.value = '12.5';
        width.dispatchEvent(new Event('input', { bubbles: true }));
        const invalidWidth = width.validity.customError && width.getAttribute('aria-invalid') === 'true';
        width.value = '25';
        width.dispatchEvent(new Event('input', { bubbles: true }));
        const validWidth = !width.validity.customError && !width.hasAttribute('aria-invalid');
        height.value = '0';
        height.dispatchEvent(new Event('input', { bubbles: true }));
        const invalidHeight = height.validity.customError && height.getAttribute('aria-invalid') === 'true';
        height.value = '30';
        height.dispatchEvent(new Event('input', { bubbles: true }));
        const validHeight = !height.validity.customError && !height.hasAttribute('aria-invalid');
        return { invalidWidth, validWidth, invalidHeight, validHeight };
      })()`);
      assert.deepEqual(result, {
        invalidWidth: true,
        validWidth: true,
        invalidHeight: true,
        validHeight: true,
      });
      await browser.click('#confCheck');
      const created = await browser.evaluate(`({
        width: state.canvasW,
        height: state.canvasH,
        dialogOpen: document.querySelector('#canvasSetupPanel').classList.contains('open'),
      })`);
      assert.deepEqual(created, { width: 25, height: 30, dialogOpen: false });
    },
  },
];
