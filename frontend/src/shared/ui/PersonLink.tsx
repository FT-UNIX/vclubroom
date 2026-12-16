import type { ReactNode } from "react";
import { Link } from "@/shared/navigation";
import { cn } from "@/shared/lib/utils";

/**
 * A person's name as a link to their profile (E24-S03): a real link (open in a new tab works), named by what it shows,
 * with "Profile" as its description (E1233-5). The name sits in <bdi translate="no"> (PT-8). Without a login (a deleted author), just
 * the name.
 */
export function PersonLink({ login, name, className, children, description }: {
  login?: string;
  name?: string;
  className?: string;
  children?: ReactNode;
  /**
   * R7F-2 (WCAG 2.5.3): the link is read as it shows (a mention reads "@rui"), with this as its description instead
   * of "Profile".
   */
  description?: string;
}) {
  // PT-8 (#1233): the name keeps its own direction without moving the words around it
  const content = <bdi translate="no">{children ?? name}</bdi>;
  if (!login) return <span className={className}>{content}</span>;
  return (
    // E1233-5 (Q1224-2): the visible name is the link's name; "Profile" is said after it
    <Link to={`/u/${login}`} aria-description={description ?? "Profile"}
          className={cn("hover:underline hover:underline-offset-4 focus-visible:underline", className)}>
      {content}
    </Link>
  );
}
