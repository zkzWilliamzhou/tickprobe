import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

import {
  probeClock,
  makeDateNow,
  makePerformanceNow,
  makeHrtimeBigint,
  compareClocks,
  toReport,
} from "../src/index.js";

const BIN_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "bin",
  "tickprobe.js"
);

// ---------- helpers: controlled fake clocks ----------

// A fake clock that returns the queued readings verbatim, one per call.
// Signals exhaustion by returning undefined (probeClock stops on it).
function scriptedClock(readings) {
  let i = 0;
  const fn = () => {
    if (i >= readings.length) return undefined;
    const v = readings[i];
    i += 1;
    return v;
  };
  fn.calls = () => i;
  return fn;
}

// ---------- probeClock: monotonicity & backwardJumps ----------

test("probeClock marks strictly increasing readings as monotonic", () => {
  const probe = probeClock(scriptedClock([10, 20, 30, 40]));
  assert.equal(probe.monotonic, true);
  assert.deepEqual(probe.backwardJumps, []);
  assert.equal(probe.samples, 4);
});

test("probeClock detects a backward jump and records the moment", () => {
  const probe = probeClock(scriptedClock([10, 20, 5, 7]));
  assert.equal(probe.monotonic, false);
  assert.deepEqual(probe.backwardJumps, [5]);
});

test("probeClock records every backward jump moment in order", () => {
  const probe = probeClock(scriptedClock([100, 90, 95, 80, 85, 70]));
  assert.equal(probe.monotonic, false);
  assert.deepEqual(probe.backwardJumps, [90, 80, 70]);
});

test("probeClock backwardJump carries no duplicate for repeated regressions at same reading", () => {
  // 50 -> 40 -> 40: second sample is a jump to 40, third is frozen at 40 (no new jump)
  const probe = probeClock(scriptedClock([50, 40, 40]));
  assert.deepEqual(probe.backwardJumps, [40]);
});

// ---------- probeClock: frozenSegments ----------

test("probeClock folds consecutive identical readings into [t, t] segments", () => {
  const probe = probeClock(scriptedClock([5, 5, 5, 6, 6, 7]));
  assert.deepEqual(probe.frozenSegments, [
    [5, 5],
    [6, 6],
  ]);
});

test("probeClock reports no frozenSegments for strictly increasing readings", () => {
  const probe = probeClock(scriptedClock([1, 2, 3, 4]));
  assert.deepEqual(probe.frozenSegments, []);
});

test("probeClock folds a frozen run even when the clock starts frozen", () => {
  const probe = probeClock(scriptedClock([9, 9, 9, 9]));
  assert.deepEqual(probe.frozenSegments, [[9, 9]]);
  assert.equal(probe.monotonic, true);
});

// ---------- probeClock: minPositiveDelta / maxDelta ----------

test("probeClock computes minPositiveDelta and maxDelta", () => {
  const probe = probeClock(scriptedClock([0, 10, 12, 100]));
  assert.equal(probe.minPositiveDelta, 2);
  // largest absolute consecutive delta: |100 - 12|
  assert.equal(probe.maxDelta, 88);
});

test("probeClock ignores non-positive deltas for minPositiveDelta", () => {
  const probe = probeClock(scriptedClock([10, 10, 13, 11]));
  assert.equal(probe.minPositiveDelta, 3);
  // largest absolute consecutive delta: |13 - 10|
  assert.equal(probe.maxDelta, 3);
});

test("probeClock returns null minPositiveDelta when never advancing", () => {
  const probe = probeClock(scriptedClock([7, 7, 7]));
  assert.equal(probe.minPositiveDelta, null);
  assert.equal(probe.maxDelta, 0);
});

test("probeClock single sample yields null minPositiveDelta and zero maxDelta", () => {
  const probe = probeClock(scriptedClock([42]), { samples: 1 });
  assert.equal(probe.samples, 1);
  assert.equal(probe.minPositiveDelta, null);
  assert.equal(probe.maxDelta, 0);
  assert.deepEqual(probe.backwardJumps, []);
  assert.deepEqual(probe.frozenSegments, []);
});

