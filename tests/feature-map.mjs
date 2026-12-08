import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { browserCaseModules, compareBrowserCaseFiles } = require('./support/browser-case-modules');
const testsDirectory = path.join(root, 'tests');
const manifestPath = path.join(testsDirectory, 'feature-map.json');
const markdownPath = path.join(root, 'tests', 'FEATURE-MAP.md');

function isWithinDirectory(directory, candidate) {
  const relative = path.relative(directory, candidate);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function resolveTestFile(relativePath) {
  if (typeof relativePath !== 'string' || !relativePath.startsWith('tests/')) {
    throw new Error(`Feature map paths must be project-relative tests paths: ${relativePath}`);
  }
  const absolutePath = path.resolve(root, relativePath);
  if (!isWithinDirectory(testsDirectory, absolutePath) ||
      !fs.existsSync(absolutePath) ||
      !fs.statSync(absolutePath).isFile()) {
    throw new Error(`Feature map references a missing or unsafe test file: ${relativePath}`);
  }

  // Reject symlinks inside tests/ that resolve to files outside the test tree.
  const realTestsDirectory = fs.realpathSync(testsDirectory);
  const realFile = fs.realpathSync(absolutePath);
  if (!isWithinDirectory(realTestsDirectory, realFile)) {
    throw new Error(`Feature map references a missing or unsafe test file: ${relativePath}`);
  }
  return realFile;
}

function verifyTestPathTraversalIsRejected() {
  for (const relativePath of ['tests/../package.json', 'tests/../../README.md']) {
    let rejected = false;
    try {
      resolveTestFile(relativePath);
    } catch (error) {
      if (!error.message.startsWith('Feature map references a missing or unsafe test file:')) throw error;
      rejected = true;
    }
    if (!rejected) {
      throw new Error(`Feature map path validation accepted a path outside tests/: ${relativePath}`);
    }
  }
}

function discoverTestFiles(directory = testsDirectory) {
  const files = [];
  const entries = fs.readdirSync(directory, { withFileTypes: true })
    .sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);

  for (const entry of entries) {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...discoverTestFiles(absolutePath));
    } else if (entry.isFile() && /\.test\.(?:js|cjs|mjs)$/i.test(entry.name)) {
      files.push(path.relative(root, absolutePath).split(path.sep).join('/'));
    }
  }
  return files;
}

function loadBrowserCases(relativePath, cache) {
  if (!cache.has(relativePath)) {
    const cases = require(resolveTestFile(relativePath));
    if (!Array.isArray(cases)) throw new Error(`Browser case module does not export an array: ${relativePath}`);
    cache.set(relativePath, cases);
  }
  return cache.get(relativePath);
}

