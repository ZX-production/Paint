# Карта покрытия функциональности Paint

Карта связывает пользовательские возможности и внутренние подсистемы с существующими модульными и интеграционными проверками. В списке браузерных сценариев приведены репрезентативные проверки; полный набор выполняется через `npm test`.

**Функциональных областей:** 18. **Привязанных браузерных сценариев:** 207. **Модулей браузерных сценариев:** 10. **Файлов тестов:** 25.

## Рисование кистью и обработка штрихов

Создание мазков, очередь ввода, альфа-канал, отмена и корректная фиксация штриха.

**Unit:** `tests/unit/pixel-core.test.js`, `tests/unit/history.test.js`
**Integration:** `tests/integration/browser.test.js`

**Проверяемые браузерные сценарии:**
- `tests/integration/browser/real-input.cases.js` — trusted Chromium mouse drag creates a real brush stroke and reports held-button state
- `tests/integration/browser/editing-tools.cases.js` — brush input modifies real Canvas pixels and keyboard undo/redo restore them
- `tests/integration/browser/editing-tools.cases.js` — brush preserves partial alpha and writes across tile boundaries
- `tests/integration/browser/editing-tools.cases.js` — batched brush processing drains a densely sampled input queue without losing its endpoint
- `tests/integration/browser/editing-tools.cases.js` — undo and redo stay aligned with restored pixels when history interface refresh throws
- `tests/integration/browser/editing-tools.cases.js` — keyboard brush activation shows its cursor at the last pointer position and keeps the native cursor until a position is known
- `tests/integration/browser/editing-tools.cases.js` — brush cursor uses a 2x2 checkerboard point below two screen pixels and exact geometry at and above the threshold

## Выделение, маски и трансформации

Создание и комбинирование выделений, перемещение, вращение, изменение размера и фиксация масок.

**Unit:** `tests/unit/pixel-core.test.js`, `tests/unit/history.test.js`, `tests/unit/selection-mask.test.js`
**Integration:** `tests/integration/browser.test.js`

**Проверяемые браузерные сценарии:**
- `tests/integration/browser/real-input.cases.js` — trusted Chromium mouse drag creates and commits a rectangular selection
- `tests/integration/browser/interface-rendering.cases.js` — selection replace, add, subtract, intersect and invert produce exact pixel sets
- `tests/integration/browser/editing-tools.cases.js` — lift, commit and crop retain exact pixels and are reversible
- `tests/integration/browser/editing-tools.cases.js` — arrow tool shows a hand only over an existing movable selection or floating object
- `tests/integration/browser/sparse-rendering.cases.js` — floating selection outline geometry is reused while translating and rotating the selection
- `tests/integration/browser/interface-rendering.cases.js` — rectangular selection keeps simple unions and edge-strip differences geometric and treats a zero-size intersect gesture as a no-op
- `tests/integration/browser/interface-rendering.cases.js` — dense and sparse selection mask counts remain exact through boolean edits, cloning and canvas resizing
- `tests/integration/browser/editing-tools.cases.js` — repeated select-all does not add duplicate history entries for full rectangles or masks
- `tests/integration/browser/editing-tools.cases.js` — undo and redo restore canvas-resize view compensation while preserving later zoom and pan
- `tests/integration/browser/editing-tools.cases.js` — undo and redo restore image-import canvas-centering compensation
- `tests/integration/browser/real-input.cases.js` — trusted Alt and right-Alt selection gestures preserve an empty selection and its redo branch
- `tests/integration/browser/interface-rendering.cases.js` — rectangular Subtract and Intersect without a base remain empty and preserve the redo branch
- `tests/integration/browser/interface-rendering.cases.js` — rectangular Add and Invert without a base create the incoming selection
- `tests/integration/browser/interface-rendering.cases.js` — rectangular selection resize rebases across zoom and keeps the flipped handle attached
- `tests/integration/browser/interface-rendering.cases.js` — rectangular selection resize applies the final pointerup coordinates without a pointermove
- `tests/integration/browser/interface-rendering.cases.js` — identical selection replacements and clipped resize no-ops preserve the redo branch
- `tests/integration/browser/interface-rendering.cases.js` — empty rectangle intersections and subtractions block all pixels and remain stable through history and resize
- `tests/integration/browser/interface-rendering.cases.js` — empty selections do not animate or show selection-bound handles and do not allow arrow-tool movement or painting
- `tests/integration/browser/interface-rendering.cases.js` — canvas resize handles remain interactive with an empty selection mask
- `tests/integration/browser/editing-tools.cases.js` — floating movement starts its transaction only after movement and ends when its initiating mouse button is released
- `tests/integration/browser/editing-tools.cases.js` — mask selection lift completes when its initiating mouse button is released while another button remains pressed
- `tests/integration/browser/real-input.cases.js` — rectangular selection finishes on mouseup of its initiating button while another mouse button remains held
- `tests/integration/browser/real-input.cases.js` — pending rectangular selection ends or cancels on mouseup of its initiating button outside the canvas
- `tests/integration/browser/real-input.cases.js` — degenerate rectangular selection drags preserve the base while an actual click still clears replace selection
- `tests/integration/browser/real-input.cases.js` — rectangular selection finishes when pointermove reports that its initiating mouse button is no longer held
- `tests/integration/browser/editing-tools.cases.js` — floating resize applies the final pointerup coordinates without an intermediate pointermove
- `tests/integration/browser/editing-tools.cases.js` — floating rotation applies the final pointerup coordinates without an intermediate pointermove
- `tests/integration/browser/editing-tools.cases.js` — floating resize applies the final coordinates when pointermove reports the initiating button released
- `tests/integration/browser/interface-rendering.cases.js` — selection marching ants remain visible while outline cache is being built
- `tests/integration/browser/accessibility.cases.js` — selection marching ants respect the system reduced-motion preference and resume when it is cleared
- `tests/integration/browser/interface-rendering.cases.js` — highly fragmented isolated-pixel selection outlines build without per-edge graph allocation
- `tests/integration/browser/pixel-processing.cases.js` — selection masks preserve packed byte boundaries and sparse tile-edge overrides
- `tests/integration/browser/pixel-processing.cases.js` — sparse selection rectangle intersection preserves full defaults, tile-grid pruning and partial byte spans
- `tests/integration/browser/pixel-processing.cases.js` — selection masks cover sparse linear ranges, dense row spans and majority rectangles across tile boundaries
- `tests/integration/browser/pixel-processing.cases.js` — sparse mask updates cover dense packed rows, full-document inversion, tile compression and both traversal strategies

