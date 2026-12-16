import { MessageCircleIcon, MessagesSquareIcon, SearchIcon } from "lucide-react";
import { SEARCH_FIELD } from "@/shared/ui/input";
import { CURRENT_ROW } from "@/shared/ui/currentMark";
import { markOpened } from "./openedHere";
import { useState } from "react";
import { Link, Outlet, useParams } from "@/shared/navigation";
import { useMe } from "@/features/auth";
import { usePresence } from "@/features/presence";
import { FILL, plainText, useChatLayout } from "@/shared/chat";
import { formatDateTime, formatListTime } from "@/shared/lib/dates";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { cn } from "@/shared/lib/utils";
import { Button, buttonVariants } from "@/shared/ui/button";
import { CountBadge } from "@/shared/ui/CountBadge";
import { EmptyState } from "@/shared/ui/EmptyState";
import { ErrorState } from "@/shared/ui/ErrorState";
import { Skeleton } from "@/shared/ui/skeleton";
import { type Conversation, type DirectMessage, useConversations } from "./api";
import { GroupInvites } from "./GroupInvites";
import { ConversationAvatar } from "./ConversationAvatar";
import { conversationName, othersIn } from "./names";
import { NewMessageButton } from "./NewMessageButton";
import { PeopleButton } from "./PeopleButton";
import { Loading } from "@/shared/ui/Loading";

/**
 * The list's last line: the text, or what was sent ("Sent 3 photos"), with "You: " when it's mine (E38-S02 review), and
 * in a group who said it, "Dave: …" (E58-S06).
 */
export function preview(message: DirectMessage, myId: string | undefined, group = false): string {
  const { who, text } = previewParts(message, myId, group);
  return who ? `${who}: ${text}` : text;
}

/**
 * The last line's parts: who ("You", or in a group the sender's first name) and the text, so the list can isolate the
 * text (36-3, #1847): an Arabic message after "Dave:" keeps its own direction and doesn't pull the colon across.
 */
export function previewParts(message: DirectMessage, myId: string | undefined, group = false): { who: string | null; mine: boolean; text: string } {
  const mine = !!myId && message.author?.id === myId;
  let text = plainText(message.body, message.mentions);
  if (!text) {
    const media = message.media ?? [];
    const kinds = new Set(media.map((m) => m.kind));
    const n = media.length;
    const what = kinds.size !== 1 ? (n === 1 ? "an attachment" : `${n} attachments`)
      : kinds.has("VIDEO") ? (n === 1 ? "a video" : `${n} videos`)
      : kinds.has("AUDIO") ? (n === 1 ? "an audio clip" : `${n} audio clips`)
      : n === 1 ? "a photo" : `${n} photos`;
    text = `Sent ${what}`;
  }
  if (mine) return { who: "You", mine, text };
  const who = (message.author?.displayName ?? message.author?.login ?? "").split(" ")[0];
  return { who: group && who ? who : null, mine, text };
}

/** 36-3 (#1847): {who}: <bdi>{text}</bdi>; a sender's name is isolated too (rtlNames). */
function LastLine({ message, myId, group }: { message: DirectMessage; myId: string | undefined; group: boolean }) {
  const { who, mine, text } = previewParts(message, myId, group);
  return <>{who && <>{mine ? who : <bdi>{who}</bdi>}: </>}<bdi>{text}</bdi></>;
}

/** Search shows from this many conversations up (E58-S06). */
const SEARCH_FROM = 8;

/**
 * /messages (E27-S02, E58-S06): from 768 px (TW-1), two panes, the list (320 px) and the open conversation, or "Pick a
 * conversation". Below that, two screens: the list, then a conversation on its own. The page doesn't scroll; the list
 * and the messages do.
 */
export function MessagesPage() {
  const { id } = useParams();
  useChatLayout();
  return (
    // TW-1 (#1758, TZ-1): two panes from md (768 px; rem, so large text keeps one pane longer)
    <div className={cn(FILL, "md:grid md:grid-cols-[20rem_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)] md:gap-4")}>
      <div className={cn("min-h-0 flex-col", id ? "hidden md:flex" : FILL)}>
        <ConversationList selectedId={id} />
      </div>
      <div className={cn("min-h-0 flex-col", id ? FILL : "hidden md:flex")}>
        <Outlet />
      </div>
    </div>
  );
}

/** The right pane with nothing open yet (laptops only). */
export function PickConversation() {
  return (
    <div className="flex flex-1 items-center justify-center rounded-xl border bg-card">
      <EmptyState icon={MessagesSquareIcon} title="Pick a conversation" description="Or start one with New message." />
    </div>
  );
}

