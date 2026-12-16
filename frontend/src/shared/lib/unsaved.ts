import { useEffect, useRef } from "react";
import { toast } from "sonner";

/**
 * EF-1c (#1582, errors-offline.md): what someone typed in a form survives logging back in. Forms with changes say so
 * here (useUnsaved; the leave guard does too), so the session-ended banner knows to log in in a new tab and keep the
 * page. When the browser won't open one, the forms that can are kept in sessionStorage under the page and form, and
 * after the full load to Log in, the same person gets them back ("We kept what you typed before your session ended.");
 * anyone else, never: they're cleared.
 */
type Entry = { key: string; dirty: () => boolean; snapshot?: () => unknown; restore?: (value: unknown) => void };
const entries = new Set<Entry>();

/** A leave guard's own check (useLeaveGuard, both apps) counts as a form with changes. Returns the removal. */
export function registerDirtyCheck(check: () => boolean): () => void {
  const entry: Entry = { key: "", dirty: check };
  entries.add(entry);
  return () => { entries.delete(entry); };
}

/** Whether any form on the page has changes. */
export const hasUnsaved = () => [...entries].some((entry) => entry.dirty());
/** Whether any named form (useUnsaved) has changes, leaving out leave guards' own checks: a page's guard asks this. */
export const hasUnsavedForm = () => [...entries].some((entry) => entry.key !== "" && entry.dirty());

const STORE = "clubroom:kept-forms";
type Kept = { who: string; path: string; at: number; forms: Record<string, unknown> };
/** A kept form is for logging back in soon after, never for days: an older one is dropped. */
const KEPT_FOR_MS = 60 * 60_000;

function read(now = Date.now()): Kept | null {
  try {
    const kept = JSON.parse(sessionStorage.getItem(STORE) ?? "null") as Kept | null;
    if (kept && !(typeof kept.at === "number" && now - kept.at < KEPT_FOR_MS)) { sessionStorage.removeItem(STORE); return null; }
    return kept;
  } catch {
    return null;
  }
}
function write(kept: Kept | null) {
  try {
    if (kept && Object.keys(kept.forms).length) sessionStorage.setItem(STORE, JSON.stringify(kept));
    else sessionStorage.removeItem(STORE);
  } catch {
    // storage refused: nothing kept
  }
}

/** Before the full load to Log in (a blocked new tab): keeps the changed forms that can be kept, for this person. */
export function keepUnsavedForLogin(who: string | undefined) {
  if (!who) return;
  const forms: Record<string, unknown> = {};
  entries.forEach((entry) => { if (entry.dirty() && entry.snapshot) forms[entry.key] = entry.snapshot(); });
  write({ who, path: window.location.pathname, at: Date.now(), forms });
}

let confirmed: string | null = null;
const listeners = new Set<() => void>();

/**
 * Once the server says who is logged in: the kept forms are theirs to get back, or, when it's someone else, cleared.
 * Nobody yet (the Log in page itself, null) changes nothing: that's the way back in.
 */
export function settleKeptForms(who: string | null | undefined) {
  if (who === undefined || who === null) return;
  const kept = read();
  if (!kept) return;
  if (kept.who !== who) { write(null); return; }
  confirmed = who;
  listeners.forEach((listener) => listener());
}

/**
 * A form says whether it has changes; with `snapshot` and `restore` it can also be kept across a full load to Log in.
 * `key` names the form on its page ("bio", "new-request").
 */
export function useUnsaved(key: string, dirty: boolean, keep?: { snapshot: () => unknown; restore: (value: unknown) => void }) {
  const latest = useRef({ dirty, keep });
  latest.current = { dirty, keep };
  useEffect(() => {
    const entry: Entry = {
      key,
      dirty: () => latest.current.dirty,
      snapshot: () => latest.current.keep?.snapshot(),
      restore: (value) => latest.current.keep?.restore(value),
    };
    entries.add(entry);
    const tryRestore = () => {
      const kept = read();
      if (!confirmed || !kept || kept.who !== confirmed || kept.path !== window.location.pathname || !(key in kept.forms)) return;
      if (!latest.current.keep) return;
      latest.current.keep.restore(kept.forms[key]);
      delete kept.forms[key];
      write(kept);
      toast.info("We kept what you typed before your session ended.");
    };
    listeners.add(tryRestore);
    tryRestore();
    return () => { entries.delete(entry); listeners.delete(tryRestore); };
  }, [key]);
}

/** An explicit logout: nothing kept for anyone. */
export function dropKeptForms() {
  confirmed = null;
  write(null);
}

/** For tests. */
export function resetUnsaved() {
  entries.clear();
  listeners.clear();
  confirmed = null;
  write(null);
}