## Прямоугольный инструмент и растеризация

Геометрия прямоугольников, ограничение координат холстом, квадратные пропорции, округлённые контуры и пропуск холостых пиксельных операций.

**Unit:** `tests/rectangle.test.cjs`
**Integration:** `tests/integration/browser.test.js`

**Проверяемые браузерные сценарии:**
- `tests/integration/browser/real-input.cases.js` — trusted Chromium mouse drag draws an undoable rectangle with the configured contour thickness

## Заливка, волшебная палочка и пиксельные операции

Flood fill, выбор связных областей, отмена длительных операций и точность пиксельных результатов.

**Unit:** `tests/unit/pixel-core.test.js`, `tests/unit/pixel-operations.test.js`
**Integration:** `tests/integration/browser.test.js`

**Проверяемые браузерные сценарии:**
- `tests/integration/browser/pixel-processing.cases.js` — fill and wand use cooperative main-thread processing without constructing a Worker
- `tests/integration/browser/pixel-processing.cases.js` — flood fill and sensitivity re-fill preserve masks cropped from a nonzero selection origin
- `tests/integration/browser/pixel-processing.cases.js` — large fill and wand yield, cancel atomically and recover on the main thread
- `tests/integration/browser/document-storage.cases.js` — large non-uniform connected regions preserve exact wand and fill results
- `tests/integration/browser/document-storage.cases.js` — color fill preserves partial alpha across full tiles, edge tiles, undo and redo
- `tests/integration/browser/editing-tools.cases.js` — sensitivity re-fills reuse one history entry for contiguous and tiled execution and undo or redo once
- `tests/integration/browser/editing-tools.cases.js` — cancelling a sensitivity checkpoint restores the original redo branch after an intervening history branch
- `tests/integration/browser/pixel-processing.cases.js` — sensitivity re-fill reads historical sparse tiles without materializing the layer canvas
- `tests/integration/browser/editing-tools.cases.js` — sensitivity slider exposes an accessible keyboard control with single-tolerance precision
- `tests/integration/browser/pixel-processing.cases.js` — wand always samples only the active layer and exposes no alternate source or color model
- `tests/integration/browser/pixel-processing.cases.js` — partial-alpha sensitivity re-fill composites over the historical tile instead of the previous fill
- `tests/integration/browser/pixel-processing.cases.js` — zero-alpha sensitivity re-fill restores the historical image and permits another re-fill
- `tests/integration/browser/pixel-processing.cases.js` — full-document sparse re-fill preserves the base color and only historical exception tiles
- `tests/integration/browser/pixel-processing.cases.js` — no-op fill leaves history untouched but retains a sensitivity-reapplicable operation
- `tests/integration/browser/pixel-processing.cases.js` — wand selection equality avoids duplicate history and promotes a no-op selection when sensitivity expands it
- `tests/integration/browser/pixel-processing.cases.js` — wand mask boolean operations process occupied tiles instead of the rectangle between distant selections
- `tests/integration/browser/pixel-processing.cases.js` — wand tile-based mask combination matches a pixel reference for dense and full-default sparse masks
- `tests/integration/browser/pixel-processing.cases.js` — two-level flood visits complete uniform LayerSurface tiles across a large document
- `tests/integration/browser/pixel-processing.cases.js` — two-level flood crosses non-uniform LayerSurface tiles only through connected matching boundary pixels
- `tests/integration/browser/pixel-processing.cases.js` — near-full implicit sparse flood masks preserve excluded pixels when applied to a layer
- `tests/integration/browser/pixel-processing.cases.js` — wand Subtract and Intersect without a base are no-ops while Add still creates a selection
- `tests/integration/browser/real-input.cases.js` — trusted Alt and Ctrl wand clicks keep empty-base Subtract and Intersect empty while Shift Add creates a mask
- `tests/integration/browser/pixel-processing.cases.js` — pixel-operation helpers preserve selection equality, wand algebra and image-region semantics
- `tests/integration/browser/pixel-processing.cases.js` — PixelCore dense, Canvas and sparse floods preserve exact clip, seed and application semantics
- `tests/integration/browser/pixel-processing.cases.js` — selection and wand helpers preserve dense, packed and sparse tile edge semantics
- `tests/integration/browser/pixel-processing.cases.js` — PixelCore mask primitives preserve dense packed and sparse storage boundaries

