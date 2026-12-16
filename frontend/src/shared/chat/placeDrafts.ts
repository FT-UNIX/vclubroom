import { useEffect, useState } from "react";
import { useHydrated } from "@/shared/lib/useHydrated";
import { personalKey } from "@/shared/lib/signedInAs";

/**
 * What someone was writing in each chat place (a channel, a DM, a Community room), kept for this tab (WA-2, WA-3,
 * #1155): the composer's text and the message being replied to. Switching away and back restores both; sending or
 * cancelling clears them. sessionStorage, so a reload keeps them and another tab doesn't see them. Keyed by the person
 * too (F408-1): after a logout and someone else's login in this tab, they find an empty composer, not the last one's text.
 */
const DRAFT = "draft.";
const REPLY = "reply.";

/**
 * RD-8 (#1359): before F408-1 drafts were keyed by place alone ("clubroom.draft.<place>", "clubroom.reply.<place>"). A
 * tab still belongs to whoever wrote them (a reload for the update keeps the same person), so the first time this tab
 * knows who's logged in, each moves to that person's key, unless they already have a newer one there. Until then,
 * nothing is touched. Then (#1436) reply drafts saved whole are rewritten to the message's id.
 */
let adopted = false;
function adoptUnowned() {
  if (adopted || !personalKey("")) return;
  adopted = true;
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (!key || !(key.startsWith("clubroom.draft.") || key.startsWith("clubroom.reply."))) continue;
      const mine = personalKey(key.slice("clubroom.".length));
      const value = sessionStorage.getItem(key);
      if (mine && value && sessionStorage.getItem(mine) === null) sessionStorage.setItem(mine, value);
      sessionStorage.removeItem(key);
    }
    // #1436: before, a reply draft kept the whole message (another person's text and name) as JSON; it becomes its id
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (!key || !/^clubroom:u:[^:]+:reply\./.test(key)) continue;
      const saved = sessionStorage.getItem(key) ?? "";
      if (/^\d+$/.test(saved)) continue;
      const id = replyId(saved);
      if (id === null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, String(id));
    }
  } catch { /* storage off */ }
}

/** The replied message's id in a saved reply: a bare id, or (from before #1436) the whole message as JSON. */
function replyId(saved: string): number | null {
  try {
    const value: unknown = JSON.parse(saved);
    const id = typeof value === "object" && value !== null ? (value as { id?: unknown }).id : value;
    return typeof id === "number" && Number.isFinite(id) ? id : null;
  } catch {
    return null;
  }
}

function read(name: string): string | null {
  adoptUnowned();
  const key = personalKey(name);
  if (!key) return null;
  try { return sessionStorage.getItem(key); } catch { return null; }
}
function write(name: string, value: string | null) {
  adoptUnowned();
  const key = personalKey(name);
  if (!key) return;
  try {
    if (value) sessionStorage.setItem(key, value); else sessionStorage.removeItem(key);
  } catch { /* storage full or off: the draft lives as long as the page */ }
}

export const readDraft = (place: string | undefined) => (place && read(DRAFT + place)) || "";
export const writeDraft = (place: string | undefined, body: string) => { if (place) write(DRAFT + place, body); };

/**
 * The message being replied to, by id only (the design lead's #1436 call): never its text or author, which would outlive
 * the session in storage. The thread finds it again among its messages; gone or unreadable, it shows the usual words or
 * no quote. (A draft from before kept the whole message as JSON: its id is read from it.)
 */
export function readReply(place: string | undefined): number | null {
  const saved = place ? read(REPLY + place) : null;
  return saved ? replyId(saved) : null;
}
export const writeReply = (place: string | undefined, messageId: number | null | undefined) => {
  if (place) write(REPLY + place, typeof messageId === "number" ? String(messageId) : null);
};

/**
 * FUB-1 (UP-1, SO-1): a composer's text kept as this person's draft for `place` (a channel's new post, a Community
 * topic, a post's comment or reply), so a reload for an update, or leaving and coming back, finds it again. Set the
 * text to "" after a successful send to clear the draft. Without a place (or without storage) it's plain state.
 */
/**
 * A place's draft, kept across a reload, and whether it has been read yet: until then (the Next app hydrating) the box
 * is read-only and busy, so nothing typed into the server's box is lost when the draft arrives (P1380-1).
 */
export function useDraftText(place: string | undefined): [string, (next: string | ((previous: string) => string)) => void, boolean] {
  // HY-2 (#1380): the draft is in this browser's storage, which the server can't read: empty while React takes over the
  // server's HTML, then read (at once in the SPA), so the box never shows empty-then-filled as a mismatch
  const hydrated = useHydrated();
  const [shown, setShown] = useState(() => ({ place, text: hydrated ? readDraft(place) : "", read: hydrated }));
  // another place in the same composer (a topic switch), or the first render after hydrating: its own draft
  const current = shown.place === place && shown.read === hydrated ? shown : { place, text: hydrated ? readDraft(place) : "", read: hydrated };
  if (current !== shown) setShown(current);
  // never written before it's read: the server's empty box would erase the draft
  useEffect(() => { if (current.read) writeDraft(current.place, current.text); }, [current.place, current.text, current.read]);
  const setText = (next: string | ((previous: string) => string)) =>
    setShown((was) => ({ place: was.place, text: typeof next === "function" ? next(was.text) : next, read: was.read }));
  return [current.text, setText, current.read];
}

/** P1380-1: a draft box's props until its draft is read: read-only and busy, so no typing is lost when it arrives. */
export const draftBoxProps = (read: boolean) => (read ? {} : { readOnly: true, "aria-busy": true as const });

/** Whether drafts can be kept at all (sessionStorage off or full: a reload loses unsent text). */
export function draftsKept(): boolean {
  try {
    const probe = "clubroom.probe";
    sessionStorage.setItem(probe, "1");
    sessionStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

/** A send's variables without the draft it came from (the hooks clear that draft; the server never sees it). */
export function withoutDraft<T extends { draft?: string }>(variables: T): Omit<T, "draft"> {
  const copy: Partial<T> = { ...variables };
  delete copy.draft;
  return copy as Omit<T, "draft">;
}
