import { execFileSync } from "node:child_process";

/*
 * E43-S18 (#826): the Next.js server says nothing while it works. A quiet run's log is the startup banner and nothing
 * else, so any other line is something to look at: a warning, a hydration or dynamic-usage error, an unhandled
 * rejection, a console.error from our code, or a restart (the banner again). The e2e run fails on them, and so does
 * the soak (E43-S21), from the same rules.
 *
 * E2E_FRONTEND_CONTAINER names the stack's frontend container (e43s03-stack-frontend-1); without it the gate is off,
 * and says so. Its log is read from when the run started.
 */

/** Lines that are fine: none yet. An entry needs the reason next to it, and the test that expects that line. */
export const ALLOWED: readonly RegExp[] = [];

/** The log lines that aren't fine. Blank lines and the ANSI colours Next.js adds are ignored. */
export function findings(log: string, allowed: readonly RegExp[] = ALLOWED): string[] {
  return log.split("\n")
    .map((line) => line.replace(/\x1b\[[0-9;]*m/g, "").trimEnd())    // eslint-disable-line no-control-regex
    .filter((line) => line.trim() !== "" && !allowed.some((rule) => rule.test(line)));
}

/** The container's log since `since`: stdout and stderr together, which `docker logs` keeps apart. */
export function containerLog(container: string, since: Date): string {
  return execFileSync("sh", ["-c", 'docker logs --since "$1" "$2" 2>&1', "log-gate", since.toISOString(), container], { encoding: "utf8" });
}

/** Playwright's global setup: notes the start, and returns the teardown that reads the log and fails the run. */
export default function logGate(): (() => void) | undefined {
  const container = process.env.E2E_FRONTEND_CONTAINER;
  if (!container) {
    console.log("Log gate off: set E2E_FRONTEND_CONTAINER to the stack's frontend container to check its log.");
    return undefined;
  }
  const since = new Date(Date.now() - 1_000);                     // docker's clock is the host's; a second's slack
  return () => {
    const found = findings(containerLog(container, since));
    if (found.length > 0) {
      throw new Error(`The frontend server logged ${found.length} line${found.length === 1 ? "" : "s"} during the run `
        + `(e2e/log-gate.ts):\n${found.slice(0, 40).join("\n")}${found.length > 40 ? `\n… and ${found.length - 40} more` : ""}`);
    }
    console.log(`Log gate: ${container} logged nothing during the run.`);
  };
}
