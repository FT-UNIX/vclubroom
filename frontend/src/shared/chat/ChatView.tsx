import { Fragment, type HTMLAttributes, type MouseEvent as ReactMouseEvent, type ReactNode, type Ref, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { useShortScreen } from "@/shared/lib/visualViewport";
import { formatDateTime, formatTime } from "@/shared/lib/dates";
import { cn } from "@/shared/lib/utils";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { HIT_AREA_44 } from "@/shared/ui/hitArea";
import { ClockIcon } from "lucide-react";
import { PersonLink } from "@/shared/ui/PersonLink";
import { type ChatLayoutOptions, useChatLayout, useInChatLayout } from "./chatLayout";
import type { PlacedMessage } from "./grouping";
import { type MessageActionSpec, useMessageActions } from "./MessageActions";
import { plainPersonName } from "@/shared/lib/bidi";

/**
 * E58-S01 (AUDIT P-3): the one chat frame for DMs, club chat and Community rooms. A fixed header, the messages in their
 * own scroll area (anchored to the bottom while they're fewer than a screen), and the composer pinned below. While it's
 * mounted the app switches to its full-height layout (`useChatLayout`), so nothing else scrolls.
 */
export function ChatView({ label, header, footer, overlay, children, scrollRef, scrollProps, className, waiting = false, ...layout }: ChatLayoutOptions & {
  /** Names the chat for screen readers: "Conversation with Carol Silva". */
  label: string;
  header?: ReactNode;
  /** The typing line and the composer, or why you can't write. */
  footer?: ReactNode;
  /** Over the bottom of the messages: the new-messages pill (E58-S02). */
  overlay?: ReactNode;
  children: ReactNode;
  scrollRef?: Ref<HTMLDivElement>;
  scrollProps?: Omit<HTMLAttributes<HTMLDivElement>, "className" | "children">;
  className?: string;
  /** NS-2 (#1728): the first messages are still on their way; a short screen follows the newest until they're in. */
  waiting?: boolean;
}) {
  useChatLayout(layout);
  const scroller = useRef<HTMLDivElement>(null);
  useImperativeHandle(scrollRef, () => scroller.current!, []);
  // Open at the newest message once the frame has its full height (the layout switches after the first render).
  const inLayout = useInChatLayout();
  useLayoutEffect(() => {
    if (inLayout && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [inLayout]);
  // M-5 (#1725): a short screen scrolls the page, not the messages: open it at the newest ones, with the composer in view
  const short = useShortScreen();
  // NS-2 (#1728): on a slow load the first messages come long after the page (13 s on Slow 3G), so it follows the newest
  // until they're in, with one more layout after that, never on a timer; only the person's own scroll stops it
  const following = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const content = scroller.current?.firstElementChild;
    if (!short || !content) return;
    const toNewest = () => window.scrollTo({ top: document.documentElement.scrollHeight });
    toNewest();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(toNewest);
    observer?.observe(content);
    const own = (event: Event) => {
      if (event instanceof KeyboardEvent && !SCROLL_KEYS.has(event.key)) return;
      stop();
    };
    const stop = () => {
      observer?.disconnect();
      PERSON_SCROLLS.forEach((type) => window.removeEventListener(type, own));
      following.current = null;
    };
    PERSON_SCROLLS.forEach((type) => window.addEventListener(type, own, { passive: true }));
    following.current = stop;
    return stop;
  }, [short]);
  useEffect(() => {
    if (waiting || !following.current) return;
    // the first messages are in: one more frame for them to lay out, then the person's
    const frame = requestAnimationFrame(() => {
      window.scrollTo({ top: document.documentElement.scrollHeight });
      following.current?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [waiting]);
  const composer = useToastsAbove(!!footer, !layout.hideTabsOnPhone);
  return (
    // Phones: edge to edge under the top bar, as in the mockup; from sm up, a card.
    <section aria-label={label} data-chat-frame=""
             // TL-07/09 (#1089): on a short screen the page scrolls; the messages keep a usable height, the composer sticks
             className={cn("-ml-[max(1rem,var(--sa-left))] -mr-[max(1rem,var(--sa-right))] flex min-h-0 flex-1 flex-col overflow-hidden bg-card short:overflow-visible",
                           "sm:mx-0 sm:rounded-xl sm:border", className)}>
      {header && <div className={cn("shrink-0 border-b py-2 sm:px-4", INSET)}>{header}</div>}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={scroller} {...scrollProps} className="min-h-0 flex-1 overflow-y-auto overscroll-contain short:min-h-56 pl-[max(0.5rem,var(--sa-left))] pr-[max(0.5rem,var(--sa-right))] sm:px-3">
          <div className="flex min-h-full flex-col justify-end pt-2 pb-4">{children}</div>
        </div>
        {overlay}
      </div>
      {/* SA-2: in a conversation that hides the tab bar, the composer sits above the home indicator */}
      {footer && <div ref={composer} data-covers-bottom="" className={cn("shrink-0 space-y-1 pb-3 sm:px-4 short:sticky short:bottom-0 short:z-10 short:bg-card", INSET,
                                                   layout.hideTabsOnPhone && "max-lg:pb-[max(0.75rem,var(--sa-bottom))]",
                                                   // M-5: while the tab bar shows, it sticks above the bar, not under it
                                                   !layout.hideTabsOnPhone && "max-lg:short:bottom-[calc(var(--bottom-tabs-height)+var(--sa-bottom))]")}>{footer}</div>}
    </section>
  );
}

/** NS-2: what counts as the person scrolling (a press: the scrollbar, or tapping into the page). */
const PERSON_SCROLLS = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/** The API client's message when the server gave no reason: a status code, which means nothing to people. */

/** Phones in landscape: the chat's background reaches the screen's edges, its content stays inside the safe area. */
const INSET = "pl-[max(0.75rem,var(--sa-left))] pr-[max(0.75rem,var(--sa-right))]";

/**
 * PT-1: toasts sit above the composer while it's on screen: its height goes into --toast-bottom (theme.css). With no tab
 * bar under it the composer is the bottom-most bar; TB-2 (#1890): in a club channel the tab bar shows under it, so the
 * toasts clear both, the tab bar's height and the composer's.
 */
function useToastsAbove(active: boolean, aboveTabs = false) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!active || !element || typeof ResizeObserver === "undefined") return;
    // on body: theme.css sets --toast-bottom there while the tab bar exists (body:has([data-bottom-tabs])), and the
    // toaster inherits body's; an inline value on body wins over that rule
    const root = document.body;
    // Its height already holds the home indicator's padding, which the toast rule adds again
    const observer = new ResizeObserver(() => root.style.setProperty("--toast-bottom", aboveTabs
      ? `calc(var(--bottom-tabs-height) + ${element.offsetHeight}px)`   // the tab bar's own height leaves the safe area out
      : `calc(${element.offsetHeight}px - var(--sa-bottom))`));
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--toast-bottom");
    };
  }, [active, aboveTabs]);
  return ref;
}

