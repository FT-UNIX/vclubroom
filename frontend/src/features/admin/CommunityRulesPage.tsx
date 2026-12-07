import { useEffect, useState } from "react";
import { useBlocker } from "react-router";
import { toast } from "sonner";
import { useCommunityRules } from "@/features/platform";
import { ApiError } from "@/shared/api/errors";
import { formatDateTime } from "@/shared/lib/dates";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Markdown } from "@/shared/ui/Markdown";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Textarea } from "@/shared/ui/textarea";
import { fetchRulesVersion, type RulesVersion, usePublishRules, useRulesHistory } from "./api";

const MAX_BODY = 20_000;
const MAX_NOTE = 300;
const RULES_STYLE = "space-y-4 text-base [&_h2]:pt-4 [&_h2]:text-xl";

/**
 * /admin/rules (E42-S10): the community rules as /rules shows them, then Edit: Markdown with a preview, an optional
 * "what changed" note (required to tell everyone), Publish after a confirm. Every version stays in the history, to view or
 * copy back into the editor. Flow and copy: design lead.
 */
export function CommunityRulesPage() {
  const { data: current } = useCommunityRules();
  const { data: history } = useRulesHistory();
  const publish = usePublishRules();
  const [editing, setEditing] = useState<{ base: number; draft: string } | null>(null);
  const [tab, setTab] = useState<"write" | "preview">("write");
  const [note, setNote] = useState("");
  const [tell, setTell] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [viewing, setViewing] = useState<RulesVersion | null>(null);
  const [discarding, setDiscarding] = useState(false);

  const dirty = !!editing && !!current && (editing.draft.trim() !== current.body.trim() || note.trim() !== "");
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  if (!current) return null;
  const draft = editing?.draft ?? "";
  const tooLong = draft.length > MAX_BODY;
  const unchanged = draft.trim() === current.body.trim();
  const canPublish = !!editing && !!draft.trim() && !tooLong && !unchanged && (!tell || !!note.trim());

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

  async function confirmPublish() {
    try {
      await publish.mutateAsync({ baseVersion: editing!.base, body: draft, note: note.trim() || undefined, tellEveryone: tell });
      stopEditing();
      toast.success(tell ? "The new rules are published, and everyone was told." : "The new rules are published.");
    } catch (error) {
      if (error instanceof ApiError && error.problem?.code === "RULES_CHANGED") setConflict(true);
      else toast.error((error as Error).message);
    } finally {
      setConfirming(false);
    }
  }

  async function copyToEditor(version: number) {
    try {
      const v = await fetchRulesVersion(version);
      startEditing(v.body);
      setViewing(null);
      toast.success(`Version ${version} is in the editor. Nothing changes until you publish.`);
    } catch (error) {
      toast.error((error as Error).message);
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
              <span className="flex-1">Someone updated the rules since you opened them. Copy your text, then reload.</span>
              <Button size="sm" variant="outline" onClick={() => void navigator.clipboard.writeText(draft).then(() => toast.success("Your text is copied."))}>Copy</Button>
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
              <Textarea id="rules-body" rows={22} className="font-mono leading-relaxed md:text-[13px]" value={draft} aria-invalid={tooLong || !draft.trim()}
                        onChange={(e) => setEditing({ ...editing, draft: e.target.value })} />
              <p className={tooLong ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                Markdown: ## for a rule's heading, - for a list. {draft.length.toLocaleString("en-GB")} / {MAX_BODY.toLocaleString("en-GB")} characters.
              </p>
            </div>
          ) : (
            <div role="tabpanel" aria-label="Preview" className="rounded-xl border p-5">
              {draft.trim() ? <Markdown className={RULES_STYLE}>{draft}</Markdown> : <p className="text-sm text-muted-foreground">Nothing to preview yet.</p>}
            </div>
          )}
          <div className="grid gap-1">
            <label htmlFor="rules-note" className="text-sm font-medium">What changed {tell ? "" : <span className="font-normal text-muted-foreground">(optional)</span>}</label>
            <Input id="rules-note" maxLength={MAX_NOTE} value={note} required={tell} onChange={(e) => setNote(e.target.value)}
                   placeholder="Shown under the date on /rules" />
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={tell} onChange={(e) => setTell(e.target.checked)} />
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
              <Button disabled={!canPublish || publish.isPending} onClick={() => setConfirming(true)}>Publish</Button>
              <Button variant="ghost" onClick={() => (dirty ? setDiscarding(true) : stopEditing())}>Discard changes</Button>
            </div>
          )}
          {unchanged && <p className="text-xs text-muted-foreground">Change the rules to publish a new version.</p>}
          {tell && !note.trim() && <p className="text-xs text-muted-foreground">Say what changed to tell everyone.</p>}
        </section>
      )}

      <section aria-labelledby="rules-history" className="mt-10 max-w-prose">
        <h3 id="rules-history" className="mb-3 text-lg font-bold">History</h3>
        <ol className="divide-y rounded-xl border">
          {(history ?? []).map((v) => (
            <li key={v.version} className="flex flex-wrap items-center gap-x-4 gap-y-1 p-3 text-sm">
              <div className="min-w-0 flex-1">
                <p><span className="font-medium">{formatDateTime(v.publishedAt)}</span>
                  <span className="text-muted-foreground"> · {v.publishedBy ? v.publishedBy.displayName ?? v.publishedBy.login : "The approved text"}</span>
                  {v.version === current.version && <span className="text-muted-foreground"> · current</span>}</p>
                {v.note && <p className="text-muted-foreground">{v.note}</p>}
              </div>
              <Button size="sm" variant="ghost" onClick={() => void fetchRulesVersion(v.version).then(setViewing, (e: Error) => toast.error(e.message))}>View</Button>
              <Button size="sm" variant="ghost" onClick={() => void copyToEditor(v.version)}>Copy to editor</Button>
            </li>
          ))}
        </ol>
      </section>

      <Dialog open={confirming} onOpenChange={(open) => { if (!open) setConfirming(false); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Publish the new rules?</DialogTitle>
            <DialogDescription>Everyone sees them at once.{tell ? " Everyone also gets a notice with what changed." : ""}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirming(false)}>Keep editing</Button>
            <Button disabled={publish.isPending} onClick={() => void confirmPublish()}>Publish</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!viewing} onOpenChange={(open) => { if (!open) setViewing(null); }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          {viewing && (
            <>
              <DialogHeader>
                <DialogTitle>Version {viewing.version} · {formatDateTime(viewing.publishedAt)}</DialogTitle>
                <DialogDescription>{viewing.note ?? (viewing.publishedBy ? "No note." : "The approved text.")}</DialogDescription>
              </DialogHeader>
              <Markdown className={RULES_STYLE}>{viewing.body}</Markdown>
              <DialogFooter>
                <Button variant="ghost" onClick={() => setViewing(null)}>Close</Button>
                <Button variant="outline" onClick={() => void copyToEditor(viewing.version)}>Copy to editor</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={blocker.state === "blocked"} onOpenChange={(open) => { if (!open) blocker.reset?.(); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Leave without publishing?</DialogTitle>
            <DialogDescription>Your changes to the rules will be lost.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => blocker.reset?.()}>Stay</Button>
            <Button variant="outline" onClick={() => blocker.proceed?.()}>Leave</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
