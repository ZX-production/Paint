'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPointerEventInit } = require('../support/pointer-events');

test('synthetic mouse pointer events preserve pointer identity', () => {
  const down = createPointerEventInit('pointerdown', 5, 6, 42, 0);
  assert.equal(down.pointerId, 42);
  assert.equal(down.pointerType, 'mouse');
  assert.equal(down.isPrimary, true);
});

test('synthetic pointermove events use button -1 and preserve the held-button mask', () => {
  const move = createPointerEventInit('pointermove', 20, 30, 7, 0, {}, 1);
  assert.equal(move.button, -1);
  assert.equal(move.buttons, 1);
  assert.equal(move.clientX, 20);
  assert.equal(move.clientY, 30);
});

test('synthetic pointermove after a button transition uses button -1 and the new buttons mask', () => {
  const move = createPointerEventInit('pointermove', 40, 50, 8, 2, { buttons: 1 }, 3);
  assert.equal(move.button, -1);
  assert.equal(move.buttons, 1);
});

test('synthetic pointerdown and pointerup preserve the changed button and update the mask', () => {
  const down = createPointerEventInit('pointerdown', 1, 2, 9, 2, {}, 0);
  const up = createPointerEventInit('pointerup', 3, 4, 9, 2, {}, down.buttons);
  assert.equal(down.button, 2);
  assert.equal(down.buttons, 2);
  assert.equal(up.button, 2);
  assert.equal(up.buttons, 0);
});
