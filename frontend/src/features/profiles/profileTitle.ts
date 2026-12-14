// No React: the Next.js app's server code imports it for the profile's <title> (F388-6, both apps alike).

/** A profile's title: "Rui Costa (@rui)", or "@rui" when the name is the login or there's none. */
export function profileTitle(name: string | undefined | null, login: string): string {
  return name && name !== login ? `${name} (@${login})` : `@${login}`;
}
