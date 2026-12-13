import { RotateCwIcon } from "lucide-react";
import { appVersion, useChangelog } from "@/features/platform";
import { Link } from "@/shared/navigation";
import { Button } from "@/shared/ui/button";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Part } from "./Part";

const LINKS = [
  { to: "/status", label: "Status", about: "Whether each part of Clubroom works right now" },
  { to: "/changelog", label: "What's new", about: "What changed in each release" },
  { to: "/rules", label: "Community rules", about: "How we treat each other here" },
  { to: "/support", label: "Help & feedback", about: "Ask a question, report a problem or suggest something" },
];

/**
 * Settings › About (#1127, settings-map.md SM-1): the version, the pages about Clubroom itself, and Reload Clubroom
 * (TZ-5) for an installed app with no address bar. Show tips again (QS-6) waits for tips stored on the server; the
 * support address waits for #1321's mail routing.
 */
export function AboutSettings() {
  const { data } = useChangelog();
  return (
    <>
      <PageHeader title="About" />
      <div className="space-y-8">
        <Part id="version" title="Version">
          <p className="text-sm">{appVersion(data?.current)}</p>
        </Part>
        <Part id="pages" title="About Clubroom">
          <ul className="divide-y rounded-xl border text-sm">
            {LINKS.map(({ to, label, about }) => (
              <li key={to}>
                <Link to={to} className="flex flex-col gap-0.5 px-4 py-3 hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">
                  <span className="font-medium">{label}</span>
                  <span className="text-muted-foreground">{about}</span>
                </Link>
              </li>
            ))}
          </ul>
        </Part>
        <Part id="reload" title="Reload Clubroom">
          <p className="text-sm text-muted-foreground">Loads Clubroom again, for when something looks stuck. Messages you haven't sent are kept.</p>
          <Button variant="outline" onClick={() => window.location.reload()}><RotateCwIcon aria-hidden="true" /> Reload Clubroom</Button>
        </Part>
      </div>
    </>
  );
}
