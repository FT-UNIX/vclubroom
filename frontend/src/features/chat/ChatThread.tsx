import { CornerUpLeftIcon, XIcon } from "lucide-react";
import { useHydrated } from "@/shared/lib/useHydrated";
import { type HTMLAttributes, type ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
import { MediaGallery, type MediaItem } from "@/features/media";
import { BlockedContent, useBlockedIds } from "@/features/profiles";
import { ReportDialog, type ReportTarget } from "@/features/reports";
import {
  ChatMessages, ChatView, type Mentionable, MessageRow, MessageText, NewMessagesPill, OlderMessages, type PendingSend, placeMessages,
  plainText, readDraft, readReply, useChatAnnouncer, useChatScroll, usePendingSends, withTokens, writeReply, EditedMark, messageKeys,
} from "@/shared/chat";
import { TypingLine } from "@/shared/realtime/typing";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { useEmojiAutocomplete } from "@/shared/ui/emojiAutocomplete";
import { ReactionBar } from "@/shared/ui/ReactionBar";
import { ErrorState } from "@/shared/ui/ErrorState";
import { Skeleton } from "@/shared/ui/skeleton";
import { Textarea } from "@/shared/ui/textarea";
import { useUndoable } from "@/shared/ui/useUndoable";
import { MessageComposer } from "./MessageComposer";
import { announce as say } from "@/shared/lib/announce";
import { jumpTo } from "@/shared/lib/jumpTo";
import { copyText } from "@/shared/lib/copyText";
import { isolate, personName } from "@/shared/lib/bidi";
import { useRegisterChatSkips } from "@/shared/chat/chatSkips";

type Person = Mentionable & { avatarUrl?: string };

/** What the thread needs of a message, whichever chat it comes from (club chat, a Community room, a DM). */
export type ThreadMessage = {
  id?: number;
  clientNonce?: string;
  author?: Person;
  body?: string;
  createdAt?: string;
  editedAt?: string;
  deleted?: boolean;
  /** A room message a moderator removed. */
  hidden?: boolean;
  media?: MediaItem[];
  replyTo?: { id?: number; author?: Person; body?: string; deleted?: boolean; beforeYouJoined?: boolean };   // #1405: author and body null then
  reactionCounts?: Record<string, number>;
  myReactions?: string[];
  /** The people a DM's mention tokens name. */
  mentions?: Mentionable[];
  /** #1203: the server says its author is someone I blocked (collapsed even before my block list loads). */
  fromBlocked?: boolean;
};

/** What I send: the reply travels with it, so the pending row shows its quote. */
export type Outgoing = { body: string; mediaIds: string[]; replyTo?: ThreadMessage };

/**
 * #1365: what an unsent message keeps across a reload (sessionStorage, this person's): its text, its files (already
 * uploaded: their ids), and of a reply, which message it answers with its author and a short preview, never the whole
 * message or its files' signed links (code review of #434).
 */
const KEEP_FOR_RELOAD = {
  keep: keepForReload,
  // only what this version reads (code review): a change to Outgoing never breaks a page on old storage
  valid: (payload: unknown): payload is Outgoing => !!payload && typeof (payload as Outgoing).body === "string"
    && Array.isArray((payload as Outgoing).mediaIds),
};

function keepForReload(item: Outgoing): Outgoing {
  const reply = item.replyTo;
  return {
    body: item.body,
    mediaIds: item.mediaIds,
    ...(reply ? { replyTo: { id: reply.id, author: reply.author, body: (reply.body ?? "").slice(0, 140) } as ThreadMessage } : {}),
  };
}


/**
 * #1168: someone deleted the message meanwhile: one plain sentence, not the server's code. Anything else says what
 * didn't happen (CT-1), never the server's text.
 */
function unavailable(error: Error, otherwise: string): string {
  const gone = error instanceof ApiError && (error.status === 404 || error.status === 410
    || ["CANNOT_REACT", "CANNOT_EDIT", "MESSAGE_NOT_FOUND", "ROOM_MESSAGE_NOT_FOUND"].includes(error.code ?? ""));
  return gone ? "This message isn't available." : otherwise;
}

/** WA-7: the place closed while I had a draft: the reason, that the draft is kept, and Copy. */
function ClosedComposer({ reason, note, draft }: { reason?: string; note?: ReactNode; draft: string }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">
      <p className="mr-auto">{reason ?? note} Your draft is kept.</p>
      <Button variant="outline" size="sm" onClick={() => void copyText(draft, "Draft")}>Copy</Button>
    </div>
  );
}

