# Resource-constraint inventory and audit baseline

**Repository:** ZX-production/Paint  
**Branch:** main  
**Audited application revision:** 4f6db9d2c0d37924f704d4757ef1b7cf596a8f9f  
**Audit date:** 2026-12-09  
**Scope:** application JavaScript, HTML controls, document model, layer and history storage, raster import, project I/O, rendering caches, and automated tests.

This inventory describes the application code at the audited revision above. The desktop browser and input contract is defined in BROWSER-SUPPORT.md. The machine-readable resource policy is in tests/resource-constraint-policy.json and is enforced by tests/unit/resource-constraint-audit.test.js. The Stage 6 update synchronizes audit metadata and operational documentation; it does not change application runtime code.

## Supported product baseline

The product target is a desktop application operated by one person with a conventional physical keyboard and mouse. The only supported browser engine is the latest generally available stable desktop Blink/Chromium release, with Google Chrome Stable as the reference browser. The dated version snapshot, release-channel policy, input-device scope, and explicit non-goals are maintained in BROWSER-SUPPORT.md.

The support contract and CI now target the same engine: Blink/Chromium. Required browser automation, `file://` smoke checks, and V8 statement coverage use current Chrome Stable/Chromium. Firefox/Gecko and Safari/WebKit are outside the product support and release-validation scope.

The supported input contract is keyboard and mouse. Pointer Events are retained as the standard event path for mouse interaction; they are not, by themselves, a requirement to support touchscreens, pens, or styluses. Device-specific touch, pen/stylus pressure or tilt, gamepad, motion, and voice input are outside the product scope. Preserve keyboard operation, ordinary mouse buttons and wheel behavior, focus handling, semantic controls, and accessible names/status information; these are part of the desktop interaction contract.

## Policy

A numeric bound is acceptable when it is a real data-format or platform constraint, a domain constraint (for example, an RGBA channel), or a bound on derived/temporary data with a correct fallback. A cache or scratch-buffer budget must change the implementation strategy, not delete user data.

The application must not introduce arbitrary upper bounds on logical canvas width or height, zoom, brush size, outline thickness, font size, layer count, Undo/Redo action count, or user-authored text/project size except where a real file-format or platform representation imposes a boundary.

Device-memory estimates are not proof that an operation is impossible. They may guide allocation strategy, streaming, chunk size, cache eviction, and warnings; they should not silently become application-level rejection thresholds.

## Executive summary

The core document model is sparse and tile-based. The current source does not show fixed upper bounds for logical canvas dimensions, zoom, brush size, outline thickness, font size, layer count, or history-step count. The layer list uses virtual scrolling, and regression coverage retains more than 1,000 history actions.

The resource-limit work already implemented in phases 2–4 removed application-level raster and project import budgets, the palette multiplier ceiling, fixed JPEG/SVG prefix ceilings, the arbitrary font-family length check, and the 32-bit selection-outline index ceiling. The current save path streams directly to the native picker when available and uses a Blob-download fallback when it is not.

