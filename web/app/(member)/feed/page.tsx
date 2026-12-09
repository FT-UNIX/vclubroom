import { redirect } from "next/navigation";

/**
 * /feed became Home's For you part and its Community tab a main tab (U-07): old links still land right, now with a
 * redirect from the server (E43-S06) rather than one in the browser.
 */
export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  redirect((await searchParams).tab === "community" ? "/community" : "/#for-you");
}
