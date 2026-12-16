import { CircleCheckIcon } from "lucide-react";
import { useLeaveConfirm } from "@/shared/ui/LeaveConfirm";
import { HIT_AREA_44 } from "@/shared/ui/hitArea";
import { useUnsaved } from "@/shared/lib/unsaved";
import { useEffect, useRef, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { Link } from "@/shared/navigation";
import { ApiError } from "@/shared/api/errors";
import { Badge } from "@/shared/ui/badge";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Card, CardContent, CardHeader } from "@/shared/ui/card";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { Markdown } from "@/shared/ui/Markdown";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { StatusBadge, type ClubStatus } from "@/shared/ui/StatusBadge";
import { Textarea } from "@/shared/ui/textarea";
import { type Club, useCategories, useMyClubRequests, useRequestClub } from "./api";
import { clubFormResolver, emptyClubForm, parseTags, toCreateClubRequest, type ClubFormValues } from "./clubForm";
import { RadioFieldset, RadioOption } from "@/shared/ui/radio-group";
import { isolate } from "@/shared/lib/bidi";

const STEPS = [
  { title: "Basics", fields: ["name", "tagline", "category"] },
  { title: "Description and tags", fields: ["description", "tags"] },
  { title: "How people join", fields: [] },               // FR-D1 (#1350)
  { title: "Preview", fields: [] },
] as const satisfies readonly { title: string; fields: readonly (keyof ClubFormValues)[] }[];

export type JoinPolicy = "APPROVAL" | "OPEN";

/** FR-D1 (#1350, U-288 A): each choice says who reads the chat, since the club's General follows it. */
const JOIN_CHOICES: { value: JoinPolicy; label: string; line: string }[] = [
  { value: "APPROVAL", label: "Ask to join", line: "You approve each request. Only members can read the chat." },
  { value: "OPEN", label: "Anyone can join", line: "Anyone at 42 can join. Anyone logged in can read the chat." },
];
const JOIN_STEP = 2;

/** OC-2 (#1475): how many requests may wait at once; the server checks it too (TOO_MANY_PENDING_REQUESTS). */
const PENDING_CAP = 3;
const AT_CAP = "You already have 3 clubs waiting for approval. You can ask for another once one is decided.";

