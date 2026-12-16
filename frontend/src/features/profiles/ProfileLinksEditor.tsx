import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useUnsaved } from "@/shared/lib/unsaved";
import { useFieldFailures } from "@/shared/ui/fieldFailures";
import { isolate } from "@/shared/lib/bidi";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useInstantSave } from "@/shared/ui/instantSave";
import { RadioGroup, RadioOption } from "@/shared/ui/radio-group";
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
  const styleSave = useInstantSave("Show links on my profile as");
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

  // #1704: a link the server refuses is said at the open link's field (TO REVIEW: the words)
  const failures = useFieldFailures({
    words: { label: { tooLong: "Use 30 characters or fewer." }, url: { invalid: "Use a web address, like github.com/you." } },
    codes: {
      PROFILE_LINK_INVALID: ["url", "Use a web address, like github.com/you."],
      PROFILE_LINK_LABEL_TOO_LONG: ["label", "Use 30 characters or fewer."],
    },
    ids: { label: "profile-link-label", url: "profile-link-url" },
  });

  function store(next: Link[], nextStyle: LinkStyle = style, onSaved?: () => void) {
    save.mutate({ bannerMediaId: look?.bannerMediaId, accent: look?.accent, links: next, linkStyle: nextStyle }, {
      onSuccess: () => onSaved?.(),
      onError: (e) => { if (editing === null || !failures.show(e)) toastError(e, "save the link"); },
    });
  }

  function remove(i: number) {
    const before = links;
    const label = links[i]?.label || hostOf(links[i]?.url);
    store(links.filter((_, j) => j !== i), style, () =>
      toast(`${isolate(label)} removed.`,   // TO-5 (#1586)
            { duration: UNDO_MS, action: { label: "Undo", onClick: () => store(before) } }));
  }

  return (
    <section aria-labelledby="links-heading" className="max-w-lg space-y-3">
      <h2 id="links-heading" className="text-sm font-medium">Links</h2>
      {links.length === 0 && editing !== "new" && <p className="text-sm text-muted-foreground">No links yet.</p>}
      <ul aria-label="Your links" className="divide-y rounded-xl border empty:hidden">
        {links.map((link, i) => editing === i ? (
          <li key={`edit-${i}`} className="p-2">
            <LinkForm initial={link} saving={save.isPending} errors={failures.errors} onEdited={failures.clear} onCancel={() => { focusAfterSave.current = i; setEditing(null); }}
                      onSave={(changed) => store(links.map((l, j) => (j === i ? changed : l)), style,
                        () => { toast.success("Link saved."); focusAfterSave.current = i; setEditing(null); })} />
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
            {/* PT-30: not allowed while editing (disabled); busy while saving (aria-disabled, stays focusable) */}
            <Button type="button" variant="ghost" size="icon" disabled={editing !== null} aria-disabled={save.isPending || undefined}
                    aria-label={`Remove ${link.label || hostOf(link.url)}`} onClick={() => { if (!save.isPending) remove(i); }}>
              <Trash2Icon aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ul>
      {editing === "new" ? (
        <div className="rounded-xl border p-2">
          <LinkForm saving={save.isPending} errors={failures.errors} onEdited={failures.clear} onCancel={() => { focusAfterSave.current = "new"; setEditing(null); }}
                    onSave={(added) => store([...links, added], style, () => { toast.success("Link added."); focusAfterSave.current = "new"; setEditing(null); })} />
        </div>
      ) : links.length < MAX_LINKS && (
        <Button ref={addButton} type="button" variant="outline" size="sm" disabled={editing !== null} onClick={() => setEditing("new")}>
          <PlusIcon aria-hidden="true" /> Add link
        </Button>
      )}
      <div className="space-y-2 pt-2">
        {/* R7B-25: one of three, so a radio group; saved when changed, with "Saved." (SM-2) */}
        <div className="flex items-center gap-2">
          <span id="link-style-label" className="text-sm font-medium">Show links on my profile as</span>
          {styleSave.note}
        </div>
        <RadioGroup aria-labelledby="link-style-label" className="flex flex-wrap gap-x-4 gap-y-0 text-sm" value={style}
                    // FC2-5: aria-disabled while the style saves
                    disabled={save.isPending && !styleSave.pending} aria-disabled={styleSave.pending || undefined}
                    // errors: useInstantSave says so, with Try again (SM-2)
                    onValueChange={(next) => { if (next !== style && !styleSave.pending) styleSave.run(() => save.mutateAsync({ bannerMediaId: look?.bannerMediaId, accent: look?.accent, links, linkStyle: next as LinkStyle })); }}>
          {STYLES.map((s) => <RadioOption key={s.value} value={s.value} label={s.label} />)}
        </RadioGroup>
        {links.length > 0 && (
          <div aria-label="Preview" role="group" className="rounded-lg border border-dashed p-3">
            <ProfileLinks links={links} style={style} />
          </div>
        )}
      </div>
    </section>
  );
}

/** One link as a form row: Label and Address, Save and Cancel; Enter saves, Esc cancels. */
function LinkForm({ initial, saving, errors = {}, onEdited, onSave, onCancel }: {
  initial?: Link; saving: boolean; onSave: (link: Link) => void; onCancel: () => void;
  /** #1704: the server's refusals, at their fields */
  errors?: { label?: string; url?: string }; onEdited?: (field: "label" | "url") => void;
}) {
  const [label, setLabel] = useState(initial?.label ?? "");
  const [url, setUrl] = useState(initial?.url ?? "");
  // IV6-1 (#1384): Save stays pressable; without an address it says so at the field, which takes focus
  const [noUrl, setNoUrl] = useState(false);
  // IV17-3 (#1385): Settings › Profile asks before leaving with a link half edited
  useUnsaved("link", label !== (initial?.label ?? "") || url !== (initial?.url ?? ""));
  const urlError = noUrl ? "Enter an address, like github.com/you." : errors.url;
  return (
    <form noValidate className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (saving) return;
            if (!url.trim()) { setNoUrl(true); document.getElementById("profile-link-url")?.focus(); return; }
            onSave({ label: label.trim() || undefined, url: withScheme(url) });
          }}
          onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); onCancel(); } }}>
      <Input id="profile-link-label" aria-label="Label" placeholder="Label (GitHub, website…)" maxLength={30} value={label} autoFocus
             className="w-40" onChange={(e) => { setLabel(e.target.value); onEdited?.("label"); }}
             aria-invalid={!!errors.label || undefined} aria-describedby={errors.label ? "profile-link-label-error" : undefined} />
      <Input id="profile-link-url" aria-label="Address" type="url" placeholder="github.com/you" value={url} className="min-w-48 flex-1"
             onChange={(e) => { setUrl(e.target.value); setNoUrl(false); onEdited?.("url"); }}
             aria-invalid={!!urlError || undefined} aria-describedby={urlError ? "profile-link-url-error" : undefined} />
      <Button type="submit" size="sm" busy={saving}>Save</Button>
      <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      {errors.label && <p id="profile-link-label-error" className="basis-full text-xs font-medium text-destructive-ink">{errors.label}</p>}
      {urlError && <p id="profile-link-url-error" className="basis-full text-xs font-medium text-destructive-ink">{urlError}</p>}
    </form>
  );
}
