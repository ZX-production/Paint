'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ProjectOutputWriter = require('../../js/io/project-writer.js');
const ProjectSerializer = require('../../js/io/project-serializer.js');

async function collectWriterChunks(writeProject) {
  const chunks = [];
  const writer = ProjectOutputWriter.createFileWriter({
    write(chunk) { chunks.push(chunk); },
    close() {},
  });
  const result = await writeProject(writer);
  await writer.close();
  const blob = new Blob(chunks, { type: ProjectOutputWriter.MIME_TYPE });
  return { blob, chunks, result };
}

async function readProjectParts(blob) {
  const allBytes = new Uint8Array(await blob.arrayBuffer());
  assert.deepEqual([...allBytes.subarray(0, 4)], [0x53, 0x46, 0x50, 0x36]);
  const footerOffset = allBytes.length - 16;
  const footer = allBytes.subarray(footerOffset);
  assert.deepEqual([...footer.subarray(12)], [0x53, 0x46, 0x54, 0x36]);
  const footerView = new DataView(footer.buffer, footer.byteOffset, footer.byteLength);
  const metadataByteLength = footerView.getBigUint64(0, true);
  const checksum = ProjectOutputWriter.createChecksum();
  checksum.update(allBytes.subarray(0, footerOffset));
  assert.equal(footerView.getUint32(8, true), checksum.digest(), 'Footer CRC32 must cover the header, payload and metadata.');
  const metadataStart = footerOffset - Number(metadataByteLength);
  assert.ok(metadataStart >= 4, 'Metadata must begin after the SFP6 header and all binary tile payloads.');
  const metadata = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(allBytes.subarray(metadataStart, footerOffset)));
  return {
    allBytes,
    metadata,
    metadataByteLength,
    metadataStart,
    payload: allBytes.subarray(4, metadataStart),
    checksum: footerView.getUint32(8, true),
  };
}

test('SFP6 serializer writes header, tile payload, UTF-8 metadata, CRC32 and footer in order', async () => {
  const firstTile = { tx: 0, ty: 0, width: 256, height: 256, solidColor: null };
  const solidTile = { tx: 1, ty: 0, width: 256, height: 256, solidColor: [12, 34, 56, 255] };
  const lastTile = { tx: 0, ty: 1, width: 256, height: 44, solidColor: null };
  const project = {
    width: 512,
    height: 300,
    activeLayerIndex: 1,
    tileSize: 256,
    layers: [
      { name: 'Фон 😀', visible: true, baseColor: [1, 2, 3, 255], tiles: [firstTile, solidTile] },
      { name: 'Слой 2', visible: false, baseColor: null, tiles: [lastTile] },
    ],
    settings: { primary: [7, 8, 9, 255], gridEnabled: true, fontFamily: 'sans-serif' },
  };
  const encoded = [];
  const { blob, result } = await collectWriterChunks(writer => ProjectSerializer.writeProject(writer, project, {
    encodeTile: async tile => {
      encoded.push(tile);
      return new Blob([tile === firstTile ? 'PNG-FIRST' : 'PNG-LAST']);
    },
  }));

  const parts = await readProjectParts(blob);
  assert.deepEqual(encoded, [firstTile, lastTile], 'Solid-color tiles must not be PNG-encoded.');
  assert.equal(new TextDecoder().decode(parts.payload), 'PNG-FIRSTPNG-LAST');
  assert.deepEqual(parts.metadata, {
    format: 'SingleFilePaint',
    version: 6,
    width: 512,
    height: 300,
    activeLayerIndex: 1,
    tileSize: 256,
    layers: [
      {
        name: 'Фон 😀', visible: true, baseColor: [1, 2, 3, 255],
        tiles: [
          { tx: 0, ty: 0, width: 256, height: 256, bytes: 9 },
          { tx: 1, ty: 0, width: 256, height: 256, bytes: 0, solidColor: [12, 34, 56, 255] },
        ],
      },
      {
        name: 'Слой 2', visible: false, baseColor: null,
        tiles: [{ tx: 0, ty: 1, width: 256, height: 44, bytes: 8 }],
      },
    ],
    settings: { primary: [7, 8, 9, 255], gridEnabled: true, fontFamily: 'sans-serif' },
  });
  assert.equal(parts.metadataByteLength, BigInt(new TextEncoder().encode(JSON.stringify(parts.metadata)).length));
  assert.equal(result.encodedTileCount, 2);
  assert.equal(result.solidTileCount, 1);
  assert.equal(result.payloadByteLength, 17n);
  assert.ok(parts.metadataStart > 4);
});

