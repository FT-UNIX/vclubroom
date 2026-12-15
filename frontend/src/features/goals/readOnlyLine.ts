import { isolate } from "@/shared/lib/bidi";
/** GA-1 (R6D-6, FGA1-1): why a club's goals can't change: archived, or suspended (paused). */
export function readOnlyLine(club: string | undefined, status: string | undefined) {
  const name = club ?? "This club";
  return status === "SUSPENDED" ? `${isolate(name)} is suspended, so this goal is paused.` : `${isolate(name)} is archived, so this goal is read-only.`;
}
