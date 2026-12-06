'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { ChromiumSession } = require('../support/chromium');
const { writeFailureArtifacts } = require('../support/failure-artifacts');
const { createPointerEventInit } = require('../support/pointer-events');
const { browserCaseModules } = require('../support/browser-case-modules');
const { clearCoverageCapture, saveCoverageCapture } = require('../support/coverage');
const { buildBrowserExecutionPlan, formatBrowserOrderDiagnostics, shouldResetBrowserCase } = require('../support/browser-order');

const root = path.resolve(__dirname, '../..');
const pointerHelpers = `
  window.__testFileSaveOutputs = [];
  window.__testPointerButtons = new Map();
  window.__createPointerEventInit = ${createPointerEventInit.toString()};
  window.onTestFileSaved = (_blob, _filename, _options) => {};
  window.showSaveFilePicker = async options => {
    const accept = options?.types?.[0]?.accept || {};
    const type = Object.keys(accept)[0] || 'application/octet-stream';
    const output = { suggestedName: options?.suggestedName || '', type, chunks: [], closed: false, aborted: false, options };
    window.__testFileSaveOutputs.push(output);
    return {
      name: options?.suggestedName || '',
      async createWritable(writeOptions) {
        output.writeOptions = writeOptions;
        return {
          async write(chunk) {
            if (chunk instanceof Blob) output.chunks.push(chunk);
            else if (chunk instanceof Uint8Array) output.chunks.push(chunk.slice());
            else throw new TypeError('Test file stream received an unsupported chunk.');
          },
          async close() {
            output.closed = true;
            output.blob = new Blob(output.chunks, { type });
            window.onTestFileSaved(output.blob, output.suggestedName, options);
          },
          async abort(reason) { output.aborted = true; output.abortReason = reason?.message || String(reason || ''); output.chunks.length = 0; },
        };
      },
    };
  };
  window.__testWritePngBlob = async (snapshot = null) => {
    const chunks = [];
    await PngStreamExport.writeFlattenedPng({
      async write(chunk) { chunks.push(chunk.slice()); },
      async close() {},
      async abort() { chunks.length = 0; },
    }, snapshot);
    return new Blob(chunks, { type: 'image/png' });
  };
  window.__testCreateProjectMemoryWriter = (type = ProjectOutputWriter.MIME_TYPE) => {
    const chunks = [];
    let blob = null;
    const writer = ProjectOutputWriter.createFileWriter({
      async write(chunk) { chunks.push(chunk.slice()); },
      async close() { blob = new Blob(chunks, { type }); },
      async abort() { chunks.length = 0; blob = null; },
    });
    return {
      write: writer.write, close: writer.close, abort: writer.abort, getState: writer.getState, getChecksum: writer.getChecksum,
      getBlob() { if (!blob) throw new DOMException('Blob not available.', 'InvalidStateError'); return blob; },
    };
  };
  window.__sendPointer = (target, type, x, y, pointerId = 1, button = 0, modifiers = {}) => {
    const currentButtons = window.__testPointerButtons.get(pointerId) || 0;
    const init = window.__createPointerEventInit(type, x, y, pointerId, button, modifiers, currentButtons);
    if (init.buttons === 0) window.__testPointerButtons.delete(pointerId);
    else window.__testPointerButtons.set(pointerId, init.buttons);
    const event = new PointerEvent(type, init);
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  window.__waitForDrawing = () => new Promise((resolve, reject) => {
    const started = performance.now();
    const check = () => {
      if (!drawing) return resolve();
      if (performance.now() - started > 30000) return reject(new Error('Drawing did not finish.'));
      setTimeout(check, 0);
    };
    check();
  });
`;
const cases = browserCaseModules.flatMap(relativePath => {
  const modulePath = path.resolve(root, relativePath);
  const moduleCases = require(modulePath);
  if (!Array.isArray(moduleCases)) throw new TypeError(`Browser case module must export an array: ${relativePath}`);
  return moduleCases;
});
const executionPlan = buildBrowserExecutionPlan(cases);
const collectCoverage = process.env.PAINT_TEST_COVERAGE === '1';
const coverageExcludedScenarios = collectCoverage
  ? executionPlan.cases.filter(testCase => typeof testCase.coverageExclude === 'string').map(testCase => ({
    name: testCase.name,
    reason: testCase.coverageExclude,
  }))
  : [];
const executableCases = collectCoverage
  ? executionPlan.cases.filter(testCase => typeof testCase.coverageExclude !== 'string')
  : executionPlan.cases;
const coverageCaptureName = executionPlan.shard
  ? `browser-${executionPlan.shard.index}-of-${executionPlan.shard.count}`
  : 'browser';

