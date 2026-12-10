import type { ReactNode } from "react";
import { OutletProvider } from "@/shared/navigation";
import { SettingsLayout } from "../../../client/settings-layout";

/** /settings/* (E43-S07): SettingsLayout's list and way back, with the section in its <Outlet />. */
export default function Layout({ children }: { children: ReactNode }) {
  return <OutletProvider outlet={children}><SettingsLayout /></OutletProvider>;
}
