'use strict';

(function attachDocumentResourceLimits(root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) {
    Object.defineProperty(root, 'DocumentResourceLimits', {
      configurable: true, enumerable: true, value: api, writable: false,
    });
  }
})(typeof globalThis === 'object' ? globalThis : this, function createDocumentResourceLimits(root) {
  const GIB = 1024 ** 3;
  const MIB = 1024 ** 2;
  const DEFAULT_DEVICE_MEMORY_GIB = 4;
  const MIN_IMPORT_WORKING_SET_BYTES = 32 * MIB;
  const MAX_IMPORT_WORKING_SET_BYTES = 2 * GIB;
  const IMPORT_MEMORY_FRACTION = 0.12;
  const ESTIMATED_BYTES_PER_DECODED_PIXEL = 8;
  const ESTIMATED_BYTES_PER_TILE_RECORD = 256;
  const MAX_RASTER_DIMENSION = 32_768;

  function resolveDeviceMemoryGiB(candidate = null) {
    const reported = candidate === null || candidate === undefined
      ? Number(root?.navigator?.deviceMemory)
      : Number(candidate);
    if (!Number.isFinite(reported) || reported <= 0) return DEFAULT_DEVICE_MEMORY_GIB;
    return Math.max(0.25, Math.min(64, reported));
  }

  function getAdaptiveResourceLimits(deviceMemoryGiB = null) {
    const memoryGiB = resolveDeviceMemoryGiB(deviceMemoryGiB);
    const estimatedWorkingSetBytes = Math.floor(memoryGiB * GIB * IMPORT_MEMORY_FRACTION);
    const importWorkingSetBytes = Math.max(
      MIN_IMPORT_WORKING_SET_BYTES,
      Math.min(MAX_IMPORT_WORKING_SET_BYTES, estimatedWorkingSetBytes),
    );
    const decodedPixelBudget = Math.max(
      1_000_000,
      Math.floor(importWorkingSetBytes / ESTIMATED_BYTES_PER_DECODED_PIXEL),
    );
    return Object.freeze({
      deviceMemoryGiB: memoryGiB,
      importWorkingSetBytes,
      maxProjectTileRecords: Math.max(
        16_384,
        Math.floor(importWorkingSetBytes / ESTIMATED_BYTES_PER_TILE_RECORD),
      ),
      maxProjectDecodedPixels: decodedPixelBudget,
      maxRasterDimension: MAX_RASTER_DIMENSION,
      maxRasterPixels: decodedPixelBudget,
    });
  }

  const defaultLimits = getAdaptiveResourceLimits();

  function createResourceLimitError(message) {
    const error = new RangeError(message);
    error.code = 'RESOURCE_LIMIT_EXCEEDED';
    return error;
  }

  function assertDocumentDimensions(width, height) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
      throw new RangeError('Размеры холста должны быть положительными безопасными целыми числами.');
    }
    return true;
  }

  function assertRasterDimensions(width, height, options = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new TypeError('Параметры проверки изображения должны быть объектом.');
    }
    const limits = getAdaptiveResourceLimits(options.deviceMemoryGiB);
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
        width > limits.maxRasterDimension || height > limits.maxRasterDimension ||
        width * height > limits.maxRasterPixels) {
      throw createResourceLimitError(
        'Изображение превышает адаптивный лимит импорта: не более ' +
        limits.maxRasterDimension.toLocaleString('ru-RU') + ' пикселей по стороне и ' +
        limits.maxRasterPixels.toLocaleString('ru-RU') +
        ' пикселей суммарно для текущего бюджета памяти.',
      );
    }
    return true;
  }

  function createProjectImportBudget(options = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new TypeError('Параметры бюджета импорта проекта должны быть объектом.');
    }
    const limits = getAdaptiveResourceLimits(options.deviceMemoryGiB);
    let tileRecords = 0;
    let decodedPixels = 0;
    const addDecodedPixels = (width, height) => {
      if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
        throw new TypeError('Размеры декодируемого содержимого проекта некорректны.');
      }
      const pixels = width * height;
      if (!Number.isSafeInteger(pixels) || pixels > limits.maxProjectDecodedPixels - decodedPixels) {
        throw createResourceLimitError(
          'Проект превышает адаптивный бюджет декодируемого содержимого в ' +
          limits.maxProjectDecodedPixels.toLocaleString('ru-RU') +
          ' пикселей для текущего устройства.',
        );
      }
      decodedPixels += pixels;
    };
    return Object.freeze({
      addTile(width, height, containsPixels = true) {
        if (tileRecords >= limits.maxProjectTileRecords) {
          throw createResourceLimitError(
            'Проект превышает адаптивный бюджет записей тайлов: ' +
            limits.maxProjectTileRecords.toLocaleString('ru-RU') + '.',
          );
        }
        tileRecords++;
        if (containsPixels) addDecodedPixels(width, height);
      },
      addLegacyLayer(width, height) { addDecodedPixels(width, height); },
      get tileRecords() { return tileRecords; },
      get decodedPixels() { return decodedPixels; },
      get maxTileRecords() { return limits.maxProjectTileRecords; },
      get maxDecodedPixels() { return limits.maxProjectDecodedPixels; },
    });
  }

  return Object.freeze({
    ...defaultLimits,
    getAdaptiveResourceLimits,
    assertDocumentDimensions,
    assertRasterDimensions,
    createProjectImportBudget,
    createResourceLimitError,
  });
});
