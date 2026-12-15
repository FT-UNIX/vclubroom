import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import { useTopic } from "@/shared/realtime/RealtimeProvider";
import type { components } from "@/shared/api/schema";

export type Presence = components["schemas"]["PresenceView"];
export type MyStatus = components["schemas"]["MyStatus"];

const keys = {
  all: ["presence"] as const,
  of: (ids: string[]) => ["presence", "of", ...ids] as const,
  mine: ["presence", "mine"] as const,
};

/** Presence of these people (E32-S06), refreshed every minute; up to 100 at a time. */
export function usePresence(userIds: (string | undefined)[]) {
  const ids = [...new Set(userIds.filter((id): id is string => !!id))].sort().slice(0, 100);
  return useQuery({
    queryKey: keys.of(ids),
    queryFn: async () => {
      const data = (await api.GET("/api/presence", { params: { query: { userIds: ids } } })).data;
      return new Map((Array.isArray(data) ? data : []).map((p) => [p.userId ?? "", p]));
    },
    enabled: ids.length > 0,
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
}

export function useMyStatus(enabled = true) {
  return useQuery({
    queryKey: keys.mine,
    queryFn: async () => (await api.GET("/api/me/status")).data as MyStatus,
    enabled,
  });
}

export function useSaveStatus() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (status: MyStatus) => {
      const { data, error } = await api.PUT("/api/me/status", { body: status });
      if (error) throw new Error((error as { detail?: string }).detail ?? "Couldn't change your status.");
      return data as MyStatus;
    },
    // E44-S01 (ST-1): the badge changes the moment I pick; a failed save puts the previous status back.
    onMutate: async (status: MyStatus) => {
      await queryClient.cancelQueries({ queryKey: keys.mine });
      const previous = queryClient.getQueryData<MyStatus>(keys.mine);
      queryClient.setQueryData<MyStatus>(keys.mine, { ...previous, ...status, busyUntil: status.mode === "BUSY" ? previous?.busyUntil : undefined });
      return { previous };
    },
    onError: (_error, _status, context) => {
      queryClient.setQueryData(keys.mine, context?.previous);
    },
    onSuccess: (data) => {
      queryClient.setQueryData(keys.mine, data);
      void queryClient.invalidateQueries({ queryKey: ["presence", "of"] });
    },
  });
}

export async function sendHeartbeat(active: boolean) {
  await api.PUT("/api/me/presence", { body: { active } });
}

/** Who's around now (E32-S05), refreshed every minute. */
export function useActiveNow() {
  return useQuery({
    queryKey: ["presence", "active"],
    queryFn: async () => {
      const data = (await api.GET("/api/presence/active")).data;
      return Array.isArray(data) ? data : [];
    },
    refetchInterval: 60_000,
  });
}

/** Keeps my status current when the server changes it, e.g. when Busy runs out (E32-S06, U-18). */
export function useMyStatusLive() {
  const queryClient = useQueryClient();
  useTopic<MyStatus>("/user/queue/status", (envelope) => {
    if (envelope.type === "status.changed") queryClient.setQueryData(keys.mine, envelope.payload);
  });
}

export type BusyDuration = NonNullable<MyStatus["duration"]>;

const LISBON = "Europe/Lisbon";
const lisbonDay = (at: Date) => at.toLocaleDateString("en-CA", { timeZone: LISBON });          // 2026-12-13
const busyTime = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: LISBON });
const busyDay = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: LISBON });

/**
 * BB-1, PT-28: "until 18:00" today, "until 08:00 tomorrow", later "until Fri 18 Dec, 08:00"; "until you turn it off"
 * when Busy has no end.
 */
export function busyUntilText(status?: { busyUntil?: string | null }, now: Date = new Date()): string {
  if (!status?.busyUntil) return "until you turn it off";
  const at = new Date(status.busyUntil);
  const time = busyTime.format(at);
  const day = lisbonDay(at);
  if (day === lisbonDay(now)) return `until ${time}`;
  const [y, m, d] = lisbonDay(now).split("-").map(Number);
  const tomorrow = new Date(Date.UTC(y!, m! - 1, d! + 1)).toISOString().slice(0, 10);
  if (day === tomorrow) return `until ${time} tomorrow`;
  return `until ${busyDay.format(at).replace(",", "")}, ${time}`;
}
