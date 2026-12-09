import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parse } from './vendor/acorn.mjs';

const require = createRequire(import.meta.url);
const { getLocalScriptFiles } = require('./support/chromium.js');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const diagnostics = [];

const nodeOnlyGlobalNames = new Set([
  '__dirname', '__filename', 'require', 'module', 'exports', 'process', 'Buffer',
  'global', 'setImmediate', 'clearImmediate',
]);
const sharedGlobals = new Set(
  Object.getOwnPropertyNames(globalThis).filter(name => !nodeOnlyGlobalNames.has(name)),
);
const browserGlobals = new Set([...sharedGlobals, ...(`
  window self globalThis document navigator location history screen frames parent top opener
  alert confirm prompt open close print scroll scrollTo scrollBy matchMedia getComputedStyle
  requestAnimationFrame cancelAnimationFrame requestIdleCallback cancelIdleCallback
  HTMLElement Element Node NodeList HTMLCollection Document DocumentFragment ShadowRoot
  HTMLCanvasElement CanvasRenderingContext2D CanvasGradient CanvasPattern Path2D ImageData ImageBitmap
  Image File FileList FileReader Blob FileSystemHandle FileSystemFileHandle FileSystemDirectoryHandle
  FileSystemWritableFileStream showSaveFilePicker showOpenFilePicker
  DOMException DOMParser XMLSerializer MutationObserver ResizeObserver IntersectionObserver
  Event CustomEvent PointerEvent MouseEvent WheelEvent KeyboardEvent InputEvent ClipboardEvent
  DataTransfer ClipboardItem CSSStyleDeclaration SVG SVGElement TextMetrics DocumentResourceLimits PointerGesture
  localStorage sessionStorage indexedDB caches crypto performance console
  devicePixelRatio innerWidth innerHeight outerWidth outerHeight pageXOffset pageYOffset
  visualViewport isSecureContext atob btoa structuredClone getSelection
  URL URLSearchParams TextEncoder TextDecoder CompressionStream DecompressionStream
  createImageBitmap ProjectOutputWriter ProjectSerializer OffscreenCanvas
`).trim().split(/\s+/)]);
const nodeGlobals = new Set([
  ...sharedGlobals,
  ...nodeOnlyGlobalNames,
]);

function report(filename, ruleId, message, node, locationMapper = null) {
  const line = node?.loc?.start?.line ?? 1;
  const mapped = locationMapper ? locationMapper(line) : null;
  diagnostics.push({
    filename: mapped?.filename || filename,
    line: mapped?.line ?? line,
    column: node?.loc?.start?.column ?? 0,
    ruleId,
    message,
  });
}

function readApplicationBundle() {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const files = getLocalScriptFiles(html);
  const parts = [];
  const lineMap = [];
  let nextLine = 1;

  for (const filename of files) {
    const source = fs.readFileSync(path.join(root, filename), 'utf8');
    const lineCount = source.split('\n').length;
    lineMap.push({ filename, startLine: nextLine, lineCount });
    parts.push(source);
    nextLine += lineCount + 1;
    parts.push(';');
  }

  return {
    filename: 'js/__paint_static_analysis_bundle__.js',
    source: parts.join('\n'),
    globals: browserGlobals,
    sourceType: 'script',
    mapLine(line) {
      let owner = null;
      for (const entry of lineMap) {
        if (entry.startLine > line) break;
        owner = entry;
      }
      if (!owner) return null;
      return {
        filename: owner.filename,
        line: Math.min(Math.max(1, line - owner.startLine + 1), owner.lineCount),
      };
    },
  };
}

function listTestFiles(directory) {
  const result = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'vendor') result.push(...listTestFiles(filename));
    } else if (entry.isFile() && /\.(?:js|mjs|cjs)$/i.test(entry.name)) {
      result.push(filename);
    }
  }
  return result;
}

