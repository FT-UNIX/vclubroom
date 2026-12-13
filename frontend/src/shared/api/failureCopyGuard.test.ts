import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * FC2-6 and FC2-7, kept this way by a test over the source rather than an ESLint rule, so the old sites can sit in a
 * baseline that only shrinks (failure-copy-baseline.json; lower a file's count when you fix it): new code says failures
 * through failureText, toastError or failureLine, never an error's own .message; a button says "Try again", never
 * "Retry"; and a pressed button is aria-disabled while it works, never disabled (FC2-5: disabled drops focus).
 */
const src = resolve(__dirname, "../..");
const RAW = /\b(?:toast(?:\.\w+)?|setError|setProblem)\([^;]*?\.message\b/g;
// MG-1 (#1420): any .message at all, outside shared/api/errors.ts (where failureText decides what may be shown): raw
// text reached the screen through state (usePendingSends) without passing a toast or setError
const ANY_MESSAGE = /\.message\b/g;
const PENDING = /disabled=\{[^}]*\bisPending\b[^}]*\}/g;
const RETRY = /(?:label:\s*["']Retry|>\s*Retry(?:\s+all)?\s*<)/;   // no g: .test() would carry lastIndex across files

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.|\.d\.ts$/.test(entry.name) ? [path] : [];
  });
}

describe("failure copy guard (FC2-6)", () => {
  const files = sources(src).map((path) => ({ file: relative(src, path), text: readFileSync(path, "utf8") }));

  const baseline = JSON.parse(readFileSync(resolve(__dirname, "failure-copy-baseline.json"), "utf8")) as Record<string, Record<string, number>>;
  const over = (pattern: RegExp, allowed: Record<string, number>) => files
    .map(({ file, text }) => ({ file, count: text.match(pattern)?.length ?? 0 }))
    .filter(({ file, count }) => count > (allowed[file] ?? 0));

  it("adds no raw error text to a toast or an error line (use failureText, toastError or failureLine)", () => {
    expect(over(RAW, baseline.rawMessage!)).toEqual([]);
  });

  it("reads no more .message outside errors.ts (MG-1: say failures through failureText)", () => {
    expect(over(ANY_MESSAGE, baseline.anyMessage!).filter(({ file }) => file !== "shared/api/errors.ts")).toEqual([]);
  });

  it("disables no more buttons while they work (aria-disabled, FC2-5)", () => {
    expect(over(PENDING, baseline.disabledWhilePending!)).toEqual([]);
  });

  it("labels no button or toast action Retry (say Try again)", () => {
    expect(files.filter(({ text }) => RETRY.test(text)).map(({ file }) => file)).toEqual([]);
  });
});
