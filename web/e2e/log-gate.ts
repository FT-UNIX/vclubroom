import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
 * E43-S18 (#826): the Next.js server says nothing while it works. A quiet run's log is the startup banner and nothing
 * else, so any other line is something to look at: a warning, a hydration or dynamic-usage error, an unhandled
 * rejection, a console.error from our code, or a restart (the banner again). The e2e run fails on them, and so does
 * the soak (E43-S21), from the same rules.
 *
 * E2E_FRONTEND_CONTAINER names the stack's frontend container (e43s03-stack-frontend-1); without it the gate is off,
 * and says so. Its log is read from when the run started, with docker's timestamps.
 *
 * A test that makes the server log on purpose (the API hung or stopped, #828) allows those lines for its own time only
 * (allowDuring): the same line at any other moment of the run is a real problem, and fails it.
 */

/** Lines that are fine at any time: none yet. An entry needs the reason next to it, and the test that expects that line. */
export const ALLOWED: readonly RegExp[] = [];

/** A rule allowed between two moments, as a test writes it down for the gate. */
export interface Window { rule: RegExp; from: Date; to: Date }

const TIMESTAMP = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) ?/;

/** The log lines that aren't fine. Blank lines, docker's timestamps and the ANSI colours Next.js adds are ignored. */
export function findings(log: string, allowed: readonly RegExp[] = ALLOWED, windows: readonly Window[] = []): string[] {
  return log.split("\n").flatMap((raw) => {
    const stamp = TIMESTAMP.exec(raw);
    const at = stamp ? new Date(stamp[1]!) : undefined;
    const line = raw.slice(stamp?.[0].length ?? 0).replace(/\x1b\[[0-9;]*m/g, "").trimEnd();   // eslint-disable-line no-control-regex
    if (line.trim() === "" || allowed.some((rule) => rule.test(line))) return [];
    if (at && windows.some((w) => w.from <= at && at <= w.to && w.rule.test(line))) return [];
    return [line];
  });
}

/** The container's log since `since`, timestamped: stdout and stderr together, which `docker logs` keeps apart. */
export function containerLog(container: string, since: Date): string {
  return execFileSync("sh", ["-c", 'docker logs --timestamps --since "$1" "$2" 2>&1', "log-gate", since.toISOString(), container], { encoding: "utf8" });
}

/** From a test: lines matching `rule` are expected between `from` and `to`, and only then. A no-op when the gate is off. */
export function allowDuring(rule: RegExp, from: Date, to: Date): void {
  const file = process.env.E2E_LOG_GATE_WINDOWS;
  if (file) appendFileSync(file, `${JSON.stringify({ source: rule.source, flags: rule.flags, from: from.toISOString(), to: to.toISOString() })}\n`);
}

function readWindows(file: string): Window[] {
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => {
    const { source, flags, from, to } = JSON.parse(line) as { source: string; flags: string; from: string; to: string };
    return { rule: new RegExp(source, flags), from: new Date(from), to: new Date(to) };
  });
}

/** Playwright's global setup: notes the start, and returns the teardown that reads the log and fails the run. */
export default function logGate(): (() => void) | undefined {
  const container = process.env.E2E_FRONTEND_CONTAINER;
  if (!container) {
    console.log("Log gate off: set E2E_FRONTEND_CONTAINER to the stack's frontend container to check its log.");
    return undefined;
  }
  const since = new Date(Date.now() - 1_000);                     // docker's clock is the host's; a second's slack
  // The tests' windows, in a file: they run in workers, which get this process's environment
  const windowsFile = path.join(tmpdir(), `clubroom-log-gate-${process.pid}.jsonl`);
  writeFileSync(windowsFile, "");
  process.env.E2E_LOG_GATE_WINDOWS = windowsFile;
  return () => {
    const windows = readWindows(windowsFile);
    rmSync(windowsFile, { force: true });
    const found = findings(containerLog(container, since), ALLOWED, windows);
    if (found.length > 0) {
      throw new Error(`The frontend server logged ${found.length} line${found.length === 1 ? "" : "s"} during the run `
        + `(e2e/log-gate.ts):\n${found.slice(0, 40).join("\n")}${found.length > 40 ? `\n… and ${found.length - 40} more` : ""}`);
    }
    const expected = windows.length ? ` (lines a test expected were allowed during ${windows.length} window${windows.length === 1 ? "" : "s"})` : "";
    console.log(`Log gate: ${container} logged nothing unexpected during the run${expected}.`);
  };
}
