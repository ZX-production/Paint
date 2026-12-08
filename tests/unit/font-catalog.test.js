'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '../../js/tools/font-catalog.js'), 'utf8');

function createCatalog(options = {}) {
  const values = new Map(options.storage || []);
  const storage = {
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
  };
  const status = options.permissionState ? {
    state: options.permissionState,
    addEventListener(_type, listener) { this.listener = listener; },
  } : null;
  const context = vm.createContext({
    window: { isSecureContext: true, localStorage: storage, sessionStorage: storage },
    navigator: options.permissions === false ? {} : {
      permissions: {
        query: async () => {
          if (options.permissionError) throw options.permissionError;
          return status || { state: 'prompt' };
        },
      },
    },
    localStorage: storage,
    sessionStorage: storage,
  });
  vm.runInContext(`${source}\nglobalThis.fontCatalog = { DEFAULT_FONT_FAMILY, FONT_FALLBACKS, resolveFontFamily, fontFamilyCss, getSystemFontFamilies, querySystemFontFamilies, initializeLocalFontPermission, get localFontPermissionState() { return localFontPermissionState; }, get localFontPromptSuppressed() { return localFontPromptSuppressed; } };`, context);
  return { context, catalog: context.fontCatalog, values, status };
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

test('system font faces become a sorted unique family list', () => {
  const { catalog } = createCatalog();
  const result = catalog.getSystemFontFamilies([
    { family: 'Zeta' },
    { family: 'Alpha' },
    { family: 'Alpha', style: 'Bold' },
    { family: ' alpha ' },
    { family: '' },
    { family: null },
  ]);
  assert.deepEqual(plain(result), ['Alpha', 'Zeta']);
});

test('font family names are retained and safely encoded for CSS', () => {
  const { catalog } = createCatalog();
  assert.equal(catalog.resolveFontFamily('Example Local Font'), 'Example Local Font');
  const longFamily = 'F'.repeat(4096);
  assert.equal(catalog.resolveFontFamily(longFamily), longFamily);
  assert.equal(catalog.fontFamilyCss(longFamily), `"${longFamily}"`);
  assert.equal(catalog.resolveFontFamily(''), 'system-ui');
  assert.equal(catalog.fontFamilyCss('system-ui'), 'system-ui');
  assert.equal(catalog.fontFamilyCss('Example "Display"'), '"Example \\"Display\\""');
  assert.equal(catalog.fontFamilyCss('Family, Something'), '"Family, Something"');
  assert.equal(catalog.fontFamilyCss('Family\\Name'), '"Family\\\\Name"');
});

test('system font enumeration caches family names and does not retain font bytes', async () => {
  const { context, catalog } = createCatalog({ permissions: false });
  let calls = 0;
  context.window.queryLocalFonts = async () => {
    calls++;
    return [
      { family: 'Zeta', blob: () => { throw new Error('Font bytes must not be requested.'); } },
      { family: 'Alpha', blob: () => { throw new Error('Font bytes must not be requested.'); } },
      { family: 'Alpha', style: 'Bold' },
    ];
  };
  const first = await catalog.querySystemFontFamilies();
  const second = await catalog.querySystemFontFamilies();
  assert.deepEqual(plain(first), ['Alpha', 'Zeta']);
  assert.deepEqual(plain(second), ['Alpha', 'Zeta']);
  assert.equal(calls, 1);
});

test('a dismissed permission prompt is not requested again without explicit retry', async () => {
  const { context, catalog, values } = createCatalog({ permissions: false });
  let calls = 0;
  context.window.queryLocalFonts = async () => {
    calls++;
    if (calls === 1) throw Object.assign(new Error('Dismissed'), { name: 'NotAllowedError' });
    return [{ family: 'Reopened Font' }];
  };
  await assert.rejects(catalog.querySystemFontFamilies(), { name: 'NotAllowedError' });
  await assert.rejects(catalog.querySystemFontFamilies(), { name: 'FontPromptSuppressedError' });
  assert.equal(calls, 1);
  assert.equal(values.get('paint.local-fonts.prompt-suppressed.v1'), '1');
  const reopened = createCatalog({ storage: values, permissions: false });
  let reopenedCalls = 0;
  reopened.context.window.queryLocalFonts = () => { reopenedCalls++; return Promise.resolve([]); };
  await assert.rejects(reopened.catalog.querySystemFontFamilies(), { name: 'FontPromptSuppressedError' });
  assert.equal(reopenedCalls, 0);
  assert.deepEqual(plain(await catalog.querySystemFontFamilies({ retry: true })), ['Reopened Font']);
  assert.equal(calls, 2);
  assert.equal(catalog.localFontPromptSuppressed, false);
});

test('a persisted denied permission skips the native prompt entirely', async () => {
  const { context, catalog } = createCatalog({ permissionState: 'denied' });
  await catalog.initializeLocalFontPermission();
  let calls = 0;
  context.window.queryLocalFonts = () => { calls++; return Promise.resolve([]); };
  await assert.rejects(catalog.querySystemFontFamilies(), { name: 'NotAllowedError' });
  assert.equal(calls, 0);
  assert.equal(catalog.localFontPermissionState, 'denied');
});

test('system font enumeration rejects unsupported or insecure contexts', async () => {
  const { context, catalog } = createCatalog({ permissions: false });
  await assert.rejects(catalog.querySystemFontFamilies(), { name: 'NotSupportedError' });
  context.window.queryLocalFonts = async () => [];
  context.window.isSecureContext = false;
  await assert.rejects(catalog.querySystemFontFamilies(), { name: 'SecurityError' });
});
