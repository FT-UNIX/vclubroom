import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LogoutFailedBanner } from "./LazyLogoutFailedBanner";
import { showLogoutFailed } from "./logoutFailed";

afterEach(cleanup);

describe("LogoutFailedBanner (SD-3)", () => {
  it("loads and stays once a logout failed, until it's closed", async () => {
    render(<QueryClientProvider client={new QueryClient()}><LogoutFailedBanner /></QueryClientProvider>);
    expect(screen.queryByRole("alert")).toBeNull();
    act(() => showLogoutFailed());
    expect((await screen.findByRole("alert", {}, { timeout: 5000 })).textContent).toContain("We couldn't log you out.");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});
