'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ChromiumSession } = require('./support/chromium');
const { browserCaseModules } = require('./support/browser-case-modules');

const root = path.resolve(__dirname, '..');
const outputDirectory = path.join(root, 'test-results', 'performance');
const outputPath = path.join(outputDirectory, 'baseline.json');

const BROWSER_BENCHMARK_SOURCE = "\n(async () => {\n  const width = 512;\n  const height = 384;\n  const results = [];\n  const round = value => Math.round(value * 1000) / 1000;\n  const sortedMedian = values => {\n    const ordered = values.slice().sort((left, right) => left - right);\n    const middle = Math.floor(ordered.length / 2);\n    return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;\n  };\n  const percentile = (values, fraction) => {\n    const ordered = values.slice().sort((left, right) => left - right);\n    return ordered[Math.max(0, Math.ceil(ordered.length * fraction) - 1)];\n  };\n\n  async function measure(name, setup, run, teardown = async () => {}, input = {}) {\n    const warmups = 1;\n    const sampleCount = 5;\n    for (let index = 0; index < warmups; index++) {\n      const context = await setup();\n      try { await run(context); } finally { await teardown(context); }\n    }\n\n    const samples = [];\n    let lastResult = null;\n    for (let index = 0; index < sampleCount; index++) {\n      const context = await setup();\n      try {\n        const startedAt = performance.now();\n        lastResult = await run(context);\n        samples.push(round(performance.now() - startedAt));\n      } finally {\n        await teardown(context);\n      }\n    }\n\n    results.push({\n      name,\n      warmups,\n      sampleCount,\n      samplesMs: samples,\n      medianMs: round(sortedMedian(samples)),\n      minMs: round(Math.min(...samples)),\n      maxMs: round(Math.max(...samples)),\n      p95Ms: round(percentile(samples, 0.95)),\n      input,\n      result: lastResult,\n    });\n  }\n\n  await measure(\n    'canvas-initialize-512x384',\n    async () => null,\n    async () => {\n      initCanvas(width, height, '00000000');\n      return { width: state.canvasW, height: state.canvasH, layers: state.layers.length };\n    },\n    async () => {},\n    { width, height, background: 'transparent' },\n  );\n\n  await measure(\n    'viewport-redraw-512x384',\n    async () => {\n      initCanvas(width, height, '000000FF');\n      state.view = { x: 180, y: 120, scale: 1 };\n      drawBase();\n      return true;\n    },\n    async () => {\n      drawBase();\n      return { viewportWidth: viewCanvas.width, viewportHeight: viewCanvas.height };\n    },\n    async () => {},\n    { canvasWidth: width, canvasHeight: height, viewportWidth: innerWidth, viewportHeight: innerHeight, dpr: devicePixelRatio },\n  );\n\n  const brushPoints = Array.from({ length: 48 }, (_, index) => ({\n    x: 12 + index * 10,\n    y: 190 + Math.round(Math.sin(index * 0.24) * 92),\n  }));\n  await measure(\n    'brush-stroke-48-points-512x384',\n    async () => {\n      const canvas = document.createElement('canvas');\n      canvas.width = width;\n      canvas.height = height;\n      const context = canvas.getContext('2d', { willReadFrequently: true });\n      const transaction = {\n        captureTile() { return { kind: 'empty' }; },\n        markLayerDirty() {},\n      };\n      return {\n        canvas,\n        drawing: {\n          W: width,\n          H: height,\n          ctx: context,\n          color: [228, 54, 76, 255],\n          clip: null,\n          tiles: new Map(),\n          pendingTiles: new Set(),\n          cancelled: false,\n          layer: {},\n          transaction,\n        },\n      };\n    },\n    async context => {\n      const endpoint = await strokePolylineTiledAsync(\n        context.drawing, brushPoints, brushPoints[0].x, brushPoints[0].y, 10, () => {}, 8,\n      );\n      return { endpoint, tilesTouched: context.drawing.tiles.size };\n    },\n    async context => {\n      if (context && context.canvas) {\n        context.canvas.width = 1;\n        context.canvas.height = 1;\n      }\n    },\n    { width, height, brushSize: 10, inputPoints: brushPoints.length, sliceBudgetMs: 8 },\n  );\n\n  await measure(\n    'rectangle-draw-512x384',\n    async () => {\n      initCanvas(width, height, '00000000');\n      const layer = activeLayer();\n      return {\n        gesture: {\n          layer,\n          start: { x: 18, y: 22 },\n          current: { x: 490, y: 356 },\n          degree: 36,\n          square: false,\n          thickness: 5,\n          color: [228, 54, 76, 255],\n        },\n      };\n    },\n    async context => ({\n      changed: drawRectangleOnLayer(context.gesture),\n      historyLength: state.history.length,\n    }),\n    async () => {},\n    { width, height, thickness: 5, cornerDegree: 36 },\n  );\n\n  await measure(\n    'flood-fill-document-512x384',\n    async () => {\n      initCanvas(width, height, '00000000');\n      state.primary = [228, 54, 76, 255];\n      state.sensitivity = 0;\n      return { layer: activeLayer() };\n    },\n    async context => ({\n      changed: await performColorFill(context.layer, 8, 8, 0, null),\n      historyLength: state.history.length,\n    }),\n    async () => {},\n    { width, height, seed: [8, 8], tolerance: 0, source: 'uniform-transparent-layer' },\n  );\n\n  const textContent = ('Paint baseline text wrapping and raster preparation. '.repeat(24) + '\\n').repeat(24);\n  await measure(\n    'text-layout-async-approximately-30k-characters',\n    async () => ({\n      tf: {\n        canvasW: 640,\n        canvasH: 360,\n        fontFamily: state.fontFamily || 'Arial',\n        fontSize: 18,\n        style: { bold: false, italic: false, align: 'left' },\n        latestTextLayout: null,\n        textLayoutCache: new Map(),\n      },\n    }),\n    async context => {\n      const lines = await getTextLayoutLinesAsync(context.tf, textContent, context.tf.canvasW);\n      return { lines: lines.length, characters: textContent.length };\n    },\n    async () => {},\n    { canvasWidth: 640, fontSize: 18, characters: textContent.length },\n  );\n\n  const longUnbrokenText = 'W'.repeat(12000);\n  await measure(\n    'text-layout-long-unbroken-token-12000-graphemes',\n    async () => ({\n      tf: {\n        canvasW: 640,\n        canvasH: 360,\n        fontFamily: state.fontFamily || 'Arial',\n        fontSize: 18,\n        style: { bold: false, italic: false, align: 'left' },\n        latestTextLayout: null,\n        textLayoutCache: new Map(),\n      },\n    }),\n    async context => {\n      const lines = await getTextLayoutLinesAsync(context.tf, longUnbrokenText, context.tf.canvasW);\n      return {\n        lines: lines.length,\n        graphemes: longUnbrokenText.length,\n        preservedCharacters: lines.join('').length,\n      };\n    },\n    async () => {},\n    { canvasWidth: 640, fontSize: 18, graphemes: longUnbrokenText.length, tokenType: 'unbroken-ascii' },\n  );\n\n  await measure(\n    'png-export-512x384',\n    async () => {\n      initCanvas(width, height, '00000000');\n      const context = activeLayer().canvas.getContext('2d');\n      for (let index = 0; index < 24; index++) {\n        context.fillStyle = 'rgba(' + (40 + index * 5) + ',90,' + (120 + index * 3) + ',0.8)';\n        context.fillRect((index * 37) % (width - 64), (index * 19) % (height - 48), 64, 48);\n      }\n      return {\n        snapshot: {\n          canvasW: width,\n          canvasH: height,\n          layers: state.layers.map(layer => ({ visible: layer.visible, canvas: layer.canvas })),\n          floating: null,\n        },\n      };\n    },\n    async context => {\n      let bytes = 0;\n      const output = {\n        async write(chunk) { bytes += chunk instanceof Blob ? chunk.size : chunk.byteLength; },\n        async close() {},\n        async abort() {},\n      };\n      await PngStreamExport.writeFlattenedPng(output, context.snapshot);\n      return { outputBytes: bytes };\n    },\n    async () => {},\n    { width, height, layers: 1, rectangles: 24, format: 'PNG' },\n  );\n\n  await measure(\n    'project-serialization-2048x2048-64-solid-tiles',\n    async () => {\n      const tiles = Array.from({ length: 64 }, (_, index) => ({\n        tx: index % 8,\n        ty: Math.floor(index / 8),\n        width: 256,\n        height: 256,\n        solidColor: [80 + index % 80, 110, 150, 255],\n      }));\n      return {\n        project: {\n          width: 2048,\n          height: 2048,\n          activeLayerIndex: 0,\n          tileSize: 256,\n          layers: [{ name: 'Layer 1', visible: true, baseColor: null, tiles }],\n          settings: {\n            primary: [0, 0, 0, 255],\n            secondary: [255, 255, 255, 255],\n            gridEnabled: false,\n            gridSize: 10,\n            multiplier: 4,\n            sensitivity: 0,\n            sensitivityScale: 255,\n            stylusSize: 1,\n            rectangleThickness: 1,\n            rectangleCornerDegree: 0,\n            fontFamily: 'Arial',\n            fontSize: 18,\n            textStyle: { bold: false, italic: false, underline: false, strikethrough: false, align: 'left' },\n            tool: 'stylus',\n          },\n        },\n      };\n    },\n    async context => {\n      let bytes = 0;\n      const sink = {\n        async write(chunk) { bytes += chunk instanceof Blob ? chunk.size : chunk.byteLength; },\n        async close() {},\n        async abort() {},\n      };\n      const writer = ProjectOutputWriter.createFileWriter(sink);\n      const prepared = await ProjectSerializer.prepareProjectAsync(context.project);\n      const summary = await ProjectSerializer.writeProject(writer, prepared, {\n        encodeTile: async () => new Blob([new Uint8Array([0])], { type: 'image/png' }),\n      });\n      await writer.close();\n      return {\n        bytes,\n        encodedTiles: summary.encodedTileCount,\n        solidTiles: summary.solidTileCount,\n        metadataBytes: Number(summary.metadataByteLength),\n      };\n    },\n    async () => {},\n    { width: 2048, height: 2048, layers: 1, solidTiles: 64 },\n  );\n\n\n  function createSparseProjectTileSurface() {\n    const side = 64;\n    const surface = createLayerSurface(side * LAYER_TILE_SIZE, side * LAYER_TILE_SIZE);\n    for (let index = side * side - 1; index >= 0; index--) {\n      const tx = index % side;\n      const ty = Math.floor(index / side);\n      surface.setSolidTile(tx, ty, [80 + index % 80, 110, 150, 255], false);\n    }\n    return surface;\n  }\n\n  await measure(\n    'project-tile-order-global-sort-reference-4096-sparse-tiles',\n    async () => {\n      const surface = createSparseProjectTileSurface();\n      return { surface, reference: { tiles: new Map(surface.tiles) } };\n    },\n    async context => {\n      const entries = await collectProjectTileEntries(context.reference, null);\n      return {\n        tileCount: entries.length,\n        firstTile: [entries[0]?.tx, entries[0]?.ty],\n        lastTile: [entries[entries.length - 1]?.tx, entries[entries.length - 1]?.ty],\n        cacheStored: context.reference._tileEntriesCache === entries,\n      };\n    },\n    async context => {\n      if (!context?.surface) return;\n      context.reference.tiles.clear();\n      context.surface.tiles.clear();\n      context.surface.tilesByRow.clear();\n      context.surface._tileEntriesCache = null;\n    },\n    { tileCount: 4096, grid: '64x64', insertionOrder: 'reverse-row-major', operation: 'global-sort-reference', canvas: '16384x16384', tileStorage: 'solid-metadata' },\n  );\n\n  await measure(\n    'project-tile-order-first-sort-4096-sparse-tiles',\n    async () => ({ surface: createSparseProjectTileSurface() }),\n    async context => {\n      const entries = await collectProjectTileEntries(context.surface, null);\n      return {\n        tileCount: entries.length,\n        firstTile: [entries[0]?.tx, entries[0]?.ty],\n        lastTile: [entries[entries.length - 1]?.tx, entries[entries.length - 1]?.ty],\n        cacheStored: context.surface._tileEntriesCache === entries,\n      };\n    },\n    async context => {\n      if (!context?.surface) return;\n      context.surface.tiles.clear();\n      context.surface.tilesByRow.clear();\n      context.surface._tileEntriesCache = null;\n    },\n    { tileCount: 4096, grid: '64x64', insertionOrder: 'reverse-row-major', canvas: '16384x16384', tileStorage: 'solid-metadata' },\n  );\n\n  await measure(\n    'project-tile-order-cached-lookup-4096-sparse-tiles',\n    async () => {\n      const surface = createSparseProjectTileSurface();\n      const expected = await collectProjectTileEntries(surface, null);\n      return { surface, expected };\n    },\n    async context => {\n      const entries = await collectProjectTileEntries(context.surface, null);\n      return { tileCount: entries.length, reused: entries === context.expected };\n    },\n    async context => {\n      if (!context?.surface) return;\n      context.surface.tiles.clear();\n      context.surface.tilesByRow.clear();\n      context.surface._tileEntriesCache = null;\n    },\n    { tileCount: 4096, grid: '64x64', operation: 'repeat-cache-hit', canvas: '16384x16384' },\n  );\n\n  const memory = performance.memory || null;\n  return {\n    environment: {\n      userAgent: navigator.userAgent,\n      platform: navigator.platform,\n      hardwareConcurrency: navigator.hardwareConcurrency || null,\n      deviceMemoryGiB: navigator.deviceMemory || null,\n      jsHeapLimitBytes: memory && memory.jsHeapSizeLimit || null,\n      viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },\n      headlessHarness: true,\n      gpuDisabledByHarness: true,\n    },\n    results,\n  };\n})()\n";


