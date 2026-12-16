import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LONG_HIDDEN_MS, RECEIPT_WAIT_MS, RealtimeProvider, SILENT_MS, backoff, useTopic } from "./RealtimeProvider";

/** The page's WebSocket, as the client's factory opens it: the test plays what arrives (HB-1) and its state (HB-2). */
class FakeSocket extends EventTarget {
  readyState = 1;
  readonly url: string;
  constructor(url: string) { super(); this.url = url; }
  /** Anything from the server: a frame or a heartbeat. */
  hear() { this.dispatchEvent(new MessageEvent("message", { data: "\n" })); }
}
vi.stubGlobal("WebSocket", FakeSocket);

/** A stand-in for @stomp/stompjs: records the client and lets the test play the server. */
const stomp = vi.hoisted(() => ({
  clients: [] as {
    webSocket?: FakeSocket;
    onConnect?: () => void;
    onWebSocketClose?: () => void;
    subscriptions: Map<string, (message: { body: string }) => void>;
    activate: ReturnType<typeof vi.fn>;
    deactivate: ReturnType<typeof vi.fn>;
    forceDisconnect: ReturnType<typeof vi.fn>;
    connected: boolean;
    beforeConnect?: () => Promise<void>;
    heartbeatStrategy?: string;
    subscribeHeaders: Map<string, Record<string, string>>;
    receive: (destination: string) => void;
  }[],
  unsubscribed: [] as string[],
}));
vi.mock("@stomp/stompjs", () => ({
  TickerStrategy: { Interval: "interval", Worker: "worker" },
  Client: class {
    webSocketFactory: () => FakeSocket;
    webSocket?: FakeSocket;
    stompVersions = { protocolVersions: () => ["v12.stomp"] };
    onConnect?: () => void;
    onWebSocketClose?: () => void;
    subscriptions = new Map<string, (message: { body: string }) => void>();
    activate = vi.fn(() => { this.webSocket = this.webSocketFactory(); });
    deactivate = vi.fn();
    forceDisconnect = vi.fn();
    connected = false;
    beforeConnect?: () => Promise<void>;
    heartbeatStrategy?: string;
    constructor(config: { webSocketFactory: () => FakeSocket; beforeConnect?: () => Promise<void>; heartbeatStrategy?: string }) {
      this.webSocketFactory = config.webSocketFactory;
      this.heartbeatStrategy = config.heartbeatStrategy;
      this.beforeConnect = config.beforeConnect;
      stomp.clients.push(this);
    }
    receipts = new Map<string, () => void>();
    subscribeHeaders = new Map<string, Record<string, string>>();
    watchForReceipt(id: string, callback: () => void) { this.receipts.set(id, callback); }
    subscribe(destination: string, callback: (message: { body: string }) => void, headers: Record<string, string> = {}) {
      this.subscriptions.set(destination, callback);
      this.subscribeHeaders.set(destination, headers);
      return { unsubscribe: () => { stomp.unsubscribed.push(destination); this.subscriptions.delete(destination); } };
    }
    /** The server's RECEIPT for a destination's latest SUBSCRIBE. */
    receive(destination: string) { this.receipts.get(this.subscribeHeaders.get(destination)?.receipt ?? "")?.(); }
  },
}));

// #1740: whether the page may start the heartbeat's Worker; allowed unless a test says otherwise
const ticks = vi.hoisted(() => ({ worker: true }));
vi.mock("./workerTicks", () => ({ workerTicks: () => Promise.resolve(ticks.worker) }));

// #1556: the connect waits for the page to settle; the tests run it at once, or hold it where they say
const settle = vi.hoisted(() => ({ hold: false, pending: [] as (() => void)[] }));
vi.mock("@/shared/lib/afterPageSettles", () => ({
  afterPageSettles: (then: () => void) => {
    if (settle.hold) settle.pending.push(then); else then();
    return () => { settle.pending = settle.pending.filter((f) => f !== then); };
  },
}));

