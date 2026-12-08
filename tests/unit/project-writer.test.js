'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ProjectOutputWriter = require('../../js/io/project-writer.js');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function bytesOf(value) {
  return value instanceof Blob
    ? value.arrayBuffer().then(buffer => [...new Uint8Array(buffer)])
    : Promise.resolve([...value]);
}

test('SFP6 header and footer include metadata length, CRC32 and the new footer signature', async () => {
  const header = ProjectOutputWriter.createHeader();
  const checksum = 0xA1B2C3D4;
  const footer = ProjectOutputWriter.createFooter(0x0102030405060708n, checksum);
  const maximumLengthFooter = ProjectOutputWriter.createFooter(0xFFFFFFFFFFFFFFFFn, 0);

  assert.equal(ProjectOutputWriter.FORMAT_VERSION, 6);
  assert.equal(ProjectOutputWriter.TILE_SIZE, 256);
  assert.equal(ProjectOutputWriter.MIME_TYPE, 'application/x-single-file-paint');
  assert.deepEqual([...header], [0x53, 0x46, 0x50, 0x36]);
  assert.deepEqual([...footer.slice(0, 8)], [8, 7, 6, 5, 4, 3, 2, 1]);
  assert.deepEqual([...footer.slice(8, 12)], [0xD4, 0xC3, 0xB2, 0xA1]);
  assert.deepEqual([...footer.slice(12)], [0x53, 0x46, 0x54, 0x36]);

  header[0] = 0;
  assert.deepEqual([...ProjectOutputWriter.createHeader()], [0x53, 0x46, 0x50, 0x36]);
  assert.equal(new DataView(footer.buffer).getBigUint64(0, true), 0x0102030405060708n);
  assert.equal(new DataView(footer.buffer).getUint32(8, true), checksum);
  assert.equal(new DataView(maximumLengthFooter.buffer).getBigUint64(0, true), 0xFFFFFFFFFFFFFFFFn);
  await assert.rejects(Promise.resolve().then(() => ProjectOutputWriter.createFooter(-1n)), RangeError);
  await assert.rejects(Promise.resolve().then(() => ProjectOutputWriter.createFooter(0x10000000000000000n)), RangeError);
  await assert.rejects(Promise.resolve().then(() => ProjectOutputWriter.createFooter(1)), TypeError);
  await assert.rejects(Promise.resolve().then(() => ProjectOutputWriter.createFooter(1n, -1)), RangeError);
  await assert.rejects(Promise.resolve().then(() => ProjectOutputWriter.createFooter(1n, 0x100000000)), RangeError);
});

test('incremental CRC32 matches the standard check value across split and Blob writes', async () => {
  const checksum = ProjectOutputWriter.createChecksum();
  checksum.update(new TextEncoder().encode('1234'));
  checksum.update(new TextEncoder().encode('56789'));
  assert.equal(checksum.digest(), 0xCBF43926);

  const writer = ProjectOutputWriter.createFileWriter({ write() {}, close() {} });
  await writer.write(new Blob(['123']));
  await writer.write(new Uint8Array([52, 53, 54, 55, 56, 57]));
  assert.equal(writer.getChecksum(), 0xCBF43926);
  await writer.close();
});

test('CRC32 checksum combination matches a single pass across arbitrary part boundaries', () => {
  const encoder = new TextEncoder();
  const cases = [
    ['', 'metadata'],
    ['SFP6 header', 'binary tile payload'],
    ['a'.repeat(257), 'b'.repeat(4097)],
    ['prefix'.repeat(12000), 'suffix'.repeat(23000)],
  ];

  for (const [firstText, secondText] of cases) {
    const firstBytes = encoder.encode(firstText);
    const secondBytes = encoder.encode(secondText);
    const first = ProjectOutputWriter.createChecksum();
    const second = ProjectOutputWriter.createChecksum();
    const combined = ProjectOutputWriter.createChecksum();
    first.update(firstBytes);
    second.update(secondBytes);
    combined.update(firstBytes);
    combined.update(secondBytes);
    assert.equal(
      ProjectOutputWriter.combineChecksums(first.digest(), second.digest(), secondBytes.byteLength),
      combined.digest(),
    );
  }

  const empty = ProjectOutputWriter.createChecksum();
  const content = ProjectOutputWriter.createChecksum();
  content.update(encoder.encode('payload'));
  assert.equal(ProjectOutputWriter.combineChecksums(empty.digest(), content.digest(), 7), content.digest());
  assert.equal(ProjectOutputWriter.combineChecksums(content.digest(), 0, 0), content.digest());
  assert.throws(() => ProjectOutputWriter.combineChecksums(-1, 0, 1), RangeError);
  assert.throws(() => ProjectOutputWriter.combineChecksums(0, 0, -1), RangeError);
  assert.throws(() => ProjectOutputWriter.combineChecksums(0, 0, Number.MAX_SAFE_INTEGER + 1), RangeError);
});

