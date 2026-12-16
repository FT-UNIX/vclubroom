import { isolate } from "@/shared/lib/bidi";

/**
 * PB-1 (#1093): what a block does, in the Block confirm wherever it opens. #1809 (GP2-1): it ends as v1.4.3's did,
 * that they aren't told and it can be undone, with their name.
 */
export function blockConsequence(name: string | null | undefined): string {
  const who = name ? isolate(name) : "They";
  return "You'll stop being friends and stop following each other. They can't find you, message you or add you to groups, "
    + `and what they write is collapsed for you. ${who} ${name ? "isn't" : "aren't"} told. You can unblock them any time.`;
}
