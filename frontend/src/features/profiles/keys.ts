// Query keys only: no React, so the Next.js app's server code can import them (E43-S06, web/server/people.ts).

export const profileKeys = { byLogin: (login: string) => ["profile", login.toLowerCase()] as const };
