import { ArrowLeftIcon, MessageSquareOffIcon } from "lucide-react";
import { useClearPushTag } from "@/shared/lib/useClearPushTag";
import { isolate, personName } from "@/shared/lib/bidi";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useBlock, useBlockedIds } from "@/features/profiles";
import { toastError } from "@/shared/ui/toastError";
import { conversationKeys } from "./keys";
import { forgetOpened, wasOpened } from "./openedHere";
import { Link, useParams } from "@/shared/navigation";
import { useMe } from "@/features/auth";
import { ChatThread } from "@/features/chat";
import { PushOffer } from "@/features/notifications";
import { ApiError } from "@/shared/api/errors";
import { useMediaQuery } from "@/shared/lib/useMediaQuery";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { useConversationTyping, flatten, useChangeDirectMessage, useConversation, useDirectMessages, useMarkConversationRead,
  useReactToDirectMessage, useSendDirectMessage } from "./api";
import { useMessageAccess } from "./messageAccess";
import { FriendButton } from "@/features/friends";
import { GroupPanel, LeaveGroupDialog } from "./GroupPanel";
import { conversationName, othersIn } from "./names";
import { AccountLabel } from "@/shared/ui/AccountLabel";
import { cn } from "@/shared/lib/utils";
import { busyUntilText, CustomStatus, presenceLabel, usePresence } from "@/features/presence";
import { ConversationAvatar } from "./ConversationAvatar";
import type { Conversation } from "./api";
import { Loading } from "@/shared/ui/Loading";
import { failedLoad } from "@/shared/ui/failedLoad";
import { NotFoundState } from "@/shared/ui/NotFoundState";
import { ErrorState } from "@/shared/ui/ErrorState";

/**
 * /messages/:id (E27-S02): one conversation. Older messages load on demand; a "New" divider marks where I had stopped
 * reading when I opened it; what's shown counts as read. Read-only when we can no longer message each other.
 * E58-S01: in the shared ChatView, full height, grouped by person with day separators; on phones without the tab bar.
 */
