import { ShieldXIcon, Trash2Icon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { useBlocks } from "@/features/profiles";
import { ReportButton } from "@/features/reports";
import { formatTime } from "@/shared/lib/dates";
import { useTopic } from "@/shared/realtime/RealtimeProvider";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { PersonLink } from "@/shared/ui/PersonLink";
import { Skeleton } from "@/shared/ui/skeleton";
import { EmojiText } from "@/shared/ui/customEmoji";
import { useUndoable } from "@/shared/ui/useUndoable";
import {
  MAX_MESSAGE_LENGTH, type RoomMessage, type Topic, useCommunityModeration, useDeleteRoomMessage, useRemoveRoomMessage, useRoomHistory,
  useSendRoomMessage,
} from "./api";
import { useEmojiAutocomplete } from "@/shared/ui/emojiAutocomplete";
import { cn } from "@/shared/lib/utils";
import { STICKY_COMPOSER } from "@/shared/ui/stickyComposer";

/**
 * A topic's live room (E32-S02): its history, then new messages as they arrive, and a line to write in. Messages by
 * people I blocked are hidden here; the server leaves them out of the history both ways.
 */
export function CommunityRoom({ topic }: { topic: Topic }) {
  const slug = topic.slug ?? "";
  const { data: me } = useMe();
  const { data: blocks } = useBlocks();
  const blocked = useMemo(() => new Set((blocks ?? []).map((b) => b.person?.id)), [blocks]);
  const { data, isPending, fetchNextPage, hasNextPage, isFetchingNextPage } = useRoomHistory(slug);
  const [live, setLive] = useState<RoomMessage[]>([]);
  const send = useSendRoomMessage(slug);
  const remove = useDeleteRoomMessage();
  const undo = useUndoable();                                   // E57-S03: your own message goes at once, with Undo
  const moderate = useRemoveRoomMessage();
  const { data: moderation } = useCommunityModeration();
  const [text, setText] = useState("");
  const emoji = useEmojiAutocomplete<HTMLInputElement>(text, setText);        // E39-S03
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => { setLive([]); }, [slug]);               // a new room starts from its own history

  useTopic<RoomMessage>(topic.id ? `/topic/community/${topic.id}/messages` : null, (envelope) => {
    const message = envelope.payload;
    setLive((current) => envelope.type === "message.deleted"
      ? [...current.filter((m) => m.id !== message.id), message]
      : current.some((m) => m.id === message.id) ? current : [...current, message]);
  });

  // History pages come newest page first; each page is oldest first. Live messages replace their history copies.
  const messages = useMemo(() => {
    const byId = new Map<number, RoomMessage>();
    [...(data?.pages ?? [])].reverse().forEach((page) => page?.items?.forEach((m) => byId.set(m.id ?? 0, m)));
    live.forEach((m) => byId.set(m.id ?? 0, { ...byId.get(m.id ?? 0), ...m }));
    return [...byId.values()].sort((a, b) => (a.id ?? 0) - (b.id ?? 0)).filter((m) => !blocked.has(m.author?.id));
  }, [data, live, blocked]);

  // A block body: browsers where scrollIntoView returns a promise would hand React that promise as the cleanup.
  useEffect(() => { bottom.current?.scrollIntoView?.({ block: "nearest" }); }, [messages.length]);

  function submit() {
    const body = text.trim();
    if (!body) return;
    send.mutate(body, {
      onSuccess: (message) => { setText(""); setLive((current) => current.some((m) => m.id === message.id) ? current : [...current, message]); },
      onError: (e) => toast.error(e.message),
    });
  }

  return (
    <div className="flex flex-col rounded-xl border sm:h-[60vh] sm:min-h-80">
      <div className="max-h-[50svh] min-h-60 flex-1 space-y-1 overflow-y-auto p-3 sm:max-h-none" aria-live="polite" aria-label={`${topic.name} room`} role="log">
        {hasNextPage && (
          <Button variant="ghost" size="sm" onClick={() => fetchNextPage()} disabled={isFetchingNextPage}>
            {isFetchingNextPage ? "Loading…" : "Older messages"}
          </Button>
        )}
        {isPending ? <Skeleton className="h-24" /> : messages.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">No messages yet. Say hi to everyone in {topic.name}!</p>
        ) : messages.filter((m) => !undo.isHidden(String(m.id))).map((m) => (
          <div key={m.id} className="group flex items-start gap-2 text-sm">
            <time dateTime={m.createdAt} className="w-11 shrink-0 pt-0.5 text-xs text-muted-foreground tabular-nums">
              {m.createdAt ? formatTime(m.createdAt) : ""}
            </time>
            <div className="min-w-0 flex-1 break-words">
              {m.deleted ? (
                <span className="text-muted-foreground italic">{m.hidden ? "Removed by a moderator." : "This message was deleted."}</span>
              ) : (
                <>
                  <PersonLink login={m.author?.login} name={m.author?.displayName ?? m.author?.login} className="mr-1.5 font-medium" />
                  <span className="whitespace-pre-wrap"><EmojiText>{m.body ?? ""}</EmojiText></span>
                </>
              )}
            </div>
            {!m.deleted && m.author?.id === me?.id && (
              <Button variant="ghost" size="icon" aria-label="Delete message" className="size-6 opacity-60 group-hover:opacity-100"
                      onClick={() => undo.run(String(m.id), {
                        message: "Message deleted.", keepHidden: true, commit: () => remove.mutateAsync(m.id ?? 0),
                      })}>
                <Trash2Icon aria-hidden="true" className="size-3.5" />
              </Button>
            )}
            {!m.deleted && m.author?.id !== me?.id && (
              <span className="flex opacity-60 group-hover:opacity-100">
                <ReportButton targetType="ROOM_MESSAGE" targetId={String(m.id)} variant="icon" />
                {moderation?.moderator && (
                  <Button variant="ghost" size="icon" aria-label="Remove message as moderator" className="size-6"
                          onClick={() => moderate.mutate(m.id ?? 0, { onError: (e) => toast.error(e.message) })}>
                    <ShieldXIcon aria-hidden="true" className="size-3.5" />
                  </Button>
                )}
              </span>
            )}
          </div>
        ))}
        <div ref={bottom} />
      </div>
      <div className={cn(STICKY_COMPOSER, "rounded-b-xl")}>
      {emoji.list && <div className="border-t px-2 pt-2">{emoji.list}</div>}
      <form className="flex gap-2 border-t p-2" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Input {...emoji.fieldProps} onKeyDown={(event) => { emoji.onKeyDown(event); }} aria-label={`Message ${topic.name}`} placeholder={`Message ${topic.name}…`} value={text} maxLength={MAX_MESSAGE_LENGTH}
               onChange={(e) => setText(e.target.value)} />
        <Button type="submit" disabled={!text.trim() || send.isPending}>Send</Button>
      </form>
      </div>
    </div>
  );
}
