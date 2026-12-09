# Testing

## Requirements

- Node.js **26 or newer**.
- Current stable desktop Blink/Chromium available on PATH, or set CHROMIUM_BIN / CHROME_BIN to its executable.
- Install npm dependencies for the Selenium smoke test: npm install installs the pinned selenium-webdriver development dependency.

The application itself has no build step. Its supported runtime is Windows 11 with a keyboard and mouse; Node.js is needed only for development and tests.

## Run tests

Install the pinned development/test dependency tree once with `npm ci`; the checked-in `package-lock.json` keeps transitive versions reproducible. The application itself still has no build step. The regular local suite is:

```sh
npm test
```

It runs syntax/static/feature-map checks, unit tests, integration tests, Chromium browser scenarios, and the deterministic performance-baseline harness.

Useful focused commands:

| Command | Purpose |
|---|---|
| npm run test:checks | Syntax, static analysis, and feature-map validation |
| npm run test:unit | Unit and rectangle regression tests |
| npm run test:integration | Canvas, file://, OPFS, local-resource, and download-fallback checks |
| npm run test:browser | Chromium browser scenarios in sequential shards |
| npm run test:browser:isolated | Diagnostic mode: fresh application page per scenario |
| npm run test:blink-smoke | Six trusted-input desktop scenarios through Selenium on Chrome Stable; run `npm ci` first |
| npm run test:performance-baseline | Warmed operation timings, project tile-order sort/cache workloads, and a full browser control-scenario catalogue |
| npm run test:coverage | Collect V8 statement coverage and build the report |

## Browser test controls

| Environment variable | Default | Purpose |
|---|---:|---|
| PAINT_TEST_ORDER | alphabetical | alphabetical, reverse, or reproducible shuffle |
| PAINT_TEST_SEED | generated when shuffled | Seed for PAINT_TEST_ORDER=shuffle |
| PAINT_TEST_SHARD | all scenarios | Run one shard, e.g. 3/6 |
| PAINT_TEST_SHARD_CONCURRENCY | 1 | Parallel Chromium shards (1–6) |
| PAINT_TEST_SHARD_TIMEOUT_MS | 720000 | Per-shard watchdog in milliseconds |
| PAINT_TEST_ISOLATION | declared | Set to each to open a fresh page per scenario |
| PAINT_TEST_ISOLATED_TIMEOUT_MS | 2100000 | Watchdog for the isolated runner |

Reproduce a shuffled run with:

```sh
PAINT_TEST_ORDER=shuffle PAINT_TEST_SEED=my-seed npm run test:browser
```

For PowerShell, set the same variables with $env:NAME = 'value' before running the command.

## Performance baseline

npm run test:performance-baseline launches the same current Stable Blink executable used by the test environment and writes test-results/performance/baseline.json. It performs one warm-up and five measured samples for canvas initialization, viewport redraw, brush drawing, rectangle drawing, flood fill, ordinary ~30k-character text layout, a 12,000-character unbroken token, first-time row-major ordering of 4,096 sparse project tiles, a repeated ordered-cache lookup, PNG export, and project serialization.

The report includes raw samples, median, range, p95, workload parameters, browser/host details, current CI coverage when available, and every exported browser regression case. It does not enforce performance thresholds: runner contention, CPU architecture, browser build, and the headless/GPU-disabled harness can change absolute timings. Compare reports only when those conditions and inputs match. In particular, check the actual host architecture; the current hosted runner executes the Windows x64 browser under x64 emulation on Windows 11 ARM64, so it is not a native x64 performance result.

The latest recorded functional and coverage reference is in tests/BASELINE.md. Performance JSON is included in the existing paint-windows-11-blink-results artifact.

## Coverage

npm run test:coverage writes test-results/coverage/coverage-summary.md and coverage-summary.json. This is Chromium V8 **statement coverage**, not branch coverage. Two large flood-fill stress scenarios and one picker-backed project-save scenario are excluded only from V8 instrumentation because profiling overhead is disproportionate; all three still run in the ordinary browser suite. The generated report lists the exclusions and reasons.

