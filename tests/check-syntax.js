'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const sourceRoots = ['js', 'tests'];
const files = [];

function collect(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) collect(filename);
    else if (entry.isFile() && /\.(?:js|mjs|cjs)$/i.test(filename)) files.push(filename);
  }
}

for (const directory of sourceRoots) {
  const absolutePath = path.join(root, directory);
  if (!fs.existsSync(absolutePath) || !fs.statSync(absolutePath).isDirectory()) {
    throw new Error(`Required source directory is missing: ${directory}`);
  }
  collect(absolutePath);
}


let failed = false;
for (const filename of [...new Set(files)].sort()) {
  const result = spawnSync(process.execPath, ['--check', filename], {
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true,
  });
  if (result.error) {
    process.stderr.write(`${path.relative(root, filename)}: ${result.error.message}\n`);
    failed = true;
    continue;
  }
  if (result.status !== 0) {
    if (result.stdout) process.stderr.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    failed = true;
  }
}

if (failed) {
  process.exitCode = 1;
} else {
  process.stdout.write(`JavaScript syntax check passed for ${files.length} files.\n`);
}
