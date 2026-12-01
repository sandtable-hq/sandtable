// Light, dark, or the system's choice. The choice is a per-browser convenience kept in local
// storage; the site renders correctly without it. The same as the web app's, under its own key.

export type ThemePreference = "system" | "light" | "dark";

/** Also read by the inline script in index.html, which applies it before the first paint. */
export const THEME_STORAGE_KEY = "sandtable.docs.theme";

export function parseThemePreference(value: unknown): ThemePreference {
  return value === "light" || value === "dark" ? value : "system";
}

export interface ThemeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function loadThemePreference(storage: ThemeStorage | null): ThemePreference {
  try {
    return parseThemePreference(storage?.getItem(THEME_STORAGE_KEY));
  } catch {
    return "system";
  }
}

export function saveThemePreference(storage: ThemeStorage | null, preference: ThemePreference): void {
  try {
    storage?.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Blocked storage: the choice lasts for this page.
  }
}

/** Sets data-theme on the root element, or removes it to follow the system. */
export function applyThemePreference(
  root: { setAttribute(name: string, value: string): void; removeAttribute(name: string): void },
  preference: ThemePreference,
): void {
  if (preference === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", preference);
}