test('file writer checksums and forwards Blob bytes in one streaming pass', async () => {
  const payload = Uint8Array.from({ length: 180000 }, (_, index) => (index * 37 + 11) & 255);
  const blob = new Blob([payload]);
  const originalStream = blob.stream.bind(blob);
  let streamCalls = 0;
  Object.defineProperty(blob, 'stream', {
    configurable: true,
    value() {
      streamCalls++;
      return originalStream();
    },
  });
  const written = [];
  let totalBytes = 0;
  const writer = ProjectOutputWriter.createFileWriter({
    write(chunk) {
      assert.ok(chunk instanceof Uint8Array, 'File sinks receive stream chunks, not the original whole Blob.');
      const stable = chunk.slice();
      written.push(stable);
      totalBytes += stable.byteLength;
    },
    close() {},
  });

  await writer.write(blob);
  await writer.close();

  const restored = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of written) {
    restored.set(chunk, offset);
    offset += chunk.byteLength;
  }
  assert.deepEqual(restored, payload);
  const expected = ProjectOutputWriter.createChecksum();
  expected.update(payload);
  assert.equal(writer.getChecksum(), expected.digest());
  assert.equal(streamCalls, 1);
  assert.ok(written.length >= 1);
});

test('file writer accepts only Blob and Uint8Array chunks and validates its sink', async () => {
  assert.throws(() => ProjectOutputWriter.createFileWriter(null), TypeError);
  assert.throws(() => ProjectOutputWriter.createFileWriter({ write() {} }), TypeError);

  const received = [];
  const writer = ProjectOutputWriter.createFileWriter({
    write(chunk) { received.push(chunk); },
    close() {},
  });

  await assert.rejects(writer.write('text'), TypeError);
  await assert.rejects(writer.write(new ArrayBuffer(4)), TypeError);
  await assert.rejects(writer.write(new DataView(new ArrayBuffer(4))), TypeError);
  assert.equal(received.length, 0);
  await writer.close();
});

test('file writer serializes concurrent writes and snapshots mutable byte chunks', async () => {
  const firstWriteStarted = deferred();
  const releaseFirstWrite = deferred();
  const received = [];
  const writer = ProjectOutputWriter.createFileWriter({
    async write(chunk) {
      const bytes = await bytesOf(chunk);
      received.push(bytes);
      if (bytes[0] === 1) {
        firstWriteStarted.resolve();
        await releaseFirstWrite.promise;
      }
    },
    close() {},
  });

  const firstChunk = new Uint8Array([1, 2]);
  const firstWrite = writer.write(firstChunk);
  firstChunk[0] = 99;
  await firstWriteStarted.promise;

  const secondWrite = writer.write(new Uint8Array([3, 4]));
  await Promise.resolve();
  assert.deepEqual(received, [[1, 2]], 'The second write must wait for the first write to settle.');

  releaseFirstWrite.resolve();
  await Promise.all([firstWrite, secondWrite]);
  assert.deepEqual(received, [[1, 2], [3, 4]]);
  await writer.close();
});

test('close is idempotent, closes the sink once and rejects later writes', async () => {
  let closeCalls = 0;
  const writer = ProjectOutputWriter.createFileWriter({
    write() {},
    async close() { closeCalls++; },
  });

  const firstClose = writer.close();
  const secondClose = writer.close();
  assert.strictEqual(firstClose, secondClose);
  await Promise.all([firstClose, secondClose]);
  await writer.close();

  assert.equal(closeCalls, 1);
  assert.equal(writer.getState(), 'closed');
  await assert.rejects(writer.write(new Uint8Array([1])), { name: 'InvalidStateError' });
});

