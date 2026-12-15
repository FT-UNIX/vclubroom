import { SmileIcon, Trash2Icon } from "lucide-react";
import { useId, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useOutletContext } from "@/shared/navigation";
import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
import { toastError } from "@/shared/ui/toastError";
import { uploadMedia } from "@/features/media";
import { formatDate } from "@/shared/lib/dates";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Input } from "@/shared/ui/input";
import { Skeleton } from "@/shared/ui/skeleton";
import { type Emoji, useAddEmoji, useEmojiSet, useRemoveEmoji } from "./api";
import { emojiKeys } from "./keys";
import { EmojiImage } from "./EmojiImage";
import { NAME_RULE, nameFrom, prepareEmoji, type PreparedEmoji, typedName } from "./prepare";
import { failedLoad } from "@/shared/ui/failedLoad";
import { emojiToken } from "@/shared/ui/customEmoji";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { isolate, personName } from "@/shared/lib/bidi";

/** Club settings › Emoji (E39-S01): whoever holds Manage emoji adds and removes the club's emoji. */
export function ClubEmojiSettings() {
  const club = useOutletContext<{ id?: string; name?: string }>();
  return <EmojiSettings clubId={club.id ?? ""} setName={club.name ?? "This club"} />;
}

/** Admin › Community › Community emoji (E39-S01): the set everyone can use in the Community. */
export function CommunityEmojiSettings() {
  usePageTitle("Emoji", "Admin");                                    // #958: "Emoji · Admin · Clubroom"
  return <EmojiSettings clubId={null} setName="The Community" />;
}

/**
 * A set's emoji and the form to add one (clubId null: the Community's, for admins). `setName` is whose set it is in
 * the page's lines: the club's name, or "The Community".
 */
export function EmojiSettings({ clubId, setName = "This club" }: { clubId: string | null; setName?: string }) {
  const emojiQuery = useEmojiSet(clubId);
  const { data, isPending } = emojiQuery;
  const remove = useRemoveEmoji(clubId);
  const [removing, setRemoving] = useState<Emoji | null>(null);
  const emoji = data?.emoji ?? [];
  const max = data?.max ?? 50;

  return (
    <section className="max-w-2xl space-y-6">
      <div>
        {/* EMJ-1 (#1446): the count up front, not only under the list */}
        <h2 className="text-lg font-semibold">
          Emoji{data && <span className="ml-2 text-sm font-normal text-muted-foreground">{emoji.length} of {max}</span>}
        </h2>
        <p className="text-sm text-muted-foreground">
          {clubId ? "Members can use these in the club's reactions, chat and posts." : "Everyone can use these in the Community."} Up to {max}.
        </p>
      </div>
      {data?.canManage && emoji.length < max && <AddEmojiForm clubId={clubId} owner={setName} />}
      {/* EMJ-1: at the limit the form isn't offered, so no picture is uploaded for nothing */}
      {data?.canManage && emoji.length >= max && (
        <p className="text-sm text-muted-foreground">
          {clubId ? `${setName} has ${max} emoji, the most a club can have.` : `${setName} has ${max} emoji, the most it can have.`} Remove one to add another.
        </p>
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
                {/* EM-2 (LY-9): a 32-character name wraps, never cut */}
                <span className="block font-mono text-sm break-all">:{e.name}:</span>
                {e.addedBy && (
                  <span className="block text-xs break-words text-muted-foreground">
                    Added by {personName(e.addedBy)}{e.addedAt && ` · ${formatDate(e.addedAt)}`}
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
      <ConfirmDialog action="remove the emoji" open={!!removing} title={`Remove ${emojiToken(removing?.name ?? "")}?`} confirmLabel="Remove"
                     description="Where it was used, its name shows instead."
                     onClose={() => setRemoving(null)}
                     onConfirm={() => remove.mutateAsync(removing?.id ?? "").then(() => toast.success("Emoji removed."))} />
    </section>
  );
}

const NAME_LINE = "Names use 2 to 32 of a-z, 0-9 and _.";

function AddEmojiForm({ clubId, owner }: { clubId: string | null; owner: string }) {
  const add = useAddEmoji(clubId);
  const client = useQueryClient();
  const [nameProblem, setNameProblem] = useState<string | null>(null);
  const nameId = useId();
  const ruleId = useId();
  const nameProblemId = useId();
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

  // EMJ-4 (PT-30): Add stays enabled and says what's missing; EMJ-2: failures inline where they belong
  async function submit() {
    if (busy) return;
    if (!prepared) { setProblem("Choose a picture first."); return; }
    if (!nameOk) { setNameProblem(NAME_LINE); return; }
    setBusy(true);
    setProblem(null);
    setNameProblem(null);
    let mediaId: string, posterId: string | undefined;
    try {
      mediaId = await uploadMedia(prepared.file, "EMOJI");
      posterId = prepared.poster ? await uploadMedia(prepared.poster, "EMOJI") : undefined;
    } catch {
      setProblem("Couldn't upload the picture. Try again.");
      setBusy(false);
      return;
    }
    try {
      // errors: caught below, inline or toastError
      await add.mutateAsync({ name, mediaId, posterId, animated: prepared.animated });
      toast.success(`:${name}: added.`);   // rtl-ok: an emoji shortcode, ASCII only
      setPrepared(null);
      setName("");
      setFileKey((k) => k + 1);
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined;
      if (code === "EMOJI_NAME_TAKEN") setNameProblem(`${isolate(owner)} already has :${name}:.`);   // rtl-ok: a shortcode
      else if (code === "EMOJI_NAME_INVALID") setNameProblem(NAME_LINE);
      // a full set (another admin added the last one): the refreshed set replaces this form with the limit line
      else toastError(e, "add the emoji", { refresh: { client, keys: [emojiKeys.set(clubId)] } });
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
          {/* EMJ-3: a visible label, the rule as its description, and the problem with it */}
          <label htmlFor={nameId} className="block text-sm font-medium">Name</label>
          <div className="flex items-center gap-1">
            <span aria-hidden="true" className="font-mono text-muted-foreground">:</span>
            <Input id={nameId} placeholder="party_parrot" maxLength={32} className="font-mono" value={name}
                   aria-invalid={!!nameProblem || (name.length > 0 && !nameOk)}
                   aria-describedby={nameProblem ? `${nameProblemId} ${ruleId}` : ruleId}
                   onChange={(e) => { setName(typedName(e.target.value)); setNameProblem(null); }} />
            <span aria-hidden="true" className="font-mono text-muted-foreground">:</span>
          </div>
          {nameProblem && <p id={nameProblemId} role="alert" className="text-sm text-destructive">{nameProblem}</p>}
          <p id={ruleId} className="text-xs text-muted-foreground">2 to 32 characters: a to z, 0 to 9 and _.</p>
        </div>
      </div>
      <Button type="submit" aria-disabled={busy || undefined}>{busy ? "Adding…" : "Add emoji"}</Button>
    </form>
  );
}
