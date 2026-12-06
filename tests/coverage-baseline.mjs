import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reportPath = path.join(root, 'test-results', 'coverage', 'coverage-summary.json');
const baselinePath = path.join(root, 'tests', 'coverage-baseline.json');
const TOTAL_TOLERANCE = 1;
const MODULE_TOLERANCE = 3;

function validateSummary(summary, label) {
  if (!summary || summary.version !== 1 || !summary.totals ||
      !Number.isFinite(summary.totals.percent) || !Array.isArray(summary.modules)) {
    throw new Error(`${label} is not a valid statement coverage summary.`);
  }
  for (const module of summary.modules) {
    if (!module || typeof module.file !== 'string' || !Number.isFinite(module.statements?.percent)) {
      throw new Error(`${label} contains an invalid module coverage entry.`);
    }
  }
}

function validateBaseline(baseline) {
  if (!baseline || baseline.version !== 1 || !baseline.totals ||
      !Number.isFinite(baseline.totals.percent) || !Array.isArray(baseline.modules)) {
    throw new Error('Coverage baseline is not a valid statement coverage baseline.');
  }
  for (const module of baseline.modules) {
    if (!module || typeof module.file !== 'string' || !Number.isFinite(module.percent)) {
      throw new Error('Coverage baseline contains an invalid module entry.');
    }
  }
}

export function createCoverageBaseline(summary) {
  validateSummary(summary, 'Coverage report');
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    totals: {
      coveredStatements: summary.totals.coveredStatements,
      totalStatements: summary.totals.totalStatements,
      percent: summary.totals.percent,
      modules: summary.totals.modules,
    },
    modules: summary.modules.map(module => ({
      file: module.file,
      covered: module.statements.covered,
      total: module.statements.total,
      percent: module.statements.percent,
    })).sort((a, b) => a.file.localeCompare(b.file)),
  };
}

export function compareCoverage(current, baseline, {
  totalTolerance = TOTAL_TOLERANCE,
  moduleTolerance = MODULE_TOLERANCE,
} = {}) {
  validateSummary(current, 'Current coverage report');
  validateBaseline(baseline);
  if (![totalTolerance, moduleTolerance].every(value => Number.isFinite(value) && value >= 0 && value <= 100)) {
    throw new RangeError('Coverage tolerances must be finite percentages between 0 and 100.');
  }

  const regressions = [];
  if (current.totals.percent + totalTolerance < baseline.totals.percent) {
    regressions.push(
      `Overall statement coverage fell from ${baseline.totals.percent}% to ${current.totals.percent}% (allowed drop: ${totalTolerance} percentage point(s)).`,
    );
  }

  const currentModules = new Map(current.modules.map(module => [module.file, module]));
  for (const previous of baseline.modules) {
    const next = currentModules.get(previous.file);
    if (!next) continue;
    if (next.statements.percent + moduleTolerance < previous.percent) {
      regressions.push(
        `${previous.file}: coverage fell from ${previous.percent}% to ${next.statements.percent}% (allowed drop: ${moduleTolerance} percentage point(s)).`,
      );
    }
  }

  return {
    passed: regressions.length === 0,
    regressions,
    baselinePercent: baseline.totals.percent,
    currentPercent: current.totals.percent,
    comparedModules: baseline.modules.filter(module => currentModules.has(module.file)).length,
  };
}

function readJson(filename, label) {
  try {
    return JSON.parse(fs.readFileSync(filename, 'utf8'));
  } catch (error) {
    throw new Error(`Unable to read ${label} at ${path.relative(root, filename)}: ${error.message}`);
  }
}

function main() {
  const mode = process.argv[2] || '--check';
  if (!['--check', '--write'].includes(mode)) throw new Error('Use --check or --write.');
  const summary = readJson(reportPath, 'coverage report');

  if (mode === '--write') {
    const baseline = createCoverageBaseline(summary);
    fs.writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
    process.stdout.write(`Coverage baseline created: ${baseline.totals.percent}% across ${baseline.modules.length} modules.\n`);
    return;
  }

  const stored = readJson(baselinePath, 'coverage baseline');
  const result = compareCoverage(summary, stored);
  process.stdout.write(
    `Coverage ratchet: ${result.currentPercent}% (baseline ${result.baselinePercent}%), ${result.comparedModules} existing modules compared.\n`,
  );
  for (const regression of result.regressions) process.stderr.write(`Coverage regression: ${regression}\n`);
  if (!result.passed) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`Coverage baseline check failed: ${error.stack || error.message}\n`);
    process.exitCode = 1;
  }
}
