import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { writeCoverageReport } = require('./support/coverage.js');

try {
  const { summary, paths } = await writeCoverageReport();
  process.stdout.write(`Chromium statement coverage: ${summary.totals.coveredStatements}/${summary.totals.totalStatements} (${summary.totals.percent}%) across ${summary.totals.modules} application modules.\\n`);
  for (const filename of ['js/document/selection-mask.js', 'js/io/image.js']) {
    const module = summary.modules.find(item => item.file === filename);
    if (!module) continue;
    const lines = module.uncoveredLines.length ? module.uncoveredLines.join(', ') : 'none';
    process.stdout.write(`Coverage detail ${filename}: ${module.statements.percent}% (uncovered statement lines: ${lines}).\\n`);
  }
  process.stdout.write(`Markdown report: ${paths.markdown}\\nJSON report: ${paths.json}\\n`);
  if (summary.unmatchedUrls.length) {
    process.stdout.write(`Unmapped script URLs: ${summary.unmatchedUrls.length}\\n`);
  }
} catch (error) {
  process.stderr.write(`Unable to build Chromium coverage report: ${error.stack || error.message}\\n`);
  process.exitCode = 1;
}
