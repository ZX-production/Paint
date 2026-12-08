'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const limits = require('../../js/document/resource-limits.js');

test('document dimensions remain unlimited apart from positive safe-integer validation', () => {
  assert.equal(limits.assertDocumentDimensions(1_000_001, 1_000_003), true);
  assert.equal(limits.assertDocumentDimensions(2_000_000, 1), true);
  assert.equal(limits.assertDocumentDimensions(32_769, 32_769), true);
  assert.equal(limits.assertDocumentDimensions(Number.MAX_SAFE_INTEGER, 1), true);
  assert.throws(() => limits.assertDocumentDimensions(0, 1), RangeError);
  assert.throws(() => limits.assertDocumentDimensions(1, 1.5), RangeError);
  assert.throws(() => limits.assertDocumentDimensions(Number.MAX_SAFE_INTEGER + 1, 1), RangeError);
});

test('raster import budgets adapt to device memory and retain a browser-safe dimension ceiling', () => {
  const fourGiB = limits.getAdaptiveResourceLimits(4);
  const eightGiB = limits.getAdaptiveResourceLimits(8);

  assert.equal(limits.assertRasterDimensions(8000, 8000, { deviceMemoryGiB: 4 }), true);
  assert.equal(limits.assertRasterDimensions(10_000, 10_000, { deviceMemoryGiB: 8 }), true);
  assert.ok(eightGiB.maxRasterPixels > fourGiB.maxRasterPixels);
  assert.ok(eightGiB.importWorkingSetBytes > fourGiB.importWorkingSetBytes);
  assert.throws(
    () => limits.assertRasterDimensions(10_000, 10_000, { deviceMemoryGiB: 4 }),
    { code: 'RESOURCE_LIMIT_EXCEEDED' },
  );
  assert.throws(
    () => limits.assertRasterDimensions(32_769, 1, { deviceMemoryGiB: 64 }),
    { code: 'RESOURCE_LIMIT_EXCEEDED' },
  );
  assert.throws(() => limits.assertRasterDimensions(1, 1, null), TypeError);
});

test('project import budgets scale tile and decoded-pixel limits with device memory', () => {
  const fourGiB = limits.createProjectImportBudget({ deviceMemoryGiB: 4 });
  const eightGiB = limits.createProjectImportBudget({ deviceMemoryGiB: 8 });
  assert.ok(eightGiB.maxTileRecords > fourGiB.maxTileRecords);
  assert.ok(eightGiB.maxDecodedPixels > fourGiB.maxDecodedPixels);

  const tileBudget = limits.createProjectImportBudget({ deviceMemoryGiB: 4 });
  for (let index = 0; index < 250_001; index++) tileBudget.addTile(1, 1, false);
  assert.equal(tileBudget.tileRecords, 250_001);

  const pixelBudget = limits.createProjectImportBudget({ deviceMemoryGiB: 4 });
  pixelBudget.addLegacyLayer(8000, 8000);
  assert.equal(pixelBudget.decodedPixels, 64_000_000);
  assert.throws(() => pixelBudget.addLegacyLayer(8100, 8100), { code: 'RESOURCE_LIMIT_EXCEEDED' });

  const lowMemoryBudget = limits.createProjectImportBudget({ deviceMemoryGiB: 0.25 });
  for (let index = 0; index < lowMemoryBudget.maxTileRecords; index++) {
    lowMemoryBudget.addTile(1, 1, false);
  }
  assert.throws(() => lowMemoryBudget.addTile(1, 1, false), { code: 'RESOURCE_LIMIT_EXCEEDED' });
});

test('streamed file and metadata sizes have no fixed application byte ceiling', () => {
  assert.equal(Object.hasOwn(limits, 'maxProjectFileBytes'), false);
  assert.equal(Object.hasOwn(limits, 'maxProjectMetadataBytes'), false);
  assert.equal(Object.hasOwn(limits, 'maxRasterFileBytes'), false);
});

test('project serializer accepts large logical canvases and more than 512 layers', () => {
  const ProjectSerializer = require('../../js/io/project-serializer.js');
  const makeProject = () => ({
    width: 1, height: 1, activeLayerIndex: 0, tileSize: 256,
    layers: [{ name: 'Layer', visible: true, baseColor: null, tiles: [] }],
    settings: {},
  });
  const largeCanvas = makeProject();
  largeCanvas.width = 1_000_001;
  largeCanvas.height = 1_000_003;
  assert.doesNotThrow(() => ProjectSerializer.prepareProject(largeCanvas));
  const manyLayers = makeProject();
  manyLayers.layers = Array.from({ length: 2049 }, (_, index) => ({
    name: 'Layer ' + (index + 1), visible: true, baseColor: null, tiles: [],
  }));
  assert.doesNotThrow(() => ProjectSerializer.prepareProject(manyLayers));
});
