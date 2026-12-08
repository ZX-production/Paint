'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const POLICY = require('../resource-constraint-policy.json');
const RESOURCE_NAME_PART = /(?:^|_)(?:MAX|MIN|LIMIT|BUDGET|CAP|THRESHOLD|BATCH|BUFFER|PHYSICAL_HEIGHT|RECENTER_MARGIN)(?:_|$)/;

function collectJavaScriptFiles(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...collectJavaScriptFiles(filename));
    else if (entry.isFile() && filename.endsWith('.js')) files.push(filename);
  }
  return files;
}

function relativePath(filename) {
  return path.relative(ROOT, filename).split(path.sep).join('/');
}

function readRepositoryFile(filename) {
  return fs.readFileSync(path.join(ROOT, filename), 'utf8');
}

function parseAttributes(tag) {
  const attributes = new Map();
  const pattern = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let match;
  while ((match = pattern.exec(tag))) {
    attributes.set(match[1].toLowerCase(), match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attributes;
}

function walkAst(node, visit) {
  if (!node || typeof node !== 'object' || typeof node.type !== 'string') return;
  visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const child of value) walkAst(child, visit);
    } else if (value && typeof value === 'object' && typeof value.type === 'string') {
      walkAst(value, visit);
    }
  }
}

function memberPath(node) {
  if (!node) return '';
  if (node.type === 'Identifier') return node.name;
  if (node.type !== 'MemberExpression') return '';
  const object = memberPath(node.object);
  const property = node.computed
    ? node.property.type === 'Literal' ? String(node.property.value) : ''
    : node.property.name;
  return object && property ? object + '.' + property : '';
}

function calleeName(node) {
  if (!node) return '';
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'MemberExpression') {
    const object = memberPath(node.object);
    const property = node.computed
      ? node.property.type === 'Literal' ? String(node.property.value) : ''
      : node.property.name;
    return object && property ? object + '.' + property : '';
  }
  return '';
}

function functionNode(ast, name) {
  let found = null;
  walkAst(ast, node => {
    if (node.type === 'FunctionDeclaration' && node.id?.name === name) found = node;
    if (node.type === 'VariableDeclarator' && node.id?.name === name &&
        ['ArrowFunctionExpression', 'FunctionExpression'].includes(node.init?.type)) {
      found = node.init;
    }
  });
  return found;
}

function containsMemberPath(node, candidates) {
  let found = false;
  walkAst(node, child => {
    if (candidates.has(memberPath(child))) found = true;
  });
  return found;
}

function findNumericUpperBounds(node, targetPaths) {
  const matches = [];
  const isNumeric = value => value?.type === 'Literal' && typeof value.value === 'number';
  walkAst(node, child => {
    if (child.type === 'BinaryExpression') {
      const left = memberPath(child.left);
      const right = memberPath(child.right);
      if ((child.operator === '>' || child.operator === '>=') &&
          targetPaths.has(left) && isNumeric(child.right)) {
        matches.push(child);
      } else if ((child.operator === '<' || child.operator === '<=') &&
          isNumeric(child.left) && targetPaths.has(right)) {
        matches.push(child);
      }
    }
    if (child.type === 'CallExpression') {
      const name = calleeName(child.callee);
      if (name === 'Math.min' && child.arguments.some(isNumeric) &&
          child.arguments.some(argument => containsMemberPath(argument, targetPaths))) {
        matches.push(child);
      } else if (name === 'clamp' && child.arguments.length >= 3 &&
          isNumeric(child.arguments[2]) && containsMemberPath(child.arguments[0], targetPaths)) {
        matches.push(child);
      }
    }
  });
  return matches;
}

async function parseApplicationFile(filename) {
  const { parse } = await import('../vendor/acorn.mjs');
  const source = readRepositoryFile(filename);
  return { source, ast: parse(source, { ecmaVersion: 'latest', sourceType: 'script' }) };
}

test('every named resource, cache, buffer, and scheduling bound has an inventory entry', () => {
  const declared = new Set();
  for (const filename of collectJavaScriptFiles(path.join(ROOT, 'js'))) {
    const source = fs.readFileSync(filename, 'utf8');
    const pattern = /\b(?:const|let|var)\s+([A-Z][A-Z0-9_]*)\s*=/g;
    for (const match of source.matchAll(pattern)) {
      if (RESOURCE_NAME_PART.test(match[1])) declared.add(relativePath(filename) + ':' + match[1]);
    }
  }

  const registered = new Set(POLICY.resourceConstants.map(item => item.path + ':' + item.name));
  assert.deepEqual([...declared].sort(), [...registered].sort(),
    'A new or removed named resource bound must be reviewed in RESOURCE-CONSTRAINT-INVENTORY.md and tests/resource-constraint-policy.json.');
  for (const item of POLICY.resourceConstants) {
    assert.ok(item.classification, item.path + ':' + item.name + ' needs a classification.');
    assert.ok(item.reason, item.path + ':' + item.name + ' needs a rationale.');
  }
});

