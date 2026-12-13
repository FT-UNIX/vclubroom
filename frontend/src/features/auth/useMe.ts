import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { clearSessionEnded, markSessionEnded } from "@/shared/lib/sessionEnded";
import type { components } from "@/shared/api/schema";

export type Me = components["schemas"]["MeResponse"];

/** The logged-in user; null = anonymous visitor (401), never an error. */
export function useMe() {
  const client = useQueryClient();
  return useQuery({
    queryKey: ["me"],
    queryFn: async (): Promise<Me | null> => {
      try {
        const { data } = await api.GET("/api/me");
        // F351-5: logged in again (here or in another tab, which shares the cookie): this tab's banner goes
        if (data) clearSessionEnded();
        return data ?? null;
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          // EF-1 (#1221): the person known in this tab stays (no jump to Log in) and the shell says the session ended
          const known = client.getQueryData<Me | null>(["me"]);
          if (known) { markSessionEnded(); return known; }
          return null;
        }
        throw error;
      }
    },
    staleTime: 5 * 60_000,
  });
}
