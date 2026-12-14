import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ProfileLinks, withScheme } from "./ProfileLinks";
import { ProfileLinksEditor } from "./ProfileLinksEditor";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const look = { accent: "teal", bannerMediaId: "b1", linkStyle: "ICON_AND_LABEL" as const, links: [
  { label: "GitHub", url: "https://github.com/ana" }, { url: "https://www.ana.dev/blog" },
] };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderEditor() {
  vi.mocked(api.GET).mockResolvedValue({ data: look } as never);
  vi.mocked(api.PUT).mockImplementation(async (_path, init) => ({ data: (init as { body: object }).body }) as never);
  render(<QueryClientProvider client={new QueryClient()}><ProfileLinksEditor userId="me" /></QueryClientProvider>);
}

describe("profile links (E42-S03)", () => {
  it("show as the owner chose, with the host in view and rel=me", () => {
    const { rerender } = render(<ProfileLinks links={look.links} />);
    const github = screen.getByRole("link", { name: /GitHub/ });
    expect(github.getAttribute("rel")).toBe("me nofollow noopener noreferrer");
    expect(github.textContent).toContain("github.com");
    expect(screen.getByRole("link", { name: /ana\.dev/ })).toBeTruthy();                         // no label: the host

    rerender(<ProfileLinks links={look.links} style="ICONS" />);
    const icon = screen.getByRole("link", { name: "GitHub" });
    expect(icon.getAttribute("title")).toBe("GitHub · github.com");
    expect(icon.textContent).toBe("");
  });

  it("icons come from our server, show once loaded, and stay generic when a site has none (E42-S04)", () => {
    const { container } = render(<ProfileLinks links={[{ label: "GitHub", url: "https://GitHub.com/ana" }, { url: "https://www.ana.dev/blog" }]} />);
    const images = container.querySelectorAll("img");
    expect(images[0]!.getAttribute("src")).toBe("/api/link-icons/github.com");
    expect(images[1]!.getAttribute("srcset")).toBe("/api/link-icons/www.ana.dev?size=64 2x");
    expect(container.querySelectorAll("svg")).toHaveLength(2);                                 // generic until loaded
    expect(images[0]!.parentElement!.className).toContain("bg-muted");                       // a muted tile until then
    fireEvent.load(images[0]!);
    expect(images[0]!.parentElement!.className).toContain("bg-white");
    fireEvent.error(images[1]!);
    expect(container.querySelectorAll("svg")).toHaveLength(1);
    expect(container.querySelectorAll("img")).toHaveLength(1);
  });

  it("asks again a few times while a new site's icon is being fetched, then gives up (E42-S04)", () => {
    vi.useFakeTimers();
    try {
      const { container } = render(<ProfileLinks links={[{ url: "https://new.example/x" }]} />);
      fireEvent.error(container.querySelector("img")!);
      expect(container.querySelector("img")).toBeNull();
      act(() => { vi.advanceTimersByTime(2_000); });
      expect(container.querySelector("img")!.getAttribute("src")).toBe("/api/link-icons/new.example?try=1");
      expect(container.querySelector("img")!.getAttribute("srcset")).toBe("/api/link-icons/new.example?size=64&try=1 2x");
      fireEvent.error(container.querySelector("img")!);
      act(() => { vi.advanceTimersByTime(5_000); });
      fireEvent.error(container.querySelector("img")!);
      act(() => { vi.advanceTimersByTime(15_000); });
      fireEvent.load(container.querySelector("img")!);                                                     // third retry: it's there
      expect(container.querySelector("img")!.parentElement!.className).toContain("bg-white");
    } finally {
      vi.useRealTimers();
    }
  });

  it("an address typed without a scheme is https", () => {
    expect(withScheme(" github.com/ensui-dev ")).toBe("https://github.com/ensui-dev");
    expect(withScheme("https://a.example")).toBe("https://a.example");
    expect(withScheme("github.com:443/you")).toBe("https://github.com:443/you");
    expect(withScheme("http://a.example")).toBe("http://a.example");                                      // the server says no
  });

  it("saved links are locked rows; editing one opens a form that Esc cancels", async () => {
    renderEditor();
    await screen.findByRole("button", { name: "Edit GitHub" });
    const list = screen.getByRole("list", { name: "Your links" });
    expect(within(list).queryByRole("textbox")).toBeNull();
    fireEvent.click(within(list).getByRole("button", { name: "Edit GitHub" }));
    const label = screen.getByRole("textbox", { name: "Label" }) as HTMLInputElement;
    expect(label.value).toBe("GitHub");
    expect(screen.getByRole("button", { name: "Edit ana.dev" }).hasAttribute("disabled")).toBe(true);   // one at a time
    fireEvent.keyDown(label, { key: "Escape" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Edit GitHub" })).toBe(document.activeElement));
    expect(api.PUT).not.toHaveBeenCalled();
  });

  it("saves an edit with the look as saved, then locks the row again", async () => {
    renderEditor();
    fireEvent.click(await screen.findByRole("button", { name: "Edit GitHub" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Label" }), { target: { value: "Code" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/look", { body: {
      bannerMediaId: "b1", accent: "teal", linkStyle: "ICON_AND_LABEL",
      links: [{ label: "Code", url: "https://github.com/ana" }, { url: "https://www.ana.dev/blog" }] } }));
    expect(await screen.findByRole("button", { name: "Edit Code" })).toBeTruthy();
  });

  it("removes at once with Undo, adds a link, and switches how links show", async () => {
    renderEditor();
    fireEvent.click(await screen.findByRole("button", { name: "Remove GitHub" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Removed GitHub.", expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) })));
    expect(vi.mocked(api.PUT).mock.calls[0]![1]).toMatchObject({ body: { links: [{ url: "https://www.ana.dev/blog" }] } });

    fireEvent.click(screen.getByRole("button", { name: /Add link/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "Address" }), { target: { value: "ana.social/@ana" } });
    fireEvent.submit(screen.getByRole("textbox", { name: "Address" }).closest("form")!);
    await waitFor(() => expect(vi.mocked(api.PUT).mock.calls[1]![1]).toMatchObject({ body: { links: [{ url: "https://www.ana.dev/blog" }, { url: "https://ana.social/@ana" }] } }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Add link/ })).toBe(document.activeElement));   // back where they were

    fireEvent.click(screen.getByRole("radio", { name: "Icons only" }));
    await waitFor(() => expect(vi.mocked(api.PUT).mock.calls[2]![1]).toMatchObject({ body: { linkStyle: "ICONS" } }));
    expect(await screen.findByText("Saved.")).toBeTruthy();                                       // SM-2
    expect(within(screen.getByRole("group", { name: "Preview" })).getByRole("link", { name: "ana.dev" })).toBeTruthy();
  });
});