test('all static input min/max/maxlength attributes are explicitly classified', () => {
  const html = readRepositoryFile('index.html');
  const actual = [];
  for (const match of html.matchAll(/<input\b[^>]*>/gi)) {
    const attributes = parseAttributes(match[0]);
    const id = attributes.get('id');
    if (!id) continue;
    for (const attribute of ['min', 'max', 'maxlength']) {
      if (attributes.has(attribute)) actual.push({
        id,
        attribute,
        value: attributes.get(attribute),
      });
    }
  }
  const expected = POLICY.htmlInputBounds.map(({ id, attribute, value }) => ({ id, attribute, value }));
  const sort = items => items.sort((a, b) =>
    (a.id + ':' + a.attribute + ':' + a.value).localeCompare(b.id + ':' + b.attribute + ':' + b.value));
  assert.deepEqual(sort(actual), sort(expected),
    'Every input bound must be registered with a reason; do not add hidden max/maxlength limits.');
  for (const item of POLICY.htmlInputBounds) {
    assert.ok(item.classification && item.reason, item.id + '.' + item.attribute + ' needs a classification and rationale.');
  }
});

test('dynamic JavaScript max/maxLength setters and max attributes require explicit review', async () => {
  const findings = [];
  for (const filename of collectJavaScriptFiles(path.join(ROOT, 'js'))) {
    const { ast, source } = await parseApplicationFile(relativePath(filename));
    walkAst(ast, node => {
      if (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression') {
        const name = node.left.computed && node.left.property.type === 'Literal'
          ? String(node.left.property.value)
          : node.left.property.name;
        if (name === 'max' || name === 'maxLength') {
          findings.push(relativePath(filename) + ': ' + source.slice(node.start, node.end));
        }
      }
      if (node.type === 'CallExpression' && calleeName(node.callee).endsWith('.setAttribute') &&
          node.arguments[0]?.type === 'Literal' &&
          ['max', 'maxlength'].includes(String(node.arguments[0].value).toLowerCase())) {
        findings.push(relativePath(filename) + ': ' + source.slice(node.start, node.end));
      }
    });
  }
  assert.deepEqual(findings, [],
    'Dynamic UI upper bounds must be added to the inventory with a domain or platform rationale.');
});

test('raster and project imports and palette multipliers have no artificial upper caps', () => {
  const resourceLimits = readRepositoryFile('js/document/resource-limits.js');
  const project = readRepositoryFile('js/io/project.js');
  const projectSerializer = readRepositoryFile('js/io/project-serializer.js');
  const image = readRepositoryFile('js/io/image.js');
  const controls = readRepositoryFile('js/ui/controls.js');
  const palette = readRepositoryFile('js/ui/palette.js');
  const html = readRepositoryFile('index.html');
  const accessibility = readRepositoryFile('js/ui/accessibility.js');
  assert.doesNotMatch(resourceLimits, /MAX_RASTER_DIMENSION|MAX_IMPORT_WORKING_SET_BYTES|MIN_IMPORT_WORKING_SET_BYTES|createProjectImportBudget/);
  assert.doesNotMatch(project, /projectImportBudget|createProjectImportBudget/);
  assert.doesNotMatch(projectSerializer, /projectImportBudget|createProjectImportBudget/);
  assert.match(image, /DocumentResourceLimits\.assertRasterDimensions/);
  assert.doesNotMatch(controls, /clamp\(Math\.trunc\([^)]*\),\s*1,\s*32\)/);
  assert.doesNotMatch(html.match(/<input\b[^>]*id="multiplierInput"[^>]*>/)?.[0] || '', /\bmax=/i);
  assert.match(palette, /PALETTE_SCROLL_WINDOW_PX/);
  assert.doesNotMatch(palette, /m\s*>\s*32|multiplier\s*>\s*32/);
  assert.doesNotMatch(accessibility, /1–32/);
});

