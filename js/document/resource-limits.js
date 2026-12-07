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
  const limits = Object.freeze({
    maxDocumentDimension: 1_000_000,
    maxDocumentLayers: 512,
    maxProjectFileBytes: 1024 * 1024 * 1024,
    maxProjectMetadataBytes: 64 * 1024 * 1024,
    maxProjectTileRecords: 250_000,
    maxProjectDecodedPixels: 64_000_000,
    maxRasterFileBytes: 256 * 1024 * 1024,
    maxRasterDimension: 32_768,
    maxRasterPixels: 64_000_000,
  });

  function createResourceLimitError(message) {
    const error = new RangeError(message);
    error.code = 'RESOURCE_LIMIT_EXCEEDED';
    return error;
  }

  function assertDocumentDimensions(width, height) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
        width > limits.maxDocumentDimension || height > limits.maxDocumentDimension) {
      throw createResourceLimitError(
        `Размер холста должен быть не больше ${limits.maxDocumentDimension.toLocaleString('ru-RU')} × ${limits.maxDocumentDimension.toLocaleString('ru-RU')} пикселей.`,
      );
    }
    return true;
  }

  function assertRasterDimensions(width, height) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
        width > limits.maxRasterDimension || height > limits.maxRasterDimension || width * height > limits.maxRasterPixels) {
      throw createResourceLimitError(
        `Изображение превышает лимит импорта: не более ${limits.maxRasterDimension.toLocaleString('ru-RU')} пикселей по стороне и ${limits.maxRasterPixels.toLocaleString('ru-RU')} пикселей суммарно.`,
      );
    }
    return true;
  }

  function createProjectImportBudget() {
    let tileRecords = 0;
    let decodedPixels = 0;
    const addDecodedPixels = (width, height) => {
      if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
        throw new TypeError('Размеры декодируемого содержимого проекта некорректны.');
      }
      const pixels = width * height;
      if (!Number.isSafeInteger(pixels) || pixels > limits.maxProjectDecodedPixels - decodedPixels) {
        throw createResourceLimitError(`Проект превышает лимит декодируемого содержимого в ${limits.maxProjectDecodedPixels.toLocaleString('ru-RU')} пикселей.`);
      }
      decodedPixels += pixels;
    };
    return Object.freeze({
      addTile(width, height, containsPixels = true) {
        if (tileRecords >= limits.maxProjectTileRecords) {
          throw createResourceLimitError(`Проект содержит больше допустимых ${limits.maxProjectTileRecords.toLocaleString('ru-RU')} записей тайлов.`);
        }
        tileRecords++;
        if (containsPixels) addDecodedPixels(width, height);
      },
      addLegacyLayer(width, height) { addDecodedPixels(width, height); },
      get tileRecords() { return tileRecords; },
      get decodedPixels() { return decodedPixels; },
    });
  }

  return Object.freeze({ ...limits, assertDocumentDimensions, assertRasterDimensions, createProjectImportBudget, createResourceLimitError });
});