test('serializer streams large metadata in bounded UTF-8 chunks without splitting surrogate pairs', async () => {
  const longName = 'Paint😀'.repeat(15000);
  const project = {
    width: 1,
    height: 1,
    activeLayerIndex: 0,
    tileSize: 256,
    layers: [{ name: longName, visible: true, baseColor: null, tiles: [] }],
    settings: { title: '🌈'.repeat(10000) },
  };
  const chunks = [];
  const writer = ProjectOutputWriter.createFileWriter({
    write(chunk) { chunks.push(chunk); },
    close() {},
  });
  const result = await ProjectSerializer.writeProject(writer, project, { encodeTile: async () => { throw new Error('No tile should be encoded.'); } });
  await writer.close();

  const metadataChunks = chunks.filter(chunk => chunk instanceof Uint8Array && chunk.length !== 4 && chunk.length !== 12);
  assert.ok(metadataChunks.length >= 2, 'Large metadata should be emitted in multiple writes.');
  assert.ok(metadataChunks.every(chunk => chunk.length <= ProjectSerializer.METADATA_CHUNK_CODE_UNITS * 4));
  const blob = new Blob(chunks);
  const parsed = await readProjectParts(blob);
  assert.equal(parsed.metadata.layers[0].name, longName);
  assert.equal(parsed.metadata.settings.title, project.settings.title);
  assert.equal(parsed.metadataByteLength, BigInt(new TextEncoder().encode(JSON.stringify(parsed.metadata)).byteLength));
  assert.equal(result.metadataByteLength, parsed.metadataByteLength);
});

test('serializer writes tiles sequentially and checks document stability around awaited writes', async () => {
  const events = [];
  let stabilityChecks = 0;
  const tiles = [
    { tx: 0, ty: 0, width: 256, height: 256, solidColor: null },
    { tx: 1, ty: 0, width: 256, height: 256, solidColor: null },
  ];
  const writtenPayloads = [];
  const writer = ProjectOutputWriter.createFileWriter({
    async write(chunk) {
      events.push(`bytes:${chunk.length}`);
      writtenPayloads.push(chunk.slice());
      await Promise.resolve();
    },
    close() {},
  });
  let currentEncoding = 0;
  let maxConcurrentEncoding = 0;
  const result = await ProjectSerializer.writeProject(writer, {
    width: 512, height: 256, activeLayerIndex: 0, tileSize: 256,
    layers: [{ name: 'Layer', visible: true, baseColor: null, tiles }],
    settings: {},
  }, {
    async encodeTile(tile) {
      currentEncoding++;
      maxConcurrentEncoding = Math.max(maxConcurrentEncoding, currentEncoding);
      await Promise.resolve();
      currentEncoding--;
      return new Blob([`tile-${tile.tx}`]);
    },
    assertStable() { stabilityChecks++; },
  });
  await writer.close();

  assert.deepEqual(events.slice(0, 3), ['bytes:4', 'bytes:6', 'bytes:6']);
  assert.equal(await new Blob(writtenPayloads.slice(1, 3)).text(), 'tile-0tile-1');
  assert.equal(maxConcurrentEncoding, 1);
  assert.ok(stabilityChecks >= 9);
  assert.equal(result.encodedTileCount, 2);
});

test('serializer stops immediately when document stability fails and does not write metadata or footer', async () => {
  const writes = [];
  const tile = { tx: 0, ty: 0, width: 256, height: 256, solidColor: null };
  const writer = ProjectOutputWriter.createFileWriter({
    write(chunk) { writes.push(chunk); },
    close() {},
  });
  let checks = 0;
  await assert.rejects(ProjectSerializer.writeProject(writer, {
    width: 256, height: 256, activeLayerIndex: 0, tileSize: 256,
    layers: [{ name: 'Layer', visible: true, baseColor: null, tiles: [tile] }],
    settings: {},
  }, {
    async encodeTile() { return new Blob(['PNG']); },
    assertStable() {
      checks++;
      if (checks === 6) throw new Error('document changed');
    },
  }), /document changed/);

  assert.equal(writes.length, 2, 'Only header and tile payload should have been written.');
  assert.equal(writes[0].length, 4);
  assert.ok(writes[1] instanceof Uint8Array);
  assert.equal(new TextDecoder().decode(writes[1]), 'PNG');
});

