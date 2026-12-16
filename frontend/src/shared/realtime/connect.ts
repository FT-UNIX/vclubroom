import { type Client, Client as StompClient, TickerStrategy } from "@stomp/stompjs";
import type { QueryClient } from "@tanstack/react-query";
import { workerTicks } from "./workerTicks";
import { backoff, LONG_HIDDEN_MS, OPEN, SILENT_MS } from "./RealtimeProvider";

/**
 * The live connection itself (RealtimeProvider's), loaded with the STOMP client once the page has settled (#1556): none
 * of it is needed for a page's first screen, so it stays out of every page's first download (the size budget, #1744).
 * Starts the connection and its reconnect rules (RT-1, RT-2, HB-1, HB-2); returns the stop.
 */
/**
 * Every query read again after a (re)connect, but the live feeds (#1505 FC-2, CH-1): queries marked `meta: { calm: true }`
 * (a channel's posts, a club feed, Community's lists) catch up through their resync, so missed posts wait behind "N new
 * posts" instead of dropping into the list.
 */
const refreshAll = (queryClient: QueryClient, skipSettledSince?: number) => queryClient.invalidateQueries({
  predicate: (query) => query.meta?.calm !== true
    && !(skipSettledSince !== undefined && Math.max(query.state.dataUpdatedAt, query.state.errorUpdatedAt) >= skipSettledSince),
});

/**
 * M-1b (#1854): the first connect skips what was answered (or failed) this recently: nothing can have been missed yet,
 * and asking again put a page that had just failed back to pending, so it blinked to a skeleton and lost focus.
 */
export const FIRST_CONNECT_FRESH_MS = 5000;

export function connect(queryClient: QueryClient, onState: (state: { client: Client | null; connected: boolean }) => void): () => void {
  let client: Client | null = null;
  let gone = false;                                             // stopped (logged out, unmounted)
  let wake: (() => void) | undefined;                           // RT-2: cuts the wait before the next connect short
  let hiddenAt: number | null = null;
  let forced = false;                                           // RT-2: the next close is ours, not a failure
  let refetchOnView = false;                                    // RT-1: reconnected while hidden; refetch once seen
  let connectedBefore = false;                                  // M-1b: the first connect skips what's just settled
  let heardAt = 0;                                              // HB-1: when the socket last brought anything
  const open = (worker: boolean) => {
    if (gone) return;
    const scheme = window.location.protocol === "https:" ? "wss" : "ws";
    let failures = 0;                                         // closes since the last connect
    const opened: Client = new StompClient({
      // same origin: the SESSION cookie goes along. HB-1: every frame and heartbeat that arrives is noted
      webSocketFactory: () => {
        const socket = new WebSocket(`${scheme}://${window.location.host}/ws`, opened.stompVersions.protocolVersions());
        heardAt = Date.now();
        socket.addEventListener("message", () => { heardAt = Date.now(); });
        return socket;
      },
      // EF-4 (#1136, EO-47): the client reconnects at once; beforeConnect waits 1 s doubling to 30 s, ±50 %, so a deploy
      // doesn't have every tab retrying every 3 s and all coming back in the same second
      reconnectDelay: 1,
      beforeConnect: () => new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); wake = undefined; resolve(); };
        const timer = setTimeout(done, backoff(failures));
        wake = done;
      }),
      heartbeatIncoming: 10_000,
      heartbeatOutgoing: 10_000,
      // RT-1 (#1358): Chrome runs a hidden tab's timers once a minute after 5 minutes, so a timer heartbeat came late
      // and the server dropped the socket again and again (measured: a hidden tab reconnected, the Worker one never).
      // A Worker's ticks aren't throttled like that. #1740: only where the page may start one (workerTicks)
      heartbeatStrategy: worker ? TickerStrategy.Worker : TickerStrategy.Interval,
    });
    opened.onConnect = () => {
      failures = 0;
      onState({ client: opened, connected: true });
      // #1556: every connect refetches, the first too (it now comes later); RT-1 (#1358): while the tab is hidden, only
      // once it's seen
      const first = !connectedBefore;
      connectedBefore = true;
      if (document.visibilityState === "hidden") refetchOnView = true;
      else void refreshAll(queryClient, first ? Date.now() - FIRST_CONNECT_FRESH_MS : undefined);
    };
    opened.onWebSocketClose = () => {
      failures = forced ? 0 : failures + 1;                   // RT-2: a close we asked for reconnects without waiting
      forced = false;
      onState({ client: opened, connected: false });
    };
    opened.activate();
    client = opened;
  };
  // RT-2 (#1358): back online, or back in view after a long while, reconnect now rather than after the heartbeat's
  // ~20 s timeout or the backoff's wait: a socket from before a sleep or a network change is usually dead already
  const reconnectNow = () => {
    if (!client || gone) return;
    if (wake) { wake(); return; }                               // waiting to try again: try now
    // HB-2 (#1744): only an open socket is closed: one already closing logged "already in CLOSING or CLOSED state"
    if (client.connected && client.webSocket?.readyState === OPEN) {
      forced = true;
      client.forceDisconnect();                                 // closes; the client reconnects by itself
    }
  };
  const onVisibility = () => {
    if (document.visibilityState === "hidden") { hiddenAt = Date.now(); return; }
    if (refetchOnView) { refetchOnView = false; void refreshAll(queryClient); }
    const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
    hiddenAt = null;
    // HB-1 (#1744): a socket heard from lately is alive (the Worker kept its heartbeat going, RT-1): keep it, and
    // let the query cache's own refetch on focus be the one pass. Only a silent one is reconnected
    if (away > LONG_HIDDEN_MS && !(client?.connected && Date.now() - heardAt < SILENT_MS)) reconnectNow();
  };
  window.addEventListener("online", reconnectNow);
  document.addEventListener("visibilitychange", onVisibility);
  // #1740: the heartbeat's Worker is tried first; without it the client keeps the interval heartbeat
  void workerTicks().then((worker) => open(worker));
  return () => {
    gone = true;
    window.removeEventListener("online", reconnectNow);
    document.removeEventListener("visibilitychange", onVisibility);
    if (client) void client.deactivate();
  };
}