function ConversationList({ selectedId }: { selectedId?: string }) {
  // VW-2 (#1758): with a conversation open, the conversation names the tab; the list's title is only a fallback
  usePageTitle("Messages", { fallback: !!selectedId });
  const { data, isPending, isError, refetch, isRefetching } = useConversations();
  const { data: me } = useMe();
  const [query, setQuery] = useState("");
  const conversations = Array.isArray(data) ? data : [];
  // presence for the 1:1s: the dot on their avatar
  const { data: presence } = usePresence(conversations.filter((c) => c.kind !== "GROUP").map((c) => othersIn(c, me?.id)[0]?.id));
  const q = query.trim().toLowerCase();
  const shown = q ? conversations.filter((c) => matches(c, q, me?.id)) : conversations;

  return (
    <section aria-labelledby="messages-title" className="-mx-4 flex min-h-0 flex-1 flex-col bg-card sm:mx-0 sm:rounded-xl sm:border">
      {/* PM-2: the h1, then People (phones, PM-3) and New message; a container, so People drops its label where the row
          is too narrow for it. With very large text the two buttons wrap under the title together rather than cut it */}
      <div className="@container flex shrink-0 flex-wrap items-center gap-2 px-4 pt-3 pb-2">
        <h1 id="messages-title" className="mr-auto text-lg font-semibold">Messages</h1>
        <div className="flex gap-2">
          <PeopleButton />
          <NewMessageButton />
        </div>
      </div>
      <GroupInvites />
      {conversations.length >= SEARCH_FROM && (
        <label className="mx-3 mb-2 flex h-9 shrink-0 items-center gap-2 rounded-lg border bg-background px-2.5 text-sm text-muted-foreground focus-within:border-ring focus-within:outline-2 focus-within:outline-solid focus-within:outline-ring">
          <SearchIcon aria-hidden="true" className="size-4" />
          <input type="search" {...SEARCH_FIELD} aria-label="Search conversations" placeholder="Search conversations" value={query} onChange={(e) => setQuery(e.target.value)}
                 className="min-w-0 flex-1 bg-transparent text-foreground outline-hidden placeholder:text-muted-foreground" />
        </label>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2">
        {isPending ? <Loading label="Loading messages…"><Skeleton className="mx-3 h-40" /></Loading> : isError && !data ? (
          <ErrorState what="your conversations" onRetry={refetch} retrying={isRefetching} />
        ) : conversations.length === 0 ? (
          // PM-6: a new account, no Chats label (there's no list); People in the header still works
          <div className="px-3"><EmptyState icon={MessageCircleIcon} title="No conversations yet"
                      description="Find friends in your clubs, then message them here."
                      action={<Link to="/people/discover" className={cn(buttonVariants({ variant: "outline" }), "pointer-coarse:h-11")}>Find people</Link>} /></div>
        ) : shown.length === 0 ? (
          // MS-2 (PT-18): an empty search offers the way out
          <div className="space-y-2 px-4 py-6 text-center text-sm text-muted-foreground">
            <p>No conversation matches “{query.trim()}”.</p>
            <Button variant="link" size="sm" className="h-auto px-0 pointer-coarse:px-0" onClick={() => setQuery("")}>Clear search</Button>
          </div>
        ) : (
          <>
          {/* PM-2: each block has its own label; this one starts the list */}
          <h2 id="chats-label" className="px-4 pt-1 pb-1.5 font-mono text-xs tracking-[0.06em] text-muted-foreground uppercase">Chats</h2>
          <ul aria-labelledby="chats-label" className="px-1.5">
            {shown.map((c) => {
              const name = conversationName(c, me?.id);
              const last = c.lastMessage;
              const unread = c.unread ?? 0;
              const selected = c.id === selectedId;
              return (
                <li key={c.id}>
                  <Link to={`/messages/${c.id}`} aria-current={selected ? "page" : undefined} onClick={() => markOpened(c.id)}   /* FV-3: a click or Enter */
                        className={cn("group/conv flex items-center gap-3 rounded-lg max-lg:large-text:flex-wrap px-2.5 py-2 outline-hidden hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring",
                                      selected && CURRENT_ROW)}>{/* UXW-41: the bar, not the hover fill */}
                    {/* one 54 px column (a group's pair), so every name starts on the same line (design review) */}
                    <span className="flex w-[54px] shrink-0">
                      <ConversationAvatar conversation={c} meId={me?.id} presence={presence} size={40}
                                          ring="ring-card group-hover/conv:ring-muted" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={cn("line-clamp-2 break-words large-text:line-clamp-3", unread > 0 ? "font-semibold text-foreground" : "font-medium")}>{name}</span>
                      <span className={cn("block truncate text-sm", unread > 0 ? "text-foreground" : "text-muted-foreground")}>
                        {last && !last.deleted ? <LastLine message={last} myId={me?.id} group={c.kind === "GROUP"} /> : "No messages yet"}
                      </span>
                    </span>
                    {/* P1722-6: at large text on phones the date and count go on their own line under the name */}
                    <span className="flex shrink-0 flex-col items-end gap-1 self-start pt-0.5 max-lg:large-text:basis-full max-lg:large-text:flex-row max-lg:large-text:items-center max-lg:large-text:pt-0 max-lg:large-text:pl-[calc(54px+0.75rem)]">
                      {c.lastMessageAt && (
                        <time suppressHydrationWarning dateTime={c.lastMessageAt} title={formatDateTime(c.lastMessageAt)}
                              className={cn("text-xs tabular-nums", unread > 0 ? "font-semibold text-foreground" : "text-muted-foreground")}>
                          {formatListTime(c.lastMessageAt)}
                        </time>
                      )}
                      <CountBadge count={unread} label={`${unread} unread`} />
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          </>
        )}
      </div>
    </section>
  );
}

/** By its title or anyone's name or login in it. */
function matches(c: Conversation, q: string, meId?: string) {
  return conversationName(c, meId).toLowerCase().includes(q)
    || othersIn(c, meId).some((p) => `${p.displayName ?? ""} ${p.login ?? ""}`.toLowerCase().includes(q));
}
