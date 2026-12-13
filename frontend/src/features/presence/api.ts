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

/** "until 4:00", or "until you turn it off" when Busy has no end. */
export function busyUntilText(status?: MyStatus, { time: withTime = false }: { time?: boolean } = {}): string {
  if (!status?.busyUntil) return "until you turn it off";
  const at = new Date(status.busyUntil);
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Lisbon" });
  const day = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Europe/Lisbon" });
  const today = new Date();
  const tomorrow = new Date(today.getTime() + 86_400_000);
  if (day(at) === day(today)) return `until ${time}`;
  if (day(at) === day(tomorrow)) return `until ${time} tomorrow`;
  // FC-2: Busy for days
  const date = at.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "Europe/Lisbon" });
  return withTime ? `until ${date}, ${time}` : `until ${date}`;              // the Notifications banner gives the hour too
}