test('serializer rejects malformed document input and non-Blob tile encoders', async () => {
  const writer = ProjectOutputWriter.createFileWriter({ write() {}, close() {}, abort() {} });
  await assert.rejects(ProjectSerializer.writeProject(writer, {}, { encodeTile() {} }), TypeError);
  await assert.rejects(ProjectSerializer.writeProject(writer, {
    width: 2, height: 2, activeLayerIndex: 0, tileSize: 256,
    layers: [{ name: 'Layer', visible: true, baseColor: null, tiles: [{ tx: 0, ty: 0, width: 2, height: 2, solidColor: null }] }],
    settings: {},
  }, { encodeTile: async () => new Uint8Array([1, 2, 3]) }), /должно возвращать Blob/);
  await writer.abort();
});



test('prepareProject validates metadata before a writable file stream is acquired and reuses validated settings JSON', async () => {
  const sparseProject = {
    width: 1,
    height: 1,
    activeLayerIndex: 0,
    tileSize: 256,
    layers: [{ name: 'Layer', visible: true, baseColor: [1, , 3, 255], tiles: [] }],
    settings: {},
  };
  assert.throws(() => ProjectSerializer.prepareProject(sparseProject), /Базовый цвет/);

  const project = {
    width: 1,
    height: 1,
    activeLayerIndex: 0,
    tileSize: 256,
    layers: [{ name: 'Layer', visible: true, baseColor: null, tiles: [] }],
    settings: { originalValue: 'captured before opening the file' },
  };
  const prepared = ProjectSerializer.prepareProject(project);
  project.settings.originalValue = 'must not replace the prepared JSON';

  const { blob } = await collectWriterChunks(writer => ProjectSerializer.writeProject(writer, prepared, {
    encodeTile: async () => { throw new Error('No tile should be encoded.'); },
  }));
  const parts = await readProjectParts(blob);
  assert.deepEqual(parts.metadata.settings, { originalValue: 'captured before opening the file' });
});

test('serializer rejects loader-incompatible document metadata before writing any bytes', async t => {
  const makeProject = () => ({
    width: 300,
    height: 270,
    activeLayerIndex: 0,
    tileSize: 256,
    layers: [{
      name: 'Layer',
      visible: true,
      baseColor: null,
      tiles: [
        { tx: 0, ty: 0, width: 256, height: 256, solidColor: null },
        { tx: 1, ty: 0, width: 44, height: 256, solidColor: [1, 2, 3, 255] },
        { tx: 0, ty: 1, width: 256, height: 14, solidColor: null },
        { tx: 1, ty: 1, width: 44, height: 14, solidColor: null },
      ],
    }],
    settings: {},
  });
  const invalidCases = [
    ['empty layer list', project => { project.layers = []; }, /Параметры документа/],
    ['active layer outside the layer list', project => { project.activeLayerIndex = 1; }, /Параметры документа/],
    ['unsupported tile size', project => { project.tileSize = 128; }, /Параметры документа/],
    ['empty layer name', project => { project.layers[0].name = ''; }, /Описание слоя/],
    ['string layer visibility', project => { project.layers[0].visible = 'false'; }, /Видимость слоя/],
    ['null layer visibility', project => { project.layers[0].visible = null; }, /Видимость слоя/],
    ['numeric layer visibility', project => { project.layers[0].visible = 0; }, /Видимость слоя/],
    ['undefined layer visibility', project => { project.layers[0].visible = undefined; }, /Видимость слоя/],
    ['missing layer visibility', project => { delete project.layers[0].visible; }, /Видимость слоя/],
    ['array layer visibility', project => { project.layers[0].visible = []; }, /Видимость слоя/],
    ['object layer visibility', project => { project.layers[0].visible = {}; }, /Видимость слоя/],
    ['transparent base color', project => { project.layers[0].baseColor = [1, 2, 3, 0]; }, /Базовый цвет/],
    ['sparse base color', project => { project.layers[0].baseColor = [1, , 3, 255]; }, /Базовый цвет/],
    ['malformed solid tile color', project => { project.layers[0].tiles[1].solidColor = [1, 2, 3]; }, /Сплошной цвет/],
    ['sparse solid tile color', project => { project.layers[0].tiles[1].solidColor = [1, , 3, 255]; }, /Сплошной цвет/],
    ['tile outside canvas', project => { project.layers[0].tiles[1].tx = 2; }, /Координаты тайла/],
    ['incorrect edge tile width', project => { project.layers[0].tiles[1].width = 256; }, /Размеры тайла/],
    ['duplicate tile coordinates', project => { project.layers[0].tiles.push({ ...project.layers[0].tiles[1] }); }, /повторяющиеся координаты/],
    ['settings containing BigInt', project => { project.settings.value = 1n; }, /BigInt|не удалось сериализовать/i],
    ['settings with non-object JSON representation', project => {
      project.settings.toJSON = () => 'not-an-object';
    }, /JSON-объект/],
  ];

  for (const [name, mutate, expectedError] of invalidCases) {
    await t.test(name, async () => {
      const project = makeProject();
      mutate(project);
      const writes = [];
      const writer = ProjectOutputWriter.createFileWriter({
        write(chunk) { writes.push(chunk); },
        close() {},
      });
      await assert.rejects(ProjectSerializer.writeProject(writer, project, {
        async encodeTile() { return new Blob(['PNG']); },
      }), expectedError);
      assert.equal(writes.length, 0, 'Invalid input must be rejected before the file header is written.');
      await writer.abort();
    });
  }
});

