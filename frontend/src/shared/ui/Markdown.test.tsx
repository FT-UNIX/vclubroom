import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestRouter } from "@/shared/navigation/testing";
import { isPlainText, Markdown, MarkdownWords } from "./Markdown";
import { ownPage } from "./MarkdownRenderer";
import { Textarea } from "./textarea";
import { Input } from "./input";

afterEach(cleanup);

describe("Markdown", () => {
  it("gives a picture in the text without its own alt the one it's given (#1678, MD-1)", async () => {
    render(<TestRouter><Markdown pictureAlt="Picture from Ana Silva">{"See **this**: ![](/media-public/p/x.png) and ![the map](/media-public/p/y.png)"}</Markdown></TestRouter>);
    expect(await screen.findByRole("img", { name: "Picture from Ana Silva" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "the map" })).toBeTruthy();                 // its own alt stays
  });

  it("gives each paragraph and item its own direction, so Arabic after English reads right to left (#1836)", async () => {
    render(<TestRouter><Markdown>{"**Chess** night tonight.\n\nمساء الشطرنج الليلة.\n\n- one\n- اثنان"}</Markdown></TestRouter>);
    const arabic = await screen.findByText("مساء الشطرنج الليلة.");
    expect(arabic.tagName).toBe("P");
    expect(arabic.getAttribute("dir")).toBe("auto");
    expect(screen.getByText("اثنان").closest("li")?.getAttribute("dir")).toBe("auto");
  });

  it("takes a search as typed: no autocorrect, no capital first letter (R8C-28, #1849)", () => {
    render(<Input type="search" aria-label="Find" />);
    const find = screen.getByLabelText("Find");
    expect(find.getAttribute("autocorrect")).toBe("off");
    expect(find.getAttribute("autocapitalize")).toBe("none");
    expect(find.getAttribute("spellcheck")).toBe("false");
  });

  it("lets what people write, and what they type, keep its own direction (PT-8, #1233)", () => {
    const { container } = render(<Markdown>{"مرحبا بالجميع"}</Markdown>);
    expect(container.firstElementChild?.getAttribute("dir")).toBe("auto");      // an Arabic post reads right to left
    cleanup();
    render(<><Textarea aria-label="Message" /><Input aria-label="Name" /><Input aria-label="Email" type="email" /></>);
    expect(screen.getByLabelText("Message").getAttribute("dir")).toBe("auto");
    expect(screen.getByLabelText("Name").getAttribute("dir")).toBe("auto");
    expect(screen.getByLabelText("Email").getAttribute("dir")).toBeNull();      // addresses stay as they are
  });

  it("renders formatting and opens links safely in a new tab", async () => {
    render(<TestRouter><Markdown>{"**Blitz** night, details on [our site](https://example.com)."}</Markdown></TestRouter>);

    expect((await screen.findByText("Blitz")).tagName).toBe("STRONG");
    const link = screen.getByRole("link", { name: "our site" });
    expect(link.getAttribute("href")).toBe("https://example.com");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer nofollow");
  });

  it("opens Clubroom's own pages in the same tab, and files or other sites in a new one (#1176)", async () => {
    const here = window.location.origin;
    render(<TestRouter><Markdown>{`[Blitz](${here}/c/robot-lab/events/e1) and [the feed](${here}/ical/feeds/x.ics) and [other](https://example.com/c/x)`}</Markdown></TestRouter>);
    const own = await screen.findByRole("link", { name: "Blitz" });
    expect(own.getAttribute("href")).toBe("/c/robot-lab/events/e1");
    expect(own.getAttribute("target")).toBeNull();
    expect(screen.getByRole("link", { name: "the feed" }).getAttribute("target")).toBe("_blank");
    expect(screen.getByRole("link", { name: "other" }).getAttribute("target")).toBe("_blank");
    expect(ownPage("/media-public/a.png")).toBeNull();
    expect(ownPage("javascript:alert(1)")).toBeNull();
    expect(ownPage("/community?topic=lounge#p1")).toBe("/community?topic=lounge#p1");
  });

  it("lets the keyboard reach code and tables that scroll sideways, and only those (PH-2, F1360-1)", async () => {
    const wide = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(900);   // wider than the post
    render(<TestRouter><Markdown>{"```\nconst x = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |"}</Markdown></TestRouter>);
    const code = await screen.findByRole("group", { name: "Code" }, { timeout: 5000 });
    expect(code.tagName).toBe("PRE");
    expect(code.getAttribute("tabindex")).toBe("0");
    const table = screen.getByRole("group", { name: "Table" });
    expect(table.querySelector("table")).toBeTruthy();
    wide.mockRestore();
    cleanup();

    render(<TestRouter><Markdown>{"```\nshort\n```"}</Markdown></TestRouter>);       // fits: no stop, no group
    const pre = (await screen.findByText("short", {}, { timeout: 5000 })).closest("pre")!;
    expect(pre.getAttribute("tabindex")).toBeNull();
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("nests its headings under the heading it sits beneath, at most h6", async () => {
    render(<TestRouter><Markdown headingsBelow={2}>{"# About us\n\nText\n\n## Meetings\n\n###### Small"}</Markdown></TestRouter>);

    expect((await screen.findByRole("heading", { name: "About us" })).tagName).toBe("H3");
    expect(screen.getByRole("heading", { name: "Meetings" }).tagName).toBe("H4");
    expect(screen.getByRole("heading", { name: "Small" }).tagName).toBe("H6");
  });

  it("keeps Markdown's own heading levels by default", async () => {
    render(<TestRouter><Markdown>{"# Title"}</Markdown></TestRouter>);
    expect((await screen.findByRole("heading", { name: "Title" })).tagName).toBe("H1");
  });

  it("never renders raw HTML or javascript: links", async () => {
    const { container } = render(
      <TestRouter><Markdown>{'<script>alert(1)</script> <img src=x onerror="alert(1)"> [click](javascript:alert(1))'}</Markdown></TestRouter>,
    );
    await waitFor(() => expect(container.querySelector("p.whitespace-pre-wrap")).toBeNull());   // the renderer has replaced the raw text

    expect(container.querySelector("script, img")).toBeNull();
    expect(container.querySelector("a")?.getAttribute("href") ?? "").not.toContain("javascript");
  });

  it("links bare URLs and renders tables, task lists and strikethrough", async () => {
    const { container } = render(
      <TestRouter><Markdown>{"See https://example.com/rules\n\n| Day | Game |\n|---|---|\n| Mon | Blitz |\n\n- [x] book the room\n- [ ] bring boards\n\n~~Tuesday~~"}</Markdown></TestRouter>,
    );

    expect((await screen.findByRole("link", { name: "https://example.com/rules" })).getAttribute("target")).toBe("_blank");
    expect(screen.getByRole("columnheader", { name: "Game" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: "Blitz" })).toBeTruthy();
    const boxes = container.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
    expect([...boxes].map((box) => [box.checked, box.disabled])).toEqual([[true, true], [false, true]]);
    expect(screen.getByText("Tuesday").tagName).toBe("DEL");
  });

  it("shows this site's images sized to fit, and others only as a link", async () => {
    render(<TestRouter><Markdown>{"![Board](/media/board.png) ![Tracker](https://tracker.example/pixel.gif)"}</Markdown></TestRouter>);

    const image = await screen.findByRole("img", { name: "Board" });
    expect(image.getAttribute("src")).toBe("/media/board.png");
    expect(image.className).toContain("max-w-full");
    expect(screen.queryByRole("img", { name: "Tracker" })).toBeNull();
    expect(screen.getByRole("link", { name: "Tracker" }).getAttribute("href")).toBe("https://tracker.example/pixel.gif");
  });

describe("plain text skips the renderer (E43-S03b)", () => {
  it("knows what Markdown would leave as one plain paragraph", () => {
    for (const plain of ["See you at the robotics night", "Room 3, at 7 (bring snacks) :tada:", "  ok  ", ""]) expect(isPlainText(plain)).toBe(true);
    for (const marked of ["**bold**", "_it_", "`code`", "# Title", "> quote", "[a](b)", "line\nbreak", "- item", "1. first",
                          "https://example.com", "www.example.com", "mail dana@example.com", "a &amp; b", "a | b", "~~gone~~", "<b>x</b>", "a\\b"]) {
      expect(isPlainText(marked), marked).toBe(false);
    }
  });

  it("renders plain text at once, as the renderer would, with custom emoji", () => {
    const { container } = render(<TestRouter><Markdown>{" See you at the robotics night "}</Markdown></TestRouter>);
    expect(container.querySelector("p")?.textContent).toBe("See you at the robotics night");
    render(<MarkdownWords>{"Board games tonight"}</MarkdownWords>);
    expect(screen.getByText("Board games tonight")).toBeTruthy();
  });
});
});
