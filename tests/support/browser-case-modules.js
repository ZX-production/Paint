'use strict';

const browserCaseModules = Object.freeze([
  'tests/integration/browser/accessibility.cases.js',
  'tests/integration/browser/document-storage.cases.js',
  'tests/integration/browser/interface-rendering.cases.js',
  'tests/integration/browser/real-input.cases.js',
  'tests/integration/browser/editing-tools.cases.js',
  'tests/integration/browser/pixel-processing.cases.js',
  'tests/integration/browser/project-io.cases.js',
  'tests/integration/browser/sparse-rendering.cases.js',
  'tests/integration/browser/layer-management.cases.js',
  'tests/integration/browser/new-canvas.cases.js',
]);

function compareBrowserCaseFiles(discoveredFiles, registeredFiles = browserCaseModules) {
  if (!Array.isArray(discoveredFiles) || !Array.isArray(registeredFiles)) {
    throw new TypeError('Browser case file lists must be arrays.');
  }
  const duplicates = values => values.filter((value, index) => values.indexOf(value) !== index);
  const duplicateDiscovered = duplicates(discoveredFiles);
  const duplicateRegistered = duplicates(registeredFiles);
  if (duplicateDiscovered.length || duplicateRegistered.length) {
    throw new Error(`Duplicate browser case module paths: ${[...duplicateDiscovered, ...duplicateRegistered].join(', ')}`);
  }
  const discovered = new Set(discoveredFiles);
  const registered = new Set(registeredFiles);
  return {
    unregistered: discoveredFiles.filter(file => !registered.has(file)),
    missing: registeredFiles.filter(file => !discovered.has(file)),
  };
}

module.exports = { browserCaseModules, compareBrowserCaseFiles };
