import { useQuery } from "@tanstack/react-query";
import { AREAS } from "./scopes";
import { RotateCwIcon } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { useMe } from "@/features/auth";
import { Link } from "@/shared/navigation";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { cn } from "@/shared/lib/utils";
import { Button, buttonVariants } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { limitsLine } from "./limits";
import { byName as byNameCollated } from "@/shared/lib/collate";

/** The parts of an OpenAPI 3 document this page reads. */
type Parameter = { name?: string; in?: string; required?: boolean; description?: string; schema?: { type?: string; $ref?: string; format?: string } };
type Operation = {
  operationId?: string; summary?: string; description?: string; tags?: string[]; parameters?: Parameter[];
  requestBody?: { content?: Record<string, { schema?: { $ref?: string; type?: string } }> };
  responses?: Record<string, { description?: string }>;
  /** Who may call it: the session (and CSRF), and for most, a token with a scope ({ bearer: ["forum:write"] }). */
  security?: Record<string, string[]>[];
};

/**
 * AP-1 (#1700): who can call an operation, in words. A token scope (the backend's OpenApiConfig.tokenScopes) with what
 * it covers, several joined with "or"; an /api/public operation needs no login; anything else is the app's own.
 */
export function accessOf(path: string, op: Operation): { scopes: string[]; line: ReactNode } {
  const scopes = [...new Set((op.security ?? []).flatMap((requirement) => requirement.bearer ?? []))];
  if (scopes.length) {
    const words = scopes.map((scope) => AREAS.find((area) => area.id === scope.split(":")[0])?.description).filter(Boolean);
    return {
      scopes,
      line: <>Token scope: {scopes.map((scope, i) => <span key={scope}>{i > 0 && " or "}<strong className="font-mono">{scope}</strong></span>)}
        {words.length > 0 && <span className="text-muted-foreground"> ({[...new Set(words)].join(" or ")})</span>}</>,
    };
  }
  if (path.startsWith("/api/public") || (op.security && op.security.length === 0)) return { scopes, line: "No login needed." };
  return { scopes, line: "Only from Clubroom itself: personal tokens can't call this." };
}

/** The description without the "Token scope: `…`." note the backend appends: the access line says it in words. */
const withoutScopeNote = (text?: string) => text?.replace(/\n*Token scope: `[^`]+`\.\s*$/, "").trim() || undefined;
type OpenApi = { tags?: { name: string; description?: string }[]; paths?: Record<string, Record<string, Operation>> };
type Row = { method: string; path: string; op: Operation };

const METHODS = ["get", "post", "put", "patch", "delete"] as const;
export const openApiKey = ["openapi"] as const;

/** AD-2's method chips: the word, always, in PT-4's status colours (link, live, amber, destructive) in both themes. */
const CHIP: Record<string, string> = {
  get: "text-link",
  post: "text-live-ink",
  // PT-4's amber: the --warning-ink token once it lands (CT-4), its light and dark values until then
  put: "text-[var(--warning-ink,#92400e)] dark:text-[var(--warning-ink,#fbbf24)]",
  patch: "text-[var(--warning-ink,#92400e)] dark:text-[var(--warning-ink,#fbbf24)]",
  delete: "text-destructive-ink",
};

/** F1368-1: springdoc's default names that don't read well once the "-controller" goes. */
const AREA_NAMES: Record<string, string> = {
  "Cant log in": "Can't log in",
  "O auth app": "OAuth apps",
  "O auth consent": "OAuth consent",
  "Ical feed": "iCal feed",
  "Rsvp": "RSVPs",
  "Ops": "Operations",
  "Me": "Your account",
  "Auth": "Logging in",
  "Sign in link": "Login links",
  "Sign in methods": "Login methods",
  "Two factor": "Two-factor login",
};

/** Springdoc names an untagged controller's area "club-event-controller"; until AD-14 tags them, "Club event". */
export function areaName(tag: string) {
  const words = tag.replace(/-controller$/, "").replace(/-/g, " ").trim();
  const name = words ? words[0]!.toUpperCase() + words.slice(1) : tag;
  return AREA_NAMES[name] ?? name;
}

const anchor = (tag: string) => `area-${tag.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
const schemaName = (ref?: string) => ref?.split("/").at(-1);

/** The areas, A to Z by name; each lists its operations in the document's order. */
export function areasOf(doc: OpenApi) {
  const rows = new Map<string, Row[]>();
  for (const { name } of doc.tags ?? []) rows.set(name, []);
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    for (const method of METHODS) {
      const op = item[method];
      if (!op) continue;
      const tag = op.tags?.[0] ?? "other";
      if (!rows.has(tag)) rows.set(tag, []);
      rows.get(tag)!.push({ method, path, op });
    }
  }
  const described = new Map((doc.tags ?? []).map((t) => [t.name, t.description]));
  return [...rows].filter(([, list]) => list.length > 0)
    .map(([tag, list]) => ({ tag, name: areaName(tag), description: described.get(tag), rows: list }))
    .sort((a, b) => byNameCollated(a.name, b.name));            // F1368-1: A to Z by the name shown
}

