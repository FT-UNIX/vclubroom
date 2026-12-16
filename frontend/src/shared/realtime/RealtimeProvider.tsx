import type { Client, IMessage, StompSubscription } from "@stomp/stompjs";
import { workerTicks } from "./workerTicks";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { afterPageSettles } from "@/shared/lib/afterPageSettles";

/** What every push looks like (realtime.md §4). */
export interface RealtimeEnvelope<T = unknown> {
  type: string;
  payload: T;
  sentAt: string;
}

interface RealtimeState {
  client: Client | null;
  connected: boolean;
}

const RealtimeContext = createContext<RealtimeState>({ client: null, connected: false });

/** Waits before trying the realtime client's chunk again after it failed to load (E21-S02). */
const RETRY_DELAYS = [2_000, 8_000, 30_000];

/** How long a subscription waits for the server's RECEIPT before resyncing anyway (E43-S06, #753). */
/** PD-1 (#1358): whether the live connection is up, for the reconnecting strip. `client` is null while it's off. */
export function useRealtimeConnection(): RealtimeState {
  return useContext(RealtimeContext);
}

export const RECEIPT_WAIT_MS = 3_000;
let receipts = 0;

/** The wait before a (re)connect: none the first time, then 1 s doubling to 30 s, with ±50 % jitter (EO-47). */
export function backoff(failures: number, random = Math.random): number {
  if (failures <= 0) return 0;
  return Math.round(Math.min(30_000, 1000 * 2 ** (failures - 1)) * (0.5 + random()));
}

/** RT-2 (#1358): hidden longer than this (a laptop asleep, a phone in a pocket), the socket may be dead. */
export const LONG_HIDDEN_MS = 30_000;

/**
 * HB-1 (#1744): a socket that heard nothing (no frame, no heartbeat: the server sends one every 10 s) for this long is
 * taken for dead. One heard from more recently is kept when the tab comes back: forcing it closed made a healthy tab
 * reconnect and read everything again (about 28 requests).
 */
export const SILENT_MS = 20_000;

/** WebSocket.OPEN, without needing a WebSocket global (tests, the server). */
const OPEN = 1;

/**
 * One STOMP connection per tab, opened only for logged-in users (08-frontend §7). The STOMP client loads on demand
 * once the page has settled (E21-S02, #1556): visitors never download it, and no page's first visit does. Pushes are
 * best effort: on every connect, the first included, the page's queries are read again, so whatever happened between
 * their first load and the connection (or during a gap) shows up.
 */
export function RealtimeProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<RealtimeState>({ client: null, connected: false });

  useEffect(() => {
    if (!enabled) return;
    let client: Client | null = null;
    let gone = false;                                             // logged out (or unmounted) before the client loaded
    let retry: ReturnType<typeof setTimeout> | undefined;
    let wake: (() => void) | undefined;                           // RT-2: cuts the wait before the next connect short
    let hiddenAt: number | null = null;
    let forced = false;                                           // RT-2: the next close is ours, not a failure
    let refetchOnView = false;                                    // RT-1: reconnected while hidden; refetch once seen
    let heardAt = 0;                                              // HB-1: when the socket last brought anything
    // The chunk can fail to load (a flaky network, or a deploy that replaced it): try again a few times, then give up
    // until the next login rather than leave realtime off without a word.
    const load = (attempt: number) => {
      // #1740: the heartbeat's Worker is tried first; without it the client keeps the interval heartbeat
      Promise.all([import("@stomp/stompjs"), workerTicks()]).then(([stompjs, worker]) => open(stompjs, worker), (error: unknown) => {
        if (gone) return;
        if (attempt >= RETRY_DELAYS.length) {
          console.warn("Live updates are off: the realtime client didn't load.", error);
          return;
        }
        retry = setTimeout(() => load(attempt + 1), RETRY_DELAYS[attempt]);
      });
    };
    const open = ({ Client: StompClient, TickerStrategy }: typeof import("@stomp/stompjs"), worker: boolean) => {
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
        setState({ client: opened, connected: true });
        // #1556: every connect refetches, the first too (it now comes later); RT-1 (#1358): while the tab is hidden, only
        // once it's seen
        if (document.visibilityState === "hidden") refetchOnView = true;
        else void queryClient.invalidateQueries();
      };
      opened.onWebSocketClose = () => {
        failures = forced ? 0 : failures + 1;                   // RT-2: a close we asked for reconnects without waiting
        forced = false;
        setState({ client: opened, connected: false });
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
      if (refetchOnView) { refetchOnView = false; void queryClient.invalidateQueries(); }
      const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
      hiddenAt = null;
      // HB-1 (#1744): a socket heard from lately is alive (the Worker kept its heartbeat going, RT-1): keep it, and
      // let the query cache's own refetch on focus be the one pass. Only a silent one is reconnected
      if (away > LONG_HIDDEN_MS && !(client?.connected && Date.now() - heardAt < SILENT_MS)) reconnectNow();
    };
    window.addEventListener("online", reconnectNow);
    document.addEventListener("visibilitychange", onVisibility);
    const cancelWait = afterPageSettles(() => load(0));
    return () => {
      gone = true;
      cancelWait();
      window.removeEventListener("online", reconnectNow);
      document.removeEventListener("visibilitychange", onVisibility);
      clearTimeout(retry);
      setState({ client: null, connected: false });
      if (client) void client.deactivate();
    };
  }, [enabled, queryClient]);

  return <RealtimeContext.Provider value={state}>{children}</RealtimeContext.Provider>;
}

