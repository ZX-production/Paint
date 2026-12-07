'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');

const COVERAGE_DIRECTORY = path.join('test-results', 'coverage');
const COVERABLE_STATEMENTS = new Set([
  'ExpressionStatement',
  'VariableDeclaration',
  'ReturnStatement',
  'ThrowStatement',
  'IfStatement',
  'SwitchStatement',
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
  'TryStatement',
  'BreakStatement',
  'ContinueStatement',
  'DebuggerStatement',
  'WithStatement',
  'LabeledStatement',
  'ClassDeclaration',
]);

function getCoveragePaths(root = path.resolve(__dirname, '../..')) {
  const directory = path.join(root, COVERAGE_DIRECTORY);
  return {
    directory,
    captures: path.join(directory, 'captures'),
    json: path.join(directory, 'coverage-summary.json'),
    markdown: path.join(directory, 'coverage-summary.md'),
  };
}

function validateCoverageCaptureName(name) {
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(name)) {
    throw new TypeError('Coverage capture name must contain only letters, digits, dots, underscores or hyphens.');
  }
  return name;
}

function clearCoverageCapture(name, root = path.resolve(__dirname, '../..')) {
  validateCoverageCaptureName(name);
  const paths = getCoveragePaths(root);
  fs.mkdirSync(paths.captures, { recursive: true });
  const filename = path.join(paths.captures, `${name}.json`);
  try { fs.unlinkSync(filename); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function saveCoverageCapture(name, capture, root = path.resolve(__dirname, '../..')) {
  validateCoverageCaptureName(name);
  if (!capture || !Array.isArray(capture.scripts) || !capture.sources || typeof capture.sources !== 'object') {
    throw new TypeError('A coverage capture must contain scripts and source text maps.');
  }
  const paths = getCoveragePaths(root);
  fs.mkdirSync(paths.captures, { recursive: true });
  const filename = path.join(paths.captures, `${name}.json`);
  const payload = {
    version: 1,
    name,
    capturedAt: new Date().toISOString(),
    scripts: capture.scripts,
    sources: capture.sources,
    excludedScenarios: Array.isArray(capture.excludedScenarios) ? capture.excludedScenarios : [],
  };
  fs.writeFileSync(filename, `${JSON.stringify(payload)}\n`);
  return filename;
}

function listJavaScriptFiles(directory, root) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...listJavaScriptFiles(filename, root));
    else if (entry.isFile() && /\.m?js$/i.test(entry.name)) files.push(path.relative(root, filename).replace(/\\/g, '/'));
  }
  return files;
}

function normalizeScriptUrl(url, sources, root) {
  if (Object.prototype.hasOwnProperty.call(sources, url)) {
    if (url.startsWith('paint-app/')) return url.slice('paint-app/'.length);
    if (url.startsWith('file:')) {
      try { return path.relative(root, fileURLToPath(url)).replace(/\\/g, '/'); } catch (_) {}
    }
  }
  if (url.startsWith('paint-app/')) return url.slice('paint-app/'.length);
  if (url.startsWith('file:')) {
    try { return path.relative(root, fileURLToPath(url)).replace(/\\/g, '/'); } catch (_) {}
  }
  return null;
}