The checked-in Chromium/V8 statement-coverage ratchet baseline remains 18,314 of 21,162 statements (86.5%) across 29 application modules (generated 2026-12-07). This is the comparison baseline, not a result to refresh automatically. The successful Stage 6 CI run for documentation commit `0f77e4c1e76cc1051aef15aefd072be9e63c7a2b` ([run 48292344791](https://github.com/ZX-production/Paint/actions/runs/48292344791)) measured 18,866 of 21,813 statements (86.5%) across 29 application modules. The ratchet also measured 86.5% against the 86.5% baseline; all 29 baseline modules were compared, with zero new and zero missing modules. CI checks syntax, static analysis, feature maps, unit/integration behavior, Chrome Stable/Blink interaction scenarios, Windows Chromium `file://` behavior, and Chromium/V8 statement coverage. Non-Blink engines are not release-validation targets.

## A. User-visible limits or input boundaries

| Area | Current rule and source | Classification | Phase-1 decision |
|---|---|---|---|
| Raster import | No application-defined maximum side length or total pixel budget. Dimensions must be positive safe integers; pixels are copied into sparse layer tiles with cancellation checks and cooperative yields. Browser decoder/Canvas allocation limits remain platform constraints. | Product-level cap removed in phase 2; positive safe-integer validation and real allocation failures retained. | **Done in phase 2.** No image is silently scaled down or rejected because of estimated `deviceMemory`. |
| Project import | No adaptive tile-record or aggregate decoded-pixel budget. Metadata parsing remains incremental; each tile is validated and decoded sequentially; checksums, byte ranges, duplicate-key checks, cancellation, staged cleanup, and atomic document replacement remain enforced. | Product-level cap removed in phase 2; actual memory/Canvas allocation remains a platform constraint. | **Done in phase 2.** Do not reintroduce device-memory estimates as file rejection rules. |
| Palette multiplier | Positive safe-integer multiplier with safe `2 × multiplier − 1` shade indexing. Visible swatches are virtualized in a bounded/recentered horizontal scroll window; shade arithmetic uses exact integer operations. Project settings preserve supported safe values. | Product-level cap removed in phase 2; representational safety and a temporary DOM/scroll window retained. | **Done in phase 2.** No fixed maximum shade count. |
| Font-family identifier | resolveFontFamily trims names and falls back only for empty names or control characters; there is no arbitrary character-count ceiling. | Syntax/safety validation, not a font-size bound. | **Done in phase 3.** Font size remains uncapped; family names are preserved. |
| JPEG header probing | Incremental marker scanner reads 64 KiB temporary chunks, validates each marker segment length, skips APP/metadata segments by their declared lengths, and stops at SOF/SOS/EOI or malformed input. No fixed total look-ahead or prefix size. | Temporary I/O buffer only; no application-side file prefix ceiling. | **Done in phase 3.** Cancellation is checked between reads. |
| SVG header probing | Incremental XML markup scanner reads 64 KiB chunks until it finds the SVG start tag; skips comments, processing instructions, CDATA and declarations, and parses the complete root tag even when it spans chunks. No fixed prefix ceiling. | Temporary read buffer and the currently scanned XML token/root tag only. | **Done in phase 3.** Cancellation is checked between reads. |
| Hex color text | phexInput has maxlength=7, for the #RRGGBB/RRGGBB format. Alpha is edited separately. | Format constraint, not a document or color-depth cap. | Keep unless accepted color syntax changes. |
| RGBA channels | Color controls accept integer values 0–255. Sensitivity compares channels in the same 0–255 range. | Domain constraint of 8-bit RGBA and the current sensitivity model. | Keep; not an arbitrary size limit. |
| Rectangle corner | Corner degree is 0–360. | Geometric domain constraint. | Keep. |
| Positive dimensions and pixel tools | Canvas dimensions must be positive safe integers; brush size and rectangle thickness are positive integers; grid step is a positive integer; text size must be positive. | Domain/arithmetic validity. | Keep lower-bound and integer-validity checks. Do not add fixed upper bounds. |
| Zoom | Zoom must be positive and the resulting transform must remain finite. No fixed percentage minimum or maximum was found. | Floating-point/transform validity. | Keep finite-value checks; do not add percentage caps. |

Relevant paths:
- Raster: js/document/resource-limits.js, js/io/image.js, js/io/clipboard.js.
- Project loading: js/document/resource-limits.js, js/io/project.js, js/io/project-serializer.js.
- Palette: index.html, js/ui/controls.js, js/ui/palette.js, js/io/project.js.
- Fonts: js/tools/font-catalog.js, js/tools/text.js, js/ui/tool-options.js.
- Zoom: js/ui/canvas-interaction.js, js/ui/controls.js.

## B. Technical representation and platform boundaries

| Boundary | Current behavior | Classification |
|---|---|---|
| JavaScript safe integers | Document dimensions and coordinates are validated for safe-integer arithmetic. | Fundamental precision boundary; not a fixed canvas-size setting. |
| Browser Canvas dimensions/allocation | Native canvas allocation can fail due to browser/device limits. newCanvas retries once after releasing transient caches, then reports allocation failure. | Real platform/resource boundary. Keep graceful failure and document rollback. |
| Canvas long arguments | toCanvasLong validates signed 32-bit values passed to Canvas APIs. Document coordinates use a separate safe-integer path. | API argument representation boundary, not a global document-dimension cap. |
| Project file length | The current writer uses an unsigned 64-bit file-length representation (MAX_UINT64). | File-format representation boundary. |
| Selection outline edge links | Linked-list successor indices use Float64Array, which exactly represents positive integer indices through Number.MAX_SAFE_INTEGER. Capacity growth is checked for safe-integer arithmetic; actual typed-array/browser allocation failures remain platform limits. | Derived outline scratch storage, not a selection-area cap. | **Done in phase 3.** No 32-bit link-index ceiling. |

## C. Resource budgets that select an implementation strategy

These limits apply to temporary or reconstructible data. Their fallback behavior is what makes them acceptable.

| Budget / threshold | Current behavior | Data-loss assessment |
|---|---|---|
| History resident memory | Default 64 MiB; with navigator.deviceMemory, 16 MiB per reported GiB clamped to 32–256 MiB. Older pixel payloads spill to OPFS in 16 MiB batches. | No history-step trimming. The complete Undo/Redo sequence remains in the session. If OPFS is unavailable or quota-limited, history stays in RAM; this increases memory risk but does not intentionally drop actions. |
| Composite viewport cache | LRU budget of 64 MiB and 1,024 tiles; visible tiles are pinned for composition. | Cache entries are derived from layer data and can be rebuilt. No document pixels are discarded. |
| Dense selection masks | Dense representation is used up to 8 MiB; larger masks use sparse tile storage. The threshold exists in both pixel-core.js and selection-mask.js. | Representation switch, not a selection-size rejection threshold. |
| Pixel transfer buffers | A device/heap-informed 4–64 MiB budget decides whether to use a contiguous pixel buffer. | Chooses contiguous versus tiled/segmented work; it is not intended to cap the total operation. |
| Layer compositing buffers | LAYER_DRAW_SOURCE_BUFFER_MAX_PIXELS is 8 Mi pixels; related patch/source thresholds select a chunked path. | Temporary source-buffer strategy, not a layer/document size cap. Preserve the chunked fallback. |
| PNG output buffers | Row working data is segmented above 1 MiB; output chunks are streamed in 1 MiB blocks. Filter selection samples at most seven tiles. | Bounded working set and compression heuristic. The PNG stream still contains all output rows/pixels. |
| JPEG/SVG header scanning | `IMAGE_HEADER_SCAN_BUFFER_BYTES` is 64 KiB per read. Marker segments and XML tokens are advanced incrementally until dimensions are found or the file structure is invalid. | Temporary I/O buffer only; no fixed total prefix ceiling. |
| Text measurement/layout caches | LRU/count and text-length thresholds bound retained cache entries. Text fragments above the measurement-cache threshold are measured without caching; long layout inputs are not meant to be truncated. | Cache retention only. User text must remain complete. |
| PixelCore tile caches | Tile, tile-match, and clip-state caches have finite entry counts (including adaptive 8–128 tile caching). | Recomputed derived data; not a pixel or selection limit. |
| History indexes | Range bucket and tile-recipient caches have bounded structures. | Index/cache optimization, not history length. |
| Layer-list physical scrolling | Physical list content height is capped at 8,000,000 CSS pixels and recentered; a separate logical scroll position tracks the full list. Rows are virtualized. | No fixed layer-count ceiling is intended. The physical scroll window is a browser-layout workaround. |
| Pending render rectangles | More than 16 pending base dirty rectangles trigger a full redraw. | Work is coalesced; updates are not dropped. |
| Cooperative work slices | Pixel and text tasks yield after small time budgets (typically 6–8 ms). | Responsiveness mechanism, not a maximum operation duration or data-size cap. |

## D. Baseline behaviors already covered by tests

| Invariant | Existing automated coverage |
|---|---|
| Logical canvas dimensions have no fixed app-side maximum, apart from positive safe-integer validation. | tests/unit/resource-limits.test.js |
| The project serializer accepts a logical canvas larger than one million pixels per side. | tests/unit/resource-limits.test.js |
| The project serializer accepts more than 512 layers. | tests/unit/resource-limits.test.js |
| Undo/Redo retains more than 1,000 actions without trimming. | tests/unit/history.test.js |
| History pixel payloads can spill to OPFS and restore lazily without removing steps. | tests/unit/history.test.js |
| PNG export uses bounded working buffers and streamed output. | Browser project-I/O scenarios and the PNG stream implementation in js/io/image.js. |
| Project save writes a stream and project import validates structure/checksum before replacing the current document. | tests/unit/project-writer.test.js, tests/unit/project-serializer.test.js, and browser project-I/O scenarios. |
| Large layer lists do not require one DOM row per layer. | Virtualized rendering in js/ui/layers-panel.js; layer-management browser scenarios. |

The full CI workflow runs syntax/static checks, unit tests, Canvas/file-protocol/OPFS integration tests, Chromium scenarios, Windows file-protocol smoke tests, and statement-coverage checks.

## E. Known issues and follow-up work

1. **Blink-only CI implemented.** The required CI gate uses current Chrome Stable for the six Selenium desktop smoke scenarios on a loopback HTTP origin. The separate Chromium CDP suite, Windows Chromium `file://` smoke, and V8 coverage remain in place. Firefox and Safari runners and their version gates have been removed from the required workflow.
2. **Desktop-only input simplification completed on 2026-12-09.** Mobile/touch declarations and mobile-only HTML hints are absent; standard `user-select`, `appearance`, and `backdrop-filter` properties are used. Number inputs retain standard `appearance: textfield` without WebKit-only spinner overrides. Scrollbars use standardized properties supported by Blink, while custom Blink progress-fill styling remains. Keep Pointer Events as the mouse event pipeline.
3. **History memory-budget simplification needs measurements.** The history resident-memory budget consults navigator.deviceMemory when that API is available and otherwise uses a fallback. Before replacing this heuristic with a single desktop budget, compare RAM use, OPFS spill frequency, undo latency, and large-document behavior on representative desktop systems.
4. **Do not weaken the existing document-safety invariants during cleanup.** Preserve atomic project replacement, integrity checks, cancellation, staged cleanup, rollback, full Undo/Redo retention, and graceful handling of real browser allocation failures.

## Completed resource-limit work

- **Phase 2:** removed application-level raster side/pixel rejection budgets, adaptive project tile/pixel import budgets, and the palette multiplier ceiling. Positive safe-integer validation, incremental import, cancellation, yielding, and graceful allocation-error handling remain.
- **Phase 3:** replaced fixed JPEG/SVG prefix probing with incremental parsing; removed the arbitrary font-family length check; changed selection-outline successor indices to exact safe-integer Float64 storage; and added tests for real format/storage boundaries.
- **Phase 4:** added the Blob-backed download fallback for PNG and .paint output when the native save picker is absent. Native picker saves remain streamed; fallback chunks are released on abort/error, and the browser download begins only after successful finalization.

## Stage 1 and 2 support/CI baseline

Stage 1 records the desktop-only interaction scope, Blink-only browser target, Chrome Stable reference snapshot, and keyboard/mouse regression baseline. Stage 2 aligns the required CI matrix with that policy: the shared Selenium smoke job now runs Chrome Stable only, while deeper Chromium CDP scenarios, Windows `file://` smoke, and V8 coverage remain required. Firefox and Safari jobs are no longer part of the release gate.

## Phase 2 desktop-only style cleanup (2026-12-09)

Completed for the ordinary desktop keyboard-and-mouse product contract:

- Removed the WebKit number-stepper pseudo-element overrides. Numeric inputs now use the standard `appearance: textfield` declaration, leaving any native increment/decrement affordance under browser control.
- Kept the standard `user-select`, `appearance`, and `backdrop-filter` declarations; mobile viewport and virtual-keyboard hints, `touch-action`, and tap-highlight styling remain absent.
- Kept Pointer Events for mouse input, including capture and drag cancellation.
- Retained the existing scrollbar and progress styling during this stage; Stage 3 later removes redundant WebKit scrollbar pseudo-elements and the Gecko progress-fill selector while preserving standard Blink scrollbar properties and Blink progress styling.

`tests/unit/styles.test.js` guards the absence of mobile-only hints and number-stepper overrides, verifies the standardized scrollbar properties for Blink, and ensures the Gecko-only progress selector is absent.


## Stage 3: Blink-only CSS cleanup (2026-12-09)

Completed after the Blink-only CI baseline was established:

- Kept the standard `scrollbar-width: thin` and `scrollbar-color` declarations on the toolbar, palette, layer list, and font panel. These properties are supported by current Chrome Stable (Chrome 121+) and provide the active scrollbar styling ([Chrome documentation](https://developer.chrome.com/docs/css-ui/scrollbar-styling)).
- Removed the redundant `::-webkit-scrollbar-*` rules. Current Blink ignores those pseudo-elements when non-default standard scrollbar properties are applied, so they did not contribute to the rendered scrollbar styling.
- Removed Gecko-only `::-moz-progress-bar` selectors from the save and document-load progress indicators and from their reduced-motion selector groups.
- Preserved Blink progress-fill styling and its reduced-motion transition handling. No Pointer Events, standard control appearance, document behavior, or other UI layout rules were changed.

`tests/unit/styles.test.js` verifies the standardized scrollbar declarations, Blink progress-fill styling, and the absence of Gecko-only progress selectors and redundant WebKit scrollbar pseudo-elements. The browser-side `keyboard focus scrollbars and reduced-motion styles remain accessible` scenario checks computed `scrollbar-width` and `scrollbar-color` instead of dimensions from the removed WebKit pseudo-elements.

## Phase 3 (completed): shared selection-mask storage operations

The sparse/dense selection-mask storage primitives now have one implementation in `js/document/selection-mask.js`. `js/pixel-core.js` reuses the same tile-key and tile-dimension helpers, membership checks, packed range writes, and dense/sparse range/span mutators instead of carrying a second copy. PixelCore retains its flood-fill traversal, source-tile cache, and cooperative-yield strategy.

The shared membership and mutation helpers preserve the existing representation distinction: PixelCore treats a raw typed array as packed bits, while the selection-mask API treats a raw typed array as one byte per pixel. Wrapped masks continue to use their explicit `packed` flag. Regression coverage checks both conventions and verifies that PixelCore range/span writes still produce the expected mask.

## Stage 4: mouse-only Pointer Events state (2026-12-09)

Completed for the keyboard-and-ordinary-mouse product contract:

- Removed runtime `PointerEvent.pointerType` branching and duplicated pointer-type fields from canvas gestures, rectangle drawing, viewport drags, sensitivity drags, panning, palette navigation, and mouse auxiliary-button handling.
- Kept `pointerId` to associate move/up/cancel/lost-capture events with the gesture that initiated them. Pointer capture and release, `pointercancel`, and `lostpointercapture` are unchanged.
- Kept `button` and `buttons` masks to preserve left/right/middle/auxiliary button semantics and to detect release of the initiating button when another button remains held. The window-level `mouseup` recovery path remains.
- Kept the synthetic event helper's explicit mouse marker and extended its unit test to verify that pointer identity is retained. Trusted Chromium input scenarios continue to assert real mouse pointer events and exercise multi-button release behavior.
- Retained `stylus` as the application-internal identifier for the brush tool; it does not represent a physical stylus input mode.

No mouse interaction was replaced with legacy mouse-only handlers, and no document, rendering, storage, history, or keyboard behavior was changed.

## Stage 5: required Blink APIs and genuine fallbacks (2026-12-09)

Completed a source-level audit of runtime feature checks and fallback paths:

- Removed the old-browser `globalThis` to implicit-`this` wrapper fallback from the resource-limits, project-writer, and project-serializer modules.
- Removed the `queueMicrotask` to `Promise.resolve().then` scheduler fallback. OPFS session IDs now prefer `crypto.randomUUID()` and use a cryptographically secure UUID-v4 derived from `crypto.getRandomValues()` if the convenience method is unavailable; the `Math.random()` fallback was removed.
- Removed fallback branches for required Blink APIs: `performance.now`, `matchMedia`, `MediaQueryList.addEventListener`, `DOMException`, `Blob`, `ClipboardItem`, and the old `MediaQueryList.addListener` event API.
- Removed feature-existence checks around application services whose scripts are loaded unconditionally before user input. Runtime errors from those services are still caught and reported where resource recovery calls them.
- Removed the unsupported-download capability probe from the Blob sink. The Blob sink remains as a real fallback when the native save picker is unavailable or inaccessible.
- Retained optional/permission-sensitive paths: system clipboard write, Local Font Access, File System Access save picker, OPFS directory/estimate access, and memory-backed Undo/Redo when storage cannot be used. The history memory budget continues to use `navigator.deviceMemory` where exposed and a conservative default otherwise.

The project import/export format, internal clipboard, PNG streaming encoder, OPFS session locks, memory-history retention, allocation retry after cache release, save cancellation, atomic replacement, and rollback paths remain in place.



## Stage 6: final documentation and audit synchronization (2026-12-09)

Completed against the Stage 5 `main` revision recorded above:

- Aligned the inventory and machine-readable resource policy with the same audited application commit; this prevents the audit metadata from implying that the older pre-cleanup code is still current.
- Distinguished the checked-in coverage ratchet baseline from the latest successful CI measurement. The baseline remains unchanged; the latest measurement and the successful 29/29 module comparison are recorded separately.
- Reconciled the operational resource guide with the actual current Blink optional-capability paths: native save picker versus Blob-download fallback, system clipboard versus the in-app clipboard, optional Local Font Access, and OPFS spill versus memory-backed history.
- Rechecked that the audit policy continues to classify only representation, domain, temporary-buffer, cache, scheduling, and virtual-scroll bounds; it does not introduce new user-data ceilings.

No application runtime code, project format, user-visible editing behavior, or CI acceptance threshold was changed in this documentation stage.
