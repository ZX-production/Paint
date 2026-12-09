'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const PointerGesture = require('../../js/ui/pointer-gesture.js');

class FakeEventTarget {
  constructor(name) {
    this.name = name;
    this.added = [];
    this.removed = [];
  }

  addEventListener(type, listener, options = undefined) {
    this.added.push({ type, listener, options });
  }

  removeEventListener(type, listener, options = undefined) {
    this.removed.push({ type, listener, options });
  }
}

test('mouse buttons map to the standard buttons bit mask', () => {
  assert.deepEqual([0, 1, 2, 3, 4].map(button => PointerGesture.buttonMask(button)), [1, 4, 2, 8, 16]);
  assert.equal(PointerGesture.buttonMask(-1), 0);
  assert.equal(PointerGesture.buttonMask(5), 0);
  assert.equal(PointerGesture.buttonMask(5, 1), 1);
});

test('pointer matching keeps strict identity by default and supports missing metadata when requested', () => {
  const gesture = { pointerId: 17 };
  assert.equal(PointerGesture.matchesPointer(gesture, { pointerId: 17 }), true);
  assert.equal(PointerGesture.matchesPointer(gesture, { pointerId: 18 }), false);
  assert.equal(PointerGesture.matchesPointer(gesture, {}), false);
  assert.equal(PointerGesture.matchesPointer(gesture, {}, { allowMissingPointerId: true }), true);
  assert.equal(PointerGesture.matchesPointer({ pid: 3 }, { pointerId: 3 }), true);
  assert.equal(PointerGesture.matchesPointer({}, { pointerId: 99 }), true);
  assert.equal(PointerGesture.matchesPointer(
    { pointerId: undefined }, { pointerId: 99 }, { requirePointerId: true },
  ), false);
  assert.equal(PointerGesture.matchesPointer(
    { pointerId: undefined }, {}, { requirePointerId: true },
  ), true);
});

test('button release recognizes the initiating button and loss of its held-button mask', () => {
  const gesture = { button: 2, buttonMask: PointerGesture.buttonMask(2) };
  assert.equal(PointerGesture.isButtonMaskReleased(gesture, { buttons: 0 }), true);
  assert.equal(PointerGesture.isButtonMaskReleased(gesture, { buttons: 2 }), false);
  assert.equal(PointerGesture.isButtonReleased(gesture, { button: 2, buttons: 2 }), true);
  assert.equal(PointerGesture.isButtonReleased(gesture, { button: 0, buttons: 0 }), true);
  assert.equal(PointerGesture.isButtonReleased(gesture, { button: 0 }), false);
  assert.equal(PointerGesture.isButtonMaskReleased({ button: 8, buttonMask: 0 }, { buttons: 0 }), false);
});

test('event listener scope disposes listeners once in reverse registration order', () => {
  const target = new FakeEventTarget('target');
  const first = () => {};
  const second = () => {};
  const scope = PointerGesture.createEventListenerScope();

  scope.listen(target, 'pointermove', first);
  scope.listen(target, 'mouseup', second, true);
  assert.equal(scope.dispose(), true);
  assert.equal(scope.dispose(), false);
  assert.equal(target.added.length, 2);
  assert.deepEqual(target.removed.map(item => item.type), ['mouseup', 'pointermove']);
  assert.equal(target.removed[0].options, true);
  assert.equal(scope.listen(target, 'blur', () => {}), false);
});

test('pointer gesture lifecycle binds the shared event family with per-gesture mouseup capture', () => {
  const windowTarget = new FakeEventTarget('window');
  const documentTarget = new FakeEventTarget('document');
  const handlers = Object.fromEntries(
    ['move', 'up', 'mouseUp', 'cancel', 'blur', 'visibilityChange'].map(name => [name, () => {}]),
  );
  const scope = PointerGesture.createEventListenerScope();

  PointerGesture.listenPointerGestureLifecycle(scope, {
    window: windowTarget,
    document: documentTarget,
  }, handlers, { mouseUpCapture: true });

  assert.deepEqual(windowTarget.added.map(item => [item.type, item.options]), [
    ['pointermove', undefined],
    ['pointerup', undefined],
    ['pointercancel', undefined],
    ['mouseup', true],
    ['blur', undefined],
  ]);
  assert.deepEqual(documentTarget.added.map(item => [item.type, item.options]), [
    ['visibilitychange', undefined],
  ]);
  scope.dispose();
  assert.equal(windowTarget.removed.length, 5);
  assert.equal(documentTarget.removed.length, 1);
});

test('pointer gesture lifecycle preserves sensitivity slider mouseup registration order', () => {
  const windowTarget = new FakeEventTarget('window');
  const documentTarget = new FakeEventTarget('document');
  const handlers = Object.fromEntries(
    ['move', 'up', 'mouseUp', 'cancel', 'blur', 'visibilityChange'].map(name => [name, () => {}]),
  );
  const scope = PointerGesture.createEventListenerScope();

  PointerGesture.listenPointerGestureLifecycle(scope, {
    window: windowTarget,
    document: documentTarget,
  }, handlers, { mouseUpBeforePointerCancel: true });

  assert.deepEqual(windowTarget.added.map(item => item.type), [
    'pointermove', 'pointerup', 'mouseup', 'pointercancel', 'blur',
  ]);
  scope.dispose();
});
