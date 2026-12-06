const { test } = require('node:test');
const assert = require('node:assert/strict');

const analyzerModule = import('../static-analysis.mjs');
const knownGlobals = new Set([
  ...Object.getOwnPropertyNames(globalThis),
  '__dirname', '__filename', 'require', 'module', 'exports', 'process', 'Buffer',
  'setImmediate', 'clearImmediate', 'global', 'console', 'performance', 'fetch',
  'Headers', 'Request', 'Response', 'FormData', 'AbortController', 'AbortSignal',
]);

async function analyze(source, options = {}) {
  const { analyzeSource } = await analyzerModule;
  return analyzeSource(
    source,
    options.filename || 'tests/fixtures/analyzer-case.js',
    options.sourceType || 'script',
    options.globals || knownGlobals,
    options.locationMapper || null,
  );
}

function summarize(items) {
  return items.map(({ ruleId, message }) => ({ ruleId, message }));
}

test('each active analyzer rule reports its intended diagnostic without fixture noise', async () => {
  const fixtures = [
    {
      source: 'missingReference();',
      expected: [{ ruleId: 'no-undef', message: "'missingReference' is not defined." }],
    },
    {
      source: 'const unusedValue = 1;',
      expected: [{ ruleId: 'no-unused-vars', message: "'unusedValue' is defined but never used." }],
    },
    {
      source: 'function finish() { return; void 0; } finish();',
      expected: [{ ruleId: 'no-unreachable', message: 'Unreachable statement.' }],
    },
    {
      source: 'const value = { item: 1, item: 2 }; console.log(value);',
      expected: [{ ruleId: 'no-dupe-keys', message: "Duplicate object key 'item'." }],
    },
    {
      source: 'if (true && false) void 0;',
      expected: [{ ruleId: 'no-constant-condition', message: 'Unexpected constant condition (false).' }],
    },
  ];

  for (const fixture of fixtures) {
    assert.deepEqual(summarize(await analyze(fixture.source)), fixture.expected, fixture.source);
  }
});

test('constant-false loop conditions are reported while deliberate true loops remain allowed', async () => {
  const source = `
    while (false) { void 0; }
    for (; 0;) { void 0; }
    while (true) { break; }
    for (;;) { break; }
  `;

  assert.deepEqual(summarize(await analyze(source)), [
    { ruleId: 'no-constant-condition', message: 'Unexpected constant condition (false).' },
    { ruleId: 'no-constant-condition', message: 'Unexpected constant condition (0).' },
  ]);
});

test('lexical shadowing, nested blocks, and closures resolve to the nearest binding', async () => {
  const source = `
    const value = 1;
    function capture(value) {
      const nested = value + 1;
      return () => nested;
    }
    {
      const value = 2;
      console.log(value);
    }
    console.log(value, capture);
  `;

  assert.deepEqual(await analyze(source), []);
});

test('for, for-of, and for-in bindings remain in their correct loop scopes', async () => {
  const source = `
    for (let loopLocal = 0; loopLocal < 1; loopLocal++) console.log(loopLocal);
    for (const entry of [1, 2]) console.log(entry);
    for (const key in { value: 1 }) console.log(key);
    for (var functionScoped = 0; functionScoped < 1; functionScoped++) console.log(functionScoped);
    console.log(loopLocal, functionScoped);
  `;

  assert.deepEqual(summarize(await analyze(source)), [
    { ruleId: 'no-undef', message: "'loopLocal' is not defined." },
  ]);
});

test('object rest does not suppress unused sibling bindings', async () => {
  const source = `
    const source = { used: 1, unused: 2, restField: 3 };
    const { used, unused, ...rest } = source;
    console.log(used, rest);
  `;

  assert.deepEqual(summarize(await analyze(source)), [
    { ruleId: 'no-unused-vars', message: "'unused' is defined but never used." },
  ]);
});

test('an unused property in a destructured parameter is reported even when a sibling is used', async () => {
  const source = `
    function handle({ used, unused }, trailing) {
      return used;
    }
    handle({ used: 1, unused: 2 }, 3);
  `;

  assert.deepEqual(summarize(await analyze(source)), [
    { ruleId: 'no-unused-vars', message: "'unused' is defined but never used." },
    { ruleId: 'no-unused-vars', message: "'trailing' is defined but never used." },
  ]);
});

