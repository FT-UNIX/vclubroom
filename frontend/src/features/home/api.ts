import { useQuery } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";

export type MyClub = components["schemas"]["MyClubMembership"];

/** Clubs I belong to, for the member Home: active ones, then archived ones last (CM2-7, #1206). */
export function useMyClubs() {
  return useQuery({
    queryKey: ["me", "memberships"],
    queryFn: async () => ((await api.GET("/api/me/memberships")).data ?? []) as MyClub[],
    select: (clubs) => [...clubs.filter((club) => club.status === "ACTIVE"), ...clubs.filter((club) => club.status === "ARCHIVED")],
  });
}
