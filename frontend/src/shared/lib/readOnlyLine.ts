/**
 * Why a channel has no composer (FM-1, FM-2, #1455). canWrite is false both in an archived channel and in a space
 * where only some roles may post, so the archived line is only for the first.
 */
export function readOnlyLine(archived: boolean | undefined): string {
  return archived ? "This channel was archived." : "You can read this channel, but only some members can post here.";
}
