import { Avatar, AvatarFallback, AvatarImage } from "./avatar";

/**
 * Club (or user) picture with initials as the fallback while loading or when there is none. alt stays empty where the
 * name is next to it (the usual case); give one where it isn't (E42-S01: "Profile picture of {name}").
 */
export function ClubAvatar({ name, url, size = "default", alt = "" }: {
  name: string;
  url?: string | null;
  size?: "sm" | "default" | "lg";
  alt?: string;
}) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word[0]!.toUpperCase()).join("");
  return (
    <Avatar size={size}>
      {url && <AvatarImage src={url} alt={alt} />}
      <AvatarFallback>{initials || "?"}</AvatarFallback>
    </Avatar>
  );
}