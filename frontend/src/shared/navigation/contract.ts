import type { AnchorHTMLAttributes, CSSProperties, ReactNode } from "react";

/*
 * What features may use for navigation (E43-S02, plan D6). Features import "@/shared/navigation" and never a router:
 * the SPA implements it with React Router (./index.tsx) and the Next.js app (web/) with next/navigation, so one copy of
 * every feature works in both until the SPA goes (E43-S08). Keep it to what both can do: no location state, no
 * history steps, links by URL string only.
 */

export type NavigateOptions = { replace?: boolean };
export type NavigateFn = (to: string, options?: NavigateOptions) => void;

export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  /** An absolute path ("/clubs/robot-lab?tab=x"), or "?…" for the current page with other search params. */
  to: string;
  replace?: boolean;
}

export type NavState = { isActive: boolean };
export interface NavLinkProps extends Omit<LinkProps, "className" | "style" | "children"> {
  /** Active only on this exact path, not on the paths under it. */
  end?: boolean;
  className?: string | ((state: NavState) => string | undefined);
  style?: CSSProperties | ((state: NavState) => CSSProperties | undefined);
  children?: ReactNode | ((state: NavState) => ReactNode);
}

export interface Location { pathname: string; search: string; hash: string }

export type SearchParamsInit = URLSearchParams | Record<string, string> | string;
export type SetSearchParams = (next: SearchParamsInit | ((current: URLSearchParams) => SearchParamsInit), options?: NavigateOptions) => void;

/** useLeaveGuard's answer: while `blocked`, ask the person, then `proceed()` (leave) or `stay()`. */
export interface LeaveGuard { blocked: boolean; proceed: () => void; stay: () => void }
