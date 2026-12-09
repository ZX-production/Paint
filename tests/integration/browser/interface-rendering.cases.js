'use strict';

const assert = require('node:assert/strict');

module.exports = [
  {
    freshPage: true,
    name: 'font picker enumerates unique system families on direct user interaction',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        state.tool = 'text';
        buildExtra();
        const anchor = document.querySelector('#fontSelect');
        let interactionActive = false;
        let calls = 0;
        setLocalFontPermissionState('prompt');
        writeFontPromptSuppression(false);
        const faces = [
          { family: 'Zeta Display', style: 'Regular' },
          { family: 'Alpha Sans', style: 'Regular' },
          { family: 'Alpha Sans', style: 'Bold' },
          { family: 'A "Quoted" Family', style: 'Regular' },
          { family: 'DejaVu Serif', style: 'Italic' },
        ];
        Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
        Object.defineProperty(window, 'queryLocalFonts', {
          configurable: true,
          value: () => {
            calls++;
            if (!interactionActive) throw new Error('Local fonts must be queried during direct user interaction.');
            return Promise.resolve(faces);
          },
        });
        anchor.addEventListener('pointerdown', () => { interactionActive = true; }, { capture: true, once: true });
        anchor.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse', button: 0 }));
        interactionActive = false;
        await new Promise(resolve => setTimeout(resolve, 0));
        const names = [...document.querySelectorAll('#fontsPanel .fontItem')].map(item => item.textContent);
        const unique = new Set(names).size === names.length;
        const sorted = names.every((name, index) => index === 0 || names[index - 1].localeCompare(name, undefined, { sensitivity: 'base' }) <= 0);
        const quoted = [...document.querySelectorAll('#fontsPanel .fontItem')].find(item => item.textContent === 'A "Quoted" Family');
        const quotedCss = quoted?.style.fontFamily || '';
        chooseFont('A "Quoted" Family');
        await querySystemFontFamilies();
        return {
          calls,
          names,
          unique,
          sorted,
          quotedCss,
          defaultFamily: DEFAULT_FONT_FAMILY,
          chosenFamily: state.fontFamily,
          selectedText: document.querySelector('#fontSelect')?.textContent || '',
        };
      })()`);
      assert.equal(result.calls, 1);
      assert.equal(result.unique, true);
      assert.equal(result.sorted, true);
      assert.ok(result.names.includes('Alpha Sans'));
      assert.ok(result.names.includes('Zeta Display'));
      assert.ok(result.names.includes('DejaVu Serif'));
      assert.ok(result.quotedCss.includes('Quoted'));
      assert.equal(result.defaultFamily, 'system-ui');
      assert.equal(result.chosenFamily, 'A "Quoted" Family');
      assert.equal(result.selectedText, 'A "Quoted" Family');
    },
  },
  {
    freshPage: true,
    name: 'font picker degrades gracefully when local-font permission is denied',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        state.tool = 'text';
        buildExtra();
        Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
        setLocalFontPermissionState('prompt');
        writeFontPromptSuppression(false);
        let calls = 0;
        Object.defineProperty(window, 'queryLocalFonts', {
          configurable: true,
          value: () => {
            calls++;
            return calls === 1
              ? Promise.reject(new DOMException('Dismissed', 'NotAllowedError'))
              : Promise.resolve([{ family: 'Permission Retry Font', style: 'Regular' }]);
          },
        });
        const anchor = document.querySelector('#fontSelect');
        await toggleFontsPanel(anchor);
        const firstMessage = document.querySelector('#fontsPanel .fontMessage')?.textContent || '';
        await toggleFontsPanel(anchor);
        await toggleFontsPanel(anchor);
        const suppressedCalls = calls;
        const retry = document.querySelector('#fontsPanel .fontRetry');
        retry?.click();
        await new Promise(resolve => setTimeout(resolve, 0));
        return {
          message: firstMessage,
          names: [...document.querySelectorAll('#fontsPanel .fontItem')].map(item => item.textContent),
          open: document.querySelector('#fontsPanel').classList.contains('open'),
          calls,
          suppressedCalls,
          retryVisible: !!retry,
        };
      })()`);
      assert.match(result.message, /Доступ не предоставлен/);
      assert.ok(result.names.includes('Permission Retry Font'));
      assert.equal(result.open, true);
      assert.equal(result.suppressedCalls, 1);
      assert.equal(result.calls, 2);
      assert.equal(result.retryVisible, true);
    },
  },
  {
    name: 'application uses the native current-Chromium platform APIs directly',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        const image = new Image();
        const pointer = new PointerEvent('pointermove');
        const event = new Event('test');
        const previousDprDescriptor = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
        const previousMatchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia');
        const queries = [];
        let dprResize = null;
        try {
          Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });
          window.matchMedia = query => {
            const media = new EventTarget();
            media.media = query;
            queries.push(media);
            return media;
          };
          resizeView();
          const before = { dpr: DPR, width: viewCanvas.width, height: viewCanvas.height };
          Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2 });
          queries[0].dispatchEvent(new Event('change'));
          const after = { dpr: DPR, width: viewCanvas.width, height: viewCanvas.height };
          dprResize = {
            before,
            after,
            rearmed: queries.length >= 2 && queries[1].media.includes('2dppx'),
            dimensionsCorrect: after.width === Math.round(viewW * 2) && after.height === Math.round(viewH * 2),
          };
        } finally {
          if (previousDprDescriptor) Object.defineProperty(window, 'devicePixelRatio', previousDprDescriptor);
          else delete window.devicePixelRatio;
          if (previousMatchMediaDescriptor) Object.defineProperty(window, 'matchMedia', previousMatchMediaDescriptor);
          else delete window.matchMedia;
          resizeView();
        }
        return {
          imageData: new ImageData(1, 1) instanceof ImageData,
          blobStream: typeof Blob.prototype.stream === 'function',
          imageDecode: typeof image.decode === 'function',
          imageBitmap: typeof createImageBitmap === 'function',
          path2D: new Path2D() instanceof Path2D,
          contextTransform: typeof context.getTransform === 'function',
          segmenter: typeof Intl.Segmenter === 'function',
          eventPath: typeof event.composedPath === 'function',
          dprResize,
        };
      })()`);
      assert.equal(result.imageData, true);
      assert.equal(result.blobStream, true);
      assert.equal(result.imageDecode, true);
      assert.equal(result.imageBitmap, true);
      assert.equal(result.path2D, true);
      assert.equal(result.contextTransform, true);
      assert.equal(result.segmenter, true);
      assert.equal(result.eventPath, true);
      assert.equal(result.dprResize.before.dpr, 1);
      assert.equal(result.dprResize.after.dpr, 2);
      assert.equal(result.dprResize.dimensionsCorrect, true);
      assert.equal(result.dprResize.rearmed, true);
    },
  },
  {
    freshPage: true,
    name: 'toolbar mouse and keyboard activation changes the actual application state',
    run: async browser => {
      const tools = ['arrow', 'select', 'wand', 'colors', 'stylus', 'text'];
      for (const tool of tools) {
        await browser.click(`[data-tool="${tool}"]`);
        const result = await browser.evaluate(`({ tool: state.tool, active: document.querySelector('[data-tool="${tool}"]').classList.contains('active') })`);
        assert.equal(result.tool, tool);
        assert.equal(result.active, true);
      }

      for (const tool of tools) {
        await browser.evaluate(`document.querySelector('[data-tool="${tool}"]').focus()`);
        await browser.press('Enter', 'Enter', 13);
        assert.equal(await browser.evaluate('state.tool'), tool, `keyboard activation failed for ${tool}`);
      }
      await browser.press('4', 'Digit4', 52);
      assert.equal(await browser.evaluate('state.tool'), 'colors');

      await browser.evaluate(`document.querySelector('[data-act="toggleGrid"]').focus()`);
      await browser.press('Enter', 'Enter', 13);
      assert.equal(await browser.evaluate('state.gridEnabled'), true);
      await browser.evaluate(`document.querySelector('[data-act="toggleGrid"]').focus()`);
      await browser.press(' ', 'Space', 32);
      assert.equal(await browser.evaluate('state.gridEnabled'), false);

      await browser.evaluate(`document.querySelector('[data-act="togglePalette"]').focus()`);
      await browser.press('Enter', 'Enter', 13);
      assert.equal(await browser.evaluate("document.querySelector('#palettePanel').classList.contains('open')"), true);
      await browser.evaluate(`document.querySelector('[data-act="toggleLayers"]').focus()`);
      await browser.press(' ', 'Space', 32);
      assert.equal(await browser.evaluate("document.querySelector('#layersPanel').classList.contains('open')"), true);
    },
  },
  {
    freshPage: true,
    name: 'layer add, visibility toggle and keyboard activation update real layer state',
    run: async browser => {
      await browser.evaluate(`initCanvas(32, 24, '000000FF'); state.view = { x: 120, y: 100, scale: 1 }; updateLayerList();`);
      const layersOpen = await browser.evaluate(`document.querySelector('#layersPanel').classList.contains('open')`);
      if (!layersOpen) await browser.click('[data-act="toggleLayers"]');
      await browser.evaluate(`document.querySelector('[data-lp="add"]').focus()`);
      await browser.press(' ', 'Space', 32);
      assert.equal(await browser.evaluate('state.layers.length'), 2, 'Space must activate the native layer-add button once.');
      await browser.evaluate(`document.querySelector('[data-lp="remove"]').focus()`);
      await browser.press('Enter', 'Enter', 13);
      assert.equal(await browser.evaluate('state.layers.length'), 1, 'Enter must activate the native layer-remove button once.');
      await browser.click('[data-lp="add"]');
      assert.deepEqual(await browser.evaluate('({ count: state.layers.length, active: state.activeLayerIndex, width: state.layers[1].canvas.width })'), {
        count: 2,
        active: 1,
        width: 32,
      });

      const visibilitySelector = '[data-layer-visibility="1"]';
      const historyAfterAdd = await browser.evaluate('({ length: state.history.length, index: state.historyIndex })');
      await browser.evaluate('window.__visibilityLoadToken = beginDocumentLoadToken(); true');
      await browser.click(visibilitySelector);
      let layer = await browser.evaluate(`({ visible: state.layers[1].visible, pressed: document.querySelector('${visibilitySelector}').getAttribute('aria-pressed'), icon: document.querySelector('${visibilitySelector} [data-icon]').dataset.icon, historyLength: state.history.length, historyIndex: state.historyIndex })`);
      assert.equal(layer.visible, false);
      assert.equal(layer.pressed, 'false');
      assert.equal(layer.icon, 'check_box_outline_blank');
      assert.equal(layer.historyLength, historyAfterAdd.length);
      assert.equal(layer.historyIndex, historyAfterAdd.index);
      const revisionInvalidated = await browser.evaluate(`(() => {
        try { assertDocumentLoadToken(window.__visibilityLoadToken); return false; }
        catch (error) { return error.name === 'Error'; }
        finally { delete window.__visibilityLoadToken; }
      })()`);
      assert.equal(revisionInvalidated, true);

      await browser.evaluate('undo(); redo()');
      layer = await browser.evaluate(`({ visible: state.layers[1].visible, historyLength: state.history.length, historyIndex: state.historyIndex })`);
      assert.equal(layer.visible, false);
      assert.equal(layer.historyLength, historyAfterAdd.length);
      assert.equal(layer.historyIndex, historyAfterAdd.index);

      await browser.evaluate(`document.querySelector('${visibilitySelector}').focus()`);
      await browser.press(' ', 'Space', 32);
      layer = await browser.evaluate(`({ visible: state.layers[1].visible, pressed: document.querySelector('${visibilitySelector}').getAttribute('aria-pressed'), historyLength: state.history.length, historyIndex: state.historyIndex })`);
      assert.equal(layer.visible, true);
      assert.equal(layer.pressed, 'true');
      assert.equal(layer.historyLength, historyAfterAdd.length);
      assert.equal(layer.historyIndex, historyAfterAdd.index);

      await browser.click('[data-lp="remove"]');
      assert.equal(await browser.evaluate('state.layers.length'), 1);
    },
  },
  {
    freshPage: true,
    name: 'rotated floating layer previews composite visible tiles before transforming to prevent interior grid seams',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(600, 600, 'FFFFFFFF');
        const surfaceContext = activeLayer().canvas.getContext('2d');
        surfaceContext.fillStyle = '#F02030';
        for (let ty = 0; ty < 3; ty++) for (let tx = 0; tx < 3; tx++) {
          surfaceContext.fillRect(tx * 256 + 5, ty * 256 + 5, 1, 1);
        }
        state.selection = { type: 'rect', x: 0, y: 0, w: 600, h: 600 };
        if (!await liftSelectionAsync()) throw new Error('Could not lift the test selection.');
        state.floating = { ...state.floating, angle: Math.PI / 4 };
        const floating = state.floating;
        const sampleSeams = scale => {
          state.view = { x: scale === 1 ? 180 : 300, y: scale === 1 ? 80 : 150, scale };
          drawBase();
          const cosine = Math.cos(floating.angle), sine = Math.sin(floating.angle);
          const samples = [];
          const add = (x, y) => {
            const dx = x - floating.w / 2, dy = y - floating.h / 2;
            const screenX = Math.round(state.view.x + (floating.x + floating.w / 2 + dx * cosine - dy * sine) * scale);
            const screenY = Math.round(state.view.y + (floating.y + floating.h / 2 + dx * sine + dy * cosine) * scale);
            samples.push(Array.from(viewCtx.getImageData(screenX, screenY, 1, 1).data));
          };
          for (const x of [256, 512]) for (const y of [150, 256, 300, 400, 450]) add(x, y);
          for (const y of [256, 512]) for (const x of [150, 256, 300, 400, 450]) add(x, y);
          return samples;
        };
        return {
          tileCount: floating.canvas.tiles.size,
          canvasBackedTiles: floating.canvas.tileEntries().filter(tile => !!tile._canvas && !tile.solidColor).length,
          scaleOne: sampleSeams(1),
          scaleReduced: sampleSeams(0.6),
        };
      })()`);
      assert.equal(result.tileCount, 9);
      assert.equal(result.canvasBackedTiles, 9);
      for (const pixel of [...result.scaleOne, ...result.scaleReduced]) assert.deepEqual(pixel, [255, 255, 255, 255]);
    },
  },
  {
    name: 'rasterizing rotated multi-tile floating layers preserves pixels across every source tile boundary',
    run: async browser => {
      const results = await browser.evaluate(`(async () => {
        const output = [];
        for (const sourceKind of ['uniform', 'canvas-backed']) {
          for (const angle of [Math.PI / 4, -Math.PI / 6]) {
            initCanvas(600, 600, '00000000');
            const layer = activeLayer();
            const context = layer.canvas.getContext('2d');
            if (sourceKind === 'uniform') {
              context.fillStyle = '#F02030';
              context.fillRect(0, 0, 600, 600);
            } else {
              const artwork = document.createElement('canvas');
              artwork.width = 600;
              artwork.height = 600;
              const artworkContext = artwork.getContext('2d');
              const colors = ['#F02030', '#20D040', '#3040F0', '#F0D020', '#D020D0', '#20D0D0', '#A04010', '#40A010', '#1040A0'];
              for (let tileY = 0; tileY < 3; tileY++) {
                for (let tileX = 0; tileX < 3; tileX++) {
                  artworkContext.fillStyle = colors[tileY * 3 + tileX];
                  artworkContext.fillRect(tileX * 256, tileY * 256,
                    Math.min(256, 600 - tileX * 256), Math.min(256, 600 - tileY * 256));
                  artworkContext.fillStyle = '#FFFFFF';
                  artworkContext.fillRect(tileX * 256 + 10, tileY * 256 + 10, 1, 1);
                }
              }
              context.drawImage(artwork, 0, 0);
            }
            state.selection = { type: 'rect', x: 0, y: 0, w: 600, h: 600 };
            if (!await liftSelectionAsync()) throw new Error('Could not lift the rasterization test selection.');
            const floating = state.floating;
            const canvasBackedTiles = floating.canvas.tileEntries().filter(tile => !!tile._canvas && !tile.solidColor).length;
            floating.angle = angle;
            const source = floating.canvas.toCanvas();
            const reference = document.createElement('canvas');
            reference.width = 600;
            reference.height = 600;
            const referenceContext = reference.getContext('2d');
            referenceContext.imageSmoothingEnabled = floating.canvas.getContext('2d').imageSmoothingEnabled;
            referenceContext.translate(300, 300);
            referenceContext.rotate(angle);
            referenceContext.drawImage(source, -300, -300);
            if (!commitFloating()) throw new Error('Could not rasterize the rotated test selection.');
            const actual = layer.canvas.toCanvas();
            const actualData = actual.getContext('2d').getImageData(0, 0, 600, 600).data;
            const referenceData = referenceContext.getImageData(0, 0, 600, 600).data;
            let mismatches = 0;
            let samples = 0;
            for (let axis = 0; axis < 2; axis++) {
              for (const boundary of [256, 512]) {
                for (let position = 8; position < 592; position += 2) {
                  const sourceX = axis === 0 ? boundary : position;
                  const sourceY = axis === 0 ? position : boundary;
                  const dx = sourceX - 300;
                  const dy = sourceY - 300;
                  const x = 300 + dx * Math.cos(angle) - dy * Math.sin(angle);
                  const y = 300 + dx * Math.sin(angle) + dy * Math.cos(angle);
                  for (let py = Math.floor(y) - 1; py <= Math.floor(y) + 1; py++) {
                    for (let px = Math.floor(x) - 1; px <= Math.floor(x) + 1; px++) {
                      if (px < 0 || py < 0 || px >= 600 || py >= 600) continue;
                      const offset = (py * 600 + px) * 4;
                      if (referenceData[offset + 3] < 240) continue;
                      samples++;
                      for (let channel = 0; channel < 4; channel++) {
                        if (actualData[offset + channel] !== referenceData[offset + channel]) {
                          mismatches++;
                          break;
                        }
                      }
                    }
                  }
                }
              }
            }
            output.push({ sourceKind, angle, mismatches, samples, canvasBackedTiles, remainingFloating: !!state.floating });
          }
        }
        return output;
      })()`);
      assert.equal(results.length, 4);
      for (const result of results) {
        assert.ok(result.samples > 1000);
        assert.equal(result.mismatches, 0, `${result.sourceKind}: rasterized pixels differ from a single-canvas transform at angle ${result.angle}.`);
        assert.equal(result.remainingFloating, false);
        if (result.sourceKind === 'canvas-backed') assert.equal(result.canvasBackedTiles, 9);
      }
    },
  },
  {
    freshPage: true,
    name: 'rotated floating mask outlines only exterior contours without marching ants inside enclosed holes',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const createMask = () => {
          const mask = createPackedMask(32, 32);
          maskSetRect(mask, 0, 0, 32, 32);
          getMaskBounds(mask);
          return mask;
        };
        const solid = createMask();
        const withHole = createMask();
        maskUpdateRect(withHole, 8, 8, 24, 24, 'subtract');
        getMaskBounds(withHole);
        const islands = createPackedMask(40, 32);
        maskSetRect(islands, 1, 1, 10, 10);
        maskSetRect(islands, 25, 20, 35, 30);
        getMaskBounds(islands);
        const collect = (mask, scale) => {
          const edges = [];
          visitVisibleFloatingMaskEdges({ x: 100, y: 100, w: 32, h: 32, angle: Math.PI / 7, mask }, 0, 0, scale,
            (x1, y1, x2, y2) => edges.push([x1, y1, x2, y2]));
          return edges;
        };
        const zoomedSolid = collect(solid, 2);
        const zoomedHole = collect(withHole, 2);
        const reducedSolid = collect(solid, 0.5);
        const reducedHole = collect(withHole, 0.5);
        const islandEdges = [];
        visitVisibleFloatingMaskEdges({ x: 100, y: 100, w: 40, h: 32, angle: Math.PI / 7, mask: islands }, 0, 0, 2,
          (x1, y1, x2, y2) => islandEdges.push([x1, y1, x2, y2]));
        const waitForCache = async cache => {
          const started = performance.now();
          while (!cache.ready && performance.now() - started < 5000) {
            await new Promise(resolve => requestAnimationFrame(resolve));
          }
          return cache.ready;
        };
        const floatingCache = getMaskOutlineCache(withHole, 1, 1, true);
        const floatingReady = await waitForCache(floatingCache);
        const normalCache = getMaskOutlineCache(withHole, 1, 1, false);
        const normalReady = await waitForCache(normalCache);
        const islandCache = getMaskOutlineCache(islands, 1, 1, true);
        const islandsReady = await waitForCache(islandCache);
        const probe = document.createElement('canvas').getContext('2d');
        probe.lineWidth = 0.5;
        return {
          zoomedSolidCount: zoomedSolid.length,
          zoomedSame: JSON.stringify(zoomedSolid) === JSON.stringify(zoomedHole),
          reducedSolidCount: reducedSolid.length,
          reducedSame: JSON.stringify(reducedSolid) === JSON.stringify(reducedHole),
          islandEdgeCount: islandEdges.length,
          floatingReady,
          floatingBuild: floatingCache.builder ? { rowsProcessed: floatingCache.rowsProcessed, segments: floatingCache.segments, done: floatingCache.builder.done } : null,
          pageVisibility: document.visibilityState,
          normalReady,
          islandsReady,
          floatingOuterVisible: probe.isPointInStroke(floatingCache.path, 0, 16),
          floatingHoleHidden: !probe.isPointInStroke(floatingCache.path, 8, 16),
          normalHoleVisible: probe.isPointInStroke(normalCache.path, 8, 16),
          firstIslandVisible: probe.isPointInStroke(islandCache.path, 1, 5),
          secondIslandVisible: probe.isPointInStroke(islandCache.path, 25, 25),
        };
      })()`);
      assert.ok(result.zoomedSolidCount > 0);
      assert.equal(result.zoomedSame, true);
      assert.ok(result.reducedSolidCount > 0);
      assert.equal(result.reducedSame, true);
      assert.equal(result.islandEdgeCount, 76);
      assert.equal(result.floatingReady, true, JSON.stringify(result));
      assert.equal(result.normalReady, true);
      assert.equal(result.islandsReady, true);
      assert.equal(result.floatingOuterVisible, true);
      assert.equal(result.floatingHoleHidden, true);
      assert.equal(result.normalHoleVisible, true);
      assert.equal(result.firstIslandVisible, true);
      assert.equal(result.secondIslandVisible, true);
    },
  },
  {
    freshPage: true,
    name: 'hovered buttons and clickable text use the exact #BFBFBF foreground color',
    run: async browser => {
      await browser.move('[data-tool=select]');
      const toolbar = await browser.evaluate(`(() => {
        const button = document.querySelector('[data-tool=select]');
        const icon = button.querySelector('.icon-image');
        return {
          hovered: button.matches(':hover'),
          color: getComputedStyle(button).color,
          iconFilter: getComputedStyle(icon).filter,
        };
      })()`);
      assert.equal(toolbar.hovered, true);
      assert.equal(toolbar.color, 'rgb(191, 191, 191)');
      assert.equal(toolbar.iconFilter, 'brightness(0) invert(0.75)');

      await browser.evaluate(`(() => {
        const panel = document.querySelector('#fontsPanel');
        panel.classList.add('open');
        const item = document.createElement('div');
        item.className = 'fontItem';
        item.textContent = 'Hover test font';
        panel.append(item);
      })()`);
      await browser.move('.fontItem');
      const fontItem = await browser.evaluate(`(() => {
        const item = document.querySelector('.fontItem');
        return { hovered: item.matches(':hover'), color: getComputedStyle(item).color };
      })()`);
      assert.equal(fontItem.hovered, true);
      assert.equal(fontItem.color, 'rgb(191, 191, 191)');

      await browser.move('#zoomDisplay');
      const zoom = await browser.evaluate(`(() => ({
        hovered: document.querySelector('#zoomDisplay').matches(':hover'),
        color: getComputedStyle(document.querySelector('#zoomDisplay')).color,
      }))()`);
      assert.equal(zoom.hovered, true);
      assert.equal(zoom.color, 'rgb(191, 191, 191)');

      await browser.evaluate(`(() => {
        document.querySelector('#layersPanel').classList.add('open');
        updateLayerList();
      })()`);
      await browser.move('.layerItem .name');
      const layerName = await browser.evaluate(`(() => {
        const name = document.querySelector('.layerItem .name');
        return { hovered: name.matches(':hover'), color: getComputedStyle(name).color };
      })()`);
      assert.equal(layerName.hovered, true);
      assert.equal(layerName.color, 'rgb(191, 191, 191)');

      await browser.move('.layerVisibilityToggle');
      const realButton = await browser.evaluate(`(() => {
        const button = document.querySelector('.layerVisibilityToggle');
        const icon = button.querySelector('.icon-image');
        return {
          hovered: button.matches(':hover'),
          color: getComputedStyle(button).color,
          iconFilter: getComputedStyle(icon).filter,
        };
      })()`);
      assert.equal(realButton.hovered, true);
      assert.equal(realButton.color, 'rgb(191, 191, 191)');
      assert.equal(realButton.iconFilter, 'brightness(0) invert(0.75)');
    },
  },
  {
    freshPage: true,
    name: 'palette swatch hover uses a black and white alternating pixel outline',
    run: async browser => {
      await browser.evaluate(`buildPalette(); document.querySelector('#palettePanel').classList.add('open');`);
      const selector = '#paletteRight .pBlock';
      await browser.move(selector);
      const result = await browser.evaluate(`(() => {
        const block = document.querySelector('${selector}');
        const outline = getComputedStyle(block);
        const border = getComputedStyle(block, '::after');
        return {
          hovered: block.matches(':hover'),
          outlineStyle: outline.outlineStyle,
          content: border.content,
          position: border.position,
          backgroundImage: border.backgroundImage,
          backgroundRepeat: border.backgroundRepeat,
        };
      })()`);
      assert.equal(result.hovered, true);
      assert.equal(result.outlineStyle, 'none');
      assert.equal(result.content, '""');
      assert.equal(result.position, 'absolute');
      assert.equal((result.backgroundImage.match(/repeating-linear-gradient/g) || []).length, 4);
      assert.match(result.backgroundImage, /rgb\(0, 0, 0\)/);
      assert.match(result.backgroundImage, /rgb\(255, 255, 255\)/);
      assert.ok(result.backgroundRepeat.split(',').every(value => value.trim() === 'no-repeat'));

      const hoverPoint = await browser.evaluate(`(() => {
        const block = document.querySelector('#paletteRight .pBlock[data-color-index="0"]');
        const rect = block.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      })()`);
      const initialTabStops = await browser.evaluate(`(() => ({
        count: document.querySelectorAll('#paletteRight .pBlock[tabindex="0"]').length,
        index: document.querySelector('#paletteRight .pBlock[tabindex="0"]')?.dataset.colorIndex,
        row: document.querySelector('#paletteRight .pBlock[tabindex="0"]')?.closest('.pRow')?.dataset.rowIndex,
      }))()`);
      assert.equal(initialTabStops.count, 1);
      assert.equal(initialTabStops.index, '0');
      assert.equal(initialTabStops.row, '0');
      await browser.evaluate(`(() => {
        document.querySelector('#paletteRight').classList.add('keyboard-navigation');
        document.querySelector('#paletteRight .pBlock[data-color-index="1"]').focus();
      })()`);
      await browser.press('ArrowRight');
      const keyboardBorder = await browser.evaluate(`(() => {
        const row = document.querySelector('#paletteRight .pRow');
        const hovered = row.querySelector('[data-color-index="0"]');
        const active = document.activeElement;
        return {
          activeIndex: active.dataset.colorIndex,
          activeFocusVisible: active.matches(':focus-visible'),
          activeOutlineStyle: getComputedStyle(active).outlineStyle,
          activeOutlineWidth: getComputedStyle(active).outlineWidth,
          activeBorder: getComputedStyle(active, '::after').display,
          hoveredBorder: getComputedStyle(hovered, '::after').display,
          keyboardMode: document.querySelector('#paletteRight').classList.contains('keyboard-navigation'),
          tabStopCount: document.querySelectorAll('#paletteRight .pBlock[tabindex="0"]').length,
          tabStopIndex: document.querySelector('#paletteRight .pBlock[tabindex="0"]')?.dataset.colorIndex,
        };
      })()`);
      assert.equal(keyboardBorder.activeIndex, '2');
      assert.equal(keyboardBorder.activeFocusVisible, true);
      assert.equal(keyboardBorder.activeOutlineStyle, 'none');
      assert.equal(keyboardBorder.activeBorder, 'block');
      assert.notEqual(keyboardBorder.activeBorder, 'none');
      assert.equal(keyboardBorder.hoveredBorder, 'none');
      assert.equal(keyboardBorder.keyboardMode, true);
      assert.equal(keyboardBorder.tabStopCount, 1);
      assert.equal(keyboardBorder.tabStopIndex, '2');
      await browser.press('Tab');
      const tabLeavesPalette = await browser.evaluate(`!document.activeElement?.matches?.('.pBlock[data-color-option]')`);
      assert.equal(tabLeavesPalette, true);
      await browser.mouseMove(hoverPoint.x + 1, hoverPoint.y + 1);
      const pointerBorder = await browser.evaluate(`(() => ({
        hoveredBorder: getComputedStyle(document.querySelector('#paletteRight .pBlock[data-color-index="0"]'), '::after').display,
        keyboardMode: document.querySelector('#paletteRight').classList.contains('keyboard-navigation'),
      }))()`);
      assert.notEqual(pointerBorder.hoveredBorder, 'none');
      assert.equal(pointerBorder.keyboardMode, false);

      const scrollState = await browser.evaluate(`(() => {
        const right = document.querySelector('#paletteRight');
        const previousMultiplier = state.multiplier;
        state.multiplier = 32;
        buildPalette();
        right.style.width = '48px';
        right.style.flex = '0 0 48px';
        const rows = [...right.querySelectorAll('.pRow')];
        const focused = rows[6].querySelector('[data-color-index="0"]');
        focused.focus({ preventScroll: true });
        window.__paletteFocusedBlock = focused;
        right.scrollLeft = 100;
        return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve({
          previousMultiplier,
          activePreserved: document.activeElement === focused,
          connected: focused.isConnected,
          scrollLeft: right.scrollLeft,
        }))));
      })()`);
      assert.equal(scrollState.activePreserved, true);
      assert.equal(scrollState.connected, true);
      assert.equal(scrollState.scrollLeft, 100);
      const rebuildState = await browser.evaluate(`(() => {
        const right = document.querySelector('#paletteRight');
        const previous = window.__paletteFocusedBlock;
        const rowIndex = [...right.querySelectorAll('.pRow')].indexOf(previous.closest('.pRow'));
        const colorIndex = previous.dataset.colorIndex;
        const mutations = [];
        const observer = new MutationObserver(records => mutations.push(...records));
        observer.observe(right, { childList: true, subtree: true });
        renderPaletteViewport();
        return new Promise(resolve => requestAnimationFrame(() => {
          observer.disconnect();
          resolve({
            noOpMutations: mutations.length,
            activePreserved: document.activeElement === previous,
            rowIndex,
            colorIndex,
          });
        }));
      })()`);
      assert.equal(rebuildState.noOpMutations, 0);
      assert.equal(rebuildState.activePreserved, true);
      await browser.evaluate(`(() => {
        const oldMultiplier = ${JSON.stringify(scrollState.previousMultiplier)};
        state.multiplier = oldMultiplier;
        buildPalette();
        document.activeElement?.blur?.();
        document.querySelector('#paletteRight').classList.remove('keyboard-navigation');
      })()`);
    },
  },
  {
    name: 'layer visibility SVG icons render and hover changes only the icon state without adding a button backdrop',
    run: async browser => {
      await browser.evaluate(`initCanvas(24, 18, '000000FF'); updateLayerList();`);
      const layersOpen = await browser.evaluate(`document.querySelector('#layersPanel').classList.contains('open')`);
      if (!layersOpen) await browser.click('[data-act="toggleLayers"]');
      const selector = '[data-layer-visibility="0"]';
      await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
      const normal = await browser.evaluate(`(() => {
        const button = document.querySelector('${selector}');
        const image = button.querySelector('img.icon-image');
        const buttonStyle = getComputedStyle(button);
        const imageStyle = getComputedStyle(image);
        return {
          icon: button.querySelector('[data-icon]').dataset.icon,
          loaded: image.complete && image.naturalWidth > 0,
          filter: imageStyle.filter,
          background: buttonStyle.backgroundColor,
          backgroundImage: buttonStyle.backgroundImage,
          shadow: buttonStyle.boxShadow,
        };
      })()`);
      assert.equal(normal.icon, 'check_box');
      assert.equal(normal.loaded, true);
      await browser.move(selector);
      const hovered = await browser.evaluate(`(() => {
        const button = document.querySelector('${selector}');
        const image = button.querySelector('img.icon-image');
        const buttonStyle = getComputedStyle(button);
        return {
          filter: getComputedStyle(image).filter,
          background: buttonStyle.backgroundColor,
          backgroundImage: buttonStyle.backgroundImage,
          shadow: buttonStyle.boxShadow,
          color: buttonStyle.color,
          hovered: button.matches(':hover'),
        };
      })()`);
      assert.equal(hovered.hovered, true);
      assert.notEqual(hovered.filter, normal.filter);
      assert.equal(hovered.background, normal.background);
      assert.equal(hovered.backgroundImage, 'none');
      assert.equal(hovered.shadow, 'none');
      assert.notEqual(hovered.color, 'rgb(255, 255, 255)');
    },
  },
  {
    name: 'layer virtualization keeps a large layer stack operable without creating every row in the DOM',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(8, 8, '00000000');
        document.querySelector('#layersPanel').classList.add('open');
        for (let index = 0; index < 180; index++) layerAction('add');
        const list = document.querySelector('#layerList');
        const initialRows = list.querySelectorAll('.layerItem').length;
        const initialTop = list.querySelector('.layerItem')?.dataset.layerIndex;
        list.scrollTop = list.scrollHeight;
        list.dispatchEvent(new Event('scroll'));
        return new Promise(resolve => requestAnimationFrame(() => resolve({
          layerCount: state.layers.length,
          activeLayerIndex: state.activeLayerIndex,
          initialRows,
          renderedRows: list.querySelectorAll('.layerItem').length,
          initialTop,
          bottomContainsFirstLayer: [...list.querySelectorAll('.layerItem')].some(row => row.dataset.layerIndex === '0'),
          scrollHeight: list.scrollHeight,
          historyLength: state.history.length,
          historyCanvasRecordCount: [...historyCanvasIndex.values()].reduce((total, records) => total + records.length, 0),
        })));
      })()`);
      assert.equal(result.layerCount, 181);
      assert.equal(result.activeLayerIndex, 180);
      assert.ok(result.initialRows < result.layerCount);
      assert.ok(result.renderedRows < 40);
      assert.ok(result.bottomContainsFirstLayer);
      assert.ok(result.scrollHeight > 1000);
    },
  },
  {
    name: 'full-document composition preserves compact base-color storage and sparse exceptions',
    run: async browser => {
      const large = await browser.evaluate(`(() => {
        const source = createLayerSurface(1000000, 1000000);
        const target = createLayerSurface(1000000, 1000000);
        source.setBaseColor([34, 68, 102, 255], false);
        target.getContext('2d').drawImage(source, 0, 0);
        return {
          baseColor: target.baseColor,
          tileCount: target.tiles.size,
          pixel: [...target.getContext('2d').getImageData(999999, 999999, 1, 1).data],
        };
      })()`);
      assert.deepEqual(large.baseColor, [34, 68, 102, 255]);
      assert.equal(large.tileCount, 0);
      assert.deepEqual(large.pixel, [34, 68, 102, 255]);

      const merged = await browser.evaluate(`(() => {
        const source = createLayerSurface(768, 256);
        const target = createLayerSurface(768, 256);
        source.setBaseColor([200, 100, 50, 128], false);
        source.setSolidTile(0, 0, [0, 0, 0, 0], false);
        source.setSolidTile(1, 0, [30, 220, 40, 255], false);
        target.setBaseColor([10, 20, 30, 255], false);
        target.setSolidTile(0, 0, [100, 10, 200, 255], false);
        target.getContext('2d').drawImage(source, 0, 0);
        const actual = target.toCanvas();
        const expectedSource = document.createElement('canvas');
        expectedSource.width = 768;
        expectedSource.height = 256;
        const sourceContext = expectedSource.getContext('2d');
        sourceContext.fillStyle = 'rgba(200, 100, 50, 0.5019607843137255)';
        sourceContext.fillRect(0, 0, 768, 256);
        sourceContext.clearRect(0, 0, 256, 256);
        sourceContext.fillStyle = 'rgb(30, 220, 40)';
        sourceContext.fillRect(256, 0, 256, 256);
        const expectedTarget = document.createElement('canvas');
        expectedTarget.width = 768;
        expectedTarget.height = 256;
        const targetContext = expectedTarget.getContext('2d');
        targetContext.fillStyle = 'rgb(10, 20, 30)';
        targetContext.fillRect(0, 0, 768, 256);
        targetContext.fillStyle = 'rgb(100, 10, 200)';
        targetContext.fillRect(0, 0, 256, 256);
        targetContext.drawImage(expectedSource, 0, 0);
        const actualData = actual.getContext('2d').getImageData(0, 0, 768, 256).data;
        const expectedData = expectedTarget.getContext('2d').getImageData(0, 0, 768, 256).data;
        let differentChannels = 0;
        for (let index = 0; index < actualData.length; index++) if (actualData[index] !== expectedData[index]) differentChannels++;
        return {
          baseColor: target.baseColor,
          tileCount: target.tiles.size,
          differentChannels,
        };
      })()`);
      assert.deepEqual(merged.baseColor, [105, 60, 40, 255]);
      assert.equal(merged.tileCount, 2);
      assert.equal(merged.differentChannels, 0);
    },
  },
  {
    name: 'uniform-base layer composition remains pixel-identical with mixed sparse tile overrides',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const source = createLayerSurface(1024, 256);
        const target = createLayerSurface(1024, 256);
        source.setBaseColor([191, 245, 145, 131], false);
        source.setSolidTile(0, 0, [0, 0, 0, 0], false);
        source.setSolidTile(1, 0, [17, 83, 149, 1], false);
        source.getContext('2d').fillStyle = 'rgba(240, 40, 90, 0.37)';
        source.getContext('2d').fillRect(520, 20, 7, 9);
        target.setBaseColor([185, 192, 145, 8], false);
        target.setSolidTile(0, 0, [42, 89, 170, 131], false);
        target.getContext('2d').fillStyle = 'rgba(7, 207, 113, 0.61)';
        target.getContext('2d').fillRect(270, 14, 13, 17);
        const expected = target.toCanvas();
        const expectedContext = expected.getContext('2d');
        expectedContext.drawImage(source.toCanvas(), 0, 0);
        target.getContext('2d').drawImage(source, 0, 0);
        const actual = target.toCanvas();
        const actualData = actual.getContext('2d').getImageData(0, 0, 1024, 256).data;
        const expectedData = expectedContext.getImageData(0, 0, 1024, 256).data;
        let differentChannels = 0;
        for (let index = 0; index < actualData.length; index++) if (actualData[index] !== expectedData[index]) differentChannels++;
        const basePixel = Array.from(expectedContext.getImageData(800, 200, 1, 1).data);
        return {
          differentChannels,
          baseColor: target.baseColor,
          expectedBaseColor: basePixel,
          tileCount: target.tiles.size,
        };
      })()`);
      assert.equal(result.differentChannels, 0);
      assert.deepEqual(result.baseColor, result.expectedBaseColor);
      assert.ok(result.tileCount <= 4);
    },
  },
  {
    name: 'solid-color composition matches native Canvas channel rounding for translucent colors',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const samples = [
          [[191, 245, 145, 131], [185, 192, 145, 8]],
          [[17, 83, 149, 1], [201, 43, 77, 127]],
          [[239, 7, 211, 63], [18, 199, 91, 17]],
          [[1, 254, 127, 128], null],
          [[255, 0, 127, 0], [42, 89, 170, 131]],
          [[3, 6, 9, 244], [240, 120, 60, 1]],
        ];
        let seed = 0x6d2b79f5;
        const nextByte = () => {
          seed = (Math.imul(seed ^ (seed >>> 15), 1 | seed) + 0x6d2b79f5) | 0;
          seed ^= seed + Math.imul(seed ^ (seed >>> 7), 61 | seed);
          return (seed ^ (seed >>> 14)) & 255;
        };
        for (let index = 0; index < 256; index++) {
          samples.push([
            [nextByte(), nextByte(), nextByte(), nextByte()],
            index % 7 === 0 ? null : [nextByte(), nextByte(), nextByte(), nextByte()],
          ]);
        }
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        const mismatches = [];
        for (const [source, destination] of samples) {
          context.clearRect(0, 0, 1, 1);
          if (destination?.[3]) {
            context.fillStyle = layerColorCss(destination);
            context.fillRect(0, 0, 1, 1);
          }
          context.fillStyle = layerColorCss(source);
          context.fillRect(0, 0, 1, 1);
          const expected = Array.from(context.getImageData(0, 0, 1, 1).data);
          const actual = compositeSolidColors(source, destination);
          if (JSON.stringify(actual) !== JSON.stringify(expected[3] ? expected : null)) mismatches.push({ source, destination, actual, expected });
        }
        return mismatches;
      })()`);
      assert.deepEqual(result, []);
    },
  },
  {
    name: 'drawing queue simplification preserves endpoints and sharp corners within subpixel tolerance',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const straight = Array.from({ length: 4096 }, (_, index) => ({ x: index + 1, y: (index + 1) * 2 }));
        const simplifiedStraight = simplifyDrawingPolyline(straight, { x: 0, y: 0 }, 0.125);
        const corner = [];
        for (let index = 1; index <= 1000; index++) corner.push({ x: index, y: 0 });
        for (let index = 1; index <= 1000; index++) corner.push({ x: 1000, y: index });
        const simplifiedCorner = simplifyDrawingPolyline(corner, { x: 0, y: 0 }, 0.125);
        const arc = Array.from({ length: 1024 }, (_, index) => {
          const angle = index / 1023 * Math.PI * 1.5;
          return { x: Math.cos(angle) * 100, y: Math.sin(angle) * 100 };
        });
        const simplifiedArc = simplifyDrawingPolyline(arc, { x: 100, y: 0 }, 0.125);
        const maximumDeviation = Math.max(...arc.map(point => {
          let nearest = Infinity;
          let start = { x: 100, y: 0 };
          for (const end of simplifiedArc) {
            nearest = Math.min(nearest, Math.sqrt(drawingPointSegmentDistanceSquared(point, start, end)));
            start = end;
          }
          return nearest;
        }));
        const pending = {
          queue: straight,
          queueIndex: 0,
          lastX: 0,
          lastY: 0,
          nextQueueCompactionAt: 1024,
        };
        compactDrawingQueue(pending);
        return {
          straightLength: simplifiedStraight.length,
          straightEnd: simplifiedStraight.at(-1),
          corner: simplifiedCorner,
          arcLength: simplifiedArc.length,
          maximumDeviation,
          compactedLength: pending.queue.length,
          nextThreshold: pending.nextQueueCompactionAt,
        };
      })()`);
      assert.equal(result.straightLength, 1);
      assert.deepEqual(result.straightEnd, { x: 4096, y: 8192 });
      assert.deepEqual(result.corner, [{ x: 1000, y: 0 }, { x: 1000, y: 1000 }]);
      assert.ok(result.arcLength > 2);
      assert.ok(result.maximumDeviation <= 0.126);
      assert.ok(result.compactedLength < 10);
      assert.equal(result.nextThreshold, 1024);
    },
  },
  {
    name: 'merge-visible-layers composites visible pixels and preserves hidden layers',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(12, 10, '00000000');
        const background = activeLayer();
        background.name = 'Background';
        background.canvas.getContext('2d').fillStyle = 'rgb(220, 20, 20)';
        background.canvas.getContext('2d').fillRect(1, 1, 1, 1);
        layerAction('add');
        const hidden = activeLayer();
        hidden.name = 'Hidden';
        hidden.canvas.getContext('2d').fillStyle = 'rgb(20, 220, 20)';
        hidden.canvas.getContext('2d').fillRect(2, 2, 1, 1);
        hidden.visible = false;
        layerAction('add');
        const top = activeLayer();
        top.name = 'Top';
        top.canvas.getContext('2d').fillStyle = 'rgb(20, 20, 220)';
        top.canvas.getContext('2d').fillRect(3, 3, 1, 1);
        const before = state.layers.length;
        layerAction('stack');
        const merged = state.layers.find(layer => layer.name === 'Merged visible');
        const mergedContext = merged.canvas.getContext('2d');
        const backgroundPixel = Array.from(mergedContext.getImageData(1, 1, 1, 1).data);
        const hiddenPixel = Array.from(mergedContext.getImageData(2, 2, 1, 1).data);
        const topPixel = Array.from(mergedContext.getImageData(3, 3, 1, 1).data);
        return {
          before,
          after: state.layers.length,
          names: state.layers.map(layer => layer.name),
          hiddenStillHidden: state.layers.some(layer => layer.name === 'Hidden' && !layer.visible),
          backgroundPixel,
          hiddenPixel,
          topPixel,
          historyIndex: state.historyIndex,
        };
      })()`);
      assert.equal(result.before, 3);
      assert.equal(result.after, 2);
      assert.deepEqual(result.names, ['Hidden', 'Merged visible']);
      assert.equal(result.hiddenStillHidden, true);
      assert.deepEqual(result.backgroundPixel, [220, 20, 20, 255]);
      assert.deepEqual(result.hiddenPixel, [0, 0, 0, 0]);
      assert.deepEqual(result.topPixel, [20, 20, 220, 255]);
      assert.ok(result.historyIndex > 0);

      await browser.evaluate('undo()');
      assert.equal(await browser.evaluate('state.layers.length'), 3);
      await browser.evaluate('redo()');
      assert.equal(await browser.evaluate('state.layers.length'), 2);
    },
  },
  {
    freshPage: true,
    name: 'outside-start selection begins at the closest edge or corner and commits on the real pointer event path',
    run: async browser => {
      const cases = [
        { name: 'top-left corner', down: [-25, -20], move: [40, 35], expected: [0, 0, 40, 35] },
        { name: 'top-right corner', down: [185, -20], move: [120, 35], expected: [120, 0, 40, 35] },
        { name: 'bottom-left corner', down: [-25, 140], move: [40, 85], expected: [0, 85, 40, 35] },
        { name: 'bottom-right corner', down: [185, 140], move: [120, 85], expected: [120, 85, 40, 35] },
        { name: 'left edge', down: [-30, 50], move: [20, 55], expected: [0, 50, 20, 5] },
        { name: 'right edge', down: [190, 50], move: [120, 55], expected: [120, 50, 40, 5] },
        { name: 'top edge', down: [65, -30], move: [70, 20], expected: [65, 0, 5, 20] },
        { name: 'bottom edge', down: [65, 150], move: [70, 85], expected: [65, 85, 5, 35] },
      ];

      for (let index = 0; index < cases.length; index++) {
        const item = cases[index];
        const result = await browser.evaluate(`(() => {
          initCanvas(160, 120, '000000FF');
          state.gridEnabled = false;
          state.gridSize = 1;
          state.view = { x: 240, y: 180, scale: 1 };
          setTool('select');
          state.selection = null;
          renderBase();
          const rect = getDocumentClientRect();
          if (!rect) throw new Error('No document rectangle in browser.');
          const downX = rect.documentBounds.left + (${item.down[0]});
          const downY = rect.documentBounds.top + (${item.down[1]});
          const moveX = rect.documentBounds.left + (${item.move[0]});
          const moveY = rect.documentBounds.top + (${item.move[1]});
          __sendPointer(viewCanvas, 'pointerdown', downX, downY, ${100 + index});
          const pendingAfterDown = !!pendingSelectionStart;
          __sendPointer(document, 'pointermove', moveX, moveY, ${100 + index});
          const startedAfterMove = !!selecting;
          __sendPointer(document, 'pointerup', moveX, moveY, ${100 + index});
          const selection = state.selection;
          return {
            pendingAfterDown,
            startedAfterMove,
            selection: selection ? [selection.x, selection.y, selection.w, selection.h] : null,
            docWidth: state.canvasW,
            docHeight: state.canvasH,
          };
        })()`);
        assert.equal(result.pendingAfterDown, true, `${item.name}: pointerdown outside document must wait`);
        assert.equal(result.startedAfterMove, true, `${item.name}: entering document must start selection`);
        assert.deepEqual(result.selection, item.expected, `${item.name}: selection must anchor to the exact nearest edge/corner`);
      }

      await browser.send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 820, deviceScaleFactor: 2, mobile: false });
      const highDensity = await browser.evaluate(`(() => {
        initCanvas(160, 120, '000000FF');
          state.gridEnabled = false;
          state.gridSize = 1;
        state.view = { x: 240.375, y: 180.625, scale: 0.37 };
        setTool('select');
        state.selection = null;
        renderBase();
        const bounds = getDocumentClientRect().documentBounds;
        const downX = bounds.left - 25;
        const downY = bounds.top - 20;
        const moveX = bounds.left + 40;
        const moveY = bounds.top + 35;
        __sendPointer(viewCanvas, 'pointerdown', downX, downY, 899);
        __sendPointer(document, 'pointermove', moveX, moveY, 899);
        __sendPointer(document, 'pointerup', moveX, moveY, 899);
        return { dpr: devicePixelRatio, selection: state.selection ? [state.selection.x, state.selection.y, state.selection.w, state.selection.h] : null };
      })()`);
      assert.equal(highDensity.dpr, 2);
      assert.deepEqual(highDensity.selection, [0, 0, 110, 96]);
      await browser.send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 820, deviceScaleFactor: 1, mobile: false });
    },
  },
  {
    name: 'selection replace, add, subtract, intersect and invert produce exact pixel sets',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(10, 8, '000000FF');
        const selected = (selection, x, y) => {
          if (!selection) return false;
          if (selection.type === 'rect') return x >= selection.x && y >= selection.y && x < selection.x + selection.w && y < selection.y + selection.h;
          return maskHas(selection, y * selection.w + x);
        };
        const run = (base, mode, preview) => {
          state.selection = base;
          finalizeSelection({ mode, base, preview: { type: 'rect', ...preview } });
          const selection = state.selection;
          const pixels = [];
          for (let y = 0; y < state.canvasH; y++) for (let x = 0; x < state.canvasW; x++) {
            if (selected(selection, x, y)) pixels.push(y * state.canvasW + x);
          }
          return { count: selection?.count ?? (selection ? selection.w * selection.h : 0), pixels, type: selection?.type ?? null };
        };
        const base = { type: 'rect', x: 1, y: 1, w: 3, h: 2 };
        const preview = { x: 3, y: 2, w: 2, h: 2 };
        const add = run(base, 'add', preview);
        const subtract = run(base, 'subtract', preview);
        const invert = run(base, 'invert', preview);
        const intersect = run(base, 'intersect', preview);
        const mask = createPackedMask(10, 8);
        for (const index of [11, 12, 13, 21, 22, 23, 31]) maskSetRange(mask, index, (index) + 1, true);
        mask.count = 7;
        mask.bounds = { x: 1, y: 1, w: 3, h: 3 };
        const maskIntersect = run({ type: 'mask', ...mask }, 'intersect', { x: 2, y: 1, w: 2, h: 2 });
        return { add, subtract, invert, intersect, maskIntersect };
      })()`);

      const rectangle = (x, y, w, h) => {
        const pixels = [];
        for (let row = y; row < y + h; row++) for (let column = x; column < x + w; column++) pixels.push(row * 10 + column);
        return pixels;
      };
      const union = [...new Set([...rectangle(1, 1, 3, 2), ...rectangle(3, 2, 2, 2)])].sort((a, b) => a - b);
      const difference = rectangle(1, 1, 3, 2).filter(index => !rectangle(3, 2, 2, 2).includes(index));
      const xor = [...new Set([...rectangle(1, 1, 3, 2), ...rectangle(3, 2, 2, 2)])]
        .filter(index => !(rectangle(1, 1, 3, 2).includes(index) && rectangle(3, 2, 2, 2).includes(index)))
        .sort((a, b) => a - b);
      assert.deepEqual(result.add.pixels, union);
      assert.deepEqual(result.subtract.pixels, difference);
      assert.deepEqual(result.invert.pixels, xor);
      assert.deepEqual(result.intersect.pixels, [23]);
      assert.deepEqual(result.maskIntersect.pixels, [12, 13, 22, 23]);
    },
  },
  {
    freshPage: true,
    name: 'rectangular Subtract and Intersect without a base remain empty and preserve the redo branch',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(80, 60, '00000000');
        const futureSelection = { type: 'rect', x: 4, y: 5, w: 12, h: 9 };
        state.selection = futureSelection;
        pushHistory();
        undo();
        const branch = {
          history: state.history,
          index: state.historyIndex,
          length: state.history.length,
          future: state.history[state.historyIndex + 1],
        };
        const apply = (mode, preview) => {
          finalizeSelection({ mode, base: null, preview: { type: 'rect', ...preview } });
          return {
            selection: state.selection,
            historySame: state.history === branch.history,
            index: state.historyIndex,
            length: state.history.length,
            futureSame: state.history[state.historyIndex + 1] === branch.future,
          };
        };
        const subtractClick = apply('subtract', { x: 10, y: 10, w: 0, h: 0 });
        const subtractDrag = apply('subtract', { x: 10, y: 10, w: 18, h: 14 });
        const intersectClick = apply('intersect', { x: 12, y: 12, w: 0, h: 0 });
        const intersectDrag = apply('intersect', { x: 12, y: 12, w: 16, h: 12 });
        const branchPreserved = [subtractClick, subtractDrag, intersectClick, intersectDrag].every(item =>
          item.selection === null && item.historySame && item.index === branch.index &&
          item.length === branch.length && item.futureSame);
        return {
          branchPreserved,
          subtractClick,
          subtractDrag,
          intersectClick,
          intersectDrag,
          redoAvailable: state.historyIndex < state.history.length - 1,
        };
      })()`);
      assert.equal(result.branchPreserved, true,
        'Subtracting from or intersecting an empty selection must be a true no-op for click and drag.');
      assert.equal(result.redoAvailable, true, 'No-op selection combinations must not discard the redo branch.');
      for (const gesture of [result.subtractClick, result.subtractDrag, result.intersectClick, result.intersectDrag]) {
        assert.equal(gesture.selection, null);
      }
    },
  },
  {
    freshPage: true,
    name: 'rectangular Add and Invert without a base create the incoming selection',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(80, 60, '00000000');
        const preview = { type: 'rect', x: 10, y: 12, w: 18, h: 14 };
        const apply = mode => {
          state.selection = null;
          finalizeSelection({ mode, base: null, preview: { ...preview } });
          return state.selection ? [state.selection.x, state.selection.y, state.selection.w, state.selection.h] : null;
        };
        return { add: apply('add'), invert: apply('invert'), replace: apply('replace') };
      })()`);
      assert.deepEqual(result.add, [10, 12, 18, 14]);
      assert.deepEqual(result.invert, [10, 12, 18, 14]);
      assert.deepEqual(result.replace, [10, 12, 18, 14]);
    },
  },
  {
    freshPage: true,
    name: 'rectangular and mask Add/Subtract no-ops preserve selection identity and do not create history',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(128, 96, '00000000');
        const originalRender = renderOverlay;
        const originalUpdate = updateInfo;
        const originalHistory = pushHistory;
        let historyCalls = 0;
        window.renderOverlay = () => {};
        window.updateInfo = () => {};
        window.pushHistory = () => { historyCalls++; };
        try {
          const rect = { type: 'rect', x: 10, y: 10, w: 40, h: 30 };
          state.selection = rect;
          finalizeSelection({ mode: 'add', base: rect, preview: { type: 'rect', x: 15, y: 15, w: 5, h: 5 } });
          const containedAddPreserved = state.selection === rect;
          finalizeSelection({ mode: 'subtract', base: rect, preview: { type: 'rect', x: 70, y: 60, w: 8, h: 8 } });
          const disjointSubtractPreserved = state.selection === rect;
          finalizeSelection({ mode: 'add', base: rect, preview: { type: 'rect', x: 200, y: 200, w: 8, h: 8 } });
          const clippedEmptyAddPreserved = state.selection === rect;

          const mask = createPackedMask(128, 96);
          maskSetRect(mask, 10, 10, 40, 30);
          mask.count = 40 * 30;
          mask.bounds = { x: 10, y: 10, w: 40, h: 30 };
          const maskSelection = { type: 'mask', ...mask };
          state.selection = maskSelection;
          finalizeSelection({ mode: 'add', base: maskSelection, preview: { type: 'rect', x: 12, y: 12, w: 4, h: 4 } });
          const maskContainedAddPreserved = state.selection === maskSelection;
          finalizeSelection({ mode: 'subtract', base: maskSelection, preview: { type: 'rect', x: 70, y: 60, w: 8, h: 8 } });
          const maskDisjointSubtractPreserved = state.selection === maskSelection;

          state.selection = rect;
          finalizeSelection({ mode: 'subtract', base: rect, preview: { type: 'rect', x: 5, y: 5, w: 60, h: 50 } });
          const coveringSubtractEmpty = state.selection?.type === 'mask' && state.selection.count === 0 && !isInSelection(10, 10);

          state.selection = rect;
          finalizeSelection({ mode: 'add', base: rect, preview: { type: 'rect', x: 5, y: 5, w: 60, h: 50 } });
          const containingAddKeptRectangle = state.selection?.type === 'rect' &&
            state.selection.x === 5 && state.selection.y === 5 && state.selection.w === 60 && state.selection.h === 50;
          return {
            containedAddPreserved,
            disjointSubtractPreserved,
            clippedEmptyAddPreserved,
            maskContainedAddPreserved,
            maskDisjointSubtractPreserved,
            coveringSubtractEmpty,
            containingAddKeptRectangle,
            historyCalls,
          };
        } finally {
          window.renderOverlay = originalRender;
          window.updateInfo = originalUpdate;
          window.pushHistory = originalHistory;
        }
      })()`);
      assert.equal(result.containedAddPreserved, true);
      assert.equal(result.disjointSubtractPreserved, true);
      assert.equal(result.clippedEmptyAddPreserved, true);
      assert.equal(result.maskContainedAddPreserved, true);
      assert.equal(result.maskDisjointSubtractPreserved, true);
      assert.equal(result.coveringSubtractEmpty, true);
      assert.equal(result.containingAddKeptRectangle, true,
        'a rectangle containing the base should remain a rectangle instead of materializing a mask');
      assert.equal(result.historyCalls, 2,
        'only the actual full-coverage subtraction and rectangle-expanding addition should create history');
    },
  },
  {
    freshPage: true,
    name: 'selection intersection that contains existing bounds preserves the original selection without scanning',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(10000, 10000, '00000000');
        const originalSpan = forEachMaskRowSpan;
        const originalRender = renderOverlay;
        const originalUpdate = updateInfo;
        const originalHistory = pushHistory;
        let rowCalls = 0;
        let historyCalls = 0;
        window.forEachMaskRowSpan = (...args) => {
          rowCalls++;
          return originalSpan(...args);
        };
        window.renderOverlay = () => {};
        window.updateInfo = () => {};
        window.pushHistory = () => { historyCalls++; };
        try {
          const mask = createPackedMask(10000, 10000);
          mask.full = true;
          mask.tiles.set('10:10', false);
          mask.count = 100000000 - 65536;
          mask.bounds = null;
          const maskSelection = { type: 'mask', ...mask };
          state.selection = maskSelection;
          finalizeSelection({
            mode: 'intersect',
            base: maskSelection,
            preview: { type: 'rect', x: -20, y: -20, w: 10040, h: 10040 },
          });
          const maskPreserved = state.selection === maskSelection;
          const rectSelection = { type: 'rect', x: 10, y: 20, w: 30, h: 40 };
          state.selection = rectSelection;
          finalizeSelection({
            mode: 'intersect',
            base: rectSelection,
            preview: { type: 'rect', x: 0, y: 0, w: 100, h: 100 },
          });
          return {
            maskPreserved,
            rectPreserved: state.selection === rectSelection,
            rowCalls,
            historyCalls,
          };
        } finally {
          window.forEachMaskRowSpan = originalSpan;
          window.renderOverlay = originalRender;
          window.updateInfo = originalUpdate;
          window.pushHistory = originalHistory;
        }
      })()`);
      assert.equal(result.maskPreserved, true);
      assert.equal(result.rectPreserved, true);
      assert.equal(result.rowCalls, 0);
      assert.equal(result.historyCalls, 0);
    },
  },
  {
    freshPage: true,
    name: 'intersecting sparse full masks subtracts only intersecting tile exclusions for either output polarity',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(10000, 10000, '00000000');
        const originalSpan = forEachMaskRowSpan;
        const originalRender = renderOverlay;
        const originalUpdate = updateInfo;
        const originalHistory = pushHistory;
        let rowCalls = 0;
        let historyCalls = 0;
        window.forEachMaskRowSpan = (...args) => {
          rowCalls++;
          throw new Error('Sparse full-mask intersection must not enumerate document rows.');
        };
        window.renderOverlay = () => {};
        window.updateInfo = () => {};
        window.pushHistory = () => { historyCalls++; };
        const makeBase = () => {
          const mask = createPackedMask(10000, 10000);
          mask.full = true;
          mask.tiles.set('4:4', false);
          const partial = new Uint8Array(8192);
          partial.fill(255);
          const holeIndex = 20 * 256 + 10;
          partial[holeIndex >>> 3] &= ~(1 << (holeIndex & 7));
          mask.tiles.set('6:6', partial);
          mask.tiles.set('35:31', false);
          mask.count = 100000000 - 65536 - 1 - 29960;
          mask.bounds = null;
          return { type: 'mask', ...mask };
        };
        const inspect = (base, rectangle) => {
          state.selection = base;
          finalizeSelection({ mode: 'intersect', base, preview: { type: 'rect', ...rectangle } });
          const selection = state.selection;
          return {
            count: selection?.count,
            bounds: selection ? getMaskBounds(selection) : null,
            sparse: selection?.sparse === true,
            full: selection?.full === true,
            inside: maskHasAt(selection, 100, 150),
            fullTileHole: maskHasAt(selection, 1100, 1100),
            partialTileHole: maskHasAt(selection, 1546, 1556),
            partialTileSelectedNeighbor: maskHasAt(selection, 1547, 1556),
            clippedTileHole: maskHasAt(selection, 9000, 8000),
            outside: maskHasAt(selection, rectangle.x + rectangle.w, rectangle.y + 10),
          };
        };
        try {
          const mostlyFull = inspect(makeBase(), { x: 100, y: 150, w: 9000, h: 8000 });
          const partial = inspect(makeBase(), { x: 100, y: 150, w: 6000, h: 6000 });
          return { mostlyFull, partial, rowCalls, historyCalls };
        } finally {
          window.forEachMaskRowSpan = originalSpan;
          window.renderOverlay = originalRender;
          window.updateInfo = originalUpdate;
          window.pushHistory = originalHistory;
        }
      })()`);
      assert.deepEqual(result.mostlyFull, {
        count: 71904503,
        bounds: { x: 100, y: 150, w: 9000, h: 8000 },
        sparse: true,
        full: true,
        inside: true,
        fullTileHole: false,
        partialTileHole: false,
        partialTileSelectedNeighbor: true,
        clippedTileHole: false,
        outside: false,
      });
      assert.deepEqual(result.partial, {
        count: 35934463,
        bounds: { x: 100, y: 150, w: 6000, h: 6000 },
        sparse: true,
        full: false,
        inside: true,
        fullTileHole: false,
        partialTileHole: false,
        partialTileSelectedNeighbor: true,
        clippedTileHole: false,
        outside: false,
      });
      assert.equal(result.rowCalls, 0);
      assert.equal(result.historyCalls, 2);
    },
  },
  {
    freshPage: true,
    name: 'sparse full-mask intersection looks up only rectangle tiles when exclusions are more numerous',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(100000, 100000, '00000000');
        class LookupOnlyMap extends Map {
          constructor() { super(); this.lookups = 0; }
          get(key) { this.lookups++; return super.get(key); }
          [Symbol.iterator]() { throw new Error('The small rectangle path must not enumerate sparse exclusions.'); }
        }
        const tiles = new LookupOnlyMap();
        for (let ty = 0; ty < 100; ty++) {
          for (let tx = 0; tx < 100; tx++) {
            if (tx === 200 || ty === 200) continue;
            tiles.set(tx + ':' + ty, false);
          }
        }
        const partial = new Uint8Array(8192);
        partial.fill(255);
        const holeIndex = 23 * 256 + 17;
        partial[holeIndex >>> 3] &= ~(1 << (holeIndex & 7));
        tiles.set('200:200', partial);
        const baseMask = {
          sparse: true,
          full: true,
          tiles,
          packed: true,
          w: 100000,
          h: 100000,
          count: 10000000000 - 10000 * 65536 - 1,
          bounds: { x: 0, y: 0, w: 100000, h: 100000 },
        };
        const base = { type: 'mask', ...baseMask };
        const originalRender = renderOverlay;
        const originalUpdate = updateInfo;
        const originalHistory = pushHistory;
        window.renderOverlay = () => {};
        window.updateInfo = () => {};
        window.pushHistory = () => {};
        try {
          state.selection = base;
          finalizeSelection({
            mode: 'intersect',
            base,
            preview: { type: 'rect', x: 51200, y: 51200, w: 256, h: 256 },
          });
          const selection = state.selection;
          const hugeTarget = createPackedMask(100000000, 100000000);
          const hugeTargetCount = maskSetRect(hugeTarget, 0, 0, 256, 256);
          const hugePartial = new Uint8Array(8192);
          hugePartial.fill(255);
          hugePartial[0] &= ~1;
          const hugeRemoved = subtractSparseFullMaskExclusions(
            hugeTarget,
            { w: 100000000, h: 100000000, tiles: new Map([['0:0', hugePartial]]) },
            0,
            0,
            256,
            256,
          );
          const hugeRemaining = subtractMaskCounts(hugeTargetCount, hugeRemoved);
          return {
            count: selection?.count,
            bounds: selection?.bounds,
            hole: maskHasAt(selection, 51217, 51223),
            neighbor: maskHasAt(selection, 51218, 51223),
            outside: maskHasAt(selection, 51199, 51223),
            lookups: tiles.lookups,
            sparse: selection?.sparse === true,
            full: selection?.full === true,
            hugeRemaining: String(hugeRemaining),
            hugeRemainingType: typeof hugeRemaining,
          };
        } finally {
          window.renderOverlay = originalRender;
          window.updateInfo = originalUpdate;
          window.pushHistory = originalHistory;
        }
      })()`);
      assert.equal(result.count, 65535);
      assert.deepEqual(result.bounds, { x: 51200, y: 51200, w: 256, h: 256 });
      assert.equal(result.hole, false);
      assert.equal(result.neighbor, true);
      assert.equal(result.outside, false);
      assert.equal(result.lookups, 1);
      assert.equal(result.sparse, true);
      assert.equal(result.full, false);
      assert.equal(result.hugeRemaining, '65535');
      assert.equal(result.hugeRemainingType, 'bigint');
    },
  },
  {
    freshPage: true,
    name: 'sparse partial-mask intersection visits intersecting tiles instead of expanding full tile rows',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(16384, 16384, '00000000');
        class LookupOnlyMap extends Map {
          constructor() { super(); this.lookups = 0; }
          get(key) { this.lookups++; return super.get(key); }
          [Symbol.iterator]() { throw new Error('The sparse partial-mask path must not enumerate row spans.'); }
        }
        const tiles = new LookupOnlyMap();
        for (let ty = 0; ty < 64; ty++) {
          for (let tx = 0; tx < 64; tx++) {
            if (tx === 10 && ty === 10) continue;
            tiles.set(tx + ':' + ty, true);
          }
        }
        const partial = new Uint8Array(8192);
        partial.fill(255);
        const holeIndex = 20 * 256 + 10;
        partial[holeIndex >>> 3] &= ~(1 << (holeIndex & 7));
        tiles.set('10:10', partial);
        const base = {
          type: 'mask', sparse: true, full: false, tiles, packed: true,
          w: 16384, h: 16384,
          count: 16384 * 16384 - 1,
          bounds: { x: 0, y: 0, w: 16384, h: 16384 },
        };
        const originalSpan = forEachMaskRowSpan;
        const originalRender = renderOverlay;
        const originalUpdate = updateInfo;
        const originalHistory = pushHistory;
        let rowCalls = 0;
        window.forEachMaskRowSpan = () => { rowCalls++; throw new Error('Sparse partial-mask intersection must not expand rows.'); };
        window.renderOverlay = () => {};
        window.updateInfo = () => {};
        window.pushHistory = () => {};
        try {
          state.selection = base;
          finalizeSelection({
            mode: 'intersect',
            base,
            preview: { type: 'rect', x: 100, y: 100, w: 6000, h: 6000 },
          });
          const selection = state.selection;
          return {
            count: selection?.count,
            bounds: selection?.bounds,
            hole: maskHasAt(selection, 2570, 2580),
            neighbor: maskHasAt(selection, 2571, 2580),
            inside: maskHasAt(selection, 100, 100),
            outside: maskHasAt(selection, 6100, 6100),
            rowCalls,
            lookups: tiles.lookups,
            tileCount: selection?.tiles?.size,
          };
        } finally {
          window.forEachMaskRowSpan = originalSpan;
          window.renderOverlay = originalRender;
          window.updateInfo = originalUpdate;
          window.pushHistory = originalHistory;
        }
      })()`);
      assert.equal(result.count, 6000 * 6000 - 1);
      assert.deepEqual(result.bounds, { x: 100, y: 100, w: 6000, h: 6000 });
      assert.equal(result.hole, false);
      assert.equal(result.neighbor, true);
      assert.equal(result.inside, true);
      assert.equal(result.outside, false);
      assert.equal(result.rowCalls, 0);
      assert.equal(result.lookups, 24 * 24);
      assert.ok(result.tileCount <= 24 * 24);
    },
  },
  {
    freshPage: true,
    name: 'sparse partial-mask intersection stores complete tiles directly without row-wise rectangle writes',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(16384, 16384, '00000000');
        const tiles = new Map();
        for (let ty = 0; ty < 64; ty++) {
          for (let tx = 0; tx < 64; tx++) tiles.set(tx + ':' + ty, true);
        }
        const source = {
          sparse: true,
          full: false,
          tiles,
          packed: true,
          w: 16384,
          h: 16384,
          count: 16384 * 16384,
          bounds: { x: 0, y: 0, w: 16384, h: 16384 },
        };
        const originalMaskSetRect = maskSetRect;
        const sourceTiles = source.tiles;
        const originalIterator = sourceTiles[Symbol.iterator].bind(sourceTiles);
        let sourceIterations = 0;
        let rectangleWrites = 0;
        sourceTiles[Symbol.iterator] = function* () {
          sourceIterations++;
          yield* originalIterator();
        };
        window.maskSetRect = (...args) => {
          rectangleWrites++;
          return originalMaskSetRect(...args);
        };
        try {
          const result = intersectSparseMaskRect(source, 0, 0, 15872, 15872);
          return {
            count: String(result.count),
            bounds: result.bounds,
            sparse: result.sparse === true,
            full: result.full === true,
            tileCount: result.tiles.size,
            firstTile: result.tiles.get('0:0'),
            lastTile: result.tiles.get('61:61'),
            outsideTile: result.tiles.has('62:61'),
            rectangleWrites,
            sourceIterations,
            sourceTileCount: source.tiles.size,
            sourceUntouched: source.tiles === sourceTiles && source.tiles.get('63:63') === true,
            resultIndependent: result.tiles !== sourceTiles,
          };
        } finally {
          window.maskSetRect = originalMaskSetRect;
        }
      })()`);
      assert.deepEqual(result, {
        count: '251920384',
        bounds: { x: 0, y: 0, w: 15872, h: 15872 },
        sparse: true,
        full: false,
        tileCount: 3844,
        firstTile: true,
        lastTile: true,
        outsideTile: false,
        rectangleWrites: 0,
        sourceIterations: 2,
        sourceTileCount: 4096,
        sourceUntouched: true,
        resultIndependent: true,
      });
    },
  },
  {
    freshPage: true,
    name: 'sparse full-mask rectangle intersection keeps source tiles intact across undo and redo',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(10000, 10000, '00000000');
        const base = createPackedMask(10000, 10000);
        base.full = true;
        base.tiles.set('4:4', false);
        base.count = 100000000 - 65536;
        base.bounds = null;
        const baseSelection = { type: 'mask', ...base };
        const sourceTiles = baseSelection.tiles;
        state.selection = baseSelection;
        pushHistory();
        finalizeSelection({
          mode: 'intersect',
          base: baseSelection,
          preview: { type: 'rect', x: 100, y: 150, w: 6000, h: 6000 },
        });
        const after = state.selection;
        const afterState = {
          count: after?.count,
          bounds: after ? getMaskBounds(after) : null,
          sparse: after?.sparse === true,
          full: after?.full === true,
          sourceTilesUnchanged: baseSelection.tiles === sourceTiles && sourceTiles.has('4:4'),
          clippedOut: !maskHasAt(after, 9000, 8000),
          retainedHole: !maskHasAt(after, 1100, 1100),
        };
        undo();
        const undoState = {
          count: state.selection?.count,
          selectedOutside: maskHasAt(state.selection, 9000, 8000),
          retainedHole: !maskHasAt(state.selection, 1100, 1100),
        };
        redo();
        const redoState = {
          count: state.selection?.count,
          bounds: state.selection ? getMaskBounds(state.selection) : null,
          clippedOut: !maskHasAt(state.selection, 9000, 8000),
          retainedHole: !maskHasAt(state.selection, 1100, 1100),
        };
        return { after: afterState, undo: undoState, redo: redoState };
      })()`);
      assert.deepEqual(result.after, {
        count: 35934464,
        bounds: { x: 100, y: 150, w: 6000, h: 6000 },
        sparse: true,
        full: false,
        sourceTilesUnchanged: true,
        clippedOut: true,
        retainedHole: true,
      });
      assert.deepEqual(result.undo, {
        count: 99934464,
        selectedOutside: true,
        retainedHole: true,
      });
      assert.deepEqual(result.redo, {
        count: 35934464,
        bounds: { x: 100, y: 150, w: 6000, h: 6000 },
        clippedOut: true,
        retainedHole: true,
      });
    },
  },
  {
    name: 'pending selection ignores outside movement and is cleared by pointer cancellation',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(160, 120, '000000FF');
        state.view = { x: 240, y: 180, scale: 1 };
        setTool('select');
        state.selection = null;
        const rect = getDocumentClientRect();
        const x = rect.documentBounds.left - 20;
        const y = rect.documentBounds.top - 20;
        __sendPointer(viewCanvas, 'pointerdown', x, y, 601);
        const pending = !!pendingSelectionStart;
        __sendPointer(document, 'pointermove', x - 10, y - 10, 601);
        const stillPending = !!pendingSelectionStart;
        const noSelectionBeforeEntry = state.selection === null && selecting === null;
        __sendPointer(document, 'pointercancel', x - 10, y - 10, 601);
        return { pending, stillPending, noSelectionBeforeEntry, cleared: pendingSelectionStart === null, selection: state.selection };
      })()`);
      assert.deepEqual(result, {
        pending: true,
        stillPending: true,
        noSelectionBeforeEntry: true,
        cleared: true,
        selection: null,
      });
    },
  },  {
    freshPage: true,
    name: 'application startup creates a real editable document and accessible toolbar',
    run: async browser => {
      const startup = await browser.evaluate(`({
        ready: document.readyState,
        width: state.canvasW,
        height: state.canvasH,
        layers: state.layers.length,
        canvasContext: !!viewCanvas.getContext('2d'),
        overlayContext: !!overlayCanvas.getContext('2d'),
        toolCount: document.querySelectorAll('#toolsGroup [data-tool]').length,
        toolShortcuts: [...document.querySelectorAll('#toolsGroup [data-tool]')].map(button => [
          button.dataset.tool,
          button.getAttribute('aria-keyshortcuts'),
        ]),
        toolbarControlsAccessible: [...document.querySelectorAll('#topPanel .btn')].every(el => el.tagName === 'BUTTON' && el.type === 'button' && el.getAttribute('role') !== 'presentation'),
        workspaceLandmark: document.querySelectorAll('main#workspace').length === 1 && [...document.querySelectorAll('#workspace > canvas')].length === 3,
        toolbarGroupLabel: document.querySelector('#topPanel')?.getAttribute('aria-label') || '',
        toolbarPressStatesAccessible: [...document.querySelectorAll('#toolsGroup .btn,[data-act="togglePalette"],[data-act="toggleLayers"],[data-act="toggleGrid"]')]
          .every(el => el.getAttribute('aria-pressed') === String(el.classList.contains('active'))),
        layerListRole: document.querySelector('#layerList').getAttribute('role'),
      })`);
      assert.equal(startup.ready, 'complete');
      assert.ok(startup.width > 0 && startup.height > 0);
      assert.equal(startup.layers, 1);
      assert.equal(startup.canvasContext, true);
      assert.equal(startup.overlayContext, true);
      assert.equal(startup.toolCount, 7);
      assert.deepEqual(startup.toolShortcuts, [
        ['arrow', '1'],
        ['select', '2'],
        ['wand', '3'],
        ['colors', '4'],
        ['stylus', '5'],
        ['rectangle', '6'],
        ['text', '7'],
      ]);
      assert.equal(startup.toolbarControlsAccessible, true);
      assert.equal(startup.workspaceLandmark, true);
      assert.equal(startup.toolbarGroupLabel, 'Панель инструментов и управления');
      assert.equal(startup.toolbarPressStatesAccessible, true);
      assert.equal(startup.layerListRole, 'list');
    },
  },
  {
    freshPage: true,
    name: 'keyboard focus scrollbars and reduced-motion styles remain accessible',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        state.tool = 'text';
        buildExtra();
        Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
        Object.defineProperty(window, 'queryLocalFonts', { configurable: true, value: async () => [{ family: 'Current Font', style: 'Regular' }] });
        const anchor = document.querySelector('#fontSelect');
        await toggleFontsPanel(anchor);
        await new Promise(resolve => requestAnimationFrame(resolve));
        const selected = document.querySelector('#fontsPanel .fontItem[aria-selected="true"]');
        const selectedStyle = selected ? getComputedStyle(selected) : null;
        const fontOption = {
          exists: !!selected,
          focused: selected && document.activeElement === selected,
          outlineStyle: selectedStyle?.outlineStyle || null,
          outlineWidth: selectedStyle?.outlineWidth || null,
          backgroundColor: selectedStyle?.backgroundColor || null,
        };
        document.querySelector('#fontsPanel').classList.remove('open');

        const focusTest = document.createElement('div');
        focusTest.id = 'styleAuditFocusTest';
        const fieldSentinel = document.createElement('button');
        fieldSentinel.type = 'button';
        fieldSentinel.textContent = 'focus test';
        const field = document.createElement('input');
        field.id = 'styleAuditField';
        field.className = 'field';
        field.type = 'text';
        const renameSentinel = document.createElement('button');
        renameSentinel.type = 'button';
        renameSentinel.textContent = 'rename focus test';
        const row = document.createElement('div');
        row.className = 'layerItem';
        const name = document.createElement('div');
        name.className = 'name';
        const rename = document.createElement('input');
        rename.id = 'styleAuditRename';
        name.appendChild(rename);
        row.appendChild(name);
        focusTest.append(fieldSentinel, field, renameSentinel, row);
        document.body.appendChild(focusTest);
        fieldSentinel.focus();

        const scrollbar = element => {
          const style = getComputedStyle(element);
          return {
            width: style.scrollbarWidth,
            color: style.scrollbarColor,
          };
        };
        const scrollbars = {
          fonts: scrollbar(document.querySelector('#fontsPanel')),
          layers: scrollbar(document.querySelector('#layerList')),
          palette: scrollbar(document.querySelector('#paletteRight')),
          toolbar: scrollbar(document.querySelector('#topPanel')),
        };

        const holder = document.createElement('div');
        holder.id = 'styleAuditTextHandle';
        holder.className = 'tfHandle';
        holder.innerHTML = '<svg><circle class="ants1"></circle><circle class="ants2"></circle></svg>';
        document.body.appendChild(holder);
        const normalAnimations = [...holder.querySelectorAll('.ants1,.ants2')].map(element => getComputedStyle(element).animationName);
        return { fontOption, scrollbars, normalAnimations };
      })()`);
      assert.deepEqual(result.fontOption, {
        exists: true,
        focused: true,
        outlineStyle: 'solid',
        outlineWidth: '2px',
        backgroundColor: 'rgb(95, 95, 95)',
      });
      await browser.press('Tab', 'Tab', 9);
      const fieldFocus = await browser.evaluate(`(() => {
        const field = document.querySelector('#styleAuditField');
        return {
          focused: document.activeElement === field,
          visible: field.matches(':focus-visible'),
          boxShadow: getComputedStyle(field).boxShadow,
        };
      })()`);
      assert.equal(fieldFocus.focused, true);
      assert.equal(fieldFocus.visible, true);
      assert.notEqual(fieldFocus.boxShadow, 'none');
      await browser.evaluate(`document.querySelector('#styleAuditFocusTest button:nth-of-type(2)').focus()`);
      await browser.press('Tab', 'Tab', 9);
      const renameFocus = await browser.evaluate(`(() => {
        const rename = document.querySelector('#styleAuditRename');
        const style = getComputedStyle(rename);
        return {
          focused: document.activeElement === rename,
          visible: rename.matches(':focus-visible'),
          outlineStyle: style.outlineStyle,
          outlineWidth: style.outlineWidth,
        };
      })()`);
      assert.deepEqual(renameFocus, { focused: true, visible: true, outlineStyle: 'solid', outlineWidth: '2px' });
      await browser.evaluate(`document.querySelector('#styleAuditFocusTest').remove()`);
      for (const [name, scrollbar] of Object.entries(result.scrollbars)) {
        assert.equal(scrollbar.width, 'thin', `${name} scrollbar should use the standard thin setting`);
        assert.equal(scrollbar.color.includes('rgb(127, 127, 127)'), true, `${name} scrollbar thumb should use the active color`);
        assert.equal(scrollbar.color.includes('rgb(31, 31, 31)'), true, `${name} scrollbar track should use the panel color`);
      }
      assert.deepEqual(result.normalAnimations, ['tfAntsA', 'tfAntsB']);
      await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      try {
        const reducedAnimations = await browser.evaluate(`(() => [...document.querySelectorAll('#styleAuditTextHandle .ants1,#styleAuditTextHandle .ants2')].map(element => getComputedStyle(element).animationName))()`);
        assert.deepEqual(reducedAnimations, ['none', 'none']);
      } finally {
        await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
      }
      const restoredAnimations = await browser.evaluate(`(() => [...document.querySelectorAll('#styleAuditTextHandle .ants1,#styleAuditTextHandle .ants2')].map(element => getComputedStyle(element).animationName))()`);
      assert.deepEqual(restoredAnimations, ['tfAntsA', 'tfAntsB']);
    },
  },
  {
    name: 'new-canvas settings form is not a destructive confirmation prompt',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const opener = document.querySelector('[data-act="new"]');
        const panel = document.querySelector('#canvasSetupPanel');
        opener.focus();
        openCanvasSetup();
        await new Promise(resolve => requestAnimationFrame(resolve));
        const opened = panel.getAttribute('aria-hidden') === 'false' && panel.getAttribute('role') === 'dialog' &&
          panel.getAttribute('aria-modal') === 'true' && document.activeElement.id === 'confW' &&
          document.querySelector('#confW').getAttribute('aria-label') === 'Ширина холста в пикселях' &&
          document.querySelector('#confH').getAttribute('aria-label') === 'Высота холста в пикселях' &&
          document.querySelector('#confColor').getAttribute('aria-label') === 'Цвет фона в формате RGBA';
        document.querySelector('#confCheck').focus();
        const forward = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        document.dispatchEvent(forward);
        const wrapsForward = document.activeElement.id === 'confW' && forward.defaultPrevented;
        document.querySelector('#confW').focus();
        const backward = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
        document.dispatchEvent(backward);
        const wrapsBackward = document.activeElement.id === 'confCheck' && backward.defaultPrevented;
        closeCanvasSetup();
        const restored = document.activeElement === opener && panel.getAttribute('aria-hidden') === 'true';
        return { opened, wrapsForward, wrapsBackward, restored };
      })()`);
      assert.deepEqual(result, { opened: true, wrapsForward: true, wrapsBackward: true, restored: true });
    },
  },
  {
    name: 'active drags cancel and clean up when the window loses focus',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        let cancelled = 0;
        let ended = 0;
        const target = document.createElement('div');
        document.body.appendChild(target);
        const down = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 918 });
        drag(down, () => {}, () => { ended++; }, () => { cancelled++; });
        window.dispatchEvent(new Event('blur'));
        window.dispatchEvent(new Event('blur'));
        target.remove();
        return { cancelled, ended };
      })()`);
      assert.deepEqual(result, { cancelled: 1, ended: 0 });
    },
  },
  {
    name: 'workspace context menus are suppressed for right-click text creation but remain available on panels',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(120, 90, '00000000');
        state.view = { x: 0, y: 0, scale: 1 };
        setTool('text');
        const rect = viewCanvas.getBoundingClientRect();
        const clientX = rect.left + 24;
        const clientY = rect.top + 24;
        const down = new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          pointerId: 741,
          pointerType: 'mouse',
          isPrimary: true,
          button: 2,
          buttons: 2,
          clientX,
          clientY,
        });
        viewCanvas.dispatchEvent(down);
        const field = state.textField?.el;
        const fieldMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY });
        field?.dispatchEvent(fieldMenu);
        const canvasMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY });
        document.body.dispatchEvent(canvasMenu);
        const panelMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY });
        document.querySelector('#topPanel').dispatchEvent(panelMenu);
        const ordinaryInput = document.createElement('input');
        document.body.appendChild(ordinaryInput);
        const inputMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY });
        ordinaryInput.dispatchEvent(inputMenu);
        ordinaryInput.remove();
        const output = {
          textFieldCreated: !!field,
          fieldMenuPrevented: fieldMenu.defaultPrevented,
          workspaceMenuPrevented: canvasMenu.defaultPrevented,
          panelMenuPrevented: panelMenu.defaultPrevented,
          inputMenuPrevented: inputMenu.defaultPrevented,
        };
        if (state.textField) rasterizeTextField(state.textField, true);
        return output;
      })()`);
      assert.equal(result.textFieldCreated, true);
      assert.equal(result.fieldMenuPrevented, true);
      assert.equal(result.workspaceMenuPrevented, true);
      assert.equal(result.panelMenuPrevented, false);
      assert.equal(result.inputMenuPrevented, false);
    },
  },
  {
    freshPage: true,
    name: 'wheel zoom remains active while dragging selections with either mouse button',
    run: async browser => {
      for (const button of [0, 2]) {
        const result = await browser.evaluate(`(() => {
          initCanvas(120, 100, '00000000');
          state.gridEnabled = false;
          state.gridSize = 1;
          state.view = { x: 0, y: 0, scale: 1 };
          setTool('select');
          refreshCanvasRect();
          const rect = viewCanvasRect;
          const startX = rect.left + 10;
          const startY = rect.top + 12;
          __sendPointer(viewCanvas, 'pointerdown', startX, startY, ${900 + button}, ${button});
          const initialEndX = rect.left + state.view.x + 20 * state.view.scale;
          const initialEndY = rect.top + state.view.y + 17 * state.view.scale;
          __sendPointer(document, 'pointermove', initialEndX, initialEndY, ${900 + button}, ${button});
          const selectingBeforeWheel = !!selecting;
          const pendingBeforeWheel = !!pendingSelectionStart;
          const wheel = new WheelEvent('wheel', {
            bubbles: true,
            cancelable: true,
            clientX: startX,
            clientY: startY,
            deltaY: -240,
          });
          viewCanvas.dispatchEvent(wheel);
          const scaleAfterWheel = state.view.scale;
          const anchor = scrToCanvas(startX - rect.left, startY - rect.top);
          const endX = rect.left + state.view.x + 35 * state.view.scale;
          const endY = rect.top + state.view.y + 27 * state.view.scale;
          __sendPointer(document, 'pointermove', endX, endY, ${900 + button}, ${button});
          __sendPointer(document, 'pointerup', endX, endY, ${900 + button}, ${button});
          return {
            wheelPrevented: wheel.defaultPrevented,
            scaleAfterWheel,
            anchor,
            selectingBeforeWheel,
            pendingBeforeWheel,
            selection: state.selection ? { x: state.selection.x, y: state.selection.y, w: state.selection.w, h: state.selection.h } : null,
            selecting: !!selecting,
            pendingSelectionStart: !!pendingSelectionStart,
          };
        })()`);
        assert.equal(result.selectingBeforeWheel, true);
        assert.equal(result.pendingBeforeWheel, false);
        assert.equal(result.wheelPrevented, true);
        assert.ok(result.scaleAfterWheel > 1.2);
        assert.ok(Math.abs(result.anchor.x - 10) < 0.01);
        assert.ok(Math.abs(result.anchor.y - 12) < 0.01);
        assert.deepEqual(result.selection, { x: 10, y: 12, w: 25, h: 15 });
        assert.equal(result.selecting, false);
        assert.equal(result.pendingSelectionStart, false);
      }
    },
  },

  {
    name: 'marching ants contours remain continuous across short mask edges',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const mask = createPackedMask(48, 48);
        for (let y = 4; y < 44; y++) {
          const left = 12 + (y % 2);
          maskSetSpan(mask, y, left, left + 18);
        }
        getMaskBounds(mask);
        const commands = [];
        const path = {
          moveTo(x, y) { commands.push(['M', x, y]); },
          lineTo(x, y) { commands.push(['L', x, y]); },
          closePath() { commands.push(['Z']); },
        };
        const builder = createMaskOutlineBuilder(mask, 1, 1, path);
        let steps = 0;
        while (!builder.done && steps < 100000) {
          builder.step();
          steps++;
        }
        const moves = commands.filter(command => command[0] === 'M').length;
        const closes = commands.filter(command => command[0] === 'Z').length;
        const lines = commands.filter(command => command[0] === 'L').length;
        const diagonal = createPackedMask(4, 4);
        maskSetSpan(diagonal, 0, 0, 1);
        maskSetSpan(diagonal, 1, 1, 2);
        getMaskBounds(diagonal);
        const diagonalCommands = [];
        const diagonalPath = {
          moveTo(x, y) { diagonalCommands.push(['M', x, y]); },
          lineTo(x, y) { diagonalCommands.push(['L', x, y]); },
          closePath() { diagonalCommands.push(['Z']); },
        };
        const diagonalBuilder = createMaskOutlineBuilder(diagonal, 1, 1, diagonalPath);
        while (!diagonalBuilder.done) diagonalBuilder.step();
        const fullMask = createPackedMask(100000, 100000);
        fullMask.full = true;
        fullMask.bounds = { x: 0, y: 0, w: 100000, h: 100000 };
        maskUpdateRect(fullMask, 8, 8, 16, 16, 'subtract');
        getMaskBounds(fullMask);
        const fullCommands = [];
        const fullPath = {
          moveTo(x, y) { fullCommands.push(['M', x, y]); },
          lineTo(x, y) { fullCommands.push(['L', x, y]); },
          closePath() { fullCommands.push(['Z']); },
        };
        const fullBuilder = createMaskOutlineBuilder(fullMask, 1, 1, fullPath);
        while (!fullBuilder.done) fullBuilder.step();
        return {
          done: builder.done,
          moves,
          closes,
          lines,
          diagonalMoves: diagonalCommands.filter(command => command[0] === 'M').length,
          diagonalCloses: diagonalCommands.filter(command => command[0] === 'Z').length,
          segments: builder.segments,
          fullContours: fullBuilder.contours,
          fullClosedContours: fullBuilder.closedContours,
          fullOpenContours: fullBuilder.openContours,
          fullMoves: fullCommands.filter(command => command[0] === 'M').length,
          fullCloses: fullCommands.filter(command => command[0] === 'Z').length,
        };
      })()`);
      assert.equal(result.done, true);
      assert.equal(result.moves, 1);
      assert.equal(result.closes, 1);
      assert.ok(result.lines > 20);
      assert.equal(result.diagonalMoves, 2);
      assert.equal(result.diagonalCloses, 2);
      assert.equal(result.fullContours, 2, JSON.stringify(result));
      assert.equal(result.fullClosedContours, 2);
      assert.equal(result.fullOpenContours, 0);
      assert.equal(result.fullMoves, 2);
      assert.equal(result.fullCloses, 2);
      assert.ok(result.segments > result.lines / 2);
    },
  },
  {
    name: 'continuous marching ants paths preserve every exact mask boundary edge',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const edgeKey = (x1, y1, x2, y2) => {
          const a = [x1, y1], b = [x2, y2];
          if (a[0] > b[0] || (a[0] === b[0] && a[1] > b[1])) return JSON.stringify([b, a]);
          return JSON.stringify([a, b]);
        };
        let seed = 731;
        const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
        const results = [];
        for (let sample = 0; sample < 24; sample++) {
          const width = 17, height = 15;
          const mask = createPackedMask(width, height);
          for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
              if (random() < 0.43) maskSetRange(mask, y * width + x, (y * width + x) + 1, true);
            }
          }
          getMaskBounds(mask);
          const commands = [];
          const path = {
            moveTo(x, y) { commands.push(['M', x, y]); },
            lineTo(x, y) { commands.push(['L', x, y]); },
            closePath() { commands.push(['Z']); },
          };
          const builder = createMaskOutlineBuilder(mask, 1, 1, path);
          let guard = 0;
          while (!builder.done && guard++ < 100000) builder.step();
          const actual = new Set();
          let start = null, current = null, closed = 0;
          const addSegment = (x1, y1, x2, y2) => {
            if (x1 !== x2 && y1 !== y2) throw new Error('outline segment is not axis aligned');
            const distance = Math.abs(x2 - x1) + Math.abs(y2 - y1);
            for (let i = 0; i < distance; i++) {
              const x = x1 + (x2 - x1) * i / Math.max(1, distance);
              const y = y1 + (y2 - y1) * i / Math.max(1, distance);
              const nx = x + Math.sign(x2 - x1), ny = y + Math.sign(y2 - y1);
              const key = edgeKey(x, y, nx, ny);
              if (actual.has(key)) throw new Error('outline contains a duplicate boundary edge');
              actual.add(key);
            }
          };
          for (const command of commands) {
            if (command[0] === 'M') {
              if (start) throw new Error('outline contour was left open');
              start = current = [command[1], command[2]];
            } else if (command[0] === 'L') {
              if (!current) throw new Error('outline line has no contour start');
              addSegment(current[0], current[1], command[1], command[2]);
              current = [command[1], command[2]];
            } else if (command[0] === 'Z') {
              if (!start || !current) throw new Error('outline close has no active contour');
              addSegment(current[0], current[1], start[0], start[1]);
              start = current = null;
              closed++;
            }
          }
          if (start) throw new Error('outline contour did not close');
          const expected = new Set();
          for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
              if (!maskHasAt(mask, x, y)) continue;
              if (!maskHasAt(mask, x, y - 1)) expected.add(edgeKey(x, y, x + 1, y));
              if (!maskHasAt(mask, x + 1, y)) expected.add(edgeKey(x + 1, y, x + 1, y + 1));
              if (!maskHasAt(mask, x, y + 1)) expected.add(edgeKey(x + 1, y + 1, x, y + 1));
              if (!maskHasAt(mask, x - 1, y)) expected.add(edgeKey(x, y + 1, x, y));
            }
          }
          results.push({ exact: actual.size === expected.size && [...expected].every(edge => actual.has(edge)), closed, expected: expected.size, actual: actual.size, contours: builder.contours });
        }
        return results;
      })()`);
      assert.equal(result.length, 24);
      for (const sample of result) {
        assert.equal(sample.exact, true, `mask boundary mismatch: ${JSON.stringify(sample)}`);
        assert.equal(sample.closed, sample.contours);
        assert.ok(sample.closed > 0);
      }
    },
  },
  {
    name: 'marching ants dash length and stroke width stay fixed in screen pixels at every zoom',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const previousAntsOffset = antsOffset;
        antsOffset = 0;
        try {
          const samples = [];
          for (const scale of [0.05, 0.125, 0.5, 1, 4, 32]) {
            const stateAtScale = { scale, lineWidth: 0, dash: null, offsets: [], strokes: 0 };
            const ctx = {
              save() {}, restore() {}, translate() {},
              scale(x, y) { stateAtScale.transformScale = x; },
              setLineDash(value) { stateAtScale.dash = value.slice(); },
              stroke() { stateAtScale.strokes++; stateAtScale.lineWidth = this.lineWidth; stateAtScale.offsets.push(this.lineDashOffset); },
            };
            strokeMaskOutlinePath(ctx, { path: new Path2D(), ready: true }, 0, 0, scale);
            samples.push({
              scale,
              widthOnScreen: stateAtScale.lineWidth * scale,
              dashOnScreen: stateAtScale.dash[0] * scale,
              gapOnScreen: stateAtScale.dash[1] * scale,
              firstOffsetOnScreen: stateAtScale.offsets[0] * scale,
              secondOffsetOnScreen: stateAtScale.offsets[1] * scale,
              strokes: stateAtScale.strokes,
            });
          }
          return samples;
        } finally {
          antsOffset = previousAntsOffset;
        }
      })()`);
      assert.equal(result.length, 6);
      for (const sample of result) {
        assert.ok(Math.abs(sample.widthOnScreen - 1) < 1e-9);
        assert.ok(Math.abs(sample.dashOnScreen - 2) < 1e-9);
        assert.ok(Math.abs(sample.gapOnScreen - 2) < 1e-9);
        assert.ok(Math.abs(sample.firstOffsetOnScreen - 0) < 1e-9);
        assert.ok(Math.abs(sample.secondOffsetOnScreen - 2) < 1e-9);
        assert.equal(sample.strokes, 2);
      }
    },
  },
  {
    name: 'canvas and rectangular selection areas remain exact beyond Number safe multiplication',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const previous = {
          canvasW: state.canvasW,
          canvasH: state.canvasH,
          selection: state.selection,
          selecting,
          resizePreview: canvasResizePreview,
        };
        try {
          selecting = null;
          state.selection = null;
          state.canvasW = Number.MAX_SAFE_INTEGER;
          state.canvasH = 3;
          canvasResizePreview = null;
          updateInfo();
          const canvas = $('#infoSize').textContent;
          state.selection = { type: 'rect', x: 0, y: 0, w: Number.MAX_SAFE_INTEGER, h: 3 };
          updateInfo();
          const selection = $('#infoSize').textContent;
          state.selection = null;
          canvasResizePreview = { w: Number.MAX_SAFE_INTEGER, h: 3 };
          updateInfo();
          const resizePreview = $('#infoSize').textContent;
          return { canvas, selection, resizePreview };
        } finally {
          state.canvasW = previous.canvasW;
          state.canvasH = previous.canvasH;
          state.selection = previous.selection;
          selecting = previous.selecting;
          canvasResizePreview = previous.resizePreview;
          updateInfo();
        }
      })()`);
      const expected = (BigInt(Number.MAX_SAFE_INTEGER) * 3n).toString();
      assert.equal(result.canvas, `${Number.MAX_SAFE_INTEGER} × 3 = ${expected}`);
      assert.equal(result.selection, `${Number.MAX_SAFE_INTEGER} × 3 = ${expected}`);
      assert.equal(result.resizePreview, `${Number.MAX_SAFE_INTEGER} × 3 = ${expected}`);
    },
  },
  {
    name: 'incomplete cached selection outlines are never stroked and viewport fallback remains active',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        let strokes = 0;
        const ctx = {
          save() {}, restore() {}, translate() {}, scale() {}, rotate() {},
          setLineDash() {}, stroke() { strokes++; }
        };
        const pending = { path: new Path2D(), ready: false };
        const pendingResult = strokeMaskOutlinePath(ctx, pending, 0, 0, 8);
        const pendingStrokes = strokes;
        const ready = { path: new Path2D(), ready: true };
        const readyResult = strokeMaskOutlinePath(ctx, ready, 0, 0, 8);
        return { pendingResult, pendingStrokes, readyResult, finalStrokes: strokes };
      })()`);
      assert.equal(result.pendingResult, false);
      assert.equal(result.pendingStrokes, 0);
      assert.equal(result.readyResult, true);
      assert.equal(result.finalStrokes, 2);
    },
  },


  {
    name: 'rectangular selection keeps simple unions and edge-strip differences geometric and treats a zero-size intersect gesture as a no-op',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(128, 96, '00000000');
        const originalRender = renderOverlay;
        const originalUpdate = updateInfo;
        const originalHistory = pushHistory;
        let historyCalls = 0;
        window.renderOverlay = () => {};
        window.updateInfo = () => {};
        window.pushHistory = () => { historyCalls++; };
        const compose = (base, mode, preview) => {
          state.selection = base;
          finalizeSelection({ mode, base, preview: { type: 'rect', ...preview } });
          return state.selection;
        };
        try {
          const horizontal = compose(
            { type: 'rect', x: 10, y: 10, w: 30, h: 20 }, 'add',
            { x: 40, y: 10, w: 20, h: 20 },
          );
          const vertical = compose(
            { type: 'rect', x: 10, y: 10, w: 30, h: 20 }, 'add',
            { x: 10, y: 30, w: 30, h: 15 },
          );
          const topTrim = compose(
            { type: 'rect', x: 10, y: 10, w: 40, h: 30 }, 'subtract',
            { x: 5, y: 5, w: 50, h: 15 },
          );
          const bottomTrim = compose(
            { type: 'rect', x: 10, y: 10, w: 40, h: 30 }, 'subtract',
            { x: 5, y: 25, w: 50, h: 20 },
          );
          const leftTrim = compose(
            { type: 'rect', x: 10, y: 10, w: 40, h: 30 }, 'subtract',
            { x: 5, y: 5, w: 15, h: 40 },
          );
          const rightTrim = compose(
            { type: 'rect', x: 10, y: 10, w: 40, h: 30 }, 'subtract',
            { x: 35, y: 5, w: 20, h: 40 },
          );
          const complexDifference = compose(
            { type: 'rect', x: 10, y: 10, w: 40, h: 30 }, 'subtract',
            { x: 20, y: 15, w: 10, h: 10 },
          );
          const intersectBase = { type: 'rect', x: 8, y: 9, w: 20, h: 15 };
          state.selection = intersectBase;
          const historyBeforeZeroIntersect = historyCalls;
          finalizeSelection({ mode: 'intersect', base: intersectBase,
            preview: { type: 'rect', x: 12, y: 12, w: 0, h: 7 } });
          const zeroIntersectPreserved = state.selection === intersectBase;
          const zeroIntersectHistoryDelta = historyCalls - historyBeforeZeroIntersect;
          return {
            horizontal: { ...horizontal },
            vertical: { ...vertical },
            topTrim: { ...topTrim },
            bottomTrim: { ...bottomTrim },
            leftTrim: { ...leftTrim },
            rightTrim: { ...rightTrim },
            complexDifferenceType: complexDifference?.type,
            zeroIntersectPreserved,
            zeroIntersectHistoryDelta,
          };
        } finally {
          window.renderOverlay = originalRender;
          window.updateInfo = originalUpdate;
          window.pushHistory = originalHistory;
        }
      })()`);
      assert.deepEqual(result.horizontal, { type: 'rect', x: 10, y: 10, w: 50, h: 20 });
      assert.deepEqual(result.vertical, { type: 'rect', x: 10, y: 10, w: 30, h: 35 });
      assert.deepEqual(result.topTrim, { type: 'rect', x: 10, y: 20, w: 40, h: 20 });
      assert.deepEqual(result.bottomTrim, { type: 'rect', x: 10, y: 10, w: 40, h: 15 });
      assert.deepEqual(result.leftTrim, { type: 'rect', x: 20, y: 10, w: 30, h: 30 });
      assert.deepEqual(result.rightTrim, { type: 'rect', x: 10, y: 10, w: 25, h: 30 });
      assert.equal(result.complexDifferenceType, 'mask', 'non-rectangular differences must still use a mask');
      assert.equal(result.zeroIntersectPreserved, true);
      assert.equal(result.zeroIntersectHistoryDelta, 0);
    },
  },
  {
    name: 'dense and sparse selection mask counts remain exact through boolean edits, cloning and canvas resizing',
    freshPage: true,
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const countBrute = mask => {
          let count = 0;
          for (let y = 0; y < mask.h; y++) for (let x = 0; x < mask.w; x++) {
            if (maskHasAt(mask, x, y)) count++;
          }
          return count;
        };
        const addDelta = (left, right) => typeof left === 'bigint' || typeof right === 'bigint'
          ? BigInt(left) + BigInt(right) : left + right;
        const run = (mask, seed) => {
          let count = 0;
          let randomState = seed >>> 0;
          const random = max => {
            randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
            return randomState % max;
          };
          const operations = [
            ['add', 0, 0, mask.w, mask.h],
            ['subtract', 17, 13, mask.w - 9, mask.h - 7],
            ['invert', 0, 0, mask.w, mask.h],
            ['subtract', 0, 0, mask.w, mask.h],
          ];
          for (let index = 0; index < 28; index++) {
            const x = random(mask.w + 30) - 15;
            const y = random(mask.h + 30) - 15;
            operations.push([[ 'add', 'subtract', 'invert' ][random(3)], x, y,
              x + random(90) + 1, y + random(90) + 1]);
          }
          operations.push(['add', 0, 0, mask.w, mask.h]);
          operations.push(['subtract', 101, 91, 109, 99]);
          const checkpoints = [];
          for (const [mode, x0, y0, x1, y1] of operations) {
            count = addDelta(count, maskUpdateRect(mask, x0, y0, x1, y1, mode));
            mask.count = count;
            const reported = countMask(mask, mask.w * mask.h);
            const enumerated = countBrute(mask);
            if (reported !== count || enumerated !== count) {
              throw new Error('Mask count invariant failed after ' + mode + ' [' + [x0, y0, x1, y1].join(',') + ']');
            }
            checkpoints.push(count);
          }
          const clone = cloneMask(mask);
          const cloneCount = countMask(clone, clone.w * clone.h);
          if (cloneCount !== count || countBrute(clone) !== count) throw new Error('Cloned mask count invariant failed.');
          const resize = { w: mask.w - 18, h: mask.h - 22, offX: 9, offY: 11 };
          const resized = resizeCanvasSelection(mask, resize);
          const expectedResizeCount = (() => {
            let expected = 0;
            for (let y = 0; y < resize.h; y++) for (let x = 0; x < resize.w; x++) {
              if (maskHasAt(mask, x + resize.offX, y + resize.offY)) expected++;
            }
            return expected;
          })();
          const resizedCount = resized ? countMask(resized, resized.w * resized.h) : 0;
          if (resizedCount !== expectedResizeCount || countBrute(resized) !== expectedResizeCount) {
            throw new Error('Resized mask count invariant failed.');
          }
          return { count, cloneCount, resizedCount, expectedResizeCount, fullDefault: mask.full === true,
            tileCount: mask.tiles?.size ?? 0, checkpoints: checkpoints.length };
        };
        const dense = run(createPackedMask(43, 31), 0x51ec710);
        const sparseMask = { sparse: true, full: false, tiles: new Map(), packed: true,
          w: 300, h: 270, count: 0, bounds: null };
        const sparse = run(sparseMask, 0x6d61736b);
        return { dense, sparse };
      })()`);
      assert.equal(result.dense.count, result.dense.cloneCount);
      assert.equal(result.dense.resizedCount, result.dense.expectedResizeCount);
      assert.equal(result.sparse.count, result.sparse.cloneCount);
      assert.equal(result.sparse.resizedCount, result.sparse.expectedResizeCount);
      assert.equal(result.sparse.fullDefault, true, 'the final sparse sequence must exercise an implicit-full mask with exclusions');
      assert.equal(result.dense.checkpoints, 34);
      assert.equal(result.sparse.checkpoints, 34);
    },
  },

  {
    freshPage: true,
    name: 'grid controls preserve an active text editor and its document history',
    run: async browser => {
      await browser.evaluate(`(() => {
        initCanvas(120, 90, '00000000');
        state.view = { x: 170, y: 130, scale: 1 };
        state.gridEnabled = false;
        state.gridSize = 10;
        setTool('text');
        createTextField(24, 21, 'primary');
        const field = state.textField;
        field.el.textContent = 'Keep editing while changing the grid';
        handleTextFieldInput(field);
        field.el.focus();
        const range = document.createRange();
        range.setStart(field.el.firstChild, 5);
        range.collapse(true);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        window.__gridTextField = field;
        window.__gridHistoryIndex = state.historyIndex;
        window.__gridTextValue = field.el.textContent;
      })()`);

      await browser.click('[data-act="toggleGrid"]');
      const afterToggle = await browser.evaluate(`({
        enabled: state.gridEnabled,
        sameField: state.textField === window.__gridTextField,
        connected: !!state.textField?.el?.isConnected,
        focused: document.activeElement === window.__gridTextField.el,
        text: state.textField?.el?.textContent || '',
        historyIndex: state.historyIndex,
      })`);
      assert.equal(afterToggle.enabled, true);
      assert.equal(afterToggle.sameField, true);
      assert.equal(afterToggle.connected, true);
      assert.equal(afterToggle.focused, true);
      assert.equal(afterToggle.text, 'Keep editing while changing the grid');
      assert.equal(afterToggle.historyIndex, await browser.evaluate('window.__gridHistoryIndex'));

      await browser.click('#gridSizeInput');
      await browser.evaluate(`(() => {
        const input = document.querySelector('#gridSizeInput');
        input.value = '12';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      const afterSizeChange = await browser.evaluate(`({
        enabled: state.gridEnabled,
        gridSize: state.gridSize,
        sameField: state.textField === window.__gridTextField,
        connected: !!state.textField?.el?.isConnected,
        text: state.textField?.el?.textContent || '',
        historyIndex: state.historyIndex,
      })`);
      assert.equal(afterSizeChange.enabled, true);
      assert.equal(afterSizeChange.gridSize, 12);
      assert.equal(afterSizeChange.sameField, true);
      assert.equal(afterSizeChange.connected, true);
      assert.equal(afterSizeChange.text, 'Keep editing while changing the grid');
      assert.equal(afterSizeChange.historyIndex, await browser.evaluate('window.__gridHistoryIndex'));

      await browser.click('[data-act="toggleGrid"]');
      const final = await browser.evaluate(`({
        enabled: state.gridEnabled,
        sameField: state.textField === window.__gridTextField,
        text: state.textField?.el?.textContent || '',
        historyIndex: state.historyIndex,
      })`);
      assert.equal(final.enabled, false);
      assert.equal(final.sameField, true);
      assert.equal(final.text, 'Keep editing while changing the grid');
      assert.equal(final.historyIndex, await browser.evaluate('window.__gridHistoryIndex'));
    },
  },
  {
    freshPage: true,
    name: 'rectangular grid selections preserve the exact outer canvas edges in every drag direction',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const runSelection = (startX, startY, endX, endY, pointerId, scale = 1) => {
          initCanvas(103, 87, '00000000');
          state.view = { x: 180.25, y: 140.5, scale };
          state.gridEnabled = true;
          state.gridSize = 10;
          setTool('select');
          const bounds = getDocumentClientRect().documentBounds;
          const toClientX = value => value === 0 ? bounds.left : value === 103 ? bounds.right : bounds.left + value * scale;
          const toClientY = value => value === 0 ? bounds.top : value === 87 ? bounds.bottom : bounds.top + value * scale;
          __sendPointer(viewCanvas, 'pointerdown', toClientX(startX), toClientY(startY), pointerId, 0);
          __sendPointer(document, 'pointermove', toClientX(endX), toClientY(endY), pointerId, 0);
          __sendPointer(document, 'pointerup', toClientX(endX), toClientY(endY), pointerId, 0);
          const selection = state.selection;
          return selection?.type === 'rect'
            ? [selection.x, selection.y, selection.w, selection.h]
            : null;
        };
        return {
          forwardBottomRight: runSelection(20, 20, 103, 87, 8830),
          reverseBottomRight: runSelection(103, 87, 20, 20, 8831),
          rightEdgeOnly: runSelection(20, 20, 103, 40, 8832),
          bottomEdgeOnly: runSelection(20, 20, 40, 87, 8833),
          outsideTopLeft: runSelection(-10, -10, 30, 20, 8834),
          outsideBottomRight: runSelection(113, 97, 80, 70, 8835),
          fractionalScale: runSelection(20, 20, 103, 87, 8837, 1.3),
          fractionalScaleReverse: runSelection(103, 87, 20, 20, 8838, 1.3),
        };
      })()`);
      assert.deepEqual(result.forwardBottomRight, [20, 20, 83, 67]);
      assert.deepEqual(result.reverseBottomRight, [20, 20, 83, 67]);
      assert.deepEqual(result.rightEdgeOnly, [20, 20, 83, 20]);
      assert.deepEqual(result.bottomEdgeOnly, [20, 20, 20, 67]);
      assert.deepEqual(result.outsideTopLeft, [0, 0, 30, 20]);
      assert.deepEqual(result.outsideBottomRight, [80, 70, 23, 17]);
      assert.deepEqual(result.fractionalScale, [20, 20, 83, 67]);
      assert.deepEqual(result.fractionalScaleReverse, [20, 20, 83, 67]);
    },
  },
  {
    freshPage: true,
    name: 'brush cursor follows grid enablement and grid size changes without pointer movement',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(100, 80, '00000000');
        state.view = { x: 180, y: 140, scale: 1 };
        state.gridEnabled = true;
        state.gridSize = 10;
        state.stylusSize = 1;
        setTool('stylus');
        const bounds = getDocumentClientRect().documentBounds;
        __sendPointer(viewCanvas, 'pointermove', bounds.left + 26.5, bounds.top + 26.5, 8836, 0);
        const position = () => ({
          left: Number.parseFloat($('#brushCursor').style.left),
          top: Number.parseFloat($('#brushCursor').style.top),
          display: $('#brushCursor').style.display,
        });
        const initial = position();
        const input = $('#gridSizeInput');
        input.value = '20';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const afterSizeChange = position();
        $('[data-act="toggleGrid"]').click();
        const afterDisable = position();
        $('[data-act="toggleGrid"]').click();
        const afterEnable = position();
        return {
          initial,
          afterSizeChange,
          afterDisable,
          afterEnable,
          gridSize: state.gridSize,
          gridEnabled: state.gridEnabled,
          lastMouseClient: lastMouseClient ? { ...lastMouseClient } : null,
        };
      })()`);
      assert.equal(result.initial.display, 'block');
      assert.equal(result.afterSizeChange.display, 'block');
      assert.notDeepEqual([result.afterSizeChange.left, result.afterSizeChange.top], [result.initial.left, result.initial.top]);
      assert.equal(result.afterDisable.display, 'block');
      assert.notDeepEqual([result.afterDisable.left, result.afterDisable.top], [result.afterSizeChange.left, result.afterSizeChange.top]);
      assert.deepEqual([result.afterEnable.left, result.afterEnable.top], [result.afterSizeChange.left, result.afterSizeChange.top]);
      assert.equal(result.gridSize, 20);
      assert.equal(result.gridEnabled, true);
      assert.ok(result.lastMouseClient);
    },
  },
  {
    freshPage: true,
    name: 'grid snapping applies to brush strokes, selections, floating moves, text placement, paste placement and crop bounds',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(100, 80, '00000000');
        state.view = { x: 180, y: 140, scale: 1 };
        state.gridEnabled = true;
        state.gridSize = 10;
        state.primary = [235, 45, 65, 255];
        state.stylusSize = 1;
        setTool('stylus');
        const rect = getDocumentClientRect().documentBounds;
        __sendPointer(viewCanvas, 'pointerdown', rect.left + 14.4, rect.top + 16.6, 8710, 0);
        __sendPointer(document, 'pointerup', rect.left + 14.4, rect.top + 16.6, 8710, 0);
        await __waitForDrawing();
        const pixels = activeLayer().canvas.getContext('2d');
        const snappedBrushPixel = Array.from(pixels.getImageData(10, 20, 1, 1).data);
        const unsnappedBrushPixel = Array.from(pixels.getImageData(14, 17, 1, 1).data);
        __sendPointer(viewCanvas, 'pointerdown', rect.left - 10, rect.top - 10, 8709, 0);
        __sendPointer(document, 'pointerup', rect.left - 10, rect.top - 10, 8709, 0);
        await __waitForDrawing();
        const outsideCanvasPixel = Array.from(pixels.getImageData(0, 0, 1, 1).data);

        setTool('select');
        state.selection = null;
        __sendPointer(viewCanvas, 'pointerdown', rect.left + 14.4, rect.top + 16.6, 8711, 0);
        __sendPointer(document, 'pointermove', rect.left + 44.6, rect.top + 46.6, 8711, 0);
        __sendPointer(document, 'pointerup', rect.left + 44.6, rect.top + 46.6, 8711, 0);
        const createdSelection = state.selection ? [state.selection.x, state.selection.y, state.selection.w, state.selection.h] : null;

        const floatingCanvas = createLayerSurface(10, 8);
        state.selection = { type: 'rect', x: 11, y: 13, w: 10, h: 8 };
        state.floating = { canvas: floatingCanvas, x: 11, y: 13, w: 10, h: 8, angle: 0, layerIndex: state.activeLayerIndex, mask: null };
        setTool('arrow');
        __sendPointer(viewCanvas, 'pointerdown', rect.left + 15, rect.top + 17, 8712, 0);
        __sendPointer(document, 'pointermove', rect.left + 22, rect.top + 25, 8712, 0);
        __sendPointer(document, 'pointerup', rect.left + 22, rect.top + 25, 8712, 0);
        const movedFloating = [state.floating.x, state.floating.y];

        lastCursorCanvas = { x: 97.4, y: 77.3 };
        const pastePosition = computePastePos(5, 6);

        state.floating = null;
        state.selection = { type: 'rect', x: 12, y: 13, w: 20, h: 19 };
        const cropSucceeded = cropToSelection();
        const croppedSize = [state.canvasW, state.canvasH];

        setTool('text');
        createTextField(14.4, 16.6, 'primary');
        const textPosition = state.textField ? [state.textField.canvasX, state.textField.canvasY] : null;
        return {
          snappedBrushPixel,
          unsnappedBrushPixel,
          outsideCanvasPixel,
          createdSelection,
          movedFloating,
          pastePosition: [pastePosition.px, pastePosition.py],
          cropSucceeded,
          croppedSize,
          textPosition,
          gridEnabled: state.gridEnabled,
          gridSize: state.gridSize,
        };
      })()`);
      assert.ok(result.snappedBrushPixel[3] > 0, 'brush samples must land on the nearest grid intersection');
      assert.equal(result.unsnappedBrushPixel[3], 0, 'off-grid brush samples must not paint at raw pointer coordinates');
      assert.equal(result.outsideCanvasPixel[3], 0, 'grid snapping must not pull pointer starts from outside the document onto its edge');
      assert.deepEqual(result.createdSelection, [10, 20, 30, 30]);
      assert.deepEqual(result.movedFloating, [20, 20]);
      assert.deepEqual(result.pastePosition, [90, 70], 'pasted content must stay on the grid while remaining inside the canvas');
      assert.equal(result.cropSucceeded, true);
      assert.deepEqual(result.croppedSize, [30, 30], 'crop bounds must expand outward to enclosing grid lines');
      assert.deepEqual(result.textPosition, [10, 20]);
      assert.equal(result.gridEnabled, true);
      assert.equal(result.gridSize, 10);
    },
  },
  {
    freshPage: true,
    name: 'grid snapping applies to color fill and wand seed coordinates',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        initCanvas(80, 80, '00000000');
        state.view = { x: 180, y: 140, scale: 1 };
        state.gridEnabled = true;
        state.gridSize = 10;
        const layer = activeLayer();
        const context = layer.canvas.getContext('2d', { willReadFrequently: true });
        const writePixel = (x, y, color) => {
          const pixel = context.createImageData(1, 1);
          pixel.data.set(color);
          context.putImageData(pixel, x, y);
          markLayerDirty(layer, { x, y, w: 1, h: 1 });
        };
        writePixel(20, 20, [220, 30, 40, 255]);
        writePixel(24, 24, [30, 40, 220, 255]);
        state.primary = [20, 210, 80, 255];
        setTool('colors');
        const rect = getDocumentClientRect().documentBounds;
        __sendPointer(viewCanvas, 'pointerdown', rect.left + 24.4, rect.top + 24.4, 8750, 0);
        while (pixelOperationPending) await new Promise(resolve => setTimeout(resolve, 0));
        __sendPointer(viewCanvas, 'pointerup', rect.left + 24.4, rect.top + 24.4, 8750, 0);
        const filledGridPixel = Array.from(layer.canvas.getContext('2d').getImageData(20, 20, 1, 1).data);
        const untouchedOffGridPixel = Array.from(layer.canvas.getContext('2d').getImageData(24, 24, 1, 1).data);

        writePixel(40, 40, [220, 30, 40, 255]);
        writePixel(44, 44, [30, 40, 220, 255]);
        setTool('wand');
        __sendPointer(viewCanvas, 'pointerdown', rect.left + 44.4, rect.top + 44.4, 8751, 0);
        while (pixelOperationPending) await new Promise(resolve => setTimeout(resolve, 0));
        __sendPointer(viewCanvas, 'pointerup', rect.left + 44.4, rect.top + 44.4, 8751, 0);
        return {
          filledGridPixel,
          untouchedOffGridPixel,
          wandSelectionType: state.selection?.type || null,
          wandSelectedGridPixel: state.selection?.type === 'mask' ? PixelCore.maskHasAt(state.selection, 40, 40) : false,
          wandSelectedOffGridPixel: state.selection?.type === 'mask' ? PixelCore.maskHasAt(state.selection, 44, 44) : false,
          gridEnabled: state.gridEnabled,
        };
      })()`);
      assert.deepEqual(result.filledGridPixel, [20, 210, 80, 255]);
      assert.deepEqual(result.untouchedOffGridPixel, [30, 40, 220, 255]);
      assert.equal(result.wandSelectionType, 'mask');
      assert.equal(result.wandSelectedGridPixel, true);
      assert.equal(result.wandSelectedOffGridPixel, false);
      assert.equal(result.gridEnabled, true);
    },
  },
  {
    freshPage: true,
    name: 'text field movement and resizing snap their geometry to the enabled grid',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(240, 180, '00000000');
        state.view = { x: 150, y: 120, scale: 1 };
        state.gridEnabled = true;
        state.gridSize = 10;
        setTool('text');
        createTextField(14.4, 16.6, 'primary');
        const field = state.textField;
        const startX = viewCanvasRect.left + state.view.x + field.canvasX + field.canvasW / 2;
        const startY = viewCanvasRect.top + state.view.y + field.canvasY + field.canvasH / 2;
        const moveDown = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 8720, pointerType: 'mouse', button: 0, buttons: 1, clientX: startX, clientY: startY });
        startTFMove(field, moveDown);
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 8720, pointerType: 'mouse', button: -1, buttons: 1, clientX: startX + 17, clientY: startY + 13 }));
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 8720, pointerType: 'mouse', button: 0, buttons: 0, clientX: startX + 17, clientY: startY + 13 }));
        const afterMove = [field.canvasX, field.canvasY];
        const resizeStartX = viewCanvasRect.left + state.view.x + field.canvasX + field.canvasW;
        const resizeStartY = viewCanvasRect.top + state.view.y + field.canvasY + field.canvasH;
        const resizeDown = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 8721, pointerType: 'mouse', button: 0, buttons: 1, clientX: resizeStartX, clientY: resizeStartY });
        startTFResize(field, resizeDown, { nearR: true, nearB: true });
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 8721, pointerType: 'mouse', button: -1, buttons: 1, clientX: resizeStartX + 7, clientY: resizeStartY + 11 }));
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 8721, pointerType: 'mouse', button: 0, buttons: 0, clientX: resizeStartX + 7, clientY: resizeStartY + 11 }));
        return {
          afterMove,
          afterResize: [field.canvasX, field.canvasY, field.canvasW, field.canvasH],
          dragActive: textGeometryDragActive,
        };
      })()`);
      assert.deepEqual(result.afterMove, [30, 30]);
      assert.ok(result.afterResize.every(value => value % 10 === 0), `text geometry must remain on ten-pixel grid multiples: ${result.afterResize.join(', ')}`);
      assert.equal(result.dragActive, false);
    },
  },
  {
    freshPage: true,
    name: 'grid snapping keeps selection, floating resize and canvas resize bounds aligned',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(100, 80, '00000000');
        state.view = { x: 180, y: 140, scale: 1 };
        state.gridEnabled = true;
        state.gridSize = 10;
        state.selection = { type: 'rect', x: 10, y: 10, w: 20, h: 20 };
        let event = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 8730, pointerType: 'mouse', button: 0, buttons: 1, clientX: viewCanvasRect.left + state.view.x + 30, clientY: viewCanvasRect.top + state.view.y + 30 });
        startSelectionResize('se', event);
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 8730, pointerType: 'mouse', button: -1, buttons: 1, clientX: event.clientX + 6, clientY: event.clientY + 7 }));
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 8730, pointerType: 'mouse', button: 0, buttons: 0, clientX: event.clientX + 6, clientY: event.clientY + 7 }));
        const resizedSelection = [state.selection.x, state.selection.y, state.selection.w, state.selection.h];

        const floatingCanvas = createLayerSurface(20, 20);
        state.selection = { type: 'rect', x: 10, y: 10, w: 20, h: 20 };
        state.floating = { canvas: floatingCanvas, x: 10, y: 10, w: 20, h: 20, angle: 0, layerIndex: 0, mask: null };
        event = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 8731, pointerType: 'mouse', button: 0, buttons: 1, clientX: viewCanvasRect.left + state.view.x + 30, clientY: viewCanvasRect.top + state.view.y + 30 });
        startFloatingResize('se', event);
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 8731, pointerType: 'mouse', button: -1, buttons: 1, clientX: event.clientX + 6, clientY: event.clientY + 8 }));
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 8731, pointerType: 'mouse', button: 0, buttons: 0, clientX: event.clientX + 6, clientY: event.clientY + 8 }));
        const resizedFloating = [state.floating.x, state.floating.y, state.floating.w, state.floating.h];

        state.floating = null;
        state.selection = null;
        event = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 8732, pointerType: 'mouse', button: 0, buttons: 1, clientX: viewCanvasRect.left + state.view.x + state.canvasW, clientY: viewCanvasRect.top + state.view.y + state.canvasH });
        startCanvasResize('se', event);
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: 8732, pointerType: 'mouse', button: -1, buttons: 1, clientX: event.clientX + 13, clientY: event.clientY + 14 }));
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 8732, pointerType: 'mouse', button: 0, buttons: 0, clientX: event.clientX + 13, clientY: event.clientY + 14 }));
        return {
          resizedSelection,
          resizedFloating,
          canvasSize: [state.canvasW, state.canvasH],
          resizeGestureActive: canvasResizeGestureActive || selectionResizeGestureActive || floatingResizeGestureActive,
        };
      })()`);
      assert.deepEqual(result.resizedSelection, [10, 10, 30, 30]);
      assert.deepEqual(result.resizedFloating, [10, 10, 30, 30]);
      assert.deepEqual(result.canvasSize, [110, 90]);
      assert.equal(result.resizeGestureActive, false);
    },
  },
  {
    freshPage: true,
    name: 'grid lines adapt their density at low zoom instead of disappearing',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const previous = { view: { ...state.view }, canvasW: state.canvasW, canvasH: state.canvasH, gridSize: state.gridSize, gridEnabled: state.gridEnabled };
        const positions = { vertical: [], horizontal: [] };
        let pending = null;
        const context = {
          save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, setLineDash() {}, stroke() {},
          moveTo(x, y) { pending = { x, y }; },
          lineTo(x, y) {
            if (!pending) return;
            if (Math.abs(x - pending.x) < 1e-8) positions.vertical.push(x);
            else if (Math.abs(y - pending.y) < 1e-8) positions.horizontal.push(y);
            pending = null;
          },
        };
        try {
          state.canvasW = 1000;
          state.canvasH = 800;
          state.gridSize = 1;
          state.gridEnabled = true;
          state.view = { x: 30, y: 20, scale: 0.2 };
          drawGrid(context);
          const unique = values => [...new Set(values)].sort((a, b) => a - b);
          const vertical = unique(positions.vertical);
          const horizontal = unique(positions.horizontal);
          return {
            verticalCount: vertical.length,
            horizontalCount: horizontal.length,
            verticalIntervals: vertical.slice(1).map((value, index) => value - vertical[index]),
            horizontalIntervals: horizontal.slice(1).map((value, index) => value - horizontal[index]),
          };
        } finally {
          state.view = previous.view;
          state.canvasW = previous.canvasW;
          state.canvasH = previous.canvasH;
          state.gridSize = previous.gridSize;
          state.gridEnabled = previous.gridEnabled;
        }
      })()`);
      assert.ok(result.verticalCount > 10, 'vertical grid lines must remain visible at low zoom');
      assert.ok(result.horizontalCount > 10, 'horizontal grid lines must remain visible at low zoom');
      assert.ok(result.verticalIntervals.every(interval => interval >= 2 - 1e-8));
      assert.ok(result.horizontalIntervals.every(interval => interval >= 2 - 1e-8));
    },
  },
  {
    freshPage: true,
    name: 'grid lines remain evenly spaced and crisp on the backing pixel grid at fractional zoom and HiDPI scale',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const previous = {
          dprX: DPRX,
          dprY: DPRY,
          view: { ...state.view },
          canvasW: state.canvasW,
          canvasH: state.canvasH,
          gridSize: state.gridSize,
          gridEnabled: state.gridEnabled,
        };
        const changed = pixel => pixel[0] !== 128 || pixel[1] !== 128 || pixel[2] !== 128;
        const collectRuns = (data, length) => {
          const runs = [];
          let start = -1;
          for (let index = 0; index < length; index++) {
            const offset = index * 4;
            const painted = data[offset] !== 128 || data[offset + 1] !== 128 || data[offset + 2] !== 128;
            if (painted && start < 0) start = index;
            if (!painted && start >= 0) {
              runs.push({ start, width: index - start });
              start = -1;
            }
          }
          if (start >= 0) runs.push({ start, width: length - start });
          return runs;
        };
        const createGridCanvas = () => {
          const canvas = document.createElement('canvas');
          canvas.width = Math.ceil(viewW * DPRX);
          canvas.height = Math.ceil(viewH * DPRY);
          const context = canvas.getContext('2d');
          context.setTransform(DPRX, 0, 0, DPRY, 0, 0);
          context.fillStyle = 'rgb(128, 128, 128)';
          context.fillRect(0, 0, viewW, viewH);
          drawGrid(context);
          return { canvas, context };
        };
        const renderVisibility = (dprX, dprY) => {
          DPRX = dprX;
          DPRY = dprY;
          state.canvasW = 100;
          state.canvasH = 100;
          state.gridSize = 1;
          state.gridEnabled = true;
          state.view = { x: 80.25, y: 60.25, scale: 1 };
          const { context } = createGridCanvas();
          const dashY = Math.max(1, Math.round(DPRY));
          const sampleY = Math.floor(state.view.y * DPRY) + 2 * dashY + Math.floor(dashY / 2);
          const firstLineX = Math.floor((state.view.x + state.gridSize * state.view.scale) * DPRX);
          const verticalWidth = Math.min(Math.max(1, Math.round(DPRX)), Math.max(1, Math.floor(state.gridSize * state.view.scale * DPRX / 2)));
          const linePixel = context.getImageData(firstLineX, sampleY, 1, 1).data;
          const gapPixel = context.getImageData(firstLineX + verticalWidth, sampleY, 1, 1).data;
          return { lineChanged: changed(linePixel), gapChanged: changed(gapPixel) };
        };
        const renderCrispness = (dprX, dprY) => {
          DPRX = dprX;
          DPRY = dprY;
          state.canvasW = 160;
          state.canvasH = 120;
          state.gridSize = 5;
          state.gridEnabled = true;
          state.view = { x: 80.25, y: 60.25, scale: 1.1 };
          const { canvas, context } = createGridCanvas();
          const dashX = Math.max(1, Math.round(DPRX));
          const dashY = Math.max(1, Math.round(DPRY));
          const sampleY = Math.floor(state.view.y * DPRY) + 2 * dashY + Math.floor(dashY / 2);
          const sampleX = Math.floor(state.view.x * DPRX) + 2 * dashX + Math.floor(dashX / 2);
          const verticalData = context.getImageData(0, sampleY, canvas.width, 1).data;
          const horizontalData = context.getImageData(sampleX, 0, 1, canvas.height).data;
          const stepX = state.gridSize * state.view.scale * DPRX;
          const stepY = state.gridSize * state.view.scale * DPRY;
          const expectedVerticalWidth = Math.min(Math.max(1, Math.round(DPRX)), Math.max(1, Math.floor(stepX / 2)));
          const expectedHorizontalWidth = Math.min(Math.max(1, Math.round(DPRY)), Math.max(1, Math.floor(stepY / 2)));
          const documentLeft = Math.ceil(state.view.x * DPRX);
          const documentRight = Math.floor((state.view.x + state.canvasW * state.view.scale) * DPRX);
          const documentTop = Math.ceil(state.view.y * DPRY);
          const documentBottom = Math.floor((state.view.y + state.canvasH * state.view.scale) * DPRY);
          const verticalRuns = collectRuns(verticalData, canvas.width)
            .filter(run => run.start >= documentLeft + expectedVerticalWidth && run.start + run.width <= documentRight - expectedVerticalWidth)
            .map(run => run.width);
          const horizontalRuns = collectRuns(horizontalData, canvas.height)
            .filter(run => run.start >= documentTop + expectedHorizontalWidth && run.start + run.width <= documentBottom - expectedHorizontalWidth)
            .map(run => run.width);
          return { dprX, dprY, expectedVerticalWidth, expectedHorizontalWidth, verticalRuns, horizontalRuns };
        };
        try {
          DPRX = 2;
          DPRY = 2;
          state.canvasW = 200;
          state.canvasH = 100;
          state.gridSize = 2;
          state.gridEnabled = true;
          state.view = { x: 60.25, y: 40.25, scale: 1.25 };
          const { canvas, context } = createGridCanvas();

          const horizontalSampleY = Math.round((state.view.y + 1.75) * DPRY);
          const verticalCenters = collectRuns(
            context.getImageData(0, horizontalSampleY, canvas.width, 1).data,
            canvas.width,
          ).map(run => run.start + run.width / 2)
            .filter(center => center > 150 && center < (state.view.x + state.canvasW * state.view.scale) * DPRX - 10);
          const verticalIntervals = verticalCenters.slice(1).map((center, index) => center - verticalCenters[index]);

          const verticalSampleX = Math.round((state.view.x + 1.75) * DPRX);
          const horizontalCenters = collectRuns(
            context.getImageData(verticalSampleX, 0, 1, canvas.height).data,
            canvas.height,
          ).map(run => run.start + run.width / 2)
            .filter(center => center > 100 && center < (state.view.y + state.canvasH * state.view.scale) * DPRY - 10);
          const horizontalIntervals = horizontalCenters.slice(1).map((center, index) => center - horizontalCenters[index]);

          const visibility = {
            standard: renderVisibility(1, 1),
            hidpi: renderVisibility(2, 2),
            anisotropic: renderVisibility(2, 1.5),
          };
          const crispness = [renderCrispness(1.25, 1.5), renderCrispness(1.75, 2.5)];
          return {
            dprX: 2,
            dprY: 2,
            expectedInterval: 5,
            verticalCenters,
            horizontalCenters,
            verticalIntervals,
            horizontalIntervals,
            visibility,
            crispness,
          };
        } finally {
          DPRX = previous.dprX;
          DPRY = previous.dprY;
          state.view = previous.view;
          state.canvasW = previous.canvasW;
          state.canvasH = previous.canvasH;
          state.gridSize = previous.gridSize;
          state.gridEnabled = previous.gridEnabled;
        }
      })()`);
      assert.equal(result.dprX, 2);
      assert.equal(result.dprY, 2);
      assert.equal(result.expectedInterval, 5);
      assert.ok(result.verticalIntervals.length >= 8, 'the sample must include enough vertical grid lines');
      assert.ok(result.horizontalIntervals.length >= 8, 'the sample must include enough horizontal grid lines');
      assert.ok(result.verticalIntervals.every(interval => interval === 5),
        `vertical grid intervals must be evenly snapped to five backing pixels: ${result.verticalIntervals.join(', ')}`);
      assert.ok(result.horizontalIntervals.every(interval => interval === 5),
        `horizontal grid intervals must be evenly snapped to five backing pixels: ${result.horizontalIntervals.join(', ')}`);
      assert.equal(result.visibility.standard.lineChanged, true, 'adaptive density must retain visible grid references when one cell is below the minimum spacing');
      assert.equal(result.visibility.hidpi.lineChanged, true, 'a one-document-pixel cell is visible when it spans two backing pixels');
      assert.equal(result.visibility.anisotropic.lineChanged, true, 'the vertical line family follows the horizontal backing scale');
      assert.equal(result.visibility.anisotropic.gapChanged, false, 'the horizontal line family stays hidden when its physical spacing is below threshold');
      for (const sample of result.crispness) {
        assert.ok(sample.verticalRuns.length >= 10, `expected vertical lines at DPR ${sample.dprX}/${sample.dprY}`);
        assert.ok(sample.horizontalRuns.length >= 10, `expected horizontal lines at DPR ${sample.dprX}/${sample.dprY}`);
        assert.ok(sample.verticalRuns.every(width => width === sample.expectedVerticalWidth),
          `vertical strokes should occupy whole backing pixels at DPR ${sample.dprX}: ${sample.verticalRuns.join(', ')}`);
        assert.ok(sample.horizontalRuns.every(width => width === sample.expectedHorizontalWidth),
          `horizontal strokes should occupy whole backing pixels at DPR ${sample.dprY}: ${sample.horizontalRuns.join(', ')}`);
      }
    },
  },
  {
    freshPage: true,
    name: 'changing grid size while the grid is hidden does not redraw until the grid is enabled',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await nextFrame();
        const originalDrawBase = drawBase;
        let redraws = 0;
        drawBase = (...args) => {
          redraws++;
          return originalDrawBase(...args);
        };
        try {
          const toggle = document.querySelector('[data-act="toggleGrid"]');
          const input = document.querySelector('#gridSizeInput');
          state.gridEnabled = false;
          toggle.classList.remove('active');
          toggle.setAttribute('aria-pressed', 'false');
          const nextSize = state.gridSize + 1;
          input.value = String(nextSize);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await nextFrame();
          const redrawsWhileHidden = redraws;

          input.dispatchEvent(new Event('input', { bubbles: true }));
          await nextFrame();
          const redrawsForUnchangedValue = redraws - redrawsWhileHidden;

          toggle.click();
          await nextFrame();
          const redrawsAfterShowingGrid = redraws - redrawsWhileHidden - redrawsForUnchangedValue;
          const sizeAfterShowingGrid = state.gridSize;
          const gridEnabledAfterShowing = state.gridEnabled;

          toggle.click();
          await nextFrame();
          return {
            redrawsWhileHidden,
            redrawsForUnchangedValue,
            redrawsAfterShowingGrid,
            sizeAfterShowingGrid,
            gridEnabledAfterShowing,
            gridEnabledAfterCleanup: state.gridEnabled,
          };
        } finally {
          drawBase = originalDrawBase;
        }
      })()`);
      assert.equal(result.redrawsWhileHidden, 0);
      assert.equal(result.redrawsForUnchangedValue, 0);
      assert.equal(result.redrawsAfterShowingGrid, 1);
      assert.equal(result.sizeAfterShowingGrid, 11);
      assert.equal(result.gridEnabledAfterShowing, true);
      assert.equal(result.gridEnabledAfterCleanup, false);
    },
  },


  {
    freshPage: true,
    name: 'panning rebases incrementally after wheel zoom and zoom fit, and Escape preserves the current selection',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(200, 150, '00000000');
        state.view = { x: 110, y: 85, scale: 1 };
        state.selection = { type: 'rect', x: 12, y: 14, w: 30, h: 20 };
        renderBase();
        refreshCanvasRect();
        const rect = { ...viewCanvasRect };
        const startX = rect.left + 42;
        const startY = rect.top + 36;
        const pointerId = 8801;
        __sendPointer(viewCanvas, 'pointerdown', startX, startY, pointerId, 1);
        __sendPointer(document, 'pointermove', startX + 20, startY + 12, pointerId, 1, { buttons: 4 });
        const beforeWheel = [state.view.x, state.view.y];
        const wheel = new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          clientX: startX + 20,
          clientY: startY + 12,
          deltaY: -240,
        });
        viewCanvas.dispatchEvent(wheel);
        const afterWheel = [state.view.x, state.view.y, state.view.scale];
        __sendPointer(document, 'pointermove', startX + 30, startY + 7, pointerId, 1, { buttons: 4 });
        const afterWheelMove = [state.view.x, state.view.y];
        const expectedAfterWheelMove = [afterWheel[0] + 10, afterWheel[1] - 5];
        zoomFit();
        const afterFit = [state.view.x, state.view.y, state.view.scale];
        __sendPointer(document, 'pointermove', startX + 36, startY + 11, pointerId, 1, { buttons: 4 });
        const afterFitMove = [state.view.x, state.view.y];
        const expectedAfterFitMove = [afterFit[0] + 6, afterFit[1] + 4];
        const escape = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape', code: 'Escape' });
        window.dispatchEvent(escape);
        const restoredAfterEscape = [state.view.x, state.view.y];
        __sendPointer(document, 'pointercancel', startX + 36, startY + 11, pointerId, 1);
        const panStartX = rect.left + 35;
        const panStartY = rect.top + 29;
        const startAfterEscape = [state.view.x, state.view.y];
        const finalPointerId = 8812;
        __sendPointer(viewCanvas, 'pointerdown', panStartX, panStartY, finalPointerId, 1);
        __sendPointer(document, 'pointermove', panStartX + 20, panStartY + 10, finalPointerId, 1, { buttons: 4 });
        const beforeFinalPointerUp = [state.view.x, state.view.y];
        __sendPointer(document, 'pointerup', panStartX + 50, panStartY + 25, finalPointerId, 1);
        const afterFinalPointerUp = [state.view.x, state.view.y];
        const expectedFinalPointerUp = [startAfterEscape[0] + 50, startAfterEscape[1] + 25];
        const modalResults = [];
        for (const id of ['saveProgressOverlay', 'documentLoadOverlay']) {
          const overlay = document.getElementById(id);
          overlay.classList.add('open');
          const beforeModal = [state.view.x, state.view.y, state.view.scale];
          const modalWheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 500, clientY: 400, deltaY: -180 });
          overlay.dispatchEvent(modalWheel);
          const modalPanId = id === 'saveProgressOverlay' ? 8813 : 8814;
          __sendPointer(overlay, 'pointerdown', 500, 400, modalPanId, 1);
          const panStartedBehindModal = !!panning;
          __sendPointer(overlay, 'pointerup', 500, 400, modalPanId, 1);
          modalResults.push({ id, wheelPrevented: modalWheel.defaultPrevented, viewUnchanged: JSON.stringify(beforeModal) === JSON.stringify([state.view.x, state.view.y, state.view.scale]), panStartedBehindModal });
          overlay.classList.remove('open');
        }
        return {
          beforeWheel,
          afterWheel,
          afterWheelMove,
          expectedAfterWheelMove,
          afterFit,
          afterFitMove,
          expectedAfterFitMove,
          restoredAfterEscape,
          selection: state.selection ? [state.selection.x, state.selection.y, state.selection.w, state.selection.h] : null,
          panActive: !!panning,
          escapePrevented: escape.defaultPrevented,
          wheelPrevented: wheel.defaultPrevented,
          beforeFinalPointerUp,
          afterFinalPointerUp,
          expectedFinalPointerUp,
          modalResults,
        };
      })()`);
      assert.ok(result.afterWheel[2] > 1.2);
      assert.ok(Math.abs(result.afterWheelMove[0] - result.expectedAfterWheelMove[0]) < 1e-8);
      assert.ok(Math.abs(result.afterWheelMove[1] - result.expectedAfterWheelMove[1]) < 1e-8);
      assert.ok(Math.abs(result.afterFitMove[0] - result.expectedAfterFitMove[0]) < 1e-8);
      assert.ok(Math.abs(result.afterFitMove[1] - result.expectedAfterFitMove[1]) < 1e-8);
      assert.deepEqual(result.restoredAfterEscape, result.afterFit.slice(0, 2));
      assert.deepEqual(result.selection, [12, 14, 30, 20]);
      assert.equal(result.panActive, false);
      assert.equal(result.escapePrevented, true);
      assert.equal(result.wheelPrevented, true);
      assert.ok(Math.abs(result.afterFinalPointerUp[0] - result.expectedFinalPointerUp[0]) < 1e-8);
      assert.ok(Math.abs(result.afterFinalPointerUp[1] - result.expectedFinalPointerUp[1]) < 1e-8);
      assert.deepEqual(result.modalResults, [
        { id: 'saveProgressOverlay', wheelPrevented: false, viewUnchanged: true, panStartedBehindModal: false },
        { id: 'documentLoadOverlay', wheelPrevented: false, viewUnchanged: true, panStartedBehindModal: false },
      ]);
    },
  },
  {
    freshPage: true,
    name: 'middle-button pan applies the release position before ending while another mouse button remains held',
    run: async browser => {
      const point = await browser.evaluate(`(() => {
        initCanvas(160, 120, '00000000');
        state.view = { x: 100, y: 75, scale: 1 };
        renderBase();
        const rect = viewCanvas.getBoundingClientRect();
        return { x: rect.left + 35, y: rect.top + 28 };
      })()`);
      try {
        await browser.mouseDown(point.x, point.y, { button: 'middle' });
        await browser.mouseMove(point.x + 18, point.y + 9);
        const beforeRelease = await browser.evaluate(`({ view: [state.view.x, state.view.y], active: !!panning })`);
        await browser.mouseDown(point.x + 18, point.y + 9, { button: 'left' });
        await browser.mouseUp(point.x + 50, point.y + 25, { button: 'middle' });
        const afterRelease = await browser.evaluate(`({ view: [state.view.x, state.view.y], active: !!panning })`);
        await browser.mouseMove(point.x + 80, point.y + 55);
        const afterFurtherMove = await browser.evaluate(`({ view: [state.view.x, state.view.y], active: !!panning })`);
        assert.deepEqual(beforeRelease, { view: [118, 84], active: true });
        assert.deepEqual(afterRelease, { view: [150, 100], active: false });
        assert.deepEqual(afterFurtherMove, afterRelease);
      } finally {
        await browser.releaseAllMouseButtons();
      }
    },
  },
  {
    freshPage: true,
    name: 'panning switches to grabbing and restores the active tool cursor afterward',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(160, 120, '00000000');
        setTool('stylus');
        state.view = { x: 80, y: 60, scale: 1 };
        renderBase();
        refreshCanvasRect();
        const rect = { ...viewCanvasRect };
        const x = rect.left + state.view.x + 30;
        const y = rect.top + state.view.y + 25;
        __sendPointer(viewCanvas, 'pointermove', x, y, 8810, -1, { buttons: 0 });
        const cursorBeforePan = viewCanvas.style.cursor;
        const brushBeforePan = $('#brushCursor').style.display;
        __sendPointer(viewCanvas, 'pointerdown', x, y, 8811, 1, { buttons: 4 });
        const cursorDuringPan = viewCanvas.style.cursor;
        const brushDuringPan = $('#brushCursor').style.display;
        window.dispatchEvent(new MouseEvent('mouseup', {
          bubbles: true, cancelable: true, button: 1, buttons: 0, clientX: x, clientY: y,
        }));
        __sendPointer(document, 'pointercancel', x, y, 8811, 1);
        return {
          cursorBeforePan,
          brushBeforePan,
          cursorDuringPan,
          brushDuringPan,
          cursorAfterPan: viewCanvas.style.cursor,
          brushAfterPan: $('#brushCursor').style.display,
          panActive: !!panning,
        };
      })()`);
      assert.equal(result.cursorBeforePan, 'none');
      assert.equal(result.brushBeforePan, 'block');
      assert.equal(result.cursorDuringPan, 'grabbing');
      assert.equal(result.brushDuringPan, 'none');
      assert.equal(result.cursorAfterPan, 'none');
      assert.equal(result.brushAfterPan, 'block');
      assert.equal(result.panActive, false);
    },
  },
  {
    freshPage: true,
    name: 'shared drag remains active when a secondary mouse button is released before the initiating button',
    run: async browser => {
      const start = await browser.evaluate(`(() => {
        initCanvas(100, 80, '00000000');
        state.view = { x: 80, y: 60, scale: 1 };
        setTool('arrow');
        renderBase();
        refreshCanvasRect();
        return {
          x: viewCanvasRect.left + state.view.x + state.canvasW,
          y: viewCanvasRect.top + state.view.y + state.canvasH,
        };
      })()`);
      await browser.mouseDown(start.x, start.y, { button: 'left' });
      await browser.mouseMove(start.x + 20, start.y + 10);
      await browser.mouseDown(start.x + 20, start.y + 10, { button: 'right' });
      await browser.mouseUp(start.x + 20, start.y + 10, { button: 'right' });
      const afterSecondaryRelease = await browser.evaluate(`({
        active: canvasResizeGestureActive,
        preview: canvasResizePreview && [canvasResizePreview.w, canvasResizePreview.h],
      })`);
      await browser.mouseMove(start.x + 30, start.y + 20);
      const afterContinuedMove = await browser.evaluate(`({
        active: canvasResizeGestureActive,
        preview: canvasResizePreview && [canvasResizePreview.w, canvasResizePreview.h],
      })`);
      await browser.mouseUp(start.x + 30, start.y + 20, { button: 'left' });
      const afterInitiatingRelease = await browser.evaluate(`({
        active: canvasResizeGestureActive,
        preview: canvasResizePreview,
        dimensions: [state.canvasW, state.canvasH],
        pointerDragActive: activePointerDragCancel !== null,
      })`);
      assert.deepEqual(afterSecondaryRelease, { active: true, preview: [120, 90] });
      assert.deepEqual(afterContinuedMove, { active: true, preview: [130, 100] });
      assert.equal(afterInitiatingRelease.active, false);
      assert.equal(afterInitiatingRelease.preview, null);
      assert.deepEqual(afterInitiatingRelease.dimensions, [130, 100]);
      assert.equal(afterInitiatingRelease.pointerDragActive, false);
    },
  },
  {
    freshPage: true,
    name: 'shared drag ends on the initiating mouse button release while another button remains held',
    run: async browser => {
      const start = await browser.evaluate(`(() => {
        initCanvas(100, 80, '00000000');
        state.view = { x: 80, y: 60, scale: 1 };
        setTool('arrow');
        renderBase();
        refreshCanvasRect();
        return {
          x: viewCanvasRect.left + state.view.x + state.canvasW,
          y: viewCanvasRect.top + state.view.y + state.canvasH,
        };
      })()`);
      await browser.mouseDown(start.x, start.y, { button: 'left' });
      await browser.mouseMove(start.x + 20, start.y + 10);
      await browser.mouseDown(start.x + 20, start.y + 10, { button: 'right' });
      await browser.mouseUp(start.x + 20, start.y + 10, { button: 'left' });
      const afterInitiatingRelease = await browser.evaluate(`({
        active: canvasResizeGestureActive,
        preview: canvasResizePreview,
        dimensions: [state.canvasW, state.canvasH],
        pointerDragActive: activePointerDragCancel !== null,
      })`);
      await browser.mouseMove(start.x + 70, start.y + 60);
      const stableAfterRelease = await browser.evaluate(`({
        dimensions: [state.canvasW, state.canvasH],
        active: canvasResizeGestureActive,
        preview: canvasResizePreview,
      })`);
      await browser.mouseUp(start.x + 70, start.y + 60, { button: 'right' });
      assert.equal(afterInitiatingRelease.active, false);
      assert.equal(afterInitiatingRelease.preview, null);
      assert.deepEqual(afterInitiatingRelease.dimensions, [120, 90]);
      assert.equal(afterInitiatingRelease.pointerDragActive, false);
      assert.deepEqual(stableAfterRelease, { dimensions: [120, 90], active: false, preview: null });
    },
  },
  {
    freshPage: true,
    name: 'canvas resize rebases its dimensions and origin when the viewport is zoomed mid-drag',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(100, 80, '00000000');
        state.view = { x: 80, y: 60, scale: 1 };
        setTool('arrow');
        renderBase();
        refreshCanvasRect();
        const rect = { ...viewCanvasRect };
        const startX = rect.left + state.view.x + state.canvasW;
        const startY = rect.top + state.view.y + state.canvasH;
        const pointerId = 8804;
        __sendPointer(viewCanvas, 'pointerdown', startX, startY, pointerId, 0);
        const started = canvasResizeGestureActive;
        __sendPointer(document, 'pointermove', startX + 20, startY + 10, pointerId, -1, { buttons: 1 });
        const beforeZoom = [canvasResizePreview?.w, canvasResizePreview?.h];
        const wheel = new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          clientX: startX + 20,
          clientY: startY + 10,
          deltaY: -240,
        });
        viewCanvas.dispatchEvent(wheel);
        const afterZoom = [state.view.x, state.view.y, state.view.scale];
        __sendPointer(document, 'pointermove', startX + 30, startY + 20, pointerId, -1, { buttons: 1 });
        const afterMove = [canvasResizePreview?.w, canvasResizePreview?.h, state.view.x, state.view.y];
        const expectedDimensions = [120 + Math.round(10 / afterZoom[2]), 90 + Math.round(10 / afterZoom[2])];
        const pointerUp = __sendPointer(document, 'pointerup', startX + 30, startY + 20, pointerId, 0);
        return {
          started,
          beforeZoom,
          afterZoom,
          afterMove,
          expectedDimensions,
          pointerUp,
          dimensions: [state.canvasW, state.canvasH],
          previewCleared: canvasResizePreview === null,
          gestureCleared: !canvasResizeGestureActive,
          historyIndex: state.historyIndex,
          scaleAfterCommit: state.view.scale,
          viewAfterCommit: [state.view.x, state.view.y],
        };
      })()`);
      assert.equal(result.started, true);
      assert.deepEqual(result.beforeZoom, [120, 90]);
      assert.ok(result.afterZoom[2] > 1.2);
      assert.deepEqual(result.afterMove.slice(0, 2), result.expectedDimensions);
      assert.ok(Math.abs(result.afterMove[2] - result.afterZoom[0]) < 1e-8);
      assert.ok(Math.abs(result.afterMove[3] - result.afterZoom[1]) < 1e-8);
      assert.deepEqual(result.dimensions, result.expectedDimensions);
      assert.equal(result.previewCleared, true);
      assert.equal(result.gestureCleared, true);
      assert.equal(result.historyIndex, 1);
      assert.ok(Math.abs(result.scaleAfterCommit - result.afterZoom[2]) < 1e-12);
    },
  },
  {
    freshPage: true,
    name: 'Escape cancels canvas resize after zoom while preserving the new viewport transform and selection',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(100, 80, '00000000');
        state.view = { x: 80, y: 60, scale: 1 };
        state.selection = { type: 'rect', x: 12, y: 10, w: 24, h: 18 };
        setTool('arrow');
        renderBase();
        refreshCanvasRect();
        const rect = { ...viewCanvasRect };
        const startX = rect.left + state.view.x;
        const startY = rect.top + state.view.y + 40;
        const pointerId = 8805;
        __sendPointer(viewCanvas, 'pointerdown', startX, startY, pointerId, 0);
        const started = canvasResizeGestureActive;
        __sendPointer(document, 'pointermove', startX - 20, startY, pointerId, -1, { buttons: 1 });
        const beforeZoom = [canvasResizePreview?.w, canvasResizePreview?.h, canvasResizePreview?.offX];
        const wheel = new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          clientX: startX - 20,
          clientY: startY,
          deltaY: -240,
        });
        viewCanvas.dispatchEvent(wheel);
        const afterZoom = [state.view.x, state.view.y, state.view.scale];
        __sendPointer(document, 'pointermove', startX - 30, startY + 5, pointerId, -1, { buttons: 1 });
        const afterZoomMove = [canvasResizePreview?.w, canvasResizePreview?.h, canvasResizePreview?.offX];
        zoomFit();
        const afterFit = [state.view.x, state.view.y, state.view.scale];
        __sendPointer(document, 'pointermove', startX - 36, startY + 9, pointerId, -1, { buttons: 1 });
        const beforeEscape = {
          dimensions: [canvasResizePreview?.w, canvasResizePreview?.h],
          offset: [canvasResizePreview?.offX, canvasResizePreview?.offY],
          view: [state.view.x, state.view.y, state.view.scale],
        };
        const escape = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape', code: 'Escape' });
        window.dispatchEvent(escape);
        __sendPointer(document, 'pointercancel', startX - 36, startY + 9, pointerId, 0);
        return {
          started,
          beforeZoom,
          afterZoom,
          afterZoomMove,
          afterFit,
          beforeEscape,
          dimensionsAfterEscape: [state.canvasW, state.canvasH],
          viewAfterEscape: [state.view.x, state.view.y, state.view.scale],
          selectionAfterEscape: state.selection ? [state.selection.x, state.selection.y, state.selection.w, state.selection.h] : null,
          previewCleared: canvasResizePreview === null,
          gestureCleared: !canvasResizeGestureActive,
          pointerDragCleared: activePointerDragCancel === null,
          historyIndex: state.historyIndex,
          escapePrevented: escape.defaultPrevented,
        };
      })()`);
      assert.equal(result.started, true);
      assert.deepEqual(result.beforeZoom, [120, 80, -20]);
      assert.ok(result.afterZoom[2] > 1.2);
      assert.ok(result.afterZoomMove[0] > result.beforeZoom[0]);
      assert.ok(result.afterZoomMove[2] < result.beforeZoom[2]);
      assert.ok(result.afterFit[2] > 0);
      assert.ok(result.beforeEscape.dimensions[0] > result.afterZoomMove[0]);
      assert.deepEqual(result.dimensionsAfterEscape, [100, 80]);
      assert.ok(Math.abs(result.viewAfterEscape[0] - (result.beforeEscape.view[0] - result.beforeEscape.offset[0] * result.beforeEscape.view[2])) < 1e-8);
      assert.ok(Math.abs(result.viewAfterEscape[1] - (result.beforeEscape.view[1] - result.beforeEscape.offset[1] * result.beforeEscape.view[2])) < 1e-8);
      assert.ok(Math.abs(result.viewAfterEscape[2] - result.beforeEscape.view[2]) < 1e-12);
      assert.deepEqual(result.selectionAfterEscape, [12, 10, 24, 18]);
      assert.equal(result.previewCleared, true);
      assert.equal(result.gestureCleared, true);
      assert.equal(result.pointerDragCleared, true);
      assert.equal(result.historyIndex, 0);
      assert.equal(result.escapePrevented, true);
    },
  },


  {
    freshPage: true,
    name: 'rectangular selection resize rebases across zoom and keeps the flipped handle attached',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(120, 90, '00000000');
        setTool('select');
        state.view = { x: 25, y: 20, scale: 1 };
        state.selection = { type: 'rect', x: 30, y: 20, w: 20, h: 20 };
        renderBase();
        refreshCanvasRect();
        const startX = viewCanvasRect.left + state.view.x + 50;
        const startY = viewCanvasRect.top + state.view.y + 40;
        __sendPointer(viewCanvas, 'pointerdown', startX, startY, 98101, 0);
        __sendPointer(document, 'pointermove', startX - 30, startY + 5, 98101, 0);
        const beforeZoom = [state.selection.x, state.selection.y, state.selection.w, state.selection.h];
        document.dispatchEvent(new WheelEvent('wheel', {
          bubbles: true, cancelable: true, clientX: startX - 30, clientY: startY + 5,
          deltaY: -Math.log(2) / 0.0015,
        }));
        const afterZoom = [state.selection.x, state.selection.y, state.selection.w, state.selection.h];
        const scaleAfterZoom = state.view.scale;
        __sendPointer(document, 'pointermove', startX - 40, startY + 5, 98101, 0);
        const afterMove = [state.selection.x, state.selection.y, state.selection.w, state.selection.h];
        __sendPointer(document, 'pointerup', startX - 40, startY + 5, 98101, 0);
        return {
          beforeZoom,
          afterZoom,
          afterMove,
          scaleAfterZoom,
          gestureCleared: !selectionResizeGestureActive && selectionResizeGestureRebase === null,
          historyIndex: state.historyIndex,
        };
      })()`);
      assert.deepEqual(result.beforeZoom, [20, 20, 10, 25]);
      assert.deepEqual(result.afterZoom, result.beforeZoom);
      assert.ok(Math.abs(result.scaleAfterZoom - 2) < 1e-8);
      assert.deepEqual(result.afterMove, [15, 20, 15, 25]);
      assert.equal(result.gestureCleared, true);
      assert.equal(result.historyIndex, 1);
    },
  },
  {
    freshPage: true,
    name: 'rectangular selection resize applies the final pointerup coordinates without a pointermove',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(80, 60, '00000000');
        setTool('select');
        state.view = { x: 25, y: 20, scale: 1 };
        state.selection = { type: 'rect', x: 10, y: 10, w: 20, h: 20 };
        renderBase();
        refreshCanvasRect();
        const startX = viewCanvasRect.left + state.view.x + 30;
        const startY = viewCanvasRect.top + state.view.y + 30;
        __sendPointer(viewCanvas, 'pointerdown', startX, startY, 98102, 0);
        __sendPointer(document, 'pointerup', startX + 10, startY + 10, 98102, 0);
        return {
          selection: [state.selection.x, state.selection.y, state.selection.w, state.selection.h],
          gestureCleared: !selectionResizeGestureActive && selectionResizeGestureRebase === null,
          historyIndex: state.historyIndex,
        };
      })()`);
      assert.deepEqual(result.selection, [10, 10, 30, 30]);
      assert.equal(result.gestureCleared, true);
      assert.equal(result.historyIndex, 1);
    },
  },
  {
    freshPage: true,
    name: 'identical selection replacements and clipped resize no-ops preserve the redo branch',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(80, 60, '00000000');
        setTool('select');
        const first = { type: 'rect', x: 10, y: 8, w: 20, h: 18 };
        state.selection = first;
        pushHistory();
        state.selection = { type: 'rect', x: 40, y: 25, w: 12, h: 10 };
        pushHistory();
        undo();
        const branchAfterUndo = state.history[state.historyIndex + 1];
        finalizeSelection({
          base: state.selection,
          mode: 'replace',
          preview: { type: 'rect', x: 10, y: 8, w: 20, h: 18 },
        });
        const afterIdentical = {
          index: state.historyIndex,
          length: state.history.length,
          sameFuture: state.history[state.historyIndex + 1] === branchAfterUndo,
          selection: [state.selection.x, state.selection.y, state.selection.w, state.selection.h],
        };
        redo();
        const redoSelection = [state.selection.x, state.selection.y, state.selection.w, state.selection.h];

        initCanvas(80, 60, '00000000');
        setTool('select');
        state.selection = { type: 'rect', x: 0, y: 0, w: 80, h: 60 };
        pushHistory();
        state.selection = { type: 'rect', x: 8, y: 7, w: 12, h: 9 };
        pushHistory();
        undo();
        const resizeBranch = state.history[state.historyIndex + 1];
        renderBase();
        refreshCanvasRect();
        const startX = viewCanvasRect.left + state.view.x + 80 * state.view.scale;
        const startY = viewCanvasRect.top + state.view.y + 60 * state.view.scale;
        __sendPointer(viewCanvas, 'pointerdown', startX, startY, 98103, 0);
        __sendPointer(document, 'pointermove', startX + 10, startY + 10, 98103, 0);
        __sendPointer(document, 'pointerup', startX + 10, startY + 10, 98103, 0);
        const afterClippedResize = {
          index: state.historyIndex,
          length: state.history.length,
          sameFuture: state.history[state.historyIndex + 1] === resizeBranch,
          selection: [state.selection.x, state.selection.y, state.selection.w, state.selection.h],
        };
        redo();
        const resizeRedoSelection = [state.selection.x, state.selection.y, state.selection.w, state.selection.h];
        return { afterIdentical, redoSelection, afterClippedResize, resizeRedoSelection };
      })()`);
      assert.deepEqual(result.afterIdentical, {
        index: 1,
        length: 3,
        sameFuture: true,
        selection: [10, 8, 20, 18],
      });
      assert.deepEqual(result.redoSelection, [40, 25, 12, 10]);
      assert.deepEqual(result.afterClippedResize, {
        index: 1,
        length: 3,
        sameFuture: true,
        selection: [0, 0, 80, 60],
      });
      assert.deepEqual(result.resizeRedoSelection, [8, 7, 12, 9]);
    },
  },
  {
    freshPage: true,
    name: 'empty rectangle intersections and subtractions block all pixels and remain stable through history and resize',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(80, 60, '00000000');
        setTool('select');
        state.selection = { type: 'rect', x: 5, y: 5, w: 10, h: 10 };
        pushHistory();
        const base = state.selection;
        finalizeSelection({ base, mode: 'intersect', preview: { type: 'rect', x: 30, y: 25, w: 12, h: 10 } });
        const emptyIntersect = {
          type: state.selection.type,
          count: state.selection.count,
          dimensions: [state.selection.w, state.selection.h],
          inside: isInSelection(7, 7),
          outside: isInSelection(40, 40),
          clipExists: !!makeClip(),
          clipBounds: makeClip()?.bounds ?? null,
          bounds: getMaskBounds(state.selection),
          historyIndex: state.historyIndex,
        };
        undo();
        const undoSelection = state.selection?.type === 'rect'
          ? [state.selection.x, state.selection.y, state.selection.w, state.selection.h]
          : null;
        redo();
        const resized = resizeCanvasSelection(state.selection, { w: 100, h: 90, offX: 0, offY: 0 });
        const resizeResult = [resized.type, resized.w, resized.h, resized.count, resized.tiles.size];
        const croppedRect = resizeCanvasSelection({ type: 'rect', x: 120, y: 100, w: 10, h: 10 }, { w: 100, h: 90, offX: 0, offY: 0 });
        state.selection = { type: 'rect', x: 120, y: 100, w: 10, h: 10 };
        clipSelectionToCanvas();
        const fullyClippedRect = [state.selection.type, state.selection.count, isInSelection(10, 10)];
        const croppedRectResult = [croppedRect.type, croppedRect.count, croppedRect.w, croppedRect.h];
        const emptyBase = createEmptySelectionMask(80, 60);
        state.selection = emptyBase;
        finalizeSelection({ base: emptyBase, mode: 'add', preview: { type: 'rect', x: 20, y: 15, w: 5, h: 6 } });
        const addResult = {
          count: state.selection.count,
          inside: isInSelection(22, 17),
          outside: isInSelection(7, 7),
        };
        state.selection = { type: 'rect', x: 5, y: 5, w: 10, h: 10 };
        finalizeSelection({ base: state.selection, mode: 'subtract', preview: { type: 'rect', x: 0, y: 0, w: 30, h: 30 } });
        const emptySubtract = {
          type: state.selection.type,
          count: state.selection.count,
          inside: isInSelection(7, 7),
          clipExists: !!makeClip(),
        };
        return { emptyIntersect, undoSelection, resizeResult, croppedRectResult, fullyClippedRect, addResult, emptySubtract };
      })()`);
      assert.deepEqual(result.emptyIntersect, {
        type: 'mask',
        count: 0,
        dimensions: [80, 60],
        inside: false,
        outside: false,
        clipExists: true,
        clipBounds: null,
        bounds: null,
        historyIndex: 2,
      });
      assert.deepEqual(result.undoSelection, [5, 5, 10, 10]);
      assert.deepEqual(result.resizeResult, ['mask', 100, 90, 0, 0]);
      assert.deepEqual(result.croppedRectResult, ['mask', 0, 100, 90]);
      assert.deepEqual(result.fullyClippedRect, ['mask', 0, false]);
      assert.deepEqual(result.addResult, { count: 30, inside: true, outside: false });
      assert.deepEqual(result.emptySubtract, { type: 'mask', count: 0, inside: false, clipExists: true });
    },
  },
  {
    freshPage: true,
    name: 'empty selections do not animate or show selection-bound handles and do not allow arrow-tool movement or painting',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(80, 60, '00000000');
        state.selection = createEmptySelectionMask(80, 60);
        setTool('arrow');
        renderBase();
        refreshCanvasRect();
        const startX = viewCanvasRect.left + state.view.x + 40 * state.view.scale;
        const startY = viewCanvasRect.top + state.view.y + 30 * state.view.scale;
        const emptyVisualState = {
          hasPixels: selectionHasPixels(state.selection),
          handles: shouldShowSelHandles(),
          animated: hasAnimatedSelection(),
        };
        __sendPointer(viewCanvas, 'pointerdown', startX, startY, 98104, 0);
        const arrowGestureStarted = !!selectionLiftPending || !!movingFloating || !!activePointerDragCancel;
        state.primary = [255, 0, 0, 255];
        state.stylusSize = 1;
        setTool('stylus');
        __sendPointer(viewCanvas, 'pointerdown', startX, startY, 98105, 0);
        const drawingStarted = !!drawing;
        const pixel = Array.from(activeLayer().canvas.getContext('2d').getImageData(40, 30, 1, 1).data);
        __sendPointer(document, 'pointercancel', startX, startY, 98104, 0);
        __sendPointer(document, 'pointercancel', startX, startY, 98105, 0);
        return { emptyVisualState, arrowGestureStarted, drawingStarted, pixel, allowed: isInSelection(40, 30), clipExists: !!makeClip() };
      })()`);
      assert.deepEqual(result.emptyVisualState, {
        hasPixels: false,
        handles: false,
        animated: false,
      });
      assert.equal(result.arrowGestureStarted, false);
      assert.equal(result.drawingStarted, false);
      assert.deepEqual(result.pixel, [0, 0, 0, 0]);
      assert.equal(result.allowed, false);
      assert.equal(result.clipExists, true);
    },
  },
  {
    freshPage: true,
    name: 'canvas resize handles remain interactive with an empty selection mask',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        initCanvas(80, 60, '00000000');
        state.view = { x: 40, y: 40, scale: 1 };
        state.gridEnabled = false;
        state.selection = createEmptySelectionMask(80, 60);
        setTool('arrow');
        renderBase();
        refreshCanvasRect();
        const before = state.historyIndex;
        const startX = viewCanvasRect.left + state.view.x;
        const startY = viewCanvasRect.top + state.view.y;
        const handle = hitCanvasHandle(state.view.x, state.view.y);
        __sendPointer(viewCanvas, 'pointerdown', startX, startY, 98106, 0);
        const activeAfterDown = canvasResizeGestureActive;
        __sendPointer(document, 'pointermove', startX - 5, startY - 4, 98106, -1);
        __sendPointer(document, 'pointerup', startX - 5, startY - 4, 98106, 0);
        return {
          handle,
          activeAfterDown,
          size: [state.canvasW, state.canvasH],
          selection: [state.selection?.type, state.selection?.w, state.selection?.h, state.selection?.count],
          historyDelta: state.historyIndex - before,
          active: hasActiveDocumentGesture(),
        };
      })()`);
      assert.equal(result.handle, 'nw');
      assert.equal(result.activeAfterDown, true);
      assert.deepEqual(result.size, [85, 64]);
      assert.deepEqual(result.selection, ['mask', 85, 64, 0]);
      assert.equal(result.historyDelta, 1);
      assert.equal(result.active, false);
    },
  },
  {
    freshPage: true,
    name: 'selection marching ants remain visible while outline cache is being built',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const mask = createPackedMask(512, 512);
        for (let y = 0; y < 512; y++) {
          for (let x = y & 1; x < 512; x += 2) {
            const index = y * 512 + x;
            mask.data[index >>> 3] |= 1 << (index & 7);
          }
        }
        mask.count = 131072;
        mask.bounds = { x: 0, y: 0, w: 512, h: 512 };
        const cache = getMaskOutlineCache(mask, 1, 1, false);
        const strokes = [];
        const context = {
          save() {}, restore() {}, setLineDash() {}, translate() {}, scale() {},
          stroke(path) { strokes.push(path); },
        };
        drawMaskMarchingAnts(context, mask, 0, 0, 1);
        const floatingMask = createPackedMask(32, 32);
        maskSetRect(floatingMask, 0, 0, 32, 32);
        maskUpdateRect(floatingMask, 8, 8, 24, 24, 'subtract');
        getMaskBounds(floatingMask);
        const floating = { x: 100, y: 100, w: 32, h: 32, angle: 0, mask: floatingMask };
        const floatingCache = getMaskOutlineCache(floatingMask, 1, 1, true);
        const floatingStrokes = [];
        const floatingContext = {
          save() {}, restore() {}, setLineDash() {},
          stroke(path) { floatingStrokes.push(path); },
        };
        drawFloatingMaskEdges(floatingContext, floating, 0, 0, 1, false);
        const probe = document.createElement('canvas').getContext('2d');
        const previewVisible = !!cache.previewPath && probe.isPointInStroke(cache.previewPath, 0, 0.5);
        const floatingFallbackVisible = !!floatingCache.fallbackPath && probe.isPointInStroke(floatingCache.fallbackPath, 100, 116);
        const floatingHoleHidden = !!floatingCache.fallbackPath && !probe.isPointInStroke(floatingCache.fallbackPath, 108, 116);
        return {
          ready: cache.ready,
          previewSegments: cache.previewSegments,
          previewVisible,
          strokeCalls: strokes.length,
          previewCached: !!cache.previewPath,
          floatingReady: floatingCache.ready,
          floatingPreviewSegments: floatingCache.previewSegments,
          floatingFallbackVisible,
          floatingHoleHidden,
          floatingStrokeCalls: floatingStrokes.length,
        };
      })()`);
      assert.equal(result.ready, false);
      assert.ok(result.previewSegments > 0);
      assert.equal(result.previewVisible, true);
      assert.equal(result.strokeCalls, 2);
      assert.equal(result.previewCached, true);
      assert.equal(result.floatingReady, false);
      assert.equal(result.floatingPreviewSegments, 0);
      assert.equal(result.floatingFallbackVisible, true);
      assert.equal(result.floatingHoleHidden, true);
      assert.equal(result.floatingStrokeCalls, 2);
    },
  },
  {
    freshPage: true,
    name: 'highly fragmented isolated-pixel selection outlines build without per-edge graph allocation',
    run: async browser => {
      const result = await browser.evaluate(`(async () => {
        const mask = createPackedMask(512, 512);
        for (let y = 0; y < 512; y++) {
          for (let x = y & 1; x < 512; x += 2) {
            const index = y * 512 + x;
            mask.data[index >>> 3] |= 1 << (index & 7);
          }
        }
        mask.count = 131072;
        mask.bounds = { x: 0, y: 0, w: 512, h: 512 };
        const started = performance.now();
        const cache = getMaskOutlineCache(mask, 1, 1, false);
        const previewStrokes = [];
        const previewContext = {
          save() {}, restore() {}, setLineDash() {}, translate() {}, scale() {},
          stroke(path) { previewStrokes.push(path); },
        };
        drawMaskMarchingAnts(previewContext, mask, 0, 0, 1);
        const context = document.createElement('canvas').getContext('2d');
        context.lineWidth = 0.25;
        const initialPreview = previewStrokes.length === 2 && cache.previewSegments > 0 && !!cache.previewPath;
        const timeout = 10000;
        while (!cache.ready && performance.now() - started < timeout) {
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
        return {
          ready: cache.ready,
          elapsed: performance.now() - started,
          rowsProcessed: cache.rowsProcessed,
          segments: cache.segments,
          contours: cache.contours,
          closedContours: cache.closedContours,
          openContours: cache.openContours,
          edgeStorageBytes: cache.edgeStorageBytes,
          firstPixelBoundary: context.isPointInStroke(cache.path, 0, 0.5),
          gapHasNoBoundary: !context.isPointInStroke(cache.path, 1.5, 0.5),
          initialPreview,
        };
      })()`);
      assert.equal(result.ready, true, `outline cache did not finish in time: ${JSON.stringify(result)}`);
      assert.ok(result.elapsed < 10000);
      assert.equal(result.segments, 524288);
      assert.equal(result.contours, 131072);
      assert.equal(result.closedContours, 131072);
      assert.equal(result.openContours, 0);
      assert.equal(result.edgeStorageBytes, 0);
      assert.equal(result.firstPixelBoundary, true);
      assert.equal(result.gapHasNoBoundary, true);
      assert.equal(result.initialPreview, true);
    },
  },

  {
    freshPage: true,
    name: 'save and document-load progress panels share visual geometry while preserving their z-order and cancel behavior',
    run: async browser => {
      const result = await browser.evaluate(`(() => {
        const ids = {
          saveOverlay: 'saveProgressOverlay',
          loadOverlay: 'documentLoadOverlay',
          savePanel: 'saveProgressPanel',
          loadPanel: 'documentLoadPanel',
          saveMessage: 'saveProgressMessage',
          loadMessage: 'documentLoadMessage',
          saveProgress: 'saveProgressValue',
          loadProgress: 'documentLoadProgress',
          saveCancel: 'saveProgressCancel',
          loadCancel: 'documentLoadCancel',
        };
        const elements = Object.fromEntries(Object.entries(ids).map(([key, id]) => [key, document.getElementById(id)]));
        for (const key of Object.keys(elements)) if (!elements[key]) throw new Error('Missing progress element: ' + ids[key]);
        elements.saveOverlay.classList.add('open');
        elements.loadOverlay.classList.add('open');
        elements.saveCancel.disabled = true;
        elements.loadCancel.disabled = true;
        const style = (element, pseudo = null) => getComputedStyle(element, pseudo);
        const pick = (computed, properties) => Object.fromEntries(properties.map(property => [property, computed.getPropertyValue(property)]));
        const overlayProperties = ['position', 'inset', 'display', 'align-items', 'justify-content', 'background-color', 'backdrop-filter', 'cursor'];
        const panelProperties = ['display', 'flex-direction', 'gap', 'width', 'padding', 'background-color', 'border-top-width', 'border-top-style', 'border-top-color', 'box-shadow', 'color', 'font-size'];
        const messageProperties = ['line-height', 'overflow-wrap'];
        const progressProperties = ['appearance', 'display', 'width', 'height', 'min-height', 'border-top-width', 'border-top-style', 'border-radius', 'overflow', 'background-color', 'accent-color'];
        const pseudoProperties = ['background-color', 'border-radius', 'transition-duration'];
        const buttonProperties = ['min-width', 'padding', 'border-top-width', 'border-top-style', 'border-top-color', 'border-radius', 'background-color', 'color', 'cursor', 'opacity'];
        const rootFontSizePx = parseFloat(getComputedStyle(document.documentElement).fontSize);
        return {
          overlaysMatch: JSON.stringify(pick(style(elements.saveOverlay), overlayProperties)) === JSON.stringify(pick(style(elements.loadOverlay), overlayProperties)),
          panelsMatch: JSON.stringify(pick(style(elements.savePanel), panelProperties)) === JSON.stringify(pick(style(elements.loadPanel), panelProperties)),
          messagesMatch: JSON.stringify(pick(style(elements.saveMessage), messageProperties)) === JSON.stringify(pick(style(elements.loadMessage), messageProperties)),
          progressMatch: JSON.stringify(pick(style(elements.saveProgress), progressProperties)) === JSON.stringify(pick(style(elements.loadProgress), progressProperties)),
          progressBarsMatch: JSON.stringify(pick(style(elements.saveProgress, '::-webkit-progress-bar'), pseudoProperties)) === JSON.stringify(pick(style(elements.loadProgress, '::-webkit-progress-bar'), pseudoProperties)),
          progressValuesMatch: JSON.stringify(pick(style(elements.saveProgress, '::-webkit-progress-value'), pseudoProperties)) === JSON.stringify(pick(style(elements.loadProgress, '::-webkit-progress-value'), pseudoProperties)),
          openDisplays: [style(elements.saveOverlay).display, style(elements.loadOverlay).display],
          zIndices: [style(elements.saveOverlay).zIndex, style(elements.loadOverlay).zIndex],
          rootFontSizePx,
          saveCancel: pick(style(elements.saveCancel), buttonProperties),
          loadCancel: pick(style(elements.loadCancel), buttonProperties),
        };
      })()`);
      assert.equal(result.overlaysMatch, true);
      assert.equal(result.panelsMatch, true);
      assert.equal(result.messagesMatch, true);
      assert.equal(result.progressMatch, true);
      assert.equal(result.progressBarsMatch, true);
      assert.equal(result.progressValuesMatch, true);
      assert.deepEqual(result.openDisplays, ['flex', 'flex']);
      assert.deepEqual(result.zIndices, ['2100', '2000']);
      assert.ok(Math.abs(parseFloat(result.saveCancel['min-width']) - result.rootFontSizePx * 6) < 0.2);
      assert.ok(Math.abs(parseFloat(result.loadCancel['min-width']) - result.rootFontSizePx * 7) < 0.2);
      assert.equal(result.saveCancel.cursor, 'progress');
      assert.equal(result.loadCancel.cursor, 'wait');
      assert.notEqual(result.saveCancel['background-color'], result.loadCancel['background-color']);
    },
  },
];
