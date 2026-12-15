import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * PT-8 (the 1.5.0 right-to-left sweep, audit/2026-12-14-rtl-sweep.md): a person's, club's, space's, event's, goal's,
 * file's or link's name put into a sentence goes through isolate(), personName() or clubName(), so a right-to-left
 * name can't drag the words around it. This reads the source of both apps: a template string with words in it whose
 * name-like value isn't wrapped fails, apart from the allow-list below (what screen readers read but nobody sees,
 * and text that isn't prose).
 */
const repo = resolve(__dirname, "../../../..");
const ROOTS = ["frontend/src", "web/app", "web/server"];

const NAME = /(?:^|[\s.?!(])(name|displayName|login|clubName|spaceName|requesterName|inviterName|ownerName|firstName|author|goalTitle|channelName|label|title)\s*(?:\?\?[^}]*)?$/;
// not drawn sentences: attributes, keys, addresses, logs, titles usePageTitle isolates itself
const NOT_PROSE = /aria-|\btitle=\{|\bkey=|\bid=|\bhtmlFor=|data-|className|console\.|new Error|queryKey|usePageTitle|pageTitle|document\.title|href|\bto=|navigate\(|encodeURIComponent|`\/|\$\{[^}]*\}\/|import /;
const COMMENT_ONLY = /^\s*(\/\/|\*|\/\*)/;
/** A name-like value as a whole JSX expression: `{e.addedBy.displayName ?? e.addedBy.login}`, `{channel.spaceName}`. */
const JSX_NAME = /(?:^|[\s.?!(])(name|displayName|login|clubName|spaceName|channelName|requesterName|inviterName|ownerName|firstName|author|goalTitle|title)\b(?![(.\w])[^]*$/;
const WRAPPED = ["isolate(", "isolate)", "personName(", "clubName(", "listed("];   // isolate) is .map(isolate)

/**
 * The audit's "left out on purpose" cases are allowed line by line, never a whole file, so a drawn sentence next to them
 * is still checked: the line says `rtl-ok: <why>` (a live region, an accessible name, a key, a URL, a shortcode).
 */
const ALLOWED_LINE = /rtl-ok: \S/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "e2e" || entry.name === "node_modules" ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.|\.d\.ts$/.test(entry.name) ? [path] : [];
  });
}

describe("names in sentences are isolated (PT-8)", () => {
  it("wraps every name-like value in a sentence, apart from the allow-list", () => {
    const found: string[] = [];
    for (const root of ROOTS) {
      for (const path of sources(join(repo, root))) {
        readFileSync(path, "utf8").split("\n").forEach((line, i) => {
          if (COMMENT_ONLY.test(line) || ALLOWED_LINE.test(line) || NOT_PROSE.test(line)) return;
          for (const [, body] of line.matchAll(/`([^`]*)`/g)) {
            if (!/[A-Za-z]{2}/.test(body!.replace(/\$\{[^}]*\}/g, ""))) continue;
            for (const [, expr] of body!.matchAll(/\$\{([^{}]*)\}/g)) {
              const value = expr!.trim();
              if (!WRAPPED.some((w) => value.includes(w)) && NAME.test(value)) found.push(`${relative(repo, path)}:${i + 1}: \${${value}}`);
            }
          }
        });
      }
    }
    expect(found).toEqual([]);
  });

  it("wraps a name-like value in JSX text next to words, apart from the allow-list (EM-1)", () => {
    const found: string[] = [];
    for (const root of ROOTS) {
      for (const path of sources(join(repo, root)).filter((p) => p.endsWith(".tsx"))) {
        readFileSync(path, "utf8").split("\n").forEach((line, i) => {
          if (COMMENT_ONLY.test(line) || ALLOWED_LINE.test(line)) return;
          for (const match of line.matchAll(/\{([^{}]*)\}/g)) {
            const at = match.index!;
            const before = line.slice(0, at), after = line.slice(at + match[0].length);
            if (/=\s*$/.test(before) || /`[^`]*$/.test(before)) continue;             // an attribute, or inside a template
            const open = before.replace(/=>/g, "  ").lastIndexOf(">");                // an arrow's => isn't a tag's end
            if (open < 0 || before.lastIndexOf("<") > open) continue;                   // not in JSX text
            if (/^\s*\w+\s*[:,]/.test(match[1]!) || /[(]\s*$/.test(before)) continue;   // an object literal
            // the plain text right beside it, up to the next tag or expression on either side
            const left = before.slice(Math.max(open, before.lastIndexOf("}")) + 1);
            const ends = [after.indexOf("<"), after.indexOf("{")].filter((n) => n >= 0);
            const right = ends.length ? after.slice(0, Math.min(...ends)) : after;
            if (!/[A-Za-z]{2}/.test(left + right)) continue;                               // no words beside it
            const value = match[1]!.trim();
            if (!WRAPPED.some((w) => value.includes(w)) && JSX_NAME.test(value)) found.push(`${relative(repo, path)}:${i + 1}: {${value}}`);
          }
        });
      }
    }
    expect(found).toEqual([]);
  });
});
