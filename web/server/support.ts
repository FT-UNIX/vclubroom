import "server-only";
import { supportKeys } from "@/features/support/keys";
import { answered, prefetch } from "./prefetch";

/**
 * Support's first data (E43-S07): my tickets, or one ticket with its messages, asked on the server as the visitor. No
 * other part of the page reads them, so they're safe to seed here. A ticket that isn't mine is left to the page (its
 * own "not found").
 */
export function myTickets() {
  return prefetch([[supportKeys.mine, async (api) => answered((await api.GET("/api/support/tickets")).data)]]);
}

export function ticket(number: number) {
  if (!Number.isInteger(number) || number <= 0) return Promise.resolve(null);
  return prefetch([[supportKeys.ticket(number), async (api) => answered((await api.GET("/api/support/tickets/{number}", { params: { path: { number } } })).data)]]);
}