test('abort is idempotent, prevents future writes and aborts the file sink', async () => {
  let abortCalls = 0;
  const fileWriter = ProjectOutputWriter.createFileWriter({
    write() {},
    close() {},
    abort() { abortCalls++; },
  });

  const firstAbort = fileWriter.abort(new Error('cancelled'));
  const secondAbort = fileWriter.abort(new Error('ignored'));
  assert.strictEqual(firstAbort, secondAbort);
  await Promise.all([firstAbort, secondAbort]);
  await fileWriter.abort();
  assert.equal(abortCalls, 1);
  assert.equal(fileWriter.getState(), 'aborted');
  await assert.rejects(fileWriter.write(new Uint8Array([4])), error => error.message === 'cancelled');

});

test('abort during an in-flight close waits for finalization and does not abort the sink concurrently', async () => {
  const closeStarted = deferred();
  const finishClose = deferred();
  let closeCalls = 0;
  let abortCalls = 0;
  const writer = ProjectOutputWriter.createFileWriter({
    write() {},
    async close() {
      closeCalls++;
      closeStarted.resolve();
      await finishClose.promise;
    },
    abort() { abortCalls++; },
  });

  const closing = writer.close();
  await closeStarted.promise;
  const aborting = writer.abort(new Error('too late'));
  await Promise.resolve();
  assert.equal(abortCalls, 0);
  assert.equal(writer.getState(), 'closing');
  finishClose.resolve();
  await Promise.all([closing, aborting]);

  assert.equal(closeCalls, 1);
  assert.equal(abortCalls, 0);
  assert.equal(writer.getState(), 'closed');
});

test('abort after a successful close does not abort an already completed sink', async () => {
  let abortCalls = 0;
  let closeCalls = 0;
  const writer = ProjectOutputWriter.createFileWriter({
    write() {},
    close() { closeCalls++; },
    abort() { abortCalls++; },
  });

  await writer.close();
  await writer.abort(new Error('too late'));
  assert.equal(closeCalls, 1);
  assert.equal(abortCalls, 0);
  assert.equal(writer.getState(), 'closed');
});

test('a failed write blocks later writes and aborts before close', async () => {
  const writeError = new Error('disk full');
  let writeCalls = 0;
  let closeCalls = 0;
  let abortCalls = 0;
  const writer = ProjectOutputWriter.createFileWriter({
    write() {
      writeCalls++;
      throw writeError;
    },
    close() { closeCalls++; },
    abort(reason) {
      abortCalls++;
      assert.strictEqual(reason, writeError);
    },
  });

  await assert.rejects(writer.write(new Uint8Array([1])), error => error === writeError);
  await assert.rejects(writer.write(new Uint8Array([2])), error => error === writeError);
  await assert.rejects(writer.close(), error => error === writeError);
  assert.equal(writeCalls, 1);
  assert.equal(closeCalls, 0);
  assert.equal(abortCalls, 1);
  assert.equal(writer.getState(), 'aborted');
});

test('a failed close attempts to abort the incomplete sink and preserves the close error', async () => {
  const closeError = new Error('commit failed');
  let closeCalls = 0;
  let abortCalls = 0;
  const writer = ProjectOutputWriter.createFileWriter({
    write() {},
    close() { closeCalls++; throw closeError; },
    abort() { abortCalls++; },
  });

  await assert.rejects(writer.close(), error => error === closeError);
  assert.equal(closeCalls, 1);
  assert.equal(abortCalls, 1);
  assert.equal(writer.getState(), 'aborted');
});

test('abort cancels queued writes without starting the queued sink operation', async () => {
  const writeStarted = deferred();
  const finishWrite = deferred();
  const abortReason = new Error('cancelled');
  const writes = [];
  let abortCalls = 0;
  const writer = ProjectOutputWriter.createFileWriter({
    async write(chunk) {
      writes.push(chunk[0]);
      if (chunk[0] === 1) {
        writeStarted.resolve();
        await finishWrite.promise;
      }
    },
    close() {},
    abort(reason) {
      abortCalls++;
      assert.strictEqual(reason, abortReason);
      finishWrite.resolve();
    },
  });

  const firstWrite = writer.write(new Uint8Array([1]));
  await writeStarted.promise;
  const secondWrite = writer.write(new Uint8Array([2]));
  const aborting = writer.abort(abortReason);
  await aborting;
  await firstWrite;
  await assert.rejects(secondWrite, error => error === abortReason);

  assert.deepEqual(writes, [1]);
  assert.equal(abortCalls, 1);
  assert.equal(writer.getState(), 'aborted');
});
