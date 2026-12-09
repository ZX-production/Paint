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
