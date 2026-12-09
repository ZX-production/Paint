# Browser and input support

## Supported environment

Paint targets the latest generally available **Stable desktop Blink/Chromium** release. Google Chrome Stable is the reference browser. CI resolves `chrome-version: stable` at run time and records the installed version; this document does not pin a patch version or promise support for older releases.

Firefox/Gecko, Safari/WebKit, pre-release channels, Extended Stable, mobile browsers, and other Chromium-derived browsers are not certified targets. The application does not need to reject unsupported browsers at run time. Do not add user-agent sniffing or compatibility code for unsupported versions.

The product is a desktop/laptop application for one person using a conventional physical keyboard and mouse. Touch, pen/stylus input (including pressure and tilt), gamepads, motion controllers, voice input, and mobile-specific layouts are out of scope.

## Keyboard

| Shortcut | Action |
|---|---|
| Ctrl+S / Cmd+S | Export the canvas as PNG |
| Ctrl+Shift+S / Cmd+Shift+S | Save the editable `.paint` project |
| Ctrl+Z / Cmd+Z | Undo |
| Ctrl+Shift+Z / Cmd+Shift+Z | Redo |
| Ctrl+A / Cmd+A | Select the entire canvas |
| Ctrl+Shift+X / Cmd+Shift+X | Crop the canvas to the selection |
| 1–7 | Arrow/transform, rectangle selection, wand, fill, brush, rectangle, text |

Text inputs must keep their normal editing behavior; application shortcuts must not intercept text entry. Tab navigation, visible focus, semantic controls, accessible names, and status announcements are part of the supported desktop workflow. Enter and Escape confirm or cancel the focused/active operation where applicable.

## Mouse

The interface uses Pointer Events for mouse input. Left- and right-button actions, middle-button panning where available, wheel scrolling/zooming, pointer capture, cancellation, and release outside the initiating element must retain their current behavior. Gesture completion is tracked by pointer identity and mouse-button state; Pointer Events do not imply touch or pen support.

The internal tool ID `stylus` names the brush tool. It does not indicate support for a physical stylus.

## Optional browser capabilities

File System Access, OPFS, system clipboard writing, and Local Font Access are optional capabilities, not prerequisites for basic editing. Keep their genuine fallbacks; do not extend optional-capability handling into a general compatibility layer for unsupported browsers. See [RESOURCE-LIMITS.md](RESOURCE-LIMITS.md) for the behavior of each fallback.

## Verification

The required browser validation targets current Chrome Stable/Blink only. The test matrix and required CI jobs are documented in [TESTING.md](TESTING.md).
