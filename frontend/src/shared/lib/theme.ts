import { create } from "zustand";
import { persist } from "zustand/middleware";

export type Theme = "light" | "dark";
export type ThemePreference = Theme | "system";

interface ThemeState {
  /** What the person picked. "system" follows the device setting. */
  preference: ThemePreference;
  /** The theme in effect right now. */
  theme: Theme;
  setPreference: (preference: ThemePreference) => void;
}

const media = typeof window !== "undefined" ? window.matchMedia?.("(prefers-color-scheme: dark)") : undefined;
const systemTheme = (): Theme => (media?.matches ? "dark" : "light");
const resolve = (preference: ThemePreference): Theme => (preference === "system" ? systemTheme() : preference);

export const useThemeStore = create<ThemeState>()(
  persist(
    (set) => ({
      preference: "system",
      theme: systemTheme(),
      setPreference: (preference) => set({ preference, theme: resolve(preference) }),
    }),
    {
      name: "vclubroom-theme",
      version: 1,
      partialize: (state) => ({ preference: state.preference }),
      // Version 0 stored only the theme someone switched to; keep that choice.
      migrate: (persisted, version) => {
        const old = persisted as { theme?: Theme; preference?: ThemePreference } | undefined;
        if (version === 0 && old?.theme) return { preference: old.theme };
        return { preference: old?.preference ?? "system" };
      },
      merge: (persisted, current) => {
        const preference = (persisted as { preference?: ThemePreference } | undefined)?.preference ?? current.preference;
        return { ...current, preference, theme: resolve(preference) };
      },
    },
  ),
);

/** theme.css switches every token on the `.dark` class (@custom-variant dark). */
export function applyTheme(theme: Theme) {
  document.documentElement.classList.toggle("dark", theme === "dark");
  // E57-S10 (SA-1): the status bar's area matches the top bar, also when the choice differs from the device's
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) meta.content = THEME_COLOR[theme];
}

/** The page background of each theme (theme.css --background), for the browser's own bars. */
export const THEME_COLOR: Record<Theme, string> = { light: "#f5f6fb", dark: "#0f1222" };

/**
 * The cookie the Next.js app's server reads, so its first HTML already has the right theme (E43-S03, NX-1). Written
 * when the choice changes; public/theme-init.js copies an older choice from localStorage on the first visit. Not on
 * every load: with nothing in localStorage the store says "system", which would overwrite the cookie's real choice.
 */
export const THEME_COOKIE = "vclubroom-theme";
function rememberForServer(preference: ThemePreference) {
  document.cookie = `${THEME_COOKIE}=${preference}; path=/; max-age=31536000; samesite=lax`;
}

if (typeof document !== "undefined") {             // E43-S02: the Next.js app also imports this on the server
  applyTheme(useThemeStore.getState().theme);
  useThemeStore.subscribe((state, previous) => {
    applyTheme(state.theme);
    if (state.preference !== previous.preference) rememberForServer(state.preference);
  });
}
media?.addEventListener?.("change", () => {
  const { preference } = useThemeStore.getState();
  if (preference === "system") useThemeStore.setState({ theme: systemTheme() });
});
