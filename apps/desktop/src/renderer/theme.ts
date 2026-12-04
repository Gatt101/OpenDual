export type Theme = "system" | "light" | "dark";
const KEY = "opendual.theme";

/** The look chosen on this computer. Storage can be unavailable, and then the system look is used. */
export function readTheme(): Theme {
  try {
    const value = localStorage.getItem(KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

export function applyTheme(theme: Theme): void {
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  try {
    if (theme === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, theme);
  } catch { /* the choice still applies until the window closes */ }
}