/**
 * Subscribes while mounted (and connected); subscribes again by itself after a reconnect. `resync` runs each time the
 * subscription starts: what changed between the data's first load (on the server, or before the client loaded) and
 * the subscription was never pushed, so a live count asks again once it's listening (E43-S06).
 *
 * Twice (#753): at once, for a quick first answer, and again once the server has the subscription. SUBSCRIBE goes over
 * the socket and the resync over HTTP, so the server can answer the resync before it registers the subscription, and
 * whatever happens in between is neither counted nor pushed. The second resync waits for the server's RECEIPT (from
 * then on everything is pushed), or RECEIPT_WAIT_MS where the server sends none; a RECEIPT later than that asks a
 * third time (#874). A resync refetches the server's
 * current state and the newest request wins (TanStack cancels the one in flight), so it never undoes a newer push.
 */
export function useTopic<T>(destination: string | null, onMessage: (envelope: RealtimeEnvelope<T>) => void,
                            { resync }: { resync?: () => void } = {}): void {
  const { client, connected } = useContext(RealtimeContext);
  const handler = useRef(onMessage);
  const catchUp = useRef(resync);

  useEffect(() => {
    handler.current = onMessage;
    catchUp.current = resync;
  });

  useEffect(() => {
    if (!client || !connected || !destination) return;
    const receipt = `sub-${++receipts}`;
    let waiting = true;                                  // for the RECEIPT: until it comes, or this subscription ends
    const listening = () => {                            // the server has the subscription: ask once more, and stop
      if (!waiting) return;
      waiting = false;
      clearTimeout(fallback);
      catchUp.current?.();
    };
    // Where the server sends no RECEIPT, ask again after a while anyway. Not the end of the wait: a slow server may
    // still be registering it, and what came in until then would be missed, so its RECEIPT still asks once more (#874)
    const fallback = setTimeout(() => catchUp.current?.(), RECEIPT_WAIT_MS);
    client.watchForReceipt(receipt, listening);
    const subscription: StompSubscription = client.subscribe(destination, (message: IMessage) => {
      handler.current(JSON.parse(message.body) as RealtimeEnvelope<T>);
    }, { receipt });
    catchUp.current?.();
    return () => {
      waiting = false;                                   // a RECEIPT after this changes nothing
      clearTimeout(fallback);
      // HB-2 (#1744): a closed socket has dropped the subscription already; telling it would log a send on a closed socket
      if (client.connected && client.webSocket?.readyState === OPEN) subscription.unsubscribe();
    };
  }, [client, connected, destination]);
}
