// #829 (E43-S21): the soak's verdict, from scripts/soak.sh's stats log (one "epoch-seconds,memory" line every 30 s,
// memory as docker stats prints it, "123.4MiB / 256MiB") and the container's restart count and OOM flag.
// Pass: no restarts, no OOM kill, and after the warm-up memory grows by less than 10 MB an hour (a least-squares line
// through the samples, so one spike or one GC doesn't decide it).
//
//   node web/scripts/soak-verdict.mjs <stats.csv> <restartCount> <oomKilled>
import { readFileSync } from "node:fs";

export const WARM_UP_S = 30 * 60;
export const MAX_GROWTH_MB_PER_HOUR = 10;

/** docker stats' usage ("123.4MiB / 256MiB", "1.2GiB / …", "980KiB / …") in MB (MiB). */
export function usedMb(stat) {
  const match = /^\s*([\d.]+)\s*([KMG]i?B|B)/.exec(stat);
  if (!match) return null;
  const value = Number(match[1]);
  const unit = match[2].replace("i", "");
  return unit === "GB" ? value * 1024 : unit === "MB" ? value : unit === "KB" ? value / 1024 : value / 1024 / 1024;
}

/** The samples as [seconds since the first, MB]; lines that can't be read (a container restarting) are left out. */
export function samples(csv) {
  const rows = csv.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
    const at = line.indexOf(",");
    return [Number(line.slice(0, at)), usedMb(line.slice(at + 1))];
  }).filter(([t, mb]) => Number.isFinite(t) && mb !== null);
  const start = rows[0]?.[0] ?? 0;
  return rows.map(([t, mb]) => [t - start, mb]);
}

/** Least-squares growth in MB an hour over the samples after the warm-up; null with fewer than 2. */
export function growthPerHour(points, warmUp = WARM_UP_S) {
  const after = points.filter(([t]) => t >= warmUp);
  if (after.length < 2) return null;
  const n = after.length;
  const meanT = after.reduce((s, [t]) => s + t, 0) / n;
  const meanM = after.reduce((s, [, m]) => s + m, 0) / n;
  const num = after.reduce((s, [t, m]) => s + (t - meanT) * (m - meanM), 0);
  const den = after.reduce((s, [t]) => s + (t - meanT) ** 2, 0);
  return den === 0 ? 0 : (num / den) * 3600;
}

export function verdict(points, restarts, oomKilled) {
  const peak = points.reduce((max, [, m]) => Math.max(max, m), 0);
  const growth = growthPerHour(points);
  const reasons = [];
  if (restarts > 0) reasons.push(`it restarted ${restarts} time${restarts === 1 ? "" : "s"}`);
  if (oomKilled) reasons.push("it was killed for memory (OOM)");
  if (growth === null) reasons.push("too few samples after the warm-up to tell");
  else if (growth >= MAX_GROWTH_MB_PER_HOUR) reasons.push(`memory grows ${growth.toFixed(1)} MB an hour after the warm-up`);
  return { pass: reasons.length === 0, peak, growth, samples: points.length, reasons };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [file, restarts = "0", oom = "false"] = process.argv.slice(2);
  const result = verdict(samples(readFileSync(file, "utf8")), Number(restarts), oom === "true");
  const hours = (result.samples * 30) / 3600;
  console.log(`samples: ${result.samples} (about ${hours.toFixed(1)} h), peak ${result.peak.toFixed(1)} MB`);
  console.log(`growth after the ${WARM_UP_S / 60}-minute warm-up: ${result.growth === null ? "unknown" : `${result.growth.toFixed(2)} MB an hour`}`);
  console.log(`restarts: ${restarts}, OOM killed: ${oom}`);
  console.log(result.pass ? "PASS" : `FAIL: ${result.reasons.join("; ")}`);
  process.exitCode = result.pass ? 0 : 1;
}