## Слои и история изменений

Добавление, удаление, видимость и объединение слоёв; undo/redo и корректность снимков истории.

**Unit:** `tests/unit/history.test.js`
**Integration:** `tests/integration/browser.test.js`

**Проверяемые браузерные сценарии:**
- `tests/integration/browser/editing-tools.cases.js` — undo and redo toolbar actions preserve unavailable history and consume active text only for valid actions
- `tests/integration/browser/editing-tools.cases.js` — undo and redo buttons track document recovery and saving locks and become available again
- `tests/integration/browser/interface-rendering.cases.js` — layer add, visibility toggle and keyboard activation update real layer state
- `tests/integration/browser/interface-rendering.cases.js` — merge-visible-layers composites visible pixels and preserves hidden layers
- `tests/integration/browser/editing-tools.cases.js` — mouse side buttons trigger undo and redo without starting drawing or browser navigation
- `tests/integration/browser/project-io.cases.js` — history snapshots share base-color maps and invalidate them when a surface base color changes
- `tests/integration/browser/document-storage.cases.js` — history range helpers validate tile keys, wide indexes, generations and empty-tile cache entries
- `tests/integration/browser/document-storage.cases.js` — history tile snapshots spill to OPFS and restore lazily without trimming undo steps
- `tests/integration/browser/document-storage.cases.js` — OPFS history storage removes abandoned spill files while preserving active tabs

## Текстовый инструмент

Создание и редактирование текстовых полей, перенос строк, сегментация Unicode, перемещение и растеризация.

**Unit:** `tests/unit/font-catalog.test.js`
**Integration:** `tests/integration/browser.test.js`

