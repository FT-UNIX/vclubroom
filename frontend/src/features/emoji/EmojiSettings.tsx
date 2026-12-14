import { SmileIcon, Trash2Icon } from "lucide-react";
import { useId, useState } from "react";
import { useOutletContext } from "@/shared/navigation";
import { toast } from "sonner";
import { uploadMedia } from "@/features/media";
import { formatDate } from "@/shared/lib/dates";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Input } from "@/shared/ui/input";
import { Skeleton } from "@/shared/ui/skeleton";
import { type Emoji, useAddEmoji, useEmojiSet, useRemoveEmoji } from "./api";
import { EmojiImage } from "./EmojiImage";
import { NAME_RULE, nameFrom, prepareEmoji, type PreparedEmoji, typedName } from "./prepare";
import { toastError } from "@/shared/ui/toastError";
import { failedLoad } from "@/shared/ui/failedLoad";
import { emojiToken } from "@/shared/ui/customEmoji";
import { usePageTitle } from "@/shared/lib/usePageTitle";

/** Club settings › Emoji (E39-S01): whoever holds Manage emoji adds and removes the club's emoji. */
export function ClubEmojiSettings() {
  const club = useOutletContext<{ id?: string; name?: string }>();
  return <EmojiSettings clubId={club.id ?? ""} />;
}

/** Admin › Community › Community emoji (E39-S01): the set everyone can use in the Community. */
export function CommunityEmojiSettings() {
  usePageTitle("Emoji", "Admin");                                    // #958: "Emoji · Admin · Clubroom"
  return <EmojiSettings clubId={null} />;
}

/** A set's emoji and the form to add one (clubId null: the Community's, for admins). */
export function EmojiSettings({ clubId }: { clubId: string | null }) {
  const emojiQuery = useEmojiSet(clubId);
  const { data, isPending } = emojiQuery;
  const remove = useRemoveEmoji(clubId);
  const [removing, setRemoving] = useState<Emoji | null>(null);
  const emoji = data?.emoji ?? [];
  const max = data?.max ?? 50;

  return (
    <section className="max-w-2xl space-y-6">
      <div>
        <h2 className="text-lg font-semibold">Emoji</h2>
        <p className="text-sm text-muted-foreground">
          {clubId ? "Members can use these in the club's reactions, chat and posts." : "Everyone can use these in the Community."} Up to {max}.
        </p>
      </div>
      {data?.canManage && emoji.length < max && <AddEmojiForm clubId={clubId} />}
      {data?.canManage && emoji.length >= max && (
        <p className="text-sm text-muted-foreground">This set is full ({max} emoji). Remove one to add another.</p>
      )}
      {/* #1064 AC-6: a failed load never reads as "No emoji yet" */}
      {isPending ? <Skeleton className="h-24" /> : failedLoad(emojiQuery, "the emoji", { compact: true }) ?? (emoji.length === 0 ? (
        <EmptyState icon={SmileIcon} title="No emoji yet" description="Add a picture and give it a :name: people can type." />
      ) : (
        <ul aria-label="Emoji" className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-2">
          {emoji.map((e) => (
            <li key={e.id} className="flex items-center gap-2 rounded-lg border p-2">
              <EmojiImage emoji={e} still className="size-8" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-mono text-sm">:{e.name}:</span>
                {e.addedBy && (
                  <span className="block truncate text-xs text-muted-foreground">
                    Added by {e.addedBy.displayName ?? e.addedBy.login}{e.addedAt && ` · ${formatDate(e.addedAt)}`}
                  </span>
                )}
              </span>
              {data?.canManage && (
                <Button variant="ghost" size="icon" className="size-11 sm:size-8" aria-label={`Remove ${emojiToken(e.name)}`} onClick={() => setRemoving(e)}>
                  <Trash2Icon />
                </Button>
              )}
            </li>
          ))}
        </ul>
      ))}
      <p className="text-xs text-muted-foreground">{emoji.length} of {max} used.</p>
      <ConfirmDialog action="remove the emoji" open={!!removing} title={`Remove ${emojiToken(removing?.name ?? "")}?`} confirmLabel="Remove"
                     description="Where it was used, its name shows instead."
                     onClose={() => setRemoving(null)}
                     onConfirm={() => remove.mutateAsync(removing?.id ?? "").then(() => toast.success("Emoji removed."))} />
    </section>
  );
}

function AddEmojiForm({ clubId }: { clubId: string | null }) {
  const add = useAddEmoji(clubId);
  const [prepared, setPrepared] = useState<PreparedEmoji | null>(null);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fileKey, setFileKey] = useState(0);
  const hintId = useId();
  const nameOk = NAME_RULE.test(name);

  async function picked(file: File | undefined) {
    setProblem(null);
    setPrepared(null);
    if (!file) return;
    try {
      setPrepared(await prepareEmoji(file));
      if (!name) setName(nameFrom(file.name));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "This image couldn't be used.");
    }
  }

  async function submit() {
    if (!prepared || !nameOk) return;
    setBusy(true);
    try {
      const mediaId = await uploadMedia(prepared.file, "EMOJI");
      const posterId = prepared.poster ? await uploadMedia(prepared.poster, "EMOJI") : undefined;
      await add.mutateAsync({ name, mediaId, posterId, animated: prepared.animated });
      toast.success(`:${name}: added.`);
      setPrepared(null);
      setName("");
      setFileKey((k) => k + 1);
    } catch (e) {
      toastError(e, "add the emoji");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="space-y-3 rounded-lg border p-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <p className="text-sm font-medium">Add an emoji</p>
      <div className="flex flex-wrap items-start gap-4">
        <div className="flex size-20 shrink-0 items-center justify-center rounded-lg border bg-muted/40" aria-live="polite">
          {prepared ? <img src={prepared.previewUrl} alt="Preview, cropped to a square" className="size-16 rounded object-cover" />
            : <SmileIcon aria-hidden="true" className="size-6 text-muted-foreground" />}
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          <Input key={fileKey} type="file" accept="image/png,image/gif,image/webp" aria-label="Emoji image"
                 aria-describedby={hintId} onChange={(e) => void picked(e.target.files?.[0])} />
          <p id={hintId} className="text-xs text-muted-foreground">PNG, GIF or WebP, up to 256 KB. Pictures are cropped to a square.</p>
          {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
          <div className="flex items-center gap-1">
            <span aria-hidden="true" className="font-mono text-muted-foreground">:</span>
            <Input aria-label="Name" placeholder="party_parrot" maxLength={32} className="font-mono" value={name}
                   aria-invalid={name.length > 0 && !nameOk}
                   onChange={(e) => setName(typedName(e.target.value))} />
            <span aria-hidden="true" className="font-mono text-muted-foreground">:</span>
          </div>
          <p className="text-xs text-muted-foreground">2 to 32 characters: a to z, 0 to 9 and _.</p>
        </div>
      </div>
      <Button type="submit" disabled={!prepared || !nameOk || busy}>{busy ? "Adding…" : "Add emoji"}</Button>
    </form>
  );
}
