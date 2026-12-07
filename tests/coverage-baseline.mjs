import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reportPath = path.join(root, 'test-results', 'coverage', 'coverage-summary.json');
const baselinePath = path.join(root, 'tests', 'coverage-baseline.json');

// Allow small profiler/runtime variation while retaining a strict regression
// guard. Keep these values synchronized with TESTING.md and CI documentation.
const TOTAL_TOLERANCE = 1;
const MODULE_TOLERANCE = 3;
const NEW_MODULE_MINIMUM = 50;

function percentFromCounts(covered, total) {
  return total ? Number((covered * 100 / total).toFixed(1)) : 100;
}

function validPercent(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100;
}

function validModulePath(filename) {
  if (typeof filename !== 'string' || !filename.startsWith('js/') ||
      !/\.m?js$/i.test(filename) || filename.includes('\\')) return false;
  const segments = filename.split('/');
  return segments.every(segment => segment && segment !== '.' && segment !== '..');
}

function validateUniqueModules(modules, label) {
  const paths = new Set();
  for (const module of modules) {
    if (!module || !validModulePath(module.file) || paths.has(module.file)) {
      throw new Error(`${label} contains an invalid or duplicate application module entry.`);
    }
    paths.add(module.file);
  }
  return paths;
}

function validateSummary(summary, label) {
  if (!summary || summary.version !== 1 || !summary.totals ||
      !Number.isSafeInteger(summary.totals.coveredStatements) ||
      !Number.isSafeInteger(summary.totals.totalStatements) ||
      summary.totals.coveredStatements < 0 || summary.totals.totalStatements < 0 ||
      summary.totals.coveredStatements > summary.totals.totalStatements ||
      !validPercent(summary.totals.percent) || !Array.isArray(summary.modules) ||
      summary.totals.modules !== summary.modules.length) {
    throw new Error(`${label} is not a valid statement coverage summary.`);
  }
  validateUniqueModules(summary.modules, label);
  let coveredStatements = 0;
  let totalStatements = 0;
  for (const module of summary.modules) {
    const statements = module.statements;
    if (!statements || !Number.isSafeInteger(statements.covered) ||
        !Number.isSafeInteger(statements.total) || statements.covered < 0 ||
        statements.total < 0 || statements.covered > statements.total ||
        !validPercent(statements.percent) ||
        statements.percent !== percentFromCounts(statements.covered, statements.total)) {
      throw new Error(`${label} contains an invalid statement coverage entry for ${module.file}.`);
    }
    coveredStatements += statements.covered;
    totalStatements += statements.total;
  }
  if (coveredStatements !== summary.totals.coveredStatements ||
      totalStatements !== summary.totals.totalStatements ||
      summary.totals.percent !== percentFromCounts(coveredStatements, totalStatements)) {
    throw new Error(`${label} contains inconsistent aggregate statement coverage totals.`);
  }
}