test('JPEG and SVG header probes are incremental and font families are not length-capped', () => {
  const image = readRepositoryFile('js/io/image.js');
  const fonts = readRepositoryFile('js/tools/font-catalog.js');
  const selection = readRepositoryFile('js/rendering/selection-renderer.js');
  const writer = readRepositoryFile('js/io/project-writer.js');
  assert.match(image, /IMAGE_HEADER_SCAN_BUFFER_BYTES/);
  assert.match(image, /readSvgRootStartTag/);
  assert.doesNotMatch(image, /4 \* 1024 \* 1024/);
  assert.doesNotMatch(image, /65536/);
  assert.doesNotMatch(fonts, /family\.length\s*>\s*256/);
  assert.match(selection, /let next = new Float64Array\(capacity\)/);
  assert.doesNotMatch(selection, /nextCapacity = Math\.min\(0xffffffff/);
  assert.match(selection, /queue: new Float64Array\(0\)/);
  assert.doesNotMatch(selection, /size > 0xffffffff/);
  assert.match(writer, /const MAX_UINT64 = 0xFFFFFFFFFFFFFFFFn/);
});

test('state assignments using clamp/min/max stay explicitly reviewed', async () => {
  const findings = [];
  for (const filename of collectJavaScriptFiles(path.join(ROOT, 'js'))) {
    const relative = relativePath(filename);
    const { ast, source } = await parseApplicationFile(relative);
    walkAst(ast, node => {
      if (node.type !== 'AssignmentExpression' || node.operator !== '=' ||
          !memberPath(node.left).startsWith('state.')) return;
      if (['clamp', 'Math.min', 'Math.max'].includes(calleeName(node.right?.callee))) {
        const property = memberPath(node.left).slice('state.'.length);
        const expression = source.slice(node.right.start, node.right.end).replace(/\s+/g, ' ').trim();
        findings.push({ path: relative, property, expression });
      }
    });
  }

  const expected = POLICY.stateClampAssignments.map(item => ({
    path: item.path,
    property: item.property,
    expression: item.expression,
  }));
  const sort = items => items.sort((a, b) =>
    (a.path + ':' + a.property + ':' + a.expression).localeCompare(b.path + ':' + b.property + ':' + b.expression));
  assert.deepEqual(sort(findings), sort(expected),
    'A clamped state setting changed or was added. Review whether its upper bound is a domain constraint or an artificial product limit.');
});

test('canvas creation, zoom, font size, and layer count have no fixed numeric upper cap', async () => {
  const invariants = [
    { path: 'js/core.js', name: 'newCanvas', targets: new Set(['w', 'h']) },
    { path: 'js/ui/canvas-interaction.js', name: 'isUsableViewTransform', targets: new Set(['scale']) },
    { path: 'js/tools/text.js', name: 'createTextField', targets: new Set(['fontSize']) },
    { path: 'js/ui/layers-panel.js', name: 'layerAction', targets: new Set(['state.layers.length']) },
  ];

  for (const item of invariants) {
    const { ast } = await parseApplicationFile(item.path);
    const fn = functionNode(ast, item.name);
    assert.ok(fn, item.path + ' must contain ' + item.name + '().');
    const bounds = findNumericUpperBounds(fn, item.targets);
    assert.deepEqual(bounds, [],
      item.path + ':' + item.name + ' must not acquire a numeric upper bound for ' + [...item.targets].join(', ') + '.');
  }

  const options = readRepositoryFile('js/ui/tool-options.js');
  assert.doesNotMatch(options, /\b(?:input|field|f)\.(?:max|maxLength)\s*=/,
    'Generated brush, outline, and font-size controls must not assign upper bounds.');
});

test('the project unsigned 64-bit file-length boundary is documented and enforced', () => {
  const writer = readRepositoryFile('js/io/project-writer.js');
  assert.match(writer, /const MAX_UINT64 = 0xFFFFFFFFFFFFFFFFn/);
  assert.match(writer, /metadataByteLength > MAX_UINT64/);
  assert.ok(POLICY.resourceConstants.some(item =>
    item.path === 'js/io/project-writer.js' &&
    item.name === 'MAX_UINT64' &&
    item.classification === 'file-format-representation'));
});

test('the inventory and baseline document are linked from the test guide', () => {
  const guide = readRepositoryFile('TESTING.md');
  assert.match(guide, /RESOURCE-CONSTRAINT-INVENTORY\.md/);
  assert.match(guide, /resource-constraint-policy\.json/);
  assert.match(guide, /resource-constraint-audit\.test\.js/);
});