function Listener({ onMessage }: { onMessage: (type: string) => void }) {
  useTopic<unknown>("/topic/channels/c1/posts", (envelope) => onMessage(envelope.type));
  return null;
}

afterEach(() => {
  cleanup();
  stomp.clients.length = 0;
  stomp.unsubscribed.length = 0;
  ticks.worker = true;
  settle.hold = false;
  settle.pending = [];
});

describe("RealtimeProvider", () => {
  it("connects for logged-in users, subscribes once connected, and hands over the envelopes", async () => {
    const received = vi.fn();
    render(<QueryClientProvider client={new QueryClient()}><RealtimeProvider enabled><Listener onMessage={received} /></RealtimeProvider></QueryClientProvider>);

    await waitFor(() => expect(stomp.clients).toHaveLength(1));       // E21-S02: the client loads on demand
    const client = stomp.clients[0]!;
    expect(client.webSocket?.url).toBe("ws://localhost:3000/ws");
    expect(client.activate).toHaveBeenCalled();
    expect(client.subscriptions.size).toBe(0);                          // not before the connection is up
    act(() => client.onConnect?.());
    act(() => client.subscriptions.get("/topic/channels/c1/posts")?.({ body: '{"type":"post.created","payload":{},"sentAt":"x"}' }));
    expect(received).toHaveBeenCalledWith("post.created");
  });

  it("asks for a resync each time a subscription starts, so nothing from before it is missed (E43-S06)", async () => {
    const resync = vi.fn();
    function Resyncing() {
      useTopic<unknown>("/user/queue/notifications", () => {}, { resync });
      return null;
    }
    render(<QueryClientProvider client={new QueryClient()}><RealtimeProvider enabled><Resyncing /></RealtimeProvider></QueryClientProvider>);
    await waitFor(() => expect(stomp.clients).toHaveLength(1));
    expect(resync).not.toHaveBeenCalled();                              // not before it's listening
    act(() => stomp.clients[0]!.onConnect?.());
    expect(resync).toHaveBeenCalledTimes(1);
    act(() => stomp.clients[0]!.onWebSocketClose?.());
    act(() => stomp.clients[0]!.onConnect?.());
    expect(resync).toHaveBeenCalledTimes(2);
  });

  it("asks again once the server has the subscription: on its RECEIPT, else after a wait (#753)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const resync = vi.fn();
    function Resyncing({ topic }: { topic: string }) {
      useTopic<unknown>(topic, () => {}, { resync });
      return null;
    }
    const queryClient = new QueryClient();
    const on = (topic: string) => <QueryClientProvider client={queryClient}><RealtimeProvider enabled><Resyncing topic={topic} /></RealtimeProvider></QueryClientProvider>;
    const view = render(on("/user/queue/notifications"));
    await waitFor(() => expect(stomp.clients).toHaveLength(1));
    const client = stomp.clients[0]!;
    act(() => client.onConnect?.());
    expect(client.subscribeHeaders.get("/user/queue/notifications")?.receipt).toBeTruthy();
    expect(resync).toHaveBeenCalledTimes(1);                            // at once
    act(() => client.receive("/user/queue/notifications"));
    expect(resync).toHaveBeenCalledTimes(2);                            // once the server has it
    act(() => vi.advanceTimersByTime(RECEIPT_WAIT_MS));
    expect(resync).toHaveBeenCalledTimes(2);                            // and not again

    // a server that sends no RECEIPT: after the wait
    view.rerender(on("/user/queue/conversations"));
    expect(resync).toHaveBeenCalledTimes(3);
    act(() => vi.advanceTimersByTime(RECEIPT_WAIT_MS));
    expect(resync).toHaveBeenCalledTimes(4);

    // unsubscribed (here, unmounted) before either: the wait and a late RECEIPT do nothing
    view.rerender(on("/user/queue/status"));
    expect(resync).toHaveBeenCalledTimes(5);
    view.unmount();
    act(() => vi.advanceTimersByTime(RECEIPT_WAIT_MS));
    act(() => client.receive("/user/queue/status"));
    expect(resync).toHaveBeenCalledTimes(5);
    vi.useRealTimers();
  });

  it("asks once more on a RECEIPT that comes after the wait: a slow server had not registered it yet (#874)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const resync = vi.fn();
    function Resyncing() {
      useTopic<unknown>("/user/queue/notifications", () => {}, { resync });
      return null;
    }
    render(<QueryClientProvider client={new QueryClient()}><RealtimeProvider enabled><Resyncing /></RealtimeProvider></QueryClientProvider>);
    await waitFor(() => expect(stomp.clients).toHaveLength(1));
    const client = stomp.clients[0]!;
    act(() => client.onConnect?.());
    expect(resync).toHaveBeenCalledTimes(1);                            // at once
    act(() => vi.advanceTimersByTime(RECEIPT_WAIT_MS));
    expect(resync).toHaveBeenCalledTimes(2);                            // no RECEIPT yet: after the wait
    act(() => client.receive("/user/queue/notifications"));
    expect(resync).toHaveBeenCalledTimes(3);                            // the server has it now: what came in meanwhile
    act(() => client.receive("/user/queue/notifications"));
    act(() => vi.advanceTimersByTime(RECEIPT_WAIT_MS * 2));
    expect(resync).toHaveBeenCalledTimes(3);                            // and that's the last
    vi.useRealTimers();
  });

  it("refreshes the page's queries on every connect, the first included, so nothing from the wait is missed (#1556)", async () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    render(<QueryClientProvider client={queryClient}><RealtimeProvider enabled><Listener onMessage={() => {}} /></RealtimeProvider></QueryClientProvider>);
    await waitFor(() => expect(stomp.clients).toHaveLength(1));
    act(() => stomp.clients[0]!.onConnect!());
    expect(invalidate).toHaveBeenCalledTimes(1);                       // the first connection: what came before it
    act(() => stomp.clients[0]!.onWebSocketClose!());
    act(() => stomp.clients[0]!.onConnect!());
    expect(invalidate).toHaveBeenCalledTimes(2);                       // a reconnect: what came during the gap
    expect(stomp.clients[0]!.heartbeatStrategy).toBe("worker");        // RT-1 (#1358): not throttled in a hidden tab
  });

  it("the first connect leaves what just failed or loaded alone, so a failed page doesn't blink; a reconnect asks all (M-1b, #1854)", async () => {
    const queryClient = new QueryClient();
    await queryClient.fetchQuery({ queryKey: ["goal", "g1"], queryFn: () => Promise.reject(new Error("down")), retry: false }).catch(() => {});
    queryClient.setQueryData(["me"], { id: "u1" }, { updatedAt: Date.now() - 60_000 });   // read well before the connect
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    // which queries a connect asks again: its own predicate, applied to each (an errored query is already marked invalid)
    const asked = (call: number) => {
      const predicate = invalidate.mock.calls[call]?.[0]?.predicate;
      const cache = queryClient.getQueryCache();
      return { goal: !!predicate?.(cache.find({ queryKey: ["goal", "g1"] })!), me: !!predicate?.(cache.find({ queryKey: ["me"] })!) };
    };
    render(<QueryClientProvider client={queryClient}><RealtimeProvider enabled>{null}</RealtimeProvider></QueryClientProvider>);
    await waitFor(() => expect(stomp.clients).toHaveLength(1));
    act(() => stomp.clients[0]!.onConnect!());
    expect(asked(0)).toEqual({ goal: false, me: true });                               // the page that just failed: left alone
    act(() => stomp.clients[0]!.onWebSocketClose!());
    act(() => stomp.clients[0]!.onConnect!());                                         // a reconnect: anything may be missed
    expect(asked(1)).toEqual({ goal: true, me: true });
  });

  it("leaves the live feeds out of a connect's refresh, so missed posts wait behind the pill (#1505 FC-2)", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryDefaults(["feed"], { meta: { calm: true } });                // as the feeds' own options say
    queryClient.setQueryData(["feed", "c1", { era: null }], { pages: [], pageParams: [] });
    queryClient.setQueryData(["me"], { id: "u1" }, { updatedAt: Date.now() - 60_000 });   // read before the wait (M-1b)
    render(<QueryClientProvider client={queryClient}><RealtimeProvider enabled>{null}</RealtimeProvider></QueryClientProvider>);
    await waitFor(() => expect(stomp.clients).toHaveLength(1));
    act(() => stomp.clients[0]!.onConnect!());
    expect(queryClient.getQueryState(["me"])?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(["feed", "c1", { era: null }])?.isInvalidated).toBe(false);
  });

  it("keeps the interval heartbeat where the page can't start the Worker, so a heartbeat always goes out (#1740)", async () => {
    ticks.worker = false;
    render(<QueryClientProvider client={new QueryClient()}><RealtimeProvider enabled><Listener onMessage={() => {}} /></RealtimeProvider></QueryClientProvider>);
    await waitFor(() => expect(stomp.clients).toHaveLength(1));
    expect(stomp.clients[0]!.heartbeatStrategy).toBe("interval");
  });

  it("loads the realtime client only once the page has settled (#1556)", async () => {
    settle.hold = true;
    render(<QueryClientProvider client={new QueryClient()}><RealtimeProvider enabled><Listener onMessage={() => {}} /></RealtimeProvider></QueryClientProvider>);
    await act(async () => { await Promise.resolve(); });
    expect(stomp.clients).toHaveLength(0);
    act(() => settle.pending.forEach((then) => then()));
    await waitFor(() => expect(stomp.clients).toHaveLength(1));
  });

  it("opens nothing when logged out before the client has loaded (E21-S02)", async () => {
    const { unmount } = render(<QueryClientProvider client={new QueryClient()}><RealtimeProvider enabled><Listener onMessage={() => {}} /></RealtimeProvider></QueryClientProvider>);
    unmount();
    await new Promise((resolve) => setTimeout(resolve, 20));            // the import settles after the unmount
    expect(stomp.clients).toHaveLength(0);
  });

  it("closes the connection when logging out", async () => {
    const { unmount } = render(<QueryClientProvider client={new QueryClient()}><RealtimeProvider enabled><Listener onMessage={() => {}} /></RealtimeProvider></QueryClientProvider>);
    await waitFor(() => expect(stomp.clients).toHaveLength(1));
    unmount();
    expect(stomp.clients[0]!.deactivate).toHaveBeenCalled();
  });

  it("stays offline for visitors", () => {
    render(<QueryClientProvider client={new QueryClient()}><RealtimeProvider enabled={false}><Listener onMessage={() => {}} /></RealtimeProvider></QueryClientProvider>);
    expect(stomp.clients).toHaveLength(0);
  });

  it("reconnects with backoff and jitter, never every 3 s (#1136, EO-47)", () => {
    expect(backoff(0)).toBe(0);
    expect(backoff(1, () => 0.5)).toBe(1000);
    expect(backoff(3, () => 0.5)).toBe(4000);
    expect(backoff(20, () => 0.5)).toBe(30_000);
    expect(backoff(2, () => 0)).toBe(1000);
    expect(backoff(2, () => 0.999)).toBe(2998);
  });

  describe("reconnecting at once (RT-2, #1358)", () => {
    const setVisibility = (state: "hidden" | "visible") => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
      document.dispatchEvent(new Event("visibilitychange"));
    };
    let now = 1_000_000;
    beforeEach(() => {
      now = 1_000_000;
      vi.spyOn(Date, "now").mockImplementation(() => now);
    });
    afterEach(() => {
      vi.restoreAllMocks();
      Reflect.deleteProperty(document, "visibilityState");
    });

    async function connected(queryClient = new QueryClient(), children: React.ReactNode = null) {
      render(<QueryClientProvider client={queryClient}><RealtimeProvider enabled>{children}</RealtimeProvider></QueryClientProvider>);
      await waitFor(() => expect(stomp.clients).toHaveLength(1));
      const client = stomp.clients[0]!;
      client.connected = true;
      act(() => client.onConnect?.());
      return client;
    }

    it("drops the old socket when the network comes back", async () => {
      const client = await connected();
      act(() => { window.dispatchEvent(new Event("online")); });
      expect(client.forceDisconnect).toHaveBeenCalledTimes(1);
    });

    it("drops a silent socket back in view after a long while hidden, not after a short one", async () => {
      const client = await connected();
      act(() => setVisibility("hidden"));
      now += 5_000;
      act(() => setVisibility("visible"));
      expect(client.forceDisconnect).not.toHaveBeenCalled();
      act(() => setVisibility("hidden"));
      now += LONG_HIDDEN_MS + 1;
      act(() => setVisibility("visible"));
      expect(client.forceDisconnect).toHaveBeenCalledTimes(1);
    });

    it("keeps a socket heard from lately after 60 s hidden, and reads nothing again itself (HB-1, #1744)", async () => {
      const queryClient = new QueryClient();
      const client = await connected(queryClient);
      const refetch = vi.spyOn(queryClient, "invalidateQueries");
      act(() => setVisibility("hidden"));
      for (let i = 0; i < 6; i++) { now += 10_000; client.webSocket!.hear(); }   // the server's heartbeat, every 10 s
      act(() => setVisibility("visible"));
      expect(client.forceDisconnect).not.toHaveBeenCalled();
      expect(refetch).not.toHaveBeenCalled();                    // the query cache's refetch on focus is the one pass

      act(() => setVisibility("hidden"));
      now += SILENT_MS + 40_000;                                 // a sleep: nothing heard for a minute
      act(() => setVisibility("visible"));
      expect(client.forceDisconnect).toHaveBeenCalledTimes(1);
    });

    it("never closes a socket that's already closing, nor unsubscribes on one (HB-2, #1744)", async () => {
      const client = await connected(new QueryClient(), <Listener onMessage={() => {}} />);
      expect(client.subscriptions.size).toBe(1);
      client.webSocket!.readyState = 2;                          // CLOSING
      act(() => { window.dispatchEvent(new Event("online")); });
      expect(client.forceDisconnect).not.toHaveBeenCalled();
      client.connected = false;
      act(() => client.onWebSocketClose?.());                    // the subscription ends with the socket
      expect(stomp.unsubscribed).toEqual([]);
    });

    it("cuts a backoff wait short instead, and a close it asked for doesn't count as a failure", async () => {
      const client = await connected();
      for (let i = 0; i < 6; i++) act(() => client.onWebSocketClose?.());   // six failures: a wait of 16 s or more
      client.connected = false;
      let ready = false;
      void client.beforeConnect!().then(() => { ready = true; });
      await act(async () => { await Promise.resolve(); });
      expect(ready).toBe(false);
      act(() => { window.dispatchEvent(new Event("online")); });
      await waitFor(() => expect(ready).toBe(true));
      expect(client.forceDisconnect).not.toHaveBeenCalled();                // nothing to drop: it was waiting

      client.connected = true;
      act(() => client.onConnect?.());
      act(() => { window.dispatchEvent(new Event("online")); });
      act(() => client.onWebSocketClose?.());                                 // the close it asked for
      const start = Date.now();
      await act(async () => { await client.beforeConnect!(); });
      expect(Date.now() - start).toBeLessThan(500);                          // no backoff after it
    });
  });
});