/**
 * E58-S05 (AUDIT P-3): the one chat for club chat, Community rooms and DMs. Each place hands over its messages and what
 * it can do with them; the thread does the rest the same way everywhere: grouping, the "New" divider, sending at once
 * with Retry, sticking to the bottom, the hover toolbar and the long-press sheet, replies with their quote, reactions,
 * editing with the composer's keys, deleting your own with Undo, a moderator's removal after a confirm, reporting, and
 * the composer with its paperclip.
 *
 * Deleted messages leave no trace (DA-1, U-42): no row, for anyone, the author included; a reply to one keeps its quote
 * line, reading "Original message deleted". (The API still sends them for now; the thread leaves them out.)
 */
export function ChatThread<M extends ThreadMessage>({
  label, header, me, messages, loading, failed, older, newer, anchored = false, resetKey, firstNewId, system, write, edit, react, remove, moderate, report, typing, aboveComposer, closed, empty, onSeen,
  hideTabsOnPhone, scrollProps, announceWhere = "in this chat", focusComposer = false,
}: {
  label: string;
  header?: ReactNode;
  me?: Person & { id?: string };
  /** Oldest first. System rows (joined, renamed, a goal reached) come through `system`. */
  messages: M[];
  loading?: boolean;
  /** EF-2 (#1136, EO-20): the history didn't load (a deploy, a 5xx, offline). Never shown as empty, and no composer. */
  failed?: { retry: () => unknown; retrying: boolean };
  older: { has: boolean; loading: boolean; load: () => unknown };
  /** #1125: opened at one message, the newer ones come by "Show newer messages" under the list. */
  newer?: { has: boolean; loading: boolean; load: () => unknown };
  /** #1125: opened at one message (the scroll neither starts at nor sticks to the newest). */
  anchored?: boolean;
  /**
   * The place. A new one starts from its own scroll state; give the element a `key` per place as well (#951). Its
   * draft, reply and unsent messages are kept under this key, so they come back with the place (WA-2, #1155).
   */
  resetKey: string;
  firstNewId?: number;
  /** A platform row instead of a message, or null for a message. */
  system?: (message: M) => ReactNode | null;
  /** Writing; leave out (or give `note`) where I can't. */
  write?: {
    /** Errors show on the row as "Not sent", with Retry. The row goes once a message with its nonce is in `messages`. */
    send: (outgoing: Outgoing, clientNonce: string) => Promise<unknown>;
    placeholder?: string;
    maxLength?: number;
    /** Replies (U-32: everywhere now). */
    replies?: boolean;
    /** The paperclip (U-44: rooms too). */
    attachments?: boolean;
    /** A group DM's people, for @mentions. */
    people?: Mentionable[];
    onTyping?: () => void;
  } | { note: ReactNode };
  edit?: { can: (message: M) => boolean; save: (message: M, body: string) => Promise<unknown> };
  react?: (message: M, emoji: string, add: boolean) => Promise<unknown>;
  /** My own message: it goes at once, with Undo (P-4, DA-1). */
  remove?: { can: (message: M) => boolean; run: (message: M) => Promise<unknown> };
  /** Someone else's, by a moderator: asked first, then gone for everyone. */
  moderate?: { can: (message: M) => boolean; run: (message: M) => Promise<unknown> };
  report?: ReportTarget;
  typing?: { names: string[] };
  /** Above the composer: an offer (push PU-1). Hidden on touch screens while typing, so it never pushes the composer up. */
  aboveComposer?: ReactNode;
  /**
   * Why writing stopped, when it stops while I have a draft or an unsent message (WA-7, #1168): "This channel was
   * archived." The composer becomes that line, with "Your draft is kept." and Copy; failed messages lose Retry.
   */
  closed?: string;
  /** No messages yet. */
  empty: ReactNode;
  /** R7F-21 (PT-14): open on the composer, for a conversation with no message yet. */
  focusComposer?: boolean;
  hideTabsOnPhone?: boolean;
  scrollProps?: Omit<HTMLAttributes<HTMLDivElement>, "className" | "children" | "onScroll">;
  /**
   * AO-3 (#1223): where screen readers hear others' new messages are, in a burst: "in the lounge channel"; false while nothing
   * new arrives (an earlier era).
   */
  announceWhere?: string | false;
  /**
   * #1084 (LU-9): the newest message, each time it's actually seen: the reader is at the bottom of a visible tab (not
   * scrolled up behind the "new messages" pill). What marks a chat read.
   */
  onSeen?: (newestId: number) => void;
}) {
  const undo = useUndoable();
  // WA-2 (#1155): the place's reply, outbox and (in the composer) draft are its own, back when the place is
  // #1436 (design lead): the reply is kept by id only and found again among the messages once they're in; one that
  // isn't there any more (or this person can't read) leaves no quote
  // FV-10 (#1741): read once React has the page (the server can't read this browser's storage: a kept reply drew a bar
  // the server hadn't, #418), and never written before it's read; each place's own, if the place changes in place
  const hydrated = useHydrated();
  const [reply, setReply] = useState(() => ({ key: resetKey, id: hydrated ? readReply(resetKey) : null, read: hydrated }));
  const kept = reply.key === resetKey && reply.read === hydrated ? reply : { key: resetKey, id: hydrated ? readReply(resetKey) : null, read: hydrated };
  if (kept !== reply) setReply(kept);
  const replyId = kept.id;
  const setReplyId = (id: number | null) => setReply({ key: resetKey, id, read: true });
  useEffect(() => { if (kept.read) writeReply(kept.key, kept.id); }, [kept.key, kept.id, kept.read]);
  const replyingTo = replyId === null ? null : messages.find((m) => m.id === replyId) ?? null;
  // F483-1 (#1436): a kept reply to a message that isn't loaded (earlier, after a reload) stays, by its id
  const replyFurtherUp = replyId !== null && !replyingTo && !loading;
  const setReplyingTo = (message: M | null) => setReplyId(typeof message?.id === "number" ? message.id : null);
  const [reporting, setReporting] = useState<M | null>(null);
  const [removing, setRemoving] = useState<M | null>(null);
  const known = new Set(messages.map((m) => m.clientNonce).filter(Boolean));
  const writing = write && "send" in write ? write : undefined;
  // what this thread sent: its echo is never announced, even before the author is known
  const sentHere = useRef(new Set<string>());
  // #1168: the message being answered was deleted meanwhile: it goes as a plain message (same nonce: no second copy)
  const outbox = usePendingSends<Outgoing>((item, nonce) => {
    sentHere.current.add(nonce);
    return writing!.send(item, nonce).catch((error: unknown) =>
      item.replyTo && error instanceof ApiError && error.code === "REPLY_NOT_FOUND" ? writing!.send({ ...item, replyTo: undefined }, nonce) : Promise.reject(error));
  }, (nonce) => known.has(nonce), resetKey, KEEP_FOR_RELOAD);
  // WA-7: writing stopped under me (archived, access ended) with words of mine still here: kept, and said so
  const leftBehind = writing ? "" : (hydrated ? readDraft(resetKey) : "") || outbox.waiting.find((p) => p.error !== undefined)?.payload.body || "";
  const replyGone = !!replyingTo && messages.some((m) => m.id === replyingTo.id && (m.deleted || m.hidden));
  // F375-1 (safety): someone I blocked is never read out, nor counted in a burst; their message stays collapsed
  const blocked = useBlockedIds();
  const said = useChatAnnouncer(messages.map((m) => {
    const name = personName(m.author);                          // PD-1
    const text = plainText(m.body, m.mentions).trim();
    const files = m.media?.length ?? 0;
    return {
      id: m.id, authorId: m.author?.id,
      skip: m.deleted || m.hidden || sentHere.current.has(m.clientNonce ?? "") || !!system?.(m)
        || !!(m as { fromBlocked?: boolean }).fromBlocked || blocked.has(m.author?.id ?? ""),
      // F375-2: no text and no files (a sticker, a poll, something this app can't show) reads "Ana Silva sent a message"
      line: text ? `${name}: ${text}` : files ? `${name}: ${files === 1 ? "1 attachment" : `${files} attachments`}` : `${name} sent a message`,   // rtl-ok: the thread's announcer, a live region
    };
  }), me?.id, resetKey, announceWhere, !loading);

  // FV-3 (#1741): into the composer once the place has loaded, only where the page asks (it was opened from here)
  useEffect(() => {
    if (focusComposer && !loading) composerField.current?.focus();
  }, [focusComposer, loading, resetKey]);

  type Row = { kind: "message"; message: M } | { kind: "pending"; item: PendingSend<Outgoing> };
  const shown = messages.filter((m) => !m.deleted && !m.hidden && !undo.isHidden(String(m.id)));
  const rows: Row[] = [
    ...shown.map((message) => ({ kind: "message" as const, message })),
    ...outbox.waiting.map((item) => ({ kind: "pending" as const, item })),
  ];
  const keyOf = (row: Row) => (row.kind === "message" ? row.message.id ?? 0 : row.item.nonce);
  const loaded = new Set(shown.map((m) => m.id));
  const scroll = useChatScroll({
    oldestKey: rows[0] && keyOf(rows[0]), newestKey: rows.at(-1) && keyOf(rows.at(-1)!), count: rows.length,
    hasOlder: older.has, loadingOlder: older.loading, loadOlder: older.load, pendingKey: outbox.settlingKey,
    // #1125: the anchored view scrolls apart from the live one, but keeps the place's draft and reply (resetKey)
    resetKey: anchored ? `${resetKey}:anchored` : resetKey, anchored,
  });
  const newestId = messages.at(-1)?.id;
  const seen = useRef(onSeen);
  useEffect(() => { seen.current = onSeen; });
  useEffect(() => {
    if (scroll.seeing && !loading && typeof newestId === "number") seen.current?.(newestId);
  }, [scroll.seeing, loading, newestId]);
  const placed = placeMessages(rows, (row) => row.kind === "message"
    ? { id: row.message.id ?? 0, authorId: row.message.author?.id, createdAt: row.message.createdAt, system: !!system?.(row.message), reply: !!row.message.replyTo }
    : { id: row.item.nonce, authorId: me?.id, createdAt: row.item.createdAt, reply: !!row.item.payload.replyTo },
  { firstNewId: shown.some((m) => m.id === firstNewId) ? firstNewId : undefined });

  const isMine = (m: ThreadMessage) => !!me?.id && m.author?.id === me.id;
  const nameOf = (m: ThreadMessage) => (isMine(m) ? "You" : personName(m.author));
  const quote = (m: ThreadMessage) => m.replyTo && (
    <ReplyQuote reply={m.replyTo} you={!!me?.id && m.replyTo.author?.id === me.id} loaded={loaded.has(m.replyTo.id)}
                gone={!!m.replyTo.deleted || messages.some((x) => x.id === m.replyTo?.id && (x.deleted || x.hidden || undo.isHidden(String(x.id))))} />
  );

  // KA-2, KA-3: cancelling a reply (Escape in the field, or the ×) keeps the text, puts focus in the field and says so
  const composerField = useRef<HTMLTextAreaElement | null>(null);
  // KB-1 (#1646): the page's first Tabs skip to the message box (when there is one) and to the newest message
  useRegisterChatSkips({
    composer: !failed && writing ? () => composerField.current?.focus() : null,
    newest: () => {
      scroll.jumpToBottom();
      const rows = scroll.scrollRef.current?.querySelectorAll<HTMLElement>("li:not([data-divider])");
      const last = rows?.[rows.length - 1];
      if (!last) return;
      if (!last.hasAttribute("tabindex")) last.tabIndex = -1;
      last.focus({ preventScroll: true });
    },
  });
  function cancelReply() {
    setReplyingTo(null);
    composerField.current?.focus();
    say("Reply cancelled.");
  }

  const writingFooter = failed ? null : writing ? (
    <div data-chat-footer="" className="space-y-1">
      {aboveComposer && <div className="pointer-coarse:[[data-chat-footer]:has(textarea:focus)_&]:hidden">{aboveComposer}</div>}
      {/* CK-2: one polite line for every failed send, not an alert per row; always there, so a change is read */}
      <p role="status" className="sr-only">{outbox.failed === 0 ? "" : outbox.failed === 1 ? "Not sent." : `${outbox.failed} messages not sent.`}</p>
      {outbox.failed > 1 && (                                   // PK-2: one way to send them all again, in order
        <p className="flex items-center gap-2 text-xs text-destructive-ink">
          {outbox.failed} messages not sent ·
          <button type="button" onClick={outbox.retryAll} className="font-semibold text-link underline-offset-4 hover:underline">Try all again</button>
        </p>
      )}
      <TypingLine names={typing?.names ?? []} />
      <MessageComposer draftKey={resetKey} placeholder={writing.placeholder} maxLength={writing.maxLength} attachments={!!writing.attachments} people={writing.people}
                       onTyping={writing.onTyping}
                       describedBy={replyingTo || replyFurtherUp ? "replying-to" : undefined} fieldRef={composerField}
                       onEscape={replyingTo || replyFurtherUp ? cancelReply : undefined}
                       above={(replyingTo || replyFurtherUp) && (
                         <div className="mb-1 flex items-center gap-2 rounded-md border-l-2 border-primary bg-muted/40 px-3 py-1.5 text-xs">
                           <CornerUpLeftIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                           <span id="replying-to" className="min-w-0 flex-1 truncate">
                             {!replyingTo ? "Replying to an earlier message"
                               : replyGone ? "Replying to a deleted message"
                               : <>Replying to <span className="font-medium">{nameOf(replyingTo)}</span>: {plainText(replyingTo.body, replyingTo.mentions)}</>}
                           </span>
                           <Button variant="ghost" size="icon" className="size-11 sm:size-6" aria-label="Cancel reply" onClick={cancelReply}>
                             <XIcon />
                           </Button>
                         </div>
                       )}
                       onSend={(body, mediaIds) => {
                         scroll.stickToBottom();
                         // a reply to an earlier message is sent by its id; gone on the server, it goes as a plain message (REPLY_NOT_FOUND)
                         const replyTo = replyGone ? undefined : replyingTo ?? (replyFurtherUp ? ({ id: replyId } as M) : undefined);
                         outbox.send({ body, mediaIds, replyTo });
                         if (replyTo) say("Reply sent.");                     // AX-8
                         setReplyingTo(null);
                       }} />
    </div>
  ) : leftBehind ? (
    <ClosedComposer reason={closed ?? (write && "note" in write ? undefined : "You can't write here any more.")} note={write && "note" in write ? write.note : undefined} draft={leftBehind} />
  ) : write && "note" in write ? (
    <p className="rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">{write.note}</p>
  ) : null;
  // #1125: with no composer (read-only, an earlier era), what goes above it (Jump to latest) still sits where it would
  const footer = !failed && !writing && aboveComposer
    ? <div data-chat-footer="" className="space-y-1">{aboveComposer}{writingFooter}</div>
    : writingFooter;

  return (
    <ChatView label={label} header={header} footer={footer} hideTabsOnPhone={hideTabsOnPhone} waiting={!!loading}
              scrollRef={scroll.scrollRef} scrollProps={{ ...scrollProps, onScroll: scroll.onScroll }}
              overlay={<>
                <NewMessagesPill count={scroll.unseen} onClick={scroll.jumpToBottom} />
                {report && reporting && (
                  <ReportDialog targetType={report} targetId={String(reporting.id)} open onOpenChange={(open) => { if (!open) setReporting(null); }}
                                finalFocus={() => messageStop(reporting.id)} />
                )}
                {moderate && (
                  <ConfirmDialog action="remove the message" open={!!removing} onClose={() => setRemoving(null)} finalFocus={() => messageStop(removing?.id)} title={`Remove ${removing ? isolate(nameOf(removing)) : ""}'s message?`}
                                 confirmLabel="Remove message" busyLabel="Removing…"
                                 description="It disappears for everyone, including them."
                                 onConfirm={() => moderate.run(removing!)} />
                )}
              </>}>
      {/* AO-3: one polite region per chat; a new node per announcement, so the same line twice is read twice */}
      <p aria-live="polite" className="sr-only"><span key={said.seq}>{said.text}</span></p>
      <OlderMessages topRef={scroll.topRef} hasOlder={older.has} loading={older.loading} onLoad={() => void older.load()} />
      {loading ? (
        <Skeleton className="h-16" aria-hidden="true" />
      ) : failed ? (
        <ErrorState what="the messages" onRetry={failed.retry} retrying={failed.retrying} />
      ) : rows.length === 0 ? (
        <div className="py-8 text-center text-sm text-muted-foreground">{empty}</div>
      ) : (
        <ChatMessages placed={placed} keyOf={keyOf}>
          {({ item: row, first, last }) => {
            if (row.kind === "pending") {
              const { item } = row;
              return (
                <MessageRow author={me} createdAt={item.createdAt} first={first} last={last} mine above={item.payload.replyTo && quote({ replyTo: item.payload.replyTo })}
                            status={item.error === undefined ? { sending: true }
                              : { error: item.error, onRetry: writing ? () => outbox.retry(item.nonce) : undefined, onDiscard: () => outbox.discard(item.nonce) }}>
                  {item.payload.body && <p dir="auto" className="break-words whitespace-pre-wrap"><MessageText body={item.payload.body} mentions={writing?.people} myId={me?.id} /></p>}
                  {item.payload.mediaIds.length > 0 && (
                    <p className="text-xs text-muted-foreground">{item.payload.mediaIds.length === 1 ? "1 attachment" : `${item.payload.mediaIds.length} attachments`}</p>
                  )}
                </MessageRow>
              );
            }
            const { message } = row;
            const platform = system?.(message);
            if (platform) return platform;
            const mine = isMine(message);
            return (
              <ThreadItem message={message} first={first} last={last} mine={mine} author={nameOf(message)} myId={me?.id} above={quote(message)}
                          canEdit={!!edit?.can(message)} save={edit ? (body) => edit.save(message, body) : undefined}
                          react={react && ((emoji, add) => react(message, emoji, add))}
                          onReply={writing?.replies ? () => {
                            setReplyingTo(message);
                            // #1176: straight to writing; in the tap itself, so a phone opens its keyboard
                            document.querySelector<HTMLElement>("[data-composer]")?.focus();
                          } : undefined}
                          onDelete={remove?.can(message) ? () => undo.run(String(message.id), { action: "delete the message",
                            message: "Message deleted.", keepHidden: true, commit: () => remove.run(message),
                          }) : moderate?.can(message) ? () => setRemoving(message) : undefined}
                          deleteLabel={remove?.can(message) ? "Delete" : "Remove…"}
                          onReport={report && !mine ? () => setReporting(message) : undefined} />
            );
          }}
        </ChatMessages>
      )}
      {newer?.has && !loading && (
        <div className="flex justify-center py-2">
          <Button variant="outline" size="sm" busy={newer.loading} onClick={() => { if (!newer.loading) void newer.load(); }}>
            Show newer messages
          </Button>
        </div>
      )}
    </ChatView>
  );
}