test('serializer reports monotonic progress for payload, metadata and finalization stages', async () => {
  const progress = [];
  const stages = [];
  const writer = ProjectOutputWriter.createFileWriter({ write() {}, close() {} });
  const project = {
    width: 512,
    height: 256,
    activeLayerIndex: 0,
    tileSize: 256,
    layers: [{
      name: 'Layer',
      visible: true,
      baseColor: null,
      tiles: [
        { tx: 0, ty: 0, width: 256, height: 256, solidColor: [1, 2, 3, 255] },
        { tx: 1, ty: 0, width: 256, height: 256, solidColor: null },
      ],
    }],
    settings: { primary: [4, 5, 6, 255] },
  };

  await ProjectSerializer.writeProject(writer, project, {
    signal: new AbortController().signal,
    async encodeTile() { return new Blob(['tile']); },
    onStage(stage) { stages.push(stage); },
    onProgress(update) { progress.push(update); },
  });
  await writer.close();

  assert.deepEqual(stages, ['write', 'encode-tile', 'write', 'metadata', 'finalize']);
  assert.ok(progress.some(update => update.stage === 'tiles' && /1 из 2/.test(update.message)));
  assert.ok(progress.some(update => update.stage === 'metadata'));
  assert.equal(progress.at(-1).stage, 'finalize');
  assert.ok(progress.every(update => Number.isFinite(update.value) && update.value >= 0 && update.value <= 100));
  assert.ok(progress.every((update, index) => index === 0 || update.value >= progress[index - 1].value));
});

test('serializer stops at the next checkpoint after cancellation and does not write a footer', async () => {
  const controller = new AbortController();
  const chunks = [];
  const writer = ProjectOutputWriter.createFileWriter({
    write(chunk) { chunks.push(chunk.slice()); },
    close() {},
    abort() {},
  });
  const tiles = [
    { tx: 0, ty: 0, width: 256, height: 256, solidColor: null },
    { tx: 1, ty: 0, width: 256, height: 256, solidColor: null },
  ];
  let encoded = 0;
  const reason = Object.assign(new Error('user cancelled'), { name: 'AbortError', code: 'SAVE_CANCELLED' });

  await assert.rejects(ProjectSerializer.writeProject(writer, {
    width: 512,
    height: 256,
    activeLayerIndex: 0,
    tileSize: 256,
    layers: [{ name: 'Layer', visible: true, baseColor: null, tiles }],
    settings: {},
  }, {
    signal: controller.signal,
    async encodeTile() {
      encoded++;
      controller.abort(reason);
      return new Blob(['tile']);
    },
  }), error => error === reason);

  assert.equal(encoded, 1);
  assert.equal(chunks.length, 1);
  assert.deepEqual([...chunks[0]], [0x53, 0x46, 0x50, 0x36]);
});

test('async project preparation rejects invalid layer visibility before a writer can be acquired', async () => {
  const project = {
    width: 1,
    height: 1,
    activeLayerIndex: 0,
    tileSize: 256,
    layers: [{ name: 'Layer', visible: 'false', baseColor: null, tiles: [] }],
    settings: {},
  };
  await assert.rejects(ProjectSerializer.prepareProjectAsync(project), /Видимость слоя/);
});