function staticValue(node) {
  if (!node) return { known: false };
  if (node.type === 'Literal') return { known: true, value: node.value };
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return { known: true, value: node.quasis[0]?.value?.cooked ?? '' };
  }
  if (node.type === 'ArrayExpression' || node.type === 'ObjectExpression' ||
      node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression' ||
      node.type === 'ClassExpression' || node.type === 'RegExpLiteral') {
    return { known: true, value: true };
  }
  if (node.type === 'UnaryExpression') {
    const argument = staticValue(node.argument);
    if (!argument.known) return { known: false };
    try {
      switch (node.operator) {
        case '!': return { known: true, value: !argument.value };
        case 'void': return { known: true, value: undefined };
        case '+': return { known: true, value: +argument.value };
        case '-': return { known: true, value: -argument.value };
        case '~': return { known: true, value: ~argument.value };
        case 'typeof': return { known: true, value: typeof argument.value };
        default: return { known: false };
      }
    } catch {
      return { known: false };
    }
  }
  if (node.type === 'LogicalExpression') {
    const left = staticValue(node.left);
    if (!left.known) return { known: false };
    if (node.operator === '&&' && !left.value) return left;
    if (node.operator === '||' && left.value) return left;
    if (node.operator === '??' && left.value != null) return left;
    const right = staticValue(node.right);
    if (!right.known) return { known: false };
    if (node.operator === '&&') return { known: true, value: left.value && right.value };
    if (node.operator === '||') return { known: true, value: left.value || right.value };
    if (node.operator === '??') return { known: true, value: left.value ?? right.value };
  }
  if (node.type === 'ConditionalExpression') {
    const test = staticValue(node.test);
    if (!test.known) return { known: false };
    return staticValue(test.value ? node.consequent : node.alternate);
  }
  if (node.type === 'BinaryExpression') {
    const left = staticValue(node.left);
    const right = staticValue(node.right);
    if (!left.known || !right.known) return { known: false };
    try {
      switch (node.operator) {
        case '==': return { known: true, value: left.value == right.value };
        case '!=': return { known: true, value: left.value != right.value };
        case '===': return { known: true, value: left.value === right.value };
        case '!==': return { known: true, value: left.value !== right.value };
        case '<': return { known: true, value: left.value < right.value };
        case '<=': return { known: true, value: left.value <= right.value };
        case '>': return { known: true, value: left.value > right.value };
        case '>=': return { known: true, value: left.value >= right.value };
        case '+': return { known: true, value: left.value + right.value };
        case '-': return { known: true, value: left.value - right.value };
        case '*': return { known: true, value: left.value * right.value };
        case '/': return { known: true, value: left.value / right.value };
        case '%': return { known: true, value: left.value % right.value };
        case '**': return { known: true, value: left.value ** right.value };
        case '|': return { known: true, value: left.value | right.value };
        case '&': return { known: true, value: left.value & right.value };
        case '^': return { known: true, value: left.value ^ right.value };
        case '<<': return { known: true, value: left.value << right.value };
        case '>>': return { known: true, value: left.value >> right.value };
        case '>>>': return { known: true, value: left.value >>> right.value };
        case 'in': return { known: false };
        case 'instanceof': return { known: false };
        default: return { known: false };
      }
    } catch {
      return { known: false };
    }
  }
  return { known: false };
}

function objectKeyName(property) {
  if (!property || property.computed) return null;
  const key = property.key;
  if (key?.type === 'Identifier') return key.name;
  if (key?.type === 'Literal') return String(key.value);
  return null;
}

function statementTerminates(node) {
  if (!node) return false;
  if (['ReturnStatement', 'ThrowStatement', 'BreakStatement', 'ContinueStatement'].includes(node.type)) return true;
  if (node.type === 'BlockStatement') return node.body.length > 0 && statementTerminates(node.body[node.body.length - 1]);
  if (node.type === 'IfStatement') return Boolean(node.alternate) && statementTerminates(node.consequent) && statementTerminates(node.alternate);
  if (node.type === 'LabeledStatement') return statementTerminates(node.body);
  if (node.type === 'TryStatement') {
    if (node.finalizer && statementTerminates(node.finalizer)) return true;
    return statementTerminates(node.block) && (!node.handler || statementTerminates(node.handler.body));
  }
  return false;
}

function createScope(parent, type) {
  const scope = { parent, type, bindings: new Map(), params: [] };
  return scope;
}

