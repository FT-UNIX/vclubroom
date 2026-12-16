import { useQuery } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import { goalKeys } from "./keys";

/** The server's own line, else the fallback. */
export function problem(error: unknown, fallback: string): Error {
  return new Error((error as { detail?: string } | undefined)?.detail ?? fallback);
}

/**
 * A club's goals (E36-S01), the featured one first; members only (others get nothing). On its own (#1868): the club
 * page's featured-goal check needs only this, not the rest of the goals' API (E43-S15's budget).
 */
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
