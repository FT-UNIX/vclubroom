import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { readPerson, writePerson } from "@/shared/lib/personStorage";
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
    // #1464: "Waiting for you" lights it until that request is opened; a new answer lights it again
    select: (tickets) => {
      const seen = helpSeen();
      return tickets.some((t) => !!(t as { unread?: boolean }).unread
        || (t.status === "WAITING_ON_REPORTER" && seen[String(t.number)] !== (t.updatedAt ?? "")));
    },
    enabled,
  });
  return data === true;
}

/** The requests opened while waiting for me, at the state they were seen in (number → updatedAt), this person's. */
const HELP_SEEN = "help-seen";
function helpSeen(): Record<string, string> {
  try { return JSON.parse(readPerson("local", HELP_SEEN) ?? "{}") as Record<string, string>; } catch { return {}; }
}

/** #1464: opening a request that waits for me clears the menu's dot for it, until it changes again. */
export function useMarkHelpSeen(ticket: { number?: number; status?: string; updatedAt?: string } | undefined) {
  const queryClient = useQueryClient();
  const number = ticket?.number === undefined ? "" : String(ticket.number);
  const at = ticket?.updatedAt ?? "";
  const waiting = ticket?.status === "WAITING_ON_REPORTER";
  useEffect(() => {
    if (!number || !waiting) return;
    const seen = helpSeen();
    if (seen[number] === at) return;
    writePerson("local", HELP_SEEN, JSON.stringify({ ...seen, [number]: at }));
    void queryClient.invalidateQueries({ queryKey: supportKeys.mine });
  }, [number, at, waiting, queryClient]);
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
