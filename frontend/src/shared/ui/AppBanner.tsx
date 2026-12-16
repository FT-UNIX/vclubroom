import { type ReactNode, useEffect, useLayoutEffect, useSyncExternalStore } from "react";

/**
 * HP-1 (#1628, LY-8, PT-9): one app banner at a time, under the top bar; the highest wins and the next shows when it
 * clears. Each banner keeps its own words, actions and dismiss rules, and wraps what it would show in <AppBanner>;
 * only the top one renders, so only one live region speaks. The ranks, highest first:
 */
export const BANNER_RANK = {
  offline: 1,                 // You're offline (PT-9)
  logoutFailed: 2,            // We couldn't log you out (SD-3)
  trouble: 3,                 // Clubroom is having problems (EF-1)
  reconnecting: 3.5,          // Reconnecting… / Back. (PD-1, #1358): live updates only, so after problems (TO REVIEW)
  sessionEnd: 4,              // Planned re-login (AN-1)
  update: 5,                  // Update available (UP-1)
} as const;

const wanting = new Map<number, number>();          // rank → how many banners of it want to show
const listeners = new Set<() => void>();
let top = 0;                                        // 0: none
function changed() {
  const ranks = [...wanting.keys()];
  const next = ranks.length ? Math.min(...ranks) : 0;
  if (next === top) return;
  top = next;
  listeners.forEach((l) => l());
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const topRank = () => top;

function want(rank: number) {
  wanting.set(rank, (wanting.get(rank) ?? 0) + 1);
  changed();
  return () => {
    const left = (wanting.get(rank) ?? 1) - 1;
    if (left > 0) wanting.set(rank, left); else wanting.delete(rank);
    changed();
  };
}

// before paint in the browser, so two banners never flash together; the server render shows none
const useBeforePaint = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Whether the banner of this rank, wanting to show, is the one that shows now. */
export function useTopBanner(rank: number, wants: boolean): boolean {
  useBeforePaint(() => (wants ? want(rank) : undefined), [rank, wants]);
  const current = useSyncExternalStore(subscribe, topRank, () => 0);
  return wants && current === rank;
}

/**
 * A banner's content, shown only while it's the top one. PP-1 (#1614): the slot keeps the banner's text and buttons
 * clear of a notch in landscape, whatever padding the banner has itself; its background still runs edge to edge.
 */
export function AppBanner({ rank, children }: { rank: number; children: ReactNode }) {
  const shown = useTopBanner(rank, true);
  if (!shown) return null;
  return <div data-app-banner={rank} className="[&>*]:pl-[max(1rem,var(--sa-left))] [&>*]:pr-[max(1rem,var(--sa-right))]">{children}</div>;
}

/**
 * WG-4 (#1748, as FUB-4 for the update bar): a one-line banner whose status region is always there, empty and hidden
 * while it isn't the top one, so a screen reader hears its words when they arrive. A region created with its text is
 * often not read at all.
 */
export function StatusBanner({ rank, wants, className, children }: { rank: number; wants: boolean; className: string; children: ReactNode }) {
  const top = useTopBanner(rank, wants);
  return (
    <p role="status" data-app-banner={top ? rank : undefined}
       className={top ? `${className} pl-[max(1rem,var(--sa-left))] pr-[max(1rem,var(--sa-right))]` : "sr-only"}>
      {top ? children : ""}
    </p>
  );
}

/** For tests. */
export function resetAppBanners() {
  wanting.clear();
  changed();
}
