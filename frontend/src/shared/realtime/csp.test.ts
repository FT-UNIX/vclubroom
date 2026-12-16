import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** nginx's policy for what it serves itself (frontend/nginx/default.conf). */
const nginx = readFileSync(join(__dirname, "../../../nginx/default.conf"), "utf8");
const policy = nginx.match(/Content-Security-Policy "([^"]+)"/)?.[1] ?? "";
const directive = (name: string) => policy.split(";").map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) ?? "";

describe("the content security policy nginx sends (#1740)", () => {
  it("lets the live connection start its heartbeat Worker from a blob, and push's /sw.js", () => {
    expect(directive("worker-src").split(" ")).toEqual(["worker-src", "'self'", "blob:"]);
  });

  it("still runs scripts only from Clubroom itself", () => {
    expect(directive("script-src")).toBe("script-src 'self'");
  });
});
