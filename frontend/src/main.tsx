import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router";
import "@fontsource/jersey-10";                                // the display font (theme.css --font-display)
import "./app/theme.css";
import { Providers } from "./app/providers";
import { router } from "./app/router";
import { bootstrapCsrf } from "./shared/api/client";
import { noteStaleCode, whyLoadFailed } from "./shared/lib/appUpdate";
import { listenForInstallPrompt } from "./shared/lib/installPrompt";
import { trackVisualViewport } from "./shared/lib/visualViewport";
import { trackTextSize } from "./shared/lib/textSize";
import { watchSideways } from "./shared/lib/sidewaysGuard";
listenForInstallPrompt(); // E42-S05: the event can come before the first render
void bootstrapCsrf(); // ensures the XSRF-TOKEN cookie exists before the first POST
// UP-1 (EF-4): a page's file is gone after a deploy; the update bar goes up and the route's error page says Reload.
// P1699-2: Vite says this for every failed preload, offline and slow ones too: the bar only on a new server version
window.addEventListener("vite:preloadError", (event) => {
  void whyLoadFailed((event as Event & { payload?: unknown }).payload).then((why) => { if (why === "stale") noteStaleCode(); });
});
trackVisualViewport(); // E57-S10: the chat and sheets stay above the iOS keyboard
trackTextSize(); // UXM-177: the tab bar at 150% text and more
watchSideways(import.meta.env.DEV); // PT-25: development runs unclipped and says what's too wide

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Providers>
      <RouterProvider router={router} />
    </Providers>
  </StrictMode>,
);
