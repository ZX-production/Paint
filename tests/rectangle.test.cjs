'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class FakeCanvas {
  constructor(width = 1, height = 1) {
    this._width = width;
    this._height = height;
    this.data = new Uint8ClampedArray(width * height * 4);
    this.context = new FakeContext(this);
  }
  get width() { return this._width; }
  set width(value) {
    this._width = value;
    this.data = new Uint8ClampedArray(this._width * this._height * 4);
  }
  get height() { return this._height; }
  set height(value) {
    this._height = value;
    this.data = new Uint8ClampedArray(this._width * this._height * 4);
  }
  getContext(type) { return type === '2d' ? this.context : null; }
}

class FakeContext {
  constructor(canvas) {
    this.canvas = canvas;
    this.imageSmoothingEnabled = false;
    this.globalAlpha = 1;
    this.globalCompositeOperation = 'source-over';
  }
  setTransform() {}
  clearRect(x, y, width, height) {
    for (let py = Math.max(0, y); py < Math.min(this.canvas.height, y + height); py++) {
      for (let px = Math.max(0, x); px < Math.min(this.canvas.width, x + width); px++) {
        const index = (py * this.canvas.width + px) * 4;
        this.canvas.data.fill(0, index, index + 4);
      }
    }
  }
  putImageData(image, x, y) {
    for (let py = 0; py < image.height; py++) {
      for (let px = 0; px < image.width; px++) {
        const source = (py * image.width + px) * 4;
        const target = ((y + py) * this.canvas.width + x + px) * 4;
        this.canvas.data.set(image.data.subarray(source, source + 4), target);
      }
    }
  }
  getImageData(x, y, width, height) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let py = 0; py < height; py++) {
      for (let px = 0; px < width; px++) {
        const source = ((y + py) * this.canvas.width + x + px) * 4;
        const target = (py * width + px) * 4;
        data.set(this.canvas.data.subarray(source, source + 4), target);
      }
    }
    return { data, width, height };
  }
  drawImage(sourceCanvas, sx, sy, sw, sh, dx, dy, dw, dh) {
    assert.equal(sw, dw, 'test compositor expects 1:1 horizontal scaling');
    assert.equal(sh, dh, 'test compositor expects 1:1 vertical scaling');
    const source = sourceCanvas.getContext('2d').canvas.data;
    for (let py = 0; py < sh; py++) {
      for (let px = 0; px < sw; px++) {
        const si = ((sy + py) * sourceCanvas.width + sx + px) * 4;
        const di = ((dy + py) * this.canvas.width + dx + px) * 4;
        const sa = source[si + 3] / 255;
        const da = this.canvas.data[di + 3] / 255;
        if (sa === 0) continue;
        const outA = sa + da * (1 - sa);
        for (let channel = 0; channel < 3; channel++) {
          const value = outA === 0
            ? 0
            : (source[si + channel] * sa +
              this.canvas.data[di + channel] * da * (1 - sa)) / outA;
          this.canvas.data[di + channel] = Math.round(value);
        }
        this.canvas.data[di + 3] = Math.round(outA * 255);
      }
    }
  }
}

function loadRectangleTool() {
  const source = fs.readFileSync(path.join(__dirname, '../js/tools/rectangle.js'), 'utf8');
  const viewCanvas = {
    getBoundingClientRect: () => ({ left: 10, top: 20 }),
    addEventListener() {},
    setPointerCapture() {},
    releasePointerCapture() {},
  };
  const sandbox = {
    HISTORY_TILE_SIZE: 8,
    state: {
      canvasW: 24,
      canvasH: 16,
      view: { x: 0, y: 0, scale: 1 },
      selection: null,
    },
    viewCanvas,
    document: {
      body: {},
      activeElement: null,
      visibilityState: 'visible',
      addEventListener() {},
      getElementById() { return null; },
      createElement(tag) {
        assert.equal(tag, 'canvas');
        return new FakeCanvas();
      },
    },
    window: { addEventListener() {} },
    clamp: (value, min, max) => Math.min(max, Math.max(min, value)),
    snapGridPointToCanvas: point => point,
    console,
  };
  const apiSource = 'globalThis.__rectangleApi = { rectanglePointFromEvent, rectangleGeometry, rectangleShapeSamples, rectangleCandidateTiles, drawRectangleOnePixelContour, rectangleTileWouldChange };';
  vm.runInNewContext(source + '\n' + apiSource, sandbox, {
    filename: 'js/tools/rectangle.js',
    timeout: 1000,
  });
  return { api: sandbox.__rectangleApi, sandbox };
}

function fillCanvas(canvas, rgba) {
  for (let index = 0; index < canvas.data.length; index += 4) canvas.data.set(rgba, index);
}

function setPixel(canvas, x, y, rgba) {
  const index = (y * canvas.width + x) * 4;
  canvas.data.set(rgba, index);
}

test('a gesture cannot begin outside the document, but a captured drag clamps to its edge', () => {
  const { api } = loadRectangleTool();
  assert.equal(api.rectanglePointFromEvent({ clientX: 9, clientY: 25 }), null);
  assert.equal(api.rectanglePointFromEvent({ clientX: 34, clientY: 25 }), null);
  assert.deepEqual(
    { ...api.rectanglePointFromEvent({ clientX: 9, clientY: 25 }, true) },
    { x: 0, y: 5 },
  );
  assert.deepEqual(
    { ...api.rectanglePointFromEvent({ clientX: 110, clientY: 120 }, true) },
    { x: 23, y: 15 },
  );
});