/**
 * The messages, each placed by `placeMessages`: a day separator on each new day, the duck-yellow "New" divider where I
 * had stopped reading, then the row the chat renders (a `MessageRow`, or an `<li>` of its own for system rows).
 */
export function ChatMessages<T>({ placed, keyOf, children }: {
  placed: PlacedMessage<T>[];
  keyOf: (item: T) => string | number;
  children: (placed: PlacedMessage<T>) => ReactNode;
}) {
  return (
    <ol aria-label="Messages" className="flex flex-col">
      {placed.map((p) => (
        <Fragment key={keyOf(p.item)}>
          {p.day && <DaySeparator label={p.day} />}
          {p.isNew && <NewDivider />}
          {children(p)}
        </Fragment>
      ))}
    </ol>
  );
}

/**
 * "Today", "Yesterday", "Thu 3 Dec", between two thin lines. CK-3: a plain list item whose text is read, not a
 * separator inside the list (which screen readers miscount or skip).
 */
export function DaySeparator({ label }: { label: string }) {
  return (
    <li data-divider="day"
        className="mt-4 mb-1 flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
      <span>{label}</span>
    </li>
  );
}

/** Where I had stopped reading: duck yellow, not red, so it doesn't read as an error (findings S3). */
export function NewDivider() {
  return (
    <li data-divider="new"
        className="mt-3 mb-1 flex items-center gap-2.5 text-xs font-semibold text-accent-duck before:h-px before:flex-1 before:bg-accent-duck/55 after:h-px after:flex-1 after:bg-accent-duck/55">
      {/* F1347-2 (AX-8), R7F-4 (#1223): a heading inside a plain list item, so H jumps to where the unread messages
          start and the list keeps its count */}
      <h3 className="text-xs font-semibold"><span aria-hidden="true">New</span><span className="sr-only">New messages</span></h3>
    </li>
  );
}

export type MessageAuthor = { id?: string; login?: string; displayName?: string; avatarUrl?: string };

/**
 * One message (E58-S01). The first of a group shows the 32 px avatar, the name ("You" for mine) and the time; the rest
 * are compact, with their time in the gutter on hover. Times are "22:19", with the full date on hover. My own messages
 * keep the same left-aligned layout, with a faint duck tint: 5% over the card, 3% in dark, where yellow over navy reads as grey.
 */
