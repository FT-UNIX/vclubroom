import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { CheckInButton } from "./CheckInButton";

vi.mock("@/shared/api/client", () => ({ api: { PUT: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const renderIt = (checkedIn: boolean) => render(<QueryClientProvider client={new QueryClient()}>
  <CheckInButton goalId="g1" checkedIn={checkedIn} title="Daily kata" /></QueryClientProvider>);

describe("Check in (GP-1, GP-2, #1459)", () => {
  it("says which in aria-pressed, its name starting with its visible words (WCAG 2.5.3, #1459)", () => {
    renderIt(false);
    expect(screen.getByRole("button", { name: "Check in to Daily kata" }).getAttribute("aria-pressed")).toBe("false");
    cleanup();
    renderIt(true);
    expect(screen.getByRole("button", { name: "Checked in, Daily kata" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("stays focusable while it saves, and a second press does nothing", async () => {
    vi.mocked(api.PUT).mockReturnValue(new Promise(() => {}) as never);
    vi.mocked(api.DELETE).mockReturnValue(new Promise(() => {}) as never);
    renderIt(false);
    const button = screen.getByRole("button", { name: "Check in to Daily kata" });
    fireEvent.click(button);
    await vi.waitFor(() => expect(button.getAttribute("aria-busy")).toBe("true"));
    expect(button.hasAttribute("disabled")).toBe(false);
    const calls = vi.mocked(api.PUT).mock.calls.length + vi.mocked(api.DELETE).mock.calls.length;
    fireEvent.click(button);
    expect(vi.mocked(api.PUT).mock.calls.length + vi.mocked(api.DELETE).mock.calls.length).toBe(calls);
  });
});