function aggregateScriptCoverage(captures, root) {
  const sources = {};
  const files = new Map();
  const unmatchedUrls = new Set();
  for (const capture of captures) {
    Object.assign(sources, capture.sources || {});
    for (const script of capture.scripts || []) {
      const relativePath = normalizeScriptUrl(script.url || '', capture.sources || {}, root);
      if (!relativePath || !relativePath.startsWith('js/')) {
        if (script.url) unmatchedUrls.add(script.url);
        continue;
      }
      const module = files.get(relativePath) || { functions: new Map() };
      for (const fn of script.functions || []) {
        const rootRange = fn.ranges?.[0];
        if (!rootRange) continue;
        const functionKey = `${fn.functionName || '<anonymous>'}:${rootRange.startOffset}:${rootRange.endOffset}`;
        const currentFunction = module.functions.get(functionKey) || {
          name: fn.functionName || '<anonymous>',
          startOffset: rootRange.startOffset,
          endOffset: rootRange.endOffset,
          observations: [],
        };
        // V8 range trees describe one execution epoch at a time. A nested
        // zero-count block in one epoch must not mask a later epoch in which
        // that block is folded into its parent because both counts match.
        // Keep each function observation intact and union statement hits later.
        currentFunction.observations.push({
          ranges: (fn.ranges || []).map(range => ({
            startOffset: range.startOffset,
            endOffset: range.endOffset,
            count: Number(range.count) || 0,
          })),
        });
        module.functions.set(functionKey, currentFunction);
      }
      files.set(relativePath, module);
    }
  }

  // Include application modules even when no test has executed them. Zero-hit
  // modules are important: otherwise an incomplete test run looks deceptively good.
  const appDirectory = path.join(root, 'js');
  for (const relativePath of listJavaScriptFiles(appDirectory, root)) {
    if (!sources[relativePath] && !sources[`paint-app/${relativePath}`]) {
      const filename = path.join(root, relativePath);
      sources[relativePath] = fs.readFileSync(filename, 'utf8');
    }
    if (!files.has(relativePath)) files.set(relativePath, { functions: new Map() });
  }

  const normalizedSources = {};
  for (const [url, source] of Object.entries(sources)) {
    const relativePath = normalizeScriptUrl(url, sources, root) || (url.startsWith('js/') ? url : null);
    if (relativePath?.startsWith('js/')) normalizedSources[relativePath] = source;
  }
  return { sources: normalizedSources, files, unmatchedUrls: [...unmatchedUrls].sort() };
}

function collectExecutableStatements(ast) {
  const statements = [];
  const stack = [ast];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (typeof node.type === 'string' && COVERABLE_STATEMENTS.has(node.type)) {
      statements.push({ type: node.type, start: node.start, end: node.end, line: node.loc?.start?.line || 1 });
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'start' || key === 'end' || key === 'loc') continue;
      if (Array.isArray(value)) {
        for (let index = value.length - 1; index >= 0; index--) {
          if (value[index] && typeof value[index] === 'object') stack.push(value[index]);
        }
      } else if (value && typeof value === 'object' && typeof value.type === 'string') {
        stack.push(value);
      }
    }
  }
  statements.sort((left, right) => left.start - right.start || right.end - left.end);
  return statements;
}

function isOffsetCovered(offset, ranges) {
  let best = null;
  for (const range of ranges) {
    if (offset < range.startOffset || offset >= range.endOffset) continue;
    if (!best || (range.endOffset - range.startOffset) < (best.endOffset - best.startOffset)) best = range;
  }
  return best ? best.count > 0 : false;
}

