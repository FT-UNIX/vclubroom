import { Link2Icon } from "lucide-react";
import { useState } from "react";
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

/**
 * A link's icon (E42-S04): the site's own, fetched and resized by our server (never loaded from the site), shown once
 * it has loaded; the generic link icon until then, and for good when the site has none.
 */
export function LinkIcon({ url, className }: { url?: string; className?: string }) {
  const host = iconHost(url);
  const [state, setState] = useState<{ host: string; loaded: boolean; failed: boolean }>({ host, loaded: false, failed: false });
  const current = state.host === host ? state : { host, loaded: false, failed: false };
  const size = cn("size-4 shrink-0", className);
  return (
    <span className="relative inline-flex shrink-0">
      {!current.loaded && <Link2Icon aria-hidden="true" className={cn(size, "text-muted-foreground")} />}
      {host && !current.failed && (
        <img src={`/api/link-icons/${encodeURIComponent(host)}`} srcSet={`/api/link-icons/${encodeURIComponent(host)}?size=64 2x`}
             alt="" aria-hidden="true" loading="lazy" draggable={false}
             className={cn(size, "rounded-sm object-contain", !current.loaded && "absolute inset-0 opacity-0")}
             onLoad={() => setState({ host, loaded: true, failed: false })}
             onError={() => setState({ host, loaded: false, failed: true })} />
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
               className={cn("inline-flex items-center gap-1.5 rounded-md outline-none focus-visible:outline-2 focus-visible:outline-ring",
                 style === "ICONS" ? "size-9 justify-center hover:bg-muted pointer-coarse:size-11" : "pointer-coarse:min-h-11")}>
              {style !== "LABELS" && <LinkIcon url={link.url} className={style === "ICONS" ? "size-5 text-foreground" : undefined} />}
              {style !== "ICONS" && (
                <>
                  <span className="underline underline-offset-4">{label}</span>
                  {link.label && <span className="font-mono text-xs text-muted-foreground">{host}</span>}
                </>
              )}
            </a>
          </li>
        );
      })}
    </ul>
  );
}