function addBinding(scope, identifier, kind, options = {}) {
  if (!identifier || identifier.type !== 'Identifier') return null;

  // `var` and function declarations may legally redeclare the same binding in
  // one scope. Keep one logical binding so a later declaration is not reported
  // as unused when an earlier declaration is the one that references resolve to.
  if (kind === 'var' || kind === 'function') {
    const existing = scope.bindings.get(identifier.name)?.find(binding =>
      ['var', 'function', 'parameter', 'implicit'].includes(binding.kind)
    );
    if (existing) return existing;
  }

  const binding = {
    name: identifier.name,
    node: identifier,
    kind,
    scope,
    reads: 0,
    writes: 0,
    parameterIndex: options.parameterIndex ?? null,
    parameterOwner: options.parameterOwner ?? null,
    parameterDestructured: options.parameterDestructured === true,
    ignoreUnused: options.ignoreUnused === true || identifier.name.startsWith('_'),
    special: options.special === true,
  };
  const list = scope.bindings.get(binding.name) || [];
  list.push(binding);
  scope.bindings.set(binding.name, list);
  return binding;
}

function isSimpleParameterPattern(pattern) {
  let current = pattern;
  while (current?.type === 'AssignmentPattern' || current?.type === 'RestElement') {
    current = current.type === 'AssignmentPattern' ? current.left : current.argument;
  }
  return current?.type === 'Identifier';
}

function nearestFunctionScope(scope) {
  for (let current = scope; current; current = current.parent) {
    if (current.type === 'function' || current.type === 'program') return current;
  }
  return scope;
}

function declarePattern(pattern, scope, kind, options = {}) {
  if (!pattern) return [];
  switch (pattern.type) {
    case 'Identifier':
      return [addBinding(scope, pattern, kind, options)].filter(Boolean);
    case 'RestElement':
      return declarePattern(pattern.argument, scope, kind, options);
    case 'AssignmentPattern':
      return declarePattern(pattern.left, scope, kind, options);
    case 'ArrayPattern':
      return pattern.elements.flatMap(element => declarePattern(element, scope, kind, options));
    case 'ObjectPattern':
      // Every identifier in a destructuring pattern is an independent binding.
      // The presence of a rest property must not silence unused sibling names.
      return pattern.properties.flatMap(property => property.type === 'RestElement'
        ? declarePattern(property.argument, scope, kind, options)
        : declarePattern(property.value, scope, kind, options));
    default:
      return [];
  }
}

function hasCommonJsTypeofGuard(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'LogicalExpression' && node.operator === '&&') {
    return hasCommonJsTypeofGuard(node.left) || hasCommonJsTypeofGuard(node.right);
  }
  if (node.type !== 'BinaryExpression' || !['===', '!==', '==', '!='].includes(node.operator)) return false;
  const check = node.left?.type === 'UnaryExpression' && node.left.operator === 'typeof'
    ? { expression: node.left, value: node.right }
    : node.right?.type === 'UnaryExpression' && node.right.operator === 'typeof'
      ? { expression: node.right, value: node.left }
      : null;
  if (check?.expression.argument?.type !== 'Identifier' || check.expression.argument.name !== 'module' || check.value?.type !== 'Literal') return false;
  return (node.operator === '===' || node.operator === '==')
    ? check.value.value !== 'undefined'
    : check.value.value === 'undefined';
}