/**
 * /developers/api (#1368, api-docs.md AD-17): the v1.5.0 API reference, one page read straight from the server's
 * OpenAPI document, readable logged out. v1.6.0's full reference (#641) replaces it at the same address.
 */
export function ApiReferencePage() {
  usePageTitle("API reference");
  const { data: me } = useMe();
  const spec = useQuery({
    queryKey: openApiKey,
    queryFn: async (): Promise<OpenApi> => {
      const response = await fetch("/v3/api-docs", { headers: { accept: "application/json" } });
      if (!response.ok) throw new Error(`OpenAPI ${response.status}`);
      return response.json() as Promise<OpenApi>;
    },
    staleTime: Infinity,                                   // it changes only with a release
  });
  const areas = spec.data ? areasOf(spec.data) : [];

  // A link like /developers/api#getMe opens that row, once the rows are there
  useEffect(() => {
    if (!areas.length || !window.location.hash) return;
    const target = document.getElementById(decodeURIComponent(window.location.hash.slice(1)));
    if (target instanceof HTMLDetailsElement) target.open = true;
    target?.scrollIntoView?.();
  }, [areas.length]);

  const developer = "/settings/developer";
  return (
    <div className="mx-auto max-w-[840px] space-y-6 py-6">
      <header className="space-y-2">
        <h1 className="font-display text-3xl">Clubroom App API v1</h1>
        <p className="text-sm text-muted-foreground">Every endpoint, from the same OpenAPI file the server uses.</p>
        <div className="flex flex-wrap gap-2">
          <a href="/v3/api-docs" download className={cn(buttonVariants({ variant: "outline", size: "sm" }), "max-[480px]:w-full")}>Download OpenAPI (JSON)</a>
          <a href="/v3/api-docs.yaml" download className={cn(buttonVariants({ variant: "outline", size: "sm" }), "max-[480px]:w-full")}>Download OpenAPI (YAML)</a>
        </div>
      </header>

      <section aria-labelledby="getting-started" className="space-y-2 rounded-xl bg-muted p-4 text-sm">
        <h2 id="getting-started" className="font-semibold">Getting started</h2>
        <p>
          Send a personal token in the <code className="rounded bg-background px-1 font-mono text-foreground">Authorization: Bearer</code> header.
          Make one in <Link to={me ? developer : `/login?returnTo=${encodeURIComponent(developer)}`} className="text-link underline underline-offset-4">Settings › Developer</Link>.
        </p>
        <p>{limitsLine()}</p>
      </section>

      {spec.isPending ? (
        <div className="space-y-6" aria-busy="true">
          {[0, 1, 2].map((i) => <div key={i} className="space-y-2"><Skeleton className="h-6 w-48" /><Skeleton className="h-10" /><Skeleton className="h-10" /></div>)}
        </div>
      ) : !spec.data ? (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          The API reference couldn't load. Try again.
          <Button variant="outline" size="sm" aria-disabled={spec.isRefetching || undefined} onClick={() => { if (!spec.isRefetching) void spec.refetch(); }}>
            <RotateCwIcon aria-hidden="true" className={spec.isRefetching ? "animate-spin" : undefined} /> Try again
          </Button>
        </p>
      ) : (
        <>
          {/* F1368-2: phones get it folded, with the count; wider screens a list in 2 columns, 3 from 1024 px */}
          <nav aria-label="On this page" className="sm:hidden">   {/* F1368-3: a landmark on phones too */}
            <details className="text-sm">
              <summary className="cursor-pointer font-semibold">On this page ({areas.length} {areas.length === 1 ? "area" : "areas"})</summary>
              <AreaLinks areas={areas} className="mt-2 grid gap-1" />
            </details>
          </nav>
          <nav aria-labelledby="on-this-page" className="hidden space-y-2 text-sm sm:block">
            <h2 id="on-this-page" className="font-semibold">On this page</h2>
            <AreaLinks areas={areas} className="grid grid-cols-2 gap-x-4 gap-y-1 lg:grid-cols-3" />
          </nav>
          {areas.map(({ tag, name, description, rows }) => (
            <section key={tag} aria-labelledby={anchor(tag)} className="space-y-2">
              <h2 id={anchor(tag)} className="scroll-mt-20 text-lg font-semibold">{name}</h2>
              {description && <p className="text-sm text-muted-foreground">{description}</p>}
              <ul className="divide-y rounded-xl border">
                {rows.map((row) => <li key={`${row.method} ${row.path}`}><OperationRow {...row} /></li>)}
              </ul>
            </section>
          ))}
        </>
      )}
    </div>
  );
}

