import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { isPlainText, Markdown, MarkdownWords } from "./Markdown";

afterEach(cleanup);

describe("Markdown", () => {
  it("renders formatting and opens links safely in a new tab", async () => {
    render(<Markdown>{"**Blitz** night, details on [our site](https://example.com)."}</Markdown>);

    expect((await screen.findByText("Blitz")).tagName).toBe("STRONG");
    const link = screen.getByRole("link", { name: "our site" });
    expect(link.getAttribute("href")).toBe("https://example.com");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer nofollow");
  });

  it("nests its headings under the heading it sits beneath, at most h6", async () => {
    render(<Markdown headingsBelow={2}>{"# About us\n\nText\n\n## Meetings\n\n###### Small"}</Markdown>);

    expect((await screen.findByRole("heading", { name: "About us" })).tagName).toBe("H3");
    expect(screen.getByRole("heading", { name: "Meetings" }).tagName).toBe("H4");
    expect(screen.getByRole("heading", { name: "Small" }).tagName).toBe("H6");
  });

  it("keeps Markdown's own heading levels by default", async () => {
    render(<Markdown>{"# Title"}</Markdown>);
    expect((await screen.findByRole("heading", { name: "Title" })).tagName).toBe("H1");
  });

  it("never renders raw HTML or javascript: links", async () => {
    const { container } = render(
      <Markdown>{'<script>alert(1)</script> <img src=x onerror="alert(1)"> [click](javascript:alert(1))'}</Markdown>,
    );
    await waitFor(() => expect(container.querySelector("p.whitespace-pre-wrap")).toBeNull());   // the renderer has replaced the raw text

    expect(container.querySelector("script, img")).toBeNull();
    expect(container.querySelector("a")?.getAttribute("href") ?? "").not.toContain("javascript");
  });

  it("links bare URLs and renders tables, task lists and strikethrough", async () => {
    const { container } = render(
      <Markdown>{"See https://example.com/rules\n\n| Day | Game |\n|---|---|\n| Mon | Blitz |\n\n- [x] book the room\n- [ ] bring boards\n\n~~Tuesday~~"}</Markdown>,
    );

    expect((await screen.findByRole("link", { name: "https://example.com/rules" })).getAttribute("target")).toBe("_blank");
    expect(screen.getByRole("columnheader", { name: "Game" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: "Blitz" })).toBeTruthy();
    const boxes = container.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
    expect([...boxes].map((box) => [box.checked, box.disabled])).toEqual([[true, true], [false, true]]);
    expect(screen.getByText("Tuesday").tagName).toBe("DEL");
  });

  it("shows this site's images sized to fit, and others only as a link", async () => {
    render(<Markdown>{"![Board](/media/board.png) ![Tracker](https://tracker.example/pixel.gif)"}</Markdown>);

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
    const { container } = render(<Markdown>{" See you at the robotics night "}</Markdown>);
    expect(container.querySelector("p")?.textContent).toBe("See you at the robotics night");
    render(<MarkdownWords>{"Board games tonight"}</MarkdownWords>);
    expect(screen.getByText("Board games tonight")).toBeTruthy();
  });
});
});
