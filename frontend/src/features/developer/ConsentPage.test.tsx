import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { loadPage } from "@/shared/lib/loadPage";
import { ApiError } from "@/shared/api/errors";
import { answerConfirm, confirmAsked } from "@/shared/lib/confirmIdentity";
import { ConsentPage } from "./ConsentPage";
import { wholeText } from "@/shared/ui/wholeText";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));
vi.mock("@/shared/lib/loadPage", () => ({ loadPage: vi.fn() }));

const stats = { clientId: "vcr_app_stats", name: "Club stats", description: "Charts of my clubs", homepageUrl: "https://stats.example/about",
  ownerName: "Omar Owner", scopes: ["profile:read", "forum:read"], granted: [] as string[] };
const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ redirectUri: "https://stats.example/cb?code=c0de&state=s" }), { status: 200 }));
});

afterEach(() => {
  if (confirmAsked()) answerConfirm(false);
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function renderConsent(request: object = stats, query = "client_id=vcr_app_stats&scope=profile:read%20forum:read&state=st%3D") {
  vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/me" ? { login: "ada.lopes" } : request })) as never);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TestRouter url={`/oauth/consent?${query}`} path="/oauth/consent"><ConsentPage /></TestRouter>
    </QueryClientProvider>,
  );
}

/** The form fields the page sent to the authorization server. */
function sent(): URLSearchParams {
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("/oauth2/authorize");
  expect(init.method).toBe("POST");
  return init.body as URLSearchParams;
}

describe("ConsentPage", () => {
  it("shows the app and one line per thing it asks for, and authorizes all of it (U-23)", async () => {
    renderConsent();

    expect(await screen.findByText(wholeText("Club stats wants to:"), {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByText(/Made by Omar Owner/)).toBeTruthy();
    expect(screen.getByText(/Logged in as @ada.lopes/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "stats.example" }).getAttribute("href")).toBe("https://stats.example/about");
    expect(api.GET).toHaveBeenCalledWith("/api/oauth/consent", { params: { query: { client_id: "vcr_app_stats", scope: "profile:read forum:read" } } });
    expect(screen.getByText("Profile: see your profile and other people's profiles")).toBeTruthy();       // DE-10's words
    expect(screen.getByText(/^Forum: read posts and comments in clubs and Community you can see, including other people's/)).toBeTruthy();
    expect(screen.getByText("Includes other people's messages")).toBeTruthy();
    expect(screen.getByText("Apps can never read your direct messages.")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();                                   // all or nothing
    expect(screen.queryByText("Verified")).toBeNull();
    expect(screen.getByText("Clubroom admins haven't checked this app. Allow only apps you trust.")).toBeTruthy();
    expect(screen.getByText("It keeps this access until you remove it, even when you're not using it. Remove it any time in Settings › Connected apps.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Allow" }));

    await waitFor(() => expect(loadPage).toHaveBeenCalledWith("https://stats.example/cb?code=c0de&state=s"));
    const body = sent();
    expect(body.get("client_id")).toBe("vcr_app_stats");
    expect(body.get("state")).toBe("st=");
    expect(body.getAll("scope")).toEqual(["profile:read", "forum:read"]);
  });

  it("shows the 42 login inline and the Verified mark (U-23)", async () => {
    renderConsent({ ...stats, name: "UC.OS", verified: true, fortyTwoLogin: "alopes", scopes: ["openid", "platform:identity"] },
      "client_id=vcr_app_stats&scope=openid%20platform:identity&state=st");
    expect((await screen.findByText("alopes", {}, { timeout: 3000 })).className).toContain("font-mono");
    expect(screen.getByText(/Know if you're a 42 student, and see your 42 login/)).toBeTruthy();
    expect(screen.getByTitle("Verified: checked by Clubroom admins")).toBeTruthy();
    expect(screen.queryByText(/haven't checked this app/)).toBeNull();
    expect(screen.getByText("Know who you are: your Clubroom name and name")).toBeTruthy();
  });

  it("cancels by allowing nothing, so the app hears access was denied", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ redirectUri: "https://stats.example/cb?error=access_denied" }), { status: 200 }));
    renderConsent();

    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }, { timeout: 3000 }));

    await waitFor(() => expect(loadPage).toHaveBeenCalledWith("https://stats.example/cb?error=access_denied"));
    expect(sent().getAll("scope")).toEqual([]);
  });

  it("says so when the request has expired", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 400 }));
    renderConsent();

    fireEvent.click(await screen.findByRole("button", { name: "Allow" }, { timeout: 3000 }));

    expect((await screen.findByRole("alert")).textContent).toContain("expired");
    expect(loadPage).not.toHaveBeenCalled();
  });

  it("names the maker by Clubroom name, leads with what's new, and says where you'll go back (DV-37 to DV-39)", async () => {
    renderConsent({ ...stats, ownerHandle: "omar", granted: ["profile:read"], returnHosts: ["stats.example"] });

    expect(await screen.findByText(wholeText("Club stats now also wants to:"), {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByText(/Made by Omar Owner \(@omar\)/)).toBeTruthy();
    const lines = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(lines[0]).toMatch(/^New:.*Forum: read posts/);
    expect(lines[1]).toMatch(/Profile: see your profile.*\(already allowed\)$/);
    expect(screen.getByText(/You'll go back to/).textContent).toBe("You'll go back to stats.example.");
  });

  it("explains itself when opened without an app's request", () => {
    renderConsent(stats, "");

    expect(screen.getByText(/part of logging in to an app/)).toBeTruthy();
    expect(api.GET).not.toHaveBeenCalledWith("/api/oauth/consent", expect.anything());
  });

  it("lists a scope it can't describe as unknown access, and Allow can't go through; Cancel still answers (#1026, DE-10)", async () => {
    renderConsent({ ...stats, scopes: ["profile:read", "polls:read"] });
    const line = await screen.findByText((_, el) => el?.tagName === "SPAN" && el.textContent === "Unknown access: polls:read", {}, { timeout: 3000 });
    expect(line.querySelector("code")?.textContent).toBe("polls:read");
    const allow = screen.getByRole("button", { name: "Allow" });
    expect(allow.getAttribute("aria-disabled")).toBe("true");
    const why = document.getElementById(allow.getAttribute("aria-describedby") ?? "");
    expect(why?.textContent).toBe("This app asks for access Clubroom doesn't know, so you can't allow it. Tell the app's developer.");
    fireEvent.click(allow);
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(sent().getAll("scope")).toEqual([]);                                          // refusing sends nothing
  });

  it.each([
    [400, "This request has expired: go back to the app and log in again."],
    [404, "This request has expired: go back to the app and log in again."],
    [502, "Couldn't answer this app. Try again."],                                      // RE-1 (#1586): failureText's words
  ])("says an answer's failure apart: %s (E1026-2)", async (status, text) => {
    fetchMock.mockResolvedValueOnce(new Response("{}", { status }));
    renderConsent();
    fireEvent.click(await screen.findByRole("button", { name: "Allow" }, { timeout: 3000 }));
    expect((await screen.findByRole("alert")).textContent).toBe(text);
  });

  it("says Couldn't answer when the connection drops (E1026-2)", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderConsent();
    fireEvent.click(await screen.findByRole("button", { name: "Allow" }, { timeout: 3000 }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't answer this app. Try again.");
  });

  it("asks \"Confirm it's you\" when the last proof is old, then sends the answer again (#1188-1)", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ status: 403, code: "SIGN_IN_AGAIN" }), { status: 403 }));
    renderConsent();
    fireEvent.click(await screen.findByRole("button", { name: "Allow" }, { timeout: 3000 }));
    await waitFor(() => expect(confirmAsked()).not.toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();                                      // never "This request has expired"
    answerConfirm(true);
    await waitFor(() => expect(loadPage).toHaveBeenCalledWith("https://stats.example/cb?code=c0de&state=s"));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    [new ApiError(404, { status: 404, code: "APP_NOT_FOUND" }), "This app doesn't exist any more."],
    [new ApiError(400, { status: 400, code: "UNKNOWN_SCOPE" }), /^This app asked for something Clubroom doesn't offer\.$/],
    [new ApiError(500, { status: 500 }), /Couldn't load this request/],                             // EO-25: with Try again
  ])("tells its failures apart (#1026): %s", async (error, text) => {
    vi.mocked(api.GET).mockImplementation(((path: string) => path === "/api/me" ? Promise.resolve({ data: { login: "ada.lopes" } })
      : Promise.reject(error)) as never);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TestRouter url="/oauth/consent?client_id=vcr_app_stats&scope=profile:read&state=s" path="/oauth/consent"><ConsentPage /></TestRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText(text, {}, { timeout: 3000 })).toBeTruthy();
  });

  it("keeps Allow pressable, and says to choose something when there's nothing to allow (F1026-1)", async () => {
    renderConsent({ ...stats, scopes: [] }, "client_id=vcr_app_stats&scope=&state=st%3D");
    fireEvent.click(await screen.findByRole("button", { name: "Allow" }, { timeout: 3000 }));
    expect(screen.getByText("Choose at least one thing this app may do.")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
