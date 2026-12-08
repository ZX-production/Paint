# Resource-constraint inventory and audit baseline

**Repository:** ZX-production/Paint  
**Branch:** main  
**Audited revision:** b3cdf6cb5d97a637d64d54610450ec5f3b28b5be  
**Audit date:** 2026-12-08  
**Scope:** application JavaScript, HTML controls, document model, layer and history storage, raster import, project I/O, rendering caches, and automated tests.

This inventory records the phase-1 audit and the phase-2 through phase-4 implementations. The machine-readable policy is in tests/resource-constraint-policy.json, enforced by tests/unit/resource-constraint-audit.test.js.

## Policy

A numeric bound is acceptable when it is a real data-format or platform constraint, a domain constraint (for example, an RGBA channel), or a bound on derived/temporary data with a correct fallback. A cache or scratch-buffer budget must change the implementation strategy, not delete user data.

The application must not introduce arbitrary upper bounds on logical canvas width or height, zoom, brush size, outline thickness, font size, layer count, Undo/Redo action count, or user-authored text/project size except where a real file-format or platform representation imposes a boundary.

Device-memory estimates are not proof that an operation is impossible. They may guide allocation strategy, streaming, chunk size, cache eviction, and warnings; they should not silently become application-level rejection thresholds.

## Executive summary

The core document model is sparse and tile-based. The current source does not show fixed upper bounds for logical canvas dimensions, zoom, brush size, outline thickness, font size, layer count, or history-step count. The layer list uses virtual scrolling, and a regression test retains more than 1,000 history actions.

Phase 2 removed the application-level raster side/pixel budget, the adaptive project tile/pixel budget, and the palette multiplier ceiling. Phase 3 removed fixed JPEG/SVG prefix ceilings and the remaining font/outline implementation bounds. Phase 4 adds a Blob-download fallback for browsers without File System Access API while preserving direct streaming writes when the native picker exists.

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

## E. Known issues to carry into later phases

1. **Done (phase 2):** removed application-side raster side/pixel rejection budgets. Positive safe-integer validation, incremental tile import, cooperative yielding, cancellation, and graceful allocation-error handling remain.
2. **Done (phase 2):** removed adaptive project tile-record and aggregate decoded-pixel budgets. Incremental metadata parsing, tile validation, checksums, cancellation, cleanup, and atomic commit remain.
3. **Done (phase 2):** removed the palette multiplier ceiling; large ranges use exact shade arithmetic and virtualized/recentered horizontal rendering.
4. **Next:** replace fixed JPEG/SVG prefix probing with streaming/incremental parsing.
5. **Review:** decide whether the 256-character font-family identifier validation is necessary and document its rationale.
6. **Review:** assess the Uint32Array selection-outline edge-index ceiling and the 64-bit project-format length boundary.
7. **Done (phase 3):** verify quota-limited OPFS spill remains an in-memory fallback and never trims Undo/Redo. The existing storage-status path and exclusive-session safeguards remain.
8. **Done (phase 4):** both PNG and `.paint` saves fall back to a Blob-backed `<a download>` when `showSaveFilePicker()` is absent. Native File System Access API saves remain streamed directly to the chosen file. The fallback keeps chunks separate until Blob construction, releases buffered parts on abort/error, and starts the browser download only after successful finalization; it introduces no application-side file-size ceiling, but actual Blob allocation remains a browser/platform resource boundary.

## Phase 1, phase 2, phase 3 and phase 4

Phase 1 recorded the original constraints and established the executable audit policy. Phase 2 removed application-side raster/project import budgets and the palette multiplier ceiling. Phase 3 replaced bounded JPEG/SVG prefix probes with incremental parsing, removed the arbitrary font-family length check, widened selection-outline link indices, and expanded tests for real format/storage boundaries. Phase 4 added a Blob-backed download fallback for PNG and `.paint` output when the native save picker is unavailable, including abort cleanup and browser-download regression coverage. The native picker path remains the preferred streaming path; the fallback buffers Blob parts until finalization and is subject to real browser allocation limits. The unsigned 64-bit `.paint` length field is retained because it is a file-format representation limit, not a product cap. Chromium remains the current CI browser engine; the fallback is tested by disabling the native picker in Chromium before a future cross-engine matrix expansion.