// ---------- probeClock: options ----------

test("probeClock samples option limits the number of readings", () => {
  const clock = scriptedClock([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const probe = probeClock(clock, { samples: 4 });
  assert.equal(probe.samples, 4);
  assert.equal(clock.calls(), 4);
});

test("probeClock intervalMs option is accepted (dense loop allowed at 0)", () => {
  const probe = probeClock(scriptedClock([1, 2, 3]), { intervalMs: 0, jitterFrac: 0 });
  assert.equal(probe.samples, 3);
});

test("probeClock accepts a name option and returns it", () => {
  const probe = probeClock(scriptedClock([1, 2]), { name: "fake" });
  assert.equal(probe.name, "fake");
});

// ---------- probeClock factories (real smoke tests) ----------

test("makeDateNow probe smoke: real Date.now is non-decreasing", () => {
  const probe = probeClock(makeDateNow(), { samples: 50 });
  assert.equal(probe.name, "Date.now");
  assert.equal(probe.samples, 50);
  // Real Date.now in a fast loop is monotonic in practice
  assert.equal(probe.monotonic, true);
  assert.equal(typeof probe.maxDelta, "number");
  assert.ok(probe.maxDelta >= 0);
});

test("makePerformanceNow probe smoke: real performance.now is monotonic with positive resolution", () => {
  const probe = probeClock(makePerformanceNow(), { samples: 200 });
  assert.equal(probe.name, "performance.now");
  assert.equal(probe.monotonic, true);
  assert.deepEqual(probe.backwardJumps, []);
  if (probe.minPositiveDelta !== null) {
    assert.ok(probe.minPositiveDelta > 0);
  }
});

test("makeHrtimeBigint probe smoke: converted to microseconds as finite numbers", () => {
  const now = makeHrtimeBigint();
  const a = now();
  const b = now();
  assert.equal(typeof a, "number");
  assert.ok(Number.isFinite(a));
  assert.ok(b >= a);
  const probe = probeClock(makeHrtimeBigint(), { samples: 200 });
  assert.equal(probe.name, "process.hrtime.bigint");
  assert.equal(probe.monotonic, true);
});

// ---------- compareClocks ----------

test("compareClocks computes maxAbsDiff and tolerance verdict", () => {
  const a = scriptedClock([0, 10, 20]);
  const b = scriptedClock([0, 12, 19]);
  const result = compareClocks(a, b, { toleranceMs: 3 });
  assert.equal(result.maxAbsDiff, 2);
  assert.equal(result.withinTolerance, true);
});

test("compareClocks flags divergence beyond tolerance with firstDivergence", () => {
  const a = scriptedClock([0, 10, 20]);
  const b = scriptedClock([0, 25, 20]);
  const result = compareClocks(a, b, { toleranceMs: 1 });
  assert.equal(result.maxAbsDiff, 15);
  assert.equal(result.withinTolerance, false);
  assert.equal(result.firstDivergence, 1);
});

test("compareClocks firstDivergence is null when always within tolerance", () => {
  const a = scriptedClock([0, 10, 20]);
  const b = scriptedClock([0, 10.5, 20.5]);
  const result = compareClocks(a, b, { toleranceMs: 1 });
  assert.equal(result.withinTolerance, true);
  assert.equal(result.firstDivergence, null);
});

test("compareClocks pairs samples by call index and stops at the shorter clock", () => {
  const a = scriptedClock([0, 5, 999]);
  const b = scriptedClock([0, 6]);
  const result = compareClocks(a, b, { toleranceMs: 1 });
  // Only 2 paired samples are compared
  assert.equal(result.maxAbsDiff, 1);
  assert.equal(result.withinTolerance, true);
});

// ---------- toReport ----------

test("toReport outputs deterministic JSON stable across re-parse", () => {
  const probes = [
    probeClock(scriptedClock([5, 5, 9, 3]), { name: "fake-a" }),
    probeClock(scriptedClock([1, 2, 2, 3]), { name: "fake-b" }),
  ];
  const report1 = toReport(probes);
  const report2 = toReport(probes);
  assert.equal(report1, report2);
  // JSON.parse then re-serialize must be identical
  const roundTrip = JSON.stringify(JSON.parse(report1));
  assert.equal(roundTrip, report1);
});

test("toReport sorts keys so output is key-ordered deterministically", () => {
  const probe = probeClock(scriptedClock([1, 2]), { name: "k" });
  const report = toReport([probe]);
  const parsed = JSON.parse(report);
  const keys = Object.keys(parsed.probes[0]);
  const sorted = [...keys].sort();
  assert.deepEqual(keys, sorted);
});

// ---------- CLI ----------

test("CLI run --json outputs parseable JSON with all three clocks", () => {
  const res = spawnSync(process.execPath, [BIN_PATH, "run", "--json"], {
    encoding: "utf8",
    timeout: 30000,
  });
  assert.equal(res.status, 0, `CLI failed: ${res.stderr}`);
  const parsed = JSON.parse(res.stdout);
  assert.ok(Array.isArray(parsed.probes));
  assert.equal(parsed.probes.length, 3);
  const names = parsed.probes.map((p) => p.name).sort();
  assert.deepEqual(names, [
    "Date.now",
    "performance.now",
    "process.hrtime.bigint",
  ]);
});

test("CLI unknown flag exits with code 2 and an error on stderr", () => {
  const res = spawnSync(process.execPath, [BIN_PATH, "run", "--bogus"], {
    encoding: "utf8",
    timeout: 30000,
  });
  assert.equal(res.status, 2);
  assert.ok(res.stderr.includes("--bogus"));
});

test("CLI --clock date filters to a single clock probe", () => {
  const res = spawnSync(process.execPath, [BIN_PATH, "run", "--clock", "date", "--json"], {
    encoding: "utf8",
    timeout: 30000,
  });
  assert.equal(res.status, 0, `CLI failed: ${res.stderr}`);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.probes.length, 1);
  assert.equal(parsed.probes[0].name, "Date.now");
});

test("CLI --samples N is honored", () => {
  const res = spawnSync(
    process.execPath,
    [BIN_PATH, "run", "--clock", "date", "--samples", "10", "--json"],
    { encoding: "utf8", timeout: 30000 }
  );
  assert.equal(res.status, 0, `CLI failed: ${res.stderr}`);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.probes[0].samples, 10);
});