export function ConversationPage() {
  const { id = "" } = useParams();
  useClearPushTag(id ? `dm:${id}` : undefined);                // PN-1: the conversation's pushes go
  const conversationQuery = useConversation(id);
  const { data: conversation, error, isPending } = conversationQuery;
  const messages = useDirectMessages(id);
  const { data: me } = useMe();
  const besideList = useMediaQuery("(min-width: 48rem)");                 // md (TW-1, NB-2): the list is on screen too
  const send = useSendDirectMessage(id);
  const typing = useConversationTyping(id, me?.id);
  const change = useChangeDirectMessage(id);
  const { mutate: markRead } = useMarkConversationRead(id);
  const [stoppedAt, setStoppedAt] = useState<{ id: string; at: number | null } | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [sentHere, setSentHere] = useState(false);
  usePageTitle(conversationName(conversation, me?.id), "Messages");          // MG-2: a 404's title is NotFoundState's

  const list = flatten(messages.data);
  const react = useReactToDirectMessage(id);
  // FV-3 (#1741): the composer takes focus only when the person opened this conversation from here
  const openedHere = useMemo(() => wasOpened(id), [id]);
  useEffect(() => { forgetOpened(id); }, [id]);
  const blocked = useBlockedIds();
  // MD-3 (#1761): a 1:1 I can't write to and didn't block says why, in that setting's words (FRIENDS_ONLY, NO_SHARED_CLUB)
  const other = conversation && conversation.kind !== "GROUP" ? othersIn(conversation, me?.id)[0] : undefined;
  const access = useMessageAccess(other?.id, !!conversation && !conversation.canWrite && !blocked.has(other?.id ?? ""));
  // MD-1 (#1761): after Unblock, focus goes to the composer if it comes back, else to the note that replaces it
  const [unblocked, setUnblocked] = useState(false);
  const note = useRef<HTMLSpanElement>(null);
  const settled = !!conversation && !conversationQuery.isFetching;
  useEffect(() => {
    if (unblocked && settled && !conversation?.canWrite) note.current?.focus();
  }, [unblocked, settled, conversation?.canWrite]);

  // Where I had stopped, captured once per conversation before anything marks it read.
  useEffect(() => {
    if (conversation && stoppedAt?.id !== id) setStoppedAt({ id, at: conversation.lastReadMessageId ?? null });
  }, [conversation, id, stoppedAt?.id]);


  if (isPending) return <Loading label="Loading messages…"><Skeleton className="h-64 max-w-2xl" /></Loading>;
  if (error instanceof ApiError && error.status === 404) {
    // LS-1 (NX-3): gone, or never mine, reads as not available, with the way back
    return <NotFoundState pageTitle="Conversation isn't available" icon={MessageSquareOffIcon} title="This conversation isn't available."
                          action={<Link to="/messages" className={buttonVariants({ variant: "outline" })}>Back to Messages</Link>} />;
  }
  // IV2-2: anything but a 404 says it couldn't load, with Try again; so do its messages
  const failed = failedLoad([conversationQuery, messages], "this conversation");
  if (failed) return failed;
  // LS-1: no conversation and no error is still a failed load, said the one way
  if (!conversation) return <ErrorState what="this conversation" retrying={conversationQuery.isRefetching} onRetry={() => conversationQuery.refetch()} />;

  const stopped = stoppedAt?.id === id ? stoppedAt.at : undefined;
  const firstNewId = stopped === undefined ? undefined
    : list.find((m) => (m.id ?? 0) > (stopped ?? 0) && m.author?.id !== me?.id && !m.deleted && !m.system)?.id;

  const others = othersIn(conversation, me?.id);
  const name = conversationName(conversation, me?.id);
  const back = (
    <Link to="/messages" aria-label="All messages" className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "-ml-2 shrink-0 md:hidden")}><ArrowLeftIcon /></Link>
  );
  const group = conversation.kind === "GROUP";
  // DP-1 (#1739): a 1:1 with someone I blocked says so, with Unblock; archived or left ones keep the general note
  const blockedPerson = !group && !conversation.canWrite ? others.find((p) => blocked.has(p.id ?? "")) : undefined;
  // DM-2 (#1455, DB-10): the other person's account was deleted, as their summary says (deleted: true, #1226)
  const deletedAccount = !group && others.some((p) => (p as { deleted?: boolean }).deleted === true);
  // one h1 per screen (design review): beside the list, "Messages" is the h1 and this an h2; on its own, this is the h1
  const level = besideList ? 2 : 1;
  const Heading = level === 1 ? "h1" : "h2";
  const header = (
    <header className="flex min-h-11 items-center gap-2">
      {back}
      {group ? (
        <GroupPanel conversation={conversation} meId={me?.id} trigger={(open) => (
          // E58-S06: the stacked avatars and the name open the group panel. A2-38: the heading holds the button, never
          // the other way round; the button is named by the group's name, and the people line describes it
          <Heading className="flex min-w-0 flex-1">
          <button type="button" onClick={open} aria-haspopup="dialog" aria-label={name} aria-describedby="group-head-people group-head-hint"
                  className="group/head -my-1 flex min-w-0 flex-1 items-center gap-3 rounded-lg px-1 py-1 text-left outline-hidden hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring">
            {/* P1722-7 (PT-8b's exception): at large text on phones the header drops its avatar, so the chat keeps its height */}
            <span className="contents max-lg:large-text:hidden"><ConversationAvatar conversation={conversation} meId={me?.id} size={36} stack={28} ring="ring-card group-hover/head:ring-muted" /></span>
            <span className="min-w-0 flex-1">
              <span title={name} className="line-clamp-2 break-words text-base leading-tight font-semibold max-lg:large-text:line-clamp-3 lg:large-text:line-clamp-none">{name}</span>
              <span id="group-head-people" className="block truncate text-xs font-normal text-muted-foreground" title={conversation.description}>
                {others.length + 1} people{conversation.title && others.length > 0 ? ` · ${isolate(conversationName({ ...conversation, title: undefined }, me?.id))}` : ""}
                {conversation.description ? <> · <span dir="auto">{conversation.description}</span></> : ""}
              </span>
            </span>
            <span id="group-head-hint" className="sr-only">Opens the group's people.</span>
          </button>
          </Heading>
        )} />
      ) : (
        // E58-S06: a 1:1 shows only the other person, with their presence and status; the block opens their profile
        <PersonHeader person={others[0]} conversation={conversation} meId={me?.id} level={level} />
      )}
    </header>
  );
  // PF-1 (#1203): only I see this; their messages are collapsed and don't count as unread
  const withBanner = group && conversation.hasBlockedParticipant ? (
    <>
      {header}
      <div role="note" className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border bg-muted/50 px-3 py-2 text-sm">
        <p className="min-w-0 flex-1">Someone you blocked is in this group. They can still see what you write here.</p>
        <Button variant="outline" size="sm" onClick={() => setLeaving(true)}>Leave group</Button>
      </div>
      <LeaveGroupDialog open={leaving} onClose={() => setLeaving(false)} conversationId={id} meId={me?.id} />
    </>
  ) : header;

  const mine = (m: { author?: { id?: string } }) => !!me?.id && m.author?.id === me.id;
  const people = conversation.people ?? [];
  // PU-1: after I send here, or when I open it with something new; once per account and device
  const firstName = (others[0]?.displayName || others[0]?.login || "").split(/\s+/)[0];
  const offer = (
    <PushOffer moment="messages" when={sentHere || firstNewId !== undefined}
               text={group || !firstName ? "Get a notification when someone here replies?" : `Get a notification when ${isolate(firstName)} replies?`} />
  );
  const busyLine = !group && others[0]?.id ? <BusyLine personId={others[0].id} name={firstName} /> : null;

  return (
    // One thread per conversation (#951): its draft, reply and unsent messages are its own, never the next one's
    <ChatThread key={id} label={`Conversation: ${isolate(name)}`} hideTabsOnPhone header={withBanner}
                // #1223: DMs and groups were silent for screen readers
                announceWhere={group ? `in ${name}` : `from ${name}`}   // rtl-ok: announceWhere, a live region
                // #1084 (LU-9): read only once seen, at the bottom of a visible tab; never behind the pill
                onSeen={markRead}
                me={me ?? undefined} messages={list.map((m) => ({ ...m, mentions: m.mentions ?? people }))} resetKey={id} firstNewId={firstNewId}
                older={{ has: !!messages.hasNextPage, loading: messages.isFetchingNextPage, load: messages.fetchNextPage }}
                // E27-S03: who joined, left, was removed, or renamed it
                system={(m) => m.system ? <li className="py-1 text-center text-xs text-muted-foreground italic">{m.body}</li> : null}
                write={conversation.canWrite ? {
                  replies: true, attachments: true, onTyping: typing.typed,
                  // #1212: only people I may mention (nobody across a block, either way), when the server says
                  people: conversation.kind === "GROUP"
                    ? people.filter((p) => p.id !== me?.id && (!conversation.mentionable || conversation.mentionable.includes(p.id ?? "")))
                    : undefined,
                  send: ({ body, mediaIds, replyTo }, clientNonce) => {
                    typing.stop();
                    // errors: the thread shows "Not sent" with Retry
                    return send.mutateAsync({ body, mediaIds, clientNonce, replyToId: replyTo?.id }).then((sent) => { setSentHere(true); return sent; });
                  },
                } : { note: (
                  <span ref={note} tabIndex={-1} className="outline-hidden">
                    {deletedAccount ? "This account was deleted."
                      : blockedPerson ? <BlockedNote person={blockedPerson} conversationId={id} onUnblocked={() => setUnblocked(true)} />
                      : other?.id && whyNot(access.data?.reason, personName(other))
                        ? <>{whyNot(access.data?.reason, personName(other))}{" "}<FriendButton userId={other.id} name={personName(other)} inList /></>
                        : "You can't send messages here any more. You can still read the conversation and remove your own messages."}
                  </span>
                ) }}
                typing={{ names: typing.names }}
                // F345-12: only above a composer someone can write in (never blocked, archived or read-only)
                aboveComposer={conversation.canWrite ? <>{busyLine}{offer}</> : undefined}
                // errors: the thread toasts them and keeps the edit open
                edit={{ can: (m) => mine(m) && !!conversation.canWrite, save: (m, body) => change.mutateAsync({ messageId: m.id ?? 0, body }) }}
                // errors: the thread toasts them
                react={(m, emoji, add) => react.mutateAsync({ messageId: m.id ?? 0, emoji, add })}
                // errors: Undo brings it back with the error
                remove={{ can: mine, run: (m) => change.mutateAsync({ messageId: m.id ?? 0 }) }}
                report="DIRECT_MESSAGE"
                loading={messages.isPending}
                focusComposer={(openedHere || unblocked) && !!conversation.canWrite}
                empty="No messages yet. Say hi." />
  );
}

