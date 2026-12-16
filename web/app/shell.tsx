"use client";
import type { ReactNode } from "react";
import { AppLayout } from "@/app/layouts/AppLayout";
import { OfflinePage } from "@/shared/ui/OfflinePage";
import { NavigationProvider, OutletProvider, useOfflineNavigation } from "../navigation";

/**
 * The SPA's AppLayout, unchanged, around this app's pages: its <Outlet /> renders the page Next gives the root layout.
 * One shell for both apps until the SPA goes (E43-S08); then it can split into server parts and client islands.
 */
export function Shell({ children }: { children: ReactNode }) {
  return <NavigationProvider><Page>{children}</Page></NavigationProvider>;
}

/** ON-1 (#1779): a link followed offline shows the offline state in the page area; header and nav stay. */
function Page({ children }: { children: ReactNode }) {
  const offline = useOfflineNavigation();
  return <OutletProvider outlet={offline.to ? <OfflinePage onRetry={offline.retry} /> : children}><AppLayout /></OutletProvider>;
}
