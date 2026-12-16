import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { Link } from "@/shared/navigation";
import { buttonVariants } from "@/shared/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";

export const DEAD_LINK_TITLE = "This login link doesn't work any more";

/**
 * #1400 (SD-9, shared-devices.md /sign-in-link): the admin's link this login came from doesn't work any more (used
 * elsewhere, or too old). The same state on the code step (#1400) and on /sign-in-link itself (691-2, failure-copy.md:295).
 * Its title takes focus (PT-2).
 */
export function DeadLink() {
  const queryClient = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="mx-auto max-w-sm py-10">
      <Card>
        <CardHeader>
          <CardTitle className="text-xl">
            <h1 ref={heading} tabIndex={-1} className="outline-hidden">{DEAD_LINK_TITLE}</h1>
          </CardTitle>
          <CardDescription>It was already used, or it's too old. Ask for a new one, and say an admin sent you a link.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <Link to="/cant-log-in?what=OTHER" className={buttonVariants({ className: "w-full" })}>Can't log in?</Link>
          <Link to="/login" className={buttonVariants({ variant: "outline", className: "w-full" })}
                onClick={() => queryClient.setQueryData(["auth", "two-factor"], false)}>Go to the login page</Link>
        </CardContent>
      </Card>
    </div>
  );
}
