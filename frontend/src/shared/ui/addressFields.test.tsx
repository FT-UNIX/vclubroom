import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Input } from "./input";

afterEach(cleanup);

// Every component's source, to find fields that take an address (E42-S06, support T-5).
const sources = import.meta.glob(["/src/**/*.tsx", "!/src/**/*.test.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/** The opening tags of <Input>, <input> and <Textarea>, up to their end, skipping braces so arrows don't end them. */
function fields(source: string): string[] {
  const found: string[] = [];
  const start = /<(Input|input|Textarea)\b/g;
  for (let m = start.exec(source); m; m = start.exec(source)) {
    let depth = 0;
    let i = m.index + m[0].length;
    for (; i < source.length; i++) {
      const c = source[i];
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) break;
    }
    found.push(source.slice(m.index, i + 1));
  }
  return found;
}

const ADDRESS = /(id|aria-label|name)=["{`][^"}`]*(url|e-?mail|homepage|website|redirect|address)|placeholder="(https?:\/\/|[^"]*@)|register\("[^"]*(url|Url|email|Email)/i;   // "Address" too

describe("address fields (E42-S06)", () => {
  it("URL and email inputs switch off autocorrect, capitals and spellcheck, and can override them", () => {
    render(<><Input aria-label="Site" type="url" /><Input aria-label="Mail" type="email" /><Input aria-label="Name" /><Input aria-label="Own" type="url" spellCheck /></>);
    const site = screen.getByRole("textbox", { name: "Site" });
    expect([site.getAttribute("inputmode"), site.getAttribute("autocapitalize"), site.getAttribute("autocorrect"), site.getAttribute("spellcheck")])
      .toEqual(["url", "none", "off", "false"]);
    expect(screen.getByRole("textbox", { name: "Mail" }).getAttribute("autocorrect")).toBe("off");
    expect(screen.getByRole("textbox", { name: "Name" }).getAttribute("autocorrect")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Own" }).getAttribute("spellcheck")).toBe("true");
  });

  it("every field that takes an address is typed as one, or switches off autocorrect itself", () => {
    const untyped = Object.entries(sources).flatMap(([file, source]) => fields(source)
      .filter((tag) => ADDRESS.test(tag) && !/\breadOnly\b/.test(tag))
      .filter((tag) => !/type="(url|email)"/.test(tag) && !/autoCorrect="off"/.test(tag))
      .map((tag) => `${file}: ${tag.replace(/\s+/g, " ").slice(0, 120)}`));
    expect(untyped).toEqual([]);
  });

  it("finds the fields it guards", () => {
    const all = Object.values(sources).flatMap(fields).filter((tag) => ADDRESS.test(tag));
    expect(all.length).toBeGreaterThanOrEqual(6);
  });
});
