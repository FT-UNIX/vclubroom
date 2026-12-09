import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { type AnchorHTMLAttributes, useContext } from "react";

/**
 * next/link in web's tests (web/vitest.config.ts): next/link drives the real App Router, which a test doesn't have, so
 * this plain link asks navigation/testing.tsx's router instead, after the link's own onClick (where guards hold it).
 */
export default function Link({ href, replace, prefetch, scroll, onClick, ...rest }:
  Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { href: string; replace?: boolean; prefetch?: unknown; scroll?: boolean }) {
  const router = useContext(AppRouterContext);
  return (
    <a href={href} {...rest} onClick={(event) => {
      onClick?.(event);
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (replace) router?.replace(href); else router?.push(href);
    }} />
  );
}
