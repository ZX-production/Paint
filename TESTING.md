# Testing Paint

## Requirements

- Node.js **22 or newer** (CI checks Node 22, 24 and 26).
- Chromium or Google Chrome on `PATH`, or an explicit executable path in `CHROMIUM_BIN` / `CHROME_BIN`, for the current browser test harness.
- The existing syntax, unit, integration, Chromium CDP, and coverage harnesses remain dependency-free.
- The Blink smoke suite uses the pinned development dependency `selenium-webdriver@4.54.0`. Install it with `npm install` before running `npm run test:blink-smoke`. CI installs this dependency only in the Blink smoke job.
- Blink smoke CI installs the current Chrome Stable build. Selenium Manager obtains the required ChromeDriver executable.

On Windows, set `CHROMIUM_BIN` to the full path of `chrome.exe` when Chrome is not discoverable on `PATH`. The existing browser harness launches headless Chromium through the Chrome DevTools Protocol.

## Supported browser target

The product target is only the latest generally available stable desktop release of Blink (Chromium), with Google Chrome Stable as the reference browser. The dated version snapshot and desktop keyboard/mouse-only interaction contract are documented in [BROWSER-SUPPORT.md](BROWSER-SUPPORT.md).

**Test layout:** the Blink smoke suite runs through Selenium WebDriver on an isolated local HTTP origin and uses trusted desktop mouse/keyboard actions. The deeper Chromium CDP integration and V8 coverage harnesses remain in place. The dedicated real-file-protocol smoke checks also remain Chromium-specific.

The unit suite also runs a source-wide support-contract guard from `tests/unit/api-support.test.js`. It scans every application JavaScript module for browser-identity sniffing and the legacy `MediaQueryList.addListener` API, restricts `pointerType` metadata to the two synthetic mouse completion events, and verifies that the required workflow contains Chrome Stable Blink smoke, Chromium coverage, and the final CI gate without Firefox/Safari jobs.

## Run the full suite

```sh
npm test
```

This runs, in order:

1. JavaScript syntax, environment-aware static analysis and feature-map checks.
2. Unit and rectangle regression tests.
3. Browser-backed integration tests (Canvas compatibility, `file://`, OPFS, local-resource and Blob-download fallback checks).
4. All Chromium browser scenarios, divided into six sequential shards by default.

The GitHub Actions workflow additionally runs a real `file://` Chromium smoke test on Windows / Node.js 26.

Useful focused commands:

```sh
npm run test:checks
npm run test:unit
npm run test:integration
npm run test:browser
npm run test:browser:isolated
npm run test:coverage
npm install
npm run test:blink-smoke
```

The Blink smoke suite automatically starts a temporary loopback HTTP server and runs six desktop scenarios in current Chrome Stable using real WebDriver mouse and keyboard actions, PNG/project round trips, save cancellation, OPFS/memory history selection, and the Blob-download fallback. Files are selected through the application's native file input using WebDriver file selection. The dedicated Chromium `file://` smoke remains separate.

## Browser test controls

| Variable | Default | Purpose |
|---|---:|---|
| `PAINT_TEST_ORDER` | `alphabetical` | `alphabetical`, `reverse` or reproducible `shuffle` |
| `PAINT_TEST_SEED` | generated when shuffled | Seed used with `PAINT_TEST_ORDER=shuffle` |
| `PAINT_TEST_SHARD` | all scenarios | Run one shard, for example `3/6` |
| `PAINT_TEST_SHARD_CONCURRENCY` | `1` | Number of Chromium shards to run concurrently (1–6) |
| `PAINT_TEST_SHARD_TIMEOUT_MS` | `720000` | Per-shard watchdog in milliseconds |
| `PAINT_TEST_ISOLATION` | `declared` | `each` opens a fresh application page before every scenario |

To reproduce a shuffled run:

```sh
PAINT_TEST_ORDER=shuffle PAINT_TEST_SEED=my-repro-seed npm run test:browser
```

To run one shard directly:

```sh
PAINT_TEST_ORDER=shuffle PAINT_TEST_SEED=my-repro-seed PAINT_TEST_SHARD=3/6 npm run test:browser
```

PowerShell equivalent:

```powershell
$env:PAINT_TEST_ORDER = 'shuffle'
$env:PAINT_TEST_SEED = 'my-repro-seed'
$env:PAINT_TEST_SHARD = '3/6'
npm run test:browser
```

`npm run test:browser:isolated` is a slower diagnostic mode that starts a fresh application page for every browser scenario. Its watchdog can be adjusted with `PAINT_TEST_ISOLATED_TIMEOUT_MS` (default 35 minutes).

## Coverage

`npm run test:coverage` collects Chromium V8 precise coverage using a fixed order seed and writes:

- `test-results/coverage/coverage-summary.md`
- `test-results/coverage/coverage-summary.json`

The summary measures executable JavaScript **statement coverage**, not branch coverage. Two large flood-fill stress scenarios and the picker-backed project save/reopen scenario are excluded only from V8 Precise Coverage because instrumentation adds disproportionate runtime overhead to those long-running operations; all three still run in the ordinary full browser suite. The raster-header scenario also verifies JPEG marker discovery after more than 4 MiB of APP metadata and SVG root-tag discovery after a long XML prefix.

Coverage is run for pull requests and by the scheduled/manual GitHub Actions job. It uses six browser shards plus Canvas and `file://` coverage captures. Each coverage child process has a 12-minute watchdog; the CI job limit is 120 minutes.

