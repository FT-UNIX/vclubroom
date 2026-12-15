import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter, type TestRouterHandle } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { CommunityRulesPage } from "./CommunityRulesPage";

let router: TestRouterHandle;

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));

const CURRENT = { version: 3, body: "## 1. Be kind\n\nAlways.", note: null, publishedAt: "2026-12-20T12:00:00Z" };
const HISTORY = [
  { version: 3, publishedAt: "2026-12-20T12:00:00Z", note: "Kinder.", publishedBy: { id: "a", displayName: "Ada" } },
  { version: 1, publishedAt: "2026-12-07T12:00:00Z", note: null, publishedBy: null },
];

function renderPage() {
  vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data:
    path === "/api/public/community-rules" ? CURRENT
      : path === "/api/admin/community-rules/versions" ? HISTORY
      : { ...HISTORY[1], body: "## Old rules" } })) as never);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter url="/admin/rules" path="/admin/rules" routes={{ "/admin": <p>Overview</p> }} onReady={(handle) => { router = handle; }}><CommunityRulesPage /></TestRouter></QueryClientProvider>);
  return router;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("CommunityRulesPage (E42-S10)", () => {
  it("keeps its heading while the rules fail, with Try again, and says when the earlier versions don't load (AD-2, #1430)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => path === "/api/public/community-rules"
      ? Promise.reject(new ApiError(500, { status: 500 } as never)) : Promise.resolve({ data: HISTORY })) as never);
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter url="/admin/rules" path="/admin/rules"><CommunityRulesPage /></TestRouter></QueryClientProvider>);
    expect(screen.getByRole("heading", { name: "Community rules" })).toBeTruthy();
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't load the rules");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    cleanup();

    vi.mocked(api.GET).mockImplementation(((path: string) => path === "/api/admin/community-rules/versions"
      ? Promise.reject(new ApiError(500, { status: 500 } as never)) : Promise.resolve({ data: CURRENT })) as never);
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter url="/admin/rules" path="/admin/rules"><CommunityRulesPage /></TestRouter></QueryClientProvider>);
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't load the earlier versions.");
  });

  it("opens on the current rules; Edit, then Publish after a confirm, needing a note to tell everyone", async () => {
    vi.mocked(api.PUT).mockResolvedValue({ data: { ...CURRENT, version: 4 } } as never);
    renderPage();
    expect(await screen.findByRole("heading", { name: "1. Be kind" })).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();                                  // nobody edits by accident
    expect(await screen.findByText("The approved text", { exact: false })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const publish = screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement;
    expect(publish.disabled).toBe(false);                                              // #1702: pressable, says why
    expect(screen.getByText("Nothing to publish: edit the rules first.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Rules, in Markdown"), { target: { value: "## 1. Be kind\n\nAlways, also in emoji." } });
    fireEvent.click(screen.getByRole("checkbox", { name: /Tell everyone/ }));
    fireEvent.click(publish);                                                          // a notice needs a note
    expect(screen.getByText("Say what changed, so the notice tells people something.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText(/What changed/));
    fireEvent.change(screen.getByLabelText(/What changed/), { target: { value: "Emoji count too." } });
    fireEvent.click(screen.getByRole("tab", { name: "Preview" }));
    expect(screen.getByRole("tabpanel", { name: "Preview" }).textContent).toContain("Always, also in emoji.");

    fireEvent.click(publish);
    expect(screen.getByRole("heading", { name: "Publish the new rules?" })).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Publish" }).at(-1)!);
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/admin/community-rules", { body: {
      baseVersion: 3, body: "## 1. Be kind\n\nAlways, also in emoji.", note: "Emoji count too.", tellEveryone: true } }));
  });

  it("keeps the edit when someone published first, and offers to copy it", async () => {
    vi.mocked(api.PUT).mockRejectedValue(new ApiError(409, { code: "RULES_CHANGED", detail: "Someone updated the rules since you opened them." } as never));
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Rules, in Markdown"), { target: { value: "Mine" } });
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Publish" }).at(-1)!);
    expect((await screen.findByRole("alert")).textContent).toContain("Another admin updated the rules since you opened them. Copy your text, then reload.");
    expect((screen.getByLabelText("Rules, in Markdown") as HTMLTextAreaElement).value).toBe("Mine");
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
  });

  it("copies an old version into the editor, and asks before leaving with changes", async () => {
    const router = renderPage();
    await screen.findByText("The approved text", { exact: false });
    fireEvent.click(screen.getAllByRole("button", { name: "Copy to editor" }).at(-1)!);
    await waitFor(() => expect((screen.getByLabelText("Rules, in Markdown") as HTMLTextAreaElement).value).toBe("## Old rules"));
    await router.navigate("/admin");
    expect(await screen.findByRole("heading", { name: "Leave without publishing?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    expect(router.location().pathname).toBe("/admin/rules");
    // RU-3 (#1064): copying again over unsaved changes asks first, and Keep my changes keeps them
    fireEvent.change(screen.getByLabelText("Rules, in Markdown"), { target: { value: "## Mine now" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Copy to editor" }).at(-1)!);
    expect(await screen.findByRole("heading", { name: "Replace your changes?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep my changes" }));
    expect((screen.getByLabelText("Rules, in Markdown") as HTMLTextAreaElement).value).toBe("## Mine now");
    fireEvent.change(screen.getByLabelText("Rules, in Markdown"), { target: { value: "## Old rules" } });

    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));                // asks first, like leaving
    expect(screen.getByRole("group", { name: "Discard your changes?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect((screen.getByLabelText("Rules, in Markdown") as HTMLTextAreaElement).value).toBe("## Old rules");
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.queryByLabelText("Rules, in Markdown")).toBeNull();
  });
});
