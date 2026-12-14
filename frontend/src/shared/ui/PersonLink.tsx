import type { ReactNode } from "react";
import { Link } from "@/shared/navigation";
import { cn } from "@/shared/lib/utils";
import { isolate } from "@/shared/lib/bidi";

/**
 * A person's name as a link to their profile (E24-S03): a real link (open in a new tab works), and screen readers hear
 * "Profile of <name>". Without a login (an unknown or deleted author), just the name.
 */
export function PersonLink({ login, name, className, children, description }: {
  login?: string;
  name?: string;
  className?: string;
  children?: ReactNode;
  /**
   * R7F-2 (WCAG 2.5.3): read the link as it shows (a mention reads "@rui"), with this as its description, instead of
   * "Profile of …".
   */
  description?: string;
}) {
  // PT-8 (#1233): the name keeps its own direction without moving the words around it
  const content = <bdi>{children ?? name}</bdi>;
  if (!login) return <span className={className}>{content}</span>;
  return (
    <Link to={`/u/${login}`} aria-label={description === undefined ? `Profile of ${isolate(name ?? login)}` : undefined}
          aria-description={description}
          className={cn("hover:underline hover:underline-offset-4 focus-visible:underline", className)}>
      {content}
    </Link>
  );
}
