import type { MetadataRoute } from "next";

/**
 * NS-1 (#1457): what search engines may read. The public pages are open; the API, the login and token pages and
 * invites stay out (an invite's address is its secret).
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: ["/", "/clubs", "/clubs/*/about", "/rules", "/privacy", "/status", "/changelog", "/developers"],
      disallow: ["/api/", "/login", "/reset-password", "/sign-in-link", "/invite/", "/cant-log-in"],
    },
  };
}
