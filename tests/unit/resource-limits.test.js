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

test('raster dimensions have no artificial side or total-pixel rejection budget', () => {
  assert.equal(limits.assertRasterDimensions(32_769, 1), true);
  assert.equal(limits.assertRasterDimensions(65_536, 1), true);
  assert.equal(limits.assertRasterDimensions(1_000_000, 1_000_000), true);
  assert.equal(limits.assertRasterDimensions(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER), true);
  assert.throws(() => limits.assertRasterDimensions(0, 1), RangeError);
  assert.throws(() => limits.assertRasterDimensions(1, 1.5), RangeError);
  assert.throws(() => limits.assertRasterDimensions(Number.MAX_SAFE_INTEGER + 1, 1), RangeError);
});

test('document and raster assertions share dimension validation but preserve their error contexts', () => {
  assert.throws(() => limits.assertDocumentDimensions(0, 1), {
    name: 'RangeError',
    message: 'Размеры холста должны быть положительными безопасными целыми числами.',
  });
  assert.throws(() => limits.assertRasterDimensions(0, 1), {
    name: 'RangeError',
    message: 'Размеры изображения должны быть положительными безопасными целыми числами.',
  });
});

test('project import no longer exposes device-memory-derived tile or decoded-pixel rejection budgets', () => {
  assert.equal(Object.hasOwn(limits, 'getAdaptiveResourceLimits'), false);
  assert.equal(Object.hasOwn(limits, 'createProjectImportBudget'), false);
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
