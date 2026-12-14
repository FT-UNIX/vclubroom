/**
 * PT-25, the sideways-scroll guard (#1074). Production clips html sideways (theme.css), so a stray wide element can't
 * push a phone's page sideways. Development and the LY-9 gate run without the clip (data-no-clip on html), and this
 * check logs a console error naming the widest element whenever the page is wider than the window, so the bug is found
 * and fixed rather than hidden. Returns the stop function.
 */
export function watchSideways(dev: boolean): () => void {
  if (!dev || typeof window === "undefined") return () => {};
  document.documentElement.setAttribute("data-no-clip", "");
  const told = new Set<string>();
  const check = () => {
    const overflow = document.documentElement.scrollWidth - window.innerWidth;
    if (overflow <= 1) return;
    const widest = widestElement();
    const name = widest ? describe(widest) : "something";
    if (told.has(name)) return;
    told.add(name);
    console.error(`PT-25: the page is ${overflow}px wider than the window; the widest element is ${name}.`);
  };
  const timer = window.setInterval(check, 2000);
  window.addEventListener("resize", check);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener("resize", check);
  };
}

/** The element that reaches furthest past the window's right edge (left-to-right pages). */
function widestElement(): Element | null {
  let found: Element | null = null;
  let furthest = window.innerWidth + 1;
  for (const el of document.body.querySelectorAll("*")) {
    const right = el.getBoundingClientRect().right;
    if (right > furthest) { furthest = right; found = el; }
  }
  return found;
}

function describe(el: Element): string {
  const id = el.id ? `#${el.id}` : "";
  const classes = typeof el.className === "string" && el.className ? `.${el.className.trim().split(/\s+/).slice(0, 3).join(".")}` : "";
  const text = (el.textContent ?? "").trim().slice(0, 30);
  return `<${el.tagName.toLowerCase()}${id}${classes}>${text ? ` "${text}"` : ""}`;
}
