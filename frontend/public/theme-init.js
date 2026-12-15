// Before the first paint (the Next.js app's root layout loads it, E43-S02/S03, release-1-5-gaps.md NX-1). The
// server already put class="dark" on the page when the "vclubroom-theme" cookie says dark; this covers "system" (only
// the device knows) and browsers from before the cookie, whose choice is still only in localStorage, where
// src/shared/lib/theme.ts keeps it. Those get the cookie now, so the server knows from the next page on.
// A file rather than inline, so the content security policy needs no nonce or hash for it.
try {
  var c = /(?:^|; )vclubroom-theme=(light|dark|system)/.exec(document.cookie);
  var p = c ? c[1] : (JSON.parse(localStorage.getItem("vclubroom-theme") || "{}").state || {}).preference || "system";
  if (!c) document.cookie = "vclubroom-theme=" + p + "; path=/; max-age=31536000; samesite=lax";
  var dark = p === "dark" || (p === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
} catch {
  // no storage (private mode, blocked): the stylesheet's default and the device's setting apply
}

// NP-1 (#1727): large text and a short screen, before the first paint, with the trackers' own rules (textSize.ts:
// LARGE_TEXT_PX; visualViewport.ts: SHORT_PX and SHORT_QUERY), so a page at 150% text and more never paints the wide
// layout and then jumps once React starts. The trackers keep them current from then on.
try {
  var root = document.documentElement;
  if ((parseFloat(getComputedStyle(root).fontSize) || 16) >= 24) root.setAttribute("data-large-text", "");
  var height = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  if (height < 520 || matchMedia("(max-height: 32.5rem)").matches) root.setAttribute("data-short", "");
} catch {
  // nothing measurable yet: the trackers set them once React starts
}
