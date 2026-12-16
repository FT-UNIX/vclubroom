import type { QueryClient } from "@tanstack/react-query";
import { isolate } from "@/shared/lib/bidi";
import { toastError } from "@/shared/ui/toastError";
import { goalKeys } from "./keys";
import { ApiError } from "@/shared/api/errors";

/**
 * GM-3 (#1459): a goal's failures in words, through toastError: an ended goal says so and reads the goals again (its
 * page then shows it ended); someone no longer in the club is asked to join it, and the goals read again show the
 * screen's own "Join Robot Lab to see its goals." with Join club (failure-copy.md:213).
 */
export function goalFailure(client: QueryClient, action: string, { club }: { club?: string } = {}) {
  return (error: unknown) => {
    const failure = toastError(error, action, {
      refresh: { client, keys: [goalKeys.all] },
      known: {
        GOAL_ENDED: "This goal has ended.",                                 // failure-copy.md:56, for every action
        GOALS_MEMBERS_ONLY: membersOnlyLine(club),
      },
    });
    // failure-copy.md:56 "(refresh)": the server says it with 422, which failureText doesn't read again on its own;
    // EG-3 (#1829): read again, the goal's page shows it ended (its Check in gives way to "This goal has ended.")
    if (error instanceof ApiError && (error.code === "GOAL_ENDED" || error.code === "GOALS_MEMBERS_ONLY")) {
      void client.invalidateQueries({ queryKey: goalKeys.all });
    }
    return failure;
  };
}

/** failure-copy.md:213 (FX-2): the goals area's answer to someone not in the club (backend-rs goals GOALS_MEMBERS_ONLY). */
export const membersOnlyLine = (club?: string) => `Join ${club ? isolate(club) : "the club"} to see its goals.`;