**Проверяемые браузерные сценарии:**
- `tests/integration/browser/editing-tools.cases.js` — text tool creates an editable field, rasterizes text to Canvas and supports undo/redo
- `tests/integration/browser/editing-tools.cases.js` — text rasterization preserves the selected color opacity with and without smoothing
- `tests/integration/browser/editing-tools.cases.js` — text rasterization skips pixel readback for smoothed text and rectangular selection clipping
- `tests/integration/browser/editing-tools.cases.js` — long unbroken text wraps without quadratic prefix measurement or splitting grapheme clusters
- `tests/integration/browser/editing-tools.cases.js` — non-breaking and narrow non-breaking spaces keep adjacent text together
- `tests/integration/browser/editing-tools.cases.js` — text fields preserve user zero-width spaces without an in-band empty-field sentinel
- `tests/integration/browser/editing-tools.cases.js` — empty text field caret is vertically centered and remains aligned when text appears or is cleared
- `tests/integration/browser/editing-tools.cases.js` — text editor uses plaintext-only editing and strips rich HTML while preserving multiline text
- `tests/integration/browser/editing-tools.cases.js` — native Intl.Segmenter keeps flags, modifiers, combining marks and joined emoji intact
- `tests/integration/browser/editing-tools.cases.js` — text wrapping reuses bounded width metrics and recent layouts by font, style and field width
- `tests/integration/browser/editing-tools.cases.js` — text wrapping reuses one cached Intl.Segmenter instance across grapheme operations
- `tests/integration/browser/real-input.cases.js` — trusted Chromium mouse drag moves a text field through real pointer input
- `tests/integration/browser/editing-tools.cases.js` — IME Enter confirms the active composition without committing the text field
- `tests/integration/browser/editing-tools.cases.js` — IME Escape dismisses the active composition without cancelling the text field
- `tests/integration/browser/editing-tools.cases.js` — large multiline text input grows to the Canvas layout height in one pass at every zoom level
- `tests/integration/browser/editing-tools.cases.js` — font family and face changes grow the text field to the updated Canvas layout
- `tests/integration/browser/editing-tools.cases.js` — text editor and Canvas use the same safely quoted CSS font-family value
- `tests/integration/browser/accessibility.cases.js` — text editor and resize handles expose descriptive multiline and keyboard accessibility semantics
- `tests/integration/browser/accessibility.cases.js` — text field resize handles support keyboard resizing moving rotation and returning focus to the editor
- `tests/integration/browser/editing-tools.cases.js` — text field keyboard geometry controls use coarse movement and preserve minimum dimensions
- `tests/integration/browser/editing-tools.cases.js` — text move ignores other-button release and Escape rolls back only the active geometry drag
- `tests/integration/browser/editing-tools.cases.js` — text preview rotates before fixed rectangular and mask selection clipping and matches rasterization
- `tests/integration/browser/editing-tools.cases.js` — text move resize and rotation rebase their pointer geometry when the canvas zoom changes mid-drag
- `tests/integration/browser/editing-tools.cases.js` — Shift drag inside a text field selects text instead of moving the field

## Палитра, панель инструментов и доступность интерфейса

Состояния инструментов, названия и роли элементов, клавиатурная активация, диалоги и элементы палитры.

**Unit:** `tests/unit/styles.test.js`
**Integration:** `tests/integration/browser.test.js`

**Проверяемые браузерные сценарии:**
- `tests/integration/browser/accessibility.cases.js` — toolbar commands and dynamically generated tool controls expose button names and states in the accessibility tree
- `tests/integration/browser/accessibility.cases.js` — palette swatches and layer controls expose named roles, selection and pressed states
- `tests/integration/browser/accessibility.cases.js` — palette uses one roving tab stop, retains accessible selection state and alpha previews without visual markers
- `tests/integration/browser/accessibility.cases.js` — palette numeric channels defer invalid values and normalize them when editing finishes
- `tests/integration/browser/accessibility.cases.js` — palette HEX input accepts strict RGB syntax without coercing invalid values or changing alpha
- `tests/integration/browser/accessibility.cases.js` — palette mouse interactions preserve active text editing focus content and history
- `tests/integration/browser/accessibility.cases.js` — fill and wand sensitivity controls explain channel comparison and wand selection modifiers
- `tests/integration/browser/accessibility.cases.js` — canvas setup dialog is correctly exposed and removed from the accessibility tree when closed
- `tests/integration/browser/interface-rendering.cases.js` — toolbar mouse and keyboard activation changes the actual application state
- `tests/integration/browser/editing-tools.cases.js` — tool controller synchronizes selected controls and blocks switches during locked document states
- `tests/integration/browser/editing-tools.cases.js` — sensitivity controls clamp adjustments and commit or cancel pointer drags cleanly
- `tests/integration/browser/accessibility.cases.js` — the currently selected toolbar tool is disabled, cannot be activated again and leaves other tools available
- `tests/integration/browser/interface-rendering.cases.js` — hovered buttons and clickable text use the exact #BFBFBF foreground color
- `tests/integration/browser/accessibility.cases.js` — palette multiplier has no product ceiling and keeps huge shade ranges virtualized