function readJsonIfPresent(filename) {
  try {
    return JSON.parse(fs.readFileSync(filename, 'utf8'));
  } catch (_) {
    return null;
  }
}

function collectControlScenarios() {
  const scenarios = browserCaseModules.flatMap(filename => {
    const absolute = path.join(root, filename);
    const cases = require(absolute);
    if (!Array.isArray(cases)) throw new TypeError(filename + ' must export an array of browser cases.');
    return cases.map(testCase => ({
      file: filename.replace(/\\/g, '/'),
      name: testCase.name,
      freshPage: testCase.freshPage === true,
    }));
  });
  const featureMap = readJsonIfPresent(path.join(root, 'tests', 'feature-map.json'));
  const featureReferences = Array.isArray(featureMap && featureMap.features)
    ? featureMap.features.flatMap(feature => feature.scenarios || [])
    : [];
  const featureKeys = new Set(featureReferences.map(item => item.file + '#' + item.name));
  const uniqueCaseKeys = new Set(scenarios.map(item => item.file + '#' + item.name));
  return {
    browserCaseModules: browserCaseModules.length,
    browserCaseCount: scenarios.length,
    uniqueBrowserCaseCount: uniqueCaseKeys.size,
    duplicateBrowserCaseReferences: scenarios.length - uniqueCaseKeys.size,
    featureAreaCount: featureMap && featureMap.features ? featureMap.features.length : 0,
    featureScenarioReferenceCount: featureReferences.length,
    uniqueFeatureScenarioCount: featureKeys.size,
    browserCasesNotReferencedByFeatureMap: scenarios.filter(item => !featureKeys.has(item.file + '#' + item.name)).length,
    scenarios,
  };
}

