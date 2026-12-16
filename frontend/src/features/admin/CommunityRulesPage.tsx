import { useRef, useState } from "react";
import { toast } from "sonner";
import { useCommunityRules } from "@/features/platform";
import { ApiError } from "@/shared/api/errors";
import { useLeaveGuard, useLocation } from "@/shared/navigation";
import { formatDateTime } from "@/shared/lib/dates";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Markdown } from "@/shared/ui/Markdown";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Textarea } from "@/shared/ui/textarea";
import { fetchRulesVersion, type RulesVersion, usePublishRules, useRulesHistory } from "./api";
import { Checkbox } from "@/shared/ui/checkbox";
import { CharacterCount, counterShown, overLimitError, textLength } from "@/shared/ui/CharacterCount";
import { Skeleton } from "@/shared/ui/skeleton";
import { copyText } from "@/shared/lib/copyText";
import { failedLoad } from "@/shared/ui/failedLoad";

const MAX_BODY = 20_000;
const MAX_NOTE = 300;
const RULES_STYLE = "space-y-4 text-base [&_h2]:pt-4 [&_h2]:text-xl";

/**
 * /admin/rules (E42-S10): the community rules as /rules shows them, then Edit: Markdown with a preview, an optional
 * "what changed" note (required to tell everyone), Publish after a confirm. Every version stays in the history, to view or
 * copy back into the editor. Flow and copy: design lead.
 */
