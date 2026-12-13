import { useEffect, useId, useRef, useSyncExternalStore } from "react";
import { newNonce } from "@/shared/lib/nonce";

/** A message I sent that the server hasn't confirmed yet, shown at once (E58-S02). */
export type PendingSend<P> = {
  nonce: string;
  payload: P;
  /** When I sent it: where it sits in the day and the group. */
  createdAt: string;
  /** Set when sending failed: the row says "Not sent", with Retry and Delete. */
  error?: string;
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

function update(place: string, change: (list: PendingSend<unknown>[]) => PendingSend<unknown>[]) {
  const next = change(outboxes.get(place) ?? NONE);
  if (next.length) outboxes.set(place, next); else outboxes.delete(place);
  listeners.forEach((changed) => changed());
}
/** Tests only: every place's outbox empty again, as after a reload. */
export function forgetOutboxes() {
  outboxes.clear();
  sendOf.clear();
}
function subscribe(changed: () => void) {
  listeners.add(changed);
  return () => { listeners.delete(changed); };
}

/**
 * Optimistic sending (E58-S02, AUDIT P-3): a message shows at once, at 60% with a small clock, until the server's copy
 * arrives with the same client nonce (the POST's answer or the live push, whichever is first). On failure it stays,
 * marked "Not sent", for Retry (the same nonce, so the server never makes a second copy) or Delete.
 *
 * `send` posts the message with its nonce and resolves once the server's copy is among the place's messages; `isKnown`
 * says whether a nonce is already there (the push can come before the answer).
 */
export function usePendingSends<P>(send: (payload: P, nonce: string) => Promise<unknown>, isKnown: (nonce: string) => boolean,
                                   /** The place's own key (a conversation, a channel); without one, the outbox lasts as long as the hook. */
                                   place?: string) {
  const own = useId();
  const at = place ?? own;
  const pending = useSyncExternalStore(subscribe, () => outboxes.get(at) ?? NONE, () => NONE) as PendingSend<P>[];
  const latest = useRef(send);
  useEffect(() => { latest.current = send; });

  function deliver(item: PendingSend<P>) {
    const where = at;                                         // a later switch doesn't move it
    if (!sendOf.has(item.nonce)) sendOf.set(item.nonce, latest.current as (payload: never, nonce: string) => Promise<unknown>);
    const to = sendOf.get(item.nonce)! as (payload: P, nonce: string) => Promise<unknown>;
    update(where, (list) => [...list.filter((p) => p.nonce !== item.nonce), { ...item, error: undefined }]);
    to(item.payload, item.nonce).then(() => {
      sendOf.delete(item.nonce);
      // The place has put the server's copy among its messages by now: the pending row can go, nonce echoed or not.
      update(where, (list) => list.filter((p) => p.nonce !== item.nonce));
    }, (e: unknown) => {
      const error = (e as Error)?.message || "Couldn't send it.";
      update(where, (list) => list.map((p) => (p.nonce === item.nonce ? { ...p, error } : p)));
    });
  }

  const waiting = pending.filter((p) => !isKnown(p.nonce));
  return {
    /** Not yet among the loaded messages: shown after them, in the order sent. */
    waiting,
    /** The messages still sending, for useChatScroll's pendingKey: "" once each has been sent or has failed. */
    settlingKey: waiting.filter((p) => p.error === undefined).map((p) => p.nonce).join(" "),
    send: (payload: P) => deliver({ nonce: newNonce(), payload, createdAt: new Date().toISOString() }),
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
