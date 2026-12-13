import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * FC2-6, kept this way by a test over the source rather than an ESLint rule, so the old sites can sit in a baseline
 * that only shrinks: new code says failures through failureText or toastError, never an error's own .message, and a
 * button says "Try again", never "Retry".
 */
const src = resolve(__dirname, "../..");
const RAW = /\b(?:toast(?:\.\w+)?|setError|setProblem)\([^;]*?\.message\b/g;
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

  it("adds no raw error text to a toast or an error line (use failureText or toastError)", () => {
    const allowed = JSON.parse(readFileSync(resolve(__dirname, "raw-error-baseline.json"), "utf8")) as Record<string, number>;
    const over = files
      .map(({ file, text }) => ({ file, count: text.match(RAW)?.length ?? 0 }))
      .filter(({ file, count }) => count > (allowed[file] ?? 0));
    expect(over).toEqual([]);
  });

  it("labels no button or toast action Retry (say Try again)", () => {
    expect(files.filter(({ text }) => RETRY.test(text)).map(({ file }) => file)).toEqual([]);
  });
});
