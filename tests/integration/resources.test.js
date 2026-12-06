'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const ignoredReferences = /^(?:data:|blob:|#|about:|javascript:|mailto:|tel:)/i;
const externalReference = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

function parseAttributes(tag) {
  const attributes = new Map();
  const content = tag.replace(/^<[a-z][a-z0-9:-]*/i, '').replace(/\/?\s*>$/, '');
  const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let match;
  while ((match = pattern.exec(content))) {
    attributes.set(match[1].toLowerCase(), match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attributes;
}

function resolveLocalFile(reference, sourceFile, label) {
  const value = String(reference || '').trim();
  if (!value || ignoredReferences.test(value)) return null;
  assert.ok(!externalReference.test(value), `${label} must use a local file: ${value}`);
  assert.ok(!value.startsWith('/'), `${label} must be relative to the application directory: ${value}`);
  assert.ok(!value.includes('\\'), `${label} must use URL path separators: ${value}`);
  let pathname;
  try {
    pathname = decodeURIComponent(value.split(/[?#]/, 1)[0]);
  } catch (_) {
    assert.fail(`${label} contains invalid URL encoding: ${value}`);
  }
  assert.ok(pathname && pathname !== '.', `${label} does not identify a file: ${value}`);
  const target = path.resolve(path.dirname(sourceFile), pathname);
  const relative = path.relative(root, target);
  assert.ok(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative), `${label} escapes the project directory: ${value}`);
  assert.ok(fs.existsSync(target) && fs.statSync(target).isFile(), `${label} references a missing local file: ${value}`);
  const realTarget = fs.realpathSync(target);
  const realRelative = path.relative(fs.realpathSync(root), realTarget);
  assert.ok(realRelative && realRelative !== '..' && !realRelative.startsWith(`..${path.sep}`) && !path.isAbsolute(realRelative), `${label} resolves outside the project directory: ${value}`);
  return target;
}

function collectCssReferences(css, label) {
  const references = [...css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi)]
    .map(match => ({ value: (match[1] ?? match[2] ?? match[3] ?? '').trim(), label: `${label} url()` }));
  const imports = [...css.matchAll(/@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)')\s*\)?/gi)]
    .map(match => ({ value: match[1] ?? match[2], label: `${label} @import` }));
  return [...references, ...imports];
}

function collectHtmlAssets(html) {
  const references = [];
  const inlineStyles = [];
  const inlineScripts = [];
  const scriptTypes = [];
  const asyncScripts = [];
  for (const match of html.matchAll(/<([a-z][a-z0-9:-]*)\b[^>]*>/gi)) {
    const tagName = match[1].toLowerCase();
    const attributes = parseAttributes(match[0]);
    for (const name of ['src', 'href', 'poster', 'data']) {
      const value = attributes.get(name);
      if (value) references.push({ value, label: `HTML ${tagName}[${name}]` });
    }
    const srcset = attributes.get('srcset');
    if (srcset) {
      for (const item of srcset.split(',')) {
        const value = item.trim().split(/\s+/, 1)[0];
        if (value) references.push({ value, label: `HTML ${tagName}[srcset]` });
      }
    }
    const style = attributes.get('style');
    if (style) inlineStyles.push(style);
    if (tagName === 'script') {
      scriptTypes.push(attributes.get('type') || 'classic');
      if (attributes.has('async')) asyncScripts.push(attributes.get('src') || 'inline script');
    }
    if (tagName === 'meta' && (attributes.get('http-equiv') || '').toLowerCase() === 'refresh') {
      const refresh = attributes.get('content') || '';
      const target = refresh.match(/(?:^|;)\s*url\s*=\s*['"]?([^;'"\s]+)['"]?/i)?.[1];
      if (target) references.push({ value: target, label: 'HTML meta refresh' });
    }
  }
  for (const match of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) inlineStyles.push(match[1]);
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (!/\bsrc\s*=/.test(match[1])) inlineScripts.push(match[2]);
  }
  return { references, inlineStyles, inlineScripts, scriptTypes, asyncScripts };
}

function collectJavaScriptReferences(source, filename) {
  const references = [];
  const patterns = [
    { pattern: /\bnew\s+URL\s*\(\s*(['"])(.*?)\1/g, label: 'JavaScript new URL()' },
    { pattern: /\bfetch\s*\(\s*(['"])(.*?)\1/g, label: 'JavaScript fetch()' },
    { pattern: /\bimport\s*\(\s*(['"])(.*?)\1/g, label: 'JavaScript import()' },
    { pattern: /\.open\s*\(\s*['"](?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)['"]\s*,\s*(['"])(.*?)\1/g, label: 'JavaScript XMLHttpRequest.open()' },
  ];
  for (const item of patterns) {
    for (const match of source.matchAll(item.pattern)) {
      references.push({
        value: match[2],
        label: `${filename} ${item.label}`,
        baseFile: path.join(root, 'index.html'),
      });
    }
  }
  return references;
}


function assertNoNetworkApis(source, label) {
  const patterns = [
    [/\bfetch\s*\(/, 'fetch()'],
    [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
    [/\bWebSocket\s*\(/, 'WebSocket'],
    [/\bEventSource\s*\(/, 'EventSource'],
    [/\bnavigator\s*\.\s*sendBeacon\s*\(/, 'navigator.sendBeacon()'],
    [/\bserviceWorker\s*\.\s*register\s*\(/, 'service worker registration'],
  ];
  for (const [pattern, api] of patterns) {
    assert.doesNotMatch(source, pattern, `${label} must not use ${api}; Paint runs without network access.`);
  }
}

function collectJavaScriptFiles(directory) {
  const result = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...collectJavaScriptFiles(filename));
    else if (entry.isFile() && filename.endsWith('.js')) result.push(filename);
  }
  return result;
}

function assertNoExternalUrlLiterals(source, label) {
  assert.doesNotMatch(source, /(?:https?|wss?):\/\//i, `${label} must not contain absolute network URLs.`);
}

test('HTML asset collection detects async scripts regardless of attribute order or casing', () => {
  const assets = collectHtmlAssets([
    '<script src="./first.js" async></script>',
    '<script ASYNC src="./second.js"></script>',
    '<script src="./ordered.js"></script>',
  ].join(''));
  assert.deepEqual(assets.asyncScripts, ['./first.js', './second.js']);
});

test('the application has only local, server-free dependencies', async () => {
  const htmlPath = path.join(root, 'index.html');
  const cssPath = path.join(root, 'styles.css');
  const html = await fs.promises.readFile(htmlPath, 'utf8');
  const css = await fs.promises.readFile(cssPath, 'utf8');
  const htmlAssets = collectHtmlAssets(html);
  const scriptReferences = htmlAssets.references.filter(reference => reference.label.startsWith('HTML script[src]'));
  assert.ok(htmlAssets.references.some(reference => reference.label === 'HTML link[href]' && reference.value === './styles.css'));
  const scriptPaths = scriptReferences.map(reference => reference.value);
  const scriptIndex = filename => scriptPaths.indexOf(filename);
  assert.ok(scriptIndex('./js/core.js') >= 0, 'The shared application core must be loaded.');
  assert.ok(scriptIndex('./js/ui/accessibility.js') >= 0, 'Accessibility and tooltip behavior must have its own UI module.');
  assert.ok(scriptIndex('./js/document/selection-mask.js') >= 0, 'Selection-mask data structures must have their own document module.');
  assert.ok(scriptIndex('./js/pixel-core.js') >= 0, 'PixelCore must be a top-level shared module, not hidden in a one-file directory.');
  assert.ok(scriptIndex('./js/ui/accessibility.js') < scriptIndex('./js/core.js'), 'Accessibility constants and helpers must load before the application core and UI consumers.');
  assert.ok(scriptIndex('./js/document/selection-mask.js') < scriptIndex('./js/core.js'), 'Selection-mask helpers must load before the application core uses them.');
  assert.ok(scriptIndex('./js/core.js') < scriptIndex('./js/ui/tool-options.js'), 'The application core must load before tool-option UI code.');
  assert.equal(fs.existsSync(path.join(root, 'js', 'pixel')), false, 'Do not keep a one-file pixel directory.');
  assert.ok(htmlAssets.scriptTypes.every(type => type !== 'module'), 'The local application must use classic scripts compatible with direct file opening.');
  assert.deepEqual(htmlAssets.asyncScripts, [], 'Application scripts must not use async: tool and UI scripts depend on their declared execution order.');

  for (const reference of htmlAssets.references) resolveLocalFile(reference.value, htmlPath, reference.label);
  for (const style of htmlAssets.inlineStyles) {
    for (const reference of collectCssReferences(style, 'HTML inline style')) resolveLocalFile(reference.value, htmlPath, reference.label);
  }
  for (const reference of collectCssReferences(css, 'styles.css')) resolveLocalFile(reference.value, cssPath, reference.label);
  assert.doesNotMatch(html, /fonts\//i, 'System fonts must not depend on a bundled font directory.');
  assert.equal(fs.existsSync(path.join(root, 'fonts')), false, 'Bundled font files must be removed from the project.');
  assert.doesNotMatch(css, /@font-face/i, 'The application must use installed system fonts instead of bundled font files.');
  assertNoExternalUrlLiterals(css, 'styles.css');
  for (const script of htmlAssets.inlineScripts) {
    assertNoExternalUrlLiterals(script, 'index.html inline script');
    assertNoNetworkApis(script, 'index.html inline script');
    assert.doesNotMatch(script, /\bimport\s*\(/, 'Inline scripts must not use dynamic module imports.');
  }

  const javascriptFiles = collectJavaScriptFiles(path.join(root, 'js'));
  assert.ok(javascriptFiles.length > 0, 'The application must contain JavaScript entry points.');
  for (const filename of javascriptFiles) {
    const relativeFilename = path.relative(root, filename);
    const source = await fs.promises.readFile(filename, 'utf8');
    assertNoExternalUrlLiterals(source, relativeFilename);
    assertNoNetworkApis(source, relativeFilename);
    assert.doesNotMatch(source, /\bimport\s*\(/, `${relativeFilename} must not use dynamic module imports.`);
    assert.doesNotMatch(source, /\b(?:new\s+Worker|importScripts)\s*\(/, `${relativeFilename} must not depend on Web Workers for direct file opening.`);
    for (const reference of collectJavaScriptReferences(source, relativeFilename)) {
      resolveLocalFile(reference.value, reference.baseFile, reference.label);
    }
  }

  const iconDirectory = path.join(root, 'icons');
  const iconFiles = (await fs.promises.readdir(iconDirectory)).filter(filename => filename.endsWith('.svg'));
  const availableIconNames = new Set(iconFiles.map(filename => filename.slice(0, -4)));
  const inlineIconNames = [...html.matchAll(/\bdata-icon\s*=\s*["']([^"']+)["']/gi)].map(match => match[1]);
  assert.ok(inlineIconNames.length > 0, 'The initial interface must declare local icons.');
  for (const name of inlineIconNames) assert.ok(availableIconNames.has(name), `Referenced icon is missing: ${name}.svg`);
  for (const filename of iconFiles) {
    const iconPath = path.join(iconDirectory, filename);
    const source = await fs.promises.readFile(iconPath, 'utf8');
    assert.match(source, /^\s*<svg\b/i, `${filename} must contain an SVG root element.`);
    for (const match of source.matchAll(/\b(?:href|xlink:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const value = match[1] ?? match[2] ?? '';
      if (value) resolveLocalFile(value, iconPath, `${filename} embedded resource`);
    }
    for (const reference of collectCssReferences(source, filename)) resolveLocalFile(reference.value, iconPath, reference.label);
    assertNoExternalUrlLiterals(source.replace(/xmlns\s*=\s*["']http:\/\/www\.w3\.org\/2000\/svg["']/i, ''), filename);
  }
});
