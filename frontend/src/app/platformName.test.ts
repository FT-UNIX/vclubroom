import { describe, expect, it } from "vitest";

/**
 * E63-S01 (U-45, RN-4): the platform is Clubroom. Nothing people see may say "Virtual Clubroom": the app's source
 * outside tests and comments, the page shell, the install manifest and the icons' titles.
 */
const OLD = /virtual[ -]clubroom/i;

const sources = import.meta.glob(["/src/**/*.{ts,tsx}", "!/src/**/*.test.{ts,tsx}", "!/src/test/**"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const shell = import.meta.glob(["/index.html", "/public/*.{webmanifest,svg,json}"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/** The code without its comments: block comments, and line comments that start a line or follow code after a space. */
function withoutComments(code: string) {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
}

describe("the platform's name (E63-S01)", () => {
  it("scans the app's source", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(100);
  });

  it("never says Virtual Clubroom in the app", () => {
    const found = Object.entries(sources).filter(([, code]) => OLD.test(withoutComments(code))).map(([file]) => file);
    expect(found).toEqual([]);
  });

  it("never says Virtual Clubroom in the page shell, the manifest or the icons", () => {
    expect(Object.keys(shell)).toContain("/index.html");
    const found = Object.entries(shell).filter(([, text]) => OLD.test(text)).map(([file]) => file);
    expect(found).toEqual([]);
  });
});