test('simple parameters retain after-used behavior', async () => {
  const source = `
    function process(leading, used, trailing) {
      return used;
    }
    process(1, 2, 3);
  `;

  assert.deepEqual(summarize(await analyze(source)), [
    { ruleId: 'no-unused-vars', message: "'trailing' is defined but never used." },
  ]);
});

test('var redeclarations share one binding, including parameter and function-body declarations', async () => {
  const source = `
    var repeated = 1;
    var repeated = 2;
    console.log(repeated);

    function handler(input) {
      var input;
      var shared = 1;
      function shared() { return 2; }
      return input + shared();
    }
    handler(3);
  `;

  assert.deepEqual(await analyze(source), []);
});

test('module exports count as uses and re-exports do not create false undefined references', async () => {
  const source = `
    export const publicValue = 1;
    const localValue = 2;
    export { localValue as renamed };
    export { remoteValue } from './remote.js';
    export default function namedDefault() {
      return publicValue;
    }
  `;

  assert.deepEqual(await analyze(source, { sourceType: 'module' }), []);
});

test('complementary object getters and setters are allowed', async () => {
  const source = `
    const descriptor = {
      get value() { return 1; },
      set value(input) { console.log(input); },
    };
    console.log(descriptor.value);
  `;

  assert.deepEqual(await analyze(source), []);
});

test('unreachable statements are detected only after both conditional branches terminate', async () => {
  const source = `
    function finish(flag) {
      if (flag) return;
      else throw new Error('stop');
      void 0;
    }
    finish(false);
  `;

  assert.deepEqual(summarize(await analyze(source)), [
    { ruleId: 'no-unreachable', message: 'Unreachable statement.' },
  ]);
});

test('parse errors are reported and do not leak into a later analysis result', async () => {
  const invalid = await analyze('const value = ;');
  assert.equal(invalid.length, 1);
  assert.equal(invalid[0].ruleId, 'parse-error');

  assert.deepEqual(await analyze('const validValue = 1; console.log(validValue);'), []);
});

test('bundle source locations are mapped back to their original file and line', async () => {
  const diagnostics = await analyze('\nconst unusedValue = 1;', {
    filename: 'js/__paint_static_analysis_bundle__.js',
    locationMapper: line => ({ filename: 'js/example.js', line: line + 38 }),
  });

  assert.deepEqual(diagnostics.map(({ filename, line, column, ruleId }) => ({ filename, line, column, ruleId })), [
    { filename: 'js/example.js', line: 40, column: 6, ruleId: 'no-unused-vars' },
  ]);
});


test('browser analysis rejects Node-only globals while test tooling still permits them', async () => {
  const { browserGlobals, nodeGlobals } = await analyzerModule;
  for (const name of ['process', 'Buffer', 'require', 'module', 'exports', '__dirname', '__filename', 'global', 'setImmediate']) {
    assert.equal(browserGlobals.has(name), false, `${name} must not be a browser global`);
    assert.equal(nodeGlobals.has(name), true, `${name} must remain available to Node-based tests`);
  }

  assert.deepEqual(summarize(await analyze('process.exit(); Buffer.from("x");', { globals: browserGlobals })), [
    { ruleId: 'no-undef', message: "'process' is not defined." },
    { ruleId: 'no-undef', message: "'Buffer' is not defined." },
  ]);
  assert.deepEqual(await analyze('process.exit(); Buffer.from("x");', { globals: nodeGlobals }), []);
  assert.ok(browserGlobals.has('document'));
  assert.ok(browserGlobals.has('window'));
});


test('browser analysis accepts guarded UMD CommonJS branches but rejects unguarded Node globals', async () => {
  const { browserGlobals } = await analyzerModule;
  const guardedUmd = "(function(root) { const api = typeof module === 'object' && module && module.exports ? require('./server-only.js') : root.ExistingApi; if (typeof module === 'object' && module && module.exports) module.exports = api; })(globalThis);";
  assert.deepEqual(await analyze(guardedUmd, { globals: browserGlobals }), []);
  assert.deepEqual(summarize(await analyze('module.exports = {}; require(\"./server-only.js\");', { globals: browserGlobals })), [
    { ruleId: 'no-undef', message: \"'module' is not defined.\" },
    { ruleId: 'no-undef', message: \"'require' is not defined.\" },
  ]);
  assert.deepEqual(await analyze('typeof optionalFeature;', { globals: browserGlobals }), []);
});
