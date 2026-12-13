import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useTopic } from "@/shared/realtime/RealtimeProvider";
import { isOwnRolesChange } from "./ownRoleChanges";

/**
 * CM2-1 / R2C-7 (#1079, the push from #418): what I may do in a club changed, so everything open about that club asks
 * again at once (its buttons never fail after the click because they were stale), and a toast says so. Only for a
 * club whose name is already loaded: one that isn't on screen gets the refresh, but no toast about it. Nor for my own
 * change (F424-1): the roles editor already said "Roles saved."
 */
export function MembershipLive() {
  const queryClient = useQueryClient();
  useTopic<{ clubId?: string }>("/user/queue/membership", ({ type, payload }) => {
    const clubId = payload?.clubId;
    if (type !== "membership.changed" || !clubId) return;
    void queryClient.invalidateQueries({ queryKey: ["club", clubId] });
    const name = loadedClubName(queryClient, clubId);
    if (name && !isOwnRolesChange(clubId)) toast(`Your role in ${name} changed.`);   // F424-1: not for my own edit
  });
  return null;
}

/** The club's name from any loaded club query (they're keyed by slug or id under ["club"]), or undefined. */
function loadedClubName(queryClient: QueryClient, clubId: string): string | undefined {
  for (const [, data] of queryClient.getQueriesData<{ id?: string; name?: string }>({ queryKey: ["club"] })) {
    if (data && typeof data === "object" && data.id === clubId && typeof data.name === "string") return data.name;
  }
  return undefined;
}
