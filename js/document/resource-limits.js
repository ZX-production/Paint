'use strict';

(function attachDocumentResourceLimits(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) {
    Object.defineProperty(root, 'DocumentResourceLimits', {
      configurable: true, enumerable: true, value: api, writable: false,
    });
  }
})(typeof globalThis === 'object' ? globalThis : this, function createDocumentResourceLimits() {
  function assertDocumentDimensions(width, height) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
      throw new RangeError('Размеры холста должны быть положительными безопасными целыми числами.');
    }
    return true;
  }

  function assertRasterDimensions(width, height) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
      throw new RangeError('Размеры изображения должны быть положительными безопасными целыми числами.');
    }
    return true;
  }

  return Object.freeze({ assertDocumentDimensions, assertRasterDimensions });
});