/**
 * A2-24 (#1778): Report and Remove open from a menu item that's gone once the menu closes, so their dialogs give focus
 * back to the message: its toolbar's tab stop, else the button that opens its sheet (touch), else the row itself.
 */
function messageStop(id: unknown): HTMLElement | null {
  const row = document.getElementById(`message-${String(id)}`);
  if (!row) return null;
  const stops = [...row.querySelectorAll<HTMLElement>('[data-tool][tabindex="0"], [data-sheet-opener]')];
  const stop = stops.find((s) => s.getClientRects().length > 0) ?? stops[0];
  if (stop) return stop;
  if (!row.hasAttribute("tabindex")) row.setAttribute("tabindex", "-1");
  return row;
}

/** What a reply answers; a click jumps to it when it's loaded, and flashes it. Mine reads "You". */
function ReplyQuote({ reply, you, loaded, gone }: { reply: NonNullable<ThreadMessage["replyTo"]>; you: boolean; loaded: boolean; gone: boolean }) {
  const look = "block w-full truncate rounded-md border-l-2 border-muted-foreground/40 bg-muted/40 px-2 py-1 text-left text-xs text-muted-foreground";
  if (reply.beforeYouJoined) {                              // #1405: no author, no excerpt, nothing to jump to
    return (
      <p className={look}>
        <CornerUpLeftIcon aria-hidden="true" className="mr-1 inline size-3" />
        <span aria-hidden="true" className="italic">Original message from before you joined</span>
        <span className="sr-only">Reply to a message from before you joined</span>
      </p>
    );
  }
  if (gone) {                                               // DA-1: the hint lives in the reply, never as a row of its own
    return <p className={look}><CornerUpLeftIcon aria-hidden="true" className="mr-1 inline size-3" /><span className="italic">Original message deleted</span></p>;
  }
  const text = !reply.author && reply.body === undefined ? (
    // F483-1: a reply sent by id to an earlier message, until the server's copy carries its author and words
    <><CornerUpLeftIcon aria-hidden="true" className="mr-1 inline size-3" /><span className="italic">An earlier message</span></>
  ) : (
    <>
      <CornerUpLeftIcon aria-hidden="true" className="mr-1 inline size-3" />
      <bdi translate="no" className="font-medium">{you ? "You" : personName(reply.author)}</bdi>
      {": "}{plainText(reply.body, undefined)}
    </>
  );
  if (!loaded) return <p className={look} title="Older message, scroll up to find it">{text}</p>;   // not a dead button
  // A2-22 (#1778): the quoted message takes focus (PT-14's jump: centred, highlighted, no glide under reduced
  // motion), and a screen reader hears where it went
  const jump = () => {
    const target = document.getElementById(`message-${reply.id}`);
    // shared-patterns.md (the jump-target rule): gone since the quote was drawn, focus stays on the quote
    if (!target) { say("That message isn't available."); return; }
    jumpTo(target);
    const named = !!(reply.author?.displayName || reply.author?.login);      // a deleted account has neither
    say(you ? "Jumped to your message." : named ? `Jumped to ${personName(reply.author)}'s message.` : "Jumped to the message.");
  };
  return <button type="button" onClick={jump} className={`${look} hover:bg-muted`}>{text}</button>;
}

