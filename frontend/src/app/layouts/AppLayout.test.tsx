import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestRouter } from "@/shared/navigation/testing";
import { AppLayout } from "./AppLayout";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn().mockResolvedValue({ data: [] }) } }));

afterEach(cleanup);

describe("the shell", () => {
  it("starts with a skip link to the page, past the top bar (E57-S08)", () => {
    const client = new QueryClient();
    client.setQueryData(["me"], null);
    render(<QueryClientProvider client={client}><TestRouter url="/somewhere"><AppLayout /></TestRouter></QueryClientProvider>);

    const focusable = document.querySelectorAll("a[href], button, [tabindex]:not([tabindex='-1'])");
    const skip = screen.getByRole("link", { name: "Skip to content" });
    expect(focusable[0]).toBe(skip);
    expect(skip.getAttribute("href")).toBe("#main");
    expect(screen.getByRole("main").id).toBe("main");
  });

  it("puts my places, a divider, then other people's in the top bar: six links (PM-1, E59-S10)", () => {
    const client = new QueryClient();
    client.setQueryData(["me"], { id: "u1", login: "dana", displayName: "Dana", roles: [], platformRoles: [] });
    render(<QueryClientProvider client={client}><TestRouter url="/"><AppLayout /></TestRouter></QueryClientProvider>);

    const nav = screen.getAllByRole("navigation", { name: "Main" })[0]!;
    expect(within(nav).getAllByRole("link").map((link) => link.textContent))
      .toEqual(["Home", "Clubs", "Calendar", "Community", "Messages", "People"]);
    expect(nav.querySelector("[data-nav-divider]")?.getAttribute("aria-hidden")).toBe("true");
  });
});
