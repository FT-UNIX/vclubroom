"use client";
import type { ReactNode } from "react";
import { AppLayout } from "@/app/layouts/AppLayout";
import { NavigationProvider, OutletProvider } from "../navigation";

/**
 * The SPA's AppLayout, unchanged, around this app's pages: its <Outlet /> renders the page Next gives the root layout.
 * One shell for both apps until the SPA goes (E43-S08); then it can split into server parts and client islands.
 */
export function Shell({ children }: { children: ReactNode }) {
  return <NavigationProvider><OutletProvider outlet={children}><AppLayout /></OutletProvider></NavigationProvider>;
}
