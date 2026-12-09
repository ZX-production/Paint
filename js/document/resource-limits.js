'use strict';

(function attachDocumentResourceLimits(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) {
    Object.defineProperty(root, 'DocumentResourceLimits', {
      configurable: true, enumerable: true, value: api, writable: false,
    });
  }
})(globalThis, function createDocumentResourceLimits() {
  function assertPositiveSafeDimensions(width, height, message) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
      throw new RangeError(message);
    }
    return true;
  }

  function assertDocumentDimensions(width, height) {
    return assertPositiveSafeDimensions(width, height,
      'Размеры холста должны быть положительными безопасными целыми числами.');
  }

  function assertRasterDimensions(width, height) {
    return assertPositiveSafeDimensions(width, height,
      'Размеры изображения должны быть положительными безопасными целыми числами.');
  }

  return Object.freeze({ assertDocumentDimensions, assertRasterDimensions });
});
