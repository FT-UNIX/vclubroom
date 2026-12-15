import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppLayout } from "@/app/layouts/AppLayout";
import { TestRouter } from "@/shared/navigation/testing";
import { useRegisterChatSkips } from "./chatSkips";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn().mockResolvedValue({ data: [] }) } }));

afterEach(cleanup);

function Chat({ composer, newest }: { composer: (() => void) | null; newest: () => void }) {
  useRegisterChatSkips({ composer, newest });
  return null;
}

function renderShell(chat: React.ReactNode) {
  const client = new QueryClient();
  client.setQueryData(["me"], null);
  render(<QueryClientProvider client={client}><TestRouter url="/messages"><AppLayout />{chat}</TestRouter></QueryClientProvider>);
}

describe("chat skip links (KB-1, #1646)", () => {
  it("come first on a chat page: the message box, the newest message, then the page", () => {
    const composer = vi.fn();
    const newest = vi.fn();
    renderShell(<Chat composer={composer} newest={newest} />);
    const links = [...document.querySelectorAll("a[href]")].slice(0, 3).map((a) => a.textContent);
    expect(links).toEqual(["Skip to the message box", "Skip to the newest message", "Skip to content"]);
    fireEvent.click(screen.getByRole("link", { name: "Skip to the message box" }));
    expect(composer).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("link", { name: "Skip to the newest message" }));
    expect(newest).toHaveBeenCalled();
  });

  it("leave out the message box where there's none to write in", () => {
    renderShell(<Chat composer={null} newest={vi.fn()} />);
    expect(screen.queryByRole("link", { name: "Skip to the message box" })).toBeNull();
    expect(screen.getByRole("link", { name: "Skip to the newest message" })).toBeTruthy();
  });

  it("are gone off a chat page", () => {
    renderShell(null);
    expect(screen.queryByRole("link", { name: "Skip to the newest message" })).toBeNull();
    expect(screen.getByRole("link", { name: "Skip to content" })).toBeTruthy();
  });
});
