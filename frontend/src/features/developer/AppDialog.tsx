import { type FormEvent, useState } from "react";
import { isolate } from "@/shared/lib/bidi";
import { Button } from "@/shared/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { Textarea } from "@/shared/ui/textarea";
import { type App, type RegisteredApp, useRegisterApp, useUpdateApp } from "./api";
import { RadioFieldset, RadioOption } from "@/shared/ui/radio-group";
import { CharacterCount, overLimitError, textLength } from "@/shared/ui/CharacterCount";
import { toastError } from "@/shared/ui/toastError";
import { differs, useDiscardGuard } from "@/shared/ui/discardGuard";

/**
 * Registering an OAuth app, or editing one (E20-S04). What people see when asked to let it in: its name, what it is
 * for, its homepage. Its kind is chosen once: confidential apps keep a secret on a server; public ones can't.
 */
export function AppDialog({ app, onClose, onRegistered }: {
  app?: App;
  onClose: () => void;
  onRegistered: (registered: RegisteredApp) => void;
}) {
  const register = useRegisterApp();
  const update = useUpdateApp();
  const [name, setName] = useState(app?.name ?? "");
  const [description, setDescription] = useState(app?.description ?? "");
  const [long, setLong] = useState(false);                 // FM-1: tried to save a description over the limit
  const [homepageUrl, setHomepageUrl] = useState(app?.homepageUrl ?? "");
  const [redirectUris, setRedirectUris] = useState((app?.redirectUris ?? []).join("\n"));
  const [confidential, setConfidential] = useState(app?.confidential ?? true);
  const uris = redirectUris.split("\n").map((u) => u.trim()).filter(Boolean);
  const busy = register.isPending || update.isPending;
  const [tried, setTried] = useState(false);                         // #1702 (PT-30): what's missing, at its field
  const noName = tried && name.trim() === "";
  const noUris = tried && uris.length === 0;
  // PT-33 (#1638): changes to the app aren't dropped without asking
  const [opened] = useState(() => ({ name, description, homepageUrl, redirectUris, confidential }));
  const guard = useDiscardGuard({ changed: differs({ name, description, homepageUrl, redirectUris, confidential }, opened),
    line: "Your changes to this app will be lost.", close: onClose });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (name.trim() === "" || uris.length === 0) {
      setTried(true);
      document.getElementById(name.trim() === "" ? "app-name" : "app-redirects")?.focus();
      return;
    }
    if (textLength(description) > 500) { setLong(true); document.getElementById("app-description")?.focus(); return; }   // FM-1
    const input = { name: name.trim(), description, homepageUrl, redirectUris: uris, confidential };
    try {
      if (app?.id) {
        await update.mutateAsync({ appId: app.id, ...input });
        onClose();
      } else {
        onRegistered(await register.mutateAsync(input));
      }
    } catch (error) {
      toastError(error, "save the app");
    }
  }

  return (
    <>
    <Dialog open onOpenChange={guard.onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{app ? `Edit ${isolate(app.name)}` : "Register an app"}</DialogTitle>
          <DialogDescription>People see these when your app asks to use Clubroom as them.</DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => void submit(e)} className="space-y-4">
          <Field>
            <FieldLabel htmlFor="app-name">Name</FieldLabel>
            <Input id="app-name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)}
                   aria-invalid={noName || undefined} aria-describedby={noName ? "app-name-error" : undefined} />
            {noName && <p id="app-name-error" className="text-xs font-medium text-destructive-ink">Give the app a name.</p>}
          </Field>
          <Field>
            <FieldLabel htmlFor="app-description">What it does (optional)</FieldLabel>
            <Textarea id="app-description" rows={2} value={description} onChange={(e) => setDescription(e.target.value)}
                      aria-invalid={(long && textLength(description) > 500) || undefined} aria-describedby={long && textLength(description) > 500 ? "app-description-count app-description-error" : "app-description-count"} />
            <CharacterCount id="app-description-count" length={textLength(description)} limit={500} />
            {long && textLength(description) > 500 && <span id="app-description-error" className="text-xs font-medium text-destructive-ink">{overLimitError(textLength(description), 500)}</span>}
          </Field>
          <Field>
            <FieldLabel htmlFor="app-homepage">Homepage (optional)</FieldLabel>
            <Input id="app-homepage" type="url" placeholder="https://" value={homepageUrl} onChange={(e) => setHomepageUrl(e.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor="app-redirects">Redirect URIs</FieldLabel>
            <Textarea id="app-redirects" rows={3} className="font-mono text-base sm:pointer-fine:text-xs" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={redirectUris}
                      placeholder="https://myapp.example/callback" onChange={(e) => setRedirectUris(e.target.value)}
                      aria-invalid={noUris || undefined} aria-describedby={noUris ? "app-redirects-error" : undefined} />
            {noUris && <p id="app-redirects-error" className="text-xs font-medium text-destructive-ink">Add at least one redirect URI.</p>}
            <FieldDescription>
              One per line, up to five: where people come back after logging in. https://, http://localhost while you
              develop, or your mobile app's own scheme (com.example.app:/callback).
            </FieldDescription>
          </Field>
          {!app && (
            <RadioFieldset legend="Kind" value={confidential ? "confidential" : "public"} onValueChange={(kind) => setConfidential(kind === "confidential")}>
              <RadioOption value="confidential" label="Confidential" description="Runs on a server that keeps a secret." />
              <RadioOption value="public" label="Public" description="Runs in a browser or on a phone, where a secret can't be kept." />
            </RadioFieldset>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={guard.requestClose}>Cancel</Button>
            <Button type="submit" busy={busy}>{app ? "Save" : "Register"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    {guard.confirm}
    </>
  );
}
