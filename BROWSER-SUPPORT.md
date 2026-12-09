# Desktop browser and input support

**Policy recorded:** 2026-12-09  
**Product type:** desktop browser application  
**Supported engine:** current stable Blink (Chromium)  
**Reference browser:** Google Chrome Stable for desktop  
**Input contract:** conventional physical keyboard and mouse

## Supported browser

Paint supports only the latest generally available stable desktop release of the Blink rendering engine (Chromium).

Google Chrome Stable is the canonical reference browser for implementation and automated verification. The browser version is resolved from the current Stable channel for CI runs; the version below is a dated reference snapshot, not a permanent version pin or a minimum-version guarantee.

| Engine | Reference browser | Stable version announced on 2026-12-08 | Official release information |
|---|---|---|---|
| Blink (Chromium) | Google Chrome desktop, Stable channel | 159.0.8154.58 (Linux); 159.0.8154.58/.59 (Windows/macOS) | [Chrome Releases — Stable Channel Update for Desktop, 2026-12-08](https://chromereleases.googleblog.com/2026/12/stable-channel-update-for-desktop_01009249016.html) |

Chrome 159 was promoted to the desktop Stable channel on 2026-12-08. Google notes that the rollout takes place over the coming days/weeks, so a machine may temporarily receive the update later than another. The table records the release announced by Google, not a requirement to hard-code that patch version.

### Version and channel policy

- The target is the newest generally available **Stable** desktop Blink/Chromium release at the time of a CI run.
- CI must install or resolve the current Chrome Stable release and record the actual browser version in its logs. Do not pin the project to the snapshot version in this document.
- Older Chrome/Chromium releases are not supported or separately tested. Do not add compatibility branches, polyfills, or fallbacks solely for older versions.
- Beta, Dev, Canary, Extended Stable, Chromium snapshots, and experimental builds are not supported targets.
- Firefox/Gecko and Safari/WebKit are not supported targets. Their behavior must not constrain implementation choices or be required for release validation.
- Google Chrome Stable is the certified reference host. Other Chromium-derived browsers may share Blink, but browser-vendor-specific integrations and packaging are not independently certified.
- Do not use user-agent sniffing or version-number conditionals. Prefer standards-based APIs and feature detection where an optional capability genuinely may be unavailable in the supported Stable environment.
- The application does not need to reject an older browser at runtime. The absence of an older-version support commitment means that older versions are not validated and must not drive additional compatibility code.

## Supported operating environment

The supported use case is a desktop or laptop computer running a current desktop build of Blink/Chromium. Mobile browsers, mobile operating systems, tablet layouts, and mobile-specific interaction patterns are outside the product scope.

The application is intended for one ordinary user operating the interface with a conventional physical keyboard and mouse. The contract does not require a touchscreen, pen, stylus, pressure/tilt sensor, game controller, motion controller, voice interface, or another alternative input device.

## Keyboard and mouse interaction contract

### Keyboard

The ordinary keyboard workflow includes text entry, Tab/Shift+Tab navigation, arrow keys, Enter, Space, Escape, modifier keys, and the application's documented shortcuts.

The shortcut baseline is:

| Shortcut | Operation |
|---|---|
| Ctrl+S / Cmd+S | Save the canvas as PNG |
| Ctrl+Shift+S / Cmd+Shift+S | Save the editable project |
| Ctrl+Z / Cmd+Z | Undo |
| Ctrl+Shift+Z / Cmd+Shift+Z | Redo |
| Ctrl+A / Cmd+A | Select the entire canvas |
| Ctrl+Shift+X / Cmd+Shift+X | Crop the canvas to the selection |
| 1–7 | Select the corresponding tool in the toolbar: move/transform, rectangle selection, wand, fill, brush, rectangle, text |
| Enter | Apply the active field or confirm the focused action where applicable |
| Escape | Cancel or close the active operation/dialog where applicable |

Text fields must retain normal text-editing behavior; application shortcuts must not steal keystrokes while the user is editing a field. Keyboard focus, visible focus indication, semantic controls, accessible names, and status announcements remain part of the desktop workflow.

### Mouse

The mouse workflow includes:

- Left-button pointing, clicking, drawing, selecting, dragging, and activating controls.
- Right-button actions wherever the current interface assigns them, including secondary-color or tool operations and context-sensitive actions.
- Middle-button panning where implemented.
- The wheel for scrolling panels and zooming the canvas around the pointer location.
- Drag completion when the pointer leaves the canvas or the initiating button is released outside the original target.

The application uses Pointer Events as its unified event path for mouse input. Pointer capture, pointer identity, cancellation, mouse-button state, and reliable drag completion are required for ordinary mouse behavior. Retaining Pointer Events does **not** make touchscreens or pen devices supported.

The toolbar's tool identifier `stylus` refers to the application's brush tool; it does not imply support for a physical stylus or pressure-sensitive input.

### Explicitly out of scope

- Touchscreen input, touch gestures, and touch-specific layouts.
- Physical pens/styluses and pen-only properties such as pressure, tilt, twist, or barrel-button measurements.
- Gamepads, motion controllers, voice input, and alternative input peripherals.
- Browser engines other than Blink/Chromium and all non-current or pre-release browser versions.

## Functional regression baseline

The following scenarios define the minimum manual and automated regression baseline for the supported desktop workflow. They describe existing user-visible behavior to preserve during simplification; they do not add new product features.

| Area | Required scenario | Essential invariant |
|---|---|---|
| Startup and workspace | Open the application, initialize a new document, resize the browser window, and fit the canvas to the viewport. | The document and workspace initialize without uncaught errors; the canvas remains drawable and correctly sized. |
| Toolbar and tools | Activate toolbar actions with the mouse; select tools by clicking and by pressing 1–7. | The correct tool becomes active and the active state is reflected by the interface. |
| Brush and drawing | Draw with the left mouse button, move while held, release, and repeat near/outside the canvas boundary. | The stroke is committed once, the mouse state is recovered, and no stuck gesture remains. |
| Pointer lifecycle | Start a drag, move outside its original target, release the mouse outside, and exercise cancellation. | Pointer capture and mouse-button recovery complete or cancel the operation without leaving the document in a pending state. |
| Navigation and zoom | Pan with the middle mouse button, zoom with the wheel at different pointer locations, use the zoom field, and use Fit. | Panning and zooming work without changing document pixels; pointer-anchored zoom keeps the point under the cursor stable. |
| Selection | Create and modify rectangular selections; use Shift and modifier keys; select all; clear or cancel a selection. | Selection geometry, modifier behavior, and history remain correct. |
| Selection transforms | Lift, move, resize, and rotate a selection with the mouse; use keyboard modifiers and handles where available. | The selected pixels and document boundaries are preserved correctly; cancellation and commit are reliable. |
| Pixel tools | Exercise wand selection, fill, and color picking with the available mouse-button/modifier combinations. | Pixel results, alpha handling, and selection clipping are correct. |
| Rectangle tool | Draw a rectangle by dragging and constrain it to a square with Shift. | Preview and committed pixels agree; cancellation leaves no partial change. |
| Text | Create and edit text, type ordinary text, commit with Enter, cancel with Escape, and move/resize/rotate the text object. | Text remains editable until committed; IME/text entry is not intercepted by application shortcuts. |
| Palette | Edit RGBA/hex fields, select primary and secondary swatches with the mouse, swap colors, and navigate palette choices by keyboard. | Color values remain exact and primary/secondary mouse-button semantics are preserved. |
| Layers | Add, remove, merge visible layers, toggle visibility, select, rename, and reorder layers with the mouse and keyboard. | Layer order, visibility, names, active layer, and document pixels remain consistent. |
| Clipboard and paste | Copy, cut, and paste using the ordinary keyboard; confirm or cancel the paste workflow. | Clipboard operations preserve pixels, selection, and cancellation behavior. |
| History | Undo and redo drawing, selection, text, and layer operations using the toolbar and keyboard. | Both input routes produce the same history result; no user action is silently discarded. |
| Import and export | Import a raster image, export PNG, save a project, reopen it, and verify dimensions, layer structure, and pixels. | Import/save/open preserve document data and do not replace the current document with a partial result. |
| Save/load cancellation | Cancel native file-picker operations and long-running save/load progress operations. | Cancellation releases locks and temporary resources and leaves the document in a valid state. |
| Storage fallback | Verify OPFS-backed history when available and the in-memory history path when storage is unavailable or quota-limited. | Storage availability changes the implementation strategy, not the user's Undo/Redo history. |
| UI accessibility | Navigate controls and dialogs with the keyboard; verify focus restoration, labels, and status messages. | Essential actions remain reachable and understandable with the ordinary keyboard and mouse. |

### Regression acceptance rules

- Every essential operation remains available through the mouse, keyboard, or both, according to the existing interface.
- Real browser input actions are used for mouse/keyboard automation; synthetic DOM events must not substitute for the trusted-input scenarios.
- Preserve left/right/middle mouse-button semantics wherever implemented, the mouse wheel, keyboard shortcuts, editable-field behavior, and dialog cancellation.
- Preserve pointer capture, drag completion outside the canvas, cancellation, and recovery when the initiating mouse button is released.
- Preserve document integrity checks, atomic replacement, rollback, cancellation, complete Undo/Redo retention, and graceful handling of real browser allocation/storage failures.
- Do not add touch/pen/gamepad test matrices or cross-engine test matrices to the supported release gate.

## CI validation

The required GitHub Actions release gate validates the current stable desktop release of Google Chrome (Blink) only.

- The Blink Selenium smoke job runs six desktop scenarios on Linux from an isolated loopback HTTP origin using real WebDriver mouse and keyboard actions.
- The Chromium CDP browser job retains the full browser regression suite, including detailed drawing, pixel, compositing, project-I/O, and trusted mouse-input scenarios.
- The Windows job retains the real Chromium `file://` smoke check.
- The Chromium/V8 statement-coverage job and its per-module coverage ratchet remain required.
- Static analysis, unit tests, integration tests, and the feature-map check remain required across the configured Node.js/Windows/Linux checks.

Firefox/Gecko and Safari/WebKit jobs are not part of the CI matrix or required gate. They are not supported or release-tested browser targets.

## Previously completed desktop-only cleanup

The stylesheet and page markup no longer declare touch-action behavior, mobile tap-highlight styling, the mobile viewport meta hint, or virtual-keyboard inputmode hints. Number inputs use the standard `appearance: textfield` declaration without WebKit-only spinner overrides. These choices match the desktop keyboard-and-mouse product contract.

Pointer Events remain required for the mouse workflow, including capture and drag cancellation. Keyboard shortcuts, focus handling, semantic controls, accessible names, and status announcements remain required.

Stage 3 CSS cleanup is complete. Scrollbars use the standardized `scrollbar-width` and `scrollbar-color` properties supported by current Blink (Chrome 121+); redundant `::-webkit-scrollbar-*` rules have been removed ([Chrome documentation](https://developer.chrome.com/docs/css-ui/scrollbar-styling)). The progress indicators retain their Blink fill styling, while Gecko-only `::-moz-progress-bar` rules have been removed. Reduced-motion handling for the Blink progress fills remains in place.

## Stage 4 input handling simplification

The runtime gesture state is now mouse-specific and no longer stores or branches on `PointerEvent.pointerType`. Gesture identity and completion are tracked with `pointerId`, the initiating `button`, and the standard `buttons` mask. This removes redundant device-class negotiation without changing the supported input contract.

Pointer Events remain the single event path for mouse gestures. Keep pointer capture, pointer release, `pointercancel`, `lostpointercapture`, additional-button handling, and the window-level `mouseup` fallback: these are required for reliable mouse drag completion and cancellation outside the initiating element. The generated synthetic pointer-up events and test helpers continue to identify themselves as mouse events; trusted browser tests continue to verify that actual input is real mouse input.

The application tool identifier `stylus` continues to mean the ordinary brush tool. No physical pen, touch, pressure, tilt, or alternative input support is added.

## Stage 5 fallback and API simplification

Completed for the current stable Blink target:

- Removed compatibility branches for implicit `this` when `globalThis` is missing, Promise scheduling when `queueMicrotask` is missing, insecure `Math.random` for OPFS session identifiers, and `Date.now` when `performance.now` is unavailable. Session IDs use `crypto.randomUUID()` where available, with a cryptographically secure `crypto.getRandomValues()` UUID-v4 fallback.
- Use Blink's native `matchMedia` and `MediaQueryList.addEventListener` directly; removed the legacy `addListener` event path.
- Removed type-presence fallbacks for required Blink APIs (`Blob`, `DOMException`, `ClipboardItem`) and fixed-script-order application services that are guaranteed to be loaded before user actions.
- Removed the old-browser download capability probe from the Blob sink. The Blob download route itself remains available when `showSaveFilePicker` is unavailable in the current context.
- Kept genuine optional-capability handling: Clipboard API permissions, Local Font Access, File System Access picker availability, storage quota/OPFS access, and the OPFS-to-memory history path. Canvas allocation recovery and atomic project/document rollback also remain unchanged.
- The adaptive memory budget still uses `navigator.deviceMemory` as an optional hint with a conservative default. Changing that heuristic requires measurements on representative desktop systems; this stage does not alter it.

The supported input/browser policy is unchanged. No file format, import compatibility, undo history, memory recovery, save/cancel, or data-integrity behavior was intentionally removed.



## Stage 7: final support-contract regression guard (2026-12-09)

The unit suite now scans the complete application `js/` tree and guards the final browser/input boundary: no browser-identity sniffing, no legacy `MediaQueryList.addListener`, and no runtime classification by `PointerEvent.pointerType`. The only allowed `pointerType` metadata in application code is the literal `mouse` value used when synthesizing pointer-up completion events after a deferred selection transform; `pointerId`, capture/release, cancellation, and mouse-button masks remain the actual gesture lifecycle controls.

The same guard checks that the required workflow stays on current Chrome Stable for Blink smoke, retains Chromium/V8 coverage and its required gate, and does not add Firefox or Safari jobs. Standard scrollbar styling remains in CSS; the Blink-specific `::-webkit-progress-*` fill selectors are intentionally retained because they provide the supported Chrome progress-bar appearance. This is a regression guard, not an expansion of the supported browser or input matrix.
