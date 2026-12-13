import { expect, test } from "@playwright/test";

/**
 * #1354 (WCAG 2.4.7): a keyboard user sees where they are. In Tailwind 4, a focus outline over outline-none or
 * outline-hidden draws nothing unless it says outline-solid; here the browser's computed style says whether it draws.
 */
test("a Button reached with Tab shows its focus ring", async ({ page }) => {
  await page.goto("/login");
  const button = page.getByRole("button", { name: "Log in with 42" });
  await expect(button).toBeVisible();
  for (let i = 0; i < 30 && !(await button.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(button).toBeFocused();
  const outline = await button.evaluate((el) => { const s = getComputedStyle(el); return { style: s.outlineStyle, width: s.outlineWidth }; });
  expect(outline.style).not.toBe("none");
  expect(outline.width).not.toBe("0px");
});
