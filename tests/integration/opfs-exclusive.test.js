'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { ChromiumSession } = require('../support/chromium');

const root = path.resolve(__dirname, '../..');

function listen(server) {
  return new Promise((resolve, reject) => {
    const onError = error => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve(server.address());
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(0, '127.0.0.1');
  });
}

function closeServer(server) {
  if (!server?.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
}

test('Chromium enforces exclusive File System Access writers on an actual OPFS file', {
  timeout: 60000,
}, async t => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline';",
    });
    response.end('<!doctype html><html><head><meta charset="utf-8"><title>OPFS writer test</title></head><body>Local OPFS integration test</body></html>');
  });

  let browser = null;
  let origin = null;
  try {
    const address = await listen(server);
    origin = `http://127.0.0.1:${address.port}`;

    browser = await ChromiumSession.launch(root, { width: 800, height: 600, deviceScaleFactor: 1 });
    // The OPFS test uses a dedicated loopback origin because the browser's
    // initial about:blank document has an opaque origin. The page is self-
    // contained and no external resources are requested.
    await browser.send('Network.setBlockedURLs', { urls: [] });
    const navigation = await browser.send('Page.navigate', { url: `${origin}/opfs-exclusive-test` }, 10000);
    if (/ERR_BLOCKED_BY_ADMINISTRATOR/i.test(navigation.errorText || '')) {
      t.skip('Chromium policy blocks loopback HTTP navigation in this environment, so an origin-backed OPFS test cannot run here.');
      return;
    }
    assert.equal(navigation.errorText || '', '');
    await browser.waitFor(`location.origin === ${JSON.stringify(origin)} && document.readyState === 'complete'`, 10000);

    const fileName = `paint-exclusive-${randomUUID()}.bin`;
    const result = await browser.evaluate(`(async () => {
      if (!navigator.storage?.getDirectory) {
        return { supported: false, reason: 'navigator.storage.getDirectory is unavailable.' };
      }

      const directory = await navigator.storage.getDirectory();
      const fileName = ${JSON.stringify(fileName)};
      let firstHandle = null;
      let secondHandle = null;
      let firstWriter = null;
      let secondWriter = null;
      let thirdWriter = null;
      let fourthWriter = null;
      let conflictName = null;
      let writerAcquiredAfterClose = false;
      let writerAcquiredAfterAbort = false;
      let bytesAfterAbort = [];
      let finalBytes = [];

      try {
        firstHandle = await directory.getFileHandle(fileName, { create: true });
        secondHandle = await directory.getFileHandle(fileName);
        firstWriter = await firstHandle.createWritable({ mode: 'exclusive' });
        await firstWriter.write(new Uint8Array([1, 2, 3]));

        try {
          secondWriter = await secondHandle.createWritable({ mode: 'exclusive' });
        } catch (error) {
          conflictName = error?.name || 'UnknownError';
        }

        if (secondWriter) {
          await secondWriter.abort();
          secondWriter = null;
        }

        await firstWriter.close();
        firstWriter = null;

        thirdWriter = await secondHandle.createWritable({ mode: 'exclusive' });
        writerAcquiredAfterClose = true;
        await thirdWriter.write(new Uint8Array([4, 5]));
        await thirdWriter.abort();
        thirdWriter = null;
        const fileAfterAbort = await secondHandle.getFile();
        bytesAfterAbort = Array.from(new Uint8Array(await fileAfterAbort.arrayBuffer()));

        fourthWriter = await firstHandle.createWritable({ mode: 'exclusive' });
        writerAcquiredAfterAbort = true;
        await fourthWriter.write(new Uint8Array([6, 7, 8, 9]));
        await fourthWriter.close();
        fourthWriter = null;

        const file = await secondHandle.getFile();
        finalBytes = Array.from(new Uint8Array(await file.arrayBuffer()));
      } finally {
        for (const writer of [secondWriter, thirdWriter, fourthWriter, firstWriter]) {
          if (writer) {
            try { await writer.abort(); } catch (_) {}
          }
        }
        try { await directory.removeEntry(fileName); } catch (_) {}
      }

      return {
        supported: true,
        conflictName,
        writerAcquiredAfterClose,
        writerAcquiredAfterAbort,
        bytesAfterAbort,
        finalBytes,
      };
    })()`);

    assert.equal(result.supported, true, result.reason || 'Chromium must expose the Origin Private File System.');
    assert.equal(result.conflictName, 'NoModificationAllowedError', 'A second exclusive writer for the same OPFS entry must be rejected by Chromium itself.');
    assert.equal(result.writerAcquiredAfterClose, true, 'Closing the first writer must release its exclusive lock.');
    assert.equal(result.writerAcquiredAfterAbort, true, 'Aborting the next writer must release its exclusive lock.');
    assert.deepEqual(result.bytesAfterAbort, [1, 2, 3], 'Aborting a write must preserve the last successfully closed contents.');
    assert.deepEqual(result.finalBytes, [6, 7, 8, 9], 'A new writer must be able to commit after the aborted writer releases its lock.');
  } finally {
    try { await browser?.close(); } finally { await closeServer(server); }
  }
});
