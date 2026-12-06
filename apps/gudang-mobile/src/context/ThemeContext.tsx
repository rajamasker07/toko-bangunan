import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { preferencesStore, type ThemeMode } from '../storage/preferences';
import { THEME_PALETTES, type ThemePalette } from '../theme/tokens';

interface ThemeContextValue {
  mode: ThemeMode;
  colors: ThemePalette;
  setThemeMode: (mode: ThemeMode) => void;
  cycleThemeMode: () => void;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

const MODE_ORDER: ThemeMode[] = ['light', 'dark', 'outdoor'];

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [mode, setModeState] = useState<ThemeMode>(() => preferencesStore.getAll().themeMode);

  const setThemeMode = useCallback((next: ThemeMode) => {
    preferencesStore.setThemeMode(next);
    setModeState(next);
  }, []);

  const cycleThemeMode = useCallback(() => {
    setModeState((prev) => {
      const idx = MODE_ORDER.indexOf(prev);
      const next = MODE_ORDER[(idx + 1) % MODE_ORDER.length];
      preferencesStore.setThemeMode(next);
      return next;
    });
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({
      mode,
      colors: THEME_PALETTES[mode],
      setThemeMode,
      cycleThemeMode,
    }),
    [mode, setThemeMode, cycleThemeMode]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};

export function useAppTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useAppTheme harus dipanggil di dalam ThemeProvider');
  }
  return ctx;
}
