import { useEffect, useId, useRef, useSyncExternalStore } from "react";
import { personKey, readPerson, writePerson } from "@/shared/lib/personStorage";
import { failureText } from "@/shared/api/errors";
import { newNonce } from "@/shared/lib/nonce";
import { onPersonLeft } from "@/shared/lib/signedInAs";

/** A message I sent that the server hasn't confirmed yet, shown at once (E58-S02). */
export type PendingSend<P> = {
  nonce: string;
  payload: P;
  /** When I sent it: where it sits in the day and the group. */
  createdAt: string;
  /** Set when sending failed: the row says "Not sent", with Retry and Delete. */
  error?: string;
  /** #1365 (WA-2): back from before a reload: it goes only when the person says so (Try again), never by itself. */
  restored?: boolean;
};

/**
 * Each place's outbox, outside React (WA-2, #1155): switching to another conversation and back finds the messages still
 * sending or not sent where they were, and a send that finishes while the place is off screen updates its own list.
 */
const outboxes = new Map<string, PendingSend<unknown>[]>();
const listeners = new Set<() => void>();
const NONE: PendingSend<unknown>[] = [];
/** Each message goes, and goes again on Retry, to the place it was written in: the `send` of that moment (#951). */
const sendOf = new Map<string, (payload: never, nonce: string) => Promise<unknown>>();
/**
 * #1365 (code review of #434): the place's own send, for messages that came back after a reload with no send of their
 * moment; without it they'd hold the place's queue forever.
 */
const senderOf = new Map<string, { current: (payload: never, nonce: string) => Promise<unknown> }>();
/** #1365: how a place keeps its outbox across a reload: what of each message it stores, and what it can read back. */
export type KeepOutbox<P> = { keep: (payload: P) => unknown; valid: (payload: unknown) => payload is P };
const keepOf = new Map<string, KeepOutbox<never>>();

/** #1365: where a place's unsent messages wait across a reload: this person's, this tab's (sessionStorage). v1: the shape. */
const storedAt = (place: string) => `outbox.v1.${place}`;

function save(place: string) {
  const keep = keepOf.get(place)?.keep;
  if (!keep) return;
  const list = outboxes.get(place) ?? NONE;
  writePerson("session", storedAt(place), list.length
    ? JSON.stringify(list.map((p) => ({ nonce: p.nonce, createdAt: p.createdAt, payload: keep(p.payload as never) })))
    : null);
}

/** #1365: the person and place whose stored outbox was read, once each (a new person reads their own). */
const restored = new Set<string>();

/** #1365: what was waiting when the page went: back as "Not sent", for Try again (the same nonce: never a second copy). */
function restore(place: string) {
  const whose = personKey(storedAt(place));
  if (!whose || restored.has(whose)) return;
  restored.add(whose);
  if (outboxes.has(place)) return;
  const stored = readPerson("session", storedAt(place));
  if (!stored) return;
  try {
    const parsed: unknown = JSON.parse(stored);
    const valid = keepOf.get(place)?.valid;
    // only what this version reads (code review): anything else would break the place on every visit
    const list = (Array.isArray(parsed) ? parsed : []).filter((p): p is PendingSend<unknown> =>
      !!p && typeof p.nonce === "string" && typeof p.createdAt === "string" && !!valid?.(p.payload));
    if (list.length) outboxes.set(place, list.map((p) => ({ nonce: p.nonce, createdAt: p.createdAt, payload: p.payload, error: "", restored: true })));
    else writePerson("session", storedAt(place), null);
  } catch { writePerson("session", storedAt(place), null); }
}

function update(place: string, change: (list: PendingSend<unknown>[]) => PendingSend<unknown>[]) {
  const next = change(outboxes.get(place) ?? NONE);
  if (next.length) outboxes.set(place, next); else outboxes.delete(place);
  save(place);
  listeners.forEach((changed) => changed());
}
function subscribe(changed: () => void) {
  listeners.add(changed);
  return () => { listeners.delete(changed); };
}

