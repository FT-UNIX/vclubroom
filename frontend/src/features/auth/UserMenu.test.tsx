import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { UserMenu } from "./UserMenu";
import type { Me } from "./useMe";

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function renderMenu(me: Me) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={["/clubs"]}>
        <UserMenu me={me} />
        <Routes><Route path="*" element={<Where />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openMenu() {
  const trigger = screen.getByRole("button", { name: /^Account menu/ });
  fireEvent.click(trigger);
  return screen.findByRole("menuitem", { name: "Settings" });
}

afterEach(cleanup);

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
});