async function main() {
  fs.mkdirSync(outputDirectory, { recursive: true });
  const launchStartedAt = Date.now();
  let browser;
  try {
    browser = await ChromiumSession.launch(root, {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
    });
    const chromiumLaunchAndPaintReadyMs = Date.now() - launchStartedAt;
    const browserVersion = await browser.send('Browser.getVersion');
    const measurements = await browser.evaluate(BROWSER_BENCHMARK_SOURCE, { timeout: 300000 });
    browser.assertNoExternalRequests();
    browser.assertNoNetworkFailures();

    if (browser.runtimeErrors.length || browser.consoleErrors.length) {
      throw new Error(
        'Performance benchmark generated browser errors.\n' +
        'Runtime: ' + browser.runtimeErrors.join('\n') + '\n' +
        'Console: ' + browser.consoleErrors.join('\n'),
      );
    }

    const coverageReport = readJsonIfPresent(path.join(root, 'test-results', 'coverage', 'coverage-summary.json'));
    const coverageRatchet = readJsonIfPresent(path.join(root, 'tests', 'coverage-baseline.json'));
    const report = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      sourceCommit: process.env.GITHUB_SHA || null,
      workflowRunId: process.env.GITHUB_RUN_ID || null,
      host: {
        platform: process.platform,
        architecture: process.arch,
        windowsProcessorArchitecture: process.env.PROCESSOR_ARCHITECTURE || null,
        nodeVersion: process.version,
      },
      browser: {
        product: browserVersion.product || null,
        revision: browserVersion.revision || null,
        userAgent: browserVersion.userAgent || measurements.environment.userAgent,
        jsVersion: browserVersion.jsVersion || null,
      },
      target: {
        operatingSystem: 'Windows 11 x64',
        input: 'physical keyboard and mouse',
        browserEngine: 'current Stable Blink/Chromium',
      },
      harness: {
        chromiumLaunchAndPaintReadyMs,
        headless: true,
        gpuDisabled: true,
        viewport: measurements.environment.viewport,
        hardwareConcurrency: measurements.environment.hardwareConcurrency,
        deviceMemoryGiB: measurements.environment.deviceMemoryGiB,
        jsHeapLimitBytes: measurements.environment.jsHeapLimitBytes,
      },
      controlScenarios: collectControlScenarios(),
      coverage: {
        currentRun: coverageReport && coverageReport.totals || null,
        checkedInRatchet: coverageRatchet && coverageRatchet.totals || null,
        measurementKind: 'V8 statement coverage; not branch coverage',
      },
      benchmarks: measurements.results,
      interpretation: [
        'Each benchmark has one warm-up and five measured samples; compare medians only on the same host architecture and browser build family.',
        'The harness is headless and disables GPU acceleration; viewport-render timings are CPU/software-rendering measurements, not a desktop-GPU benchmark.',
        'The current hosted CI job may run the Windows x64 browser through x64 emulation on an ARM64 Windows 11 runner. Check host.architecture and host.windowsProcessorArchitecture before using timings as a native x64 baseline.',
        'No benchmark threshold is enforced. This report is an observation baseline, not a performance pass/fail budget.',
      ],
    };

    fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    process.stdout.write('Paint performance baseline written to ' + path.relative(root, outputPath) + '.\n');
    process.stdout.write(JSON.stringify({
      sourceCommit: report.sourceCommit,
      browser: report.browser.product,
      hostArchitecture: report.host.architecture,
      windowsProcessorArchitecture: report.host.windowsProcessorArchitecture,
      chromiumLaunchAndPaintReadyMs,
      controlScenarios: {
        featureAreas: report.controlScenarios.featureAreaCount,
        featureMapUniqueScenarios: report.controlScenarios.uniqueFeatureScenarioCount,
        browserCases: report.controlScenarios.browserCaseCount,
        browserCasesNotMappedToFeatureAreas: report.controlScenarios.browserCasesNotReferencedByFeatureMap,
      },
      coverage: report.coverage.currentRun,
      benchmarks: report.benchmarks.map(item => ({
        name: item.name,
        medianMs: item.medianMs,
        p95Ms: item.p95Ms,
        samplesMs: item.samplesMs,
      })),
    }, null, 2) + '\n');
  } catch (error) {
    process.stderr.write('Performance baseline failed: ' + (error.stack || error.message) + '\n');
    process.exitCode = 1;
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch (error) {
        process.stderr.write('Chromium cleanup failed: ' + (error.stack || error.message) + '\n');
        process.exitCode = 1;
      }
    }
  }
}

if (require.main === module) {
  main().catch(error => {
    process.stderr.write('Performance baseline failed: ' + (error.stack || error.message) + '\n');
    process.exitCode = 1;
  });
}

module.exports = { collectControlScenarios, main };