The checked-in baseline was refreshed from the successful full CI coverage collection on 2026-12-07: **18,314 of 21,162 statements (86.5%) across 29 application modules**. This remains the ratchet baseline. The successful Stage 6 CI run for commit `0f77e4c1e76cc1051aef15aefd072be9e63c7a2b` ([Paint CI run 48292344791](https://github.com/ZX-production/Paint/actions/runs/48292344791)) measured **18,866 of 21,813 statements (86.5%) across 29 modules**. The ratchet also measured 86.5% against the 86.5% baseline; all 29 baseline modules were compared, with zero new and zero missing modules. Do not refresh the checked-in baseline solely to mirror an individual successful run. The ratchet allows a 1 percentage-point aggregate drop and a 3 percentage-point drop for an individual existing module to absorb minor V8/Chromium profiling variation. New modules must have at least 50% coverage when a baseline is written; every new module must still be explicitly reviewed and added to the per-module baseline.

To deliberately regenerate the baseline, either push a commit to `main` whose commit message contains `[coverage-baseline]`, or manually run the **Paint CI** workflow with `refresh_coverage_baseline` enabled. The coverage job writes the regenerated `tests/coverage-baseline.json` into the `paint-coverage-results` artifact; it does not push changes back to the repository. Download the artifact, review the baseline diff, and commit the updated file to `main`. Ordinary pushes, pull requests, scheduled runs, and manual runs without the input enabled only check the existing baseline. Locally, run `npm run test:coverage:baseline` only when intentionally accepting a new baseline, then review and commit the generated diff.

`npm run test:coverage:report` rebuilds the summary from existing captures. Run it after `npm run test:coverage` or after downloading the coverage artifact from GitHub Actions.

## Feature map

When adding or renaming a browser scenario, update `tests/feature-map.json` and regenerate the rendered map:

```sh
npm run test:feature-map:write
npm run test:feature-map
```

The check verifies that all browser case modules are imported and represented in the feature map, and that every listed scenario exists. Reusing the same browser scenario across different feature areas is allowed; duplicates within one feature are rejected.

## CI details

The workflow checks Linux on Node 22, 24 and 26, and Windows on Node 22, 24 and 26. The full browser suite and statement coverage continue to use Chromium on Linux / Node 26, with a real-file-protocol Chromium smoke test on Windows / Node 26. A separate Blink smoke job runs the WebDriver scenarios from an isolated loopback HTTP origin against current Chrome Stable on Linux. It covers initialization, real mouse drawing and drags, keyboard Undo/Redo/Select All, selection, layer Add/Remove, PNG import/export, project save/open, cancellation, OPFS/memory-history selection, and Blob-download fallback. Existing Chromium CDP scenarios, Windows file-protocol checks, and V8 coverage remain unchanged. Push-triggered CI is limited to `main`; pull requests targeting `main` run their own checks without an additional feature-branch push run. Each CI attempt gets a unique recorded shuffle seed so scheduled runs explore different orders while remaining reproducible.

GitHub Actions dependencies are pinned to full commit SHAs. Dependabot checks for action updates weekly; review its update pull requests rather than following moving tags.


## Resource limits and audit policy

Import and project-file safeguards are documented in [RESOURCE-LIMITS.md](RESOURCE-LIMITS.md). The full audited inventory, classifications, and phase-1 decisions are recorded in [RESOURCE-CONSTRAINT-INVENTORY.md](RESOURCE-CONSTRAINT-INVENTORY.md). The machine-readable policy is [tests/resource-constraint-policy.json](tests/resource-constraint-policy.json), enforced by [tests/unit/resource-constraint-audit.test.js](tests/unit/resource-constraint-audit.test.js). The audit test flags unregistered resource constants, form bounds, dynamic max setters, and newly clamped document settings. Project and raster file byte sizes have no fixed application ceiling because project metadata and output are streamed and image files are passed to the decoder as Blob URLs. Raster dimensions and project tile/pixel totals have no application-side memory-estimate caps: dimensions must be positive safe integers, import proceeds tile by tile, and real decoder/Canvas allocation failures are handled without committing a partial document. Project metadata and payload integrity checks, cancellation, staged cleanup and atomic replacement remain in place. The palette multiplier likewise has no fixed maximum; its logical range is virtualized through a bounded, recentered scroll window. JPEG and SVG header readers use incremental, cancellation-aware parsing with 64 KiB temporary chunks and no fixed prefix ceiling. Font-family names have no arbitrary length limit, and selection-outline successor indices use exact safe-integer Float64 storage rather than 32-bit links. PNG and `.paint` saves stream directly to the native picker when available and use a chunk-preserving Blob-download fallback when it is absent; the fallback clears buffered parts on abort and has no separate application file-size ceiling, although Blob allocation remains platform-limited. SFP6 retains its specified unsigned 64-bit metadata-length boundary. Undo/Redo retains every step and falls back to RAM when OPFS is unavailable or quota-limited; it does not trim actions. Unit and Chromium regression tests cover large imports, long JPEG metadata, long SVG prefixes/root tags, long font-family names, large palette virtualization, history fallbacks and format boundaries.


The viewport composite cache is covered by a browser regression scenario that scrolls through more than 256 full-resolution composite tiles, checks the 64 MiB LRU budget and verifies that the recently revisited tile survives eviction. Visible tiles are pinned while a frame is being composed; offscreen cache entries are released first.


OPFS history storage uses one exclusive session marker per open editor tab. A Chromium regression test verifies that abandoned session files are reclaimed, active-tab files remain untouched while their exclusive lock is held, and the same files become reclaimable after the lock is released. Browsers without safe directory enumeration and exclusive locks keep history in memory instead of creating untracked spill files.
