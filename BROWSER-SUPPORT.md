# Desktop browser and input support

**Policy recorded:** 2026-12-09  
**Product type:** desktop browser application  
**Input contract:** conventional physical keyboard and mouse

## Supported browser engines

Paint targets the latest generally available stable desktop release of each engine family. The version numbers below are a dated reference snapshot, not permanent version pins or minimum-version guarantees. They must be refreshed when checking or changing the support baseline.

| Engine family | Reference browser | Stable version verified on 2026-12-09 | Official release information |
|---|---|---|---|
| Blink | Google Chrome / Chromium desktop | 159.0.8154.58 (Linux) and 159.0.8154.58/.59 (Windows/macOS) | [Chrome Releases — Stable Channel Update for Desktop, 2026-12-08](https://chromereleases.googleblog.com/2026/12/stable-channel-update-for-desktop_01009249016.html) |
| Gecko | Mozilla Firefox desktop | 162.0 (Release channel, 2026-12-08) | [Firefox 162.0 Release Notes](https://www.firefox.com/en-US/firefox/162.0/releasenotes/) |
| WebKit | Apple Safari desktop | 27.2 (released 2026-10-26) | [Safari 27.2 Release Notes](https://developer.apple.com/documentation/safari-release-notes/safari-27_2-release-notes) |

Chrome 159 was promoted from Early Stable to the desktop Stable channel on 2026-12-08; the rollout is staged over the coming days/weeks. Firefox 162.0 entered the Release channel on 2026-12-08. Safari 27.3 remains Beta, so Safari 27.2 is still the current stable WebKit reference.

### Version policy

- Compatibility work and automated validation target the latest generally available stable release, not a permanently pinned historical version.
- When a new stable release becomes generally available, refresh the test environment and verify the three engine families against that release.
- Beta, Developer, Nightly, Technology Preview, Extended Stable, and legacy browser channels are not required compatibility targets unless explicitly added by a later product decision.
- Older browser versions are not part of the support contract. Do not add legacy fallbacks solely for versions older than the current stable target.
- The snapshot above records what was verified on the policy date; it must not be presented as a guarantee that those exact patch versions remain current.

## Supported operating environment

The supported use case is a desktop/laptop computer running a current desktop build of the selected browser. Chrome/Chromium and Firefox desktop releases are the reference hosts for Blink and Gecko. Safari on macOS is the reference host for WebKit. Mobile browser builds, tablet layouts, and mobile operating systems are outside this product support contract.

The browser engine and its real host environment both matter. A generic WebKit automation build is useful for engine-level checks, but it does not by itself prove that the Safari application on macOS behaves identically. Safari-specific verification must run on a supported macOS host.

## Input devices and interaction

The only required input devices are:

- **Keyboard:** ordinary text entry, navigation between controls, modifier keys, Escape/Enter, and the application's documented keyboard shortcuts.
- **Mouse:** ordinary pointing, clicking, dragging, the available mouse buttons used by the interface, and the wheel for scrolling/zooming where provided.

The application uses the Pointer Events API as its unified event path for mouse input, including pointer capture and reliable completion/cancellation of drags. This API usage is required for the mouse workflow and must not be removed merely because the product does not target touch or pen input.

The following device-specific input modes are explicitly out of scope:

- touchscreens and finger gestures;
- pens, styluses, pressure, tilt, twist, and other pen-specific measurements;
- gamepads, motion controllers, voice input, and other alternative input peripherals.

An unsupported input mode is not a reason to remove normal mouse behavior from the shared event pipeline. Browser-native behavior that happens to exist on a device does not create an application-level support commitment.

## Preservation requirements during simplification

- Keep every essential operation reachable with the mouse and keyboard.
- Preserve the existing keyboard shortcuts and editable-field behavior.
- Preserve left/right/middle mouse-button semantics wherever the application currently uses them, plus mouse-wheel behavior.
- Preserve pointer capture, drag completion outside the canvas, cancellation, and recovery when the initiating mouse button is released.
- Preserve semantic HTML controls, visible keyboard focus, accessible names, and status announcements. These improve the ordinary desktop experience and must not be removed as supposed support for extra hardware.
- Do not introduce user-agent sniffing or version-specific branches when standard feature detection and standards-based behavior are sufficient.

## Cross-engine CI validation

The shared desktop smoke suite is implemented in `tests/cross-browser-smoke.cjs` and runs through the standards-based Selenium WebDriver protocol. CI exercises:

- current Chrome Stable on Linux for Blink;
- current Firefox Release on Linux for Gecko;
- the actual Safari 27.2 preinstalled on GitHub's standard Apple Silicon `macos-26` runner for WebKit, using Apple's native `safaridriver`; CI rejects any other Safari version before running the smoke scenarios ([current runner image software list](https://github.com/actions/runner-images/blob/main/images/macos/macos-26-arm64-Readme.md)).

The same six scenarios run in each browser: local application initialization, trusted mouse drawing and pointer drags, keyboard Undo/Redo and Select All, selection, layer Add/Remove, PNG file import/export, project save/open, cancellation of the native save picker, detection of OPFS versus the safe in-memory history fallback, and the Blob-download fallback when File System Access saving is unavailable.

The suite serves the static application from a temporary loopback HTTP origin (127.0.0.1), so all three engines execute the same scripts under a secure local origin without relying on browser-specific `file://` script policies. It still uses real WebDriver input actions; it does not dispatch synthetic pointer or keyboard events to stand in for user input. PNG and project files are imported through the native file input. Chrome and Firefox use WebDriver file selection; Safari assigns a real `File` to the same input via `DataTransfer` and dispatches its `change` event because native WebDriver file selection does not reliably trigger that handler there. Local fixtures are generated in a temporary directory and removed at process exit.

The existing Chromium CDP suite, Windows and Chromium `file://` tests, and V8 statement coverage remain in place. They continue to provide Chromium-specific coverage (including trusted low-level mouse events and detailed pixel/compositing regressions) that is not duplicated in the shared suite. A passing cross-browser job certifies the current browser versions actually printed in its log; it does not permanently pin the support policy to a single version number.

## Phase 2 (completed): desktop-only style cleanup

The stylesheet and page markup no longer declare touch-action behavior, mobile tap-highlight styling, the mobile viewport meta hint, or virtual-keyboard inputmode hints. Standard `user-select`, `appearance`, and `backdrop-filter` declarations are used for the current Blink, Gecko, and WebKit target releases. Number inputs use the standard `appearance: textfield` declaration without WebKit-only spinner overrides; any increment/decrement controls shown by a browser remain native and usable with the mouse and keyboard.

The application keeps Pointer Events as the mouse event pipeline, including capture and drag cancellation. This cleanup does not remove mouse-button or wheel behavior, keyboard shortcuts, keyboard focus, or semantic/accessibility support.

Blink/WebKit scrollbar pseudo-elements remain because they provide the intentionally customized scrollbar appearance; the same scroll containers also declare standard `scrollbar-width` and `scrollbar-color` for Gecko. Progress indicators retain Blink/WebKit fill styling and now have matching Gecko fill styling. These are targeted presentation hooks for the supported current engines, not fallbacks for obsolete browser versions.