/**
 * UP-1 (U-142 A): before a reload for an update, each place's messages that weren't sent (failed) go back into its
 * draft (the composer's text, kept in sessionStorage), oldest first above what was being written, so no text is lost.
 * Not those still sending: the server may already have them, and a draft would send them twice (code review, #1359).
 * Attachments can't be kept that way; their text is.
 */
export function keepUnsentAsDrafts(readDraft: (place: string) => string, writeDraft: (place: string, body: string) => void) {
  for (const [place, list] of outboxes) {
    if (keepOf.has(place)) continue;                         // #1365: kept as they are, and back as "Not sent"
    const bodies = list.filter((p) => p.error !== undefined).map((p) => (p.payload as { body?: unknown })?.body).filter((b): b is string => typeof b === "string" && !!b.trim());
    if (!bodies.length) continue;
    writeDraft(place, [...bodies, readDraft(place)].filter((b) => b.trim()).join("\n\n"));
  }
}

/** PK-2: a send with no answer by then shows "Not sent", with Retry (the same nonce: never a second copy). */
export const SEND_TIMEOUT_MS = 15_000;
/** Places with a message on its way: one at a time each, in order (PK-2). */
const sending = new Set<string>();
/** Bumped by forgetOutboxes, so a send from before it can't touch what came after. */
let generation = 0;

/** No answer in time: there's no reason to give, so the row says just "Not sent." */
const NO_ANSWER = new Error("no answer");

function timed<T>(promise: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(NO_ANSWER), SEND_TIMEOUT_MS);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error: unknown) => { clearTimeout(timer); reject(error); });
  });
}

/** Sends the place's first waiting message, then the next, in order. A failure holds the ones after it, also "Not sent". */
function pump(place: string) {
  if (sending.has(place)) return;
  const next = (outboxes.get(place) ?? NONE).find((p) => p.error === undefined);
  const to = next && (sendOf.get(next.nonce) ?? senderOf.get(place)?.current);
  if (!next || !to) return;
  sending.add(place);
  const mine = generation;
  timed(to(next.payload as never, next.nonce)).then(() => {
    if (mine !== generation) return;
    sendOf.delete(next.nonce);
    // The place has put the server's copy among its messages by now: the pending row can go, nonce echoed or not.
    update(place, (list) => list.filter((p) => p.nonce !== next.nonce));
  }, (e: unknown) => {
    if (mine !== generation) return;
    const error = e === NO_ANSWER ? "" : failureText(e, { action: "send this" }).text;   // MG-1: words, never the raw error
    let after = false;
    update(place, (list) => list.map((p) => {
      if (p.nonce === next.nonce) { after = true; return { ...p, error }; }
      return after && p.error === undefined ? { ...p, error: "" } : p;     // held: sending it now would jump the queue
    }));
  }).finally(() => {
    if (mine !== generation) return;
    sending.delete(place);
    pump(place);
  });
}

/**
 * Retry all of a place's unsent messages, in their order: those this page sent (PK-2, AO-4), not those back from before
 * a reload, which go only on their own Try again (WA-2); and only with something to send them (code review).
 */
function retryAll(place: string) {
  const sender = senderOf.has(place);
  update(place, (list) => list.map((p) =>
    p.error === undefined || p.restored || !(sendOf.has(p.nonce) || sender) ? p : { ...p, error: undefined }));
  pump(place);
}

// PK-2: back online, every outbox sends again by itself, in order.
if (typeof window !== "undefined") window.addEventListener("online", () => { for (const place of [...outboxes.keys()]) retryAll(place); });

/** Every place's outbox empty again, as after a reload: for tests, and when the person leaves. */
export function dropOutboxes() {
  generation++;
  outboxes.clear();
  restored.clear();
  sendOf.clear();
  sending.clear();
  listeners.forEach((changed) => changed());
}
export const forgetOutboxes = dropOutboxes;

