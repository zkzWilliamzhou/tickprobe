// tickprobe — probe the real semantics of clocks in any JS runtime.
// Zero dependencies, synchronous, deterministic logic over injected clocks.

/**
 * Probe a clock function and characterize its real semantics.
 *
 * @param {() => number} clockFn - zero-arg function returning a numeric reading
 * @param {{samples?: number, intervalMs?: number, jitterFrac?: number, name?: string}} [options]
 * @returns {{
 *   name: string|undefined,
 *   monotonic: boolean,
 *   backwardJumps: number[],
 *   minPositiveDelta: number|null,
 *   maxDelta: number,
 *   samples: number,
 *   frozenSegments: [number, number][]
 * }}
 */
export function probeClock(clockFn, options = {}) {
  const {
    samples = 1000,
    intervalMs = 0,
    jitterFrac = 0,
    name = clockFn.probeName,
  } = options;

  const readings = [];
  let invalidReads = 0;
  for (let i = 0; i < samples; i++) {
    const value = clockFn();
    // A clock may signal exhaustion by returning undefined (scripted/test clocks).
    if (value === undefined) break;
    if (!Number.isFinite(value)) {
      // Non-finite readings (NaN, ±Infinity) are recorded as invalid rather
      // than silently corrupting the delta analysis.
      invalidReads++;
      if (intervalMs > 0) {
        busySleep(intervalMs);
      }
      continue;
    }
    readings.push(value);
    if (intervalMs > 0) {
      let wait = intervalMs;
      if (jitterFrac > 0) {
        const spread = intervalMs * jitterFrac;
        wait = intervalMs + (Math.random() * 2 - 1) * spread;
      }
      busySleep(wait);
    }
  }

  const n = readings.length;

  const backwardJumps = [];
  const frozenSegments = [];
  let minPositiveDelta = null;
  let maxDelta = 0;
  let monotonic = true;

  for (let i = 1; i < n; i++) {
    const delta = readings[i] - readings[i - 1];
    if (delta < 0) {
      monotonic = false;
      backwardJumps.push(readings[i]);
    } else if (delta === 0) {
      const last = frozenSegments[frozenSegments.length - 1];
      if (last && last[1] === readings[i]) {
        last[1] = readings[i];
      } else {
        frozenSegments.push([readings[i], readings[i]]);
      }
    } else {
      if (minPositiveDelta === null || delta < minPositiveDelta) {
        minPositiveDelta = delta;
      }
    }
    if (delta > maxDelta) {
      maxDelta = delta;
    }
  }

  if (invalidReads > 0) {
    monotonic = false;
    minPositiveDelta = null;
  }

  const report = {
    monotonic,
    backwardJumps,
    minPositiveDelta,
    maxDelta,
    samples: n,
    frozenSegments,
    invalidReads,
  };
  if (name !== undefined) {
    report.name = name;
  }
  return report;
}

// Dense-wait helper: intervalMs is a hint, implemented with a busy loop so it
// also works where timers are coarse. At intervalMs=0 this is a no-op.
function busySleep(ms) {
  if (ms <= 0) return;
  const target = Date.now() + ms;
  while (Date.now() < target) {
    // spin
  }
}

/**
 * Probe factory for Date.now (milliseconds).
 */
export function makeDateNow() {
  const fn = () => Date.now();
  fn.probeName = "Date.now";
  return fn;
}

/**
 * Probe factory for performance.now (fractional milliseconds).
 */
export function makePerformanceNow() {
  const fn = () => performance.now();
  fn.probeName = "performance.now";
  return fn;
}

/**
 * Probe factory for process.hrtime.bigint, converted to microseconds (number).
 */
export function makeHrtimeBigint() {
  const fn = () => Number(process.hrtime.bigint() / 1000n);
  fn.probeName = "process.hrtime.bigint";
  return fn;
}

/**
 * Compare two clock probes pairwise by call index.
 *
 * @param {() => number} probeA
 * @param {() => number} probeB
 * @param {{toleranceMs?: number, samples?: number}} [options]
 * @returns {{maxAbsDiff: number, withinTolerance: boolean, firstDivergence: number|null}}
 */
export function compareClocks(probeA, probeB, options = {}) {
  const { toleranceMs = 1, samples = 1000 } = options;
  let maxAbsDiff = 0;
  let firstDivergence = null;
  for (let i = 0; i < samples; i++) {
    const a = probeA();
    const b = probeB();
    const diff = Math.abs(a - b);
    if (diff > maxAbsDiff) {
      maxAbsDiff = diff;
    }
    if (diff > toleranceMs && firstDivergence === null) {
      firstDivergence = i;
    }
  }
  return {
    maxAbsDiff,
    withinTolerance: firstDivergence === null,
    firstDivergence,
  };
}

/**
 * Serialize an array of probe results into a deterministic JSON string:
 * object keys sorted, arrays keep their (already deterministic) order.
 *
 * @param {Array<object>} probes
 * @returns {string}
 */
export function toReport(probes) {
  return JSON.stringify(stabilize({ probes }));
}

function stabilize(value) {
  if (Array.isArray(value)) {
    return value.map(stabilize);
  }
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = stabilize(value[key]);
    }
    return out;
  }
  return value;
}
