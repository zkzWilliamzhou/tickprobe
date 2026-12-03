#!/usr/bin/env node
// tickprobe CLI — probe clock semantics in the current JS runtime.
// Usage: node bin/tickprobe.js run [--samples N] [--clock date|performance|hrtime|all] [--json]
// No network, no file writes. Human-readable table by default, JSON with --json.

import { probeClock, makeDateNow, makePerformanceNow, makeHrtimeBigint, toReport } from "../src/index.js";

const USAGE = `tickprobe — cross-runtime clock probe

Usage:
  node bin/tickprobe.js run [--samples N] [--clock date|performance|hrtime|all] [--json]

Options:
  --samples N     number of readings per clock (default 1000)
  --clock NAME    which clock to probe: date, performance, hrtime, or all (default all)
  --json          machine-readable JSON output
  -h, --help      show this help
`;

function parseArgs(argv) {
  const args = { samples: 1000, clock: "all", json: false };
  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === "--samples") {
      const next = argv[i + 1];
      const n = Number(next);
      if (next === undefined || !Number.isInteger(n) || n < 1) {
        fail(`--samples requires a positive integer, got: ${next ?? "(missing)"}`);
      }
      if (n > 10000000) {
        fail(`--samples must be <= 10000000 (10M), got: ${n}`);
      }
      args.samples = n;
      i += 2;
    } else if (arg === "--clock") {
      const next = argv[i + 1];
      if (next === undefined) {
        fail("--clock requires a value: date | performance | hrtime | all");
      }
      if (!["date", "performance", "hrtime", "all"].includes(next)) {
        fail(`unknown --clock value: ${next}`);
      }
      args.clock = next;
      i += 2;
    } else if (arg === "--json") {
      args.json = true;
      i += 1;
    } else if (arg === "-h" || arg === "--help") {
      process.stdout.write(USAGE);
      process.exit(0);
    } else if (arg === "run") {
      i += 1;
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }
  return args;
}

function fail(message) {
  process.stderr.write(`tickprobe: error: ${message}\n${USAGE}`);
  process.exit(2);
}

function runProbes(args) {
  const factories = [];
  if (args.clock === "all" || args.clock === "date") factories.push(makeDateNow);
  if (args.clock === "all" || args.clock === "performance") factories.push(makePerformanceNow);
  if (args.clock === "all" || args.clock === "hrtime") factories.push(makeHrtimeBigint);
  return factories.map((make) => probeClock(make(), { samples: args.samples }));
}

function printTable(probes) {
  const header = ["name", "monotonic", "backwardJumps", "minPositiveDelta", "maxDelta", "frozenSegments"];
  const rows = probes.map((p) => [
    p.name ?? "-",
    String(p.monotonic),
    String(p.backwardJumps.length),
    p.minPositiveDelta === null ? "null" : String(p.minPositiveDelta),
    String(p.maxDelta),
    String(p.frozenSegments.length),
  ]);
  const widths = header.map((h, c) =>
    Math.max(h.length, ...rows.map((r) => r[c].length))
  );
  const line = (cells) =>
    cells.map((cell, c) => cell.padEnd(widths[c])).join("  ").trimEnd();
  process.stdout.write(line(header) + "\n");
  process.stdout.write(widths.map((w) => "-".repeat(w)).join("  ") + "\n");
  for (const row of rows) {
    process.stdout.write(line(row) + "\n");
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const probes = runProbes(args);
  if (args.json) {
    process.stdout.write(toReport(probes) + "\n");
  } else {
    printTable(probes);
  }
}

main();
