import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { ApiError } from "@/shared/api/errors";
import { markSessionEnded } from "@/shared/lib/sessionEnded";
import { forgetKeptMe } from "@/shared/lib/sessionTabs";

/**
 * The app's query client. A 401 from any request means the session ended (it expired, the password was changed in
 * another browser, an admin disabled the account): forget who was logged in, so RequireAuth sends the user to /login
 * with the page to come back to, and the live connection stops reconnecting. The login form's own 401 (a wrong
 * password) changes nothing: nobody is logged in there.
 */
export function createQueryClient(): QueryClient {
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError: (error) => forgetSessionOn401(client, error) }),
    mutationCache: new MutationCache({ onError: (error) => forgetSessionOn401(client, error) }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: (failureCount, error) =>
          !(error instanceof ApiError && error.status < 500) && failureCount < 2,
      },
    },
  });
  return client;
}

function forgetSessionOn401(client: QueryClient, error: unknown) {
  if (error instanceof ApiError && error.status === 401 && error.code !== "TWO_FACTOR_REQUIRED" && client.getQueryData(["me"])) {
    // EF-1 (#1221): someone is on a page: say the session ended and keep the page (and what they typed) until they
    // choose Log in, which loads it afresh. Nothing is forgotten here, so nothing jumps.
    forgetKeptMe();                                  // #432 review: a reload after this starts logged out
    // RD-2 (#1236): a login the 1.5.0 cut ended (UD-2) says so on the Log in page
    if (typeof window !== "undefined") { markSessionEnded(error.code === SESSION_ENDED_BY_UPDATE ? "update" : null); return; }
    client.setQueryData(["me"], null);
    // Nothing else of theirs (who they blocked…) for whoever signs in next in this tab. ["me"] itself stays, now
    // null: RequireAuth watches it to send them to the login page.
    client.removeQueries({ predicate: (query) => !(query.queryKey.length === 1 && query.queryKey[0] === "me") });
  }
}

/** The server's code for a session ended by the update cut (UD-2, U-219 A); agreed with the backend. */
export const SESSION_ENDED_BY_UPDATE = "SESSION_ENDED_BY_UPDATE";

export const queryClient = createQueryClient();