export function MessageRow({ id, author, createdAt, first, last = false, mine, above, status, actions, children, className }: {
  /** The element id, for jumping to a replied-to message. */
  id?: string;
  author?: MessageAuthor;
  createdAt?: string;
  first: boolean;
  /** HV-1 (#1389): ends its group; on a phone (no hover) its time shows. */
  last?: boolean;
  mine: boolean;
  /** E58-S02, my message before the server has it: at 60% with a clock while sending; "Not sent" when it failed. */
  /** No onRetry where the place can't be written to any more (WA-7): Delete only. */
  status?: { sending: true } | { error: string; onRetry?: () => void; onDiscard: () => void };
  /** E58-S03: the hover toolbar and the long-press sheet; none while editing or sending. */
  actions?: MessageActionSpec;
  /** Above the name: a reply's quote. */
  above?: ReactNode;
  /** The body (ending with `EditedMark` when edited), attachments, reactions and actions. */
  children: ReactNode;
  className?: string;
}) {
  const name = plainPersonName(author);                          // CH-1 (PD-1): never the word Someone
  const shown = mine ? "You" : name;
  const full = createdAt ? formatDateTime(createdAt) : undefined;
  const sending = !!status && "sending" in status;
  const { rowProps, lit, toolbar, sheet } = useMessageActions(status ? undefined : actions, createdAt ? formatTime(createdAt) : undefined);
  const clock = <ClockIcon role="img" aria-label="Sending" className="inline size-3 text-muted-foreground" />;
  // HV-1 (#1389): no hover on a phone, so a group's last time shows, and a tap on any message shows its own
  const [tapped, setTapped] = useState(false);
  const tap = (event: ReactMouseEvent) => {
    // #1389 L: any touch screen, hybrid laptops too (tablet-landscape-zoom.md:45), not only a touch-first one
    if (first || !window.matchMedia?.("(any-pointer: coarse)").matches) return;
    if ((event.target as Element).closest("a, button, input, textarea, video, audio, [role=button], [role=dialog]")) return;
    setTapped((on) => !on);
  };
  const time = sending ? clock : createdAt && (
    <time dateTime={createdAt} title={full} className="font-mono text-xs font-normal text-muted-foreground tabular-nums">
      {formatTime(createdAt)}
    </time>
  );
  return (
    <li id={id} data-first={first || undefined} {...rowProps} onClick={tap}
        className={cn(actions && "pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none]","group/row relative grid grid-cols-[2.75rem_minmax(0,1fr)] gap-x-3 rounded-lg px-2 py-0.5 transition-colors hover:bg-muted/50 focus-within:bg-muted/50",
                      first ? "mt-2.5 pt-1.5" : "", sending && "opacity-60", lit && "z-[60] bg-card shadow-lg ring-1 ring-border", mine && "rounded-none bg-[color-mix(in_srgb,var(--duck)_5%,transparent)] dark:bg-[color-mix(in_srgb,var(--duck)_3%,transparent)]", className)}>
      {above && <div className="col-start-2 min-w-0">{above}</div>}
      {first ? (
        <>
          <span className="row-span-2 pt-0.5"><ClubAvatar name={name} url={author?.avatarUrl} /></span>
          <p className="flex min-w-0 items-baseline gap-2 text-sm">
            <PersonLink login={author?.login} name={name} className="line-clamp-2 break-words font-semibold large-text:line-clamp-3">{shown}</PersonLink>
            {time}
          </p>
        </>
      ) : (
        <span data-time="" className={cn("pt-0.5 text-right leading-5", !sending && "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100",
                                     !sending && last && "any-pointer-coarse:opacity-100", tapped && "opacity-100")}>
          <span className="sr-only">{shown}, </span>
          {sending ? clock : createdAt && (
            // FV-8, NB-1 (#1758): a compact time never wraps ("22:5 / 5"), and the gutter (2.75rem) fits "22:55" with room
            <time dateTime={createdAt} title={full} className="inline-block min-w-[5ch] font-mono text-xs tracking-tighter whitespace-nowrap text-muted-foreground tabular-nums">
              {formatTime(createdAt)}
            </time>
          )}
        </span>
      )}
      <div className={cn("col-start-2 min-w-0 text-sm", !first && "row-start-1")}>
        {children}
        {status && "error" in status && (
          // CK-2: not live; the thread says "Not sent." once, politely, however many rows fail
          <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-destructive-ink">
            {/* PT-12, MG-1: why, in failureText's words (usePendingSends) */}
            <span>Not sent.{status.error && <span className="text-muted-foreground"> {status.error}</span>}</span>
            <span className="inline-flex items-center gap-3">
              {/* the way forward in link colour; Delete quiet, so the line doesn't read as two warnings */}
              {status.onRetry && <>
                <button type="button" onClick={status.onRetry} className={cn("font-semibold text-link underline-offset-4 hover:underline", HIT_AREA_44)}>Try again</button>
                <span aria-hidden="true" className="text-muted-foreground">·</span>
              </>}
              <button type="button" onClick={status.onDiscard} className={cn("text-muted-foreground underline-offset-4 hover:underline", HIT_AREA_44)}>Delete</button>
            </span>
          </p>
        )}
      </div>
      {/* after the message, so Tab reaches its actions once past its content */}
      {toolbar}
      {sheet}
    </li>
  );
}

/** " (edited)" right after a message's text, 12 px and muted; its title says when (E58-S01 design review). */
export function EditedMark({ at }: { at?: string }) {
  return (
    <span className="text-xs whitespace-nowrap text-muted-foreground" title={at ? `Edited ${formatDateTime(at)}` : undefined}>
      {" "}(edited)
    </span>
  );
}
