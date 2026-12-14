import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { goalKeys } from "./keys";
import { ApiError } from "@/shared/api/errors";

export type Goal = components["schemas"]["GoalView"];
export type GoalItem = components["schemas"]["GoalItemView"];
export type NewGoal = components["schemas"]["NewGoal"];


function problem(error: unknown, fallback: string): Error {
  return new Error((error as { detail?: string } | undefined)?.detail ?? fallback);
}

/** A club's goals (E36-S01), the featured one first; members only (others get nothing). */
export function useClubGoals(clubId: string, archived = false) {
  return useQuery({
    queryKey: goalKeys.club(clubId, archived),
    queryFn: async () => {
      const { data, error } = await api.GET("/api/clubs/{clubId}/goals", { params: { path: { clubId }, query: { archived } } });
      if (error) throw problem(error, "Couldn't load the goals.");
      return data ?? [];
    },
    enabled: !!clubId,
    retry: false,
  });
}

export function useGoal(goalId: string) {
  return useQuery({
    queryKey: goalKeys.one(goalId),
    queryFn: async () => {
      const { data, error } = await api.GET("/api/goals/{goalId}", { params: { path: { goalId } } });
      if (error) throw problem(error, "This goal doesn't exist any more.");
      return data as Goal;
    },
    retry: false,
  });
}

/** Every goal action answers the goal; afterwards lists and pages refresh. */
function useGoalAction<T>(run: (input: T) => Promise<{ data?: unknown; error?: unknown }>, fallback: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: T) => {
      const { data, error } = await run(input);
      if (error) throw problem(error, fallback);
      return data as Goal | undefined;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: goalKeys.all }),
  });
}

export function useCreateGoal(clubId: string) {
  return useGoalAction((goal: NewGoal) => api.POST("/api/clubs/{clubId}/goals", { params: { path: { clubId } }, body: goal }),
    "Couldn't create the goal.");
}

/** The key every change of one goal runs under, so a page can tell whether one is still out (GL-1). */
export const changeGoalKey = (goalId: string) => ["goal", goalId, "change"];

export function useChangeGoal(goalId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: changeGoalKey(goalId),
    mutationFn: async (change: components["schemas"]["GoalChange"]) => {
      const { data, error } = await api.PATCH("/api/goals/{goalId}", { params: { path: { goalId } }, body: change });
      if (error) throw problem(error, "Couldn't change the goal.");
      return data as Goal | undefined;
    },
    // GL-1 review: the answer is the goal, so its page (End goal or Reopen goal) changes at once; the lists refetch
    // behind it, without holding the change (and its button) until they're back
    onSuccess: (goal) => {
      if (goal?.id) queryClient.setQueryData(goalKeys.one(goalId), goal);
      void queryClient.invalidateQueries({ queryKey: goalKeys.all });
    },
  });
}

export function useDeleteGoal(goalId: string) {
  return useGoalAction(() => api.DELETE("/api/goals/{goalId}", { params: { path: { goalId } } }), "Couldn't delete the goal.");
}

export function useJoinGoal(goalId: string) {
  return useGoalAction((join: boolean) => join
    ? api.PUT("/api/goals/{goalId}/join", { params: { path: { goalId } } })
    : api.DELETE("/api/goals/{goalId}/join", { params: { path: { goalId } } }), "Couldn't change that.");
}

export function useTickItem() {
  return useGoalAction(({ itemId, done }: { itemId: string; done: boolean }) => done
    ? api.PUT("/api/goal-items/{itemId}/done", { params: { path: { itemId } } })
    : api.DELETE("/api/goal-items/{itemId}/done", { params: { path: { itemId } } }), "Couldn't tick that.");
}

/** The first item I haven't finished: what a one-tap "I'm done" ticks. */
export function nextItem(goal?: Goal): GoalItem | undefined {
  return goal?.items?.find((item) => !item.doneByMe);
}

export type TodayEntry = components["schemas"]["GoalTodayEntry"];
export type Deadline = components["schemas"]["GoalDeadline"];

/** Check in to a challenge for the current club day or week, or undo it (E36-S02). */
export function useCheckIn() {
  return useGoalAction(({ goalId, done }: { goalId: string; done: boolean }) => done
    ? api.PUT("/api/goals/{goalId}/checkin", { params: { path: { goalId } } })
    : api.DELETE("/api/goals/{goalId}/checkin", { params: { path: { goalId } } }), "Couldn't check in.");
}

