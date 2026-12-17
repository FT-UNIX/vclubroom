import { ArrowDownIcon, Loader2Icon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type UIEvent } from "react";

/** Within this distance of the bottom counts as "at the bottom": new messages keep it there. */
const NEAR_BOTTOM_PX = 80;

/**
 * How a chat scrolls (E58-S02, AUDIT P-3):
 * - it sticks to the bottom only when the reader is already near it, or has just sent something; otherwise new messages
 *   wait under a "3 new messages" pill;
 * - older messages load by themselves when the reader nears the top, and the reading position stays put;
 * - pictures loading while the reader is at the bottom don't push the newest message out of view.
 *
 * - after I send, it holds the bottom until my message settles (sent, or failed with its Retry line), so the whole row
 *   stays in view (design review of S02).
 *
 * Give it the keys of the oldest and newest items shown (pending ones included) and the item count; spread
 * `scrollRef` and `onScroll` on the ChatView, put `topRef` on an element above the messages, and show `unseen`.
 * `seeing`: the reader is at the bottom of a visible tab, so the newest messages are actually seen (#1084, LU-9).
 */
export function useChatScroll({ oldestKey, newestKey, count, hasOlder, loadingOlder, loadOlder, resetKey, pendingKey = "", anchored = false }: {
  oldestKey?: string | number;
  newestKey?: string | number;
  count: number;
  hasOlder: boolean;
  loadingOlder: boolean;
  loadOlder: () => unknown;
  /** Another conversation or channel in the same component: start again at its bottom. */
  resetKey?: string;
  /** My unsettled messages and their state ("nonce:sending", "nonce:failed"): "" once all are settled. */
  pendingKey?: string;
  /**
   * #1125: opened at one message, not at the newest. Newer messages shown below (Show newer messages) keep the reading
   * position and count as nothing new; where it starts is the jump's to set, not the bottom.
   */
  anchored?: boolean;
}) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const atBottom = useRef(true);
  const stick = useRef(false);
  const holding = useRef(false);                  // I sent something: keep the bottom until it settles
  const [unseen, setUnseen] = useState(0);
  const [bottom, setBottom] = useState(true);       // atBottom, for rendering: what `seeing` is made of
  const visible = useTabVisible();
  // Empty at first, so the first messages count as new and the chat opens at the newest.
  const previous = useRef<{ oldestKey?: string | number; newestKey?: string | number; count: number; height: number; resetKey?: string }>(
    { count: 0, height: 0, resetKey });

  useLayoutEffect(() => {
    const el = scroller.current;
    const last = previous.current;
    if (!el) return;
    if (last.resetKey !== resetKey) {
      atBottom.current = !anchored;
      setBottom(!anchored);
      setUnseen(0);
      if (!anchored) el.scrollTop = el.scrollHeight;
    } else if (anchored) {
      // newer pages below, older above: the reading position stays (older ones added above move it down by their height)
      if (oldestKey !== last.oldestKey && last.height > 0) el.scrollTop += el.scrollHeight - last.height;
    } else if (oldestKey !== last.oldestKey && newestKey === last.newestKey && last.height > 0) {
      el.scrollTop += el.scrollHeight - last.height;                         // older messages added above: stay put
    } else if (newestKey !== last.newestKey) {
      if (atBottom.current || stick.current || last.newestKey === undefined) {
        el.scrollTop = el.scrollHeight;
        if (stick.current) holding.current = true;
        stick.current = false;
      } else {
        setUnseen((n) => n + Math.max(1, count - last.count));
      }
    }
    if (holding.current) el.scrollTop = el.scrollHeight;                     // my row changed: sent, or failed
    if (holding.current && pendingKey === "") holding.current = false;
    previous.current = { oldestKey, newestKey, count, height: el.scrollHeight, resetKey };
  }, [oldestKey, newestKey, count, resetKey, pendingKey, anchored]);

  // Content that grows by itself (a picture loads) keeps the bottom in view while the reader is there.
  useEffect(() => {
    const el = scroller.current;
    const content = el?.firstElementChild;
    if (!el || !content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (atBottom.current || holding.current) el.scrollTop = el.scrollHeight;
      previous.current.height = el.scrollHeight;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  // Nearing the top loads the older page.
  const wanted = useRef({ hasOlder, loadingOlder, loadOlder });
  useEffect(() => { wanted.current = { hasOlder, loadingOlder, loadOlder }; });
  // A child's ref attaches before the scroller's: observe from an effect, when both are there.
  const [top, topRef] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!top || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      const { hasOlder: more, loadingOlder: busy, loadOlder: load } = wanted.current;
      if (entries[0]?.isIntersecting && more && !busy) load();
    }, { root: scroller.current, rootMargin: "300px 0px 0px 0px" });
    observer.observe(top);
    return () => observer.disconnect();
  }, [top]);

  const onScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    setBottom(atBottom.current);
    if (atBottom.current) setUnseen(0);
    else holding.current = false;                                            // the reader scrolled up: let them
  }, []);

  return {
    scrollRef: scroller,
    onScroll,
    topRef,
    unseen,
    seeing: bottom && visible,
    /** The pill: down to the newest, smoothly. */
    jumpToBottom: () => {
      const el = scroller.current;
      setUnseen(0);
      atBottom.current = true;
      setBottom(true);
      // FV-7 (#1742): under reduced motion it jumps, as jumpTo does
      const smooth = typeof window.matchMedia === "function" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      el?.scrollTo?.({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
      // A2-23 (#1778): the pill goes once used, so focus goes on to the newest message, not to the top of the page
      const rows = el?.querySelectorAll<HTMLElement>("[id^='message-']");
      const newest = rows?.[rows.length - 1];
      if (newest) {
        if (!newest.hasAttribute("tabindex")) newest.setAttribute("tabindex", "-1");
        newest.focus({ preventScroll: true });
      }
    },
    /** I'm sending: whatever I was reading, my message comes into view. */
    stickToBottom: () => { stick.current = true; },
  };
}

/** Whether this tab is on screen (not in the background, not minimised). */
function useTabVisible(): boolean {
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState !== "hidden");
  useEffect(() => {
    const update = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return visible;
}

/** At most one announcement of the pill this often, however fast messages come. */
const ANNOUNCE_EVERY_MS = 3000;

/**
 * "3 new messages ↓", over the bottom of the messages while the reader is further up. Screen readers hear it from a
 * polite live region, at most every few seconds. A click with a mouse or finger leaves focus where it was (the
 * composer, usually).
 */
export function NewMessagesPill({ count, onClick }: { count: number; onClick: () => void }) {
  const label = count === 1 ? "1 new message" : `${count} new messages`;
  const [announced, setAnnounced] = useState("");
  const lastAt = useRef(0);
  useEffect(() => {
    if (count === 0) return;
    const wait = Math.max(0, lastAt.current + ANNOUNCE_EVERY_MS - Date.now());
    const id = setTimeout(() => { lastAt.current = Date.now(); setAnnounced(label); }, wait);
    return () => clearTimeout(id);
  }, [count, label]);
  return (
    <>
      <p aria-live="polite" className="sr-only">{count > 0 ? announced : ""}</p>
      {count > 0 && (
    <button type="button" onClick={onClick} onPointerDown={(e: PointerEvent) => e.preventDefault()}
            className="absolute bottom-3 left-1/2 z-10 inline-flex h-9 -translate-x-1/2 items-center gap-1.5 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground shadow-lg outline-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring pointer-coarse:h-11">
      {label}
      <ArrowDownIcon aria-hidden="true" className="size-4" />
    </button>
      )}
    </>
  );
}

/**
 * The top of the messages: nearing it loads the older page by itself (`topRef`). The small button stays for keyboards
 * and for browsers without IntersectionObserver; while loading it says so.
 */
export function OlderMessages({ topRef, hasOlder, loading, onLoad }: {
  topRef: (node: HTMLElement | null) => void; hasOlder: boolean; loading: boolean; onLoad: () => void;
}) {
  if (!hasOlder) return null;
  return (
    <div ref={topRef} className="flex justify-center py-1">
      <button type="button" disabled={loading} onClick={onLoad}
              className="inline-flex min-h-8 items-center gap-2 rounded-md px-3 text-xs text-muted-foreground hover:bg-muted disabled:opacity-70 pointer-coarse:min-h-11">
        {loading && <Loader2Icon aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" />}
        {loading ? "Loading older messages…" : "Load older messages"}
      </button>
    </div>
  );
}
