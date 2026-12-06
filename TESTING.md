# Testing Paint

## Requirements

- Node.js **22 or newer** (CI checks Node 22, 24 and 26).
- Chromium or Google Chrome on `PATH`, or an explicit executable path in `CHROMIUM_BIN` / `CHROME_BIN`.
- No `npm install` is required: the test harness and its parser are bundled in the repository.

On Windows, set `CHROMIUM_BIN` to the full path of `chrome.exe` when Chrome is not discoverable on `PATH`. The browser harness launches headless Chromium through the Chrome DevTools Protocol.

## Run the full suite

```sh
npm test
```

This runs, in order:

1. JavaScript syntax, static-analysis and feature-map checks.
2. Unit and rectangle regression tests.
3. Browser-backed integration tests (Canvas compatibility, `file://`, OPFS and local-resource checks).
4. All Chromium browser scenarios, divided into six sequential shards by default.

Useful focused commands:

```sh
npm run test:checks
npm run test:unit
npm run test:integration
npm run test:browser
npm run test:browser:isolated
npm run test:coverage
```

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

The summary measures executable JavaScript **statement coverage**, not branch coverage. Two large flood-fill stress scenarios are deliberately excluded from profiling because precise coverage adds disproportionate runtime overhead; they still run in the ordinary browser suite.

Coverage is also run by the scheduled/manual GitHub Actions job. It uses six browser shards plus Canvas and `file://` coverage captures. Each coverage child process has a 12-minute watchdog; the CI job limit is 120 minutes.

`npm run test:coverage:report` rebuilds the summary from existing captures. Run it after `npm run test:coverage` or after downloading the coverage artifact from GitHub Actions.

## Feature map

When adding or renaming a browser scenario, update `tests/feature-map.json` and regenerate the rendered map:

```sh
npm run test:feature-map:write
npm run test:feature-map
```

The check verifies that all browser case modules are imported and represented in the feature map, and that every listed scenario exists.

## CI details

The workflow checks Linux on Node 22, 24 and 26, and Windows on Node 22, 24 and 26. Browser tests and coverage use Node 26 with the current stable Chrome for Testing; the installed Chromium version is printed in the job log.

GitHub Actions dependencies are pinned to full commit SHAs. Dependabot checks for action updates weekly; review its update pull requests rather than following moving tags.
