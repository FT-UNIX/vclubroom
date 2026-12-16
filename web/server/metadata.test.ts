import { describe, expect, it } from "vitest";
import { excerpt, pageMetadata, queryString, searchParamsOf } from "./metadata";

describe("share previews (E43-S04, NX-4)", () => {
  it("titles a page \"Name · Clubroom\", with whole Open Graph and Twitter objects", () => {
    const meta = pageMetadata("Chess Club", "We play.");
    expect(meta.title).toBe("Chess Club · Clubroom");
    expect(meta.openGraph).toMatchObject({ title: "Chess Club · Clubroom", description: "We play.", siteName: "Clubroom" });
    expect(meta.twitter).toMatchObject({ card: "summary_large_image" });
    expect(pageMetadata(null, "x").title).toBe("Clubroom");
    expect(meta.openGraph).toMatchObject({ images: [{ url: "/share-card.png", width: 1200, height: 630, alt: "Clubroom" }] });   // the share card (#1128)
    expect(pageMetadata("Chess Club", "x", { ownImage: true }).openGraph).not.toHaveProperty("images");   // its own file
  });

  it("names the page's own address as canonical, so ?ref and utm links aren't indexed as copies (NX-W2, #717)", () => {
    // "./" is resolved by Next against the page's path, without its query (checked on a built server: /clubs?ref=abc → /clubs)
    expect(pageMetadata("Clubs", "x").alternates).toEqual({ canonical: "./" });
  });

  it("describes a club with the plain words of its Markdown, at most 160 characters, cut at a word", () => {
    expect(excerpt("## About us\n\nWe play **blitz** on [Fridays](https://x.example).\n\n- bring a clock")).toBe("About us We play blitz on Fridays. bring a clock");
    expect(excerpt("```js\ncode()\n```\nText with `code` and ![a board](/m/b.png) <b>tags</b>")).toBe("Text with code and a board tags");
    const long = excerpt("word ".repeat(60));
    expect(long.length).toBeLessThanOrEqual(160);
    expect(long.endsWith("word…")).toBe(true);
    expect(excerpt(null)).toBe("");
  });

  it("reads a page's searchParams and writes a query as the browser's client does", async () => {
    const params = await searchParamsOf(Promise.resolve({ q: "chess", tag: ["a", "b"], none: undefined }));
    expect(params.get("q")).toBe("chess");
    expect(params.get("tag")).toBe("a");
    expect(params.has("none")).toBe(false);
    expect(queryString({ q: undefined, sort: "active", page: 0, size: 12 })).toBe("?sort=active&page=0&size=12");
    expect(queryString({})).toBe("");
  });
});
