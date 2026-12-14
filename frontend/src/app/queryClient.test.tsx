import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useLocation } from "@/shared/navigation";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearSessionEnded, isSessionEnded } from "@/shared/lib/sessionEnded";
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

function renderPage(status: number, code?: string) {
  const client = createQueryClient();
  client.setQueryData(["me"], student);                   // logged in when the page opened
  render(
    <QueryClientProvider client={client}>
      <TestRouter url="/clubs/new?draft=1" routes={{ "/login": <LoginProbe /> }}><RequireAuth><SessionEndedBanner /><Page status={status} code={code} /></RequireAuth></TestRouter>
    </QueryClientProvider>,
  );
  return client;
}

describe("queryClient", () => {
  it("keeps the page and what was typed when the session ends, and says so (EF-1, #1221)", async () => {
    const client = renderPage(401);

    expect((await screen.findByRole("alert")).textContent).toContain("Your session ended. Log in again to carry on.");
    expect(screen.queryByText(/login page/)).toBeNull();                 // no jump: the page stays
    expect(client.getQueryData(["me"])).toEqual(student);
    expect(isSessionEnded()).toBe(true);
  });

  it("logs in again by a full load, with the reason and the page to come back to", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    renderPage(401);
    fireEvent.click(await screen.findByRole("button", { name: "Log in" }));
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
