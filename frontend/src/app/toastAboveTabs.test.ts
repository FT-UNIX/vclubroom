import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// TB-1 (#1074 review): toasts are lifted above the tab bar (theme.css's --toast-bottom rule) at exactly the widths where
// the tab bar shows (BottomTabs' lg:hidden); when the two drifted apart, toasts covered the tabs from 640 to 1023 px
const theme = readFileSync(join(__dirname, "theme.css"), "utf8");
const tabs = readFileSync(join(__dirname, "layouts/BottomTabs.tsx"), "utf8");

describe("toasts and the tab bar", () => {
  it("lifts toasts above the tab bar wherever the tab bar shows", () => {
    expect(tabs).toMatch(/data-bottom-tabs className="[^"]*\blg:hidden\b/);           // shown below lg (1024 px)
    const rule = /@media \(max-width: ([\d.]+)px\) \{\s*(?:\/\*[\s\S]*?\*\/\s*)?:root \[data-sonner-toaster\]\[data-y-position="bottom"\] \{\s*bottom: max\(calc\(var\(--toast-bottom/
      .exec(theme);
    expect(rule?.[1]).toBe("1023.98");
  });
});
