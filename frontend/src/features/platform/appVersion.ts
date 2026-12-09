/**
 * The software's name with a version (E63-S01, U-45 RN-1): "Clubroom App 1.5.0" on the changelog, "Clubroom App v1.5.0"
 * in the footer (`prefix` "v"), or "Clubroom App" alone before the first release. Versions arrive with or without a v.
 */
export function appVersion(version?: string | null, prefix = ""): string {
  const bare = version?.trim().replace(/^v/i, "");
  return bare ? `Clubroom App ${prefix}${bare}` : "Clubroom App";
}
