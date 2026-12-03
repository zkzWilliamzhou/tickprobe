# tickprobe

Probe the real semantics of clocks in any JS runtime: monotonicity, resolution, backward jumps and pause sensitivity for `Date.now`, `performance.now` and more. Zero dependencies.

## Why

Every JS runtime ships clocks, but their real-world behavior is rarely what the docs imply: `Date.now` can step backwards under NTP corrections, `performance.now` may freeze during system sleep or throttle in background tabs, resolution varies wildly across runtimes and platforms, and hrtime-style counters need unit conversion to be comparable. Code that assumes "time only moves forward" or "equal reads mean no time passed" breaks in the field, not in review. tickprobe characterizes what the clock *actually does* — by sampling it densely and reporting monotonicity violations, frozen intervals, and the smallest observable positive delta — with pure, deterministic logic you can run against injected fake clocks in tests.

## Install

```bash
npm install tickprobe
```

Requires Node >= 18. Zero runtime dependencies.

## Quick Start

```js
import {
  probeClock,
  makeDateNow,
  makePerformanceNow,
  makeHrtimeBigint,
  compareClocks,
  toReport,
} from "tickprobe";

// Probe a real clock
const report = probeClock(makeDateNow(), { samples: 1000 });
console.log(report.monotonic);        // true if no reading went backwards
console.log(report.backwardJumps);    // moments (reading values) where time regressed
console.log(report.frozenSegments);   // consecutive identical readings, as [t, t] ranges
console.log(report.minPositiveDelta); // smallest observed forward step (resolution hint)

// Probe any callable — inject a fake clock for deterministic tests
const fake = () => mockTicks++;
const probe = probeClock(fake, { samples: 100, name: "mock" });

// Compare two clocks
const cmp = compareClocks(makeDateNow(), makePerformanceNow(), { toleranceMs: 1 });
console.log(cmp.maxAbsDiff, cmp.withinTolerance, cmp.firstDivergence);

// Deterministic JSON report (sorted keys, stable order)
console.log(toReport([report]));
```

CLI:

```bash
node bin/tickprobe.js run --clock all --samples 5000
node bin/tickprobe.js run --json
node bin/tickprobe.js run --clock date --samples 100 --json
```

## API

| Signature | Description |
| --- | --- |
| `probeClock(clockFn, {samples=1000, intervalMs=0, jitterFrac=0, name?}) -> report` | Sample `clockFn` `samples` times (with optional pacing) and characterize it. Returns `{name?, monotonic, backwardJumps: number[], minPositiveDelta: number\|null, maxDelta, samples, frozenSegments: [start,end][], invalidReads}`. A clock may signal exhaustion by returning `undefined`, ending the sampling loop early. Non-finite readings (NaN, ±Infinity) are counted in `invalidReads` and never corrupt the delta analysis. A throwing `clockFn` propagates; `probeClock` does not catch. |
| `makeDateNow() -> clockFn` | Probe factory wrapping `Date.now` (ms). The returned function carries `probeName: "Date.now"`. |
| `makePerformanceNow() -> clockFn` | Probe factory wrapping `performance.now` (fractional ms). `probeName: "performance.now"`. |
| `makeHrtimeBigint() -> clockFn` | Probe factory wrapping `process.hrtime.bigint`, converted to microseconds as a plain number. `probeName: "process.hrtime.bigint"`. |
| `compareClocks(probeA, probeB, {toleranceMs=1, samples=1000}) -> {maxAbsDiff, withinTolerance, firstDivergence}` | Call both clocks pairwise by call index; report the largest absolute difference, whether it ever exceeded tolerance, and the first index where it did (`null` if never). |
| `toReport(probes[]) -> string` | Deterministic JSON string of an array of probe reports: object keys recursively sorted, array order preserved. `JSON.parse` then re-serialize yields the identical string. |

### Report semantics

- `monotonic` — `true` iff every reading is >= the previous one.
- `backwardJumps` — the reading value at each moment the clock regressed, in occurrence order.
- `frozenSegments` — runs of consecutive identical readings, folded into `[t, t]` intervals (a single repeated value is `[t, t]`; adjacent runs are never merged if the reading changed in between).
- `minPositiveDelta` — smallest strictly positive consecutive delta; `null` if the clock never advanced.
- `maxDelta` — largest absolute consecutive delta observed.
- `invalidReads` — number of non-finite readings (NaN, ±Infinity) encountered; defaults to `0`. When `invalidReads > 0`, `monotonic` is `false` and `minPositiveDelta` is `null`.

## Design notes

- **Deterministic core, thin shell.** All judgment logic lives in `probeClock`/`compareClocks` and operates on whatever callable you inject. Tests use scripted fake clocks; real clocks appear only in smoke tests and the CLI. No sleeping in the default path: `intervalMs=0` samples as densely as the loop allows.
- **Exhaustion protocol.** An injected clock returning `undefined` ends sampling. `samples` in the report reflects readings actually taken, so short scripted sequences produce faithful reports.
- **Report stability.** `toReport` recursively sorts object keys and preserves array order, so identical probe data always serializes byte-for-byte identically — safe for golden-file diffing across runs and machines.
- **Pause sensitivity.** Frozen segments expose clocks that stop during sleep or throttling without inventing reads; backward jumps expose clocks that are corrected in reverse. Together they form a small taxonomy of real clock misbehavior: regression, freezing, and coarse resolution.

## License

MIT — see [LICENSE](./LICENSE).
