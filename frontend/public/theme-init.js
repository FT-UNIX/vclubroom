// Before the first paint (the Next.js app's root layout loads it, E43-S02): the saved theme, which
// src/shared/lib/theme.ts keeps under "vclubroom-theme", else the device's. A file rather than inline, so the
// content security policy needs no nonce or hash for it.
try {
  var p = (JSON.parse(localStorage.getItem("vclubroom-theme") || "{}").state || {}).preference || "system";
  var dark = p === "dark" || (p === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
} catch {
  // no storage (private mode, blocked): the stylesheet's default and the device's setting apply
}
