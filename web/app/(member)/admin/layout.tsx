import type { ReactNode } from "react";
import { OutletProvider } from "@/shared/navigation";
import { AdminLayout } from "../../../client/admin-layout";
import { requireAdmin } from "../../../server/session";

/**
 * The admin console (E43-S07): admins only, checked on the server, so a member gets the 403 page before any of it
 * renders (a visitor already went to log in, proxy.ts). That's for the page: every admin API refuses a member too.
 * The console's pages name themselves in the browser (PageHeader), never in metadata: the server resolves a page's
 * metadata even when this layout refuses, and the 403 page's title would lose to it.
 */
export default async function Layout({ children }: { children: ReactNode }) {
  await requireAdmin();
  return <OutletProvider outlet={children}><AdminLayout /></OutletProvider>;
}
