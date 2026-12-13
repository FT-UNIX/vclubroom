import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { useTopic } from "@/shared/realtime/RealtimeProvider";
import { useAsServerRendered } from "@/shared/api/serverSeeds";
import { notificationKeys } from "./keys";
import { clearAllPushes } from "@/shared/lib/clearAllPushes";

export type Notification = components["schemas"]["NotificationView"];

export { notificationKeys };

export function useUnreadCount() {
  return useAsServerRendered(useQuery({                    // the bell's and the page's: hydrates as the server rendered (#834)
    queryKey: notificationKeys.unreadCount,
    queryFn: async () => (await api.GET("/api/notifications/unread-count")).data?.count ?? 0,
  }), notificationKeys.unreadCount);
}

/** Newest first, 20 per page. */
export function useNotifications(unreadOnly: boolean) {
  return useAsServerRendered(useInfiniteQuery({            // the bell asks for the page's list too (#834)
    queryKey: notificationKeys.list(unreadOnly),
    queryFn: async ({ pageParam }) => (await api.GET("/api/notifications", {
      params: { query: { unreadOnly, cursor: pageParam, limit: 20 } },
    })).data ?? { items: [] },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  }), notificationKeys.list(unreadOnly));
}

/** A new notification arrives live: the badge and the lists ask again (and once on subscribing, E43-S06). */
export function useNotificationsLive() {
  const queryClient = useQueryClient();
  const askAgain = () => void queryClient.invalidateQueries({ queryKey: notificationKeys.all });
  useTopic("/user/queue/notifications", askAgain, { resync: askAgain });   // and once listening: one may have come before
}

export function useMarkRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (notificationId: string) => {
      await api.POST("/api/notifications/{notificationId}/read", { params: { path: { notificationId } } });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: notificationKeys.all }),
  });
}

export function useMarkAllRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      await api.POST("/api/notifications/read-all");
    },
    onSuccess: () => {
      clearAllPushes();                                         // PE-2: and off the lock screen too
      return queryClient.invalidateQueries({ queryKey: notificationKeys.all });
    },
  });
}

export type Preference = components["schemas"]["PreferenceView"];
export type PreferenceChoice = components["schemas"]["PreferenceRequest"];

export const preferenceKeys = {
  mine: ["notification-preferences"] as const,
};

/** Every type with what applies to me and its defaults (R-15). */
export function usePreferences() {
  return useQuery({
    queryKey: preferenceKeys.mine,
    queryFn: async () => (await api.GET("/api/me/notification-preferences")).data ?? [],
  });
}

export type PreferenceGroup = NonNullable<Preference["group"]>;

/** E34-S05: switch a whole area at once (a channel left out keeps its values); the server answers with the whole list. */
export function useSavePreferenceGroup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: preferenceKeys.mine,
    mutationFn: async ({ group, inApp, email, push }: { group: PreferenceGroup; inApp?: boolean; email?: boolean; push?: boolean }) =>
      (await api.PUT("/api/me/notification-preferences/groups/{group}", { params: { path: { group } }, body: { inApp, email, push } })).data ?? [],
    onSuccess: (list) => queryClient.setQueryData(preferenceKeys.mine, list),
  });
}

/**
 * The switches move at once and go back if the server refuses. Saves can overlap and finish in any order, so the list
 * is read again once the last one is done.
 */
export function useSavePreferences() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: preferenceKeys.mine,
    mutationFn: async (choices: PreferenceChoice[]) => {
      await api.PUT("/api/me/notification-preferences", { body: choices });
    },
    onMutate: async (choices) => {
      await queryClient.cancelQueries({ queryKey: preferenceKeys.mine });
      const before = queryClient.getQueryData<Preference[]>(preferenceKeys.mine);
      queryClient.setQueryData<Preference[]>(preferenceKeys.mine, (list) => list?.map((p) => {
        const choice = choices.find((c) => c.type === p.type);
        return choice ? { ...p, inApp: choice.inApp, email: choice.email, push: choice.push ?? p.push } : p;
      }));
      return { before };
    },
    onError: (_error, _choices, context) => queryClient.setQueryData(preferenceKeys.mine, context?.before),
    onSettled: () => {
      if (queryClient.isMutating({ mutationKey: preferenceKeys.mine }) === 1) {
        return queryClient.invalidateQueries({ queryKey: preferenceKeys.mine });
      }
    },
  });
}
