import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AREAS, consentLine } from "./scopes";

/**
 * #1026: the consent page and the token dialog word every area the server issues tokens for, and nothing else. A new
 * area on the server without a line here would otherwise be allowed unseen ("Unknown access" is only the last guard).
 */
// node:path, not new URL(…, import.meta.url): Vite reads that form as an asset to bundle
const repo = (path: string) => resolve(dirname(fileURLToPath(import.meta.url)), "../../../..", path);
const JAVA = repo("backend/src/main/java/pt/vclubroom/shared/security/ApiArea.java");
const RUST = repo("backend-rs/crates/platform/src/http/scope.rs");

function javaAreas(): string[] | null {
  if (!existsSync(JAVA)) return null;
  return [...readFileSync(JAVA, "utf8").matchAll(/^ {4}([A-Z_]+)\(/gm)].map((m) => m[1]!.toLowerCase());
}

function rustAreas(): string[] | null {
  if (!existsSync(RUST)) return null;
  const names = [...readFileSync(RUST, "utf8").matchAll(/= "([a-z_]+):(read|write)",/g)].map((m) => m[1]!);
  return [...new Set(names)];
}

describe("API areas (#1026)", () => {
  const ours = AREAS.map((area) => area.id).sort();

  it("match the server's, in both backends where they exist", () => {
    const servers = [javaAreas(), rustAreas()].filter((areas): areas is string[] => areas !== null);
    expect(servers.length).toBeGreaterThan(0);
    for (const areas of servers) expect([...areas].sort()).toEqual(ours);
  });

  it("each have a line for read and write", () => {
    for (const area of AREAS) {
      expect(consentLine(`${area.id}:read`)).toMatch(new RegExp(`^${area.label}: `));
      expect(consentLine(`${area.id}:write`)).toMatch(new RegExp(`^${area.label}: `));
    }
  });
});