test('async project preparation rechecks layer visibility after yielding to the event loop', async t => {
  const createProject = () => ({
    width: 513 * 256,
    height: 256,
    activeLayerIndex: 0,
    tileSize: 256,
    layers: [{
      name: 'Layer',
      visible: true,
      baseColor: null,
      tiles: Array.from({ length: 513 }, (_, tx) => ({
        tx,
        ty: 0,
        width: 256,
        height: 256,
        solidColor: [12, 34, 56, 255],
      })),
    }],
    settings: {},
  });

  await t.test('value changed during a batch yield', async () => {
    const project = createProject();
    await assert.rejects(ProjectSerializer.prepareProjectAsync(project, {
      onProgress(update) {
        if (update.completed === 512) project.layers[0].visible = 'false';
      },
    }), /Видимость слоя/);
  });

  await t.test('value changed by the final progress callback', async () => {
    const project = createProject();
    await assert.rejects(ProjectSerializer.prepareProjectAsync(project, {
      onProgress(update) {
        if (update.value === 1) project.layers[0].visible = null;
      },
    }), /Видимость слоя/);
  });
});

test('prepared project rechecks layer visibility before writing any bytes', async () => {
  const project = {
    width: 1,
    height: 1,
    activeLayerIndex: 0,
    tileSize: 256,
    layers: [{ name: 'Layer', visible: true, baseColor: null, tiles: [] }],
    settings: {},
  };
  const prepared = ProjectSerializer.prepareProject(project);
  project.layers[0].visible = 'false';

  const writes = [];
  const writer = ProjectOutputWriter.createFileWriter({
    write(chunk) { writes.push(chunk); },
    close() {},
  });
  await assert.rejects(ProjectSerializer.writeProject(writer, prepared, {
    async encodeTile() { throw new Error('No tile should be encoded.'); },
  }), /Видимость слоя/);
  assert.equal(writes.length, 0, 'A prepared project mutated after validation must be rejected before the header is written.');
  await writer.abort();
});

test('async project preparation reports validation progress and produces a prepared project', async () => {
  const tileCount = 1200;
  const progress = [];
  const project = {
    width: tileCount * 256,
    height: 256,
    activeLayerIndex: 0,
    tileSize: 256,
    layers: [{
      name: 'Layer',
      visible: true,
      baseColor: null,
      tiles: Array.from({ length: tileCount }, (_, tx) => ({
        tx,
        ty: 0,
        width: 256,
        height: 256,
        solidColor: [12, 34, 56, 255],
      })),
    }],
    settings: { primary: [1, 2, 3, 255] },
  };
  const prepared = await ProjectSerializer.prepareProjectAsync(project, {
    signal: new AbortController().signal,
    onProgress(update) { progress.push(update); },
  });
  assert.ok(prepared && typeof prepared === 'object');
  assert.deepEqual(progress.map(update => update.completed), [0, 512, 1024, tileCount]);
  assert.ok(progress.every(update => update.total === tileCount));
  assert.ok(progress.every((update, index) => index === 0 || update.value >= progress[index - 1].value));

  const chunks = [];
  const writer = ProjectOutputWriter.createFileWriter({ write(chunk) { chunks.push(chunk); }, close() {} });
  const summary = await ProjectSerializer.writeProject(writer, prepared, {
    async encodeTile() { throw new Error('Solid-color tiles must not be PNG-encoded.'); },
  });
  assert.equal(summary.solidTileCount, tileCount);
  assert.equal(summary.encodedTileCount, 0);
  assert.ok(chunks.length > 1);
  await writer.close();
});

test('async project preparation yields to the event loop and honors cancellation during tile validation', async () => {
  const controller = new AbortController();
  const reason = Object.assign(new Error('user cancelled validation'), { name: 'AbortError', code: 'SAVE_CANCELLED' });
  let yieldedProgress = false;
  const tileCount = 1200;
  const project = {
    width: tileCount * 256,
    height: 256,
    activeLayerIndex: 0,
    tileSize: 256,
    layers: [{
      name: 'Layer',
      visible: true,
      baseColor: null,
      tiles: Array.from({ length: tileCount }, (_, tx) => ({
        tx,
        ty: 0,
        width: 256,
        height: 256,
        solidColor: [12, 34, 56, 255],
      })),
    }],
    settings: {},
  };
  await assert.rejects(ProjectSerializer.prepareProjectAsync(project, {
    signal: controller.signal,
    onProgress(update) {
      if (update.completed >= 512) {
        yieldedProgress = true;
        controller.abort(reason);
      }
    },
  }), error => error === reason);
  assert.equal(yieldedProgress, true);
});


