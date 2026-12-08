import { useEffect, useRef, useState } from "react";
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
 * Optimistic sending (E58-S02, AUDIT P-3): a message shows at once, at 60% with a small clock, until the server's copy
 * arrives with the same client nonce (the POST's answer or the live push, whichever is first). On failure it stays,
 * marked "Not sent", for Retry (the same nonce, so the server never makes a second copy) or Delete.
 *
 * `send` posts the message with its nonce and resolves once the server's copy is among the place's messages; `isKnown`
 * says whether a nonce is already there (the push can come before the answer).
 */
export function usePendingSends<P>(send: (payload: P, nonce: string) => Promise<unknown>, isKnown: (nonce: string) => boolean) {
  const [pending, setPending] = useState<PendingSend<P>[]>([]);
  const latest = useRef(send);
  useEffect(() => { latest.current = send; });

  function deliver(item: PendingSend<P>) {
    setPending((list) => [...list.filter((p) => p.nonce !== item.nonce), { ...item, error: undefined }]);
    latest.current(item.payload, item.nonce).then(() => {
      // The place has put the server's copy among its messages by now: the pending row can go, nonce echoed or not.
      setPending((list) => list.filter((p) => p.nonce !== item.nonce));
    }, (e: unknown) => {
      const error = (e as Error)?.message || "Couldn't send it.";
      setPending((list) => list.map((p) => (p.nonce === item.nonce ? { ...p, error } : p)));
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
    discard: (nonce: string) => setPending((list) => list.filter((p) => p.nonce !== nonce)),
  };
}
