import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { TestRouter } from "@/shared/navigation/testing";
import { MessagesNavLink } from "./MessagesNavLink";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));
vi.mock("./api", async (original) => ({ ...(await original<typeof import("./api")>()), useConversationsLive: () => {} }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("MessagesNavLink (PM-1, E59-S10)", () => {
  it("counts the conversations with unread messages, not the messages", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: [{ id: "a", unread: 4 }, { id: "b", unread: 0 }, { id: "c", unread: 1 }] } as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><MessagesNavLink className={() => ""} /></TestRouter></QueryClientProvider>);
    const link = await screen.findByRole("link", { name: "Messages, 2 unread conversations" });
    expect(link.textContent).toBe("Messages2");
  });

  it("asks for no count and shows none once the session ended (#1436 review)", () => {
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><MessagesNavLink className={() => ""} live={false} /></TestRouter></QueryClientProvider>);
    expect(screen.getByRole("link").textContent).toBe("Messages");
    expect(api.GET).not.toHaveBeenCalled();
  });
});
