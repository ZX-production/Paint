'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { browserCaseModules, compareBrowserCaseFiles } = require('../support/browser-case-modules');

test('browser case module registry matches every discovered case file exactly once', () => {
  const result = compareBrowserCaseFiles(browserCaseModules.slice().reverse());
  assert.deepEqual(result, { unregistered: [], missing: [] });
});

test('browser case module registry detects newly added modules omitted from the runner', () => {
  const result = compareBrowserCaseFiles([...browserCaseModules, 'tests/integration/browser/new-feature.cases.js']);
  assert.deepEqual(result, {
    unregistered: ['tests/integration/browser/new-feature.cases.js'],
    missing: [],
  });
});

test('browser case module registry detects runner entries whose files are missing', () => {
  const result = compareBrowserCaseFiles(browserCaseModules.slice(1));
  assert.deepEqual(result, {
    unregistered: [],
    missing: [browserCaseModules[0]],
  });
});

test('browser case module registry rejects duplicate paths and malformed lists', () => {
  assert.throws(() => compareBrowserCaseFiles([browserCaseModules[0], browserCaseModules[0]]), /Duplicate browser case module paths/);
  assert.throws(() => compareBrowserCaseFiles(null), /must be arrays/);
});
