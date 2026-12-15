import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestRouter } from "@/shared/navigation/testing";
import { clearSessionEnded, markSessionEnded } from "@/shared/lib/sessionEnded";
import { registerDirtyCheck, resetUnsaved } from "@/shared/lib/unsaved";
import { SessionEndedBanner } from "./SessionEndedBanner";

vi.mock("./useMe", () => ({ useMe: () => ({ data: { id: "ada", login: "ada" } }) }));

afterEach(() => {
  cleanup();
  act(() => { clearSessionEnded(); resetUnsaved(); });
  vi.unstubAllGlobals();
});

function renderBanner() {
  act(() => markSessionEnded());
  render(<TestRouter url="/settings/profile"><SessionEndedBanner /></TestRouter>);
}

describe("logging back in keeps a changed form (EF-1c, #1582)", () => {
  it("with a form changed, opens Log in in a new tab and keeps the page, and Log in still works if that tab is closed", () => {
    const open = vi.fn(() => ({}) as Window);
    const assign = vi.fn();
    vi.stubGlobal("open", open);
    vi.stubGlobal("location", { ...window.location, assign });
    registerDirtyCheck(() => true);
    renderBanner();
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));
    expect(open).toHaveBeenCalledWith("/login?ended=1&popup=1", "_blank");
    expect(assign).not.toHaveBeenCalled();
    expect(screen.getByText("Log in in the new tab, then come back. What you typed stays here.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));              // the new tab was closed: again
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("when the browser won't open a tab, keeps what it can and does the full load", () => {
    const assign = vi.fn();
    vi.stubGlobal("open", vi.fn(() => null));
    vi.stubGlobal("location", { ...window.location, assign });
    registerDirtyCheck(() => true);
    renderBanner();
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));
    expect(assign).toHaveBeenCalledWith("/login?ended=1&returnTo=%2Fsettings%2Fprofile");
  });

  it("in the installed app, never opens another browser: keeps the forms and does the full load (P1582-1)", () => {
    const open = vi.fn(() => ({}) as Window);
    const assign = vi.fn();
    vi.stubGlobal("open", open);
    vi.stubGlobal("location", { ...window.location, assign });
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(display-mode: standalone)", addEventListener: () => {}, removeEventListener: () => {} }));
    registerDirtyCheck(() => true);
    renderBanner();
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));
    expect(open).not.toHaveBeenCalled();
    expect(assign).toHaveBeenCalledWith("/login?ended=1&returnTo=%2Fsettings%2Fprofile");
  });

  it("with nothing changed, does the full load as before", () => {
    const open = vi.fn();
    const assign = vi.fn();
    vi.stubGlobal("open", open);
    vi.stubGlobal("location", { ...window.location, assign });
    renderBanner();
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));
    expect(open).not.toHaveBeenCalled();
    expect(assign).toHaveBeenCalledWith("/login?ended=1&returnTo=%2Fsettings%2Fprofile");
  });
});
