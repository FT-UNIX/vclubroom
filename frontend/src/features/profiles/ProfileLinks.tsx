import { Link2Icon } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/shared/lib/utils";
import type { ProfileLook } from "./api";

export type LinkStyle = NonNullable<ProfileLook["linkStyle"]>;
type ProfileLink = NonNullable<ProfileLook["links"]>[number];

/** The address's host (github.com), for showing where a link really goes. */
export function hostOf(url?: string): string {
  try {
    return new URL(url ?? "").host.replace(/^www\./, "");
  } catch {
    return url ?? "";
  }
}

/** The host as the server keys icons (www. kept, lower case), or "" for an address it can't read. */
function iconHost(url?: string): string {
  try {
    return new URL(url ?? "").hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** After a miss, ask again after these waits (the server fetches a new site's icon right after the link is saved). */
const RETRY_AFTER_MS = [2_000, 5_000, 15_000];

/** "github.com/ana" → "https://github.com/ana": an address typed without a scheme is https ("host:443/x" is a port). */
export function withScheme(url: string): string {
  const trimmed = url.trim();
  return !trimmed || /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(trimmed) ? trimmed : `https://${trimmed.replace(/^\/+/, "")}`;
}

/**
 * A link's icon (E42-S04): the site's own, fetched and resized by our server (never loaded from the site), on a white
 * tile in both themes (favicons are drawn for light tabs); the generic link icon on a muted tile of the same size until
 * it has loaded, and for good when the site has none. 20 px (16 px icon), or 24 px (20 px icon) when links show as icons.
 */
export function LinkIcon({ url, large = false }: { url?: string; large?: boolean }) {
  const host = iconHost(url);
  const [state, setState] = useState<{ host: string; loaded: boolean; failed: boolean; tries: number }>({ host, loaded: false, failed: false, tries: 0 });
  const current = state.host === host ? state : { host, loaded: false, failed: false, tries: 0 };
  const glyph = large ? "size-5" : "size-4";
  // A link saved a moment ago: the server is still fetching its icon, so ask again a few times before giving up
  useEffect(() => {
    if (!current.failed || current.tries >= RETRY_AFTER_MS.length) return;
    const timer = window.setTimeout(() => setState({ host, loaded: false, failed: false, tries: current.tries + 1 }), RETRY_AFTER_MS[current.tries]);
    return () => window.clearTimeout(timer);
  }, [host, current.failed, current.tries]);
  const query = current.tries ? `try=${current.tries}` : "";
  const src = (size?: number) => `/api/link-icons/${encodeURIComponent(host)}${size || query ? "?" : ""}${[size ? `size=${size}` : "", query].filter(Boolean).join("&")}`;
  return (
    <span aria-hidden="true" data-loaded={current.loaded}
          className={cn("relative inline-flex shrink-0 items-center justify-center rounded-[5px] ring-1 ring-border",
            large ? "size-6" : "size-5", current.loaded ? "bg-white" : "bg-muted")}>
      {!current.loaded && <Link2Icon className={cn(glyph, "p-px text-muted-foreground")} />}
      {host && !current.failed && (
        <img key={current.tries} src={src()} srcSet={`${src(64)} 2x`}
             alt="" loading="lazy" draggable={false}
             className={cn(glyph, "object-contain", !current.loaded && "absolute opacity-0")}
             onLoad={() => setState({ host, loaded: true, failed: false, tries: current.tries })}
             onError={() => setState({ host, loaded: false, failed: true, tries: current.tries })} />
      )}
    </span>
  );
}

/**
 * Someone's links on their profile (E42-S03), as they chose: icon and label (the default), icons only, or labels only.
 * The host always shows (next to the label, or in the tooltip), so people see where a link goes. Icons only: the label
 * is the name. rel="me" lets other sites verify the link back.
 */
export function ProfileLinks({ links, style = "ICON_AND_LABEL" }: { links: ProfileLink[]; style?: LinkStyle }) {
  if (!links.length) return null;
  return (
    <ul aria-label="Links" className={cn("flex flex-wrap text-sm", style === "ICONS" ? "gap-1" : "gap-x-4 gap-y-1")}>
      {links.map((link) => {
        const host = hostOf(link.url);
        const label = link.label || host;
        return (
          <li key={link.url}>
            <a href={link.url} target="_blank" rel="me nofollow noopener noreferrer"
               aria-label={style === "ICONS" ? label : undefined} title={`${label} · ${host}`}
               className={cn("inline-flex items-center gap-1.5 rounded-md outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
                 // GP2-3a (#1810): a label and its domain wrap at 200% on a phone instead of widening the page
                 style === "ICONS" ? "size-9 justify-center hover:bg-muted pointer-coarse:size-11" : "max-w-full min-w-0 flex-wrap pointer-coarse:min-h-11")}>
              {style !== "LABELS" && <LinkIcon url={link.url} large={style === "ICONS"} />}
              {style !== "ICONS" && (
                <>
                  <span className="underline underline-offset-4">{label}</span>
                  {link.label && <span className="min-w-0 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{host}</span>}
                </>
              )}
            </a>
          </li>
        );
      })}
    </ul>
  );
}
