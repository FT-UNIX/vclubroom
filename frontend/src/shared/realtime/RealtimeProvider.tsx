import type { Client, IMessage, StompSubscription } from "@stomp/stompjs";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";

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

/**
 * One STOMP connection per tab, opened only for logged-in users (08-frontend §7). Pushes are best effort: after a
 * reconnect every query is refreshed, so whatever was missed during the gap shows up. The STOMP client loads on demand
 * when a connection opens (E21-S02): visitors never download it, and it isn't part of the first paint.
 */
export function RealtimeProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<RealtimeState>({ client: null, connected: false });
  const hasConnectedBefore = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    let client: Client | null = null;
    let gone = false;                                             // logged out (or unmounted) before the client loaded
    let retry: ReturnType<typeof setTimeout> | undefined;
    // The chunk can fail to load (a flaky network, or a deploy that replaced it): try again a few times, then give up
    // until the next login rather than leave realtime off without a word.
    const load = (attempt: number) => {
      import("@stomp/stompjs").then(open, (error: unknown) => {
        if (gone) return;
        if (attempt >= RETRY_DELAYS.length) {
          console.warn("Live updates are off: the realtime client didn't load.", error);
          return;
        }
        retry = setTimeout(() => load(attempt + 1), RETRY_DELAYS[attempt]);
      });
    };
    const open = ({ Client: StompClient }: typeof import("@stomp/stompjs")) => {
      if (gone) return;
      const scheme = window.location.protocol === "https:" ? "wss" : "ws";
      const opened = new StompClient({
        brokerURL: `${scheme}://${window.location.host}/ws`,    // same origin: the SESSION cookie goes along
        reconnectDelay: 3_000,
        heartbeatIncoming: 10_000,
        heartbeatOutgoing: 10_000,
      });
      opened.onConnect = () => {
        setState({ client: opened, connected: true });
        if (hasConnectedBefore.current) void queryClient.invalidateQueries();
        hasConnectedBefore.current = true;
      };
      opened.onWebSocketClose = () => setState({ client: opened, connected: false });
      opened.activate();
      client = opened;
    };
    load(0);
    return () => {
      gone = true;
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
    const subscription: StompSubscription = client.subscribe(destination, (message: IMessage) => {
      handler.current(JSON.parse(message.body) as RealtimeEnvelope<T>);
    });
    catchUp.current?.();
    return () => subscription.unsubscribe();
  }, [client, connected, destination]);
}
