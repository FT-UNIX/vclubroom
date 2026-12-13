import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";

// The block list on its own (E25-S01), so a feed's BlockedContent doesn't bring every profile hook and its copy with
// it (the club home and Community stay within their size budget, E43-S15)
const blockKeys = { mine: ["me", "blocks"] as const };

/** The people I blocked (E25-S01): their content is collapsed for me, and they can't reach me directly. */
export function useBlocks(enabled = true) {
  return useQuery({
    queryKey: blockKeys.mine,
    queryFn: async () => (await api.GET("/api/me/blocks")).data ?? [],
    enabled,
    staleTime: 5 * 60_000,
  });
}

/** The ids of the people I blocked, for collapsing what they wrote. */
export function useBlockedIds(): Set<string> {
  const { data } = useBlocks();
  const list = Array.isArray(data) ? data : [];              // anything else (a failed or odd answer): no one
  return new Set(list.map((b) => b.person?.id ?? "").filter(Boolean));
}

export function useBlock() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, block }: { userId: string; block: boolean }) => {
      if (block) await api.PUT("/api/me/blocks/{userId}", { params: { path: { userId } } });
      else await api.DELETE("/api/me/blocks/{userId}", { params: { path: { userId } } });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: blockKeys.mine }),
  });
}
