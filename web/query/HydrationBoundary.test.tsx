import { dehydrate, QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HydrationBoundary } from "./HydrationBoundary";

const KEY = ["conversations"];

function List() {
  const { data } = useQuery({ queryKey: KEY, queryFn: () => new Promise<string[]>(() => {}), enabled: false });
  return <p>{data ? data.join(", ") : "skeleton"}</p>;
}

function serverState() {
  const server = new QueryClient();
  server.setQueryData(KEY, ["Ana", "Ben"]);
  return dehydrate(server);
}

describe("HydrationBoundary (E43-S06)", () => {
  it("gives a page its server data in the first render though the shell made the query first, empty", () => {
    const client = new QueryClient();
    client.getQueryCache().build(client, { queryKey: KEY });          // what the shell's unread count does first
    const html = renderToString(
      <QueryClientProvider client={client}><HydrationBoundary state={serverState()}><List /></HydrationBoundary></QueryClientProvider>,
    );
    expect(html).toContain("Ana, Ben");
  });

  it("leaves a query that already has data to TanStack's boundary, which never overwrites it in render", () => {
    const client = new QueryClient();
    client.setQueryData(KEY, ["Cached"]);
    const html = renderToString(
      <QueryClientProvider client={client}><HydrationBoundary state={serverState()}><List /></HydrationBoundary></QueryClientProvider>,
    );
    expect(html).toContain("Cached");
  });
});