// ---------- probeClock: non-finite readings (invalidReads) ----------

test("probeClock counts NaN readings as invalidReads and flags non-monotonic", () => {
  const clock = scriptedClock([NaN, NaN, NaN]);
  const probe = probeClock(clock);
  assert.equal(probe.invalidReads, 3);
  assert.equal(probe.monotonic, false);
  assert.equal(probe.minPositiveDelta, null);
  // no NaN leaks into JSON
  const json = toReport([probe]);
  assert.ok(!json.includes("NaN"));
});

test("probeClock counts Infinity readings as invalidReads with sane report", () => {
  const clock = scriptedClock([1, Infinity, 3]);
  const probe = probeClock(clock);
  assert.equal(probe.invalidReads, 1);
  assert.equal(probe.monotonic, false);
  assert.equal(probe.minPositiveDelta, null);
  assert.deepEqual(probe.backwardJumps, []);
});

test("probeClock invalidReads defaults to 0 for finite clocks", () => {
  const probe = probeClock(scriptedClock([1, 2, 3]));
  assert.equal(probe.invalidReads, 0);
  assert.equal(probe.monotonic, true);
});

// ---------- CLI --samples cap ----------

test("CLI --samples above 10M exits with code 2 and deterministic error", () => {
  const res = spawnSync(
    process.execPath,
    [BIN_PATH, "run", "--clock", "date", "--samples", "999999999999"],
    { encoding: "utf8", timeout: 30000 }
  );
  assert.equal(res.status, 2);
  assert.ok(res.stderr.includes("--samples must be <= 10000000"));
});