async function buildCoverageSummary(root = path.resolve(__dirname, '../..')) {
  const paths = getCoveragePaths(root);
  let captures = [];
  if (fs.existsSync(paths.captures)) {
    for (const filename of fs.readdirSync(paths.captures).filter(name => name.endsWith('.json')).sort()) {
      const payload = JSON.parse(fs.readFileSync(path.join(paths.captures, filename), 'utf8'));
      if (payload.version !== 1) throw new Error(`Unsupported coverage capture version in ${filename}.`);
      captures.push(payload);
    }
  }
  if (!captures.length) throw new Error('No Chromium coverage captures were found. Run the browser or Canvas integration tests first.');

  const { sources, files, unmatchedUrls } = aggregateScriptCoverage(captures, root);
  const { Parser } = await import('../vendor/acorn.mjs');
  const modules = [];
  let totalStatements = 0;
  let coveredStatements = 0;
  for (const relativePath of [...files.keys()].sort()) {
    const source = sources[relativePath] || fs.readFileSync(path.join(root, relativePath), 'utf8');
    const ast = Parser.parse(source, { ecmaVersion: 'latest', sourceType: 'script', locations: true });
    const statements = collectExecutableStatements(ast);
    const functions = [...files.get(relativePath).functions.values()];
    const mapped = statements.map(statement => {
      // A script-level range can include declarations for nested functions
      // without executing their bodies. Attribute each statement to the
      // narrowest V8 function range containing it, then union only that
      // function's independent observations.
      let smallestRange = Infinity;
      const owners = [];
      for (const fn of functions) {
        if (statement.start < fn.startOffset || statement.start >= fn.endOffset) continue;
        const rangeLength = fn.endOffset - fn.startOffset;
        if (rangeLength < smallestRange) {
          smallestRange = rangeLength;
          owners.length = 0;
          owners.push(fn);
        } else if (rangeLength === smallestRange) {
          owners.push(fn);
        }
      }
      const covered = owners.some(fn =>
        fn.observations.some(observation => isOffsetCovered(statement.start, observation.ranges)),
      );
      return { ...statement, covered };
    });
    const covered = mapped.filter(statement => statement.covered).length;
    const total = mapped.length;
    const uncoveredLines = [...new Set(mapped.filter(statement => !statement.covered).map(statement => statement.line))].sort((a, b) => a - b);
    modules.push({
      file: relativePath,
      statements: { covered, total, percent: total ? Number((covered * 100 / total).toFixed(1)) : 100 },
      uncoveredLines,
    });
    totalStatements += total;
    coveredStatements += covered;
  }

  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    captureNames: captures.map(capture => capture.name),
    excludedScenarios: captures.flatMap(capture => (capture.excludedScenarios || []).map(item => ({ capture: capture.name, ...item }))),
    totals: {
      coveredStatements,
      totalStatements,
      percent: totalStatements ? Number((coveredStatements * 100 / totalStatements).toFixed(1)) : 100,
      modules: modules.length,
    },
    unmatchedUrls,
    modules,
  };
}

function renderCoverageMarkdown(summary) {
  const lines = [
    '# Paint — отчёт покрытия кода',
    '',
    `Сформирован: ${summary.generatedAt}`,
    `Наборы Chromium: ${summary.captureNames.join(', ')}`,
    '',
    `**Покрытие операторов: ${summary.totals.coveredStatements}/${summary.totals.totalStatements} (${summary.totals.percent}%).**`,
    '',
    '| Модуль | Покрыто операторов | Непокрытые строки |',
    '|---|---:|---:|',
  ];
  for (const module of summary.modules) {
    const uncovered = module.uncoveredLines.length
      ? module.uncoveredLines.slice(0, 24).join(', ') + (module.uncoveredLines.length > 24 ? ', …' : '')
      : '—';
    lines.push(`| \`${module.file}\` | ${module.statements.covered}/${module.statements.total} (${module.statements.percent}%) | ${uncovered} |`);
  }
  if (summary.excludedScenarios.length) {
    lines.push('', '## Исключения из профилирования', '', 'Эти сценарии по-прежнему выполняются в обычном браузерном наборе, но не запускаются под V8 Precise Coverage из-за непропорционально высокой нагрузки профилировщика.', '');
    for (const item of summary.excludedScenarios) lines.push(`- \`${item.name}\` (${item.capture}): ${item.reason}`);
  }
  if (summary.unmatchedUrls.length) {
    lines.push('', '## Не сопоставленные V8 script URL', '', ...summary.unmatchedUrls.map(url => `- \`${url}\``));
  }
  lines.push('', 'Показатель основан на V8 Precise Coverage в Chromium. Считаются исполняемые AST-операторы; это не branch coverage и не оценка качества тестов.', '');
  return lines.join('\n');
}

async function writeCoverageReport(root = path.resolve(__dirname, '../..')) {
  const paths = getCoveragePaths(root);
  const summary = await buildCoverageSummary(root);
  fs.mkdirSync(paths.directory, { recursive: true });
  fs.writeFileSync(paths.json, `${JSON.stringify(summary, null, 2)}\n`);
  fs.writeFileSync(paths.markdown, renderCoverageMarkdown(summary));
  return { summary, paths };
}

module.exports = {
  COVERAGE_DIRECTORY,
  getCoveragePaths,
  clearCoverageCapture,
  saveCoverageCapture,
  buildCoverageSummary,
  renderCoverageMarkdown,
  writeCoverageReport,
  collectExecutableStatements,
  isOffsetCovered,
};
