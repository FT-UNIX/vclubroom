import { useSyncExternalStore } from "react";

/**
 * UP-1 (#1359, errors-offline.md): a tab left open across a deploy learns it from the API. nginx sends the release on
 * every response (X-Clubroom-Version, the proxy image's version); the page knows the release it was built from (its
 * <meta name="clubroom-version">, the SPA's index.html or the Next.js root layout). When they differ, the bar asks for
 * a reload. Local and CI builds are "local" on both sides, so they never ask.
 */
export const VERSION_HEADER = "X-Clubroom-Version";

export type Update = { version: string; major: boolean };

let update: Update | null = null;
let dismissed = false;                               // × on a minor update: hidden until the next page load
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** The release this page was built from, or null where it doesn't say (tests, a page without the tag). */
export function loadedVersion(): string | null {
  if (typeof document === "undefined") return null;
  return document.querySelector<HTMLMetaElement>('meta[name="clubroom-version"]')?.content || null;
}

const semver = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)/.exec(v)?.slice(1).map(Number);

/** The API runs a newer major version than this page: some of what the page sends may no longer work. */
export function isMajorAhead(mine: string, theirs: string): boolean {
  const [a, b] = [semver(mine), semver(theirs)];
  return !!a && !!b && b[0]! > a[0]!;
}

/** Every API response's header goes through here (shared/api/client.ts). */
export function noteServerVersion(version: string | null) {
  const mine = loadedVersion();
  if (!version || !mine || version === mine || update?.version === version) return;
  update = { version, major: isMajorAhead(mine, version) };
  if (update.major) dismissed = false;               // a major one can't stay hidden
  emit();
}

export function dismissUpdate() {
  if (update?.major) return;
  dismissed = true;
  emit();
}

const subscribe = (l: () => void) => { listeners.add(l); return () => listeners.delete(l); };
const snapshot = () => (dismissed ? null : update);

/** The update to tell about, or null: none, or a minor one dismissed for this page load. */
export function useAppUpdate(): Update | null {
  return useSyncExternalStore(subscribe, snapshot, () => null);
}

/** Tests only. */
export function resetAppUpdateForTests() {
  update = null;
  dismissed = false;
  emit();
}
