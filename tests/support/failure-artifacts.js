'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');

function safeFileSegment(value, fallback = 'test') {
  const normalized = String(value || '')
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .replace(/-+/g, '-')
    .slice(0, 72);
  return normalized || fallback;
}

function describeError(error) {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack || null,
      code: error.code || null,
    };
  }
  return { name: 'ThrownValue', message: String(error), stack: null, code: null };
}

function writeFailureArtifacts(projectRoot, {
  testName,
  error,
  metadata = {},
  pageSnapshot = null,
  screenshot = null,
  diagnostics = {},
  captureErrors = [],
  chromiumStderr = '',
  outputDirectory = path.join('test-results', 'failures'),
}) {
  if (typeof projectRoot !== 'string' || !projectRoot) throw new TypeError('A project root is required for failure artifacts.');
  if (typeof testName !== 'string' || !testName.trim()) throw new TypeError('A failing test name is required for failure artifacts.');

  const root = path.resolve(projectRoot);
  const baseDirectory = path.resolve(root, outputDirectory);
  const relativeBase = path.relative(root, baseDirectory);
  if (relativeBase === '..' || relativeBase.startsWith(`..${path.sep}`) || path.isAbsolute(relativeBase)) {
    throw new Error('The failure-artifact directory must remain inside the project root.');
  }

  const failedAt = new Date().toISOString();
  const stamp = failedAt.replace(/[:.]/g, '-');
  const directoryName = `${stamp}-pid${process.pid}-${randomBytes(3).toString('hex')}-${safeFileSegment(testName)}`;
  const directory = path.join(baseDirectory, directoryName);
  fs.mkdirSync(directory, { recursive: true });

  const snapshot = pageSnapshot && typeof pageSnapshot === 'object' ? { ...pageSnapshot } : null;
  let pageHtml = null;
  if (typeof snapshot?.html === 'string') {
    pageHtml = snapshot.html;
    delete snapshot.html;
  }

  const files = [];
  if (Buffer.isBuffer(screenshot) && screenshot.length > 0) {
    fs.writeFileSync(path.join(directory, 'screenshot.png'), screenshot);
    files.push('screenshot.png');
  }
  if (pageHtml !== null) {
    fs.writeFileSync(path.join(directory, 'page.html'), pageHtml, 'utf8');
    files.push('page.html');
  }

  files.push('failure.json', 'diagnostics.md');
  const report = {
    schemaVersion: 1,
    failedAt,
    testName,
    error: describeError(error),
    metadata,
    page: snapshot,
    diagnostics,
    captureErrors,
    chromiumStderr: String(chromiumStderr || '').slice(-20000) || null,
    artifacts: files.slice(),
  };
  fs.writeFileSync(path.join(directory, 'failure.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  const sections = [
    `# Browser test failure: ${testName}`,
    `- Failed at: ${failedAt}`,
    `- Artifact directory: ${path.relative(root, directory).split(path.sep).join('/')}`,
    `- Error: ${report.error.name}: ${report.error.message}`,
    `- Seed: ${metadata.seed || '(not shuffled)'}`,
    `- Order: ${metadata.orderMode || '(unknown)'}`,
    `- Isolation: ${metadata.isolation || '(unknown)'}`,
    `- Shard: ${metadata.shard ? `${metadata.shard.index}/${metadata.shard.count}` : '(none)'}`,
    `- Scenario: ${metadata.scenarioIndex && metadata.scenarioCount ? `${metadata.scenarioIndex}/${metadata.scenarioCount}` : '(not applicable)'}`,
  ];
  if (report.error.stack) sections.push('## Stack\n```text\n' + report.error.stack + '\n```');
  if (Array.isArray(metadata.replayCommands) && metadata.replayCommands.length) sections.push(`## Replay commands\n\`\`\`text\n${metadata.replayCommands.join('\n')}\n\`\`\``);
  if (pageSnapshot) {
    sections.push('## Page', `- URL: ${pageSnapshot.url || '(unavailable)'}`, `- Title: ${pageSnapshot.title || '(unavailable)'}`, `- Ready state: ${pageSnapshot.readyState || '(unavailable)'}`);
  }
  for (const key of ['runtimeErrors', 'consoleErrors', 'networkRequests', 'networkFailures', 'externalRequests', 'inFlightRequests', 'dialogs', 'downloads', 'mouseButtonsPressed']) {
    const values = diagnostics[key];
    if (Array.isArray(values) && values.length) sections.push(`## ${key}\n\`\`\`json\n${JSON.stringify(values, null, 2)}\n\`\`\``);
  }
  if (captureErrors.length) sections.push(`## Artifact capture warnings\n${captureErrors.map(message => `- ${message}`).join('\n')}`);
  if (report.chromiumStderr) sections.push(`## Chromium stderr\n\`\`\`text\n${report.chromiumStderr}\n\`\`\``);
  sections.push('## Files', ...files.map(file => `- ${file}`));
  fs.writeFileSync(path.join(directory, 'diagnostics.md'), `${sections.join('\n\n')}\n`, 'utf8');

  return {
    directory,
    relativeDirectory: path.relative(root, directory).split(path.sep).join('/'),
    files,
  };
}

module.exports = { safeFileSegment, describeError, writeFailureArtifacts };
