import { Link2Icon } from "lucide-react";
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

/** A link's icon: the generic one until favicons come (E42-S04). */
export function LinkIcon({ className }: { className?: string }) {
  return <Link2Icon aria-hidden="true" className={cn("size-4 shrink-0 text-muted-foreground", className)} />;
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
              {style !== "LABELS" && <LinkIcon className={style === "ICONS" ? "size-5 text-foreground" : undefined} />}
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