test('horizontal, vertical and point gestures preserve their true zero dimensions', () => {
  const { api } = loadRectangleTool();
  assert.deepEqual(
    { ...api.rectangleGeometry({ x: 3, y: 7 }, { x: 18, y: 7 }, 180) },
    { x: 3, y: 7, w: 15, h: 0, degree: 0 },
  );
  assert.deepEqual(
    { ...api.rectangleGeometry({ x: 9, y: 2 }, { x: 9, y: 13 }, 90) },
    { x: 9, y: 2, w: 0, h: 11, degree: 0 },
  );
  assert.deepEqual(
    { ...api.rectangleGeometry({ x: 9, y: 2 }, { x: 9, y: 2 }, 360) },
    { x: 9, y: 2, w: 0, h: 0, degree: 0 },
  );
});

test('Shift keeps square proportions without turning a click into a 1x1 box', () => {
  const { api } = loadRectangleTool();
  assert.deepEqual(
    { ...api.rectangleGeometry({ x: 10, y: 10 }, { x: 10, y: 10 }, 0, true) },
    { x: 10, y: 10, w: 0, h: 0, degree: 0 },
  );
  const square = api.rectangleGeometry({ x: 10, y: 10 }, { x: 14, y: 17 }, 0, true);
  assert.equal(square.w, 7);
  assert.equal(square.h, 7);
  assert.equal(square.x, 10);
  assert.equal(square.y, 10);
});

test('one-pixel horizontal and vertical rasterization stays on a single pixel row or column', () => {
  const { api } = loadRectangleTool();
  const horizontal = [];
  api.drawRectangleOnePixelContour(
    { fillRect: (x, y) => horizontal.push([x, y]) },
    { x: 2.5, y: 5.5, w: 6, h: 0, degree: 0 },
  );
  assert.ok(horizontal.length > 0);
  assert.ok(horizontal.every(([, y]) => y === 5));

  const vertical = [];
  api.drawRectangleOnePixelContour(
    { fillRect: (x, y) => vertical.push([x, y]) },
    { x: 7.5, y: 3.5, w: 0, h: 6, degree: 0 },
  );
  assert.ok(vertical.length > 0);
  assert.ok(vertical.every(([x]) => x === 7));
});

test('arbitrarily thick contours enumerate only the clipped document tile region', () => {
  const { api, sandbox } = loadRectangleTool();
  const huge = Number.MAX_SAFE_INTEGER;
  const candidates = api.rectangleCandidateTiles(
    { x: 12, y: 7, w: 0, h: 5, degree: 0 },
    huge,
  );
  assert.equal(candidates.size, 6);
  assert.ok([...candidates.values()].every(tile => tile.roiW > 0 && tile.roiH > 0));

  sandbox.state.selection = { type: 'rect', x: 8, y: 0, w: 8, h: 16 };
  const clipped = api.rectangleCandidateTiles(
    { x: 12, y: 7, w: 0, h: 5, degree: 0 },
    huge,
  );
  assert.equal(clipped.size, 2);
  assert.ok([...clipped.values()].every(tile => tile.tx === 1));
});

test('no-op preflight skips identical and fully transparent source pixels', () => {
  const { api } = loadRectangleTool();
  const destination = new FakeCanvas(8, 8);
  const source = new FakeCanvas(8, 8);
  fillCanvas(destination, [40, 50, 60, 255]);
  fillCanvas(source, [0, 0, 0, 0]);
  const tile = { x: 0, y: 0, roiX: 2, roiY: 2, roiW: 2, roiH: 2 };

  for (let y = 2; y < 4; y++) {
    for (let x = 2; x < 4; x++) setPixel(source, x, y, [40, 50, 60, 255]);
  }
  assert.equal(api.rectangleTileWouldChange(destination.getContext('2d'), source, tile), false);

  fillCanvas(source, [0, 0, 0, 0]);
  assert.equal(api.rectangleTileWouldChange(destination.getContext('2d'), source, tile), false);

  for (let y = 2; y < 4; y++) {
    for (let x = 2; x < 4; x++) setPixel(source, x, y, [200, 10, 20, 255]);
  }
  assert.equal(api.rectangleTileWouldChange(destination.getContext('2d'), source, tile), true);
});

test('no-op preflight compares source-over output, including alpha blending', () => {
  const { api } = loadRectangleTool();
  const destination = new FakeCanvas(8, 8);
  const source = new FakeCanvas(8, 8);
  fillCanvas(destination, [40, 50, 60, 255]);
  fillCanvas(source, [0, 0, 0, 0]);
  for (let y = 1; y < 3; y++) {
    for (let x = 1; x < 3; x++) setPixel(source, x, y, [40, 50, 60, 90]);
  }
  const tile = { x: 0, y: 0, roiX: 1, roiY: 1, roiW: 2, roiH: 2 };
  assert.equal(api.rectangleTileWouldChange(destination.getContext('2d'), source, tile), false);

  fillCanvas(destination, [40, 50, 60, 0]);
  assert.equal(api.rectangleTileWouldChange(destination.getContext('2d'), source, tile), true);
});
