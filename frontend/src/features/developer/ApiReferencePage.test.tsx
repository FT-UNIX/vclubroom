import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestRouter } from "@/shared/navigation/testing";
import { ApiReferencePage, areaName } from "./ApiReferencePage";

vi.mock("@/features/auth", () => ({ useMe: () => ({ data: null }) }));

const doc = {
  paths: {
    "/api/me": { get: { operationId: "getMe", summary: "Get your profile", tags: ["me-controller"], responses: { 200: { description: "OK" } } } },
    "/api/clubs/{clubId}/posts": {
      post: {
        operationId: "createPost", tags: ["post-controller"],
        parameters: [{ name: "clubId", in: "path", required: true, schema: { type: "string" } }],
        requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/PostRequest" } } } },
        responses: { 201: { description: "Created" } },
      },
      delete: { operationId: "deletePosts", tags: ["post-controller"], responses: {} },
    },
  },
};

function renderPage(url = "/developers/api") {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <TestRouter url={url} path="/developers/api"><ApiReferencePage /></TestRouter>
  </QueryClientProvider>);
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the API reference (#1368, AD-17)", () => {
  it("lists every operation by area, with its method word, path and summary", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(doc) }));
    renderPage();
    expect(screen.getByRole("heading", { level: 1, name: "Clubroom App API v1" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Download OpenAPI (JSON)" }).getAttribute("href")).toBe("/v3/api-docs");
    expect(screen.getByText("Limits per token: 1,000 requests an hour, in bursts of up to 60. Writes (POST, PUT, PATCH, DELETE): "
      + "60 an hour, in bursts of up to 10. Over a limit you get 429, and Retry-After says how many seconds to wait.")).toBeTruthy();
    // logged out, Settings › Developer goes through Log in
    expect(screen.getByRole("link", { name: "Settings › Developer" }).getAttribute("href")).toBe("/login?returnTo=%2Fsettings%2Fdeveloper");

    const posts = await screen.findByRole("region", { name: "Post" });
    const [phone, links] = screen.getAllByRole("navigation", { name: "On this page" });   // jsdom applies no CSS: both
    expect(within(phone!).getByText("On this page (2 areas)")).toBeTruthy();
    expect(within(links!).getAllByRole("link").map((a) => a.textContent)).toEqual(["Post", "Your account"]);   // A to Z
    expect(within(links!).getByRole("link", { name: "Your account" }).getAttribute("href")).toBe("#area-me-controller");
    // the path is POST's and DELETE's: the operation's own details is the one with its id
    const create = within(posts).getAllByText("/api/clubs/{clubId}/posts", { selector: "code" })
      .map((code) => code.closest("details")!).find((details) => details.id === "createPost")!;
    expect(create).toBeTruthy();
    expect(within(create).getByText("POST")).toBeTruthy();
    expect(within(create).getByText("PostRequest")).toBeTruthy();
    expect(within(create).getByText("path, required, string")).toBeTruthy();
    expect(screen.queryByText(/undefined/)).toBeNull();                         // no summary: method and path only
    expect(screen.getByText("Get your profile")).toBeTruthy();
  });

  it("opens the row a link points to", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(doc) }));
    window.history.replaceState(null, "", "/developers/api#getMe");
    renderPage("/developers/api#getMe");
    await waitFor(() => expect((document.getElementById("getMe") as HTMLDetailsElement).open).toBe(true));
    window.history.replaceState(null, "", "/");
  });

  it("says when the reference couldn't load, with Try again, and keeps the downloads", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: false, status: 503 }).mockResolvedValue({ ok: true, json: () => Promise.resolve(doc) });
    vi.stubGlobal("fetch", fetchMock);
    renderPage();
    expect((await screen.findByRole("alert")).textContent).toContain("The API reference couldn't load. Try again.");
    expect(screen.getByRole("link", { name: "Download OpenAPI (YAML)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("region", { name: "Post" })).toBeTruthy();
  });

  it("names springdoc's default areas in words until they're tagged", () => {
    expect(areaName("club-event-controller")).toBe("Club event");
    expect(areaName("Clubs")).toBe("Clubs");
    expect(areaName("cant-log-in-controller")).toBe("Can't log in");
    expect(areaName("o-auth-app-controller")).toBe("OAuth apps");
    expect(areaName("two-factor-controller")).toBe("Two-factor login");
  });
});