## Каталог системных шрифтов

Получение установленных шрифтов через актуальные API Chromium и корректное поведение при отказе в разрешении.

**Unit:** `tests/unit/font-catalog.test.js`
**Integration:** `tests/integration/browser.test.js`

**Проверяемые браузерные сценарии:**
- `tests/integration/browser/interface-rendering.cases.js` — font picker enumerates unique system families on direct user interaction
- `tests/integration/browser/interface-rendering.cases.js` — font picker degrades gracefully when local-font permission is denied
- `tests/integration/browser/accessibility.cases.js` — font picker exposes a connected combobox and listbox with selected options

## Холст, масштабирование и композиция

Отрисовка документа, масштабирование, композиция viewport, отображение сетки и привязка операций к её линиям.

**Unit:** `tests/unit/pixel-core.test.js`
**Integration:** `tests/integration/canvas-compat.test.js`, `tests/integration/browser.test.js`

**Проверяемые браузерные сценарии:**
- `tests/integration/browser/interface-rendering.cases.js` — application startup creates a real editable document and accessible toolbar
- `tests/integration/browser/interface-rendering.cases.js` — rotated floating layer previews composite visible tiles before transforming to prevent interior grid seams
- `tests/integration/browser/sparse-rendering.cases.js` — partial base redraw merges local changes and remains pixel-identical to a full viewport redraw
- `tests/integration/browser/interface-rendering.cases.js` — panning rebases incrementally after wheel zoom and zoom fit, and Escape preserves the current selection
- `tests/integration/browser/interface-rendering.cases.js` — middle-button pan applies the release position before ending while another mouse button remains held
- `tests/integration/browser/interface-rendering.cases.js` — canvas resize rebases its dimensions and origin when the viewport is zoomed mid-drag
- `tests/integration/browser/interface-rendering.cases.js` — panning switches to grabbing and restores the active tool cursor afterward
- `tests/integration/browser/interface-rendering.cases.js` — shared drag remains active when a secondary mouse button is released before the initiating button
- `tests/integration/browser/interface-rendering.cases.js` — shared drag ends on the initiating mouse button release while another button remains held
- `tests/integration/browser/interface-rendering.cases.js` — grid controls preserve an active text editor and its document history
- `tests/integration/browser/interface-rendering.cases.js` — rectangular grid selections preserve the exact outer canvas edges in every drag direction
- `tests/integration/browser/interface-rendering.cases.js` — brush cursor follows grid enablement and grid size changes without pointer movement
- `tests/integration/browser/interface-rendering.cases.js` — grid snapping applies to brush strokes, selections, floating moves, text placement, paste placement and crop bounds
- `tests/integration/browser/interface-rendering.cases.js` — grid snapping applies to color fill and wand seed coordinates
- `tests/integration/browser/interface-rendering.cases.js` — text field movement and resizing snap their geometry to the enabled grid
- `tests/integration/browser/interface-rendering.cases.js` — grid snapping keeps selection, floating resize and canvas resize bounds aligned
- `tests/integration/browser/interface-rendering.cases.js` — grid lines adapt their density at low zoom instead of disappearing
- `tests/integration/browser/interface-rendering.cases.js` — grid lines remain evenly spaced and crisp on the backing pixel grid at fractional zoom and HiDPI scale
- `tests/integration/browser/editing-tools.cases.js` — canvas resize applies the final pointerup coordinates without an intermediate pointermove
- `tests/integration/browser/sparse-rendering.cases.js` — offscreen base invalidations skip viewport redraw but flush stale composite tiles before later panning
- `tests/integration/browser/sparse-rendering.cases.js` — marching ants backing dimensions are derived from integer physical bounds at fractional DPR
- `tests/integration/browser/sparse-rendering.cases.js` — composite viewport build abandons and releases in-progress tiles when transient caches are cleared during allocation or drawing
- `tests/integration/browser/sparse-rendering.cases.js` — partial composite redraws evict least-recently-used offscreen tiles within a bounded cache

