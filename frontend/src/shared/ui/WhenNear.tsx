import { type ReactNode, useEffect, useRef, useState } from "react";

const FIRST_USE = ["keydown", "pointerdown", "wheel", "touchstart"] as const;

/**
 * #1691: a part below the fold that renders (and so loads its code) when it comes into view (within `margin`), or at
 * the person's first key, press, wheel or touch on the page, whichever comes first. Scrolling starts with one of those,
 * so the code is on its way before the part shows; and Tab can't reach a part that isn't there, so the first key
 * starts it too. Until then `placeholder` holds its place at about its height, so nothing jumps. A cold visit that
 * only looks downloads none of it (web/scripts/size-budget.mjs).
 */
export function WhenNear({ placeholder, children, margin = "0px" }: { placeholder: ReactNode; children: ReactNode; margin?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near) return;
    const show = () => setNear(true);
    if (typeof IntersectionObserver === "undefined") {          // no observer (old browsers, tests): at once
      const id = setTimeout(show);
      return () => clearTimeout(id);
    }
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) show(); }, { rootMargin: margin });
    if (box.current) observer.observe(box.current);
    FIRST_USE.forEach((type) => window.addEventListener(type, show, { once: true, passive: true }));
    return () => {
      observer.disconnect();
      FIRST_USE.forEach((type) => window.removeEventListener(type, show));
    };
  }, [near, margin]);
  return near ? children : <div ref={box}>{placeholder}</div>;
}
