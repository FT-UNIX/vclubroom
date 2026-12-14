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

const NAME = /(?:^|[\s.?!(])(name|displayName|login|clubName|requesterName|inviterName|ownerName|firstName|author|goalTitle|channelName|label|title)\s*(?:\?\?[^}]*)?$/;
// not drawn sentences: attributes, keys, addresses, logs, titles usePageTitle isolates itself
const NOT_PROSE = /aria-|\btitle=\{|\bkey=|\bid=|data-|className|console\.|new Error|queryKey|usePageTitle|pageTitle|document\.title|href|\bto=|navigate\(|encodeURIComponent|`\/|\$\{[^}]*\}\/|import |\/\/ |\* /;
const WRAPPED = ["isolate(", "isolate)", "personName(", "clubName(", "listed("];   // isolate) is .map(isolate)

/**
 * The audit's "left out on purpose" list: read but not drawn (aria-labels and live regions, which screen readers take in
 * logical order), search filters, fixed product labels, emoji shortcodes, counts and dates, keys and URLs.
 */
const ALLOWED: { file: string; why: string }[] = [
  { file: "features/admin/untilText.ts", why: "a fixed date label, never a name" },
  { file: "features/chat/ChatThread.tsx", why: "the thread's announcer (a live region) and the row's accessible label" },
  { file: "features/conversations/ConversationPage.tsx", why: "announceWhere, the live region's words" },
  { file: "features/conversations/MessagesPage.tsx", why: "a search filter" },
  { file: "features/people/PeoplePage.tsx", why: "its search filter (the drawn sentences there are wrapped)" },
  { file: "features/emoji/EmojiSettings.tsx", why: "an emoji shortcode, ASCII only" },
  { file: "features/home/HomePage.tsx", why: "nextUpLabel, the card's accessible name" },
  { file: "features/notifications/PushSettings.tsx", why: "a CSS url()" },
  { file: "features/notifications/PreferencesForm.tsx", why: "fixed product labels" },
  { file: "app/layouts/AdminLayout.tsx", why: "fixed product labels" },
  { file: "features/auth/UserMenuContent.tsx", why: "fixed product labels" },
  { file: "features/clubs/ClubSettingsProfile.tsx", why: "fixed product labels" },
  { file: "shared/chat/MessageActions.tsx", why: "fixed product labels" },
  { file: "shared/lib/signedInAs.ts", why: "a storage key" },
];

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
        const file = relative(join(repo, "frontend/src"), path);
        if (ALLOWED.some((allowed) => file === allowed.file)) continue;
        readFileSync(path, "utf8").split("\n").forEach((line, i) => {
          if (NOT_PROSE.test(line)) return;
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
});