## Разрежённое хранение и большие документы

Тайловое хранение, большие координаты и маски, кеши, управление памятью и сложность операций.

**Unit:** `tests/unit/pixel-core.test.js`, `tests/unit/history.test.js`
**Integration:** `tests/integration/browser.test.js`

**Проверяемые браузерные сценарии:**
- `tests/integration/browser/document-storage.cases.js` — large uniform virtual surfaces keep constant-size base state and sparse transparent exceptions
- `tests/integration/browser/document-storage.cases.js` — large transparent documents and empty layers allocate no pixel tiles
- `tests/integration/browser/sparse-rendering.cases.js` — sparse surface rendering visits existing tiles instead of scanning a huge virtual grid
- `tests/integration/browser/sparse-rendering.cases.js` — large rectangular mask operations stay proportional to their perimeter and preserve exact counts

## Внутренний и системный буфер обмена

Копирование, вырезание и вставка выделений, PNG-представление и маршрутизация текстовой вставки.

**Unit:** `tests/unit/pixel-core.test.js`
**Integration:** `tests/integration/canvas-compat.test.js`, `tests/integration/browser.test.js`

**Проверяемые браузерные сценарии:**
- `tests/integration/browser/editing-tools.cases.js` — copy, paste and sparse-mask cut preserve exact pixels and release the temporary canvas
- `tests/integration/browser/editing-tools.cases.js` — clipboard image Blob decoding uses createImageBitmap without an HTML Image fallback
- `tests/integration/browser/editing-tools.cases.js` — document-level paste events restore the internal clipboard without a focused sink
- `tests/integration/browser/editing-tools.cases.js` — clipboard routing covers floating cuts, grid placement, HTML and plain data URLs, files and deferred image blobs

## Формат проекта, сохранение и открытие

Сериализация проекта SFP6 с CRC32, потоковая запись через File System Access API, Blob-download fallback для браузеров без системного picker, потоковый разбор метаданных и обратная совместимость с SFP1–SFP5.

**Unit:** `tests/unit/project-serializer.test.js`, `tests/unit/project-writer.test.js`, `tests/unit/resource-limits.test.js`
**Integration:** `tests/integration/browser.test.js`, `tests/integration/opfs-exclusive.test.js`

**Проверяемые браузерные сценарии:**
- `tests/integration/browser/project-io.cases.js` — project import rejects numerically unsafe dimensions and accepts more than 512 layers
- `tests/integration/browser/project-io.cases.js` — native project save and reopen preserve dimensions, layers, settings and actual pixels
- `tests/integration/browser/project-io.cases.js` — project export locks new edits until completion and releases the lock after errors
- `tests/integration/browser/project-io.cases.js` — legacy SFP1 and SFP2 projects are imported into sparse layer surfaces
- `tests/integration/browser/project-io.cases.js` — a malformed project is rejected without replacing the current document
- `tests/integration/browser/project-io.cases.js` — legacy project sensitivity percentages migrate to integer channel tolerance
- `tests/integration/browser/project-io.cases.js` — project save reports a clear error when neither a native picker nor browser download support is available
- `tests/integration/browser/project-io.cases.js` — project toolbar save opens the picker without committing an active layer rename
- `tests/integration/browser/project-io.cases.js` — canceling the project picker leaves an active layer rename uncommitted
- `tests/integration/browser/project-io.cases.js` — save picker security failures explain browser access restrictions for both formats
- `tests/integration/browser/project-io.cases.js` — project metadata parses each tile incrementally and applies base color independent of property order
- `tests/integration/browser/project-io.cases.js` — the toolbar exposes two save actions and streams them through the native file picker
- `tests/integration/browser/project-io.cases.js` — both save actions fall back to Blob downloads when File System Access API is unavailable
- `tests/integration/browser/project-io.cases.js` — streaming PNG and SFP6 saves write sequentially, round-trip and detect file corruption
- `tests/integration/browser/project-io.cases.js` — legacy SFP3 and SFP5 projects remain readable with binary tiles and base colors
- `tests/integration/browser/project-io.cases.js` — exclusive native writers report a clear conflict when another File System Access API writer holds the selected file
- `tests/integration/browser/project-io.cases.js` — PNG preparation and PAINT serializer validation finish before an exclusive file stream is opened
- `tests/integration/browser/project-io.cases.js` — invalid PAINT snapshot is rejected before requesting an exclusive file stream
- `tests/integration/browser/project-io.cases.js` — native save rejects a selected filename with the wrong extension before opening a file stream
- `tests/integration/browser/project-io.cases.js` — native save accepts uppercase matching file extensions for both formats
- `tests/integration/browser/project-io.cases.js` — SFP6 serializer validates tile geometry and writes prepared metadata before acquiring output bytes
- `tests/integration/browser/project-io.cases.js` — aborting a Blob-download sink releases queued chunks without creating a download

