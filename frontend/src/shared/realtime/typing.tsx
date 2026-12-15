import { useCallback, useEffect, useRef, useState } from "react";
import { isolate, plainPersonName } from "@/shared/lib/bidi";

/** How often a client says "I'm typing" while I type (the server drops more than one per 2 s anyway). */
export const TYPING_SEND_EVERY_MS = 3000;
/** A typing line fades this long after the last signal (E40-S01). */
export const TYPING_FADES_AFTER_MS = 6000;

export type Typist = { id?: string; displayName?: string; login?: string };

/** Calls send at most every 3 s while I type; stop() after sending, so the next keystroke signals again. */
export function useTypingSignal(send: () => void) {
  const last = useRef(0);
  const typed = useCallback(() => {
    const now = Date.now();
    if (now - last.current < TYPING_SEND_EVERY_MS) return;
    last.current = now;
    send();
  }, [send]);
  const stop = useCallback(() => { last.current = 0; }, []);
  return { typed, stop };
}

/**
 * Who's typing in this room: added by each signal, gone 6 s later or when their message arrives. `hidden`: people
 * whose typing never shows (R9V-13, #1247: someone I blocked, in a club channel where the server sends everyone's).
 */
export function useTypists(myId: string | undefined, hidden?: ReadonlySet<string>) {
  // as a string, so a new Set with the same people (each render) keeps the callbacks, and the stream's subscription
  const hiddenKey = hidden ? [...hidden].sort().join("\n") : "";
  const [typists, setTypists] = useState<Record<string, { name: string; until: number }>>({});

  useEffect(() => {
    const ids = Object.keys(typists);
    if (ids.length === 0) return;
    const next = Math.min(...ids.map((id) => typists[id]!.until)) - Date.now();
    const timer = setTimeout(() => {
      const now = Date.now();
      setTypists((all) => Object.fromEntries(Object.entries(all).filter(([, t]) => t.until > now)));
    }, Math.max(next, 0) + 50);
    return () => clearTimeout(timer);
  }, [typists]);

  const typing = useCallback((who: Typist | undefined) => {
    if (!who?.id || who.id === myId || hiddenKey.split("\n").includes(who.id)) return;
    const name = plainPersonName(who);                           // typingText isolates it
    setTypists((all) => ({ ...all, [who.id!]: { name, until: Date.now() + TYPING_FADES_AFTER_MS } }));
  }, [myId, hiddenKey]);

  const stopped = useCallback((id: string | undefined) => {
    if (!id) return;
    setTypists((all) => {
      if (!(id in all)) return all;
      return Object.fromEntries(Object.entries(all).filter(([key]) => key !== id));
    });
  }, []);

  // someone blocked while typing goes at once
  const names = Object.entries(typists).filter(([id]) => !hidden?.has(id)).map(([, t]) => t.name);
  return { names, typing, stopped };
}

/** "Ana is typing", "Ana and Rui are typing", "Several people are typing". */
export function typingText(names: string[]): string | null {
  if (names.length === 0) return null;
  if (names.length === 1) return `${isolate(names[0])} is typing`;
  if (names.length === 2) return `${isolate(names[0])} and ${isolate(names[1])} are typing`;
  return "Several people are typing";
}

/** One muted line above the composer, with three pixel dots that step (still under reduced motion). */
export function TypingLine({ names }: { names: string[] }) {
  const text = typingText(names);
  return (
    <p className="flex h-5 min-w-0 items-center gap-1 px-1 text-xs text-muted-foreground" data-testid="typing-line">
      {text && (
        <>
          <span aria-hidden="true" className="inline-flex items-end gap-0.5">
            {[0, 1, 2].map((i) => (
              <span key={i} className="typing-dot size-1 bg-current motion-reduce:animate-none"
                    style={{ animationDelay: `${i * 200}ms` }} />
            ))}
          </span>
          {/* The names truncate so "is typing" stays visible on a narrow phone (design review). */}
          <span className="max-w-[60%] truncate">{text.replace(/ (is|are) typing$/, "")}</span>
          <span className="shrink-0">{text.endsWith("are typing") ? "are typing" : "is typing"}</span>
        </>
      )}
    </p>
  );
}
