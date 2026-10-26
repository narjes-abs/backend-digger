// The one theme list for the whole app (chat page and developer console): data-theme on <html>, saved in localStorage.
export const THEMES = [
  { id: 'glass-dark', label: 'Glass dark' },
  { id: 'glass-light', label: 'Glass light' },
] as const
export type ThemeId = (typeof THEMES)[number]['id']

export const THEME_KEY = 'backend-digger-theme'

export function readTheme(): ThemeId {
  try {
    const saved = localStorage.getItem(THEME_KEY)
    if (THEMES.some((t) => t.id === saved)) return saved as ThemeId
  } catch {
    /* storage unavailable: use the default */
  }
  return 'glass-dark'
}

export function saveTheme(theme: ThemeId): void {
  document.documentElement.dataset.theme = theme
  try {
    localStorage.setItem(THEME_KEY, theme)
  } catch {
    /* storage unavailable: the choice just is not remembered */
  }
}
