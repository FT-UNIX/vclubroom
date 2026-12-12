import type { ReactNode } from "react";
import { OutletProvider } from "@/shared/navigation";
import { ClubSettingsLayout } from "../../../../../client/club-settings-layout";

/** A club's settings tabs (E43-S05): ClubSettingsLayout's tabs, with the tab's page in its <Outlet />. */
export default function Layout({ children }: { children: ReactNode }) {
  return <OutletProvider outlet={children}><ClubSettingsLayout /></OutletProvider>;
}