function validateBaseline(baseline) {
  if (!baseline || baseline.version !== 1 || !baseline.totals ||
      !Number.isSafeInteger(baseline.totals.coveredStatements) ||
      !Number.isSafeInteger(baseline.totals.totalStatements) ||
      baseline.totals.coveredStatements < 0 || baseline.totals.totalStatements < 0 ||
      baseline.totals.coveredStatements > baseline.totals.totalStatements ||
      !validPercent(baseline.totals.percent) || !Array.isArray(baseline.modules) ||
      baseline.totals.modules !== baseline.modules.length) {
    throw new Error('Coverage baseline is not a valid statement coverage baseline.');
  }
  validateUniqueModules(baseline.modules, 'Coverage baseline');
  let coveredStatements = 0;
  let totalStatements = 0;
  for (const module of baseline.modules) {
    if (!validPercent(module.percent) || !Number.isSafeInteger(module.covered) ||
        !Number.isSafeInteger(module.total) || module.covered < 0 ||
        module.total < 0 || module.covered > module.total ||
        module.percent !== percentFromCounts(module.covered, module.total)) {
      throw new Error(`Coverage baseline contains an invalid module entry for ${module.file}.`);
    }
    coveredStatements += module.covered;
    totalStatements += module.total;
  }
  if (coveredStatements !== baseline.totals.coveredStatements ||
      totalStatements !== baseline.totals.totalStatements ||
      baseline.totals.percent !== percentFromCounts(coveredStatements, totalStatements)) {
    throw new Error('Coverage baseline contains inconsistent aggregate statement coverage totals.');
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
  newModuleMinimum = NEW_MODULE_MINIMUM,
} = {}) {
  validateSummary(current, 'Current coverage report');
  validateBaseline(baseline);
  if (![totalTolerance, moduleTolerance, newModuleMinimum].every(value => validPercent(value))) {
    throw new RangeError('Coverage tolerances and new-module minimum must be finite percentages between 0 and 100.');
  }

  const regressions = [];
  if (current.totals.percent + totalTolerance < baseline.totals.percent) {
    regressions.push(
      `Overall statement coverage fell from ${baseline.totals.percent}% to ${current.totals.percent}% (allowed drop: ${totalTolerance} percentage point(s)).`,
    );
  }

  const currentModules = new Map(current.modules.map(module => [module.file, module]));
  const baselineModules = new Map(baseline.modules.map(module => [module.file, module]));
  const missingModules = baseline.modules
    .filter(module => !currentModules.has(module.file))
    .map(module => module.file)
    .sort();
  const newModules = current.modules
    .filter(module => !baselineModules.has(module.file))
    .map(module => ({ file: module.file, percent: module.statements.percent }))
    .sort((a, b) => a.file.localeCompare(b.file));

  for (const filename of missingModules) {
    regressions.push(
      `${filename}: module from the baseline is missing from the current coverage report; verify the removal and regenerate the baseline.`,
    );
  }
  for (const module of newModules) {
    const coverageMessage = module.percent < newModuleMinimum
      ? `coverage ${module.percent}% is below the new-module minimum of ${newModuleMinimum}%.`
      : `coverage ${module.percent}% meets the new-module minimum of ${newModuleMinimum}%, but the baseline has not been updated.`;
    regressions.push(
      `${module.file}: new application module has no baseline entry; ${coverageMessage} Review its tests and regenerate the baseline.`,
    );
  }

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
    comparedModules: baseline.modules.length - missingModules.length,
    missingModules,
    newModules,
  };
}

function readJson(filename, label) {
  try {
    return JSON.parse(fs.readFileSync(filename, 'utf8'));
  } catch (error) {
    throw new Error(`Unable to read ${label} at ${path.relative(root, filename)}: ${error.message}`);
  }
}

export function checkNewModulesBeforeBaselineWrite(summary, previousBaseline = null) {
  validateSummary(summary, 'Coverage report');
  if (previousBaseline) validateBaseline(previousBaseline);
  const known = new Set(previousBaseline?.modules.map(module => module.file) || []);
  const tooLow = summary.modules.filter(module =>
    !known.has(module.file) && module.statements.percent < NEW_MODULE_MINIMUM,
  );
  if (tooLow.length) {
    throw new Error(
      `Refusing to baseline new modules below ${NEW_MODULE_MINIMUM}% coverage: ${tooLow.map(module => `${module.file} (${module.statements.percent}%)`).join(', ')}.`,
    );
  }
  return previousBaseline
    ? previousBaseline.modules.filter(module =>
      !summary.modules.some(current => current.file === module.file),
    ).map(module => module.file)
    : [];
}

function main() {
  const mode = process.argv[2] || '--check';
  if (!['--check', '--write', '--print'].includes(mode)) {
    throw new Error('Use --check, --write or --print.');
  }
  const summary = readJson(reportPath, 'coverage report');
  const candidate = createCoverageBaseline(summary);

  if (mode === '--print') {
    process.stdout.write(`${JSON.stringify(candidate, null, 2)}\n`);
    return;
  }

  if (mode === '--write') {
    const previous = fs.existsSync(baselinePath)
      ? readJson(baselinePath, 'existing coverage baseline')
      : null;
    const removed = checkNewModulesBeforeBaselineWrite(summary, previous);
    fs.writeFileSync(baselinePath, `${JSON.stringify(candidate, null, 2)}\n`);
    process.stdout.write(`Coverage baseline created: ${candidate.totals.percent}% across ${candidate.modules.length} modules.\n`);
    if (removed.length) {
      process.stdout.write(`Removed modules reflected in the baseline: ${removed.join(', ')}\n`);
    }
    return;
  }

  const stored = readJson(baselinePath, 'coverage baseline');
  const result = compareCoverage(summary, stored);
  process.stdout.write(
    `Coverage ratchet: ${result.currentPercent}% (baseline ${result.baselinePercent}%), ${result.comparedModules}/${stored.modules.length} baseline modules compared; ${result.newModules.length} new, ${result.missingModules.length} missing.\n`,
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
