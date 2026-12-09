# Testing

## Requirements

- Node.js **22 or newer** (CI checks 22, 24, and 26).
- Current desktop Chrome/Chromium available on `PATH`, or set `CHROMIUM_BIN` / `CHROME_BIN` to its executable.
- Install npm dependencies only for the Selenium smoke test: `npm install` installs the pinned `selenium-webdriver` development dependency.

The application itself has no build step. The regular syntax, static, unit, integration, and CDP browser harnesses use the checked-in tooling.

## Run tests

The full local suite is:

```sh
npm test
```

It runs syntax/static/feature-map checks, unit tests, integration tests, then all Chromium browser scenarios.

Useful focused commands:

| Command | Purpose |
|---|---|
| `npm run test:checks` | Syntax, static analysis, and feature-map validation |
| `npm run test:unit` | Unit and rectangle regression tests |
| `npm run test:integration` | Canvas, `file://`, OPFS, local-resource, and download-fallback checks |
| `npm run test:browser` | Chromium browser scenarios in sequential shards |
| `npm run test:browser:isolated` | Diagnostic mode: fresh application page per scenario |
| `npm run test:blink-smoke` | Six trusted-input desktop scenarios through Selenium on Chrome Stable; run `npm install` first |
| `npm run test:coverage` | Collect V8 statement coverage and build the report |

## Browser test controls

| Environment variable | Default | Purpose |
|---|---:|---|
| `PAINT_TEST_ORDER` | `alphabetical` | `alphabetical`, `reverse`, or reproducible `shuffle` |
| `PAINT_TEST_SEED` | generated when shuffled | Seed for `PAINT_TEST_ORDER=shuffle` |
| `PAINT_TEST_SHARD` | all scenarios | Run one shard, e.g. `3/6` |
| `PAINT_TEST_SHARD_CONCURRENCY` | `1` | Parallel Chromium shards (1–6) |
| `PAINT_TEST_SHARD_TIMEOUT_MS` | `720000` | Per-shard watchdog in milliseconds |
| `PAINT_TEST_ISOLATION` | `declared` | Set to `each` to open a fresh page per scenario |
| `PAINT_TEST_ISOLATED_TIMEOUT_MS` | `2100000` | Watchdog for the isolated runner |

Reproduce a shuffled run with:

```sh
PAINT_TEST_ORDER=shuffle PAINT_TEST_SEED=my-seed npm run test:browser
```

For PowerShell, set the same variables with `$env:NAME = 'value'` before running the command.

## Coverage

`npm run test:coverage` writes `test-results/coverage/coverage-summary.md` and `coverage-summary.json`. This is Chromium V8 **statement coverage**, not branch coverage. Two large flood-fill stress scenarios and one picker-backed project-save scenario are excluded only from V8 instrumentation because profiling overhead is disproportionate; all three still run in the ordinary browser suite. The generated report lists the exclusions and reasons.

The checked-in `tests/coverage-baseline.json` is a reviewed ratchet, not a copy of the latest run. CI checks the measured result against it, allowing a 1 percentage-point aggregate drop and a 3 percentage-point drop per existing module. New modules must be reviewed and explicitly added to the baseline; the baseline writer requires at least 50% coverage for each new module.

To intentionally regenerate the baseline:

1. Run `npm run test:coverage`, then `npm run test:coverage:baseline`.
2. Review the diff in `tests/coverage-baseline.json` and commit it deliberately.

In CI, a push commit containing `[coverage-baseline]` or a manual Paint CI run with `refresh_coverage_baseline` enabled uploads the candidate in the `paint-coverage-results` artifact. CI does not commit it automatically. `npm run test:coverage:check` checks the current baseline; `npm run test:coverage:report` rebuilds the report from existing captures.

## Feature map

`tests/feature-map.json` is the source of truth. When test files or browser scenarios are added, renamed, or removed, update the manifest and regenerate/check the human-readable summary:

```sh
npm run test:feature-map:write
npm run test:feature-map
```

The check verifies test-file references, browser-case modules, scenario names, and the generated `tests/FEATURE-MAP.md`.

## CI

[Paint CI](.github/workflows/rectangle-tests.yml) runs static/unit checks on Linux and Windows with Node 22, 24, and 26. The required gate also includes the full Chromium integration/browser suite and V8 coverage on Linux/Node 26, Chrome Stable interaction smoke, and a real Chromium `file://` smoke test on Windows/Node 26. Chrome's actual version is recorded in each browser job.

Actions are pinned to full commit SHAs. Dependabot checks for action updates weekly.

## Resource policy

Resource bounds are registered in [RESOURCE-CONSTRAINT-INVENTORY.md](RESOURCE-CONSTRAINT-INVENTORY.md) and [tests/resource-constraint-policy.json](tests/resource-constraint-policy.json); [tests/unit/resource-constraint-audit.test.js](tests/unit/resource-constraint-audit.test.js) guards the register against unreviewed changes.
