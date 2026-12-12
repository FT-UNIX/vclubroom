import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetServerSeeds, recordServerSeeds, useAsServerRendered } from "./serverSeeds";

const KEY = ["notifications", "unread-count"] as const;

function Badge() {
  const { data, isPending } = useAsServerRendered(useQuery({ queryKey: KEY, queryFn: async () => 7, staleTime: Infinity }), KEY);
  return <p>{isPending ? "loading" : `unread ${data}`}</p>;
}

/** The server's HTML from its seed (or none), then the browser hydrating it with `cached` already in its cache. */
async function hydrateWith(seed: number | undefined, cached: number) {
  const server = new QueryClient();
  if (seed !== undefined) server.setQueryData(KEY, seed);
  vi.stubGlobal("window", undefined);                      // as on the server: jsdom has a window
  const html = renderToString(<QueryClientProvider client={server}><Badge /></QueryClientProvider>);
  vi.unstubAllGlobals();
  const state = { mutations: [], queries: seed === undefined ? [] : [{ queryKey: KEY, queryHash: JSON.stringify(KEY), state: server.getQueryState(KEY)! }] };

  recordServerSeeds(state as never);
  const browser = new QueryClient();
  browser.setQueryData(KEY, cached);                       // another part of the page hydrated first and fetched it
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.appendChild(container);
  const recoverable = vi.fn();
  await act(async () => {
    hydrateRoot(container, <QueryClientProvider client={browser}><Badge /></QueryClientProvider>, { onRecoverableError: recoverable });
  });
  return { html, container, recoverable };
}

afterEach(() => {
  forgetServerSeeds();
  document.body.innerHTML = "";
});

describe("useAsServerRendered (#834)", () => {
  it("hydrates from the server's seed though the cache moved on, then shows the live data", async () => {
    const { html, container, recoverable } = await hydrateWith(1, 2);
    expect(html).toContain("unread 1");
    expect(recoverable).not.toHaveBeenCalled();             // no #418
    expect(container.textContent).toBe("unread 2");
  });

  it("hydrates as loading when the server had nothing (a count past its limit), then shows the live data", async () => {
    const { html, container, recoverable } = await hydrateWith(undefined, 3);
    expect(html).toContain("loading");
    expect(recoverable).not.toHaveBeenCalled();
    expect(container.textContent).toBe("unread 3");
  });

  it("is the live query on a render that isn't hydrating, as in the SPA", () => {
    let seen: unknown;
    function Probe() {
      seen = useAsServerRendered({ data: 5, status: "success", isPending: false, isSuccess: true, isError: false }, KEY);
      return null;
    }
    recordServerSeeds({ mutations: [], queries: [{ queryKey: KEY, queryHash: JSON.stringify(KEY), state: { data: 1 } }] } as never);
    render(<Probe />);                                       // a client render: no hydration, no seed
    expect(seen).toMatchObject({ data: 5 });
  });
});
