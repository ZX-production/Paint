'use strict';

(function attachProjectOutputWriter(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) {
    Object.defineProperty(root, 'ProjectOutputWriter', {
      configurable: true,
      enumerable: true,
      value: api,
      writable: false,
    });
  }
})(typeof globalThis === 'object' ? globalThis : this, function createProjectOutputWriterApi() {
  const PROJECT_FORMAT_VERSION = 6;
  const PROJECT_TILE_SIZE = 256;
  const PROJECT_HEADER_BYTES = Object.freeze([0x53, 0x46, 0x50, 0x36]);
  const PROJECT_FOOTER_BYTES = Object.freeze([0x53, 0x46, 0x54, 0x36]);
  const MAX_UINT64 = 0xFFFFFFFFFFFFFFFFn;
  const PROJECT_MIME_TYPE = 'application/x-single-file-paint';

  function makeStateError(message) {
    const error = new Error(message);
    error.name = 'InvalidStateError';
    return error;
  }

  function makeAbortError() {
    const error = new Error('Запись проекта была отменена.');
    error.name = 'AbortError';
    return error;
  }

  function normalizeChunk(chunk) {
    if (typeof Blob !== 'undefined' && chunk instanceof Blob) return chunk;
    if (chunk instanceof Uint8Array) return chunk.slice();
    throw new TypeError('Поток проекта принимает только Blob и Uint8Array.');
  }

  function createChecksum() {
    let crc = 0xffffffff;
    let table = null;
    const ensureTable = () => {
      if (table) return;
      table = new Uint32Array(256);
      for (let index = 0; index < 256; index++) {
        let value = index;
        for (let bit = 0; bit < 8; bit++) {
          value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
        }
        table[index] = value >>> 0;
      }
    };
    return Object.freeze({
      update(bytes) {
        if (!(bytes instanceof Uint8Array)) throw new TypeError('Контрольная сумма принимает только Uint8Array.');
        ensureTable();
        for (let index = 0; index < bytes.length; index++) {
          crc = table[(crc ^ bytes[index]) & 255] ^ (crc >>> 8);
        }
      },
      digest() { return (crc ^ 0xffffffff) >>> 0; },
    });
  }

  function gf2MatrixTimes(matrix, vector) {
    let sum = 0;
    let index = 0;
    let value = vector >>> 0;
    while (value !== 0) {
      if (value & 1) sum ^= matrix[index];
      value >>>= 1;
      index++;
    }
    return sum >>> 0;
  }

  function gf2MatrixSquare(square, matrix) {
    for (let index = 0; index < 32; index++) {
      square[index] = gf2MatrixTimes(matrix, matrix[index]);
    }
  }

  function combineChecksums(firstChecksum, secondChecksum, secondLength) {
    if (!Number.isSafeInteger(firstChecksum) || firstChecksum < 0 || firstChecksum > 0xffffffff ||
        !Number.isSafeInteger(secondChecksum) || secondChecksum < 0 || secondChecksum > 0xffffffff ||
        !Number.isSafeInteger(secondLength) || secondLength < 0) {
      throw new RangeError('Параметры объединения контрольных сумм некорректны.');
    }
    if (secondLength === 0) return firstChecksum >>> 0;

    // zlib's CRC-32 combine operation: calculate the CRC for A || B from the
    // independently calculated CRCs of A and B plus the byte length of B.
    // BigInt keeps the matrix exponentiation correct for safe file sizes above
    // the 32-bit range without relying on JavaScript's signed bitwise shifts.
    const odd = new Uint32Array(32);
    const even = new Uint32Array(32);
    odd[0] = 0xedb88320;
    let row = 1;
    for (let index = 1; index < 32; index++) {
      odd[index] = row >>> 0;
      row = (row * 2) >>> 0;
    }

    gf2MatrixSquare(even, odd);
    gf2MatrixSquare(odd, even);

    let combined = firstChecksum >>> 0;
    let remaining = BigInt(secondLength);
    do {
      gf2MatrixSquare(even, odd);
      if (remaining & 1n) combined = gf2MatrixTimes(even, combined);
      remaining >>= 1n;
      if (remaining === 0n) break;

      gf2MatrixSquare(odd, even);
      if (remaining & 1n) combined = gf2MatrixTimes(odd, combined);
      remaining >>= 1n;
    } while (remaining !== 0n);

    return (combined ^ secondChecksum) >>> 0;
  }

  async function writeChunkWithChecksum(checksum, sink, chunk) {
    if (chunk instanceof Uint8Array) {
      checksum.update(chunk);
      await sink.write(chunk);
      return;
    }
    if (!(typeof Blob !== 'undefined' && chunk instanceof Blob)) {
      throw new TypeError('Не удалось вычислить контрольную сумму блока проекта.');
    }

    // Encoded tile Blobs are streamed into the file sink in bounded chunks.
    // Each chunk is checksummed and written before reading the next one, so
    // the project payload is never materialized as a second full-file Blob.
    if (typeof chunk.stream !== 'function') {
      throw new TypeError('Blob-поток не поддерживает потоковое чтение для записи проекта.');
    }
    const reader = chunk.stream().getReader();
    try {
      while (true) {
        const result = await reader.read();
        if (result.done) break;
        if (!(result.value instanceof Uint8Array)) {
          throw new TypeError('Поток Blob вернул блок неподдерживаемого типа.');
        }
        checksum.update(result.value);
        await sink.write(result.value);
      }
    } catch (error) {
      try { await reader.cancel(error); } catch (_) {}
      throw error;
    } finally {
      reader.releaseLock();
    }
  }

  function createSequentialWriter(sink) {
    const checksum = createChecksum();
    let state = 'open';
    let queue = Promise.resolve();
    let firstWriteError = null;
    let abortReason = null;
    let abortPromise = null;
    let closePromise = null;

    function write(chunk) {
      if (state !== 'open') {
        return Promise.reject(firstWriteError || abortReason || makeStateError('Поток проекта больше не принимает данные.'));
      }

      let stableChunk;
      try {
        stableChunk = normalizeChunk(chunk);
      } catch (error) {
        return Promise.reject(error);
      }

      const operation = queue.then(async () => {
        if (state === 'aborting' || state === 'aborted') {
          throw abortReason || makeStateError('Запись проекта была отменена.');
        }
        if (firstWriteError) throw firstWriteError;

        try {
          await writeChunkWithChecksum(checksum, sink, stableChunk);
        } catch (error) {
          firstWriteError = error instanceof Error ? error : new Error(String(error));
          if (state === 'open') state = 'failed';
          throw firstWriteError;
        }
      });

      queue = operation.catch(() => undefined);
      return operation;
    }

    function startAbort(reason) {
      if (abortPromise) return abortPromise;
      abortReason = reason === undefined ? makeAbortError() : reason;
      state = 'aborting';
      abortPromise = (async () => {
        let abortError = null;
        try {
          if (typeof sink.abort === 'function') await sink.abort(abortReason);
        } catch (error) {
          abortError = error;
        }
        await queue;
        state = 'aborted';
        if (abortError) throw abortError;
      })();
      return abortPromise;
    }

    function abort(reason) {
      if (state === 'closed' || state === 'closing') {
        return closePromise ? closePromise.then(() => undefined, () => undefined) : Promise.resolve();
      }
      if (abortPromise) return abortPromise;
      return startAbort(reason);
    }

    function close() {
      if (closePromise) return closePromise;
      if (state === 'closed') return Promise.resolve();
      if (state === 'aborting' || state === 'aborted') {
        return Promise.reject(abortReason || makeStateError('Нельзя закрыть отменённый поток проекта.'));
      }
      if (state !== 'open' && state !== 'failed') {
        return Promise.reject(makeStateError('Поток проекта уже закрывается.'));
      }

      state = 'closing';
      closePromise = (async () => {
        await queue;

        if (abortPromise || state === 'aborting' || state === 'aborted') {
          if (abortPromise) await abortPromise;
          throw abortReason || makeStateError('Запись проекта была отменена.');
        }

        if (firstWriteError) {
          try { await startAbort(firstWriteError); } catch (_) {}
          throw firstWriteError;
        }

        try {
          await sink.close();
        } catch (error) {
          try { await startAbort(error); } catch (_) {}
          throw error;
        }

        state = 'closed';
      })();
      return closePromise;
    }

    return Object.freeze({
      write,
      close,
      abort,
      getState: () => state,
      getChecksum: () => checksum.digest(),
    });
  }

  function createFileWriter(writable) {
    if (!writable || typeof writable.write !== 'function' || typeof writable.close !== 'function') {
      throw new TypeError('Для потоковой записи проекта требуется объект с методами write() и close().');
    }

    return createSequentialWriter({
      write: chunk => writable.write(chunk),
      close: () => writable.close(),
      abort: typeof writable.abort === 'function' ? reason => writable.abort(reason) : undefined,
    });
  }

  function createHeader() {
    return new Uint8Array(PROJECT_HEADER_BYTES);
  }

  function createFooter(metadataByteLength, checksum) {
    if (typeof metadataByteLength !== 'bigint') {
      throw new TypeError('Размер метаданных проекта должен быть представлен типом BigInt.');
    }
    if (metadataByteLength < 0n || metadataByteLength > MAX_UINT64) {
      throw new RangeError('Метаданные проекта превышают поддерживаемый размер формата.');
    }
    if (!Number.isSafeInteger(checksum) || checksum < 0 || checksum > 0xffffffff) {
      throw new RangeError('Контрольная сумма проекта должна быть 32-битным беззнаковым числом.');
    }

    const footer = new Uint8Array(16);
    const view = new DataView(footer.buffer);
    view.setBigUint64(0, metadataByteLength, true);
    view.setUint32(8, checksum, true);
    footer.set(PROJECT_FOOTER_BYTES, 12);
    return footer;
  }

  return Object.freeze({
    FORMAT_VERSION: PROJECT_FORMAT_VERSION,
    TILE_SIZE: PROJECT_TILE_SIZE,
    MIME_TYPE: PROJECT_MIME_TYPE,
    createFileWriter,
    createChecksum,
    combineChecksums,
    createHeader,
    createFooter,
  });
});