## Импорт изображений и PNG-экспорт

Декодирование изображений, lossless PNG с адаптивным выбором всех пяти фильтров, включая широкие сегментные строки с ограниченным объёмом памяти, пакетная обработка строк, потоковая запись через File System Access API и Blob-download fallback при отсутствии системного picker. Проверка консервативного определения прозрачности PNG, WebP и BMP сопоставлением с альфа-каналом декодированных изображений.

**Unit:** `tests/unit/project-writer.test.js`
**Integration:** `tests/integration/browser.test.js`, `tests/integration/canvas-compat.test.js`

**Проверяемые браузерные сценарии:**
- `tests/integration/browser/project-io.cases.js` — raster image headers scan incrementally for JPEG and SVG metadata before decode
- `tests/integration/browser/project-io.cases.js` — zero-width PNG headers are rejected before creating an object URL or decoding an image
- `tests/integration/browser/project-io.cases.js` — raster image import populates sparse tiles incrementally and omits transparent tiles
- `tests/integration/browser/sparse-rendering.cases.js` — PNG export uses native CompressionStream and preserves exact pixels
- `tests/integration/browser/editing-tools.cases.js` — PNG export yields during large layer and tile passes and keeps exact row pixels
- `tests/integration/browser/sparse-rendering.cases.js` — PNG save writes a valid flattened image through the native file picker stream
- `tests/integration/browser/sparse-rendering.cases.js` — PNG adaptive scanline filters preserve pixels and encode smooth gradients efficiently
- `tests/integration/browser/project-io.cases.js` — PNG save requested during a pending pixel operation waits and then writes the selected file
- `tests/integration/browser/project-io.cases.js` — streaming PNG and SFP6 saves write sequentially, round-trip and detect file corruption
- `tests/integration/browser/project-io.cases.js` — PNG opacity probing matches decoded alpha for RGB, grayscale, indexed and RGBA files
- `tests/integration/browser/project-io.cases.js` — WebP opacity probing matches decoded alpha and validates VP8, VP8L and VP8X feature flags
- `tests/integration/browser/project-io.cases.js` — BMP opacity probing only skips pixel checks for supported opaque 24-bit BI_RGB files
- `tests/integration/browser/project-io.cases.js` — PNG preparation validates inputs, streams uniform pixels once and releases failed or consumed encoders
- `tests/integration/browser/project-io.cases.js` — image imports preserve opaque tiles, omit transparent tiles and release cancelled partial imports
- `tests/integration/browser/project-io.cases.js` — image canvas expansion preserves pixels, view compensation, cursor coordinates and optional history
- `tests/integration/browser/project-io.cases.js` — PNG preparation composites visible sparse and canvas layers with rotated floating content and disposes writers
- `tests/integration/browser/project-io.cases.js` — raster tile import accepts a side longer than the former application ceiling
- `tests/integration/browser/project-io.cases.js` — both save actions fall back to Blob downloads when File System Access API is unavailable

## Автономный запуск и локальные ресурсы

Проверка локальных ссылок, отсутствие сетевых зависимостей и открытие исходной страницы через file://.

**Unit:** отдельные unit-тесты не выделены
**Integration:** `tests/integration/resources.test.js`, `tests/integration/file-open.test.js`

## Жизненный цикл и освобождение ресурсов

Отмена операций при закрытии вкладки или потере фокуса, освобождение временных поверхностей и очистка состояния.

**Unit:** `tests/unit/history.test.js`
**Integration:** `tests/integration/browser.test.js`

**Проверяемые браузерные сценарии:**
- `tests/integration/browser/document-storage.cases.js` — memory pressure releases transient preview and text measurement canvases
- `tests/integration/browser/sparse-rendering.cases.js` — pagehide cancels an active pixel operation and pageshow releases its state
- `tests/integration/browser/editing-tools.cases.js` — drawing rolls back immediately when the window loses focus during asynchronous brush work