/** My Today strip (E36-S02): challenges to check in to, then items due soon, across my clubs. */
export function useGoalsToday() {
  return useQuery({ queryKey: ["goals", "today"], queryFn: async () => (await api.GET("/api/me/goals/today")).data ?? [] });
}

/** Goal deadlines for a calendar range (E36-S02): a club's, or mine (goals I joined). */
export function useGoalDeadlines(range: { from: string; to: string } | null, clubId?: string) {
  return useQuery({
    queryKey: ["goals", "deadlines", clubId ?? "mine", range?.from, range?.to],
    queryFn: async () => (clubId
      ? (await api.GET("/api/clubs/{clubId}/goal-deadlines", { params: { path: { clubId }, query: { from: range!.from, to: range!.to } } })).data
      : (await api.GET("/api/me/goal-deadlines", { params: { query: { from: range!.from, to: range!.to } } })).data) ?? [],
    enabled: !!range,
    retry: false,
  });
}

export type Leaderboard = components["schemas"]["GoalLeaderboard"];

/** A challenge's opt-in leaderboard (E36-S03): top 5 plus me; only fetched when its managers switched it on. */
export function useLeaderboard(goalId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["goals", "leaderboard", goalId],
    queryFn: async () => {
      const { data, error } = await api.GET("/api/goals/{goalId}/leaderboard", { params: { path: { goalId } } });
      if (error) throw problem(error, "Couldn't load the leaderboard.");
      return data as Leaderboard;
    },
    enabled: enabled && !!goalId,
    retry: false,
  });
}

/** Hide myself from a challenge's leaderboard, or show myself again. */
export function useHideFromLeaderboard(goalId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (hide: boolean) => {
      const options = { params: { path: { goalId } } };
      const { data, error } = hide
        ? await api.PUT("/api/goals/{goalId}/leaderboard/hidden", options)
        : await api.DELETE("/api/goals/{goalId}/leaderboard/hidden", options);
      if (error) throw problem(error, "Couldn't change that.");
      return data as Leaderboard;
    },
    onSuccess: (board) => queryClient.setQueryData(["goals", "leaderboard", goalId], board),
  });
}

/** Someone's badges (E36-S03); `shown` comes back only for me. */
export function useBadges(userId?: string) {
  return useQuery({
    queryKey: ["goals", "badges", userId],
    queryFn: async () => (await api.GET("/api/users/{userId}/badges", { params: { path: { userId: userId ?? "" } } })).data,
    enabled: !!userId,
  });
}

export function useShowBadges(userId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (shown: boolean) => {
      const { data, error } = await api.PUT("/api/me/badges/settings", { body: { shown } });
      if (error) throw problem(error, "Couldn't save that.");
      return data;
    },
    onSuccess: (badges) => queryClient.setQueryData(["goals", "badges", userId], badges),
  });
}

export { goalKeys } from "./keys";

/** #1097 (CG-6): my own "Announce my finishes" switch for this goal, off until I turn it on. */
export function useAnnounceMyFinishes(goalId: string) {
  return useGoalAction((on: boolean) => on
    ? api.PUT("/api/goals/{goalId}/announce-finishes", { params: { path: { goalId } } })
    : api.DELETE("/api/goals/{goalId}/announce-finishes", { params: { path: { goalId } } }),
  "Couldn't change that. Try again.");
}

/**
 * #1097 (CG-6): share my finish in the club's chat, once; sharing again does nothing. GOAL_ANNOUNCE_OFF: the goal's
 * managers stopped sharing since the page loaded.
 */
export function useShareFinish(goalId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      try {
        await api.POST("/api/goals/{goalId}/finish/share", { params: { path: { goalId } } });
      } catch (error) {
        // the card says it (FinishedCard's known GOAL_ANNOUNCE_OFF); the goal is read again, now without the offer
        if (error instanceof ApiError && error.problem?.code === "GOAL_ANNOUNCE_OFF") void queryClient.invalidateQueries({ queryKey: goalKeys.all });
        throw error;
      }
    },
  });
}
