import { MutationCache, QueryCache, QueryClient, type QueryKey } from "@tanstack/react-query";
import { ApiError } from "@/shared/api/errors";
import { isSessionEnded, markSessionEnded, onSessionEnded } from "@/shared/lib/sessionEnded";
import { forgetKeptMe } from "@/shared/lib/sessionTabs";
import { pausePushHere } from "@/shared/lib/forgetPushDevice";
import { signedInAs } from "@/shared/lib/signedInAs";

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
  // U-293 A (#1436): on a shared campus computer, or after the owner ended every session in a recovery, nothing of
  // theirs (messages, who they blocked, notifications) stays readable until someone presses Log in
  onSessionEnded(() => {
    forgetPrivateQueries(client);
    void pausePushHere(signedInAs());                     // #1436: no more pushes for them on this browser
  });
  refuseWritesWhileEnded(client);
  return client;
}

/**
 * U-293 A's end-to-end test (#1436) reads what the cache holds. Each app calls this only in a build made for the
 * end-to-end tests (VITE_E2E_HOOKS / NEXT_PUBLIC_E2E_HOOKS, the E2E_HOOKS build argument), so production bundles don't
 * contain it; and even there, only once the test marked the browser (localStorage clubroom:e2e-hooks).
 */
export function exposeForEndToEndTests(client: QueryClient) {
  try {
    if (typeof window === "undefined" || localStorage.getItem("clubroom:e2e-hooks") !== "1") return;
    (window as unknown as { __clubroomCache?: () => string }).__clubroomCache = () =>
      client.getQueryCache().getAll().map((query) => JSON.stringify(query.state.data ?? null)).join("\n");
  } catch { /* no storage */ }
}

const isMe = (queryKey: QueryKey) => queryKey.length === 1 && queryKey[0] === "me";
/** Only ["me"] stays: drafts are kept per person (U-190 B), and the shell still knows whose they are. */
const keep = (query: { queryKey: QueryKey }) => isMe(query.queryKey);

/**
 * #1436 review: while the session is ended, a request that answers late (a mutation's onSuccess, a live event already
 * on its way) can't put anything of theirs back: direct writes to anything but ["me"] are dropped. Fetches still land,
 * so a public page that asks again shows what anyone sees.
 */
function refuseWritesWhileEnded(client: QueryClient) {
  const setQueryData = client.setQueryData.bind(client);
  const setQueriesData = client.setQueriesData.bind(client);
  client.setQueryData = ((queryKey: QueryKey, ...rest: unknown[]) =>
    isSessionEnded() && !isMe(queryKey) ? undefined : (setQueryData as (...args: unknown[]) => unknown)(queryKey, ...rest)) as typeof client.setQueryData;
  client.setQueriesData = ((filters: { queryKey?: QueryKey }, ...rest: unknown[]) =>
    isSessionEnded() ? [] : (setQueriesData as (...args: unknown[]) => unknown)(filters, ...rest)) as typeof client.setQueriesData;
}

/**
 * Everything else goes: what no screen shows is removed, and what a screen still shows starts over, so a public page
 * asks again (and gets what anyone sees) instead of showing what the person saw.
 */
export function forgetPrivateQueries(client: QueryClient) {
  client.getMutationCache().clear();                    // what they were sending, and its variables, goes too
  // ["me"] keeps only who it is (whose drafts these are, the name in the bar), nothing else about the account
  const me = client.getQueryData<{ id?: string; login?: string; displayName?: string; avatarUrl?: string } | null>(["me"]);
  if (me) client.setQueryData(["me"], { id: me.id, login: me.login, displayName: me.displayName, avatarUrl: me.avatarUrl });
  client.removeQueries({ predicate: (query) => !keep(query), type: "inactive" });
  void client.resetQueries({ predicate: (query) => !keep(query), type: "active" });
}

function forgetSessionOn401(client: QueryClient, error: unknown) {
  if (error instanceof ApiError && error.status === 401 && error.code !== "TWO_FACTOR_REQUIRED" && client.getQueryData(["me"])) {
    // EF-1 (#1221): someone is on a page: say the session ended and keep the URL (and their drafts) until they choose
    // Log in, which loads it afresh. Its private data goes with the signal (U-293 A, onSessionEnded above).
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
