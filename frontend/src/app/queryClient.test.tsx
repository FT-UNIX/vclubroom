import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useLocation } from "@/shared/navigation";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearSessionEnded, isSessionEnded, markSessionEnded } from "@/shared/lib/sessionEnded";
import { RequireAuth, SessionEndedBanner } from "@/features/auth";
import type { Me } from "@/features/auth";
import { ApiError } from "@/shared/api/errors";
import { createQueryClient } from "./queryClient";

afterEach(() => { cleanup(); clearSessionEnded(); });

const student: Me = { id: "u1", login: "jdoe", displayName: "John Doe", provider: "FORTY_TWO", admin: false };

function LoginProbe() {
  const location = useLocation();
  return <p>login page {location.search}</p>;
}

/** A protected page whose data request fails with the given status. */
function Page({ status, code = "X" }: { status: number; code?: string }) {
  const { error } = useQuery({
    queryKey: ["page", status, code],
    queryFn: () => Promise.reject(new ApiError(status, { status, title: "x", detail: "x", code } as never)),
  });
  return <p>{error ? `error ${status}` : "loading"}</p>;
}

/** A public part of the shell (outside RequireAuth), reading what anyone may see. */
function PublicPart() {
  const { data } = useQuery({ queryKey: ["public", "clubs"], queryFn: () => Promise.resolve("Chess Club") });
  return <p>public {data ?? "…"}</p>;
}

function renderPage(status: number, code?: string) {
  const client = createQueryClient();
  client.setQueryData(["me"], student);                   // logged in when the page opened
  render(
    <QueryClientProvider client={client}>
      <TestRouter url="/clubs/new?draft=1" routes={{ "/login": <LoginProbe /> }}>
        <><SessionEndedBanner /><PublicPart /><RequireAuth><Page status={status} code={code} /></RequireAuth></>
      </TestRouter>
    </QueryClientProvider>,
  );
  return client;
}

describe("queryClient", () => {
  it("says the session ended and keeps the URL, but no members' page (EF-1, U-293 A)", async () => {
    const client = renderPage(401);

    expect((await screen.findByRole("alert")).textContent).toContain("Your session ended. Log in again to carry on.");
    expect(screen.getByText("Log in again to see this page. Your drafts are kept, and you'll come back here.")).toBeTruthy();
    expect(screen.queryByText(/error 401|loading/)).toBeNull();          // the page itself is gone from the screen
    expect(screen.queryByText(/login page/)).toBeNull();                 // no jump: the URL stays
    expect(client.getQueryData(["me"])).toEqual(student);                // drafts keep their person (U-190 B)
    expect(isSessionEnded()).toBe(true);
  });

  it("forgets everything cached of theirs at once, such as who they blocked (#1436, the E25-S01 guarantee)", async () => {
    const client = createQueryClient();
    client.setQueryData(["me"], student);
    client.setQueryData(["me", "blocks"], [{ id: "u9", displayName: "Someone they blocked" }]);
    client.setQueryData(["conversations"], [{ id: "c1", title: "A private chat" }]);
    client.setQueryData(["notifications", "unread"], 4);
    markSessionEnded();
    expect(client.getQueryData(["me", "blocks"])).toBeUndefined();
    expect(client.getQueryData(["conversations"])).toBeUndefined();
    expect(client.getQueryData(["notifications", "unread"])).toBeUndefined();
    expect(client.getQueryData(["me"])).toEqual(student);
  });

  it("keeps public parts rendering, asked again as anyone (U-293 A)", async () => {
    renderPage(401);
    await screen.findByRole("alert");
    await waitFor(() => expect(screen.getByText("public Chess Club")).toBeTruthy());
  });

  it("logs in again by a full load, with the reason and the page to come back to", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    renderPage(401);
    fireEvent.click(within(await screen.findByRole("alert")).getByRole("button", { name: "Log in" }));
    // a full load: nothing of the ended session (who they blocked…) stays in memory for the next person
    expect(assign).toHaveBeenCalledWith("/login?ended=1&returnTo=%2Fclubs%2Fnew%3Fdraft%3D1");
    vi.unstubAllGlobals();
  });

  it("logs in again with ?ended=update when the update cut ended the session (RD-2, #1236)", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    renderPage(401, "SESSION_ENDED_BY_UPDATE");
    fireEvent.click(await screen.findByRole("button", { name: "Log in" }));
    expect(assign).toHaveBeenCalledWith("/login?ended=update&returnTo=%2Fclubs%2Fnew%3Fdraft%3D1");
  });

  it("logs in again from the page's own line the same way", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    renderPage(401);
    const line = (await screen.findByText(/^Your session ended\. Log in again to carry on\./, { selector: "main p, div > p" })).parentElement!;
    fireEvent.click(within(line).getByRole("button", { name: "Log in" }));
    expect(assign).toHaveBeenCalledWith("/login?ended=1&returnTo=%2Fclubs%2Fnew%3Fdraft%3D1");
    vi.unstubAllGlobals();
  });

  it("doesn't take a missing second factor for an ended session", async () => {
    const client = createQueryClient();
    client.setQueryData(["me"], student);
    render(
      <QueryClientProvider client={client}>
        <TestRouter url="/clubs/new"><RequireAuth><Page status={401} code="TWO_FACTOR_REQUIRED" /></RequireAuth></TestRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("error 401")).toBeTruthy();
    expect(isSessionEnded()).toBe(false);
  });

  it("keeps the session for other errors", async () => {
    const client = renderPage(403);

    expect(await screen.findByText("error 403")).toBeTruthy();
    expect(client.getQueryData(["me"])).toEqual(student);
  });
});