function validateManifest(manifest) {
  if (manifest?.version !== 1 || !Array.isArray(manifest.features) || !manifest.features.length) {
    throw new Error('Feature map manifest must contain version 1 and a non-empty features array.');
  }
  const ids = new Set();
  const caseCache = new Map();
  const mappedCaseFiles = new Set();
  const mappedTestFiles = new Set();
  const mappedScenarios = new Set();
  for (const feature of manifest.features) {
    if (!feature || typeof feature.id !== 'string' || !/^[a-z0-9-]+$/.test(feature.id) || ids.has(feature.id)) {
      throw new Error(`Feature map contains a missing or duplicate feature id: ${feature?.id}`);
    }
    ids.add(feature.id);
    if (typeof feature.title !== 'string' || !feature.title.trim() || typeof feature.purpose !== 'string' || !feature.purpose.trim()) {
      throw new Error(`Feature ${feature.id} must have a title and purpose.`);
    }
    for (const group of ['unit', 'integration']) {
      if (!Array.isArray(feature[group])) throw new Error(`Feature ${feature.id} must define ${group} test files.`);
      for (const relativePath of feature[group]) {
        resolveTestFile(relativePath);
        mappedTestFiles.add(relativePath);
      }
    }
    if (!Array.isArray(feature.scenarios)) throw new Error(`Feature ${feature.id} must define browser scenarios.`);
    const featureScenarioKeys = new Set();
    for (const scenario of feature.scenarios) {
      if (!scenario || typeof scenario.file !== 'string' || typeof scenario.name !== 'string' || !scenario.name.trim()) {
        throw new Error(`Feature ${feature.id} contains an invalid browser scenario reference.`);
      }
      const cases = loadBrowserCases(scenario.file, caseCache);
      if (!cases.some(testCase => testCase?.name === scenario.name)) {
        throw new Error(`Feature ${feature.id} references an unknown scenario in ${scenario.file}: ${scenario.name}`);
      }
      const scenarioKey = `${scenario.file}::${scenario.name}`;
      if (featureScenarioKeys.has(scenarioKey)) {
        throw new Error(`Feature ${feature.id} maps the same browser scenario more than once: ${scenarioKey}`);
      }
      featureScenarioKeys.add(scenarioKey);
      mappedCaseFiles.add(scenario.file);
      mappedScenarios.add(scenarioKey);
    }
  }

  const browserCaseDirectory = path.join(testsDirectory, 'integration', 'browser');
  const allBrowserCaseFiles = fs.readdirSync(browserCaseDirectory)
    .filter(filename => filename.endsWith('.cases.js'))
    .map(filename => `tests/integration/browser/${filename}`);
  const moduleDifferences = compareBrowserCaseFiles(allBrowserCaseFiles);
  if (moduleDifferences.unregistered.length || moduleDifferences.missing.length) {
    throw new Error([
      moduleDifferences.unregistered.length ? `Browser case modules are not imported by the runner: ${moduleDifferences.unregistered.join(', ')}` : '',
      moduleDifferences.missing.length ? `Browser runner references missing case modules: ${moduleDifferences.missing.join(', ')}` : '',
    ].filter(Boolean).join('\n'));
  }
  for (const relativePath of browserCaseModules) {
    const cases = loadBrowserCases(relativePath, caseCache);
    if (!Array.isArray(cases)) throw new Error(`Browser case module does not export an array: ${relativePath}`);
  }
  const unmappedCaseFiles = allBrowserCaseFiles.filter(filename => !mappedCaseFiles.has(filename));
  if (unmappedCaseFiles.length) {
    throw new Error(`Feature map does not reference browser case modules: ${unmappedCaseFiles.join(', ')}`);
  }

  const allTestFiles = discoverTestFiles();
  const unmappedTestFiles = allTestFiles.filter(filename => !mappedTestFiles.has(filename));
  const nonTestFiles = [...mappedTestFiles].filter(filename => !allTestFiles.includes(filename));
  if (unmappedTestFiles.length || nonTestFiles.length) {
    throw new Error([
      unmappedTestFiles.length ? `Executable test files are missing from the feature map: ${unmappedTestFiles.join(', ')}` : '',
      nonTestFiles.length ? `Feature map references files that are not executable test modules: ${nonTestFiles.join(', ')}` : '',
    ].filter(Boolean).join('\\n'));
  }

  return {
    featureCount: manifest.features.length,
    mappedScenarioCount: mappedScenarios.size,
    browserCaseFileCount: allBrowserCaseFiles.length,
    testFileCount: allTestFiles.length,
  };
}

