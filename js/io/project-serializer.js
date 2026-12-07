'use strict';

(function attachProjectSerializer(root, factory) {
  const writerApi = typeof module === 'object' && module && module.exports
    ? require('./project-writer.js')
    : root?.ProjectOutputWriter;
  const resourceLimitsApi = typeof module === 'object' && module && module.exports
    ? require('../document/resource-limits.js')
    : root?.DocumentResourceLimits;
  const api = factory(writerApi, resourceLimitsApi);
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) {
    Object.defineProperty(root, 'ProjectSerializer', {
      configurable: true,
      enumerable: true,
      value: api,
      writable: false,
    });
  }
})(typeof globalThis === 'object' ? globalThis : this, function createProjectSerializerApi(ProjectOutputWriter, DocumentResourceLimits) {
  const METADATA_CHUNK_CODE_UNITS = 65536;
  const preparedProjects = new WeakMap();

  function assertWriter(writer) {
    if (!writer || typeof writer.write !== 'function' || typeof writer.getChecksum !== 'function') {
      throw new TypeError('Для сериализации проекта требуется выходной поток с поддержкой контрольной суммы.');
    }
  }

  function isRgbaColor(value, allowTransparent = true) {
    if (!Array.isArray(value) || value.length !== 4) return false;
    // Array#every skips holes. A sparse RGBA array would therefore pass this
    // check, become `null` entries in JSON, and later be rejected by the
    // project loader. Validate each indexed channel explicitly instead.
    for (let index = 0; index < 4; index++) {
      if (!Object.prototype.hasOwnProperty.call(value, index)) return false;
      const channel = value[index];
      if (!Number.isInteger(channel) || channel < 0 || channel > 255) return false;
    }
    return allowTransparent || value[3] > 0;
  }

  function assertLayerVisibility(layer) {
    if (!layer || typeof layer !== 'object' || Array.isArray(layer) || typeof layer.visible !== 'boolean') {
      throw new TypeError('Видимость слоя должна быть логическим значением.');
    }
  }

  function assertProjectLayerVisibility(project) {
    if (!project || !Array.isArray(project.layers)) {
      throw new TypeError('Для сериализации проекта требуется описание документа со списком слоёв.');
    }
    for (const layer of project.layers) assertLayerVisibility(layer);
  }

  function* validateProjectRecords(project) {
    if (!project || typeof project !== 'object' || Array.isArray(project) || !Array.isArray(project.layers)) {
      throw new TypeError('Для сериализации проекта требуется описание документа со списком слоёв.');
    }
    for (const value of [project.width, project.height, project.activeLayerIndex, project.tileSize]) {
      if (!Number.isSafeInteger(value)) throw new TypeError('Параметры документа должны быть целыми безопасными числами.');
    }
    if (project.width < 1 || project.height < 1 || project.tileSize !== ProjectOutputWriter.TILE_SIZE ||
        project.activeLayerIndex < 0 || project.layers.length < 1 || project.activeLayerIndex >= project.layers.length) {
      throw new RangeError('Параметры документа содержат недопустимые значения.');
    }
    DocumentResourceLimits.assertDocumentDimensions(project.width, project.height);
    if (project.layers.length > DocumentResourceLimits.maxDocumentLayers) {
      throw DocumentResourceLimits.createResourceLimitError(
        `Документ не может содержать больше ${DocumentResourceLimits.maxDocumentLayers.toLocaleString('ru-RU')} слоёв.`,
      );
    }
    const importBudget = DocumentResourceLimits.createProjectImportBudget();
    if (!project.settings || typeof project.settings !== 'object' || Array.isArray(project.settings)) {
      throw new TypeError('Настройки документа должны быть объектом.');
    }

    for (const layer of project.layers) {
      if (!layer || typeof layer !== 'object' || Array.isArray(layer) ||
          typeof layer.name !== 'string' || layer.name.length === 0 || !Array.isArray(layer.tiles)) {
        throw new TypeError('Описание слоя проекта имеет неверную структуру.');
      }
      assertLayerVisibility(layer);
      if (layer.baseColor !== null && layer.baseColor !== undefined && !isRgbaColor(layer.baseColor, false)) {
        throw new TypeError('Базовый цвет слоя должен быть непрозрачным цветом RGBA.');
      }

      const seenTileCoordinates = new Set();
      for (const tile of layer.tiles) {
        if (!tile || typeof tile !== 'object' || Array.isArray(tile) ||
            !Number.isSafeInteger(tile.tx) || !Number.isSafeInteger(tile.ty) ||
            !Number.isSafeInteger(tile.width) || !Number.isSafeInteger(tile.height) ||
            tile.tx < 0 || tile.ty < 0) {
          throw new TypeError('Список тайлов слоя содержит некорректный элемент.');
        }
        if (tile.tx > Math.floor((project.width - 1) / project.tileSize) ||
            tile.ty > Math.floor((project.height - 1) / project.tileSize)) {
          throw new RangeError('Координаты тайла выходят за границы холста.');
        }
        const tileX = tile.tx * project.tileSize;
        const tileY = tile.ty * project.tileSize;
        const expectedWidth = Math.min(project.tileSize, project.width - tileX);
        const expectedHeight = Math.min(project.tileSize, project.height - tileY);
        if (!Number.isSafeInteger(tileX) || !Number.isSafeInteger(tileY) ||
            tile.width !== expectedWidth || tile.height !== expectedHeight) {
          throw new RangeError('Размеры тайла не соответствуют его положению на холсте.');
        }
        const coordinateKey = `${tile.tx},${tile.ty}`;
        if (seenTileCoordinates.has(coordinateKey)) {
          throw new TypeError('Список тайлов слоя содержит повторяющиеся координаты.');
        }
        seenTileCoordinates.add(coordinateKey);

        if (tile.solidColor !== null && tile.solidColor !== undefined && !isRgbaColor(tile.solidColor)) {
          throw new TypeError('Сплошной цвет тайла должен быть корректным цветом RGBA.');
        }
        importBudget.addTile(tile.width, tile.height, tile.solidColor === null || tile.solidColor === undefined);
        yield 1;
      }
    }

    const settingsJson = stringifyJson(project.settings, 'настройки документа');
    if (settingsJson[0] !== '{') {
      throw new TypeError('Настройки документа должны сериализоваться в JSON-объект.');
    }
    return settingsJson;
  }

  function driveProjectValidation(project) {
    const iterator = validateProjectRecords(project);
    let step = iterator.next();
    while (!step.done) step = iterator.next();
    return step.value;
  }

  function assertProject(project) {
    return driveProjectValidation(project);
  }

  function stringifyJson(value, description) {
    const result = JSON.stringify(value);
    if (result === undefined) throw new TypeError(`Не удалось сериализовать ${description} в JSON.`);
    return result;
  }

  function prepareProject(project) {
    const settingsJson = assertProject(project);
    const prepared = Object.freeze({});
    preparedProjects.set(prepared, { project, settingsJson });
    return prepared;
  }

  async function prepareProjectAsync(project, options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw new TypeError('Параметры подготовки проекта должны быть объектом.');
    }
    const signal = options.signal || null;
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
    const batchSize = 512;
    const throwIfCancelled = () => {
      if (!signal?.aborted) return;
      throw signal.reason || Object.assign(new Error('Подготовка проекта отменена пользователем.'), {
        name: 'AbortError',
        code: 'SAVE_CANCELLED',
      });
    };
    const totalTiles = Array.isArray(project?.layers)
      ? project.layers.reduce((total, layer) => total + (Array.isArray(layer?.tiles) ? layer.tiles.length : 0), 0)
      : 0;
    const iterator = validateProjectRecords(project);
    let step;
    let validatedTiles = 0;
    throwIfCancelled();
    onProgress({ completed: 0, total: totalTiles, value: 0 });
    step = iterator.next();
    while (!step.done) {
      validatedTiles++;
      if (validatedTiles % batchSize === 0) {
        throwIfCancelled();
        onProgress({ completed: validatedTiles, total: totalTiles, value: totalTiles ? validatedTiles / totalTiles : 1 });
        await new Promise(resolve => setTimeout(resolve, 0));
        throwIfCancelled();
      }
      step = iterator.next();
    }
    throwIfCancelled();
    assertProjectLayerVisibility(project);
    onProgress({ completed: validatedTiles, total: totalTiles, value: 1 });
    throwIfCancelled();
    assertProjectLayerVisibility(project);
    const prepared = Object.freeze({});
    preparedProjects.set(prepared, { project, settingsJson: step.value });
    return prepared;
  }

  async function writeProject(writer, projectOrPrepared, options = {}) {
    assertWriter(writer);
    const prepared = projectOrPrepared && typeof projectOrPrepared === 'object'
      ? preparedProjects.get(projectOrPrepared)
      : null;
    const project = prepared ? prepared.project : projectOrPrepared;
    if (prepared) assertProjectLayerVisibility(project);
    const settingsJson = prepared ? prepared.settingsJson : assertProject(project);
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw new TypeError('Параметры сериализации проекта должны быть объектом.');
    }
    if (typeof options.encodeTile !== 'function') {
      throw new TypeError('Для сериализации проекта требуется функция кодирования тайлов.');
    }
    const assertStable = typeof options.assertStable === 'function' ? options.assertStable : () => {};
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
    const onStage = typeof options.onStage === 'function' ? options.onStage : () => {};
    const signal = options.signal || null;
    const throwIfCancelled = () => {
      if (!signal?.aborted) return;
      throw signal.reason || Object.assign(new Error('Сохранение отменено пользователем.'), { name: 'AbortError', code: 'SAVE_CANCELLED' });
    };
    const assertOperationStable = () => {
      throwIfCancelled();
      assertStable();
      throwIfCancelled();
    };
    const tileByteLengths = new WeakMap();
    const totalTileCount = project.layers.reduce((total, layer) => total + layer.tiles.length, 0);
    const totalMetadataRecords = totalTileCount + project.layers.length + 1;
    let completedTileCount = 0;
    let completedMetadataRecords = 0;
    let encodedTileCount = 0;
    let solidTileCount = 0;
    let payloadByteLength = 0n;

    const report = (stage, message, value) => {
      onProgress({ stage, message, value });
    };

    assertOperationStable();
    onStage('write');
    await writer.write(ProjectOutputWriter.createHeader());
    assertOperationStable();
    report('tiles', totalTileCount ? `Кодирование и запись тайлов: 0 из ${totalTileCount}` : 'Кодирование и запись тайлов: тайлы не требуются', 4);

    for (const layer of project.layers) {
      assertOperationStable();
      for (const tile of layer.tiles) {
        assertOperationStable();
        if (!tile || typeof tile !== 'object') {
          throw new TypeError('Список тайлов слоя содержит некорректный элемент.');
        }
        if (tile.solidColor) {
          tileByteLengths.set(tile, 0);
          solidTileCount++;
        } else {
          onStage('encode-tile');
          let blob;
          try {
            blob = await options.encodeTile(tile);
            throwIfCancelled();
          } catch (error) {
            if (signal?.aborted || error?.code === 'SAVE_CANCELLED') throw error;
            if (error?.code === 'SAVE_TILE_ENCODE_FAILED') throw error;
            const wrapped = new Error('Не удалось закодировать тайл проекта в PNG.');
            wrapped.code = 'SAVE_TILE_ENCODE_FAILED';
            wrapped.cause = error;
            throw wrapped;
          }
          if (!(typeof Blob !== 'undefined' && blob instanceof Blob)) {
            const error = new TypeError('Кодирование тайла должно возвращать Blob.');
            error.code = 'SAVE_TILE_ENCODE_FAILED';
            throw error;
          }
          if (!Number.isSafeInteger(blob.size) || blob.size < 1) {
            const error = new Error('Не удалось закодировать слой в PNG.');
            error.code = 'SAVE_TILE_ENCODE_FAILED';
            throw error;
          }

          assertOperationStable();
          onStage('write');
          await writer.write(blob);
          tileByteLengths.set(tile, blob.size);
          payloadByteLength += BigInt(blob.size);
          encodedTileCount++;
        }
        completedTileCount++;
        assertOperationStable();
        const tileProgress = totalTileCount ? 4 + 79 * completedTileCount / totalTileCount : 83;
        report('tiles', `Кодирование и запись тайлов: ${completedTileCount} из ${totalTileCount}`, tileProgress);
      }
    }

    onStage('metadata');
    report('metadata', 'Запись структуры проекта…', 84);
    const encoder = new TextEncoder();
    let metadataBuffer = '';
    let metadataByteLength = 0n;

    const reportMetadataProgress = () => {
      const value = 84 + 14 * completedMetadataRecords / totalMetadataRecords;
      report('metadata', `Запись структуры проекта: ${completedMetadataRecords} из ${totalMetadataRecords}`, value);
    };

    const flushMetadataBuffer = async () => {
      if (!metadataBuffer) return;
      throwIfCancelled();
      const bytes = encoder.encode(metadataBuffer);
      metadataBuffer = '';
      assertOperationStable();
      const nextMetadataByteLength = metadataByteLength + BigInt(bytes.byteLength);
      if (nextMetadataByteLength > BigInt(DocumentResourceLimits.maxProjectMetadataBytes)) {
        throw DocumentResourceLimits.createResourceLimitError('Метаданные проекта превышают допустимый размер 64 МиБ.');
      }
      const projectedFileByteLength = 4n + payloadByteLength + nextMetadataByteLength + 16n;
      if (projectedFileByteLength > BigInt(DocumentResourceLimits.maxProjectFileBytes)) {
        throw DocumentResourceLimits.createResourceLimitError('Файл проекта превысит допустимый размер 1 ГиБ.');
      }
      await writer.write(bytes);
      metadataByteLength = nextMetadataByteLength;
      assertOperationStable();
    };

    const writeMetadataText = async value => {
      if (typeof value !== 'string') throw new TypeError('Фрагмент метаданных проекта должен быть строкой.');
      let offset = 0;
      while (offset < value.length) {
        throwIfCancelled();
        const available = METADATA_CHUNK_CODE_UNITS - metadataBuffer.length;
        let end = Math.min(value.length, offset + available);
        if (end < value.length && end > offset) {
          const previous = value.charCodeAt(end - 1);
          const next = value.charCodeAt(end);
          if (previous >= 0xD800 && previous <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF) end--;
        }
        if (end === offset) end = Math.min(value.length, offset + 2);
        metadataBuffer += value.slice(offset, end);
        offset = end;
        if (metadataBuffer.length >= METADATA_CHUNK_CODE_UNITS) await flushMetadataBuffer();
      }
    };

    const writeJsonField = (prefix, value, description) => writeMetadataText(
      `${prefix}${stringifyJson(value, description)}`,
    );

    try {
      assertOperationStable();
      await writeMetadataText(
        `{"format":"SingleFilePaint","version":${ProjectOutputWriter.FORMAT_VERSION},"width":${project.width},"height":${project.height},"activeLayerIndex":${project.activeLayerIndex},"tileSize":${project.tileSize},"layers":[`,
      );

      for (let layerIndex = 0; layerIndex < project.layers.length; layerIndex++) {
        assertOperationStable();
        const layer = project.layers[layerIndex];
        if (layerIndex) await writeMetadataText(',');
        await writeMetadataText(`{"name":${stringifyJson(layer.name, 'имя слоя')},"visible":${layer.visible},"baseColor":`);
        await writeMetadataText(stringifyJson(layer.baseColor ?? null, 'базовый цвет слоя'));
        await writeMetadataText(',"tiles":[');

        for (let tileIndex = 0; tileIndex < layer.tiles.length; tileIndex++) {
          assertOperationStable();
          const tile = layer.tiles[tileIndex];
          if (!tileByteLengths.has(tile)) {
            throw new Error('Не найдены размеры PNG-данных тайла при формировании метаданных проекта.');
          }
          const record = {
            tx: tile.tx,
            ty: tile.ty,
            width: tile.width,
            height: tile.height,
            bytes: tileByteLengths.get(tile),
          };
          if (tile.solidColor) record.solidColor = tile.solidColor.slice();
          if (tileIndex) await writeMetadataText(',');
          await writeJsonField('', record, 'описание тайла');
          completedMetadataRecords++;
          reportMetadataProgress();
        }
        await writeMetadataText(']}');
        completedMetadataRecords++;
        reportMetadataProgress();
      }

      await writeMetadataText(`],"settings":${settingsJson}}`);
      await flushMetadataBuffer();
      completedMetadataRecords++;
      reportMetadataProgress();
      assertOperationStable();
    } catch (error) {
      if (signal?.aborted || error?.code === 'SAVE_CANCELLED' || error?.code === 'SAVE_FILE_WRITE_FAILED' ||
          error?.code === 'DOCUMENT_CHANGED_DURING_SAVE' || error?.code === 'DOCUMENT_GESTURE_PREPARATION_FAILED') throw error;
      const wrapped = new Error('Не удалось сформировать метаданные проекта.');
      wrapped.code = 'SAVE_PROJECT_METADATA_FAILED';
      wrapped.cause = error;
      throw wrapped;
    }

    assertOperationStable();
    onStage('finalize');
    report('finalize', 'Завершение записи проекта…', 99);
    const checksum = writer.getChecksum();
    await writer.write(ProjectOutputWriter.createFooter(metadataByteLength, checksum));
    assertOperationStable();

    return Object.freeze({
      encodedTileCount,
      solidTileCount,
      metadataByteLength,
      payloadByteLength,
      checksum,
    });
  }

  return Object.freeze({
    METADATA_CHUNK_CODE_UNITS,
    prepareProject,
    prepareProjectAsync,
    writeProject,
  });
});
