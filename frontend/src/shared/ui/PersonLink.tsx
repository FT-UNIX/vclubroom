import type { ReactNode } from "react";
import { Link } from "@/shared/navigation";
import { cn } from "@/shared/lib/utils";

/**
 * A person's name as a link to their profile (E24-S03): a real link (open in a new tab works), and screen readers hear
 * "Profile of <name>". Without a login (an unknown or deleted author), just the name.
 */
export function PersonLink({ login, name, className, children }: {
  login?: string;
  name?: string;
  className?: string;
  children?: ReactNode;
}) {
  const content = children ?? name;
  if (!login) return <span className={className}>{content}</span>;
  return (
    <Link to={`/u/${login}`} aria-label={`Profile of ${name ?? login}`}
          className={cn("hover:underline hover:underline-offset-4 focus-visible:underline", className)}>
      {content}
    </Link>
  );
}
