import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { ApiError } from "@/shared/api/errors";
import { setPerson } from "@/shared/lib/personStorage";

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
  // Person-scoped storage (#1188) follows whoever ["me"] says is logged in, however it was set (login, 2FA, a 401)
  client.getQueryCache().subscribe((event) => {
    if (event.query.queryKey.length === 1 && event.query.queryKey[0] === "me") {
      setPerson((event.query.state.data as { id?: string } | null | undefined)?.id ?? null);
    }
  });
  return client;
}

function forgetSessionOn401(client: QueryClient, error: unknown) {
  if (error instanceof ApiError && error.status === 401 && client.getQueryData(["me"])) {
    client.setQueryData(["me"], null);
    // Nothing else of theirs (who they blocked…) for whoever signs in next in this tab. ["me"] itself stays, now
    // null: RequireAuth watches it to send them to the login page.
    client.removeQueries({ predicate: (query) => !(query.queryKey.length === 1 && query.queryKey[0] === "me") });
  }
}

export const queryClient = createQueryClient();
