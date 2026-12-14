import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ChatRoom } from "./ChatRoom";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("@/shared/realtime/RealtimeProvider", () => ({ useTopic: () => undefined }));
afterEach(cleanup);

const message = (id: number, body: string) => ({ id, body, clientNonce: `n${id}`, author: { displayName: "Ada" }, createdAt: "2026-10-19T17:00:00Z" });
const PAGES: Record<string, ReturnType<typeof message>[]> = {
  ch1: [message(2, "a-two"), message(3, "a-three")],
  ch2: [message(10, "b-ten"), message(11, "b-eleven"), message(12, "b-twelve")],
};

/** ChannelPage renders one ChatRoom for /c/:slug/s/:space/:channel: moving between chat channels keeps it mounted. */
function Switcher() {
  const [id, setId] = useState("ch1");
  return (
    <>
      <button onClick={() => setId("ch2")}>to ch2</button>
      <ChatRoom channel={{ id, canWrite: true, currentEra: 1 }} readFrom={id === "ch1" ? 2 : 11} />
    </>
  );
}

it("puts the New divider at the second channel's own read position after switching channels", async () => {
  vi.mocked(api.GET).mockImplementation(((_p: string, init: { params: { path: { channelId: string } } }) =>
    Promise.resolve({ data: { items: PAGES[init.params.path.channelId], nextBefore: null } })) as never);
  vi.mocked(api.PUT).mockResolvedValue({} as never);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter path="/"><Switcher /></TestRouter></QueryClientProvider>);

  expect((await waitFor(() => { const found = document.querySelector<HTMLElement>('[data-divider="new"]'); if (!found) throw new Error("no divider yet"); return found; })).nextElementSibling?.textContent).toContain("a-three");
  fireEvent.click(screen.getByRole("button", { name: "to ch2" }));
  await screen.findByText("b-twelve");
  const divider = screen.getByRole("list", { name: "Messages" }).querySelector('[data-divider="new"]');
  expect(divider?.nextElementSibling?.textContent).toContain("b-twelve");
});
