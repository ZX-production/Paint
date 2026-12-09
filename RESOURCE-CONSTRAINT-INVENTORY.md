# Resource-constraint inventory

**Repository:** ZX-production/Paint  
**Audited application-source commit:** `e523d5ee6c24078d699e24939fc6a5f6f88703c7`  
**Audit date:** 2026-12-09  
**Scope:** application JavaScript and HTML, document/layer/history storage, raster import, project I/O, rendering caches, and the resource-policy tests.

This is the maintainer-facing inventory of real limits and implementation budgets. Browser/input policy is in [BROWSER-SUPPORT.md](BROWSER-SUPPORT.md); user-facing behavior and fallbacks are summarized in [RESOURCE-LIMITS.md](RESOURCE-LIMITS.md). The machine-readable register is [tests/resource-constraint-policy.json](tests/resource-constraint-policy.json), enforced by [tests/unit/resource-constraint-audit.test.js](tests/unit/resource-constraint-audit.test.js).

The commit identifies the application source revision audited; later documentation or test-only commits do not silently advance that audit reference. Advance it when resource-sensitive application code or the registered boundaries change.

## Policy

Accept a numeric bound only when it represents a data format, platform/API boundary, domain constraint, or temporary/rebuildable data budget with a safe fallback. Cache and scratch-buffer limits must change the implementation strategy, not discard user data.

Do not add arbitrary upper bounds to logical canvas dimensions, zoom, brush size, outline thickness, font size, layer count, Undo/Redo action count, or user-authored text/project size. Device-memory estimates may guide streaming, allocation strategy, chunking, cache eviction, and warnings; they must not silently reject otherwise valid user data.

The audited source revision includes the Stage 1 shared mask compositor and PNG CRC helpers, the corrected shared synchronous/cooperative text-layout worker, and the Stage 3 reuse of row-major project-tile ordering. The project tile list is a derived cache invalidated by structural tile changes; it retains no additional pixel payload and does not change file contents. No resource budget or user-data ceiling was added.

## A. User-visible limits and input boundaries

| Area | Current behavior | Classification |
|---|---|---|
| Raster import | No application-defined file-size, side-length, or total-pixel ceiling. Positive safe-integer dimensions; sparse tile import, cancellation, cooperative yields, and partial-result cleanup. | Real decoder/Canvas allocation limits remain platform constraints. |
| Project import | No adaptive tile-count or decoded-pixel budget. Metadata is parsed incrementally; tiles, byte ranges, duplicate keys, and checksums are validated before atomic document replacement. | Platform allocation failures remain possible; partial documents are never committed. |
| Palette multiplier | Positive safe integer; shade count is `2 × multiplier − 1`. Swatches are virtualized in a bounded/recentered scroll window. | Safe arithmetic and a temporary UI window, not a fixed maximum multiplier. |
| Font family | Empty names and control characters are rejected; there is no arbitrary character-count ceiling. | Input sanitation, not a font-size or text-length limit. |
| JPEG/SVG probing | Incremental parsing uses 64 KiB temporary reads; JPEG marker lengths and SVG markup tokens are validated as the scan advances. | No fixed total prefix/look-ahead ceiling. |
| Hex color | `maxlength=7` permits optional `#` plus six RGB hex digits; alpha is a separate field. | Color syntax. |
| RGBA channels | Integer channels are 0–255. | 8-bit channel domain. |
| Rectangle corner | Integer angle is 0–360 degrees. | Geometric domain. |
| Dimensions and pixel tools | Canvas dimensions are positive safe integers; brush size, rectangle thickness, grid step, and text size are positive integers. | Domain/arithmetic validity; no arbitrary upper cap. |
| Zoom | Positive scale with a finite resulting transform; no fixed percentage cap. | Floating-point transform validity. |

Relevant source areas: `js/document/resource-limits.js`, `js/io/image.js`, `js/io/project.js`, `js/io/project-serializer.js`, `js/ui/palette.js`, `js/tools/font-catalog.js`, `js/tools/text.js`, and `js/ui/canvas-interaction.js`.

## B. Representation and platform boundaries