/** 08-frontend §9.3: basics → description and tags → how people join → preview → "submitted for review". */
export function CreateClubWizard() {
  const [step, setStep] = useState(0);
  const [submitted, setSubmitted] = useState<Club | null>(null);
  const form = useForm({ resolver: clubFormResolver, defaultValues: emptyClubForm, mode: "onSubmit" });
  // EF-1c (#1582): the club being described survives logging back in
  useUnsaved("create-club", form.formState.isDirty && !submitted, {
    snapshot: () => form.getValues(),
    restore: (value) => form.reset(value as ClubFormValues, { keepDefaultValues: true }),
  });
  const requestClub = useRequestClub();
  const waiting = useMyClubRequests().data?.filter((club) => club.status === "PENDING_APPROVAL").length ?? 0;
  const atCap = waiting >= PENDING_CAP;
  const [joinPolicy, setJoinPolicy] = useState<JoinPolicy>("APPROVAL");      // D-10: Ask to join unless chosen
  // IV17-3 (#1385, PT-33): leaving a club half described asks first, "how people join" included
  const leave = useLeaveConfirm(() => (form.formState.isDirty || joinPolicy !== "APPROVAL") && !submitted,
    "The club you're describing won't be sent for review.");
  // OJ-1 (#1392): a step change moves focus to the new step's heading, so it's heard ("Step 2 of 4, Description and
  // tags"); not on the first load, where focus stays where the page put it
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const goTo = (n: number) => { moved.current = true; setStep(n); };
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    heading.current?.focus();
  }, [step, submitted]);
  // WZ-1: once sent, focus goes to "Club sent for review", so it's heard and Tab reaches its links next
  useEffect(() => { if (submitted) document.getElementById("request-sent-title")?.focus(); }, [submitted]);

  async function next() {
    // the first field in error takes focus, with its message
    if (await form.trigger([...STEPS[step].fields], { shouldFocus: true })) goTo(step + 1);
  }

  const submit = form.handleSubmit(async (values) => {
    try {
      setSubmitted(await requestClub.mutateAsync({ ...toCreateClubRequest(values), joinPolicy }));
    } catch (error) {
      // FR-D1, failure-copy: never the server's detail
      form.setError("root", {
        message: error instanceof ApiError && error.code === "TOO_MANY_PENDING_REQUESTS" ? AT_CAP : "Couldn't send your club. Try again.",
      });
    }
  });

  if (submitted) {
    return (
      <EmptyState
        icon={CircleCheckIcon}
        title="Club sent for review"                                   // OC-3 (first-run.md)
        titleId="request-sent-title"
        description={`${isolate(submitted.name)} is waiting for an admin's approval. Until then only you and the admins can see it. You'll get a notice when an admin decides. Follow it in Clubs you asked for below.`}
        action={
          <div className="flex flex-col items-center gap-3">
            <StatusBadge status={submitted.status as ClubStatus} />
            <div className="flex gap-2">
              {/* R3E-1, MD-5: the pending club is the one place to go next */}
              <Link to={`/c/${submitted.slug}`} className={buttonVariants()}>See your request</Link>
              {/* OC-2: not at the cap, where the wizard couldn't send it */}
              {!atCap && (
                <Button variant="outline" onClick={() => { form.reset(emptyClubForm); setJoinPolicy("APPROVAL"); goTo(0); setSubmitted(null); }}>
                  Start another club
                </Button>
              )}
            </div>
          </div>
        }
      />
    );
  }

  // OC-2: at the cap the line shows before anything is typed, in place of the wizard (Clubs you asked for stays beside it); a
  // wizard already started stays, and Send says it
  if (atCap && step === 0 && !form.formState.isDirty) {
    return <Card><CardContent><p>{AT_CAP}</p></CardContent></Card>;
  }

  return (
    <Card>
      <CardHeader>
        {/* the name as heard, exactly (a hidden comma between the spans gave different spacing in different engines) */}
        <h2 ref={heading} tabIndex={-1} className="grid gap-1 outline-hidden" aria-label={`Step ${step + 1} of ${STEPS.length}, ${isolate(STEPS[step].title)}`}>
          <span className="text-sm font-normal text-muted-foreground">Step {step + 1} of {STEPS.length}</span>
          <span className="font-heading text-[1.0625rem] leading-snug font-bold">{STEPS[step].title}</span>
        </h2>
      </CardHeader>
      <CardContent>
        <form method="post" onSubmit={submit} noValidate className="space-y-6">   {/* #1564: never a GET before hydration */}
          {step === 0 && <BasicsStep form={form} />}
          {step === 1 && <DescriptionStep form={form} />}
          {step === JOIN_STEP && <JoinStep value={joinPolicy} onChange={setJoinPolicy} />}
          {step === 3 && <PreviewStep values={form.getValues()} joinPolicy={joinPolicy} onEditJoin={() => goTo(JOIN_STEP)} />}
          <FieldError errors={[form.formState.errors.root]} />
          <div className="flex justify-between">
            {/* OJ-1 (PT-30): no Back on the first step, rather than a disabled one */}
            {step > 0 ? <Button type="button" variant="ghost" onClick={() => goTo(step - 1)}>Back</Button> : <span />}
            {/* Distinct keys: React must not turn the clicked "Next" button into the submit button, or the
                browser submits the form on that very click and the preview step is skipped. */}
            {step < STEPS.length - 1 ? (
              <Button key="next" type="button" onClick={next}>Next</Button>
            ) : (
              <Button key="submit" type="submit" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting ? "Sending…" : "Submit for review"}
              </Button>
            )}
          </div>
        </form>
      </CardContent>
      {leave.confirm}
    </Card>
  );
}

type WizardForm = ReturnType<typeof useForm<ClubFormValues>>;

