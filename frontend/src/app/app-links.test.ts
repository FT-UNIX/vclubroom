import { matchRoutes } from "react-router";
import { describe, expect, it } from "vitest";
import list from "./app-links.txt?raw";
import { routes } from "./router";

/** The patterns of app-links.txt: every page the backend links to (#470). */
const patterns = list.split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));

describe("pages the backend links to", () => {
  it("lists some", () => {
    expect(patterns.length).toBeGreaterThan(20);
  });

  it.each(patterns)("%s is a page of the app", (pattern) => {
    const path = pattern.replace(/:(\w+)/g, "$1-sample");
    const matched = matchRoutes(routes, path) ?? [];
    const page = matched.at(-1)?.route;
    expect(page, `${pattern} matches no route`).toBeDefined();
    expect(page?.path, `${pattern} only reaches the not-found page`).not.toBe("*");
  });
});