| Boundary | Current behavior | Meaning |
|---|---|---|
| JavaScript integers | Document dimensions and coordinates use safe-integer validation. | Precision boundary, not a fixed canvas-size setting. |
| Canvas allocation | `newCanvas` retries once after releasing transient caches, then reports allocation failure without replacing the document. | Native browser/device resource limit. |
| Canvas long arguments | `toCanvasLong` validates signed 32-bit values passed to Canvas APIs; document coordinates use a separate safe-integer path. | API argument representation, not a global document cap. |
| Project metadata length | SFP6 stores the metadata length in an unsigned 64-bit field (`MAX_UINT64`). | File-format boundary. |
| Selection-outline links | Successor indices use `Float64Array` and safe-integer capacity checks. | Derived scratch storage; actual typed-array allocation remains platform-limited. |

## C. Temporary and rebuildable budgets

| Budget | Current strategy | Why it is not a user-data cap |
|---|---|---|
| History resident memory | 64 MiB default; with `navigator.deviceMemory`, 16 MiB per reported GiB clamped to 32–256 MiB. Older payloads spill to OPFS in 16 MiB batches. | No history-step trimming. If OPFS fails, pixel data stays in RAM. |
| Composite viewport cache | LRU: 64 MiB / 1,024 tiles; visible tiles are pinned during composition. | Rebuilt from layer data; only derived off-screen entries are evicted. |
| Dense selection masks | Dense storage up to 8 MiB; larger masks use sparse tiles. | Representation switch, not a selection-area rejection threshold. |
| Pixel transfer buffers | Device/heap-informed 4–64 MiB budget selects contiguous versus tiled/segmented work. | Changes processing strategy, not total operation size. |
| Layer compositing | 8 Mi-pixel source-buffer threshold selects a chunked path. | Temporary source-buffer strategy. |
| PNG output | Row work is segmented above 1 MiB; output chunks are streamed in 1 MiB blocks; filter selection samples at most seven tiles. | Bounds working memory; every output row/pixel is still encoded. |
| Header parsing | JPEG/SVG scans use 64 KiB reads and continue until the relevant structure is found or invalid. | Temporary I/O chunk, not a total input-prefix cap. |
| Text caches | LRU/count and text-length thresholds limit retained measurement/layout entries. Long input is processed without caching or truncation. | Cache retention only. |
| PixelCore caches | Tile, tile-match, and clip-state caches have finite/adaptive entry counts (including an 8–128 tile range). | Derived data can be recomputed. |
| History indexes | Range-bucket and tile-recipient caches have bounded structures. | Index size, not history length. |
| Layer-list scrolling | Physical scroll content is capped at 8,000,000 CSS pixels and recentered; rows and logical position are virtualized. | Browser scroll-window workaround, not a layer-count cap. |
| Pending render rectangles | More than 16 pending base dirty rectangles trigger a full redraw. | Work is coalesced; updates are not dropped. |
| Cooperative work | Pixel/text tasks yield after short time slices (typically 6–8 ms). | Responsiveness, not a maximum operation duration. |

## D. Regression evidence

| Invariant | Automated coverage |
|---|---|
| No fixed application-side canvas-dimension ceiling beyond safe-integer validation. | `tests/unit/resource-limits.test.js` |
| Large logical dimensions and more than 512 layers remain representable. | `tests/unit/resource-limits.test.js` |
| Undo/Redo retains more than 1,000 actions; OPFS spill restores payloads without trimming steps. | `tests/unit/history.test.js` |
| PNG encoding uses bounded working buffers and streamed output. | Browser project-I/O scenarios; `js/io/image.js` |
| Project save streams output; import validates structure/checksum before replacement. | `tests/unit/project-writer.test.js`, `tests/unit/project-serializer.test.js`, browser project-I/O scenarios |
| Layer rows are virtualized rather than rendered all at once. | `js/ui/layers-panel.js`, layer-management browser scenarios |
| Resource constants, HTML input bounds, dynamic max setters, and document-setting clamps are registered. | `tests/unit/resource-constraint-audit.test.js` |

## Open measurement

Before changing the adaptive history-memory heuristic, measure RAM use, OPFS spill frequency, undo latency, and large-document behavior on representative desktop systems. Keep complete in-session Undo/Redo history and the RAM fallback unless measurements justify a different safe strategy.
