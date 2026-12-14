import { useSearchParams } from "@/shared/navigation";
import { PageHeader } from "@/shared/ui/PageHeader";

const WORDS: Record<string, string> = {
  app: "Clubroom doesn't know the app that sent you here: it may have been deleted, or its link is wrong.",
  address: "The app asked to send you back to an address it didn't register with Clubroom, so Clubroom stopped here to keep your account safe.",
  request: "The app's login link is missing something Clubroom needs.",
};

/**
 * /oauth/error (DV-39, #1026): where the authorization server sends someone whose login request can't go back to its
 * app (AuthorizationErrorHandler). Public: it's reached before or without a Clubroom login.
 */
export function OAuthErrorPage() {
  const [params] = useSearchParams();
  const what = params.get("what") ?? "request";
  return (
    <div className="mx-auto max-w-md py-10">
      <PageHeader title="This app's login didn't work" />
      <div className="space-y-3 text-sm">
        <p>{Object.hasOwn(WORDS, what) ? WORDS[what] : WORDS.request}</p>
        <p>Go back to the app and try again. If it keeps happening, tell the app's maker.</p>
      </div>
    </div>
  );
}