function ThreadItem({ message, first, last, mine, author, myId, above, canEdit, save, react, onReply, onDelete, deleteLabel, onReport }: {
  message: ThreadMessage; first: boolean; last: boolean; mine: boolean; author: string; myId?: string; above?: ReactNode;
  canEdit: boolean; save?: (body: string) => Promise<unknown>;
  react?: (emoji: string, add: boolean) => Promise<unknown>;
  onReply?: () => void; onDelete?: () => void; deleteLabel: string; onReport?: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);                  // null: not editing
  const [saving, setSaving] = useState(false);
  const emoji = useEmojiAutocomplete<HTMLTextAreaElement>(draft ?? "", setDraft);
  const busy = useRef(false);
  const text = message.body ? plainText(message.body, message.mentions) : undefined;

  // CK-1: an edit that ends (Cancel, Escape, a confirmed Save) gives focus back to this message's Edit button, or to
  // its row when the toolbar is hidden (phones, F1347-1: a button with no boxes can't take focus), never to the top
  // #470 CI: chosen once the row has rendered without the editor and without saving (the toolbar is back), not on a
  // timer that a slow machine can run first
  const refocus = useRef(false);
  function endEdit() {
    refocus.current = true;
    setDraft(null);
  }
  useEffect(() => {
    if (!refocus.current || draft !== null || saving) return;
    refocus.current = false;
    const row = document.getElementById(`message-${message.id}`);
    const editButton = row?.querySelector<HTMLElement>('[aria-label="Edit"]');
    if (editButton && editButton.getClientRects().length > 0) { editButton.focus(); return; }
    if (row) { row.tabIndex = -1; row.focus(); }
  }, [draft, saving, message.id]);

  // IV6-1 (#1384): Save stays pressable; an emptied message says so at the field (deleting is the menu's Delete)
  const [emptied, setEmptied] = useState(false);
  function commit() {
    const body = draft?.trim();
    if (!body) { setEmptied(true); return; }
    if (busy.current || !save) return;
    busy.current = true;
    setSaving(true);
    save(withTokens(body, message.mentions ?? []))
      .then(endEdit, (error: Error) => toast.error(unavailable(error, "Couldn't save your edit. Try again.")))
      .finally(() => { busy.current = false; setSaving(false); });
  }
  const toggle = react && ((emoji: string, add: boolean) => { react(emoji, add).catch((error: Error) => toast.error(unavailable(error, add ? "Couldn't add that reaction. Try again." : "Couldn't remove that reaction. Try again."))); });

  return (
    <BlockedContent authorId={message.author?.id} blocked={message.fromBlocked} kind="message" listItem>
      <MessageRow id={`message-${message.id}`} author={message.author} createdAt={message.createdAt} first={first} last={last} mine={mine} above={above}
                  actions={draft === null ? {
                    label: `Message from ${mine ? "you" : author}`, author,   // rtl-ok: the row's accessible label
                    react: toggle && { mine: message.myReactions, onToggle: toggle },
                    onReply,
                    onEdit: canEdit ? () => setDraft(text ?? "") : undefined,
                    copyText: text,
                    onDelete, deleteLabel,
                    onReport,
                  } : undefined}>
        {draft !== null ? (
          <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); commit(); }}>
            <div className="space-y-1">
              {/* E58-S04: the composer's keys; Enter saves, Shift+Enter is a new line, Esc cancels */}
              <Textarea {...emoji.fieldProps} aria-label="Edit your message" rows={2} autoFocus value={draft}
                        aria-invalid={emptied || undefined} aria-describedby={emptied ? `edit-${message.id}-error` : undefined}
                        onChange={(event) => { setDraft(event.target.value); setEmptied(false); }}
                        onKeyDown={(event) => { if (!emoji.onKeyDown(event)) messageKeys(event, { onEnter: commit, onEscape: endEdit }); }} />
              {emoji.list}
              {emptied && <p id={`edit-${message.id}-error`} className="text-xs font-medium text-destructive-ink">Write something, or delete the message instead.</p>}
            </div>
            <div className="flex gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={endEdit}>Cancel</Button>
              {/* CK-4 (FC2-5): aria-disabled while saving, so focus stays on Save; commit ignores presses meanwhile */}
              <Button type="submit" size="sm" busy={saving}>Save</Button>
            </div>
          </form>
        ) : (
          <div className="space-y-1">
            {message.body && (
              <p dir="auto" className="break-words whitespace-pre-wrap">
                <MessageText body={message.body} mentions={message.mentions} myId={myId} />
                {message.editedAt && <EditedMark at={message.editedAt} />}
              </p>
            )}
            {/* E62-S01: the compact gallery (20rem high, 400 px wide at most) */}
            {!!message.media?.length && <MediaGallery media={message.media} compact from={personName(message.author)} />}
          </div>
        )}
        {toggle && draft === null && <ReactionBar counts={message.reactionCounts} mine={message.myReactions} onToggle={toggle} addButton={false} />}
      </MessageRow>
    </BlockedContent>
  );
}
