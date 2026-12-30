import { useState } from "react";
import { isolate } from "@/shared/lib/bidi";
import { toast } from "sonner";
import { Link } from "@/shared/navigation";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { useAdminTopics, useModeratorAction, useModerators, useSaveTopic } from "./api";
import { toastError } from "@/shared/ui/toastError";
import { failedLoad } from "@/shared/ui/failedLoad";

/** Admin › Community (E32-S01): the Community tab's topics; add, rename and archive them. */
export function CommunityTopicsPage() {
  const topicsQuery = useAdminTopics();
  const { data: topics, isPending } = topicsQuery;
  const save = useSaveTopic();
  const [name, setName] = useState("");
  const [noName, setNoName] = useState(false);
  const [description, setDescription] = useState("");
  const onError = (e: Error) => toastError(e, "save the topic");
  const moderatorsQuery = useModerators();
  const moderators = moderatorsQuery.data;
  const moderatorAction = useModeratorAction();
  const [login, setLogin] = useState("");
  const [noLogin, setNoLogin] = useState(false);
  return (
    <>
      <PageHeader title="Community" description="The topics of Community, where everyone can post."
                  actions={<Link to="/admin/community-emoji" className={buttonVariants({ variant: "outline", size: "sm" })}>Community emoji</Link>} />
      <form className="mb-6 flex max-w-2xl flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (save.isPending) return;
              if (!name.trim()) { setNoName(true); document.getElementById("new-topic-name")?.focus(); return; }   // #1702 (PT-30)
              save.mutate({ name, description }, { onSuccess: () => { setName(""); setDescription(""); }, onError });
            }}>
        <Input id="new-topic-name" aria-label="New topic's name" placeholder="New topic" value={name} maxLength={40} onChange={(e) => { setName(e.target.value); setNoName(false); }} className="w-40 max-w-full"
               aria-invalid={noName || undefined} aria-describedby={noName ? "new-topic-name-error" : undefined} />
        <Input aria-label="Its description" placeholder="Description (optional)" value={description} maxLength={200}
               // AE-6: a 12rem start that may shrink: at 390 px and 200 % the row is narrower than that (it was 417 px wide)
               onChange={(e) => setDescription(e.target.value)} className="min-w-0 flex-1 basis-48" />
        <Button type="submit" busy={save.isPending}>Add topic</Button>
        {noName && <p id="new-topic-name-error" className="basis-full text-xs font-medium text-destructive-ink">Give the topic a name.</p>}
      </form>
      {isPending ? <Skeleton className="h-32 max-w-2xl" /> : failedLoad(topicsQuery, "the topics", { compact: true }) ?? (
        <ul aria-label="Topics" className="max-w-2xl divide-y rounded-xl border">
          {(topics ?? []).map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
              <div className="min-w-0">
                <p className="font-medium">{t.name} {t.archived && <span className="text-xs text-muted-foreground">(archived)</span>}</p>
                {t.description && <p dir="auto" className="text-muted-foreground">{t.description}</p>}
              </div>
              {/* P1702-5a (as RM-1): only the pressed row is busy; the others wait (aria-disabled) */}
              <Button variant="outline" size="sm" busy={save.isPending && (save.variables as { id?: string } | undefined)?.id === t.id}
                      aria-disabled={(save.isPending && (save.variables as { id?: string } | undefined)?.id !== t.id) || undefined}
                      onClick={() => { if (!save.isPending) save.mutate({ id: t.id, archived: !t.archived }, { onError }); }}>
                {t.archived ? "Restore" : "Archive"}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <section aria-labelledby="moderators-heading" className="mt-10 max-w-2xl space-y-3">
        <h3 id="moderators-heading" className="font-semibold">Moderators</h3>
        <p className="text-sm text-muted-foreground">
          Besides admins, these people remove posts and messages in the Community and handle its reports.
        </p>
        {/* AE-6: wraps, so a narrow window puts Appoint below the field instead of cutting its placeholder */}
        <form className="flex flex-wrap gap-2" onSubmit={(e) => {
          e.preventDefault();
          const who = login.trim();
          if (moderatorAction.isPending) return;
          if (!who) { setNoLogin(true); document.getElementById("new-moderator-login")?.focus(); return; }   // #1702 (PT-30)
          // CO-7 (#1064): appointing and dismissing say they're done (the person's own notice comes with #1353)
          moderatorAction.mutate({ appoint: who }, { onSuccess: () => { setLogin(""); toast.success(`${isolate(`@${who}`)} is a Community moderator.`); }, onError });
        }}>
          <Input id="new-moderator-login" aria-invalid={noLogin || undefined} aria-describedby={noLogin ? "new-moderator-login-error" : undefined}
                 aria-label="Login of the new moderator" placeholder="Their login" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={login} onChange={(e) => { setLogin(e.target.value); setNoLogin(false); }} className="w-48 max-w-full" />
          <Button type="submit" busy={moderatorAction.isPending}>Appoint</Button>
        </form>
        {noLogin && <p id="new-moderator-login-error" className="text-xs font-medium text-destructive-ink">Fill this in.</p>}
        {failedLoad(moderatorsQuery, "the moderators", { compact: true })}
        {!!moderators?.length && (
          <ul aria-label="Moderators" className="divide-y rounded-xl border">
            {moderators.map((m) => (
              <li key={m.person?.id} className="flex items-center justify-between gap-2 p-3 text-sm">
                {/* PH-3: a long name wraps instead of pushing Dismiss off a phone */}
                <span className="min-w-0 break-words">{m.person?.displayName ?? m.person?.login} <span className="text-muted-foreground">@{m.person?.login}</span></span>
                <Button variant="outline" size="sm"
                        busy={moderatorAction.isPending && (moderatorAction.variables as { dismiss?: string } | undefined)?.dismiss === m.person?.id}
                        aria-disabled={(moderatorAction.isPending && (moderatorAction.variables as { dismiss?: string } | undefined)?.dismiss !== m.person?.id) || undefined}
                        onClick={() => {
                          if (moderatorAction.isPending) return;
                          const name = m.person?.displayName ?? m.person?.login ?? "They";   // F1064-3: captured before the row goes
                          moderatorAction.mutate({ dismiss: m.person?.id ?? "" },
                            { onSuccess: () => toast.success(`${isolate(name)} ${name === "They" ? "are" : "is"} no longer a Community moderator.`), onError });
                        }}>
                  Dismiss
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