## Сама тестовая инфраструктура

Воспроизводимый порядок, реестр браузерных кейсов, CDP-раннер, управление дочерними процессами, pointer-event helpers, диагностические артефакты, статический анализатор и измерение покрытия. Политика инвентаризации и регрессионный контроль ресурсных ограничений.

**Unit:** `tests/unit/chromium.test.js`, `tests/unit/browser-order.test.js`, `tests/unit/static-analysis.test.js`, `tests/unit/coverage.test.js`, `tests/unit/browser-case-modules.test.js`, `tests/unit/child-process.test.js`, `tests/unit/failure-artifacts.test.js`, `tests/unit/pointer-events.test.js`, `tests/unit/resource-constraint-audit.test.js`, `tests/unit/api-support.test.js`
**Integration:** `tests/integration/browser.test.js`, `tests/integration/canvas-compat.test.js`

## Управление слоями

Выбор и переупорядочивание слоёв, виртуализированный список, клавиатурная навигация и автоматические имена.

**Unit:** `tests/unit/history.test.js`
**Integration:** `tests/integration/browser.test.js`

**Проверяемые браузерные сценарии:**
- `tests/integration/browser/layer-management.cases.js` — the add-layer action remains available beyond the former 512-layer limit
- `tests/integration/browser/layer-management.cases.js` — virtualized layer list keeps keyboard navigation when a focused row scrolls out of the rendered range
- `tests/integration/browser/layer-management.cases.js` — virtualized layer rows expose their position and rename input has an accessible name
- `tests/integration/browser/layer-management.cases.js` — clicking an active layer does not create or roll back a document mutation
- `tests/integration/browser/layer-management.cases.js` — layer dragging creates its transaction only after an actual reorder and still records the new order
- `tests/integration/browser/layer-management.cases.js` — cancelling an actual layer reorder restores the original stack and releases the gesture lock
- `tests/integration/browser/layer-management.cases.js` — automatically generated layer and merge names remain unique after removals and merges
- `tests/integration/browser/layer-management.cases.js` — mouse selection of a layer keeps keyboard focus on that row and restores arrow navigation
- `tests/integration/browser/layer-management.cases.js` — structural layer changes reveal the active row and defer reveal until a hidden panel opens
- `tests/integration/browser/layer-management.cases.js` — layer action controls expose and enforce their unavailable states for layer counts and document locks

## Создание нового холста

Параметры нового документа, валидация размеров и цвета, сохранение редактируемого текста при отмене и защита от повторной активации подтверждения.

**Unit:** отдельные unit-тесты не выделены
**Integration:** `tests/integration/browser.test.js`

**Проверяемые браузерные сценарии:**
- `tests/integration/browser/new-canvas.cases.js` — new canvases accept dimensions beyond the former one-million-pixel limit
- `tests/integration/browser/new-canvas.cases.js` — the confirmation double-click cannot start a brush gesture on the new canvas
- `tests/integration/browser/new-canvas.cases.js` — holding Enter through canvas creation cannot reactivate the new-canvas command
- `tests/integration/browser/new-canvas.cases.js` — pasting a prefixed eight-digit RGBA value into canvas setup preserves all eight digits
- `tests/integration/browser/new-canvas.cases.js` — canceling canvas setup preserves an active text field and restores its focus
- `tests/integration/browser/new-canvas.cases.js` — canvas dimensions clear their custom validation state as soon as corrected

## Измерение покрытия кода

Команда `npm run test:coverage` запускает воспроизводимые браузерные шарды и Canvas-проверки с V8 Precise Coverage в актуальном Chromium. Отчёт по исполняемым операторам для каждого JS-модуля создаётся в `test-results/coverage/coverage-summary.md` и `coverage-summary.json`. Это statement coverage, а не branch coverage.

Два особо тяжёлых flood-fill stress-сценария исключены только из профилирования, поскольку точный V8-счётчик непропорционально замедляет обработку миллионов пикселей. Оба сценария продолжают выполняться в обычном `npm test`.

## Как поддерживать карту

При добавлении, переименовании или удалении unit-, integration- или browser-сценария обновите `tests/feature-map.json`. Команда `npm run test:feature-map` проверяет существование и привязку каждого исполняемого тестового файла, а также соответствие всех браузерных case-модулей реестру и карте.
