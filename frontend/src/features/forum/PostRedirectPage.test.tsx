import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { TestRouter, type TestRouterHandle } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { PostRedirectPage } from "./PostRedirectPage";

let router: TestRouterHandle;

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

function renderAt(postGet: () => Promise<unknown>, url = "/posts/p1") {
  vi.mocked(api.GET).mockImplementation(((path: string) => {
    if (path === "/api/posts/{postId}") return postGet();
    if (path === "/api/channels/{channelId}") return Promise.resolve({ data: { id: "ch1", spaceSlug: "general", slug: "posts" } });
    return Promise.resolve({ data: { id: "c1", slug: "chess-club" } });
  }) as never);
  render(<QueryClientProvider client={new QueryClient()}><TestRouter url={url} path="/posts/:postId" routes={{ "/c/:slug/s/:space/:channel": <p>channel page</p> }} onReady={(handle) => { router = handle; }}><PostRedirectPage /></TestRouter></QueryClientProvider>);
  return router;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("PostRedirectPage", () => {
  it("goes to the post's channel", async () => {
    const router = renderAt(() => Promise.resolve({ data: { id: "p1", channelId: "ch1", clubId: "c1" } }));
    await waitFor(() => expect(router.location().pathname).toBe("/c/chess-club/s/general/posts"));
    expect(router.location().search).toBe("?post=p1");                       // #981: and opens at the post
  });

  it("keeps a comment's id, for a comment or a reply notification (#981)", async () => {
    const router = renderAt(() => Promise.resolve({ data: { id: "p1", channelId: "ch1", clubId: "c1" } }), "/posts/p1?comment=k9");
    await waitFor(() => expect(router.location().search).toBe("?post=p1&comment=k9"));
  });

  it("says the same for a post out of reach and one that isn't there, never that it exists (#1111, NX-3)", async () => {
    renderAt(() => Promise.reject(new ApiError(403, { status: 403, code: "CHANNEL_READ_DENIED" })));
    expect(await screen.findByText("This post isn't available.")).toBeTruthy();
    expect(screen.queryByText(/space you can't read/)).toBeNull();
    cleanup();
    renderAt(() => Promise.reject(new ApiError(404, { status: 404, code: "NOT_FOUND" })));
    expect(await screen.findByText("This post isn't available.")).toBeTruthy();
  });
});
