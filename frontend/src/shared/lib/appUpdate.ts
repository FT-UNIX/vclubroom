/*
 * The update bar's state, free of React (#482): the API client, which the Next server also loads, notes versions here.
 * The hooks and Reload are in useAppUpdate.ts, a client module.
 */

declare const __CLUBROOM_VERSION__: string | undefined;

/**
 * The release this tab's code was built for ("v1.5.0"), from APP_VERSION at build time (both apps define it); "" in
 * development and tests, where nothing is compared.
 */
export const BUILD_VERSION: string = typeof __CLUBROOM_VERSION__ === "string" ? __CLUBROOM_VERSION__ : "";

type Semver = [number, number, number];
/** A release's numbers, or null for anything else (a constant that kept its quotes, #1752). */
export const parseVersion = (version: string | null | undefined): Semver | null => {
  const m = version?.trim().match(/^v?(\d+)\.(\d+)\.(\d+)/i);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

/** What the update bar needs: whether this tab is behind, and whether it may be hidden (not for a major version). */
export type AppUpdate = { behind: boolean; required: boolean; hidden: boolean; rolledBack?: boolean };
let state: AppUpdate = { behind: false, required: false, hidden: false };
const listeners = new Set<() => void>();
const set = (next: AppUpdate) => { state = next; listeners.forEach((l) => l()); };

const newer = (a: Semver, b: Semver) => a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2];

/**
 * The release a Reload was for: if the tab still gets older code after it (a cache), the bar doesn't come back for it
 * for a while. Only for a while (code review, #1359): a Reload in the middle of a deploy also gets the old code, and the
 * bar must come back once the new one is out. A load that got that release forgets it.
 */
const RELOADED_FOR = "clubroom:reloaded-for";
export const RELOADED_FOR_MS = 10 * 60_000;
let latest: Semver | null = null;
function reloadedFor(now = Date.now()): string | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(RELOADED_FOR) ?? "null") as { version?: unknown; at?: unknown } | null;
    const fresh = typeof saved?.version === "string" && typeof saved.at === "number" && now - saved.at < RELOADED_FOR_MS
      && saved.version !== parseVersion(BUILD_VERSION)?.join(".");
    if (!fresh) sessionStorage.removeItem(RELOADED_FOR);
    return fresh ? saved!.version as string : null;
  } catch {
    return null;
  }
}

/**
 * UP-1 (EF-4): an API response's X-Clubroom-Version. A release newer than this build's means the tab is behind; an
 * older one means the server rolled back (FP-3), with its own words; until the backend sends the header, nothing happens. Development builds
 * ("local", "ci", "dev", "") never compare. Once a Reload was for that release, it isn't offered again in this tab:
 * version skew (an old cached file) can't leave a bar that Reload can't clear.
 */
export function noteServerVersion(header: string | null, build = BUILD_VERSION) {
  const server = parseVersion(header);
  const mine = parseVersion(build);
  if (!server || !mine || reloadedFor() === server.join(".")) return;
  // FP-3 (#1611): the server went back to an older release (a rollback): Reload to match it, in its own words
  if (newer(mine, server)) {
    if (!state.rolledBack) set({ behind: true, required: false, hidden: false, rolledBack: true });
    return;
  }
  if (!newer(server, mine)) return;
  latest = server;
  const required = server[0] > mine[0];
  if (state.behind && !state.rolledBack && state.required === required) return;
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

export const subscribeAppUpdate = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const appUpdateState = (): AppUpdate => state;

/** For tests. */
export function resetAppUpdate() {
  latest = null;
  set({ behind: false, required: false, hidden: false });
}

/**
 * Composers holding a file not sent yet (UP-1 copy, design lead): a reload loses those, so the bar says so. Each
 * composer counts itself while it holds one.
 */
let holdingFiles = 0;
const fileListeners = new Set<() => void>();
const fileChanged = () => fileListeners.forEach((l) => l());

/** A composer starts (+1) or stops (-1) holding an unsent file. */
export function holdUnsentFiles(delta: 1 | -1) {
  holdingFiles += delta;
  fileChanged();
}
export const subscribeUnsentFiles = (listener: () => void) => { fileListeners.add(listener); return () => { fileListeners.delete(listener); }; };
export const holdingUnsentFiles = () => holdingFiles > 0;

/**
 * A failed dynamic import of one of our code files, in Vite's, Next's and the browsers' words. Its text is only
 * matched, never shown: String(error) ("TypeError: …") reads it without the error's own text property, which the
 * failure copy guard counts (MG-1).
 */
export function isStaleCodeError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "ChunkLoadError"
    || /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading (CSS )?chunk [\w-]+ failed|Unable to preload CSS/i.test(String(error));
}

/** Why an on-demand file didn't load (#1699): offline, a deploy replaced it (stale), or anything else. */
export type LoadFailureKind = "offline" | "stale" | "other";

let versionCheck = {
  build: BUILD_VERSION,
  // any API answer carries X-Clubroom-Version, a 401 too; /api/me is the lightest every tab already makes
  ask: () => fetch("/api/me", { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(3000) }),
};

/** For tests: this build's version and how the server's is asked for. */
export function setVersionCheckForTests(next: Partial<typeof versionCheck>) {
  versionCheck = { ...versionCheck, ...next };
  asked = undefined;
}

/** The server's version, asked once for every failure around the same moment: the answer is reused for 10 s. */
let asked: { promise: Promise<string | null>; at: number } | undefined;
function serverVersion(): Promise<string | null> {
  if (asked && Date.now() - asked.at < 10_000) return asked.promise;
  const promise = versionCheck.ask().then((response) => response.headers.get("X-Clubroom-Version"));
  asked = { promise, at: Date.now() };
  promise.catch(() => { if (asked?.promise === promise) asked = undefined; });   // a failed check is asked again
  return promise;
}

const offline = () => typeof navigator !== "undefined" && navigator.onLine === false;

/**
 * #1699 (SG-1, the design helper's Slow 3G pass): a failed load's words alone don't tell a deploy from the network.
 * Chrome says the same offline and on a slow failure. So offline comes first; a load that looks stale is stale only
 * when the server's version differs from this build's. A same version is an ordinary failure (Try again), and so is
 * a check that can't be made. Development and test builds have no version to compare: the words decide there.
 */
export async function whyLoadFailed(error: unknown): Promise<LoadFailureKind> {
  if (offline()) return "offline";
  if (!isStaleCodeError(error)) return "other";
  const mine = parseVersion(versionCheck.build);
  if (!mine) return "stale";
  try {
    const server = parseVersion(await serverVersion());            // 3 s at most: a timeout reads as an ordinary failure
    return server && server.join(".") !== mine.join(".") ? "stale" : "other";
  } catch {
    return offline() ? "offline" : "other";
  }
}

/** Reload is for this release: remembered, so older cached code after it doesn't bring the bar straight back. */
export function rememberReloadFor() {
  try { if (latest) sessionStorage.setItem(RELOADED_FOR, JSON.stringify({ version: latest.join("."), at: Date.now() })); } catch { /* no storage: it may show again */ }
}
