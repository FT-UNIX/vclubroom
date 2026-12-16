import { ImageIcon } from "lucide-react";
import { useLeaveConfirm } from "@/shared/ui/LeaveConfirm";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { fileProblem, IMAGE_ACCEPT, type MediaPurpose, PICTURE_HINT, tooBig, uploadMedia, UploadTooLarge } from "@/features/media";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { isolate } from "@/shared/lib/bidi";
import { lazyDialog } from "@/shared/ui/lazyDialog";
import { can, useJoinRequests, useMyMembership } from "@/features/membership";
import { Textarea } from "@/shared/ui/textarea";
import { type Club, type UpdateClubInput, useCategories, useUpdateClub } from "./api";
import { parseTags, type ClubFormValues } from "./clubForm";
import { useClubProfileForm } from "./useClubProfileForm";
import { ClubAddressForm } from "./ClubAddressForm";
import { useCurrentClub } from "./currentClub";
import { showServerErrors } from "@/shared/api/formErrors";

const Confirm = lazyDialog(() => import("@/shared/ui/ConfirmDialog").then((m) => m.ConfirmDialog));


function formValues(club: Club): ClubFormValues {
  return {
    name: club.name ?? "", tagline: club.tagline ?? "", category: club.category ?? "",
    description: club.description ?? "", tags: (club.tags ?? []).join(", "),
  };
}

/** Only what changed is sent (PATCH): another manager's edit of a different field is not undone. */
function changes(club: Club, values: ClubFormValues): UpdateClubInput {
  const body: UpdateClubInput = {};
  if (values.name.trim() !== club.name) body.name = values.name.trim();
  if (values.tagline.trim() !== (club.tagline ?? "")) body.tagline = values.tagline.trim();
  if (values.description.trim() !== (club.description ?? "")) body.description = values.description.trim();
  if (values.category !== club.category) body.category = values.category;
  const tags = parseTags(values.tags);
  if (tags.join(",") !== (club.tags ?? []).join(",")) body.tags = tags;
  return body;
}

/**
 * Club settings › Profile (E04-S04, 08-frontend §9.3), for CLUB_SETTINGS_MANAGE: the texts, the avatar and banner
 * (uploaded straight to storage, attached on save), and who can join. R7B-17 (#1465): one form; changing to Anyone while
 * people are waiting asks first (GA-2), since it lets them all in.
 */