/** MD-3 (#1761, failure-copy FRIENDS_ONLY, NO_SHARED_CLUB): their messaging setting, in its own words. */
function whyNot(reason: string | null | undefined, name: string): string | null {
  if (reason === "FRIENDS_ONLY") return `${isolate(name)} only gets messages from friends.`;
  if (reason === "NO_SHARED_CLUB") return `${isolate(name)} only gets messages from friends and people in their clubs.`;
  return null;
}

/** DP-1 (#1739): why I can't write to someone I blocked, and the way back. Unblocking reopens the conversation. */
function BlockedNote({ person, conversationId, onUnblocked }: { person: NonNullable<Conversation["people"]>[number]; conversationId: string; onUnblocked: () => void }) {
  const unblock = useBlock();
  const queryClient = useQueryClient();
  return (
    <>
      You blocked {isolate(personName(person))}. They can't message you or add you to groups.{" "}
      <Button variant="outline" size="sm" className="ml-1 align-baseline" busy={unblock.isPending}
              onClick={() => unblock.mutate({ userId: person.id ?? "", block: false }, {
                onSuccess: () => {
                  onUnblocked();
                  void queryClient.invalidateQueries({ queryKey: conversationKeys.one(conversationId) });
                  // MD-2 (#1761): the earlier messages the server collapsed (fromBlocked) come back as they are
                  void queryClient.invalidateQueries({ queryKey: conversationKeys.messages(conversationId) });
                  void queryClient.invalidateQueries({ queryKey: conversationKeys.canMessage(person.id ?? "") });
                },
                onError: (error) => toastError(error, "unblock them"),
              })}>
        Unblock
      </Button>
    </>
  );
}