test('the application works through real browser DOM, pointer, keyboard and Canvas APIs', {
  timeout: collectCoverage ? 1800000 : executionPlan.isolation === 'each' ? 1800000 : 600000,
}, async t => {
  if (collectCoverage) clearCoverageCapture(coverageCaptureName, root);
  let browser;
  try {
    browser = await ChromiumSession.launch(root, { width: 1100, height: 820, deviceScaleFactor: 1, coverage: collectCoverage });
  } catch (error) {
    const artifacts = writeFailureArtifacts(root, {
      testName: 'browser-integration-launch',
      error,
      metadata: {
        suite: 'browser-integration',
        phase: 'browser-launch',
        orderMode: executionPlan.mode,
        seed: executionPlan.seed,
        isolation: executionPlan.isolation,
        shard: executionPlan.shard,
        replayCommands: formatBrowserOrderDiagnostics(executionPlan),
      },
      captureErrors: ['Chromium did not produce an active page session; screenshot and page state are unavailable.'],
    });
    error.message = `${error.message}\nFailure artifacts: ${artifacts.relativeDirectory}`;
    t.diagnostic(`Failure artifacts saved to ${artifacts.relativeDirectory}`);
    throw error;
  }
  try {
    for (const diagnostic of formatBrowserOrderDiagnostics(executionPlan)) t.diagnostic(diagnostic);
    if (coverageExcludedScenarios.length) {
      t.diagnostic(`Coverage-only exclusions: ${coverageExcludedScenarios.length}; these scenarios still run in the regular browser suite.`);
      for (const excluded of coverageExcludedScenarios) t.diagnostic(`Coverage exclusion: ${excluded.name} — ${excluded.reason}`);
    }
    await browser.evaluate(pointerHelpers);
    browser.assertNoExternalRequests();
    browser.assertNoNetworkFailures();
    assert.deepEqual(browser.runtimeErrors, [], 'The application must initialize without uncaught browser exceptions.');
    assert.deepEqual(browser.consoleErrors, [], 'The application must initialize without console errors.');
    for (let scenarioIndex = 0; scenarioIndex < executableCases.length; scenarioIndex++) {
      const testCase = executableCases[scenarioIndex];
      await t.test(testCase.name, async scenarioContext => {
        let scenarioFailed = false;
        try {
          if (shouldResetBrowserCase(testCase, executionPlan.isolation)) {
            await browser.resetApplication();
            await browser.evaluate(pointerHelpers);
          }
          assert.deepEqual(browser.runtimeErrors, [], `Application initialization failed before: ${testCase.name}`);
          assert.deepEqual(browser.consoleErrors, [], `Application initialization logged errors before: ${testCase.name}`);
          const runtimeErrorCount = browser.runtimeErrors.length;
          const consoleErrorCount = browser.consoleErrors.length;
          await testCase.run(browser);
          assert.equal(browser.mouseButtons.size, 0, `A browser scenario left Chromium mouse buttons pressed: ${testCase.name}`);
          const syntheticPointerButtons = await browser.evaluate('Array.from(window.__testPointerButtons || [])');
          assert.deepEqual(syntheticPointerButtons, [], `A browser scenario left synthetic pointer buttons pressed: ${testCase.name}`);
          browser.assertNoExternalRequests();
          browser.assertNoNetworkFailures();
          assert.deepEqual(browser.runtimeErrors.slice(runtimeErrorCount), [], `Uncaught browser exceptions in: ${testCase.name}`);
          assert.deepEqual(browser.consoleErrors.slice(consoleErrorCount), [], `Console errors in: ${testCase.name}`);
        } catch (error) {
          scenarioFailed = true;
          try {
            const artifacts = await browser.captureFailureArtifacts(root, {
              testName: testCase.name,
              error,
              metadata: {
                suite: 'browser-integration',
                scenarioIndex: scenarioIndex + 1,
                scenarioCount: executableCases.length,
                totalScenarioCount: executionPlan.totalCases,
                orderMode: executionPlan.mode,
                seed: executionPlan.seed,
                isolation: executionPlan.isolation,
                shard: executionPlan.shard,
                replayCommands: formatBrowserOrderDiagnostics(executionPlan),
              },
            });
            error.message = `${error.message}\nFailure artifacts: ${artifacts.relativeDirectory}`;
            scenarioContext.diagnostic(`Failure artifacts saved to ${artifacts.relativeDirectory}`);
          } catch (captureError) {
            error.message = `${error.message}\nFailure artifact capture also failed: ${captureError.message}`;
          }
          throw error;
        } finally {
          try { await browser.releaseAllMouseButtons(); } catch (_) {}
          try { await browser.evaluate('window.__testPointerButtons?.clear()'); } catch (_) {}
          if (scenarioFailed && scenarioIndex + 1 < executableCases.length) {
            try {
              await browser.resetApplication();
              await browser.evaluate(pointerHelpers);
            } catch (_) {}
          }
        }
      });
    }
  } catch (error) {
    try {
      const artifacts = await browser.captureFailureArtifacts(root, {
        testName: 'browser-suite-setup-or-teardown',
        error,
        metadata: {
          suite: 'browser-integration',
          phase: 'suite',
          orderMode: executionPlan.mode,
          seed: executionPlan.seed,
          isolation: executionPlan.isolation,
          shard: executionPlan.shard,
          replayCommands: formatBrowserOrderDiagnostics(executionPlan),
        },
      });
      error.message = `${error.message}\nFailure artifacts: ${artifacts.relativeDirectory}`;
      t.diagnostic(`Failure artifacts saved to ${artifacts.relativeDirectory}`);
    } catch (captureError) {
      error.message = `${error.message}\nFailure artifact capture also failed: ${captureError.message}`;
    }
    throw error;
  } finally {
    try {
      if (collectCoverage) saveCoverageCapture(coverageCaptureName, {
        ...await browser.stopCoverage(),
        excludedScenarios: coverageExcludedScenarios,
      }, root);
    } finally {
      await browser.close();
    }
  }
});
