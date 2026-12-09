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
function applyTheme(theme: Theme) {
  document.documentElement.classList.toggle("dark", theme === "dark");
}

if (typeof document !== "undefined") {             // E43-S02: the Next.js app also imports this on the server
  applyTheme(useThemeStore.getState().theme);
  useThemeStore.subscribe((state) => applyTheme(state.theme));
}
media?.addEventListener?.("change", () => {
  const { preference } = useThemeStore.getState();
  if (preference === "system") useThemeStore.setState({ theme: systemTheme() });
});
