import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { cn } from "@/shared/lib/utils";
import { type CustomEmojiItem, EmojiGlyph, useCustomEmoji, emojiToken } from "./customEmoji";
import { useAnnounceCount } from "@/shared/lib/announce";

/**
 * ":" autocomplete for the place's custom emoji (E39-S03), like mentions: after ":" and 2 characters, up to 6 of the
 * set that match. Arrows move, Enter or Tab picks (never sends), Esc closes. Spread fieldProps on the field, call
 * onKeyDown first in the field's own key handler (true: it used the key), and render list under the field.
 */
export function useEmojiAutocomplete<T extends HTMLTextAreaElement | HTMLInputElement>(value: string, setValue: (next: string) => void) {
  const set = useCustomEmoji();
  const ref = useRef<T>(null);
  const listId = useId();
  const [query, setQuery] = useState<{ start: number; text: string } | null>(null);
  const [active, setActive] = useState(0);
  const enabled = !!set && set.items.length > 0;

  useEffect(() => {
    const field = ref.current;
    if (!enabled || !field || document.activeElement !== field) { setQuery(null); return; }
    const caret = field.selectionStart ?? value.length;
    const match = /(^|[\s([{]):([a-z0-9_]{2,32})$/.exec(value.slice(0, caret));
    setQuery(match ? { start: caret - match[2]!.length - 1, text: match[2]! } : null);
    setActive(0);
  }, [value, enabled]);

  const options: CustomEmojiItem[] = query && set
    ? set.items.filter((e) => e.name.includes(query.text))
      .sort((a, b) => Number(b.name.startsWith(query.text)) - Number(a.name.startsWith(query.text)) || a.name.localeCompare(b.name))
      .slice(0, 6)
    : [];
  const open = options.length > 0;
  useAnnounceCount(options.length);

  function pick(item: CustomEmojiItem) {
    if (!query) return;
    const before = value.slice(0, query.start) + `${emojiToken(item.name)} `;
    setValue(before + value.slice(query.start + 1 + query.text.length));
    setQuery(null);
    requestAnimationFrame(() => { ref.current?.focus(); ref.current?.setSelectionRange(before.length, before.length); });
  }

  function onKeyDown(event: KeyboardEvent): boolean {
    if (!open) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive((i) => (i + (event.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
      return true;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      pick(options[active]!);
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setQuery(null);
      return true;
    }
    return false;
  }

  const fieldProps = {
    ref,
    role: enabled ? "combobox" : undefined,
    "aria-autocomplete": enabled ? ("list" as const) : undefined,
    "aria-expanded": enabled ? open : undefined,
    "aria-controls": open ? listId : undefined,
    "aria-activedescendant": open ? `${listId}-${active}` : undefined,
    onBlur: () => setQuery(null),
  };

  const list = open ? (
    <ul id={listId} role="listbox" aria-label="Emoji"
        // PW-73 (#1074): capped, scrolling inside, so it never grows over the chat's header with the keyboard up
        className="max-h-[min(40vh,calc(var(--vv-height,100dvh)*0.4))] max-w-sm overflow-y-auto overscroll-contain rounded-md border bg-popover p-1 text-sm shadow-md">
      {options.map((item, i) => (
        <li key={item.id} id={`${listId}-${i}`} role="option" aria-selected={i === active}
            className={cn("flex cursor-pointer items-center gap-2 rounded px-2 py-1 pointer-coarse:min-h-11", i === active && "bg-accent")}
            onMouseDown={(event) => { event.preventDefault(); pick(item); }}>
          <EmojiGlyph item={item} className="size-8" />
          <span className="truncate font-mono">:{item.name}:</span>
        </li>
      ))}
    </ul>
  ) : null;

  return { fieldProps, onKeyDown, list };
}