// #1188 (shared computers): once this tab stops being A (a logout, or B logging in here), A's unsent messages never
// go out as B, nor come back in B's composer
onPersonLeft(dropOutboxes);

/**
 * Optimistic sending (E58-S02, AUDIT P-3): a message shows at once, at 60% with a small clock, until the server's copy
 * arrives with the same client nonce (the POST's answer or the live push, whichever is first). On failure it stays,
 * marked "Not sent", for Retry (the same nonce, so the server never makes a second copy) or Delete.
 * PK-2: one message at a time per place, in order; no answer in 15 s is "Not sent"; a failure holds the later ones;
 * Retry all, and by itself when the browser is back online.
 *
 * `send` posts the message with its nonce and resolves once the server's copy is among the place's messages; `isKnown`
 * says whether a nonce is already there (the push can come before the answer).
 */
export function usePendingSends<P>(send: (payload: P, nonce: string) => Promise<unknown>, isKnown: (nonce: string) => boolean,
                                   /** The place's own key (a conversation, a channel); without one, the outbox lasts as long as the hook. */
                                   place?: string,
                                   /** #1365: keep the outbox across a reload (a place's key is needed) */
                                   keep?: KeepOutbox<P>) {
  const own = useId();
  const at = place ?? own;
  const latest = useRef(send);
  useEffect(() => { latest.current = send; });
  // #1365: a place that keeps its outbox gets back what was waiting before a reload, sent by the place's own send
  if (place && keep) { if (!keepOf.has(place)) keepOf.set(place, keep as unknown as KeepOutbox<never>); restore(place); }
  useEffect(() => {
    senderOf.set(at, latest as { current: (payload: never, nonce: string) => Promise<unknown> });
    pump(at);                                                  // code review: a row left waiting for a sender goes now
    return () => { if (senderOf.get(at) === latest) senderOf.delete(at); };
  }, [at]);
  const pending = useSyncExternalStore(subscribe, () => outboxes.get(at) ?? NONE, () => NONE) as PendingSend<P>[];
  // #1365 (code review): one the server already has (it got there before the page went) is no longer waiting
  const arrived = pending.filter((p) => isKnown(p.nonce)).map((p) => p.nonce).join(" ");
  useEffect(() => {
    if (!arrived) return;
    const gone = new Set(arrived.split(" "));
    gone.forEach((nonce) => sendOf.delete(nonce));
    update(at, (list) => list.filter((p) => !gone.has(p.nonce)));
  }, [arrived, at]);

  function deliver(item: PendingSend<P>) {
    if (!sendOf.has(item.nonce)) sendOf.set(item.nonce, latest.current as (payload: never, nonce: string) => Promise<unknown>);
    update(at, (list) => list.some((p) => p.nonce === item.nonce)
      ? list.map((p) => (p.nonce === item.nonce ? { ...item, error: undefined, restored: undefined } : p))   // Retry: where it was
      : [...list, { ...item, error: undefined }]);
    pump(at);
  }

  const waiting = pending.filter((p) => !isKnown(p.nonce));
  return {
    /** Not yet among the loaded messages: shown after them, in the order sent. */
    waiting,
    /** The messages still sending, for useChatScroll's pendingKey: "" once each has been sent or has failed. */
    settlingKey: waiting.filter((p) => p.error === undefined).map((p) => p.nonce).join(" "),
    send: (payload: P) => deliver({ nonce: newNonce(), payload, createdAt: new Date().toISOString() }),
    /** "3 messages not sent · Try all again" (PK-2, XC-6). */
    failed: waiting.filter((p) => p.error !== undefined).length,
    retryAll: () => retryAll(at),
    retry: (nonce: string) => {
      const item = pending.find((p) => p.nonce === nonce);
      if (item) deliver(item);
    },
    discard: (nonce: string) => {
      sendOf.delete(nonce);
      update(at, (list) => list.filter((p) => p.nonce !== nonce));
    },
  };
}
