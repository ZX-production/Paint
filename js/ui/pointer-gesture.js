'use strict';

(function attachPointerGesture(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) Object.defineProperty(root, 'PointerGesture', {
    configurable: true, enumerable: true, value: api, writable: false,
  });
})(globalThis, function createPointerGestureApi() {
  const BUTTON_MASKS = Object.freeze([1, 4, 2, 8, 16]);

  function buttonMask(button, fallback = 0) {
    return Number.isInteger(button) && button >= 0 && button < BUTTON_MASKS.length
      ? BUTTON_MASKS[button]
      : fallback;
  }

  function matchesPointer(gesture, event, options = {}) {
    if (!gesture || !event) return false;
    const pointerId = gesture.pointerId ?? gesture.pid;
    if (pointerId === undefined) return options.requirePointerId !== true || event.pointerId === undefined;
    return event.pointerId === pointerId ||
      (options.allowMissingPointerId === true && event.pointerId === undefined);
  }

  function isButtonMaskReleased(gesture, event) {
    if (!gesture || !event) return false;
    const mask = Number.isSafeInteger(gesture.buttonMask)
      ? gesture.buttonMask
      : buttonMask(gesture.button);
    return mask > 0 && typeof event.buttons === 'number' && (event.buttons & mask) === 0;
  }

  function isButtonReleased(gesture, event) {
    return !!gesture && !!event &&
      (event.button === gesture.button || isButtonMaskReleased(gesture, event));
  }

  function createEventListenerScope() {
    let active = true;
    const removers = [];
    const listen = (target, type, listener, options = undefined) => {
      if (!active) return false;
      if (!target || typeof target.addEventListener !== 'function' ||
          typeof target.removeEventListener !== 'function' || typeof listener !== 'function') {
        throw new TypeError('Gesture listeners require an EventTarget and a callback.');
      }
      target.addEventListener(type, listener, options);
      let attached = true;
      const remove = () => {
        if (!attached) return false;
        attached = false;
        target.removeEventListener(type, listener, options);
        return true;
      };
      removers.push(remove);
      return remove;
    };
    const dispose = () => {
      if (!active) return false;
      active = false;
      for (let index = removers.length - 1; index >= 0; index--) removers[index]();
      removers.length = 0;
      return true;
    };
    return Object.freeze({ listen, dispose });
  }

  function listenPointerGestureLifecycle(scope, targets, handlers, options = {}) {
    if (!scope || typeof scope.listen !== 'function' ||
        !targets?.window || !targets?.document) {
      throw new TypeError('Pointer gesture lifecycle requires a listener scope, window and document targets.');
    }
    for (const name of ['move', 'up', 'cancel', 'blur', 'visibilityChange']) {
      if (typeof handlers?.[name] !== 'function') {
        throw new TypeError(`Pointer gesture lifecycle is missing its ${name} handler.`);
      }
    }
    if (handlers.mouseUp !== undefined && typeof handlers.mouseUp !== 'function') {
      throw new TypeError('Pointer gesture mouseup handler must be a function.');
    }
    const registrations = [
      [targets.window, 'pointermove', handlers.move],
      [targets.window, 'pointerup', handlers.up],
    ];
    const mouseUpRegistration = handlers.mouseUp
      ? [targets.window, 'mouseup', handlers.mouseUp, options.mouseUpCapture === true]
      : null;
    if (options.mouseUpBeforePointerCancel && mouseUpRegistration) registrations.push(mouseUpRegistration);
    registrations.push([targets.window, 'pointercancel', handlers.cancel]);
    if (!options.mouseUpBeforePointerCancel && mouseUpRegistration) registrations.push(mouseUpRegistration);
    registrations.push(
      [targets.window, 'blur', handlers.blur],
      [targets.document, 'visibilitychange', handlers.visibilityChange],
    );
    try {
      for (const [target, type, listener, listenerOptions] of registrations) {
        scope.listen(target, type, listener, listenerOptions);
      }
    } catch (error) {
      scope.dispose();
      throw error;
    }
    return scope;
  }

  return Object.freeze({
    buttonMask, matchesPointer, isButtonMaskReleased, isButtonReleased,
    createEventListenerScope, listenPointerGestureLifecycle,
  });
});