function AreaLinks({ areas, className }: { areas: { tag: string; name: string }[]; className: string }) {
  return (
    <ul className={className}>
      {areas.map(({ tag, name }) => <li key={tag}><a href={`#${anchor(tag)}`} className="text-link underline underline-offset-4">{name}</a></li>)}
    </ul>
  );
}

function OperationRow({ method, path, op }: Row) {
  const access = accessOf(path, op);
  const description = withoutScopeNote(op.description);
  const body = Object.values(op.requestBody?.content ?? {})[0]?.schema;
  const responses = Object.entries(op.responses ?? {});
  return (
    <details id={op.operationId} className="group scroll-mt-20">
      <summary className="flex cursor-pointer flex-wrap items-baseline gap-x-3 gap-y-1 rounded-xl px-3 py-2 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">
        <span className={cn("w-16 shrink-0 font-mono text-xs font-semibold", CHIP[method])}>{method.toUpperCase()}</span>
        <code className="min-w-0 break-all rounded bg-muted px-1 font-mono text-sm text-foreground">{path}</code>
        {op.summary && <span className="text-sm"><span className="sr-only">, </span>{op.summary}</span>}
        {/* AP-1: wide screens repeat the scope at the end of the row (the open row says it in words) */}
        {access.scopes.length > 0 && <span aria-hidden="true" className="ml-auto hidden font-mono text-xs text-muted-foreground lg:inline">{access.scopes.join(" · ")}</span>}
      </summary>
      <div className="space-y-3 px-3 pb-3 text-sm">
        <p>{access.line}</p>
        {description && <p>{description}</p>}
        {!!op.parameters?.length && (
          <div className="space-y-1">
            <h3 className="font-medium">Parameters</h3>
            <dl className="space-y-1">
              {op.parameters.map((p) => (
                <div key={`${p.in} ${p.name}`} className="flex flex-wrap gap-x-2">
                  <dt className="font-mono">{p.name}</dt>
                  <dd className="text-muted-foreground">
                    {[p.in, p.required ? "required" : "optional", p.schema?.type ?? schemaName(p.schema?.$ref)].filter(Boolean).join(", ")}
                    {p.description ? `. ${p.description}` : ""}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        )}
        {body && (
          <p><span className="font-medium">Request body: </span><span className="font-mono">{schemaName(body.$ref) ?? body.type}</span></p>
        )}
        {!!responses.length && (
          <div className="space-y-1">
            <h3 className="font-medium">Responses</h3>
            <dl className="space-y-1">
              {responses.map(([code, r]) => (
                <div key={code} className="flex flex-wrap gap-x-2"><dt className="font-mono">{code}</dt><dd className="text-muted-foreground">{r.description}</dd></div>
              ))}
            </dl>
          </div>
        )}
      </div>
    </details>
  );
}
