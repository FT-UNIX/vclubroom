import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { refreshPublicPages } from "@/shared/lib/publicPages";
import type { Club } from "./api";
import { isolate } from "@/shared/lib/bidi";

export type OwnArchivePreview = components["schemas"]["ArchivePreview"];

/** CM2-11 (#1393): what archiving does, for the owners' confirm; read fresh each time it opens. */
export function useOwnArchivePreview(clubId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["club", clubId, "archive-preview"],
    queryFn: async () => (await api.GET("/api/clubs/{clubId}/archive-preview", { params: { path: { clubId } } })).data ?? {},
    enabled: enabled && !!clubId,
    staleTime: 0,
    retry: false,                            // OA-1: say it couldn't count at once; archiving works without the counts
  });
}

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** "Ana", "Ana and Rui", "Ana, Rui and Bea", each name isolated (PT-8). */
function names(people: { displayName?: string; login?: string }[]): string {
  const list = people.map((p) => p.displayName || p.login || "").filter(Boolean).map(isolate);
  return list.length < 2 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
}

/** CM2-11's live lines, non-zero ones only: "48 members are told.", "2 upcoming events are cancelled, and …". */
export function ownArchiveLines(preview: OwnArchivePreview | undefined): string[] {
  if (!preview) return [];
  const lines: string[] = [];
  const members = preview.members ?? 0;
  if (members) lines.push(`${n(members, "member is", "members are")} told.`);
  const events = preview.futureEvents ?? 0;
  const going = preview.peopleGoing ?? 0;
  if (events) {
    lines.push(going
      ? `${n(events, "upcoming event is", "upcoming events are")} cancelled, and the ${n(going, "person going is", "people going are")} told.`
      : `${n(events, "upcoming event is", "upcoming events are")} cancelled.`);
  }
  const links = preview.activeInviteLinks ?? 0;
  if (links) lines.push(`${n(links, "invite link stops", "invite links stop")} working.`);
  const waiting = preview.pendingRequests ?? 0;
  if (waiting) lines.push(`${n(waiting, "waiting join request is", "waiting join requests are")} closed.`);
  const coOwners = preview.coOwners ?? [];
  if (coOwners.length) lines.push(`Your ${coOwners.length === 1 ? "co-owner" : "co-owners"} ${names(coOwners)} ${coOwners.length === 1 ? "is" : "are"} told.`);
  return lines;
}

const restoreDay = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "Europe/Lisbon" });

/** "Tue 12 Jan": the last day Restore works. */
export function formatRestoreUntil(value: string): string {
  return restoreDay.format(new Date(value)).replace(",", "");
}

/** Until when the club can be restored: the server's restoreUntil, still in the future; else null (revival only). */
export function restorableUntil(club: Pick<Club, "status" | "restoreUntil">, now = Date.now()): string | null {
  if (club.status !== "ARCHIVED" || !club.restoreUntil) return null;
  return Date.parse(club.restoreUntil) > now ? club.restoreUntil : null;
}

function useRefreshClub() {
  const queryClient = useQueryClient();
  return () => {
    refreshPublicPages();                // the Next.js app's cached public pages too (E43-S04)
    return Promise.all([
      queryClient.invalidateQueries({ queryKey: ["club"] }),
      queryClient.invalidateQueries({ queryKey: ["public"] }),
      queryClient.invalidateQueries({ queryKey: ["me"] }),
    ]);
  };
}

/** CM2-11: an owner archives the club; the errors in CM2-11's words (shown in the confirm). */
export function useArchiveOwnClub(club: { id: string; name: string }) {
  const refresh = useRefreshClub();
  return useMutation({
    // errors: the confirm says them, in archiveRefusals' words or "Couldn't archive …. Try again." (FC2-7)
    mutationFn: async (reason: string | undefined) => (await api.POST("/api/clubs/{clubId}/archive", {
      params: { path: { clubId: club.id } }, body: reason?.trim() ? { reason: reason.trim() } : {},
    })).data as Club,
    onSuccess: refresh,
  });
}

/** CM2-11: an owner restores the club within 30 days. */
export function useRestoreOwnClub(club: { id: string; name: string }) {
  const refresh = useRefreshClub();
  return useMutation({
    // errors: the confirm says them, in restoreRefusals' words or "Couldn't restore …. Try again."
    mutationFn: async () => (await api.POST("/api/clubs/{clubId}/restore", { params: { path: { clubId: club.id } } })).data as Club,
    onSuccess: refresh,
  });
}

/** CM2-11's refusals, in the design's words (failure-copy:169 for an admin's archive). */
export const archiveRefusals = (name: string) => ({ CLUB_ALREADY_ARCHIVED: `${isolate(name)} is already archived.` });
export const pastThirtyDays = (name: string) =>
  `It's been more than 30 days, so ${isolate(name)} can't be restored. Anyone who was in it can ask to revive it.`;
export const restoreRefusals = (name: string) => ({
  CLUB_RESTORE_EXPIRED: pastThirtyDays(name),
  CLUB_ARCHIVED_BY_ADMIN: `Clubroom's admins archived ${isolate(name)}, so only they can restore it.`,
});
