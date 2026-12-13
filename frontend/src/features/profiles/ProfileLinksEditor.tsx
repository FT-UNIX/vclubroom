import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { type ProfileLook, useProfileLook, useSaveProfileLook } from "./api";
import { hostOf, LinkIcon, type LinkStyle, ProfileLinks, withScheme } from "./ProfileLinks";
import { UNDO_MS } from "@/shared/ui/useUndoable";
import { toastError } from "@/shared/ui/toastError";

const MAX_LINKS = 5;
const STYLES: { value: LinkStyle; label: string }[] = [
  { value: "ICON_AND_LABEL", label: "Icon and label" }, { value: "ICONS", label: "Icons only" }, { value: "LABELS", label: "Labels only" },
];
type Link = NonNullable<ProfileLook["links"]>[number];

/**
 * Settings › Profile › Links (E42-S03): saved links are a locked list; one row at a time opens as a form (Enter saves,
 * Esc cancels); Remove is immediate with Undo. Every change saves the links on their own, with the banner and accent
 * as saved. "Show links on my profile as" has a live preview.
 */
export function ProfileLinksEditor({ userId }: { userId: string }) {
  const { data: look } = useProfileLook(userId);
  const save = useSaveProfileLook(userId);
  const links = look?.links ?? [];
  const style = look?.linkStyle ?? "ICON_AND_LABEL";
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const editButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const addButton = useRef<HTMLButtonElement>(null);
  const focusAfterSave = useRef<number | "new" | null>(null);

  useEffect(() => {          // back where they were once it's locked again: the row's Edit, or Add link (the new row's Edit at the limit)
    if (focusAfterSave.current !== null && editing === null) {
      const target = focusAfterSave.current === "new" ? addButton.current ?? editButtons.current[links.length - 1] : editButtons.current[focusAfterSave.current];
      target?.focus();
      focusAfterSave.current = null;
    }
  });

  function store(next: Link[], nextStyle: LinkStyle = style, onSaved?: () => void) {
    save.mutate({ bannerMediaId: look?.bannerMediaId, accent: look?.accent, links: next, linkStyle: nextStyle }, {
      onSuccess: () => onSaved?.(),
      onError: (e) => toastError(e, "save the link"),
    });
  }

  function remove(i: number) {
    const before = links;
    const label = links[i]?.label || hostOf(links[i]?.url);
    store(links.filter((_, j) => j !== i), style, () =>
      toast(`Removed ${label}.`, { duration: UNDO_MS, action: { label: "Undo", onClick: () => store(before) } }));
  }

  return (
    <section aria-labelledby="links-heading" className="max-w-lg space-y-3">
      <h2 id="links-heading" className="text-sm font-medium">Links</h2>
      {links.length === 0 && editing !== "new" && <p className="text-sm text-muted-foreground">No links yet.</p>}
      <ul aria-label="Your links" className="divide-y rounded-xl border empty:hidden">
        {links.map((link, i) => editing === i ? (
          <li key={`edit-${i}`} className="p-2">
            <LinkForm initial={link} saving={save.isPending} onCancel={() => { focusAfterSave.current = i; setEditing(null); }}
                      onSave={(changed) => store(links.map((l, j) => (j === i ? changed : l)), style,
                        () => { focusAfterSave.current = i; setEditing(null); })} />
          </li>
        ) : (
          <li key={link.url} className="flex items-center gap-2 px-3 py-2 text-sm">
            <LinkIcon url={link.url} />
            <span className="min-w-0 truncate font-medium">{link.label || hostOf(link.url)}</span>
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">{hostOf(link.url)}</span>
            <Button ref={(el) => { editButtons.current[i] = el; }} type="button" variant="ghost" size="icon" disabled={editing !== null}
                    aria-label={`Edit ${link.label || hostOf(link.url)}`} onClick={() => setEditing(i)}>
              <PencilIcon aria-hidden="true" />
            </Button>
            <Button type="button" variant="ghost" size="icon" disabled={editing !== null || save.isPending}
                    aria-label={`Remove ${link.label || hostOf(link.url)}`} onClick={() => remove(i)}>
              <Trash2Icon aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ul>
      {editing === "new" ? (
        <div className="rounded-xl border p-2">
          <LinkForm saving={save.isPending} onCancel={() => { focusAfterSave.current = "new"; setEditing(null); }}
                    onSave={(added) => store([...links, added], style, () => { focusAfterSave.current = "new"; setEditing(null); })} />
        </div>
      ) : links.length < MAX_LINKS && (
        <Button ref={addButton} type="button" variant="outline" size="sm" disabled={editing !== null} onClick={() => setEditing("new")}>
          <PlusIcon aria-hidden="true" /> Add link
        </Button>
      )}
      <fieldset className="space-y-2 pt-2">
        <legend className="text-sm font-medium">Show links on my profile as</legend>
        <div className="inline-flex rounded-lg border p-0.5">
          {STYLES.map((s) => (
            <button key={s.value} type="button" aria-pressed={style === s.value} disabled={save.isPending}
                    onClick={() => style !== s.value && store(links, s.value)}
                    className={cn("rounded-md px-3 py-1 text-sm pointer-coarse:min-h-11", style === s.value ? "bg-muted font-medium" : "text-muted-foreground")}>
              {s.label}
            </button>
          ))}
        </div>
        {links.length > 0 && (
          <div aria-label="Preview" role="group" className="rounded-lg border border-dashed p-3">
            <ProfileLinks links={links} style={style} />
          </div>
        )}
      </fieldset>
    </section>
  );
}

/** One link as a form row: Label and Address, Save and Cancel; Enter saves, Esc cancels. */
function LinkForm({ initial, saving, onSave, onCancel }: { initial?: Link; saving: boolean; onSave: (link: Link) => void; onCancel: () => void }) {
  const [label, setLabel] = useState(initial?.label ?? "");
  const [url, setUrl] = useState(initial?.url ?? "");
  return (
    <form noValidate className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => { e.preventDefault(); if (url.trim()) onSave({ label: label.trim() || undefined, url: withScheme(url) }); }}
          onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); onCancel(); } }}>
      <Input aria-label="Label" placeholder="Label (GitHub, website…)" maxLength={30} value={label} autoFocus
             className="w-40" onChange={(e) => setLabel(e.target.value)} />
      <Input aria-label="Address" type="url" placeholder="github.com/you" value={url} className="min-w-48 flex-1"
             onChange={(e) => setUrl(e.target.value)} />
      <Button type="submit" size="sm" disabled={!url.trim() || saving}>Save</Button>
      <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
    </form>
  );
}
