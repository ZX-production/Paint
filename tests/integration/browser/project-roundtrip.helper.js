'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function verifyProjectFileRoundTrip(browser) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-project-roundtrip-'));
  const projectPath = path.join(directory, 'roundtrip.sfp');
  let overridesInstalled = false;
  let projectLoadWrapperInstalled = false;
  const restoreProjectLoadWrapper = `(() => {
    const state = window.__paintProjectOpenFileState;
    if (!state) return false;
    window.openProjectFile = state.original;
    delete window.__paintProjectOpenFileState;
    return true;
  })()`;
  const restoreOverrides = `(() => {
    if (!window.__paintProjectRoundTripOverrides) return false;
    onTestFileSaved = window.__paintProjectRoundTripOverrides.originalCallback;
    delete window.__paintProjectRoundTripOverrides;
    delete window.__paintSavedProjectBlob;
    return true;
  })()`;
  try {
    await browser.evaluate(`(() => {
      initCanvas(24, 16, '00000000');
      state.layers[0].name = 'Фон';
      const background = state.layers[0].canvas.getContext('2d');
      background.fillStyle = 'rgb(18, 52, 86)';
      background.fillRect(2, 3, 3, 2);
      updateLayerList();
    })()`);
    overridesInstalled = true;
    const layersOpen = await browser.evaluate(`document.querySelector('#layersPanel').classList.contains('open')`);
    if (!layersOpen) await browser.click('[data-act="toggleLayers"]');
    await browser.click('[data-lp="add"]');
    await browser.waitFor('state.layers.length === 2', 5000);
    await browser.evaluate(`(() => {
      state.layers[1].name = 'Рисунок';
      const foreground = state.layers[1].canvas.getContext('2d');
      foreground.fillStyle = 'rgb(230, 120, 40)';
      foreground.fillRect(8, 7, 2, 2);
      state.activeLayerIndex = 1;
      updateLayerList();
      window.__paintProjectRoundTripOverrides = { originalCallback: onTestFileSaved };
      onTestFileSaved = (blob, filename) => {
        if (filename === 'canvas.paint') {
          window.__paintSavedProjectBlob = blob;
          window.__paintProjectFileSaved = true;
        }
      };
    })()`);
    await browser.click('[data-act="saveProject"]');
    await browser.waitFor('window.__paintSavedProjectBlob instanceof Blob && window.__paintProjectFileSaved === true && !savingProject', 30000);
    const saved = await browser.evaluate(`(async () => {
      const blob = window.__paintSavedProjectBlob;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 32768) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
      }
      return { base64: btoa(binary), type: blob.type, size: blob.size };
    })()`, { timeout: 30000 });
    await browser.evaluate(restoreOverrides);
    overridesInstalled = false;
    fs.writeFileSync(projectPath, Buffer.from(saved.base64, 'base64'));
    await browser.evaluate(`(() => {
      if (typeof window.openProjectFile !== 'function') throw new Error('The project loader is unavailable.');
      window.__paintProjectOpenFileState = { original: window.openProjectFile, started: false, completed: false, error: null };
      const state = window.__paintProjectOpenFileState;
      window.openProjectFile = async (...args) => {
        state.started = true;
        try {
          const result = await state.original(...args);
          state.completed = true;
          return result;
        } catch (error) {
          state.error = error?.stack || String(error);
          throw error;
        }
      };
    })()`);
    projectLoadWrapperInstalled = true;
    const document = await browser.send('DOM.getDocument', { depth: 1 });
    const input = await browser.send('DOM.querySelector', { nodeId: document.root.nodeId, selector: '#fileOpen' });
    if (!input.nodeId) throw new Error('The project file input is missing.');
    await browser.send('DOM.setFileInputFiles', { files: [projectPath], nodeId: input.nodeId });
    const loadingUiDuringOpen = await browser.evaluate(`(() => {
      document.querySelector('#fileOpen').dispatchEvent(new Event('change', { bubbles: true }));
      const previousTool = state.tool;
      const originalSaveCanvas = window.saveCanvas;
      const originalSaveProject = window.saveProject;
      let saveShortcutCalls = 0;
      window.saveCanvas = () => { saveShortcutCalls++; };
      window.saveProject = () => { saveShortcutCalls++; };
      const keyboardEvent = new KeyboardEvent('keydown', { key: '3', bubbles: true, cancelable: true });
      document.dispatchEvent(keyboardEvent);
      const saveShortcutEvent = new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true });
      document.dispatchEvent(saveShortcutEvent);
      window.saveCanvas = originalSaveCanvas;
      window.saveProject = originalSaveProject;
      const overlay = document.querySelector('#documentLoadOverlay');
      const pointerEvent = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
      overlay.dispatchEvent(pointerEvent);
      const wheelEvent = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 });
      overlay.dispatchEvent(wheelEvent);
      return {
        active: documentLoadingUiActive,
        visible: overlay.classList.contains('open'),
        ariaHidden: overlay.getAttribute('aria-hidden'),
        focused: document.activeElement === document.querySelector('#documentLoadCancel'),
        keyboardBlocked: keyboardEvent.defaultPrevented,
        saveShortcutBlocked: saveShortcutEvent.defaultPrevented && saveShortcutCalls === 0,
        pointerBlocked: pointerEvent.defaultPrevented,
        wheelBlocked: wheelEvent.defaultPrevented,
        toolUnchanged: state.tool === previousTool,
      };
    })()`);
    await browser.waitFor('window.__paintProjectOpenFileState?.started && (window.__paintProjectOpenFileState.completed || window.__paintProjectOpenFileState.error)', 30000);
    const loadStatus = await browser.evaluate(`({ completed: window.__paintProjectOpenFileState.completed, error: window.__paintProjectOpenFileState.error })`);
    if (loadStatus.error) throw new Error(`Project import failed: ${loadStatus.error}`);
    if (!loadStatus.completed) throw new Error('Project import did not reach its completion state.');
    await browser.waitFor('state.canvasW === 24 && state.canvasH === 16 && state.layers.length === 2 && !savingProject && !documentRecoveryRequired && !documentLoadingUiActive', 30000);
    await browser.evaluate(restoreProjectLoadWrapper);
    projectLoadWrapperInstalled = false;
    const loadingUiAfterOpen = await browser.evaluate(`(() => ({
      hidden: !document.querySelector('#documentLoadOverlay').classList.contains('open'),
      ariaHidden: document.querySelector('#documentLoadOverlay').getAttribute('aria-hidden'),
      progress: document.querySelector('#documentLoadProgress').value,
    }))()`);
    const restored = await browser.evaluate(`(() => ({
      width: state.canvasW,
      height: state.canvasH,
      activeLayerIndex: state.activeLayerIndex,
      layers: state.layers.map(layer => ({
        name: layer.name,
        pixel: Array.from(layer.canvas.getContext('2d').getImageData(layer.name === 'Фон' ? 3 : 9, layer.name === 'Фон' ? 4 : 8, 1, 1).data),
      })),
    }))()`);
    return {
      signature: fs.readFileSync(projectPath).subarray(0, 4).toString('ascii'),
      loadingUiDuringOpen,
      loadingUiAfterOpen,
      width: restored.width,
      height: restored.height,
      activeLayerIndex: restored.activeLayerIndex,
      layers: restored.layers,
      type: saved.type,
      size: saved.size,
    };
  } finally {
    if (projectLoadWrapperInstalled) {
      try { await browser.evaluate(restoreProjectLoadWrapper); } catch (_) {}
    }
    if (overridesInstalled) {
      try {
        await browser.evaluate(restoreOverrides);
      } catch (_) {}
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

module.exports = { verifyProjectFileRoundTrip };
