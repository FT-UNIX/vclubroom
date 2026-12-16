import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useLocation } from "@/shared/navigation";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { UserMenu } from "./UserMenu";
import type { Me } from "./useMe";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(async (path: string) => ({ data: path === "/api/me/status" ? status.current
  : path === "/api/support/tickets" ? status.tickets : undefined })), PUT: vi.fn() } }));
const status = vi.hoisted(() => ({ current: { mode: "AUTO" } as { mode: string }, tickets: [] as object[] }));

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function renderMenu(me: Me) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TestRouter url="/clubs">
        <UserMenu me={me} />
        <Where />
      </TestRouter>
    </QueryClientProvider>,
  );
}

async function openMenu() {
  const trigger = screen.getByRole("button", { name: /^Account menu/ });
  fireEvent.click(trigger);
  return screen.findByRole("menuitem", { name: "Settings" });
}

afterEach(() => { cleanup(); status.current = { mode: "AUTO" }; status.tickets = []; vi.mocked(api.GET).mockClear(); });

describe("UserMenu", () => {
  it("leads to my own profile", async () => {
    renderMenu({ id: "u1", login: "ada", displayName: "Ada", admin: false } as Me);
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "My profile" }));
    expect(screen.getByTestId("where").textContent).toBe("/u/ada");
  });

  it("shows the Admin console only to admins", async () => {
    renderMenu({ id: "u1", login: "ada", displayName: "Ada", admin: false } as Me);
    await openMenu();
    expect(screen.queryByRole("menuitem", { name: "Admin console" })).toBeNull();
  });

  it("gives focus back to the account menu's button when Choose a date… is cancelled (F378-5)", async () => {
    status.current = { mode: "BUSY" };
    renderMenu({ id: "u1", login: "ada", displayName: "Ada", admin: false } as Me);
    await openMenu();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Choose a date…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Account menu/ })));
  });

  it("opens Help & feedback's hub, with a dot while a request waits on me (RQ-1, #1464)", async () => {
    status.tickets = [{ number: 3, status: "WAITING_ON_REPORTER" }];
    renderMenu({ id: "u1", login: "ada", displayName: "Ada", admin: false } as Me);
    await openMenu();
    const item = await screen.findByRole("menuitem", { name: "Help & feedback, new answer" });
    fireEvent.click(item);
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/support"));
  });
});
