import type { QueryClient } from "@tanstack/react-query";
import { isolate } from "@/shared/lib/bidi";
import { toastError } from "@/shared/ui/toastError";
import { goalKeys } from "./keys";

/**
 * GM-3 (#1459): a goal's failures in words, through toastError: an ended goal says so and reads the goals again (its
 * page then shows it ended); someone no longer in the club is asked to join it.
 */
export function goalFailure(client: QueryClient, action: string, { goal, club }: { goal?: string; club?: string } = {}) {
  return (error: unknown) => toastError(error, action, {
    refresh: { client, keys: [goalKeys.all] },
    known: {
      GOAL_ENDED: `${goal ? isolate(goal) : "This goal"} has ended, so it can't be ticked.`,
      // the goals area's own answer to someone not in the club (backend-rs goals GOALS_MEMBERS_ONLY)
      GOALS_MEMBERS_ONLY: `Join ${club ? isolate(club) : "the club"} to take part.`,
    },
  });
}
