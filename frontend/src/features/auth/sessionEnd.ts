import { LOG_OUT_CLEARS_DRAFTS, wipePeople } from "@/shared/lib/personStorage";
import { dropKeptForms } from "@/shared/lib/unsaved";
import { markLeavingHere } from "@/shared/lib/sessionTabs";

/**
 * How a session ends in this browser (SD-3, SD-5, #1188). Whatever ended it (Log out here or in another tab, or a page
 * restored from the back/forward cache after the session ended), every tab wipes the person's storage (drafts aside,
 * U-142 A) and loads the
 * Log in page from scratch: nothing of theirs stays in memory, in the cache or on screen for the next person.
 */
const CHANNEL = "clubroom-session";

/** The Log in page after a logout: "You've logged out.", and the 42 intra line when 42 was used (SD-5). */
export function loggedOutPath(usedFortyTwo: boolean): string {
  return `/login?loggedOut=${usedFortyTwo ? "42" : "1"}`;
}

function leave(usedFortyTwo: boolean, loggedOut = true) {
  wipePeople({ drafts: loggedOut && LOG_OUT_CLEARS_DRAFTS });   // U-190: drafts stay for now
  window.location.replace(loggedOutPath(usedFortyTwo));   // a full load, and Back doesn't return to the old page
}

/** This tab logged out: tell the others, then leave. */
export function endSessionHere(usedFortyTwo: boolean) {
  markLeavingHere();                                            // #1897: this tab goes to Log in, never reloads instead
  dropKeptForms();                                              // EF-1c: a logout keeps no form for the next person
  try {
    const channel = new BroadcastChannel(CHANNEL);
    channel.postMessage({ type: "logged-out", usedFortyTwo });
    channel.close();
  } catch { /* no BroadcastChannel: other tabs find out on their next request (a 401) */ }
  leave(usedFortyTwo);
}

/**
 * Run by the logged-in shell: another tab's logout ends this one too, and a page restored from the back/forward cache
 * asks the server first (`stillLoggedIn`), leaving when the session is gone. Returns the clean-up.
 */
export function watchSessionEnd(stillLoggedIn: () => Promise<boolean>): () => void {
  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (event: MessageEvent<{ type?: string; usedFortyTwo?: boolean }>) => {
      if (event.data?.type === "logged-out") leave(!!event.data.usedFortyTwo);
    };
  } catch { /* not supported */ }
  const onShow = (event: PageTransitionEvent) => {
    if (!event.persisted) return;
    void stillLoggedIn().then((yes) => { if (!yes) leave(false, false); }, () => undefined);
  };
  window.addEventListener("pageshow", onShow);
  return () => {
    channel?.close();
    window.removeEventListener("pageshow", onShow);
  };
}
