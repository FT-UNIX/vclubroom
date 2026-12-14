import { createContext, Fragment, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { readPerson, writePerson } from "@/shared/lib/personStorage";
import { usePlayAnimatedEmoji } from "@/shared/lib/playAnimatedEmoji";
import { cn } from "@/shared/lib/utils";

/** A custom emoji (E39-S02), as the screens that show text and reactions need it. */
export type CustomEmojiItem = { id: string; name: string; url: string; posterUrl?: string; animated?: boolean };

/**
 * The custom emoji of where you are (a club's, or the Community's), given by the page around the content. Shared
 * components read it to draw :name: as the image; report renders the Report action of an emoji's card.
 */
export type CustomEmojiSet = {
  key: string; label: string; iconUrl?: string; items: CustomEmojiItem[]; report?: (item: CustomEmojiItem) => ReactNode;
};

/**
 * What this person picked lately in a set's place (any emoji), newest first, kept in this browser. One key per person
 * holding every set (SD-3, #1188), so the stored keys never list the clubs someone is in, and logging out wipes it.
 */
function allRecent(): Record<string, unknown> {
  try {
    const value = JSON.parse(readPerson("local", "recent-emoji") ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

export function recentEmoji(setKey: string): string[] {
  const value = allRecent()[setKey];
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

export function rememberEmoji(setKey: string, emoji: string) {
  const next = [emoji, ...recentEmoji(setKey).filter((e) => e !== emoji)].slice(0, 12);
  writePerson("local", "recent-emoji", JSON.stringify({ ...allRecent(), [setKey]: next }));
}

const Context = createContext<CustomEmojiSet | null>(null);

export function CustomEmojiContext({ value, children }: { value: CustomEmojiSet | null; children: ReactNode }) {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useCustomEmoji(): CustomEmojiSet | null {
  return useContext(Context);
}

/** ":name:" in text and reactions. */
export const EMOJI_TOKEN = /:([a-z0-9_]{2,32}):/g;

/**
 * ":party_parrot:", the token a custom emoji travels as. Its name is ASCII by rule, and the token is a value the app
 * sends and compares, so it's never isolated (PT-8: isolate() is for display only; a name like "100" would break).
 */
export function emojiToken(name: string | null | undefined): string {
  return `:${name ?? ""}:`;
}

export function isEmojiToken(value: string): boolean {
  return /^:[a-z0-9_]{2,32}:$/.test(value);
}

/** The image only: still (the poster) unless animation plays, or while hovered or focused. Name as alt and title. */
export function EmojiGlyph({ item, className }: { item: CustomEmojiItem; className?: string }) {
  const play = usePlayAnimatedEmoji();
  const [active, setActive] = useState(false);
  const still = item.animated && item.posterUrl && !play && !active;
  return (
    <img src={still ? item.posterUrl : item.url} alt={emojiToken(item.name)} title={emojiToken(item.name)} loading="lazy" draggable={false}
         className={cn("inline-block size-5 object-cover align-text-bottom", className)}
         onMouseEnter={() => setActive(true)} onMouseLeave={() => setActive(false)} onFocus={() => setActive(true)} onBlur={() => setActive(false)} />
  );
}

/** An emoji in text: the image as a button that opens its card (bigger image, :name:, the set, Report). */
function InlineEmoji({ item, set }: { item: CustomEmojiItem; set: CustomEmojiSet }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [open]);
  return (
    <span ref={box} className="relative inline-block">
      <button type="button" aria-expanded={open} aria-haspopup="dialog" aria-label={emojiToken(item.name)} onClick={() => setOpen((o) => !o)}
              className="rounded align-text-bottom outline-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring">
        <EmojiGlyph item={item} />
      </button>
      {open && (
        <span role="dialog" aria-label={emojiToken(item.name)}
              className="absolute bottom-full left-0 z-50 mb-1 flex w-56 items-center gap-3 rounded-xl border bg-popover p-3 text-sm whitespace-normal shadow-lg">
          <EmojiGlyph item={item} className="size-12 shrink-0" />
          <span className="min-w-0 flex-1 space-y-1">
            <span className="block truncate font-mono">:{item.name}:</span>
            <span className="block truncate text-xs text-muted-foreground">From {set.label}</span>
            {set.report?.(item)}
          </span>
        </span>
      )}
    </span>
  );
}

/** Text with the set's :name: drawn as images; unknown names (or a removed emoji) stay as text. */
export function EmojiText({ children }: { children: string }) {
  const set = useCustomEmoji();
  if (!set || set.items.length === 0 || !children.includes(":")) return <>{children}</>;
  const parts = children.split(EMOJI_TOKEN);                 // even: text, odd: a name
  return (
    <>
      {parts.map((part, i) => {
        if (i % 2 === 0) return <Fragment key={i}>{part}</Fragment>;
        const item = set.items.find((e) => e.name === part);
        return item ? <InlineEmoji key={i} item={item} set={set} /> : <Fragment key={i}>:{part}:</Fragment>;
      })}
    </>
  );
}
