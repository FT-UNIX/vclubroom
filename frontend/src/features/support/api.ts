import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { useTopic } from "@/shared/realtime/RealtimeProvider";

export type Ticket = components["schemas"]["TicketView"];
export type TicketDetails = components["schemas"]["TicketDetails"];
export type Message = components["schemas"]["MessageView"];
export type LinkedWorkItem = components["schemas"]["LinkedWorkView"];
export type TicketType = components["schemas"]["CreateTicketRequest"]["type"];
export type TicketStatus = NonNullable<Ticket["status"]>;
export type NewTicket = components["schemas"]["CreateTicketRequest"];

import { supportKeys } from "./keys";

export { supportKeys };

/** My tickets, newest first. */
/**
 * RQ-1 (#1464, HR-1): whether a request of mine waits on me or has an answer I haven't read: the account menu's
 * Help & feedback carries a dot then. Asked only while the menu is open.
 */
export function useHelpWaiting(enabled = true): boolean {
  const { data } = useQuery({
    queryKey: supportKeys.mine,
    queryFn: async () => (await api.GET("/api/support/tickets")).data ?? [],
    select: (tickets) => tickets.some((t) => t.status === "WAITING_ON_REPORTER" || !!(t as { unread?: boolean }).unread),
    enabled,
  });
  return data === true;
}

export function useMyTickets() {
  return useQuery({
    queryKey: supportKeys.mine,
    queryFn: async () => (await api.GET("/api/support/tickets")).data ?? [],
  });
}

export function useTicket(number: number) {
  return useQuery({
    queryKey: supportKeys.ticket(number),
    queryFn: async () => (await api.GET("/api/support/tickets/{number}", { params: { path: { number } } })).data as TicketDetails,
  });
}

export function useSubmitTicket() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (ticket: NewTicket) => (await api.POST("/api/support/tickets", { body: ticket })).data as Ticket,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: supportKeys.all }),
  });
}

/** A reply on my ticket (E17-S03). */
export function useReply(number: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: string) =>
      (await api.POST("/api/support/tickets/{number}/messages", { params: { path: { number } }, body: { body } })).data as Message,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: supportKeys.all }),
  });
}

/** Reopen a Done request within 14 days (HR-7): what's still wrong goes in as my message, and it's Open again. */
export function useReopen(number: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: string) =>
      (await api.POST("/api/support/tickets/{number}/reopen", { params: { path: { number } }, body: { body } })).data as Message,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: supportKeys.all }),
  });
}

/** An answer or a status change comes with a notification: the tickets ask again. */
export function useSupportLive() {
  const queryClient = useQueryClient();
  useTopic("/user/queue/notifications", () => void queryClient.invalidateQueries({ queryKey: supportKeys.all }));
}