/** A 1:1's header: their 36 px avatar with presence, their name and label, and their status line; all of it a link. */
function PersonHeader({ person, conversation, meId, level }: { person?: NonNullable<Conversation["people"]>[number]; conversation: Conversation; meId?: string; level: number }) {
  const { data: presence } = usePresence([person?.id]);
  const theirs = person?.id ? presence?.get(person.id) : undefined;
  const name = personName(person);
  const body = (
    <>
      <span className="contents max-lg:large-text:hidden"><ConversationAvatar conversation={conversation} meId={meId} presence={presence} size={36} /></span>
      <span className="min-w-0 flex-1">
        <span role="heading" aria-level={level} title={name} className="line-clamp-2 break-words text-base leading-tight font-semibold max-lg:large-text:line-clamp-3 lg:large-text:line-clamp-none">{name}<AccountLabel label={person?.label} className="max-lg:large-text:hidden" /></span>
        <span className="block truncate text-xs text-muted-foreground">
          {/* LT-12 (#1723): at large text on phones the label sits here, where the clamped name can't hide it */}
          <AccountLabel label={person?.label} className="mr-1 hidden max-lg:large-text:inline" />
          {person?.label && <span className="sr-only hidden max-lg:large-text:inline">, </span>}{/* P1723-2: "Guest, Offline" */}
          {theirs?.text || theirs?.emoji ? <CustomStatus presence={theirs} className="text-xs" /> : presenceLabel(theirs)}
        </span>
      </span>
    </>
  );
  const look = "-my-1 flex min-w-0 flex-1 items-center gap-3 rounded-lg px-1 py-1 outline-hidden";
  return person?.login
    ? <Link to={`/u/${person.login}`} className={cn(look, "hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring")}>{body}</Link>
    : <div className={look}>{body}</div>;
}

/**
 * FC-10 (#1190, U-177 A): in a 1:1 with someone Busy whose end I may see, the message arrives but their notifications
 * wait. The server sends the end only to people allowed to see their status, never with Invisible or Show my status
 * off, so without it there's no line.
 */
function BusyLine({ personId, name }: { personId: string; name: string }) {
  const { data: presence } = usePresence([personId]);
  const theirs = presence?.get(personId);
  if (theirs?.state !== "BUSY" || !theirs.busyUntil || !name) return null;   // no end, or no name: no line
  return (
    <p className="px-1 pb-1 text-xs text-muted-foreground">
      {isolate(name)} is Busy {busyUntilText(theirs)}. Your message arrives, but their notifications wait until then.
    </p>
  );
}