export function CommunityRulesPage() {
  const rules = useCommunityRules();
  const current = rules.data;
  const historyQuery = useRulesHistory();
  const history = historyQuery.data;
  const publish = usePublishRules();
  const [editing, setEditing] = useState<{ base: number; draft: string } | null>(null);
  const [tried, setTried] = useState(false);
  const [tab, setTab] = useState<"write" | "preview">("write");
  const [note, setNote] = useState("");
  const [tell, setTell] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [viewing, setViewing] = useState<RulesVersion | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [replacing, setReplacing] = useState<number | null>(null);       // RU-3: a version waiting to replace a draft
  const leaving = useRef(false);                               // proceeded: the blocker mustn't be reset after that

  const dirty = !!editing && !!current && (editing.draft.trim() !== current.body.trim() || note.trim() !== "");
  const { pathname } = useLocation();
  const blocker = useLeaveGuard((next) => dirty && (!next || next.pathname !== pathname));

  const [long, setLong] = useState(false);                 // F1355-3: tried to publish over the limit
  // AD-2 (#1430): the heading always, then the rules once they're in, or why they aren't
  if (!current) {
    return (
      <>
        <div className="max-w-prose"><PageHeader title="Community rules" level={2} /></div>
        {failedLoad(rules, "the rules") ?? <Skeleton className="h-64 max-w-prose" aria-hidden="true" />}
      </>
    );
  }
  const draft = editing?.draft ?? "";
  const tooLong = textLength(draft) > MAX_BODY;
  const unchanged = draft.trim() === current.body.trim();
  // #1702 (PT-30): Publish stays pressable; what's missing is said at its field once pressed
  const emptyBody = tried && !draft.trim();
  const noNote = tried && tell && !note.trim();

  function startEditing(body = current!.body) {
    setEditing({ base: current!.version, draft: body });
    setTab("write");
  }

  function stopEditing() {
    setEditing(null);
    setNote("");
    setTell(false);
    setConflict(false);
    setDiscarding(false);
  }

  /** Other errors show in the confirm dialog; a newer version closes it and says so above the editor. */
  async function confirmPublish() {
    try {
      await publish.mutateAsync({ baseVersion: editing!.base, body: draft, note: note.trim() || undefined, tellEveryone: tell });
      stopEditing();
      toast.success(tell ? "The new rules are published, and everyone was told." : "The new rules are published.");
    } catch (error) {
      if (!(error instanceof ApiError && error.problem?.code === "RULES_CHANGED")) throw error;
      setConflict(true);
    }
  }

  /** RU-3: unsaved edits are never replaced without asking. */
  function copyToEditor(version: number) {
    if (dirty) setReplacing(version);
    else void copyNow(version);
  }

  async function copyNow(version: number) {
    try {
      const v = await fetchRulesVersion(version);
      startEditing(v.body);
      setViewing(null);
      toast.success(`Version ${version} is in the editor. Nothing changes until you publish.`);
    } catch {
      toast.error(`Couldn't open version ${version}. Try again.`);
    }
  }

  return (
    <>
      <div className="max-w-prose">
      <PageHeader title="Community rules" level={2}
                  description={<>What everyone sees at <a href="/rules" target="_blank" rel="noreferrer" className="text-link underline">/rules</a>. Last updated {formatDateTime(current.publishedAt)}.</>}
                  actions={!editing && <Button onClick={() => startEditing()}>Edit</Button>} />
      </div>

      {!editing ? (
        <section aria-label="Current rules" className="max-w-prose rounded-xl border p-5">
          <Markdown className={RULES_STYLE}>{current.body}</Markdown>
        </section>
      ) : (
        <section aria-label="Edit the rules" className="max-w-prose space-y-4">
          {conflict && (
            <div role="alert" className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/40 bg-destructive/5 p-3 text-sm">
              <span className="flex-1">Another admin updated the rules since you opened them. Copy your text, then reload.</span>
              <Button size="sm" variant="outline" onClick={() => void copyText(draft, "Your text", { select: "rules-body" })}>Copy</Button>
              <Button size="sm" variant="outline" onClick={() => { stopEditing(); }}>Reload</Button>
            </div>
          )}
          <div role="tablist" aria-label="Editor" className="flex gap-1">
            {(["write", "preview"] as const).map((t) => (
              <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
                      className={tab === t ? "rounded-md bg-muted px-3 py-1.5 text-sm font-medium" : "rounded-md px-3 py-1.5 text-sm hover:bg-muted"}>
                {t === "write" ? "Write" : "Preview"}
              </button>
            ))}
          </div>
          {tab === "write" ? (
            <div className="grid gap-1">
              <label htmlFor="rules-body" className="sr-only">Rules, in Markdown</label>
              <Textarea id="rules-body" rows={22} className="font-mono leading-relaxed md:text-sm" value={draft} aria-invalid={(long && tooLong) || emptyBody || undefined}
                        aria-describedby={["rules-hint", counterShown(textLength(draft), MAX_BODY) && "rules-count", long && tooLong && "rules-error", emptyBody && "rules-empty"].filter(Boolean).join(" ")}
                        onChange={(e) => setEditing({ ...editing, draft: e.target.value })} />
              <p id="rules-hint" className="text-xs text-muted-foreground">Markdown: ## for a rule's heading, - for a list.</p>
              {/* F1355-3: the shared counter (PT-31), from 80 % of the limit */}
              <CharacterCount id="rules-count" length={textLength(draft)} limit={MAX_BODY} />
              {long && tooLong && <span id="rules-error" className="text-xs font-medium text-destructive-ink">{overLimitError(textLength(draft), MAX_BODY)}</span>}
              {emptyBody && <span id="rules-empty" className="text-xs font-medium text-destructive-ink">Fill this in.</span>}
            </div>
          ) : (
            <div role="tabpanel" aria-label="Preview" className="rounded-xl border p-5">
              {draft.trim() ? <Markdown className={RULES_STYLE}>{draft}</Markdown> : <p className="text-sm text-muted-foreground">Nothing to preview yet.</p>}
            </div>
          )}
          <div className="grid gap-1">
            <label htmlFor="rules-note" className="text-sm font-medium">What changed {tell ? "" : <span className="font-normal text-muted-foreground">(optional)</span>}</label>
            <Input id="rules-note" maxLength={MAX_NOTE} value={note} required={tell} onChange={(e) => setNote(e.target.value)}
                   aria-invalid={noNote || undefined} aria-describedby={noNote ? "rules-note-error" : undefined}
                   placeholder="Shown under the date on /rules" />
            {noNote && <span id="rules-note-error" className="text-xs font-medium text-destructive-ink">Say what changed, so the notice tells people something.</span>}
          </div>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox className="mt-0.5" checked={tell} onCheckedChange={(checked) => setTell(checked)} />
            <span>Tell everyone<br /><span className="text-muted-foreground">An in-app notice with what changed. People can turn these off.</span></span>
          </label>
          {discarding ? (
            <div role="group" aria-label="Discard your changes?" className="flex flex-wrap items-center gap-2 rounded-xl border p-3 text-sm">
              <span className="flex-1 font-medium">Discard your changes?</span>
              <Button size="sm" variant="outline" onClick={stopEditing}>Discard</Button>
              <Button size="sm" variant="ghost" onClick={() => setDiscarding(false)}>Keep editing</Button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button busy={publish.isPending} onClick={() => {
                if (publish.isPending || !editing || unchanged) return;            // unchanged: the line below says so
                setTried(true);
                if (!draft.trim() || tooLong) {
                  if (tooLong) setLong(true);
                  setTab("write"); setTimeout(() => document.getElementById("rules-body")?.focus()); return;
                }
                if (tell && !note.trim()) { document.getElementById("rules-note")?.focus(); return; }
                setConfirming(true);
              }}>Publish</Button>
              <Button variant="ghost" onClick={() => (dirty ? setDiscarding(true) : stopEditing())}>Discard changes</Button>
            </div>
          )}
          {unchanged && <p className="text-xs text-muted-foreground">Nothing to publish: edit the rules first.</p>}
        </section>
      )}

      <section aria-labelledby="rules-history" className="mt-10 max-w-prose">
        <h3 id="rules-history" className="mb-3 text-lg font-bold">History</h3>
        {failedLoad(historyQuery, "the earlier versions", { compact: true }) ?? <ol className="divide-y rounded-xl border">
          {(history ?? []).map((v) => (
            <li key={v.version} className="flex flex-wrap items-center gap-x-4 gap-y-1 p-3 text-sm">
              <div className="min-w-0 flex-1">
                <p><span className="font-medium">{formatDateTime(v.publishedAt)}</span>
                  <span className="text-muted-foreground"> · {v.publishedBy ? v.publishedBy.displayName ?? v.publishedBy.login : "The approved text"}</span>
                  {v.version === current.version && <span className="text-muted-foreground"> · current</span>}</p>
                {v.note && <p dir="auto" className="text-muted-foreground">{v.note}</p>}
              </div>
              <Button size="sm" variant="ghost" onClick={() => void fetchRulesVersion(v.version).then(setViewing, () => toast.error(`Couldn't open version ${v.version}. Try again.`))}>View</Button>
              <Button size="sm" variant="ghost" onClick={() => copyToEditor(v.version)}>Copy to editor</Button>
            </li>
          ))}
        </ol>}
      </section>

      <ConfirmDialog action="publish the rules" open={confirming} onClose={() => setConfirming(false)} tone="default" title="Publish the new rules?"
                     description={`Everyone sees them at once.${tell ? " Everyone also gets a notice with what changed." : ""}`}
                     confirmLabel="Publish" busyLabel="Publishing…" cancelLabel="Keep editing" onConfirm={confirmPublish} />

      <Dialog open={!!viewing} onOpenChange={(open) => { if (!open) setViewing(null); }}>
        <DialogContent className="sm:max-w-2xl">
          {viewing && (
            <>
              <DialogHeader>
                <DialogTitle>Version {viewing.version} · {formatDateTime(viewing.publishedAt)}</DialogTitle>
                <DialogDescription dir="auto">{viewing.note ?? (viewing.publishedBy ? "No note." : "The approved text.")}</DialogDescription>
              </DialogHeader>
              <Markdown className={RULES_STYLE}>{viewing.body}</Markdown>
              <DialogFooter>
                <Button variant="ghost" onClick={() => setViewing(null)}>Close</Button>
                <Button variant="outline" onClick={() => copyToEditor(viewing.version)}>Copy to editor</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog action="copy that version" open={replacing !== null} onClose={() => setReplacing(null)} tone="default" title="Replace your changes?"
                     description={`Version ${replacing} takes the place of what's in the editor. Your changes are lost.`}
                     confirmLabel="Replace" cancelLabel="Keep my changes" onConfirm={async () => { await copyNow(replacing!); }} />

      <ConfirmDialog action="leave" open={blocker.blocked} title="Leave without publishing?" description="Your changes to the rules will be lost."
                     confirmLabel="Leave" cancelLabel="Stay"
                     onConfirm={async () => { leaving.current = true; blocker.proceed(); }}
                     onClose={() => { if (!leaving.current) blocker.stay(); leaving.current = false; }} />
    </>
  );
}
