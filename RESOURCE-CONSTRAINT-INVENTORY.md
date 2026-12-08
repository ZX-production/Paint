# Resource-constraint inventory and audit baseline

**Repository:** ZX-production/Paint  
**Branch:** main  
**Audited revision:** b3cdf6cb5d97a637d64d54610450ec5f3b28b5be  
**Audit date:** 2026-12-08  
**Scope:** application JavaScript, HTML controls, document model, layer and history storage, raster import, project I/O, rendering caches, and automated tests.

This is the phase-1 baseline. It records current behavior; it does not itself remove or change runtime limits. The machine-readable inventory is in tests/resource-constraint-policy.json, enforced by tests/unit/resource-constraint-audit.test.js.

## Policy

A numeric bound is acceptable when it is a real data-format or platform constraint, a domain constraint (for example, an RGBA channel), or a bound on derived/temporary data with a correct fallback. A cache or scratch-buffer budget must change the implementation strategy, not delete user data.

The application must not introduce arbitrary upper bounds on logical canvas width or height, zoom, brush size, outline thickness, font size, layer count, Undo/Redo action count, or user-authored text/project size except where a real file-format or platform representation imposes a boundary.

Device-memory estimates are not proof that an operation is impossible. They may guide allocation strategy, streaming, chunk size, cache eviction, and warnings; they should not silently become application-level rejection thresholds.

## Executive summary

The core document model is sparse and tile-based. The current source does not show fixed upper bounds for logical canvas dimensions, zoom, brush size, outline thickness, font size, layer count, or history-step count. The layer list uses virtual scrolling, and a regression test retains more than 1,000 history actions.

There are current application-level bounds around raster and project import, a palette multiplier ceiling, and bounded image-header probing. These are known issues to carry into later implementation phases.

## A. User-visible limits or input boundaries

| Area | Current rule and source | Classification | Phase-1 decision |
|---|---|---|---|
| Raster import | MAX_RASTER_DIMENSION is 32,768. maxRasterPixels is calculated from an estimated device-memory budget. The import working set is estimated at 12% of reported memory, clamped to 32 MiB–2 GiB, with 8 bytes estimated per decoded pixel. | Artificial import rejection threshold. Applied by image opening and clipboard paths, before or during decode. | High-priority candidate for removal/replacement in phase 2. Prefer incremental decode/import and actual allocation failures over fixed application thresholds. |
| Project import | createProjectImportBudget limits tile-record count and total decoded pixels using the same adaptive memory estimate. js/io/project.js calls it while loading tiles and legacy layers. | Artificial project rejection threshold. A project written by the app can be refused by a later open on a device with a smaller estimated budget. | High-priority candidate for removal/replacement in phase 2. Keep streaming, validation, cancellation, and atomic document replacement. |
| Palette multiplier | multiplierInput has min=1 and max=32; controls.js clamps interactive input to 1–32; project settings are also clamped to 1–32 on load. | User-visible feature ceiling. Limits shades shown per palette row; does not limit document colors. | Remove the artificial upper bound in the palette implementation phase. Preserve virtualized palette rendering. |
| Font-family identifier | resolveFontFamily falls back to the default family for empty/invalid names and names longer than 256 characters. | Input-validation guard, not a font-size bound. | Review separately; retain only a justified validation/safety requirement. Font size itself has no fixed upper bound. |
| JPEG header probing | JPEG dimension detection reads at most the first 4 MiB before reporting that dimensions could not be determined. | Bounded parser look-ahead; may reject valid files with unusually large pre-image metadata. | Replace with incremental marker scanning, not a larger arbitrary prefix. |
| SVG header probing | SVG dimension detection reads at most the first 65,536 bytes to find the root element and dimensions. | Bounded parser look-ahead; can reject or mis-size files when the root element occurs later. | Replace with incremental, cancellation-aware parsing and explicit handling of unsupported SVG constructs. |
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
| Selection outline edge links | createMaskOutlineEdgeStore uses a Uint32Array link index and refuses growth beyond 0xffffffff entries. | Theoretical representation ceiling for one derived outline structure; review whether a wider/indexed representation is warranted. It is not a general selection-area cap. |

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

1. **High:** remove the 32,768-pixel side ceiling and adaptive raster pixel rejection budget, replacing them with incremental processing and real allocation/error handling.
2. **High:** remove adaptive project tile/decoded-pixel rejection budgets without weakening file integrity checks or atomic loading.
3. **Medium:** remove the 1–32 palette multiplier ceiling while retaining virtualized rendering.
4. **Medium:** replace fixed JPEG/SVG prefix probing with streaming/incremental parsing.
5. **Review:** decide whether the 256-character font-family identifier validation is necessary and document its rationale.
6. **Review:** assess the Uint32Array selection-outline edge-index ceiling and the 64-bit project-format length boundary.
7. **Reliability:** provide a storage fallback for history when OPFS is unavailable or quota-limited; never solve this by trimming Undo/Redo.
8. **Compatibility:** add a download-based save fallback for browsers without showSaveFilePicker(), if those browsers are in the support matrix.

## Phase-1 scope and non-goals

Phase 1 records and tests the baseline only. It does not remove current runtime limits, change the file format, or refactor the document model. Runtime changes belong in later implementation phases and must be accompanied by updated policy entries and regression tests.
