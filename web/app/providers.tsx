"use client";
import { type DehydratedState, HydrationBoundary, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useEffect, useLayoutEffect, useState } from "react";
import { createQueryClient, exposeForEndToEndTests } from "@/app/queryClient";
import { bootstrapCsrf } from "@/shared/api/client";
import { recordServerSeeds } from "@/shared/api/serverSeeds";
import { followSessionAcrossTabs } from "@/shared/lib/sessionTabs";
import { reloadOnSessionEnd } from "@/shared/lib/reloadOnSessionEnd";
import { listenForInstallPrompt } from "@/shared/lib/installPrompt";
import { trackVisualViewport } from "@/shared/lib/visualViewport";
import { trackTextSize } from "@/shared/lib/textSize";
import { watchSideways } from "@/shared/lib/sidewaysGuard";
import { applyTheme, useThemeStore } from "@/shared/lib/theme";
import { Toaster } from "@/shared/ui/sonner";

// As the SPA's main.tsx, as soon as this file runs in the browser: the install prompt can come before the first render
if (typeof window !== "undefined") listenForInstallPrompt();

/**
 * As the SPA's Providers (frontend/src/app/providers.tsx), with one query client per request on the server, never
 * shared between visitors, and what the server already knows (the root layout's ["me"]) in its cache.
 */
export function Providers({ state, children }: { state: DehydratedState; children: ReactNode }) {
  const [client] = useState(() => {
    const made = createQueryClient();
    if (process.env.NEXT_PUBLIC_E2E_HOOKS === "1") exposeForEndToEndTests(made);   // e2e builds only (#1436)
    return made;
  });
  useState(() => recordServerSeeds(state));     // the shell's counts as the server rendered them, before the cache moves on (#834)
  const theme = useThemeStore((s) => s.theme);
  useEffect(() => void bootstrapCsrf(), []);   // the XSRF-TOKEN cookie, before the first POST
  useEffect(() => trackVisualViewport(), []);   // E57-S10: the chat and sheets stay above the iOS keyboard
  useEffect(() => trackTextSize(), []);   // UXM-177: the tab bar at 150% text and more
  useEffect(() => watchSideways(process.env.NODE_ENV === "development"), []);   // PT-25: unclipped in development, and told
  useEffect(() => followSessionAcrossTabs(client), [client]);   // #1083: every tab follows the one session
  useEffect(() => reloadOnSessionEnd(), []);   // #1436: drafts saved, then one full load (the SPA keeps its in-page line)
  // When a page fails on the server, React renders the document again in the browser and <html> gets the server's
  // class back, which has no "dark" for a "system" choice: put the theme in effect back on it
  useLayoutEffect(() => applyTheme(theme), [theme]);
  return (
    <QueryClientProvider client={client}>
      <HydrationBoundary state={state}>
        {children}
        <Toaster theme={theme} />
      </HydrationBoundary>
    </QueryClientProvider>
  );
}
