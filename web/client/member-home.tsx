"use client";
import { RequireAuth } from "@/features/auth/RequireAuth";
import { HomePage } from "@/features/home/HomePage";

/**
 * A member's `/`: Home behind RequireAuth's gates, as on every member page (#1075). The members' layout gives the
 * others theirs; `/` sits outside it, and is where a 42 login lands, so without this the first page after it skipped a
 * forced new password, an admin's two-factor setup and the welcome.
 */
export function MemberHome() {
  return <RequireAuth><HomePage /></RequireAuth>;
}
