import { busyUntilText, type MyStatus, useMyStatus, useMyStatusLive } from "./api";
import { useIdle } from "./idle";
import { useOnline } from "@/shared/lib/useOnline";
import { PresenceDot } from "./PresenceDot";

/**
 * What I look like to others right now (E44-S01, ST-1): Busy and Invisible as I chose; otherwise Online, or Away when
 * idle. LT-6 / PR-1 (#1684, #1705): this device offline is Offline first, never a green dot nobody else sees.
 */
export function myState(status: MyStatus | undefined, idle: boolean, online = true) {
  // P1684-1: the status line says why; the account button's name says the state ("Account menu, Offline")
  if (!online) return { state: "OFFLINE" as const, label: "Offline: no connection", name: "Offline" };
  if (status?.mode === "BUSY") return { state: "BUSY" as const, label: `Busy ${busyUntilText(status)}` };
  if (status?.mode === "INVISIBLE") return { state: "INVISIBLE" as const, label: "Invisible: you appear offline" };
  return idle ? { state: "AWAY" as const, label: "Away" } : { state: "ONLINE" as const, label: "Online" };
}

export function useMyPresence() {
  const { data: status } = useMyStatus();
  return myState(status, useIdle(), useOnline());
}

/** My status badge for my avatar in the top bar: it changes the moment I pick a status (the save is optimistic). */
export function MyPresenceBadge({ className }: { className?: string }) {
  const { state, label } = useMyPresence();
  return <PresenceDot state={state} label={label} className={className} />;
}

/**
 * Keeps my status current everywhere (E44-S01, ST-7): mounted once in the app shell, so Busy running out or a change
 * in another tab or device shows at once. Renders nothing; expiry is silent.
 */
export function MyStatusLive() {
  useMyStatus();
  useMyStatusLive();
  return null;
}