test('serializer public entry points reject invalid writers, options and pre-aborted preparation', async () => {
  const project = {
    width: 1,
    height: 1,
    activeLayerIndex: 0,
    tileSize: 256,
    layers: [{ name: 'Layer', visible: true, baseColor: null, tiles: [] }],
    settings: {},
  };
  assert.throws(() => ProjectSerializer.prepareProject(null), TypeError);
  assert.throws(() => ProjectSerializer.prepareProject([]), TypeError);
  assert.throws(() => ProjectSerializer.prepareProject({
    ...project,
    settings: [],
  }), TypeError);

  const prepared = ProjectSerializer.prepareProject(project);
  const malformedWriter = { async write() {} };
  await assert.rejects(ProjectSerializer.writeProject(malformedWriter, project, {
    encodeTile: async () => new Blob(),
  }), TypeError);

  const writer = ProjectOutputWriter.createFileWriter({ write() {}, close() {}, abort() {} });
  await assert.rejects(ProjectSerializer.writeProject(writer, project, null), TypeError);
  await assert.rejects(ProjectSerializer.writeProject(writer, project, []), TypeError);
  await assert.rejects(ProjectSerializer.writeProject(writer, project, {
    onProgress() {},
  }), TypeError);
  await assert.rejects(ProjectSerializer.writeProject(writer, Object.freeze({}), {
    encodeTile: async () => new Blob(),
  }), TypeError);
  await assert.rejects(ProjectSerializer.prepareProjectAsync(project, []), TypeError);
  await assert.rejects(ProjectSerializer.prepareProjectAsync(project, {
    signal: { aborted: true },
  }), error => error?.name === 'AbortError' && error?.code === 'SAVE_CANCELLED');

  assert.ok(prepared && typeof prepared === 'object');
  await writer.abort();
});


test('PNG chunk framing and CRC are byte-identical in synchronous and cooperative paths', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const imageSource = fs.readFileSync(path.resolve(__dirname, '../../js/io/image.js'), 'utf8');
  const block = imageSource.match(/const PngStreamExport = \(\(\) => \{[\s\S]*?\n\}\)\(\);/);
  assert.ok(block, 'PngStreamExport IIFE must be available for its isolated codec regression test.');
  const instrumented = block[0].replace(
    'return { createPngEncoder, prepareFlattenedPng, writeFlattenedPng };',
    'return { createPngEncoder, prepareFlattenedPng, writeFlattenedPng, testHooks: { pngChunk, pngChunkAsync } };',
  );
  assert.notEqual(instrumented, block[0], 'The test hook must attach to the intended encoder closure.');
  const sandbox = vm.createContext({ DataView, TextEncoder, Uint8Array, Uint32Array });
  vm.runInContext(instrumented + String.fromCharCode(10) + 'globalThis.pngChunkTestHooks = PngStreamExport.testHooks;', sandbox);
  const codec = sandbox.pngChunkTestHooks;

  function referenceCrc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  for (const length of [0, 1, 8187, 8188, 8189, 16380, 32769]) {
    const backing = new Uint8Array(length + 5);
    for (let index = 0; index < length; index++) backing[index + 3] = (index * 37 + 11) & 255;
    const payload = backing.subarray(3, 3 + length);
    const original = new Uint8Array(payload);
    const synchronous = codec.pngChunk('IDAT', payload);
    let checkpoints = 0;
    const cooperative = await codec.pngChunkAsync('IDAT', payload, {
      checkpoint() {
        checkpoints++;
        return Promise.resolve();
      },
    });

    assert.deepEqual(Array.from(cooperative), Array.from(synchronous), 'all chunk bytes must match for payload length ' + length);
    assert.equal(synchronous.length, length + 12);
    const view = new DataView(synchronous.buffer, synchronous.byteOffset, synchronous.byteLength);
    assert.equal(view.getUint32(0, false), length);
    assert.equal(String.fromCharCode(...synchronous.subarray(4, 8)), 'IDAT');
    assert.deepEqual(Array.from(synchronous.subarray(8, 8 + length)), Array.from(original));
    assert.equal(
      view.getUint32(synchronous.length - 4, false),
      referenceCrc32(synchronous.subarray(4, 8 + length)),
      'CRC must cover the chunk type and payload',
    );
    assert.equal(checkpoints, Math.floor((length + 4) / 8192), 'CRC work must yield once per 8192 bytes');
    assert.deepEqual(Array.from(payload), Array.from(original), 'encoding must not mutate the source payload');
  }
});
