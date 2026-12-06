'use strict';

function createPointerEventInit(type, x, y, pointerId, button, modifiers = {}, currentButtons = 0) {
  const maskForButton = value => value === 0 ? 1 : value === 1 ? 4 : value === 2 ? 2 : value === 3 ? 8 : value === 4 ? 16 : 0;
  let buttons;
  if (Number.isInteger(modifiers.buttons)) buttons = modifiers.buttons;
  else if (type === 'pointerdown') buttons = currentButtons | maskForButton(button);
  else if (type === 'pointerup') buttons = currentButtons & ~maskForButton(button);
  else if (type === 'pointercancel') buttons = 0;
  else buttons = currentButtons;
  return {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    pointerId,
    pointerType: 'mouse',
    isPrimary: true,
    button: type === 'pointermove' ? -1 : button,
    buttons,
    shiftKey: !!modifiers.shiftKey,
    altKey: !!modifiers.altKey,
    ctrlKey: !!modifiers.ctrlKey,
    metaKey: !!modifiers.metaKey,
  };
}

module.exports = { createPointerEventInit };