export function ClubSettingsProfile() {
  const club = useCurrentClub();
  // load-state: picker options in a form
  const { data: categories = [] } = useCategories();
  const update = useUpdateClub(club.id!);
  const form = useClubProfileForm(formValues(club));
  const [open, setOpen] = useState(club.joinPolicy === "OPEN");
  // the layout's own query (the Join requests count), so no second request
  const { data: membership } = useMyMembership(club.id ?? "");
  const { data: requests } = useJoinRequests(club.id ?? "", can(membership, "MEMBER_APPROVE"));
  const waiting = requests?.length ?? 0;
  // #1465 word calls: the people waiting, by number, in the hint and the confirm
  const waitingPeople = waiting === 1 ? "the 1 person waiting" : `the ${waiting} people waiting`;
  const [letIn, setLetIn] = useState<UpdateClubInput | null>(null);   // a save that would let the waiting people in
  const pending = club.status === "PENDING_APPROVAL";            // OC-1 (#1475): waiting for an admin
  const [avatar, setAvatar] = useState<Picked | null>(null);
  const [banner, setBanner] = useState<Picked | null>(null);
  const uploading = avatar?.uploading || banner?.uploading;
  const { errors } = form;
  // IV17-3 (#1385, PT-33): leaving the profile with unsaved changes asks first (a likely lost description)
  // #1385: changed as Save sees it (trimmed, tags parsed), so spaces alone never ask
  const leave = useLeaveConfirm(() => Object.keys(changes(club, form.values)).length > 0 || !!avatar || !!banner
    || open !== (club.joinPolicy === "OPEN"),
    "Your changes to the club's profile won't be saved.");

  const save = form.handleSubmit(async (values) => {
    const body = changes(club, values);
    if (avatar?.mediaId) body.avatarMediaId = avatar.mediaId;
    if (banner?.mediaId) body.bannerMediaId = banner.mediaId;
    if (open !== (club.joinPolicy === "OPEN")) body.joinPolicy = open ? "OPEN" : "APPROVAL";
    if (Object.keys(body).length === 0) {
      toast.info("Nothing to save.");
      return;
    }
    if (body.joinPolicy === "OPEN" && waiting > 0) {               // GA-2: it lets everyone waiting in, so ask first
      setLetIn(body);
      return;
    }
    await send(body);
  });

  async function send(body: UpdateClubInput) {
    try {
      await update.mutateAsync(body);
      setAvatar(null);
      setBanner(null);
      toast.success("Club profile saved.");                          // R7B-17
    } catch (error) {
      showServerErrors<ClubFormValues>(form, error, "save the profile");  // #1146 (FC2-4): on the fields where they belong, else at the form
    }
  }

  return (
    <>
    <form method="post" onSubmit={save} noValidate className="max-w-2xl space-y-8">   {/* #1564: never a GET before hydration */}
      <section aria-labelledby="images-heading" className="space-y-4">
        <h2 id="images-heading" className="text-base font-semibold">Images</h2>
        <ImageField label="Avatar" purpose="CLUB_AVATAR" picked={avatar} onPicked={setAvatar}
          preview={(url) => <ClubAvatar name={club.name ?? ""} url={url ?? club.avatarUrl} size="lg" shape="square" />} />
        <ImageField label="Banner" purpose="CLUB_BANNER" picked={banner} onPicked={setBanner}
          preview={(url) => (url ?? club.bannerUrl)
            ? <img src={url ?? club.bannerUrl!} alt="" className="h-20 w-48 rounded-lg object-cover" />
            : <div className="flex h-20 w-48 items-center justify-center rounded-lg bg-muted"><ImageIcon className="size-5 text-muted-foreground" aria-hidden="true" /></div>} />
      </section>

      <FieldGroup>
        {/* OC-1, MD-5 (#1475): while it waits for approval, the founder edits its picture, banner and description only */}
        {!pending && <>
        <Field data-invalid={!!errors.name}>
          <FieldLabel htmlFor="name">Name</FieldLabel>
          <Input id="name" aria-invalid={!!errors.name} {...form.register("name")} />
          <FieldDescription>Renaming keeps the address /c/{club.slug}; change it under Address below.</FieldDescription>
          <FieldError errors={[errors.name]} />
        </Field>
        <Field data-invalid={!!errors.tagline}>
          <FieldLabel htmlFor="tagline">Tagline (optional)</FieldLabel>
          <Input id="tagline" aria-invalid={!!errors.tagline} {...form.register("tagline")} />
          <FieldError errors={[errors.tagline]} />
        </Field>
        <Field data-invalid={!!errors.category}>
          <FieldLabel htmlFor="category">Category</FieldLabel>
          <Select value={form.values.category || null} onValueChange={(value) => form.setValue("category", value ?? "")}
            items={categories.map((category) => ({ value: category, label: category }))}>
            <SelectTrigger id="category" className="w-full" aria-invalid={!!errors.category} onBlur={form.register("category").onBlur}>
              <SelectValue placeholder="Choose a category" />
            </SelectTrigger>
            <SelectContent>
              {categories.map((category) => <SelectItem key={category} value={category}>{category}</SelectItem>)}
            </SelectContent>
          </Select>
          <FieldError errors={[errors.category]} />
        </Field>
        </>}
        <Field data-invalid={!!errors.description}>
          <FieldLabel htmlFor="description">Description (optional)</FieldLabel>
          <Textarea id="description" rows={8} aria-invalid={!!errors.description} {...form.register("description")} />
          <FieldDescription>Markdown works: **bold**, lists, [links](https://…).</FieldDescription>
          <FieldError errors={[errors.description]} />
        </Field>
        {!pending && (
        <Field data-invalid={!!errors.tags}>
          <FieldLabel htmlFor="tags">Tags (optional)</FieldLabel>
          <Input id="tags" aria-invalid={!!errors.tags} {...form.register("tags")} />
          <div className="flex flex-wrap gap-1">{parseTags(form.watch("tags")).map((tag) => <Badge key={tag} variant="secondary">#{tag}</Badge>)}</div>
          <FieldError errors={[errors.tags]} />
        </Field>
        )}
      </FieldGroup>

      {/* OC-1 (#1475): who can join is set once the club is approved (the server refuses it before) */}
      {!pending && (
      // R7B-17 (#1465): a choice inside the form, saved with it (no switch that looks instant)
      // the browser's own radios (arrow keys, one tab stop): the shared radio group would cost this page 2 KB (Next size)
      <div role="radiogroup" aria-labelledby="join-heading" className="space-y-1.5">
        <h2 id="join-heading" className="text-base font-semibold">Who can join</h2>
        {([["OPEN", "Anyone, with one click", waiting > 0 ? `Saving this also lets in ${waitingPeople}.` : undefined],
           ["APPROVAL", "People members approve", "Members with the right role approve them in Join requests."]] as const).map(([policy, label, hint]) => (
          <label key={policy} className="flex items-start gap-3 py-1.5 text-sm pointer-coarse:min-h-11">
            <input type="radio" name="join-policy" value={policy} checked={open === (policy === "OPEN")} onChange={() => setOpen(policy === "OPEN")}
                   aria-describedby={hint ? `join-${policy}-hint` : undefined} className="mt-0.5 size-4 shrink-0 accent-primary" />
            <span className="grid gap-0.5">
              <span className="leading-snug">{label}</span>
              {hint && <span id={`join-${policy}-hint`} className="text-muted-foreground">{hint}</span>}
            </span>
          </label>
        ))}
      </div>
      )}

      <FieldError errors={[errors.root]} />
      {/* #1475 (PT-30): busy, not disabled, so focus stays on it; a press while it works does nothing */}
      <Button type="submit" busy={form.isSubmitting || !!uploading}>
        {uploading ? "Uploading…" : form.isSubmitting ? "Saving…" : "Save changes"}
      </Button>
    </form>
    {club.status === "ACTIVE" && <ClubAddressForm club={club} />}
    {leave.confirm}
    <Confirm.Dialog open={!!letIn} onClose={() => setLetIn(null)} tone="default" action="save the profile"
                    // GA-2 (polish-epics.md:33): the waiting people, by number; Cancel keeps the form as it is
                    title={`Let ${waitingPeople} in?`}
                    description={`Saving lets them join ${isolate(club.name ?? "the club")} now.`}
                    confirmLabel="Save and let them in" busyLabel="Saving…"
                    onConfirm={async () => { if (letIn) await send(letIn); setLetIn(null); }} />
    </>
  );
}

interface Picked { previewUrl: string; mediaId?: string; uploading: boolean; progress: number }

/** One image: a preview, and a button that uploads the chosen file at once (it is attached when the form is saved). */
function ImageField({ label, purpose, picked, onPicked, preview }: {
  label: string;
  purpose: MediaPurpose;
  picked: Picked | null;
  onPicked: (picked: Picked | null) => void;
  preview: (url: string | undefined) => React.ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  async function choose(file: File | undefined) {
    if (!file) return;
    setError(null);
    // IV14-3 (PT-32): the file's own problem, named, at the picker
    const problem = fileProblem(file, true);
    if (problem) return setError(problem);
    if (picked?.previewUrl) URL.revokeObjectURL(picked.previewUrl);
    const previewUrl = URL.createObjectURL(file);
    onPicked({ previewUrl, uploading: true, progress: 0 });
    try {
      const mediaId = await uploadMedia(file, purpose, (progress) => onPicked({ previewUrl, uploading: true, progress }));
      onPicked({ previewUrl, mediaId, uploading: false, progress: 100 });
    } catch (caught) {
      onPicked(null);
      setError(caught instanceof UploadTooLarge ? tooBig(file.name, "image") : "Couldn't upload. Try again.");
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-4">
      {preview(picked?.previewUrl)}
      <div className="space-y-1">
        <p className="text-sm font-medium">{label}</p>
        <input ref={input} type="file" accept={IMAGE_ACCEPT} className="hidden" tabIndex={-1} aria-label={`${label} file`}
          onChange={(event) => { void choose(event.target.files?.[0]); event.target.value = ""; }} />
        <Button type="button" variant="outline" size="sm" disabled={picked?.uploading} onClick={() => input.current?.click()}>
          {picked?.uploading ? `Uploading… ${picked.progress}%` : `Change ${label.toLowerCase()}`}
        </Button>
        {picked?.mediaId && <p className="text-xs text-muted-foreground">New {label.toLowerCase()} ready: save to use it.</p>}
        {!picked?.mediaId && !error && <p className="text-xs text-muted-foreground">{PICTURE_HINT}</p>}
        {error && <p role="alert" className="text-xs text-destructive-ink">{error}</p>}
      </div>
    </div>
  );
}
