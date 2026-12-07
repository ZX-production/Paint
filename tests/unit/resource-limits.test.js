'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const limits = require('../../js/document/resource-limits.js');

test('document dimensions have no artificial maximum and still require positive safe integers', () => {
  assert.equal(limits.assertDocumentDimensions(1_000_001, 1_000_003), true);
  assert.equal(limits.assertDocumentDimensions(2_000_000, 1), true);
  assert.throws(() => limits.assertDocumentDimensions(0, 1), RangeError);
  assert.throws(() => limits.assertDocumentDimensions(1, 1.5), RangeError);
  assert.throws(() => limits.assertDocumentDimensions(Number.MAX_SAFE_INTEGER + 1, 1), RangeError);
  assert.equal(limits.assertRasterDimensions(8000, 8000), true);
  assert.throws(() => limits.assertRasterDimensions(limits.maxRasterDimension + 1, 1), { code: 'RESOURCE_LIMIT_EXCEEDED' });
  assert.throws(() => limits.assertRasterDimensions(8000, 8001), { code: 'RESOURCE_LIMIT_EXCEEDED' });
});

test('project import budget enforces tile-record and decoded-pixel caps independently', () => {
  const tileBudget = limits.createProjectImportBudget();
  for (let index = 0; index < limits.maxProjectTileRecords; index++) tileBudget.addTile(1, 1, false);
  assert.equal(tileBudget.tileRecords, limits.maxProjectTileRecords);
  assert.throws(() => tileBudget.addTile(1, 1, false), { code: 'RESOURCE_LIMIT_EXCEEDED' });
  const pixelBudget = limits.createProjectImportBudget();
  pixelBudget.addLegacyLayer(8000, 8000);
  assert.equal(pixelBudget.decodedPixels, limits.maxProjectDecodedPixels);
  assert.throws(() => pixelBudget.addTile(1, 1, true), { code: 'RESOURCE_LIMIT_EXCEEDED' });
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
  manyLayers.layers = Array.from({ length: 513 }, (_, index) => ({
    name: `Layer ${index + 1}`, visible: true, baseColor: null, tiles: [],
  }));
  assert.doesNotThrow(() => ProjectSerializer.prepareProject(manyLayers));
});