The checked-in tests/coverage-baseline.json is a reviewed ratchet, not a copy of the latest run. CI checks the measured result against it, allowing a 1 percentage-point aggregate drop and a 3 percentage-point drop per existing module. New modules must be reviewed and explicitly added to the baseline; the baseline writer requires at least 50% coverage for each new module.

To intentionally regenerate the baseline:

1. Run npm run test:coverage, then npm run test:coverage:baseline.
2. Review the diff in tests/coverage-baseline.json and commit it deliberately.

In CI, a push commit containing [coverage-baseline] or a manual Paint CI run with refresh_coverage_baseline enabled uploads the candidate in the paint-windows-11-blink-results artifact. CI does not commit it automatically. npm run test:coverage:check checks the current baseline; npm run test:coverage:report rebuilds the report from existing captures.

## Feature map

tests/feature-map.json is the source of truth. When test files or browser scenarios are added, renamed, or removed, update the manifest and regenerate/check the human-readable summary:

```sh
npm run test:feature-map:write
npm run test:feature-map
```

The check verifies test-file references, browser-case modules, scenario names, and the generated tests/FEATURE-MAP.md.

## CI

Paint CI (.github/workflows/rectangle-tests.yml) has one target: Windows 11 and the latest Stable Blink/Chromium release. It verifies the runner OS build, resolves the Stable Chrome for Testing revision at run time, installs the matching browser driver, and runs all static, unit, integration, trusted-input, browser, performance-baseline, and coverage checks on that runner. Node.js 26.15.0 with npm 11.21.3 is pinned for reproducible CI installs; other Node versions and operating systems are not part of the test contract. other Node versions and operating systems are not part of the support contract.

The auxiliary GitHub-hosted runner is Windows 11 ARM64; the Windows x64 Chrome for Testing binary runs there under x64 emulation. This is supplementary coverage only and is not accepted as a native x64 result. GitHub-hosted images currently offer Windows 11 ARM64 and Windows Server 2025 x64, but not a Windows 11 x64 label ([runner image matrix](https://github.com/actions/runner-images#available-images), [GitHub-hosted runner reference](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)).

The `windows-11-x64-native` job runs the same syntax, unit, integration, browser, trusted-input, coverage, and performance suites on an actual Windows 11 x64 machine. It remains intentionally gated: it runs only after a dedicated self-hosted runner is online with labels `self-hosted`, `windows`, `x64`, and `paint-windows-11`, and the repository variable `PAINT_NATIVE_WINDOWS_11_X64` is set to `true`. This gate prevents a push from silently falling back to emulation or leaving a native job queued indefinitely when the machine has not been provisioned.

To enable it, register a dedicated Windows 11 64-bit runner in **Settings → Actions → Runners**, add the custom label `paint-windows-11`, then add the repository Actions variable under **Settings → Secrets and variables → Actions → Variables**. The job verifies both the Windows 11 OS and native x64 process/OS architecture before running Chrome x64. It only runs against `main` on trusted non-PR events; do not make a persistent self-hosted runner available to pull-request or other untrusted workloads. Remove or set the variable to `false` to disable the job. See [GitHub's self-hosted runner guidance](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/use-in-a-workflow).

The application does not contain architecture-specific code. The native runner closes the measurement gap, rather than adding another supported runtime.

Actions are pinned to full commit SHAs. Dependabot checks for action updates weekly.

The ARM64/emulation timing report is a reference only; only the native job's artifact is valid as a Windows 11 x64 performance baseline. The native runner and repository variable are infrastructure prerequisites and cannot be provisioned by a repository commit. Match browser build, host architecture, viewport, and workload before comparing medians.

## Resource policy

Resource bounds are registered in RESOURCE-CONSTRAINT-INVENTORY.md and tests/resource-constraint-policy.json; tests/unit/resource-constraint-audit.test.js guards the register against unreviewed changes.
