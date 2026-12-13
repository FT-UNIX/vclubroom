import { useEffect, useSyncExternalStore } from "react";
import { readDraft, writeDraft } from "@/shared/chat/placeDrafts";
import { keepUnsentAsDrafts } from "@/shared/chat/usePendingSends";

declare const __CLUBROOM_VERSION__: string | undefined;

/**
 * The release this tab's code was built for ("v1.5.0"), from APP_VERSION at build time (both apps define it); "" in
 * development and tests, where nothing is compared.
 */
export const BUILD_VERSION: string = typeof __CLUBROOM_VERSION__ === "string" ? __CLUBROOM_VERSION__ : "";

type Semver = [number, number, number];
const parse = (version: string | null | undefined): Semver | null => {
  const m = version?.trim().match(/^v?(\d+)\.(\d+)\.(\d+)/i);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

/** What the update bar needs: whether this tab is behind, and whether it may be hidden (not for a major version). */
export type AppUpdate = { behind: boolean; required: boolean; hidden: boolean };
let state: AppUpdate = { behind: false, required: false, hidden: false };
const listeners = new Set<() => void>();
const set = (next: AppUpdate) => { state = next; listeners.forEach((l) => l()); };

/**
 * UP-1 (EF-4): an API response's X-Clubroom-Version. A release other than this build's means the tab is behind; until
 * the backend sends the header, nothing happens. Development builds ("local", "ci", "") never compare.
 */
export function noteServerVersion(header: string | null, build = BUILD_VERSION) {
  const server = parse(header);
  const mine = parse(build);
  if (!server || !mine || server.join(".") === mine.join(".")) return;
  const required = server[0] > mine[0];
  if (state.behind && state.required === required) return;
  set({ behind: true, required, hidden: state.hidden && !required });
}

/** A page's code file is gone (an old chunk after a deploy): the same bar, and the error page's update words. */
export function noteStaleCode() {
  if (!state.behind) set({ behind: true, required: false, hidden: false });
}

/** × on a minor or patch update: hidden until the next page load. */
export function hideUpdate() {
  if (!state.required) set({ ...state, hidden: true });
}

export function useAppUpdate(): AppUpdate {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => state, () => state);
}

/** For tests. */
export function resetAppUpdate() {
  set({ behind: false, required: false, hidden: false });
}

/**
 * Composers holding a file not sent yet (UP-1 copy, design lead): a reload loses those, so the bar says so. Each
 * composer counts itself while it holds one.
 */
let holdingFiles = 0;
const fileListeners = new Set<() => void>();
const fileChanged = () => fileListeners.forEach((l) => l());

export function useHoldsUnsentFiles(holding: boolean) {
  useEffect(() => {
    if (!holding) return;
    holdingFiles += 1;
    fileChanged();
    return () => { holdingFiles -= 1; fileChanged(); };
  }, [holding]);
}

export function useUnsentFiles(): boolean {
  return useSyncExternalStore((l) => { fileListeners.add(l); return () => fileListeners.delete(l); }, () => holdingFiles > 0, () => false);
}

/** A failed dynamic import of one of our code files, in Vite's, Next's and the browsers' words. */
export function isStaleCodeError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "ChunkLoadError"
    || /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading (CSS )?chunk [\w-]+ failed|Unable to preload CSS/i.test(error.message);
}

/**
 * Reload, keeping what people wrote (U-142 A): drafts are already in sessionStorage; messages still in a chat's outbox
 * go back into their place's draft first.
 */
export function reloadForUpdate() {
  keepUnsentAsDrafts(readDraft, writeDraft);
  window.location.reload();
}
