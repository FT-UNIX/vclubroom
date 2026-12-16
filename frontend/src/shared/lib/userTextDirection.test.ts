import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * #1836 (R8C-23, PT-8): what people write keeps its own direction, so an Arabic or Hebrew tagline or description reads
 * right to left inside an English page. An element whose only content is a user-written field (a bio, tagline,
 * description, motivation, body or note) carries dir="auto"; one that adds it after other words wraps it in its own
 * <span dir="auto">. Fields, composers and Markdown do it themselves (Input, Textarea, Markdown). A new one without it
 * fails here; a field that is our own text, not a person's, goes in OURS with why.
 */
const repo = resolve(__dirname, "../../../..");
const ROOTS = ["frontend/src", "web/app"];
const FIELD = "(?:bio|tagline|description|motivation|body|note)";
/** An element holding only {x.field} (or {x.field ?? …}): its opening tag must say dir="auto". */
const ALONE = new RegExp(`<([A-Za-z][\\w.]*)((?:\\s[^<>]*?)?)>\\{[\\w.?]+\\.${FIELD}\\b[^{}]*\\}</`, "g");
/** A field glued into a sentence by a template: `… ${x.description}`. */
const GLUED = new RegExp(`\\$\\{[\\w.?]+\\.${FIELD}\\}`, "g");

/** Components that set the direction themselves (Markdown, per paragraph) or show our words (form errors). */
const SELF = new Set(["Markdown", "FieldError"]);
/** Inline helpers: the element around them carries dir="auto" instead. */
const INLINE = new Set(["EmojiText", "LinkedText", "MessageText"]);

/** Our own words, not a person's, by file and field. */
const OURS: readonly string[] = [
  "frontend/src/features/auth/confirmResume.tsx:resumed.note",                 // the app's resume note
  "frontend/src/features/developer/CreateTokenDialog.tsx:resumed.note",        // the same
  "frontend/src/features/chat/ChatThread.tsx:write.note",                      // why I can't write here, ours
  "frontend/src/features/developer/ApiReferencePage.tsx:p.description",        // the API's own documentation
  "frontend/src/features/developer/ApiReferencePage.tsx:r.description",        // the same
  "frontend/src/features/conversations/ConversationPage.tsx:m.body",           // a system line ("Ana joined"), ours
];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "e2e" || entry.name === "node_modules" ? [] : sources(path);
    return /\.tsx$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

describe("user text keeps its own direction (#1836)", () => {
  it("puts dir=\"auto\" on every element that shows a person's text", () => {
    const found: string[] = [];
    for (const root of ROOTS) {
      for (const path of sources(join(repo, root))) {
        const file = relative(repo, path);
        const text = readFileSync(path, "utf8");
        const own = (match: string) => OURS.some((entry) => entry.startsWith(`${file}:`) && match.includes(entry.slice(file.length + 1)));
        for (const m of text.matchAll(ALONE)) {
          const tag = m[1] ?? "";
          if (SELF.has(tag) || /\{[\w.?]*errors\./.test(m[0]) || own(m[0])) continue;   // errors.x: our validation words
          // an inline helper: the nearest opening tag before it decides
          const attrs = INLINE.has(tag) ? [...text.slice(0, m.index).matchAll(/<[A-Za-z][\w.]*(\s[^<>]*?)?>/g)].at(-1)?.[1] ?? "" : m[2] ?? "";
          if (!/\bdir="auto"/.test(attrs)) found.push(`${file}: ${m[0].slice(0, 80)}`);
        }
        for (const m of text.matchAll(GLUED)) {
          if (!own(m[0])) found.push(`${file}: ${m[0]} (give it its own <span dir="auto">)`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  it("never pins text that keeps its own direction to the left or right (36-2, #1847)", () => {
    const found: string[] = [];
    for (const root of ROOTS) {
      for (const path of sources(join(repo, root))) {
        for (const m of readFileSync(path, "utf8").matchAll(/<[A-Za-z][\w.]*\s[^<>]*\bdir="auto"[^<>]*>/g)) {
          if (/\btext-(left|right)\b/.test(m[0])) found.push(`${relative(repo, path)}: ${m[0].slice(0, 80)} (use text-start)`);
        }
      }
    }
    expect(found).toEqual([]);
  });
});