function collectCommonJsGuardRanges(ast) {
  const ranges = [];
  const stack = [ast];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || typeof node.type !== 'string') continue;
    if ((node.type === 'IfStatement' || node.type === 'ConditionalExpression') && hasCommonJsTypeofGuard(node.test)) {
      ranges.push({ start: node.consequent.start, end: node.consequent.end });
    }
    if (node.type === 'LogicalExpression' && node.operator === '&&' && hasCommonJsTypeofGuard(node.left)) {
      ranges.push({ start: node.right.start, end: node.right.end });
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'start' || key === 'end' || key === 'loc' || key === 'range') continue;
      if (Array.isArray(value)) {
        for (const child of value) if (child && typeof child.type === 'string') stack.push(child);
      } else if (value && typeof value.type === 'string') {
        stack.push(value);
      }
    }
  }
  return ranges;
}
export function analyzeSource(source, filename, sourceType, globals, locationMapper = null) {
  const diagnosticStart = diagnostics.length;
  let ast;
  try {
    ast = parse(source, { ecmaVersion: 'latest', sourceType, locations: true, allowHashBang: true });
  } catch (error) {
    report(filename, 'parse-error', error.message, { loc: { start: { line: error.loc?.line ?? 1, column: error.loc?.column ?? 0 } } }, locationMapper);
    return diagnostics.slice(diagnosticStart);
  }

  const rootScope = createScope(null, 'program');
  const commonJsGuardRanges = collectCommonJsGuardRanges(ast);
  const references = [];
  const allBindings = [];

  function bind(scope, identifier, kind, options) {
    const result = addBinding(scope, identifier, kind, options);
    if (result) allBindings.push(result);
    return result;
  }

  function addReference(identifier, scope, read = true, write = false, allowUndefined = false) {
    if (identifier?.type === 'Identifier') references.push({ identifier, scope, read, write, allowUndefined });
  }

  function markExportedName(name, scope) {
    for (let current = scope; current; current = current.parent) {
      const bindings = current.bindings.get(name);
      if (bindings?.length) {
        bindings[bindings.length - 1].ignoreUnused = true;
        return;
      }
    }
  }

  function markExportedPattern(pattern, scope) {
    if (!pattern) return;
    switch (pattern.type) {
      case 'Identifier':
        markExportedName(pattern.name, scope);
        break;
      case 'RestElement':
        markExportedPattern(pattern.argument, scope);
        break;
      case 'AssignmentPattern':
        markExportedPattern(pattern.left, scope);
        break;
      case 'ArrayPattern':
        for (const element of pattern.elements) markExportedPattern(element, scope);
        break;
      case 'ObjectPattern':
        for (const property of pattern.properties) {
          markExportedPattern(property.type === 'RestElement' ? property.argument : property.value, scope);
        }
        break;
    }
  }

  function markExportedDeclaration(declaration, scope) {
    if (!declaration) return;
    if (declaration.type === 'VariableDeclaration') {
      for (const item of declaration.declarations) markExportedPattern(item.id, scope);
    } else if ((declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration') && declaration.id) {
      markExportedName(declaration.id.name, scope);
    }
  }

  function visitPatternExpressions(pattern, scope) {
    if (!pattern) return;
    switch (pattern.type) {
      case 'AssignmentPattern':
        visitPatternExpressions(pattern.left, scope);
        visit(pattern.right, scope);
        break;
      case 'RestElement':
        visitPatternExpressions(pattern.argument, scope);
        break;
      case 'ArrayPattern':
        for (const element of pattern.elements) visitPatternExpressions(element, scope);
        break;
      case 'ObjectPattern':
        for (const property of pattern.properties) {
          if (property.type === 'RestElement') visitPatternExpressions(property.argument, scope);
          else {
            if (property.computed) visit(property.key, scope);
            visitPatternExpressions(property.value, scope);
          }
        }
        break;
    }
  }

  function visitAssignmentTarget(target, scope, read = false) {
    if (!target) return;
    switch (target.type) {
      case 'Identifier':
        addReference(target, scope, read, true);
        break;
      case 'MemberExpression':
        visit(target.object, scope);
        if (target.computed) visit(target.property, scope);
        break;
      case 'ObjectPattern':
        for (const property of target.properties) {
          if (property.type === 'RestElement') visitAssignmentTarget(property.argument, scope, read);
          else {
            if (property.computed) visit(property.key, scope);
            visitAssignmentTarget(property.value, scope, read);
          }
        }
        break;
      case 'ArrayPattern':
        for (const element of target.elements) visitAssignmentTarget(element, scope, read);
        break;
      case 'RestElement':
        visitAssignmentTarget(target.argument, scope, read);
        break;
      case 'AssignmentPattern':
        visitAssignmentTarget(target.left, scope, read);
        visit(target.right, scope);
        break;
      case 'ChainExpression':
        visitAssignmentTarget(target.expression, scope, read);
        break;
      default:
        visit(target, scope);
    }
  }

  function visitFunction(node, outerScope, kind) {
    if (kind === 'declaration' && node.id) bind(outerScope, node.id, 'function');
    const fnScope = createScope(outerScope, 'function');
    if (kind === 'expression' && node.id) bind(fnScope, node.id, 'function-name', { special: true });
    if (node.type !== 'ArrowFunctionExpression') bind(fnScope, { type: 'Identifier', name: 'arguments', loc: node.loc }, 'implicit', { special: true });
    node.params.forEach((parameter, index) => {
      const bindings = declarePattern(parameter, fnScope, 'parameter', {
        parameterIndex: index,
        parameterOwner: fnScope,
        parameterDestructured: !isSimpleParameterPattern(parameter),
      });
      allBindings.push(...bindings);
      fnScope.params.push(...bindings);
    });
    node.params.forEach(parameter => visitPatternExpressions(parameter, fnScope));
    if (node.body.type === 'BlockStatement') {
      // The function body's top-level lexical declarations and function-scoped
      // declarations share the function environment. Nested blocks still get
      // their own block scope through the regular BlockStatement visitor.
      checkUnreachable(node.body.body, filename);
      for (const statement of node.body.body) visit(statement, fnScope);
    } else {
      visit(node.body, fnScope);
    }
  }

  function visit(node, scope) {
    if (!node || typeof node.type !== 'string') return;
    switch (node.type) {
      case 'Program':
        checkUnreachable(node.body, filename);
        for (const statement of node.body) visit(statement, scope);
        return;
      case 'BlockStatement': {
        const blockScope = createScope(scope, 'block');
        checkUnreachable(node.body, filename);
        for (const statement of node.body) visit(statement, blockScope);
        return;
      }
      case 'VariableDeclaration':
        for (const declaration of node.declarations) {
          const targetScope = node.kind === 'var' ? nearestFunctionScope(scope) : scope;
          const bindings = declarePattern(declaration.id, targetScope, node.kind);
          allBindings.push(...bindings);
          visitPatternExpressions(declaration.id, scope);
          visit(declaration.init, scope);
        }
        return;
      case 'FunctionDeclaration':
        visitFunction(node, scope, 'declaration');
        return;
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        visitFunction(node, scope, 'expression');
        return;
      case 'ClassDeclaration': {
        if (node.id) bind(scope, node.id, 'class');
        visit(node.superClass, scope);
        const classScope = createScope(scope, 'class');
        if (node.id) {
          const binding = scope.bindings.get(node.id.name)?.at(-1);
          if (binding) {
            const list = classScope.bindings.get(binding.name) || [];
            list.push(binding);
            classScope.bindings.set(binding.name, list);
          }
        }
        visit(node.body, classScope);
        return;
      }
      case 'ClassExpression': {
        visit(node.superClass, scope);
        const classScope = createScope(scope, 'class');
        if (node.id) bind(classScope, node.id, 'class-name');
        visit(node.body, classScope);
        return;
      }
      case 'ClassBody':
        for (const element of node.body) visit(element, scope);
        return;
      case 'MethodDefinition':
      case 'PropertyDefinition':
        if (node.computed) visit(node.key, scope);
        visit(node.value, scope);
        return;
      case 'StaticBlock': {
        const staticScope = createScope(scope, 'function');
        checkUnreachable(node.body, filename);
        for (const statement of node.body) visit(statement, staticScope);
        return;
      }
      case 'CatchClause': {
        const catchScope = createScope(scope, 'block');
        if (node.param) {
          const bindings = declarePattern(node.param, catchScope, 'catch');
          for (const binding of bindings) binding.ignoreUnused = true;
          allBindings.push(...bindings);
          visitPatternExpressions(node.param, catchScope);
        }
        visit(node.body, catchScope);
        return;
      }
      case 'ForStatement': {
        const lexical = node.init?.type === 'VariableDeclaration' && node.init.kind !== 'var';
        const loopScope = lexical ? createScope(scope, 'block') : scope;
        visit(node.init, loopScope);
        visit(node.test, loopScope);
        visit(node.update, loopScope);
        visit(node.body, loopScope);
        return;
      }
      case 'ForInStatement':
      case 'ForOfStatement': {
        const lexical = node.left?.type === 'VariableDeclaration' && node.left.kind !== 'var';
        const loopScope = lexical ? createScope(scope, 'block') : scope;
        if (node.left?.type === 'VariableDeclaration') visit(node.left, loopScope);
        else visitAssignmentTarget(node.left, loopScope, false);
        visit(node.right, loopScope);
        visit(node.body, loopScope);
        return;
      }
      case 'SwitchStatement': {
        visit(node.discriminant, scope);
        const switchScope = createScope(scope, 'block');
        for (const switchCase of node.cases) visit(switchCase, switchScope);
        return;
      }
      case 'SwitchCase':
        visit(node.test, scope);
        checkUnreachable(node.consequent, filename);
        for (const statement of node.consequent) visit(statement, scope);
        return;
      case 'ImportDeclaration':
        for (const specifier of node.specifiers) {
          const binding = bind(scope, specifier.local, 'import');
          if (binding) binding.imported = true;
        }
        return;
      case 'ExportNamedDeclaration':
        if (node.declaration) {
          visit(node.declaration, scope);
          markExportedDeclaration(node.declaration, scope);
        }
        // In `export { name } from './other.js'`, the local-looking name is
        // imported from another module and is not a local variable reference.
        if (!node.source) {
          for (const specifier of node.specifiers) visit(specifier.local, scope);
        }
        return;
      case 'ExportDefaultDeclaration':
        visit(node.declaration, scope);
        if (node.declaration?.type === 'FunctionDeclaration' || node.declaration?.type === 'ClassDeclaration') {
          if (node.declaration.id) markExportedName(node.declaration.id.name, scope);
        }
        return;
      case 'ExportAllDeclaration':
        return;
      case 'ExportSpecifier':
        visit(node.local, scope);
        return;
      case 'UnaryExpression':
        if (node.operator === 'typeof' && node.argument?.type === 'Identifier') {
          // `typeof missingName` is valid JavaScript and returns 'undefined'.
          addReference(node.argument, scope, true, false, true);
        } else {
          visit(node.argument, scope);
        }
        return;
      case 'Identifier':
        addReference(node, scope, true, false);
        return;
      case 'Property':
        if (node.computed) visit(node.key, scope);
        visit(node.value, scope);
        return;
      case 'MemberExpression':
        visit(node.object, scope);
        if (node.computed) visit(node.property, scope);
        return;
      case 'AssignmentExpression':
        visitAssignmentTarget(node.left, scope, node.operator !== '=');
        visit(node.right, scope);
        return;
      case 'UpdateExpression':
        visitAssignmentTarget(node.argument, scope, true);
        return;
      case 'LabeledStatement':
        visit(node.body, scope);
        return;
      case 'BreakStatement':
      case 'ContinueStatement':
      case 'Literal':
      case 'PrivateIdentifier':
      case 'ThisExpression':
      case 'Super':
      case 'DebuggerStatement':
      case 'EmptyStatement':
      case 'TemplateElement':
      case 'MetaProperty':
        return;
      default:
        for (const [key, value] of Object.entries(node)) {
          if (key === 'start' || key === 'end' || key === 'loc' || key === 'range') continue;
          if (Array.isArray(value)) {
            for (const child of value) if (child && typeof child.type === 'string') visit(child, scope);
          } else if (value && typeof value.type === 'string') {
            visit(value, scope);
          }
        }
    }
  }

  function checkUnreachable(statements, file) {
    let terminated = false;
    for (const statement of statements) {
      if (terminated) report(file, 'no-unreachable', 'Unreachable statement.', statement, locationMapper);
      if (statementTerminates(statement)) terminated = true;
    }
  }

  function checkDuplicateKeys(node) {
    const seen = new Map();
    for (const property of node.properties) {
      if (property.type !== 'Property') continue;
      const key = objectKeyName(property);
      if (key === null) continue;
      const previous = seen.get(key) || [];
      const complementaryAccessors = previous.length === 1 &&
        ((previous[0].kind === 'get' && property.kind === 'set') ||
         (previous[0].kind === 'set' && property.kind === 'get'));
      if (previous.length && !complementaryAccessors) {
        report(filename, 'no-dupe-keys', `Duplicate object key '${key}'.`, property.key, locationMapper);
      }
      previous.push(property);
      seen.set(key, previous);
    }
  }

  function checkConstants(node) {
    const isPreTestLoop = node.type === 'WhileStatement' || node.type === 'ForStatement';
    const condition = node.type === 'IfStatement' || node.type === 'ConditionalExpression' || isPreTestLoop
      ? node.test
      : null;
    if (condition) {
      const result = staticValue(condition);
      // Constant-true loops are a deliberate pattern when they exit via break.
      // Constant-false pre-test loops never execute and are almost always mistakes.
      if (result.known && (!isPreTestLoop || !Boolean(result.value))) {
        report(filename, 'no-constant-condition', `Unexpected constant condition (${String(result.value)}).`, condition, locationMapper);
      }
    }
  }

  // Run non-scope checks once per AST node while the main traversal visits it.
  const originalVisit = visit;
  visit = function (node, scope) {
    if (node && typeof node.type === 'string') {
      if (node.type === 'ObjectExpression') checkDuplicateKeys(node);
      checkConstants(node);
    }
    return originalVisit(node, scope);
  };

  visit(ast, rootScope);

  function resolve(scope, name) {
    for (let current = scope; current; current = current.parent) {
      const matches = current.bindings.get(name);
      if (matches?.length) return matches[0];
    }
    return null;
  }

  for (const reference of references) {
    const binding = resolve(reference.scope, reference.identifier.name);
    if (binding) {
      if (reference.read) binding.reads++;
      if (reference.write) binding.writes++;
    } else if (!reference.allowUndefined &&
        !(['module', 'require'].includes(reference.identifier.name) && commonJsGuardRanges.some(range =>
          reference.identifier.start >= range.start && reference.identifier.end <= range.end
        )) && !globals.has(reference.identifier.name)) {
      report(filename, 'no-undef', `'${reference.identifier.name}' is not defined.`, reference.identifier, locationMapper);
    }
  }

  const uniqueBindings = [...new Set(allBindings)];

  for (const binding of uniqueBindings) {
    if (binding.ignoreUnused || binding.special || binding.kind === 'catch') continue;
    if (binding.kind === 'parameter') continue;
    if (binding.reads === 0) {
      report(filename, 'no-unused-vars', `'${binding.name}' is defined but never used.`, binding.node, locationMapper);
    }
  }

  // Match ESLint's args: after-used behavior.
  // Parameter usage is already tracked; report only parameters beyond the last used position.
  for (const binding of uniqueBindings) {
    if (binding.kind !== 'parameter' || binding.ignoreUnused) continue;
    const owner = binding.parameterOwner;
    if (!owner) continue;
    if (binding.parameterDestructured) {
      if (binding.reads === 0) {
        report(filename, 'no-unused-vars', `'${binding.name}' is defined but never used.`, binding.node, locationMapper);
      }
      continue;
    }
    const params = uniqueBindings.filter(item => item.kind === 'parameter' && item.parameterOwner === owner);
    const lastUsed = params.reduce((last, item) => item.reads > 0 ? Math.max(last, item.parameterIndex) : last, -1);
    if (binding.parameterIndex > lastUsed) {
      report(filename, 'no-unused-vars', `'${binding.name}' is defined but never used.`, binding.node, locationMapper);
    }
  }

  return diagnostics.slice(diagnosticStart);
}

export function runAnalyzerSelfCheck() {
  const analyzeFixture = (source, filename) => {
    const start = diagnostics.length;
    try {
      return analyzeSource(source, filename, 'script', nodeGlobals);
    } finally {
      diagnostics.splice(start);
    }
  };

  const fixtures = [
    {
      name: 'no-undef',
      source: 'missingName();',
      expected: [{ ruleId: 'no-undef', message: "'missingName' is not defined.", line: 1, column: 0 }],
    },
    {
      name: 'no-unused-vars',
      source: 'const unusedName = 1;',
      expected: [{ ruleId: 'no-unused-vars', message: "'unusedName' is defined but never used.", line: 1, column: 6 }],
    },
    {
      name: 'no-unreachable',
      source: 'function f() { return; void 0; } f();',
      expected: [{ ruleId: 'no-unreachable', message: 'Unreachable statement.', line: 1, column: 23 }],
    },
    {
      name: 'no-dupe-keys',
      source: 'const value = { key: 1, key: 2 }; console.log(value);',
      expected: [{ ruleId: 'no-dupe-keys', message: "Duplicate object key 'key'.", line: 1, column: 24 }],
    },
    {
      name: 'no-constant-condition',
      source: 'if (true && false) void 0;',
      expected: [{ ruleId: 'no-constant-condition', message: 'Unexpected constant condition (false).', line: 1, column: 4 }],
    },
    {
      name: 'no-constant-while-condition',
      source: 'while (false) void 0;',
      expected: [{ ruleId: 'no-constant-condition', message: 'Unexpected constant condition (false).', line: 1, column: 7 }],
    },
    {
      name: 'intentional-constant-true-loop',
      source: 'while (true) { break; }',
      expected: [],
    },
  ];

  for (const fixture of fixtures) {
    const actual = analyzeFixture(fixture.source, `tests/__static_analysis_${fixture.name}.js`)
      .map(({ ruleId, message, line, column }) => ({ ruleId, message, line, column }));
    if (JSON.stringify(actual) !== JSON.stringify(fixture.expected)) {
      throw new Error(
        `Static analyzer self-check failed for ${fixture.name}.\n` +
        `Expected: ${JSON.stringify(fixture.expected)}\n` +
        `Actual:   ${JSON.stringify(actual)}`
      );
    }
  }

  const negativeFixture = `
    const globalValue = 1;
    function readValue(globalValue, unusedBeforeUsed, used, unusedAfterUsed) {
      return globalValue + used;
    }
    function capture() {
      const nestedValue = 2;
      return () => nestedValue;
    }
    const { selected, ignored, ...remaining } = { selected: 1, ignored: 2, remaining: 3 };
    for (let index = 0; index < 1; index++) { void index; }
    for (const entry of [1, 2]) { void entry; }
    for (const key in { key: 1 }) { void key; }
    var repeated = 1;
    var repeated = 2;
    console.log(globalValue, readValue, capture, selected, remaining, repeated);
  `;
  const unexpected = analyzeFixture(negativeFixture, 'tests/__static_analysis_scope_fixture__.js');
  const expectedNegative = [
    { ruleId: 'no-unused-vars', message: "'ignored' is defined but never used." },
    { ruleId: 'no-unused-vars', message: "'unusedAfterUsed' is defined but never used." },
  ];
  const actualNegative = unexpected.map(({ ruleId, message }) => ({ ruleId, message }));
  if (JSON.stringify(actualNegative) !== JSON.stringify(expectedNegative)) {
    throw new Error(
      `Static analyzer scope self-check failed.\n` +
      `Expected: ${JSON.stringify(expectedNegative)}\n` +
      `Actual:   ${JSON.stringify(actualNegative)}`
    );
  }

  const loopScopeFixture = `
    for (let loopLocal = 0; loopLocal < 1; loopLocal++) { void loopLocal; }
    for (var functionScoped = 0; functionScoped < 1; functionScoped++) { void functionScoped; }
    console.log(loopLocal, functionScoped);
  `;
  const loopDiagnostics = analyzeFixture(loopScopeFixture, 'tests/__static_analysis_loop_scope__.js');
  const loopErrors = loopDiagnostics.filter(item => item.ruleId === 'no-undef');
  if (loopErrors.length !== 1 || loopErrors[0].message !== "'loopLocal' is not defined.") {
    throw new Error(`Static analyzer loop-scope self-check failed: ${JSON.stringify(loopDiagnostics)}.`);
  }

  process.stdout.write(`Static analyzer self-check passed (${fixtures.length} exact rule fixtures, scope and loop fixtures).\n`);
}

async function main() {
  runAnalyzerSelfCheck();
  const app = readApplicationBundle();
  analyzeSource(app.source, app.filename, app.sourceType, browserGlobals, app.mapLine);

  const testsDirectory = path.join(root, 'tests');
  for (const filename of listTestFiles(testsDirectory).sort()) {
    const source = await fs.promises.readFile(filename, 'utf8');
    const extension = path.extname(filename);
    const sourceType = extension === '.mjs' ? 'module' : 'script';
    const globals = new Set([...nodeGlobals]);
    analyzeSource(source, path.relative(root, filename).split(path.sep).join('/'), sourceType, globals);
  }

  diagnostics.sort((a, b) => a.filename.localeCompare(b.filename) || a.line - b.line || a.column - b.column || a.ruleId.localeCompare(b.ruleId));
  for (const item of diagnostics) {
    process.stdout.write(`${item.filename}:${item.line}:${item.column + 1} error ${item.ruleId} ${item.message}\n`);
  }

  const activeRules = 'no-undef, no-unused-vars, no-unreachable, no-dupe-keys, no-constant-condition';
  process.stdout.write(`\nStatic analysis: ${diagnostics.length} finding(s). Active checks: ${activeRules}.\n`);
  if (diagnostics.length) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    process.stderr.write(`Static analysis failed: ${error.stack || error.message || error}\n`);
    process.exitCode = 1;
  });
}

export { browserGlobals, nodeGlobals };