function BasicsStep({ form }: { form: WizardForm }) {
  // load-state: picker options in a form
  const { data: categories = [] } = useCategories();
  const { errors } = form.formState;
  return (
    <FieldGroup>
      <Field data-invalid={!!errors.name}>
        <FieldLabel htmlFor="name">Name</FieldLabel>
        <Input id="name" placeholder="Chess Club" aria-invalid={!!errors.name} {...form.register("name")} />
        <FieldError errors={[errors.name]} />
      </Field>
      <Field data-invalid={!!errors.tagline}>
        <FieldLabel htmlFor="tagline">Tagline (optional)</FieldLabel>
        <Input id="tagline" placeholder="Blitz every Friday at 18:00" aria-invalid={!!errors.tagline} {...form.register("tagline")} />
        <FieldDescription>One sentence shown on the club card. Optional.</FieldDescription>
        <FieldError errors={[errors.tagline]} />
      </Field>
      <Controller
        control={form.control}
        name="category"
        render={({ field, fieldState }) => (
          <Field data-invalid={fieldState.invalid}>
            <FieldLabel htmlFor="category">Category</FieldLabel>
            <Select
              value={field.value || null}
              onValueChange={(value) => field.onChange(value ?? "")}
              items={categories.map((category) => ({ value: category, label: category }))}
            >
              <SelectTrigger id="category" className="w-full" aria-invalid={fieldState.invalid} onBlur={field.onBlur}>
                <SelectValue placeholder="Choose a category" />
              </SelectTrigger>
              <SelectContent>
                {categories.map((category) => <SelectItem key={category} value={category}>{category}</SelectItem>)}
              </SelectContent>
            </Select>
            <FieldError errors={[fieldState.error]} />
          </Field>
        )}
      />
    </FieldGroup>
  );
}

function DescriptionStep({ form }: { form: WizardForm }) {
  const { errors } = form.formState;
  const tags = parseTags(form.watch("tags"));
  return (
    <FieldGroup>
      <Field data-invalid={!!errors.description}>
        <FieldLabel htmlFor="description">Description (optional)</FieldLabel>
        <Textarea id="description" rows={8} placeholder="What do you do, when do you meet, who is it for?"
          aria-invalid={!!errors.description} {...form.register("description")} />
        <FieldDescription>Markdown works: **bold**, lists, [links](https://…). Optional.</FieldDescription>
        <FieldError errors={[errors.description]} />
      </Field>
      <Field data-invalid={!!errors.tags}>
        <FieldLabel htmlFor="tags">Tags (optional)</FieldLabel>
        <Input id="tags" placeholder="chess, board-games, beginners" aria-invalid={!!errors.tags} {...form.register("tags")} />
        <FieldDescription>Up to 10, separated by commas or spaces. They help people find the club.</FieldDescription>
        {tags.length > 0 && <div className="flex flex-wrap gap-1">{tags.map((tag) => <Badge key={tag} variant="secondary">#{tag}</Badge>)}</div>}
        <FieldError errors={[errors.tags]} />
      </Field>
    </FieldGroup>
  );
}

/** FR-D1: one radio group of two full-width cards, Ask to join first and chosen. */
function JoinStep({ value, onChange }: { value: JoinPolicy; onChange: (value: JoinPolicy) => void }) {
  return (
    <div className="space-y-3">
      <RadioFieldset legend="How do people join?" value={value} groupClassName="grid gap-2"
                     onValueChange={(next) => onChange(next as JoinPolicy)}>
        {JOIN_CHOICES.map((choice) => (
          <RadioOption key={choice.value} value={choice.value} label={<span className="font-medium">{choice.label}</span>}
                       description={choice.line} className="rounded-lg border p-3" />
        ))}
      </RadioFieldset>
      <p className="text-sm text-muted-foreground">You can change who reads each space later in Club settings › Spaces.</p>
    </div>
  );
}

function PreviewStep({ values, joinPolicy, onEditJoin }: { values: ClubFormValues; joinPolicy: JoinPolicy; onEditJoin: () => void }) {
  const tags = parseTags(values.tags);
  const join = JOIN_CHOICES.find((choice) => choice.value === joinPolicy)?.label;
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h2 className="text-xl font-semibold">{values.name.trim()}</h2>
        {values.tagline.trim() && <p dir="auto" className="text-muted-foreground">{values.tagline.trim()}</p>}
      </div>
      <div className="flex flex-wrap gap-1">
        <Badge>{values.category}</Badge>
        {tags.map((tag) => <Badge key={tag} variant="secondary">#{tag}</Badge>)}
      </div>
      {values.description.trim()
        ? <Markdown>{values.description}</Markdown>
        : <p className="text-sm text-muted-foreground">No description yet.</p>}
      <div className="flex items-center justify-between gap-2 text-sm">
        <span>Join: {join}</span>
        <Button type="button" variant="link" className={`h-auto p-0 ${HIT_AREA_44}`} aria-label="Edit how people join" onClick={onEditJoin}>Edit</Button>
      </div>
      <p className="rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground">
        An admin reviews every new club. Until it is approved, only you and the admins can see it.
      </p>
    </div>
  );
}