function renderMarkdown(manifest, stats) {
  const lines = [
    '# Карта покрытия функциональности Paint',
    '',
    'Карта связывает пользовательские возможности и внутренние подсистемы с существующими модульными и интеграционными проверками. В списке браузерных сценариев приведены репрезентативные проверки; полный набор выполняется через `npm test`.',
    '',
    `**Функциональных областей:** ${stats.featureCount}. **Привязанных браузерных сценариев:** ${stats.mappedScenarioCount}. **Модулей браузерных сценариев:** ${stats.browserCaseFileCount}. **Файлов тестов:** ${stats.testFileCount}.`,
    '',
  ];
  for (const feature of manifest.features) {
    lines.push(`## ${feature.title}`, '', feature.purpose, '');
    lines.push(`**Unit:** ${feature.unit.length ? feature.unit.map(file => `\`${file}\``).join(', ') : 'отдельные unit-тесты не выделены'}`);
    lines.push(`**Integration:** ${feature.integration.length ? feature.integration.map(file => `\`${file}\``).join(', ') : 'нет отдельных интеграционных файлов'}`, '');
    if (feature.scenarios.length) {
      lines.push('**Проверяемые браузерные сценарии:**');
      for (const scenario of feature.scenarios) lines.push(`- \`${scenario.file}\` — ${scenario.name}`);
      lines.push('');
    }
  }
  lines.push(
    '## Измерение покрытия кода',
    '',
    'Команда `npm run test:coverage` запускает воспроизводимые браузерные шарды и Canvas-проверки с V8 Precise Coverage в актуальном Chromium. Отчёт по исполняемым операторам для каждого JS-модуля создаётся в `test-results/coverage/coverage-summary.md` и `coverage-summary.json`. Это statement coverage, а не branch coverage.',
    '',
    'Два особо тяжёлых flood-fill stress-сценария исключены только из профилирования, поскольку точный V8-счётчик непропорционально замедляет обработку миллионов пикселей. Оба сценария продолжают выполняться в обычном `npm test`.',
    '',
    '## Как поддерживать карту',
    '',
    'При добавлении, переименовании или удалении unit-, integration- или browser-сценария обновите `tests/feature-map.json`. Команда `npm run test:feature-map` проверяет существование и привязку каждого исполняемого тестового файла, а также соответствие всех браузерных case-модулей реестру и карте.',
    '',
  );
  return lines.join('\n');
}

try {
  verifyTestPathTraversalIsRejected();
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const stats = validateManifest(manifest);
  const markdown = renderMarkdown(manifest, stats);
  const mode = process.argv[2] || '--check';
  if (mode === '--write') {
    fs.writeFileSync(markdownPath, markdown);
    process.stdout.write(`Feature map generated: ${path.relative(root, markdownPath)} (${stats.featureCount} areas, ${stats.mappedScenarioCount} scenarios, ${stats.testFileCount} test files).\n`);
  } else if (mode === '--check') {
    const current = (fs.existsSync(markdownPath) ? fs.readFileSync(markdownPath, 'utf8') : '').replace(/\r\n/g, '\n');
    if (current !== markdown) {
      let difference = 0;
      while (difference < current.length && difference < markdown.length &&
          current[difference] === markdown[difference]) difference++;
      const lineAt = (value, offset) => value.slice(0, offset).split('\\n').length;
      const currentLine = lineAt(current, difference);
      const expectedLine = lineAt(markdown, difference);
      const lineText = (value, line) => value.split('\\n')[line - 1] || '(end of file)';
      throw new Error(
        'tests/FEATURE-MAP.md is out of date. Run: node tests/feature-map.mjs --write. ' +
        `Current: ${current.length} characters, expected: ${markdown.length}; ` +
        `first difference at current line ${currentLine}, expected line ${expectedLine}.\\n` +
        `Current: ${lineText(current, currentLine)}\\nExpected: ${lineText(markdown, expectedLine)}\\n` +
        `First code units: current U+${(current.charCodeAt(difference) ?? 0).toString(16).padStart(4, '0')}, ` +
        `expected U+${(markdown.charCodeAt(difference) ?? 0).toString(16).padStart(4, '0')}`,
      );
    }
    process.stdout.write(`Feature map validated: ${stats.featureCount} areas, ${stats.mappedScenarioCount} scenarios across ${stats.browserCaseFileCount} browser modules and ${stats.testFileCount} test files.\n`);
  } else {
    throw new Error(`Unknown mode ${mode}. Use --check or --write.`);
  }
} catch (error) {
  process.stderr.write(`Feature map validation failed: ${error.stack || error.message}\n`);
  process.exitCode = 1;
}
