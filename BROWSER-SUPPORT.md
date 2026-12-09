# Browser and input support

## Supported environment

Paint targets a Windows 11 desktop PC with a conventional physical keyboard and mouse, running the latest generally available **Stable Blink/Chromium** release. Google Chrome Stable is the reference browser. The browser version is resolved at CI run time; no older release is supported or tested.

Firefox/Gecko, Safari/WebKit, pre-release channels, Extended Stable, non-Blink browsers, mobile browsers, and touch- or pen-based input are out of scope. The application does not need to reject unsupported browsers at run time. Do not add user-agent sniffing or compatibility code for unsupported browsers or older releases.

## Keyboard

| Shortcut | Action |
|---|---|
| Ctrl+S | Export the canvas as PNG |
| Ctrl+Shift+S | Save the editable `.paint` project |
| Ctrl+Z | Undo |
| Ctrl+Shift+Z | Redo |
| Ctrl+A | Select the entire canvas |
| Ctrl+Shift+X | Crop the canvas to the selection |
| 1–7 | Arrow/transform, rectangle selection, wand, fill, brush, rectangle, text |

Text inputs must keep their normal editing behavior; application shortcuts must not intercept text entry. Tab navigation, visible focus, semantic controls, accessible names, and status announcements are part of the supported desktop workflow. Enter and Escape confirm or cancel the focused/active operation where applicable.

## Mouse

The interface uses Pointer Events for mouse input. Left- and right-button actions, middle-button panning, wheel scrolling/zooming, pointer capture, cancellation, and release outside the initiating element retain their current behavior. Gesture completion is tracked by pointer identity and mouse-button state. Touch and pen input are not supported.

The internal tool ID `stylus` names the brush tool. It does not indicate support for a physical stylus.

## Optional browser capabilities

File System Access, OPFS, system clipboard writing, and Local Font Access are optional capabilities, not prerequisites for basic editing. Keep their genuine fallbacks; do not extend optional-capability handling into a general compatibility layer for unsupported browsers or older versions. See [RESOURCE-LIMITS.md](RESOURCE-LIMITS.md) for the behavior of each fallback.

## Verification

The required CI target is Windows 11 with the latest Stable Blink/Chromium build. GitHub's standard Windows 11 hosted runner is ARM64; CI runs the matching current Chrome for Testing Windows x64 build under Windows' x64 emulation. This is a runner implementation detail, not an additional browser or device support promise. The CI job verifies the Windows 11 OS build and records the browser and driver versions. See [TESTING.md](TESTING.md).
