import { Avatar, AvatarFallback, AvatarImage } from "./avatar";
import { initialsOf } from "@/shared/lib/initials";

/**
 * Club (or user) picture with initials as the fallback while loading or when there is none. alt stays empty where the
 * name is next to it (the usual case); give one where it isn't (E42-S01: "Profile picture of {name}"). People are
 * circles; clubs are rounded squares (shape "square", E42-S01), so the two never read as the same kind of thing.
 */
export function ClubAvatar({ name, url, size = "default", alt = "", shape = "circle", decorativeInitials = false }: {
  name: string;
  url?: string | null;
  size?: "sm" | "default" | "lg";
  alt?: string;
  shape?: "circle" | "square";
  /**
   * #1816: the initials drawn by CSS from a data attribute with an empty alternative (theme.css [data-initials]), so
   * they're no text in a control's name: the account menu's trigger, named "Account menu, Online".
   */
  decorativeInitials?: boolean;
}) {
  const initials = initialsOf(name);                                  // R8C-22: whole graphemes
  return (
    <Avatar size={size} data-shape={shape}
            className={shape === "square" ? "rounded-[22%] after:rounded-[22%] [&>*]:rounded-[22%]" : undefined}>
      {url && <AvatarImage src={url} alt={alt} />}
      {/* R7F-1: the name is next to it, so "AS Ana Silva" reads "Ana Silva" */}
      <AvatarFallback aria-hidden="true">
        {decorativeInitials ? <span data-initials={initials || "?"} /> : initials || "?"}
      </AvatarFallback>
    </Avatar>
  );
}