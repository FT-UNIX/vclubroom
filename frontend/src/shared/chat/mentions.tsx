import { type KeyboardEvent, useState } from "react";
import { AccountLabel, type AccountLabelValue } from "@/shared/ui/AccountLabel";
import { PersonLink } from "@/shared/ui/PersonLink";
import { cn } from "@/shared/lib/utils";
import { LinkedText } from "@/shared/ui/LinkedText";
import { useAnnounceCount } from "@/shared/lib/announce";

/** E38-S03: a mention travels as <@user-id>, so it always shows the person's current name. */
const TOKEN = /<@([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>/g;

export type Mentionable = { id?: string; login?: string; displayName?: string; label?: AccountLabelValue };

/** The text with each mention as "@login" (previews, the reply bar). */
export function plainText(body: string | undefined, people: Mentionable[] | undefined): string {
  return (body ?? "").replace(TOKEN, (_, id: string) => `@${people?.find((p) => p.id === id)?.login ?? "someone"}`);
}

/** Each "@login" of these people (still in the text) as a token: for sending, and for saving an edit. */
export function withTokens(text: string, people: Mentionable[]): string {
  return people.reduce((out, p) => !p.login || !p.id ? out
    : out.replace(new RegExp(`(^|\\s)@${p.login.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[\\s.,!?;:])`, "g"), `$1<@${p.id}>`), text);
}

/**
 * A message's text: mentions highlighted and linked to profiles (mine stand out more), links, and the place's own
 * emoji. E58-S05: the one renderer for all three chats; a mention shows just "@dave", without the account label
 * (that's for the header and hover cards: findings S3).
 */
export function MessageText({ body, mentions, myId }: { body: string; mentions?: Mentionable[]; myId?: string }) {
  const parts = body.split(TOKEN);                     // even: text, odd: a user id
  return (
    <>
      {parts.map((part, i) => {
        if (i % 2 === 0) return part && <LinkedText key={i}>{part}</LinkedText>;
        const who = mentions?.find((p) => p.id === part);
        // The link role (AA in both themes; mentions are links to profiles): mine stronger (design review).
        const look = cn("rounded px-0.5 text-link", part === myId ? "bg-link/20 font-semibold" : "bg-link/10 font-medium");
        return who
          ? <PersonLink key={i} login={who.login} name={who.displayName ?? who.login} className={look}
                        description={part === myId ? "mentions you" : who.displayName ?? who.login}>@{who.login}</PersonLink>
          : <span key={i} className={look}>@someone</span>;
      })}
    </>
  );
}

/** The word being typed after "@" just before the caret, if any. */
function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const match = /(^|\s)@([\p{L}\p{N}._-]*)$/u.exec(text.slice(0, caret));
  return match ? { start: caret - match[2]!.length - 1, query: match[2]! } : null;
}

/**
 * Suggestions after "@" from the group's people (display name and @login; matching on those only, never a hidden 42
 * login). Picking writes "@login " into the text; toTokens() turns picked names into tokens when sending.
 */
export function useMentionPicker(people: Mentionable[]) {
  const [open, setOpen] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const [picked, setPicked] = useState<Record<string, string>>({});   // login → id

  const q = open?.query.toLowerCase() ?? "";
  const options = open ? people.filter((p) => p.login?.toLowerCase().startsWith(q)
    || (p.displayName ?? "").toLowerCase().split(/\s+/).some((word) => word.startsWith(q))).slice(0, 6) : [];
  useAnnounceCount(options.length);

  /** Call on every change with the new text and caret. */
  function changed(text: string, caret: number) {
    const found = people.length ? mentionQuery(text, caret) : null;
    setOpen(found);
    setActive(0);
  }

  /** The new text and caret after picking someone. */
  function pick(text: string, who: Mentionable): { text: string; caret: number } {
    if (!open || !who.login || !who.id) return { text, caret: text.length };
    const before = text.slice(0, open.start) + `@${who.login} `;
    setPicked((all) => ({ ...all, [who.login!]: who.id! }));
    setOpen(null);
    return { text: before + text.slice(open.start + 1 + open.query.length), caret: before.length };
  }

  /** Handles arrows, Enter/Tab and Escape while suggestions show; true when it used the key. */
  function keyDown(event: KeyboardEvent, text: string, apply: (next: { text: string; caret: number }) => void): boolean {
    if (!open || options.length === 0) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive((i) => (i + (event.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
      return true;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      apply(pick(text, options[active]!));
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(null);
      return true;
    }
    return false;
  }

  /** The text to send: each picked "@login" (still in the text) as a token. */
  function toTokens(text: string): string {
    return withTokens(text, Object.entries(picked).map(([login, id]) => ({ login, id })));
  }

  function reset() {
    setPicked({});
    setOpen(null);
  }

  return { options, active, open: !!open && options.length > 0, changed, pick, keyDown, toTokens, reset };
}

/** The suggestion list under the composer (a listbox the textarea controls). */
export function MentionOptions({ options, active, onPick }: { options: Mentionable[]; active: number; onPick: (who: Mentionable) => void }) {
  return (
    <ul id="mention-options" role="listbox" aria-label="People to mention"
        // PW-73 (#1074): capped, scrolling inside, so it never grows over the chat's header with the keyboard up
        className="max-h-[min(40vh,calc(var(--vv-height,100dvh)*0.4))] max-w-sm overflow-y-auto overscroll-contain rounded-md border bg-popover p-1 text-sm shadow-md">
      {options.map((p, i) => (
        <li key={p.id} id={`mention-${p.id}`} role="option" aria-selected={i === active}
            className={cn("flex cursor-pointer items-baseline gap-2 rounded px-2 py-1.5 pointer-coarse:min-h-11 pointer-coarse:items-center large-text:flex-col large-text:items-start large-text:gap-0", i === active && "bg-accent")}
            onMouseDown={(event) => { event.preventDefault(); onPick(p); }}>
          <span className="line-clamp-2 break-words font-medium">{p.displayName ?? p.login}<AccountLabel label={p.label} /></span>
          <span className="truncate text-xs text-muted-foreground large-text:max-w-full">@{p.login}</span>{/* L-3: under the name at large text */}
        </li>
      ))}
    </ul>
  );
}
