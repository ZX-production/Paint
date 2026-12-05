'use strict';

const DEFAULT_FONT_FAMILY = 'system-ui';
const GENERIC_FONT_FAMILIES = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'math', 'fangsong']);
const FONT_FALLBACKS = Object.freeze(['system-ui', 'sans-serif', 'serif', 'monospace']);
const FONT_PROMPT_SUPPRESSION_KEY = 'paint.local-fonts.prompt-suppressed.v1';
let cachedSystemFontFamilies = null;
let pendingSystemFontQuery = null;
let localFontPermissionState = 'unknown';
let localFontPromptSuppressed = readFontPromptSuppression();
let localFontPermissionReady = Promise.resolve('unknown');

function getOptionalFontStorage(name) {
  try {
    return window[name] || null;
  } catch (_) {
    return null;
  }
}

function readFontPromptSuppression() {
  for (const name of ['localStorage', 'sessionStorage']) {
    const storage = getOptionalFontStorage(name);
    try {
      if (storage?.getItem(FONT_PROMPT_SUPPRESSION_KEY) === '1') return true;
    } catch (_) {}
  }
  return false;
}

function writeFontPromptSuppression(suppressed) {
  localFontPromptSuppressed = Boolean(suppressed);
  for (const name of ['localStorage', 'sessionStorage']) {
    const storage = getOptionalFontStorage(name);
    try {
      if (localFontPromptSuppressed) storage?.setItem(FONT_PROMPT_SUPPRESSION_KEY, '1');
      else storage?.removeItem(FONT_PROMPT_SUPPRESSION_KEY);
    } catch (_) {}
  }
}

function setLocalFontPermissionState(nextState) {
  const previousState = localFontPermissionState;
  localFontPermissionState = nextState;
  if (nextState === 'granted') {
    writeFontPromptSuppression(false);
  } else if (nextState === 'denied') {
    cachedSystemFontFamilies = null;
    writeFontPromptSuppression(true);
  } else if (nextState === 'prompt' && previousState !== 'unknown') {
    cachedSystemFontFamilies = null;
    writeFontPromptSuppression(false);
  }
}

function initializeLocalFontPermission() {
  if (localFontPermissionReady !== null && localFontPermissionReady !== undefined && localFontPermissionReady.__started) return localFontPermissionReady;
  const ready = (async () => {
    if (typeof navigator === 'undefined' || !navigator.permissions || typeof navigator.permissions.query !== 'function') return localFontPermissionState;
    try {
      const status = await navigator.permissions.query({ name: 'local-fonts' });
      setLocalFontPermissionState(status.state);
      if (typeof status.addEventListener === 'function') {
        status.addEventListener('change', () => setLocalFontPermissionState(status.state));
      } else {
        status.onchange = () => setLocalFontPermissionState(status.state);
      }
    } catch (_) {}
    return localFontPermissionState;
  })();
  Object.defineProperty(ready, '__started', { value: true });
  localFontPermissionReady = ready;
  return ready;
}

function makeFontAccessError(name, message) {
  const error = new Error(message);
  error.name = name;
  return error;
}

function resolveFontFamily(fontFamily) {
  if (typeof fontFamily !== 'string') return DEFAULT_FONT_FAMILY;
  const family = fontFamily.trim();
  if (!family || family.length > 256 || /[\u0000-\u001f\u007f]/.test(family)) return DEFAULT_FONT_FAMILY;
  return family;
}

function fontFamilyCss(fontFamily) {
  const family = resolveFontFamily(fontFamily);
  return GENERIC_FONT_FAMILIES.has(family.toLowerCase())
    ? family
    : `"${family.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function getSystemFontFamilies(fontFaces) {
  const families = new Map();
  for (const face of fontFaces || []) {
    if (typeof face?.family !== 'string' || !face.family.trim()) continue;
    const family = resolveFontFamily(face.family);
    const key = family.toLocaleLowerCase();
    if (!families.has(key)) families.set(key, family);
  }
  return [...families.values()].sort((left, right) => left.localeCompare(right, undefined, { sensitivity: 'base' }));
}

function querySystemFontFamilies(options = {}) {
  const retry = options.retry === true;
  if (window.isSecureContext === false) return Promise.reject(makeFontAccessError('SecurityError', 'Для просмотра системных шрифтов требуется безопасный контекст браузера.'));
  if (typeof window.queryLocalFonts !== 'function') return Promise.reject(makeFontAccessError('NotSupportedError', 'Этот браузер не поддерживает перечисление системных шрифтов.'));
  if (localFontPermissionState === 'denied') return Promise.reject(makeFontAccessError('NotAllowedError', 'Доступ к системным шрифтам запрещён в настройках браузера.'));
  if (cachedSystemFontFamilies) return Promise.resolve([...cachedSystemFontFamilies]);
  if (pendingSystemFontQuery) return pendingSystemFontQuery;
  if (localFontPromptSuppressed && !retry) return Promise.reject(makeFontAccessError('FontPromptSuppressedError', 'Повторный запрос разрешения отложен до явного действия пользователя.'));

  let request;
  try {
    request = window.queryLocalFonts();
  } catch (error) {
    if (error?.name === 'NotAllowedError') writeFontPromptSuppression(true);
    return Promise.reject(error);
  }

  pendingSystemFontQuery = Promise.resolve(request)
    .then(fontFaces => {
      cachedSystemFontFamilies = getSystemFontFamilies(fontFaces);
      writeFontPromptSuppression(false);
      return [...cachedSystemFontFamilies];
    })
    .catch(error => {
      if (error?.name === 'NotAllowedError') writeFontPromptSuppression(true);
      throw error;
    })
    .finally(() => {
      pendingSystemFontQuery = null;
    });
  return pendingSystemFontQuery;
}

initializeLocalFontPermission();
