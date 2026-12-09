# Stage 0 — application baseline

**Recorded:** 2026-12-09  
**Application source commit:** 39d81bb6aaf0ae123c2a3a72275d3389c3592526  
**CI workflow run:** [Paint CI #274](https://github.com/ZX-production/Paint/actions/runs/48338426288) — successful  
**CI artifact:** [Windows 11 / Blink results](https://github.com/ZX-production/Paint/actions/runs/48338426288/artifacts/16304371702)

This is the pre-optimization reference point. It records the last successful CI run before the Stage 0 measurement harness was added. Do not treat its timings as native Windows x64 measurements: the hosted runner is Windows 11 ARM64 and the Windows x64 Chrome for Testing binary runs under x64 emulation.

## Runtime environment

| Item | Observed value |
|---|---|
| OS | Windows 11, hosted ARM64 runner |
| Browser | Chrome for Testing Stable 159.0.8154.59, Windows x64 binary under emulation |
| Driver | ChromeDriver 159.0.8154.59 |
| Node.js | 26.x |
| Browser engine | Blink |
| Browser-test viewport | 1100 × 820 CSS pixels, DPR 1 |
| Browser test mode | Headless Chromium; GPU disabled by the test harness |
| CI outcome | Successful |

The application target remains Windows 11 x64 with a physical keyboard and mouse. The runner architecture is a measurement limitation, not an additional support target.

## Regression-control suite

| Suite | Recorded result |
|---|---:|
| Syntax, static analysis, feature-map checks | Passed |
| Unit tests | 311 tests, 306 passed, 0 failed, 5 skipped |
| Integration tests | 25 passed, 0 failed |
| Browser integration | 435 cases across 6/6 successful shards |
| Trusted desktop mouse/keyboard smoke | 6 passed |
| File-protocol/offline integration check | 1 passed |
| Feature areas in feature map | 18 |
| Unique scenarios referenced by feature map | 207 |
| Browser case modules | 10 |

The 207 feature-map references and 435 browser-suite cases are different counts: the feature map links 207 unique scenario references to product areas, whereas the browser runner executes all 435 exported case objects. This reference point keeps both counts explicit instead of treating them as interchangeable.

The browser shards contained 73, 73, 73, 72, 72, and 72 cases. The regular browser suite passed all six shards. The coverage run also executed the browser suite; three stress/picker scenarios were excluded from V8 instrumentation only, not from ordinary regression execution.

## Coverage reference

The committed V8 statement-coverage ratchet at the source baseline was **15,101 / 21,853 statements (69.1%)** across 30 application modules.

The measured coverage in CI run #274 was **15,098 / 21,853 statements (69.1%)**. It passed the existing coverage check. This small count difference is recorded rather than silently replacing the reviewed ratchet. V8 statement coverage is not branch coverage.

## Performance reference

The pre-Stage-0 CI workflow did not collect repeatable per-operation timings. Suite wall times and individual test durations include runner load, process startup, browser orchestration, and test isolation, so they are not reliable substitutes for application-operation benchmarks.

Stage 0 adds the command test:performance-baseline. Its JSON report is written to test-results/performance/baseline.json and uploaded with the existing CI artifact. It measures deterministic samples for:

- canvas initialization;
- viewport redraw;
- a 48-point brush stroke;
- rectangle drawing;
- flood fill;
- asynchronous text layout;
- PNG export;
- project serialization.

Each operation has one warm-up and five measured samples. The report stores all samples, median, range, p95, workload parameters, browser version, host architecture, runtime memory information where exposed, and the complete 435-case control catalogue. It does not impose noisy CI performance thresholds.

The new report is the first operation-level measurement. Because the current runner is ARM64 with x64 emulation, repeat it on native Windows 11 x64 in the later target-runner stage before using it as a native x64 performance baseline. Compare future measurements only when host architecture, browser build family, viewport, and benchmark workload match.

## Reproduction

Run the functional suite and the performance reference on the same installed current Stable Blink build:

```powershell
npm test
npm run test:blink-smoke
npm run test:coverage
npm run test:performance-baseline
```

The benchmark is descriptive, not gating. Its purpose is to make subsequent optimizations measurable and comparable without changing application behavior.

## Stage 1 — parity-preserving core refactor

**Implementation commit:** [bc8aeb4](https://github.com/ZX-production/Paint/commit/bc8aeb4a3e9a5ba8eea35c3b90610ddfc0ac2b37)

The Stage 0 operation harness produced the following ARM64/emulated-x64 medians in [CI run #276](https://github.com/ZX-production/Paint/actions/runs/48346361830). These are the before-refactor reference values, not native x64 results:

| Operation | Median |
|---|---:|
| Canvas initialization, 512 × 384 | 1.8 ms |
| Viewport redraw, 512 × 384 | 2.3 ms |
| 48-point brush stroke, 512 × 384 | 4.6 ms |
| Rectangle drawing, 512 × 384 | 29.2 ms |
| Flood fill, 512 × 384 | 1.1 ms |
| Async text layout, ~30k characters | 63.4 ms |
| PNG export, 512 × 384 | 219.4 ms |
| Project serialization, 2048 × 2048 / 64 solid tiles | 2.9 ms |

Stage 1 makes two parity-preserving structural changes:

- `PixelCore.applyMask` and `PixelCore.applyMaskAsync` now share one pixel-span compositor. Their clipping, alpha blending, opaque-word fill/no-op behavior, and change reporting stay in one place; the asynchronous wrapper retains its chunking, cooperative yields, and cancellation checkpoints.
- PNG sync/async chunk creation now shares the framing and CRC table/byte-update helpers. CRC is computed over the chunk type and payload without allocating a separate concatenated `type + data` buffer. The asynchronous path still yields every 8192 CRC bytes.

Regression coverage now compares synchronous and cooperative mask output across source alpha 0/1/128/255, cropped document coordinates, a nonzero mask origin, and a deliberately unaligned RGBA view. PNG tests compare exact sync/async bytes, verify chunk length/type/data and an independent CRC implementation, cover sizes around the 8192-byte yield boundary, and assert that input payloads are not mutated.

**CI verification:** The first push run [#277](https://github.com/ZX-production/Paint/actions/runs/48351335999) exposed a test-harness typo in the isolated PNG codec check: the VM source was appended with the literal characters \\n rather than a line feed, so the test stopped with a `SyntaxError` before the codec assertions ran. This was a test-fixture error, not a PNG runtime failure. It was corrected in [commit cee1915](https://github.com/ZX-production/Paint/commit/cee1915211e53a738ce9c70c7718894c1a7635eb). The subsequent full CI run [#279](https://github.com/ZX-production/Paint/actions/runs/48352124611) passed static checks, unit tests, integration tests, all Chromium shards, trusted-input smoke tests, coverage, and the performance harness.

The resource-bound inventory has been re-audited against the implementation commit above. No logical canvas, layer-count, history-step, text-length, or project-size cap was added. The native Windows 11 x64 CI job is now defined but remains opt-in until a dedicated self-hosted Windows 11 x64 runner is registered and the repository variable is enabled. Its artifact name is `paint-native-windows-11-x64-results`.

## Stage 2 — text layout and Unicode wrapping

**Application source commit:** [14b81ae](https://github.com/ZX-production/Paint/commit/14b81ae0167e4ba49f2b866d836de032a8b2d82c)

The successful Stage 1 CI run [#279](https://github.com/ZX-production/Paint/actions/runs/48352124611) measured the ordinary ~30k-character text-layout workload at **75.6 ms median / 92.8 ms p95** on the hosted Windows 11 ARM64 runner with the Windows x64 browser running under emulation. The original Stage 0 run measured 63.4 ms on a separate runner instance; those absolute values are retained as observations, not proof of a regression or speedup, because runner contention and CPU characteristics vary.

Stage 2 consolidates the synchronous and cooperative wrapping algorithms into one generator-backed text-layout worker. The synchronous path drains it directly; the asynchronous path awaits the existing cooperative checkpoint at the same work boundaries, retaining cancellation and the configured time-slice budget. Long-word emergency wrapping now stores the `Intl.Segmenter` UTF-16 boundaries and uses `String.slice` for candidate measurement rather than repeatedly allocating grapheme subarrays and joining them. NBSP/NNBSP glue behavior, blank paragraphs, cache keys and cache limits remain unchanged.

Regression tests compare sync and cooperative output for whitespace, NBSP/NNBSP, combining marks, flags, modifiers, joined emoji, CJK text and an 8,193-character unbroken token. They verify UTF-16 boundary reconstruction and that cancellation never publishes or caches a partial layout. The performance harness retains the ~30k ordinary-text case and adds a 12,000-grapheme unbroken-token case.

No new document, text-length or cache ceiling was introduced. The existing cooperative slice budget, layout-cache limits and measurement-cache limits are unchanged.

### Final implementation correction and verification

The first Stage 2 push run [#281](https://github.com/ZX-production/Paint/actions/runs/48355955385) passed static checks, unit tests and integration tests, but five of six browser shards passed. The remaining shard exposed a real gap: the large-text preview/raster-commit scenario observed a **60 ms** long task against a **50 ms** responsiveness threshold.

The cause was a duplicate legacy `async function wrapTextAsync` declaration later in `js/tools/text.js`. It shadowed the new generator-backed wrapper, so the asynchronous editor path still used the old independent implementation. The source correction shipped with [Stage 3 commit `e523d5e`](https://github.com/ZX-production/Paint/commit/e523d5ee6c24078d699e24939fc6a5f6f88703c7), which removed the legacy asynchronous prefix/wrapping functions. The current unit suite also contains a guard that verifies both synchronous and cooperative wrappers drain `wrapTextLayoutWork`.

The corrected implementation passed [CI run #289](https://github.com/ZX-production/Paint/actions/runs/48362170461): the large-text preview/raster-commit scenario passed, and all **436 Chromium browser scenarios** passed across **6/6 shards**. That run also passed unit tests (**312 passed, 5 skipped**), integration tests (**25 passed**), trusted-input smoke (**6/6**), and the coverage ratchet (**69.3%**, 30/30 modules compared).

The completed run measured the ordinary ~30k-character asynchronous text-layout workload at **86.7 ms median / 95.6 ms p95**, and the 12,000-grapheme unbroken token at **57.5 ms median / 57.7 ms p95**. These five-sample timings came from hosted Windows 11 ARM64 with the Windows x64 browser under emulation. They are recorded as observations, not proof of a speedup or regression versus earlier runs on different runner instances. Native Windows 11 x64 measurement still requires the dedicated runner described in [TESTING.md](../TESTING.md).

## Stage 3 — project-save tile-order cache

**Application source commit:** [e523d5e](https://github.com/ZX-production/Paint/commit/e523d5ee6c24078d699e24939fc6a5f6f88703c7)  
**Regression tests and benchmark commit:** [4fcc838](https://github.com/ZX-production/Paint/commit/4fcc8380b6a3f912f1277331612b4e98238cb842)

Project save already collected sparse layer tiles and performed a cooperative row-major merge sort. It did not retain the resulting frozen list in the existing `LayerSurface._tileEntriesCache`, so a later save of an unchanged layer repeated the collection and sort.

Stage 3 now stores the sorted list in that existing derived cache only after verifying that the surface still owns the same tile map, the map size is unchanged, and every collected tile is still the exact object mapped by its key. The regular `LayerSurface` structural mutators invalidate this cache when a tile is created, removed, or the base-color representation clears tiles. Repeated project saves can reuse the same immutable row-major array instead of sorting unchanged tiles again. Non-`LayerSurface` inputs retain their original behavior. Serialized tile ordering, metadata, and file bytes are unchanged.

Regression coverage checks deterministic row-major output, frozen cache storage, identity reuse on a repeated lookup, and invalidation/rebuild after both tile addition and removal. The performance harness measures first-time ordering and a warm cached lookup for 4,096 sparse solid tiles arranged in reverse row-major insertion order.

### Stage 2 follow-up correction

The shared text worker required one further source cleanup, shipped alongside the Stage 3 tile-cache change in [commit `e523d5e`](https://github.com/ZX-production/Paint/commit/e523d5ee6c24078d699e24939fc6a5f6f88703c7). The root cause, CI regression, fix and successful verification are recorded in the [Stage 2 final verification](#final-implementation-correction-and-verification) above.

No new canvas, tile-count, text-length, project-size, or cache-size limit was introduced. The tile-order array is immutable derived metadata, and the existing structural invalidation rules are retained. The CI benchmark runs on hosted Windows 11 ARM64 with the Windows x64 Chrome binary under emulation; native Windows 11 x64 measurement still requires the dedicated self-hosted runner described in [TESTING.md](../TESTING.md).


### Stage 3 verification — CI #289

The final Stage 3 source and regression-test revision [1bcb786](https://github.com/ZX-production/Paint/commit/1bcb78690509744ba78ae6e4ec3aca59d2d22878) passed [CI run #289](https://github.com/ZX-production/Paint/actions/runs/48362170461) on 2026-12-09:

- Static analysis, feature-map validation, unit tests (312 passed, 5 skipped), and integration tests (25 passed) succeeded.
- All **436 Chromium browser scenarios** passed across **6/6 shards**; the newly added tile-order cache scenario and the existing direct grapheme-helper scenarios passed.
- Trusted desktop mouse/keyboard smoke passed **6/6**.
- V8 statement coverage: **15,085 / 21,781 (69.3%)** across 30 modules. The coverage ratchet passed against the **69.1%** baseline, with all 30 baseline modules compared and no missing/new modules.
- Performance baseline completed and was uploaded as the `paint-windows-11-blink-results` artifact for this run.

The Stage 3 tile workloads measured **78.0 ms median / 81.1 ms p95** for the first row-major ordering of 4,096 sparse solid tiles and **0.0 ms median / 0.1 ms p95** for a repeated cached lookup of the same tile list. These are five-sample timings on the hosted Windows 11 ARM64 runner with Chrome for Windows x64 under emulation, not native x64 measurements.

For context, this run measured the ordinary ~30k-character asynchronous text-layout workload at **86.7 ms median / 95.6 ms p95**, and the 12,000-grapheme unbroken token at **57.5 ms median / 57.7 ms p95**. Do not compare these absolute values with earlier runs as a regression or speedup without matching runner architecture, browser build, workload, and contention.

The optional native Windows 11 x64 job remained skipped because the dedicated self-hosted runner and `PAINT_NATIVE_WINDOWS_11_X64` repository variable are not configured. Therefore the successful run validates the app on Windows 11 with the current Stable Blink build, but its timing numbers are not native x64 measurements.


## Stage 4 — shared save/load progress-panel styling

**CSS implementation:** [1c1e126](https://github.com/ZX-production/Paint/commit/1c1e1263f238f7d11bdd3a59207730b46466263c)  
**Computed-style browser probe correction:** [c5f2457](https://github.com/ZX-production/Paint/commit/c5f24577fce1d8e4cda61fe42ccaf9a6c125ed74)  
**Final verification:** [CI run #298](https://github.com/ZX-production/Paint/actions/runs/48371407225) — successful on 2026-12-09.

The save-progress and document-load overlays previously repeated identical CSS declarations for their full-screen backdrops, open state, content panels, message blocks, progress elements, Blink progress tracks/fills, and reduced-motion behavior. Stage 4 groups these shared selectors in `styles.css`, removing **744 characters** of duplicated CSS (17,206 → 16,462 characters).

The refactor deliberately preserves the user-visible differences:
- Save overlay z-index remains **2100**; document-load overlay remains **2000**.
- The cancellation buttons retain their distinct widths, padding, border treatment, and backgrounds.
- A disabled save cancel control still uses the `progress` cursor; document-load cancellation retains `wait`.
- Both progress bars keep the same Blink styling and reduced-motion transition behavior as before.

Regression coverage now includes a unit test for the grouped CSS rules and intentional differences, plus a Chromium test that opens both overlays and compares their computed geometry, progress styles, pseudo-element styles, z-indexes, and cancel-button behavior. The feature map now contains **209 unique scenario references** and the complete browser catalogue contains **437 cases**.

### Stage 4 CI verification — #298

- Syntax, static analysis, and feature-map checks: **passed**.
- Unit tests: **312 passed, 5 skipped, 0 failed**.
- Integration tests: **25 passed, 0 failed**.
- Chromium browser catalogue: **437 cases passed across 6/6 shards**. The new computed-style regression scenario passed.
- Trusted desktop mouse/keyboard smoke: **6/6 passed**.
- V8 statement coverage: **15,087 / 21,781 (69.3%)** across 30 modules.
- Coverage ratchet: **passed**, above the **69.1%** baseline; all 30 modules compared, with no new or missing modules.
- Performance baseline: **completed and uploaded** as `paint-windows-11-blink-results` (artifact ID `16320520002`).

The measurement environment was Chrome **159.0.8154.59** on hosted Windows 11 **ARM64**, running the Windows x64 Chrome binary under emulation. The optional native Windows 11 x64 job was skipped because a dedicated self-hosted runner and the `PAINT_NATIVE_WINDOWS_11_X64` repository variable are not configured. This successful run therefore verifies current Stable Blink behavior on Windows 11, but does not provide native x64 timing data.

Stage 4 is a CSS deduplication and regression-control change; no runtime speedup is claimed and no new resource limits or application behavior were introduced.


## Stage 5 — validated row-index ordering for project saves

**Row-index implementation, regression coverage and benchmark comparison:** [462b04b](https://github.com/ZX-production/Paint/commit/462b04bee04ff14fe0b4c77bd8be11b7b0e1e63c)  
**Snapshot and cache follow-ups:** [3b71573](https://github.com/ZX-production/Paint/commit/3b71573c1c) · [b98bcb7](https://github.com/ZX-production/Paint/commit/b98bcb7fe9203bfecf51a29726dc85b404a77b8b)  
**Full verification:** [Paint CI #311](https://github.com/ZX-production/Paint/actions/runs/48404927457) — successful on 2026-12-09.

Stage 3 retained a frozen row-major tile list between saves, but the first collection after invalidation still sorted the flat tile map as one global sequence. Stage 5 uses the existing `LayerSurface.tilesByRow` index to avoid that full sort when the row structure is trustworthy:

- The collector validates row keys, row maps, tile coordinates, and exact object identity against both the row index and the main tile map. A row's `_orderedTiles` array is reused only when its length and every entry still match the live maps.
- It sorts row keys only when row insertion order is not row-major, and sorts the contents only of rows whose tile order is not already valid. The cooperative merge sort retains progress reporting, event-loop yields, and cancellation checkpoints.
- Row caches are published only after sorting, all cooperative yields, and the final identity/size checks complete. Cancellation or an invalid/incomplete row index cannot publish a partial cache; untrusted or unavailable row indexes use the compatibility path that globally sorts the tile map.
- Layer mutations invalidate the global tile-order cache and the affected row cache. Snapshot preparation retains valid source ordering when unchanged and keeps changed copy-on-write snapshots separate from the source cache.

The output remains the same deterministic row-major tile sequence. Project serialization, file bytes, metadata, and resource limits are unchanged.

Regression coverage now includes reverse row and column insertion, sorted row-cache contents, snapshot cache reuse, copy-on-write tile detachment, fallback when the row index is removed, and cancellation during indexed-row collection without publishing either the global or row cache. The performance harness compares the validated row-index route with the prior global-sort path for **4,096 sparse solid tiles** inserted in reverse row-major order. Both paths use one warm-up and five measured samples.

### Stage 5 CI verification — #311

- Syntax, static analysis, and feature-map checks: **passed**.
- Unit tests: **314 passed, 5 skipped, 0 failed**.
- Integration tests: **25 passed, 0 failed**.
- Chromium browser catalogue: **439 cases passed across 6/6 shards**.
- Trusted desktop mouse/keyboard smoke: **6/6 passed**.
- V8 statement coverage: **15,213 / 21,882 (69.5%)** across 30 modules. The coverage ratchet passed at **69.5%** against the **69.1%** baseline; all 30 modules were compared, with zero new or missing modules.
- Performance baseline: completed and uploaded as `paint-windows-11-blink-results` (artifact ID `16336444102`).

In the row-order benchmark, the global-sort reference measured **77.3 ms median / 81.2 ms p95**; the validated row-index path measured **64.0 ms median / 65.1 ms p95**. A repeated cached lookup measured **0.0 ms median / 0.1 ms p95**. These five-sample timings show the difference for this specific 4,096-tile workload on this runner, not a universal performance guarantee.

The environment was Chrome **160.0.8195.19** on hosted Windows 11 **ARM64**, with the Windows x64 browser running under emulation. The optional native Windows 11 x64 job remained skipped because the dedicated self-hosted runner and `PAINT_NATIVE_WINDOWS_11_X64` repository variable are not configured. The run therefore validates Stable Blink on Windows 11 but does not provide native x64 timing data.
